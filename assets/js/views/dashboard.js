/* =========================================================================
 * 대시보드 — 대표: 경영(매출·지출·순수익) + 전 직원 근태/계약/서류 현황 + 런처
 *            직원: 내 업무(수신함·문서 상태·서류·근태)
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = WD.esc;

  WD.financeByMonth = () => {
    const by = {};
    WD.db.finance.forEach((f) => { const m = (by[f.month] = by[f.month] || { 매출: 0, 지출: 0 }); m[f.type] += Number(f.amount) || 0; });
    return Object.keys(by).sort().map((k) => ({ month: k, rev: by[k].매출, exp: by[k].지출, net: by[k].매출 - by[k].지출 }));
  };
  const short = (n) => { const a = Math.abs(n); return (n < 0 ? '-' : '') + (a >= 1e8 ? (a / 1e8).toFixed(2) + '억' : a >= 1e4 ? Math.round(a / 1e4).toLocaleString('ko-KR') + '만' : a.toLocaleString('ko-KR')); };
  WD.shortWon = short;

  /* ---------- 원클릭 런처 아이콘: 인스타그램·네이버 블로그는 실제 브랜드 로고, 그 외 사이트는 사이트 파비콘 ---------- */
  const BRAND_ICONS = {
    instagram: `<svg viewBox="0 0 64 64" aria-label="Instagram"><defs><radialGradient id="igG" cx="0.3" cy="1.07" r="1.25"><stop offset="0" stop-color="#fdf497"/><stop offset="0.05" stop-color="#fdf497"/><stop offset="0.45" stop-color="#fd5949"/><stop offset="0.6" stop-color="#d6249f"/><stop offset="0.9" stop-color="#285AEB"/></radialGradient></defs><rect width="64" height="64" rx="15" fill="url(#igG)"/><rect x="14" y="14" width="36" height="36" rx="11" fill="none" stroke="#fff" stroke-width="4.2"/><circle cx="32" cy="32" r="8.6" fill="none" stroke="#fff" stroke-width="4.2"/><circle cx="42.6" cy="21.4" r="2.7" fill="#fff"/></svg>`,
    naverBlog: `<svg viewBox="0 0 64 64" aria-label="NAVER blog"><rect width="64" height="64" rx="15" fill="#03C75A"/><path d="M14 18h36a5 5 0 0 1 5 5v15a5 5 0 0 1-5 5H37l-5 6-5-6H14a5 5 0 0 1-5-5V23a5 5 0 0 1 5-5z" fill="#fff"/><text x="32" y="36.2" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="13.5" fill="#03C75A" letter-spacing="-.6">blog</text></svg>`,
    naver: `<svg viewBox="0 0 64 64" aria-label="NAVER"><rect width="64" height="64" rx="15" fill="#03C75A"/><path d="M20 18h9.2l6.2 11.3V18H44v28h-9.2l-6.2-11.3V46H20z" fill="#fff"/></svg>`,
    youtube: `<svg viewBox="0 0 64 64" aria-label="YouTube"><rect width="64" height="64" rx="15" fill="#fff"/><rect x="8" y="16" width="48" height="32" rx="9" fill="#FF0000"/><path d="M27 24.5v15l13-7.5z" fill="#fff"/></svg>`,
  };
  const brandOf = (url) => {
    let h = ''; try { h = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return null; }
    if (/(^|\.)instagram\.com$/.test(h)) return 'instagram';
    if (/^(m\.)?blog\.naver\.com$/.test(h)) return 'naverBlog';
    if (/(^|\.)naver\.com$/.test(h)) return 'naver';
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'youtube';
    return null;
  };
  WD.launcherIcon = (l) => {
    if (l.icon || String(l.url || '').startsWith('#')) {
      const ic = l.icon || (String(l.url).includes('ai-settings') ? 'sparkles' : String(l.url).includes('register') ? 'plus' : 'folder');
      return `<span class="launch-ico sys" style="background:${esc(l.color || '#2f7d62')};color:#fff">${I(ic)}</span>`;
    }
    const b = brandOf(l.url);
    if (b) return `<span class="launch-ico brand">${BRAND_ICONS[b]}</span>`;
    let host = ''; try { host = new URL(l.url).hostname; } catch (e) { /* noop */ }
    const letter = esc((l.name || '?').slice(0, 1));
    return host ? `<span class="launch-ico fav" style="background:${esc(l.color || '#2f7d62')}"><img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64" alt="" loading="lazy" onerror="this.remove()"><i>${letter}</i></span>` : `<span class="launch-ico" style="background:${esc(l.color || '#2f7d62')}">${letter}</span>`;
  };
  WD.launcherGrid = (items) => !items.length ? `<p class="muted">등록된 바로가기가 없습니다. <a href="#/launcher">원클릭 런처</a>에서 블로그·인스타그램·거래처·업무 포털을 추가하세요.</p>` : `<div class="launcher-grid">${items.map((l) => {
    const url = String(l.url || '');
    if (url.startsWith('#action:')) {
      return `<button type="button" class="launch" data-launch-action="${esc(url.slice(8))}" title="${esc(l.name)}">${WD.launcherIcon(l)}<b>${esc(l.name)}</b><small>${esc(l.category || '')}</small></button>`;
    }
    const isInternal = url.startsWith('#');
    return `<a class="launch" href="${esc(url)}" ${isInternal ? '' : 'target="_blank" rel="noopener noreferrer"'} title="${esc(url)}">${WD.launcherIcon(l)}<b>${esc(l.name)}</b><small>${esc(l.category || '')}</small></a>`;
  }).join('')}</div>`;
  WD.bindLauncher = (el, u) => {
    el.querySelectorAll('[data-launch-action]').forEach((b) => b.addEventListener('click', () => {
      const act = b.dataset.launchAction;
      if (act === 'register') WD.registerFlow?.(u || WD.auth.current());
      else if (act === 'ai-settings') WD.gemini?.openSettingsModal?.();
    }));
  };

  async function drawChart(canvas, rows) {
    try { await WD.ui.loadScript(WD.ui.LIBS.chart); } catch (e) { canvas.replaceWith(Object.assign(document.createElement('p'), { className: 'muted', textContent: '차트 라이브러리를 불러오지 못했습니다.' })); return; }
    const ch = new window.Chart(canvas, {
      data: { labels: rows.map((r) => `${+r.month.slice(5)}월`), datasets: [
        { type: 'bar', label: '매출', data: rows.map((r) => r.rev), backgroundColor: '#2f7d62', borderRadius: 6, order: 2 },
        { type: 'bar', label: '지출', data: rows.map((r) => r.exp), backgroundColor: '#e3b45f', borderRadius: 6, order: 2 },
        { type: 'line', label: '순수익', data: rows.map((r) => r.net), borderColor: '#1d3b5c', backgroundColor: '#1d3b5c', tension: 0.35, pointRadius: 4, order: 1 },
      ] },
      options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { font: { family: 'Pretendard' } } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${WD.won(c.raw)}` } } },
        scales: { y: { ticks: { callback: (v) => short(v) }, grid: { color: '#eee9df' } }, x: { grid: { display: false } } } },
    });
    WD.app.onCleanup(() => ch.destroy());
  }

  /* ---------------- 공지사항 (대표·관리자 작성·수정 / 전 직원 열람) ---------------- */
  const noticeList = () => (WD.db.notices || []).slice().sort((a, b) => (b.pinned - a.pinned) || ((b.updatedAt || b.createdAt) > (a.updatedAt || a.createdAt) ? 1 : -1));
  const isNew = (n) => Date.now() - new Date(n.updatedAt || n.createdAt) < 3 * 864e5;
  const isUnread = (n, uid) => !(n.readBy || []).includes(uid);
  /** 안 읽은 공지 수 (메뉴 배지) */
  WD.noticeUnread = (u) => (WD.db?.notices || []).filter((n) => n.authorId !== u.id && isUnread(n, u.id)).length;

  WD.noticeBoardHTML = (u, { manage = false, limit = 0, full = false } = {}) => {
    const list = noticeList(); const shown = limit ? list.slice(0, limit) : list;
    return `<section class="card notice-card ${manage ? 'manage' : 'compact'} ${full ? 'full' : ''}">
      <div class="card-head"><h3>${I('megaphone')} 공지사항 <em class="cnt">${list.length}</em></h3>
        ${manage ? `<button class="btn sm primary" data-notice-new>${I('plus')} 공지 작성</button>` : (list.length > shown.length ? `<button class="btn sm ghost" data-notice-all>전체 보기</button>` : '')}</div>
      ${shown.length ? `<ul class="notice-list">${shown.map((n) => `<li class="${n.pinned ? 'pinned' : ''}">
        <button class="notice-row" data-notice-open="${n.id}">${n.pinned ? '<span class="pin">📌 고정</span>' : ''}<b>${esc(n.title)}</b>${isNew(n) ? '<span class="new">NEW</span>' : ''}${n.authorId !== u.id && isUnread(n, u.id) ? '<span class="unread-dot">안 읽음</span>' : ''}
          ${full && n.body ? `<span class="notice-preview">${esc(n.body.slice(0, 120))}${n.body.length > 120 ? '…' : ''}</span>` : ''}<small>${esc(WD.userName(n.authorId))} · ${WD.fmtDT(n.updatedAt || n.createdAt)}${n.updatedAt && n.updatedAt !== n.createdAt ? ' (수정됨)' : ''}</small></button>
        ${manage ? `<span class="notice-act"><button class="btn sm ghost" data-notice-edit="${n.id}">수정</button><button class="btn sm ghost icon-only" data-notice-del="${n.id}" title="삭제">${I('trash')}</button></span>` : ''}
      </li>`).join('')}</ul>` : `<p class="muted">${manage ? '아직 공지가 없습니다. [공지 작성]으로 직원들에게 알릴 내용을 올려 보세요.' : '등록된 공지가 없습니다.'}</p>`}
    </section>`;
  };

  function noticeForm(n = null) {
    WD.ui.modal({ title: n ? '공지 수정' : '공지 작성', okText: n ? '수정 저장' : '공지 올리기', size: 'md',
      body: `<label class="fld"><span>제목</span><input data-k="title" value="${esc(n?.title || '')}" placeholder="예) 12월 동절기 운영 시간 안내"></label>
        <label class="fld"><span>내용</span><textarea data-k="body" rows="9" placeholder="직원들에게 알릴 내용을 적어 주세요.">${esc(n?.body || '')}</textarea></label>
        <label class="chk"><input type="checkbox" data-k="pinned" ${n?.pinned ? 'checked' : ''}> 📌 맨 위에 고정</label>
        ${n ? '' : '<label class="chk"><input type="checkbox" data-k="notify" checked> 전 직원 알림함에 알림 보내기</label>'}`,
      onOk: (w) => {
        WD.blockPreview();
        const title = w.querySelector('[data-k=title]').value.trim(); const body = w.querySelector('[data-k=body]').value.trim();
        if (!title) throw new Error('제목을 입력하세요.');
        const pinned = w.querySelector('[data-k=pinned]').checked; const notify = w.querySelector('[data-k=notify]')?.checked;
        const u = WD.auth.current();
        if (!WD.isTop(u)) throw new Error('공지는 대표·관리자만 작성할 수 있습니다.');
        WD.tx((db) => {
          db.notices = db.notices || [];
          if (n) { const t = db.notices.find((x) => x.id === n.id); Object.assign(t, { title, body, pinned, updatedAt: WD.now(), editorId: u.id }); WD.audit('TEMPLATE_SAVE', { type: 'notice', id: t.id, name: title }, '공지 수정'); }
          else {
            const t = { id: WD.uid('ntc'), title, body, pinned, authorId: u.id, createdAt: WD.now(), updatedAt: WD.now() };
            db.notices.push(t); WD.audit('TEMPLATE_SAVE', { type: 'notice', id: t.id, name: title }, '공지 작성');
            if (notify) db.users.filter((x) => x.status === 'ACTIVE' && x.id !== u.id).forEach((x) => WD.notify(x.id, { title: `📢 공지: ${title}`, body: body.slice(0, 80), link: '#/notices?open=' + t.id, type: 'INFO' }));
          }
        });
        WD.ui.toast(n ? '공지를 수정했습니다.' : '공지를 올렸습니다.'); WD.app.refresh();
      } });
  }

  function openNotice(n, manage) {
    const me = WD.auth.currentRaw();
    if (me && !me.preview && !(n.readBy || []).includes(me.id)) { WD.tx((db) => { const t = (db.notices || []).find((x) => x.id === n.id); if (t) t.readBy = [...(t.readBy || []), me.id]; }); WD.app.refreshBadges?.(); }
    const m = WD.ui.modal({ title: n.title, size: 'md', hideOk: !manage, okText: '수정', cancelText: '닫기',
      body: `<div class="notice-view"><div class="muted tiny">${n.pinned ? '📌 고정 · ' : ''}${esc(WD.userName(n.authorId))} · ${WD.fmtDT(n.createdAt)}${n.updatedAt !== n.createdAt ? ` · 수정 ${WD.fmtDT(n.updatedAt)}` : ''}</div><div class="notice-body">${esc(n.body || '').replace(/\n/g, '<br>') || '<span class="muted">(내용 없음)</span>'}</div></div>`,
      onOk: () => { setTimeout(() => noticeForm(n), 0); } });
    return m;
  }

  WD.bindNotices = (el, u) => {
    const manage = WD.isTop(u);
    const N = (id) => (WD.db.notices || []).find((x) => x.id === id);
    el.querySelector('[data-notice-new]')?.addEventListener('click', () => noticeForm());
    el.querySelectorAll('[data-notice-open]').forEach((b) => b.addEventListener('click', () => openNotice(N(b.dataset.noticeOpen), manage)));
    el.querySelectorAll('[data-notice-edit]').forEach((b) => b.addEventListener('click', () => noticeForm(N(b.dataset.noticeEdit))));
    el.querySelectorAll('[data-notice-del]').forEach((b) => b.addEventListener('click', async () => {
      const n = N(b.dataset.noticeDel);
      if (!(await WD.ui.confirm('공지 삭제', `'${n.title}' 공지를 삭제할까요?`, { danger: true }))) return;
      WD.tx((db) => { db.notices = db.notices.filter((x) => x.id !== n.id); WD.audit('TEMPLATE_DELETE', { type: 'notice', id: n.id, name: n.title }, '공지 삭제'); });
      WD.app.refresh();
    }));
    el.querySelector('[data-notice-all]')?.addEventListener('click', () => WD.ui.modal({ title: '공지사항 전체', size: 'md', hideOk: true, cancelText: '닫기', body: `<ul class="notice-list">${noticeList().map((n) => `<li><button class="notice-row" data-nall="${n.id}">${n.pinned ? '<span class="pin">📌</span>' : ''}<b>${esc(n.title)}</b><small>${WD.fmtDT(n.updatedAt || n.createdAt)}</small></button></li>`).join('')}</ul>` }).el.querySelectorAll('[data-nall]').forEach((b) => b.addEventListener('click', () => openNotice(N(b.dataset.nall), manage))));
  };
  WD.openNoticeById = (id, u) => { const n = (WD.db.notices || []).find((x) => x.id === id); if (n) openNotice(n, WD.isTop(u)); };

  /** 공지사항 페이지 — 대표·관리자: 작성·수정·삭제 / 실장·직원: 열람만 */
  V.notices = (el, p, q, u) => {
    const manage = WD.isTop(u);
    el.innerHTML = `<div class="page narrow-notice"><div class="page-head simple"><div><h1>공지사항</h1><p class="muted">${manage ? '직원들에게 알릴 내용을 작성·수정합니다. 모든 직원이 이 메뉴에서 볼 수 있어요.' : '우리두리 공지사항입니다. 제목을 누르면 내용을 볼 수 있어요.'}</p></div></div>${WD.noticeBoardHTML(u, { manage, full: true })}</div>`;
    WD.bindNotices(el, manage ? u : { ...u, role: 'staff' });
    if (q.open) WD.openNoticeById(q.open, manage ? u : { ...u, role: 'staff' });
  };

  V.dashboard = async (el, p, q, u) => (WD.isTop(u) ? ceoDash(el, u) : staffDash(el, u));

  function ceoDash(el, u) {
    const db = WD.db;
    const fin = WD.financeByMonth();
    const cur = fin[fin.length - 1] || { rev: 0, exp: 0, net: 0 }, prev = fin[fin.length - 2] || { rev: 0, exp: 0, net: 0 };
    const pct = (a, b) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : 0);
    const half = fin.reduce((a, r) => ({ rev: a.rev + r.rev, exp: a.exp + r.exp }), { rev: 0, exp: 0 });
    const waiting = db.documents.filter((d) => ['PENDING', 'RESUBMITTED'].includes(d.status)).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const alerts = WD.wf.expiryAlerts();
    const staff = WD.staffUsers();
    const today = WD.ymd();
    const month = WD.monthKey();
    const attSt = WD.api.attendance.stats(month);
    const docStat = staff.map((x) => { const set = WD.wf.checklistFor(x); const st = set.items.map((it) => WD.wf.submissionStatus(x.id, it).st); return { x, miss: st.filter((s) => s === 'MISSING').length, rev: st.filter((s) => s === 'REVISION' || s === 'EXPIRED').length, review: st.filter((s) => s === 'REVIEW').length, done: st.filter((s) => s === 'DONE').length, total: st.length }; });
    const tot = docStat.reduce((a, s) => ({ miss: a.miss + s.miss, rev: a.rev + s.rev, review: a.review + s.review }), { miss: 0, rev: 0, review: 0 });
    const unsigned = db.contracts.filter((c) => c.status === 'SENT' || c.status === 'SIGNED');
    const logs = db.auditLogs.slice(0, 6);
    const security = db.auditLogs.filter((l) => ['DOWNLOAD_DENIED', 'PRINT_DENIED', 'COPY_DENIED', 'CAPTURE_DENIED', 'ACCESS_DENIED', 'LOGIN_BLOCKED'].includes(l.action) && Date.now() - new Date(l.at) < 30 * 864e5).length;

    el.innerHTML = `<div class="page">
      <div class="page-head"><div><small class="muted">${today} · ${esc(WD.ORG)}</small><h1>경영 대시보드</h1><p class="muted">${esc(u.name)} ${esc(u.title || '')}님, 결재 대기 ${waiting.length}건 · 만료 임박 ${alerts.length}건 · 서류 미제출 ${tot.miss}건이 있습니다.</p></div>
        <div class="row gap-s"><a class="btn ghost" href="#/finance">${I('chart')} 장부 관리</a><a class="btn primary" href="#/workflow">${I('flow')} 결재함</a></div></div>
      <div class="kpis">
        <div class="kpi big"><small>${+month.slice(5)}월 매출</small><b>${short(cur.rev)}원</b><span class="${pct(cur.rev, prev.rev) >= 0 ? 't-ok' : 't-danger'}">전월 대비 ${pct(cur.rev, prev.rev) >= 0 ? '▲' : '▼'} ${Math.abs(pct(cur.rev, prev.rev))}%</span></div>
        <div class="kpi big"><small>${+month.slice(5)}월 지출</small><b>${short(cur.exp)}원</b><span class="muted">전월 ${short(prev.exp)}원</span></div>
        <div class="kpi big ${cur.net >= 0 ? 'ok' : 'danger'}"><small>${+month.slice(5)}월 순수익</small><b>${short(cur.net)}원</b><span class="muted">이익률 ${cur.rev ? Math.round((cur.net / cur.rev) * 100) : 0}%</span></div>
        <div class="kpi big"><small>최근 ${fin.length}개월 누적 순수익</small><b>${short(half.rev - half.exp)}원</b><span class="muted">매출 ${short(half.rev)} · 지출 ${short(half.exp)}</span></div>
      </div>
      ${WD.noticeBoardHTML(u, { manage: true })}
      ${((n) => n ? `<a class="alert alert-info mb-s" href="#/secretary" style="display:flex;text-decoration:none">${I('sparkles')}<span><b>AI 비서 브리핑 ${n}건 대기</b> · 승인할 실행 단계가 있습니다. 눌러서 확인하세요.</span></a>` : '')(WD.secretary?.pendingCount?.() || 0)}
      <div class="dash-grid">
        <section class="card span2"><div class="card-head"><h3>${I('chart')} 매출 · 지출 · 순수익 추이</h3><a href="#/finance" class="link">상세</a></div><div class="chart-box"><canvas id="fin-chart"></canvas></div></section>
        <section class="card"><div class="card-head"><h3>${I('flow')} 결재 대기 <em class="cnt">${waiting.length}</em></h3><a href="#/workflow" class="link">전체</a></div>
          <ul class="mini-list">${waiting.slice(0, 6).map((d) => `<li><a href="#/doc/${d.id}">${WD.ui.kindIcon(d.kind)}<span><b>${esc(d.title)}</b><small>${esc(WD.userName(d.ownerId))} · v${d.version} · ${WD.fmtDT(d.updatedAt)}</small></span>${WD.ui.status(d.status)}</a></li>`).join('') || `<li class="muted pad">대기 중인 결재가 없습니다.</li>`}</ul></section>
        <section class="card"><div class="card-head"><h3>${I('alert')} 계약·서류 만료 알림</h3><a href="#/contracts" class="link">계약서</a></div>
          <ul class="mini-list">${alerts.slice(0, 6).map((a) => `<li><a href="${a.link}"><span class="dd-b">${WD.ui.dday(a.days)}</span><span><b>${esc(a.title)}</b><small>${a.kind} · ${a.end}${a.renewed ? ' · 갱신 초안 있음' : ''}</small></span></a></li>`).join('') || '<li class="muted pad">30일 이내 만료 예정이 없습니다.</li>'}</ul></section>
        <section class="card"><div class="card-head"><h3>${I('list')} 필수 서류 누락·보완</h3><a href="#/checklist" class="link">체크리스트</a></div>
          <div class="tri"><div><b class="t-danger">${tot.miss}</b><small>미제출</small></div><div><b class="t-warn">${tot.rev}</b><small>보완 대기</small></div><div><b>${tot.review}</b><small>검토 중</small></div></div>
          <ul class="mini-list compact">${docStat.map((s) => `<li><div class="row gap-s center">${WD.ui.avatar(s.x, 22)}<b>${esc(s.x.name)}</b></div><div class="progress sm"><span style="width:${(s.total ? Math.round((s.done / s.total) * 100) : 100)}%"></span></div><small>${s.done}/${s.total}${s.miss ? ` · <span class="t-danger">미제출 ${s.miss}</span>` : ''}${s.rev ? ` · <span class="t-warn">보완 ${s.rev}</span>` : ''}</small></li>`).join('')}</ul></section>
        <section class="card"><div class="card-head"><h3>${I('clock')} 근태 요약 (${+month.slice(5)}월)</h3><a href="#/attendance" class="link">관리</a></div>
          <table class="tbl compact"><thead><tr><th>이름</th><th>직급</th><th class="c">출석</th><th class="c">지각</th><th class="c">병가·휴가</th><th class="c">대강</th></tr></thead><tbody>
          ${attSt.people.map((pp) => `<tr><td>${esc(pp.user.name)}</td><td>${WD.roleBadge(pp.user.role)}</td><td class="c">${pp.출석}</td><td class="c">${pp.지각 || '-'}</td><td class="c">${(pp.병가 + pp.휴가) || '-'}</td><td class="c">${pp.대강 || '-'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">등록된 직원이 없습니다.</td></tr>'}</tbody></table></section>
        <section class="card"><div class="card-head"><h3>${I('contract')} 계약 진행</h3><a href="#/contracts" class="link">관리</a></div>
          <ul class="mini-list">${unsigned.map((c) => `<li><a href="#/contract/${c.id}">${I('contract')}<span><b>${esc(c.title)}</b><small>${c.status === 'SENT' ? '직원 서명 대기' : '직원 서명 완료 → 직인 필요'}</small></span></a></li>`).join('') || '<li class="muted pad">진행 중인 계약이 없습니다.</li>'}</ul>
          <div class="sec-sum">${I('audit')} 최근 30일 보안 차단 이벤트 <b>${security}</b>건 <a href="#/audit?f=deny" class="link">로그</a></div></section>
        <section class="card span2"><div class="card-head"><h3>${I('rocket')} 원클릭 런처</h3><a href="#/launcher" class="link">편집</a></div>${WD.launcherGrid(db.launchers)}</section>
        <section class="card"><div class="card-head"><h3>${I('audit')} 최근 감사 로그</h3><a href="#/audit" class="link">전체</a></div>
          <ul class="mini-list compact">${logs.map((l) => `<li><small class="muted">${WD.fmtDT(l.at)}</small><span><b>${esc(l.userName)}</b> ${esc(WD.AUDIT_LABEL[l.action] || l.action)}</span><small>${esc(l.targetName)}</small></li>`).join('')}</ul></section>
      </div></div>`;
    drawChart(el.querySelector('#fin-chart'), fin);
    WD.bindNotices(el, u);
    WD.bindLauncher(el, u);
  }

  function staffDash(el, u) {
    const db = WD.db;
    const today = WD.ymd();
    const t = WD.api.attendance.mine({ date: today })[0];
    const notes = db.notifications.filter((n) => n.userId === u.id).slice(0, 6);
    const myDocs = db.documents.filter((d) => d.ownerId === u.id || d.assigneeId === u.id).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const set = WD.wf.checklistFor(u);
    const items = set.items.map((it) => ({ it, ...WD.wf.submissionStatus(u.id, it) }));
    const done = items.filter((i) => i.st === 'DONE').length;
    const pctDone = items.length ? Math.round((done / items.length) * 100) : 100;
    const alerts = WD.wf.expiryAlerts(u.id);
    const sentContract = db.contracts.find((c) => c.userId === u.id && c.status === 'SENT');
    el.innerHTML = `<div class="page">
      <div class="page-head"><div><small class="muted">${today}</small><h1>${esc(u.name)} ${esc(u.title)}님, 안녕하세요</h1><p class="muted">${esc(u.dept)} · ${esc(u.empType)} · 문서 작성·열람만 가능하며 파일 다운로드·PDF/엑셀 내보내기는 대표만 가능합니다.</p></div>
        <div class="row gap-s"><a class="btn primary" href="#/templates">${I('plus')} 새 문서</a></div></div>
      ${sentContract ? `<div class="alert alert-warn">${I('pen')}<span><b>계약서 서명 요청</b> ${esc(sentContract.title)} — <a href="#/contract/${sentContract.id}">지금 확인하고 전자서명하기</a></span></div>` : ''}
      ${alerts.map((a) => `<div class="alert alert-info slim">${I('alert')}<span>[${a.bucket}] ${a.kind}: ${esc(a.title)} (만료일 ${a.end})</span></div>`).join('')}
      <div class="dash-grid">
        <section class="card"><div class="card-head"><h3>${I('clock')} 오늘 출결</h3><a href="#/attendance" class="link">근태</a></div>
          <div class="today-att">${t ? `<span class="badge st-approved">${t.status}</span><p>${t.time} 등록</p>` : '<p class="muted">아직 오늘 근태를 체크하지 않았어요.</p>'}<a class="btn ${t ? 'ghost' : 'primary'} block" href="#/attendance">${t ? '근태 화면 열기' : '지금 체크하기'}</a></div></section>
        <section class="card"><div class="card-head"><h3>${I('list')} 내 필수 서류</h3><a href="#/checklist" class="link">제출하기</a></div>
          <div class="big-pct"><b>${pctDone}%</b><small>${done}/${items.length} 완료</small></div><div class="progress"><span style="width:${pctDone}%"></span></div>
          <ul class="mini-list compact">${items.filter((i) => i.st !== 'DONE').map((i) => `<li><span>${esc(i.it.name)}</span>${WD.ui.subStatus(i.st)}</li>`).join('') || '<li class="t-ok">모두 제출 완료</li>'}</ul></section>
        <section class="card"><div class="card-head"><h3>${I('inbox')} 수신함</h3><a href="#/inbox" class="link">전체</a></div>
          <ul class="mini-list">${notes.map((n) => `<li class="${n.read ? '' : 'unread'}"><a href="${n.link || '#/inbox'}"><span><b>${esc(n.title)}</b><small>${esc(n.body)}</small></span></a></li>`).join('') || '<li class="muted pad">새 알림이 없습니다.</li>'}</ul></section>
        <section class="card span2"><div class="card-head"><h3>${I('doc')} 내 문서 진행 상태</h3><a href="#/workflow" class="link">워크플로우</a></div>
          <table class="tbl compact"><thead><tr><th>문서</th><th>상태</th><th>버전</th><th>수정일</th></tr></thead><tbody>${myDocs.slice(0, 8).map((d) => `<tr class="click" onclick="location.hash='#/doc/${d.id}'"><td>${WD.ui.kindIcon(d.kind)} ${esc(d.title)}</td><td>${WD.ui.status(d.status)}</td><td><span class="ver">v${d.version}</span></td><td class="muted">${WD.fmtDT(d.updatedAt)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">작성한 문서가 없습니다.</td></tr>'}</tbody></table></section>
        <section class="card"><div class="card-head"><h3>${I('template')} 빠른 작성</h3></div>
          <div class="quick-col">${db.templates.length ? '' : '<a class="qrow" href="#/new/doc">' + WD.ui.kindIcon('doc') + '<span>새 문서(워드형) 작성</span></a><a class="qrow" href="#/new/sheet">' + WD.ui.kindIcon('sheet') + '<span>새 스프레드시트 작성</span></a>'}${db.templates.filter((t) => t.kind !== 'hwp').slice(0, 5).map((tp) => `<a class="qrow" href="#/new/${tp.kind}?template=${tp.id}">${WD.ui.kindIcon(tp.kind)}<span>${esc(tp.title)}</span></a>`).join('')}</div></section>
      </div></div>`;
  }
})();
