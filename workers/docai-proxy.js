/**
 * 우리두리사회적협동조합 DMS — 한 줄 문서 AI 프록시 (Cloudflare Worker)
 * -------------------------------------------------------------------------
 * 역할: 브라우저에 API 키를 두지 않고 Claude API + Upstage Document Parse를 대리 호출
 *   POST /messages  → Anthropic Messages API (모델 허용 목록 · max_tokens 상한 · Prompt Caching 그대로 전달)
 *   POST /parse     → Upstage Document Parse (PDF·스캔·이미지·HWP/HWPX·DOCX·XLSX → HTML/Markdown)
 *   POST /ocr       → NAVER CLOVA OCR 영수증 특화 모델 (선택 · 응답 형식 실연동 전 검증 필요)
 *   POST /slack     → Slack Incoming Webhook 발송 (선택 · 웹훅 주소는 Worker 시크릿에만 보관)
 *   POST /tuned     → 파인튜닝 모델 호출 (선택 · Vertex AI 튜닝 엔드포인트 또는 OpenAI 호환 오픈모델 서버)
 *   GET  /health    → 어떤 키가 설정됐는지 (키 값은 노출 안 함)
 *   ※ /messages는 tools · tool_choice도 그대로 전달 → 우리두리 AI 채팅의 문서 에이전트(도구 호출)가 동작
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
 *    Text    CLOVA_OCR_URL     = https://xxxx.apigw.ntruss.com/custom/v1/.../document/receipt  (선택: 영수증 인식)
 *    Secret  CLOVA_OCR_SECRET  = (CLOVA OCR 도메인의 Secret Key, 선택)
 *    Secret  SLACK_WEBHOOK_URL = https://hooks.slack.com/services/...   (선택: 자동화 알림)
 *    --- 파인튜닝 모델 (선택, 둘 중 하나) ---
 *    [A] Google Vertex AI 지도 미세조정(SFT)으로 만든 Gemini 튜닝 모델
 *    Text    VERTEX_ENDPOINT   = projects/PROJECT_ID/locations/us-central1/endpoints/ENDPOINT_ID
 *    Secret  GCP_SA_JSON       = (서비스 계정 키 JSON 전체 · Vertex AI 사용자 권한)
 *    [B] OpenAI 호환 API로 서빙하는 튜닝 오픈모델 (vLLM · Ollama · Together · Fireworks 등)
 *    Text    TUNED_BASE_URL    = https://.../v1
 *    Text    TUNED_MODEL       = 튜닝한 모델 이름
 *    Secret  TUNED_API_KEY     = (필요할 때)
 * 3. Worker 주소(https://xxx.workers.dev)를 DMS → AI → 한 줄 문서 AI → [엔진·양식 설정] → 프록시 주소에 입력
 *
 * 주의: 정적 사이트라 Origin 검사만으로는 완벽한 차단이 아닙니다. Cloudflare의 Rate Limiting 규칙
 *       (예: IP당 분당 30회)과 Anthropic 콘솔의 월 사용 한도를 함께 걸어 두세요.
 */
const DEFAULT_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8'];
const hits = new Map(); // 인스턴스 단위 간이 rate limit (보조 수단)
let gcpTok = null; // Vertex AI 액세스 토큰 캐시 (1시간)

const b64url = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
/** 서비스 계정 JSON → RS256 JWT 서명 → OAuth 액세스 토큰 (Google 서버 간 인증 방식) */
async function signJwt(sa, nowSec) {
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: nowSec, exp: nowSec + 3600 })));
  const pem = String(sa.private_key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + claim)));
  return head + '.' + claim + '.' + b64url(sig);
}
async function gcpToken(env) {
  if (gcpTok && gcpTok.exp > Date.now() + 120000) return gcpTok.token;
  const sa = JSON.parse(env.GCP_SA_JSON);
  const jwt = await signJwt(sa, Math.floor(Date.now() / 1000));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Google 인증 실패: ' + (d.error_description || d.error || r.status));
  gcpTok = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  return gcpTok.token;
}
const tunedMode = (env) => (env.VERTEX_ENDPOINT && env.GCP_SA_JSON ? 'vertex' : env.TUNED_BASE_URL && env.TUNED_MODEL ? 'openai-compatible' : false);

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

    if (path === '/health') return json({ ok: true, claude: !!env.ANTHROPIC_API_KEY, upstage: !!env.UPSTAGE_API_KEY, clova: !!(env.CLOVA_OCR_URL && env.CLOVA_OCR_SECRET), slack: !!env.SLACK_WEBHOOK_URL, tuned: tunedMode(env) }, 200, headers);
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
        // 도구 호출(Tool use): 문서 검색·읽기·초안 생성 도구 정의를 그대로 전달 (최대 20개)
        if (Array.isArray(req.tools) && req.tools.length) body.tools = req.tools.slice(0, 20);
        if (req.tool_choice && typeof req.tool_choice === 'object') body.tool_choice = req.tool_choice;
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

      /* ---------- NAVER CLOVA OCR (영수증 특화) ---------- */
      if (path === '/ocr') {
        if (!env.CLOVA_OCR_URL || !env.CLOVA_OCR_SECRET) return json({ error: { message: 'CLOVA_OCR_URL / CLOVA_OCR_SECRET is not configured.' } }, 501, headers);
        const form = await request.formData();
        const file = form.get('document');
        if (!file || typeof file === 'string') return json({ error: { message: 'document file is required' } }, 400, headers);
        if (file.size > 10 * 1024 * 1024) return json({ error: { message: 'File too large (max 10MB)' } }, 413, headers);
        const buf = new Uint8Array(await file.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        const ext = ((file.name || '').split('.').pop() || 'jpg').toLowerCase();
        const fmt = ext === 'jpeg' ? 'jpg' : ['jpg', 'png', 'pdf', 'tif', 'tiff'].includes(ext) ? ext : 'jpg';
        const up = await fetch(env.CLOVA_OCR_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-OCR-SECRET': env.CLOVA_OCR_SECRET },
          body: JSON.stringify({ version: 'V2', requestId: crypto.randomUUID(), timestamp: Date.now(), images: [{ format: fmt, name: 'receipt', data: btoa(bin) }] }),
        });
        const data = await up.json().catch(() => ({}));
        if (!up.ok) return json({ error: { message: data?.message || 'CLOVA ' + up.status } }, up.status, headers);
        // 영수증 모델 응답 → 공통 형식 (필드 경로는 CLOVA 영수증 API 문서 기준, 실연동 시 확인 필요)
        const r = data?.images?.[0]?.receipt?.result || {};
        const v = (x) => x?.formatted?.value ?? x?.text ?? null;
        const n = (x) => { const s = v(x); return s == null ? null : Number(String(s).replace(/[^\d.-]/g, '')) || null; };
        const d = r.paymentInfo?.date?.formatted || {};
        const items = (r.subResults || []).flatMap((s) => s.items || []).map((it) => ({ name: v(it.name) || '', qty: n(it.count) || 1, amount: n(it.price?.price) }));
        const receipt = {
          date: d.year && d.month && d.day ? d.year + '-' + String(d.month).padStart(2, '0') + '-' + String(d.day).padStart(2, '0') : null,
          vendor: v(r.storeInfo?.name) || '', bizNo: v(r.storeInfo?.bizNum), items,
          supply: null, vat: n(r.totalPrice?.vat || r.subTotal?.[0]?.taxPrice?.[0]), total: n(r.totalPrice?.price),
          payMethod: r.paymentInfo?.cardInfo ? '카드' : '', category: '기타',
        };
        return json({ receipt, inferResult: data?.images?.[0]?.inferResult || null }, 200, headers);
      }

      /* ---------- Slack Incoming Webhook ---------- */
      if (path === '/slack') {
        if (!env.SLACK_WEBHOOK_URL) return json({ error: { message: 'SLACK_WEBHOOK_URL is not configured.' } }, 501, headers);
        const req = await request.json();
        const text = String(req.text || '').slice(0, 3000);
        if (!text.trim()) return json({ error: { message: 'text is required' } }, 400, headers);
        const up = await fetch(env.SLACK_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
        if (!up.ok) return json({ error: { message: 'Slack ' + up.status + ' ' + (await up.text()).slice(0, 100) } }, 502, headers);
        return json({ ok: true }, 200, headers);
      }

      /* ---------- 파인튜닝 모델 (Vertex AI 튜닝 엔드포인트 / OpenAI 호환) ---------- */
      if (path === '/tuned') {
        const mode = tunedMode(env);
        if (!mode) return json({ error: { message: 'Tuned model is not configured (VERTEX_ENDPOINT+GCP_SA_JSON or TUNED_BASE_URL+TUNED_MODEL).' } }, 501, headers);
        const req = await request.json();
        const maxTokens = Math.min(+req.max_tokens || 4096, +(env.MAX_TOKENS || 16000));
        const system = String(req.system || '').slice(0, 200000); const prompt = String(req.prompt || '').slice(0, 400000);
        if (mode === 'vertex') {
          const loc = (String(env.VERTEX_ENDPOINT).match(/locations\/([^/]+)/) || [])[1] || 'us-central1';
          const token = await gcpToken(env);
          const up = await fetch('https://' + loc + '-aiplatform.googleapis.com/v1/' + env.VERTEX_ENDPOINT + ':generateContent', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens, ...(req.json ? { responseMimeType: 'application/json' } : {}) } }),
          });
          const d = await up.json().catch(() => ({}));
          if (!up.ok) return json({ error: { message: d?.error?.message || 'Vertex ' + up.status } }, up.status, headers);
          const text = (d.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
          return json({ text, model: 'vertex:' + String(env.VERTEX_ENDPOINT).split('/').pop(), usage: d.usageMetadata || null }, 200, headers);
        }
        const up = await fetch(String(env.TUNED_BASE_URL).replace(/\/+$/, '') + '/chat/completions', {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(env.TUNED_API_KEY ? { Authorization: 'Bearer ' + env.TUNED_API_KEY } : {}) },
          body: JSON.stringify({ model: env.TUNED_MODEL, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], ...(req.json ? { response_format: { type: 'json_object' } } : {}) }),
        });
        const d = await up.json().catch(() => ({}));
        if (!up.ok) return json({ error: { message: d?.error?.message || 'Tuned ' + up.status } }, up.status, headers);
        return json({ text: String(d.choices?.[0]?.message?.content || '').trim(), model: d.model || env.TUNED_MODEL, usage: d.usage || null }, 200, headers);
      }

      return json({ error: { message: 'Not Found' } }, 404, headers);
    } catch (err) {
      return json({ error: { message: err.message || 'Proxy error' } }, 500, headers);
    }
  },
};
