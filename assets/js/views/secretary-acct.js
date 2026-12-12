/* =========================================================================
 * AI 비서 → 회계 탭: "한 장 마감" 화면
 *   회계 흐름은 CONNECT AI LAB connect-ai-accountant (MIT + Commons Clause)를 참고했습니다.
 *   https://github.com/wonseokjung/connect-ai-accountant
 *   데이터: 서버 브리핑의 brief.acct (우선) → relay_data 의 acct → relay_data 장부로 직접 계산
 *   계약서: 우리두리-AI/_server/AI-SECRETARY.md 8절
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = (s) => WD.esc(s == null ? '' : String(s));
  const N = (v) => { const n = Number(String(v == null ? 0 : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
  const won = (n) => Math.round(n || 0).toLocaleString('ko-KR') + '원';
  const arr = (v) => (Array.isArray(v) ? v : []);
  const MK = 'wd_sec_acct_month';
  const pad = (n) => String(n).padStart(2, '0');
  const ymOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1);
  const prevYm = (ym) => { const [y, m] = ym.split('-').map(Number); return ymOf(new Date(y, m - 2, 1)); };

  let month = (() => { try { return localStorage.getItem(MK) || ''; } catch (e) { return ''; } })() || prevYm(ymOf(new Date()));
  const folderCache = {};

  /* ---------- 신고 일정 (키트 lib/calendar.mjs 법인 일정 참고, 주말이면 다음 월요일) ---------- */
  function shift(d) { while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); return d; }
  function deadlines(today) {
    const out = [], y = today.getFullYear();
    const add = (yy, m, dd, title, note) => { const d = shift(new Date(yy, m - 1, dd)); out.push({ date: d, title, note }); };
    for (const yy of [y, y + 1]) {
      for (let m = 1; m <= 12; m++) add(yy, m, 10, '원천세 신고·납부', `${m === 1 ? 12 : m - 1}월 강사료·급여 지급분 (지급한 달이 있으면)`);
      for (let m = 1; m <= 12; m++) add(yy, m, new Date(yy, m, 0).getDate(), '간이지급명세서(사업소득) 제출', '프리랜서 강사료 지급분 · [세무사 확인]');
      add(yy, 1, 25, '부가가치세 2기 확정신고·납부', '과세 사업분이 있는 경우 · 사회적협동조합 면세·과세 구분 [세무사 확인]');
      add(yy, 4, 25, '부가가치세 1기 예정신고·납부', '과세 사업분이 있는 경우 [세무사 확인]');
      add(yy, 7, 25, '부가가치세 1기 확정신고·납부', '과세 사업분이 있는 경우 [세무사 확인]');
      add(yy, 10, 25, '부가가치세 2기 예정신고·납부', '과세 사업분이 있는 경우 [세무사 확인]');
      add(yy, 2, 10, '계산서합계표 제출', '면세 사업 계산서를 주고받은 경우 [세무사 확인]');
      add(yy, 3, 10, '근로·퇴직소득 지급명세서 제출', '전년도 급여 지급분');
      add(yy, 3, 31, '법인세 신고·납부 (12월 결산)', '비영리법인(사회적협동조합)은 수익사업 여부에 따라 다름 [세무사 확인]');
      add(yy, 8, 31, '법인세 중간예납', '대상 여부 [세무사 확인]');
    }
    const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return out.filter((x) => x.date >= t0).sort((a, b) => a.date - b.date).slice(0, 6).map((x) => ({ ...x, dday: Math.round((x.date - t0) / 86400000), iso: x.date.getFullYear() + '-' + pad(x.date.getMonth() + 1) + '-' + pad(x.date.getDate()) }));
  }

  /* ---------- 데이터 모으기 ---------- */
  function fromBrief(briefs) {
    const hit = arr(briefs).filter((b) => !b.rejected && b.brief && b.brief.acct && (!b.brief.acct.month || b.brief.acct.month === month))
      .sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')))[0];
    return hit ? { ...hit.brief.acct, _src: '브리핑: ' + hit.brief.title, _briefId: hit.id } : null;
  }
  function compute(d) {
    const months = arr(d.months), cur = months.find((m) => m.month === month) || { month, income: 0, expense: 0 };
    const prev = months.find((m) => m.month === prevYm(month));
    const recent = arr(d.recent).map((r) => ({ date: String(r.date || ''), vendor: String(r.vendor || ''), memo: String(r.memo || ''), account: String(r.account || ''), amount: N(r.amount), type: String(r.type || ''), evidence: !!r.evidence, status: String(r.status || '') }));
    const unproven = recent.filter((r) => r.type === '지출' && !r.evidence && r.status !== '반려');
    const anomalies = [];
    if (prev && prev.expense > 0 && cur.expense > prev.expense * 1.5 && cur.expense - prev.expense > 100000) anomalies.push({ kind: '급증', text: `${+month.slice(5)}월 지출이 전월보다 ${Math.round((cur.expense / prev.expense - 1) * 100)}% 늘었어요 (${won(prev.expense)} → ${won(cur.expense)})` });
    const rec = {};
    recent.filter((r) => r.type === '지출' && r.vendor).forEach((r) => { const k = r.vendor + '|' + r.amount; (rec[k] = rec[k] || new Set()).add(r.date.slice(0, 7)); });
    Object.entries(rec).filter(([, s]) => s.size >= 2).slice(0, 5).forEach(([k, s]) => { const [v, a] = k.split('|'); anomalies.push({ kind: '반복 결제', text: `${v} ${won(N(a))} — ${s.size}개월 연속` }); });
    const check = [], missing = [], toAcc = [];
    if (d.pending) check.push(`장부 검토대기 ${d.pending}건 — 확정 또는 반려`);
    if (unproven.length || d.noReceipt) check.push(`증빙 없는 지출 ${unproven.length || d.noReceipt}건`);
    anomalies.forEach((a) => check.push(a.kind + ': ' + a.text));
    const bigBud = arr(d.bud).filter((b) => b.rate > 100); bigBud.forEach((b) => check.push(`예산 초과: ${b.item} ${b.rate}%`));
    if (!months.find((m) => m.month === month)) missing.push(`${+month.slice(5)}월 확정 거래가 없어요 — 은행·카드 내역을 올려 주세요`);
    if (!arr(d.bud).some((b) => b.budget > 0)) missing.push('예산 탭이 비어 있어요 (집행률 계산 불가)');
    toAcc.push(`${month} 거래내역(장부 확정분)`, '증빙 파일(영수증·세금계산서·계산서)', '보조금·위탁사업비 정산 내역 [해당 시]');
    const parts = [
      { label: '장부에 이 달 거래가 있음', ok: !!months.find((m) => m.month === month), weight: 25 },
      { label: '검토대기 0건', ok: !d.pending, weight: 20 },
      { label: '증빙 없는 지출 0건', ok: !(unproven.length || d.noReceipt), weight: 30 },
      { label: '예산 입력됨', ok: arr(d.bud).some((b) => b.budget > 0), weight: 10 },
      { label: '이상 지출 없음', ok: !anomalies.length, weight: 15 },
    ];
    return { month, score: parts.reduce((s, p) => s + (p.ok ? p.weight : 0), 0), scoreParts: parts, check, missing, toAccountant: toAcc, unproven, anomalies, _src: '장부(relay_data)로 계산' };
  }
  function norm(a) {
    if (!a) return null;
    const list = (v) => arr(v).map((x) => (typeof x === 'string' ? x : x.text || x.title || x.label || JSON.stringify(x))).slice(0, 20);
    return {
      month: a.month || month, score: a.score == null ? null : Math.max(0, Math.min(100, N(a.score))),
      scoreParts: arr(a.scoreParts || a.scoreBasis || a.readiness).map((p) => (typeof p === 'string' ? { label: p, ok: null } : { label: p.label || p.title || p.name, ok: p.ok, weight: p.weight, note: p.note })),
      check: list(a.check || a.toCheck), missing: list(a.missing), toAccountant: list(a.toAccountant || a.accountant),
      unproven: arr(a.unproven || a.noProof).slice(0, 30).map((r) => ({ date: r.date || '', vendor: r.vendor || r.merchant || '', amount: N(r.amount), memo: r.memo || r.note || '' })),
      anomalies: arr(a.anomalies || a.radar).slice(0, 15).map((x) => (typeof x === 'string' ? { kind: '확인', text: x } : { kind: x.kind || x.type || '확인', text: x.text || x.title || '' })),
      folders: a.folders || null, _src: a._src || '서버 요약', _briefId: a._briefId,
    };
  }

  /* ---------- 화면 ---------- */
  function css() {
    if (document.getElementById('sec-acct-css')) return;
    const st = document.createElement('style'); st.id = 'sec-acct-css';
    st.textContent = `
.acct-top{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}.acct-top input[type=month]{padding:7px 10px;border:1px solid var(--line,#d9dee5);border-radius:8px}
.acct-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.acct-tile{border:1px solid #e3e7ec;border-radius:12px;padding:12px;background:#fff}.acct-tile h4{margin:0 0 6px;font-size:14px}.acct-tile ul{margin:0;padding-left:18px;font-size:13px}.acct-tile li{margin:2px 0}
.acct-tile.c{border-top:4px solid #c98a1e}.acct-tile.m{border-top:4px solid #b2453a}.acct-tile.a{border-top:4px solid #2f7d62}
.acct-score{display:flex;gap:14px;align-items:center;border:1px solid #e3e7ec;border-radius:12px;padding:12px;margin-top:10px;background:#fff}.acct-score b{font-size:30px}.acct-score .ring{width:64px;height:64px}
.acct-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}.acct-box{border:1px solid #e3e7ec;border-radius:12px;padding:12px;background:#fff}.acct-box h4{margin:0 0 8px;font-size:14px}
.acct-dd{display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:4px 0;border-bottom:1px dashed #eee}.acct-dd em{font-style:normal;font-weight:700;color:#b2453a;white-space:nowrap}.acct-dd small{display:block;color:#8a94a3}
.acct-gather li{font-size:13px;margin:3px 0}.acct-tag{display:inline-block;font-size:11px;border-radius:6px;padding:1px 6px;margin-right:4px;background:#eef1f4}.acct-tag.auto{background:#e3f3ec;color:#2f7d62}.acct-tag.hum{background:#fbeaea;color:#b2453a}
.acct-src{font-size:12px;color:#8a94a3;margin-top:10px}
@media(max-width:760px){.acct-tiles,.acct-grid{grid-template-columns:1fr}}
@media print{body *{visibility:hidden!important}#sec-acct-print,#sec-acct-print *{visibility:visible!important}#sec-acct-print{position:absolute;left:0;top:0;width:100%;color:#000;background:#fff}#sec-acct-print .acct-noprint{display:none!important}#sec-acct-print .acct-tile,#sec-acct-print .acct-box,#sec-acct-print .acct-score{border:1px solid #999;box-shadow:none;break-inside:avoid}}`;
    document.head.appendChild(st);
  }
  function ring(score) {
    const r = 26, c = 2 * Math.PI * r, v = score == null ? 0 : score, col = v >= 80 ? '#2f7d62' : v >= 50 ? '#c98a1e' : '#b2453a';
    return `<svg class="ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="${r}" fill="none" stroke="#eef1f4" stroke-width="8"/><circle cx="32" cy="32" r="${r}" fill="none" stroke="${col}" stroke-width="8" stroke-dasharray="${(c * v) / 100} ${c}" transform="rotate(-90 32 32)" stroke-linecap="round"/></svg>`;
  }
  function trend(months) {
    const ms = []; const [y, m] = month.split('-').map(Number);
    for (let i = 11; i >= 0; i--) { const k = ymOf(new Date(y, m - 1 - i, 1)); const f = arr(months).find((x) => x.month === k); ms.push({ k, inc: f ? f.income : 0, exp: f ? f.expense : 0 }); }
    const max = Math.max(1, ...ms.map((x) => Math.max(x.inc, x.exp))); const W = 1000, H = 150, bw = W / 12;
    return `<svg viewBox="0 0 ${W} ${H + 20}" width="100%" role="img" aria-label="12개월 수입·지출 추이">${ms.map((x, i) => { const hi = (x.inc / max) * H, he = (x.exp / max) * H, X = i * bw + 6; return `<rect x="${X}" y="${H - hi}" width="${bw / 2 - 6}" height="${hi}" fill="#2f7d62" rx="2"><title>${x.k} 수입 ${won(x.inc)}</title></rect><rect x="${X + bw / 2 - 4}" y="${H - he}" width="${bw / 2 - 6}" height="${he}" fill="#c98a1e" rx="2"><title>${x.k} 지출 ${won(x.exp)}</title></rect><text x="${i * bw + bw / 2}" y="${H + 14}" font-size="11" text-anchor="middle" fill="${x.k === month ? '#111' : '#8a94a3'}" font-weight="${x.k === month ? 700 : 400}">${+x.k.slice(5)}월</text>`; }).join('')}<line x1="0" y1="${H}" x2="${W}" y2="${H}" stroke="#d9dee5"/></svg>`;
  }
  const GATHER = [
    ['auto', '메일 영수증·세금계산서', 'AI가 Gmail에서 자동으로 찾아 받은자료 폴더에 넣어요'],
    ['hum', '홈택스 목록', '홈택스 로그인 → 검색창 "목록조회"(전자세금계산서·계산서 매입/매출), "현금영수증 매입내역" → 엑셀 저장. 파일명에 매입·매출·현금영수증을 남겨 주세요'],
    ['hum', '은행 거래내역', '조합 통장 인터넷뱅킹 → 거래내역조회 → 엑셀(또는 카카오뱅크 PDF 거래내역서)'],
    ['hum', '카드 사용내역', '법인카드 카드사 홈페이지 → 이용내역 → 엑셀/CSV (법인카드는 홈택스에도 자동 수집)'],
    ['hum', '종이 영수증', '휴대폰으로 찍어 사진을 그대로 올려 주세요'],
  ];

  function html(d, ctx) {
    css();
    const a = norm(fromBrief(ctx.briefs) || (d.acct && (!d.acct.month || d.acct.month === month) ? { ...d.acct, _src: '서버 요약(relay_data)' } : null)) || compute(d);
    const dl = deadlines(new Date());
    const li = (xs, empty) => (xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="tiny muted">${empty}</p>`);
    const top = ctx.top;
    return `<div id="sec-acct-print">
      <div class="acct-top acct-noprint"><label class="tiny muted">마감 월 <input type="month" value="${esc(month)}" data-acct-month></label>
        <button type="button" class="btn sm" data-acct-folder="inbox">${I('upload', 'xs')} 자료 넣는 곳</button>
        <button type="button" class="btn sm" data-acct-folder="close">${I('folder', 'xs')} 마감 폴더</button>
        ${top ? `<button type="button" class="btn sm primary" data-acct-close>${I('sparkles', 'xs')} ${+month.slice(5)}월 마감 시작</button>` : ''}
        <button type="button" class="btn sm" data-acct-print>${I('doc', 'xs')} 인쇄</button></div>
      <h3 style="margin:4px 0 10px">${esc(month.slice(0, 4))}년 ${+month.slice(5)}월 회계 마감 · 한 장 요약</h3>
      <div class="acct-tiles">
        <div class="acct-tile c"><h4>확인할 것 <small class="muted">${a.check.length}</small></h4>${li(a.check, '확인할 것이 없어요')}</div>
        <div class="acct-tile m"><h4>빠진 자료 <small class="muted">${a.missing.length}</small></h4>${li(a.missing, '빠진 자료가 없어요')}</div>
        <div class="acct-tile a"><h4>세무사에게 갈 것 <small class="muted">${a.toAccountant.length}</small></h4>${li(a.toAccountant, '마감 후 정리돼요')}</div>
      </div>
      <div class="acct-score">${ring(a.score)}<div><small class="muted">장부 준비도</small><br><b>${a.score == null ? '-' : a.score}</b><small class="muted"> / 100</small>
        <details><summary class="tiny">계산 근거 보기</summary><ul class="tiny" style="margin:4px 0 0;padding-left:16px">${a.scoreParts.map((p) => `<li>${p.ok === true ? '✅' : p.ok === false ? '⬜' : '·'} ${esc(p.label)}${p.weight ? ` (${p.weight}점)` : ''}${p.note ? ` — ${esc(p.note)}` : ''}</li>`).join('') || '<li>서버 근거 없음</li>'}</ul></details></div></div>
      <div class="acct-grid">
        <div class="acct-box"><h4>증빙 없는 돈 <small class="muted">${a.unproven.length}건 · ${won(a.unproven.reduce((s, r) => s + r.amount, 0))}</small></h4>${a.unproven.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>일자</th><th>거래처</th><th>금액</th><th>적요</th></tr></thead><tbody>${a.unproven.slice(0, 12).map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.vendor)}</td><td>${won(r.amount)}</td><td>${esc(r.memo)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="tiny muted">${d.noReceipt ? `미증빙 ${d.noReceipt}건 (상세는 장부 시트)` : '없어요'}</p>`}</div>
        <div class="acct-box"><h4>이상 지출 레이더</h4>${a.anomalies.length ? `<ul class="tiny" style="padding-left:16px;margin:0">${a.anomalies.map((x) => `<li><span class="acct-tag">${esc(x.kind)}</span>${esc(x.text)}</li>`).join('')}</ul>` : '<p class="tiny muted">전월 대비 급증·반복 결제가 없어요</p>'}</div>
        <div class="acct-box"><h4>신고 일정</h4>${dl.map((x) => `<div class="acct-dd"><span>${esc(x.title)}<small>${esc(x.iso)} · ${esc(x.note)}</small></span><em>${x.dday === 0 ? 'D-DAY' : 'D-' + x.dday}</em></div>`).join('')}<p class="tiny muted mt-s">국세청 일정 기준(주말이면 다음 평일, 공휴일 미반영). 사회적협동조합 해당 여부는 세무사 확인이 필요해요.</p></div>
        <div class="acct-box acct-gather"><h4>자료 모으기 체크리스트</h4><ul style="padding-left:0;list-style:none;margin:0">${GATHER.map(([k, t, n]) => `<li><span class="acct-tag ${k}">${k === 'auto' ? '자동' : '사람'}</span><b>${esc(t)}</b><br><span class="muted">${esc(n)}</span></li>`).join('')}</ul></div>
      </div>
      <div class="acct-box mt"><h4>12개월 수입·지출 <small class="muted"><span style="color:#2f7d62">■</span> 수입 <span style="color:#c98a1e">■</span> 지출</small></h4>${trend(d.months)}</div>
      <p class="acct-src">기준: ${esc(a._src)} · 회계 흐름은 CONNECT AI LAB connect-ai-accountant(MIT+Commons Clause)를 참고했습니다.</p>
    </div>`;
  }

  async function openFolder(kind) {
    const w = window.open('', '_blank');
    try {
      let f = folderCache[month];
      if (!f) { const r = await WD.secretary.relay('relay_acct_folder', { month }); f = folderCache[month] = { inbox: r.inbox || r.inboxUrl || r.received || r.url || '', close: r.close || r.closeUrl || r.closed || '' }; }
      const url = f[kind];
      if (!url) throw new Error('폴더 주소를 받지 못했어요');
      if (w) w.location.href = url; else window.open(url, '_blank');
    } catch (e) {
      if (w) w.close();
      WD.ui.toast((/지원하지/.test(e.message) ? e.message : '폴더를 열지 못했어요: ' + e.message) + ' — 구글 드라이브 "우리두리 회계/받은자료/' + month + '" 폴더에 직접 올려도 돼요.', 'error');
    }
  }

  function bind(el, ctx) {
    el.querySelector('[data-acct-month]')?.addEventListener('change', (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) { month = e.target.value; try { localStorage.setItem(MK, month); } catch (x) { /* noop */ } ctx.rerender(); } });
    el.querySelectorAll('[data-acct-folder]').forEach((b) => b.addEventListener('click', () => openFolder(b.dataset.acctFolder)));
    el.querySelector('[data-acct-close]')?.addEventListener('click', () => ctx.sendCmd(`${month} 회계 마감해줘`));
    el.querySelector('[data-acct-print]')?.addEventListener('click', () => window.print());
  }

  WD.secAcct = { html, bind, deadlines, compute, get month() { return month; } };
})();
