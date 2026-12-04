/**
 * 우리두리사회적협동조합 DMS — 무료 Cloudflare Workers Gemini API 프록시
 * -------------------------------------------------------------------------
 * 배포 방법 (무료 플랜: 일 100,000회 요청 무료):
 * 1. Cloudflare 대시보드 → Workers & Pages → Create Worker → 이 코드 붙여넣기
 * 2. Settings → Variables and Secrets → Secret 추가: GEMINI_API_KEY = (발급받은 키)
 *    (선택) ALLOWED_ORIGIN = https://jake12733.github.io
 * 3. 배포된 Worker URL(예: https://wooridoori-ai.xxx.workers.dev)을
 *    우리두리 DMS → AI → [API 설정] → '백엔드 / 프록시 연동'에 입력
 */
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '*';
    const allowed = env.ALLOWED_ORIGIN || '*';
    const cors = {
      'Access-Control-Allow-Origin': allowed === '*' ? origin : allowed,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: { message: 'Method Not Allowed' } }), {
        status: 405,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }
    if (!env.GEMINI_API_KEY) {
      return new Response(JSON.stringify({ error: { message: 'GEMINI_API_KEY secret is not configured.' } }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    try {
      const req = await request.json();
      const model = req.model || 'gemini-4-hydrogen';
      const contents = Array.isArray(req.contents) && req.contents.length
        ? req.contents
        : [{ role: 'user', parts: [{ text: String(req.prompt || '') }] }];

      const generationConfig = {
        temperature: req.thinking ? 0.5 : 0.3,
        ...(req.responseJson ? { responseMimeType: 'application/json' } : {}),
        ...(req.thinking ? { thinkingConfig: { includeThoughts: true } } : {}),
      };

      const body = { contents, generationConfig };
      if (req.systemInstruction) {
        body.systemInstruction = { parts: [{ text: String(req.systemInstruction) }] };
      }

      const upstream = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY,
          },
          body: JSON.stringify(body),
        },
      );

      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: { message: err.message || 'Proxy error' } }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }
  },
};
