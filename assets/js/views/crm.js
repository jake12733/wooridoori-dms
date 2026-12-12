/* 우리두리 DMS — 수강생·프로그램(CRM) · 보조금 사업 · AI 비서 추가 탭(자동 승인 규칙·알림 설정·인사이트) · 영수증 찍기
 * 계약: 우리두리-AI/_server/AUTOMATION-V2.md (운영DB 시트는 우체통 Apps Script가 관리)
 * 데이터는 우체통(crm_get/crm_upsert/relay_exec)으로만 읽고 씀. 응답 키 이름이 달라도 받도록 관대하게 처리. */
(function () {
  'use strict';
  const V = (WD.views = WD.views || {});
  const I = (n, s) => (WD.icon ? WD.icon(n, s || 'xs') : '');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const won = (v) => num(v).toLocaleString('ko-KR') + '원';
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
  const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const dday = (d) => { if (!d) return null; const t = Date.parse(String(d).slice(0, 10) + 'T00:00:00+09:00'); if (!isFinite(t)) return null; return Math.ceil((t - Date.parse(today() + 'T00:00:00+09:00')) / 86400e3); };
  const ddTxt = (n) => (n == null ? '' : n === 0 ? 'D-day' : n > 0 ? 'D-' + n : 'D+' + -n);
  const isTop = (u) => !!(u && WD.isTop && WD.isTop(u));
  const isCeo = (u) => !!(u && (u.realRole || u.role) === 'ceo');
  const canCrm = (u) => !!u && ['ceo', 'admin', 'manager'].includes(u.role);
  const S = () => WD.secretary;
  const relay = (a, b) => { if (!S()?.relay) throw new Error('AI 비서 모듈이 아직 준비되지 않았습니다.'); return S().relay(a, b); };
  const who = (u) => (S()?.who ? S().who(u) : { role: u.role, name: u.name });
  const toast = (m, t) => WD.ui.toast(m, t);

  /* ---------- 응답 정규화 ---------- */
  function rowsOf(v) {
    if (!v) return [];
    if (Array.isArray(v)) {
      if (v.length && Array.isArray(v[0])) { const [h, ...r] = v; return r.map((x) => Object.fromEntries(h.map((k, i) => [String(k), x[i]]))); }
      return v.filter((x) => x && typeof x === 'object');
    }
    if (Array.isArray(v.rows)) return rowsOf(v.rows);
    if (Array.isArray(v.items)) return rowsOf(v.items);
    return [];
  }
  const TABKEYS = { 회원: ['회원', 'members', 'member'], 프로그램: ['프로그램', 'programs', 'program'], 신청: ['신청', 'applications', 'apply'], 출석: ['출석', 'attendance'], 만족도: ['만족도', 'satisfaction'], 강사: ['강사', 'instructors', 'teachers'], 보조금사업: ['보조금사업', '보조금', 'grants', 'grant'] };
  function pickTab(r, tab) {
    const srcs = [r, r?.tabs, r?.data, r?.crm, r?.parts].filter(Boolean);
    for (const s of srcs) for (const k of TABKEYS[tab] || [tab]) if (s[k] != null) return rowsOf(s[k]);
    return [];
  }
  const F = (o, ...ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== '') return o[k]; return ''; };
  const id = (o, k) => String(F(o, k, 'id', 'ID'));
  let cache = null, cacheAt = 0, lastErr = '';
  async function load(force, unmask) {
    if (!force && cache && Date.now() - cacheAt < 60e3 && !unmask) return cache;
    try {
      const body = { parts: ['회원', '프로그램', '신청', '출석', '만족도', '강사', '보조금사업'] };
      if (unmask) { body.mask = false; body.approveKey = S()?.approveKey?.() || ''; const cu = WD.auth?.current?.(); if (cu) body.approvedBy = who(cu); }
      const r = await relay('crm_get', body);
      const d = { at: new Date().toISOString(), summary: r.summary || r.stats || {}, unmasked: !!unmask };
      for (const t of Object.keys(TABKEYS)) d[t] = pickTab(r, t);
      lastErr = ''; if (!unmask) { cache = d; cacheAt = Date.now(); }
      return d;
    } catch (e) { lastErr = e.message; return cache || { at: null, summary: {}, 회원: [], 프로그램: [], 신청: [], 출석: [], 만족도: [], 강사: [], 보조금사업: [] }; }
  }
  async function exec(u, steps, label) {
    if (!S()?.approveKey?.()) throw new Error('승인 키를 먼저 넣어 주세요 (AI 비서 화면 오른쪽 위 [승인 키]).');
    const now = new Date().toISOString();
    const r = await relay('relay_exec', { briefId: 'crm-' + label + '-' + Date.now(), steps: steps.map((s, i) => ({ n: i + 1, action: s.action, params: s.params })), approvedBy: who(u), approvedAt: now });
    const res = Array.isArray(r.results) ? r.results : Array.isArray(r.steps) ? r.steps : r.steps && typeof r.steps === 'object' ? Object.values(r.steps) : [];
    const bad = res.find((x) => x && x.status === 'failed');
    if (bad) throw new Error(bad.error || bad.result || '실행 실패');
    cache = null; return r;
  }

  /* ---------- 계산 ---------- */
  function progStats(d) {
    return d.프로그램.map((p) => {
      const pid = id(p, '프로그램ID');
      const ap = d.신청.filter((a) => String(F(a, '프로그램ID')) === pid && !/취소/.test(F(a, '상태')));
      const at = d.출석.filter((a) => String(F(a, '프로그램ID')) === pid);
      const o = at.filter((a) => /^(O|o|출석|지각)$/.test(String(F(a, '출석')).trim())).length;
      const sv = d.만족도.filter((a) => String(F(a, '프로그램ID')) === pid).map((a) => num(F(a, '점수'))).filter((x) => x > 0);
      return { p, pid, name: F(p, '이름', '프로그램명'), state: F(p, '상태') || '기획', cap: num(F(p, '정원')), applied: ap.length, attend: at.length ? pct(o, at.length) : null, sat: sv.length ? Math.round((sv.reduce((a, b) => a + b, 0) / sv.length) * 10) / 10 : null, start: F(p, '시작일'), end: F(p, '종료일'), cls: F(p, '분류'), sessions: num(F(p, '회차')) || 1 };
    });
  }
  function memberStats(d) {
    const cnt = {}; d.신청.forEach((a) => { const m = String(F(a, '회원ID')); if (!/취소/.test(F(a, '상태'))) cnt[m] = (cnt[m] || 0) + 1; });
    return d.회원.map((m) => ({ m, mid: id(m, '회원ID'), n: Math.max(num(F(m, '참여횟수')), cnt[id(m, '회원ID')] || 0) }));
  }
  function lapsed(d) { // 작년 참가자 중 올해 미신청
    const y = Number(today().slice(0, 4));
    const yearOf = (a) => Number(String(F(a, '신청일')).slice(0, 4));
    const last = new Set(d.신청.filter((a) => yearOf(a) === y - 1 && !/취소/.test(F(a, '상태'))).map((a) => String(F(a, '회원ID'))));
    const now = new Set(d.신청.filter((a) => yearOf(a) === y).map((a) => String(F(a, '회원ID'))));
    return [...last].filter((x) => !now.has(x));
  }
  function grantStats(d) {
    return d.보조금사업.map((g) => {
      const total = num(F(g, '교부액')), used = num(F(g, '집행액'));
      return { g, name: F(g, '사업명'), org: F(g, '기관'), total, self: num(F(g, '자부담')), used, rate: pct(used, total), close: F(g, '정산마감'), end: F(g, '사업기간 종료', '종료일', '사업기간종료'), start: F(g, '사업기간 시작', '시작일', '사업기간시작'), miss: num(F(g, '증빙누락 건수', '증빙누락')), state: F(g, '상태') };
    });
  }
  const bar = (v) => (v == null ? '<span class="muted">-</span>' : '<span class="crm-bar"><i style="width:' + Math.max(0, Math.min(100, v)) + '%"></i></span> ' + v + '%');
  const mask = (s) => { s = String(s || ''); if (!s) return ''; if (/\*/.test(s)) return s; return s.replace(/(\d{2,3})[-\s]?(\d{3,4})[-\s]?(\d{4})/, '$1-****-$3'); };

  function css() {
    if (document.getElementById('crm-css')) return;
    const st = document.createElement('style'); st.id = 'crm-css';
    st.textContent = '.crm-bar{display:inline-block;width:70px;height:7px;border-radius:4px;background:var(--line,#e5e1d8);vertical-align:middle;overflow:hidden}.crm-bar i{display:block;height:100%;background:var(--brand,#3c7a5a)}.crm-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}.crm-kpi{border:1px solid var(--line,#e5e1d8);border-radius:12px;padding:10px 12px}.crm-kpi b{display:block;font-size:20px}.crm-tbl{width:100%;border-collapse:collapse;font-size:13px}.crm-tbl th,.crm-tbl td{padding:7px 8px;border-bottom:1px solid var(--line,#eee);text-align:left;vertical-align:top}.crm-tbl th{font-weight:600;background:var(--bg-soft,#faf8f3)}.crm-scroll{overflow-x:auto}.crm-pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:var(--bg-soft,#f2efe8)}.crm-pill.on{background:#e3f1e8;color:#23633f}.crm-pill.warn{background:#fdf0dc;color:#8a5a00}.crm-pill.bad{background:#fbe3e1;color:#9b2c22}.rule-card{border:1px solid var(--line,#e5e1d8);border-radius:12px;padding:12px;margin-top:10px}.rule-card .row{align-items:center}.ins-card{border:1px solid var(--line,#e5e1d8);border-radius:12px;padding:12px;margin-top:10px}.ins-card h4{margin:4px 0}.rc-fab{position:fixed;right:16px;bottom:18px;z-index:40;border-radius:28px;box-shadow:0 4px 14px rgba(0,0,0,.18)}@media(min-width:900px){.rc-fab{display:none}}.crm-att td input{width:auto}';
    document.head.appendChild(st);
  }

  /* ---------- 수강생·프로그램 화면 ---------- */
  let tab = 'program', search = '', attProg = '', attRound = 1, unmasked = null;
  V.crm = async function (el, u) {
    css();
    if (!canCrm(u)) { el.innerHTML = '<div class="page">' + WD.ui.empty('수강생·프로그램은 대표·관리자·실장만 볼 수 있습니다.', 'lock') + '</div>'; return; }
    const tabs = [['program', '프로그램', 'list'], ['member', '수강생(회원)', 'users'], ['attend', '출석 체크', 'check'], ['teacher', '강사', 'user'], ['grant', '보조금 사업', 'chart']];
    el.innerHTML = '<div class="page"><div class="page-head"><div><small class="muted">운영DB (구글 시트)</small><h1>수강생·프로그램</h1><p class="muted">신청서 → 수강생 → 출석 → 만족도까지 한곳에서 봅니다. 프로그램을 등록하면 AI가 안내문·홍보·출석부·결과보고서 꾸러미를 만들어 AI 비서 작업 보드에 올립니다.</p></div><div class="row gap-s wrap">' + (isTop(u) ? '<button class="btn sm" data-crm-form>' + I('link') + ' 신청서 링크</button>' : '') + '<button class="btn sm ghost" data-crm-reload>' + I('refresh') + ' 새로고침</button></div></div><div class="tabs">' + tabs.map(([k, l, ic]) => '<button type="button" class="tab ' + (tab === k ? 'active' : '') + '" data-crm-tab="' + k + '">' + I(ic) + ' ' + l + '</button>').join('') + '</div><div data-crm-body><p class="muted pad">불러오는 중…</p></div></div>';
    el.querySelectorAll('[data-crm-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.crmTab; V.crm(el, u); }));
    el.querySelector('[data-crm-reload]').addEventListener('click', () => { cache = null; unmasked = null; V.crm(el, u); });
    el.querySelector('[data-crm-form]')?.addEventListener('click', () => formLink());
    const body = el.querySelector('[data-crm-body]');
    let d;
    try { if (!WD.opct?.cloudOn?.()) throw new Error('24시간 서버(구글 시트 연결)가 연결되어 있지 않습니다. AI 학습 센터 → 자동화·연결에서 먼저 연결해 주세요.'); d = await load(false); }
    catch (e) { body.innerHTML = '<div class="alert alert-info">' + I('info') + '<span>' + esc(e.message) + '</span></div>'; return; }
    if (unmasked && tab === 'member') d = unmasked;
    const note = lastErr ? '<div class="alert alert-info mb-s">' + I('info') + '<span>' + esc(/지원하지 않습니다/.test(lastErr) ? '우체통이 아직 운영DB(crm_get)를 지원하지 않습니다. 서버 업데이트 후 다시 시도해 주세요.' : lastErr) + '</span></div>' : '';
    body.innerHTML = note + (tab === 'program' ? programHTML(d, u) : tab === 'member' ? memberHTML(d, u) : tab === 'attend' ? attendHTML(d, u) : tab === 'teacher' ? teacherHTML(d) : grantHTML(d, u)) + (d.at ? '<p class="tiny muted mt-s">기준: ' + esc(WD.fmtDT ? WD.fmtDT(d.at) : d.at) + '</p>' : '');
    bindBody(body, el, u, d);
  };

  function programHTML(d, u) {
    const ps = progStats(d);
    const act = ps.filter((x) => /모집|운영/.test(x.state));
    const apTot = act.reduce((a, b) => a + b.applied, 0), capTot = act.reduce((a, b) => a + b.cap, 0);
    const sats = ps.filter((x) => x.sat != null);
    return '<div class="crm-kpis"><div class="crm-kpi"><small class="muted">진행 중 프로그램</small><b>' + act.length + '</b></div><div class="crm-kpi"><small class="muted">신청/정원</small><b>' + apTot + (capTot ? ' / ' + capTot : '') + '</b></div><div class="crm-kpi"><small class="muted">수강생</small><b>' + d.회원.length + '</b></div><div class="crm-kpi"><small class="muted">평균 만족도</small><b>' + (sats.length ? (Math.round((sats.reduce((a, b) => a + b.sat, 0) / sats.length) * 10) / 10) + ' / 5' : '-') + '</b></div></div>' +
      '<section class="card mt"><div class="card-head"><h3>' + I('list') + ' 프로그램</h3>' + (isTop(u) ? '<button class="btn sm primary" data-crm-newprog>' + I('plus') + ' 프로그램 등록</button>' : '') + '</div>' +
      (ps.length ? '<div class="crm-scroll"><table class="crm-tbl"><thead><tr><th>프로그램</th><th>분류</th><th>기간</th><th>상태</th><th>신청/정원</th><th>출석률</th><th>만족도</th></tr></thead><tbody>' + ps.map((x) => '<tr><td><b>' + esc(x.name) + '</b><br><small class="muted">' + esc(x.pid) + '</small></td><td>' + esc(x.cls) + '</td><td>' + esc(String(x.start).slice(0, 10)) + (x.end ? ' ~ ' + esc(String(x.end).slice(0, 10)) : '') + '</td><td><span class="crm-pill ' + (/모집|운영/.test(x.state) ? 'on' : '') + '">' + esc(x.state) + '</span></td><td>' + x.applied + (x.cap ? ' / ' + x.cap + ' ' + bar(pct(x.applied, x.cap)) : '') + '</td><td>' + bar(x.attend) + '</td><td>' + (x.sat == null ? '-' : x.sat + ' / 5') + '</td></tr>').join('') + '</tbody></table></div>' : WD.ui.empty('등록된 프로그램이 없습니다. [프로그램 등록]으로 시작하세요.', 'list')) + '</section>';
  }
  function memberHTML(d, u) {
    const ms = memberStats(d).filter((x) => !search || JSON.stringify(x.m).includes(search));
    const lp = lapsed(d);
    return '<section class="card"><div class="card-head"><h3>' + I('users') + ' 수강생(회원) <em class="cnt">' + d.회원.length + '</em></h3><div class="row gap-s wrap"><input data-crm-q placeholder="이름·메모 검색" value="' + esc(search) + '" style="max-width:180px">' + (isTop(u) && !d.unmasked ? '<button class="btn sm ghost" data-crm-unmask>' + I('eye') + ' 연락처 보기</button>' : '') + '</div></div>' +
      '<div class="alert alert-info mb-s">' + I('info') + '<span>작년 참가자 중 올해 아직 신청하지 않은 분: <b>' + lp.length + '명</b>' + (isTop(u) && lp.length ? ' <button class="btn sm" data-crm-lapsed>' + I('sparkles') + ' AI에게 재참여 안내 초안 요청</button>' : '') + '</span></div>' +
      (ms.length ? '<div class="crm-scroll"><table class="crm-tbl"><thead><tr><th>이름</th><th>연락처</th><th>보호자</th><th>나이/학년</th><th>참여</th><th>최근</th><th>상태</th></tr></thead><tbody>' + ms.slice(0, 300).map((x) => '<tr><td><b>' + esc(F(x.m, '이름')) + '</b></td><td>' + esc(d.unmasked ? F(x.m, '연락처') : mask(F(x.m, '연락처'))) + '</td><td>' + esc(F(x.m, '보호자')) + '</td><td>' + esc(F(x.m, '나이/학년', '나이', '학년')) + '</td><td>' + x.n + '회' + (x.n >= 2 ? ' <span class="crm-pill on">재참여</span>' : '') + '</td><td>' + esc(String(F(x.m, '최근참여')).slice(0, 10)) + '</td><td>' + esc(F(x.m, '상태')) + '</td></tr>').join('') + '</tbody></table></div>' : WD.ui.empty('아직 수강생이 없습니다. 신청서가 들어오면 자동으로 쌓입니다.', 'users')) + '</section>';
  }
  function attendHTML(d, u) {
    const ps = progStats(d).filter((x) => /모집|운영/.test(x.state) || x.pid === attProg);
    if (!attProg && ps[0]) attProg = ps[0].pid;
    const p = ps.find((x) => x.pid === attProg);
    const ap = d.신청.filter((a) => String(F(a, '프로그램ID')) === attProg && !/취소/.test(F(a, '상태')));
    const mem = Object.fromEntries(d.회원.map((m) => [id(m, '회원ID'), m]));
    const cur = Object.fromEntries(d.출석.filter((a) => String(F(a, '프로그램ID')) === attProg && num(F(a, '회차')) === attRound).map((a) => [String(F(a, '회원ID')), String(F(a, '출석'))]));
    return '<section class="card"><div class="card-head"><h3>' + I('check') + ' 출석 체크</h3></div>' + (ps.length ? '<div class="row gap-s wrap"><label class="fld"><span>프로그램</span><select data-crm-attp>' + ps.map((x) => '<option value="' + esc(x.pid) + '" ' + (x.pid === attProg ? 'selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></label><label class="fld"><span>회차</span><select data-crm-attr>' + Array.from({ length: Math.max(1, p?.sessions || 1) }, (_, i) => '<option ' + (i + 1 === attRound ? 'selected' : '') + '>' + (i + 1) + '</option>').join('') + '</select></label><label class="fld"><span>날짜</span><input type="date" data-crm-attd value="' + today() + '"></label></div>' +
      (ap.length ? '<table class="crm-tbl crm-att mt-s"><thead><tr><th>이름</th><th>출석</th></tr></thead><tbody>' + ap.map((a) => { const mid = String(F(a, '회원ID')); const v = cur[mid] || ''; return '<tr><td>' + esc(F(mem[mid], '이름') || mid) + '</td><td>' + ['O', 'X', '지각'].map((o) => '<label class="tiny" style="margin-right:10px"><input type="radio" name="att_' + esc(mid) + '" value="' + o + '" data-crm-att="' + esc(mid) + '" ' + (v === o ? 'checked' : '') + '> ' + o + '</label>').join('') + '</td></tr>'; }).join('') + '</tbody></table>' + (isTop(u) || u.role === 'manager' ? '<button class="btn primary mt-s" data-crm-attsave>' + I('check') + ' 출석 저장</button>' : '') : '<p class="muted mt-s">이 프로그램에 확정된 신청자가 없습니다.</p>') : WD.ui.empty('모집·운영 중인 프로그램이 없습니다.', 'check')) + '</section>';
  }
  function teacherHTML(d) {
    return '<section class="card"><div class="card-head"><h3>' + I('user') + ' 강사 <em class="cnt">' + d.강사.length + '</em></h3></div>' + (d.강사.length ? '<div class="crm-scroll"><table class="crm-tbl"><thead><tr><th>이름</th><th>분야</th><th>계약</th><th>회당 강사료</th><th>원천세</th><th>실지급(회당)</th></tr></thead><tbody>' + d.강사.map((t) => { const fee = num(F(t, '회당강사료')); const rate = num(F(t, '원천세율')) || 3.3; const tax = Math.floor((fee * rate) / 100 / 10) * 10; const end = F(t, '계약종료'); const dd = dday(end); return '<tr><td><b>' + esc(F(t, '이름')) + '</b></td><td>' + esc(F(t, '분야')) + '</td><td>' + esc(String(F(t, '계약시작')).slice(0, 10)) + ' ~ ' + esc(String(end).slice(0, 10)) + (dd != null && dd <= 30 ? ' <span class="crm-pill ' + (dd < 0 ? 'bad' : 'warn') + '">' + ddTxt(dd) + '</span>' : '') + '</td><td>' + (fee ? won(fee) : '-') + '</td><td>' + (fee ? rate + '% · ' + won(tax) : '-') + '</td><td>' + (fee ? won(fee - tax) : '-') + '</td></tr>'; }).join('') + '</tbody></table></div><p class="tiny muted mt-s">원천세는 사업소득 3.3%(소득세 3% + 지방소득세 0.3%) 기준 계산입니다. 기타소득 등 다른 경우는 [세무사 확인].</p>' : WD.ui.empty('등록된 강사가 없습니다.', 'user')) + '</section>';
  }
  function grantHTML(d, u) {
    const gs = grantStats(d);
    return '<section class="card"><div class="card-head"><h3>' + I('chart') + ' 보조금 사업 <em class="cnt">' + gs.length + '</em></h3>' + (isTop(u) ? '<button class="btn sm" data-crm-grantai>' + I('sparkles') + ' AI에게 정산 점검 요청</button>' : '') + '</div>' + (gs.length ? '<div class="crm-scroll"><table class="crm-tbl"><thead><tr><th>사업명</th><th>기관</th><th>교부액</th><th>집행액</th><th>집행률</th><th>사업기간</th><th>정산 마감</th><th>증빙 누락</th></tr></thead><tbody>' + gs.map((x) => { const dc = dday(x.close); return '<tr><td><b>' + esc(x.name) + '</b>' + (x.state ? '<br><small class="muted">' + esc(x.state) + '</small>' : '') + '</td><td>' + esc(x.org) + '</td><td>' + won(x.total) + (x.self ? '<br><small class="muted">자부담 ' + won(x.self) + '</small>' : '') + '</td><td>' + won(x.used) + '</td><td>' + bar(x.rate) + '</td><td>' + esc(String(x.start).slice(0, 10)) + (x.end ? ' ~ ' + esc(String(x.end).slice(0, 10)) : '') + '</td><td>' + esc(String(x.close).slice(0, 10)) + (dc != null ? ' <span class="crm-pill ' + (dc < 0 ? 'bad' : dc <= 14 ? 'warn' : '') + '">' + ddTxt(dc) + '</span>' : '') + '</td><td>' + (x.miss ? '<span class="crm-pill bad">' + x.miss + '건</span>' : '0') + '</td></tr>'; }).join('') + '</tbody></table></div><p class="tiny muted mt-s">집행액은 회계장부의 사업·예산항목으로 자동 합산됩니다(우체통 수식). 정산 기준은 각 기관 지침을 따릅니다.</p>' : WD.ui.empty('보조금 사업이 없습니다. 운영DB 시트의 "보조금사업" 탭에 사업을 넣으면 여기 표시됩니다.', 'chart')) + '</section>';
  }
  function bindBody(body, el, u, d) {
    const re = () => V.crm(el, u);
    body.querySelector('[data-crm-newprog]')?.addEventListener('click', () => newProgram(u, d, re));
    body.querySelector('[data-crm-q]')?.addEventListener('change', (e) => { search = e.target.value.trim(); re(); });
    body.querySelector('[data-crm-unmask]')?.addEventListener('click', async () => { try { unmasked = await load(true, true); if (lastErr) throw new Error(lastErr); WD.auditTx && WD.auditTx('CRM_UNMASK', { type: 'crm', id: 'members', name: '수강생 연락처' }, '수강생 연락처 보기'); re(); } catch (e) { unmasked = null; toast(e.message, 'error'); } });
    body.querySelector('[data-crm-lapsed]')?.addEventListener('click', () => { const n = lapsed(d).length; S()?.sendCmd?.('작년 프로그램 참가자 중 올해 아직 신청하지 않은 ' + n + '명에게 보낼 재참여 안내 메일·문자 초안을 만들어줘 (운영DB 신청·회원 탭 기준, 발송은 승인 후)'); location.hash = '#/secretary'; });
    body.querySelector('[data-crm-grantai]')?.addEventListener('click', () => { S()?.sendCmd?.('보조금 사업별 집행률과 정산 마감, 증빙 누락을 점검하고 정산 준비 브리핑을 만들어줘'); location.hash = '#/secretary'; });
    body.querySelector('[data-crm-attp]')?.addEventListener('change', (e) => { attProg = e.target.value; attRound = 1; re(); });
    body.querySelector('[data-crm-attr]')?.addEventListener('change', (e) => { attRound = Number(e.target.value) || 1; re(); });
    body.querySelector('[data-crm-attsave]')?.addEventListener('click', async (ev) => {
      const date = body.querySelector('[data-crm-attd]')?.value || today();
      const marks = [...body.querySelectorAll('[data-crm-att]:checked')].map((r) => ({ 프로그램ID: attProg, 회차: attRound, 날짜: date, 회원ID: r.dataset.crmAtt, 출석: r.value }));
      if (!marks.length) return toast('출석을 하나 이상 표시하세요.', 'error');
      ev.target.disabled = true;
      try { await exec(u, [{ action: 'attendance.mark', params: { rows: marks } }], 'att'); toast(marks.length + '명 출석을 저장했습니다.'); re(); } catch (e) { toast(e.message, 'error'); ev.target.disabled = false; }
    });
  }
  function newProgram(u, d, done) {
    const tchs = d.강사.map((t) => '<option value="' + esc(id(t, '강사ID')) + '">' + esc(F(t, '이름')) + '</option>').join('');
    const grs = d.보조금사업.map((g) => '<option value="' + esc(id(g, '사업ID')) + '">' + esc(F(g, '사업명')) + '</option>').join('');
    WD.ui.modal({
      title: '프로그램 등록', okText: '등록하고 꾸러미 요청', size: 'lg',
      body: '<div class="grid2"><label class="fld"><span>이름 *</span><input data-p="이름" placeholder="예) 겨울방학 미술교실"></label><label class="fld"><span>분류</span><select data-p="분류"><option>정기</option><option>방학</option><option>특강</option><option>위탁</option></select></label><label class="fld"><span>시작일 *</span><input type="date" data-p="시작일"></label><label class="fld"><span>종료일</span><input type="date" data-p="종료일"></label><label class="fld"><span>회차</span><input type="number" min="1" data-p="회차" value="4"></label><label class="fld"><span>정원</span><input type="number" min="0" data-p="정원" value="15"></label><label class="fld"><span>참가비(원)</span><input type="number" min="0" data-p="참가비" value="0"></label><label class="fld"><span>장소</span><input data-p="장소"></label><label class="fld"><span>강사</span><select data-p="강사ID"><option value="">미정</option>' + tchs + '</select></label><label class="fld"><span>보조금 사업</span><select data-p="보조금사업ID"><option value="">없음</option>' + grs + '</select></label></div><label class="fld"><span>상태</span><select data-p="상태"><option>기획</option><option selected>모집중</option><option>운영중</option></select></label><label class="fld"><span>AI에게 전할 말 (대상·목표·특이사항)</span><textarea data-p="메모" rows="3"></textarea></label><p class="tiny muted">등록하면 운영DB에 프로그램이 생기고, AI가 안내문·SNS 홍보·강사 계약서 초안·출석부·결과보고서 틀·예산 정산표를 만들어 AI 비서 작업 보드에 브리핑으로 올립니다. 발송·게시는 승인 후.</p>',
      onOk: async (w) => {
        const v = (k) => (w.querySelector('[data-p="' + k + '"]')?.value || '').trim();
        if (!v('이름') || !v('시작일')) throw new Error('이름과 시작일을 입력하세요.');
        const row = { 이름: v('이름'), 분류: v('분류'), 시작일: v('시작일'), 종료일: v('종료일'), 회차: num(v('회차')) || 1, 정원: num(v('정원')), 참가비: num(v('참가비')), 장소: v('장소'), 강사ID: v('강사ID'), 보조금사업ID: v('보조금사업ID'), 상태: v('상태'), 담당: u.name };
        await exec(u, [{ action: 'program.create', params: { row, note: v('메모'), bundle: true } }], 'prog');
        WD.auditTx && WD.auditTx('CRM_PROGRAM', { type: 'crm', id: row.이름, name: row.이름 }, '프로그램 등록 · ' + row.이름);
        toast('프로그램을 등록했습니다. AI가 꾸러미를 만들면 AI 비서에 브리핑이 도착해요.'); done();
      },
    });
  }
  async function formLink() {
    try {
      const r = await relay('forms_info', {});
      const url = r.formUrl || r.url || r.publishedUrl || r.responderUrl;
      if (!url) throw new Error('신청서 주소를 받지 못했습니다.');
      WD.ui.modal({ title: '프로그램 신청서 링크', okText: '복사', body: '<p class="muted">이 주소를 학부모·수강생에게 안내하면 신청이 운영DB와 상담기록에 자동으로 들어옵니다. <b>공유·게시는 직접 해 주세요.</b></p><input class="mt-s" readonly value="' + esc(url) + '" style="width:100%">' + (r.editUrl ? '<p class="tiny mt-s"><a href="' + esc(r.editUrl) + '" target="_blank" rel="noopener">구글 폼 편집 열기</a></p>' : ''), onOk: async () => { try { await navigator.clipboard.writeText(url); toast('신청서 링크를 복사했습니다.'); } catch (e) { toast('복사하지 못했습니다. 주소를 길게 눌러 복사하세요.', 'error'); } } });
    } catch (e) { toast(e.message, 'error'); }
  }

  /* ---------- AI 비서 추가 탭 ---------- */
  const RULE_DEFAULT = [
    { id: 'R1', action: 'ledger.commit', desc: '5만원 이하 매달 반복 결제는 장부 확정 자동', cond: { maxAmount: 50000, recurringOnly: true } },
    { id: 'R2', action: 'consult.reply', desc: 'FAQ에 있는 문의는 1명에게 답장 자동 발송', cond: { faqOnly: true, maxRecipients: 1 } },
    { id: 'R3', action: 'calendar.create', desc: '내부 일정(외부 참석자 없음)은 자동 등록', cond: { internalOnly: true } },
    { id: 'R4', action: 'ledger.commit', desc: '3만원 이하 재료비·운영비는 장부 확정 자동', cond: { maxAmount: 30000, accountIn: ['재료비', '운영비'] } },
  ];
  const ACTN = { 'ledger.commit': '장부 확정', 'ledger.add': '장부 기입', 'consult.reply': '상담 답장', 'mail.send': '메일 발송', 'calendar.create': '일정 등록', 'sns.schedule': 'SNS 예약', 'msg.send': '문자·알림톡' };
  const truthy = (v) => v === true || /^(true|y|yes|1|사용|on)$/i.test(String(v ?? '').trim());
  function normRules(r) {
    const arr = rowsOf(r?.rules || r?.items || r?.data || r);
    return arr.map((x) => { let cond = F(x, 'cond', '조건', 'condition'); if (typeof cond === 'string') { try { cond = JSON.parse(cond); } catch (e) { /* 문자열 그대로 */ } } return { id: String(F(x, 'id', '규칙ID')), on: truthy(F(x, 'enabled', 'on', '사용')), action: String(F(x, 'action')), cond, desc: String(F(x, 'desc', '설명', 'description')), by: F(x, 'by', '수정자'), at: F(x, 'at', '수정시각', 'updatedAt') }; }).filter((x) => x.id);
  }
  const condTxt = (c) => { if (!c || typeof c !== 'object') return esc(c || ''); const p = []; if (c.maxAmount) p.push(won(c.maxAmount) + ' 이하'); if (c.recurringOnly) p.push('매달 반복 결제만'); if (c.accountIn) p.push('계정: ' + [].concat(c.accountIn).join('·')); if (c.faqOnly) p.push('FAQ 일치'); if (c.maxRecipients) p.push('받는 사람 ' + c.maxRecipients + '명 이하'); if (c.internalOnly) p.push('내부 일정만'); if (c.toDomainIn) p.push('도메인: ' + [].concat(c.toDomainIn).join(',')); return esc(p.join(' · ') || JSON.stringify(c)); };
  const extra = { rules: null, stats: null, notify: null, insights: null, err: {} };
  async function loadExtra(kind) {
    try {
      if (kind === 'auto') {
        const [r, s] = await Promise.all([relay('rules_get', {}).catch((e) => ({ _e: e.message })), relay('rules_stats', {}).catch((e) => ({ _e: e.message }))]);
        extra.err.rules = r._e || ''; extra.rules = r._e ? null : normRules(r);
        extra.err.stats = s._e || ''; extra.stats = s._e ? null : s;
        try { extra.notify = await relay('notify_settings_get', {}); extra.err.notify = ''; } catch (e) { extra.notify = null; extra.err.notify = e.message; }
      } else {
        const r = await relay('insight_list', { limit: 50 });
        extra.insights = rowsOf(r.items || r.insights || r.rows || r); extra.err.ins = '';
      }
    } catch (e) { extra.err[kind === 'auto' ? 'rules' : 'ins'] = e.message; }
  }
  const unsupported = (m) => (/지원하지 않습니다/.test(m || '') ? '우체통이 아직 이 기능을 지원하지 않습니다. 서버 업데이트 후 다시 열어 주세요.' : m);
  function autoHTML(u) {
    const ceo = isCeo(u);
    const rules = extra.rules || (extra.err.rules ? null : []);
    const list = rules && rules.length ? rules : RULE_DEFAULT.map((r) => ({ ...r, on: false, cond: r.cond, _default: true }));
    const st = extra.stats || {};
    const byAct = rowsOf(st.stats || st.byAction || st.actions || st.rows || []);
    const sugg = rowsOf(st.suggestions || st.candidates || []).concat(rowsOf(st.stats || []).filter((x) => x && x.candidate === true));
    const nt = (extra.notify && extra.notify.settings) || extra.notify || {};
    const digestTo = Array.isArray(nt.DIGEST_TO || nt.digestTo) ? (nt.DIGEST_TO || nt.digestTo).join(', ') : String(nt.DIGEST_TO || nt.digestTo || '');
    return '<div class="alert alert-info">' + I('info') + '<span>승인 데이터가 쌓인 일부터 하나씩 자동으로 넘깁니다. 100만원 이상·외부 대량 발송·이체·계약은 규칙과 상관없이 항상 사람이 합니다. ' + (ceo ? '' : '<b>규칙 수정은 대표만 할 수 있어요.</b>') + '</span></div>' +
      '<section class="card mt"><div class="card-head"><h3>' + I('lock') + ' 자동 승인 규칙</h3></div>' + (extra.err.rules ? '<p class="muted">' + esc(unsupported(extra.err.rules)) + '</p>' : '') +
      list.map((r) => '<div class="rule-card"><div class="row gap-s wrap" style="justify-content:space-between"><div><b>' + esc(r.id) + ' · ' + esc(ACTN[r.action] || r.action) + '</b> <span class="crm-pill ' + (r.on ? 'on' : '') + '">' + (r.on ? '사용 중' : '꺼짐') + '</span><br><span>' + esc(r.desc) + '</span><br><small class="muted">조건: ' + condTxt(r.cond) + (r.by ? ' · ' + esc(r.by) + ' ' + esc(String(r.at).slice(0, 10)) : '') + '</small></div>' + (ceo && !r._default ? '<button class="btn sm ' + (r.on ? 'ghost' : 'primary') + '" data-rule-toggle="' + esc(r.id) + '">' + (r.on ? '끄기' : '켜기') + '</button>' : '') + '</div></div>').join('') +
      '</section>' +
      '<section class="card mt"><div class="card-head"><h3>' + I('chart') + ' 승인 기록으로 본 자동화 후보</h3></div>' + (extra.err.stats ? '<p class="muted">' + esc(unsupported(extra.err.stats)) + '</p>' : '') +
      (sugg.length ? sugg.map((x) => { const a = F(x, 'action'); const n = num(F(x, 'count', 'total', 'n')); const rej = num(F(x, 'rejected', 'reject')); const ed = F(x, 'editRate', 'editPct', '수정비율', 'editRatio'); return '<div class="rule-card"><b>' + esc(ACTN[a] || a) + '</b> — 최근 ' + n + '건 ' + (rej ? '반려 ' + rej + '건' : '모두 승인') + (ed !== '' ? ' · 수정 ' + esc(String(ed).replace(/%?$/, '%')) : '') + '<br><span class="muted">→ 자동으로 넘길까요?</span>' + (ceo ? ' <button class="btn sm" data-rule-suggest="' + esc(a) + '">규칙 만들기</button>' : '') + '</div>'; }).join('') : '<p class="muted">아직 후보가 없습니다. 같은 종류 승인이 20건 넘게 쌓이고 반려가 없으면 여기에 제안이 나타납니다.</p>') +
      (byAct.length ? '<div class="crm-scroll mt-s"><table class="crm-tbl"><thead><tr><th>실행 종류</th><th>승인</th><th>반려</th><th>사람 수정</th><th>자동</th></tr></thead><tbody>' + byAct.map((x) => '<tr><td>' + esc(ACTN[F(x, 'action')] || F(x, 'action')) + '</td><td>' + esc(F(x, 'approved', 'approve', 'done')) + '</td><td>' + esc(F(x, 'rejected', 'reject')) + '</td><td>' + esc(F(x, 'edited', 'editRate', 'editRatio')) + '</td><td>' + esc(F(x, 'auto', 'autoApproved')) + '</td></tr>').join('') + '</tbody></table></div>' : '') + '</section>' +
      '<section class="card mt"><div class="card-head"><h3>' + I('bell') + ' 알림 설정</h3></div>' + (extra.err.notify ? '<p class="muted">' + esc(unsupported(extra.err.notify)) + '</p>' : '') +
      '<label class="fld"><span>아침 요약 메일 받는 사람 (쉼표로 구분)</span><input data-nt="to" value="' + esc(digestTo || 'yunt59894@gmail.com, happydrawing2@naver.com') + '" ' + (isTop(u) ? '' : 'disabled') + '></label>' +
      '<div class="grid2"><label class="fld"><span>요약 시각</span><input type="time" data-nt="time" value="' + esc(nt.DIGEST_TIME || nt.digestTime || (nt.digestHour != null ? String(nt.digestHour).padStart(2, '0') + ':00' : '08:00')) + '" ' + (isTop(u) ? '' : 'disabled') + '></label><label class="fld"><span>승인 요청 즉시 알림</span><select data-nt="instant" ' + (isTop(u) ? '' : 'disabled') + '><option value="on" ' + (truthy(nt.INSTANT ?? nt.instant ?? true) ? 'selected' : '') + '>켜기 (30분에 1통으로 묶음)</option><option value="off" ' + (!truthy(nt.INSTANT ?? nt.instant ?? true) ? 'selected' : '') + '>끄기</option></select></label></div>' +
      '<p class="tiny muted">휴대폰 알림: 요약·승인 요청 메일 안의 <b>승인함</b> 링크를 열면 휴대폰에서 바로 승인·반려할 수 있어요. 텔레그램으로도 받으려면 텔레그램에서 @BotFather로 봇을 만든 뒤 토큰과 채팅 ID를 Apps Script 속성 TG_TOKEN·TG_CHAT에 넣어 주세요(' + (nt.TG_TOKEN || nt.telegram ? '연결됨' : '미연결') + ').</p>' +
      (isTop(u) ? '<button class="btn sm primary mt-s" data-nt-save>' + I('check') + ' 알림 설정 저장</button>' : '') + '</section>';
  }
  function insightHTML(u) {
    const it = extra.insights || [];
    return '<div class="alert alert-info">' + I('sparkles') + '<span>AI가 스스로 찾아 공부한 절세·지원사업·운영·마케팅·성장 아이디어가 여기에 쌓입니다. 👍/👎와 메모를 남기면 AI가 다음에 무엇을 더 찾아볼지 배웁니다.</span></div>' + (extra.err.ins ? '<p class="muted mt-s">' + esc(unsupported(extra.err.ins)) + '</p>' : '') +
      (it.length ? it.map((x) => { const iid = String(F(x, 'ID', 'id')); const re = String(F(x, '대표반응', 'reaction', 'vote')); return '<div class="ins-card"><small class="muted">' + esc(F(x, '분류', 'category')) + ' · ' + esc(String(F(x, '날짜', 'date')).slice(0, 10)) + ' · 확신도 ' + esc(F(x, '확신도', 'confidence') || '-') + ' · ' + esc(F(x, '상태', 'state') || '새로움') + '</small><h4>' + esc(F(x, '제목', 'title')) + '</h4><p>' + esc(F(x, '요약', 'summary')) + '</p>' + (F(x, '우리두리 적용안', '적용안', 'apply') ? '<p><b>우리두리 적용안</b> ' + esc(F(x, '우리두리 적용안', '적용안', 'apply')) + '</p>' : '') + (F(x, '근거·출처', '출처', 'sources') ? '<p class="tiny muted">근거: ' + esc(F(x, '근거·출처', '출처', 'sources')) + '</p>' : '') + '<div class="row gap-s wrap"><button class="btn sm ' + (/up|👍/.test(re) ? 'primary' : 'ghost') + '" data-ins-vote="up" data-ins-id="' + esc(iid) + '">👍 좋아요</button><button class="btn sm ' + (/down|👎/.test(re) ? 'primary' : 'ghost') + '" data-ins-vote="down" data-ins-id="' + esc(iid) + '">👎 별로예요</button><button class="btn sm ghost" data-ins-vote="memo" data-ins-id="' + esc(iid) + '">메모</button>' + (isTop(u) ? '<button class="btn sm ghost" data-ins-ask="' + esc(F(x, '제목', 'title')) + '">' + I('sparkles') + ' 이걸로 실행 계획 세워줘</button>' : '') + '</div></div>'; }).join('') : WD.ui.empty('아직 인사이트가 없습니다. 학습 시스템이 자료를 찾아 공부하면 여기에 쌓입니다.', 'sparkles'));
  }
  const loaded = {};
  WD.secExtra = {
    html(kind, u) {
      css();
      if (!loaded[kind]) return '<p class="muted pad" data-secx-wait="' + kind + '">불러오는 중…</p>';
      return kind === 'auto' ? autoHTML(u) : insightHTML(u);
    },
    async bind(kind, body, u, ctx) {
      if (kind === 'accounting') return receiptCard(body, u);
      if (kind !== 'auto' && kind !== 'insight') return;
      if (body.querySelector('[data-secx-wait]')) { await loadExtra(kind); loaded[kind] = true; if (!body.isConnected) return; body.innerHTML = kind === 'auto' ? autoHTML(u) : insightHTML(u); }
      const again = async () => { await loadExtra(kind); if (body.isConnected) { body.innerHTML = kind === 'auto' ? autoHTML(u) : insightHTML(u); WD.secExtra.bind(kind, body, u, ctx); } };
      body.querySelectorAll('[data-rule-toggle]').forEach((b) => b.addEventListener('click', async () => {
        const rid = b.dataset.ruleToggle; const rules = (extra.rules || []).map((r) => (r.id === rid ? { ...r, on: !r.on } : r));
        const r1 = rules.find((r) => r.id === rid);
        if (!(await WD.ui.confirm(r1.on ? '이 규칙을 켤까요?' : '이 규칙을 끌까요?', r1.desc + '\n조건: ' + (typeof r1.cond === 'object' ? JSON.stringify(r1.cond) : r1.cond), { okText: r1.on ? '켜기' : '끄기' }))) return;
        try { await relay('rules_set', { rules: rules.map((r) => ({ id: r.id, 규칙ID: r.id, enabled: r.on, 사용: r.on, action: r.action, cond: r.cond, 조건: r.cond, desc: r.desc, 설명: r.desc })) }); WD.auditTx && WD.auditTx('SEC_RULE', { type: 'secretary', id: rid, name: r1.desc }, '자동 승인 규칙 ' + (r1.on ? '켜기' : '끄기') + ' · ' + rid); toast('규칙을 ' + (r1.on ? '켰습니다.' : '껐습니다.')); again(); } catch (e) { toast(e.message, 'error'); }
      }));
      body.querySelectorAll('[data-rule-suggest]').forEach((b) => b.addEventListener('click', () => { ctx?.sendCmd?.('승인 기록을 보고 "' + (ACTN[b.dataset.ruleSuggest] || b.dataset.ruleSuggest) + '" 자동 승인 규칙 초안(조건·위험·되돌리는 법)을 브리핑으로 만들어줘'); }));
      body.querySelector('[data-nt-save]')?.addEventListener('click', async () => {
        const to = body.querySelector('[data-nt="to"]').value.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
        if (to.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) return toast('메일 주소 형식을 확인하세요.', 'error');
        try { await relay('notify_settings_set', { settings: { digestTo: to.join(','), digestHour: Number(String(body.querySelector('[data-nt="time"]').value || '08:00').slice(0, 2)) || 8, instant: body.querySelector('[data-nt="instant"]').value === 'on' } }); WD.auditTx && WD.auditTx('SEC_NOTIFY', { type: 'secretary', id: 'notify', name: '알림 설정' }, '알림 설정 변경 · 받는 사람 ' + to.length + '명'); toast('알림 설정을 저장했습니다.'); again(); } catch (e) { toast(e.message, 'error'); }
      });
      body.querySelectorAll('[data-ins-vote]').forEach((b) => b.addEventListener('click', async () => {
        const v = b.dataset.insVote; let comment = '';
        if (v === 'memo') { comment = await WD.ui.prompt('인사이트 메모', 'AI에게 남길 생각 (예: 이건 내년 상반기에 해보자)', { textarea: true }); if (comment == null) return; }
        try { await relay('insight_feedback', { id: b.dataset.insId, vote: v === 'memo' ? '' : v, comment, by: who(u) }); toast('반응을 남겼습니다. AI가 다음 학습에 반영해요.'); again(); } catch (e) { toast(e.message, 'error'); }
      }));
      body.querySelectorAll('[data-ins-ask]').forEach((b) => b.addEventListener('click', () => ctx?.sendCmd?.('인사이트 "' + b.dataset.insAsk + '"를 우리두리에 적용하는 실행 계획을 브리핑으로 만들어줘')));
    },
    receiptFab(el) {
      if (el.querySelector('.rc-fab')) return;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn primary rc-fab'; b.innerHTML = I('camera') + ' 영수증 찍기';
      b.addEventListener('click', () => pickReceipt());
      el.querySelector('.page')?.appendChild(b);
    },
    pickReceipt: () => pickReceipt(),
  };
  function receiptCard(body, u) {
    if (!isTop(u) || body.querySelector('[data-rc-card]')) return;
    const c = document.createElement('section'); c.className = 'card mb-s'; c.setAttribute('data-rc-card', '');
    c.innerHTML = '<div class="row gap-s wrap" style="justify-content:space-between;align-items:center"><div><b>' + I('camera') + ' 영수증 찍기</b><br><small class="muted">휴대폰으로 찍어 올리면 이번 달 받은자료 폴더에 들어가고, 다음 마감 때 장부 검토대기에 들어가요.</small></div><button type="button" class="btn sm primary" data-rc-go>' + I('camera') + ' 찍기·올리기</button></div>';
    c.querySelector('[data-rc-go]').addEventListener('click', () => pickReceipt());
    body.prepend(c);
  }
  function shrink(file) {
    return new Promise((res, rej) => {
      const img = new Image(); const url = URL.createObjectURL(file);
      img.onload = () => { const k = Math.min(1, 1600 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k); cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.8).split(',')[1]); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('이미지를 읽지 못했습니다.')); };
      img.src = url;
    });
  }
  function pickReceipt() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.setAttribute('capture', 'environment'); inp.multiple = true;
    inp.addEventListener('change', async () => {
      const files = [...(inp.files || [])].slice(0, 10); if (!files.length) return;
      const month = today().slice(0, 7); let ok = 0;
      toast(files.length + '장 올리는 중…');
      for (const f of files) {
        try { const b64 = await shrink(f); const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().replace(/[-:T]/g, '').slice(0, 14); await relay('acct_upload', { month, name: '영수증_' + stamp + '_' + (ok + 1) + '.jpg', mime: 'image/jpeg', base64: b64 }); ok++; }
        catch (e) { toast(unsupported(e.message), 'error'); break; }
      }
      if (ok) { toast('올렸어요 (' + ok + '장). 다음 마감 때 장부에 들어가요.'); WD.auditTx && WD.auditTx('ACCT_UPLOAD', { type: 'acct', id: month, name: '영수증 사진' }, '영수증 사진 올림 · ' + ok + '장'); }
    });
    inp.click();
  }
})();
