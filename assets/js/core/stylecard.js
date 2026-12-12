/* =========================================================================
 * 서식 학습 (WD.style) — 기존 문서·양식 파일에서 "스타일 카드"를 뽑아 내보내기에 적용
 *  - 입력: DOCX / XLSX / HWPX 양식 파일, 또는 DMS 문서(HTML)
 *  - 카드: 용지·여백, 제목/소제목/본문/표머리/표본문 글꼴·크기·굵기·색, 표 테두리색·머리 음영, 줄간격, 정렬, 고정 문구
 *  - 저장: 이 브라우저 localStorage `wd_style_cards` (카드만, 개인정보·원본 파일 없음)
 *  - 적용: WD.fmtx(PDF·HWPX·DOCX·XLSX)가 WD.style.theme(model)로 문서 종류에 맞는 카드를 받아 씀
 *  - [스테이징 · 미검증] 2026-12-13 포크 작성, 아직 main 미반영
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const KEY = 'wd_style_cards';
  const JSZIP = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  const KINDS = ['공문', '안내문', '보고서', '회의록', '계약서', '정산표', '기타'];

  /* 기본 테마 = 지금까지 하드코딩돼 있던 값(카드 없을 때 기존 결과와 똑같게) */
  const DEFAULT = Object.freeze({
    page: { size: 'A4', marginMm: { top: 25, right: 20, bottom: 25, left: 20 } },
    font: { family: 'Malgun Gothic', eastAsia: '맑은 고딕' },
    title: { size: 16, bold: true, color: '000000', align: 'center' },
    h2: { size: 12, bold: true, color: '000000' },
    body: { size: 11, bold: false, color: '000000', lineSpacing: 1.5 },
    th: { size: 10, bold: true, color: '000000', fill: 'E8EEF5' },
    td: { size: 10, color: '000000' },
    table: { border: '808080', totalFill: 'F5F5F5' },
    fixed: [],
  });

  const hex = (v) => { const s = String(v || '').replace(/^#/, '').replace(/^FF(?=[0-9A-F]{6}$)/i, '').toUpperCase(); return /^[0-9A-F]{6}$/.test(s) ? s : ''; };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const merge = (base, over) => { const out = clone(base); for (const k of Object.keys(over || {})) { const v = over[k]; if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') out[k] = merge(out[k], v); else if (v !== undefined && v !== '' && v !== null) out[k] = v; } return out; };
  const attr = (xml, name) => { const m = String(xml || '').match(new RegExp(`${name}="([^"]*)"`)); return m ? m[1] : ''; };

  /* ---------- 저장소 ---------- */
  function list() { try { return JSON.parse(localStorage.getItem(KEY) || '[]') || []; } catch (e) { return []; } }
  function saveAll(cards) { localStorage.setItem(KEY, JSON.stringify(cards.slice(0, 40))); }
  function save(card) {
    const cards = list().filter((c) => c.id !== card.id);
    if (card.isDefault) cards.forEach((c) => { if (c.kind === card.kind) c.isDefault = false; });
    cards.unshift(card); saveAll(cards);
    try { WD.audit && WD.audit('STYLE_CARD_SAVE', { id: card.id, kind: card.kind, from: card.source && card.source.type }); } catch (e) { /* 무시 */ }
    return card;
  }
  function remove(id) { saveAll(list().filter((c) => c.id !== id)); }
  function setDefault(id) { const cards = list(); const t = cards.find((c) => c.id === id); if (!t) return; cards.forEach((c) => { if (c.kind === t.kind) c.isDefault = c.id === id; }); saveAll(cards); }
  function enabled() { return localStorage.getItem(KEY + '_off') !== '1'; }
  function setEnabled(on) { if (on) localStorage.removeItem(KEY + '_off'); else localStorage.setItem(KEY + '_off', '1'); }

  /* ---------- 문서 종류 추정 ---------- */
  function guessKind(title, text) {
    // 제목만으로 분명하면 제목이 우선 (본문의 흔한 조사 "을 " 때문에 계약서로 오판하던 문제)
    if (text !== undefined && title) { const byTitle = guessKind(title); if (['보고서', '회의록', '계약서', '정산표'].includes(byTitle)) return byTitle; }
    const s = `${title || ''} ${String(text || '').slice(0, 600)}`;
    if (/정산|영수증|지출|예산|합\s*계|금액/.test(s) && /표|정산|영수증/.test(s)) return '정산표';
    if (/계약서|계약 기간|(^|\s)갑\s*[:：(（]|(^|\s)을\s*[:：(（]|위촉/.test(s)) return '계약서';
    if (/회의록|참석자|안건|결정 사항/.test(s)) return '회의록';
    if (/보고서|결과 보고|실적/.test(s)) return '보고서';
    if (/수신|참조|시행일자|문서번호|발신/.test(s)) return '공문';
    if (/안내|모집|초대|알림/.test(s)) return '안내문';
    return '기타';
  }

  /* ---------- 추출: DOCX ---------- */
  async function fromDocx(zip) {
    const doc = await zip.file('word/document.xml')?.async('string') || '';
    const styles = await zip.file('word/styles.xml')?.async('string') || '';
    const card = {};
    const tag = (x, t) => (String(x || '').match(new RegExp('<w:' + t + '(?:\\s[^>]*)?\\/?>')) || [''])[0];
    /* rPr 조각 → {size,bold,color,family,eastAsia} (없는 값은 생략) */
    const rp = (x) => {
      const o = {}; x = String(x || '');
      const sz = attr(tag(x, 'sz'), 'w:val'); if (sz) o.size = +sz / 2;
      const b = tag(x, 'b'); if (b) o.bold = !/w:val="(0|false|off)"/.test(b);
      const col = hex(attr(tag(x, 'color'), 'w:val')); if (col) o.color = col;
      const f = tag(x, 'rFonts'); if (f) { const fam = attr(f, 'w:ascii') || attr(f, 'w:hAnsi'); const ea = attr(f, 'w:eastAsia'); if (fam) o.family = fam; if (ea) o.eastAsia = ea; }
      return o;
    };
    const rPrOf = (x) => (String(x || '').match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || [])[1] || '';
    const def = rp(rPrOf((styles.match(/<w:rPrDefault>[\s\S]*?<\/w:rPrDefault>/) || [''])[0]));
    /* 스타일 표(basedOn 상속) */
    const st = {}; let defPStyle = '';
    (styles.match(/<w:style [\s\S]*?<\/w:style>/g) || []).forEach((s) => {
      const head = (s.match(/<w:style [^>]*>/) || [''])[0]; const id = attr(head, 'w:styleId');
      st[id] = { r: rp(rPrOf(s)), based: attr(tag(s, 'basedOn'), 'w:val'), name: attr(tag(s, 'name'), 'w:val') };
      if (attr(head, 'w:type') === 'paragraph' && /w:default="1"/.test(head)) defPStyle = id;
    });
    const styleR = (id, d) => { const s = st[id]; if (!s || (d || 0) > 8) return {}; return { ...styleR(s.based, (d || 0) + 1), ...s.r }; };
    /* 단락 분석: 단락 스타일 → run 스타일 → run 직접 서식 순서로 덮어씀 */
    const para = (p) => {
      const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
      const ps = attr(tag(pPr, 'pStyle'), 'w:val') || defPStyle;
      const base = { ...def, ...styleR(ps) };
      const runs = (p.match(/<w:r[ >][\s\S]*?<\/w:r>/g) || []).map((r) => {
        const rPr = rPrOf(r); const o = { ...base, ...styleR(attr(tag(rPr, 'rStyle'), 'w:val')), ...rp(rPr) };
        o.len = (r.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g) || []).join('').replace(/<[^>]+>/g, '').length; return o;
      }).filter((r) => r.len > 0);
      const main = runs.slice().sort((a, b) => b.len - a.len)[0] || base;
      const ln = attr((pPr.match(/<w:spacing[^>]*>/) || [''])[0], 'w:line');
      return { ps, name: (st[ps] || {}).name || '', runs, main, len: runs.reduce((s, r) => s + r.len, 0), align: attr(tag(pPr, 'jc'), 'w:val'), line: ln ? Math.round((+ln / 240) * 100) / 100 : 0, text: (p.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('') };
    };
    const out = (r) => ({ size: r.size || 11, bold: !!r.bold, color: r.color || '000000' });
    /* 같은 모양(크기·굵기·색) 중 글자 수가 가장 많은 것 */
    const dominant = (runs) => { const m = {}; runs.forEach((r) => { const k = [r.size || 11, !!r.bold, r.color || '000000'].join('|'); m[k] = m[k] || { r, n: 0 }; m[k].n += r.len; }); const best = Object.values(m).sort((a, b) => b.n - a.n)[0]; return best ? best.r : null; };
    const pgMar = doc.match(/<w:pgMar[^>]*>/);
    if (pgMar) { const tw = (n) => Math.round((+attr(pgMar[0], n) || 0) / 56.7); card.page = { size: 'A4', marginMm: { top: tw('w:top'), right: tw('w:right'), bottom: tw('w:bottom'), left: tw('w:left') } }; }
    const bodyXml = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '');
    const paras = (bodyXml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map(para).filter((p) => p.len > 0);
    /* 제목: Title/Heading1/제목 스타일 → 앞 3단락 중 가장 큰 글자 → 첫 단락 */
    let ti = paras.findIndex((p) => /^(title|heading 1|제목\s*1?)$/i.test(p.name) || /^(Title|Heading1)$/i.test(p.ps));
    if (ti < 0 && paras.length) { ti = 0; paras.slice(0, 3).forEach((p, i) => { if ((p.main.size || 0) > (paras[ti].main.size || 0)) ti = i; }); }
    const tp = paras[ti];
    if (tp) { card.title = out(tp.main); card.title.align = tp.align === 'center' ? 'center' : 'left'; }
    const rest = paras.filter((p, i) => i !== ti);
    const h2 = rest.find((p) => /heading 2|제목\s*2/i.test(p.name)) || rest.find((p) => p.main.bold && p.len <= 60); if (h2) card.h2 = out(h2.main);
    const bodyRuns = [].concat(...rest.filter((p) => !p.main.bold).map((p) => p.runs.filter((r) => !r.bold)));
    const bd = dominant(bodyRuns);
    if (bd) { card.body = out(bd); const lp = rest.find((p) => p.line && p.runs.includes(bd)); if (lp) card.body.lineSpacing = lp.line; }
    /* 글꼴: 기본값 → 본문에서 가장 많이 쓰인 run 글꼴 */
    const fRun = bodyRuns.filter((r) => r.family || r.eastAsia).sort((a, b) => b.len - a.len)[0] || def;
    if (fRun.family || fRun.eastAsia) card.font = { family: fRun.family || fRun.eastAsia, eastAsia: fRun.eastAsia || fRun.family };
    const tbl = (doc.match(/<w:tbl>[\s\S]*?<\/w:tbl>/) || [])[0];
    if (tbl) {
      const rows = tbl.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || [];
      const rowRuns = (row) => [].concat(...(row.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map((p) => para(p).runs));
      const fill = (x) => { const f = (String(x).match(/<w:shd [^>]*w:fill="([0-9A-Fa-f]{6})"/) || [])[1]; return hex(f); };
      if (rows[0]) { const r = dominant(rowRuns(rows[0])); card.th = { ...out(r || {}), fill: fill(rows[0]) }; }
      if (rows[1]) { const r = dominant(rowRuns(rows[1])); if (r) card.td = out(r); }
      const bc = (tbl.match(/<w:(top|insideH)[^>]*w:color="([0-9A-Fa-f]{6})"/) || [])[2];
      card.table = { border: hex(bc) };
    }
    card.fixed = fixedLines(paras.map((p) => p.text));
    return card;
  }

  /* ---------- 추출: XLSX (첫 시트 1·2행) ---------- */
  async function fromXlsx(zip) {
    const styles = await zip.file('xl/styles.xml')?.async('string') || '';
    const sheet = await zip.file('xl/worksheets/sheet1.xml')?.async('string') || '';
    const fonts = (styles.match(/<fonts[\s\S]*?<\/fonts>/) || [''])[0].match(/<font>[\s\S]*?<\/font>|<font\/>/g) || [];
    const fills = (styles.match(/<fills[\s\S]*?<\/fills>/) || [''])[0].match(/<fill>[\s\S]*?<\/fill>/g) || [];
    const borders = (styles.match(/<borders[\s\S]*?<\/borders>/) || [''])[0].match(/<border[ >][\s\S]*?<\/border>/g) || [];
    const xfs = (styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/) || [''])[0].match(/<xf [^>]*\/?>/g) || [];
    const font = (i) => { const f = fonts[i] || ''; return { family: attr((f.match(/<name [^>]*>/) || [''])[0], 'val'), size: +attr((f.match(/<sz [^>]*>/) || [''])[0], 'val') || 11, bold: /<b\/>/.test(f), color: hex(attr((f.match(/<color [^>]*>/) || [''])[0], 'rgb')) || '000000' }; };
    const fill = (i) => hex(attr(((fills[i] || '').match(/<fgColor [^>]*>/) || [''])[0], 'rgb'));
    const cellStyle = (row) => { const c = (sheet.match(new RegExp(`<row [^>]*r="${row}"[\\s\\S]*?</row>`)) || [''])[0].match(/<c [^>]*s="(\d+)"/); const xf = c ? xfs[+c[1]] || '' : ''; return { font: font(+attr(xf, 'fontId') || 0), fill: fill(+attr(xf, 'fillId') || 0), border: borders[+attr(xf, 'borderId') || 0] || '' }; };
    const h = cellStyle(1), d = cellStyle(2);
    const fam = h.font.family || d.font.family;
    return {
      font: fam ? { family: fam, eastAsia: fam } : undefined,
      th: { size: h.font.size, bold: h.font.bold, color: h.font.color, fill: h.fill },
      td: { size: d.font.size, color: d.font.color },
      table: { border: hex(attr((h.border.match(/<color [^>]*>/) || [''])[0], 'rgb')) },
    };
  }

  /* ---------- 추출: HWPX ---------- */
  async function fromHwpx(zip) {
    const head = await zip.file('Contents/header.xml')?.async('string') || '';
    const sec = await zip.file('Contents/section0.xml')?.async('string') || '';
    const charPr = {}; (head.match(/<hh:charPr [\s\S]*?<\/hh:charPr>/g) || []).forEach((c) => { charPr[attr(c, 'id')] = { size: (+attr(c, 'height') || 1000) / 100, bold: /<hh:bold\/>/.test(c), color: hex(attr(c, 'textColor')) || '000000' }; });
    const bfill = {}; (head.match(/<hh:borderFill [\s\S]*?<\/hh:borderFill>/g) || []).forEach((b) => { bfill[attr(b, 'id')] = { fill: hex(attr((b.match(/<hc:winBrush [^>]*>/) || [''])[0], 'faceColor')), border: hex(attr((b.match(/<hh:topBorder [^>]*>/) || [''])[0], 'color')) }; });
    const fontFace = attr((head.match(/<hh:fontface lang="HANGUL"[\s\S]*?<hh:font [^>]*>/) || [''])[0].match(/<hh:font [^>]*>/)?.[0] || '', 'face');
    const noTbl = sec.replace(/<hp:tbl[\s\S]*?<\/hp:tbl>/g, '');
    const runs = (noTbl.match(/<hp:run [^>]*>[\s\S]*?<\/hp:run>/g) || []).filter((r) => /<hp:t(?:\s[^>]*)?>[^<]+/.test(r)).map((r) => attr(r, 'charPrIDRef')).filter(Boolean);
    const card = { font: fontFace ? { family: fontFace, eastAsia: fontFace } : undefined };
    if (runs[0]) card.title = { ...charPr[runs[0]], align: 'center' };
    const h2id = runs.slice(1).find((id) => charPr[id] && charPr[id].bold); if (h2id) card.h2 = charPr[h2id];
    const bid = runs.slice(1).find((id) => charPr[id] && !charPr[id].bold); if (bid) card.body = charPr[bid];
    const tcs = sec.match(/<hp:tc [\s\S]*?<\/hp:tc>/g) || [];
    const headTc = tcs.find((t) => attr(t, 'header') === '1') || tcs[0]; const bodyTc = tcs.find((t) => attr(t, 'header') !== '1' && t !== headTc);
    const tcStyle = (t) => { if (!t) return null; const b = bfill[attr(t, 'borderFillIDRef')] || {}; const cid = (t.match(/charPrIDRef="(\d+)"/) || [])[1]; return { ...(charPr[cid] || {}), fill: b.fill, border: b.border }; };
    const th = tcStyle(headTc), td = tcStyle(bodyTc);
    if (th) { card.th = { size: th.size, bold: th.bold, color: th.color, fill: th.fill }; card.table = { border: th.border }; }
    if (td) card.td = { size: td.size, color: td.color };
    card.fixed = fixedLines((noTbl.match(/<hp:t>[^<]*<\/hp:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')));
    return card;
  }

  /* ---------- 추출: DMS 문서(HTML, 인라인 스타일) ---------- */
  function fromHtml(html) {
    const box = document.createElement('div'); box.innerHTML = String(html || '');
    const st = (el) => { if (!el) return null; const s = el.style || {}; return { size: parseFloat(s.fontSize) || undefined, bold: /bold|[6-9]00/.test(s.fontWeight || '') || /^(B|STRONG|H\d|TH)$/.test(el.tagName) || undefined, color: hex(rgb2hex(s.color)) || undefined }; };
    const th = box.querySelector('th'), td = box.querySelector('td');
    return {
      title: st(box.querySelector('h1')), h2: st(box.querySelector('h2, h3')), body: st(box.querySelector('p')),
      th: th ? { ...st(th), fill: hex(rgb2hex(th.style.backgroundColor || (th.closest('tr') || {}).style?.backgroundColor)) || undefined } : undefined,
      td: st(td),
      fixed: fixedLines([...box.querySelectorAll('p')].map((p) => p.textContent)),
    };
  }
  function rgb2hex(c) { const m = String(c || '').match(/rgb\((\d+),\s*(\d+),\s*(\d+)/); return m ? [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('') : c; }

  /* 고정 블록(수신·참조·발신·문서번호·붙임 등) — 값은 지우고 틀만 */
  function fixedLines(lines) {
    return (lines || []).map((s) => String(s || '').trim()).filter((s) => /^(수\s*신|참\s*조|제\s*목|발\s*신|문서번호|시행일자|붙\s*임|담당자|결\s*재)/.test(s)).map((s) => s.replace(/[:：]\s*.*/, ':').replace(/\s+/g, ' ')).filter((v, i, a) => a.indexOf(v) === i).slice(0, 12);
  }

  /* ---------- 공개: 파일/문서 → 카드 ---------- */
  async function learnFile(file, { name, kind } = {}) {
    const ext = String(file.name || '').toLowerCase().split('.').pop();
    if (!['docx', 'xlsx', 'hwpx'].includes(ext)) throw new Error('DOCX·XLSX·HWPX 양식 파일을 올려 주세요. (HWP·PDF는 한글/워드에서 HWPX·DOCX로 저장해 올리면 가장 정확해요)');
    await WD.ui.loadScript(JSZIP);
    const zip = await window.JSZip.loadAsync(file);
    const raw = ext === 'docx' ? await fromDocx(zip) : ext === 'xlsx' ? await fromXlsx(zip) : await fromHwpx(zip);
    const title = String(file.name).replace(/\.[^.]+$/, '');
    return save(make(raw, { name: name || title, kind: kind || (ext === 'xlsx' ? '정산표' : guessKind(title, (raw.fixed || []).join(' '))), source: { type: ext, file: file.name } }));
  }
  function learnDoc(d, { name, kind } = {}) {
    const v = WD.latest ? WD.latest(d.id) : null; const html = v ? v.content : d.content;
    if (typeof html !== 'string') throw new Error('문서형(본문) 문서만 서식을 배울 수 있어요.');
    return save(make(fromHtml(html), { name: name || d.title, kind: kind || guessKind(d.title, html.replace(/<[^>]+>/g, ' ')), source: { type: 'dms', docId: d.id } }));
  }
  function make(raw, meta) {
    const card = merge(DEFAULT, JSON.parse(JSON.stringify(raw)));
    const has = list().some((c) => c.kind === meta.kind && c.isDefault);
    return { id: 'sty_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...meta, kind: KINDS.includes(meta.kind) ? meta.kind : '기타', isDefault: !has, createdAt: new Date().toISOString(), theme: card };
  }

  /* ---------- 공개: 내보내기에서 쓸 테마 ---------- */
  function theme(m) {
    if (!enabled()) return clone(DEFAULT);
    const cards = list(); if (!cards.length) return clone(DEFAULT);
    const kind = m && m.styleKind ? m.styleKind : guessKind(m && m.title, m && m.blocks ? m.blocks.map((b) => b.text || '').join(' ') : '');
    const c = cards.find((x) => x.kind === kind && x.isDefault) || cards.find((x) => x.kind === kind);
    return c ? merge(DEFAULT, c.theme) : clone(DEFAULT);
  }
  /* OPCT·kb용 요약(개인정보·원본 없음) */
  function forKb() { return list().map((c) => ({ id: c.id, name: c.name, kind: c.kind, isDefault: !!c.isDefault, theme: c.theme })); }
  function css(t) {
    const c = (x) => '#' + (x || '000000');
    return `.print-doc{font-family:'${t.font.eastAsia || t.font.family}','${t.font.family}',sans-serif;color:${c(t.body.color)};font-size:${t.body.size}pt;line-height:${t.body.lineSpacing || 1.5}}`
      + `.print-doc h1{font-size:${t.title.size}pt;font-weight:${t.title.bold ? 700 : 400};color:${c(t.title.color)};text-align:${t.title.align || 'center'}}`
      + `.print-doc h2,.print-doc h3{font-size:${t.h2.size}pt;font-weight:${t.h2.bold ? 700 : 400};color:${c(t.h2.color)}}`
      + `.print-doc table{border-collapse:collapse;width:100%;margin:6px 0}.print-doc td,.print-doc th{border:1px solid ${c(t.table.border)};padding:4px 6px}`
      + `.print-doc th{background:${c(t.th.fill)};color:${c(t.th.color)};font-size:${t.th.size}pt;font-weight:${t.th.bold ? 700 : 400}}.print-doc td{color:${c(t.td.color)};font-size:${t.td.size}pt}.print-doc tr{page-break-inside:avoid}`;
  }


  /* ---------- AI 학습 센터 · 서식 학습 카드 ---------- */
  function renderCard(el) {
    if (!el) return;
    const top = WD.sec && ((WD.sec.isAdmin && WD.sec.isAdmin()) || (WD.sec.isCEO && WD.sec.isCEO()));
    if (!top) { el.innerHTML = ''; return; }
    const esc = WD.esc || ((s) => String(s));
    const chip = (hex, label) => '<span title="' + label + ' #' + esc(hex || '000000') + '" style="display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid #ccc;vertical-align:middle;background:#' + esc(hex || '000000') + '"></span>';
    const sample = (t) => '<div class="print-doc" style="border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;margin-top:6px;background:#fff"><style>' + css(t).replace(/\.print-doc/g, '[data-sty-prev] .print-doc') + '</style><h1 style="margin:0 0 4px">견본 제목</h1><h2 style="margin:4px 0">1. 소제목</h2><p style="margin:2px 0">본문 문장입니다. 이 서식으로 새 문서를 만듭니다.</p><table><thead><tr><th>항목</th><th>내용</th></tr></thead><tbody><tr><td>일시</td><td>2027. 1. 5.(화) 14:00</td></tr></tbody></table></div>';
    const draw = () => {
      const cards = list(); const on = enabled();
      el.innerHTML = '<h4 class="mt-s">서식 학습 (문서 모양 그대로 따라 만들기)</h4>'
        + '<p class="tiny muted">기존 양식 파일(HWPX·DOCX·XLSX)이나 DMS 문서를 주면 글꼴·글자색·크기·표 머리 색·테두리·여백·고정 문구를 배워, 같은 종류 문서를 만들 때와 PDF·한글·워드·엑셀로 내보낼 때 그대로 적용합니다. HWP·PDF는 한글/워드에서 HWPX·DOCX로 저장한 뒤 올려 주세요.</p>'
        + '<div class="row gap-s wrap"><label class="btn sm">양식 파일 올리기<input type="file" accept=".hwpx,.docx,.xlsx" data-sty-file hidden></label>'
        + '<select class="input sm" data-sty-doc style="max-width:260px"><option value="">DMS 문서에서 배우기…</option>' + ((WD.db && WD.db.documents) || []).filter((d) => !d.deleted && (!WD.sec.canView || WD.sec.canView(d, WD.user && WD.user()))).slice(0, 200).map((d) => '<option value="' + esc(d.id) + '">' + esc(d.title) + '</option>').join('') + '</select>'
        + '<label class="tiny"><input type="checkbox" data-sty-on ' + (on ? 'checked' : '') + '> 서식 카드 적용</label></div>'
        + (cards.length ? '<table class="tbl mt-s"><thead><tr><th>종류</th><th>이름</th><th>색</th><th>글꼴</th><th>기본</th><th></th></tr></thead><tbody>' + cards.map((c) => { const t = c.theme || DEFAULT; return '<tr><td>' + esc(c.kind) + '</td><td>' + esc(c.name || '') + '</td><td>' + chip(t.title.color, '제목') + ' ' + chip(t.h2.color, '소제목') + ' ' + chip(t.body.color, '본문') + ' ' + chip(t.th.fill, '표 머리') + '</td><td class="tiny">' + esc(t.font.eastAsia || t.font.family) + '</td><td>' + (c.isDefault ? '✅' : '<button type="button" class="btn sm ghost" data-sty-def="' + esc(c.id) + '">기본으로</button>') + '</td><td><button type="button" class="btn sm ghost" data-sty-prev-btn="' + esc(c.id) + '">미리보기</button> <button type="button" class="btn sm ghost" data-sty-del="' + esc(c.id) + '">삭제</button></td></tr>'; }).join('') + '</tbody></table>' : '<p class="tiny muted mt-s">아직 배운 서식이 없습니다. 지금은 기본 서식으로 만듭니다.</p>')
        + '<div data-sty-prev></div>';
      const $ = (s) => el.querySelector(s);
      $('[data-sty-file]').addEventListener('change', async (e) => { const f = e.target.files && e.target.files[0]; if (!f) return; try { const c = await learnFile(f, {}); WD.ui.toast('서식을 배웠어요: ' + c.kind + ' · ' + (c.name || f.name)); draw(); } catch (err) { WD.ui.toast(err.message, 'error'); } });
      $('[data-sty-doc]').addEventListener('change', (e) => { const id = e.target.value; if (!id) return; try { const d = WD.db.documents.find((x) => x.id === id); const c = learnDoc(d, {}); WD.ui.toast('서식을 배웠어요: ' + c.kind + ' · ' + (c.name || '')); draw(); } catch (err) { WD.ui.toast(err.message, 'error'); } });
      $('[data-sty-on]').addEventListener('change', (e) => { setEnabled(e.target.checked); draw(); });
      el.querySelectorAll('[data-sty-def]').forEach((b) => b.addEventListener('click', () => { setDefault(b.dataset.styDef); draw(); }));
      el.querySelectorAll('[data-sty-del]').forEach((b) => b.addEventListener('click', () => { remove(b.dataset.styDel); draw(); }));
      el.querySelectorAll('[data-sty-prev-btn]').forEach((b) => b.addEventListener('click', () => { const c = list().find((x) => x.id === b.dataset.styPrevBtn); $('[data-sty-prev]').innerHTML = c ? sample(merge(DEFAULT, c.theme || {})) : ''; }));
    };
    draw();
  }

  WD.style = { KINDS, DEFAULT, list, save, remove, setDefault, enabled, setEnabled, guessKind, learnFile, learnDoc, theme, forKb, css, renderCard, _from: { fromDocx, fromXlsx, fromHwpx, fromHtml } };
})();
