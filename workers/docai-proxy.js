/**
 * 우리두리사회적협동조합 DMS — 한 줄 문서 AI 프록시 (Cloudflare Worker)
 * -------------------------------------------------------------------------
 * 역할: 브라우저에 API 키를 두지 않고 Claude API + Upstage Document Parse를 대리 호출
 *   POST /messages  → Anthropic Messages API (모델 허용 목록 · max_tokens 상한 · Prompt Caching 그대로 전달)
 *   POST /parse     → Upstage Document Parse (PDF·스캔·이미지·HWP/HWPX·DOCX·XLSX → HTML/Markdown)
 *   GET  /health    → 어떤 키가 설정됐는지 (키 값은 노출 안 함)
 *
 * 배포 (무료 플랜 가능):
 * 1. Cloudflare 대시보드 → Workers & Pages → Create Worker → 이 코드 붙여넣기 → Deploy
 * 2. Settings → Variables and Secrets
 *    Secret  ANTHROPIC_API_KEY = sk-ant-...           (필수)
 *    Secret  UPSTAGE_API_KEY   = up_...               (선택: 표·스캔 문서 파싱 품질 향상)
 *    Text    ALLOWED_ORIGIN    = https://jake12733.github.io   (쉼표로 여러 개)
 *    Text    ALLOWED_MODELS    = claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5  (선택)
 *    Text    MAX_TOKENS        = 16000  (선택)
 *    Text    UPSTAGE_MODE      = auto   (standard | enhanced | auto, 선택)
 * 3. Worker 주소(https://xxx.workers.dev)를 DMS → AI → 한 줄 문서 AI → [엔진·양식 설정] → 프록시 주소에 입력
 *
 * 주의: 정적 사이트라 Origin 검사만으로는 완벽한 차단이 아닙니다. Cloudflare의 Rate Limiting 규칙
 *       (예: IP당 분당 30회)과 Anthropic 콘솔의 월 사용 한도를 함께 걸어 두세요.
 */
const DEFAULT_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8'];
const hits = new Map(); // 인스턴스 단위 간이 rate limit (보조 수단)

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const list = String(env.ALLOWED_ORIGIN || 'https://jake12733.github.io').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = list.includes('*') || list.includes(origin);
  return {
    ok,
    headers: {
      'Access-Control-Allow-Origin': ok ? (origin || list[0]) : list[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  };
}
const json = (obj, status, headers) => new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });

function limited(ip, max = 40) {
  const now = Date.now(); const win = 60_000;
  const arr = (hits.get(ip) || []).filter((t) => now - t < win);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

export default {
  async fetch(request, env) {
    const { ok, headers } = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/health') return json({ ok: true, claude: !!env.ANTHROPIC_API_KEY, upstage: !!env.UPSTAGE_API_KEY }, 200, headers);
    if (!ok) return json({ error: { message: 'Origin not allowed' } }, 403, headers);
    if (request.method !== 'POST') return json({ error: { message: 'Method Not Allowed' } }, 405, headers);
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    if (limited(ip, +(env.RATE_PER_MIN || 40))) return json({ error: { message: 'Too many requests' } }, 429, headers);

    try {
      /* ---------- Claude Messages API ---------- */
      if (path === '/messages') {
        if (!env.ANTHROPIC_API_KEY) return json({ error: { message: 'ANTHROPIC_API_KEY secret is not configured.' } }, 500, headers);
        const req = await request.json();
        const allow = String(env.ALLOWED_MODELS || DEFAULT_MODELS.join(',')).split(',').map((s) => s.trim());
        if (!allow.includes(req.model)) return json({ error: { message: `Model not allowed: ${req.model}` } }, 400, headers);
        const body = {
          model: req.model,
          max_tokens: Math.min(+req.max_tokens || 4096, +(env.MAX_TOKENS || 16000)),
          system: req.system,          // [{type:'text', text, cache_control:{type:'ephemeral'}}, ...] → Prompt Caching
          messages: req.messages,
        };
        if (req.temperature !== undefined) body.temperature = req.temperature;
        const up = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': env.ANTHROPIC_VERSION || '2023-06-01' },
          body: JSON.stringify(body),
        });
        return new Response(await up.text(), { status: up.status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
      }

      /* ---------- Upstage Document Parse ---------- */
      if (path === '/parse') {
        if (!env.UPSTAGE_API_KEY) return json({ error: { message: 'UPSTAGE_API_KEY secret is not configured.' } }, 501, headers);
        const form = await request.formData();
        const file = form.get('document');
        if (!file || typeof file === 'string') return json({ error: { message: 'document file is required' } }, 400, headers);
        if (file.size > 25 * 1024 * 1024) return json({ error: { message: 'File too large (max 25MB)' } }, 413, headers);
        const fd = new FormData();
        fd.append('document', file, file.name || 'document');
        fd.append('model', 'document-parse');
        fd.append('ocr', 'auto');
        fd.append('mode', env.UPSTAGE_MODE || 'auto');
        fd.append('output_formats', "['html','markdown']");
        fd.append('coordinates', 'false');
        const up = await fetch('https://api.upstage.ai/v1/document-digitization', { method: 'POST', headers: { Authorization: `Bearer ${env.UPSTAGE_API_KEY}` }, body: fd });
        const data = await up.json().catch(() => ({}));
        if (!up.ok) return json({ error: { message: data?.error?.message || data?.message || `Upstage ${up.status}` } }, up.status, headers);
        return json({ html: data?.content?.html || '', markdown: data?.content?.markdown || '', pages: data?.usage?.pages || null, model: data?.model || 'document-parse' }, 200, headers);
      }

      return json({ error: { message: 'Not Found' } }, 404, headers);
    } catch (err) {
      return json({ error: { message: err.message || 'Proxy error' } }, 500, headers);
    }
  },
};
