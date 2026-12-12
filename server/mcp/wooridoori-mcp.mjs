#!/usr/bin/env node
/**
 * 우리두리 DMS — MCP 참고 서버 (읽기 + 초안 제안 쓰기, 의존성 없음, Node 18+)
 * -------------------------------------------------------------------------
 * MCP(Model Context Protocol)는 AI 앱과 도구를 잇는 표준 "멀티 플러그"입니다.
 * 이 서버를 Claude Desktop 같은 MCP 클라이언트에 연결하면, AI가 조합 문서를 검색·열람하고
 * 지식 베이스에서 근거를 찾아 답할 수 있습니다.
 *
 * 데이터: DMS → AI → 한 줄 문서 AI → AI 학습 센터 → [자동화·연결] → [MCP용 데이터 내보내기]로 받은
 *         wooridoori-kb.json (최신 버전 본문만, 개인정보 마스킹, 대표 전용 폴더는 기본 제외)
 * 실행:   node wooridoori-mcp.mjs ./wooridoori-kb.json             (읽기 전용)
 *         node wooridoori-mcp.mjs --sync "C:/Users/.../우리두리-AI"  (OPCT 연결 폴더: 읽기 + 쓰기 도구)
 *         --sync 모드는 DMS [OPCT 연결 폴더]가 만든 _sync/kb/wooridoori-kb.json을 읽고,
 *         쓰기 도구는 _sync/inbox/에 작업 파일(JSON, 스키마 v1)만 만듭니다 → DMS에서 사람이 승인해야 반영.
 * 전송:   stdio (줄 단위 JSON-RPC 2.0)
 * 하네스: DMS 데이터를 직접 바꾸는 도구는 없습니다. 쓰기 = "검토 필요" 초안 제안뿐 (docs/OPCT-BRIDGE.md).
 */

/* ---------------- 검색 (DMS와 같은 한글 2-gram + BM25) ---------------- */
function grams(s) {
  const out = []; const words = String(s || '').toLowerCase().match(/[가-힣]+|[a-z0-9]+/g) || [];
  words.forEach((w) => { if (/^[가-힣]+$/.test(w)) { if (w.length === 1) return; for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2)); } else if (w.length > 1) out.push(w); });
  return out;
}
function chunkDocs(data) {
  const chunks = [];
  (data.documents || []).forEach((d) => {
    const parts = String(d.text || '').split(/\n(?=#{1,3}\s|\d+\.\s)/);
    parts.forEach((p) => { for (let i = 0; i < p.length; i += 800) chunks.push({ document_id: d.id, title: d.title, head: (p.match(/^#{1,3}\s*(.+)|^(\d+\.\s*.+)/m) || [])[1] || d.title, text: p.slice(i, i + 900) }); });
  });
  (data.glossary || []).forEach((g) => chunks.push({ document_id: null, title: '용어집', head: g.term, text: `${g.term}: ${g.meaning}` }));
  const df = new Map(); let total = 0;
  chunks.forEach((c) => { c.tf = new Map(); const gs = grams(c.title + ' ' + c.head + ' ' + c.text); c.len = gs.length || 1; total += c.len; gs.forEach((g) => c.tf.set(g, (c.tf.get(g) || 0) + 1)); c.tf.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1)); });
  return { chunks, df, N: chunks.length || 1, avg: total / (chunks.length || 1) };
}
function bm25(idx, query, k = 5, minScore = 1.2) {
  const q = [...new Set(grams(query))]; if (!q.length) return [];
  return idx.chunks.map((c) => {
    let s = 0; q.forEach((g) => { const f = c.tf.get(g); if (!f) return; const n = idx.df.get(g) || 0; s += Math.log(1 + (idx.N - n + 0.5) / (n + 0.5)) * (f * 2.4) / (f + 1.4 * (0.25 + 0.75 * c.len / idx.avg)); });
    return { document_id: c.document_id, source: `${c.title} > ${c.head}`, text: c.text, score: Math.round(s * 100) / 100 };
  }).filter((x) => x.score >= minScore).sort((a, b) => b.score - a.score).slice(0, k);
}

/* ---------------- MCP 서버 (전송 방식과 분리된 순수 처리기) ---------------- */
const TOOLS = [
  { name: 'search_documents', description: '조합 문서를 제목·태그·본문으로 검색한다.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['query'] }, annotations: { readOnlyHint: true } },
  { name: 'read_document', description: '문서 본문(최신 버전, 개인정보 마스킹)을 읽는다.', inputSchema: { type: 'object', properties: { document_id: { type: 'string' }, max_chars: { type: 'integer' } }, required: ['document_id'] }, annotations: { readOnlyHint: true } },
  { name: 'ask_knowledge', description: '지식 베이스(문서 섹션 + 용어집)에서 질문 근거를 찾는다. 결과에 없는 내용은 지어내지 말 것.', inputSchema: { type: 'object', properties: { question: { type: 'string' }, k: { type: 'integer' } }, required: ['question'] }, annotations: { readOnlyHint: true } },
  { name: 'list_deadlines', description: '서류 마감 목록(D-day 포함).', inputSchema: { type: 'object', properties: { include_done: { type: 'boolean' } } }, annotations: { readOnlyHint: true } },
  { name: 'list_pending_jobs', description: '사람 승인을 기다리는 AI 초안 목록.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
];

/* ---------------- 쓰기 도구 (--sync 모드 전용: _sync/inbox에 작업 파일만 생성) ---------------- */
const WRITE_TOOLS = [
  { name: 'create_draft_document', description: '새 문서(마크다운) 또는 시트(2차원 배열) 초안을 DMS 검토 대기열에 제안한다. DMS에서 사람이 승인해야 DRAFT 문서로 등록된다.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, kind: { type: 'string', enum: ['doc', 'sheet'] }, content: { description: "kind='doc'이면 마크다운 문자열, 'sheet'이면 2차원 배열" }, folder: { type: 'string', description: '저장할 폴더 이름(예: 사업 / 결과보고). 없으면 승인할 때 고름' }, instruction: { type: 'string', description: '무엇을 왜 만들었는지 한 줄' } }, required: ['title', 'content'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'propose_edit', description: '기존 문서의 수정본을 제안한다(전체 본문 교체안). 승인되면 새 버전으로 저장되고 원본 버전은 보존된다.', inputSchema: { type: 'object', properties: { document_id: { type: 'string' }, content: { description: '수정된 전체 본문 (문서=마크다운, 시트=2차원 배열)' }, kind: { type: 'string', enum: ['doc', 'sheet'] }, instruction: { type: 'string', description: '무엇을 고쳤는지' }, title: { type: 'string' } }, required: ['document_id', 'content', 'instruction'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'add_receipt_rows', description: '영수증·지출 행을 제안한다. document_id(시트)가 있으면 그 시트 끝에 행 추가안, 없으면 새 시트 초안.', inputSchema: { type: 'object', properties: { rows: { type: 'array', items: { type: 'array' }, description: '예: [["2026-12-10","간식비","OO마트",12000,"카드"]]' }, document_id: { type: 'string' }, title: { type: 'string' }, folder: { type: 'string' }, instruction: { type: 'string' } }, required: ['rows'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'create_sns_draft', description: 'SNS(블로그·인스타) 글 초안을 DMS SNS 화면의 발행 대기 목록에 넣는다. 자동 게시하지 않는다.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string', description: '본문 마크다운' }, tags: { type: 'array', items: { type: 'string' } }, instruction: { type: 'string' } }, required: ['title', 'content'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'list_job_results', description: '제안한 작업의 승인/반려 결과(_sync/outbox)를 읽는다. 반려 사유를 다음 초안에 반영할 것.', inputSchema: { type: 'object', properties: { since: { type: 'string', description: 'ISO 시각 이후만' }, limit: { type: 'integer' } } }, annotations: { readOnlyHint: true } },
];
const WRITE_NAMES = new Set(WRITE_TOOLS.map((t) => t.name));
/** 작업 파일(스키마 v1) 만들기 — 순수 함수 */
export function buildTask(name, a = {}, { now = new Date(), rand = Math.random } = {}) {
  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const need = (cond, msg) => { if (!cond) throw new Error(msg); };
  const id = 'opct_' + now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '_' + rand().toString(36).slice(2, 8);
  const base = { v: 1, id, source: 'opct', createdAt: now.toISOString(), instruction: str(a.instruction, 500) };
  const isAoa = (x) => Array.isArray(x) && x.length > 0 && x.every(Array.isArray);
  switch (name) {
    case 'create_draft_document': {
      const kind = a.kind === 'sheet' || isAoa(a.content) ? 'sheet' : 'doc';
      need(str(a.title, 120).trim(), 'title이 필요합니다.');
      need(kind === 'sheet' ? isAoa(a.content) : typeof a.content === 'string' && a.content.trim(), kind === 'sheet' ? 'sheet content는 2차원 배열이어야 합니다.' : 'content(마크다운)가 필요합니다.');
      return { ...base, type: 'create', title: str(a.title, 120).trim(), folder: str(a.folder, 120), kind, content: a.content };
    }
    case 'propose_edit': {
      need(a.document_id, 'document_id가 필요합니다.');
      const kind = a.kind === 'sheet' || isAoa(a.content) ? 'sheet' : 'doc';
      need(kind === 'sheet' ? isAoa(a.content) : typeof a.content === 'string' && a.content.trim(), 'content가 필요합니다.');
      need(str(a.instruction, 500).trim(), 'instruction(무엇을 고쳤는지)이 필요합니다.');
      return { ...base, type: 'edit', title: str(a.title, 120), folder: '', kind, content: a.content, targetDocId: str(a.document_id, 80) };
    }
    case 'add_receipt_rows': {
      need(isAoa(a.rows), 'rows는 2차원 배열이어야 합니다.');
      const t = { ...base, type: 'receipt_rows', title: str(a.title || '영수증 정리 ' + now.toISOString().slice(0, 10), 120), folder: str(a.folder, 120), kind: 'sheet', content: a.rows };
      if (a.document_id) t.targetDocId = str(a.document_id, 80);
      return t;
    }
    case 'create_sns_draft': {
      need(str(a.title, 120).trim(), 'title이 필요합니다.'); need(typeof a.content === 'string' && a.content.trim(), 'content가 필요합니다.');
      return { ...base, type: 'sns_draft', title: str(a.title, 120).trim(), folder: '', kind: 'doc', content: a.content, tags: Array.isArray(a.tags) ? a.tags.map((x) => str(x, 40)).slice(0, 10) : [] };
    }
    default: throw new Error('알 수 없는 쓰기 도구: ' + name);
  }
}
/** --sync 폴더 입출력 (node:fs 주입) */
export function syncIO(root, fs, pathMod) {
  const p = (...s) => pathMod.join(root, '_sync', ...s);
  return {
    kbPath: p('kb', 'wooridoori-kb.json'),
    writeTask(task) { fs.mkdirSync(p('inbox'), { recursive: true }); const f = p('inbox', task.id + '.json'); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(task, null, 1), 'utf8'); fs.renameSync(tmp, f); return pathMod.relative(root, f); },
    listResults({ since = '', limit = 50 } = {}) {
      let names = []; try { names = fs.readdirSync(p('outbox')).filter((n) => n.endsWith('.json')); } catch (e) { return []; }
      return names.map((n) => { try { return JSON.parse(fs.readFileSync(p('outbox', n), 'utf8')); } catch (e) { return null; } }).filter(Boolean)
        .filter((r) => !since || String(r.decidedAt || '') >= since).sort((x, y) => String(y.decidedAt || '').localeCompare(String(x.decidedAt || ''))).slice(0, Math.min(+limit || 50, 200));
    },
  };
}
export function createServer(data, { today = new Date(), io = null } = {}) {
  const idx = chunkDocs(data);
  const docIdx = (data.documents || []).map((d) => { const tf = new Map(); grams(`${d.title} ${d.title} ${(d.tags || []).join(' ')} ${d.text || ''}`).forEach((g) => tf.set(g, (tf.get(g) || 0) + 1)); return { d, tf }; });
  const dayDiff = (s) => Math.round((new Date(s + 'T00:00:00') - new Date(today.toISOString().slice(0, 10) + 'T00:00:00')) / 864e5);
  const call = (name, a = {}) => {
    if (WRITE_NAMES.has(name)) {
      if (!io) throw new Error('쓰기 도구는 --sync 모드에서만 쓸 수 있습니다. 실행: node wooridoori-mcp.mjs --sync "<우리두리-AI 폴더>" (DMS → AI 학습 센터 → 자동화·연결 → OPCT 연결 폴더를 먼저 연결)');
      if (name === 'list_job_results') return io.listResults(a);
      const task = buildTask(name, a);
      const file = io.writeTask(task);
      return { ok: true, task_id: task.id, file, status: 'QUEUED_FOR_REVIEW', note: 'DMS가 열려 있고 OPCT 연결 폴더 자동 동기화가 켜져 있으면 1분 안에 [검토 필요]로 들어갑니다. 사람이 승인해야 반영됩니다. 결과는 list_job_results로 확인.' };
    }
    switch (name) {
      case 'search_documents': {
        const q = grams(a.query); const lim = Math.min(+a.limit || 5, 20);
        return docIdx.map(({ d, tf }) => ({ id: d.id, title: d.title, kind: d.kind, folder: d.folder, updated_at: d.updatedAt, score: q.reduce((s, g) => s + (tf.has(g) ? 1 + Math.log(tf.get(g)) : 0), 0) / (q.length || 1) })).filter((x) => x.score > 0.3).sort((x, y) => y.score - x.score).slice(0, lim).map((x) => ({ ...x, score: Math.round(x.score * 100) / 100 }));
      }
      case 'read_document': { const d = (data.documents || []).find((x) => x.id === a.document_id); if (!d) throw new Error('문서를 찾을 수 없습니다: ' + a.document_id); return { id: d.id, title: d.title, kind: d.kind, folder: d.folder, status: d.status, tags: d.tags, updated_at: d.updatedAt, text: String(d.text || '').slice(0, Math.min(+a.max_chars || 8000, 30000)) }; }
      case 'ask_knowledge': { const h = bm25(idx, String(a.question || ''), Math.min(+a.k || 5, 10)); return h.length ? h.map((x, i) => ({ n: i + 1, ...x })) : { result: '근거 자료를 찾지 못했습니다. 지어내지 말고 자료가 없다고 답하세요.' }; }
      case 'list_deadlines': return (data.deadlines || []).filter((d) => a.include_done || !d.done).map((d) => ({ title: d.title, date: d.date, d_day: dayDiff(d.date), doc_type: d.docType || null, done: !!d.done }));
      case 'list_pending_jobs': return (data.pendingJobs || []).map((j) => ({ ...j, note: 'DMS에서 사람이 승인해야 반영됩니다.' }));
      default: throw new Error('알 수 없는 도구: ' + name);
    }
  };
  function handle(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : null;
    const { id, method, params = {} } = msg;
    if (id === undefined || id === null) return null; // 알림(notifications/*)에는 응답하지 않음
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize': return ok({ protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'wooridoori-dms', version: '1.0.0' }, instructions: `${data.org || '우리두리사회적협동조합'} 문서관리시스템 도구. ${io ? '쓰기 도구는 초안 제안만 하며 DMS에서 사람이 승인해야 반영된다.' : '읽기 전용 모드(쓰기 도구는 --sync 필요).'} 내보낸 시각 ${data.exportedAt || '-'}. 근거 없는 내용은 지어내지 말 것.` });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: [...TOOLS, ...WRITE_TOOLS] });
      case 'tools/call': {
        try { const r = call(params.name, params.arguments || {}); return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }); }
        catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
      }
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
    }
  }
  return { handle, tools: [...TOOLS, ...WRITE_TOOLS], chunks: idx.chunks.length };
}

// ---- stdio main ----
if (typeof process !== 'undefined' && process.argv && process.stdin && !process.env.WD_MCP_NO_MAIN) {
  const fs = await import('node:fs');
  const pathMod = await import('node:path');
  const { createInterface } = await import('node:readline');
  const args = process.argv.slice(2);
  const si = args.indexOf('--sync');
  let file = args.find((x, i) => !x.startsWith('--') && (si < 0 || i !== si + 1));
  let io = null;
  if (si >= 0) {
    const root = args[si + 1];
    if (!root || !fs.existsSync(root)) { process.stderr.write('--sync 폴더를 찾을 수 없습니다: ' + (root || '(없음)') + '\n'); process.exit(1); }
    io = syncIO(pathMod.resolve(root), fs, pathMod);
    if (!file) file = io.kbPath;
  }
  if (!file) { process.stderr.write('사용법: node wooridoori-mcp.mjs ./wooridoori-kb.json\n       node wooridoori-mcp.mjs --sync "<우리두리-AI 폴더>"\n'); process.exit(1); }
  let data = { documents: [], glossary: [], deadlines: [], pendingJobs: [] };
  if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));
  else if (io) process.stderr.write('[wooridoori-mcp] 아직 kb 파일이 없습니다 (DMS에서 [지금 동기화]를 누르세요). 쓰기 도구만 동작합니다.\n');
  else { process.stderr.write('파일이 없습니다: ' + file + '\n'); process.exit(1); }
  const server = createServer(data, { io });
  process.stderr.write(`[wooridoori-mcp] 준비됨 · 검색 조각 ${server.chunks}개 · ${io ? '쓰기 도구 사용 (_sync/inbox)' : '읽기 전용'}\n`);
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch (e) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return; }
    const res = server.handle(msg); if (res) process.stdout.write(JSON.stringify(res) + '\n');
  });
}
