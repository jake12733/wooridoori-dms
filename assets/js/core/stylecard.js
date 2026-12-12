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
    const s = `${title || ''} ${String(text || '').slice(0, 600)}`;
    if (/정산|영수증|지출|예산|합\s*계|금액/.test(s) && /표|정산|영수증/.test(s)) return '정산표';
    if (/계약서|계약 기간|갑\s|을\s|위촉/.test(s)) return '계약서';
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
    const rFonts = styles.match(/<w:rPrDefault>[\s\S]*?<w:rFonts[^>]*>/) || doc.match(/<w:rFonts[^>]*>/);
    if (rFonts) card.font = { family: attr(rFonts[0], 'w:ascii') || attr(rFonts[0], 'w:hAnsi'), eastAsia: attr(rFonts[0], 'w:eastAsia') };
    const defSz = (styles.match(/<w:rPrDefault>[\s\S]*?<w:sz w:val="(\d+)"/) || [])[1];
    const pgMar = doc.match(/<w:pgMar[^>]*>/);
    if (pgMar) { const tw = (n) => Math.round((+attr(pgMar[0], n) || 0) / 56.7); card.page = { size: 'A4', marginMm: { top: tw('w:top'), right: tw('w:right'), bottom: tw('w:bottom'), left: tw('w:left') } }; }
    const run = (p) => { const r = p.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/); const x = r ? r[1] : ''; return { size: +((x.match(/<w:sz w:val="(\d+)"/) || [])[1] || defSz || 22) / 2, bold: /<w:b\/>|<w:b w:val="(1|true)"/.test(x), color: hex((x.match(/<w:color w:val="([0-9A-Fa-f]{6})"/) || [])[1]) || '000000' }; };
    const bodyXml = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '');
    const paras = (bodyXml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).filter((p) => /<w:t[ >]/.test(p));
    if (paras[0]) { card.title = run(paras[0]); card.title.align = (paras[0].match(/<w:jc w:val="(\w+)"/) || [])[1] === 'center' ? 'center' : 'left'; }
    const h2 = paras.slice(1).find((p) => run(p).bold); if (h2) card.h2 = run(h2);
    const body = paras.slice(1).find((p) => !run(p).bold); if (body) { card.body = run(body); const ln = (body.match(/<w:spacing[^>]*w:line="(\d+)"/) || [])[1]; if (ln) card.body.lineSpacing = Math.round((+ln / 240) * 100) / 100; }
    const tbl = (doc.match(/<w:tbl>[\s\S]*?<\/w:tbl>/) || [])[0];
    if (tbl) {
      const rows = tbl.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || [];
      const fill = (x) => hex((String(x).match(/<w:shd [^>]*w:fill="([0-9A-Fa-f]{6})"/) || [])[1]);
      if (rows[0]) card.th = { ...run(rows[0]), fill: fill(rows[0]) };
      if (rows[1]) card.td = run(rows[1]);
      const bc = (tbl.match(/<w:(top|insideH)[^>]*w:color="([0-9A-Fa-f]{6})"/) || [])[2];
      card.table = { border: hex(bc) };
    }
    card.fixed = fixedLines(paras.map((p) => (p.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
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
    const runs = (noTbl.match(/<hp:run charPrIDRef="(\d+)"><hp:t>[^<]+/g) || []).map((r) => r.match(/charPrIDRef="(\d+)"/)[1]);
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

  WD.style = { KINDS, DEFAULT, list, save, remove, setDefault, enabled, setEnabled, guessKind, learnFile, learnDoc, theme, forKb, css, _from: { fromDocx, fromXlsx, fromHwpx, fromHtml } };
})();
