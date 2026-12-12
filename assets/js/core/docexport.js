/* =========================================================================
 * 문서 형식 내보내기 (WD.fmtx)
 *  - PDF(A4 · 쪽번호) / 한글 HWPX(OWPML) / 한글용 DOCX / 엑셀 XLSX(ExcelJS) / 구글 시트(Apps Script 커넥터)
 *  - + docexport-plus.js: 파워포인트 PPTX / 이미지 PNG·JPG / CSV / TXT / Markdown / HTML (HWP 요청은 HWPX로)
 *  - exportModel(): 문서함에 없는 내용(AI 채팅 답변)도 같은 보안 게이트로 파일로 내보냄
 *  - 한 줄 명령에 "PDF로 / 한글로 / 엑셀로 / 구글 시트에" 같은 말이 있으면 문서 생성 직후 그 형식으로 바로 내보냄
 *  - 반출은 기존 보안 게이트(WD.sec.exportDoc: 대표·관리자만 + 감사 로그)를 그대로 통과
 *  - 구글 시트 전송: 대표 전용 폴더 문서 거부 + 개인정보 마스킹(주민번호·카드)
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const LIB = {
    jszip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
    exceljs: 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js',
  };
  const CFG_KEY = 'wd_fmtx_cfg';
  const FORMATS = {
    pdf: { label: 'PDF', ext: 'pdf', icon: 'download' },
    hwpx: { label: '한글(HWPX)', ext: 'hwpx', icon: 'hwp' },
    docx: { label: '한글용 DOCX', ext: 'docx', icon: 'doc' },
    xlsx: { label: '엑셀(XLSX)', ext: 'xlsx', icon: 'sheet' },
    gsheet: { label: '구글 시트', ext: null, icon: 'sheet' },
    pptx: { label: '파워포인트(PPTX)', ext: 'pptx', icon: 'file' },
    png: { label: '이미지(PNG)', ext: 'png', icon: 'file' },
    jpg: { label: '이미지(JPG)', ext: 'jpg', icon: 'file' },
    csv: { label: 'CSV', ext: 'csv', icon: 'sheet' },
    txt: { label: '텍스트(TXT)', ext: 'txt', icon: 'file' },
    md: { label: '마크다운(MD)', ext: 'md', icon: 'file' },
    html: { label: '웹페이지(HTML)', ext: 'html', icon: 'file' },
  };
  const ORDER = ['pdf', 'hwpx', 'docx', 'xlsx', 'gsheet', 'pptx', 'png', 'jpg', 'csv', 'txt', 'md', 'html'];
  const HWP_NOTE = '한글 2014 이상에서 바로 열립니다. .hwp가 꼭 필요하면 한글에서 [다른 이름으로 저장 → HWP]로 저장하세요.';
  const xesc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const hesc = (s) => (WD.esc ? WD.esc(s) : xesc(s));
  const loadScript = (src) => WD.ui.loadScript(src);
  const safeBase = (t) => String(t || '문서').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const ymd = () => (WD.ymd ? WD.ymd() : new Date().toISOString().slice(0, 10)).replace(/-/g, '');

  /* ---------- 설정 (이 브라우저에만 저장) ---------- */
  function cfg() { try { return JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveCfg(patch) { const c = { ...cfg(), ...patch }; localStorage.setItem(CFG_KEY, JSON.stringify(c)); return c; }

  /* ---------- 한 줄 명령에서 형식 찾기 ---------- */
  function detect(text) {
    const t = String(text || '');
    if (!t) return null;
    if (/(구글\s*(시트|스프레드\s*시트|드라이브\s*시트)|google\s*sheets?|g\s*시트|스프레드\s*시트)/i.test(t)) return 'gsheet';
    if (/(엑셀|excel|xlsx|\.xls\b)/i.test(t)) return 'xlsx';
    if (/(hwpx|\bhwp\b|한컴|아래아\s*한글|한글\s*(파일|문서|양식|형식)|한글\s*(로|으로)\s*(만들|저장|뽑|내보|변환|줘|주세요|작성))/i.test(t)) return 'hwpx';
    if (/(\bpptx?\b|피피티|파워\s*포인트|powerpoint|슬라이드|발표\s*자료|프레젠테이션)/i.test(t)) return 'pptx';
    if (/(워드|word|docx)\s*(파일|문서|로|으로)?/i.test(t)) return 'docx';
    if (/(\bpdf\b|피디에프)/i.test(t)) return 'pdf';
    if (/\bcsv\b/i.test(t)) return 'csv';
    if (/(마크다운|markdown|\bmd\s*(파일|로|으로|형식)|\.md\b)/i.test(t)) return 'md';
    if (/(\bhtml?\b|웹\s*페이지|웹\s*문서)\s*(파일|로|으로|형식|만들|저장)/i.test(t) || /\bhtml\b/i.test(t)) return 'html';
    if (/(\btxt\b|메모장|텍스트\s*(파일|문서|형식|로|으로))/i.test(t)) return 'txt';
    if (/(\bjpe?g\b|제이펙)/i.test(t)) return 'jpg';
    if (/(\bpng\b|(이미지|그림)\s*(파일|으로|로|형식|한\s*장)|사진\s*(파일|으로|형식)|캡처\s*(파일|이미지|으로|로))/i.test(t)) return 'png';
    return null;
  }

  /* ---------- 문서 → 블록 모델 ---------- */
  const cellText = (el) => (el.innerText ?? el.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  function htmlToBlocks(html) {
    const doc = new DOMParser().parseFromString(`<div id="r">${html || ''}</div>`, 'text/html');
    const root = doc.getElementById('r');
    const out = [];
    const walk = (node) => {
      for (const el of Array.from(node.children)) {
        const tag = el.tagName.toLowerCase();
        if (/^h[1-6]$/.test(tag)) { const tx = cellText(el); if (tx) out.push({ t: 'h', level: +tag[1], text: tx }); }
        else if (tag === 'table') {
          const rows = Array.from(el.querySelectorAll('tr')).map((tr) => Array.from(tr.children).filter((c) => /^(td|th)$/i.test(c.tagName)).map(cellText));
          const w = Math.max(0, ...rows.map((r) => r.length));
          if (w) out.push({ t: 'table', rows: rows.filter((r) => r.length).map((r) => { while (r.length < w) r.push(''); return r; }) });
        } else if (tag === 'ul' || tag === 'ol') {
          let n = 0;
          Array.from(el.children).forEach((li) => { const ordered = tag === 'ol' && li.getAttribute('data-list') !== 'bullet'; n += 1; const tx = cellText(li); if (tx) out.push({ t: 'li', ordered, n, text: tx }); });
        } else if (tag === 'p' || tag === 'blockquote' || tag === 'pre') {
          const tx = cellText(el);
          const align = /ql-align-center|text-align:\s*center/.test(el.className + ' ' + (el.getAttribute('style') || '')) ? 'center' : /ql-align-right|text-align:\s*right/.test(el.className + ' ' + (el.getAttribute('style') || '')) ? 'right' : 'left';
          const bold = !!tx && el.children.length === 1 && /^(strong|b)$/i.test(el.children[0].tagName) && cellText(el.children[0]) === tx;
          out.push({ t: 'p', text: tx, align, bold });
        } else if (tag === 'hr' || tag === 'br') { out.push({ t: 'p', text: '' }); }
        else if (el.children.length) walk(el);
        else { const tx = cellText(el); if (tx) out.push({ t: 'p', text: tx }); }
      }
    };
    walk(root);
    // 끝 빈 문단 정리
    while (out.length && out[out.length - 1].t === 'p' && !out[out.length - 1].text) out.pop();
    return out;
  }
  // x-spreadsheet 데이터 → [{name, rows}]
  function sheetToTables(data) {
    const arr = Array.isArray(data) ? data : data ? [data] : [];
    return arr.map((s, i) => {
      const rows = s?.rows || {}; let maxR = -1, maxC = -1;
      Object.keys(rows).forEach((ri) => { if (ri === 'len') return; const cells = rows[ri]?.cells || {}; Object.keys(cells).forEach((ci) => { const v = cells[ci]?.text; if (v !== undefined && v !== '') { maxR = Math.max(maxR, +ri); maxC = Math.max(maxC, +ci); } }); });
      const aoa = [];
      for (let r = 0; r <= maxR; r++) { const row = []; for (let c = 0; c <= maxC; c++) row.push(String(rows[r]?.cells?.[c]?.text ?? '')); aoa.push(row); }
      return { name: String(s?.name || `시트${i + 1}`).slice(0, 90), rows: aoa };
    }).filter((t) => t.rows.length);
  }
  function model(d) {
    const v = WD.latest ? WD.latest(d.id) : null;
    const c = v ? v.content : d.content;
    if (d.kind === 'sheet') {
      const tables = sheetToTables(c);
      return { title: d.title, kind: 'sheet', tables, blocks: [{ t: 'h', level: 1, text: d.title }, ...tables.flatMap((t) => [{ t: 'h', level: 2, text: t.name }, { t: 'table', rows: t.rows }])] };
    }
    if (d.kind === 'doc') {
      const blocks = htmlToBlocks(typeof c === 'string' ? c : '');
      if (!blocks.some((b) => b.t === 'h' && b.level === 1) && !(blocks[0] && blocks[0].text === d.title)) blocks.unshift({ t: 'h', level: 1, text: d.title });
      const tables = blocks.filter((b) => b.t === 'table').map((b, i) => ({ name: `표${i + 1}`, rows: b.rows }));
      return { title: d.title, kind: 'doc', html: typeof c === 'string' ? c : '', tables, blocks };
    }
    throw new Error('이 문서 종류는 PDF·한글·엑셀로 변환할 수 없습니다. (원본 파일 반출을 쓰세요)');
  }

  /* ---------- 숫자 판별 ---------- */
  function num(v) {
    const s = String(v ?? '').trim();
    if (!s || /^0\d/.test(s.replace(/[,\s]/g, '')) && s.replace(/[,\s]/g, '').length > 1) return null; // 전화번호·코드
    const m = s.replace(/^₩\s*/, '').replace(/\s*(원|개|명|건|회|%)$/, '').replace(/,/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(m)) return null;
    if (m.replace('-', '').replace('.', '').length > 15) return null;
    return Number(m);
  }
  const isTotalRow = (r) => /^(합\s*계|총\s*계|총\s*합계|소\s*계|계)$/.test(String(r[0] || '').trim());
  const colName = (i) => { let s = ''; i += 1; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  /* =====================================================================
   * PDF — 기존 html2pdf 출력(브랜딩 머리·꼬리) + 쪽번호
   * ===================================================================== */
  function blocksToHtml(m) {
    if (m.kind === 'doc' && m.html) return m.html;
    return m.blocks.map((b) => b.t === 'h' ? `<h${Math.min(b.level, 3)}>${hesc(b.text)}</h${Math.min(b.level, 3)}>` : b.t === 'table' ? `<table>${b.rows.map((r, i) => `<tr>${r.map((c) => i === 0 ? `<th>${hesc(c)}</th>` : `<td>${hesc(c)}</td>`).join('')}</tr>`).join('')}</table>` : `<p>${hesc(b.text)}</p>`).join('');
  }
  function printable(m) {
    const node = WD.editors.doc.printable(m.title, blocksToHtml(m));
    node.style.width = '718px'; node.style.background = '#fff'; node.style.boxSizing = 'border-box';
    const st = document.createElement('style');
    st.textContent = '.print-doc table{border-collapse:collapse;width:100%;margin:6px 0}.print-doc td,.print-doc th{border:1px solid #888;padding:4px 6px;font-size:12px}.print-doc th{background:#eef2f7}.print-doc tr{page-break-inside:avoid}';
    try { if (WD.style && WD.style.enabled() && WD.style.list().length) st.textContent += WD.style.css(WD.style.theme(m)); } catch (e) { /* 기본 서식 유지 */ }
    node.prepend(st);
    return node;
  }
  async function toPdf(m) {
    await loadScript(WD.ui.LIBS.html2pdf);
    const node = printable(m);
    const w = window.html2pdf().set({ margin: [10, 10, 14, 10], filename: 'x.pdf', image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, useCORS: true }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', 'h1', 'h2', 'h3'] } }).from(node).toPdf();
    const pdf = await w.get('pdf');
    const n = pdf.internal.getNumberOfPages();
    const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
    for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(9); pdf.setTextColor(120); pdf.text(`${i} / ${n}`, pw / 2, ph - 5, { align: 'center' }); }
    return pdf.output('blob');
  }

  /* =====================================================================
   * HWPX (OWPML) — 한컴 빈 문서에서 뽑은 골격(assets/hwpx/skeleton.json) + 본문 section0 생성
   * ===================================================================== */
  let skeletonP = null;
  const skeleton = () => (skeletonP = skeletonP || fetch('assets/hwpx/skeleton.json?v=20261213b').then((r) => { if (!r.ok) throw new Error('한글 양식 골격을 불러오지 못했습니다.'); return r.json(); }).catch((e) => { skeletonP = null; throw e; }));
  const TEXT_W = 42520; // A4 폭 59528 - 좌우 여백 8504*2 (HWPUNIT)
  /* 서식 카드(WD.style): 카드가 있을 때만 적용, 없으면 기존 값 그대로 */
  function styleT(m) {
    try { const S = window.WD && WD.style; if (!S || (S.enabled && !S.enabled()) || !(S.list && S.list().length)) return null; return S.theme(m); } catch (e) { return null; }
  }
  const sHex = (v, d) => { const s = String(v || '').replace(/^#/, '').toUpperCase(); return /^[0-9A-F]{6}$/.test(s) ? s : d; };
  function patchHeader(h, T) {
    // 글자 모양 추가: 7 제목(16pt 굵게) 8 소제목(12pt 굵게) 9 본문 굵게 10 표 머리글(굵게)
    const base = (h.match(/<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/) || [])[0];
    const pBase = (h.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/) || [])[0];
    const bBase = (h.match(/<hh:borderFill id="2"[\s\S]*?<\/hh:borderFill>/) || [])[0];
    if (!base || !pBase || !bBase) throw new Error('한글 양식 골격이 올바르지 않습니다.');
    const cp = (id, height, bold, color) => base.replace('id="0"', `id="${id}"`).replace(/height="\d+"/, `height="${height}"`).replace(/textColor="[^"]*"/, (x) => color ? `textColor="#${color}"` : x).replace(/(<hh:offset [^>]*\/>)/, bold ? '$1<hh:bold/>' : '$1');
    const charAdd = T ? [cp(7, Math.round(T.title.size * 100), T.title.bold !== false, sHex(T.title.color)), cp(8, Math.round(T.h2.size * 100), T.h2.bold !== false, sHex(T.h2.color)), cp(9, Math.round(T.body.size * 100), true, sHex(T.body.color)), cp(10, Math.round(T.th.size * 100), T.th.bold !== false, sHex(T.th.color))].join('') : [cp(7, 1600, true), cp(8, 1200, true), cp(9, 1000, true), cp(10, 1000, true)].join('');
    const pp = (id, align, prev, next) => pBase.replace('id="0"', `id="${id}"`).replace(/horizontal="\w+"/, `horizontal="${align}"`).replace(/<hc:prev value="0"/g, `<hc:prev value="${prev}"`).replace(/<hc:next value="0"/g, `<hc:next value="${next}"`);
    const paraAdd = [pp(20, 'CENTER', 0, 1400), pp(21, 'LEFT', 1000, 400), pp(22, 'CENTER', 0, 0), pp(23, 'RIGHT', 0, 0), pp(24, 'LEFT', 0, 0)].join('');
    const solid = (s) => s.replace(/<hh:(left|right|top|bottom)Border type="NONE" width="[^"]*"/g, '<hh:$1Border type="SOLID" width="0.12 mm"');
    const bf3 = solid(bBase.replace('id="2"', 'id="3"'));
    const bf4 = solid(bBase.replace('id="2"', 'id="4"')).replace(/faceColor="[^"]*"/, `faceColor="#${T ? sHex(T.th.fill, 'E8EEF5') : 'E8EEF5'}"`);
    const bump = (xml, tag, add) => xml.replace(new RegExp(`<hh:${tag} itemCnt="(\\d+)"`), (m0, n) => `<hh:${tag} itemCnt="${+n + add}"`);
    let out = h;
    out = bump(out, 'charProperties', 4).replace('</hh:charProperties>', charAdd + '</hh:charProperties>');
    out = bump(out, 'paraProperties', 5).replace('</hh:paraProperties>', paraAdd + '</hh:paraProperties>');
    out = bump(out, 'borderFills', 2).replace('</hh:borderFills>', bf3 + bf4 + '</hh:borderFills>');
    return out;
  }
  function hwpxSection(sec0, m) {
    let pid = 1;
    const P = (text, para = 0, chr = 0) => `<hp:p id="${pid++}" paraPrIDRef="${para}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${chr}"><hp:t>${xesc(text)}</hp:t></hp:run></hp:p>`;
    const table = (rows) => {
      const R = rows.length, C = Math.max(...rows.map((r) => r.length));
      const cw = Math.floor(TEXT_W / C), rh = 1800;
      const tr = rows.map((r, ri) => `<hp:tr>${Array.from({ length: C }, (_, ci) => {
        const v = r[ci] ?? ''; const head = ri === 0; const n = num(v);
        const para = head ? 22 : n !== null ? 23 : 24;
        return `<hp:tc name="" header="${head ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${head ? 4 : 3}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${P(v, para, head || isTotalRow(r) ? 10 : 0)}</hp:subList><hp:cellAddr colAddr="${ci}" rowAddr="${ri}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${cw}" height="${rh}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc>`;
      }).join('')}</hp:tr>`).join('');
      const tid = 1000 + pid;
      return `<hp:p id="${pid++}" paraPrIDRef="24" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl id="${tid}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${R}" colCnt="${C}" cellSpacing="0" borderFillIDRef="3" noAdjust="0"><hp:sz width="${cw * C}" widthRelTo="ABSOLUTE" height="${rh * R}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${tr}</hp:tbl><hp:t></hp:t></hp:run></hp:p>`;
    };
    const body = [];
    let first = null;
    m.blocks.forEach((b) => {
      if (b.t === 'h' && b.level === 1 && first === null) { first = b.text; return; }
      if (b.t === 'h') body.push(P(b.text, 21, b.level <= 2 ? 8 : 9));
      else if (b.t === 'li') body.push(P(`${b.ordered ? b.n + '.' : '•'} ${b.text}`, 0, 0));
      else if (b.t === 'table') { body.push(table(b.rows)); body.push(P('', 0, 0)); }
      else body.push(P(b.text, b.align === 'center' ? 20 : b.align === 'right' ? 23 : 0, b.bold ? 9 : 0));
    });
    // 첫 문단(구역 설정 포함)에 제목을 넣음
    let s = sec0.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, '');
    s = s.replace('<hp:p id="0" paraPrIDRef="0"', '<hp:p id="0" paraPrIDRef="20"')
      .replace(/<hp:run charPrIDRef="0"><hp:t><\/hp:t><\/hp:run>/, `<hp:run charPrIDRef="7"><hp:t>${xesc(first ?? m.title)}</hp:t></hp:run>`);
    return s.replace('</hs:sec>', body.join('') + '</hs:sec>');
  }
  async function toHwpx(m) {
    await loadScript(LIB.jszip);
    const sk = await skeleton();
    const zip = new window.JSZip();
    zip.file('mimetype', sk.mimetype || 'application/hwp+zip', { compression: 'STORE' });
    const f = sk.files;
    zip.file('version.xml', f['version.xml']);
    zip.file('Contents/header.xml', patchHeader(f['Contents/header.xml'], styleT(m)));
    zip.file('Contents/section0.xml', hwpxSection(f['Contents/section0.xml'], m));
    zip.file('Preview/PrvText.txt', m.blocks.filter((b) => b.text).slice(0, 40).map((b) => b.text).join('\r\n').slice(0, 1000));
    zip.file('settings.xml', f['settings.xml']);
    zip.file('META-INF/container.rdf', f['META-INF/container.rdf']);
    zip.file('Contents/content.hpf', f['Contents/content.hpf'].replace('<opf:title/>', `<opf:title>${xesc(m.title)}</opf:title>`));
    zip.file('META-INF/container.xml', f['META-INF/container.xml']);
    zip.file('META-INF/manifest.xml', f['META-INF/manifest.xml']);
    return zip.generateAsync({ type: 'blob', mimeType: 'application/hwp+zip', compression: 'DEFLATE' });
  }

  /* =====================================================================
   * DOCX (한글에서도 열림) — 최소 OOXML
   * ===================================================================== */
  async function toDocx(m) {
    await loadScript(LIB.jszip);
    const T = styleT(m); const FF = T ? T.font.family : 'Malgun Gothic', FE = T ? (T.font.eastAsia || T.font.family) : '맑은 고딕';
    const COLOR = (c) => (T && c && sHex(c) && sHex(c) !== '000000') ? `<w:color w:val="${sHex(c)}"/>` : '';
    const R = (t, { b = false, sz = 22, c = '' } = {}) => `<w:r><w:rPr><w:rFonts w:ascii="${FF}" w:hAnsi="${FF}" w:eastAsia="${FE}"/>${b ? '<w:b/>' : ''}${COLOR(c)}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${xesc(t)}</w:t></w:r>`;
    const P = (t, { align = 'left', b = false, sz = 22, after = 80, before = 0, c = '' } = {}) => `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}"/>${align !== 'left' ? `<w:jc w:val="${align === 'center' ? 'center' : 'right'}"/>` : ''}</w:pPr>${t ? R(t, { b, sz, c }) : ''}</w:p>`;
    const tbl = (rows) => {
      const C = Math.max(...rows.map((r) => r.length)); const w = Math.floor(9638 / C);
      return `<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="${T ? sHex(T.table.border, '808080') : '808080'}"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array.from({ length: C }, () => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.map((r, ri) => `<w:tr>${ri === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: C }, (_, ci) => { const v = r[ci] ?? ''; return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${ri === 0 ? `<w:shd w:val="clear" w:color="auto" w:fill="${T ? sHex(T.th.fill, 'E8EEF5') : 'E8EEF5'}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>${P(v, { align: ri === 0 ? 'center' : num(v) !== null ? 'right' : 'left', b: ri === 0 || isTotalRow(r), sz: T ? Math.round((ri === 0 ? T.th.size : T.td.size) * 2) : 20, after: 0, c: T ? (ri === 0 ? T.th.color : T.td.color) : '' })}</w:tc>`; }).join('')}</w:tr>`).join('')}</w:tbl>`;
    };
    const body = m.blocks.map((b) => b.t === 'h' ? P(b.text, { align: b.level === 1 ? (T ? String(T.title.align || 'center').toLowerCase() : 'center') : 'left', b: true, c: T ? (b.level === 1 ? T.title.color : T.h2.color) : '', sz: T ? Math.round((b.level === 1 ? T.title.size : T.h2.size) * 2) : b.level === 1 ? 32 : 24, before: b.level === 1 ? 0 : 200, after: b.level === 1 ? 280 : 100 }) : b.t === 'li' ? P(`${b.ordered ? b.n + '.' : '•'} ${b.text}`) : b.t === 'table' ? tbl(b.rows) + P('') : P(b.text, { align: b.align || 'left', b: b.bold })).join('');
    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const zip = new window.JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
    zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FF}" w:hAnsi="${FF}" w:eastAsia="${FE}" w:cs="${FF}"/><w:sz w:val="${T ? Math.round(T.body.size * 2) : 22}"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`);
    zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xesc(m.title)}</dc:title><dc:creator>Wooridoori DMS</dc:creator></cp:coreProperties>`);
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${T ? Math.round(T.page.marginMm.top * 56.7) : 1418}" w:right="${T ? Math.round(T.page.marginMm.right * 56.7) : 1134}" w:bottom="${T ? Math.round(T.page.marginMm.bottom * 56.7) : 1418}" w:left="${T ? Math.round(T.page.marginMm.left * 56.7) : 1134}" w:header="851" w:footer="851" w:gutter="0"/></w:sectPr></w:body></w:document>`);
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  /* =====================================================================
   * XLSX — 표는 시트별, 숫자는 숫자 서식, 합계 행은 SUM 수식, 머리글 굵게·열 너비
   * ===================================================================== */
  // 표 → [{name, rows, cells:[[{v, f?}]]}] (구글 시트와 공용)
  function sheetsFor(m) {
    let tables = m.tables.length ? m.tables : [{ name: '본문', rows: [['내용'], ...m.blocks.filter((b) => b.t !== 'table').map((b) => [b.text])] }];
    if (m.kind === 'doc' && m.tables.length) {
      const text = m.blocks.filter((b) => b.t !== 'table' && b.text && !(b.t === 'h' && b.level === 1)).map((b) => [b.text]);
      if (text.length) tables = [...tables, { name: '본문', rows: [['내용'], ...text] }];
    }
    const used = new Set();
    return tables.map((t, i) => {
      let name = String(t.name || `표${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || `표${i + 1}`;
      while (used.has(name)) name = name.slice(0, 25) + '_' + i; used.add(name);
      const rows = t.rows;
      const cells = rows.map((r, ri) => r.map((v, ci) => {
        const s = String(v ?? '');
        if (s.startsWith('=')) return { f: s.slice(1), v: null };
        if (ri > 0 && isTotalRow(r) && ci > 0) {
          const nums = rows.slice(1, ri).map((x) => num(x[ci])).filter((x) => x !== null);
          if (nums.length && (num(s) !== null || s === '')) return { f: `SUM(${colName(ci)}2:${colName(ci)}${ri})`, v: nums.reduce((a, b) => a + b, 0) };
        }
        const n = ri > 0 ? num(s) : null;
        return n !== null ? { v: n, numFmt: /\./.test(s) ? '#,##0.##' : '#,##0' } : { v: s };
      }));
      return { name, rows, cells };
    });
  }
  async function toXlsx(m) {
    const T = styleT(arguments[0]); const XB = 'FF' + (T ? sHex(T.table.border, '999999') : '999999'), XH = 'FF' + (T ? sHex(T.th.fill, 'E8EEF5') : 'E8EEF5'), XT = 'FF' + (T ? sHex(T.table.totalFill, 'F5F5F5') : 'F5F5F5');
    const XF = (bold, c, sz) => T ? { bold, name: T.font.family, size: sz, color: { argb: 'FF' + sHex(c, '000000') } } : { bold: true };
    await loadScript(LIB.exceljs);
    const wb = new window.ExcelJS.Workbook(); wb.creator = 'Wooridoori DMS'; wb.created = new Date();
    sheetsFor(m).forEach((s) => {
      const ws = wb.addWorksheet(s.name, { views: [{ state: 'frozen', ySplit: 1 }], pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
      s.cells.forEach((r, ri) => r.forEach((c, ci) => {
        const cell = ws.getCell(ri + 1, ci + 1);
        cell.value = c.f ? { formula: c.f, result: c.v ?? undefined } : c.v;
        if (c.numFmt || c.f) cell.numFmt = c.numFmt || '#,##0';
        cell.border = { top: { style: 'thin', color: { argb: XB } }, left: { style: 'thin', color: { argb: XB } }, bottom: { style: 'thin', color: { argb: XB } }, right: { style: 'thin', color: { argb: XB } } };
        cell.alignment = { vertical: 'middle', wrapText: true, horizontal: ri === 0 ? 'center' : typeof c.v === 'number' || c.f ? 'right' : 'left' };
        if (ri === 0) { cell.font = XF(T ? T.th.bold !== false : true, T && T.th.color, T && T.th.size); cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XH } }; }
        else if (isTotalRow(s.rows[ri])) { cell.font = XF(true, T && T.td.color, T && T.td.size); cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XT } }; }
        else if (T) { cell.font = XF(false, T.td.color, T.td.size); }
      }));
      const C = Math.max(1, ...s.rows.map((r) => r.length));
      for (let ci = 0; ci < C; ci++) {
        const w = Math.max(...s.rows.map((r) => Array.from(String(r[ci] ?? '')).reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)));
        ws.getColumn(ci + 1).width = Math.min(60, Math.max(8, w + 2));
      }
    });
    const buf = await wb.xlsx.writeBuffer();
    return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  /* =====================================================================
   * 구글 시트 — Apps Script 웹앱 커넥터 (server/google-sheets/Code.gs)
   * ===================================================================== */
  function gsReady() { const c = cfg(); return !!(c.gsUrl && c.gsKey); }
  async function gsCall(body) {
    const c = cfg();
    if (!c.gsUrl || !c.gsKey) throw new Error('구글 시트 연결이 설정되지 않았습니다.');
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(c.gsUrl)) throw new Error('웹앱 주소 형식이 올바르지 않습니다 (https://script.google.com/macros/s/…/exec).');
    const r = await fetch(c.gsUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, key: c.gsKey }), redirect: 'follow' });
    let j = null; try { j = await r.json(); } catch (e) { throw new Error('구글 시트 응답을 읽지 못했습니다 (웹앱 배포 설정 확인: 액세스 = 모든 사용자).'); }
    if (!j || !j.ok) throw new Error('구글 시트 오류: ' + (j?.error || r.status));
    return j;
  }
  function guardForCloud(d) {
    if (WD.folder && WD.folder(d.folderId)?.ceoOnly) throw new Error('대표 전용 폴더의 문서는 구글 시트로 보낼 수 없습니다.');
  }
  const mask = (s) => (WD.docai?.maskPII ? WD.docai.maskPII(String(s ?? '')) : String(s ?? ''));
  function gsPayload(m) {
    return sheetsFor(m).map((s) => ({ name: s.name, rows: s.cells.map((r) => r.map((c) => (c.f ? '=' + c.f : typeof c.v === 'number' ? c.v : mask(c.v)))) }));
  }
  async function toGsheet(d, m) {
    guardForCloud(d);
    const j = await gsCall({ action: 'create', title: `${ymd()}_${safeBase(m.title)}`, sheets: gsPayload(m), source: { docId: d.id, kind: d.kind } });
    return j;
  }

  /* ---------- 실행 ---------- */
  async function build(d, fmt) { return buildModel(model(d), fmt); }
  async function buildModel(m, fmt) {
    const P = WD.fmtxPlus;
    if (fmt === 'hwp') fmt = 'hwpx';
    if (P && fmt === 'pptx') return P.toPptx(m);
    if (P && (fmt === 'png' || fmt === 'jpg')) return P.toImage(m, fmt);
    if (P && fmt === 'csv') return P.toCsv(m);
    if (P && fmt === 'txt') return P.toTxt(m);
    if (P && fmt === 'md') return P.toMd(m);
    if (P && fmt === 'html') return P.toHtml(m);
    if (fmt === 'pdf') return toPdf(m);
    if (fmt === 'hwpx') return toHwpx(m);
    if (fmt === 'docx') return toDocx(m);
    if (fmt === 'xlsx') return toXlsx(m);
    throw new Error('알 수 없는 형식: ' + fmt);
  }
  const handles = (kind, fmt) => (kind === 'doc' || kind === 'sheet') && !!FORMATS[fmt] && !(kind === 'sheet' && (fmt === 'xlsx' || fmt === 'csv'));
  const fileName = (title, fmt) => `${ymd()}_${safeBase(title)}.${FORMATS[fmt === 'hwp' ? 'hwpx' : fmt].ext}`;
  /**
   * 문서함 밖 내용(AI 채팅 답변 등)을 파일로. m: 문서 모델(WD.fmtxPlus.mdToModel 결과)
   * 반환 {ok, name, url?}. 권한·감사 로그는 WD.sec.exportDoc 그대로.
   */
  async function exportModel(m, fmt, { source = 'ai-chat', quiet = false } = {}) {
    if (fmt === 'hwp') fmt = 'hwpx';
    if (!FORMATS[fmt]) throw new Error('알 수 없는 형식: ' + fmt);
    const target = { type: source, id: null, title: m.title };
    if (fmt === 'gsheet') {
      if (!gsReady()) {
        const name = fileName(m.title, 'xlsx');
        const ok = await WD.sec.exportDoc(target, 'XLSX', async () => { WD.sec.saveBlob(await toXlsx(m), name); });
        if (ok && !quiet) WD.ui.toast('구글 시트 연결 전이라 엑셀 파일로 내려받았습니다. Google 시트에서 [파일 > 가져오기]로 열 수 있어요.', 'info');
        return { ok, name, fmt: 'xlsx' };
      }
      let res = null;
      const ok = await WD.sec.exportDoc(target, 'GSHEET', async () => { res = await toGsheet({ id: null, kind: 'doc', folderId: null }, m); });
      if (ok && res?.url) { window.open(res.url, '_blank', 'noopener'); lastSheets.unshift({ at: new Date().toISOString(), title: m.title, url: res.url }); lastSheets.length = Math.min(lastSheets.length, 10); saveCfg({ recent: lastSheets }); }
      return { ok, name: m.title, url: res?.url || '', fmt };
    }
    const name = fileName(m.title, fmt);
    if (!quiet) WD.ui.toast(`${FORMATS[fmt].label} 만드는 중…`);
    const ok = await WD.sec.exportDoc(target, fmt.toUpperCase(), async () => { WD.sec.saveBlob(await buildModel(m, fmt), name); });
    return { ok, name, fmt };
  }
  /** 보안 게이트 통과 후 내보내기. 반환: 성공 여부 */
  async function run(dOrId, fmt, { quiet = false } = {}) {
    const d = typeof dOrId === 'string' ? WD.doc(dOrId) : dOrId;
    if (!d) { WD.ui.toast('문서를 찾을 수 없습니다.', 'error'); return false; }
    if (fmt === 'hwp') fmt = 'hwpx';
    if (!FORMATS[fmt]) return false;
    if ((fmt === 'xlsx' || fmt === 'csv') && d.kind === 'sheet' && WD.exportDoc) return WD.exportDoc(d, fmt);
    if (fmt === 'gsheet') {
      if (!gsReady()) {
        const ok = await WD.sec.exportDoc(d, 'XLSX', async () => { WD.sec.saveBlob(d.kind === 'sheet' ? await WD.editors.sheet.toXlsxBlob(WD.latest(d.id).content) : await build(d, 'xlsx'), `${ymd()}_${safeBase(d.title)}.xlsx`); });
        if (ok) WD.ui.toast('구글 시트 연결 전이라 엑셀 파일로 내려받았습니다. Google 시트에서 [파일 > 가져오기]로 열 수 있어요. (AI 학습 센터 > 자동화·연결에서 연결 설정)', 'info');
        return ok;
      }
      let res = null;
      const ok = await WD.sec.exportDoc(d, 'GSHEET', async () => { res = await toGsheet(d, model(d)); });
      if (ok && res?.url) {
        const w = window.open(res.url, '_blank', 'noopener');
        WD.ui.toast(w ? '구글 시트를 만들었습니다.' : '구글 시트를 만들었습니다. 알림함/문서 메모의 링크로 열 수 있어요.', 'success');
        try { if (WD.notify) WD.notify({ title: '구글 시트 생성', body: d.title, link: res.url }); } catch (e) { /* noop */ }
        lastSheets.unshift({ at: new Date().toISOString(), title: d.title, url: res.url }); lastSheets.length = Math.min(lastSheets.length, 10);
        saveCfg({ recent: lastSheets });
      }
      return ok;
    }
    if (!quiet) WD.ui.toast(`${FORMATS[fmt].label} 만드는 중…`);
    return WD.sec.exportDoc(d, fmt.toUpperCase(), async () => {
      const blob = await build(d, fmt);
      WD.sec.saveBlob(blob, fileName(d.title, fmt));
    });
  }
  const lastSheets = Array.isArray(cfg().recent) ? cfg().recent : [];

  /* ---------- 버튼 줄 (문서 화면·AI 결과) ---------- */
  function barHTML(docId, { compact = false } = {}) {
    const u = WD.auth?.currentRaw?.();
    if (!docId || !WD.sec?.canExport?.(u)) return '';
    const d = WD.doc ? WD.doc(docId) : null;
    if (!d || (d.kind !== 'doc' && d.kind !== 'sheet')) return '';
    const def = cfg().def || '';
    const I = (n) => (WD.icon ? WD.icon(n, 'xs') : '');
    const btn = (k) => `<button type="button" class="btn sm ${k === def ? 'primary' : 'ghost'}" data-fmtx="${k}" data-doc="${hesc(docId)}" title="${k === 'hwpx' ? HWP_NOTE : k === 'docx' ? '한글·워드에서 여는 DOCX (HWPX가 안 열릴 때)' : FORMATS[k].label + '로 내보내기 (기록됨)'}">${I(FORMATS[k].icon)} ${k === 'docx' ? 'DOCX' : FORMATS[k].label}</button>`;
    const main = ['pdf', 'hwpx', 'xlsx', 'gsheet', 'pptx', 'docx'];
    const more = ORDER.filter((k) => !main.includes(k));
    return `<span class="fmtx-bar row gap-s wrap" data-fmtx-bar>${compact ? '' : '<span class="tiny muted">파일로 만들기</span>'}${main.map(btn).join('')}<details class="fmtx-more" style="display:inline-block"><summary class="btn sm ghost" style="list-style:none;cursor:pointer">더보기 ▾</summary><span class="row gap-s wrap" style="margin-top:4px">${more.map(btn).join('')}</span></details></span>`;
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-fmtx][data-doc]');
    if (!b) return;
    e.preventDefault();
    if (b.disabled) return;
    const old = b.innerHTML; b.disabled = true; b.textContent = '만드는 중…';
    try { await run(b.dataset.doc, b.dataset.fmtx); } finally { b.disabled = false; b.innerHTML = old; }
  });

  /* ---------- 한 줄 명령 → 생성 직후 자동 내보내기 ---------- */
  let lastCmd = { text: '', at: 0 };
  let forced = null; // { fmt, at }
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !/^(TEXTAREA|INPUT)$/.test(t.tagName) || (t.type && !/^(text|search|textarea)$/.test(t.type) && t.tagName === 'INPUT')) return;
    const v = String(t.value || '');
    if (v.trim().length >= 4) lastCmd = { text: v, at: Date.now() };
  }, true);
  function consumeCmd() { lastCmd = { text: '', at: 0 }; forced = null; }
  function pendingFormat(note) {
    if (forced && Date.now() - forced.at < 20 * 60 * 1000) { const f = forced.fmt; forced = null; return f; }
    if (!/AI|OPCT/i.test(String(note || ''))) return null;
    if (lastCmd.text && Date.now() - lastCmd.at < 30 * 60 * 1000) { const f = detect(lastCmd.text); if (f) { lastCmd = { text: '', at: 0 }; return f; } }
    return cfg().def || null;
  }
  const autoDone = new Set();
  function scheduleAuto(docId, fmt) {
    if (!docId || !fmt || autoDone.has(docId)) return;
    autoDone.add(docId);
    if (!WD.sec?.canExport?.(WD.auth?.currentRaw?.())) return;
    setTimeout(() => { run(docId, fmt).catch((e) => WD.ui.toast('자동 내보내기 실패: ' + e.message, 'error')); }, 900);
  }
  function hook() {
    if (WD.wf?.createDoc && !WD.wf.createDoc.__fmtx) {
      const orig = WD.wf.createDoc;
      WD.wf.createDoc = function (o, ...rest) {
        const d = orig.call(this, o, ...rest);
        try { const f = d && (d.kind === 'doc' || d.kind === 'sheet') ? pendingFormat(o?.note) : null; if (f) scheduleAuto(d.id, f); } catch (e) { /* noop */ }
        return d;
      };
      WD.wf.createDoc.__fmtx = true;
    }
    const da = WD.docai;
    if (da?.applyJob && !da.applyJob.__fmtx) {
      const orig = da.applyJob;
      da.applyJob = function (job, ...rest) {
        const j = typeof job === 'string' ? (WD.db?.aiJobs || []).find((x) => x.id === job) : job;
        const f = j ? (j.opct?.format && FORMATS[j.opct.format] ? j.opct.format : detect(j.prompt || j.opct?.instruction || '')) : null;
        if (f) forced = { fmt: f, at: Date.now() };
        const r = orig.call(this, job, ...rest);
        Promise.resolve(r).then(() => {
          const jj = j?.id ? (WD.db?.aiJobs || []).find((x) => x.id === j.id) || j : j;
          if (f && jj?.resultDocId) scheduleAuto(jj.resultDocId, f);
          forced = null;
        }, () => { forced = null; });
        return r;
      };
      da.applyJob.__fmtx = true;
    }
  }
  hook();
  document.addEventListener('DOMContentLoaded', hook);
  window.addEventListener('load', hook);

  /* ---------- 설정 카드 (AI 학습 센터 > 자동화·연결) ---------- */
  function renderSettings(host) {
    if (!host) return;
    const u = WD.auth?.currentRaw?.();
    if (!WD.isTop?.(u)) { host.innerHTML = ''; return; }
    const c = cfg();
    const I = (n) => (WD.icon ? WD.icon(n, 'xs') : '');
    host.innerHTML = `<div class="card mt-s" data-fmtx-card><h4>${I('download')} 문서 파일 형식 · 구글 시트 연결</h4>
      <p class="tiny muted">문서 화면과 AI 결과에 [PDF] [한글(HWPX)] [엑셀] [구글 시트] 버튼이 생깁니다. 한 줄 명령에 "PDF로", "한글 파일로", "엑셀로", "구글 시트에"라고 쓰면 만든 직후 그 형식으로 바로 내보냅니다. 반출은 대표·관리자만 가능하고 감사 로그에 남습니다.</p>
      <label class="fld"><span>AI가 만든 문서의 기본 형식 (명령에 형식이 없을 때)</span><select data-fmtx-def>
        <option value="">자동 내보내기 안 함 (버튼만)</option>${ORDER.map((k) => `<option value="${k}" ${c.def === k ? 'selected' : ''}>${FORMATS[k].label}</option>`).join('')}</select></label>
      <div class="grid2 mt-s"><label class="fld"><span>구글 시트 웹앱 주소 (Apps Script /exec)</span><input data-gs-url placeholder="https://script.google.com/macros/s/…/exec" value="${hesc(c.gsUrl || '')}" autocomplete="off"></label>
      <label class="fld"><span>연결 키</span><input data-gs-key type="password" placeholder="${c.gsKey ? '저장됨 (바꾸려면 새로 입력)' : 'Apps Script setup()으로 만든 키'}" autocomplete="new-password"></label></div>
      <div class="row gap-s wrap mt-s"><button type="button" class="btn sm primary" data-gs-save>${I('check')} 저장</button><button type="button" class="btn sm ghost" data-gs-test>연결 시험</button>${c.gsUrl ? '<button type="button" class="btn sm ghost" data-gs-clear>연결 해제</button>' : ''}<span class="tiny muted" data-gs-state>${gsReady() ? '구글 시트 연결됨' : '구글 시트 미연결 — 버튼을 누르면 엑셀로 내려받습니다'}</span></div>
      <p class="tiny muted mt-xs">키는 이 브라우저에만 저장되고 화면에 다시 표시되지 않습니다. 설치 방법: 저장소 docs/GOOGLE-SHEETS.md</p>
      ${lastSheets.length ? `<details class="mt-s"><summary class="tiny">최근 만든 구글 시트 ${lastSheets.length}건</summary><ul class="tiny">${lastSheets.map((s) => `<li>${hesc(String(s.at).slice(0, 16).replace('T', ' '))} · <a href="${hesc(s.url)}" target="_blank" rel="noopener noreferrer">${hesc(s.title)}</a></li>`).join('')}</ul></details>` : ''}
    </div>`;
    const $ = (s) => host.querySelector(s);
    $('[data-fmtx-def]').addEventListener('change', (e) => { saveCfg({ def: e.target.value }); WD.ui.toast('기본 형식을 저장했습니다.'); });
    $('[data-gs-save]').addEventListener('click', () => {
      const url = $('[data-gs-url]').value.trim(); const key = $('[data-gs-key]').value.trim();
      if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { WD.ui.toast('웹앱 주소는 https://script.google.com/macros/s/…/exec 형식이어야 합니다.', 'error'); return; }
      saveCfg({ gsUrl: url, ...(key ? { gsKey: key } : {}) });
      try { WD.auditTx && WD.auditTx('SETTINGS', { type: 'setting', id: 'gsheet', name: '구글 시트 연결' }, '구글 시트 연결 설정 변경'); } catch (e) { /* noop */ }
      WD.ui.toast('구글 시트 연결을 저장했습니다.'); renderSettings(host);
    });
    $('[data-gs-test]').addEventListener('click', async () => {
      const st = $('[data-gs-state]'); st.textContent = '시험 중…';
      try { const j = await gsCall({ action: 'ping' }); st.textContent = `연결 성공 · 폴더 "${j.folder || '우리두리 DMS'}"`; } catch (e) { st.textContent = '연결 실패: ' + e.message; }
    });
    $('[data-gs-clear]')?.addEventListener('click', () => { saveCfg({ gsUrl: '', gsKey: '' }); WD.ui.toast('구글 시트 연결을 해제했습니다.'); renderSettings(host); });
  }

  WD.fmtx = { FORMATS, ORDER, HWP_NOTE, detect, exportModel, buildModel, fileName, consumeCmd, _printable: printable, _blocksToHtml: blocksToHtml, htmlToBlocks, sheetToTables, model, build, run, handles, barHTML, renderSettings, gsReady, gsCall, cfg, saveCfg, _sheetsFor: sheetsFor, _toHwpx: toHwpx, _toDocx: toDocx, _toXlsx: toXlsx, _toPdf: toPdf, _hook: hook };
})();
