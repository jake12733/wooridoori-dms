/* =========================================================================
 * 한 줄 문서 AI 확장 (DocAI Plus)
 *   ⑦ 원천 데이터 연결   dataContext(): 출석부 시트·직원 명단·장부·근태 → 인원·금액은 실제 값으로
 *   ⑧ 영수증 인식        receiptJob(): 영수증·세금계산서 사진/PDF → 정산표 행 추가 + 증빙 파일 등록
 *   ⑨ 규정·지침 근거     regContext()/askRegulation(): '규정·지침' 문서를 조항 단위로 색인해 근거 인용
 *   ⑩ 회의 받아쓰기      startDictation(): 브라우저 음성 인식(ko-KR) → 회의록 생성
 *   ⑬ 마감 캘린더        deadlines: D-14/D-7/D-1 알림 + 초안 미리 만들기
 *   공휴일 검사          holidayName(): 2026~2027 관공서 공휴일·대체공휴일 (KASI 월력요항 기준)
 *   채팅 에이전트        agent(): 우리두리 AI 채팅에서 도구 호출(Claude tool use / Gemini JSON 플래너)
 *   자가 진단            selfTest(): 규칙 엔진 회귀 테스트
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const D = WD.docai;
  if (!D) return;
  const esc = WD.esc;
  const clone = (x) => JSON.parse(JSON.stringify(x));

  /* ---------------- 공휴일 (관공서의 공휴일에 관한 규정 · 대체공휴일 포함) ---------------- */
  const HOLIDAYS = {
    '2026-01-01': '1월 1일', '2026-02-16': '설날 연휴', '2026-02-17': '설날', '2026-02-18': '설날 연휴', '2026-03-01': '삼일절', '2026-03-02': '대체공휴일(삼일절)',
    '2026-05-01': '노동절', '2026-05-05': '어린이날', '2026-05-24': '부처님오신날', '2026-05-25': '대체공휴일(부처님오신날)', '2026-06-03': '전국동시지방선거일', '2026-06-06': '현충일',
    '2026-07-17': '제헌절', '2026-08-15': '광복절', '2026-08-17': '대체공휴일(광복절)', '2026-09-24': '추석 연휴', '2026-09-25': '추석', '2026-09-26': '추석 연휴',
    '2026-10-03': '개천절', '2026-10-05': '대체공휴일(개천절)', '2026-10-09': '한글날', '2026-12-25': '기독탄신일',
    '2027-01-01': '1월 1일', '2027-02-06': '설날 연휴', '2027-02-07': '설날', '2027-02-08': '설날 연휴', '2027-02-09': '대체공휴일(설날)', '2027-03-01': '삼일절',
    '2027-05-01': '노동절', '2027-05-03': '대체공휴일(노동절)', '2027-05-05': '어린이날', '2027-05-13': '부처님오신날', '2027-06-06': '현충일', '2027-07-17': '제헌절', '2027-07-19': '대체공휴일(제헌절)',
    '2027-08-15': '광복절', '2027-08-16': '대체공휴일(광복절)', '2027-09-14': '추석 연휴', '2027-09-15': '추석', '2027-09-16': '추석 연휴', '2027-10-03': '개천절', '2027-10-04': '대체공휴일(개천절)',
    '2027-10-09': '한글날', '2027-10-11': '대체공휴일(한글날)', '2027-12-25': '기독탄신일', '2027-12-27': '대체공휴일(기독탄신일)',
  };
  const FIXED = { '01-01': '1월 1일', '03-01': '삼일절', '05-01': '노동절', '05-05': '어린이날', '06-06': '현충일', '07-17': '제헌절', '08-15': '광복절', '10-03': '개천절', '10-09': '한글날', '12-25': '기독탄신일' };
  function holidayName(Y, M, Dd) {
    const k = `${Y}-${String(M).padStart(2, '0')}-${String(Dd).padStart(2, '0')}`;
    if (HOLIDAYS[k]) return HOLIDAYS[k];
    if (Y < 2026 || Y > 2027) return FIXED[k.slice(5)] || null; // 표 밖 연도는 양력 고정 공휴일만 (설·추석·부처님오신날·대체공휴일 미반영)
    return null;
  }

  /* ---------------- ⑦ 원천 데이터 연결 ---------------- */
  function monthOf(prompt) {
    const now = new Date();
    let m = /(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*월?/.exec(prompt);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${String(m[2]).padStart(2, '0')}`;
    m = /(\d{1,2})\s*월/.exec(prompt);
    if (m && +m[1] >= 1 && +m[1] <= 12) { const mo = +m[1]; const y = mo > now.getMonth() + 2 ? now.getFullYear() - 1 : now.getFullYear(); return `${y}-${String(mo).padStart(2, '0')}`; }
    if (/이번\s*달|금월/.test(prompt)) return WD.monthKey();
    if (/지난\s*달|전월/.test(prompt)) { const d = new Date(now.getFullYear(), now.getMonth() - 1, 1); return WD.monthKey(d); }
    return null;
  }
  function sheetSummary(d) {
    const v = WD.latest(d.id); const sh = (v?.content || [])[0]; if (!sh) return null;
    const aoa = D.sheetAoa(sh); if (aoa.length < 2) return null;
    const head = aoa[0]; const TOTAL = /^(합\s*계|총\s*계|계|소\s*계)$/;
    const body = aoa.slice(1).filter((r) => r.some((c) => String(c).trim()) && !TOTAL.test(String(r[0]).trim()));
    const sums = head.map((h, ci) => { const vals = body.map((r) => D.num(r[ci])).filter((x) => x !== null); return vals.length >= 2 && !/(번호|no|순번|단가|연도)/i.test(h) ? `${h || D.colName(ci)} 합계 ${vals.reduce((a, b) => a + b, 0).toLocaleString('ko-KR')}` : null; }).filter(Boolean);
    const nameCol = head.findIndex((h) => /(이름|성명|아동|학생|참여자|참가자)/.test(h));
    const people = nameCol >= 0 ? new Set(body.map((r) => String(r[nameCol]).trim()).filter(Boolean)).size : null;
    return `- 시트 "${d.title}" (v${d.version}): 데이터 ${body.length}행${people !== null ? ` · 명단 기준 인원 ${people}명` : ''}${sums.length ? ' · ' + sums.slice(0, 6).join(' · ') : ''}`;
  }
  /** 프롬프트·문서 유형에 맞는 시스템 실제 데이터 블록 (권한 내) */
  function dataContext({ prompt = '', docType = null, user = WD.auth.currentRaw() } = {}) {
    if (!user || !WD.db) return '';
    const isTop = WD.isTop(user); const lines = [];
    const month = monthOf(prompt);
    const wantPeople = /인원|출석|명단|참여|참가|참석/.test(prompt) || ['결과보고서', '일정표'].includes(docType);
    const wantMoney = /예산|금액|지출|정산|집행|매출|비용|합계/.test(prompt) || ['정산서', '결과보고서'].includes(docType);
    const wantStaff = /담당|강사|선생님|참석자|직원/.test(prompt) || ['회의록', '일정표'].includes(docType);
    if (wantPeople || wantMoney) {
      const q = `${prompt} ${wantPeople ? '출석부 명단 참여자' : ''} ${wantMoney ? '정산 예산 집행' : ''}`;
      const sheets = D.search(q, { limit: 3, kinds: ['sheet'] }).filter((r) => r.score >= 0.05);
      sheets.forEach((r) => { const s = sheetSummary(r.doc); if (s) lines.push(s); });
    }
    if (wantMoney && isTop && month) {
      const es = (WD.db.finance || []).filter((f) => f.month === month);
      if (es.length) {
        const sum = (t) => es.filter((f) => f.type === t).reduce((a, f) => a + (Number(f.amount) || 0), 0);
        lines.push(`- 경영 장부 ${month}: 매출 ${WD.won(sum('매출'))} · 지출 ${WD.won(sum('지출'))}`);
        es.slice(0, 15).forEach((f) => lines.push(`  · ${f.type} ${f.category}: ${WD.won(f.amount)}${f.memo ? ` (${String(f.memo).slice(0, 30)})` : ''}`));
      }
    }
    if (wantStaff) {
      const staff = WD.activeUsers().slice(0, 30).map((x) => `${x.name}(${WD.ROLE_LABEL[WD.effectiveRole(x)] || ''}${x.dept ? '·' + x.dept : ''})`);
      if (staff.length) lines.push(`- 재직 직원: ${staff.join(', ')}`);
    }
    if (/근태|출근|대강|병가|휴가/.test(prompt) && isTop && month) {
      try { const st = WD.api.attendance.stats(month); lines.push(`- ${month} 근태: 출석 ${st.total.출석} · 지각 ${st.total.지각} · 병가/휴가 ${st.total.병가휴가} · 대강 ${st.total.대강}`); } catch (e) { /* 권한 */ }
    }
    if (!lines.length) return '';
    return `\n[시스템 실제 데이터${month ? ` · 기준 ${month}` : ''} — 인원·금액·명단은 이 값을 우선 사용, 없는 값은 [확인 필요]]\n${lines.join('\n')}\n`;
  }
  function getData({ kind, month = null, query = '' }) {
    const u = WD.auth.currentRaw(); const isTop = WD.isTop(u); month = month || monthOf(query) || WD.monthKey();
    if (kind === 'roster') return WD.activeUsers().map((x) => ({ name: x.name, role: WD.ROLE_LABEL[WD.effectiveRole(x)], dept: x.dept || '' }));
    if (kind === 'finance') { if (!isTop) return { error: '장부는 대표·관리자만 조회할 수 있습니다.' }; return (WD.db.finance || []).filter((f) => f.month === month).map((f) => ({ type: f.type, category: f.category, amount: f.amount, memo: f.memo || '' })); }
    if (kind === 'attendance') { try { return isTop ? WD.api.attendance.stats(month).total : WD.api.attendance.mine({ month }).map((a) => `${a.date} ${a.status}`); } catch (e) { return { error: e.message }; } }
    if (kind === 'sheets') return D.search(query || '출석부 명단 정산', { limit: 4, kinds: ['sheet'] }).map((r) => ({ id: r.doc.id, title: r.doc.title, summary: sheetSummary(r.doc) }));
    return { error: '알 수 없는 데이터 종류' };
  }

  /* ---------------- ⑨ 규정·지침 근거 검색 (조항 단위 RAG) ---------------- */
  const REG_TAG = /규정|지침|정관|요강|협약|매뉴얼|가이드라인/;
  const REG_TITLE = /규정|지침|정관|요강|협약서|운영\s*기준|매뉴얼|가이드라인|공모\s*안내/;
  let regIdx = null;
  function regDocs() { return WD.api.documents.visible().filter((d) => d.kind === 'doc' && ((d.tags || []).some((t) => REG_TAG.test(t)) || REG_TITLE.test(d.title))); }
  function buildRegIndex() {
    const docs = regDocs();
    const key = docs.map((d) => `${d.id}:${d.version}`).join('|');
    if (regIdx?.key === key) return regIdx;
    const chunks = [];
    docs.forEach((d) => {
      const html = WD.latest(d.id)?.content || '';
      D.splitSections(html).forEach((s) => {
        const text = D.htmlToText(s.html);
        // 긴 섹션은 조(條)·문단 단위로 다시 자름
        const parts = text.split(/\n(?=제\s*\d+\s*조|\d+\.\s|[①-⑳])/).reduce((acc, t) => { const last = acc[acc.length - 1]; if (last && last.length + t.length < 500) acc[acc.length - 1] = last + '\n' + t; else acc.push(t); return acc; }, []);
        parts.forEach((t) => { if (t.trim().length > 15) chunks.push({ docId: d.id, title: d.title, head: s.head, text: t.trim().slice(0, 900) }); });
      });
    });
    const df = new Map();
    chunks.forEach((c) => { c.tf = new Map(); D.grams(`${c.head} ${c.head} ${c.text}`).forEach((g) => c.tf.set(g, (c.tf.get(g) || 0) + 1)); c.tf.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1)); });
    const N = chunks.length || 1;
    chunks.forEach((c) => { let n = 0; c.tf.forEach((v, g) => { const w = v * Math.log(1 + N / df.get(g)); c.tf.set(g, w); n += w * w; }); c.norm = Math.sqrt(n) || 1; });
    regIdx = { key, chunks, df, N, docs: docs.length };
    return regIdx;
  }
  function askRegulation(query, { k = 4, exclude = [], minScore = 0.06 } = {}) {
    const idx = buildRegIndex(); if (!idx.chunks.length) return [];
    const q = new Map(); D.grams(query).forEach((g) => q.set(g, (q.get(g) || 0) + 1));
    let qn = 0; q.forEach((v, g) => { const w = v * Math.log(1 + idx.N / (idx.df.get(g) || 1)); q.set(g, w); qn += w * w; }); qn = Math.sqrt(qn) || 1;
    return idx.chunks.filter((c) => !exclude.includes(c.docId)).map((c) => { let dot = 0; q.forEach((w, g) => { const v = c.tf.get(g); if (v) dot += w * v; }); return { ...c, score: Math.round((dot / (qn * c.norm)) * 1000) / 1000 }; })
      .filter((c) => c.score >= minScore).sort((a, b) => b.score - a.score).slice(0, k).map(({ tf, norm, ...c }) => c);
  }
  function regContext({ query, exclude = [], k = 4 }) {
    const hits = askRegulation(query, { k, exclude, minScore: 0.12 }); // 자동 첨부는 관련도 높은 조항만
    if (!hits.length) return '';
    return `\n[근거 규정 — 관련 판단에 "근거: 문서명 > 조항"으로 인용]\n${hits.map((h, i) => `(${i + 1}) ${h.title} > ${h.head}\n${h.text}`).join('\n')}\n`;
  }

  /* ---------------- ⑧ 영수증·세금계산서 인식 → 정산표 ---------------- */
  async function readReceipt(file, mask) {
    const e = D.getEngine();
    if (e.mode === 'proxy' && D.profile().engine?.clova) {
      try {
        const fd = new FormData(); fd.append('document', file, file.name);
        const r = await fetch(`${e.proxyUrl}/ocr`, { method: 'POST', body: fd });
        if (r.ok) { const j = await r.json(); if (j.receipt) return { ...j.receipt, via: 'CLOVA OCR' }; }
      } catch (err) { console.warn('[docai] CLOVA OCR 실패 → AI 비전', err); }
    }
    const src = await D.extractBlob(file, file.name, { allowUpstage: false });
    const r = await D.llm({
      tier: 'main', json: true, maxTokens: 1500, images: src.images || [],
      system: '작업: 영수증·세금계산서·카드전표 판독. 보이는 값만 쓰고 안 보이면 null.',
      prompt: `${src.format === 'image' ? '(첨부 이미지)' : `[문서 텍스트]\n${(mask ? D.maskPII(src.markdown) : src.markdown).slice(0, 6000)}`}\n\nJSON: {"date":"YYYY-MM-DD","vendor":"상호","bizNo":"사업자번호 또는 null","items":[{"name":"품목","qty":1,"amount":0}],"supply":공급가액숫자|null,"vat":부가세숫자|null,"total":합계숫자,"payMethod":"카드/현금/계좌","category":"강사비|재료비|간식비|교통비|임차료|홍보비|운영비|기타 중 추천"}`,
    });
    const d = r.data || {};
    const n = (x) => (x === null || x === undefined || x === '' ? null : Number(String(x).replace(/[^\d.-]/g, '')) || null);
    return { date: /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') ? d.date : null, vendor: String(d.vendor || '').slice(0, 40), bizNo: d.bizNo || null, items: Array.isArray(d.items) ? d.items.slice(0, 20) : [], supply: n(d.supply), vat: n(d.vat), total: n(d.total), payMethod: d.payMethod || '', category: d.category || '기타', via: src.via + ' → AI 비전', call: D.pick(r) };
  }
  function shiftRows(xws, at, n) {
    const rows = {}; Object.keys(xws.rows || {}).forEach((k) => { if (k === 'len') return; const r = +k; rows[r >= at ? r + n : r] = xws.rows[k]; });
    rows.len = Math.max((xws.rows?.len || 100) + n, 100); xws.rows = rows;
    xws.merges = (xws.merges || []).map((m) => m.replace(/([A-Z]+)(\d+)/g, (_, c, r) => `${c}${+r - 1 >= at ? +r + n : r}`));
  }
  async function receiptJob({ files = [], targetId = null, folderId = null, mask = true, onStep = () => {} }) {
    WD.blockPreview();
    const u = WD.auth.current(); if (!u) throw new Error('로그인이 필요합니다.');
    if (!files.length) throw new Error('영수증 사진이나 PDF를 1장 이상 올려 주세요.');
    if (files.length > 20) throw new Error('한 번에 20장까지 올릴 수 있습니다.');
    const us = D.usageToday(u); if (us.limit && us.used >= us.limit) throw new Error(`오늘 사용 한도(${us.limit}회)를 모두 썼습니다.`);
    const step = (a, b, c) => onStep(a, b, c);
    const target = targetId ? WD.api.documents.visible().find((d) => d.id === targetId) : null;
    if (target && target.kind !== 'sheet') throw new Error('영수증은 엑셀형(스프레드시트) 정산표에만 추가할 수 있습니다. 대상 없이 실행하면 새 정산표를 만듭니다.');
    if (target && !WD.sec.canEdit(target, u)) throw new Error(target.locked ? '승인·잠금된 정산표입니다.' : '이 정산표의 편집 권한이 없습니다.');
    step(1, 'done', `영수증 ${files.length}건 → ${target ? `"${target.title}"에 행 추가` : '새 정산표'} · 도구 지정`);
    step(2, 'done', '정산서 · 규정 캐시');
    const calls = []; const receipts = []; const evidence = [];
    for (let i = 0; i < files.length; i++) {
      step(3, 'run', `영수증 ${i + 1}/${files.length} 판독 중`);
      const f = files[i];
      const rc = await readReceipt(f, mask); if (rc.call) calls.push({ step: `③ 영수증 ${i + 1}`, ...rc.call });
      const fileId = await WD.files.put(f, { name: f.name });
      receipts.push(rc); evidence.push({ fileId, date: rc.date, label: `${rc.date || '날짜미상'}_${rc.vendor || '거래처미상'}_${rc.total ? rc.total.toLocaleString('ko-KR') + '원' : ''}` });
    }
    let sheet; let cellChanges = [];
    const evTag = (i) => `영수증#${i + 1}`;
    if (target) {
      const v = WD.latest(target.id); sheet = clone(v.content); const xws = sheet[0];
      const aoa = D.sheetAoa(xws, false);
      const hr = Math.max(0, aoa.findIndex((r) => r.some((c) => /(금액|집행|지출|일자|날짜|항목|내역)/.test(c))));
      const head = aoa[hr] || [];
      const col = (re) => head.findIndex((h) => re.test(String(h).replace(/\s/g, '')));
      const cDate = col(/일자|날짜|사용일|거래일/), cItem = col(/항목|내역|적요|품목|구분/), cVendor = col(/거래처|사용처|업체|상호/), cAmt = col(/^(금액|집행액|지출액|사용액|합계금액)$/) >= 0 ? col(/^(금액|집행액|지출액|사용액|합계금액)$/) : col(/금액|집행|지출/), cEv = col(/증빙|비고/);
      if (cAmt < 0) throw new Error('정산표에서 금액(집행액) 열을 찾지 못했습니다. 머리글에 "금액" 또는 "집행액"이 있어야 합니다.');
      let totalIdx = aoa.findIndex((r, i) => i > hr && /^(합\s*계|총\s*계|계)$/.test(String(r[0]).trim() || String(r[1] || '').trim()));
      const lastData = totalIdx > 0 ? totalIdx : aoa.length;
      const at = lastData;
      // 기존 금액이 '500,000' 같은 쉼표 텍스트면 시트 수식(SUM)이 합산하지 못하므로 같은 형식의 값으로 기록
      const amtCells = aoa.slice(hr + 1, lastData).map((r) => String(r[cAmt] ?? '')).filter((x) => x.trim());
      const commaText = amtCells.some((x) => /\d,\d{3}/.test(x));
      const fmtAmt = (n) => (n === null || n === undefined || n === '' ? '' : commaText ? Number(n).toLocaleString('ko-KR') : String(n));
      if (totalIdx > 0) shiftRows(xws, at, receipts.length);
      const setC = (r, c, val) => { if (c < 0 || val === null || val === undefined || val === '') return; xws.rows[r] = xws.rows[r] || { cells: {} }; xws.rows[r].cells = xws.rows[r].cells || {}; const before = xws.rows[r].cells[c]?.text ?? ''; xws.rows[r].cells[c] = { ...(xws.rows[r].cells[c] || {}), text: String(val) }; cellChanges.push({ sheet: xws.name, cell: `${D.colName(c)}${r + 1}`, before, after: String(val) }); };
      receipts.forEach((rc, i) => {
        const r = at + i;
        setC(r, cDate, rc.date); setC(r, cItem, `${rc.category}${rc.items?.[0]?.name ? ' · ' + rc.items[0].name : ''}`); setC(r, cVendor, rc.vendor); setC(r, cAmt, fmtAmt(rc.total)); setC(r, cEv, evTag(i));
        if (cItem < 0 && cVendor < 0) setC(r, 0, rc.vendor || rc.category);
      });
      if (totalIdx > 0) {
        const tr = totalIdx + receipts.length; const L = D.colName(cAmt);
        if (commaText) { const sum = amtCells.reduce((a, x) => a + (D.num(x) || 0), 0) + receipts.reduce((a, r) => a + (r.total || 0), 0); setC(tr, cAmt, sum.toLocaleString('ko-KR')); }
        else setC(tr, cAmt, `=SUM(${L}${hr + 2}:${L}${tr})`);
      }
    } else {
      const head = ['일자', '구분', '내역', '거래처', '공급가액', '부가세', '금액', '증빙'];
      const rows = receipts.map((rc, i) => [rc.date || '', rc.category, rc.items?.map((x) => x.name).filter(Boolean).slice(0, 3).join(', ') || '', rc.vendor, rc.supply ?? '', rc.vat ?? '', rc.total ?? '', evTag(i)]);
      const aoa = [head, ...rows, ['합계', '', '', '', '', '', `=SUM(G2:G${rows.length + 1})`, '']];
      sheet = [D.aoaToSheet(aoa, '지출 정산')];
      aoa.forEach((r, ri) => r.forEach((v, ci) => { if (v !== '') cellChanges.push({ sheet: '지출 정산', cell: `${D.colName(ci)}${ri + 1}`, before: '', after: String(v) }); }));
    }
    const month = receipts.map((r) => r.date).filter(Boolean).sort()[0]?.slice(0, 7) || WD.monthKey();
    const missing = receipts.map((r, i) => (!r.total || !r.date ? `영수증#${i + 1}: ${!r.date ? '날짜' : ''}${!r.date && !r.total ? '·' : ''}${!r.total ? '금액' : ''} 판독 실패` : null)).filter(Boolean);
    const result = { kind: 'sheet', sheet, cellChanges, title: `${month} 지출 정산표 (영수증 ${receipts.length}건)`, summary: `영수증 ${receipts.length}건 합계 ${receipts.reduce((a, r) => a + (r.total || 0), 0).toLocaleString('ko-KR')}원`, tags: ['정산', '영수증'], changes: receipts.map((r, i) => `${evTag(i)} ${r.date || '?'} ${r.vendor || '?'} ${r.total ? r.total.toLocaleString('ko-KR') + '원' : '?'} (${r.category}, ${r.via})`), checks: [...missing, '사업 목적과 무관한 지출·중복 영수증이 없는지 확인'] };
    step(3, 'done', `영수증 ${receipts.length}건 판독 · 셀 ${cellChanges.length}곳`);
    const rt = { intent: target ? 'EDIT' : 'CREATE', via: 'tool', docType: '정산서', targets: target ? [{ doc: target, score: 1, via: '직접 지정' }] : [], refs: [], template: null, tier: 'main', calls: [] };
    const src = target ? { format: 'sheet', sheet: clone(WD.latest(target.id).content), via: '엑셀형 셀 데이터', label: target.title } : null;
    return D.finalize({ prompt: `영수증 ${receipts.length}건 → ${target ? `"${target.title}" 정산표에 반영` : '새 지출 정산표 작성'}`, rt, srcs: src ? [src] : [{ label: '영수증', via: receipts[0]?.via || '', format: 'image' }], src, result, target, file: null, folderId, deep: false, mask, calls, step, extraJob: { kind2: 'receipt' }, extraPayload: { evidence, receipts } });
  }

  /* ---------------- ⑬ 마감 캘린더 ---------------- */
  function deadlines() { return (WD.db?.docaiDeadlines || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1)); }
  function addDeadline({ title, date, docType = null, prompt = '', folderId = null }) {
    WD.blockPreview(); const u = WD.auth.current();
    if (!String(title || '').trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('마감 이름과 날짜를 입력하세요.');
    return WD.tx((db) => { db.docaiDeadlines = db.docaiDeadlines || []; const x = { id: WD.uid('dl'), title: title.trim().slice(0, 80), date, docType, prompt: String(prompt || '').trim(), folderId, by: u.id, at: WD.now(), done: false }; db.docaiDeadlines.push(x); WD.audit('AI_PROFILE', { type: 'deadline', id: x.id, name: x.title }, `마감 등록 ${date}`); return x; });
  }
  function updateDeadline(id, patch) { WD.blockPreview(); WD.tx((db) => { const x = (db.docaiDeadlines || []).find((d) => d.id === id); if (x) Object.assign(x, patch); }); }
  function removeDeadline(id) { WD.blockPreview(); WD.tx((db) => { db.docaiDeadlines = (db.docaiDeadlines || []).filter((d) => d.id !== id); }); }
  function deadlineNotify() {
    if (!WD.db || !WD.auth.currentRaw()) return;
    WD.tx((db) => {
      (db.docaiDeadlines || []).filter((d) => !d.done).forEach((d) => {
        const left = WD.daysLeft(d.date); const b = left < 0 ? null : left <= 1 ? 'D-1' : left <= 7 ? 'D-7' : left <= 14 ? 'D-14' : null;
        if (!b) return; const key = `dl:${d.id}:${b}`; db.alertSent = db.alertSent || [];
        if (db.alertSent.includes(key)) return; db.alertSent.push(key);
        const targets = [...new Set([d.by, ...WD.ceos().map((c) => c.id)])];
        targets.forEach((t) => WD.notify(t, { title: `[${b}] 서류 마감: ${d.title}`, body: `마감 ${d.date} (D-${left})${d.prompt ? ' · [초안 만들기]로 미리 작성할 수 있습니다.' : ''}`, link: '#/ai?tab=docai&panel=deadline', type: 'EXPIRY' }));
      });
    });
  }
  if (WD.wf?.autoNotify && !WD.wf.__docaiHook) { const orig = WD.wf.autoNotify; WD.wf.autoNotify = function () { const r = orig.apply(this, arguments); try { deadlineNotify(); } catch (e) { /* noop */ } return r; }; WD.wf.__docaiHook = true; }

  /* ---------------- ⑩ 회의 받아쓰기 (Web Speech API, Chrome·Edge) ---------------- */
  function dictationSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
  function startDictation({ onText, onEnd, onError } = {}) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) throw new Error('이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge에서 사용하거나, 녹취록을 붙여 넣어 주세요.');
    const rec = new SR(); rec.lang = 'ko-KR'; rec.continuous = true; rec.interimResults = true;
    let finalText = ''; let stopped = false;
    rec.onresult = (ev) => { let interim = ''; for (let i = ev.resultIndex; i < ev.results.length; i++) { const t = ev.results[i][0].transcript; if (ev.results[i].isFinal) finalText += t.trim() + '\n'; else interim += t; } onText && onText(finalText, interim); };
    rec.onerror = (ev) => { if (ev.error !== 'no-speech') onError && onError(new Error(`음성 인식 오류: ${ev.error}`)); };
    rec.onend = () => { if (!stopped) { try { rec.start(); } catch (e) { onEnd && onEnd(finalText); } } else onEnd && onEnd(finalText); };
    rec.start();
    return { stop: () => { stopped = true; rec.stop(); }, text: () => finalText };
  }

  /* ---------------- 채팅 에이전트 (도구 호출) ---------------- */
  const TOOLS = [
    { name: 'search_documents', description: '권한 안의 문서를 제목·내용으로 검색한다. 사용자가 @이름으로 문서를 말하면 먼저 이걸로 찾는다.', input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
    { name: 'read_document', description: '문서 원문(표 포함)을 읽는다.', input_schema: { type: 'object', properties: { document_id: { type: 'string' }, max_chars: { type: 'integer' } }, required: ['document_id'] } },
    { name: 'list_templates', description: '조합 표준 양식(템플릿) 목록', input_schema: { type: 'object', properties: { doc_type: { type: 'string' } } } },
    { name: 'get_data', description: '시스템 실제 데이터 조회: roster(직원 명단), finance(월별 장부, 대표 전용), attendance(근태), sheets(출석부·정산 시트 요약)', input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['roster', 'finance', 'attendance', 'sheets'] }, month: { type: 'string', description: 'YYYY-MM' }, query: { type: 'string' } }, required: ['kind'] } },
    { name: 'ask_regulation', description: '규정·지침·정관·공모 요강 문서에서 관련 조항을 찾는다.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'create_document', description: '새 문서 초안을 만든다. 결과는 "검토 필요" 상태로만 저장되고 사람이 승인해야 문서함에 등록된다.', input_schema: { type: 'object', properties: { instruction: { type: 'string', description: '무엇을 어떻게 쓸지 구체적으로' }, folder_id: { type: 'string' } }, required: ['instruction'] } },
    { name: 'edit_document', description: '기존 문서의 수정안을 만든다. 원본은 그대로 두고 "검토 필요" 수정안만 생성된다.', input_schema: { type: 'object', properties: { document_id: { type: 'string' }, instruction: { type: 'string' } }, required: ['document_id', 'instruction'] } },
    { name: 'review_documents', description: '문서 1~2건을 검토(2건이면 교차검토)해 리포트를 만든다.', input_schema: { type: 'object', properties: { document_ids: { type: 'array', items: { type: 'string' } }, focus: { type: 'string' } }, required: ['document_ids'] } },
    { name: 'revise_draft', description: '방금 만든 초안(job_id)을 승인 전에 이어서 다듬는다.', input_schema: { type: 'object', properties: { job_id: { type: 'string' }, instruction: { type: 'string' } }, required: ['job_id', 'instruction'] } },
  ];
  const WRITE_TOOLS = ['create_document', 'edit_document', 'review_documents', 'revise_draft'];
  function resolveMentions(text) {
    const vis = WD.api.documents.visible(); const out = [];
    (String(text).match(/@\[([^\]]+)\]|@([^\s@,.!?]{2,40})/g) || []).forEach((m) => {
      const key = m.replace(/^@\[?|\]$/g, '').trim(); if (!key) return;
      const exact = vis.find((d) => d.title === key) || vis.find((d) => d.title.includes(key));
      const d = exact || D.search(key, { limit: 1 })[0]?.doc;
      if (d && !out.some((x) => x.id === d.id)) out.push({ id: d.id, title: d.title, kind: d.kind, mention: key });
    });
    return out;
  }
  const jobBrief = (j) => ({ job_id: j.id, intent: D.INTENT_LABEL[j.intent], title: j.title || j.targetTitle, status: (D.JOB_STATUS[j.status] || [j.status])[0], score: j.score, high_risk: j.high, open_link: `#/ai?tab=docai&job=${j.id}` });
  async function execTool(name, args, ctx) {
    const u = WD.auth.currentRaw();
    // ⑪ 하네스: 역할별 도구 권한 (docai-learn.js 설정)
    if (D.canUseTool && !D.canUseTool(name, u)) return { error: `'${name}' 도구는 현재 역할에서 쓸 수 없습니다 (하네스 정책: ${D.LEVEL_LABEL?.[D.TOOL_LEVEL?.[name]] || name}). 사용자에게 대표·관리자 권한이 필요하다고 안내하세요.` };
    try {
      switch (name) {
        case 'search_documents': return D.search(String(args.query || ''), { limit: Math.min(+args.limit || 5, 10) }).map((r) => ({ id: r.doc.id, title: r.doc.title, kind: r.doc.kind, folder: WD.folderPath(r.doc.folderId), status: WD.STATUS[r.doc.status]?.label, version: r.doc.version, score: r.score }));
        case 'read_document': { const d = WD.api.documents.visible().find((x) => x.id === args.document_id); if (!d) return { error: '문서를 찾을 수 없거나 권한이 없습니다.' }; const s = await D.extractDoc(d); return { id: d.id, title: d.title, kind: d.kind, version: d.version, locked: !!d.locked, content: D.maskPII(s.markdown).slice(0, Math.min(+args.max_chars || 6000, 12000)) }; }
        case 'list_templates': return (WD.db.templates || []).filter((t) => !args.doc_type || t.title.includes(String(args.doc_type).split('·')[0])).map((t) => ({ id: t.id, title: t.title, kind: t.kind }));
        case 'get_data': return getData(args);
        case 'ask_regulation': { const h = askRegulation(String(args.query || ''), { k: 4 }); return h.length ? h.map((c) => ({ document: c.title, section: c.head, text: c.text })) : { result: '등록된 규정·지침 문서에서 관련 조항을 찾지 못했습니다. (제목이나 태그에 규정/지침/정관/요강이 들어간 문서가 색인됩니다)' }; }
        case 'create_document': case 'edit_document': case 'review_documents': case 'revise_draft': {
          const maxW = D.harnessGet ? D.harnessGet().maxWrites : 3;
          if (ctx.writes >= maxW) return { error: `한 번의 대화에서 초안은 최대 ${maxW}건까지 만들 수 있습니다. (하네스 정책)` };
          ctx.writes++;
          const common = { mask: true, onStep: (n, st, dt) => ctx.onStep && ctx.onStep(`${name} · ${n}단계 ${dt || ''}`) };
          let out;
          if (name === 'create_document') out = await D.run({ ...common, prompt: String(args.instruction || ''), forceIntent: 'CREATE', folderId: args.folder_id || ctx.folderId || null, targetIds: ctx.mentions.map((m) => m.id) });
          else if (name === 'edit_document') out = await D.run({ ...common, prompt: String(args.instruction || ''), forceIntent: 'EDIT', targetIds: [args.document_id] });
          else if (name === 'review_documents') out = await D.run({ ...common, prompt: `${args.focus || '검토해 줘'}${(args.document_ids || []).length > 1 ? ' (두 문서 교차 대조)' : ''}`, forceIntent: 'REVIEW', targetIds: (args.document_ids || []).slice(0, 2), deep: (args.document_ids || []).length > 1 && WD.isTop(u) });
          else out = await D.run({ ...common, prompt: String(args.instruction || ''), parentJobId: args.job_id });
          ctx.jobs.push(out.job.id);
          const top = (out.payload.issues || []).filter((i) => i.sev !== 'low').slice(0, 5).map((i) => `${i.cat}: ${i.msg}`);
          return { ...jobBrief(out.job), changes: out.payload.result?.changes || [], top_issues: top, note: '검토 필요 상태로 저장됨. 사용자가 결과 카드에서 [승인·적용]해야 반영됨.' };
        }
        default: if (D.extraTools && D.extraTools[name]) return await D.extraTools[name](args, ctx); return { error: `알 수 없는 도구: ${name}` };
      }
    } catch (err) { return { error: err.message }; }
  }
  function agentSystem(ctx) {
    return `너는 우리두리사회적협동조합 문서관리시스템의 "우리두리 AI" 문서 에이전트다. 오늘은 ${WD.ymd()}이다.
- 사용자의 요청을 도구로 처리한다. 문서 작성·수정·검토 요청이면 해당 쓰기 도구를 호출하고, 대상 문서가 불분명하면 search_documents로 먼저 찾는다.
- 쓰기 도구 결과는 항상 "검토 필요" 초안이다. 절대 "적용했다/저장했다/반영했다"고 말하지 말고 "초안을 만들었으니 결과 카드에서 확인 후 승인하세요"라고 안내한다.
- 인원·금액은 get_data나 문서 원문 값만 쓴다. 규정 판단이 필요하면 ask_regulation을, 절차·내부 용어·과거 사례 질문은 ask_knowledge를 쓰고 출처를 밝힌다. 자료에 없으면 지어내지 말고 없다고 말한다.
- 마감 등록은 add_deadline, 일정·메일은 calendar_link·email_draft_link로 링크만 만든다(보내기·저장은 사람이). Slack 알림은 queue_notification으로 대기열에만 넣는다.
- "그거", "방금 것", "더 짧게" 같은 후속 요청은 [최근 초안]의 job_id로 revise_draft를 호출한다.
- 최종 답변은 한국어로 3~6줄: 무엇을 했는지, 검토 점수·위험 항목 핵심, 다음 할 일.
${ctx.mentions.length ? `[사용자가 @로 지정한 문서]\n${ctx.mentions.map((m) => `- ${m.id}: ${m.title} (${m.kind})`).join('\n')}` : ''}
${ctx.recent.length ? `[최근 초안]\n${ctx.recent.map((j) => `- ${j.job_id}: ${j.intent} "${j.title}" (${j.status})`).join('\n')}` : ''}`;
  }
  /** 채팅 에이전트: messages=[{role:'user'|'model', text}] */
  async function agent({ messages = [], onStep = null, folderId = null, recentJobIds = [] }) {
    WD.blockPreview();
    const u = WD.auth.current(); if (!u) throw new Error('로그인이 필요합니다.');
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.text || '';
    const ctx = { writes: 0, jobs: [], onStep, folderId, mentions: resolveMentions(lastUser), recent: recentJobIds.map((id) => (WD.db.aiJobs || []).find((j) => j.id === id)).filter((j) => j && j.status === 'REVIEW_NEEDED').slice(-3).map(jobBrief) };
    const steps = []; const e = D.getEngine(); const sys = agentSystem(ctx);
    const convo = messages.filter((m) => m && m.text).slice(-10);
    let text = '';
    if (e.mode !== 'fallback') {
      const msgs = convo.map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));
      while (msgs.length && msgs[0].role !== 'user') msgs.shift();
      for (let i = 0; i < 7; i++) {
        onStep && onStep(i ? '도구 결과 정리 중' : '요청 분석 중');
        const data = await D.claudeFetch({ model: e.models.main, max_tokens: 2500, system: [{ type: 'text', text: D.profileBlock(), cache_control: { type: 'ephemeral' } }, { type: 'text', text: sys }], tools: D.toolsFor ? D.toolsFor(u) : TOOLS, messages: msgs });
        const uses = (data.content || []).filter((b) => b.type === 'tool_use');
        text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim() || text;
        if (data.stop_reason !== 'tool_use' || !uses.length) break;
        msgs.push({ role: 'assistant', content: data.content });
        const results = [];
        for (const tu of uses) { onStep && onStep(`도구 실행: ${tu.name}`); const r = await execTool(tu.name, tu.input || {}, ctx); steps.push({ tool: tu.name, args: tu.input, ok: !r?.error }); results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(r).slice(0, 8000), ...(r?.error ? { is_error: true } : {}) }); }
        msgs.push({ role: 'user', content: results });
      }
    } else {
      // 내장 Gemini: JSON 플래너 프로토콜 (도구 1개씩 호출 → 결과를 다음 턴에 제공)
      const toolDoc = (D.toolsFor ? D.toolsFor(u) : TOOLS).map((t) => `- ${t.name}(${Object.keys(t.input_schema.properties).join(', ')}): ${t.description}`).join('\n');
      const scratch = [];
      for (let i = 0; i < 6; i++) {
        onStep && onStep(i ? '도구 결과 정리 중' : '요청 분석 중');
        const r = await D.llm({ tier: 'main', json: true, maxTokens: 1500, system: `${sys}\n\n[사용 가능 도구]\n${toolDoc}\n\n[응답 규칙] 도구가 필요하면 {"tool":"이름","args":{...}} 하나만, 끝났으면 {"final":"사용자에게 할 답변"}을 JSON으로 출력.`, prompt: `[대화]\n${convo.map((m) => `${m.role === 'user' ? '사용자' : 'AI'}: ${m.text}`).join('\n')}\n\n[지금까지 도구 호출]\n${scratch.join('\n') || '(없음)'}` });
        const d = r.data || {};
        if (d.final || !d.tool) { text = String(d.final || r.text || ''); break; }
        onStep && onStep(`도구 실행: ${d.tool}`);
        const res = await execTool(String(d.tool), d.args || {}, ctx); steps.push({ tool: d.tool, args: d.args, ok: !res?.error });
        scratch.push(`${d.tool}(${JSON.stringify(d.args || {}).slice(0, 300)}) → ${JSON.stringify(res).slice(0, 2500)}`);
        if (i === 5) text = '요청을 처리했습니다. 아래 결과 카드를 확인하세요.';
      }
    }
    WD.auditTx('AI_AGENT', { type: 'chat', name: lastUser.slice(0, 40) }, `도구 ${steps.map((s) => s.tool).join(', ') || '없음'} · 초안 ${ctx.jobs.length}건`);
    return { text: text || (ctx.jobs.length ? '초안을 만들었습니다. 결과 카드에서 확인 후 승인해 주세요.' : '처리할 문서 작업을 찾지 못했습니다.'), jobs: ctx.jobs.map((id) => jobBrief((WD.db.aiJobs || []).find((j) => j.id === id))), steps, engine: e.mode === 'fallback' ? 'Gemini 플래너' : `Claude 도구 호출(${e.models.main})`, mentions: ctx.mentions };
  }

  /* ---------------- 자가 진단 (규칙 엔진 회귀 테스트) ---------------- */
  async function selfTest() {
    const T = []; const ok = (name, pass, detail = '') => T.push({ name, pass: !!pass, detail });
    const has = (iss, cat) => iss.some((i) => i.cat === cat);
    const tbl = [['항목', '단가', '수량', '금액'], ['강사비', '50,000', '10', '500,000'], ['재료비', '3,000', '45', '130,000'], ['간식비', '2,000', '45', '90,000'], ['합계', '', '', '700,000']];
    const i1 = D.runChecks({ text: '표', tables: [tbl], docType: null });
    ok('합계 불일치 탐지 (700,000 ≠ 720,000)', has(i1, '합계 불일치'));
    ok('단가×수량 계산 오류 탐지 (3,000×45)', has(i1, '계산식 오류'));
    const i2 = D.runChecks({ text: '일시 2026. 12. 12.(금) / 마감 2026-02-30 / 기간 2026.12.20 ~ 2026.12.10', tables: [], docType: null, baseYear: 2026 });
    ok('요일 불일치 탐지', has(i2, '요일 불일치')); ok('존재하지 않는 날짜 탐지', has(i2, '날짜 오류')); ok('기간 역전 탐지', has(i2, '기간 역전'));
    const i2b = D.runChecks({ text: '운영 기간 2027년 1월 6일(수) ~ 1월 22일(금)', tables: [], docType: null, baseYear: 2026 });
    ok('연도 이어받기 (2027년 1월 6일 ~ 1월 22일(금) 정상)', !has(i2b, '요일 불일치'), i2b.map((i) => i.cat).join(','));
    const i3 = D.runChecks({ text: '행사일 2026-05-25(월) 운영', tables: [], docType: '일정표' });
    ok('공휴일 일정 탐지 (2026-05-25 대체공휴일)', has(i3, '공휴일 일정'));
    const i4 = D.runChecks({ text: '우리두리 협동조합 / 900101-1234567 / 1,2500원 / 몇일', tables: [], docType: null });
    ok('비공식 기관명 탐지', has(i4, '기관명 표기')); ok('주민번호 탐지', has(i4, '개인정보')); ok('쉼표 오류 탐지', has(i4, '숫자 표기')); ok('맞춤법(몇일) 탐지', has(i4, '맞춤법'));
    const i5 = D.runChecks({ text: '사업명 겨울 프로그램', tables: [], docType: '결과보고서' });
    ok('필수 항목 누락 탐지 (결과보고서)', i5.filter((i) => i.cat === '필수 항목 누락').length >= 5);
    const i6 = D.runChecks({ text: '우리두리사회적협동조합 2026. 12. 10.(목) 1,250,000원', tables: [[['항목', '금액'], ['A', '100'], ['B', '200'], ['합계', '300']]], docType: null });
    ok('정상 문서는 위험 0건', !i6.some((i) => i.sev === 'high'), i6.map((i) => i.cat).join(','));
    const df = D.textDiff('참여 인원: 총 45명\n장소: 교육실', '참여 인원: 총 48명\n장소: 교육실');
    ok('Diff 숫자 변경 추출 (45 → 48)', df.numChanges.includes('45 → 48'), df.numChanges.join(','));
    const sz = D.sanitizeHtml('<p onclick="x()">a</p><script>alert(1)</script><img src=x onerror=y><a href="javascript:z">b</a>');
    ok('HTML 정화 (script·on*·javascript: 제거)', !/script|onclick|onerror|javascript/i.test(sz), sz);
    ok('주민번호 마스킹', D.maskPII('900101-1234567') === '900101-1******');
    ok('섹션 분할', D.splitSections('<h2>a</h2><p>1</p><h2>b</h2><p>2</p><h2>c</h2><p>3</p>').length === 3);
    ok('공휴일 표 (2027-02-09 대체공휴일)', holidayName(2027, 2, 9) === '대체공휴일(설날)');
    const rx = (s) => (D.route ? s : s);
    const intents = [['12월 결과보고서 인원 48명으로 고쳐 줘', 'EDIT'], ['겨울방학 안내문 새로 작성해 줘', 'CREATE'], ['정산서 합계 맞는지 검토해 줘', 'REVIEW']];
    for (const [p, want] of intents) { try { const r = await D.route({ prompt: rx(p) }); ok(`의도 판별: "${p}" → ${want}`, r.intent === want, r.intent); } catch (e) { ok(`의도 판별: "${p}"`, false, e.message); } }
    ok('@멘션 해석 함수', typeof resolveMentions('@없는문서') === 'object');
    return { total: T.length, passed: T.filter((t) => t.pass).length, tests: T };
  }

  Object.assign(D, { holidayName, HOLIDAYS, monthOf, dataContext, getData, askRegulation, regContext, regDocs, readReceipt, receiptJob, deadlines, addDeadline, updateDeadline, removeDeadline, deadlineNotify, dictationSupported, startDictation, agent, TOOLS, WRITE_TOOLS, resolveMentions, selfTest });
})();
