/* =========================================================================
 * 한 줄 문서 AI (DocAI) — "프롬프트 한 줄로 서류 수정 · 신규 생성 · 자동 검토"
 * -------------------------------------------------------------------------
 * 5개 스킬 모듈
 *   ① router   : 한 줄 의도(EDIT/CREATE/REVIEW) 판별 + 대상 문서·양식 자동 연결
 *   ② profile  : 조합 표준 양식·규정 매핑 (공식 기관명, 사업 유형, 필수 항목, 문체)
 *   ③ parse    : PDF·엑셀·워드·한글·스캔 → 구조 텍스트, 수정/신규 초안 생성
 *   ④ review   : 수정 전·후 Diff + 코드 검증(합계·날짜·요일·필수값·개인정보) + AI 정성 검토
 *   ⑤ jobs     : 원본 보존 버전 관리 · 검토 필요/승인 완료 상태 · 감사 로그
 *
 * AI 엔진 역할 분담 (Anthropic Claude API)
 *   light = Haiku  (분류·라우팅·경량 체크) / main = Sonnet (작성·수정·검토) / heavy = Opus (다중 문서 교차검토·고난도)
 *   조합 규정·양식 가이드는 system 블록 앞쪽에 고정 + cache_control(ephemeral) → Prompt Caching
 *   Claude 미연결 시 내장 Gemini(WD.gemini)로 자동 대체 실행
 * 문서 파싱: 프록시에 UPSTAGE_API_KEY가 있으면 Upstage Document Parse, 없으면 브라우저(PDF.js·SheetJS·mammoth)
 * 검색: 브라우저 TF-IDF(한글 2-gram) — 운영 전환 시 Supabase + pgvector (docs/DOCAI.md)
 * 키 보안: 코드에 키 없음. 권장 = workers/docai-proxy.js(Cloudflare Worker)에 Secret 보관
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const CFG_KEY = 'wd_docai_cfg';
  const DEFAULT_MODELS = { light: 'claude-haiku-5-5', main: 'claude-sonnet-5-5', heavy: 'claude-opus-5-5' };
  const TIER_LABEL = { light: 'Haiku · 분류·경량 체크', main: 'Sonnet · 작성·수정·검토', heavy: 'Opus · 교차검토·고난도' };
  // 대략 비용 (USD / 1M tokens) — 화면 참고용
  const PRICE = { light: [0.1, 0.5], main: [2, 10], heavy: [4, 20] };
  const INTENT_LABEL = { EDIT: '수정', CREATE: '신규 작성', REVIEW: '검토' };
  const JOB_STATUS = { REVIEW_NEEDED: ['검토 필요', 'tag warn'], APPLIED: ['승인·적용 완료', 'tag ok'], REJECTED: ['반려', 'tag danger'], REVIEWED: ['검토 완료', 'tag ok'], SUPERSEDED: ['이어서 수정됨', 'tag'], REVERTED: ['되돌림', 'tag'] };
  const DEFAULT_LIMITS = { staff: 40, manager: 60, top: 0 }; // 하루 실행 횟수 (0 = 무제한)

  const esc = (s) => (WD.esc ? WD.esc(s) : String(s ?? ''));
  const clone = (x) => JSON.parse(JSON.stringify(x));

  /* =====================================================================
   * ② 조합 표준 양식·규정 프로필
   * ===================================================================== */
  const DEFAULT_PROFILE = {
    orgName: '우리두리사회적협동조합',
    orgShort: '우리두리',
    wrongNames: ['우리두리협동조합', '우리두리 협동조합', '우리두리사회적 협동조합', '우리두리 사회적협동조합', '우리두리 사회적 협동조합', '우리두리사협'],
    businessTypes: ['공유학교', '방과후·교육 프로그램', '지역 협력사업', '정산·회계', '홍보', '인사·행정'],
    style: [
      '기관명은 공식 명칭 "우리두리사회적협동조합"으로 표기한다.',
      '공문·보고서는 개조식("~함", "~임") 또는 경어체("~합니다") 중 한 가지로 문서 전체를 통일한다.',
      '날짜는 "2026. 12. 10.(목)" 또는 "2026-12-10" 중 한 형식으로 통일하고, 요일을 쓰면 실제 요일과 일치해야 한다.',
      '금액은 천 단위 쉼표와 "원"을 붙인다. (예: 1,250,000원) 합계·소계는 세부 항목의 합과 일치해야 한다.',
      '아동·학부모 개인정보(실명, 연락처, 주민등록번호, 학교·반)는 쓰지 않거나 마스킹한다.',
      '주어지지 않은 수치·일정·실적은 지어내지 않고 [확인 필요]로 남긴다.',
    ],
    docTypes: {
      '결과보고서': ['사업명', '운영 기간', '장소', '참여 인원', '운영 내용', '성과', '예산 집행', '향후 계획'],
      '공문·안내문': ['수신', '제목', '일시', '장소', '내용', '문의'],
      '가정통신문': ['제목', '일시', '내용', '문의'],
      '회의록': ['일시', '장소', '참석자', '안건', '논의 내용', '결정 사항'],
      '사업계획서': ['사업명', '사업 목적', '추진 기간', '대상', '추진 내용', '예산', '기대 효과'],
      '정산서': ['사업명', '정산 기간', '예산액', '집행액', '잔액', '증빙'],
      '일정표': ['일자', '시간', '프로그램', '담당', '장소'],
      '기안서': ['제목', '목적', '내용', '소요 예산', '붙임'],
    },
    engine: { proxyUrl: '', models: { ...DEFAULT_MODELS }, upstage: true },
    limits: { ...DEFAULT_LIMITS },
    updatedAt: null,
  };
  // 문서 유형 판별 키워드
  const DOCTYPE_HINTS = [
    ['결과보고서', /결과\s*보고|운영\s*보고|실적\s*보고|보고서/],
    ['정산서', /정산|집행\s*내역|지출\s*내역|예산\s*집행표/],
    ['일정표', /일정표|시간표|일정\s*표|스케줄|운영\s*일정/],
    ['회의록', /회의록|회의\s*결과|총회|이사회/],
    ['사업계획서', /사업\s*계획|운영\s*계획|추진\s*계획|계획서|제안서/],
    ['가정통신문', /가정\s*통신|학부모\s*안내/],
    ['공문·안내문', /공문|안내문|안내\s*공문|협조\s*요청|공지/],
    ['기안서', /기안|품의/],
  ];
  // 필수 항목 동의어
  const FIELD_SYN = {
    '참여 인원': ['참여인원', '참가인원', '참여자', '인원'], '운영 기간': ['운영기간', '사업기간', '기간', '일시', '운영일'],
    '예산 집행': ['예산', '집행', '정산', '지출'], '향후 계획': ['향후', '개선', '계획'], '운영 내용': ['운영내용', '주요 내용', '프로그램', '내용'],
    '일시': ['일시', '일자', '날짜', '기간', '시간'], '문의': ['문의', '연락처', '담당', '전화'], '수신': ['수신', '받는', '귀하', '귀중'],
    '참석자': ['참석', '출석'], '결정 사항': ['결정', '의결', '결론'], '논의 내용': ['논의', '토의', '협의'], '사업 목적': ['목적', '필요성', '배경'],
    '추진 기간': ['기간', '일정'], '추진 내용': ['추진', '세부', '내용'], '기대 효과': ['기대', '효과'], '정산 기간': ['기간'],
    '예산액': ['예산'], '집행액': ['집행', '지출', '사용'], '잔액': ['잔액', '잔여', '반납'], '증빙': ['증빙', '영수증', '첨부', '붙임'],
    '일자': ['일자', '날짜', '일시', '월', '일'], '담당': ['담당', '강사', '선생님'], '소요 예산': ['예산', '비용', '금액'], '붙임': ['붙임', '첨부'],
  };

  function profile() {
    const p = WD.db?.docaiProfile;
    if (!p) return clone(DEFAULT_PROFILE);
    return { ...clone(DEFAULT_PROFILE), ...clone(p), limits: { ...DEFAULT_LIMITS, ...(p.limits || {}) }, engine: { ...DEFAULT_PROFILE.engine, ...(p.engine || {}), models: { ...DEFAULT_MODELS, ...(p.engine?.models || {}) } } };
  }
  function saveProfile(patch) {
    WD.blockPreview();
    const u = WD.auth.current();
    if (!WD.isTop(u)) throw new Error('조합 표준 양식·규정은 대표·관리자만 수정할 수 있습니다.');
    return WD.tx((db) => {
      const cur = db.docaiProfile || clone(DEFAULT_PROFILE);
      db.docaiProfile = { ...cur, ...patch, engine: { ...(cur.engine || DEFAULT_PROFILE.engine), ...(patch.engine || {}) }, updatedAt: WD.now(), updatedBy: u.id };
      WD.audit('AI_PROFILE', { type: 'docai', name: '조합 표준 양식·규정' }, '한 줄 문서 AI 규정·엔진 설정 변경');
      return db.docaiProfile;
    });
  }
  /** 프롬프트 캐시 대상: 매 요청 동일한 조합 규정 블록 (앞쪽 고정) */
  function profileBlock(p = profile()) {
    const types = Object.entries(p.docTypes || {}).map(([k, v]) => `- ${k}: ${v.join(', ')}`).join('\n');
    return `# ${p.orgName} 문서 표준 (조합 규정·양식 가이드)
공식 기관명: ${p.orgName} (약칭 "${p.orgShort}"은 내부 메모에서만)
잘못된 기관명 표기(사용 금지): ${(p.wrongNames || []).join(', ')}
사업 유형: ${(p.businessTypes || []).join(', ')}

## 문체·표기 규칙
${(p.style || []).map((s, i) => `${i + 1}. ${s}`).join('\n')}

## 문서 유형별 필수 기재 항목
${types}

## 공통 작업 원칙
- 너는 ${p.orgName}의 행정 문서 전담 AI다. 한국어 공문서 표준에 맞게 정확하게 쓴다.
- 기존 양식(표 구조, 제목 체계, 항목 순서)은 요청이 없는 한 바꾸지 않는다.
- 요청받지 않은 수치·날짜·이름은 바꾸지 않는다. 주어지지 않은 사실은 지어내지 말고 [확인 필요]로 표시한다.
- HTML을 출력할 때는 <h1>~<h3>, <p>, <ul>, <ol>, <li>, <strong>, <em>, <table>, <thead>, <tbody>, <tr>, <th>, <td>, <br>만 쓴다. 스크립트·스타일·마크다운 코드블록은 쓰지 않는다.
- [시스템 실제 데이터]가 주어지면 인원·금액·날짜는 반드시 그 값을 쓴다. [근거 규정]이 주어지면 관련 판단에 "근거: 문서명 > 조항"을 붙인다.${lessonBlock()}`;
  }
  /** ⑤ 교정 학습: 반려 사유·후속 수정에서 모은 '반복 금지' 사례 (대표가 설정에서 켜고 끔) */
  function lessonBlock() {
    const ls = (WD.db?.docaiLessons || []).filter((l) => l.active).slice(0, 20);
    const gl = WD.docai?.glossaryBlock ? WD.docai.glossaryBlock() : ''; // ⑥ 용어집 (docai-learn.js)
    if (!ls.length) return gl;
    return `\n\n## 우리 조합 교정 노트 (과거에 지적받은 점, 반복 금지)\n${ls.map((l) => `- ${l.docType ? `[${l.docType}] ` : ''}${l.text}`).join('\n')}` + gl;
  }
  function addLesson({ text, docType = null, prompt = '', source = '반려', active = true }) {
    text = String(text || '').trim(); if (text.length < 3) return;
    WD.tx((db) => { db.docaiLessons = db.docaiLessons || []; if (db.docaiLessons.some((l) => l.text === text)) return; db.docaiLessons.unshift({ id: WD.uid('les'), text: text.slice(0, 200), docType, prompt: prompt.slice(0, 120), source, active, at: WD.now(), by: WD.auth.currentRaw()?.id || null }); if (db.docaiLessons.length > 200) db.docaiLessons.length = 200; });
  }

  /* =====================================================================
   * AI 엔진 설정 · 호출 (Claude 역할별 라우팅 + Prompt Caching + Gemini 대체)
   * ===================================================================== */
  function readStore(s) { try { return JSON.parse(s.getItem(CFG_KEY) || 'null'); } catch (e) { return null; } }
  function getEngine() {
    const env = window.WD_DOCAI_CONFIG || null;
    const local = readStore(sessionStorage) || readStore(localStorage) || {};
    const p = profile();
    const proxyUrl = String(env?.proxyUrl || local.proxyUrl || p.engine?.proxyUrl || '').trim().replace(/\/+$/, '');
    const apiKey = String(env?.apiKey || local.apiKey || '').trim();
    const models = { ...DEFAULT_MODELS, ...(p.engine?.models || {}), ...(local.models || {}), ...(env?.models || {}) };
    const mode = proxyUrl ? 'proxy' : apiKey ? 'direct' : 'fallback';
    return { mode, proxyUrl, apiKey, models, upstage: mode === 'proxy' && p.engine?.upstage !== false, version: env?.anthropicVersion || local.anthropicVersion || '2023-06-01', persist: readStore(localStorage) ? 'local' : 'session' };
  }
  function saveLocalEngine({ apiKey = '', proxyUrl = '', persist = 'session' } = {}) {
    sessionStorage.removeItem(CFG_KEY); localStorage.removeItem(CFG_KEY);
    const v = JSON.stringify({ apiKey: apiKey.trim(), proxyUrl: proxyUrl.trim() });
    if (apiKey.trim() || proxyUrl.trim()) (persist === 'local' ? localStorage : sessionStorage).setItem(CFG_KEY, v);
  }
  function engineLabel(e = getEngine()) {
    if (e.mode === 'proxy') return `Claude 연결됨 (프록시 · ${e.models.main})${e.upstage ? ' + Upstage 파싱' : ''}`;
    if (e.mode === 'direct') return `Claude 연결됨 (이 브라우저 키 · ${e.models.main})`;
    return '내장 Gemini로 대체 실행 중 (Claude 미연결)';
  }

  function parseJson(text) {
    if (text && typeof text === 'object') return text;
    const c = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try { return JSON.parse(c); } catch (e) {
      const s = c.indexOf('{'), en = c.lastIndexOf('}');
      if (s >= 0 && en > s) { try { return JSON.parse(c.slice(s, en + 1)); } catch (e2) { /* fallthrough */ } }
      throw new Error('AI 응답을 JSON으로 해석하지 못했습니다. 다시 시도해 주세요.');
    }
  }
  function apiErr(status, msg) {
    if (status === 401 || status === 403) return `Claude API 인증 실패(${status}) — 키 또는 프록시 허용 도메인을 확인하세요.`;
    if (status === 404) return `Claude 모델 또는 프록시 경로를 찾을 수 없습니다. (${msg || ''})`;
    if (status === 429) return 'Claude API 사용량 한도를 초과했습니다. 잠시 후 다시 시도하세요.';
    if (status === 529 || status >= 500) return 'Claude API 서버가 일시적으로 혼잡합니다. 잠시 후 다시 시도하세요.';
    return `Claude API 오류 (${status}): ${msg || '알 수 없는 오류'}`;
  }

  /**
   * 역할별 LLM 호출
   * @param {object} o tier('light'|'main'|'heavy'), cached(규정 블록, 캐시), system, prompt, json, maxTokens, images[{media_type,data}]
   * @returns {Promise<{text, data, model, engine, tier, ms, usage}>}
   */
  /** Claude Messages API 원형 호출 (에이전트 도구 호출용) */
  async function claudeFetch(body, timeoutMs = 120000) {
    const e = getEngine();
    if (e.mode === 'fallback') throw new Error('Claude 미연결');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = e.mode === 'proxy'
        ? await fetch(`${e.proxyUrl}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal })
        : await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-api-key': e.apiKey, 'anthropic-version': e.version, 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { const er = new Error(apiErr(res.status, data?.error?.message)); er.status = res.status; throw er; }
      return data;
    } finally { clearTimeout(timer); }
  }

  async function llm({ tier = 'main', cached = profileBlock(), system = '', prompt = '', json = false, maxTokens = 4096, images = [], timeoutMs = 120000, useTuned = true }) {
    const e = getEngine();
    const t0 = performance.now();
    const fin = (text, model, engine, usage = null) => {
      const out = { text: typeof text === 'string' ? text : JSON.stringify(text), model, engine, tier, ms: Math.round(performance.now() - t0), usage };
      if (json) out.data = parseJson(text);
      return out;
    };
    const jsonNote = json ? '\n\n반드시 설명 없이 JSON 객체 하나만 출력하세요.' : '';
    // ④ 파인튜닝 모델: 켜져 있으면 작성·수정(main)은 튜닝 모델로 먼저 시도 → 실패하면 기본 모델 (검토·분류는 기본 모델 유지)
    if (useTuned && tier === 'main' && !images.length && WD.docai?.tunedActive?.()) {
      try { const r = await WD.docai.tunedCall({ system: `${cached}\n\n${system}`, prompt: prompt + jsonNote, json, maxTokens, timeoutMs }); return fin(r.text, r.model, 'tuned'); }
      catch (err) { console.warn('[docai] 튜닝 모델 실패 → 기본 모델', err); }
    }
    if (e.mode !== 'fallback') {
      const model = e.models[tier] || DEFAULT_MODELS[tier];
      const body = {
        model,
        max_tokens: maxTokens,
        system: [
          { type: 'text', text: cached, cache_control: { type: 'ephemeral' } },
          ...(system ? [{ type: 'text', text: system }] : []),
        ],
        messages: [{ role: 'user', content: [...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } })), { type: 'text', text: prompt + jsonNote }] }],
      };
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = e.mode === 'proxy'
          ? await fetch(`${e.proxyUrl}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal })
          : await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-api-key': e.apiKey, 'anthropic-version': e.version, 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { const er = new Error(apiErr(res.status, data?.error?.message)); er.status = res.status; throw er; }
        const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
        if (!text) throw new Error('Claude가 빈 응답을 반환했습니다.');
        return fin(text, data.model || model, e.mode === 'proxy' ? 'claude-proxy' : 'claude-direct', data.usage || null);
      } catch (err) {
        if (err.name === 'AbortError') throw new Error('Claude 응답 시간이 초과되었습니다. 문서가 너무 길면 범위를 나눠 요청하세요.');
        // 네트워크·일시 오류면 내장 Gemini로 대체 (인증 오류는 그대로 표시)
        if (!(err instanceof TypeError) && ![429, 500, 502, 503, 529].includes(err.status)) throw err;
        if (!WD.gemini?.call) throw err;
        console.warn('[docai] Claude 호출 실패 → 내장 Gemini 대체', err);
      } finally { clearTimeout(timer); }
    }
    if (!WD.gemini?.call) throw new Error('AI 엔진이 연결되지 않았습니다. [엔진·양식 설정]에서 Claude 프록시를 연결하세요.');
    const parts = [...images.map((im) => ({ inlineData: { mimeType: im.media_type, data: im.data } })), { text: prompt + jsonNote }];
    // 내장 AI 분당 할당량 초과(429)면 잠시 기다렸다가 최대 2번 다시 시도
    let r; for (let a = 0; ; a++) {
      try { r = await WD.gemini.call({ contents: [{ role: 'user', parts }], prompt, systemInstruction: `${cached}\n\n${system}`, responseJson: json, returnMeta: true, task: `docai_${tier}`, thinking: tier === 'heavy', timeoutMs }); break; }
      catch (err) { if (a >= 2 || !/할당량|Rate Limit|429|RESOURCE_EXHAUSTED/i.test(err.message || '')) throw err; await new Promise((res) => setTimeout(res, 12000 * (a + 1))); }
    }
    return fin(r.text, r.model || 'gemini', 'gemini-fallback');
  }

  /* =====================================================================
   * 텍스트 · 표 유틸
   * ===================================================================== */
  const SAFE_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'BR', 'SPAN', 'DIV', 'BLOCKQUOTE', 'HR', 'A', 'SUB', 'SUP', 'CAPTION']);
  function sanitizeHtml(html) {
    const doc = new DOMParser().parseFromString(`<div>${String(html || '')}</div>`, 'text/html');
    const walk = (n) => {
      [...n.children].forEach((c) => {
        if (!SAFE_TAGS.has(c.tagName)) {
          if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'IMG', 'VIDEO', 'AUDIO'].includes(c.tagName)) { c.remove(); return; }
          const frag = document.createDocumentFragment(); while (c.firstChild) frag.appendChild(c.firstChild); walk({ children: [...frag.children] }); c.replaceWith(frag); return;
        }
        [...c.attributes].forEach((a) => { const k = a.name.toLowerCase(); if (!['colspan', 'rowspan', 'href', 'class'].includes(k) || (k === 'href' && /^\s*(javascript|data):/i.test(a.value))) c.removeAttribute(a.name); });
        if (c.tagName === 'A') { c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
        walk(c);
      });
    };
    const root = doc.body.firstElementChild; walk(root);
    return root.innerHTML.trim();
  }
  function stripFences(s) { return String(s || '').replace(/^```(?:html|json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim(); }
  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(`<div>${String(html || '')}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    root.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
    root.querySelectorAll('p,h1,h2,h3,h4,li,tr,div,table,blockquote').forEach((b) => b.append('\n'));
    root.querySelectorAll('td,th').forEach((b) => b.append(' | '));
    return (root.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }
  /** HTML → LLM용 마크다운 근사 (표 구조 보존) */
  function htmlToMarkdown(html) {
    const doc = new DOMParser().parseFromString(`<div>${String(html || '')}</div>`, 'text/html');
    const out = [];
    const txt = (n) => (n.textContent || '').replace(/\s+/g, ' ').trim();
    const rec = (n) => {
      [...n.children].forEach((c) => {
        const t = c.tagName;
        if (/^H[1-4]$/.test(t)) out.push(`${'#'.repeat(+t[1])} ${txt(c)}`);
        else if (t === 'TABLE') { const rows = [...c.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => txt(td).replace(/\|/g, '/'))); if (rows.length) { out.push(`| ${rows[0].join(' | ')} |`, `|${rows[0].map(() => '---').join('|')}|`, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`)); } }
        else if (t === 'UL' || t === 'OL') [...c.children].forEach((li, i) => out.push(`${t === 'OL' ? `${i + 1}.` : '-'} ${txt(li)}`));
        else if (t === 'P' || t === 'BLOCKQUOTE') { const s = txt(c); if (s) out.push(s); }
        else if (t === 'DIV' || t === 'SECTION') rec(c);
        else { const s = txt(c); if (s) out.push(s); }
      });
    };
    rec(doc.body.firstElementChild);
    return out.join('\n');
  }
  function htmlTables(html) {
    const doc = new DOMParser().parseFromString(`<div>${String(html || '')}</div>`, 'text/html');
    return [...doc.querySelectorAll('table')].map((t) => [...t.querySelectorAll('tr')].map((tr) => {
      const row = []; [...tr.children].forEach((td) => { const span = Math.min(+td.getAttribute('colspan') || 1, 20); row.push((td.textContent || '').replace(/\s+/g, ' ').trim()); for (let i = 1; i < span; i++) row.push(''); }); return row;
    }));
  }
  const colName = (i) => (WD.editors?.sheet?.colName ? WD.editors.sheet.colName(i) : (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26)));
  function cellRef(ref) { const m = /^([A-Z]+)(\d+)$/i.exec(String(ref || '').trim()); if (!m) return null; let c = 0; for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64); return { r: +m[2] - 1, c: c - 1 }; }
  function sheetAoa(xws, computed = true) {
    if (computed && WD.editors?.sheet?.evaluateSheet) { try { return WD.editors.sheet.evaluateSheet(xws).map((r) => r.map((v) => (v == null ? '' : String(v)))); } catch (e) { /* raw */ } }
    const rows = xws?.rows || {}; let maxR = -1, maxC = -1;
    Object.keys(rows).forEach((ri) => { if (ri === 'len') return; Object.keys(rows[ri].cells || {}).forEach((ci) => { if ((rows[ri].cells[ci].text ?? '') !== '') { maxR = Math.max(maxR, +ri); maxC = Math.max(maxC, +ci); } }); });
    const aoa = []; for (let r = 0; r <= maxR; r++) { const row = []; for (let c = 0; c <= maxC; c++) row.push(String(rows[r]?.cells?.[c]?.text ?? '')); aoa.push(row); }
    return aoa;
  }
  /** 시트 → 셀 주소가 보이는 마크다운 (LLM이 셀 단위로 패치할 수 있게) */
  function sheetToMarkdown(data, maxRows = 120) {
    return (data || []).slice(0, 5).map((xws, si) => {
      const raw = sheetAoa(xws, false); const val = sheetAoa(xws, true);
      if (!raw.length) return `### 시트: ${xws.name || 'Sheet' + (si + 1)}\n(빈 시트)`;
      const w = Math.max(...raw.map((r) => r.length));
      const head = `|   | ${Array.from({ length: w }, (_, i) => colName(i)).join(' | ')} |`;
      const body = raw.slice(0, maxRows).map((r, ri) => `| ${ri + 1} | ${Array.from({ length: w }, (_, ci) => { const t = r[ci] ?? ''; const v = val[ri]?.[ci] ?? ''; return String(t).startsWith('=') ? `${t} (=${v})` : String(t).replace(/\|/g, '/'); }).join(' | ')} |`);
      return `### 시트: ${xws.name || 'Sheet' + (si + 1)}\n${head}\n|---|${Array.from({ length: w }, () => '---').join('|')}|\n${body.join('\n')}${raw.length > maxRows ? `\n(이하 ${raw.length - maxRows}행 생략)` : ''}`;
    }).join('\n\n');
  }
  function aoaToSheet(aoa, name = 'Sheet1') {
    const rows = {}; aoa.forEach((r, ri) => { const cells = {}; r.forEach((v, ci) => { if (v !== '' && v != null) cells[ci] = { text: String(v) }; }); if (Object.keys(cells).length) rows[ri] = { cells }; });
    rows.len = Math.max(aoa.length + 30, 100);
    return { name, rows, merges: [], styles: [] };
  }
  function maskPII(s) {
    return String(s || '')
      .replace(/(\d{6})\s*-\s*([1-8])\d{6}/g, '$1-$2******')
      .replace(/\b(\d{4})[- ](\d{4})[- ](\d{4})[- ](\d{4})\b/g, '$1-****-****-$4');
  }
  function blobToBase64(blob) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); }); }

  /* =====================================================================
   * ① 라우터 스킬 — 의도 판별 + 대상 문서·양식 자동 연결 (+ 검색)
   * ===================================================================== */
  const INTENT_RE = {
    REVIEW: /(검토|점검|검수|검증|체크|확인해|맞는지|틀린\s*곳|틀린\s*데|오류|오탈자|누락|빠진|위반|대조|교차)/,
    EDIT: /(수정|고쳐|고치|바꿔|바꾸|변경|교체|반영|업데이트|정정|추가해|넣어|삭제|지워|빼\s*줘|빼고|늘려|줄여|옮겨|맞춰|다듬어|보완해)/,
    CREATE: /(작성|만들어|만들|생성|초안|새로|신규|써\s*줘|써줘|기안해|뽑아)/,
  };
  const CROSS_RE = /(대조|비교|교차|일치하는지|서로\s*맞는지|두\s*문서|양쪽)/;

  function grams(s) {
    const out = []; const words = String(s || '').toLowerCase().match(/[가-힣]+|[a-z0-9]+/g) || [];
    words.forEach((w) => { if (/^[가-힣]+$/.test(w)) { if (w.length === 1) return; for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2)); } else if (w.length > 1) out.push(w); });
    return out;
  }
  function docPlain(d, max = 1500) {
    const v = WD.latest(d.id); const c = v?.content;
    if (d.kind === 'doc' && typeof c === 'string') return htmlToText(c).slice(0, max);
    if (d.kind === 'sheet' && Array.isArray(c)) return sheetAoa(c[0] || {}, false).slice(0, 40).map((r) => r.join(' ')).join('\n').slice(0, max);
    return c?.name || '';
  }
  let idxCache = null;
  function searchIndex() {
    const docs = WD.api?.documents?.visible ? WD.api.documents.visible() : [];
    const key = `${docs.length}:${docs.reduce((m, d) => (d.updatedAt > m ? d.updatedAt : m), '')}`;
    if (idxCache?.key === key) return idxCache;
    const items = docs.map((d) => {
      const tf = new Map(); const add = (s, w) => grams(s).forEach((g) => tf.set(g, (tf.get(g) || 0) + w));
      add(d.title, 4); add((d.tags || []).join(' '), 2); add(d.memo, 1.5); add(WD.folderPath(d.folderId), 1); add(docPlain(d), 1);
      return { d, tf };
    });
    const df = new Map(); items.forEach((it) => it.tf.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1)));
    const N = items.length || 1;
    items.forEach((it) => { let n = 0; it.tf.forEach((v, g) => { const w = v * Math.log(1 + N / (df.get(g) || 1)); it.tf.set(g, w); n += w * w; }); it.norm = Math.sqrt(n) || 1; });
    idxCache = { key, items, df, N };
    return idxCache;
  }
  /** 과거 문서·양식 유사도 검색 (TF-IDF 코사인, 한글 2-gram) */
  function search(query, { limit = 5, exclude = [], kinds = null } = {}) {
    const idx = searchIndex(); const q = new Map();
    grams(query).forEach((g) => q.set(g, (q.get(g) || 0) + 1));
    let qn = 0; q.forEach((v, g) => { const w = v * Math.log(1 + idx.N / (idx.df.get(g) || 1)); q.set(g, w); qn += w * w; }); qn = Math.sqrt(qn) || 1;
    const now = Date.now(); const qg = [...q.keys()];
    // 제목 일치 가중치: 긴 본문 문서가 코사인 정규화로 밀리는 것 보정 (질의 2-gram 중 제목에 있는 비율 × 0.3)
    const titleHit = (d) => { if (!qg.length) return 0; const tg = new Set(grams(d.title)); return qg.filter((g) => tg.has(g)).length / qg.length; };
    return idx.items
      .filter((it) => !exclude.includes(it.d.id) && (!kinds || kinds.includes(it.d.kind)))
      .map((it) => { let dot = 0; q.forEach((w, g) => { const v = it.tf.get(g); if (v) dot += w * v; }); const ageDays = (now - new Date(it.d.updatedAt).getTime()) / 864e5; const score = dot / (qn * it.norm) + titleHit(it.d) * 0.3 + (it.d.status === 'APPROVED' ? 0.03 : 0) + Math.max(0, 0.03 - ageDays * 0.0005); return { doc: it.d, score: Math.round(score * 1000) / 1000 }; })
      .filter((r) => r.score > 0.02)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
  function detectDocType(text, p = profile()) {
    for (const [k, re] of DOCTYPE_HINTS) if (re.test(text) && p.docTypes[k]) return k;
    return Object.keys(p.docTypes).find((k) => text.includes(k.split('·')[0])) || null;
  }
  async function route({ prompt, targetId = null, targetIds = [], file = null, deep = false, forceIntent = null }) {
    const p = profile();
    targetIds = [...new Set([targetId, ...(targetIds || [])].filter(Boolean))];
    targetId = targetIds[0] || null;
    const hit = Object.fromEntries(Object.entries(INTENT_RE).map(([k, re]) => [k, re.test(prompt)]));
    let intent = null; let via = 'rule'; let confidence = 0.9;
    if (hit.REVIEW && !hit.EDIT && !hit.CREATE) intent = 'REVIEW';
    else if (hit.EDIT && !hit.CREATE) intent = 'EDIT';
    else if (hit.CREATE && !hit.EDIT) intent = (targetId || file) && !/(새로|신규|새\s*문서)/.test(prompt) ? 'EDIT' : 'CREATE';
    else if (hit.CREATE && hit.EDIT) { intent = /(새로|신규|새\s*문서|초안)/.test(prompt) ? 'CREATE' : 'EDIT'; confidence = 0.6; }
    else if (hit.REVIEW) { intent = 'REVIEW'; confidence = 0.7; }
    let docType = detectDocType(prompt, p);
    const calls = [];
    // (머신러닝) 규칙이 애매하면 승인 이력으로 학습한 자체 분류기 먼저 → 확신이 높으면 Haiku 호출 생략
    if ((!intent || confidence < 0.7 || (forceIntent && !docType)) && WD.docai?.mlRouteHint) {
      const m = WD.docai.mlRouteHint(prompt);
      if (m?.intent) { intent = m.intent.label; via = 'ml'; confidence = m.intent.p; }
      if (!docType && m?.docType && m.docType.p >= 0.6 && p.docTypes[m.docType.label]) docType = m.docType.label;
    }
    // 규칙으로 판단이 애매하면 Haiku(light)로 분류
    if ((!intent || confidence < 0.7) && (!forceIntent || !docType)) {
      const r = await llm({
        tier: 'light', json: true, maxTokens: 300,
        system: '너는 문서 작업 요청 분류기다.',
        prompt: `다음 한 줄 요청을 분류하라.\n요청: "${prompt}"\n대상 문서 지정: ${targetId ? '있음' : '없음'} / 첨부 파일: ${file ? file.name : '없음'}\n문서 유형 후보: ${Object.keys(p.docTypes).join(', ')}\nJSON: {"intent":"EDIT|CREATE|REVIEW","docType":"후보 중 하나 또는 null","reason":"한 줄"}`,
      });
      calls.push({ step: '① 라우팅', ...pick(r) });
      if (['EDIT', 'CREATE', 'REVIEW'].includes(r.data?.intent)) { intent = r.data.intent; via = 'ai'; confidence = 0.8; }
      if (!docType && p.docTypes[r.data?.docType]) docType = r.data.docType;
    }
    if (forceIntent) { intent = forceIntent; via = 'tool'; confidence = 1; }
    if (!intent) intent = targetId || file ? 'REVIEW' : 'CREATE';

    // 대상 연결
    let targets = []; let refs = []; let template = null;
    const visible = WD.api.documents.visible();
    targetIds.forEach((id) => { const d = visible.find((x) => x.id === id); if (d) targets.push({ doc: d, score: 1, via: '직접 지정(@)' }); });
    if (intent !== 'REVIEW' && targets.length > 1) { refs = targets.slice(1).map((t) => ({ ...t, via: '참고 문서(@)' })); targets = targets.slice(0, 1); }
    const quoted = (prompt.match(/["'“”‘’「『]([^"'“”‘’」』]{2,60})["'“”‘’」』]/) || [])[1];
    if (!targets.length && !file && intent !== 'CREATE') {
      if (quoted) { const d = visible.find((x) => x.title.includes(quoted.trim())); if (d) targets.push({ doc: d, score: 1, via: '제목 일치' }); }
      if (!targets.length) {
        const found = search(prompt, { limit: 3, kinds: ['doc', 'sheet', 'file'] });
        const take = intent === 'REVIEW' && CROSS_RE.test(prompt) ? found.filter((f) => f.score >= 0.08).slice(0, 2) : found.slice(0, 1).filter((f) => f.score >= 0.06);
        targets = take.map((f) => ({ ...f, via: `자동 검색 (유사도 ${f.score})` }));
      }
    }
    if (intent === 'CREATE' && targets.length && !targetIds.length) targets = [];
    if (intent === 'CREATE' && targets.length) { refs = [...targets.map((t) => ({ ...t, via: '참고 문서(@)' })), ...refs]; targets = []; }
    if (intent === 'CREATE') {
      refs = refs.length ? refs : search(`${docType || ''} ${prompt}`, { limit: 3, kinds: ['doc'] }).map((r) => ({ ...r, via: '유사 사례' }));
      const tpls = (WD.db.templates || []).filter((t) => t.kind === 'doc');
      template = tpls.find((t) => docType && t.title.includes(docType.split('·')[0])) || tpls.find((t) => grams(prompt).some((g) => t.title.includes(g))) || null;
    }
    // 수정·검토는 대상 문서 제목의 유형을 우선 (예: '결과보고서'를 고치며 '예산 집행표'를 언급해도 결과보고서로 판단)
    if (targets[0] && intent !== 'CREATE') { const byTitle = detectDocType(targets[0].doc.title, p); if (byTitle) docType = byTitle; }
    if (!docType && targets[0]) docType = detectDocType(targets[0].doc.title, p);
    const tier = deep || targets.length > 1 ? 'heavy' : 'main';
    return { intent, via, confidence, docType, targets, refs, template, tier, calls };
  }
  const pick = (r) => ({ tier: r.tier, model: r.model, engine: r.engine, ms: r.ms, usage: r.usage });

  /* =====================================================================
   * ③ 문서 파싱 스킬 — 원문 추출 (doc/sheet/file + 업로드 파일)
   * ===================================================================== */
  async function parseViaUpstage(blob, name) {
    const e = getEngine();
    const fd = new FormData(); fd.append('document', blob, name || 'document');
    const res = await fetch(`${e.proxyUrl}/parse`, { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Upstage 문서 파싱 실패 (${res.status}): ${data?.error?.message || data?.message || ''}`);
    return { html: data.html || '', markdown: data.markdown || '', pages: data.pages || null };
  }
  async function extractBlob(blob, name = 'file', { allowUpstage = true } = {}) {
    const e = getEngine();
    const ext = (String(name).split('.').pop() || '').toLowerCase();
    const type = blob.type || '';
    const isImg = /^image\//.test(type) || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'tif', 'tiff'].includes(ext);
    const isPdf = type === 'application/pdf' || ext === 'pdf';
    if (['xlsx', 'xls', 'csv'].includes(ext)) {
      await WD.editors.sheet.ensure();
      const wb = window.XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: 'array', codepage: 949 });
      const sheet = wb.SheetNames.slice(0, 5).map((n) => aoaToSheet(window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }), n));
      return { format: 'sheet', sheet, markdown: sheetToMarkdown(sheet), via: 'SheetJS(브라우저)' };
    }
    if (ext === 'docx') {
      await WD.ui.loadScript(WD.ui.LIBS.mammoth);
      const r = await window.mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
      const html = sanitizeHtml(r.value);
      return { format: 'html', html, markdown: htmlToMarkdown(html), via: 'mammoth(브라우저)' };
    }
    if (allowUpstage && e.upstage && (isPdf || isImg || ['hwp', 'hwpx', 'pptx', 'doc'].includes(ext))) {
      try { const u = await parseViaUpstage(blob, name); const html = sanitizeHtml(u.html); return { format: 'html', html, markdown: u.markdown || htmlToMarkdown(html), via: `Upstage Document Parse${u.pages ? ` · ${u.pages}쪽` : ''}` }; }
      catch (err) { console.warn('[docai] Upstage 실패, 브라우저 파싱으로 대체', err); if (['hwp', 'hwpx'].includes(ext)) throw err; }
    }
    if (isPdf) {
      await WD.ui.loadScript(WD.ui.LIBS.pdfjs);
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = WD.ui.LIBS.pdfWorker;
      const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      const pages = [];
      for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
        const tc = await (await pdf.getPage(i)).getTextContent();
        let line = ''; let lastY = null; const lines = [];
        tc.items.forEach((it) => { const y = Math.round(it.transform[5]); if (lastY !== null && Math.abs(y - lastY) > 3) { lines.push(line.trim()); line = ''; } line += it.str + (it.hasEOL ? '' : ' '); lastY = y; });
        if (line.trim()) lines.push(line.trim());
        pages.push(`[${i}쪽]\n${lines.filter(Boolean).join('\n')}`);
      }
      const text = pages.join('\n\n');
      if (text.replace(/\[\d+쪽\]/g, '').trim().length < 30) {
        // 스캔 PDF: 1쪽을 이미지로 렌더해 비전 입력
        const page = await pdf.getPage(1); const vp = page.getViewport({ scale: 1.6 }); const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
        await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        const data = cv.toDataURL('image/jpeg', 0.85).split(',')[1];
        return { format: 'image', images: [{ media_type: 'image/jpeg', data }], markdown: '(스캔 PDF — 1쪽 이미지를 AI 비전으로 읽음. 표가 많은 스캔본은 Upstage 파싱 연결을 권장)', via: 'PDF 스캔본 → 비전 입력' };
      }
      return { format: 'text', markdown: text, via: `PDF.js 텍스트 추출 · ${pdf.numPages}쪽` };
    }
    if (isImg) {
      if (blob.size > 4.5 * 1024 * 1024) throw new Error('이미지가 너무 큽니다(4.5MB 초과). 해상도를 줄이거나 Upstage 파싱을 연결하세요.');
      return { format: 'image', images: [{ media_type: type || `image/${ext === 'jpg' ? 'jpeg' : ext}`, data: await blobToBase64(blob) }], markdown: '(이미지 문서 — AI 비전으로 판독)', via: '이미지 → 비전 입력' };
    }
    if (['hwp', 'hwpx'].includes(ext)) throw new Error('한글(HWP/HWPX) 원문 판독은 Upstage 파싱이 연결된 프록시가 필요합니다. [엔진·양식 설정]에서 프록시를 연결하거나, 한글에서 PDF로 저장해 올려 주세요.');
    if (['txt', 'md', 'html', 'htm'].includes(ext) || /^text\//.test(type)) { const t = await blob.text(); return /htm/.test(ext) ? { format: 'html', html: sanitizeHtml(t), markdown: htmlToMarkdown(t), via: 'HTML' } : { format: 'text', markdown: t, via: '텍스트' }; }
    throw new Error(`지원하지 않는 파일 형식입니다: .${ext}`);
  }
  /** 문서함 문서 원문 추출 */
  async function extractDoc(d) {
    const v = WD.latest(d.id); const c = v?.content;
    if (d.kind === 'doc') { const html = sanitizeHtml(c || ''); return { format: 'html', html, markdown: htmlToMarkdown(html), via: '워드형 본문', version: d.version }; }
    if (d.kind === 'sheet') return { format: 'sheet', sheet: clone(c || [{ name: 'Sheet1' }]), markdown: sheetToMarkdown(c || []), via: '엑셀형 셀 데이터', version: d.version };
    if (d.kind === 'file' || d.kind === 'hwp') {
      const rec = await WD.files.get(c?.fileId);
      if (!rec) throw new Error('원본 파일이 이 브라우저 저장소에 없습니다.');
      const r = await extractBlob(rec.blob, rec.name || c?.name || d.title);
      return { ...r, version: d.version, readonlySource: true };
    }
    throw new Error('이 문서 형식은 아직 지원하지 않습니다.');
  }

  /* =====================================================================
   * ③ 생성 스킬 — 수정(EDIT) · 신규(CREATE)
   * ===================================================================== */
  function between(text, tag) { const m = new RegExp(`<<<${tag}\\s*([\\s\\S]*?)\\s*${tag}>>>`).exec(text); return m ? m[1].trim() : ''; }
  function lines(s) { return String(s || '').split(/\n+/).map((x) => x.replace(/^[-*•\d.)\s]+/, '').trim()).filter(Boolean); }

  /** 긴 문서는 제목(h1~h3) 단위 섹션으로 나눠 섹션만 교체 (토큰 절감 + 요청 밖 변경 방지) */
  function splitSections(html) {
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const secs = []; let cur = { html: '', head: '(머리말)' };
    [...doc.body.firstElementChild.childNodes].forEach((n) => {
      if (n.nodeType === 1 && /^H[1-3]$/.test(n.tagName)) { if (cur.html.trim()) secs.push(cur); cur = { html: '', head: (n.textContent || '').trim().slice(0, 60) }; }
      cur.html += n.nodeType === 1 ? n.outerHTML : (n.textContent || '').trim() ? `<p>${esc(n.textContent)}</p>` : '';
    });
    if (cur.html.trim()) secs.push(cur);
    return secs.map((s, i) => ({ ...s, id: `S${i + 1}` }));
  }
  /* ---- 생성·수정 프롬프트 빌더: 운영 호출과 파인튜닝 학습 데이터(docai-learn.js)가 같은 모양을 쓰도록 한 곳에 둠 ---- */
  function createMsg({ prompt, docType, data = '', regs = '', tplTxt = '', refTxt = '', srcTxt = '', today = WD.ymd() }) {
    const p = profile(); const req = docType && p.docTypes[docType] ? p.docTypes[docType] : [];
    return {
      system: `작업: 신규 문서 작성(CREATE). 문서 유형: ${docType || '요청에 맞게 판단'}. ${req.length ? `필수 항목(${req.join(', ')})을 모두 소제목 또는 표 항목으로 포함한다.` : ''} 표준 양식이 주어지면 그 구조를 그대로 따른다. 참고 사례는 문체·구성만 참고하고 수치는 복사하지 않는다.`,
      prompt: `[작성 요청]\n${prompt}\n\n[오늘 날짜] ${today}\n${data}${regs}${tplTxt}\n${refTxt}\n${srcTxt}\n\n아래 형식 그대로 출력하라.\n<<<TITLE\n문서 제목\nTITLE>>>\n<<<SUMMARY\n2문장 요약\nSUMMARY>>>\n<<<TAGS\n태그1, 태그2, 태그3\nTAGS>>>\n<<<HTML\n(완성된 문서 HTML. 표가 필요하면 <table>)\nHTML>>>\n<<<CHECK\n- 사람이 확인해야 할 점([확인 필요] 표시한 곳)\nCHECK>>>`,
    };
  }
  function editMsg({ prompt, docType, title = '', data = '', regs = '', body = '', isHtml = true }) {
    return {
      system: `작업: 기존 문서 수정(EDIT). 문서 유형: ${docType || '일반'}. 요청된 부분만 고치고 나머지 문장·표·수치는 그대로 둔다. 요청에 직접 적힌 값과, 그 값 때문에 계산상 반드시 바뀌는 합계·소계만 고친다. 수량·단가·다른 항목 금액 등은 관련 있어 보여도 바꾸지 말고 확인 사항에 '함께 바꿀지 확인: …'으로 남긴다. 숫자 표기(쉼표·단위)와 문장은 원문 형식을 그대로 유지한다.`,
      prompt: `[수정 요청]\n${prompt}\n\n[수정 범위 규칙 — 반드시 지킬 것]\n요청에 직접 적힌 값과, 그 값 때문에 계산상 반드시 바뀌는 합계·소계만 고친다. 수량·단가·다른 항목 금액 등은 관련 있어 보여도 바꾸지 말고 확인 사항에 '함께 바꿀지 확인: …'으로 남긴다. 숫자 표기(쉼표·단위)와 문장은 원문 형식을 그대로 유지한다.\n\n[문서 제목] ${title || ''}\n${data || ''}${regs || ''}\n[원문 ${isHtml ? 'HTML' : '텍스트'}]\n${body}\n\n아래 형식 그대로 출력하라.\n<<<HTML\n(수정 완료된 전체 문서 HTML)\nHTML>>>\n<<<CHANGES\n- 바꾼 내용 한 줄씩\nCHANGES>>>\n<<<CHECK\n- 사람이 확인해야 할 점([확인 필요] 표시한 곳 등), 없으면 비움\nCHECK>>>`,
    };
  }
  /** 승인된 결과 → 모델이 냈어야 할 정답 텍스트 (학습 데이터의 출력) */
  function createTarget(r) { return `<<<TITLE\n${r.title || ''}\nTITLE>>>\n<<<SUMMARY\n${r.summary || ''}\nSUMMARY>>>\n<<<TAGS\n${(r.tags || []).join(', ')}\nTAGS>>>\n<<<HTML\n${r.html || ''}\nHTML>>>\n<<<CHECK\n${(r.checks || []).map((c) => '- ' + c).join('\n')}\nCHECK>>>`; }
  function editTarget(r) { return `<<<HTML\n${r.html || ''}\nHTML>>>\n<<<CHANGES\n${(r.changes || []).map((c) => '- ' + c).join('\n')}\nCHANGES>>>\n<<<CHECK\n${(r.checks || []).map((c) => '- ' + c).join('\n')}\nCHECK>>>`; }
  async function editHtmlSections({ prompt, src, docType, tier, mask, title, data, regs }) {
    const secs = splitSections(src.html);
    const list = secs.map((s) => `[${s.id}] ${s.head}\n${mask ? maskPII(s.html) : s.html}`).join('\n\n');
    const r = await llm({
      tier, json: true, maxTokens: 12000,
      system: `작업: 긴 문서의 섹션 단위 수정(EDIT). 문서 유형: ${docType || '일반'}. 요청과 관련된 섹션만 바꾼다. 요청에 직접 적힌 값과, 그 값 때문에 계산상 반드시 바뀌는 합계·소계만 고친다. 수량·단가·다른 항목 금액 등은 관련 있어 보여도 바꾸지 말고 확인 사항에 '함께 바꿀지 확인: …'으로 남긴다. 숫자 표기(쉼표·단위)와 문장은 원문 형식을 그대로 유지한다. 바꾸지 않는 섹션은 출력하지 않는다.`,
      prompt: `[수정 요청]\n${prompt}\n\n[수정 범위 규칙 — 반드시 지킬 것]\n요청에 직접 적힌 값과, 그 값 때문에 계산상 반드시 바뀌는 합계·소계만 고친다. 수량·단가·다른 항목 금액 등은 관련 있어 보여도 바꾸지 말고 확인 사항에 '함께 바꿀지 확인: …'으로 남긴다. 숫자 표기(쉼표·단위)와 문장은 원문 형식을 그대로 유지한다.\n\n[문서 제목] ${title || ''}\n${data || ''}${regs || ''}\n[섹션 목록]\n${list}\n\nJSON 형식: {"ops":[{"section":"S2","action":"replace|insert_after|delete","html":"새 섹션 HTML(제목 태그 포함)"}],"changes":["바꾼 내용"],"checks":["사람이 확인할 점"]}`,
    });
    const ops = Array.isArray(r.data?.ops) ? r.data.ops : [];
    const out = secs.map((s) => ({ ...s, after: [] }));
    const touched = [];
    ops.forEach((op) => {
      const s = out.find((x) => x.id === String(op.section || '').trim()); if (!s) return;
      const h = sanitizeHtml(stripFences(op.html || ''));
      if (op.action === 'delete') { s.html = ''; touched.push(`${s.id} 삭제`); }
      else if (op.action === 'insert_after') { if (h) { s.after.push(h); touched.push(`${s.id} 뒤 추가`); } }
      else if (h) { s.html = h; touched.push(`${s.id} 교체`); }
    });
    if (!touched.length) throw new Error('바꿀 섹션을 찾지 못했습니다. 어느 부분을 어떻게 고칠지 조금 더 구체적으로 적어 주세요.');
    const html = out.map((s) => s.html + s.after.join('')).join('');
    return { kind: 'doc', html, mode: 'section', sections: secs.length, touched, changes: (r.data.changes || []).map(String), checks: (r.data.checks || []).map(String), call: pick(r) };
  }
  async function editHtml({ prompt, src, docType, tier, mask, title, data = '', regs = '' }) {
    if (src.html && splitSections(src.html).length >= 4 && htmlToText(src.html).length > 1800 && !WD.docai?.tunedActive?.()) {
      try { return await editHtmlSections({ prompt, src, docType, tier, mask, title, data, regs }); }
      catch (err) { console.warn('[docai] 섹션 수정 실패 → 전체 수정', err); }
    }
    const body = mask ? maskPII(src.html || src.markdown) : (src.html || src.markdown);
    const r = await llm({ tier, maxTokens: 16000, ...editMsg({ prompt, docType, title, data, regs, body, isHtml: !!src.html }) });
    const html = sanitizeHtml(stripFences(between(r.text, 'HTML') || r.text));
    if (!html) throw new Error('AI가 수정본을 만들지 못했습니다. 요청을 조금 더 구체적으로 적어 주세요.');
    return { kind: 'doc', html, mode: 'full', changes: lines(between(r.text, 'CHANGES')), checks: lines(between(r.text, 'CHECK')), call: pick(r) };
  }
  async function editSheet({ prompt, src, docType, tier, mask, data = '' }) {
    const md = (mask ? maskPII(src.markdown) : src.markdown) + (data || '');
    const r = await llm({
      tier, json: true, maxTokens: 6000,
      system: `작업: 엑셀형 표 수정(EDIT). 문서 유형: ${docType || '표'}. 셀 주소(A1 형식)로 바꿀 셀만 지정한다. 합계 셀이 수식(=SUM 등)이면 수식을 유지하고, 숫자로 적힌 합계는 새 값으로 다시 계산해 넣는다.`,
      prompt: `[수정 요청]\n${prompt}\n\n[현재 시트] (수식 셀은 "수식 (=계산값)"으로 표시)\n${md}\n\nJSON 형식: {"ops":[{"sheet":"시트 이름","cell":"C5","value":"새 값 또는 =수식"}],"changes":["바꾼 내용"],"checks":["사람이 확인할 점"]}`,
    });
    const ops = Array.isArray(r.data?.ops) ? r.data.ops : [];
    const sheet = clone(src.sheet);
    const applied = [];
    ops.slice(0, 400).forEach((op) => {
      const xws = sheet.find((s) => s.name === op.sheet) || sheet[0]; const at = cellRef(op.cell); if (!xws || !at) return;
      xws.rows = xws.rows || {}; const row = (xws.rows[at.r] = xws.rows[at.r] || { cells: {} }); row.cells = row.cells || {};
      const before = row.cells[at.c]?.text ?? ''; const after = String(op.value ?? '');
      if (before === after) return;
      row.cells[at.c] = { ...(row.cells[at.c] || {}), text: after };
      if ((xws.rows.len || 0) <= at.r) xws.rows.len = at.r + 30;
      applied.push({ sheet: xws.name, cell: `${colName(at.c)}${at.r + 1}`, before, after });
    });
    if (!applied.length) throw new Error('바꿀 셀을 찾지 못했습니다. 어느 칸을 어떻게 바꿀지 조금 더 구체적으로 적어 주세요.');
    return { kind: 'sheet', sheet, cellChanges: applied, changes: (r.data.changes || []).map(String), checks: (r.data.checks || []).map(String), call: pick(r) };
  }
  /** 슬롯 채우기 생성: AI는 필수 항목별 내용만 채우고, 머리글·항목 순서·번호는 코드가 고정 배치 */
  async function createDocSlots({ prompt, docType, tier, refs, src, mask, data = '', regs = '' }) {
    const p = profile(); const req = p.docTypes[docType];
    const refTxt = refs.slice(0, 3).map((r, i) => `--- 참고 사례 ${i + 1}: ${r.doc.title}\n${docPlain(r.doc, 1200)}`).join('\n');
    const srcTxt = src ? `--- 첨부 원자료 (${src.via})\n${(mask ? maskPII(src.markdown) : src.markdown).slice(0, 30000)}` : '';
    const r = await llm({
      tier, json: true, maxTokens: 10000, images: src?.images || [],
      system: `작업: 신규 문서 작성(CREATE, 슬롯 채우기). 문서 유형: ${docType}. 아래 필수 항목 각각의 내용만 HTML 조각으로 쓴다(항목 제목 태그는 넣지 않음). 표가 어울리는 항목(예산·일정·인원)은 <table>로 쓴다. 모르는 값은 [확인 필요].`,
      prompt: `[작성 요청]\n${prompt}\n\n[오늘 날짜] ${WD.ymd()}\n[필수 항목 순서] ${req.join(' / ')}\n${data}${regs}${refTxt}\n${srcTxt}\n\nJSON 형식: {"title":"문서 제목","summary":"2문장 요약","tags":["태그"],"recipient":"수신(있으면)","fields":{${req.map((f) => `"${f}":"HTML 조각"`).join(',')}},"extra":[{"heading":"추가 항목(필요할 때만)","html":"..."}],"checks":["사람이 확인할 점"]}`,
    });
    const d = r.data || {}; const f = d.fields || {};
    const title = String(d.title || `${docType} ${WD.ymd()}`).slice(0, 120);
    const part = (h) => sanitizeHtml(stripFences(String(h || ''))) || '<p>[확인 필요]</p>';
    const html = [
      `<h1>${esc(title)}</h1>`,
      `<p><strong>${esc(p.orgName)}</strong> · ${WD.ymd().replace(/-/g, '. ')}.${d.recipient ? ` · 수신: ${esc(d.recipient)}` : ''}</p>`,
      ...req.filter((k) => !(k === '제목')).map((k, i) => `<h2>${i + 1}. ${esc(k)}</h2>${part(f[k])}`),
      ...(Array.isArray(d.extra) ? d.extra.filter((x) => x && x.heading && x.html).slice(0, 4).map((x, i) => `<h2>${req.filter((k) => k !== '제목').length + i + 1}. ${esc(x.heading)}</h2>${part(x.html)}`) : []),
    ].join('');
    return { kind: 'doc', html, mode: 'slots', title, summary: String(d.summary || ''), tags: (Array.isArray(d.tags) ? d.tags : []).map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean).slice(0, 6), changes: [], checks: (d.checks || []).map(String), call: pick(r) };
  }
  async function createDoc({ prompt, docType, tier, refs, template, src, mask, data = '', regs = '' }) {
    const p = profile();
    if (!template && docType && p.docTypes[docType] && !WD.docai?.tunedActive?.()) { // 튜닝 모델은 학습 때와 같은 자유 형식으로만 호출
      try { return await createDocSlots({ prompt, docType, tier, refs, src, mask, data, regs }); }
      catch (err) { console.warn('[docai] 슬롯 생성 실패 → 자유 생성', err); }
    }
    const refTxt = refs.slice(0, 3).map((r, i) => `--- 참고 사례 ${i + 1}: ${r.doc.title}\n${docPlain(r.doc, 1200)}`).join('\n');
    const tplTxt = template ? `--- 조합 표준 양식: ${template.title}\n${htmlToMarkdown(template.content).slice(0, 3000)}` : '';
    const srcTxt = src ? `--- 첨부 원자료 (${src.via})\n${(mask ? maskPII(src.markdown) : src.markdown).slice(0, 30000)}` : '';
    const r = await llm({ tier, maxTokens: 12000, images: src?.images || [], ...createMsg({ prompt, docType, data, regs, tplTxt, refTxt, srcTxt }) });
    const html = sanitizeHtml(stripFences(between(r.text, 'HTML') || r.text));
    return {
      kind: 'doc', html, mode: template ? 'template' : 'free',
      title: (between(r.text, 'TITLE') || `${docType || '새 문서'} ${WD.ymd()}`).split('\n')[0].slice(0, 120),
      summary: between(r.text, 'SUMMARY'), tags: between(r.text, 'TAGS').split(/[,#\n]+/).map((t) => t.trim()).filter(Boolean).slice(0, 6),
      changes: [], checks: lines(between(r.text, 'CHECK')), call: pick(r),
    };
  }

  /* =====================================================================
   * ④ Diff · 코드 검증 · AI 정성 검토
   * ===================================================================== */
  function lcsPairs(a, b, eq = (x, y) => x === y) {
    const n = a.length, m = b.length;
    if (n * m > 4e6) return null;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ops = []; let i = 0, j = 0;
    while (i < n && j < m) { if (eq(a[i], b[j])) { ops.push(['=', a[i], b[j]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', a[i]]); i++; } else { ops.push(['+', b[j]]); j++; } }
    while (i < n) ops.push(['-', a[i++]]); while (j < m) ops.push(['+', b[j++]]);
    return ops;
  }
  const tok = (s) => String(s).match(/\s+|[가-힣A-Za-z]+|\d[\d,.]*|[^\s]/g) || [];
  function wordDiffHtml(a, b) {
    const ops = lcsPairs(tok(a), tok(b));
    if (!ops) return `<del>${esc(a)}</del> <ins>${esc(b)}</ins>`;
    return ops.map(([o, x]) => (o === '=' ? esc(x) : o === '-' ? `<del>${esc(x)}</del>` : `<ins>${esc(x)}</ins>`)).join('');
  }
  /** 문단 단위 → 단어 단위 2단계 Diff */
  function textDiff(beforeText, afterText) {
    const A = String(beforeText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const B = String(afterText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const ops = lcsPairs(A, B) || [...A.map((x) => ['-', x]), ...B.map((x) => ['+', x])];
    const rows = []; let added = 0, removed = 0, changed = 0; const numChanges = []; const numDetail = [];
    const sim = (a, b) => { const ga = new Set(grams(a)), gb = grams(b); if (!ga.size || !gb.length) return 0; let n = 0; gb.forEach((g) => { if (ga.has(g)) n++; }); return (2 * n) / (ga.size + gb.length); };
    const pushChg = (x, y) => {
      changed++; rows.push({ t: 'chg', html: wordDiffHtml(x, y) });
      const na = (x.match(/\d[\d,.]*/g) || []), nb = (y.match(/\d[\d,.]*/g) || []);
      const pairs = lcsPairs(na, nb) || []; let pend = [];
      pairs.forEach(([po, pv]) => { if (po === '-') pend.push(pv); else if (po === '+' && pend.length) { const fr = pend.shift(); numChanges.push(`${fr} → ${pv}`); numDetail.push({ from: fr, to: pv, line: y }); } else if (po === '+') numChanges.push(`(추가) ${pv}`); });
      pend.forEach((v) => numChanges.push(`${v} → (삭제)`));
    };
    for (let k = 0; k < ops.length; k++) {
      const [o, x] = ops[k];
      if (o === '=') { rows.push({ t: 'same', html: esc(x) }); continue; }
      // 연속된 삭제(-)·추가(+) 묶음을 모아 서로 가장 비슷한 문단끼리 '수정'으로 짝짓기 (유사도 0.35 이상)
      const dels = []; const adds = [];
      while (k < ops.length && ops[k][0] !== '=') { (ops[k][0] === '-' ? dels : adds).push(ops[k][1]); k++; }
      k--;
      const used = new Set(); const matchOf = new Map();
      adds.forEach((y, ai) => { let best = -1, bs = 0.35; dels.forEach((x2, di) => { if (used.has(di)) return; const s = sim(x2, y); if (s > bs) { bs = s; best = di; } }); if (best >= 0) { used.add(best); matchOf.set(best, ai); } });
      const addUsed = new Set(matchOf.values());
      dels.forEach((x2, di) => { if (matchOf.has(di)) pushChg(x2, adds[matchOf.get(di)]); else { removed++; rows.push({ t: 'del', html: `<del>${esc(x2)}</del>` }); } });
      adds.forEach((y, ai) => { if (!addUsed.has(ai)) { added++; rows.push({ t: 'add', html: `<ins>${esc(y)}</ins>` }); } });
    }
    return { rows, added, removed, changed, numChanges, numDetail, total: added + removed + changed };
  }

  // ---------- 코드 검증 (규칙 기반, AI와 무관하게 항상 실행) ----------
  const TOTAL_RE = /^(합\s*계|총\s*계|총\s*합\s*계?|계|소\s*계|합계\s*금액|총\s*액|총\s*금액|총\s*인원|합)$/;
  const SUB_RE = /^소\s*계$/;
  function num(s) {
    const t = String(s ?? '').replace(/[,\s원명회건개%₩]|천원/g, '').replace(/^\((.*)\)$/, '-$1');
    return /^-?\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null;
  }
  const fmtN = (n) => (Math.round(n * 100) / 100).toLocaleString('ko-KR');
  function checkTables(tables, label) {
    const out = [];
    tables.forEach((rows, ti) => {
      if (rows.length < 3) return;
      const head = rows[0] || []; const tname = `${label} ${tables.length > 1 ? `${ti + 1}번째 ` : ''}표`;
      const isTotal = (r) => r.slice(0, 2).some((c) => TOTAL_RE.test(String(c).replace(/\s+/g, ' ').trim()));
      const isSub = (r) => r.slice(0, 2).some((c) => SUB_RE.test(String(c).trim()));
      // (1) 합계·소계 = 위쪽 항목 합
      rows.forEach((row, ri) => {
        if (ri === 0 || !isTotal(row)) return;
        const sub = isSub(row);
        let start = 0; for (let k = ri - 1; k >= 1; k--) { if (isTotal(rows[k]) && (sub || !isSub(rows[k]))) { start = k; break; } }
        const seg = rows.slice(start + 1, ri);
        const subs = seg.filter(isSub);
        const data = !sub && subs.length ? subs : seg.filter((r) => !isTotal(r));
        row.forEach((cell, ci) => {
          const v = num(cell); if (v === null || ci === 0) return;
          const vals = data.map((r) => num(r[ci])).filter((x) => x !== null);
          if (vals.length < 2 || /(단가|비율|%|율|번호|no|순번|연도|년)/i.test(head[ci] || '')) return;
          const sum = vals.reduce((a, b) => a + b, 0);
          if (Math.abs(sum - v) > 0.5) out.push({ sev: 'high', cat: '합계 불일치', msg: `${tname} '${String(row[0] || row[1]).trim()}' 행 · ${head[ci] || colName(ci) + '열'}: 기재 ${fmtN(v)} ≠ 항목 합 ${fmtN(sum)}`, fix: `${fmtN(sum)}(으)로 수정하거나 세부 항목을 확인` });
        });
      });
      // (2) 금액 = 단가 × 수량
      const ci = (re) => head.findIndex((h) => re.test(String(h).replace(/\s/g, '')));
      const cP = ci(/단가/), cQ = ci(/^(수량|인원|횟수|회수|시간|일수|개수|명)/), cA = ci(/^(금액|소요액|집행액|합계|계|비용)$/);
      if (cP >= 0 && cQ >= 0 && cA >= 0) rows.slice(1).forEach((r) => {
        if (isTotal(r)) return; const p = num(r[cP]), q = num(r[cQ]), a = num(r[cA]);
        if (p !== null && q !== null && a !== null && Math.abs(p * q - a) > 0.5) out.push({ sev: 'high', cat: '계산식 오류', msg: `${tname} '${String(r[0]).trim()}' 행: 단가 ${fmtN(p)} × ${head[cQ]} ${fmtN(q)} = ${fmtN(p * q)} 인데 ${head[cA]} ${fmtN(a)}로 기재`, fix: `${fmtN(p * q)}(으)로 수정` });
      });
    });
    return out;
  }
  const WD_KO = ['일', '월', '화', '수', '목', '금', '토'];
  function checkDates(text, baseYear, dates = []) {
    const out = []; const styles = new Set(); const seen = new Set();
    const re = /(?:(\d{4})\s*(?:년|[.\-/])\s*)?(\d{1,2})\s*(?:월|[.\-/])\s*(\d{1,2})\s*일?\.?\s*(?:\(\s*([일월화수목금토])(?:요일)?\s*\))?/g;
    let m; let lastY = null; let lastYAt = -1;
    while ((m = re.exec(text))) {
      const [all, y, mo, d, wd] = m;
      if (y) { lastY = +y; lastYAt = m.index; }
      if (!y && !/월/.test(all)) continue; // "3.5" 같은 숫자 오탐 방지: 연도 없으면 "M월 D일"만
      if (y && !/[년.\-/]/.test(all)) continue;
      // 연도 미기재: 같은 줄 앞쪽(120자 이내)에 연도가 있으면 그 연도를 이어받음 (예: 2027년 1월 6일 ~ 1월 22일)
      const inherit = !y && lastY && m.index - lastYAt < 120 && !text.slice(lastYAt, m.index).includes('\n');
      const Y = +(y || (inherit ? lastY : baseYear)), M = +mo, D = +d;
      if (Y < 1990 || Y > 2100) continue;
      styles.add(/년/.test(all) ? '년월일' : /-/.test(all) ? 'YYYY-MM-DD' : /\//.test(all) ? 'YYYY/MM/DD' : /\./.test(all) ? 'YYYY. MM. DD.' : '월일');
      const key = `${Y}-${M}-${D}-${wd || ''}`; if (seen.has(key)) continue; seen.add(key);
      const dt = new Date(Y, M - 1, D);
      if (M < 1 || M > 12 || dt.getMonth() !== M - 1 || dt.getDate() !== D) { out.push({ sev: 'high', cat: '날짜 오류', msg: `존재하지 않는 날짜: "${all.trim()}"`, fix: '날짜를 다시 확인' }); continue; }
      dates.push({ Y, M, D, raw: all.trim(), dow: dt.getDay() });
      if (wd && WD_KO[dt.getDay()] !== wd && !y && !inherit && [baseYear + 1, baseYear - 1].some((yy) => WD_KO[new Date(yy, M - 1, D).getDay()] === wd)) { const yy = [baseYear + 1, baseYear - 1].find((z) => WD_KO[new Date(z, M - 1, D).getDay()] === wd); out.push({ sev: 'low', cat: '연도 미기재', msg: `"${all.trim()}" — 연도가 없어 ${yy}년으로 보면 요일이 맞습니다.`, fix: `연도(${yy}년)를 함께 적기` }); continue; }
      if (wd && WD_KO[dt.getDay()] !== wd) out.push({ sev: 'high', cat: '요일 불일치', msg: `"${all.trim()}" — ${Y}년 ${M}월 ${D}일은 ${WD_KO[dt.getDay()]}요일입니다${y ? '' : ` (연도 미기재 → ${Y}년 기준)`}`, fix: `(${WD_KO[dt.getDay()]})로 수정` });
    }
    // 기간 역전 (A ~ B)
    const rr = /(\d{4})[.\-/년]\s*(\d{1,2})[.\-/월]\s*(\d{1,2})[^~～\n]{0,8}[~～]\s*(?:(\d{4})[.\-/년]\s*)?(\d{1,2})[.\-/월]\s*(\d{1,2})/g;
    while ((m = rr.exec(text))) { const a = new Date(+m[1], +m[2] - 1, +m[3]); const b = new Date(+(m[4] || m[1]), +m[5] - 1, +m[6]); if (b < a) out.push({ sev: 'high', cat: '기간 역전', msg: `기간 끝 날짜가 시작보다 앞섭니다: "${m[0].trim()}"`, fix: '시작·종료일 확인' }); }
    const st = [...styles].filter((s) => s !== '월일');
    if (st.length > 1) out.push({ sev: 'low', cat: '표기 통일', msg: `날짜 표기가 섞여 있습니다: ${st.join(', ')}`, fix: '한 가지 형식으로 통일' });
    return out;
  }
  const TYPOS = [['되요', '돼요'], ['됬', '됐'], ['몇일', '며칠'], ['역활', '역할'], ['금새', '금세'], ['오랫만', '오랜만'], ['웬지', '왠지'], ['할께', '할게'], ['있슴', '있음'], ['없슴', '없음'], ['바램', '바람'], ['일일히', '일일이'], ['깨끗히', '깨끗이'], ['희안', '희한'], ['참석율', '참석률'], ['출석율', '출석률'], ['합격율', '합격률'], ['참여률', '참여율'], ['비률', '비율'], ['어떻해', '어떡해'], ['않되', '안 되'], ['안돼요', '안 돼요'], ['문안하', '무난하'], ['설겆이', '설거지'], ['곰곰히', '곰곰이'], ['생각되어집니다', '생각됩니다'], ['결재일', '결제일(대금) / 결재일(승인) 확인']];
  function runChecks({ text, tables = [], docType = null, before = null, p = profile(), baseYear = new Date().getFullYear(), label = '문서' }) {
    const issues = [];
    issues.push(...checkTables(tables, label));
    const dates = [];
    issues.push(...checkDates(text, baseYear, dates));
    // 공휴일·주말 일정 (일정표·안내문은 주의, 그 외 참고)
    if (WD.docai?.holidayName) {
      const strict = ['일정표', '공문·안내문', '가정통신문'].includes(docType);
      dates.forEach((d) => {
        const h = WD.docai.holidayName(d.Y, d.M, d.D);
        if (h) issues.push({ sev: strict ? 'mid' : 'low', cat: '공휴일 일정', msg: `"${d.raw}"은(는) 공휴일(${h})입니다.`, fix: '운영 여부·날짜 확인' });
        else if (strict && (d.dow === 0 || d.dow === 6)) issues.push({ sev: 'low', cat: '주말 일정', msg: `"${d.raw}"은(는) ${d.dow === 0 ? '일' : '토'}요일입니다.`, fix: '주말 운영이 맞는지 확인' });
      });
    }
    // 필수 항목
    const flat = text.replace(/\s+/g, '');
    (p.docTypes[docType] || []).forEach((f) => {
      if (f === '제목' && text.trim()) return; // 문서 첫 줄(제목) 존재 시 통과
      const cands = [f, ...(FIELD_SYN[f] || [])].map((x) => x.replace(/\s+/g, ''));
      if (!cands.some((c) => flat.includes(c))) issues.push({ sev: 'mid', cat: '필수 항목 누락', msg: `${docType} 필수 항목 "${f}"이(가) 보이지 않습니다.`, fix: `"${f}" 항목 추가` });
    });
    // 기관명
    const nameRe = /우리\s*두리\s*(?:사회적)?\s*협동\s*조합|우리두리\s*사협/g; const wrong = new Set();
    (text.match(nameRe) || []).forEach((n) => { if (n !== p.orgName) wrong.add(n); });
    (p.wrongNames || []).forEach((w) => { if (w !== p.orgName && text.includes(w) && !p.orgName.includes(w)) wrong.add(w); });
    wrong.forEach((w) => issues.push({ sev: 'mid', cat: '기관명 표기', msg: `비공식 기관명 "${w}"`, fix: `"${p.orgName}"(으)로 수정` }));
    // 개인정보
    const rrn = text.match(/\d{6}\s*-\s*[1-8]\d{6}/g); if (rrn) issues.push({ sev: 'high', cat: '개인정보', msg: `주민등록번호 형식 ${rrn.length}건 포함`, fix: '뒷자리 마스킹 또는 삭제' });
    const phones = text.match(/01[016789]-?\d{3,4}-?\d{4}/g); if (phones && phones.length) issues.push({ sev: 'low', cat: '개인정보', msg: `개인 휴대전화 번호 ${phones.length}건 포함 — 외부 발송·게시 시 확인`, fix: '대표번호로 대체 또는 마스킹' });
    // 금액 쉼표 오류
    (text.match(/\d{1,3}(?:,\d+)+/g) || []).forEach((n) => { if (n.split(',').slice(1).some((g) => g.length !== 3)) issues.push({ sev: 'mid', cat: '숫자 표기', msg: `천 단위 쉼표 오류: "${n}"`, fix: '쉼표 위치 확인' }); });
    // 맞춤법 (자주 틀리는 표현)
    TYPOS.forEach(([w, r]) => { if (text.includes(w)) issues.push({ sev: 'low', cat: '맞춤법', msg: `"${w}"`, fix: `"${r}"` }); });
    if (/\[확인\s*필요\]/.test(text)) issues.push({ sev: 'mid', cat: '확인 필요', msg: `AI가 [확인 필요]로 남긴 곳 ${(text.match(/\[확인\s*필요\]/g) || []).length}곳`, fix: '실제 값으로 채운 뒤 적용' });
    // 수정 전후 비교
    if (before) {
      if (text.length < before.length * 0.6 && before.length > 300) issues.push({ sev: 'high', cat: '과다 삭제', msg: `수정 후 분량이 ${Math.round((text.length / before.length) * 100)}%로 줄었습니다. 요청하지 않은 내용이 빠졌는지 확인하세요.`, fix: '변경점 탭에서 삭제된 문단 확인' });
    }
    // 중복 제거
    const key = new Set(); return issues.filter((i) => { const k = i.cat + i.msg; if (key.has(k)) return false; key.add(k); return true; });
  }
  async function aiReview({ prompt, intent, docType, contents, codeIssues, tier, mask, regs = '', data = '' }) {
    const p = profile();
    const body = contents.map((c) => `=== ${c.label} ===\n${(mask ? maskPII(c.text) : c.text).slice(0, 60000)}`).join('\n\n');
    const r = await llm({
      tier, json: true, maxTokens: 4000, images: contents.flatMap((c) => c.images || []), useTuned: false,
      system: `작업: 행정 문서 검토(REVIEW). 문서 유형: ${docType || '일반'}. ${contents.length > 1 ? '여러 문서 사이의 금액·인원·날짜·사업명 불일치를 교차검증하는 것이 핵심이다.' : ''} 코드 검증에서 이미 찾은 항목은 반복하지 말고, 문맥상 오류·누락·규정 위반 소지·모호한 표현·사실관계 불일치를 찾는다. 확실하지 않으면 severity를 low로 둔다.`,
      prompt: `${regs}${data}[사용자 요청] ${prompt}\n[작업 종류] ${INTENT_LABEL[intent]}\n[필수 항목] ${(p.docTypes[docType] || []).join(', ') || '-'}\n[코드 검증 결과(중복 금지)]\n${codeIssues.map((i) => `- ${i.cat}: ${i.msg}`).join('\n') || '- 없음'}\n\n[검토 대상]\n${body}\n\nJSON 형식: {"score":0~100,"summary":"총평 2문장","issues":[{"severity":"high|mid|low","category":"분류","location":"위치(문단·표·셀)","message":"문제","suggestion":"고칠 방법"}]}`,
    });
    const d = r.data || {};
    const issues = (Array.isArray(d.issues) ? d.issues : []).slice(0, 30).map((i) => ({ sev: ['high', 'mid', 'low'].includes(i.severity) ? i.severity : 'low', cat: String(i.category || 'AI 검토'), msg: `${i.location ? `[${i.location}] ` : ''}${i.message || ''}`, fix: String(i.suggestion || ''), ai: true }));
    return { score: Math.max(0, Math.min(100, +d.score || 0)), summary: String(d.summary || ''), issues, call: pick(r) };
  }
  function scoreOf(issues) { return Math.max(0, 100 - issues.reduce((s, i) => s + (i.sev === 'high' ? 15 : i.sev === 'mid' ? 6 : 2), 0)); }

  /* =====================================================================
   * ⑤ 작업(Job) · 버전 · 승인 · 감사로그 — 원본은 절대 덮어쓰지 않음
   * ===================================================================== */
  Object.assign(WD.AUDIT_LABEL || {}, { AI_RUN: 'AI 한 줄 작업', AI_APPLY: 'AI 결과 승인·적용', AI_REJECT: 'AI 결과 반려', AI_PROFILE: 'AI 규정·엔진 설정', AI_REVERT: 'AI 수정 되돌리기', AI_AGENT: 'AI 채팅 문서 도구' });
  function jobs({ mineOnly = false } = {}) {
    const u = WD.auth.currentRaw(); if (!u || !WD.db) return [];
    return (WD.db.aiJobs || []).filter((j) => (WD.isTop(u) && !mineOnly) || j.actorId === u.id);
  }
  async function saveJob(job, payload) {
    const fileId = await WD.files.put(new Blob([JSON.stringify(payload)], { type: 'application/json' }), { name: `${job.id}.json` });
    WD.tx((db) => {
      db.aiJobs = db.aiJobs || [];
      db.aiJobs.unshift({ ...job, payloadId: fileId });
      if (db.aiJobs.length > 300) db.aiJobs.length = 300;
      WD.audit('AI_RUN', { type: 'document', id: job.targetDocId || '', name: job.targetTitle || job.title || '' }, `${INTENT_LABEL[job.intent]} · "${job.prompt.slice(0, 60)}" · 검토 ${job.score}점 · 위험 ${job.high}건 · ${job.engine}`);
    });
  }
  async function loadPayload(job) { const rec = await WD.files.get(job.payloadId); if (!rec) throw new Error('작업 결과 원본이 이 브라우저에 없습니다.'); return JSON.parse(await rec.blob.text()); }
  function canDecide(job, u = WD.auth.currentRaw()) { return !!u && job.status === 'REVIEW_NEEDED' && (WD.isTop(u) || job.actorId === u.id); }

  /** 승인·적용: EDIT → 새 버전(vN+1) 저장 / CREATE → 새 문서(DRAFT) 등록. 원본 버전은 그대로 보존 */
  async function applyJob(jobId, { folderId = null, force = false } = {}) {
    WD.blockPreview();
    const u = WD.auth.current();
    const job = (WD.db.aiJobs || []).find((j) => j.id === jobId);
    if (!job) throw new Error('작업을 찾을 수 없습니다.');
    if (!canDecide(job, u)) throw new Error('이 작업을 승인할 권한이 없거나 이미 처리되었습니다.');
    const pl = await loadPayload(job);
    let docId = job.targetDocId; let note = '';
    if (job.intent === 'EDIT' && job.targetKind !== 'file' && job.targetKind !== 'hwp') {
      const d = WD.doc(job.targetDocId); if (!d) throw new Error('대상 문서가 삭제되었습니다.');
      if (d.version !== job.baseVersion && !force) { const e = new Error(`AI가 읽은 뒤 원본이 v${job.baseVersion} → v${d.version}로 바뀌었습니다. 그래도 적용할까요? (중간 변경 내용이 덮일 수 있음)`); e.code = 'STALE'; throw e; }
      const content = pl.result.kind === 'sheet' ? pl.result.sheet : pl.result.html;
      const prevVer = d.version;
      WD.wf.saveVersion(d.id, content, `한 줄 AI 수정 · ${job.prompt.slice(0, 40)} (검토 후 적용)`);
      const nd = WD.doc(d.id);
      WD.wf.updateDocMeta(d.id, { aiMeta: { ...(nd.aiMeta || {}), docai: { jobId: job.id, state: 'APPLIED', version: nd.version, at: WD.now() } } });
      note = `v${prevVer} → v${nd.version}`;
      job.resultVersion = nd.version;
      if (pl.evidence?.length) note += ' · ' + await saveEvidence(pl.evidence, d, u);
    } else if (job.intent === 'EDIT' || job.intent === 'CREATE') {
      const f = folderId || job.folderId;
      if (!f || WD.sec.folderAccess(WD.folder(f), u) !== 'edit') throw new Error('저장할 폴더에 쓰기 권한이 없습니다. 저장 위치를 다시 고르세요.');
      const isEditOfFile = job.intent === 'EDIT';
      const d = WD.wf.createDoc({
        title: isEditOfFile ? `${job.targetTitle} (수정본)` : pl.result.title, kind: pl.result.kind === 'sheet' ? 'sheet' : 'doc', folderId: f, content: pl.result.kind === 'sheet' ? pl.result.sheet : pl.result.html,
        docDate: WD.ymd(), memo: isEditOfFile ? `원본 파일 "${job.targetTitle}" 보존 · 한 줄 AI 수정본` : pl.result.summary, tags: isEditOfFile ? ['AI수정본'] : pl.result.tags,
        note: `한 줄 AI ${isEditOfFile ? '수정본' : '신규 생성'} (검토 후 등록)`, aiMeta: { docai: { jobId: job.id, state: 'APPLIED', at: WD.now(), sourceDocId: job.targetDocId || null } },
      });
      docId = d.id; note = `새 문서 등록 → ${WD.folderPath(f)}`;
      if (pl.evidence?.length) note += ' · ' + await saveEvidence(pl.evidence, d, u);
    } else {
      note = '검토 리포트 확인 완료';
    }
    WD.tx((db) => {
      const j = db.aiJobs.find((x) => x.id === jobId);
      Object.assign(j, { status: job.intent === 'REVIEW' ? 'REVIEWED' : 'APPLIED', decidedBy: u.id, decidedAt: WD.now(), resultDocId: docId, decisionNote: note, resultVersion: job.resultVersion || null });
      WD.audit('AI_APPLY', { type: 'document', id: docId || '', name: job.targetTitle || pl.result?.title || '' }, `${INTENT_LABEL[job.intent]} 승인 · ${note} · "${job.prompt.slice(0, 40)}"`);
    });
    return { docId, note };
  }
  /** 영수증 등 증빙 파일을 문서함에 '파일' 문서로 등록하고 원 문서와 연결 */
  async function saveEvidence(list, d, u) {
    let n = 0;
    for (const ev of list) {
      const rec = await WD.files.get(ev.fileId); if (!rec) continue;
      WD.wf.createDoc({ title: `증빙_${ev.label}`.slice(0, 100), kind: 'file', folderId: d.folderId, content: { fileId: ev.fileId, name: rec.name, size: rec.size, type: rec.type }, docDate: ev.date || WD.ymd(), memo: `"${d.title}" 증빙 (한 줄 AI 영수증 인식)`, tags: ['증빙', '영수증'], refUrl: `#/doc/${d.id}`, note: '영수증 증빙 자동 등록' });
      n++;
    }
    return `증빙 ${n}건 등록`;
  }
  /** 되돌리기: 적용된 AI 수정을 직전 버전 내용으로 새 버전 저장 (이력은 지우지 않음) */
  function revertJob(jobId) {
    WD.blockPreview();
    const u = WD.auth.current();
    const job = (WD.db.aiJobs || []).find((j) => j.id === jobId);
    if (!job || job.status !== 'APPLIED' || job.intent !== 'EDIT' || !job.resultVersion) throw new Error('되돌릴 수 있는 적용 작업이 아닙니다. (새로 만든 문서는 문서함에서 직접 정리하세요)');
    if (!(WD.isTop(u) || job.actorId === u.id || job.decidedBy === u.id)) throw new Error('되돌릴 권한이 없습니다.');
    const d = WD.doc(job.targetDocId); if (!d) throw new Error('문서가 없습니다.');
    const prev = WD.versions(d.id).find((v) => v.version === job.resultVersion - 1);
    if (!prev) throw new Error('직전 버전을 찾지 못했습니다.');
    WD.wf.saveVersion(d.id, clone(prev.content), `한 줄 AI 수정 되돌리기 (v${job.resultVersion} → v${prev.version} 내용 복원)`);
    const nv = WD.doc(d.id).version;
    WD.tx((db) => { const j = db.aiJobs.find((x) => x.id === jobId); j.status = 'REVERTED'; j.revertedAt = WD.now(); j.revertedBy = u.id; WD.audit('AI_REVERT', { type: 'document', id: d.id, name: d.title }, `AI 수정 되돌리기 · v${nv} = v${prev.version} 내용`); });
    return { docId: d.id, version: nv };
  }
  function rejectJob(jobId, reason = '') {
    WD.blockPreview();
    const u = WD.auth.current();
    const job = (WD.db.aiJobs || []).find((j) => j.id === jobId);
    if (!job || !canDecide(job, u)) throw new Error('이 작업을 반려할 권한이 없거나 이미 처리되었습니다.');
    WD.tx((db) => {
      const j = db.aiJobs.find((x) => x.id === jobId);
      Object.assign(j, { status: 'REJECTED', decidedBy: u.id, decidedAt: WD.now(), decisionNote: reason || '반려' });
      WD.audit('AI_REJECT', { type: 'document', id: job.targetDocId || '', name: job.targetTitle || '' }, `"${job.prompt.slice(0, 40)}" 반려${reason ? ' · ' + reason : ''}`);
    });
    if (reason && reason.trim().length >= 4) addLesson({ text: reason.trim(), docType: job.docType, prompt: job.prompt, source: '반려', active: true });
  }

  /* =====================================================================
   * 파이프라인: 한 줄 → ①라우팅 → ②양식 매핑 → ③파싱·생성 → ④Diff·검토 → ⑤작업 저장(검토 필요)
   * ===================================================================== */
  const todayCount = (uid) => (WD.db?.aiJobs || []).filter((j) => j.actorId === uid && String(j.at).slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
  function limitFor(u, p = profile()) { const r = WD.effectiveRole ? WD.effectiveRole(u) : u.role; return WD.isTop(u) ? (p.limits.top || 0) : r === 'manager' ? (p.limits.manager || 0) : (p.limits.staff || 0); }
  function usageToday(u = WD.auth.currentRaw()) { return u ? { used: todayCount(u.id), limit: limitFor(u) } : { used: 0, limit: 0 }; }

  /** 결과 → Diff · 코드 검증 · AI 검토 → 작업 저장 (run · 영수증 등 공용) */
  async function finalize({ prompt, rt, srcs, src, result, target, file, folderId, deep, mask, calls, step, data = '', regs = '', parent = null, extraJob = {}, extraPayload = {}, evalMode = false }) {
    const p = profile(); const u = WD.auth.current();
    const docType = rt.docType; const tier = rt.tier;
    step(4, 'run', '변경점 비교 · 합계/날짜/필수값 코드 검증 중');
    const baseYear = +(String(target?.docDate || WD.ymd()).slice(0, 4));
    let diff = null; let reviewTexts = []; let codeIssues = [];
    if (rt.intent === 'REVIEW') {
      srcs.forEach((s) => {
        const text = s.format === 'html' ? htmlToText(s.html) : s.markdown;
        const tables = s.format === 'html' ? htmlTables(s.html) : s.format === 'sheet' ? s.sheet.map((x) => sheetAoa(x)) : [];
        codeIssues.push(...runChecks({ text, tables, docType: srcs.length > 1 ? (detectDocType(s.label || '', p) || docType) : (docType || detectDocType(s.label || '', p)), p, baseYear, label: srcs.length > 1 ? '[' + s.label + ']' : '문서' }));
        reviewTexts.push({ label: s.label, text: s.markdown, images: s.images });
      });
    } else {
      const sheetText = (sh) => sh.map((x) => sheetAoa(x).map((r) => r.join(' | ')).join('\n')).join('\n');
      const afterText = result.kind === 'sheet' ? sheetText(result.sheet) : htmlToText(result.html);
      const afterTables = result.kind === 'sheet' ? result.sheet.map((x) => sheetAoa(x)) : htmlTables(result.html);
      const beforeText = src && rt.intent === 'EDIT' ? (src.format === 'html' ? htmlToText(src.html) : src.format === 'sheet' ? sheetText(src.sheet) : src.markdown) : (src && parent ? (src.format === 'sheet' ? sheetText(src.sheet) : htmlToText(src.html || '')) : null);
      if (beforeText != null && result.kind !== 'sheet') diff = textDiff(beforeText, afterText);
      if (result.kind === 'sheet') diff = { cells: result.cellChanges, total: result.cellChanges.length, numChanges: result.cellChanges.filter((c) => num(c.before) !== null || num(c.after) !== null).map((c) => c.cell + ': ' + (c.before || '(빈칸)') + ' → ' + c.after) };
      codeIssues = runChecks({ text: afterText, tables: afterTables, docType, before: rt.intent === 'EDIT' ? beforeText : null, p, baseYear, label: '결과' });
      // 요청 범위 검사: 요청 문장에 없는 숫자로 바뀐 곳(합계·소계 줄 제외)은 '요청 외 변경'으로 표시
      if (rt.intent === 'EDIT' && diff?.numDetail?.length) {
        const pn = new Set((String(prompt).match(/\d[\d,.]*/g) || []).map((n) => n.replace(/[,.]$/, '').replace(/,/g, '')));
        const TOT = /(합\s*계|총\s*계|소\s*계|총\s*액|총\s*금액|^\s*계\b)/;
        diff.numDetail.filter((c) => !pn.has(String(c.to).replace(/[,.]$/, '').replace(/,/g, '')) && !TOT.test(c.line)).slice(0, 8).forEach((c) => codeIssues.push({ sev: 'mid', cat: '요청 외 변경', msg: `요청에 없는 숫자 변경: "${c.from} → ${c.to}" (${String(c.line).replace(/\s+/g, ' ').slice(0, 40)})`, fix: '의도한 변경인지 확인하고, 아니면 이어서 수정으로 되돌리기' }));
      }
      reviewTexts = [{ label: rt.intent === 'EDIT' ? '수정본' : '신규 초안', text: result.kind === 'sheet' ? sheetToMarkdown(result.sheet) : htmlToMarkdown(result.html) }];
      if (diff?.numChanges?.length) reviewTexts.push({ label: '숫자 변경 내역', text: diff.numChanges.join('\n') });
    }
    step(4, 'run', '코드 검증 ' + codeIssues.length + '건 · AI 정성 검토 중 (' + (tier === 'heavy' ? 'Opus 교차검토' : 'Sonnet') + ')');
    let ai = null;
    try { ai = await aiReview({ prompt, intent: rt.intent, docType, contents: reviewTexts, codeIssues, tier: rt.intent === 'REVIEW' ? tier : (deep ? 'heavy' : 'main'), mask, regs, data }); calls.push({ step: '④ 검토', ...ai.call }); }
    catch (err) { ai = { score: 0, summary: 'AI 정성 검토 실패: ' + err.message + ' (코드 검증 결과만 표시)', issues: [], failed: true }; }
    const issues = [...codeIssues.map((i) => ({ ...i, code: true })), ...ai.issues].sort((a, b) => ({ high: 0, mid: 1, low: 2 }[a.sev] - { high: 0, mid: 1, low: 2 }[b.sev]));
    const codeScore = scoreOf(codeIssues);
    const score = ai.failed ? codeScore : Math.round((codeScore + ai.score) / 2);
    step(4, 'done', '검토 ' + score + '점 · 위험 ' + issues.filter((i) => i.sev === 'high').length + ' · 주의 ' + issues.filter((i) => i.sev === 'mid').length + (diff ? ' · 변경 ' + diff.total + '곳' : ''));

    step(5, 'run', '작업 이력 저장 중');
    const e = getEngine();
    const usage = calls.reduce((s, c) => { const uu = c.usage || {}; s.in += uu.input_tokens || 0; s.out += uu.output_tokens || 0; s.cacheRead += uu.cache_read_input_tokens || 0; s.cacheWrite += uu.cache_creation_input_tokens || 0; const pr = PRICE[c.tier] || PRICE.main; s.usd += ((uu.input_tokens || 0) + (uu.cache_creation_input_tokens || 0) * 1.25 + (uu.cache_read_input_tokens || 0) * 0.1) / 1e6 * pr[0] + (uu.output_tokens || 0) / 1e6 * pr[1]; return s; }, { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0 });
    const job = {
      id: WD.uid('aij'), at: WD.now(), actorId: u.id, actorName: u.name, prompt, intent: rt.intent, docType, routeVia: rt.via,
      targetDocId: target?.id || parent?.targetDocId || null, targetTitle: target?.title || parent?.targetTitle || file?.name || null, targetKind: target?.kind || parent?.targetKind || (file ? 'file' : null), baseVersion: parent ? parent.baseVersion : (target?.version || null),
      extraTargets: rt.targets.slice(1).map((t) => ({ id: t.doc.id, title: t.doc.title })),
      folderId: folderId || parent?.folderId || target?.folderId || null, title: result?.title || parent?.title || null,
      status: 'REVIEW_NEEDED', score, high: issues.filter((i) => i.sev === 'high').length, mid: issues.filter((i) => i.sev === 'mid').length,
      engine: e.mode === 'fallback' ? 'Gemini 대체' : 'Claude(' + [...new Set(calls.map((c) => c.tier))].join('/') + ')', tier,
      usage, masked: !!mask, parentJobId: parent?.id || null, chainRoot: parent ? (parent.chainRoot || parent.id) : null, chainDepth: parent ? (parent.chainDepth || 0) + 1 : 0,
      editMode: result?.mode || null, usedData: !!data, usedRegs: !!regs, ...extraJob,
    };
    const payload = { result, diff: diff && { ...diff, rows: diff.rows?.slice(0, 600) }, issues, aiSummary: ai.summary, calls, dataCtx: data ? data.slice(0, 4000) : '', regCtx: regs ? regs.slice(0, 4000) : '', route: { ...rt, targets: rt.targets.map((t) => ({ id: t.doc.id, title: t.doc.title, via: t.via, score: t.score })), refs: rt.refs.map((r) => ({ id: r.doc.id, title: r.doc.title, score: r.score, via: r.via })), template: rt.template ? { id: rt.template.id, title: rt.template.title } : null, calls: undefined }, sources: srcs.map((s) => ({ label: s.label, via: s.via, format: s.format })), ...extraPayload };
    if (evalMode) { step(5, 'done', '평가 모드 · 저장하지 않음'); return { job: { ...job, evalMode: true }, payload }; }
    await saveJob(job, payload);
    if (parent) WD.tx((db) => { const pj = db.aiJobs.find((x) => x.id === parent.id); if (pj && pj.status === 'REVIEW_NEEDED') { pj.status = 'SUPERSEDED'; pj.supersededBy = job.id; } });
    step(5, 'done', (parent ? '이어서 수정 ' + job.chainDepth + '차 · ' : '') + '검토 필요 상태로 저장 · 원본 보존');
    return { job, payload };
  }

  /* =====================================================================
   * 파이프라인: 한 줄 → ①라우팅 → ②양식 매핑 → ③파싱·생성 → ④Diff·검토 → ⑤작업 저장(검토 필요)
   *   parentJobId: 직전 초안을 이어서 수정 (승인 전 다듬기) / forceIntent·targetIds: 에이전트 도구 호출용
   * ===================================================================== */
  async function run({ prompt, targetId = null, targetIds = [], file = null, folderId = null, deep = false, mask = true, onStep = () => {}, forceIntent = null, parentJobId = null, evalMode = false }) {
    prompt = String(prompt || '').trim();
    if (prompt.length < 2 || (!parentJobId && prompt.length < 4)) throw new Error('무엇을 할지 한 줄로 적어 주세요. 예) "12월 결과보고서 참여 인원 48명으로 고치고 합계 맞춰 줘"');
    WD.blockPreview();
    const u = WD.auth.current(); if (!u) throw new Error('로그인이 필요합니다.');
    const p = profile();
    const lim = limitFor(u, p); const used = todayCount(u.id);
    if (evalMode && !WD.isTop(u)) throw new Error('평가 모드는 대표·관리자만 쓸 수 있습니다.');
    if (!evalMode && lim && used >= lim) throw new Error('오늘 사용 한도(' + lim + '회)를 모두 썼습니다. 내일 다시 쓰거나 대표에게 한도 조정을 요청하세요.');
    let deepNote = '';
    if (deep && !WD.isTop(u)) { deep = false; deepNote = ' · 정밀 모드(Opus)는 대표·관리자 전용이라 Sonnet으로 실행'; }
    const calls = [];
    const step = (n, state, detail = '') => onStep(n, state, detail);

    // 이어서 수정
    let parent = null; let parentPl = null;
    if (parentJobId) {
      parent = (WD.db.aiJobs || []).find((j) => j.id === parentJobId);
      if (!parent) throw new Error('이어서 수정할 이전 작업을 찾지 못했습니다.');
      if (!canDecide(parent, u)) throw new Error('이미 처리된 작업이거나 권한이 없어 이어서 수정할 수 없습니다.');
      parentPl = await loadPayload(parent);
      if (!evalMode) addLesson({ text: prompt, docType: parent.docType, prompt: parent.prompt, source: '후속 수정', active: false });
    }

    // ① 라우팅
    step(1, 'run', parent ? '이전 초안을 이어서 수정 준비' : '요청 의도와 대상 문서를 찾는 중');
    let rt;
    if (parent && parent.intent !== 'REVIEW') {
      rt = { intent: parent.intent, via: 'chain', confidence: 1, docType: parent.docType, targets: [], refs: [], template: null, tier: deep ? 'heavy' : (parent.tier || 'main'), calls: [] };
    } else if (parent && parent.intent === 'REVIEW') {
      rt = await route({ prompt, targetIds: [parent.targetDocId, ...(parent.extraTargets || []).map((t) => t.id)].filter(Boolean).slice(0, 1), deep, forceIntent: 'EDIT' });
      prompt = prompt + '\n\n[직전 검토 리포트 지적 사항 — 요청과 관련된 것만 반영]\n' + (parentPl.issues || []).slice(0, 15).map((i) => '- ' + i.cat + ': ' + i.msg + (i.fix ? ' → ' + i.fix : '')).join('\n');
    } else {
      rt = await route({ prompt, targetId, targetIds, file, deep, forceIntent });
    }
    calls.push(...rt.calls);
    const target = rt.targets[0]?.doc || null;
    if (!parent || parent.intent === 'REVIEW') {
      if ((rt.intent === 'EDIT' || rt.intent === 'REVIEW') && !target && !file) throw new Error('수정·검토할 대상 문서를 찾지 못했습니다. @로 문서를 지정하거나 [대상 문서]에서 고르거나 파일을 첨부해 주세요.');
      if (rt.intent === 'EDIT' && target && !WD.sec.canEdit(target, u) && !['file', 'hwp'].includes(target.kind)) throw new Error(target.locked ? '"' + target.title + '"은(는) 승인·잠금된 문서라 수정할 수 없습니다. 새 문서로 작성하도록 요청해 보세요.' : '"' + target.title + '" 편집 권한이 없습니다.');
    }
    const tgtLabel = parent && parent.intent !== 'REVIEW' ? '이전 초안 "' + (parent.title || parent.targetTitle || '') + '"' : target ? '"' + target.title + '"' : file ? '첨부 "' + file.name + '"' : '새 문서';
    step(1, 'done', INTENT_LABEL[rt.intent] + ' · ' + tgtLabel + (rt.targets.length > 1 ? ' 외 ' + (rt.targets.length - 1) + '건' : '') + ' · ' + ({ ai: 'Haiku 분류', tool: '도구 지정', chain: '이어서 수정', ml: '자체 학습 분류기 ' + Math.round(rt.confidence * 100) + '%' }[rt.via] || '규칙 분류') + deepNote);

    // ② 양식·규정 매핑 + 실제 데이터 + 근거 규정
    step(2, 'run', '조합 표준 양식·규정·실제 데이터 불러오는 중');
    const docType = rt.docType;
    const data = WD.docai.dataContext ? WD.docai.dataContext({ prompt, docType, user: u }) : '';
    const shots = WD.docai.fewShot ? WD.docai.fewShot({ prompt, docType, intent: parent && parent.intent !== 'REVIEW' ? 'EDIT' : rt.intent }) : ''; // 승인된 과거 사례 (few-shot)
    const regs = (WD.docai.regContext ? WD.docai.regContext({ query: prompt + ' ' + (docType || ''), exclude: rt.targets.map((t) => t.doc.id), k: 4 }) : '') + shots;
    step(2, 'done', (docType || '유형 자동') + (docType && p.docTypes[docType] ? ' · 필수 ' + p.docTypes[docType].length + '항목' : '') + (rt.template ? ' · 양식 "' + rt.template.title + '"' : '') + (rt.refs.length ? ' · 참고 ' + rt.refs.length + '건' : '') + (data ? ' · 실제 데이터 연결' : '') + (regs && regs !== shots ? ' · 근거 규정' : '') + (shots ? ' · 승인 사례 참고' : '') + ' · 규정 캐시');

    // ③ 파싱 · 생성
    step(3, 'run', '문서 읽는 중');
    let src = null; const srcs = [];
    if (parent && parent.intent !== 'REVIEW') {
      const r0 = parentPl.result;
      src = r0.kind === 'sheet' ? { format: 'sheet', sheet: clone(r0.sheet), markdown: sheetToMarkdown(r0.sheet), via: '이전 초안' } : { format: 'html', html: r0.html, markdown: htmlToMarkdown(r0.html), via: '이전 초안' };
      src.label = '이전 초안'; srcs.push(src);
    }
    if (file) { const s = await extractBlob(file, file.name); s.label = '첨부 ' + file.name; srcs.push(s); if (!src) src = s; }
    for (const t of rt.targets) { const s = await extractDoc(t.doc); s.label = t.doc.title; s.doc = t.doc; srcs.push(s); if (!src) src = s; }
    const tier = rt.tier;
    const engineName = getEngine().mode === 'fallback' ? 'Gemini' : 'Claude ' + (tier === 'heavy' ? 'Opus' : 'Sonnet');
    let result = null;
    if (rt.intent === 'EDIT' || (parent && parent.intent === 'CREATE')) {
      step(3, 'run', srcs[0].via + ' → ' + engineName + ' 수정 중');
      if (src.format === 'sheet') result = await editSheet({ prompt, src, docType, tier, mask, data });
      else if (src.format === 'image') result = await createDoc({ prompt: prompt + '\n(첨부 이미지 문서의 내용을 그대로 옮겨 적되 요청한 부분만 고친 문서를 만든다)', docType, tier, refs: [], template: null, src, mask, data, regs });
      else result = await editHtml({ prompt, src: src.html ? src : { ...src, html: '', markdown: src.markdown }, docType, tier, mask, title: src.doc?.title || parent?.title || file?.name, data, regs });
      if (parent && parent.intent === 'CREATE') { result.title = parentPl.result.title; result.summary = parentPl.result.summary; result.tags = parentPl.result.tags; }
      calls.push({ step: '③ 수정', ...result.call });
    } else if (rt.intent === 'CREATE') {
      step(3, 'run', (src ? src.via + ' → ' : '') + engineName + ' 새 문서 작성 중');
      result = await createDoc({ prompt, docType, tier, refs: rt.refs, template: rt.template, src, mask, data, regs });
      calls.push({ step: '③ 작성', ...result.call });
    }
    step(3, 'done', rt.intent === 'REVIEW' ? srcs.map((s) => s.via).join(' / ') : result.kind === 'sheet' ? '셀 ' + result.cellChanges.length + '곳 변경' : (srcs[0]?.via || '새 문서') + ' → 초안 완성' + ({ section: ' (섹션 단위 수정 ' + (result.touched || []).length + '곳)', slots: ' (필수 항목 슬롯 채우기)', template: ' (표준 양식)' }[result.mode] || ''));

    return finalize({ prompt, rt, srcs, src, result, target, file, folderId, deep, mask, calls, step, data, regs, parent, evalMode });
  }

  WD.docai = {
    DEFAULT_PROFILE, DEFAULT_MODELS, TIER_LABEL, INTENT_LABEL, JOB_STATUS,
    profile, saveProfile, profileBlock, getEngine, saveLocalEngine, engineLabel, llm,
    route, search, detectDocType, extractBlob, extractDoc, runChecks, textDiff, sanitizeHtml, htmlToText, htmlToMarkdown, htmlTables, sheetToMarkdown, maskPII,
    run, finalize, createMsg, editMsg, createTarget, editTarget, jobs, loadPayload, applyJob, rejectJob, revertJob, canDecide, addLesson, usageToday, claudeFetch, splitSections, sheetAoa, aoaToSheet, cellRef, colName, grams, num, pick, parseJson, docPlain, getProfileRaw: () => WD.db?.docaiProfile || null,
    async health() { const e = getEngine(); if (e.mode !== 'proxy') return null; const r = await fetch(`${e.proxyUrl}/health`); return r.json(); },
  };
})();
