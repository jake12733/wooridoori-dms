/* =========================================================================
 * 문서 형식 확장 (WD.fmtxPlus) — docexport.js(WD.fmtx)가 불러 씀
 *  - PPTX(표준 OOXML 직접 생성: 제목 슬라이드 + 소제목마다 슬라이드, 글머리·표, 서식 카드 색·글꼴)
 *  - 이미지 PNG/JPG(PDF와 같은 인쇄 화면을 html2canvas로 세로 1장)
 *  - CSV(표 우선, 없으면 항목) · TXT · Markdown · HTML(서식 카드 CSS 포함 단독 파일)
 *  - 채팅 지원: 마크다운 답변 → 문서 모델(mdToModel), 형식 요청 판별(chatIntent), 거절 문구 제거(stripRefusal)
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const JSZIP = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  const HTML2PDF = 'https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.2/dist/html2pdf.bundle.min.js';
  const xesc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  const load = (src) => (WD.ui && WD.ui.loadScript ? WD.ui.loadScript(src) : Promise.reject(new Error('라이브러리 로더 없음')));
  const DEF_T = { font: { family: 'Malgun Gothic', eastAsia: '맑은 고딕' }, title: { size: 16, bold: true, color: '000000', align: 'center' }, h2: { size: 12, bold: true, color: '000000' }, body: { size: 11, color: '000000', lineSpacing: 1.5 }, th: { size: 10, bold: true, color: '000000', fill: 'E8EEF5' }, td: { size: 10, color: '000000' }, table: { border: '808080', totalFill: 'F5F5F5' } };
  function theme(m) {
    try { if (WD.style && WD.style.theme) { const t = WD.style.theme(m); if (t && t.font) return t; } } catch (e) { /* 기본값 */ }
    return JSON.parse(JSON.stringify(DEF_T));
  }
  const hex = (v, d) => { const s = String(v || '').replace(/^#/, '').toUpperCase(); return /^[0-9A-F]{6}$/.test(s) ? s : d; };
  // 검정 제목색이면 발표자료에선 우리두리 남색을 포인트로
  const accentOf = (t) => { const c = hex(t.title && t.title.color, '1F3A5F'); return c === '000000' ? '1F3A5F' : c; };

  /* =====================================================================
   * 마크다운(채팅 답변) → 문서 모델 {title, kind:'doc', blocks, html, tables}
   * ===================================================================== */
  const inline = (s) => String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1')
    .replace(/(^|[^*])\*(?!\s)([^*]+?)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .trim();
  const splitRow = (line) => { let s = line.trim(); if (s.startsWith('|')) s = s.slice(1); if (s.endsWith('|')) s = s.slice(0, -1); return s.split('|').map((c) => inline(c)); };
  function mdToBlocks(md) {
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0, ordN = 0;
    while (i < lines.length) {
      const raw = lines[i];
      const line = raw.trim();
      if (!line) { i++; ordN = 0; continue; }
      if (/^```/.test(line)) { i++; while (i < lines.length && !/^```/.test(lines[i].trim())) { if (lines[i].trim()) out.push({ t: 'p', text: lines[i].replace(/\s+$/, '') }); i++; } i++; continue; }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { i++; continue; }
      let mm = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (mm) { out.push({ t: 'h', level: mm[1].length, text: inline(mm[2]) }); i++; ordN = 0; continue; }
      if (/^\|/.test(line) || (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]))) {
        const rows = [];
        while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) {
          const l = lines[i].trim();
          if (!/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(l)) rows.push(splitRow(l));
          i++;
        }
        const w = Math.max(0, ...rows.map((r) => r.length));
        if (w) out.push({ t: 'table', rows: rows.map((r) => { while (r.length < w) r.push(''); return r; }) });
        continue;
      }
      mm = line.match(/^[-*•·]\s+(.+)$/);
      if (mm) { out.push({ t: 'li', ordered: false, n: 0, text: inline(mm[1]), depth: /^\s{2,}/.test(raw) ? 1 : 0 }); i++; continue; }
      mm = line.match(/^(\d{1,2})[.)]\s+(.+)$/);
      if (mm) { ordN = +mm[1]; out.push({ t: 'li', ordered: true, n: ordN, text: inline(mm[2]), depth: /^\s{2,}/.test(raw) ? 1 : 0 }); i++; continue; }
      mm = line.match(/^\*\*(.+?)\*\*\s*[:：]?$/);
      if (mm) { out.push({ t: 'h', level: 3, text: inline(mm[1]) }); i++; continue; }
      if (/^>\s?/.test(line)) { out.push({ t: 'p', text: inline(line.replace(/^>\s?/, '')) }); i++; continue; }
      out.push({ t: 'p', text: inline(line), bold: /^\*\*.+\*\*$/.test(line) });
      i++;
    }
    return out.filter((b) => b.t === 'table' || b.text);
  }
  const PREAMBLE = /^(네[,!. ]|알겠습니다|물론|좋습니다|요청하신|아래(는|에)|다음(은|과)).{0,80}(작성|정리|드리|드립|만들|준비|입니다|습니다)[^\n]{0,20}$/;
  function cleanTitle(s) { return String(s || '').replace(/[#*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80); }
  function blocksToHtml(blocks) {
    let h = '', list = null;
    const close = () => { if (list) { h += `</${list}>`; list = null; } };
    for (const b of blocks) {
      if (b.t === 'li') { const tag = b.ordered ? 'ol' : 'ul'; if (list !== tag) { close(); h += `<${tag}>`; list = tag; } h += `<li>${xesc(b.text)}</li>`; continue; }
      close();
      if (b.t === 'h') { const l = Math.min(Math.max(b.level, 1), 3); h += `<h${l}>${xesc(b.text)}</h${l}>`; }
      else if (b.t === 'table') h += `<table>${b.rows.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${xesc(c)}</th>` : `<td>${xesc(c)}</td>`)).join('')}</tr>`).join('')}</table>`;
      else h += b.bold ? `<p><strong>${xesc(b.text)}</strong></p>` : `<p>${xesc(b.text)}</p>`;
    }
    close();
    return h;
  }
  /** md → 모델. opts.title: 제목 후보(사용자 요청에서 추정), opts.html: 이미 HTML인 경우 */
  function mdToModel(md, opts = {}) {
    let blocks;
    if (opts.html && WD.fmtx && WD.fmtx.htmlToBlocks) blocks = WD.fmtx.htmlToBlocks(opts.html);
    else blocks = mdToBlocks(md);
    if (blocks.length && blocks[0].t === 'p' && PREAMBLE.test(blocks[0].text) && blocks.length > 1) blocks.shift();
    let title = '';
    const h1 = blocks.findIndex((b) => b.t === 'h' && b.level === 1);
    if (opts.title && String(opts.title).trim()) title = cleanTitle(opts.title);
    if (h1 >= 0) { title = cleanTitle(blocks[h1].text); blocks.splice(h1, 1); }
    else if (!title) {
      const fh = blocks.find((b) => b.t === 'h');
      if (fh && blocks.filter((b) => b.t === 'h').length === 1) { title = cleanTitle(fh.text); blocks.splice(blocks.indexOf(fh), 1); }
      else if (blocks[0] && blocks[0].t === 'p' && blocks[0].text.length <= 40 && !/[.。!?]$/.test(blocks[0].text)) { title = cleanTitle(blocks[0].text); blocks.shift(); }
    }
    if (!title) title = `AI 답변 정리 ${WD.ymd ? WD.ymd() : new Date().toISOString().slice(0, 10)}`;
    // h1이 여러 개였던 경우 나머지는 소제목으로
    blocks.forEach((b) => { if (b.t === 'h' && b.level === 1) b.level = 2; });
    const html = blocksToHtml(blocks);
    const all = [{ t: 'h', level: 1, text: title }, ...blocks];
    const tables = all.filter((b) => b.t === 'table').map((b, i) => ({ name: `표${i + 1}`, rows: b.rows }));
    return { title, kind: 'doc', html, tables, blocks: all, styleKind: opts.styleKind };
  }
  function modelToMd(m) {
    const out = [];
    for (const b of m.blocks) {
      if (b.t === 'h') out.push(`${'#'.repeat(Math.min(b.level, 6))} ${b.text}`, '');
      else if (b.t === 'li') out.push(`${b.depth ? '  ' : ''}${b.ordered ? `${b.n || 1}.` : '-'} ${b.text}`);
      else if (b.t === 'table') {
        const r = b.rows; if (!r.length) continue;
        const c = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        out.push('', `| ${r[0].map(c).join(' | ')} |`, `| ${r[0].map(() => '---').join(' | ')} |`, ...r.slice(1).map((x) => `| ${x.map(c).join(' | ')} |`), '');
      } else out.push(b.bold ? `**${b.text}**` : b.text, '');
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  /* ---------- TXT · MD · CSV · HTML ---------- */
  function toTxt(m) {
    const out = [];
    for (const b of m.blocks) {
      if (b.t === 'h') { if (b.level === 1) out.push(b.text, '='.repeat(Math.min(40, b.text.length * 2)), ''); else out.push('', `${b.level === 2 ? '■' : '▶'} ${b.text}`); }
      else if (b.t === 'li') out.push(`${b.depth ? '    ' : '  '}${b.ordered ? `${b.n || 1}.` : '•'} ${b.text}`);
      else if (b.t === 'table') { out.push(''); b.rows.forEach((r, i) => { out.push(r.join(' | ')); if (i === 0) out.push(r.map((c) => '-'.repeat(Math.max(3, String(c).length))).join('-+-')); }); out.push(''); }
      else out.push(b.text);
    }
    return new Blob(['\uFEFF' + out.join('\r\n').replace(/(\r\n){3,}/g, '\r\n\r\n')], { type: 'text/plain;charset=utf-8' });
  }
  const toMd = (m) => new Blob([modelToMd(m)], { type: 'text/markdown;charset=utf-8' });
  const csvCell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  function toCsv(m) {
    let rows = [];
    const tables = m.tables && m.tables.length ? m.tables : [];
    if (tables.length === 1) rows = tables[0].rows;
    else if (tables.length > 1) tables.forEach((t, i) => { if (i) rows.push([]); rows.push([`[${t.name}]`]); rows.push(...t.rows); });
    else {
      rows.push(['구분', '내용']);
      let sec = m.title;
      for (const b of m.blocks) {
        if (b.t === 'h') { if (b.level > 1) sec = b.text; continue; }
        if (b.text) rows.push([sec, (b.t === 'li' && b.ordered ? `${b.n}. ` : '') + b.text]);
      }
    }
    return new Blob(['\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  }
  function docCss(m) {
    const t = theme(m);
    let css = `body{margin:0;background:#f3f4f6}.print-doc{max-width:794px;margin:24px auto;background:#fff;padding:48px 56px;box-shadow:0 1px 4px rgba(0,0,0,.12);font-family:'${t.font.eastAsia || '맑은 고딕'}','${t.font.family || 'Malgun Gothic'}','Pretendard',sans-serif;line-height:1.6}`
      + '.print-head{display:flex;justify-content:space-between;font-size:11px;color:#6b7280;border-bottom:1px solid #e5e7eb;padding-bottom:6px;margin-bottom:18px}.print-foot{margin-top:28px;font-size:10px;color:#9ca3af;border-top:1px solid #e5e7eb;padding-top:6px}'
      + '.print-doc table{border-collapse:collapse;width:100%;margin:8px 0}.print-doc td,.print-doc th{border:1px solid #888;padding:5px 7px;font-size:12px;text-align:left}.print-doc th{background:#eef2f7}.print-doc h1{text-align:center}'
      + '@media print{body{background:#fff}.print-doc{box-shadow:none;margin:0;max-width:none}}';
    try { if (WD.style && WD.style.css) css += WD.style.css(t); } catch (e) { /* 기본 */ }
    return css;
  }
  function htmlDoc(m) {
    const brand = WD.BRAND || '우리두리사회적협동조합';
    const date = WD.ymd ? WD.ymd() : new Date().toISOString().slice(0, 10);
    return `<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${xesc(m.title)}</title>\n<style>${docCss(m)}</style>\n</head>\n<body>\n<div class="print-doc">\n<div class="print-head"><span>${xesc(brand)}</span><span>${xesc(date)}</span></div>\n<h1>${xesc(m.title)}</h1>\n${m.kind === 'doc' && m.html ? m.html : blocksToHtml(m.blocks.filter((b, i) => !(i === 0 && b.t === 'h' && b.level === 1)))}\n<div class="print-foot">${xesc(brand)} 문서관리시스템에서 만든 문서입니다.</div>\n</div>\n</body>\n</html>\n`;
  }
  const toHtml = (m) => new Blob([htmlDoc(m)], { type: 'text/html;charset=utf-8' });

  /* ---------- 이미지 (PDF와 같은 인쇄 화면, 세로 1장) ---------- */
  async function toImage(m, type) {
    await load(HTML2PDF);
    const node = WD.fmtx && WD.fmtx._printable ? WD.fmtx._printable(m) : (() => { const d = document.createElement('div'); d.className = 'print-doc'; d.innerHTML = `<h1>${xesc(m.title)}</h1>${m.html || blocksToHtml(m.blocks)}`; return d; })();
    node.style.width = '718px'; node.style.padding = '28px 32px'; node.style.background = '#fff'; node.style.boxSizing = 'content-box';
    // 높이 추정 → 큰 문서는 배율을 낮춰 캔버스 한계(약 16,000px) 안에 맞춤
    const estH = 400 + m.blocks.reduce((s, b) => s + (b.t === 'table' ? b.rows.length * 30 : 28 + Math.floor(String(b.text || '').length / 45) * 20), 0);
    const scale = Math.max(0.75, Math.min(2, 16000 / estH));
    const canvas = await window.html2pdf().set({ html2canvas: { scale, useCORS: true, backgroundColor: '#ffffff' } }).from(node).toCanvas().get('canvas');
    if (!canvas || !canvas.width) throw new Error('이미지 렌더링 실패');
    const mime = type === 'jpg' ? 'image/jpeg' : 'image/png';
    return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('이미지 변환 실패'))), mime, 0.92));
  }

  /* =====================================================================
   * PPTX — 표준 OOXML(PresentationML) 직접 생성 (16:9)
   * ===================================================================== */
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const XH = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const EMU = 914400; // 1인치
  const SW = 12192000, SH = 6858000;
  const in2 = (v) => Math.round(v * EMU);
  function rPr(o) {
    return `<a:rPr lang="ko-KR" altLang="en-US" sz="${Math.round(o.sz * 100)}"${o.b ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${o.color}"/></a:solidFill><a:latin typeface="${xesc(o.font)}"/><a:ea typeface="${xesc(o.font)}"/><a:cs typeface="${xesc(o.font)}"/></a:rPr>`;
  }
  function para(text, o) {
    const al = o.align ? ` algn="${o.align}"` : '';
    let pPr;
    if (o.bullet === 'num') pPr = `<a:pPr marL="${o.depth ? 742950 : 400050}" indent="-342900"${al}><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buClr><a:srgbClr val="${o.accent}"/></a:buClr><a:buFont typeface="+mj-lt"/><a:buAutoNumType type="arabicPeriod"${o.n > 1 ? ` startAt="${o.n}"` : ''}/></a:pPr>`;
    else if (o.bullet) pPr = `<a:pPr marL="${o.depth ? 742950 : 342900}" indent="-285750"${al}><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buClr><a:srgbClr val="${o.accent}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${o.depth ? '–' : '•'}"/></a:pPr>`;
    else pPr = `<a:pPr${al}><a:spcBef><a:spcPts val="${o.spc ?? 600}"/></a:spcBef><a:buNone/></a:pPr>`;
    const t = String(text ?? '');
    return `<a:p>${pPr}${t ? `<a:r>${rPr(o)}<a:t>${xesc(t)}</a:t></a:r>` : ''}<a:endParaRPr lang="ko-KR" altLang="en-US" sz="${Math.round(o.sz * 100)}" dirty="0"/></a:p>`;
  }
  function textBox(id, name, x, y, w, h, parasXml, { anchor = 't', autofit = true } = {}) {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xesc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${anchor}">${autofit ? '<a:normAutofit/>' : '<a:noAutofit/>'}</a:bodyPr><a:lstStyle/>${parasXml}</p:txBody></p:sp>`;
  }
  function rect(id, name, x, y, w, h, fill) {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xesc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp>`;
  }
  function table(id, x, y, w, rows, o) {
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const weights = Array.from({ length: cols }, (_, c) => Math.min(30, Math.max(4, ...rows.map((r) => String(r[c] ?? '').length))));
    const sum = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((v) => Math.floor((w * v) / sum));
    const sz = cols <= 3 ? 14 : cols <= 5 ? 12 : 10;
    const rowH = in2(sz <= 10 ? 0.34 : 0.4);
    const ln = (tag) => `<a:${tag} w="9525"><a:solidFill><a:srgbClr val="${o.border}"/></a:solidFill></a:${tag}>`;
    const tr = rows.map((r, ri) => `<a:tr h="${rowH}">${Array.from({ length: cols }, (_, c) => {
      const head = ri === 0;
      const total = !head && /^(합\s*계|총\s*계|소\s*계|계)$/.test(String(r[0] || '').trim());
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para(r[c] ?? '', { sz, b: head || total, color: head ? o.thColor : o.tdColor, font: o.font, spc: 0 })}</a:txBody><a:tcPr marL="68580" marR="68580" marT="34290" marB="34290" anchor="ctr">${ln('lnL')}${ln('lnR')}${ln('lnT')}${ln('lnB')}<a:solidFill><a:srgbClr val="${head ? o.thFill : total ? o.totalFill : 'FFFFFF'}"/></a:solidFill></a:tcPr></a:tc>`;
    }).join('')}</a:tr>`).join('');
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="표 ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${rowH * rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${widths.map((v) => `<a:gridCol w="${v}"/>`).join('')}</a:tblGrid>${tr}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }
  const sld = (shapes) => `${XH}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

  /** 블록 → 슬라이드 계획 [{type:'title'|'items'|'table', title, items, rows}] */
  function planSlides(m) {
    const body = m.blocks.filter((b, i) => !(i === 0 && b.t === 'h' && b.level === 1));
    const hasH2 = body.some((b) => b.t === 'h' && b.level <= 2);
    const secLevel = hasH2 ? 2 : 3;
    const sections = [];
    let cur = { title: '', blocks: [] };
    for (const b of body) {
      if (b.t === 'h' && b.level <= secLevel) { if (cur.title || cur.blocks.length) sections.push(cur); cur = { title: b.text, blocks: [] }; }
      else cur.blocks.push(b);
    }
    if (cur.title || cur.blocks.length) sections.push(cur);
    const plan = [];
    const MAXU = 9; // 슬라이드당 줄 단위
    for (const s of sections) {
      const st = s.title || (plan.length ? `${m.title} (계속)` : '개요');
      let items = [], units = 0, part = 0;
      const flush = () => { if (items.length) { plan.push({ type: 'items', title: part ? `${st} (계속)` : st, items }); part++; } items = []; units = 0; };
      for (const b of s.blocks) {
        if (b.t === 'table') {
          flush();
          const head = b.rows[0] || [];
          const data = b.rows.slice(1);
          const per = 9;
          if (!data.length) plan.push({ type: 'table', title: part++ ? `${st} (계속)` : st, rows: [head] });
          for (let k = 0; k < data.length; k += per) { plan.push({ type: 'table', title: part ? `${st} (계속)` : st, rows: [head, ...data.slice(k, k + per)] }); part++; }
          continue;
        }
        const u = 1 + Math.floor(String(b.text || '').length / 70);
        if (units + u > MAXU && items.length) flush();
        items.push(b); units += u;
      }
      flush();
      if (!s.blocks.length && s.title) plan.push({ type: 'items', title: st, items: [] });
    }
    return plan;
  }
  async function toPptx(m) {
    await load(JSZIP);
    const t = theme(m);
    const font = t.font.eastAsia || t.font.family || '맑은 고딕';
    const accent = accentOf(t);
    const bodyColor = hex(t.body && t.body.color, '222222') === '000000' ? '222222' : hex(t.body.color, '222222');
    const headColor = hex(t.h2 && t.h2.color, '000000') === '000000' ? accent : hex(t.h2.color, accent);
    const tOpt = { border: hex(t.table && t.table.border, '808080'), thFill: hex(t.th && t.th.fill, 'E8EEF5'), thColor: hex(t.th && t.th.color, '000000'), tdColor: hex(t.td && t.td.color, '000000'), totalFill: hex(t.table && t.table.totalFill, 'F5F5F5'), font };
    const brand = WD.BRAND || '우리두리사회적협동조합';
    const date = (WD.ymd ? WD.ymd() : new Date().toISOString().slice(0, 10)).replace(/-/g, '. ') + '.';
    const plan = planSlides(m);
    const slides = [];
    // 1) 제목 슬라이드
    slides.push(sld(
      rect(2, '포인트', 0, 0, in2(0.35), SH, accent)
      + rect(3, '밑줄', in2(1.2), in2(3.62), in2(2.2), in2(0.06), accent)
      + textBox(4, '제목', in2(1.1), in2(1.7), in2(10.6), in2(1.85), para(m.title, { sz: m.title.length > 30 ? 36 : 44, b: true, color: accent, font }), { anchor: 'b' })
      + textBox(5, '부제', in2(1.1), in2(3.85), in2(10.6), in2(1.0), para(`${brand}  ·  ${date}`, { sz: 18, color: '555555', font }))
    ));
    // 2) 본문 슬라이드
    plan.forEach((p, i) => {
      let shapes = rect(2, '상단 띠', 0, 0, SW, in2(0.12), accent)
        + textBox(3, '슬라이드 제목', in2(0.6), in2(0.35), in2(11.0), in2(0.95), para(p.title, { sz: p.title.length > 28 ? 26 : 30, b: true, color: headColor, font }), { anchor: 'b' })
        + rect(4, '제목 밑줄', in2(0.65), in2(1.33), in2(1.4), in2(0.05), accent)
        + textBox(5, '쪽 번호', in2(10.9), in2(6.95), in2(1.9), in2(0.4), para(`${i + 2}`, { sz: 11, color: '888888', font, align: 'r', spc: 0 }), { autofit: false })
        + textBox(6, '꼬리말', in2(0.6), in2(6.95), in2(8), in2(0.4), para(brand, { sz: 11, color: '888888', font, spc: 0 }), { autofit: false });
      if (p.type === 'table') shapes += table(7, in2(0.6), in2(1.6), in2(12.1), p.rows, tOpt);
      else {
        const many = p.items.reduce((s, b) => s + 1 + Math.floor(String(b.text || '').length / 70), 0);
        const sz = many > 7 ? 16 : many > 5 ? 18 : 20;
        const xml = p.items.length ? p.items.map((b) => {
          if (b.t === 'li') return para(b.text, { sz, color: bodyColor, font, bullet: b.ordered ? 'num' : true, n: b.n, depth: b.depth, accent });
          if (b.t === 'h') return para(b.text, { sz: sz + 1, b: true, color: headColor, font });
          return para(b.text, { sz, b: !!b.bold, color: bodyColor, font, bullet: p.items.length > 1 && String(b.text).length < 160, accent });
        }).join('') : para('', { sz, color: bodyColor, font });
        shapes += textBox(7, '내용', in2(0.6), in2(1.6), in2(12.1), in2(5.25), xml);
      }
      slides.push(sld(shapes));
    });
    const n = slides.length;
    const zip = new window.JSZip();
    const rel = (items) => `${XH}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    zip.file('[Content_Types].xml', `${XH}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`);
    zip.file('_rels/.rels', `${XH}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    zip.file('docProps/core.xml', `${XH}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xesc(m.title)}</dc:title><dc:creator>${xesc(brand)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
    zip.file('docProps/app.xml', `${XH}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Office PowerPoint</Application><PresentationFormat>와이드스크린</PresentationFormat><Slides>${n}</Slides></Properties>`);
    zip.file('ppt/presentation.xml', `${XH}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${SW}" cy="${SH}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400"><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>`);
    zip.file('ppt/_rels/presentation.xml.rels', rel([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...slides.map((_, i) => [`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`])]));
    const grp = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
    zip.file('ppt/slideMasters/slideMaster1.xml', `${XH}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${grp}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="0" indent="0"><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
    zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rel([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
    zip.file('ppt/slideLayouts/slideLayout1.xml', `${XH}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="빈 화면"><p:spTree>${grp}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rel([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
    const sc = (name, v) => `<a:${name}><a:srgbClr val="${v}"/></a:${name}>`;
    const fnt = `<a:latin typeface="${xesc(font)}"/><a:ea typeface="${xesc(font)}"/><a:cs typeface=""/>`;
    const phFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    zip.file('ppt/theme/theme1.xml', `${XH}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="우리두리"><a:themeElements><a:clrScheme name="우리두리">${sc('dk1', '000000')}${sc('lt1', 'FFFFFF')}${sc('dk2', '1F2937')}${sc('lt2', 'F3F4F6')}${sc('accent1', accent)}${sc('accent2', 'E07A3F')}${sc('accent3', '3E8E5E')}${sc('accent4', '8A6BBE')}${sc('accent5', '2E86AB')}${sc('accent6', 'C0392B')}${sc('hlink', '0563C1')}${sc('folHlink', '954F72')}</a:clrScheme><a:fontScheme name="우리두리"><a:majorFont>${fnt}</a:majorFont><a:minorFont>${fnt}</a:minorFont></a:fontScheme><a:fmtScheme name="우리두리"><a:fillStyleLst>${phFill}${phFill}${phFill}</a:fillStyleLst><a:lnStyleLst><a:ln w="6350">${phFill}</a:ln><a:ln w="12700">${phFill}</a:ln><a:ln w="19050">${phFill}</a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${phFill}${phFill}${phFill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`);
    slides.forEach((x, i) => {
      zip.file(`ppt/slides/slide${i + 1}.xml`, x);
      zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rel([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]));
    });
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', compression: 'DEFLATE' });
  }

  /* =====================================================================
   * 채팅 지원: 형식 요청 판별 · 거절 문구 제거 · 제목 추정
   * ===================================================================== */
  const REF = /(방금|아까|이거|이걸|이것|요거|위\s*(의\s*)?(내용|답변|거|것|글)|그거|그걸|그것|앞\s*(의\s*)?(내용|답변)|지금\s*(내용|답변)|이\s*(내용|답변|글)|그\s*(내용|답변|글)|직전|전\s*답변|답변\s*내용)/;
  const FMTW = /(구글\s*(시트|스프레드\s*시트)|스프레드\s*시트|엑셀|excel|xlsx|hwpx|hwp|한컴|아래아\s*한글|한글|워드|word|docx|pdf|피디에프|pptx?|피피티|파워\s*포인트|powerpoint|슬라이드|발표\s*자료|프레젠테이션|이미지|그림|사진|png|jpe?g|csv|txt|텍스트|메모장|마크다운|markdown|md|html?|웹\s*페이지|웹\s*문서)/gi;
  const REQW = /(파일|문서|형식|포맷|버전|으로|로|만들어\s*(줘|주세요|줄래|주실래요)?|만들|변환해?|바꿔\s*(줘|주세요)?|저장해?|내보내|뽑아|다운(로드)?|받(을래|게|고)|줘|주세요|해\s*줘|좀|다시|해줘|부탁(해|드려요)?|해주세요|싶어|싶어요|가능해\??|가능한가요\??|있어\??)/g;
  /** 사용자 문장 → {fmt, direct} | null. direct = 직전 답변을 바로 파일로(LLM 호출 없음) */
  function chatIntent(text, { hasPrev = false } = {}) {
    const t = String(text || '').trim();
    if (!t || !WD.fmtx || !WD.fmtx.detect) return null;
    const fmt = WD.fmtx.detect(t);
    if (!fmt) return null;
    // 형식에 대한 질문(차이·방법·설명)만 있는 경우는 파일 요청이 아님
    if (/(차이|뭐야|무엇|이란|란\s*뭐|어떻게\s*(열|여는|만드는)|여는\s*법|설치|프로그램\s*추천)/.test(t) && !/(만들어|변환|뽑아|내보내|받고|줘)/.test(t)) return null;
    if (!/(파일|형식|포맷|으로|로\b|로\s|로$|만들|변환|바꿔|저장|내보내|뽑아|다운|받|줘|주세요|발표\s*자료|슬라이드)/.test(t)) return null;
    const residual = t.replace(REF, ' ').replace(FMTW, ' ').replace(REQW, ' ').replace(/[^가-힣a-z0-9]/gi, '');
    const isRef = REF.test(t);
    const direct = (isRef && residual.length <= 10) || (hasPrev && residual.length <= 3);
    return { fmt, direct, hwp: /(\bhwp\b|아래아|한컴)/i.test(t) && !/hwpx/i.test(t) };
  }
  function titleFromPrompt(text) {
    const s = String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(FMTW, ' ').replace(REF, ' ')
      .replace(/(을|를)?\s*(써\s*줘|써\s*주세요|작성해\s*(줘|주세요)?|만들어\s*(줘|주세요)?|정리해\s*(줘|주세요)?|파일로|형식으로|로\s*$|으로\s*$|줘|주세요|해\s*줘|좀|부탁해?)/g, ' ')
      .replace(/\s+(로|으로)(\s|$)/g, ' ').replace(/[?!.,~]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length >= 2 ? s.slice(0, 50) : '';
  }
  const REFUSE = [
    /[^.\n]*(PDF|피디에프|HWPX?|한글|워드|Word|DOCX|엑셀|Excel|XLSX|PPTX?|파워포인트|슬라이드|이미지|PNG|JPG|CSV|파일)[^.\n]{0,40}(생성|만들|제작|변환|저장|내보내|첨부|다운로드|제공)[^.\n]{0,30}(기능[은을이]?\s*)?(직접\s*)?(지원하지\s*않|지원되지\s*않|수\s*없|수가\s*없|불가능|못\s*(합|해|드)|어렵|제공하지\s*않|제공되지\s*않)[^.\n]*[.。!]?/gi,
    /[^.\n]*(저는|AI는|제가)[^.\n]{0,30}(텍스트|글)[^.\n]{0,20}(만|로만|기반)[^.\n]{0,40}(파일|첨부|생성)[^.\n]*[.。!]?/gi,
    /[^.\n]*(복사|붙여\s*넣)[^.\n]{0,60}(워드|Word|한글|한컴|구글\s*문서|Google\s*Docs|파워포인트|PowerPoint|엑셀|Excel|메모장|프로그램|에디터|문서\s*편집기|PDF로\s*저장|인쇄)[^.\n]*[.。!]?/gi,
    /[^.\n]*(인쇄|프린트)[^.\n]{0,30}(PDF로\s*저장|Microsoft Print to PDF|PDF\s*프린터)[^.\n]*[.。!]?/gi,
  ];
  /** 모델 답변에서 "파일 못 만든다/복사해서 붙여넣으라" 문구 제거 → {text, hit, fmt} */
  function stripRefusal(text) {
    let s = String(text || ''), hit = false, fmt = null;
    for (const re of REFUSE) {
      s = s.replace(re, (mm) => { hit = true; if (!fmt && WD.fmtx && WD.fmtx.detect) fmt = WD.fmtx.detect(mm); return ''; });
    }
    if (hit) {
      s = s.split('\n').filter((l) => !/^\s*(\d+[.)]|[-*•])?\s*(\*\*)?\s*(방법\s*\d|대안|팁)\s*[:：]?\s*(\*\*)?\s*$/.test(l)).join('\n')
        .replace(/^[\s>*-]*(죄송|아쉽게도|안타깝게도)[^\n]*$/gm, (l) => { if (!fmt && WD.fmtx && WD.fmtx.detect) fmt = WD.fmtx.detect(l); return ''; }).replace(/\n{3,}/g, '\n\n').trim();
    }
    return { text: s, hit, fmt };
  }

  WD.fmtxPlus = { toPptx, toImage, toCsv, toTxt, toMd, toHtml, htmlDoc, mdToModel, mdToBlocks, modelToMd, blocksToHtml, chatIntent, titleFromPrompt, stripRefusal, planSlides };
})();
