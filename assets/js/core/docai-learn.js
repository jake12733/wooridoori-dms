/**
 * 우리두리사회적협동조합 DMS — 한 줄 문서 AI 3차: "AI 학습 센터" (docai-learn.js)
 * -------------------------------------------------------------------------
 * AI 용어 12개(LLM~AGI)를 실제 기능으로 옮긴 모듈. docai.js · docai-plus.js 다음에 로드.
 *   ③ RLHF식 피드백     rate() · 승인/반려/이어서 수정에서 선호 쌍(선택 vs 거절) 자동 수집
 *   ④ 파인튜닝          buildDataset(): Vertex AI Gemini SFT JSONL · 대화형 JSONL · DPO 선호 쌍 · 학습/검증 분할
 *                       tunedCall(): Worker /tuned 로 튜닝 모델 호출 (Vertex 엔드포인트 또는 OpenAI 호환 오픈모델)
 *   (ML)               로컬 나이브 베이즈 분류기 — 승인된 요청으로 의도·문서유형을 학습해 Haiku 호출을 건너뜀
 *   ⑤ 프롬프트 엔지니어링 lintPrompt() 빠진 정보 안내 · improvePrompt() AI로 요청 다듬기
 *   ⑥ 지식 베이스        용어집 + 권한 안 문서 섹션 색인
 *   ⑦ RAG              askKnowledge(): BM25 검색 → 출처 번호를 단 답변, 근거 없으면 "자료 없음"
 *   ⑧ MCP              connectors() · mcpManifest() (+ server/mcp/ 참고 서버)
 *   ⑨ AI 에이전트        도구 추가: ask_knowledge · add_deadline · calendar_link · email_draft_link · queue_notification
 *   ⑩ 워크플로우 자동화   규칙(트리거→동작): 아침 브리핑 · 저점수 알림 · 승인 시 Slack · 마감 D-7 초안 · 자동 재학습
 *   ⑪ 하네스            역할별 도구 권한 · 쓰기 한도 · 외부 발송은 사람 클릭 · AI 행동 기록
 *   모범 사례 few-shot   승인된 과거 결과를 다음 작성 때 "문체 참고"로 붙임 (파인튜닝 없이 회사 스타일 학습)
 *   평가(골든 세트)      정답 조건이 있는 사례를 돌려 점수 기록 → 기본 모델 vs 튜닝 모델 비교
 */
(() => {
  'use strict';
  const WD = window.WD;
  const D = WD && WD.docai;
  if (!D) return;
  const esc = (s) => (WD.esc ? WD.esc(s) : String(s ?? ''));
  const now = () => (WD.now ? WD.now() : new Date().toISOString());
  const uid = (p) => (WD.uid ? WD.uid(p) : p + '_' + Math.random().toString(36).slice(2, 10));
  const me = () => WD.auth?.currentRaw?.() || null;
  const ymd = (d = new Date()) => (WD.ymd ? WD.ymd(d) : new Date(d).toISOString().slice(0, 10));

  Object.assign(WD.AUDIT_LABEL || {}, { AI_LEARN: 'AI 학습·평가', AI_FEEDBACK: 'AI 결과 평가', AI_AUTO: 'AI 자동화', AI_SEND: 'AI 외부 발송' });

  /* =====================================================================
   * 설정 (학습 · 튜닝 · 하네스 · 자동화)
   * ===================================================================== */
  const TOOL_LEVEL = {
    search_documents: 'read', read_document: 'read', list_templates: 'read', get_data: 'read', ask_regulation: 'read', ask_knowledge: 'read', calendar_link: 'read', email_draft_link: 'read',
    create_document: 'draft', edit_document: 'draft', review_documents: 'draft', revise_draft: 'draft',
    add_deadline: 'write', queue_notification: 'external',
  };
  const LEVEL_LABEL = { read: '읽기·조회', draft: '초안 만들기(검토 필요)', write: '시스템에 기록', external: '외부 발송 대기열' };
  const DEFAULT_AUTOMATIONS = [
    { id: 'auto_digest', name: '아침 브리핑: 승인 대기·마감·저점수 초안 요약', trigger: 'daily', action: 'digest', enabled: true },
    { id: 'auto_lowscore', name: '검토 70점 미만 초안이 생기면 대표·관리자에게 알림', trigger: 'job_created', action: 'notify_top', maxScore: 70, enabled: true },
    { id: 'auto_applied_slack', name: '초안이 승인되면 Slack 채널에 알림 (발송 대기열)', trigger: 'job_applied', action: 'slack', enabled: false },
    { id: 'auto_deadline_draft', name: '서류 마감 D-7이 되면 초안을 미리 작성 (검토 필요로 저장)', trigger: 'daily', action: 'deadline_draft', enabled: false },
    { id: 'auto_retrain', name: '승인 5건마다 자체 분류기 다시 학습', trigger: 'job_applied', action: 'retrain', every: 5, enabled: true },
  ];
  const DEFAULT_LEARN = {
    fewShot: true, fewShotK: 2,
    mlRoute: true, mlThreshold: 0.8,
    glossaryOn: true,
    tuned: { enabled: false, label: '', note: '' },
    harness: { roles: { staff: ['read', 'draft'], manager: ['read', 'draft', 'write'], top: ['read', 'draft', 'write', 'external'] }, maxWrites: 3, externalNeedsClick: true, maxSteps: 7 },
    automations: DEFAULT_AUTOMATIONS,
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  function settings() {
    const s = WD.db?.docaiLearn || {};
    const out = { ...clone(DEFAULT_LEARN), ...clone(s) };
    out.tuned = { ...DEFAULT_LEARN.tuned, ...(s.tuned || {}) };
    out.harness = { ...clone(DEFAULT_LEARN.harness), ...(s.harness || {}) };
    out.harness.roles = { ...clone(DEFAULT_LEARN.harness.roles), ...((s.harness || {}).roles || {}) };
    const saved = Array.isArray(s.automations) ? s.automations : [];
    out.automations = DEFAULT_AUTOMATIONS.map((a) => ({ ...a, ...(saved.find((x) => x.id === a.id) || {}) }));
    return out;
  }
  function saveSettings(patch, why = '학습·하네스 설정 변경') {
    WD.blockPreview && WD.blockPreview();
    const u = WD.auth.current(); if (!WD.isTop(u)) throw new Error('AI 학습·하네스 설정은 대표·관리자만 바꿀 수 있습니다.');
    WD.tx((db) => { db.docaiLearn = { ...(db.docaiLearn || {}), ...clone(patch), updatedAt: now(), updatedBy: u.id }; WD.audit('AI_LEARN', { type: 'docai', name: '학습 센터' }, why); });
  }

  /* =====================================================================
   * ⑪ 하네스 — 역할별 도구 권한
   * ===================================================================== */
  function roleKey(u = me()) { if (!u) return 'staff'; if (WD.isTop(u)) return 'top'; const r = WD.effectiveRole ? WD.effectiveRole(u) : u.role; return r === 'manager' ? 'manager' : 'staff'; }
  function canUseTool(name, u = me()) {
    const lv = TOOL_LEVEL[name]; if (!lv) return true;
    return (settings().harness.roles[roleKey(u)] || []).includes(lv);
  }
  function toolsFor(u = me()) { return D.TOOLS.filter((t) => canUseTool(t.name, u)); }
  function harnessGet() { return settings().harness; }
  function actionLog(limit = 80) { return (WD.db?.auditLogs || []).filter((r) => /^AI_/.test(r.action)).slice(0, limit); }

  /* =====================================================================
   * ③ RLHF식 피드백 · 선호 쌍 · 승인 사례 수집
   * ===================================================================== */
  function feedback() { return WD.db?.docaiFeedback || []; }
  function myRating(jobId, u = me()) { return feedback().find((f) => f.jobId === jobId && f.by === u?.id) || null; }
  function rate(jobId, { value = 1, note = '', tags = [] } = {}) {
    WD.blockPreview && WD.blockPreview();
    const u = WD.auth.current(); const job = (WD.db.aiJobs || []).find((j) => j.id === jobId);
    if (!job) throw new Error('작업을 찾을 수 없습니다.');
    value = value > 0 ? 1 : -1; note = String(note || '').trim().slice(0, 200);
    WD.tx((db) => {
      db.docaiFeedback = db.docaiFeedback || [];
      const prev = db.docaiFeedback.find((f) => f.jobId === jobId && f.by === u.id);
      const row = { id: prev?.id || uid('fb'), jobId, by: u.id, value, note, tags: (tags || []).slice(0, 5), intent: job.intent, docType: job.docType, prompt: job.prompt.slice(0, 200), at: now() };
      if (prev) Object.assign(prev, row); else db.docaiFeedback.unshift(row);
      if (db.docaiFeedback.length > 1000) db.docaiFeedback.length = 1000;
      const ex = (db.docaiExamples || []).find((e) => e.jobId === jobId); if (ex) ex.rating = value;
      WD.audit('AI_FEEDBACK', { type: 'aijob', id: jobId, name: job.title || job.targetTitle || '' }, (value > 0 ? '좋아요' : '아쉬워요') + (note ? ' · ' + note : ''));
    });
    if (value < 0 && note.length >= 4) D.addLesson({ text: note, docType: job.docType, prompt: job.prompt, source: '평가', active: false });
    return myRating(jobId, u);
  }
  function examples() { return WD.db?.docaiExamples || []; }
  function pairs() { return WD.db?.docaiPairs || []; }
  /** 승인된 결과를 '모범 사례'로 저장 (few-shot 재료) + 이어서 수정 체인이면 선호 쌍 기록 */
  async function harvest(jobId) {
    const job = (WD.db.aiJobs || []).find((j) => j.id === jobId); if (!job || !['APPLIED', 'REVIEWED'].includes(job.status)) return;
    if (job.intent === 'REVIEW') return;
    let pl = null; try { pl = await D.loadPayload(job); } catch (e) { return; }
    const r = pl.result || {};
    const text = r.kind === 'sheet' ? (r.cellChanges || []).map((c) => `${c.cell}: ${c.before || '(빈칸)'} → ${c.after}`).join('\n') : D.htmlToText(r.html || '');
    const ex = { id: uid('ex'), jobId, intent: job.intent, docType: job.docType, kind: r.kind, prompt: job.prompt.slice(0, 300), title: r.title || job.targetTitle || '', changes: (r.changes || []).slice(0, 8), excerpt: D.maskPII(text).slice(0, 1200), score: job.score, rating: myRating(jobId)?.value || 0, at: now(), active: true };
    WD.tx((db) => {
      db.docaiExamples = db.docaiExamples || [];
      if (db.docaiExamples.some((e) => e.jobId === jobId)) return;
      db.docaiExamples.unshift(ex); if (db.docaiExamples.length > 120) db.docaiExamples.length = 120;
      if (job.chainRoot || job.parentJobId) {
        db.docaiPairs = db.docaiPairs || [];
        const chain = (db.aiJobs || []).filter((j) => j.id === job.chainRoot || j.chainRoot === job.chainRoot || j.id === job.parentJobId);
        const rejected = chain.filter((j) => j.id !== job.id && j.status === 'SUPERSEDED').map((j) => j.id);
        const root = (db.aiJobs || []).find((j) => j.id === (job.chainRoot || job.parentJobId));
        if (rejected.length && root) db.docaiPairs.unshift({ id: uid('pr'), chosen: job.id, rejected, rootPrompt: root.prompt, followups: chain.filter((j) => j.chainDepth > 0).sort((a, b) => a.chainDepth - b.chainDepth).map((j) => j.prompt.slice(0, 160)), intent: job.intent, docType: job.docType, at: now() });
        if (db.docaiPairs.length > 300) db.docaiPairs.length = 300;
      }
    });
  }
  function toggleExample(id, active) { WD.tx((db) => { const e = (db.docaiExamples || []).find((x) => x.id === id); if (e) e.active = !!active; }); }

  /* ---- 모범 사례 few-shot: 파인튜닝 없이 "우리 조합 스타일"을 매 요청에 보여줌 ---- */
  function sim(a, b) { const A = new Set(D.grams(a)); const B = new Set(D.grams(b)); if (!A.size || !B.size) return 0; let n = 0; A.forEach((g) => { if (B.has(g)) n++; }); return n / Math.sqrt(A.size * B.size); }
  function pickExamples({ prompt, docType, intent, k }) {
    return examples().filter((e) => e.active !== false && e.rating >= 0 && e.intent === intent && e.kind !== 'sheet')
      .map((e) => ({ e, s: sim(prompt, e.prompt) * 0.6 + (docType && e.docType === docType ? 0.35 : 0) + (e.rating > 0 ? 0.1 : 0) + (e.score || 0) / 2000 }))
      .filter((x) => x.s >= 0.25).sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.e);
  }
  function fewShot({ prompt = '', docType = null, intent = 'CREATE' } = {}) {
    const st = settings(); if (!st.fewShot || intent === 'REVIEW') return '';
    const list = pickExamples({ prompt, docType, intent, k: st.fewShotK || 2 }); if (!list.length) return '';
    return `\n[우리 조합이 승인한 과거 사례 — 문체·구성·표현 방식만 참고. 수치·날짜·이름·장소는 절대 복사하지 말 것]\n${list.map((e, i) => intent === 'EDIT'
      ? `--- 사례 ${i + 1} (${e.docType || '일반'}) 요청: "${e.prompt.slice(0, 120)}"\n승인된 변경: ${(e.changes || []).join(' / ') || '(기록 없음)'}`
      : `--- 사례 ${i + 1} (${e.docType || '일반'}) 요청: "${e.prompt.slice(0, 120)}"\n${e.excerpt.slice(0, 700)}`).join('\n')}\n`;
  }

  /* =====================================================================
   * ⑥ 지식 베이스 — 용어집 (회사 전문 용어를 매 요청 규정 블록에 고정)
   * ===================================================================== */
  function glossary() { return WD.db?.docaiGlossary || []; }
  function addTerm({ term, meaning }) {
    WD.blockPreview && WD.blockPreview(); const u = WD.auth.current();
    term = String(term || '').trim().slice(0, 40); meaning = String(meaning || '').trim().slice(0, 200);
    if (!term || !meaning) throw new Error('용어와 뜻을 모두 입력하세요.');
    WD.tx((db) => { db.docaiGlossary = db.docaiGlossary || []; const ex = db.docaiGlossary.find((g) => g.term === term); if (ex) Object.assign(ex, { meaning, at: now(), by: u.id }); else db.docaiGlossary.push({ id: uid('gl'), term, meaning, at: now(), by: u.id }); if (db.docaiGlossary.length > 200) db.docaiGlossary.length = 200; });
    kbCache = null;
  }
  function removeTerm(id) { WD.tx((db) => { db.docaiGlossary = (db.docaiGlossary || []).filter((g) => g.id !== id); }); kbCache = null; }
  function glossaryBlock() {
    if (!WD.db || !settings().glossaryOn) return '';
    const g = glossary().slice(0, 80); if (!g.length) return '';
    return `\n\n## 우리 조합 용어집 (내부 용어 → 뜻. 문서에는 이 뜻에 맞게 쓴다)\n${g.map((x) => `- ${x.term}: ${x.meaning}`).join('\n')}`;
  }

  /* =====================================================================
   * ⑦ RAG — 지식 베이스 검색(BM25, 한글 2-gram) → 출처 달린 답변
   * ===================================================================== */
  let kbCache = null;
  function kbChunks() {
    const docs = (WD.api?.documents?.visible ? WD.api.documents.visible() : []).filter((d) => d.kind === 'doc' || d.kind === 'sheet');
    const key = docs.length + ':' + docs.reduce((m, d) => (d.updatedAt > m ? d.updatedAt : m), '') + ':' + glossary().length;
    if (kbCache?.key === key) return kbCache;
    const chunks = [];
    docs.forEach((d) => {
      const v = WD.latest ? WD.latest(d.id) : null; const c = v?.content;
      if (d.kind === 'doc' && typeof c === 'string') {
        const secs = D.splitSections(c); const list = secs.length ? secs : [{ head: d.title, html: c }];
        list.forEach((s) => { const t = D.htmlToText(s.html); for (let i = 0; i < t.length; i += 800) chunks.push({ docId: d.id, title: d.title, head: s.head || d.title, text: t.slice(i, i + 900) }); });
      } else if (d.kind === 'sheet') chunks.push({ docId: d.id, title: d.title, head: '표', text: D.docPlain(d, 1500) });
    });
    glossary().forEach((g) => chunks.push({ docId: null, title: '용어집', head: g.term, text: `${g.term}: ${g.meaning}` }));
    kbCache = indexChunks(chunks, key);
    return kbCache;
  }
  function indexChunks(chunks, key = '') {
    const df = new Map(); let total = 0;
    chunks.forEach((ch) => { ch.tf = new Map(); const gs = D.grams(ch.title + ' ' + ch.head + ' ' + ch.text); ch.len = gs.length || 1; total += ch.len; gs.forEach((g) => ch.tf.set(g, (ch.tf.get(g) || 0) + 1)); ch.tf.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1)); });
    return { key, chunks, df, N: chunks.length || 1, avg: total / (chunks.length || 1) };
  }
  function kbSearch(query, opts = {}) { return bm25(kbChunks(), query, opts); }
  function bm25(idx, query, { k = 5, minScore = 1.2 } = {}) {
    const q = [...new Set(D.grams(query))]; if (!q.length) return [];
    const k1 = 1.4, b = 0.75;
    return idx.chunks.map((ch) => {
      let s = 0; q.forEach((g) => { const f = ch.tf.get(g); if (!f) return; const n = idx.df.get(g) || 0; const idf = Math.log(1 + (idx.N - n + 0.5) / (n + 0.5)); s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * ch.len / idx.avg)); });
      return { ...ch, score: Math.round(s * 100) / 100 };
    }).filter((x) => x.score >= minScore).sort((a, b2) => b2.score - a.score).slice(0, k).map(({ tf, len, ...rest }) => rest);
  }
  async function askKnowledge(question, { k = 5 } = {}) {
    question = String(question || '').trim(); if (question.length < 2) throw new Error('질문을 입력하세요.');
    const hits = kbSearch(question, { k });
    if (!hits.length) return { answer: '등록된 문서·용어집에서 근거를 찾지 못했습니다. 자료가 없으면 AI가 지어내지 않도록 답하지 않습니다. 관련 규정·매뉴얼을 문서함에 올리거나 용어집에 추가해 주세요.', sources: [], grounded: false };
    const ctx = hits.map((h, i) => `[${i + 1}] ${h.title} > ${h.head}\n${D.maskPII(h.text)}`).join('\n\n');
    const r = await D.llm({ tier: 'light', json: true, maxTokens: 900, useTuned: false, system: '너는 조합 내부 자료로만 답하는 안내 담당이다. 자료에 없는 내용은 "자료에 없음"이라고 말한다.', prompt: `[질문] ${question}\n\n[검색된 자료]\n${ctx}\n\n규칙: 위 자료에 있는 내용만 쓴다. 문장 끝에 근거 번호를 [1]처럼 붙인다. 자료로 답할 수 없으면 grounded=false.\nJSON: {"answer":"3~5문장 답변","used":[1,2],"grounded":true}` });
    const d = r.data || {};
    const used = (Array.isArray(d.used) ? d.used : []).map(Number).filter((n) => n >= 1 && n <= hits.length);
    return { answer: String(d.answer || r.text || ''), sources: hits.map((h, i) => ({ n: i + 1, ...h, used: used.includes(i + 1) })), grounded: d.grounded !== false, engine: r.engine, model: r.model };
  }

  /* =====================================================================
   * (머신러닝) 로컬 다항 나이브 베이즈 분류기 — 의도·문서 유형
   * ===================================================================== */
  const SEED = [
    ['12월 결과보고서 참여 인원 48명으로 고쳐 줘', 'EDIT', '결과보고서'], ['결과보고서 운영 기간을 1월 22일까지로 바꿔 줘', 'EDIT', '결과보고서'], ['보고서에 성과 항목 추가해 줘', 'EDIT', '결과보고서'],
    ['정산서 합계를 항목 합에 맞게 고쳐 줘', 'EDIT', '정산서'], ['간식비 단가 3,500원으로 변경해 줘', 'EDIT', '정산서'], ['집행 내역에서 교통비 행 삭제해 줘', 'EDIT', '정산서'],
    ['안내문 장소를 2층 교육실로 바꿔 줘', 'EDIT', '공문·안내문'], ['가정통신문 신청 마감일 12월 24일로 수정', 'EDIT', '가정통신문'], ['회의록 결정 사항에 담당자 넣어 줘', 'EDIT', '회의록'],
    ['일정표 수요일 프로그램 담당을 김강사로 교체', 'EDIT', '일정표'], ['계획서 예산 표 늘려 줘', 'EDIT', '사업계획서'], ['문장 좀 더 짧게 다듬어 줘', 'EDIT', null],
    ['겨울방학 공유학교 가정통신문 새로 작성해 줘', 'CREATE', '가정통신문'], ['학부모 안내 가정통신문 만들어 줘', 'CREATE', '가정통신문'], ['1월 운영위원회 회의록 초안 써 줘', 'CREATE', '회의록'],
    ['2027년 공유학교 사업계획서 작성', 'CREATE', '사업계획서'], ['협조 요청 공문 새로 만들어 줘', 'CREATE', '공문·안내문'], ['프로그램 일정표 만들어 줘', 'CREATE', '일정표'],
    ['12월 공유학교 결과보고서 작성해 줘', 'CREATE', '결과보고서'], ['강사비 지급 기안서 올려 줘', 'CREATE', '기안서'], ['겨울 캠프 정산서 새로 만들어 줘', 'CREATE', '정산서'],
    ['봄학기 모집 안내문 써 줘', 'CREATE', '공문·안내문'], ['품의서 하나 뽑아 줘', 'CREATE', '기안서'], ['신규 사업 제안서 초안', 'CREATE', '사업계획서'],
    ['정산서 합계 맞는지 검토해 줘', 'REVIEW', '정산서'], ['결과보고서 틀린 곳 있는지 봐 줘', 'REVIEW', '결과보고서'], ['출석부와 결과보고서 인원 대조해 줘', 'REVIEW', '결과보고서'],
    ['안내문 오탈자 점검', 'REVIEW', '공문·안내문'], ['가정통신문 날짜 요일 맞는지 확인해 줘', 'REVIEW', '가정통신문'], ['회의록 빠진 항목 있는지 체크', 'REVIEW', '회의록'],
    ['계획서 규정 위반 소지 검토', 'REVIEW', '사업계획서'], ['일정표 공휴일 겹치는지 확인', 'REVIEW', '일정표'], ['기안서 누락 확인해 줘', 'REVIEW', '기안서'],
    ['이 문서 검수해 줘', 'REVIEW', null], ['영수증 금액이랑 정산표 교차 검증', 'REVIEW', '정산서'], ['보고서 숫자 오류 찾아 줘', 'REVIEW', '결과보고서'],
    ['안내문 날짜를 1월 15일로 수정해 줘', 'EDIT', '공문·안내문'], ['문의 전화번호 031-555-1234로 변경', 'EDIT', '가정통신문'], ['표에 행 하나 추가해 줘', 'EDIT', null], ['마지막 문단 지워 줘', 'EDIT', null],
    ['경어체로 통일해서 다듬어 줘', 'EDIT', null], ['참가비 무료로 고쳐', 'EDIT', '가정통신문'], ['장소를 체육관으로 옮겨 줘', 'EDIT', '일정표'], ['강사비 금액 맞춰 줘', 'EDIT', '정산서'], ['제목 바꿔 줘', 'EDIT', null], ['오타 정정해 줘', 'EDIT', null],
    ['설명회 안내문 하나 만들어', 'CREATE', '공문·안내문'], ['이사회 회의록 작성해', 'CREATE', '회의록'], ['여름 캠프 계획서 초안 뽑아 줘', 'CREATE', '사업계획서'], ['자원봉사 모집 공지 새로 써', 'CREATE', '공문·안내문'],
    ['월간 프로그램 일정표 생성해 줘', 'CREATE', '일정표'], ['후원자 감사 편지 써 줘', 'CREATE', null], ['정산서 새 문서로 만들어 줘', 'CREATE', '정산서'], ['봄 학기 결과보고서 초안 작성', 'CREATE', '결과보고서'],
    ['맞춤법 점검해 줘', 'REVIEW', null], ['합계 틀린 데 있나 봐 줘', 'REVIEW', '정산서'], ['규정에 맞는지 검토', 'REVIEW', null], ['두 문서 금액 일치하는지 대조', 'REVIEW', null],
    ['날짜 오류 없는지 확인해 줘', 'REVIEW', null], ['누락된 항목 찾아 줘', 'REVIEW', null], ['요일 맞는지 체크해 줘', 'REVIEW', '일정표'], ['공문 형식 검증해 줘', 'REVIEW', '공문·안내문'],
  ];
  /** 특징 추출: 의도(intent)는 동사·어미 위주(단어 앞 2자·끝 2자·마지막 두 단어), 문서 유형은 주제어 2-gram 위주 */
  function feats(s, key = 'intent') {
    const t = String(s || '').toLowerCase().replace(/@\[[^\]]*\]|「[^」]*」/g, ' ');
    const words = t.match(/[가-힣]+|[a-z]+/g) || []; const out = [];
    if (key === 'intent') {
      words.forEach((w) => { if (w.length < 2) return; out.push('p:' + w.slice(0, 2)); out.push('s:' + w.slice(-2)); });
      words.slice(-2).forEach((w) => out.push('e:' + w.slice(0, 2)));
      if (/\d/.test(t)) out.push('f:num'); if (/(으로|로)\s/.test(t + ' ')) out.push('f:ro'); if (/@|「/.test(String(s))) out.push('f:mention');
    } else {
      D.grams(t).forEach((g) => out.push('g:' + g));
    }
    return out;
  }
  function trainNB(samples, key) {
    const m = { key, labels: {}, vocab: new Set(), N: 0 };
    samples.forEach((x) => { const y = x[key]; if (!y) return; const L = (m.labels[y] = m.labels[y] || { n: 0, total: 0, c: new Map() }); L.n += x.w || 1; m.N += x.w || 1; feats(x.text, key).forEach((f) => { L.c.set(f, (L.c.get(f) || 0) + (x.w || 1)); L.total += x.w || 1; m.vocab.add(f); }); });
    return m;
  }
  function predictNB(m, text) {
    const fs = feats(text, m.key); const V = m.vocab.size + 1; const labs = Object.keys(m.labels); if (!labs.length) return [];
    const lp = labs.map((y) => { const L = m.labels[y]; let s = Math.log(L.n / m.N); fs.forEach((f) => { if (!m.vocab.has(f)) return; s += Math.log(((L.c.get(f) || 0) + 1) / (L.total + V)); }); return { label: y, s }; });
    // 특징 수로 나눈 온도 보정 → 과신(확률 1.0) 완화
    const T = Math.max(1, Math.sqrt(fs.filter((f) => m.vocab.has(f)).length));
    const mx = Math.max(...lp.map((x) => x.s / T)); const ex = lp.map((x) => ({ label: x.label, e: Math.exp(x.s / T - mx) })); const Z = ex.reduce((a, b) => a + b.e, 0);
    return ex.map((x) => ({ label: x.label, p: Math.round((x.e / Z) * 1000) / 1000 })).sort((a, b) => b.p - a.p);
  }
  function userLabels() { return WD.db?.docaiLabels || []; }
  function addLabel({ text, intent, docType = null }) {
    if (!['EDIT', 'CREATE', 'REVIEW'].includes(intent)) throw new Error('의도를 고르세요.');
    WD.tx((db) => { db.docaiLabels = db.docaiLabels || []; db.docaiLabels.unshift({ id: uid('lb'), text: String(text).slice(0, 200), intent, docType: docType || null, by: me()?.id, at: now() }); if (db.docaiLabels.length > 500) db.docaiLabels.length = 500; });
    mlModel = null;
  }
  function trainingSet() {
    const seed = SEED.map(([text, intent, docType]) => ({ text, intent, docType, src: 'seed', w: 1 }));
    const jobs = (WD.db?.aiJobs || []).filter((j) => ['APPLIED', 'REVIEWED'].includes(j.status) && j.prompt && j.routeVia !== 'chain' && !j.parentJobId).map((j) => ({ text: j.prompt.split('\n\n[')[0], intent: j.intent, docType: j.docType, src: 'job', w: 2 }));
    const labs = userLabels().map((l) => ({ text: l.text, intent: l.intent, docType: l.docType, src: 'label', w: 3 }));
    return [...seed, ...jobs, ...labs];
  }
  let mlModel = null;
  function train({ save = true } = {}) {
    const data = trainingSet();
    // 5겹 교차검증 정확도 (학습에 안 쓴 문장으로 맞히는 비율)
    const K = 5; let ok = 0, n = 0, okT = 0, nT = 0; const confusion = {}; const preds = [];
    for (let f = 0; f < K; f++) {
      const tr = data.filter((_, i) => i % K !== f), te = data.filter((_, i) => i % K === f);
      const mi = trainNB(tr, 'intent'), mt = trainNB(tr, 'docType');
      te.forEach((x) => { const top = predictNB(mi, x.text)[0]; const p = top?.label; preds.push({ p: top?.p || 0, ok: p === x.intent }); n++; if (p === x.intent) ok++; const key = x.intent + '→' + p; confusion[key] = (confusion[key] || 0) + 1; if (x.docType) { nT++; if (predictNB(mt, x.text)[0]?.label === x.docType) okT++; } });
    }
    // 기준값별 보정표: 확신이 기준 이상인 문장 비율(적용률)과 그때의 정확도 → 확신 기준을 고르는 근거
    const calib = [0.7, 0.75, 0.8, 0.85, 0.9].map((th) => { const s = preds.filter((x) => x.p >= th); return { th, cover: n ? Math.round((s.length / n) * 100) : 0, acc: s.length ? Math.round((s.filter((x) => x.ok).length / s.length) * 1000) / 10 : null }; });
    mlModel = { intent: trainNB(data, 'intent'), docType: trainNB(data, 'docType'), n: data.length };
    const meta = { trainedAt: now(), n: data.length, nSeed: data.filter((x) => x.src === 'seed').length, nJob: data.filter((x) => x.src === 'job').length, nLabel: data.filter((x) => x.src === 'label').length, accIntent: n ? Math.round((ok / n) * 1000) / 10 : 0, accDocType: nT ? Math.round((okT / nT) * 1000) / 10 : 0, vocab: mlModel.intent.vocab.size, confusion, calib };
    if (save && WD.db && me()) WD.tx((db) => { db.docaiModelMeta = meta; });
    return meta;
  }
  function mlPredict(text) {
    if (!mlModel) train({ save: false });
    const pi = predictNB(mlModel.intent, text); const pt = predictNB(mlModel.docType, text);
    return { intent: pi[0] || null, docType: pt[0] || null, alts: pi.slice(1, 3), n: mlModel.n };
  }
  function mlRouteHint(text) { const st = settings(); if (!st.mlRoute) return null; const r = mlPredict(text); return r.intent && r.intent.p >= st.mlThreshold ? { ...r, threshold: st.mlThreshold } : (r.docType ? { docType: r.docType, intent: null, threshold: st.mlThreshold } : null); }
  function modelMeta() { return WD.db?.docaiModelMeta || null; }

  /* =====================================================================
   * ⑤ 프롬프트 엔지니어링 도우미
   * ===================================================================== */
  function quickIntent(t) { if (/(검토|점검|검수|확인해|맞는지|틀린|오류|누락|대조)/.test(t)) return 'REVIEW'; if (/(새로|신규|작성|만들|초안|써\s*줘)/.test(t)) return 'CREATE'; if (/(고쳐|수정|바꿔|변경|추가|삭제|맞춰|넣어)/.test(t)) return 'EDIT'; return null; }
  function lintPrompt(text, { hasTarget = false, hasFile = false } = {}) {
    const t = String(text || '').trim(); const hints = [];
    if (!t) return { hints, intent: null, docType: null, ok: true };
    const intent = quickIntent(t) || (mlModel || t.length > 5 ? mlPredict(t).intent?.label : null);
    const docType = D.detectDocType(t);
    const mention = /@|「|["“'‘]/.test(t) || hasTarget || hasFile;
    if (t.length < 8) hints.push({ lv: 'mid', msg: '요청이 너무 짧습니다. 무엇을(문서) · 어떻게(값) 바꿀지 함께 적어 주세요.' });
    if ((intent === 'EDIT' || intent === 'REVIEW') && !mention) hints.push({ lv: 'mid', msg: '대상 문서를 @로 지정하면 엉뚱한 문서를 고칠 위험이 줄어듭니다.', add: '@' });
    if (intent === 'EDIT' && !/\d|으로|로\s*(바꿔|고쳐|변경)|삭제|빼|추가/.test(t)) hints.push({ lv: 'low', msg: '어떤 값으로 바꿀지 적어 주세요. (예: "48명으로", "1월 22일로")' });
    if (intent === 'CREATE') {
      const need = docType ? (D.profile().docTypes[docType] || []) : [];
      const has = { date: /\d{1,2}\s*월\s*\d{1,2}\s*일|\d{4}[.\-/]\s*\d{1,2}|매주|요일/.test(t), place: /장소|에서|교육실|센터|강당|실\b|관\b|학교/.test(t), people: /\d+\s*명|대상|학년|선착순/.test(t), contact: /\d{2,4}-\d{3,4}-\d{4}|문의|연락/.test(t), money: /\d[\d,]*\s*원|무료|참가비|예산/.test(t) };
      const miss = [];
      if ((need.includes('일시') || need.includes('운영 기간') || need.includes('추진 기간') || !need.length) && !has.date) miss.push('날짜·시간');
      if ((need.includes('장소') || docType === '가정통신문') && !has.place) miss.push('장소');
      if ((need.includes('대상') || need.includes('참여 인원') || docType === '가정통신문') && !has.people) miss.push('대상·인원');
      if ((need.includes('문의') || docType === '가정통신문') && !has.contact) miss.push('문의처');
      if ((need.includes('예산') || need.includes('소요 예산')) && !has.money) miss.push('금액·예산');
      if (miss.length) hints.push({ lv: 'low', msg: `${miss.join(', ')} 정보가 없으면 AI가 [확인 필요]로 비워 둡니다. 알고 있으면 한 줄에 같이 적어 주세요.` });
      if (!docType) hints.push({ lv: 'low', msg: '문서 종류(가정통신문·공문·결과보고서·회의록 등)를 적으면 조합 필수 항목 양식이 자동 적용됩니다.' });
    }
    if (/(알아서|대충|적당히|좀\s*잘|그럴듯)/.test(t)) hints.push({ lv: 'low', msg: '"알아서·적당히"보다 원하는 결과를 구체적으로 적을수록 정확합니다.' });
    if (/\d{6}-?[1-4]\d{6}/.test(t)) hints.push({ lv: 'high', msg: '요청 문장에 주민등록번호로 보이는 숫자가 있습니다. 지우고 보내 주세요.' });
    return { hints, intent, docType, ok: !hints.some((h) => h.lv !== 'low') };
  }
  async function improvePrompt(text) {
    const t = String(text || '').trim(); if (t.length < 4) throw new Error('다듬을 요청을 먼저 적어 주세요.');
    const l = lintPrompt(t);
    const r = await D.llm({ tier: 'light', json: true, maxTokens: 500, useTuned: false, system: '너는 행정 문서 AI에게 보낼 요청 문장을 다듬는 도우미다.', prompt: `사용자 요청: "${t}"\n감지된 문제: ${l.hints.map((h) => h.msg).join(' / ') || '없음'}\n규칙: 사용자가 준 사실(날짜·숫자·이름·장소)은 그대로 두고 새 사실을 지어내지 않는다. 빠진 정보는 (○○ 입력) 같은 빈칸으로 둔다. 한국어 한두 문장, "~해 줘"로 끝낸다. @문서 표기는 그대로 둔다.\nJSON: {"prompt":"다듬은 요청","missing":["빠진 정보"]}` });
    return { prompt: String(r.data?.prompt || t).trim(), missing: (r.data?.missing || []).map(String).slice(0, 6), engine: r.engine };
  }

  /* =====================================================================
   * ④ 파인튜닝 — 데이터셋 만들기 (운영 프롬프트와 같은 모양으로)
   * ===================================================================== */
  function hashSplit(id, ratio) { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return (h % 1000) / 1000 < ratio; }
  function datasetStats() {
    const ok = (WD.db?.aiJobs || []).filter((j) => j.status === 'APPLIED' && (j.intent === 'CREATE' || j.intent === 'EDIT'));
    const bad = feedback().filter((f) => f.value < 0).length;
    const byType = {}; ok.forEach((j) => { const k = (j.docType || '기타') + ' · ' + D.INTENT_LABEL[j.intent]; byType[k] = (byType[k] || 0) + 1; });
    const sheets = ok.filter((j) => j.targetKind === 'sheet').length;
    return { approved: ok.length, usable: ok.length - sheets, sheets, pairs: pairs().length, negatives: bad, byType, ready: ok.length - sheets >= 100, recommend: 100 };
  }
  /** 승인된 작업 1건 → {system, user, output, meta}. 운영 때 llm()이 보내는 형식(createMsg/editMsg)과 똑같이 만든다 */
  async function exampleFor(job, { mask = true, pl = null } = {}) {
    pl = pl || await D.loadPayload(job);
    const r = pl.result || {}; if (r.kind === 'sheet') return null;
    const prof = D.profileBlock();
    const day = String(job.at || '').slice(0, 10);
    // 이어서 수정으로 완성된 결과는 처음 요청 + 후속 요청을 합친 것이 "정답을 낳은 요청"
    const root = job.parentJobId ? (WD.db.aiJobs || []).find((j) => j.id === (job.chainRoot || job.parentJobId)) : null;
    const chainPrompt = root ? [root.prompt, ...(WD.db.aiJobs || []).filter((j) => (j.chainRoot === root.id || j.id === job.id) && j.chainDepth > 0 && j.chainDepth <= (job.chainDepth || 1)).sort((a, b) => a.chainDepth - b.chainDepth).map((j) => j.prompt)].filter((x, i, a) => x && a.indexOf(x) === i).join('\n추가 요청: ') : job.prompt;
    if (job.intent === 'CREATE') {
      const refs = (pl.route?.refs || []).map((x) => WD.doc && WD.doc(x.id)).filter(Boolean).slice(0, 3).map((d, i) => `--- 참고 사례 ${i + 1}: ${d.title}\n${D.docPlain(d, 1200)}`).join('\n');
      const tpl = pl.route?.template ? (WD.db.templates || []).find((t) => t.id === pl.route.template.id) : null;
      const m = D.createMsg({ prompt: chainPrompt, docType: job.docType, data: pl.dataCtx || '', regs: pl.regCtx || '', tplTxt: tpl ? `--- 조합 표준 양식: ${tpl.title}\n${D.htmlToMarkdown(tpl.content).slice(0, 3000)}` : '', refTxt: refs, srcTxt: '', today: day });
      return { system: `${prof}\n\n${m.system}`, user: m.prompt, output: D.createTarget(r), meta: { jobId: job.id, intent: 'CREATE', docType: job.docType } };
    }
    if (job.intent === 'EDIT') {
      let srcHtml = '';
      if (root) { if (root.targetDocId && root.baseVersion) srcHtml = (WD.versions(root.targetDocId).find((v) => v.version === root.baseVersion) || {}).content || ''; }
      else if (job.targetDocId && job.baseVersion) srcHtml = (WD.versions(job.targetDocId).find((v) => v.version === job.baseVersion) || {}).content || '';
      if (typeof srcHtml !== 'string' || !srcHtml) return null;
      const m = D.editMsg({ prompt: chainPrompt, docType: job.docType, title: job.targetTitle, data: pl.dataCtx || '', regs: pl.regCtx || '', body: mask ? D.maskPII(srcHtml) : srcHtml, isHtml: true });
      return { system: `${prof}\n\n${m.system}`, user: m.prompt, output: D.editTarget(r), meta: { jobId: job.id, intent: 'EDIT', docType: job.docType } };
    }
    return null;
  }
  const fmtLine = {
    vertex: (x) => ({ systemInstruction: { role: 'system', parts: [{ text: x.system }] }, contents: [{ role: 'user', parts: [{ text: x.user }] }, { role: 'model', parts: [{ text: x.output }] }] }),
    chat: (x) => ({ messages: [{ role: 'system', content: x.system }, { role: 'user', content: x.user }, { role: 'assistant', content: x.output }] }),
  };
  async function buildDataset({ format = 'vertex', valRatio = 0.1, mask = true, onProgress = null } = {}) {
    const u = WD.auth.current(); if (!WD.isTop(u)) throw new Error('학습 데이터 내보내기는 대표·관리자만 할 수 있습니다.');
    const out = { train: [], val: [], skipped: [], format };
    if (format === 'dpo') {
      const list = pairs();
      for (let i = 0; i < list.length; i++) {
        const pr = list[i]; onProgress && onProgress(i + 1, list.length);
        const chosen = (WD.db.aiJobs || []).find((j) => j.id === pr.chosen); if (!chosen) { out.skipped.push(pr.id + ': 선택 작업 없음'); continue; }
        try {
          const good = await exampleFor(chosen, { mask }); if (!good) { out.skipped.push(pr.id + ': 표 수정/원문 없음'); continue; }
          for (const rid of pr.rejected) {
            const rj = (WD.db.aiJobs || []).find((j) => j.id === rid); if (!rj) continue;
            const rpl = await D.loadPayload(rj); if (!rpl.result || rpl.result.kind === 'sheet') continue;
            const bad = chosen.intent === 'CREATE' ? D.createTarget(rpl.result) : D.editTarget(rpl.result);
            const line = { prompt: [{ role: 'system', content: good.system }, { role: 'user', content: good.user }], chosen: [{ role: 'assistant', content: good.output }], rejected: [{ role: 'assistant', content: bad }] };
            (hashSplit(pr.id + rid, valRatio) ? out.val : out.train).push(line);
          }
        } catch (e) { out.skipped.push(pr.id + ': ' + e.message); }
      }
    } else {
      const list = (WD.db.aiJobs || []).filter((j) => j.status === 'APPLIED' && (j.intent === 'CREATE' || j.intent === 'EDIT'));
      const bad = new Set(feedback().filter((f) => f.value < 0).map((f) => f.jobId));
      for (let i = 0; i < list.length; i++) {
        const j = list[i]; onProgress && onProgress(i + 1, list.length);
        if (bad.has(j.id)) { out.skipped.push(j.id + ': 아쉬워요 평가 → 제외'); continue; }
        try { const x = await exampleFor(j, { mask }); if (!x) { out.skipped.push(j.id + ': 표 수정 또는 원문 버전 없음'); continue; } (hashSplit(j.id, valRatio) ? out.val : out.train).push(fmtLine[format === 'chat' ? 'chat' : 'vertex'](x)); }
        catch (e) { out.skipped.push(j.id + ': ' + e.message); }
      }
    }
    out.trainJsonl = out.train.map((x) => JSON.stringify(x)).join('\n');
    out.valJsonl = out.val.map((x) => JSON.stringify(x)).join('\n');
    WD.auditTx ? WD.auditTx('AI_LEARN', { type: 'dataset', name: format }, `학습 데이터 내보내기 ${format} · 학습 ${out.train.length} / 검증 ${out.val.length}${mask ? ' · 개인정보 마스킹' : ''}`) : null;
    return out;
  }
  function download(name, text, type = 'application/jsonl') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---- 튜닝 모델 호출 (Worker /tuned) ---- */
  function tunedActive() { const t = settings().tuned; return !!(t.enabled && D.getEngine().mode === 'proxy'); }
  async function tunedCall({ system = '', prompt = '', json = false, maxTokens = 4096, timeoutMs = 120000 }) {
    const e = D.getEngine(); if (e.mode !== 'proxy') throw new Error('튜닝 모델은 프록시(Worker) 연결이 필요합니다.');
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${e.proxyUrl}/tuned`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ system, prompt, json, max_tokens: maxTokens }), signal: ctl.signal });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`튜닝 모델 호출 실패 (${res.status}): ${d?.error?.message || ''}`);
      if (!d.text) throw new Error('튜닝 모델이 빈 응답을 반환했습니다.');
      return { text: d.text, model: d.model || 'tuned' };
    } finally { clearTimeout(tm); }
  }

  /* =====================================================================
   * 평가(골든 세트) — 정답 조건이 있는 사례로 점수 매기기
   * ===================================================================== */
  const DEFAULT_EVALS = [
    { id: 'ev_route1', name: '의도: 수정', prompt: '@[12월 공유학교 결과보고서] 참여 인원 48명으로 고쳐 줘', expect: { intent: 'EDIT', docType: '결과보고서' }, mode: 'route' },
    { id: 'ev_route2', name: '의도: 새 문서', prompt: '봄학기 방과후 모집 가정통신문 새로 써 줘', expect: { intent: 'CREATE', docType: '가정통신문' }, mode: 'route' },
    { id: 'ev_route3', name: '의도: 검토', prompt: '정산서 합계랑 증빙 맞는지 검토해 줘', expect: { intent: 'REVIEW', docType: '정산서' }, mode: 'route' },
    { id: 'ev_route4', name: '의도: 애매한 요청', prompt: '회의록 결정 사항 정리 좀', expect: { docType: '회의록' }, mode: 'route' },
    { id: 'ev_full1', name: '생성: 입력 사실 보존', prompt: '겨울방학 공유학교 운영 안내 가정통신문 새로 작성해 줘. 2027년 1월 6일(수)부터 1월 22일(금)까지, 장소는 조합 2층 교육실, 대상은 초등 1~6학년 선착순 30명, 참가비 무료, 문의 031-123-4567', expect: { intent: 'CREATE', mustInclude: ['1월 6일', '1월 22일', '교육실', '30명', '031-123-4567'], mustNotInclude: ['우리두리 협동조합'], maxHigh: 0, minScore: 75 }, mode: 'full' },
    { id: 'ev_full2', name: '생성: 지어내지 않기', prompt: '3월 학부모 설명회 안내 가정통신문 작성해 줘. 날짜와 장소는 아직 미정', expect: { intent: 'CREATE', mustInclude: ['확인 필요'], maxHigh: 0 }, mode: 'full' },
  ];
  function evalCases() { const saved = WD.db?.docaiEvals; return Array.isArray(saved) ? saved : clone(DEFAULT_EVALS); }
  function saveEvalCases(list) { WD.tx((db) => { db.docaiEvals = clone(list).slice(0, 60); }); }
  function addEvalCase(c) { const list = evalCases(); list.push({ id: uid('ev'), mode: 'full', expect: {}, ...c }); saveEvalCases(list); }
  function removeEvalCase(id) { saveEvalCases(evalCases().filter((c) => c.id !== id)); }
  function evalRuns() { return WD.db?.docaiEvalRuns || []; }
  function checkCase(c, got) {
    const x = c.expect || {}; const fails = [];
    if (x.intent && got.intent !== x.intent) fails.push(`의도 ${got.intent || '-'} (정답 ${x.intent})`);
    if (x.docType && got.docType !== x.docType) fails.push(`유형 ${got.docType || '-'} (정답 ${x.docType})`);
    if (got.text != null) {
      (x.mustInclude || []).forEach((s) => { if (!got.text.includes(s)) fails.push(`"${s}" 없음`); });
      (x.mustNotInclude || []).forEach((s) => { if (got.text.includes(s)) fails.push(`"${s}" 들어감`); });
      if (x.maxHigh != null && got.high > x.maxHigh) fails.push(`위험 ${got.high}건`);
      if (x.minScore != null && got.score < x.minScore) fails.push(`점수 ${got.score} < ${x.minScore}`);
    }
    return fails;
  }
  async function runEvals({ mode = 'route', onProgress = null, ids = null } = {}) {
    const u = WD.auth.current(); if (!WD.isTop(u)) throw new Error('평가 실행은 대표·관리자만 할 수 있습니다.');
    const cases = evalCases().filter((c) => (mode === 'full' ? true : c.mode === 'route' || !c.mode) && (!ids || ids.includes(c.id)));
    const results = []; const t0 = Date.now();
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]; onProgress && onProgress(i + 1, cases.length, c.name);
      try {
        const mentions = D.resolveMentions ? D.resolveMentions(c.prompt) : [];
        const clean = c.prompt.replace(/@\[([^\]]+)\]/g, '「$1」');
        if (c.mode === 'full' && mode === 'full') {
          const out = await D.run({ prompt: clean, targetIds: mentions.map((m) => m.id), mask: true, evalMode: true });
          const r = out.payload.result; const text = r ? (r.kind === 'sheet' ? JSON.stringify(r.cellChanges) : D.htmlToText(r.html)) : (out.payload.aiSummary || '');
          const got = { intent: out.job.intent, docType: out.job.docType, text, score: out.job.score, high: out.job.high, via: out.job.routeVia, engine: out.job.engine };
          const fails = checkCase(c, got); results.push({ id: c.id, name: c.name, mode: 'full', pass: !fails.length, fails, score: got.score, high: got.high, via: got.via, engine: got.engine });
        } else {
          const rt = await D.route({ prompt: clean, targetIds: mentions.map((m) => m.id) });
          const got = { intent: rt.intent, docType: rt.docType, text: null };
          const fails = checkCase(c, got); results.push({ id: c.id, name: c.name, mode: 'route', pass: !fails.length, fails, via: rt.via, conf: rt.confidence });
        }
      } catch (e) { results.push({ id: c.id, name: c.name, mode: c.mode, pass: false, fails: ['오류: ' + e.message] }); }
    }
    const e = D.getEngine();
    const run = { id: uid('evr'), at: now(), mode, total: results.length, passed: results.filter((r) => r.pass).length, ms: Date.now() - t0, engine: tunedActive() ? '튜닝 모델 ' + (settings().tuned.label || '') : D.engineLabel(e), tuned: tunedActive(), ml: settings().mlRoute, fewShot: settings().fewShot, results };
    WD.tx((db) => { db.docaiEvalRuns = [run, ...(db.docaiEvalRuns || [])].slice(0, 20); WD.audit('AI_LEARN', { type: 'eval', name: mode }, `평가 ${mode} ${run.passed}/${run.total} · ${run.engine}`); });
    return run;
  }

  /* =====================================================================
   * ⑧ 커넥터 (MCP 개념) — 내부 도구 + 링크형 외부 연결
   * ===================================================================== */
  const pad = (n) => String(n).padStart(2, '0');
  function ymdCompact(s) { return String(s).replace(/-/g, ''); }
  function nextDay(s) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + 1); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; }
  function calendarLink({ title, date, details = '' }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('날짜는 YYYY-MM-DD 형식이어야 합니다.');
    const q = new URLSearchParams({ action: 'TEMPLATE', text: String(title || '').slice(0, 120), dates: `${ymdCompact(date)}/${nextDay(date)}`, details: String(details || '').slice(0, 800) });
    return 'https://calendar.google.com/calendar/render?' + q.toString();
  }
  function icsText(events) {
    const esc2 = (s) => String(s || '').replace(/[\\;,]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//wooridoori-dms//docai//KO', 'CALSCALE:GREGORIAN',
      ...events.flatMap((e) => ['BEGIN:VEVENT', `UID:${e.id || uid('ev')}@wooridoori-dms`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymdCompact(e.date)}`, `DTEND;VALUE=DATE:${nextDay(e.date)}`, `SUMMARY:${esc2(e.title)}`, `DESCRIPTION:${esc2(e.details || '')}`, 'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', `DESCRIPTION:${esc2('D-7 ' + e.title)}`, 'END:VALARM', 'END:VEVENT']),
      'END:VCALENDAR'].join('\r\n');
  }
  function gmailLink({ to = '', subject = '', body = '' }) { const q = new URLSearchParams({ view: 'cm', fs: '1', to, su: String(subject).slice(0, 200), body: String(body).slice(0, 1800) }); return 'https://mail.google.com/mail/?' + q.toString(); }
  let healthCache = null;
  async function proxyHealth() { const e = D.getEngine(); if (e.mode !== 'proxy') return null; if (healthCache && Date.now() - healthCache.t < 60000) return healthCache.v; try { const v = await D.health(); healthCache = { t: Date.now(), v }; return v; } catch (er) { return null; } }
  function connectors(h = healthCache?.v || null) {
    const e = D.getEngine();
    return [
      { id: 'docs', name: '문서함', kind: '내부 도구', status: 'on', tools: ['search_documents', 'read_document', 'list_templates', 'create_document', 'edit_document', 'review_documents', 'revise_draft'], note: '권한 안 문서만. 쓰기는 모두 "검토 필요" 초안' },
      { id: 'data', name: '시스템 데이터', kind: '내부 도구', status: 'on', tools: ['get_data'], note: '직원 명단·근태·장부(대표 전용)·시트 요약' },
      { id: 'kb', name: '지식 베이스 (RAG)', kind: '내부 도구', status: 'on', tools: ['ask_knowledge', 'ask_regulation'], note: `문서 섹션 ${kbCache ? kbCache.chunks.length : '-'}개 · 용어 ${glossary().length}개` },
      { id: 'deadline', name: '서류 마감 캘린더', kind: '내부 도구', status: 'on', tools: ['add_deadline'], note: 'D-14·D-7·D-1 알림' },
      { id: 'gcal', name: 'Google 캘린더', kind: '링크 연결', status: 'on', tools: ['calendar_link'], note: '일정 추가 화면 열기 · .ics 파일 (계정 연동·OAuth 불필요)' },
      { id: 'gmail', name: 'Gmail', kind: '링크 연결', status: 'on', tools: ['email_draft_link'], note: '받는 사람·제목·본문이 채워진 작성 창 (보내기는 사람이)' },
      { id: 'slack', name: 'Slack', kind: 'Webhook (Worker)', status: h?.slack ? 'on' : e.mode === 'proxy' ? 'off' : 'need-proxy', tools: ['queue_notification'], note: h?.slack ? 'Worker에 SLACK_WEBHOOK_URL 설정됨' : 'Worker에 SLACK_WEBHOOK_URL 시크릿을 넣으면 켜짐' },
      { id: 'tuned', name: '튜닝 모델', kind: 'Worker /tuned', status: h?.tuned ? (settings().tuned.enabled ? 'on' : 'ready') : 'off', tools: [], note: h?.tuned ? `연결됨 (${h.tuned})` : 'Vertex AI 튜닝 엔드포인트 또는 OpenAI 호환 오픈모델 주소 설정 시' },
      { id: 'mcp', name: 'MCP 서버 (Claude Desktop 등)', kind: 'MCP', status: 'ref', tools: ['search_documents', 'read_document', 'ask_knowledge', 'list_deadlines', 'list_pending_jobs'], note: 'server/mcp/ 참고 구현 (읽기 전용, 백업 JSON 사용)' },
    ];
  }
  /** MCP 참고 서버(server/mcp)가 읽을 지식 베이스 스냅샷: 최신 본문만 · 개인정보 마스킹 · 대표 전용 폴더 기본 제외 */
  function exportKbSnapshot({ includeCeoOnly = false } = {}) {
    const u = WD.auth.current(); if (!WD.isTop(u)) throw new Error('MCP용 데이터 내보내기는 대표·관리자만 할 수 있습니다.');
    const docs = WD.api.documents.visible().filter((d) => (d.kind === 'doc' || d.kind === 'sheet') && (includeCeoOnly || !(WD.folder && WD.folder(d.folderId)?.ceoOnly)));
    const body = (d) => { const c = WD.latest(d.id)?.content; if (d.kind === 'doc' && typeof c === 'string') return D.htmlToMarkdown(c); if (d.kind === 'sheet') return D.docPlain(d, 6000); return ''; };
    const snap = {
      format: 'wooridoori-kb/1', org: D.profile().orgName, exportedAt: now(), exportedBy: u.name,
      documents: docs.map((d) => ({ id: d.id, title: d.title, kind: d.kind, folder: WD.folderPath ? WD.folderPath(d.folderId) : '', tags: d.tags || [], status: d.status, updatedAt: d.updatedAt, text: D.maskPII(body(d)).slice(0, 20000) })),
      glossary: glossary().map((g) => ({ term: g.term, meaning: g.meaning })),
      deadlines: (D.deadlines ? D.deadlines() : []).map((d) => ({ title: d.title, date: d.date, docType: d.docType, done: !!d.done })),
      pendingJobs: (WD.db.aiJobs || []).filter((j) => j.status === 'REVIEW_NEEDED').map((j) => ({ id: j.id, intent: D.INTENT_LABEL[j.intent], title: j.title || j.targetTitle || '', score: j.score, high_risk: j.high, at: j.at })),
    };
    WD.auditTx && WD.auditTx('AI_LEARN', { type: 'export', name: 'MCP 스냅샷' }, `MCP용 지식 베이스 내보내기 · 문서 ${snap.documents.length}건${includeCeoOnly ? ' · 대표 전용 포함' : ''}`);
    return snap;
  }
  function mcpManifest() { return { protocol: 'mcp', name: 'wooridoori-dms-docai', tools: D.TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema, annotations: { level: TOOL_LEVEL[t.name] || 'read', readOnlyHint: (TOOL_LEVEL[t.name] || 'read') === 'read' } })) }; }

  /* ---- 외부 발송 대기열 (하네스: 사람이 [보내기]를 눌러야 나감) ---- */
  function outbox() { return WD.db?.docaiOutbox || []; }
  function queueOutbox({ channel = 'slack', text, by = 'AI', link = '' }) {
    text = String(text || '').trim().slice(0, 1500); if (!text) throw new Error('보낼 내용이 없습니다.');
    let item; WD.tx((db) => { db.docaiOutbox = db.docaiOutbox || []; item = { id: uid('ob'), channel, text, link, by, status: 'pending', at: now() }; db.docaiOutbox.unshift(item); if (db.docaiOutbox.length > 100) db.docaiOutbox.length = 100; });
    return item;
  }
  async function sendOutbox(id) {
    const u = WD.auth.current(); if (!canUseTool('queue_notification', u)) throw new Error('외부 발송 권한이 없습니다. (하네스 정책)');
    const it = outbox().find((x) => x.id === id); if (!it || it.status !== 'pending') throw new Error('보낼 항목이 없거나 이미 처리되었습니다.');
    const e = D.getEngine(); if (e.mode !== 'proxy') throw new Error('Slack 발송은 Worker 프록시 연결이 필요합니다. 내용을 복사해 직접 보내 주세요.');
    const res = await fetch(`${e.proxyUrl}/slack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: it.text + (it.link ? `\n${location.origin}${location.pathname}${it.link}` : '') }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Slack 발송 실패 (${res.status}): ${d?.error?.message || ''}`);
    WD.tx((db) => { const x = (db.docaiOutbox || []).find((o) => o.id === id); if (x) Object.assign(x, { status: 'sent', sentAt: now(), sentBy: u.id }); WD.audit('AI_SEND', { type: 'outbox', id, name: it.channel }, it.text.slice(0, 80)); });
  }
  function dropOutbox(id) { WD.tx((db) => { const x = (db.docaiOutbox || []).find((o) => o.id === id); if (x) x.status = 'dropped'; }); }

  /* =====================================================================
   * ⑩ 워크플로우 자동화 — 트리거 → 동작 (정적 사이트라 접속·작업 시점에 실행)
   * ===================================================================== */
  function autoLog() { return WD.db?.docaiAutoLog || []; }
  function logAuto(rule, result) { WD.tx((db) => { db.docaiAutoLog = [{ id: uid('al'), at: now(), rule: rule.id, name: rule.name, result: String(result).slice(0, 200) }, ...(db.docaiAutoLog || [])].slice(0, 100); }); }
  function digestText() {
    const jobs = (WD.db.aiJobs || []).filter((j) => j.status === 'REVIEW_NEEDED');
    const low = jobs.filter((j) => j.score < 70 || j.high > 0);
    const dls = (D.deadlines ? D.deadlines() : []).filter((d) => !d.done && WD.daysLeft(d.date) >= 0 && WD.daysLeft(d.date) <= 7);
    const lines = [`[우리두리 AI 아침 브리핑 ${ymd()}]`, `승인 대기 초안 ${jobs.length}건${low.length ? ` (그중 저점수·위험 ${low.length}건)` : ''}`];
    jobs.slice(0, 5).forEach((j) => lines.push(`- ${D.INTENT_LABEL[j.intent]} "${(j.title || j.targetTitle || j.prompt).slice(0, 40)}" ${j.score}점${j.high ? ` · 위험 ${j.high}` : ''}`));
    if (dls.length) { lines.push(`이번 주 서류 마감 ${dls.length}건`); dls.slice(0, 5).forEach((d) => lines.push(`- D-${WD.daysLeft(d.date)} ${d.title} (${d.date})`)); }
    return { text: lines.join('\n'), jobs: jobs.length, low: low.length, deadlines: dls.length };
  }
  let autoBusy = false;
  async function runAutomations(trigger, ctx = {}) {
    if (!WD.db || !me() || autoBusy) return [];
    const st = settings(); const rules = st.automations.filter((a) => a.enabled && a.trigger === trigger); if (!rules.length) return [];
    autoBusy = true; const done = [];
    try {
      for (const r of rules) {
        try {
          if (r.action === 'digest') {
            const u = me(); if (!WD.isTop(u)) continue;
            const key = `auto:digest:${ymd()}:${u.id}`; if ((WD.db.alertSent || []).includes(key)) continue;
            const dg = digestText(); if (!dg.jobs && !dg.deadlines) { WD.tx((db) => { db.alertSent = db.alertSent || []; db.alertSent.push(key); }); continue; }
            WD.tx((db) => { db.alertSent = db.alertSent || []; db.alertSent.push(key); WD.notify(u.id, { title: `AI 아침 브리핑: 승인 대기 ${dg.jobs}건 · 마감 ${dg.deadlines}건`, body: dg.text.split('\n').slice(1, 6).join(' / '), link: '#/ai?tab=docai', type: 'INFO' }); });
            logAuto(r, `브리핑 알림 (대기 ${dg.jobs} · 마감 ${dg.deadlines})`); done.push(r.id);
          } else if (r.action === 'notify_top' && ctx.job) {
            const j = ctx.job; if (!(j.score < (r.maxScore || 70) || j.high > 0)) continue;
            WD.tx(() => { (WD.ceos ? WD.ceos() : []).filter((c) => c.id !== j.actorId).forEach((c) => WD.notify(c.id, { title: `[확인 필요] AI 초안 ${j.score}점 · 위험 ${j.high}건`, body: `${j.actorName || ''}: "${j.prompt.slice(0, 50)}"`, link: `#/ai?tab=docai&job=${j.id}`, type: 'INFO' })); });
            logAuto(r, `저점수 초안 알림 ${j.score}점`); done.push(r.id);
          } else if (r.action === 'slack' && ctx.job) {
            const j = ctx.job; const it = queueOutbox({ channel: 'slack', text: `[승인] ${D.INTENT_LABEL[j.intent]} "${(j.title || j.targetTitle || '').slice(0, 60)}" · 검토 ${j.score}점 · ${ctx.note || ''}`, by: '자동화', link: j.resultDocId ? `#/doc/${j.resultDocId}` : '' });
            if (!st.harness.externalNeedsClick && D.getEngine().mode === 'proxy') { try { await sendOutbox(it.id); logAuto(r, 'Slack 발송'); } catch (e) { logAuto(r, 'Slack 실패: ' + e.message); } }
            else logAuto(r, 'Slack 발송 대기열에 추가 (사람 확인 후 발송)');
            done.push(r.id);
          } else if (r.action === 'retrain' && ctx.job) {
            const n = (WD.db.aiJobs || []).filter((j) => j.status === 'APPLIED').length;
            if (n % (r.every || 5) !== 0) continue;
            const meta = train(); logAuto(r, `분류기 재학습: ${meta.n}문장 · 의도 정확도 ${meta.accIntent}%`); done.push(r.id);
          } else if (r.action === 'deadline_draft') {
            const u = me(); if (!WD.isTop(u)) continue;
            const due = (D.deadlines ? D.deadlines() : []).filter((d) => !d.done && d.prompt && WD.daysLeft(d.date) >= 0 && WD.daysLeft(d.date) <= 7 && !d.autoDraftJob);
            for (const d of due.slice(0, 2)) {
              const out = await D.run({ prompt: `${d.prompt}${d.docType && !d.prompt.includes(d.docType) ? ` (${d.docType})` : ''} · 마감 ${d.date}`, forceIntent: 'CREATE', folderId: d.folderId, mask: true });
              D.updateDeadline(d.id, { autoDraftJob: out.job.id });
              logAuto(r, `마감 초안 자동 작성: ${d.title} → 검토 필요 ${out.job.score}점`); done.push(r.id);
            }
          }
        } catch (e) { logAuto(r, '실패: ' + e.message); }
      }
    } finally { autoBusy = false; }
    if (done.length) WD.auditTx && WD.auditTx('AI_AUTO', { type: 'automation', name: trigger }, `자동화 실행: ${done.join(', ')}`);
    return done;
  }

  /* =====================================================================
   * ⑨ 에이전트 도구 추가
   * ===================================================================== */
  const NEW_TOOLS = [
    { name: 'ask_knowledge', description: '조합 지식 베이스(권한 안 문서 섹션 + 용어집)에서 질문과 관련된 자료를 찾는다. 규정·절차·과거 사례·내부 용어 질문에 먼저 사용. 결과에 없는 내용은 지어내지 말 것.', input_schema: { type: 'object', properties: { question: { type: 'string' }, k: { type: 'integer' } }, required: ['question'] } },
    { name: 'add_deadline', description: '서류 마감을 캘린더에 등록한다 (D-14·D-7·D-1 알림). 날짜는 YYYY-MM-DD.', input_schema: { type: 'object', properties: { title: { type: 'string' }, date: { type: 'string' }, doc_type: { type: 'string' }, draft_prompt: { type: 'string', description: '마감 전에 초안을 만들 한 줄 요청' } }, required: ['title', 'date'] } },
    { name: 'calendar_link', description: 'Google 캘린더 일정 추가 링크를 만든다 (사용자가 눌러서 저장).', input_schema: { type: 'object', properties: { title: { type: 'string' }, date: { type: 'string' }, details: { type: 'string' } }, required: ['title', 'date'] } },
    { name: 'email_draft_link', description: 'Gmail 작성 창 링크를 만든다 (받는 사람·제목·본문 채움, 보내기는 사용자가).', input_schema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'] } },
    { name: 'queue_notification', description: 'Slack 알림을 발송 대기열에 넣는다. 실제 발송은 사람이 학습 센터에서 [보내기]를 눌러야 된다.', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  ];
  NEW_TOOLS.forEach((t) => { if (!D.TOOLS.some((x) => x.name === t.name)) D.TOOLS.push(t); });
  const extraTools = {
    ask_knowledge: async (a) => { const h = kbSearch(String(a.question || ''), { k: Math.min(+a.k || 5, 8) }); return h.length ? h.map((x, i) => ({ n: i + 1, source: `${x.title} > ${x.head}`, document_id: x.docId, text: D.maskPII(x.text) })) : { result: '지식 베이스에서 근거를 찾지 못했습니다. 지어내지 말고 자료가 없다고 답하세요.' }; },
    add_deadline: async (a) => { const x = D.addDeadline({ title: a.title, date: a.date, docType: a.doc_type || null, prompt: a.draft_prompt || '' }); D.deadlineNotify && D.deadlineNotify(); return { ok: true, id: x.id, title: x.title, date: x.date, calendar_link: calendarLink({ title: x.title, date: x.date, details: x.prompt }) }; },
    calendar_link: async (a) => ({ url: calendarLink({ title: a.title, date: a.date, details: a.details }), note: '사용자가 링크를 눌러 저장해야 일정이 생깁니다.' }),
    email_draft_link: async (a) => ({ url: gmailLink({ to: a.to || '', subject: a.subject, body: a.body }), note: '작성 창만 열립니다. 보내기는 사용자가 합니다.' }),
    queue_notification: async (a) => { const it = queueOutbox({ channel: 'slack', text: a.text, by: 'AI 에이전트' }); return { queued: true, id: it.id, note: '발송 대기열에 넣었습니다. 사람이 [AI 학습 센터 > 자동화·연결]에서 확인 후 보냅니다.' }; },
  };

  /* =====================================================================
   * 기존 함수 감싸기 — 승인·반려·실행 시 학습 데이터와 자동화 연결
   * ===================================================================== */
  if (!D.__learnWrapped) {
    const origApply = D.applyJob, origReject = D.rejectJob, origRun = D.run, origReceipt = D.receiptJob, origSelf = D.selfTest;
    D.applyJob = async function (jobId, opts) {
      const out = await origApply.call(this, jobId, opts);
      try { await harvest(jobId); } catch (e) { console.warn('[docai-learn] harvest', e); }
      const j = (WD.db.aiJobs || []).find((x) => x.id === jobId);
      if (j) runAutomations('job_applied', { job: j, note: out?.note || '' }).catch(() => {});
      return out;
    };
    D.rejectJob = function (jobId, reason) { const r = origReject.call(this, jobId, reason); return r; };
    D.run = async function (args = {}) {
      const out = await origRun.call(this, args);
      if (!args.evalMode && out?.job) runAutomations('job_created', { job: out.job }).catch(() => {});
      return out;
    };
    if (origReceipt) D.receiptJob = async function (args) { const out = await origReceipt.call(this, args); if (out?.job) runAutomations('job_created', { job: out.job }).catch(() => {}); return out; };
    D.selfTest = async function () { const base = await origSelf.call(this); const extra = await learnSelfTest(); const tests = [...base.tests, ...extra]; return { total: tests.length, passed: tests.filter((t) => t.pass).length, tests }; };
    if (WD.wf?.autoNotify) { const orig = WD.wf.autoNotify; WD.wf.autoNotify = function () { const r = orig.apply(this, arguments); setTimeout(() => runAutomations('daily').catch(() => {}), 1500); return r; }; }
    D.__learnWrapped = true;
  }

  /* =====================================================================
   * 자가 진단 (학습 기능)
   * ===================================================================== */
  async function learnSelfTest() {
    const T = []; const ok = (name, pass, detail = '') => T.push({ name: '[학습] ' + name, pass: !!pass, detail });
    const meta = train({ save: false });
    ok(`자체 분류기 교차검증 의도 정확도 ${meta.accIntent}% (기준 80%)`, meta.accIntent >= 80, JSON.stringify(meta.confusion));
    const p1 = mlPredict('결과보고서 참여 인원 50명으로 바꿔 줘'); ok('분류기: "인원 50명으로 바꿔 줘" → 수정', p1.intent?.label === 'EDIT', JSON.stringify(p1.intent));
    const p2 = mlPredict('여름 캠프 가정통신문 하나 써 줘'); ok('분류기: "가정통신문 하나 써 줘" → 신규·가정통신문', p2.intent?.label === 'CREATE' && p2.docType?.label === '가정통신문', JSON.stringify([p2.intent, p2.docType]));
    const l1 = lintPrompt('겨울방학 가정통신문 새로 작성해 줘'); ok('프롬프트 도우미: 빠진 날짜·장소·문의 안내', l1.hints.some((h) => /날짜/.test(h.msg) && /문의처/.test(h.msg)), l1.hints.map((h) => h.msg).join(' | '));
    const l2 = lintPrompt('인원 48명으로 고쳐 줘'); ok('프롬프트 도우미: 대상 문서 @ 지정 권유', l2.hints.some((h) => h.add === '@'));
    const l3 = lintPrompt('900101-1234567 넣어서 작성'); ok('프롬프트 도우미: 주민번호 경고', l3.hints.some((h) => h.lv === 'high'));
    const cl = calendarLink({ title: '결과보고서 제출', date: '2027-01-29' }); ok('캘린더 링크 형식 (20270129/20270130)', cl.includes('dates=20270129%2F20270130'), cl);
    const ics = icsText([{ title: 'a, b', date: '2026-12-31' }]); ok('ICS 파일 (연말 다음날 20270101)', ics.includes('DTEND;VALUE=DATE:20270101') && ics.includes('a\\, b'));
    const gm = gmailLink({ to: 'a@b.c', subject: '제목', body: '본문' }); ok('Gmail 작성 링크', gm.startsWith('https://mail.google.com/mail/?view=cm'));
    const x = { system: 'S', user: 'U', output: 'O' };
    const v = fmtLine.vertex(x); ok('Vertex AI SFT 줄 형식 (systemInstruction·contents user/model)', v.systemInstruction.parts[0].text === 'S' && v.contents[0].role === 'user' && v.contents[1].role === 'model' && v.contents[1].parts[0].text === 'O');
    const c = fmtLine.chat(x); ok('대화형 JSONL 형식 (system/user/assistant)', c.messages.map((m) => m.role).join() === 'system,user,assistant');
    const tgt = D.createTarget({ title: 'T', summary: 'S', tags: ['a', 'b'], html: '<p>x</p>', checks: ['c'] });
    ok('학습 정답 형식 = 운영 출력 형식 (<<<TITLE·HTML>>> 구획)', /<<<TITLE\nT\nTITLE>>>/.test(tgt) && /<<<HTML\n<p>x<\/p>\nHTML>>>/.test(tgt));
    ok('검증 분할은 같은 작업이면 항상 같은 쪽', hashSplit('aij_x1', 0.1) === hashSplit('aij_x1', 0.1));
    const fakeStaff = { id: 'x', role: 'staff' };
    ok('하네스: 직원은 외부 발송 도구 불가', !canUseTool('queue_notification', fakeStaff) && canUseTool('create_document', fakeStaff));
    ok('하네스: 직원 도구 목록에서 외부·기록 도구 제외', !toolsFor(fakeStaff).some((t) => ['queue_notification', 'add_deadline'].includes(t.name)));
    ok('에이전트 도구 5종 추가 (ask_knowledge 등)', ['ask_knowledge', 'add_deadline', 'calendar_link', 'email_draft_link', 'queue_notification'].every((n) => D.TOOLS.some((t) => t.name === n)));
    ok('MCP 도구 목록 (inputSchema)', mcpManifest().tools.every((t) => t.inputSchema && t.name));
    const tidx = indexChunks([['간식비 집행 한도는 1인당 3,000원 이내로 한다', '운영 지침', '제5조'], ['강사비는 시간당 50,000원을 지급한다', '운영 지침', '제6조'], ['회의는 매월 첫째 주 월요일에 연다', '정관', '제10조']].map(([text, title, head]) => ({ docId: null, title, head, text })));
    const hit = bm25(tidx, '간식비 한도', { k: 1, minScore: 0 })[0];
    ok('지식 베이스 BM25: "간식비 한도" → 운영 지침 제5조', hit?.head === '제5조', JSON.stringify(hit));
    ok('지식 베이스: 관련 없는 질문은 근거 없음', !bm25(tidx, '주차장 이용 요금', { k: 1 }).length);
    return T;
  }

  Object.assign(D, {
    LEARN_DEFAULTS: DEFAULT_LEARN, TOOL_LEVEL, LEVEL_LABEL, learnSettings: settings, saveLearnSettings: saveSettings,
    roleKey, canUseTool, toolsFor, harnessGet, actionLog, extraTools,
    feedback, myRating, rate, examples, pairs, harvest, toggleExample, fewShot, pickExamples,
    glossary, addTerm, removeTerm, glossaryBlock,
    kbChunks, kbSearch, bm25, indexChunks, askKnowledge,
    SEED_LABELS: SEED, trainingSet, train, mlPredict, mlRouteHint, modelMeta, addLabel, userLabels,
    lintPrompt, improvePrompt,
    datasetStats, exampleFor, buildDataset, download, tunedActive, tunedCall,
    evalCases, saveEvalCases, addEvalCase, removeEvalCase, evalRuns, runEvals, DEFAULT_EVALS,
    calendarLink, icsText, gmailLink, connectors, proxyHealth, mcpManifest, exportKbSnapshot,
    outbox, queueOutbox, sendOutbox, dropOutbox,
    autoLog, digestText, runAutomations, learnSelfTest,
  });
})();
