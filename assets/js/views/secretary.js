/* =========================================================================
 * AI 비서 — 회계 · 사무 · 마케팅 · 상담을 한곳에서 (계약서: docs/AI-SECRETARY.md)
 *   한 줄 명령 → (24시간 서버) 이해 → 정보 수집 → 분석 → 브리핑(brief) → 승인된 단계만 실행
 *   - 브리핑: 서버가 inbox에 type "brief"로 보냄 → opct-bridge.importTask가 WD.secretary.ingest로 넘김
 *   - 실행: 우체통 relay_exec (auto·approve 단계만, human 단계는 사람이 직접 하고 [완료 체크])
 *   - approve 단계는 대표·관리자만, 100만원 이상·금액이 들어간 메일은 대표만
 *   - 승인·반려·수정은 relay_outbox로 보내 학습(교정 노트)에 쓰임
 *   - 브리핑·실행 상태는 이 브라우저 localStorage(wd_secretary_briefs)에 보관
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = (s) => WD.esc(s == null ? '' : String(s));
  const KEY = 'wd_secretary_briefs', DATA_KEY = 'wd_secretary_data', MAX = 60;
  const BIG = 1000000;
  const DOMAIN = { accounting: '회계', office: '사무', marketing: '마케팅', consult: '상담' };
  const GATE = { auto: ['자동', 'ok'], approve: ['승인 필요', 'warn'], human: ['사람이 직접', 'danger'] };
  const ST = { pending: ['대기', ''], running: ['실행 중', 'info'], done: ['완료', 'ok'], failed: ['실패', 'danger'], rejected: ['반려', 'danger'], skipped: ['건너뜀', ''] };
  const ACTION = { 'doc.create': '문서 초안', 'sns.draft': 'SNS 초안', report: '보고서', 'ledger.draft': '장부 검토대기 기입', 'consult.log': '상담 기록', 'mail.draft': '메일 임시보관', 'ledger.add': '장부 확정 기입', 'ledger.commit': '장부 확정', 'mail.send': '메일 발송', 'consult.reply': '상담 답장 발송', 'calendar.create': '일정 등록', 'sns.schedule': 'SNS 예약 게시', human: '사람이 직접' };
  const MAIL = ['mail.send', 'consult.reply'];
  const EXAMPLES = ['이번 달 회계 정리해줘', '미답변 상담 처리해줘', '겨울방학 프로그램 홍보 준비해줘', '다음 주 강사 회의 준비해줘'];

  if (WD.AUDIT_LABEL) Object.assign(WD.AUDIT_LABEL, { SEC_BRIEF: 'AI 비서 브리핑 수신', SEC_EXEC: 'AI 비서 단계 실행 승인', SEC_REJECT: 'AI 비서 브리핑 반려', SEC_HUMAN: 'AI 비서 사람 단계 완료' });

  /* ---------------- 저장 ---------------- */
  function list() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function save(l) { for (const n of [MAX, 30, 10]) { try { localStorage.setItem(KEY, JSON.stringify(l.slice(0, n))); return; } catch (e) { /* 공간 부족 → 줄여서 */ } } }
  function get(id) { return list().find((b) => b.id === id) || null; }
  function patch(id, fn) { const l = list(); const b = l.find((x) => x.id === id); if (!b) return null; fn(b); save(l); return b; }
  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  const arr = (v, n, m) => (Array.isArray(v) ? v : []).slice(0, n).map((x) => (typeof x === 'string' ? s(x, m) : x));

  function cleanBrief(raw) {
    const b = raw.brief && typeof raw.brief === 'object' ? raw.brief : raw;
    const plan = (Array.isArray(b.plan) ? b.plan : []).slice(0, 30).map((p, i) => {
      const action = s(p.action || (p.gate === 'human' ? 'human' : ''), 40);
      const gate = action === 'human' || p.gate === 'human' ? 'human' : ['auto', 'approve'].includes(p.gate) ? p.gate : 'approve';
      return { n: Number(p.n) || i + 1, title: s(p.title, 200), dept: s(p.dept, 30), action, gate, params: p.params && typeof p.params === 'object' ? p.params : {}, ref: p.ref ? s(p.ref, 100) : '', note: s(p.note, 500), status: ST[p.status] ? p.status : 'pending' };
    });
    return {
      title: s(b.title || raw.title || '브리핑', 120), command: s(b.command, 2000), domains: arr(b.domains, 4, 20).filter((d) => DOMAIN[d]),
      understanding: s(b.understanding, 2000),
      facts: (Array.isArray(b.facts) ? b.facts : []).slice(0, 40).map((f) => (typeof f === 'string' ? { text: s(f, 500), source: '' } : { text: s(f.text, 500), source: s(f.source, 200) })),
      analysis: arr(b.analysis, 30, 600), risks: arr(b.risks, 20, 400),
      options: (Array.isArray(b.options) ? b.options : []).slice(0, 6).map((o) => ({ title: s(o.title, 120), pros: s(o.pros, 400), cons: s(o.cons, 400) })),
      recommended: s(b.recommended, 300), plan, outputs: arr(b.outputs, 20, 100), questions: arr(b.questions, 10, 400),
      acct: b.acct && typeof b.acct === 'object' && !Array.isArray(b.acct) ? b.acct : null,
    };
  }

  /** opct-bridge.importTask → type "brief" 항목 */
  function ingest(raw, u) {
    const id = String(raw.id || '');
    if (!/^[\w.-]{1,80}$/.test(id)) throw new Error('brief id 형식 오류');
    const l = list();
    const ex = l.find((x) => x.id === id);
    const brief = cleanBrief(raw);
    if (ex) { // 같은 브리핑의 갱신(서버가 auto 단계 결과를 반영) → 로컬 결정은 유지
      ex.brief = brief; ex.updatedAt = new Date().toISOString(); save(l); return { brief: true, dup: false, updated: true };
    }
    l.unshift({ id, requestId: s(raw.requestId, 80), createdAt: s(raw.createdAt, 40) || new Date().toISOString(), receivedAt: new Date().toISOString(), brief, steps: {}, rejected: false, rejectReason: '' });
    save(l);
    try {
      u = u || WD.auth.currentRaw();
      WD.auditTx('SEC_BRIEF', { type: 'secretary', id, name: brief.title }, `AI 비서 브리핑 수신 · 실행 단계 ${brief.plan.length}개 (승인 필요 ${brief.plan.filter((p) => p.gate === 'approve').length})`);
      if (u) WD.tx(() => WD.notify(u.id, { type: 'info', title: 'AI 비서 브리핑: ' + brief.title.slice(0, 60), body: '분석과 실행 계획이 준비됐습니다. 승인할 단계를 확인해 주세요.', link: '#/secretary' }));
    } catch (e) { /* noop */ }
    return { brief: true };
  }

  /* ---------------- 권한 ---------------- */
  const isCeo = (u) => u && u.role === 'ceo';
  function amounts(p) {
    const out = [];
    const num = (v) => { const n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? Math.abs(n) : 0; };
    if (p.amount != null) out.push(num(p.amount));
    if (p['금액'] != null) out.push(num(p['금액']));
    for (const r of Array.isArray(p.rows) ? p.rows : []) { if (Array.isArray(r)) r.forEach((c) => { if (typeof c === 'number') out.push(Math.abs(c)); }); else if (r && typeof r === 'object') out.push(num(r.amount ?? r['금액'])); }
    return out;
  }
  function needsCeo(step) {
    if (step.gate !== 'approve') return false;
    if (amounts(step.params).some((a) => a >= BIG)) return true;
    if (MAIL.includes(step.action)) { const t = [step.params.subject, step.params.body, step.title].join(' '); if (/\d[\d,]*\s*(원|만\s*원|천\s*원)/.test(t)) return true; }
    return false;
  }
  function canRun(u, step) {
    if (!u || !WD.isTop(u)) return [false, '실행 승인은 대표·관리자만 할 수 있습니다.'];
    if (needsCeo(step) && !isCeo(u)) return [false, '100만원 이상 또는 금액이 들어간 메일은 대표만 승인할 수 있습니다.'];
    return [true, ''];
  }

  /* ---------------- 우체통 호출 ---------------- */
  const cloudOn = () => { try { return !!WD.opct?.cloudOn?.(); } catch (e) { return false; } };
  const KEY_ACTIONS = ['rules_set', 'notify_settings_get', 'notify_settings_set', 'brief_decide', 'db_restore'];
  async function relay(action, body = {}) {
    if (!cloudOn()) throw new Error('24시간 서버(구글 시트 연결)가 연결되어 있지 않습니다. AI 학습 센터 → 자동화·연결에서 먼저 연결해 주세요.');
    if (action === 'relay_exec' || action === 'relay_exec_cleanup' || KEY_ACTIONS.includes(action)) { const k = approveKey(); if (KEY_ACTIONS.includes(action) && !body.approvedBy) { const cu = WD.auth?.current?.(); if (cu) body = { ...body, approvedBy: who(cu) }; } if (!k) throw new Error('승인 키를 먼저 넣어 주세요 (AI 비서 화면 오른쪽 위 [승인 키]).'); body = { ...body, approveKey: k }; }
    const r = await WD.fmtx.gsCall({ action, ...body });
    if (r && r.ok === false && r.error === 'approve-key') throw new Error('승인 키가 맞지 않습니다. [승인 키]에서 다시 넣어 주세요.');
    if (r && r.ok === false) throw new Error(r.error === 'unknown action' || /unknown|지원하지/.test(String(r.error)) ? '우체통이 아직 이 기능(' + action + ')을 지원하지 않습니다. 서버 업데이트 후 다시 시도해 주세요.' : String(r.error || '실패'));
    return r || {};
  }
  const who = (u) => { const code = u.realRole || u.role; return { role: WD.ROLE_LABEL?.[code] || code, code, roleLabel: WD.ROLE_LABEL?.[code] || code, name: u.name }; };
  /* 승인 키: 이 브라우저에만 저장 (우체통 relay_exec 은 승인 키 없이는 거부) */
  const AK = 'wd_sec_approve_key';
  const approveKey = () => { try { return localStorage.getItem(AK) || ''; } catch (e) { return ''; } };
  function keyModal(u) {
    if (!WD.isTop(u)) return WD.ui.toast('승인 키는 대표·관리자만 설정할 수 있습니다.', 'error');
    const has = !!approveKey();
    WD.ui.modal({ title: 'AI 비서 승인 키', okText: '저장',
      body: `<p class="muted">구글 우체통이 실제 실행(장부 확정·메일 발송·일정 등록)을 허락하는 열쇠입니다. 관리자가 받은 <b>[AI 비서 승인 키]</b>를 붙여 넣어 주세요. 이 브라우저에만 저장되고 서버·AI에는 보내지 않습니다.</p>
        <label class="fld"><span>현재</span><input disabled value="${has ? '●●●●●●●● (저장됨)' : '없음'}"></label>
        <label class="fld"><span>새 승인 키</span><input type="password" data-ak autocomplete="off" placeholder="붙여 넣기"></label>
        ${has ? '<label class="chk"><input type="checkbox" data-ak-del> 이 브라우저에서 승인 키 지우기</label>' : ''}`,
      onOk: (w) => { if (w.querySelector('[data-ak-del]')?.checked) { localStorage.removeItem(AK); WD.ui.toast('승인 키를 지웠습니다.'); return; }
        const v = (w.querySelector('[data-ak]')?.value || '').trim(); if (!v) throw new Error('승인 키를 붙여 넣어 주세요.'); if (v.length < 8) throw new Error('승인 키 형식이 맞지 않습니다.');
        localStorage.setItem(AK, v); WD.ui.toast('승인 키를 저장했습니다.'); setTimeout(rerender, 100); } });
  }
  function resultsOf(r) {
    const a = r.steps || r.results || r.exec?.steps || r.status?.steps || [];
    if (Array.isArray(a)) return a;
    return Object.entries(a).map(([n, v]) => ({ n: Number(n), ...(v || {}) }));
  }
  function mergeResults(id, r) {
    return patch(id, (b) => { for (const x of resultsOf(r)) { const n = Number(x.n); if (!n) continue; const st = ST[x.status] ? x.status : x.ok === false ? 'failed' : x.ok ? 'done' : null; if (!st) continue; b.steps[n] = { ...(b.steps[n] || {}), status: st, result: s(typeof x.result === 'string' ? x.result : x.result ? JSON.stringify(x.result) : x.error || '', 300), at: s(x.at, 40) || new Date().toISOString() }; } });
  }
  async function report(items) { try { const ok = items.filter((o) => /^[\w.-]{1,80}$/.test(o.id)); if (ok.length) await relay('relay_outbox', { items: ok }); } catch (e) { console.warn('[secretary] outbox', e.message); } }

  function diffSummary(a, b) {
    a = String(a || ''); b = String(b || ''); if (a === b) return null;
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const mask = (t) => (WD.docai?.maskPII ? WD.docai.maskPII(t) : t);
    const bef = a.slice(i, a.length - j), aft = b.slice(i, b.length - j);
    return { changedChars: Math.max(bef.length, aft.length), ratio: Math.round((Math.max(bef.length, aft.length) / Math.max(1, a.length)) * 100) / 100, before: mask(bef).slice(0, 300), after: mask(aft).slice(0, 300) };
  }

  /** 단계 실행 (approve·auto). steps: [{n, action, params}] */
  async function execute(b, steps, u, editsByN = {}) {
    if (!approveKey()) throw new Error('승인 키를 먼저 넣어 주세요 (AI 비서 화면 오른쪽 위 [승인 키]).');
    const now = new Date().toISOString();
    patch(b.id, (x) => steps.forEach((st) => { x.steps[st.n] = { ...(x.steps[st.n] || {}), status: 'running', by: who(u), at: now }; }));
    rerender();
    let r;
    try {
      const call = (list) => relay('relay_exec', { briefId: b.id, steps: list.map((st) => ({ n: st.n, action: st.action, params: st.params })), approvedBy: who(u), approvedAt: now });
      const needIds = (st) => st.action === 'ledger.commit' && !(Array.isArray(st.params?.rowIds) && st.params.rowIds.length);
      const first = steps.filter((st) => !needIds(st)), later = steps.filter(needIds);
      const all = [];
      if (first.length) { const r1 = await call(first); all.push(...resultsOf(r1)); }
      if (later.length) {
        const stt = await relay('relay_exec_status', { briefId: b.id });
        const ids = resultsOf(stt).filter((x) => x.action === 'ledger.draft' && x.status === 'done').flatMap((x) => (x.result && Array.isArray(x.result.rowIds) ? x.result.rowIds : []));
        if (!ids.length) { for (const st of later) all.push({ n: st.n, action: st.action, status: 'failed', error: '확정할 검토대기 장부 행을 찾지 못했습니다(장부 기입 단계가 먼저 끝나야 합니다).' }); }
        else { const r2 = await call(later.map((st) => ({ ...st, params: { ...st.params, rowIds: ids } }))); all.push(...resultsOf(r2)); }
      }
      r = { ok: true, results: all };
    } catch (e) {
      patch(b.id, (x) => steps.forEach((st) => { x.steps[st.n] = { ...(x.steps[st.n] || {}), status: 'failed', result: s(e.message, 300), at: new Date().toISOString() }; }));
      rerender(); throw e;
    }
    const nb = mergeResults(b.id, r);
    decide(b.id, steps.map((st) => [st.n, 'approve', '']));
    // 결과가 바로 안 오면 실행 중으로 두고 상태 조회로 갱신
    WD.auditTx('SEC_EXEC', { type: 'secretary', id: b.id, name: b.brief.title }, `AI 비서 실행 승인 · ${steps.map((st) => st.n + '.' + (ACTION[st.action] || st.action)).join(', ')}`);
    await report(steps.map((st) => ({ v: 1, id: (b.id + '.s' + st.n).slice(0, 80), type: 'brief_step', briefId: b.id, n: st.n, action: st.action, title: st.title || '', status: 'APPROVED', result: nb?.steps?.[st.n]?.status || 'running', decidedBy: who(u).role, decidedAt: now, rejectReason: '', edits: editsByN[st.n] || null })));
    rerender();
    return nb;
  }
  /** 승인함 웹페이지(우체통 briefs/)와 상태 맞추기 — 실패해도 무시 */
  function decide(briefId, list) {
    if (!approveKey() || !cloudOn()) return;
    (async () => { for (const [n, decision, reason] of list) { try { await relay('brief_decide', { briefId, n, decision, reason }); } catch (e) { if (/지원하지 않습니다/.test(e.message)) return; } } })();
  }
  async function refreshStatus(id) {
    try { const r = await relay('relay_exec_status', { briefId: id }); mergeResults(id, r); } catch (e) { /* 아직 미지원·오프라인 */ }
  }

  /* ---------------- 화면 ---------------- */
  let rootEl = null, curTab = 'board', dataCache = null;
  function rerender() { if (rootEl && rootEl.isConnected) render(rootEl, WD.auth.current()); }
  const tag = (pair) => `<span class="tag ${pair[1]}">${esc(pair[0])}</span>`;
  const stepState = (b, p) => (b.steps[p.n]?.status) || p.status || 'pending';

  function css() {
    if (document.getElementById('sec-css')) return;
    const st = document.createElement('style'); st.id = 'sec-css';
    st.textContent = `
.sec-cmd{display:flex;gap:8px;flex-wrap:wrap}.sec-cmd input{flex:1;min-width:220px;padding:12px 14px;border:1px solid var(--line,#d9dee5);border-radius:10px;font-size:15px}
.sec-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.sec-chip{border:1px solid var(--line,#d9dee5);background:#fff;border-radius:999px;padding:5px 12px;font-size:13px;cursor:pointer}.sec-chip:hover{border-color:#2f7d62;color:#2f7d62}
.sec-brief{border:1px solid var(--line,#e3e7ec);border-radius:12px;padding:16px;margin-top:12px;background:#fff}
.sec-brief.rej{opacity:.6}.sec-brief h3{margin:0 0 4px;font-size:17px}.sec-sec{margin-top:12px}.sec-sec h4{font-size:13px;color:#5b6573;margin:0 0 6px}
.sec-sec ul{margin:0;padding-left:18px}.sec-sec li{margin:2px 0;font-size:14px}.sec-src{color:#8a94a3;font-size:12px;margin-left:4px}
.sec-opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px}.sec-opt{border:1px solid #e3e7ec;border-radius:8px;padding:8px;font-size:13px}.sec-opt.rec{border-color:#2f7d62;background:#f2faf6}
.sec-plan td{vertical-align:top;font-size:13px}.sec-plan .act{white-space:nowrap}
.sec-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0 4px}
.sec-bars{display:flex;flex-direction:column;gap:6px}.sec-bar{display:grid;grid-template-columns:110px 1fr 90px;gap:8px;align-items:center;font-size:13px}.sec-bar i{display:block;height:12px;border-radius:6px;background:#2f7d62}.sec-bar i.exp{background:#c98a1e}.sec-bar i.over{background:#b2453a}.sec-bar .trk{background:#eef1f4;border-radius:6px}
.sec-cols{display:flex;align-items:flex-end;gap:10px;height:140px;padding-top:10px}.sec-col{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:11px}.sec-col .pair{display:flex;gap:3px;align-items:flex-end;height:110px}.sec-col .pair i{width:14px;border-radius:3px 3px 0 0;background:#2f7d62}.sec-col .pair i.e{background:#c98a1e}
@media(max-width:640px){.sec-bar{grid-template-columns:80px 1fr 70px}.sec-plan thead{display:none}.sec-plan tr{display:block;border-bottom:1px solid #eee;padding:6px 0}.sec-plan td{display:block;border:0!important;padding:2px 0!important}.sec-brief{padding:12px}}`;
    document.head.appendChild(st);
  }

  function outputsLinks(ids) {
    if (!ids.length) return '';
    const jobs = WD.db?.aiJobs || [];
    const blog = WD.sns?.blogDrafts?.list?.() || [];
    return ids.map((id) => {
      const j = jobs.find((x) => x.opctId === id);
      if (j?.resultDocId) return `<a class="tag ok" href="#/doc/${esc(j.resultDocId)}">${I('doc', 'xs')} ${esc(j.title || id)}</a>`;
      if (j) return `<a class="tag warn" href="#/ai?tab=docai">${I('pen', 'xs')} ${esc(j.title || id)} · 검토 필요</a>`;
      const bd = blog.find((x) => x.opctId === id);
      if (bd) return `<a class="tag info" href="#/ai?tab=sns">${I('megaphone', 'xs')} ${esc(bd.title || id)}</a>`;
      return `<span class="tag">${esc(id)} · 가져오기 전</span>`;
    }).join(' ');
  }

  function briefHTML(b, u) {
    const x = b.brief;
    const approveLeft = x.plan.filter((p) => p.gate === 'approve' && !['done', 'running', 'rejected'].includes(stepState(b, p)));
    const runnable = approveLeft.filter((p) => canRun(u, p)[0]);
    const rows = x.plan.map((p) => {
      const st = stepState(b, p);
      const [ok, why] = canRun(u, p);
      let act = '';
      if (b.rejected) act = '';
      else if (p.gate === 'human') act = st === 'done' ? `<small class="muted">${esc(b.steps[p.n]?.by?.name || '')} 완료</small>` : (WD.isTop(u) ? `<button class="btn sm" data-sec-human="${p.n}">${I('check', 'xs')} 완료 체크</button>` : '');
      else if (p.gate === 'approve' && !['done', 'running'].includes(st)) act = `<button class="btn sm primary" data-sec-run="${p.n}" ${ok ? '' : `disabled title="${esc(why)}"`}>${I('check', 'xs')} 승인하고 실행</button>${needsCeo(p) ? '<br><small class="t-warn">대표 승인</small>' : ''}`;
      else if (p.gate === 'auto' && st === 'failed' && WD.isTop(u)) act = `<button class="btn sm" data-sec-run="${p.n}">${I('refresh', 'xs')} 다시 실행</button>`;
      const res = b.steps[p.n]?.result ? `<br><small class="muted">${esc(b.steps[p.n].result)}</small>` : '';
      const mail = MAIL.includes(p.action) || p.action === 'mail.draft' ? `<br><small class="muted">받는 사람: ${esc(Array.isArray(p.params.to) ? p.params.to.join(', ') : p.params.to || '')} · 제목: ${esc(p.params.subject || '')}</small>` : '';
      return `<tr><td>${p.n}</td><td><b>${esc(p.title || ACTION[p.action] || p.action)}</b><br><small class="muted">${esc(ACTION[p.action] || p.action)}${p.dept ? ' · ' + esc(p.dept) : ''}</small>${mail}${p.note ? `<br><small>${esc(p.note)}</small>` : ''}${p.ref ? '<br>' + outputsLinks([p.ref]) : ''}${res}</td><td>${tag(GATE[p.gate])}</td><td>${tag(ST[st] || ST.pending)}</td><td class="act">${act}</td></tr>`;
    }).join('');
    return `<article class="sec-brief ${b.rejected ? 'rej' : ''}" data-sec-id="${esc(b.id)}">
      <div class="row between wrap gap-s"><div><h3>${esc(x.title)}</h3>
        <small class="muted">${WD.fmtDT(b.receivedAt)} · ${x.domains.map((d) => `<span class="tag">${DOMAIN[d]}</span>`).join(' ')}${b.rejected ? ' · <span class="tag danger">반려됨</span>' : ''}</small></div>
        <div class="row gap-s">${!b.rejected && runnable.length ? `<button class="btn sm primary" data-sec-all>${I('check', 'xs')} 승인 단계 모두 실행 (${runnable.length})</button>` : ''}${!b.rejected && WD.isTop(u) ? `<button class="btn sm ghost" data-sec-rej>반려</button>` : ''}<button class="btn sm ghost" data-sec-refresh title="실행 상태 새로고침">${I('refresh', 'xs')}</button></div></div>
      ${x.command ? `<p class="tiny muted mt-s">명령: “${esc(x.command)}”</p>` : ''}
      ${b.rejected ? `<p class="tiny t-danger">반려 사유: ${esc(b.rejectReason)}</p>` : ''}
      ${x.understanding ? `<div class="sec-sec"><h4>① 이해한 내용</h4><p>${esc(x.understanding)}</p></div>` : ''}
      ${x.facts.length ? `<div class="sec-sec"><h4>② 관련 정보</h4><ul>${x.facts.map((f) => `<li>${esc(f.text)}${f.source ? `<span class="sec-src">출처: ${esc(f.source)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
      ${x.analysis.length ? `<div class="sec-sec"><h4>③ 분석</h4><ul>${x.analysis.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}
      ${x.risks.length ? `<div class="sec-sec"><h4>⚠ 위험·확인할 것</h4><ul>${x.risks.map((a) => `<li class="t-warn">${esc(a)}</li>`).join('')}</ul></div>` : ''}
      ${x.options.length ? `<div class="sec-sec"><h4>④ 선택지 ${x.recommended ? `· 추천: <b>${esc(x.recommended)}</b>` : ''}</h4><div class="sec-opts">${x.options.map((o) => `<div class="sec-opt ${x.recommended && (x.recommended.includes(o.title) || o.title.includes(x.recommended)) ? 'rec' : ''}"><b>${esc(o.title)}</b>${o.pros ? `<br><span class="t-ok">+ ${esc(o.pros)}</span>` : ''}${o.cons ? `<br><span class="t-danger">− ${esc(o.cons)}</span>` : ''}</div>`).join('')}</div></div>` : ''}
      ${x.questions.length ? `<div class="sec-sec"><h4>❓ 질문</h4><ul>${x.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul></div>` : ''}
      ${x.plan.length ? `<div class="sec-sec"><h4>⑤ 실행 계획</h4><div class="tbl-wrap"><table class="tbl sec-plan"><thead><tr><th>#</th><th>단계</th><th>등급</th><th>상태</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>` : ''}
      ${x.outputs.length ? `<div class="sec-sec"><h4>⑥ 만든 결과물</h4>${outputsLinks(x.outputs)}</div>` : ''}
    </article>`;
  }

  /* ---------- 대시보드 데이터 ---------- */
  const won = (n) => (WD.shortWon ? WD.shortWon(Math.round(n || 0)) : Math.round(n || 0).toLocaleString('ko-KR')) + '원';
  const N = (v) => { const n = Number(String(v == null ? 0 : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
  function normData(r) {
    r = r || {}; const L = r.ledger || r.data?.ledger || {}; const C = r.consult || r.data?.consult || {};
    const months = (L.months || L.monthly || L.byMonth || []).map((m) => ({ month: s(m.month || m.ym || m['월'], 7), income: N(m.income ?? m['수입'] ?? m.in), expense: N(m.expense ?? m['지출'] ?? m.out) })).filter((m) => m.month).sort((a, b) => (a.month < b.month ? -1 : 1));
    let acc = L.byAccount || L.accounts || L['계정과목별'] || [];
    if (!Array.isArray(acc)) acc = Object.entries(acc).map(([k, v]) => ({ account: k, amount: typeof v === 'object' ? N(v.expense ?? v.amount) : N(v) }));
    acc = acc.map((a) => ({ account: s(a.account || a.name || a['계정과목'], 30), amount: N(a.amount ?? a.expense ?? a['지출'] ?? a['금액']) })).filter((a) => a.account).sort((a, b) => b.amount - a.amount);
    let bud = r.budget?.items || (Array.isArray(r.budget) ? r.budget : null) || L.budget || [];
    bud = (Array.isArray(bud) ? bud : []).map((x) => { const bg = N(x.budget ?? x['예산액'] ?? x['예산']); const sp = N(x.spent ?? x.used ?? x['집행액'] ?? x['집행']); return { item: s(x.item || x.name || x['사업·예산항목'] || x['예산항목'], 40), budget: bg, spent: sp, rate: x.rate != null ? N(x.rate) : bg ? Math.round((sp / bg) * 100) : 0 }; }).filter((x) => x.item);
    let items = C.items || C.open || C.list || C.recent || [];
    items = (Array.isArray(items) ? items : []).map((c) => ({ id: s(c.id || c.rowId || c.threadId, 80), at: s(c.receivedAt || c.received || c.at || c['접수일시'], 40), channel: s(c.channel || c['경로'], 10), customer: s(c.customer || c['고객·기관'] || c.name, 60), type: s(c.type || c['유형'], 20), summary: s(c.summary || c['요약'], 200), status: s(c.status || c['상태'], 20), next: s(c.nextAt || c.nextDate || c.next || c['다음조치일'], 20) }));
    let bySt = C.byStatus || C.counts || {};
    if (!Object.keys(bySt).length && items.length) { bySt = {}; items.forEach((c) => { bySt[c.status || '접수'] = (bySt[c.status || '접수'] || 0) + 1; }); }
    return { at: new Date().toISOString(), months, acc, bud, pending: N(L.pending ?? L.reviewPending ?? L['검토대기']), noReceipt: N(L.noReceipt ?? L.unproven ?? L.missingReceipt ?? L['미증빙']), recent: (Array.isArray(L.recent) ? L.recent : []).slice(-20), acct: r.acct || L.acct || null, consult: { bySt, items }, sns: r.sns || null, err: '' };
  }
  async function loadData(force) {
    if (!force) { try { const c = JSON.parse(localStorage.getItem(DATA_KEY) || 'null'); if (c && Date.now() - new Date(c.at).getTime() < 10 * 60000) return (dataCache = c); } catch (e) { /* noop */ } }
    try { const r = await relay('relay_data', { parts: ['ledger', 'budget', 'consult', 'sns'], months: 12 }); dataCache = normData(r); try { localStorage.setItem(DATA_KEY, JSON.stringify(dataCache)); } catch (e) { /* noop */ } }
    catch (e) { let c = null; try { c = JSON.parse(localStorage.getItem(DATA_KEY) || 'null'); } catch (e2) { /* noop */ } dataCache = { ...(c || normData({})), err: e.message }; }
    return dataCache;
  }

  function accountingHTML(d) {
    const ym = new Date().toISOString().slice(0, 7);
    const cur = d.months.find((m) => m.month === ym) || d.months[d.months.length - 1] || { month: ym, income: 0, expense: 0 };
    const max = Math.max(1, ...d.months.map((m) => Math.max(m.income, m.expense)));
    const amax = Math.max(1, ...d.acc.map((a) => a.amount));
    if (!d.months.length && !d.acc.length && !d.bud.length) return `<p class="muted">장부 데이터가 아직 없습니다. 구글 시트 "우리두리 회계장부"에 거래를 기입하거나 영수증을 AI에게 맡기면 여기에 집계됩니다.</p>`;
    return `<div class="kpis"><div class="kpi"><small>${+cur.month.slice(5)}월 수입</small><b>${won(cur.income)}</b></div><div class="kpi"><small>${+cur.month.slice(5)}월 지출</small><b>${won(cur.expense)}</b></div><div class="kpi ${cur.income - cur.expense >= 0 ? 'ok' : 'danger'}"><small>잔액(수입−지출)</small><b>${won(cur.income - cur.expense)}</b></div><div class="kpi ${d.pending ? 'warn' : ''}"><small>검토대기 · 미증빙</small><b>${d.pending}건 · ${d.noReceipt}건</b></div></div>
      ${d.months.length ? `<h4 class="mt">월별 수입·지출 <small class="muted"><span style="color:#2f7d62">■</span> 수입 <span style="color:#c98a1e">■</span> 지출</small></h4><div class="sec-cols">${d.months.slice(-6).map((m) => `<div class="sec-col"><div class="pair"><i style="height:${Math.round((m.income / max) * 100)}%" title="수입 ${won(m.income)}"></i><i class="e" style="height:${Math.round((m.expense / max) * 100)}%" title="지출 ${won(m.expense)}"></i></div><span>${+m.month.slice(5)}월</span></div>`).join('')}</div>` : ''}
      ${d.acc.length ? `<h4 class="mt">계정과목별 지출</h4><div class="sec-bars">${d.acc.slice(0, 8).map((a) => `<div class="sec-bar"><span>${esc(a.account)}</span><span class="trk"><i class="exp" style="width:${Math.max(2, Math.round((a.amount / amax) * 100))}%"></i></span><b>${won(a.amount)}</b></div>`).join('')}</div>` : ''}
      ${d.bud.length ? `<h4 class="mt">예산 집행률</h4><div class="sec-bars">${d.bud.slice(0, 10).map((x) => `<div class="sec-bar"><span>${esc(x.item)}</span><span class="trk"><i class="${x.rate > 100 ? 'over' : ''}" style="width:${Math.min(100, Math.max(2, x.rate))}%"></i></span><b>${x.rate}%</b></div>`).join('')}</div>` : ''}`;
  }
  function officeHTML(u) {
    const db = WD.db || {}; const docs = (db.documents || []).filter((x) => WD.isTop(u) || x.ownerId === u.id);
    const cnt = (sts) => docs.filter((x) => sts.includes(x.status)).length;
    const review = (db.aiJobs || []).filter((j) => j.status === 'REVIEW_NEEDED').length;
    const alerts = WD.isTop(u) && WD.wf?.expiryAlerts ? WD.wf.expiryAlerts().slice(0, 6) : [];
    const recent = docs.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 6);
    return `<div class="kpis"><div class="kpi"><small>작성 중</small><b>${cnt(['DRAFT'])}건</b></div><div class="kpi"><small>결재 대기</small><b>${cnt(['PENDING', 'RESUBMITTED'])}건</b></div><div class="kpi"><small>보완 요청</small><b>${cnt(['REVISION', 'REJECTED'])}건</b></div><div class="kpi ${review ? 'warn' : ''}"><small>AI 초안 검토 필요</small><b>${review}건</b></div></div>
      <div class="dash-grid mt"><section class="card"><div class="card-head"><h3>${I('alert')} 마감·만료 임박</h3></div><ul class="mini-list">${alerts.map((a) => `<li><a href="${a.link}"><span class="dd-b">${WD.ui.dday(a.days)}</span><span><b>${esc(a.title)}</b><small>${esc(a.kind)} · ${esc(a.end)}</small></span></a></li>`).join('') || '<li class="muted pad">30일 이내 마감·만료가 없습니다.</li>'}</ul></section>
      <section class="card"><div class="card-head"><h3>${I('doc')} 최근 문서</h3><a class="link" href="#/docs">문서함</a></div><ul class="mini-list">${recent.map((x) => `<li><a href="#/doc/${x.id}">${WD.ui.kindIcon(x.kind)}<span><b>${esc(x.title)}</b><small>${WD.fmtDT(x.updatedAt)}</small></span>${WD.ui.status(x.status)}</a></li>`).join('') || '<li class="muted pad">문서가 없습니다.</li>'}</ul></section></div>`;
  }
  function marketingHTML(d) {
    const bl = WD.sns?.blogDrafts?.list?.() || [];
    const now = Date.now();
    const planned = bl.filter((x) => !x.done && x.plannedAt).sort((a, b) => (a.plannedAt < b.plannedAt ? -1 : 1));
    const waiting = bl.filter((x) => !x.done);
    const done = bl.filter((x) => x.done).slice(0, 5);
    const sn = d?.sns || {};
    return `<div class="kpis"><div class="kpi"><small>SNS 초안 대기</small><b>${waiting.length}건</b></div><div class="kpi"><small>예약(예정일 있음)</small><b>${planned.length}건</b></div><div class="kpi"><small>AI가 만든 초안</small><b>${bl.filter((x) => x.source === 'opct').length}건</b></div><div class="kpi"><small>인스타 예약(봇)</small><b>${sn.scheduled != null ? N(sn.scheduled) + '건' : '-'}</b></div></div>
      <div class="dash-grid mt"><section class="card"><div class="card-head"><h3>${I('clock')} 다가오는 게시</h3><a class="link" href="#/ai?tab=sns">인스타·블로그</a></div><ul class="mini-list">${planned.slice(0, 6).map((x) => `<li><span>${I('megaphone')}</span><span><b>${esc(x.title || x.keyword)}</b><small>${esc(WD.fmtDT(x.plannedAt))}${new Date(x.plannedAt).getTime() < now ? ' · <span class="t-danger">예정 시각 지남</span>' : ''}</small></span></li>`).join('') || '<li class="muted pad">예정된 게시가 없습니다.</li>'}</ul></section>
      <section class="card"><div class="card-head"><h3>${I('check')} 최근 게시 완료</h3></div><ul class="mini-list">${done.map((x) => `<li><span>${I('check')}</span><span><b>${esc(x.title || x.keyword)}</b><small>${esc(WD.fmtDT(x.doneAt || x.createdAt))}</small></span></li>`).join('') || '<li class="muted pad">완료 표시한 게시가 없습니다.</li>'}</ul></section></div>`;
  }
  function consultHTML(d, u) {
    const c = d.consult || { bySt: {}, items: [] };
    const order = ['접수', '답변초안', '후속필요', '답변완료', '종결'];
    const keys = [...new Set([...order.filter((k) => c.bySt[k] != null), ...Object.keys(c.bySt)])];
    const open = c.items.filter((x) => !['답변완료', '종결'].includes(x.status));
    return `<div class="row between wrap gap-s"><div class="kpis" style="flex:1">${keys.length ? keys.map((k) => `<div class="kpi ${['접수', '후속필요'].includes(k) && c.bySt[k] ? 'warn' : ''}"><small>${esc(k)}</small><b>${N(c.bySt[k])}건</b></div>`).join('') : '<div class="kpi"><small>상담 기록</small><b>0건</b></div>'}</div>
      <button class="btn primary" data-sec-consult>${I('plus', 'xs')} 전화·방문 상담 기록</button></div>
      <section class="card mt"><div class="card-head"><h3>${I('inbox')} 미답변·후속 필요 <em class="cnt">${open.length}</em></h3>${WD.isTop(u) ? '<button class="btn sm" data-sec-ex="미답변 상담 처리해줘">AI에게 처리 맡기기</button>' : ''}</div>
      ${open.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>접수</th><th>경로</th><th>고객·기관</th><th>유형</th><th>요약</th><th>상태</th><th>다음 조치</th></tr></thead><tbody>${open.slice(0, 20).map((x) => `<tr><td class="tiny">${esc(x.at ? WD.fmtDT(x.at) : '')}</td><td>${esc(x.channel)}</td><td>${esc(x.customer)}</td><td>${esc(x.type)}</td><td class="tiny">${esc(x.summary)}</td><td><span class="tag warn">${esc(x.status || '접수')}</span></td><td class="tiny">${esc(x.next)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted pad">미답변 상담이 없습니다. Gmail에 "우리두리/상담" 라벨을 붙인 메일은 10분마다 자동으로 접수됩니다.</p>'}</section>`;
  }

  async function dashHTML(tab, u) {
    if (tab === 'office') return officeHTML(u);
    if (tab === 'blog' && WD.secBlog) return WD.secBlog.html(u);
    if ((tab === 'auto' || tab === 'insight') && WD.secExtra) return WD.secExtra.html(tab, u);
    const d = await loadData(false);
    const note = d.err ? `<div class="alert alert-info mb-s">${I('info')}<span>${esc(d.err)}${d.months?.length || d.consult?.items?.length ? ' (마지막으로 받은 데이터를 보여 드려요)' : ''}</span></div>` : '';
    if (tab === 'accounting') return note + (WD.secAcct ? WD.secAcct.html(d, { briefs: list(), top: WD.isTop(u) }) : accountingHTML(d)) + `<p class="tiny muted mt-s">기준: ${esc(WD.fmtDT(d.at))} · <a href="#" data-sec-reload>새로 불러오기</a></p>`;
    if (tab === 'marketing') return marketingHTML(d);
    if ((tab === 'auto' || tab === 'insight') && WD.secExtra) return WD.secExtra.html(tab, u);
    if (tab === 'consult') return note + consultHTML(d, u) + `<p class="tiny muted mt-s">기준: ${esc(WD.fmtDT(d.at))} · <a href="#" data-sec-reload>새로 불러오기</a></p>`;
    return '';
  }

  async function render(el, u) {
    css(); rootEl = el;
    const all = list();
    const pending = all.filter((b) => !b.rejected && b.brief.plan.some((p) => p.gate !== 'auto' && !['done', 'rejected'].includes(stepState(b, p))));
    const top = WD.isTop(u);
    const tabs = [['board', `작업 보드${pending.length ? ` <em>${pending.length}</em>` : ''}`, 'flow'], ['accounting', '회계', 'chart'], ['office', '사무', 'doc'], ['marketing', '마케팅', 'megaphone'], ['consult', '상담', 'inbox'], ...(WD.secBlog ? [['blog', '블로그', 'edit']] : []), ...(WD.secExtra ? [['insight', '인사이트', 'sparkles'], ['auto', '자동 승인·알림', 'lock']] : [])];
    el.innerHTML = `<div class="page">
      <div class="page-head"><div><small class="muted">회계 · 사무 · 마케팅 · 상담</small><h1>AI 비서</h1><p class="muted">한 줄로 시키면 AI가 관련 정보를 모아 분석하고, 한 장 브리핑으로 정리한 뒤 승인한 단계만 실행합니다. 발송·장부 확정·일정 등록은 승인해야만 실행되고, 이체·계약 서명은 사람이 직접 합니다.</p></div>${top ? `<div><button type="button" class="btn sm" data-sec-key>${I('lock', 'xs')} 승인 키 ${approveKey() ? '●●●●' : '<em class="t-warn">미설정</em>'}</button></div>` : ''}</div>
      <section class="card"><form class="sec-cmd" data-sec-form><input name="cmd" maxlength="2000" placeholder="${top ? '예) 이번 달 회계 정리하고 예산 넘은 항목 알려줘' : '명령은 대표·관리자만 보낼 수 있어요'}" ${top ? '' : 'disabled'} autocomplete="off"><button class="btn primary" ${top ? '' : 'disabled'}>${I('send', 'xs')} 시키기</button></form>
        <div class="sec-chips">${EXAMPLES.map((x) => `<button type="button" class="sec-chip" data-sec-ex="${esc(x)}" ${top ? '' : 'disabled'}>${esc(x)}</button>`).join('')}</div>
        <p class="tiny muted mt-s" data-sec-srv>${cloudOn() ? '☁️ 24시간 서버로 보냅니다. 보통 몇 분 안에 브리핑이 도착해요.' : '24시간 서버가 연결되어 있지 않습니다. AI 학습 센터 → 자동화·연결에서 구글 시트(우체통)를 연결해 주세요.'}</p></section>
      <div class="sec-tabs tabs">${tabs.map(([k, l, ic]) => `<button type="button" class="tab ${curTab === k ? 'active' : ''}" data-sec-tab="${k}">${I(ic, 'xs')} ${l}</button>`).join('')}</div>
      <div data-sec-body>${curTab === 'board' ? '' : '<p class="muted pad">불러오는 중…</p>'}</div>
    </div>`;
    const body = el.querySelector('[data-sec-body]');
    if (curTab === 'board') {
      body.innerHTML = (all.length ? all.map((b) => briefHTML(b, u)).join('') : WD.ui.empty('아직 받은 브리핑이 없습니다. 위에서 한 줄로 시켜 보세요.', 'sparkles')) + `<div data-sec-req class="mt"></div>`;
      if (top && WD.opct?.renderReqTable) WD.opct.renderReqTable(body.querySelector('[data-sec-req]'));
    } else {
      const tabNow = curTab; const html = await dashHTML(curTab, u);
      if (tabNow !== curTab || !body.isConnected) return;
      body.innerHTML = html;
      if (tabNow === 'accounting' && WD.secAcct) WD.secAcct.bind(body, { sendCmd, rerender });
      if (tabNow === 'blog' && WD.secBlog) WD.secBlog.bind(body, u, { sendCmd, rerender });
      if (WD.secExtra) WD.secExtra.bind(tabNow, body, u, { sendCmd, rerender });
    }
    if (WD.secExtra?.receiptFab && top) WD.secExtra.receiptFab(el);
    bind(el, u);
  }

  async function sendCmd(cmd) {
    cmd = String(cmd || '').trim(); if (!cmd) return WD.ui.toast('명령을 입력해 주세요.', 'error');
    try { const r = await WD.opct.send(cmd, { mode: 'secretary' }); WD.ui.toast('AI 비서에게 보냈습니다 (' + r.id + '). 브리핑이 오면 알림으로 알려 드려요.'); rerender(); }
    catch (e) { WD.ui.toast(e.message, 'error'); }
  }

  function mailModal(step) {
    const p = step.params || {};
    const to = Array.isArray(p.to) ? p.to.join(', ') : String(p.to || '');
    return new Promise((res) => {
      const m = WD.ui.modal({
        title: (ACTION[step.action] || '메일 발송') + ' — 보내기 전 확인', size: 'lg', okText: '확인했고 발송합니다',
        body: `<div class="alert alert-info">${I('info')}<span>승인하면 실제로 발송됩니다. 받는 사람·제목·본문을 확인하고 필요하면 고쳐 주세요. 고친 내용은 AI 학습에 쓰입니다.</span></div>
          <label class="fld"><span>받는 사람</span><input data-m="to" value="${esc(to)}"></label>
          ${p.cc ? `<label class="fld"><span>참조</span><input data-m="cc" value="${esc(Array.isArray(p.cc) ? p.cc.join(', ') : p.cc)}"></label>` : ''}
          <label class="fld"><span>제목</span><input data-m="subject" value="${esc(p.subject || '')}"></label>
          <label class="fld"><span>본문</span><textarea data-m="body" rows="12">${esc(p.body || '')}</textarea></label>`,
        onOk: (w) => {
          const v = (k) => w.querySelector(`[data-m="${k}"]`)?.value ?? '';
          const tos = v('to').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
          if (!tos.length) throw new Error('받는 사람을 입력하세요.');
          if (tos.length > 20) throw new Error('받는 사람이 20명을 넘으면 AI가 보낼 수 없습니다(대량 발송은 직접).');
          if (!v('subject').trim()) throw new Error('제목을 입력하세요.');
          const np = { ...p, to: Array.isArray(p.to) ? tos : tos.join(', '), subject: v('subject'), body: v('body') };
          if (p.cc) np.cc = v('cc');
          const ed = diffSummary(p.body, np.body); const eds = diffSummary(p.subject, np.subject);
          res({ params: np, edits: ed || eds || (to !== tos.join(', ') ? { recipientsChanged: true } : null) });
        },
      });
      m.el.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => res(null)));
    });
  }

  async function runStep(id, n, u) {
    const b = get(id); if (!b) return;
    const step = b.brief.plan.find((p) => p.n === n); if (!step) return;
    const [ok, why] = canRun(u, step); if (!ok) return WD.ui.toast(why, 'error');
    let params = step.params, edits = null;
    if (MAIL.includes(step.action)) { const r = await mailModal(step); if (!r) return; params = r.params; edits = r.edits; }
    else if (!(await WD.ui.confirm('이 단계를 실행할까요?', `${n}. ${step.title || ACTION[step.action]}\n(${ACTION[step.action] || step.action})${amounts(step.params).length ? '\n금액: ' + amounts(step.params).map((a) => a.toLocaleString('ko-KR') + '원').join(', ') : ''}`, { okText: '승인하고 실행' }))) return;
    try { await execute(b, [{ ...step, params }], u, edits ? { [n]: edits } : {}); WD.ui.toast(`${n}단계 실행을 요청했습니다.`); }
    catch (e) { WD.ui.toast(e.message, 'error'); }
  }
  async function runAll(id, u) {
    await refreshStatus(id);
    const b = get(id); if (!b) return;
    const steps = b.brief.plan.filter((p) => ['approve', 'auto'].includes(p.gate) && !['done', 'running', 'rejected'].includes(stepState(b, p)) && canRun(u, p)[0]);
    if (!steps.length) return;
    const desc = steps.map((p) => `${p.n}. ${p.title || ACTION[p.action]} (${ACTION[p.action] || p.action})` + (MAIL.includes(p.action) ? `\n   → 받는 사람: ${Array.isArray(p.params.to) ? p.params.to.join(', ') : p.params.to || ''}\n   → 제목: ${p.params.subject || ''}\n   → 본문: ${String(p.params.body || '').slice(0, 200)}${String(p.params.body || '').length > 200 ? '…' : ''}` : '')).join('\n');
    if (!(await WD.ui.confirm(`승인 단계 ${steps.length}개를 모두 실행할까요?`, desc + '\n\n메일 본문을 고치려면 취소하고 해당 단계의 [승인하고 실행]을 눌러 주세요.', { okText: '모두 승인하고 실행' }))) return;
    try { await execute(b, steps, u); WD.ui.toast(`${steps.length}개 단계 실행을 요청했습니다.`); } catch (e) { WD.ui.toast(e.message, 'error'); }
  }
  async function humanDone(id, n, u) {
    const b = get(id); const step = b?.brief.plan.find((p) => p.n === n); if (!step) return;
    if (!(await WD.ui.confirm('사람이 직접 하는 단계를 완료로 표시할까요?', `${n}. ${step.title}\n${step.note || ''}`, { okText: '완료 표시' }))) return;
    const at = new Date().toISOString();
    patch(id, (x) => { x.steps[n] = { status: 'done', by: who(u), at, result: '사람이 직접 완료' }; });
    decide(id, [[n, 'done', '']]);
    WD.auditTx('SEC_HUMAN', { type: 'secretary', id, name: step.title }, `AI 비서 사람 단계 완료 체크 · ${n}. ${step.title}`);
    report([{ v: 1, id: (id + '.s' + n).slice(0, 80), type: 'brief_step', briefId: id, n, action: 'human', title: step.title, status: 'HUMAN_DONE', decidedBy: who(u).role, decidedAt: at, rejectReason: '', edits: null }]);
    rerender();
  }
  async function reject(id, u) {
    const b = get(id); if (!b) return;
    const why = await WD.ui.prompt('브리핑 반려', '반려 사유 (AI가 다음에 참고합니다)', { textarea: true }); if (why == null) return;
    const at = new Date().toISOString();
    patch(id, (x) => { x.rejected = true; x.rejectReason = why.slice(0, 500); x.brief.plan.forEach((p) => { if (!['done', 'running'].includes(x.steps[p.n]?.status || p.status)) x.steps[p.n] = { ...(x.steps[p.n] || {}), status: 'rejected', at }; }); });
    decide(id, b.brief.plan.filter((p) => !['done', 'running'].includes(b.steps?.[p.n]?.status || p.status)).map((p) => [p.n, 'reject', why.slice(0, 300)]));
    WD.auditTx('SEC_REJECT', { type: 'secretary', id, name: b.brief.title }, `AI 비서 브리핑 반려 · ${why.slice(0, 80)}`);
    report([{ v: 1, id: id.slice(0, 80), type: 'brief', title: b.brief.title, status: 'REJECTED', decidedBy: who(u).role, decidedAt: at, rejectReason: why.slice(0, 500), edits: null }]);
    rerender();
  }
  function consultForm(u) {
    WD.ui.modal({
      title: '전화·방문 상담 기록', okText: '기록하기',
      body: `<div class="grid2"><label class="fld"><span>경로</span><select data-c="channel"><option>전화</option><option>방문</option><option>메일</option><option>인스타</option><option>기타</option></select></label>
        <label class="fld"><span>유형</span><select data-c="type"><option>수강문의</option><option>대관</option><option>협력</option><option>민원</option><option>기타</option></select></label></div>
        <label class="fld"><span>고객·기관</span><input data-c="customer" placeholder="예) ○○초 학부모, △△복지관"></label>
        <label class="fld"><span>연락처 (선택)</span><input data-c="contact" placeholder="010-…"></label>
        <label class="fld"><span>상담 내용 요약</span><textarea data-c="summary" rows="4"></textarea></label>
        <div class="grid2"><label class="fld"><span>상태</span><select data-c="status"><option>접수</option><option>후속필요</option><option>답변완료</option><option>종결</option></select></label>
        <label class="fld"><span>다음 조치일</span><input type="date" data-c="nextAt"></label></div>
        <p class="tiny muted">주민번호·계좌번호는 적지 마세요. 구글 시트 "상담기록" 탭에 저장되고, 대시보드에서는 연락처가 가려져 보입니다.</p>`,
      onOk: async (w) => {
        const v = (k) => (w.querySelector(`[data-c="${k}"]`)?.value || '').trim();
        if (!v('customer') || !v('summary')) throw new Error('고객·기관과 상담 내용을 입력하세요.');
        const now = new Date();
        const params = { receivedAt: now.toISOString(), channel: v('channel'), customer: v('customer'), contact: v('contact'), type: v('type'), summary: v('summary'), owner: u.name, status: v('status'), nextAt: v('nextAt') };
        const r = await relay('relay_exec', { briefId: 'manual-consult-' + now.getTime(), steps: [{ n: 1, action: 'consult.log', params }], approvedBy: who(u), approvedAt: now.toISOString() });
        const st = resultsOf(r)[0];
        if (st && (st.status === 'failed' || st.ok === false)) throw new Error('기록 실패: ' + (st.error || st.result || ''));
        WD.ui.toast('상담 기록을 저장했습니다.');
        localStorage.removeItem(DATA_KEY); setTimeout(rerender, 300);
      },
    });
  }

  function bind(el, u) {
    el.querySelector('[data-sec-form]')?.addEventListener('submit', (e) => { e.preventDefault(); const i = e.target.cmd; sendCmd(i.value).then(() => { i.value = ''; }); });
    el.querySelectorAll('[data-sec-ex]').forEach((b) => b.addEventListener('click', () => { if (curTab !== 'board') curTab = 'board'; sendCmd(b.dataset.secEx); }));
    el.querySelectorAll('[data-sec-tab]').forEach((b) => b.addEventListener('click', () => { curTab = b.dataset.secTab; render(el, u); }));
    el.querySelectorAll('[data-sec-reload]').forEach((a) => a.addEventListener('click', async (e) => { e.preventDefault(); await loadData(true); render(el, u); }));
    el.querySelector('[data-sec-consult]')?.addEventListener('click', () => consultForm(u));
    el.querySelector('[data-sec-key]')?.addEventListener('click', () => keyModal(u));
    el.querySelectorAll('[data-sec-id]').forEach((card) => {
      const id = card.dataset.secId;
      card.querySelectorAll('[data-sec-run]').forEach((b) => b.addEventListener('click', () => runStep(id, Number(b.dataset.secRun), u)));
      card.querySelectorAll('[data-sec-human]').forEach((b) => b.addEventListener('click', () => humanDone(id, Number(b.dataset.secHuman), u)));
      card.querySelector('[data-sec-all]')?.addEventListener('click', () => runAll(id, u));
      card.querySelector('[data-sec-rej]')?.addEventListener('click', () => reject(id, u));
      card.querySelector('[data-sec-refresh]')?.addEventListener('click', async () => { await refreshStatus(id); rerender(); WD.ui.toast('실행 상태를 새로 불러왔습니다.'); });
    });
  }

  V.secretary = async (el, params, query, u) => {
    if (query?.tab && ['board', 'accounting', 'office', 'marketing', 'consult', 'blog', 'insight', 'auto'].includes(query.tab)) curTab = query.tab;
    await render(el, u);
    // 실행 중인 단계가 있으면 상태 조회 (서버 실행 결과 반영)
    const running = list().filter((b) => Object.values(b.steps || {}).some((x) => x.status === 'running')).slice(0, 5);
    if (running.length && cloudOn()) { for (const b of running) await refreshStatus(b.id); if (el.isConnected) render(el, u); }
  };

  /** 대시보드용 요약 */
  function pendingCount() { return list().filter((b) => !b.rejected && b.brief.plan.some((p) => p.gate !== 'auto' && !['done', 'rejected', 'running'].includes(stepState(b, p)))).length; }

  WD.secretary = { relay, decide, approveKey, who, sendCmd, ingest, list, get, pendingCount, cleanBrief, normData, needsCeo, canRun, execute, refreshStatus, _diff: diffSummary };
})();
