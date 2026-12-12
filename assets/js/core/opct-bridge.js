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

  if (WD.AUDIT_LABEL) Object.assign(WD.AUDIT_LABEL, { OPCT_SYNC_IMPORT: 'OPCT 작업 가져오기', OPCT_SYNC_EXPORT: 'OPCT 데이터 내보내기' });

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
  async function ensureLayout(root) { for (const p of ['_sync/kb', '_sync/inbox/done', '_sync/inbox/error', '_sync/outbox']) await dirAt(root, p, true); }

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
    saveCfg({ folderName: h.name, sig: '' });
    WD.auditTx('OPCT_SYNC_EXPORT', { type: 'opct', name: h.name }, `OPCT 연결 폴더 연결 · "${h.name}"`);
    return h.name;
  }
  async function disconnect() { requireTop(); stopAuto(); await clearHandle(); saveCfg({ auto: false, folderName: '', sig: '' }); WD.auditTx('OPCT_SYNC_EXPORT', { type: 'opct', name: 'disconnect' }, 'OPCT 연결 폴더 연결 해제'); }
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
  function validate(t) {
    const err = (m) => { throw new Error(m); };
    if (!t || typeof t !== 'object' || Array.isArray(t)) err('JSON 객체가 아닙니다.');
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
    const t = validate(raw);
    const d = D();
    const dup = (WD.db.aiJobs || []).find((j) => j.source === 'opct' && j.opctId === t.id);
    if (dup) return { dup: true, jobId: dup.id };

    if (t.type === 'sns_draft') {
      if (!WD.sns?.blogDrafts) throw new Error('SNS 모듈이 없습니다.');
      const item = WD.sns.blogDrafts.add({ keyword: t.title, title: t.title, html: d.sanitizeHtml(mdToHtml(t.content)), tags: Array.isArray(t.tags) ? t.tags.map(String).slice(0, 10) : [], plannedAt: '', source: 'opct', opctId: t.id });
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
      opct: { id: t.id, type: t.type, instruction: t.instruction, createdAt: t.createdAt || null, folder: t.folder },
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
      const out = { exported: null, imported: 0, duplicates: 0, errors: 0, sns: 0, reported: 0, errorList: [] };
      const sync = await dirAt(h, '_sync');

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
          if (r.dup) out.duplicates++; else if (r.sns) { out.sns++; sns.push({ name, r }); } else out.imported++;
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
        });
        out.reported++;
      }
      if (decided.length) { const ids = new Set(decided.map((j) => j.id)); WD.tx((db) => { db.aiJobs.forEach((j) => { if (ids.has(j.id)) j.opctReported = WD.now(); }); }); }

      // ③ 내보내기: 바뀐 게 있을 때만 (감사 로그가 60초마다 쌓이지 않도록)
      const sig = dataSig(); const kbDir = await dirAt(sync, 'kb');
      let kbExists = true; try { await kbDir.getFileHandle('wooridoori-kb.json'); } catch (e) { kbExists = false; }
      if (force || !kbExists || sig !== cfg().sig || out.imported || out.reported) {
        const snap = D().exportKbSnapshot();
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
      saveCfg({ lastSync: status.lastSyncAt, lastResult: { imported: out.imported, duplicates: out.duplicates, errors: out.errors, sns: out.sns, reported: out.reported, exported: out.exported, errorList: out.errorList.slice(0, 5) } });
      return out;
    } finally { busy = false; }
  }
  const safeName = (s) => String(s || 'job').replace(/[^\w.-]/g, '_').slice(0, 80);

  /* ---------------- 자동 동기화 (열려 있는 동안 60초마다 + 로드 시) ---------------- */
  let timer = null;
  async function tick() {
    try {
      const u = WD.auth?.currentRaw?.(); if (!u || !WD.isTop(u) || !cfg().auto) return;
      const h = await loadHandle(); if (!h || (await permission(h, false)) !== 'granted') return;
      const r = await syncNow({ handle: h });
      if (r && !r.skipped && (r.imported || r.sns)) WD.ui?.toast?.(`OPCT에서 작업 ${r.imported + r.sns}건을 가져왔습니다. 한 줄 문서 AI의 [검토 필요]에서 확인하세요.`);
    } catch (e) { console.warn('[opct-bridge]', e.message); }
  }
  function startAuto() { if (timer) return; timer = setInterval(tick, 60000); setTimeout(tick, 4000); }
  function stopAuto() { if (timer) clearInterval(timer); timer = null; }
  function setAuto(on) { requireTop(); saveCfg({ auto: !!on }); if (on) startAuto(); else stopAuto(); }
  if (cfg().auto && supported()) startAuto();

  // 승인·반려 직후 결과를 바로 outbox에 남김 (연결·권한이 있을 때만)
  function hookDecisions() {
    const d = D(); if (!d || d.__opctHooked) return; d.__opctHooked = true;
    const kick = () => setTimeout(async () => { try { const h = await loadHandle(); if (h && WD.isTop(WD.auth.currentRaw()) && (await permission(h, false)) === 'granted') await syncNow({ handle: h }); } catch (e) { /* noop */ } }, 300);
    for (const fn of ['applyJob', 'rejectJob']) { const orig = d[fn]; if (typeof orig !== 'function') continue; d[fn] = function (...a) { const r = orig.apply(this, a); Promise.resolve(r).then(kick, () => {}); return r; }; }
  }
  hookDecisions();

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
      (s.supported ? '' : '<div class="alert-info slim">' + I('warn', 'xs') + ' 이 브라우저는 폴더 연결을 지원하지 않습니다. PC의 <b>크롬 또는 엣지</b>에서 열어 주세요.</div>') +
      '<dl class="kv"><dt>상태</dt><dd>' + permTag + (s.name ? ' <b>' + esc(s.name) + '</b>' : '') + '</dd>' +
      '<dt>마지막 동기화</dt><dd>' + (s.lastSync ? WD.fmtDT(s.lastSync) : '-') + (lr ? ' · 가져옴 ' + lr.imported + ' · SNS 초안 ' + (lr.sns || 0) + ' · 결과 보고 ' + lr.reported + ' · 오류 ' + lr.errors + (lr.exported != null ? ' · 문서 ' + lr.exported + '건 내보냄' : '') : '') + '</dd>' +
      (lr && lr.errorList?.length ? '<dt>오류</dt><dd class="tiny">' + lr.errorList.map(esc).join('<br>') + '</dd>' : '') + '</dl>' +
      '<div class="row gap-s wrap mt-s">' +
      '<button type="button" class="btn sm primary" data-opct-connect ' + (s.supported ? '' : 'disabled') + '>' + (s.connected ? '폴더 다시 연결' : '폴더 연결') + '</button>' +
      '<button type="button" class="btn sm" data-opct-sync ' + (s.connected ? '' : 'disabled') + '>지금 동기화</button>' +
      '<label class="row gap-s center tiny"><input type="checkbox" data-opct-auto ' + (s.auto ? 'checked' : '') + ' ' + (s.connected ? '' : 'disabled') + '> 자동 동기화 (열려 있는 동안 60초마다)</label>' +
      (s.connected ? '<button type="button" class="btn sm ghost" data-opct-off>연결 해제</button>' : '') + '</div>' +
      '<p class="tiny muted mt-s">작업 파일 형식·보안 규칙: <code>docs/OPCT-BRIDGE.md</code> · MCP 쓰기 도구: <code>node server/mcp/wooridoori-mcp.mjs --sync "폴더"</code></p></div>';
    const q = (sel) => el.querySelector(sel);
    q('[data-opct-connect]')?.addEventListener('click', async () => { try { const n = await connect(); WD.ui.toast('"' + n + '" 폴더를 연결했습니다.'); await syncNow({ force: true }); } catch (e) { if (e.name !== 'AbortError') WD.ui.toast(e.message, 'error'); } renderCard(el); });
    q('[data-opct-sync]')?.addEventListener('click', async (ev) => { ev.currentTarget.disabled = true; try { const r = await syncNow({ force: true }); if (r.skipped) WD.ui.toast('이미 동기화 중입니다.'); else WD.ui.toast(`동기화 완료 · 가져옴 ${r.imported} · SNS 초안 ${r.sns} · 결과 보고 ${r.reported} · 오류 ${r.errors}`); } catch (e) { WD.ui.toast(e.message, 'error'); } renderCard(el); });
    q('[data-opct-auto]')?.addEventListener('change', (ev) => { try { setAuto(ev.currentTarget.checked); WD.ui.toast(ev.currentTarget.checked ? '자동 동기화를 켰습니다.' : '자동 동기화를 껐습니다.'); } catch (e) { WD.ui.toast(e.message, 'error'); } });
    q('[data-opct-off]')?.addEventListener('click', async () => { try { await disconnect(); WD.ui.toast('연결을 해제했습니다. (폴더의 파일은 그대로 남습니다)'); } catch (e) { WD.ui.toast(e.message, 'error'); } renderCard(el); });
  }

  WD.opct = { supported, state, connect, attach, disconnect, syncNow, setAuto, renderCard, importTask, validate, mdToHtml, cfg, TYPES };
})();
