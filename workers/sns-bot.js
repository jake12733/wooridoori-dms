/**
 * 우리두리사회적협동조합 DMS — 인스타그램 자동 업로드 봇 (Cloudflare Workers 무료 플랜)
 * -------------------------------------------------------------------------
 * 하는 일
 *  - POST /ig/publish  : 카드뉴스 이미지(JPEG) + 본문을 받아 인스타그램에 즉시 게시
 *  - POST /ig/queue    : 예약 게시 등록 (PC가 꺼져 있어도 Cron이 정해진 시간에 게시)
 *  - GET  /ig/queue    : 예약·게시 현황
 *  - DELETE /ig/queue/<id> : 예약 취소
 *  - GET  /ig/status   : 연결 확인 (@계정명)
 *  - GET  /img/<id>.jpg: 인스타 서버가 가져갈 공개 이미지 (인스타 API는 공개 URL의 JPEG만 받음)
 *  - POST /image       : AI 사진 만들기 (Workers AI FLUX, 무료 한도 안) — DMS [사진 만들기]·[영상 만들기]가 사용
 *  - POST /gemini      : (선택) Gemini 프록시 — GEMINI_API_KEY가 있으면 AI 설정의 프록시 주소로 사용 가능
 *  - scheduled()       : 10분마다 예약 확인·게시 + 인스타 토큰 자동 연장(60일 만료 방지)
 *
 * 설정 (Cloudflare 대시보드 → Workers & Pages → 이 Worker)
 *  1) Bindings → KV namespace 추가 → 변수 이름: SNS  /  Bindings → Workers AI 추가 → 변수 이름: AI
 *  2) Variables and Secrets (Secret)
 *       BOT_KEY  = DMS에서 입력할 봇 비밀번호 (직접 정한 긴 문자열)
 *       IG_TOKEN = Meta 개발자 앱에서 발급한 인스타그램 액세스 토큰
 *     (선택) GEMINI_API_KEY, ALLOWED_ORIGIN(기본 https://jake12733.github.io), IG_API_VERSION(기본 v24.0)
 *  3) Triggers → Cron Triggers → 10분마다 실행 (식은 docs/SNS-AUTOPOST.md 참고)
 * 자세한 순서: docs/SNS-AUTOPOST.md
 */

const MAX_IMAGES = 10;
const DONE_KEEP = 40;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      // 공개 이미지 (인스타 서버가 직접 가져감 — 인증 없음)
      const img = url.pathname.match(/^\/img\/([A-Za-z0-9_-]+)\.jpg$/);
      if (img && request.method === 'GET') {
        if (!env.SNS) return new Response('KV not bound', { status: 500 });
        const buf = await env.SNS.get('img:' + img[1], 'arrayBuffer');
        if (!buf) return new Response('Not found', { status: 404 });
        return new Response(buf, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
      }
      if (url.pathname === '/' && request.method === 'GET') return json({ ok: true, name: 'wooridoori-sns-bot' }, 200, cors);

      // AI 사진 만들기 (우리두리 사이트에서만 허용 + IP당 하루 한도)
      if (url.pathname === '/image' && request.method === 'POST') {
        return await imageGen(request, env, cors);
      }

      // (선택) Gemini 프록시 — 기존 gemini-proxy.js와 같은 요청 형식
      if ((url.pathname === '/gemini' || url.pathname === '/') && request.method === 'POST') {
        return await geminiProxy(request, env, cors);
      }

      if (!url.pathname.startsWith('/ig/')) return json({ error: 'Not found' }, 404, cors);
      if (!env.SNS) return json({ error: 'KV(SNS) 바인딩이 없습니다. Worker 설정 → Bindings → KV namespace(변수 이름 SNS)를 추가하세요.' }, 500, cors);
      if (!env.BOT_KEY || request.headers.get('X-Bot-Key') !== env.BOT_KEY) {
        return json({ error: '봇 비밀번호가 맞지 않습니다.' }, 401, cors);
      }
      const origin = url.origin;

      if (url.pathname === '/ig/status' && request.method === 'GET') {
        const me = await igMe(env);
        const q = await loadQueue(env);
        const tok = await env.SNS.get('ig_token', 'json');
        return json({
          ok: true, username: me.username, userId: me.user_id || me.id,
          scheduled: q.filter((x) => x.status === 'scheduled').length,
          tokenRefreshedAt: tok?.refreshedAt || null, lastCron: await env.SNS.get('last_cron'),
        }, 200, cors);
      }

      if (url.pathname === '/ig/publish' && request.method === 'POST') {
        const body = await request.json();
        const { caption, images } = checkPost(body);
        const ids = await storeImages(env, images, 3 * 86400);
        const res = await igPublish(env, caption, ids.map((id) => `${origin}/img/${id}.jpg`));
        const q = await loadQueue(env);
        q.push({ id: uid(), at: new Date().toISOString(), keyword: String(body.keyword || ''), caption, imageIds: ids, base: origin, status: 'done', doneAt: new Date().toISOString(), permalink: res.permalink, mediaId: res.mediaId, createdAt: new Date().toISOString(), now: true });
        await saveQueue(env, q);
        return json({ ok: true, ...res }, 200, cors);
      }

      if (url.pathname === '/ig/queue' && request.method === 'POST') {
        const body = await request.json();
        const { caption, images } = checkPost(body);
        const at = new Date(body.at);
        if (isNaN(at)) throw new UserError('예약 시각이 올바르지 않습니다.');
        const ttl = Math.max(7 * 86400, Math.ceil((at - Date.now()) / 1000) + 7 * 86400);
        const ids = await storeImages(env, images, ttl);
        const q = await loadQueue(env);
        const item = { id: uid(), at: at.toISOString(), keyword: String(body.keyword || ''), caption, imageIds: ids, base: origin, status: 'scheduled', createdAt: new Date().toISOString() };
        q.push(item);
        await saveQueue(env, q);
        return json({ ok: true, item: publicItem(item) }, 200, cors);
      }

      if (url.pathname === '/ig/queue' && request.method === 'GET') {
        const q = await loadQueue(env);
        return json({ ok: true, items: q.map(publicItem).sort((a, b) => (a.at < b.at ? 1 : -1)) }, 200, cors);
      }

      const del = url.pathname.match(/^\/ig\/queue\/([A-Za-z0-9_-]+)$/);
      if (del && request.method === 'DELETE') {
        const q = await loadQueue(env);
        const it = q.find((x) => x.id === del[1]);
        if (!it) return json({ error: '이미 없는 예약입니다.' }, 404, cors);
        if (it.status === 'publishing') throw new UserError('지금 게시 중이라 취소할 수 없습니다.');
        await saveQueue(env, q.filter((x) => x.id !== del[1]));
        if (it.status !== 'done') await Promise.all((it.imageIds || []).map((id) => env.SNS.delete('img:' + id)));
        return json({ ok: true }, 200, cors);
      }

      return json({ error: 'Not found' }, 404, cors);
    } catch (err) {
      const status = err instanceof UserError ? 400 : (err.status || 500);
      return json({ error: err.message || String(err) }, status, cors);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env));
  },
};

/* ---------------- Cron: 예약 게시 + 토큰 연장 ---------------- */
async function runCron(env) {
  if (!env.SNS) return;
  await env.SNS.put('last_cron', new Date().toISOString());
  const q = await loadQueue(env);
  const now = Date.now();
  // 게시 중 표시가 30분 넘게 남아 있으면(중단) 실패로 정리
  q.forEach((x) => { if (x.status === 'publishing' && now - new Date(x.startedAt || 0) > 30 * 60000) { x.status = 'failed'; x.error = '게시 도중 중단됨 (인스타에서 실제 게시 여부 확인 필요)'; } });
  const due = q.filter((x) => x.status === 'scheduled' && new Date(x.at).getTime() <= now).sort((a, b) => (a.at < b.at ? -1 : 1));
  // 무료 플랜 하위 요청 한도(50) 때문에 한 번에 1건만 게시, 나머지는 다음 회차(10분 뒤)
  const it = due[0];
  if (it) {
    it.status = 'publishing'; it.startedAt = new Date().toISOString();
    await saveQueue(env, q);
    try {
      const res = await igPublish(env, it.caption, it.imageIds.map((id) => `${it.base}/img/${id}.jpg`));
      Object.assign(it, { status: 'done', doneAt: new Date().toISOString(), permalink: res.permalink, mediaId: res.mediaId, error: '' });
    } catch (e) {
      it.tries = (it.tries || 0) + 1;
      // 일시 오류는 2번까지 다음 회차에 재시도
      if (it.tries < 3 && !(e instanceof UserError)) { it.status = 'scheduled'; it.error = `재시도 예정: ${e.message}`; }
      else { it.status = 'failed'; it.error = e.message; }
    }
    await saveQueue(env, q);
  }
  await maybeRefreshToken(env);
}

async function maybeRefreshToken(env) {
  const tok = await env.SNS.get('ig_token', 'json');
  const last = tok?.refreshedAt ? new Date(tok.refreshedAt).getTime() : 0;
  if (Date.now() - last < 7 * 86400000) return;
  const current = tok?.token || env.IG_TOKEN;
  if (!current) return;
  try {
    const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(current)}`);
    const d = await r.json();
    if (r.ok && d.access_token) await env.SNS.put('ig_token', JSON.stringify({ token: d.access_token, refreshedAt: new Date().toISOString(), expiresIn: d.expires_in }));
    else await env.SNS.put('ig_token_error', JSON.stringify({ at: new Date().toISOString(), error: d.error?.message || r.status }));
  } catch (e) { /* 다음 회차에 다시 시도 */ }
}

/* ---------------- Instagram Graph API (Instagram 로그인 방식) ---------------- */
async function getToken(env) {
  const tok = await env.SNS.get('ig_token', 'json');
  const t = tok?.token || env.IG_TOKEN;
  if (!t) throw new UserError('IG_TOKEN이 설정되지 않았습니다. Worker Secret에 인스타 액세스 토큰을 넣어 주세요.');
  return t;
}
const igBase = (env) => `https://graph.instagram.com/${env.IG_API_VERSION || 'v24.0'}`;

async function igCall(method, url, params, token) {
  const p = new URLSearchParams({ ...(params || {}), access_token: token });
  const r = method === 'GET'
    ? await fetch(`${url}${url.includes('?') ? '&' : '?'}${p}`)
    : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: p });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) {
    const e = new Error(`인스타 API 오류: ${d.error?.error_user_msg || d.error?.message || r.status}`);
    e.status = 502; e.igCode = d.error?.code;
    throw e;
  }
  return d;
}

async function igMe(env) {
  const token = await getToken(env);
  return igCall('GET', `${igBase(env)}/me`, { fields: 'user_id,username' }, token);
}

async function waitReady(env, containerId, token) {
  for (let i = 0; i < 10; i++) {
    const s = await igCall('GET', `${igBase(env)}/${containerId}`, { fields: 'status_code' }, token);
    if (s.status_code === 'FINISHED' || !s.status_code) return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error(`인스타가 이미지를 처리하지 못했습니다 (${s.status_code}).`);
    await sleep(2500);
  }
  throw new Error('인스타 이미지 처리 대기 시간 초과');
}

async function igPublish(env, caption, imageUrls) {
  if (!imageUrls.length) throw new UserError('이미지가 1장 이상 필요합니다.');
  const token = await getToken(env);
  const me = await igCall('GET', `${igBase(env)}/me`, { fields: 'user_id,username' }, token);
  const igId = me.user_id || me.id;
  let creationId;
  if (imageUrls.length === 1) {
    creationId = (await igCall('POST', `${igBase(env)}/${igId}/media`, { image_url: imageUrls[0], caption }, token)).id;
  } else {
    const children = [];
    for (const u of imageUrls.slice(0, MAX_IMAGES)) {
      children.push((await igCall('POST', `${igBase(env)}/${igId}/media`, { image_url: u, is_carousel_item: 'true' }, token)).id);
    }
    creationId = (await igCall('POST', `${igBase(env)}/${igId}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption }, token)).id;
  }
  await waitReady(env, creationId, token);
  const pub = await igCall('POST', `${igBase(env)}/${igId}/media_publish`, { creation_id: creationId }, token);
  let permalink = '';
  try { permalink = (await igCall('GET', `${igBase(env)}/${pub.id}`, { fields: 'permalink' }, token)).permalink || ''; } catch (e) { /* 게시는 성공 */ }
  return { mediaId: pub.id, permalink, username: me.username };
}

/* ---------------- 저장소 ---------------- */
async function loadQueue(env) { return (await env.SNS.get('queue', 'json')) || []; }
async function saveQueue(env, q) {
  const done = q.filter((x) => x.status === 'done' || x.status === 'failed').sort((a, b) => (a.at < b.at ? 1 : -1));
  const keepDone = new Set(done.slice(0, DONE_KEEP).map((x) => x.id));
  await env.SNS.put('queue', JSON.stringify(q.filter((x) => (x.status !== 'done' && x.status !== 'failed') || keepDone.has(x.id))));
}
async function storeImages(env, images, ttl) {
  const ids = [];
  for (const b64 of images) {
    const id = uid();
    await env.SNS.put('img:' + id, b64ToBytes(b64), { expirationTtl: Math.max(60, Math.floor(ttl)) });
    ids.push(id);
  }
  return ids;
}
function publicItem(x) {
  return { id: x.id, at: x.at, keyword: x.keyword, caption: x.caption, status: x.status, error: x.error || '', permalink: x.permalink || '', doneAt: x.doneAt || '', now: !!x.now, images: (x.imageIds || []).length, thumb: x.imageIds?.[0] ? `${x.base}/img/${x.imageIds[0]}.jpg` : '' };
}
function checkPost(body) {
  const caption = String(body.caption || '').slice(0, 2200);
  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!images.length) throw new UserError('카드 이미지가 없습니다.');
  images.forEach((b) => { if (typeof b !== 'string' || !/^(data:image\/jpeg;base64,)?\/9j\//.test(b)) throw new UserError('이미지는 JPEG만 올릴 수 있습니다.'); });
  return { caption, images };
}

/* ---------------- AI 사진 (Workers AI FLUX) ---------------- */
async function imageGen(request, env, cors) {
  if (!env.AI) return json({ error: 'Workers AI 바인딩(AI)이 없습니다. Worker 설정 → Bindings → Workers AI(변수 이름 AI)를 추가하세요.' }, 500, cors);
  const allowed = env.ALLOWED_ORIGIN || 'https://jake12733.github.io';
  const origin = request.headers.get('Origin') || '';
  if (origin !== allowed && request.headers.get('X-Bot-Key') !== env.BOT_KEY) return json({ error: '허용되지 않은 사이트입니다.' }, 403, cors);
  if (env.SNS) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const day = new Date().toISOString().slice(0, 10);
    const key = `cap:${day}:${ip}`;
    const n = Number(await env.SNS.get(key)) || 0;
    if (n >= (Number(env.IMAGE_DAILY_PER_IP) || 80)) return json({ error: '오늘 사진 만들기 한도를 다 썼어요. 내일 다시 시도해 주세요.' }, 429, cors);
    await env.SNS.put(key, String(n + 1), { expirationTtl: 90000 });
  }
  const b = await request.json().catch(() => ({}));
  // 안전장치(서버에서도 한 번 더): 아동·노출 표현 제거, 성인·단정한 옷차림 고정
  const UNSAFE = /\b(child(?:ren)?|kids?|boys?|girls?|bab(?:y|ies)|toddlers?|infants?|students?|pupils?|teen(?:ager)?s?|minors?|sons?|daughters?|nude|naked|nudity|bare|shirtless|topless|undress(?:ed)?|bath(?:ing)?|swim(?:suit|wear|ming)?|bikini|lingerie|underwear|sexy|sensual)\b/gi;
  const raw = String(b.prompt || '').slice(0, 2000).replace(UNSAFE, 'adult');
  if (!raw.trim()) return json({ error: '프롬프트가 비어 있습니다.' }, 400, cors);
  const prompt = raw.includes('No children, no minors') ? raw : `${raw}. Only adults appear, fully clothed in modest everyday clothing, family-friendly, safe for work. No children, no minors, no nudity.`;
  const model = env.IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell';
  let out;
  try { out = await env.AI.run(model, { prompt, steps: Number(env.IMAGE_STEPS) || 6 }); }
  catch (e) { return json({ error: `사진 AI 오류: ${e.message || e}` }, 502, cors); }
  const b64 = out?.image || '';
  if (!b64) return json({ error: '사진을 만들지 못했습니다.' }, 502, cors);
  const s = atob(String(b64).replace(/^data:image\/\w+;base64,/, ''));
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Response(bytes, { headers: { ...cors, 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } });
}

/* ---------------- Gemini 프록시 (선택) ---------------- */
async function geminiProxy(request, env, cors) {
  if (!env.GEMINI_API_KEY) return json({ error: { message: 'GEMINI_API_KEY secret is not configured.' } }, 500, cors);
  const req = await request.json();
  const model = req.model || 'gemini-3.5-flash-lite';
  const contents = Array.isArray(req.contents) && req.contents.length ? req.contents : [{ role: 'user', parts: [{ text: String(req.prompt || '') }] }];
  const body = {
    contents,
    generationConfig: {
      temperature: req.thinking ? 0.5 : 0.3,
      ...(req.responseJson ? { responseMimeType: 'application/json' } : {}),
      ...(req.thinking ? { thinkingConfig: { includeThoughts: true } } : {}),
    },
  };
  if (req.systemInstruction) body.systemInstruction = { parts: [{ text: String(req.systemInstruction) }] };
  const up = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY }, body: JSON.stringify(body),
  });
  return new Response(await up.text(), { status: up.status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

/* ---------------- 유틸 ---------------- */
class UserError extends Error {}
function corsHeaders(request, env) {
  const allowed = env.ALLOWED_ORIGIN || 'https://jake12733.github.io';
  const origin = request.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': allowed === '*' ? (origin || '*') : allowed,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Bot-Key',
    'Vary': 'Origin',
  };
}
function json(obj, status, cors) { return new Response(JSON.stringify(obj), { status, headers: { ...(cors || {}), 'Content-Type': 'application/json; charset=utf-8' } }); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function b64ToBytes(b64) {
  const s = atob(String(b64).replace(/^data:image\/jpeg;base64,/, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
