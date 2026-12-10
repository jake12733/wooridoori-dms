#!/usr/bin/env node
/**
 * 우리두리 DMS — MCP 참고 서버 (읽기 전용, 의존성 없음, Node 18+)
 * -------------------------------------------------------------------------
 * MCP(Model Context Protocol)는 AI 앱과 도구를 잇는 표준 "멀티 플러그"입니다.
 * 이 서버를 Claude Desktop 같은 MCP 클라이언트에 연결하면, AI가 조합 문서를 검색·열람하고
 * 지식 베이스에서 근거를 찾아 답할 수 있습니다.
 *
 * 데이터: DMS → AI → 한 줄 문서 AI → AI 학습 센터 → [자동화·연결] → [MCP용 데이터 내보내기]로 받은
 *         wooridoori-kb.json (최신 버전 본문만, 개인정보 마스킹, 대표 전용 폴더는 기본 제외)
 * 실행:   node wooridoori-mcp.mjs ./wooridoori-kb.json
 * 전송:   stdio (줄 단위 JSON-RPC 2.0)
 * 하네스: 읽기 도구만 제공합니다. 문서 작성·수정은 DMS 안에서 사람 승인을 거쳐야 합니다.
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
export function createServer(data, { today = new Date() } = {}) {
  const idx = chunkDocs(data);
  const docIdx = (data.documents || []).map((d) => { const tf = new Map(); grams(`${d.title} ${d.title} ${(d.tags || []).join(' ')} ${d.text || ''}`).forEach((g) => tf.set(g, (tf.get(g) || 0) + 1)); return { d, tf }; });
  const dayDiff = (s) => Math.round((new Date(s + 'T00:00:00') - new Date(today.toISOString().slice(0, 10) + 'T00:00:00')) / 864e5);
  const call = (name, a = {}) => {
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
      case 'initialize': return ok({ protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'wooridoori-dms', version: '1.0.0' }, instructions: `${data.org || '우리두리사회적협동조합'} 문서관리시스템 읽기 전용 도구. 내보낸 시각 ${data.exportedAt || '-'}. 근거 없는 내용은 지어내지 말 것.` });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        try { const r = call(params.name, params.arguments || {}); return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }); }
        catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
      }
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
    }
  }
  return { handle, tools: TOOLS, chunks: idx.chunks.length };
}

// ---- stdio main ----
if (typeof process !== 'undefined' && process.argv && process.stdin && !process.env.WD_MCP_NO_MAIN) {
  const file = process.argv[2];
  const { readFileSync } = await import('node:fs');
  const { createInterface } = await import('node:readline');
  if (!file) { process.stderr.write('사용법: node wooridoori-mcp.mjs ./wooridoori-kb.json\n'); process.exit(1); }
  const server = createServer(JSON.parse(readFileSync(file, 'utf8')));
  process.stderr.write(`[wooridoori-mcp] 준비됨 · 검색 조각 ${server.chunks}개\n`);
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch (e) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return; }
    const res = server.handle(msg); if (res) process.stdout.write(JSON.stringify(res) + '\n');
  });
}
