/* =========================================================================
 * OPCT 연결 폴더 (데이터 다리) — DMS ⇄ 로컬 폴더 ⇄ OPCT/AI 에이전트
 * -------------------------------------------------------------------------
 * DMS 데이터는 이 브라우저(localStorage wd_db_v1 · IndexedDB wd_files_v1)에만 있으므로
 * 바깥 AI(OPCT, MCP 서버)는 직접 읽고 쓸 수 없습니다. 대표·관리자가 PC의 폴더 하나
 * (예: 문서\우리두리-AI)를 연결하면 그 아래 _sync/ 로 주고받습니다.
 *
 *   _sync/kb/wooridoori-kb.json   ← 내보내기 (MCP용 데이터 내보내기와 같은 형식 · 개인정보 마스킹 · 대표 전용 제외)
 *   _sync/status.json             ← 마지막 동기화 시각 · 건수
 *   _sync/inbox/*.json            → 가져오기: AI 작업(aiJobs) "검토 필요"로 등록 (원본 덮어쓰기 없음)
 *   _sync/inbox/done/             ← 처리한 작업 파일 보관
 *   _sync/inbox/error/            ← 형식 오류 파일 + 사유(.error.txt)
 *   _sync/outbox/<작업id>.json    ← 승인/반려 결과 (학습 루프용, 결정자는 역할만)
 *   _sync/requests/<요청id>.json  ← DMS에서 보낸 한 줄 명령 (OPCT가 감시해 우리두리 사무장이 처리)
 *   _sync/responses/<요청id>.json → OPCT 처리 상태 (running|done|failed|need_input) · 60초마다 읽음
 *
 * 하네스: 모든 가져오기는 초안. 승인·적용은 기존 한 줄 문서 AI 흐름(applyJob)을 그대로 사용
 *         (수정 → 새 버전, 신규 → DRAFT 문서). SNS 초안은 블로그 발행 대기 목록에만 넣고 게시하지 않음.
 * 작업 파일 스키마 v1: docs/OPCT-BRIDGE.md
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const CFG_KEY = 'wd_opct_bridge_cfg';
  const IDB_NAME = 'wd_opct_bridge';
  const IDB_STORE = 'kv';
  const TYPES = ['create', 'edit', 'receipt_rows', 'sns_draft'];
  const MAX_TEXT = 200000, MAX_ROWS = 3000, MAX_COLS = 60, MAX_FILES_PER_SYNC = 50;
  const supported = () => typeof window.showDirectoryPicker === 'function';
  const D = () => WD.docai;

  if (WD.AUDIT_LABEL) Object.assign(WD.AUDIT_LABEL, { OPCT_SYNC_IMPORT: 'OPCT 작업 가져오기', OPCT_SYNC_EXPORT: 'OPCT 데이터 내보내기', OPCT_REQUEST: 'OPCT 명령 요청' });

  /* ---------------- 설정 ---------------- */
  function cfg() { try { return { auto: false, lastSync: null, lastResult: null, sig: '', ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') }; } catch (e) { return { auto: false, lastSync: null, lastResult: null, sig: '' }; } }
  function saveCfg(p) { const v = { ...cfg(), ...p }; localStorage.setItem(CFG_KEY, JSON.stringify(v)); return v; }

  /* ---------------- 폴더 핸들 보관 (IndexedDB) ---------------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function kv(mode, fn) {
    const db = await idb();
    try { return await new Promise((res, rej) => { const t = db.transaction(IDB_STORE, mode); const st = t.objectStore(IDB_STORE); const q = fn(st); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); }
    finally { db.close(); }
  }
  let memHandle = null; // 테스트·IndexedDB 불가 환경용
  async function loadHandle() { if (memHandle) return memHandle; try { return (await kv('readonly', (s) => s.get('root'))) || null; } catch (e) { return null; } }
  async function saveHandle(h) { memHandle = h; try { await kv('readwrite', (s) => s.put(h, 'root')); } catch (e) { /* 구조화 복제 불가(가짜 핸들 등) → 메모리만 */ } }
  async function clearHandle() { memHandle = null; try { await kv('readwrite', (s) => s.delete('root')); } catch (e) { /* noop */ } }

  async function permission(h, request = false) {
    if (!h) return 'none';
    if (typeof h.queryPermission !== 'function') return 'granted';
    const o = { mode: 'readwrite' };
    let p = await h.queryPermission(o);
    if (p !== 'granted' && request && typeof h.requestPermission === 'function') p = await h.requestPermission(o);
    return p;
  }
  function requireTop() { const u = WD.auth.current(); if (!WD.isTop(u)) throw new Error('OPCT 연결 폴더는 대표·관리자만 사용할 수 있습니다.'); return u; }

  /* ---------------- 파일 도우미 ---------------- */
  async function dirAt(root, path, create = true) { let d = root; for (const p of path.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p, { create }); return d; }
  async function writeText(dir, name, text) { const fh = await dir.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(text); await w.close(); }
  const writeJson = (dir, name, obj) => writeText(dir, name, JSON.stringify(obj, null, 1));
  async function readText(fh) { const f = await fh.getFile(); return f.text(); }
  async function moveFile(fromDir, name, toDir, text) { await writeText(toDir, name, text); await fromDir.removeEntry(name); }
  async function ensureLayout(root) { for (const p of ['_sync/kb', '_sync/inbox/done', '_sync/inbox/error', '_sync/outbox', '_sync/requests', '_sync/responses']) await dirAt(root, p, true); }

  /* ---------------- 연결 / 해제 ---------------- */
  async function connect() {
    requireTop();
    if (!supported()) throw new Error('이 브라우저는 폴더 연결을 지원하지 않습니다. PC의 크롬 또는 엣지에서 열어 주세요.');
    const h = await window.showDirectoryPicker({ id: 'wooridoori-opct', mode: 'readwrite' });
    return attach(h);
  }
  /** 핸들 직접 연결 (showDirectoryPicker 결과 또는 테스트용 가짜 핸들) */
  async function attach(h) {
    requireTop();
    if ((await permission(h, true)) !== 'granted') throw new Error('폴더 쓰기 권한이 허용되지 않았습니다.');
    await ensureLayout(h); await saveHandle(h);
    saveCfg({ folderName: h.name, sig: '', connected: true });
    refreshButtons();
    WD.auditTx('OPCT_SYNC_EXPORT', { type: 'opct', name: h.name }, `OPCT 연결 폴더 연결 · "${h.name}"`);
    return h.name;
  }
  async function disconnect() { requireTop(); stopAuto(); await clearHandle(); saveCfg({ auto: false, folderName: '', sig: '', connected: false }); refreshButtons(); WD.auditTx('OPCT_SYNC_EXPORT', { type: 'opct', name: 'disconnect' }, 'OPCT 연결 폴더 연결 해제'); }
  async function state() {
    const h = await loadHandle();
    const c = cfg();
    return { supported: supported(), connected: !!h, name: h?.name || c.folderName || '', permission: h ? await permission(h, false) : 'none', auto: !!c.auto, lastSync: c.lastSync, lastResult: c.lastResult };
  }

  /* ---------------- 마크다운 → HTML (작업 파일 본문용, 결과는 sanitizeHtml 통과) ---------------- */
  function inline(s) {
    return WD.esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>').replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  function mdToHtml(md) {
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n'); const out = []; let i = 0;
    const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
    const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const n = Math.min(m[1].length, 4); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (isRow(l)) {
        const rows = []; while (i < lines.length && isRow(lines[i])) { rows.push(lines[i]); i++; }
        const body = rows.filter((r) => !/^[\s|:-]+$/.test(r));
        const [head, ...rest] = body;
        out.push('<table><thead><tr>' + cells(head).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>' + rest.map((r) => '<tr>' + cells(r).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
        continue;
      }
      if (/^\s*([-*]|\d+[.)])\s+/.test(l)) {
        const ordered = /^\s*\d+[.)]\s+/.test(l); const items = [];
        while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+[.)])\s+/, '')); i++; }
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      const para = []; while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*\||\s*([-*]|\d+[.)])\s+)/.test(lines[i])) { para.push(inline(lines[i])); i++; }
      if (para.length) out.push(`<p>${para.join('<br>')}</p>`); else { out.push(`<p>${inline(l)}</p>`); i++; }
    }
    return out.join('\n');
  }

  /* ---------------- 작업 파일 검증 ---------------- */
  function normalizeTask(t) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) return t;
    const o = { ...t };
    const c = o.content;
    if (c && typeof c === 'object' && !Array.isArray(c) && typeof c.value === 'string') o.content = c.value;
    if (o.type === 'sns_draft' && (o.content == null || (typeof o.content === 'string' && !o.content.trim()))) {
      const ig = o.instagram && typeof o.instagram === 'object' && !Array.isArray(o.instagram) ? o.instagram : {};
      const cap = typeof ig.caption === 'string' ? ig.caption.trim() : '';
      const slides = Array.isArray(ig.slides) ? ig.slides.map((s) => String(s == null ? '' : s).trim()).filter(Boolean) : [];
      const tags = Array.isArray(ig.hashtags) ? ig.hashtags.map((h) => String(h == null ? '' : h).trim().replace(/^#*/, '#')).filter((h) => h.length > 1) : [];
      if (cap || slides.length || tags.length) {
        const parts = [];
        const ttl = String(o.title || '').trim();
        if (ttl) parts.push('# ' + ttl);
        if (cap) parts.push(cap);
        if (slides.length) parts.push('## 카드뉴스 문구\n' + slides.map((s, i) => (i + 1) + '. ' + s).join('\n'));
        if (tags.length) parts.push(tags.join(' '));
        o.content = parts.join('\n\n');
      }
    }
    return o;
  }

  function validate(t) {
    const err = (m) => { throw new Error(m); };
    if (!t || typeof t !== 'object' || Array.isArray(t)) err('JSON 객체가 아닙니다.');
    // 정규화 (검사 전): PowerShell 등에서 content가 {"value":"…마크다운…"} 객체로 오는 경우 문자열로 풀고,
    // sns_draft 본문이 비어 있으면 instagram 캡션·카드 문구·해시태그로 마크다운 본문을 만든다. 그 밖의 객체는 아래 검사에서 오류.
    t = normalizeTask(t);
    if (t.v !== 1) err('지원하지 않는 스키마 버전입니다 (v:1 필요).');
    if (typeof t.id !== 'string' || !/^[\w.-]{1,80}$/.test(t.id)) err('id는 영문·숫자·_.- 1~80자여야 합니다.');
    if (!TYPES.includes(t.type)) err('type은 ' + TYPES.join(' | ') + ' 중 하나여야 합니다.');
    if (t.source != null && t.source !== 'opct') err("source는 'opct'여야 합니다.");
    const title = String(t.title || '').trim(); if (!title && t.type !== 'edit') err('title이 비어 있습니다.');
    if (title.length > 120) err('title이 너무 깁니다 (120자 이하).');
    const kind = t.type === 'receipt_rows' ? 'sheet' : t.type === 'sns_draft' ? 'doc' : t.kind || 'doc';
    if (!['doc', 'sheet'].includes(kind)) err("kind는 'doc' 또는 'sheet'여야 합니다.");
    if (kind === 'sheet') {
      if (!Array.isArray(t.content) || !t.content.every(Array.isArray)) err('시트 content는 2차원 배열이어야 합니다.');
      if (t.content.length > MAX_ROWS || t.content.some((r) => r.length > MAX_COLS)) err(`시트가 너무 큽니다 (최대 ${MAX_ROWS}행 × ${MAX_COLS}열).`);
      if (!t.content.length) err('시트 content가 비어 있습니다.');
    } else {
      if (typeof t.content !== 'string' || !t.content.trim()) err('문서 content는 마크다운 문자열이어야 합니다.');
      if (t.content.length > MAX_TEXT) err('문서가 너무 깁니다.');
    }
    if (t.type === 'edit' && !t.targetDocId) err('edit 작업에는 targetDocId가 필요합니다.');
    return { ...t, title, kind, instruction: String(t.instruction || '').slice(0, 500), folder: String(t.folder || '').slice(0, 120) };
  }
  const cellStr = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const colName = (c) => { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
  function aoaChanges(before, after) {
    const ch = []; const R = Math.max(before.length, after.length);
    for (let r = 0; r < R; r++) { const C = Math.max(before[r]?.length || 0, after[r]?.length || 0); for (let c = 0; c < C; c++) { const b = cellStr(before[r]?.[c]), a = cellStr(after[r]?.[c]); if (a !== b) ch.push({ cell: colName(c) + (r + 1), before: b, after: a }); } }
    return ch;
  }
  function resolveFolder(name, u) {
    const n = String(name || '').trim(); if (!n) return null;
    const ok = (f) => f && WD.sec.folderAccess(f, u) === 'edit';
    const fs = WD.db.folders || [];
    const hit = fs.find((f) => WD.folderPath(f.id) === n && ok(f)) || fs.find((f) => f.name === n && ok(f)) || fs.find((f) => (WD.folderPath(f.id).includes(n) || n.includes(f.name)) && ok(f));
    return hit?.id || null;
  }
  function scoreOf(issues) { const n = (s) => issues.filter((i) => i.sev === s).length; return Math.max(0, 100 - n('high') * 25 - n('mid') * 8 - n('low') * 2); }

  /* ---------------- 작업 파일 → AI 작업(검토 필요) ---------------- */
  async function importTask(raw, fileName, u) {
    // AI 비서 브리핑(type "brief") → 작업 보드 (docs/AI-SECRETARY.md). 검토 필요 목록에는 넣지 않음
    if (raw && raw.type === 'brief') { if (!WD.secretary?.ingest) throw new Error('AI 비서 모듈이 없습니다.'); return WD.secretary.ingest(raw, u); }
    const t = validate(raw);
    const d = D();
    const dup = (WD.db.aiJobs || []).find((j) => j.source === 'opct' && j.opctId === t.id);
    if (dup) return { dup: true, jobId: dup.id };
    if (t.type === 'sns_draft' && WD.sns?.blogDrafts?.list?.().some((x) => x.opctId === t.id)) return { dup: true };

    if (t.type === 'sns_draft') {
      if (!WD.sns?.blogDrafts) throw new Error('SNS 모듈이 없습니다.');
      const item = WD.sns.blogDrafts.add({ keyword: t.title, title: t.title, html: d.sanitizeHtml(mdToHtml(t.content)), tags: Array.isArray(t.tags) ? t.tags.map(String).slice(0, 10) : [], plannedAt: cleanAt(t.scheduledAt), source: 'opct', opctId: t.id, ...cleanSnsMedia(t) });
      WD.auditTx('OPCT_SYNC_IMPORT', { type: 'sns', id: item.id, name: t.title }, `OPCT SNS 초안 → 블로그 발행 대기 목록 (게시 안 함) · ${fileName}`);
      return { sns: true, draftId: item.id, outbox: { status: 'QUEUED', note: 'SNS 화면 블로그 발행 대기 목록에 저장됨 (게시는 사람이 직접)' } };
    }

    let intent = 'CREATE', target = null, result, diff = null, before = null;
    const p = d.profile();
    if (t.type === 'edit' || (t.type === 'receipt_rows' && t.targetDocId)) {
      target = WD.doc(t.targetDocId);
      if (!target) throw new Error('대상 문서를 찾을 수 없습니다: ' + t.targetDocId);
      if (!['doc', 'sheet'].includes(target.kind)) throw new Error('문서·시트만 수정할 수 있습니다 (파일·한글 문서는 신규 작성으로 보내 주세요).');
      if (WD.sec.level(target, u) === 'none') throw new Error('대상 문서에 접근 권한이 없습니다.');
      if (t.kind !== target.kind && t.type === 'edit') throw new Error(`대상 문서 종류(${target.kind})와 kind(${t.kind})가 다릅니다.`);
      intent = 'EDIT';
    }
    const latest = target ? WD.latest(target.id)?.content : null;
    if (t.kind === 'sheet') {
      let aoa = t.content.map((r) => r.map(cellStr));
      let name = 'Sheet1';
      if (target) {
        const sh0 = Array.isArray(latest) ? latest[0] : latest; name = sh0?.name || 'Sheet1';
        before = sh0 ? d.sheetAoa(sh0).map((r) => r.map(cellStr)) : [];
        if (t.type === 'receipt_rows') { while (before.length && before[before.length - 1].every((c) => !c)) before.pop(); aoa = [...before, ...aoa]; }
      }
      const sheet = [d.aoaToSheet(aoa, name)];
      if (target && Array.isArray(latest) && latest.length > 1) sheet.push(...latest.slice(1)); // 다른 시트는 그대로 보존
      const cellChanges = aoaChanges(before || [], aoa);
      result = { kind: 'sheet', sheet, cellChanges, title: target ? target.title : t.title, summary: t.instruction || 'OPCT에서 보낸 초안', tags: ['OPCT'], changes: t.instruction ? [t.instruction] : [], checks: [] };
      diff = { cells: cellChanges, total: cellChanges.length, numChanges: cellChanges.filter((c) => d.num(c.before) !== null || d.num(c.after) !== null).slice(0, 60).map((c) => c.cell + ': ' + (c.before || '(빈칸)') + ' → ' + c.after) };
    } else {
      const html = d.sanitizeHtml(mdToHtml(t.content));
      result = { kind: 'doc', html, title: target ? target.title : t.title, summary: t.instruction || 'OPCT에서 보낸 초안', tags: ['OPCT'], changes: t.instruction ? [t.instruction] : [], checks: [] };
      if (target) diff = d.textDiff(typeof latest === 'string' ? d.htmlToText(latest) : '', d.htmlToText(html));
    }
    const docType = d.detectDocType(t.title || target?.title || '', p) || null;
    const afterText = result.kind === 'sheet' ? d.sheetToMarkdown(result.sheet) : d.htmlToText(result.html);
    let issues = [];
    try {
      const tables = result.kind === 'sheet' ? result.sheet.map((x) => d.sheetAoa(x)) : d.htmlTables(result.html);
      issues = d.runChecks({ text: afterText, tables, docType, before: diff && result.kind !== 'sheet' && typeof latest === 'string' ? d.htmlToText(latest) : null, p, label: '결과' }).map((i) => ({ ...i, code: true }));
    } catch (e) { issues = [{ sev: 'low', cat: '검증', msg: '코드 검증을 건너뜀: ' + e.message, code: true }]; }
    const sevO = { high: 0, mid: 1, low: 2 }; issues.sort((a, b) => sevO[a.sev] - sevO[b.sev]);
    const folderId = resolveFolder(t.folder, u) || (target && WD.sec.folderAccess(WD.folder(target.folderId), u) === 'edit' ? target.folderId : null);

    const job = {
      id: WD.uid('aij'), at: WD.now(), actorId: u.id, actorName: (u.name || '') + ' · OPCT', prompt: ('[OPCT] ' + (t.instruction || t.title || '')).slice(0, 500), intent, docType, routeVia: 'opct',
      targetDocId: target?.id || null, targetTitle: target?.title || null, targetKind: target?.kind || null, baseVersion: target?.version || null, extraTargets: [],
      folderId, title: result.title, status: 'REVIEW_NEEDED', score: scoreOf(issues), high: issues.filter((i) => i.sev === 'high').length, mid: issues.filter((i) => i.sev === 'mid').length,
      engine: 'OPCT (외부 AI 초안)', tier: 'main', usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }, masked: false, parentJobId: null, chainRoot: null, chainDepth: 0,
      editMode: 'opct', usedData: false, usedRegs: false, source: 'opct', opctId: t.id, opctType: t.type, opctFile: fileName,
    };
    const payload = {
      result, diff: diff && { ...diff, rows: diff.rows?.slice(0, 600) }, issues,
      aiSummary: 'OPCT(외부 AI)에서 보낸 초안입니다. DMS는 코드 검증(합계·날짜·필수값·개인정보)만 했습니다. 내용을 꼭 확인한 뒤 승인하세요.',
      calls: [], dataCtx: '', regCtx: '',
      route: { intent, via: 'opct', targets: target ? [{ id: target.id, title: target.title, via: 'OPCT 지정', score: 1 }] : [], refs: [], template: null },
      sources: [{ label: 'OPCT 작업 파일 ' + fileName, via: 'OPCT', format: result.kind === 'sheet' ? 'sheet' : 'markdown' }],
      opct: { id: t.id, type: t.type, instruction: t.instruction, createdAt: t.createdAt || null, folder: t.folder, format: (WD.fmtx?.ORDER || ['pdf', 'hwpx', 'docx', 'xlsx', 'gsheet', 'pptx', 'png', 'jpg', 'csv', 'txt', 'md', 'html']).includes(t.format) ? t.format : null },
    };
    const fileId = await WD.files.put(new Blob([JSON.stringify(payload)], { type: 'application/json' }), { name: `${job.id}.json` });
    WD.tx((db) => {
      db.aiJobs = db.aiJobs || [];
      db.aiJobs.unshift({ ...job, payloadId: fileId });
      if (db.aiJobs.length > 300) db.aiJobs.length = 300;
      WD.audit('OPCT_SYNC_IMPORT', { type: 'document', id: job.targetDocId || '', name: job.targetTitle || job.title || '' }, `OPCT 작업 가져오기 · ${t.type} · ${D().INTENT_LABEL[intent]} · 검토 ${job.score}점 · 위험 ${job.high}건 · ${fileName}`);
    });
    return { jobId: job.id };
  }

  /* ---------------- 동기화 ---------------- */
  function dataSig() {
    const db = WD.db || {};
    const docs = db.documents || []; const jobs = db.aiJobs || [];
    const maxUp = docs.reduce((m, d) => (String(d.updatedAt || '') > m ? String(d.updatedAt) : m), '');
    return [docs.length, maxUp, jobs.length, jobs.filter((j) => j.status === 'REVIEW_NEEDED').length, jobs[0]?.id || '', (db.docaiGlossary || []).length, JSON.stringify(db.docaiDeadlines || []).length].join('|');
  }
  const roleOf = (uid) => { const x = (WD.db.users || []).find((y) => y.id === uid); return x ? x.role : 'unknown'; };

  let busy = false;
  async function syncNow({ handle = null, force = false } = {}) {
    if (busy) return { skipped: true };
    busy = true;
    try {
      const u = requireTop();
      const h = handle || (await loadHandle());
      if (!h) throw new Error('연결된 폴더가 없습니다. [폴더 연결]을 먼저 눌러 주세요.');
      if ((await permission(h, !handle)) !== 'granted') throw new Error('폴더 권한이 만료되었습니다. [폴더 연결]을 다시 눌러 권한을 허용해 주세요.');
      await ensureLayout(h);
      const out = { exported: null, imported: 0, duplicates: 0, errors: 0, sns: 0, reported: 0, errorList: [], responses: 0, done: [], needInput: [] };
      const sync = await dirAt(h, '_sync');

      // ⓪ OPCT 처리 상태 읽기: responses → 요청 목록 (done이면 알림 1건, 이어서 ①에서 inbox 가져오기)
      try { Object.assign(out, await readResponses(sync, u)); } catch (e) { out.errorList.push('responses: ' + e.message); }

      // ① 가져오기: inbox → aiJobs (검토 필요)
      const inbox = await dirAt(sync, 'inbox'); const done = await dirAt(inbox, 'done'); const errDir = await dirAt(inbox, 'error');
      const files = [];
      for await (const [name, fh] of inbox.entries()) if (fh.kind === 'file' && /\.json$/i.test(name)) files.push([name, fh]);
      files.sort((a, b) => a[0].localeCompare(b[0]));
      const sns = [];
      for (const [name, fh] of files.slice(0, MAX_FILES_PER_SYNC)) {
        let text = '';
        try {
          text = await readText(fh);
          const r = await importTask(JSON.parse(text), name, u);
          if (r.dup) out.duplicates++; else if (r.brief) out.briefs = (out.briefs || 0) + 1; else if (r.sns) { out.sns++; sns.push({ name, r }); } else out.imported++;
          await moveFile(inbox, name, done, text);
          if (r.sns) { try { const t = JSON.parse(text); await writeJson(await dirAt(sync, 'outbox'), safeName(t.id) + '.json', { v: 1, id: t.id, type: 'sns_draft', title: t.title, status: 'QUEUED', note: r.outbox.note, decidedBy: null, decidedAt: WD.now(), rejectReason: '' }); } catch (e) { /* noop */ } }
        } catch (e) {
          out.errors++; out.errorList.push(name + ': ' + e.message);
          try { await moveFile(inbox, name, errDir, text || ''); await writeText(errDir, name + '.error.txt', `${WD.now()}\n${e.message}\n`); } catch (e2) { /* noop */ }
        }
      }

      // ② 결과 보고: 승인/반려된 OPCT 작업 → outbox
      const outDir = await dirAt(sync, 'outbox');
      const decided = (WD.db.aiJobs || []).filter((j) => j.source === 'opct' && j.status !== 'REVIEW_NEEDED' && !j.opctReported);
      for (const j of decided) {
        await writeJson(outDir, safeName(j.opctId) + '.json', {
          v: 1, id: j.opctId, type: j.opctType, jobId: j.id, title: j.title || j.targetTitle || '', status: j.status,
          decidedBy: j.decidedBy ? roleOf(j.decidedBy) : null, decidedAt: j.decidedAt || null,
          rejectReason: j.status === 'REJECTED' ? String(j.decisionNote || '') : '', resultDocId: j.resultDocId || null, resultVersion: j.resultVersion || null, note: j.status === 'REJECTED' ? '' : String(j.decisionNote || ''),
          edits: await editsOf(j),
        });
        out.reported++;
      }
      if (decided.length) { const ids = new Set(decided.map((j) => j.id)); WD.tx((db) => { db.aiJobs.forEach((j) => { if (ids.has(j.id)) j.opctReported = WD.now(); }); }); }

      // ③ 내보내기: 바뀐 게 있을 때만 (감사 로그가 60초마다 쌓이지 않도록)
      const sig = dataSig(); const kbDir = await dirAt(sync, 'kb');
      let kbExists = true; try { await kbDir.getFileHandle('wooridoori-kb.json'); } catch (e) { kbExists = false; }
      if (force || !kbExists || sig !== cfg().sig || out.imported || out.reported) {
        const snap = kbSnapshot();
        await writeJson(kbDir, 'wooridoori-kb.json', snap);
        out.exported = snap.documents.length;
        WD.auditTx('OPCT_SYNC_EXPORT', { type: 'opct', name: 'wooridoori-kb.json' }, `OPCT 연결 폴더 내보내기 · 문서 ${snap.documents.length}건 · 대기 ${snap.pendingJobs.length}건`);
        saveCfg({ sig: dataSig() });
      }

      const status = {
        v: 1, format: 'wooridoori-opct-status/1', lastSyncAt: WD.now(), by: u.role,
        exportedDocuments: out.exported, kbUpdated: out.exported != null,
        imported: out.imported, duplicates: out.duplicates, errors: out.errors, snsDrafts: out.sns, reported: out.reported,
        pendingOpctJobs: (WD.db.aiJobs || []).filter((j) => j.source === 'opct' && j.status === 'REVIEW_NEEDED').length,
      };
      await writeJson(sync, 'status.json', status);
      saveCfg({ lastSync: status.lastSyncAt, lastResult: { imported: out.imported, duplicates: out.duplicates, errors: out.errors, sns: out.sns, reported: out.reported, exported: out.exported, responses: out.responses, errorList: out.errorList.slice(0, 5) } });
      if (out.responses) renderReqTable();
      return out;
    } finally { busy = false; }
  }
  const safeName = (s) => String(s || 'job').replace(/[^\w.-]/g, '_').slice(0, 80);

  /* ---------------- 자동 동기화 (열려 있는 동안 60초마다 + 로드 시) ---------------- */
  let timer = null;
  async function tick() {
    try {
      if (WD.dbReady) await WD.dbReady;
      const u = WD.auth?.currentRaw?.(); if (!u || !WD.isTop(u) || !cfg().auto) return;
      const h = await loadHandle(); if (!h || (await permission(h, false)) !== 'granted') return;
      const r = await syncNow({ handle: h });
      if (r && !r.skipped && (r.imported || r.sns)) WD.ui?.toast?.(`OPCT에서 작업 ${r.imported + r.sns}건을 가져왔습니다. 한 줄 문서 AI의 [검토 필요]에서 확인하세요.`);
      else if (r && !r.skipped && r.briefs) WD.ui?.toast?.(`AI 비서 브리핑 ${r.briefs}건이 도착했습니다. [AI 비서]에서 확인하세요.`);
      else if (r && !r.skipped && r.done?.length) WD.ui?.toast?.('OPCT 완료: ' + (r.done[0].summary || r.done[0].command || '').slice(0, 60));
      if (r && !r.skipped && r.needInput?.length) WD.ui?.toast?.('OPCT가 질문을 보냈습니다. 자동화·연결 > OPCT 요청 현황에서 답해 주세요.', 'error');
    } catch (e) { console.warn('[opct-bridge]', e.message); }
  }
  function startAuto() { if (timer) return; timer = setInterval(tick, 60000); setTimeout(tick, 4000); }
  function stopAuto() { if (timer) clearInterval(timer); timer = null; }
  function setAuto(on) { requireTop(); saveCfg({ auto: !!on }); if (on) startAuto(); else stopAuto(); }
  if (cfg().auto && supported()) startAuto();

  // 승인·반려 직후 결과를 바로 outbox에 남김 (연결·권한이 있을 때만)
  /** kb 내보내기 + 서식 카드(원본 파일·개인정보 없음) */
  function kbSnapshot() {
    const snap = D().exportKbSnapshot();
    let styleCards = [];
    try { styleCards = WD.style && WD.style.forKb ? WD.style.forKb() : []; } catch (e) { styleCards = []; }
    return { ...snap, styleCards: Array.isArray(styleCards) ? styleCards : [] };
  }
  /** 학습 루프 재료: AI 초안 ↔ 사람이 승인한 최종본 차이 (요약만, 개인정보 마스킹) */
  async function editsOf(j) {
    try {
      if (j.status === 'REJECTED' || !j.resultDocId) return null;
      const dd = D(); const doc = WD.doc(j.resultDocId); if (!doc) return null;
      const finalC = WD.latest(doc.id)?.content;
      let draftHtml = null, draftText = '';
      if (j.payloadId && WD.files?.get) { const b = await WD.files.get(j.payloadId); const blob = b?.blob || b; if (blob?.text) { const p = JSON.parse(await blob.text()); const r = p?.result || {}; draftHtml = r.html || null; draftText = r.kind === 'sheet' ? dd.sheetToMarkdown(r.sheet) : dd.htmlToText(r.html || ''); } }
      if (!draftText) return null;
      const finalText = doc.kind === 'sheet' ? dd.docPlain(doc, 20000) : dd.htmlToText(typeof finalC === 'string' ? finalC : '');
      if (!finalText) return null;
      // 앞뒤 공통 부분을 잘라 바뀐 구간만 요약
      let a = 0; while (a < draftText.length && a < finalText.length && draftText[a] === finalText[a]) a++;
      let b = 0; while (b < draftText.length - a && b < finalText.length - a && draftText[draftText.length - 1 - b] === finalText[finalText.length - 1 - b]) b++;
      const bef = draftText.slice(a, draftText.length - b), aft = finalText.slice(a, finalText.length - b);
      const strip = (h) => String(h || '').replace(/>[^<]*</g, '><');
      const styleChanged = doc.kind === 'doc' && typeof finalC === 'string' && draftHtml ? strip(finalC) !== strip(draftHtml) : false;
      const changedChars = Math.max(bef.length, aft.length);
      return { changedChars, ratio: Math.round((changedChars / Math.max(1, draftText.length)) * 100) / 100, before: dd.maskPII(bef).slice(0, 300), after: dd.maskPII(aft).slice(0, 300), styleChanged, finalVersion: doc.version || null };
    } catch (e) { return { error: '차이 계산 실패: ' + String(e.message || e).slice(0, 80) }; }
  }
  function hookDecisions() {
    const d = D(); if (!d || d.__opctHooked) return; d.__opctHooked = true;
    const kick = () => setTimeout(async () => { try { if (cloudOn()) await cloudSync(); } catch (e) { /* noop */ } try { const h = await loadHandle(); if (h && WD.isTop(WD.auth.currentRaw()) && (await permission(h, false)) === 'granted') await syncNow({ handle: h }); } catch (e) { /* noop */ } }, 300);
    for (const fn of ['applyJob', 'rejectJob']) { const orig = d[fn]; if (typeof orig !== 'function') continue; d[fn] = function (...a) { const r = orig.apply(this, a); Promise.resolve(r).then(kick, () => {}); return r; }; }
  }
  hookDecisions();


  /* =====================================================================
   * DMS → OPCT 명령 (요청 큐)
   *   send(command, {docId, attachments}) → _sync/requests/<id>.json  (status: queued)
   *   OPCT(우리두리 사무장)가 처리 → _sync/responses/<id>.json  → 60초마다 읽어 요청 목록 갱신
   *   요청 목록은 이 브라우저 localStorage(wd_opct_requests)에만 둠 (DMS 본 데이터 wd_db_v1은 건드리지 않음)
   * ===================================================================== */
  const REQ_KEY = 'wd_opct_requests';
  const REQ_MAX = 50, CMD_MAX = 2000, ATT_MAX = 20000, ATT_DOCS = 3;
  const RESP_STATUS = ['queued', 'running', 'done', 'failed', 'need_input'];
  const STATUS_LABEL = { queued: '대기', running: '처리 중', done: '완료', failed: '실패', need_input: '질문 있음', error: '쓰기 실패' };
  function requests() { try { const a = JSON.parse(localStorage.getItem(REQ_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function saveRequests(list) { localStorage.setItem(REQ_KEY, JSON.stringify(list.slice(0, REQ_MAX))); }
  function patchRequest(id, p) { const list = requests(); const i = list.findIndex((r) => r.id === id); if (i < 0) return null; list[i] = { ...list[i], ...p }; saveRequests(list); return list[i]; }
  const pad = (n) => String(n).padStart(2, '0');
  function newReqId(d = new Date()) {
    const r = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
    return `dms-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${r}`;
  }
  /** 첨부 문서 본문: MCP 내보내기(exportKbSnapshot)와 같은 규칙 · 개인정보 마스킹 · 대표 전용 거부 */
  function attachmentOf(docId, u) {
    const d = WD.doc(docId);
    if (!d) throw new Error('첨부할 문서를 찾을 수 없습니다.');
    if (WD.folder && WD.folder(d.folderId)?.ceoOnly) throw new Error('대표 전용 폴더의 문서는 OPCT로 보낼 수 없습니다: ' + d.title);
    if (WD.sec?.level && WD.sec.level(d, u) === 'none') throw new Error('첨부 문서에 접근 권한이 없습니다.');
    const c = WD.latest(d.id)?.content; const dd = D();
    let body = '';
    if (d.kind === 'doc' && typeof c === 'string') body = dd.htmlToMarkdown(c); else if (d.kind === 'sheet') body = dd.docPlain(d, 6000);
    else throw new Error('문서·시트만 첨부할 수 있습니다: ' + d.title);
    return { id: d.id, title: d.title, kind: d.kind, folder: WD.folderPath ? WD.folderPath(d.folderId) : '', version: d.version || null, content: dd.maskPII(body).slice(0, ATT_MAX) };
  }
  async function connectedHandle(request = false) {
    const h = await loadHandle();
    if (!h) throw new Error('OPCT 연결 폴더가 없습니다. AI 학습 센터 > 자동화·연결에서 [폴더 연결]을 먼저 해 주세요.');
    if ((await permission(h, request)) !== 'granted') throw new Error('폴더 권한이 만료되었습니다. 자동화·연결에서 [폴더 연결]을 다시 눌러 권한을 허용해 주세요.');
    return h;
  }
  /**
   * 한 줄 명령을 OPCT로 보냄. opts: { docId, attachments: [docId…], replyTo, answers, handle }
   * 반환: 요청 레코드. 실제 처리는 OPCT가 켜져 있을 때 (꺼져 있으면 파일로 대기).
   */
  async function send(command, opts = {}) {
    const u = requireTop();
    const cmd = String(command || '').trim();
    if (!cmd) throw new Error('보낼 명령을 입력해 주세요.');
    if (cmd.length > CMD_MAX) throw new Error(`명령이 너무 깁니다 (${CMD_MAX}자 이하).`);
    const viaCloud = cloudOn() && !opts.handle;
    let h = opts.handle || null;
    if (!viaCloud) h = await connectedHandle(true);
    else { try { const hh = await loadHandle(); if (hh && (await permission(hh, false)) === 'granted') h = hh; } catch (e) { /* 폴더는 선택 */ } }
    const ids = [...new Set([opts.docId, ...(Array.isArray(opts.attachments) ? opts.attachments : [])].filter(Boolean))].slice(0, ATT_DOCS);
    const attachments = ids.map((id) => attachmentOf(id, u)); // 대표 전용·권한 없음이면 여기서 거부 (파일 안 씀)
    const main = opts.docId ? attachments.find((a) => a.id === opts.docId) : null;
    const now = new Date();
    const req = {
      v: 1, id: newReqId(now), command: cmd, docId: main?.id || null, docTitle: main?.title || null,
      from: u.role, createdAt: now.toISOString(), status: 'queued', ...(((f) => (f ? { format: f } : {}))((WD.fmtx?.ORDER || ['pdf', 'hwpx', 'docx', 'xlsx', 'gsheet', 'pptx', 'png', 'jpg', 'csv', 'txt', 'md', 'html']).includes(opts.format) ? opts.format : WD.fmtx?.detect?.(cmd) || null)),
      ...(main ? { content: main.content } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(opts.mode ? { mode: String(opts.mode).replace(/[^\w-]/g, '').slice(0, 20) } : {}),
      ...(((l) => (l.length ? { links: l } : {}))((Array.isArray(opts.links) ? opts.links : (WD.linkreader ? WD.linkreader.extractUrls(cmd) : (cmd.match(/https?:\/\/[^\s<>"'`]+/g) || []))).map(String).filter((x) => /^https?:\/\//.test(x)).slice(0, 5))),
      ...(opts.replyTo ? { replyTo: String(opts.replyTo), answers: Array.isArray(opts.answers) ? opts.answers.map(String).slice(0, 10) : [] } : {}),
      source: 'wooridoori-dms', responseFile: '_sync/responses/<id>.json', inboxDir: '_sync/inbox',
    };
    req.responseFile = '_sync/responses/' + req.id + '.json';
    if (viaCloud) { await relay('relay_enqueue', { request: req }); req.via = 'server'; }
    if (h) { try { await writeJson(await dirAt(h, '_sync/requests'), req.id + '.json', req); } catch (e) { if (!viaCloud) throw e; } }
    const list = requests();
    list.unshift({ id: req.id, command: cmd.slice(0, 300), docId: req.docId, docTitle: req.docTitle, createdAt: req.createdAt, status: 'queued', summary: '', questions: [], files: [], inboxIds: [], finishedAt: null, replyTo: req.replyTo || null, notified: false });
    saveRequests(list);
    WD.auditTx(viaCloud ? 'OPCT_RELAY_REQUEST' : 'OPCT_REQUEST', { type: 'opct', id: req.id, name: req.docTitle || '' }, `OPCT 명령 요청${viaCloud ? '(24시간 서버)' : ''} · "${cmd.slice(0, 80)}"${attachments.length ? ' · 첨부 ' + attachments.length + '건(마스킹)' : ''}${req.replyTo ? ' · 답변(' + req.replyTo + ')' : ''}`);
    renderReqTable();
    return list[0];
  }
  function cleanResp(r) {
    const arr = (x, n, m = 300) => (Array.isArray(x) ? x.slice(0, n).map((v) => String(typeof v === 'object' && v ? v.path || v.name || v.id || JSON.stringify(v) : v).slice(0, m)) : []);
    return { status: RESP_STATUS.includes(r.status) ? r.status : 'running', summary: String(r.summary || '').slice(0, 1000), questions: arr(r.questions, 10, 500), files: arr(r.files, 20), inboxIds: arr(r.inboxIds, 20, 120), finishedAt: r.finishedAt ? String(r.finishedAt).slice(0, 40) : null };
  }
  /** _sync/responses/*.json 읽기 → 요청 목록 상태 갱신. done 알림은 요청당 1번 */
  /* SNS 부서 미디어 명세: 예약 시각 + 인스타 글 + 카드 문구 + 사진·영상 명세(WD.media 형식) */
  function cleanAt(v) { const x = new Date(String(v || '')); return isNaN(x) ? '' : x.toISOString(); }
  function cleanSnsMedia(t) {
    const s = (v, n) => String(v == null ? '' : v).slice(0, n);
    const ig = t.instagram && typeof t.instagram === 'object' ? t.instagram : {};
    const m = t.media && typeof t.media === 'object' ? t.media : null;
    const media = m ? {
      photos: (Array.isArray(m.photos) ? m.photos : []).slice(0, 6).map((p) => ({ title: s(p && p.title, 80), prompt: s(p && (p.prompt || p), 1200) })).filter((p) => p.prompt),
      video: m.video && typeof m.video === 'object' ? { title: s(m.video.title, 80), prompt: s(m.video.prompt, 1200), caption: s(m.video.caption, 200), scenes: (Array.isArray(m.video.scenes) ? m.video.scenes : []).slice(0, 8).map((x) => s(x, 120)), music: s(m.video.music, 80) } : null,
    } : null;
    const kinds = (Array.isArray(t.mediaKinds) ? t.mediaKinds : [t.mediaKind]).map(String).filter((k) => /^(reel|video|cards|photo)$/.test(k));
    return {
      channel: /^(instagram|blog|both)$/.test(t.channel) ? t.channel : 'both',
      caption: s(ig.caption || t.caption, 2200),
      hashtags: (Array.isArray(ig.hashtags || t.hashtags) ? (ig.hashtags || t.hashtags) : []).map((h) => s(h, 40)).slice(0, 30),
      slides: (Array.isArray(ig.slides || t.slides) ? (ig.slides || t.slides) : []).map((h) => s(h, 200)).slice(0, 10),
      media, mediaKinds: kinds,
    };
  }
  /** 예약 시각이 된 SNS 초안 → 알림함 "지금 올릴 차례" (한 번만) */
  function checkDueSns(u) {
    if (!WD.sns?.blogDrafts || !u) return 0;
    const now = Date.now(); let n = 0;
    for (const x of WD.sns.blogDrafts.list()) {
      if (x.done || x.dueNotified || !x.plannedAt || new Date(x.plannedAt).getTime() > now) continue;
      WD.sns.blogDrafts.update(x.id, { dueNotified: new Date().toISOString() });
      const what = (x.mediaKinds || []).map((k) => ({ reel: '릴스 영상', video: '영상', cards: '카드뉴스', photo: '사진' }[k])).filter(Boolean).join('·');
      WD.tx(() => WD.notify(u.id, { title: '지금 올릴 차례: ' + String(x.title || '').slice(0, 60), body: (what ? what + ' · ' : '') + 'AI → SNS → 블로그 발행 대기에서 [영상/사진 만들기] 후 게시하세요 (대표 승인 후).', link: '#/ai', type: 'INFO' }));
      n++;
    }
    return n;
  }
  async function readResponses(sync, u) {
    const dir = await dirAt(sync, 'responses');
    const items = [];
    for await (const [name, fh] of dir.entries()) {
      if (fh.kind !== 'file' || !/\.json$/i.test(name)) continue;
      try { items.push(JSON.parse(await readText(fh))); } catch (e) { /* 깨진 파일은 건너뜀 */ }
    }
    return applyResponses(items, u);
  }
  /** 응답 목록(폴더 또는 24시간 서버) → 요청 목록 상태 갱신. done 알림은 요청당 1번 */
  function applyResponses(items, u) {
    try { checkDueSns(u); } catch (e) { /* 알림 실패는 무시 */ }
    const res = { responses: 0, done: [], needInput: [] };
    const list = requests(); let changed = false;
    for (const r of items || []) {
      if (!r || typeof r.id !== 'string' || !/^[\w.-]{1,80}$/.test(r.id)) continue;
      const c = cleanResp(r);
      let i = list.findIndex((x) => x.id === r.id);
      if (i < 0) { list.unshift({ id: r.id, command: String(r.command || '(다른 기기에서 보낸 요청)').slice(0, 300), docId: null, docTitle: null, createdAt: r.createdAt || null, status: 'queued', summary: '', questions: [], files: [], inboxIds: [], finishedAt: null, notified: false, external: true }); i = 0; }
      const cur = list[i];
      const sig = JSON.stringify(c);
      if (cur.respSig === sig) continue;
      list[i] = { ...cur, ...c, respSig: sig, updatedAt: WD.now() }; changed = true; res.responses++;
      if (c.status === 'done' && !cur.notified) {
        list[i].notified = WD.now();
        res.done.push(list[i]);
        WD.tx(() => WD.notify(u.id, { title: 'OPCT 완료: ' + (c.summary || list[i].command).slice(0, 80), body: (c.inboxIds.length ? '초안 ' + c.inboxIds.length + '건이 [검토 필요]로 들어옵니다. ' : '') + (c.files.length ? '파일: ' + c.files.slice(0, 3).join(', ') : ''), link: '#/ai?tab=docai', type: 'INFO' }));
      }
      if (c.status === 'need_input' && cur.status !== 'need_input') res.needInput.push(list[i]);
    }
    if (changed) saveRequests(list);
    return res;
  }
  /** need_input 질문에 답 → 새 요청(replyTo)으로 보냄 */
  async function answer(id, text) {
    const r = requests().find((x) => x.id === id); if (!r) throw new Error('요청을 찾을 수 없습니다.');
    const t = String(text || '').trim(); if (!t) throw new Error('답을 입력해 주세요.');
    const q = (r.questions || []).join(' / ');
    const out = await send(`[답변 · ${id}] ${t}${q ? '\n(질문: ' + q.slice(0, 500) + ')' : ''}`, { docId: r.docId || null, replyTo: id, answers: [t] });
    patchRequest(id, { answeredBy: out.id, answeredAt: WD.now() });
    renderReqTable();
    return out;
  }


  /* =====================================================================
   * 24시간 서버(클라우드 우체통) 모드 — docs/OPCT-BRIDGE.md "클라우드 모드"
   *   DMS ⇄ Google Apps Script 웹앱(구글 시트 연결과 같은 주소·키) ⇄ PC 릴레이 ⇄ OPCT 부서들
   *   폴더 API가 없는 브라우저(폰)에서도 명령·결과 가져오기가 됨. 대표·관리자만.
   * ===================================================================== */
  const cloudOn = () => { try { return !!WD.fmtx?.gsReady?.(); } catch (e) { return false; } };
  const relay = (action, body = {}) => WD.fmtx.gsCall({ action, ...body });
  const HB_ONLINE_MS = 2 * 60 * 1000;
  const CLOUD_STALE_MS = 7 * 86400000; // 클라우드 서버: 요청 때만 켜지므로 7일 넘게 실행이 없을 때만 '확인 필요'
  function serverState(hb, nowIso) {
    if (!hb || !hb.receivedAt) return { online: false, age: null, host: '' };
    const age = Math.max(0, new Date(nowIso || Date.now()).getTime() - new Date(hb.receivedAt).getTime());
    const cloud = hb.mode === 'cloud';
    return { online: cloud ? age < CLOUD_STALE_MS && hb.at > '2000' : age < HB_ONLINE_MS && hb.at > '2000', cloud, age, host: String(hb.host || ''), opct: !!hb.opct, queues: hb.queues || {}, running: hb.running || [] };
  }
  let cbusy = false;
  async function cloudSync({ force = false } = {}) {
    if (!cloudOn()) return { skipped: true, reason: 'off' };
    if (cbusy) return { skipped: true };
    cbusy = true;
    try {
      const u = requireTop();
      const c = cfg();
      const out = { cloud: true, imported: 0, duplicates: 0, errors: 0, sns: 0, reported: 0, responses: 0, done: [], needInput: [], errorList: [], exported: null };
      const s = await relay('relay_sync', c.cloudSince && c.cloudSeq != null && c.cloudSeq !== '' ? { since: c.cloudSince, seq: c.cloudSeq } : { since: c.cloudSince || '' });
      // ⓪ 응답 → 요청 목록
      try { Object.assign(out, applyResponses(s.responses || [], u)); } catch (e) { out.errorList.push('responses: ' + e.message); }
      // ① inbox → 검토 필요 (가져온 것·오류 모두 ack, 오류는 outbox로 사유 보고)
      const acks = [], outItems = [];
      for (const it of (s.inbox || []).slice(0, MAX_FILES_PER_SYNC)) {
        const raw = { ...it }; delete raw._relay;
        const id = String(raw.id || '');
        try {
          const r = await importTask(raw, 'server:' + safeName(id) + '.json', u);
          if (r.dup) out.duplicates++;
          else if (r.brief) out.briefs = (out.briefs || 0) + 1;
          else if (r.sns) { out.sns++; outItems.push({ v: 1, id, type: 'sns_draft', title: raw.title || '', status: 'QUEUED', note: r.outbox?.note || '', decidedBy: null, decidedAt: WD.now(), rejectReason: '' }); }
          else out.imported++;
        } catch (e) {
          out.errors++; out.errorList.push((id || '(id 없음)') + ': ' + e.message);
          if (/^[\w.-]{1,80}$/.test(id)) outItems.push({ v: 1, id, type: raw.type || '', title: String(raw.title || ''), status: 'ERROR', note: '', decidedBy: null, decidedAt: WD.now(), rejectReason: 'DMS 가져오기 오류: ' + e.message });
        }
        if (/^[\w.-]{1,80}$/.test(id)) acks.push(id);
      }
      if (acks.length) await relay('relay_ack', { inboxIds: acks });
      // ② 승인·반려 결과 → 서버 outbox (폴더 모드와 별도 표시: opctRelayReported)
      const decided = (WD.db.aiJobs || []).filter((j) => j.source === 'opct' && j.status !== 'REVIEW_NEEDED' && !j.opctRelayReported);
      for (const j of decided) outItems.push({
        edits: await editsOf(j),
        v: 1, id: j.opctId, type: j.opctType, jobId: j.id, title: j.title || j.targetTitle || '', status: j.status,
        decidedBy: j.decidedBy ? roleOf(j.decidedBy) : null, decidedAt: j.decidedAt || null,
        rejectReason: j.status === 'REJECTED' ? String(j.decisionNote || '') : '', resultDocId: j.resultDocId || null, resultVersion: j.resultVersion || null, note: j.status === 'REJECTED' ? '' : String(j.decisionNote || ''),
      });
      const okOut = outItems.filter((o) => /^[\w.-]{1,80}$/.test(String(o.id || '')));
      if (okOut.length) { await relay('relay_outbox', { items: okOut }); out.reported = decided.length; }
      if (decided.length) { const ids = new Set(decided.map((j) => j.id)); WD.tx((db) => { db.aiJobs.forEach((j) => { if (ids.has(j.id)) j.opctRelayReported = WD.now(); }); }); }
      // ③ 지식 베이스: 바뀌었을 때만 (마스킹된 기존 내보내기)
      const sig = dataSig();
      if (force || sig !== c.cloudSig || out.imported || out.reported) {
        const snap = kbSnapshot();
        const r = await relay('relay_kb', { kb: snap, hash: sig });
        out.exported = snap.documents.length;
        if (!r.unchanged) WD.auditTx('OPCT_RELAY_KB', { type: 'opct', name: 'kb' }, `24시간 서버로 지식 베이스 보냄 · 문서 ${snap.documents.length}건 (마스킹)`);
        saveCfg({ cloudSig: dataSig() });
      }
      if (out.imported || out.sns || out.errors) WD.auditTx('OPCT_RELAY_IMPORT', { type: 'opct', name: 'server' }, `24시간 서버에서 가져옴 · 검토 필요 ${out.imported} · SNS ${out.sns} · 중복 ${out.duplicates} · 오류 ${out.errors}`);
      const st = serverState(s.heartbeat, s.now);
      saveCfg({ cloudSince: s.unchanged ? (c.cloudSince || s.now || '') : (s.now || c.cloudSince || ''), cloudSeq: s.seq != null ? String(s.seq) : '', cloudLast: WD.now(), cloudHb: s.heartbeat || null, cloudNow: s.now || null, cloudResult: { imported: out.imported, sns: out.sns, errors: out.errors, reported: out.reported, responses: out.responses, online: st.online, errorList: out.errorList.slice(0, 5) } });
      if (out.responses) renderReqTable();
      return out;
    } finally { cbusy = false; }
  }
  async function cloudTick() {
    try {
      if (WD.dbReady) await WD.dbReady;
      const u = WD.auth?.currentRaw?.(); if (!u || !WD.isTop(u) || !cloudOn()) return;
      const r = await cloudSync();
      if (r && !r.skipped && (r.imported || r.sns)) WD.ui?.toast?.(`24시간 서버에서 작업 ${r.imported + r.sns}건을 가져왔습니다. [검토 필요]에서 확인하세요.`);
      else if (r && !r.skipped && r.done?.length) WD.ui?.toast?.('OPCT 완료: ' + (r.done[0].summary || r.done[0].command || '').slice(0, 60));
      if (r && !r.skipped && r.needInput?.length) WD.ui?.toast?.('OPCT가 질문을 보냈습니다. 자동화·연결 > OPCT 요청 현황에서 답해 주세요.', 'error');
    } catch (e) { console.warn('[opct-relay]', e.message); }
  }
  if (typeof window !== 'undefined') { setInterval(cloudTick, 60000); setTimeout(cloudTick, 5000); }
  async function serverStatus() { const r = await relay('relay_status'); return { ...serverState(r.heartbeat, r.now), counts: r.counts || {} }; }

  /* ---------------- [🖥 OPCT로 실행] 버튼 (한 줄 문서 AI · AI 채팅 입력 옆) ---------------- */
  const canShowBtn = () => { try { return ((supported() && !!cfg().connected) || cloudOn()) && WD.isTop(WD.auth.currentRaw()); } catch (e) { return false; } };
  function docIdFromDai(form) {
    const sel = form?.querySelector('select[name="target"]')?.value; if (sel) return sel;
    const text = form?.querySelector('textarea[name="prompt"]')?.value || '';
    const m = /@\[([^\]]+)\]/.exec(text); if (!m) return null;
    const vis = WD.api?.documents?.visible ? WD.api.documents.visible() : [];
    return vis.find((d) => d.title === m[1])?.id || null;
  }
  function makeBtn(kind) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ' + (kind === 'dai' ? 'lg' : '') + ' ghost'; b.dataset.opctRun = kind;
    b.title = '입력한 한 줄을 PC의 OPCT(우리두리 사무장)에게 보냅니다. 결과는 [검토 필요] 초안으로 돌아옵니다.';
    b.textContent = '🖥 OPCT로 실행';
    b.addEventListener('click', async () => {
      const isDai = kind === 'dai';
      const form = isDai ? b.closest('form') : null;
      const ta = isDai ? form?.querySelector('textarea[name="prompt"]') : document.getElementById('ai-chat-input');
      const text = (ta?.value || '').trim();
      if (!text) { WD.ui.toast('먼저 한 줄 명령을 입력해 주세요.', 'error'); ta?.focus(); return; }
      b.disabled = true;
      try {
        const r = await send(text, { docId: isDai ? docIdFromDai(form) : null });
        if (ta) ta.value = '';
        WD.ui.toast('OPCT로 보냈습니다 (' + r.id + '). ' + (cloudOn() ? '24시간 서버가 받아 처리합니다 (서버가 꺼져 있으면 켜질 때 처리).' : 'OPCT가 꺼져 있으면 켜질 때 처리됩니다.'));
      } catch (e) { if (e.name !== 'AbortError') WD.ui.toast(e.message, 'error'); }
      b.disabled = false;
    });
    return b;
  }
  function refreshButtons() {
    if (typeof document === 'undefined') return;
    const show = canShowBtn();
    for (const [sel, kind] of [['[data-dai-go]', 'dai'], ['#ai-chat-send', 'chat']]) {
      document.querySelectorAll(sel).forEach((go) => {
        const ex = go.parentElement?.querySelector(':scope > [data-opct-run]');
        if (show && !ex) go.insertAdjacentElement('afterend', makeBtn(kind));
        else if (!show && ex) ex.remove();
      });
    }
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    let pend = false;
    const mo = new MutationObserver(() => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; refreshButtons(); }); });
    const start = () => { mo.observe(document.body, { childList: true, subtree: true }); refreshButtons(); };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  }
  // 예전 버전에서 연결한 경우 connected 표시 보정
  loadHandle().then((h) => { if (!!h !== !!cfg().connected) { saveCfg({ connected: !!h }); refreshButtons(); } }).catch(() => {});

  /* ---------------- OPCT 요청 현황 표 ---------------- */
  let reqEl = null;
  function renderReqTable(el) {
    if (el) reqEl = el; el = reqEl;
    if (!el || !el.isConnected) return;
    const esc = WD.esc; const list = requests().slice(0, 20);
    const tag = (s) => '<span class="tag ' + (s === 'done' ? 'ok' : s === 'running' ? 'info' : s === 'failed' || s === 'error' ? 'danger' : s === 'need_input' ? 'warn' : '') + '">' + (STATUS_LABEL[s] || esc(s)) + '</span>';
    el.innerHTML = '<div class="card mt-s" data-opct-req><h4>OPCT 요청 현황 <small class="muted">(최근 20건)</small></h4>' +
      '<p class="tiny muted">한 줄 문서 AI·AI 채팅의 <b>[🖥 OPCT로 실행]</b>으로 보낸 명령입니다. OPCT(24시간 서버)가 꺼져 있으면 요청은 <b>대기</b>했다가 켜지면 처리됩니다. 결과 초안은 [검토 필요]로 들어오며, 승인 전에는 문서함에 반영되지 않습니다.</p>' +
      (list.length ? '<table class="tbl"><thead><tr><th>시각</th><th>명령</th><th>상태</th><th>요약</th><th></th></tr></thead><tbody>' + list.map((r) =>
        '<tr><td class="tiny">' + (r.createdAt ? WD.fmtDT(r.createdAt) : '-') + '</td><td class="tiny">' + esc(r.command.length > 60 ? r.command.slice(0, 60) + '…' : r.command) + (r.docTitle ? '<br><small class="muted">📎 ' + esc(r.docTitle) + '</small>' : '') + '</td><td>' + tag(r.status) + '</td><td class="tiny">' + esc(r.summary || '') +
        (r.status === 'need_input' && r.questions?.length ? '<br><b>질문</b>: ' + r.questions.map(esc).join('<br>') : '') + '</td><td>' +
        (r.status === 'need_input' && !r.answeredBy ? '<button type="button" class="btn sm primary" data-opct-ans="' + esc(r.id) + '">답하기</button>' : r.answeredBy ? '<small class="muted">답변 보냄</small>' : '') + '</td></tr>').join('') + '</tbody></table>'
        : '<p class="tiny muted">아직 보낸 요청이 없습니다.</p>') + '</div>';
    el.querySelectorAll('[data-opct-ans]').forEach((b) => b.addEventListener('click', async () => {
      const r = requests().find((x) => x.id === b.dataset.opctAns); if (!r) return;
      const t = await WD.ui.prompt('OPCT 질문에 답하기', (r.questions || []).join(' / ') || '답변', { textarea: true });
      if (t == null) return;
      try { const o = await answer(r.id, t); WD.ui.toast('답을 보냈습니다 (' + o.id + ').'); } catch (e) { WD.ui.toast(e.message, 'error'); }
    }));
  }

  /* ---------------- UI 카드 (AI 학습 센터 → 자동화·연결) ---------------- */
  async function renderCard(el) {
    if (!el) return;
    const u = WD.auth.currentRaw();
    if (!WD.isTop(u)) { el.innerHTML = ''; return; }
    const esc = WD.esc; const I = (n, c) => (WD.icon ? WD.icon(n, c) : '');
    const s = await state();
    const lr = s.lastResult;
    const permTag = !s.connected ? '<span class="tag">미연결</span>' : s.permission === 'granted' ? '<span class="tag ok">연결됨</span>' : '<span class="tag warn">권한 다시 허용 필요</span>';
    el.innerHTML = '<div class="card mt-s" data-opct-card><h4>' + I('link', 'xs') + ' OPCT 연결 폴더 <small class="muted">(데이터 다리)</small></h4>' +
      '<p class="tiny muted">PC 폴더(예: <b>문서\\우리두리-AI</b>)를 연결하면 <code>_sync/</code> 아래로 지식 베이스를 내보내고(개인정보 마스킹 · 대표 전용 제외), OPCT·MCP가 넣은 작업 파일(<code>_sync/inbox</code>)을 <b>검토 필요</b> 초안으로 가져옵니다. 승인 전에는 문서함에 아무것도 반영되지 않으며, 승인·반려 결과는 <code>_sync/outbox</code>에 남깁니다.</p>' +
      '<div class="card slim mt-s" data-opct-server><b>24시간 서버</b> <span data-srv-state class="tiny muted">' + (cloudOn() ? '확인 중…' : '미설정') + '</span>' +
      '<p class="tiny muted">' + (cloudOn() ? '명령은 구글 클라우드 우체통에 먼저 들어가고, PC 서버(OPCT)가 24시간 받아 처리합니다. 폰에서도 [🖥 OPCT로 실행]을 쓸 수 있고, 결과는 접속할 때·60초마다 자동으로 가져옵니다. <b>서버가 꺼져 있으면 요청은 쌓였다가 켜지면 처리됩니다.</b>' : '아래 <b>문서 파일 형식 · 구글 시트 연결</b> 카드에 웹앱 주소·키를 넣으면 24시간 서버 모드가 켜집니다(폰에서도 명령 가능).') + '</p>' +
      (cloudOn() ? '<button type="button" class="btn sm" data-opct-cloud>지금 서버와 동기화</button>' : '') + '</div>' +
      (s.supported || cloudOn() ? (s.supported ? '' : '<div class="alert-info slim">' + I('warn', 'xs') + ' 이 브라우저는 폴더 연결을 지원하지 않습니다. 24시간 서버 모드로만 동작합니다.</div>') : '<div class="alert-info slim">' + I('warn', 'xs') + ' 이 브라우저는 폴더 연결을 지원하지 않습니다. PC의 <b>크롬 또는 엣지</b>에서 열거나 24시간 서버(구글 연결)를 설정해 주세요.</div>') +
      '<dl class="kv"><dt>상태</dt><dd>' + permTag + (s.name ? ' <b>' + esc(s.name) + '</b>' : '') + '</dd>' +
      '<dt>마지막 동기화</dt><dd>' + (s.lastSync ? WD.fmtDT(s.lastSync) : '-') + (lr ? ' · 응답 ' + (lr.responses || 0) + ' · 가져옴 ' + lr.imported + ' · SNS 초안 ' + (lr.sns || 0) + ' · 결과 보고 ' + lr.reported + ' · 오류 ' + lr.errors + (lr.exported != null ? ' · 문서 ' + lr.exported + '건 내보냄' : '') : '') + '</dd>' +
      (lr && lr.errorList?.length ? '<dt>오류</dt><dd class="tiny">' + lr.errorList.map(esc).join('<br>') + '</dd>' : '') + '</dl>' +
      '<div class="row gap-s wrap mt-s">' +
      '<button type="button" class="btn sm primary" data-opct-connect ' + (s.supported ? '' : 'disabled') + '>' + (s.connected ? '폴더 다시 연결' : '폴더 연결') + '</button>' +
      '<button type="button" class="btn sm" data-opct-sync ' + (s.connected ? '' : 'disabled') + '>지금 동기화</button>' +
      '<label class="row gap-s center tiny"><input type="checkbox" data-opct-auto ' + (s.auto ? 'checked' : '') + ' ' + (s.connected ? '' : 'disabled') + '> 자동 동기화 (열려 있는 동안 60초마다)</label>' +
      (s.connected ? '<button type="button" class="btn sm ghost" data-opct-off>연결 해제</button>' : '') + '</div>' +
      '<p class="tiny muted mt-s">한 줄 문서 AI·AI 채팅의 <b>[🖥 OPCT로 실행]</b>은 <code>_sync/requests</code>에 명령을 남깁니다. <b>OPCT가 꺼져 있으면 요청은 대기했다가 켜지면 처리됩니다.</b></p>' +
      '<p class="tiny muted mt-s">작업 파일 형식·보안 규칙: <code>docs/OPCT-BRIDGE.md</code> · MCP 쓰기 도구: <code>node server/mcp/wooridoori-mcp.mjs --sync "폴더"</code></p></div><div data-opct-req-slot></div>';
    renderReqTable(el.querySelector('[data-opct-req-slot]'));
    const q = (sel) => el.querySelector(sel);
    const paintServer = async () => {
      const box = q('[data-srv-state]'); if (!box || !cloudOn()) return;
      try {
        const st = await serverStatus();
        const ago = st.age == null ? '' : st.age < 90000 ? Math.round(st.age / 1000) + '초 전' : st.age < 5400000 ? Math.round(st.age / 60000) + '분 전' : st.age < 172800000 ? Math.round(st.age / 3600000) + '시간 전' : Math.round(st.age / 86400000) + '일 전';
        if (st.cloud) { box.innerHTML = (st.online ? '<span class="tag ok">☁️ 클라우드 서버</span> ' : '<span class="tag">☁️ 클라우드 서버 · 확인 필요</span> ') + WD.esc('요청하면 1~2분 안에 자동 시작' + (ago ? ' (마지막 실행 ' + ago + ')' : '') + ' · 서버 대기 ' + (st.counts.queued || 0) + '건 · 가져올 초안 ' + (st.counts.inboxPending || 0) + '건'); return; }
        box.innerHTML = (st.online ? '<span class="tag ok">🟢 온라인</span> ' : '<span class="tag">⚪ 오프라인</span> ') + WD.esc((st.host ? 'PC ' + st.host + ' · ' : '') + (ago ? '마지막 신호 ' + ago : '신호 없음') + (st.online && !st.opct ? ' · OPCT 재시작 중' : '') + ' · 서버 대기 ' + (st.counts.queued || 0) + '건 · 가져올 초안 ' + (st.counts.inboxPending || 0) + '건');
      } catch (e) { box.textContent = '상태 확인 실패: ' + e.message; }
    };
    paintServer();
    q('[data-opct-cloud]')?.addEventListener('click', async (ev) => { ev.currentTarget.disabled = true; try { const r = await cloudSync({ force: true }); if (r.skipped) WD.ui.toast('이미 동기화 중입니다.'); else WD.ui.toast(`서버 동기화 완료 · 가져옴 ${r.imported} · SNS ${r.sns} · 결과 보고 ${r.reported} · 오류 ${r.errors}`); } catch (e) { WD.ui.toast(e.message, 'error'); } renderCard(el); });
    q('[data-opct-connect]')?.addEventListener('click', async () => { try { const n = await connect(); WD.ui.toast('"' + n + '" 폴더를 연결했습니다.'); await syncNow({ force: true }); } catch (e) { if (e.name !== 'AbortError') WD.ui.toast(e.message, 'error'); } renderCard(el); });
    q('[data-opct-sync]')?.addEventListener('click', async (ev) => { ev.currentTarget.disabled = true; try { const r = await syncNow({ force: true }); if (r.skipped) WD.ui.toast('이미 동기화 중입니다.'); else WD.ui.toast(`동기화 완료 · 가져옴 ${r.imported} · SNS 초안 ${r.sns} · 결과 보고 ${r.reported} · 오류 ${r.errors}`); } catch (e) { WD.ui.toast(e.message, 'error'); } renderCard(el); });
    q('[data-opct-auto]')?.addEventListener('change', (ev) => { try { setAuto(ev.currentTarget.checked); WD.ui.toast(ev.currentTarget.checked ? '자동 동기화를 켰습니다.' : '자동 동기화를 껐습니다.'); } catch (e) { WD.ui.toast(e.message, 'error'); } });
    q('[data-opct-off]')?.addEventListener('click', async () => { try { await disconnect(); WD.ui.toast('연결을 해제했습니다. (폴더의 파일은 그대로 남습니다)'); } catch (e) { WD.ui.toast(e.message, 'error'); } renderCard(el); });
  }

  WD.opct = { supported, state, connect, attach, disconnect, syncNow, setAuto, renderCard, importTask, validate, mdToHtml, cfg, TYPES, send, answer, requests, readResponses, applyResponses, renderReqTable, refreshButtons, STATUS_LABEL, cloudOn, cloudSync, serverStatus };
})();
