/* =========================================================================
 * Gemini API 연동 모듈 (요약 · 키워드 추출 · 분류 추천 · 초안/메모 정리)
 * -------------------------------------------------------------------------
 * 보안 설계 (GitHub Pages 등 정적 클라이언트 환경):
 * - 코드에 API 키를 절대 하드코딩하지 않습니다.
 * - 우선순위: window.WD_GEMINI_CONFIG (런타임/환경변수 주입)
 *             → sessionStorage (현재 세션만 보관, 권장)
 *             → localStorage (사용자가 명시적으로 '이 브라우저에 저장' 선택 시)
 * - 별도 백엔드/프록시 엔드포인트(예: Cloudflare Worker, Express /api/gemini)가
 *   있을 경우 proxyUrl만 설정하면 API 키를 브라우저에 두지 않고 연동할 수 있습니다.
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const CFG_KEY = 'wd_gemini_cfg';
  const DEFAULT_MODEL = 'gemini-4-hydrogen';
  const MODELS = [
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (기본 · 사고 모드 지원)' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (초고속 · 경량)' },
  ];

  const esc = (s) => (WD.esc ? WD.esc(s) : String(s ?? ''));
  const icon = (n, c) => (WD.icon ? WD.icon(n, c) : '');

  class GeminiConfigError extends Error {
    constructor(msg) {
      super(msg);
      this.name = 'GeminiConfigError';
      this.isConfigError = true;
    }
  }


  /* ---------- 내장 무료 AI: Firebase AI Logic(Gemini Developer API) + App Check ----------
   * 키를 브라우저마다 넣지 않아도 모든 PC·폰에서 바로 작동. 웹 설정값(apiKey 등)은 공개용 값이며
   * 실제 Gemini 키는 Firebase 안에만 있음. App Check(reCAPTCHA)로 jake12733.github.io 에서만 호출 허용. */
  const BUILTIN = {
    firebase: {"apiKey":"AIzaSyDKxEAVU-rlNlC0PRGq8U6LqWnvH41qSmc","authDomain":"gen-lang-client-0134879762.firebaseapp.com","projectId":"gen-lang-client-0134879762","storageBucket":"gen-lang-client-0134879762.firebasestorage.app","messagingSenderId":"287279908997","appId":"1:287279908997:web:624d10f3fae08d9c5981ec"},
    siteKey: '6LcUL0EuAAAAABkwmb5pyiMob20IGY7IAnZ_psun',
    sdk: '12.6.0',
    model: 'gemini-3.5-flash-lite',
    fallback: 'gemini-4-hydrogen',
  };
  let appCheckP = null;
  async function builtinToken() {
    if (!appCheckP) {
      appCheckP = (async () => {
        const base = `https://www.gstatic.com/firebasejs/${BUILTIN.sdk}`;
        const { initializeApp, getApps } = await import(`${base}/firebase-app.js`);
        const { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } = await import(`${base}/firebase-app-check.js`);
        const app = getApps().find((a) => a.name === 'wd-ai') || initializeApp(BUILTIN.firebase, 'wd-ai');
        const appCheck = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(BUILTIN.siteKey), isTokenAutoRefreshEnabled: true });
        return { appCheck, getToken };
      })().catch((e) => { appCheckP = null; throw e; });
    }
    const { appCheck, getToken } = await appCheckP;
    const t = await getToken(appCheck, false);
    return t.token;
  }

  function readStorage(store) {
    try {
      const raw = store.getItem(CFG_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function getConfig() {
    const env = window.WD_GEMINI_CONFIG || null;
    const ses = readStorage(sessionStorage);
    const loc = readStorage(localStorage);
    const src = env || ses || loc || {};
    const none = !env && !ses && !loc;
    const mode = none ? 'builtin' : (src.mode === 'proxy' || (!src.apiKey && src.proxyUrl) ? 'proxy' : 'direct');
    return {
      mode,
      apiKey: String(src.apiKey || '').trim(),
      proxyUrl: String(src.proxyUrl || '').trim(),
      model: none ? BUILTIN.model : (MODELS.some((m) => m.id === src.model) ? src.model : DEFAULT_MODEL),
      persist: env ? 'env' : ses ? 'session' : loc ? 'local' : 'session',
      source: env ? 'env' : ses ? 'session' : loc ? 'local' : 'none',
    };
  }

  function saveConfig({ mode = 'direct', apiKey = '', proxyUrl = '', model = DEFAULT_MODEL, persist = 'session' } = {}) {
    const clean = {
      mode: mode === 'proxy' ? 'proxy' : 'direct',
      apiKey: String(apiKey || '').trim(),
      proxyUrl: String(proxyUrl || '').trim(),
      model: MODELS.some((m) => m.id === model) ? model : DEFAULT_MODEL,
    };
    sessionStorage.removeItem(CFG_KEY);
    localStorage.removeItem(CFG_KEY);
    if (persist === 'local') localStorage.setItem(CFG_KEY, JSON.stringify(clean));
    else sessionStorage.setItem(CFG_KEY, JSON.stringify(clean));
    return getConfig();
  }

  function clearConfig() {
    sessionStorage.removeItem(CFG_KEY);
    localStorage.removeItem(CFG_KEY);
  }

  function maskKey(key) {
    if (!key) return '미설정';
    if (key.length <= 10) return '****';
    return `${key.slice(0, 6)}…${key.slice(-4)}`;
  }

  function getStatus() {
    const cfg = getConfig();
    const configured = cfg.mode === 'builtin' ? true : cfg.mode === 'proxy' ? !!cfg.proxyUrl : !!cfg.apiKey;
    return {
      ...cfg,
      configured,
      maskedKey: maskKey(cfg.apiKey),
    };
  }

  function parseJsonResponse(text) {
    const cleaned = String(text || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start !== -1 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('AI 응답을 JSON 형식으로 해석하지 못했습니다. 다시 시도해 주세요.');
    }
  }

  function formatApiError(status, detail) {
    if (status === 400) return `요청 형식 또는 모델 설정 오류입니다. (${detail || 'Bad Request'})`;
    if (status === 401 || status === 403) return 'Gemini API 키가 유효하지 않거나 권한이 없습니다. [AI 설정]에서 키를 확인해 주세요.';
    if (status === 404) return '요청한 Gemini 모델 또는 프록시 경로를 찾을 수 없습니다.';
    if (status === 429) return 'Gemini API 호출 할당량(Rate Limit)을 초과했습니다. 잠시 후 다시 시도해 주세요.';
    if (status >= 500) return 'Gemini API 서버에 일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
    return `Gemini API 오류 (${status}): ${detail || '알 수 없는 오류'}`;
  }

  async function call({ prompt = '', contents = null, systemInstruction = '', responseJson = false, thinking = false, returnMeta = false, task = 'generate', payload = null, timeoutMs = 45000, onText = null, tools = null }) {
    const cfg = getConfig();
    if (cfg.mode === 'proxy' && !cfg.proxyUrl) {
      throw new GeminiConfigError('프록시 엔드포인트 URL이 설정되지 않았습니다. [API 설정]에서 주소를 입력해 주세요.');
    }
    if (cfg.mode === 'direct' && !cfg.apiKey) {
      throw new GeminiConfigError('Gemini API 키가 설정되지 않았습니다. [API 설정]에서 키를 입력해 주세요.');
    }

    const cleanKey = cfg.apiKey.replace(/^["'\s]+|["'\s]+$/g, '');
    let reqContents = Array.isArray(contents) && contents.length
      ? contents
      : [{ role: 'user', parts: [{ text: prompt }] }];
    // 도구(urlContext·googleSearch)와 YouTube fileData: 모델·경로가 지원하지 않으면(400) 빼고 한 번 더 시도
    let curTools = Array.isArray(tools) && tools.length && !responseJson ? tools : null;
    const hasFileData = () => reqContents.some((c) => (c.parts || []).some((p) => p && (p.fileData || p.file_data)));
    const stripFileData = (cs) => cs.map((c) => ({ ...c, parts: (c.parts || []).map((p) => (p && (p.fileData || p.file_data) ? { text: `[영상 링크: ${(p.fileData || p.file_data).fileUri || (p.fileData || p.file_data).file_uri}] — 영상을 직접 열 수 없으면 제목·설명·검색 결과로 분석하고 [확인 필요] 표시` } : p)) }));

    const streaming = typeof onText === 'function' && cfg.mode !== 'proxy';
    const method = streaming ? ':streamGenerateContent?alt=sse' : ':generateContent';
    const tryOnce = async (modelId, useThinking) => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        let res;
        if (cfg.mode === 'builtin') {
          const generationConfig = {
            temperature: useThinking ? 0.5 : 0.3,
            ...(responseJson ? { responseMimeType: 'application/json' } : {}),
          };
          const body = { contents: reqContents, generationConfig };
          if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };
          if (curTools) body.tools = curTools;
          let token = '';
          try { token = await builtinToken(); } catch (e) { const er = new Error('내장 AI 보안 확인(App Check)에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.'); er.status = 401; throw er; }
          res = await fetch(`https://firebasevertexai.googleapis.com/v1beta/projects/${BUILTIN.firebase.projectId}/models/${encodeURIComponent(modelId)}${method}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': BUILTIN.firebase.apiKey, 'X-Firebase-AppId': BUILTIN.firebase.appId, 'X-Firebase-AppCheck': token },
            signal: ctl.signal,
            body: JSON.stringify(body),
          });
        } else if (cfg.mode === 'proxy') {
          res = await fetch(cfg.proxyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctl.signal,
            body: JSON.stringify({
              model: modelId,
              prompt,
              contents: reqContents,
              systemInstruction,
              responseJson,
              thinking: useThinking,
              task,
              payload,
              ...(curTools ? { tools: curTools } : {}),
            }),
          });
        } else {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}${method}`;
          const generationConfig = {
            temperature: useThinking ? 0.5 : 0.3,
            ...(responseJson ? { responseMimeType: 'application/json' } : {}),
            ...(useThinking ? { thinkingConfig: { includeThoughts: true } } : {}),
          };
          const body = { contents: reqContents, generationConfig };
          if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };
          if (curTools) body.tools = curTools;
          res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cleanKey },
            signal: ctl.signal,
            body: JSON.stringify(body),
          });
        }

        if (streaming && res.ok && res.body) {
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = ''; let acc = ''; let thAcc = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
              if (!line.startsWith('data:')) continue;
              const js = line.slice(5).trim();
              if (!js || js === '[DONE]') continue;
              let chunk; try { chunk = JSON.parse(js); } catch (e) { continue; }
              for (const p of chunk?.candidates?.[0]?.content?.parts || []) { if (p.thought) thAcc += p.text || ''; else acc += p.text || ''; }
              try { onText(acc); } catch (e) { /* 화면 갱신 오류 무시 */ }
            }
          }
          if (!acc.trim()) throw new Error('Gemini API로부터 유효한 응답 텍스트를 받지 못했습니다.');
          const parsedS = responseJson ? parseJsonResponse(acc) : acc.trim();
          return returnMeta ? { text: parsedS, thoughts: thAcc.trim(), model: modelId } : parsedS;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data?.error?.message || data?.message || res.statusText;
          const err = new Error(formatApiError(res.status, msg));
          err.status = res.status;
          throw err;
        }

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const thoughts = parts.filter((p) => p.thought && p.text).map((p) => p.text).join('\n').trim() || String(data?.thoughts || '').trim();
        const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('') || data?.text || data?.result || '';
        if (!text.trim()) throw new Error('Gemini API로부터 유효한 응답 텍스트를 받지 못했습니다.');

        const parsed = responseJson ? parseJsonResponse(text) : text.trim();
        return returnMeta ? { text: parsed, thoughts, model: modelId } : parsed;
      } catch (err) {
        if (err.name === 'AbortError') { const te = new Error('Gemini API 응답 시간이 초과되었습니다. 네트워크 상태를 확인해 주세요.'); te.status = 408; throw te; }
        if (err instanceof TypeError) throw new Error('네트워크 오류 또는 CORS 차단으로 Gemini API에 연결할 수 없습니다.');
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      return await tryOnce(cfg.model, thinking);
    } catch (err) {
      // 0) 도구·영상(fileData) 미지원(400) 또는 검색 도구 할당량 없음(429) → 검색 도구 먼저, 그다음 도구 전부 빼고 재시도
      for (let k = 0; k < 2 && (err.status === 400 || err.status === 429) && (curTools || (err.status === 400 && hasFileData())); k++) {
        const noSearch = (curTools || []).filter((t) => !t.googleSearch && !t.google_search);
        curTools = curTools && noSearch.length && noSearch.length < curTools.length ? noSearch : null;
        if (err.status === 400 && !curTools) reqContents = stripFileData(reqContents);
        try { return await tryOnce(cfg.model, false); } catch (e0) { err = e0; }
      }
      // 1) thinkingConfig 미지원 모델/400 시 thinking 끄고 재시도
      if (thinking && err.status === 400) {
        try { return await tryOnce(cfg.model, false); } catch (e2) { err = e2; }
      }
      // 2) 할당량(429) 또는 일시 오류(503) 시 경량 모델로 자동 폴백
      if (cfg.mode === 'builtin' && [404, 408, 429, 500, 503].includes(err.status) && cfg.model !== BUILTIN.fallback) {
        return await tryOnce(BUILTIN.fallback, false);
      }
      if ((err.status === 429 || err.status === 503) && cfg.model !== 'gemini-3.5-flash-lite') {
        return await tryOnce('gemini-3.5-flash-lite', false);
      }
      throw err;
    }
  }

  /** 문서 본문(HTML/시트/메모)에서 AI 분석용 텍스트 추출 */
  function extractPlainText(doc, content) {
    const parts = [];
    if (doc?.title) parts.push(`제목: ${doc.title}`);
    if (doc?.docDate) parts.push(`기준일: ${doc.docDate}`);
    if (doc?.memo) parts.push(`메모: ${doc.memo}`);
    if (Array.isArray(doc?.tags) && doc.tags.length) parts.push(`기존 태그: ${doc.tags.join(', ')}`);
    if (doc?.refUrl) parts.push(`참고 링크: ${doc.refUrl}`);

    if (typeof content === 'string') {
      const tmp = document.createElement('div');
      tmp.innerHTML = content;
      const txt = (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
      if (txt) parts.push(`본문:\n${txt.slice(0, 6000)}`);
    } else if (Array.isArray(content)) {
      const rows = [];
      content.slice(0, 3).forEach((sheet) => {
        if (!sheet?.rows) return;
        Object.values(sheet.rows).slice(0, 30).forEach((r) => {
          if (!r?.cells) return;
          const line = Object.values(r.cells).map((c) => c?.text ?? '').filter(Boolean).join(' | ');
          if (line) rows.push(line);
        });
      });
      if (rows.length) parts.push(`표 내용:\n${rows.join('\n').slice(0, 4000)}`);
    } else if (content?.name) {
      parts.push(`첨부 파일: ${content.name}`);
    }
    return parts.join('\n\n');
  }

  /** 요약, 핵심 키워드 추출, 분류 추천, 메모 정리 */
  async function analyzeDocument({ title = '', content = '', memo = '', docDate = '', refUrl = '', folders = null }) {
    const list = (folders || WD.db?.folders || []).map((f) => ({ id: f.id, name: f.name, ceoOnly: !!f.ceoOnly }));
    const sourceText = extractPlainText({ title, memo, docDate, refUrl }, content);
    if (!sourceText.trim()) throw new Error('분석할 제목, 메모 또는 문서 내용을 먼저 입력해 주세요.');

    const folderGuide = list.map((f) => `- ${f.id}: ${f.name}${f.ceoOnly ? ' (대표 전용 보안)' : ''}`).join('\n');
    const systemInstruction = '당신은 사회적협동조합 문서관리시스템의 한국어 AI 비서입니다. 반드시 요청된 JSON 스키마로만 응답하세요.';
    const prompt = `다음 문서 정보를 분석하여 JSON으로 응답해 주세요.

[사용 가능한 분류(폴더) 목록]
${folderGuide}

[문서 정보]
${sourceText}

[응답 JSON 형식]
{
  "summary": "핵심 내용을 2~3문장으로 간결하게 요약",
  "keywords": ["핵심키워드1", "핵심키워드2", "핵심키워드3"],
  "recommendedFolderId": "위 목록 중 가장 적합한 id (예: c_ops)",
  "recommendedFolderReason": "해당 분류를 추천한 한 줄 이유",
  "organizedMemo": "업무 공유·검색에 적합하도록 깔끔하게 정리한 메모"
}`;

    const res = await call({ prompt, systemInstruction, responseJson: true, task: 'analyze', payload: { title, memo, docDate } });
    const validFolder = list.find((f) => f.id === res.recommendedFolderId) || list[0];
    return {
      summary: String(res.summary || '').trim(),
      keywords: Array.isArray(res.keywords) ? res.keywords.map((k) => String(k).replace(/^#/, '').trim()).filter(Boolean).slice(0, 6) : [],
      recommendedFolderId: validFolder?.id || 'c_ops',
      recommendedFolderName: validFolder?.name || '수업·운영',
      recommendedFolderReason: String(res.recommendedFolderReason || '').trim(),
      organizedMemo: String(res.organizedMemo || res.summary || '').trim(),
    };
  }

  /** 문서 초안/메모 정리 생성 */
  async function generateDraft({ title = '', memo = '', categoryName = '', docDate = '', kind = 'doc' }) {
    if (!String(title || '').trim() && !String(memo || '').trim()) {
      throw new Error('초안을 생성하려면 문서 제목이나 메모를 먼저 입력해 주세요.');
    }
    const systemInstruction = '당신은 우리두리사회적협동조합의 문서 작성 도우미입니다. 실무에서 바로 활용할 수 있는 정중하고 명확한 한국어 문서 초안을 작성합니다.';
    const formatNote = kind === 'doc'
      ? 'HTML 태그(<h2>, <p>, <ul>, <li>, <strong>)만 사용하여 깔끔한 문서 본문을 작성하세요. 마크다운 코드블록(```)은 쓰지 마세요.'
      : '깔끔한 일반 텍스트 형식으로 항목별 초안을 작성하세요.';
    const prompt = `아래 정보를 바탕으로 문서 초안을 작성해 주세요.
- 문서 제목: ${title || '(제목 미정)'}
- 분류: ${categoryName || '일반'}
- 기준일: ${docDate || WD.ymd?.() || ''}
- 핵심 메모/요청사항: ${memo || '(없음)'}

요구사항:
1. 목적, 주요 내용, 추진/확인 사항(또는 실행 계획), 비고 등 실무 문서 구조를 갖추세요.
2. ${formatNote}`;

    const text = await call({ prompt, systemInstruction, responseJson: false, task: 'draft', payload: { title, memo, categoryName, docDate, kind } });
    return text.replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }

  async function testConnection() {
    const text = await call({
      prompt: '연결 확인용 테스트입니다. "OK" 한 단어만 응답하세요.',
      responseJson: false,
      task: 'ping',
      timeoutMs: 15000,
    });
    return text;
  }

  function openSettingsModal(onSaved) {
    const cfg = getConfig();
    const isEnv = cfg.source === 'env';
    const m = WD.ui.modal({
      title: 'Gemini AI 연동 설정',
      okText: '설정 저장',
      size: 'md',
      body: `
        <div class="alert alert-info slim">
          ${icon('lock')}
          <span>API 키는 코드에 저장되지 않으며, 선택한 브라우저 저장소(${cfg.persist === 'local' ? '브라우저 저장' : '현재 세션'})에만 보관됩니다. 백엔드/프록시 URL을 사용하면 브라우저에 키를 두지 않고 연동할 수 있습니다.</span>
        </div>
        ${isEnv ? `<div class="alert alert-warn slim">${icon('info')}<span>현재 환경 설정(<code>window.WD_GEMINI_CONFIG</code>)이 우선 적용되어 있습니다.</span></div>` : ''}
        <div class="fld">
          <span>연동 방식</span>
          <div class="kind-pick">
            <label><input type="radio" name="gmode" value="direct" ${cfg.mode === 'direct' ? 'checked' : ''}><span>직접 API 키 입력</span></label>
            <label><input type="radio" name="gmode" value="proxy" ${cfg.mode === 'proxy' ? 'checked' : ''}><span>백엔드 / 프록시 연동</span></label>
          </div>
        </div>
        <div data-gpane="direct" class="${cfg.mode === 'direct' ? '' : 'hidden'}">
          <label class="fld">
            <span>Gemini API 키</span>
            <div class="row gap-s">
              <input type="password" data-gkey value="${esc(cfg.apiKey)}" placeholder="AIza... 또는 AQ.... (Google AI Studio 발급 키)" autocomplete="off" style="flex:1">
              <button type="button" class="btn sm ghost" data-gtoggle>표시</button>
            </div>
          </label>
        </div>
        <div data-gpane="proxy" class="${cfg.mode === 'proxy' ? '' : 'hidden'}">
          <label class="fld">
            <span>프록시 엔드포인트 URL</span>
            <input type="url" data-gproxy value="${esc(cfg.proxyUrl)}" placeholder="예) https://your-worker.workers.dev/gemini 또는 /api/gemini">
          </label>
          <p class="tiny muted">POST JSON <code>{ model, prompt, systemInstruction, responseJson, task }</code> 요청을 받아 Gemini API를 대리 호출하는 엔드포인트를 입력하세요.</p>
        </div>
        <div class="grid2">
          <label class="fld">
            <span>사용 모델</span>
            <select data-gmodel>
              ${MODELS.map((x) => `<option value="${x.id}" ${x.id === cfg.model ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}
            </select>
          </label>
          <label class="fld">
            <span>키 보관 범위</span>
            <select data-gpersist>
              <option value="session" ${cfg.persist !== 'local' ? 'selected' : ''}>현재 탭/세션만 보관 (권장)</option>
              <option value="local" ${cfg.persist === 'local' ? 'selected' : ''}>이 브라우저에 계속 저장</option>
            </select>
          </label>
        </div>
        <div class="row gap-s wrap mt-s">
          <a class="btn sm ghost" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">${icon('link')} Gemini 키 바로 발급</a>
          <a class="btn sm ghost" href="https://dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">${icon('rocket')} Cloudflare 프록시 열기</a>
          <button type="button" class="btn sm ghost" data-gtest>${icon('sparkles')} 연결 테스트</button>
          <button type="button" class="btn sm ghost t-danger" data-gclear>${icon('trash')} 저장된 키 삭제</button>
          <span class="tiny muted" data-gstat></span>
        </div>
      `,
      onOk: (w) => {
        const mode = w.querySelector('input[name=gmode]:checked').value;
        const apiKey = w.querySelector('[data-gkey]').value.trim();
        const proxyUrl = w.querySelector('[data-gproxy]').value.trim();
        const model = w.querySelector('[data-gmodel]').value;
        const persist = w.querySelector('[data-gpersist]').value;
        if (mode === 'direct' && !apiKey) throw new Error('Gemini API 키를 입력하거나 프록시 모드를 선택하세요.');
        if (mode === 'proxy' && !proxyUrl) throw new Error('프록시 엔드포인트 URL을 입력하세요.');
        const saved = saveConfig({ mode, apiKey, proxyUrl, model, persist });
        WD.ui.toast('Gemini AI 설정을 저장했습니다.');
        onSaved && onSaved(saved);
      },
    });

    const el = m.el;
    el.querySelectorAll('input[name=gmode]').forEach((r) => r.addEventListener('change', () => {
      el.querySelectorAll('[data-gpane]').forEach((p) => p.classList.toggle('hidden', p.dataset.gpane !== r.value));
    }));
    el.querySelector('[data-gtoggle]').addEventListener('click', (e) => {
      const inp = el.querySelector('[data-gkey]');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      e.currentTarget.textContent = show ? '숨김' : '표시';
    });
    el.querySelector('[data-gclear]').addEventListener('click', () => {
      clearConfig();
      el.querySelector('[data-gkey]').value = '';
      el.querySelector('[data-gproxy]').value = '';
      el.querySelector('[data-gstat]').textContent = '저장된 설정이 삭제되었습니다.';
      WD.ui.toast('Gemini API 설정을 삭제했습니다.');
      onSaved && onSaved(getConfig());
    });
    el.querySelector('[data-gtest]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const stat = el.querySelector('[data-gstat]');
      const mode = el.querySelector('input[name=gmode]:checked').value;
      const apiKey = el.querySelector('[data-gkey]').value.trim();
      const proxyUrl = el.querySelector('[data-gproxy]').value.trim();
      const model = el.querySelector('[data-gmodel]').value;
      const persist = el.querySelector('[data-gpersist]').value;
      const prev = getConfig();
      btn.disabled = true;
      stat.textContent = '연결 확인 중…';
      try {
        saveConfig({ mode, apiKey, proxyUrl, model, persist });
        const reply = await testConnection();
        stat.textContent = `연결 성공 (${model}): ${reply.slice(0, 30)}`;
        WD.ui.toast('Gemini API 연결에 성공했습니다.');
      } catch (err) {
        // 테스트 실패 시 이전 설정 복구(키 미입력 상태였던 경우 등)
        if (prev.source === 'none') clearConfig();
        else saveConfig({ mode: prev.mode, apiKey: prev.apiKey, proxyUrl: prev.proxyUrl, model: prev.model, persist: prev.persist === 'local' ? 'local' : 'session' });
        stat.textContent = err.message;
        WD.ui.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return m;
  }

  /** 로그인 사용자 직급 권한에 맞춘 사내 데이터 컨텍스트 요약 */
  function buildCompanyContext(u) {
    if (!u || !WD.db) return '';
    const isTop = WD.isTop(u);
    const docs = (WD.api?.documents?.visible ? WD.api.documents.visible() : [])
      .slice()
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .slice(0, 15)
      .map((d) => `- [${WD.folderPath(d.folderId)}] ${d.title} (${WD.STATUS[d.status]?.label || d.status}, 기준일:${d.docDate || WD.ymd(new Date(d.createdAt))}${d.tags?.length ? ', 태그:' + d.tags.join('/') : ''}${d.memo ? ', 메모:' + d.memo.slice(0, 60) : ''})`);
    const notices = (WD.db.notices || []).slice(0, 5).map((n) => `- ${n.title}: ${String(n.body || '').slice(0, 80)}`);

    const lines = [
      `[사용자] ${u.name} (${WD.ROLE_LABEL[u.role] || u.role}, ${u.dept || ''})`,
      `[열람 가능 최근 문서 ${docs.length}건]\n${docs.join('\n') || '- 없음'}`,
      `[최근 공지사항]\n${notices.join('\n') || '- 없음'}`,
    ];

    if (isTop) {
      const alerts = (WD.wf?.expiryAlerts ? WD.wf.expiryAlerts() : []).slice(0, 8)
        .map((a) => `- [${a.bucket}] ${a.kind}: ${a.title} (만료일 ${a.end})`);
      const fin = (WD.financeByMonth ? WD.financeByMonth() : []).slice(-3)
        .map((f) => `- ${f.month}: 매출 ${WD.won(f.rev)}, 지출 ${WD.won(f.exp)}, 순수익 ${WD.won(f.net)}`);
      lines.push(`[계약·서류 만료 임박]\n${alerts.join('\n') || '- 없음'}`);
      lines.push(`[최근 경영·매출 요약]\n${fin.join('\n') || '- 없음'}`);
    } else {
      const myAtt = (WD.api?.attendance?.mine ? WD.api.attendance.mine({ month: WD.monthKey() }) : []).slice(0, 10)
        .map((a) => `${a.date}:${a.status}`);
      lines.push(`[내 이번 달 근태] ${myAtt.join(', ') || '기록 없음'}`);
    }
    return lines.join('\n\n');
  }

  /** OpenAI 스타일 멀티턴 대화 + 깊은 사고(Thinking) 모드 */
  async function chat({ messages = [], thinking = false, useCompanyContext = true, user = null, onText = null, fileFormat = '' }) {
    const u = user || WD.auth?.currentRaw?.();
    const ctxText = useCompanyContext && u ? buildCompanyContext(u) : '';
    const systemInstruction = [
      '당신은 우리두리사회적협동조합 문서관리시스템의 자체 AI 비서 "우리두리 AI"입니다.',
      '항상 정확하고 실무에 바로 쓸 수 있는 한국어로 답변하세요. 사내 데이터가 제공된 경우 그 근거를 바탕으로 답하고, 없는 정보는 추측하지 마세요.',
      '링크(URL)나 캡처 이미지가 주어지면 "지원하지 않습니다"라고 거절하지 말고, 제공된 링크 내용·이미지로 분석하세요. 확인하지 못한 부분만 [확인 필요]로 표시하세요.',
      '이 앱은 PDF·한글(HWPX)·워드(DOCX)·엑셀(XLSX)·파워포인트(PPTX)·이미지(PNG/JPG)·CSV·TXT·Markdown(MD)·HTML·구글 시트 파일을 직접 만듭니다. 파일 형식을 만들 수 없다거나, 복사해서 다른 프로그램에 붙여넣으라거나, 인쇄해서 PDF로 저장하라고 안내하지 마세요. 형식 요청에는 내용만 문서답게 작성하면 앱이 답변 아래 [파일로 받기]로 그 형식 파일을 만듭니다. HWP 요청은 한글에서 바로 열리는 HWPX로 만들어집니다.',
      fileFormat ? `[이번 요청] 사용자가 "${fileFormat}" 파일을 원합니다. 앱이 이 답변을 그대로 ${fileFormat} 파일로 만듭니다. 인사말·설명 없이 바로 "# 제목"으로 시작하고, "## 소제목"으로 구역을 나누고, 글머리(-)·번호 목록·마크다운 표로 문서답게 작성하세요.${/PPT|파워포인트/.test(fileFormat) ? ' 발표자료이므로 "## 소제목" 하나가 슬라이드 한 장입니다. 슬라이드마다 핵심 글머리 3~6개, 문장은 짧게 쓰세요.' : ''} 파일 생성 가능 여부는 언급하지 마세요.` : '',
      thinking ? '복잡한 질문이나 기획/분석 요청에는 단계별로 논리적으로 사고한 뒤 명확한 결론과 실행 항목을 제시하세요.' : '',
      ctxText ? `\n[현재 사내 시스템 데이터]\n${ctxText}` : '',
    ].filter(Boolean).join('\n');

    const contents = messages
      .filter((m) => m && m.text)
      .slice(-14)
      .map((m) => ({ role: m.role === 'model' ? 'model' : 'user', parts: [{ text: m.text }] }));

    return call({
      contents,
      systemInstruction,
      thinking,
      returnMeta: true,
      task: 'chat',
      timeoutMs: 60000,
      onText,
    });
  }

  /** 자동 문서 제작 시스템: 완성형 HTML 문서 + 제목 + 요약 + 태그 생성 */
  async function autoCreateDocContent({ docType = '결과보고서', title = '', folderName = '수업·운영', docDate = '', audience = '', keyPoints = '', tone = '공식·실무형' }) {
    if (!String(title || '').trim() && !String(keyPoints || '').trim()) {
      throw new Error('문서 제목 또는 핵심 내용을 입력해 주세요.');
    }
    const systemInstruction = '당신은 사회적협동조합의 전문 문서 작성 AI입니다. 반드시 요청된 JSON 스키마로만 응답하세요.';
    const prompt = `다음 조건에 맞는 실무 문서를 완성형으로 작성해 주세요.

- 문서 유형: ${docType}
- 희망 제목: ${title || '(내용에 맞게 자동 작성)'}
- 분류: ${folderName}
- 기준일: ${docDate || WD.ymd?.() || ''}
- 수신/대상: ${audience || '내부 공유'}
- 문체: ${tone}
- 핵심 포함 내용:
${keyPoints || '(문서 유형에 맞는 표준 항목 구성)'}

[응답 JSON 형식]
{
  "title": "최종 문서 제목",
  "summary": "문서 핵심 요약 (2문장)",
  "tags": ["태그1", "태그2", "태그3"],
  "html": "<h2>...</h2><p>...</p><ul><li>...</li></ul> 등 바로 문서 편집기에 넣을 수 있는 완성형 HTML 본문 (표가 필요하면 <table> 사용, 마크다운 코드블록 금지)"
}`;

    const res = await call({ prompt, systemInstruction, responseJson: true, thinking: true, task: 'auto_doc', timeoutMs: 60000 });
    return {
      title: String(res.title || title || `${docType} ${docDate}`).trim(),
      summary: String(res.summary || '').trim(),
      tags: Array.isArray(res.tags) ? res.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean).slice(0, 6) : [],
      html: String(res.html || '<p></p>').replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/i, '').trim(),
    };
  }

  const MEDIA_RULES = "\n- media.photos는 3개. 이 글에 넣을 사진을 AI 이미지 도구(Google Flow, Gemini, Midjourney 등)로 만들 수 있게 영어 프롬프트로 작성: 실제 사진 같은 자연스러운 실사(photorealistic, natural light), 사람이 나오면 모두 성인 한국인(Korean adults), 단정한 일상복(fully clothed), 장소·행동·구도·조명·렌즈·분위기를 구체적으로, 세로 4:5 비율, 이미지 안에 글자·로고·워터마크 없음(no text, no logo). 아이·학생 등 미성년자는 절대 등장시키지 말고(no children), 가능하면 사람 없이 공간·사물·교구·성인 손 위주로.\n- media.video는 인스타 릴스용 세로 9:16, 8초 내외 한 장면 영상 프롬프트(Google Flow/Veo용 영어): 장면, 카메라 움직임(slow dolly in 등), 조명, 분위기, 사운드 분위기까지. 실사, 성인 한국인만(no children), 단정한 옷차림, 화면 속 글자 없음. scenes는 한국어로 초 단위 흐름, caption은 영상에 얹을 한국어 자막.";

  /** 인스타 & 네이버 블로그 자동 글 작성 (요청한 부분만 만들어 빠르게) */
  async function generateSocialPost({ channel = 'all', topic = '', target = '', keyPoints = '', cta = '', tone = '따뜻하고 신뢰감 있는 협동조합 톤', withMedia = true }) {
    if (!String(topic || '').trim() && !String(keyPoints || '').trim()) {
      throw new Error('홍보 주제 또는 핵심 내용을 입력해 주세요.');
    }
    const wantIg = channel !== 'blog';
    const wantBl = channel !== 'instagram';
    const systemInstruction = '당신은 우리두리사회적협동조합의 홍보·콘텐츠 마케터 AI입니다. 반드시 요청된 JSON 스키마로만 응답하세요.';
    const schema = [];
    if (wantIg) schema.push(`  "instagram": {
    "caption": "이모지와 줄바꿈이 자연스럽게 들어간 인스타그램 본문 (CTA 포함)",
    "hashtags": ["#우리두리사회적협동조합", "#방과후교육", "..."],
    "slides": ["카드뉴스 1장 표지 제목 (20자 이내)", "2장 핵심 내용 (60자 이내)", "3장 핵심 내용", "4장 핵심 내용", "마지막 장 안내/CTA 문구"]
  }`);
    if (wantBl) schema.push(`  "blog": {
    "title": "네이버 검색에 잘 걸리는 블로그 제목",
    "summary": "글 요약 2문장",
    "tags": ["키워드1", "키워드2", "키워드3"],
    "html": "<h2>소제목</h2><p>가독성 좋은 블로그 본문 단락...</p><ul><li>...</li></ul> (완성형 HTML)"
  }`);
    if (withMedia) schema.push(`  "media": {
    "photos": [{ "title": "어떤 사진인지 한국어 한 줄", "prompt": "English image prompt" }],
    "video": { "title": "영상 콘셉트 한국어 한 줄", "duration": "8초", "scenes": ["0~3초: 장면 설명(한국어)", "3~6초: ...", "6~8초: ..."], "caption": "영상 위에 넣을 짧은 한국어 자막 1~2줄", "prompt": "English video prompt" }
  }`);
    const rules = [];
    if (wantIg) rules.push('- slides는 4~6장. 카드 이미지에 그대로 들어가므로 "1장:" 같은 번호·마크다운 없이 문구만, 짧고 읽기 쉽게.', '- hashtags는 15개 이내, caption은 1,000자 이내.');
    if (wantBl) rules.push('- blog.html은 소제목 3개 이상, 1,200자 안팎의 직접 쓴 듯한 글. 과장·허위 사실(가격·일정 등 주어지지 않은 숫자)을 지어내지 말 것.');
    const prompt = `다음 주제로 ${wantIg && wantBl ? '인스타그램 + 네이버 블로그' : wantIg ? '인스타그램' : '네이버 블로그'} 콘텐츠를 작성해 주세요.

- 주제: ${topic}
- 타겟 독자: ${target || '학부모, 지역사회, 교육 기관'}
- 문체/톤: ${tone}
- 핵심 전달 사항: ${keyPoints || '(주제에 맞게 구성)'}
- 행동 유도(CTA): ${cta || '문의 및 신청 안내'}

[응답 JSON 형식]
{
${schema.join(',\n')}
}

[작성 규칙]
${rules.join('\n')}
- 아동 개인정보(이름·학교 등)는 쓰지 말 것.${withMedia ? MEDIA_RULES : ''}
- 오늘은 ${WD.ymd ? WD.ymd() : new Date().toISOString().slice(0, 10)}입니다. 연도·날짜는 이 기준으로만 쓰고, 확실하지 않으면 연도를 쓰지 말 것.`;

    const res = await call({ prompt, systemInstruction, responseJson: true, task: 'social_post', timeoutMs: 60000 });
    return {
      instagram: res.instagram || { caption: '', hashtags: [], slides: [] },
      blog: res.blog || { title: '', summary: '', tags: [], html: '' },
      media: withMedia ? normalizeMedia(res.media) : null,
    };
  }

  /** 빠른 생성: 인스타 · 블로그 · 사진/영상 프롬프트를 동시에 요청하고 먼저 끝난 것부터 바로 보여줌 */
  async function generateSocialFast(opts = {}, { onInstagram, onBlog, onMedia, onError } = {}) {
    const ch = opts.channel || 'all';
    const t0 = performance.now();
    const sec = () => Math.round((performance.now() - t0) / 100) / 10;
    const out = { instagram: null, blog: null, media: null, times: {} };
    const jobs = [];
    const wrap = (part, p, cb) => p.then((v) => { out[part] = v; out.times[part] = sec(); cb && cb(v, out.times[part]); return v; })
      .catch((e) => { out.times[part] = sec(); onError && onError(part, e); throw e; });
    if (ch !== 'blog') jobs.push(wrap('instagram', generateSocialPost({ ...opts, channel: 'instagram', withMedia: false }).then((r) => r.instagram), onInstagram));
    if (ch !== 'instagram') jobs.push(wrap('blog', generateSocialPost({ ...opts, channel: 'blog', withMedia: false }).then((r) => r.blog), onBlog));
    jobs.push(wrap('media', generateMediaPrompts({ topic: opts.topic, context: [opts.keyPoints, opts.target].filter(Boolean).join(' / ') }), onMedia));
    const settled = await Promise.allSettled(jobs);
    const main = settled.slice(0, ch === 'all' ? 2 : 1);
    if (main.every((s) => s.status === 'rejected')) throw main[0].reason;
    out.total = sec();
    return out;
  }

  /* ---------- 사진·동영상 프롬프트 ---------- */
  function normalizeMedia(m) {
    if (!m || typeof m !== 'object') return null;
    const photos = (Array.isArray(m.photos) ? m.photos : []).map((p) => (typeof p === 'string' ? { title: '', prompt: p } : { title: String(p?.title || ''), prompt: String(p?.prompt || '') })).filter((p) => p.prompt.trim()).slice(0, 6);
    const v = m.video && typeof m.video === 'object' ? m.video : null;
    const video = v && String(v.prompt || '').trim() ? { title: String(v.title || ''), duration: String(v.duration || ''), scenes: (Array.isArray(v.scenes) ? v.scenes : []).map(String).slice(0, 8), caption: String(v.caption || ''), prompt: String(v.prompt) } : null;
    return photos.length || video ? { photos, video } : null;
  }
  /** 글 내용에 맞는 사진·동영상 생성용 프롬프트만 따로 만들기 */
  async function generateMediaPrompts({ topic = '', context = '' }) {
    if (!String(topic || context).trim()) throw new Error('주제를 먼저 입력해 주세요.');
    const systemInstruction = '당신은 우리두리사회적협동조합의 SNS 사진·영상 기획자입니다. 반드시 요청된 JSON 스키마로만 응답하세요.';
    const prompt = `아래 홍보 글에 어울리는 사진·동영상을 AI 도구로 만들 수 있도록 프롬프트를 작성해 주세요.

- 주제: ${topic}
- 글 내용: ${String(context || '').slice(0, 1500)}

[응답 JSON 형식]
{
  "photos": [{ "title": "어떤 사진인지 한국어 한 줄", "prompt": "English image prompt" }],
  "video": { "title": "영상 콘셉트 한국어 한 줄", "duration": "8초", "scenes": ["0~3초: ...", "3~6초: ...", "6~8초: ..."], "caption": "한국어 자막", "prompt": "English video prompt" }
}

[작성 규칙]${MEDIA_RULES.replace(/media\./g, '')}
- 매번 조금씩 다른 장면·구도로 제안할 것.`;
    const res = await call({ prompt, systemInstruction, responseJson: true, task: 'media_prompts', timeoutMs: 60000 });
    const m = normalizeMedia(res.media || res);
    if (!m) throw new Error('프롬프트를 만들지 못했어요. 다시 눌러 주세요.');
    return m;
  }

  /* ---------- SNS / 블로그 자동 업로드 웹훅 연동 ---------- */
  const SNS_KEY = 'wd_sns_cfg';
  function getSnsConfig() {
    try {
      const raw = localStorage.getItem(SNS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        instaWebhookUrl: String(parsed.instaWebhookUrl || '').trim(),
        blogWebhookUrl: String(parsed.blogWebhookUrl || '').trim(),
      };
    } catch (e) {
      return { instaWebhookUrl: '', blogWebhookUrl: '' };
    }
  }
  function saveSnsConfig({ instaWebhookUrl = '', blogWebhookUrl = '' } = {}) {
    const clean = {
      instaWebhookUrl: String(instaWebhookUrl || '').trim(),
      blogWebhookUrl: String(blogWebhookUrl || '').trim(),
    };
    localStorage.setItem(SNS_KEY, JSON.stringify(clean));
    return clean;
  }

  async function publishSocialPost({ channel, payload }) {
    const cfg = getSnsConfig();
    const url = channel === 'instagram' ? cfg.instaWebhookUrl : cfg.blogWebhookUrl;
    if (!url) {
      throw new Error(`${channel === 'instagram' ? '인스타그램' : '블로그'} 자동 업로드 웹훅 URL이 설정되지 않았습니다. [SNS 연동 설정]에서 등록하거나, 아래 [원클릭 복사]를 이용해 주세요.`);
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctl.signal,
        body: JSON.stringify({ channel, source: 'wooridoori-dms', createdAt: WD.now?.() || new Date().toISOString(), ...payload }),
      });
      if (!res.ok) throw new Error(`업로드 웹훅 응답 오류 (${res.status})`);
      return await res.json().catch(() => ({ ok: true }));
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('자동 업로드 웹훅 응답 시간이 초과되었습니다.');
      if (err instanceof TypeError) throw new Error('웹훅 URL 연결 또는 CORS 오류가 발생했습니다. 엔드포인트 CORS 설정을 확인해 주세요.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function openSnsSettingsModalBase(onSaved) {
    const cfg = getSnsConfig();
    return WD.ui.modal({
      title: '인스타 · 블로그 자동 업로드 연동 설정',
      okText: '저장',
      size: 'md',
      body: `
        <div class="alert alert-info slim">
          ${icon('info')}
          <span>Make · Zapier · n8n 또는 자체 서버/Meta Graph API 프록시 웹훅 URL을 등록하면 생성된 글을 원클릭으로 자동 발행할 수 있습니다. (미등록 시 원클릭 복사 + 채널 열기 지원)</span>
        </div>
        <label class="fld">
          <span>인스타그램 자동 업로드 웹훅 / Meta 프록시 URL</span>
          <input type="url" data-s-insta value="${esc(cfg.instaWebhookUrl)}" placeholder="https://hook.eu2.make.com/... 또는 프록시 URL">
        </label>
        <label class="fld">
          <span>블로그 자동 업로드 웹훅 URL (Make / n8n / 자체 서버)</span>
          <input type="url" data-s-blog value="${esc(cfg.blogWebhookUrl)}" placeholder="https://hook.eu2.make.com/... 또는 https://your-server/publish">
        </label>
        <div class="row gap-s wrap mt-s">
          <a class="btn sm ghost" href="https://www.make.com/en/register" target="_blank" rel="noopener noreferrer">${icon('link')} Make 웹훅 바로 만들기</a>
          <a class="btn sm ghost" href="https://developers.facebook.com/apps/" target="_blank" rel="noopener noreferrer">${icon('link')} Meta(인스타) 앱 콘솔</a>
          <button type="button" class="btn sm ghost" data-s-test="instagram">${icon('send')} 인스타 웹훅 테스트</button>
          <button type="button" class="btn sm ghost" data-s-test="blog">${icon('send')} 블로그 웹훅 테스트</button>
          <span class="tiny muted" data-s-stat></span>
        </div>
        <p class="tiny muted mt-s">웹훅 호출 시 <code>{ channel, title, caption, hashtags, html, imageUrl, tags }</code> JSON이 POST로 전송됩니다.</p>
      `,
      onOk: (w) => {
        const saved = saveSnsConfig({
          instaWebhookUrl: w.querySelector('[data-s-insta]').value,
          blogWebhookUrl: w.querySelector('[data-s-blog]').value,
        });
        WD.ui.toast('SNS 연동 설정을 저장했습니다.');
        onSaved && onSaved(saved);
      },
    });
  }

  function openSnsSettingsModalWithEvents(onSaved) {
    const m = openSnsSettingsModalBase(onSaved);
    const el = m.el;
    const stat = el.querySelector('[data-s-stat]');
    el.querySelectorAll('[data-s-test]').forEach((b) => b.addEventListener('click', async () => {
      const ch = b.dataset.sTest;
      const instaUrl = el.querySelector('[data-s-insta]').value.trim();
      const blogUrl = el.querySelector('[data-s-blog]').value.trim();
      saveSnsConfig({ instaWebhookUrl: instaUrl, blogWebhookUrl: blogUrl });
      b.disabled = true;
      stat.textContent = '웹훅 테스트 전송 중…';
      try {
        await publishSocialPost({
          channel: ch,
          payload: {
            test: true,
            title: '우리두리 DMS 웹훅 연결 테스트',
            caption: '우리두리사회적협동조합 DMS 웹훅 테스트 메시지입니다.',
            hashtags: ['#우리두리사회적협동조합', '#테스트'],
            html: '<p>우리두리사회적협동조합 DMS 웹훅 테스트 본문입니다.</p>',
            tags: ['테스트'],
          },
        });
        stat.textContent = `${ch === 'instagram' ? '인스타' : '블로그'} 웹훅 테스트 성공`;
        WD.ui.toast('웹훅 테스트 전송에 성공했습니다.');
      } catch (err) {
        stat.textContent = err.message;
        WD.ui.toast(err.message, 'error');
      } finally {
        b.disabled = false;
      }
    }));
    return m;
  }

  WD.gemini = {
    MODELS,
    DEFAULT_MODEL,
    GeminiConfigError,
    getConfig,
    saveConfig,
    clearConfig,
    getStatus,
    call,
    extractPlainText,
    analyzeDocument,
    generateDraft,
    buildCompanyContext,
    chat,
    autoCreateDocContent,
    generateSocialPost,
    generateMediaPrompts,
    generateSocialFast,
    getSnsConfig,
    saveSnsConfig,
    // 인스타는 우리두리 SNS 봇(WD.sns)으로 게시, 블로그는 반자동(복사 + 글쓰기 열기)
    publishSocialPost: (o) => (WD.sns ? WD.sns.publishDraft(o) : publishSocialPost(o)),
    openSnsSettingsModal: (cb) => (WD.sns ? WD.sns.openSettings(cb) : openSnsSettingsModalWithEvents(cb)),
    testConnection,
    openSettingsModal,
  };
})();
