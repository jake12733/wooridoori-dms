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
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (기본 · 균형)' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon (추론 · 문서 작성)' },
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
    const mode = src.mode === 'proxy' || (!src.apiKey && src.proxyUrl) ? 'proxy' : 'direct';
    return {
      mode,
      apiKey: String(src.apiKey || '').trim(),
      proxyUrl: String(src.proxyUrl || '').trim(),
      model: MODELS.some((m) => m.id === src.model) ? src.model : DEFAULT_MODEL,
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
    const configured = cfg.mode === 'proxy' ? !!cfg.proxyUrl : !!cfg.apiKey;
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
    return JSON.parse(cleaned);
  }

  function formatApiError(status, detail) {
    if (status === 400) return `요청 형식 또는 모델 설정 오류입니다. (${detail || 'Bad Request'})`;
    if (status === 401 || status === 403) return 'Gemini API 키가 유효하지 않거나 권한이 없습니다. [AI 설정]에서 키를 확인해 주세요.';
    if (status === 404) return '요청한 Gemini 모델 또는 프록시 경로를 찾을 수 없습니다.';
    if (status === 429) return 'Gemini API 호출 할당량(Rate Limit)을 초과했습니다. 잠시 후 다시 시도해 주세요.';
    if (status >= 500) return 'Gemini API 서버에 일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
    return `Gemini API 오류 (${status}): ${detail || '알 수 없는 오류'}`;
  }

  async function call({ prompt, systemInstruction = '', responseJson = false, task = 'generate', payload = null, timeoutMs = 30000 }) {
    const cfg = getConfig();
    if (cfg.mode === 'proxy' && !cfg.proxyUrl) {
      throw new GeminiConfigError('프록시 엔드포인트 URL이 설정되지 않았습니다. [AI 설정]에서 주소를 입력해 주세요.');
    }
    if (cfg.mode === 'direct' && !cfg.apiKey) {
      throw new GeminiConfigError('Gemini API 키가 설정되지 않았습니다. [AI 설정]에서 키를 입력해 주세요.');
    }

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);

    try {
      let res;
      if (cfg.mode === 'proxy') {
        res = await fetch(cfg.proxyUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctl.signal,
          body: JSON.stringify({
            model: cfg.model,
            prompt,
            systemInstruction,
            responseJson,
            task,
            payload,
          }),
        });
      } else {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
        const body = {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            ...(responseJson ? { responseMimeType: 'application/json' } : {}),
          },
        };
        if (systemInstruction) {
          body.systemInstruction = { parts: [{ text: systemInstruction }] };
        }
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cfg.apiKey,
          },
          signal: ctl.signal,
          body: JSON.stringify(body),
        });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || data?.message || res.statusText;
        throw new Error(formatApiError(res.status, msg));
      }

      const text =
        data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ||
        data?.text ||
        data?.result ||
        '';
      if (!text.trim()) throw new Error('Gemini API로부터 유효한 응답 텍스트를 받지 못했습니다.');

      return responseJson ? parseJsonResponse(text) : text.trim();
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('Gemini API 응답 시간이 초과되었습니다. 네트워크 상태를 확인해 주세요.');
      if (err instanceof GeminiConfigError) throw err;
      if (err instanceof TypeError) throw new Error('네트워크 오류 또는 CORS 차단으로 Gemini API에 연결할 수 없습니다.');
      throw err;
    } finally {
      clearTimeout(timer);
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
              <input type="password" data-gkey value="${esc(cfg.apiKey)}" placeholder="AIza... (Google AI Studio에서 발급)" autocomplete="off" style="flex:1">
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
    testConnection,
    openSettingsModal,
  };
})();
