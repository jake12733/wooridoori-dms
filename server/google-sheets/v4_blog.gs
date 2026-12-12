/* ───────────── 우리두리 네이버 블로그 자동화 v4 · _server/BLOG-AUTO.md ─────────────
 * 서버(blog_push) → 우체통 blog/ 대기열(review) → DMS·휴대폰 승인(blog_decide) → Aside 루틴(blog_list approved → 네이버 에디터 → blog_mark)
 * Code.gs(rGet_/rPut_/rList_/rId_/rNow_/rProps_/rSetProp_/rBump_/relayDir_) · v2.gs(v2Approve_/v2Rules_/v2Notify_/v2Ops_/V2_GATE/v2PageUrl_) 헬퍼 사용. */

var V4_STATES = ['review', 'approved', 'posted', 'rejected', 'failed'];
var V4_MAX_FAIL = 3;
var V4_RULE = ['R5', false, 'blog.post', '{"draftOnly":true,"noPrivacy":true}', '블로그 글은 승인 없이 네이버 임시저장까지 자동(발행은 사람)'];
try { if (typeof V2_GATE !== 'undefined') V2_GATE['blog.post'] = 'approve'; } catch (e) { /* noop */ }

function v4Handles_(a) { return /^blog_(push|list|decide|mark|delete)$|^v4_setup$/.test(String(a || '')); }

function v4_(req) {
  var a = String(req.action || '');
  var lock = a === 'blog_list' ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(25000);
  try {
    switch (a) {
      case 'blog_push': return v4Push_(req.items);
      case 'blog_list': return v4List_(req);
      case 'blog_decide': return v4Decide_(req);
      case 'blog_mark': return v4Mark_(req);
      case 'blog_delete': v2Approve_(req); return v4Delete_(req.id);
      case 'v4_setup': v2Approve_(req); return v4Setup_();
      default: return { ok: false, error: 'unknown action' };
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  } finally { if (lock) lock.releaseLock(); }
}

/* 글 정리: 크기 제한·필드 정규화 (본문은 로그에 남기지 않음) */
function v4CleanPost_(p) {
  var s = function (x, n) { return String(x == null ? '' : x).slice(0, n); };
  var arr = function (x) { return Array.isArray(x) ? x : []; };
  var img = function (m) { if (!m || typeof m !== 'object') return null; var o = {}; if (m.fileId) o.fileId = s(m.fileId, 120); if (m.url && /^https?:\/\//.test(m.url)) o.url = s(m.url, 600); if (!o.fileId && !o.url) return null; o.alt = s(m.alt, 200); if (m.caption) o.caption = s(m.caption, 300); return o; };
  var out = {
    id: s(p.id, 80), title: s(p.title, 120), category: s(p.category, 60),
    tags: arr(p.tags).slice(0, 10).map(function (t) { return s(t, 30).replace(/^#/, ''); }).filter(String),
    intro: s(p.intro, 3000), outro: s(p.outro, 3000),
    sections: arr(p.sections).slice(0, 20).map(function (x) { var o = { h: s(x && x.h, 120), p: arr(x && x.p).slice(0, 30).map(function (t) { return s(t, 4000); }) }; var m = img(x && x.img); if (m) o.img = m; return o; }),
    images: arr(p.images).slice(0, 15).map(img).filter(Boolean),
    sources: arr(p.sources).slice(0, 20).map(function (x) { return { title: s(x && x.title, 200), url: s(x && x.url, 600), checkedAt: s(x && x.checkedAt, 30) }; }),
    verify: { claims: arr(p.verify && p.verify.claims).slice(0, 30).map(function (c) { return { text: s(c && c.text, 400), sources: arr(c && c.sources).slice(0, 5).map(function (u) { return s(u, 600); }), verdict: ['참', '상충', '확인필요'].indexOf(c && c.verdict) >= 0 ? c.verdict : '확인필요' }; }) },
    seo: { mainKeyword: s(p.seo && p.seo.mainKeyword, 60), subKeywords: arr(p.seo && p.seo.subKeywords).slice(0, 10).map(function (t) { return s(t, 40); }), length: Number(p.seo && p.seo.length) || 0 },
    publishMode: p.publishMode === 'publish' ? 'publish' : 'draft',
    scheduledAt: s(p.scheduledAt, 30), briefId: s(p.briefId, 80), createdBy: s(p.createdBy || 'server', 30),
    privacy: !!p.privacy, privacyNote: s(p.privacyNote, 300)
  };
  if (!out.seo.length) { var n = out.intro.length + out.outro.length; out.sections.forEach(function (x) { n += x.h.length; x.p.forEach(function (t) { n += t.length; }); }); out.seo.length = n; }
  return out;
}

function v4Item_(d) {
  var m = d._relay || {};
  return { id: d.id, state: d.state, post: d.post, publishMode: d.publishMode || (d.post && d.post.publishMode) || 'draft', decidedBy: d.decidedBy || '', decidedAt: d.decidedAt || '',
    reason: d.reason || '', url: d.url || '', postedAt: d.postedAt || '', error: d.error || '', attempts: d.attempts || 0, edits: d.edits || null,
    createdAt: d.createdAt || '', updatedAt: m.updatedAt || d.updatedAt || '' };
}

function v4R5On_() {
  try { return v2Rules_().some(function (r) { return r.enabled && r.action === 'blog.post'; }); } catch (e) { return false; }
}

function v4Push_(items) {
  var now = rNow_(), added = 0, updated = 0, skipped = [], ids = [], auto = 0, alert = [];
  var r5 = v4R5On_();
  (Array.isArray(items) ? items : []).slice(0, 20).forEach(function (raw) {
    var id = rId_(raw); var ex = rGet_('blog', id);
    if (ex && ex.data && ex.data.state !== 'review') { skipped.push(id); return; }
    var post = v4CleanPost_(raw); post.id = id;
    if (!post.title || !post.sections.length) throw new Error(id + ': title·sections가 필요합니다.');
    var d = ex && ex.data ? ex.data : { id: id, createdAt: now, attempts: 0 };
    d.post = post; d.state = 'review'; d.publishMode = post.publishMode;
    if (r5 && !post.privacy) { d.state = 'approved'; d.publishMode = 'draft'; d.decidedBy = '자동승인(R5)'; d.decidedAt = now; auto++; }
    else alert.push(post.title);
    rMeta_(d).updatedAt = now; d._relay.state = d.state;
    rPut_('blog', id, d, ex); ids.push(id); if (ex) updated++; else added++;
  });
  if (alert.length) {
    try { var q = JSON.parse(rProps_()['V2_ALERTQ'] || '[]'); alert.forEach(function (t) { q.push({ id: 'blog', title: '블로그 검토: ' + t.slice(0, 60), n: 1, at: now }); }); rSetProp_('V2_ALERTQ', JSON.stringify(q.slice(-30))); } catch (e) { /* noop */ }
  }
  if (ids.length) rBump_('OUT');
  return { ok: true, added: added, updated: updated, autoApproved: auto, skipped: skipped, ids: ids };
}

function v4List_(req) {
  var st = String(req.state || 'review'); var lim = Math.min(Number(req.limit) || 30, 100);
  var rows = rList_('blog').map(function (x) { return x.data; }).filter(function (d) { return d && d.id && (st === 'all' || d.state === st); });
  rows.sort(function (a, b) { return String((b._relay || {}).updatedAt || '').localeCompare(String((a._relay || {}).updatedAt || '')); });
  if (req.light) return { ok: true, posts: rows.slice(0, lim).map(function (d) { var it = v4Item_(d); it.title = d.post && d.post.title; delete it.post; return it; }) };
  return { ok: true, posts: rows.slice(0, lim).map(v4Item_) };
}

function v4Decide_(req) {
  var who = v2Approve_(req);
  var id = rId_(req); var ex = rGet_('blog', id);
  if (!ex || !ex.data) throw new Error('글을 찾을 수 없습니다: ' + id);
  var d = ex.data, now = rNow_();
  if (['review', 'approved', 'failed'].indexOf(d.state) < 0) throw new Error('이미 처리된 글입니다 (' + d.state + ').');
  var dec = String(req.decision || '');
  if (dec === 'reject') {
    d.state = 'rejected'; d.reason = String(req.reason || '').slice(0, 500);
  } else if (dec === 'approve') {
    var mode = req.publishMode === 'publish' ? 'publish' : 'draft';
    if (mode === 'publish' && who.role !== '대표') throw new Error('바로 발행은 대표만 승인할 수 있습니다. (관리자는 임시저장으로 승인)');
    if (d.post && d.post.privacy && who.role !== '대표') throw new Error('개인정보 경고가 있는 글은 대표만 승인할 수 있습니다.');
    var e = req.edits && typeof req.edits === 'object' ? req.edits : null;
    if (e) {
      var before = JSON.stringify([d.post.title, d.post.intro, d.post.sections, d.post.outro, d.post.tags]);
      var merged = v4CleanPost_(Object.assign({}, d.post, e, { id: id, publishMode: mode }));
      var after = JSON.stringify([merged.title, merged.intro, merged.sections, merged.outro, merged.tags]);
      var fields = ['title', 'intro', 'sections', 'outro', 'tags'].filter(function (k) { return e[k] != null && JSON.stringify(e[k]) !== JSON.stringify(d.post[k]); });
      d.edits = { fields: fields, changedChars: Math.abs(after.length - before.length) + v4Diff_(before, after), changedRatio: Math.min(1, v4Diff_(before, after) / Math.max(1, before.length)), at: now, by: who.who };
      d.post = merged;
    }
    d.state = 'approved'; d.publishMode = mode; d.attempts = 0; d.error = '';
  } else throw new Error('decision은 approve 또는 reject');
  d.decidedBy = who.who; d.decidedAt = now; rMeta_(d).updatedAt = now; d._relay.state = d.state;
  rPut_('blog', id, d, ex);
  // 학습용 outbox(서버 학습연구소가 반려 사유·수정량을 배움)
  try { var oid = 'blogdec-' + id; rPut_('outbox', oid, { id: oid, kind: 'blog', action: 'blog.post', decision: dec === 'approve' ? 'approved' : 'rejected', reason: d.reason || '', decidedBy: who.role, decidedAt: now, publishMode: d.publishMode, edits: d.edits || null, title: d.post && d.post.title, _relay: { state: 'new', updatedAt: now } }); rBump_('IN'); } catch (x) { /* noop */ }
  return { ok: true, id: id, state: d.state, publishMode: d.publishMode };
}
function v4Diff_(a, b) { var i = 0, n = Math.min(a.length, b.length); while (i < n && a[i] === b[i]) i++; var j = 0; while (j < n - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++; return Math.max(a.length, b.length) - i - j; }

function v4Mark_(req) {
  var id = rId_(req); var ex = rGet_('blog', id);
  if (!ex || !ex.data) throw new Error('글을 찾을 수 없습니다: ' + id);
  var d = ex.data, now = rNow_(), st = String(req.state || '');
  if (['approved', 'failed'].indexOf(d.state) < 0) throw new Error('승인된 글만 표시할 수 있습니다 (' + d.state + ').');
  if (st === 'posted') {
    var url = String(req.url || ''); if (url && !/^https:\/\/(m\.)?blog\.naver\.com\//.test(url)) throw new Error('url은 blog.naver.com 주소여야 합니다.');
    d.state = 'posted'; d.url = url; d.postedAt = now; d.postedAs = req.postedAs === 'publish' ? 'publish' : (req.postedAs === 'draft' ? 'draft' : d.publishMode); d.error = '';
  } else if (st === 'failed') {
    d.attempts = (Number(d.attempts) || 0) + 1; d.error = String(req.error || '').slice(0, 500); d.lastFailAt = now;
    if (d.attempts >= V4_MAX_FAIL) {
      d.state = 'failed';
      try { v2Notify_('error', '블로그 게시 ' + V4_MAX_FAIL + '회 실패: ' + String(d.post && d.post.title || id).slice(0, 60), '글 id: ' + id + '\n마지막 오류: ' + d.error + '\n\nDMS「AI 비서 → 블로그」에서 다시 승인하면 재시도합니다.'); } catch (x) { /* noop */ }
    } else d.state = 'approved';
  } else throw new Error('state는 posted 또는 failed');
  rMeta_(d).updatedAt = now; d._relay.state = d.state;
  rPut_('blog', id, d, ex); rBump_('OUT');
  return { ok: true, id: id, state: d.state, attempts: d.attempts || 0, url: d.url || '' };
}

function v4Delete_(id) {
  id = rId_({ id: id }); var ex = rGet_('blog', id); if (!ex) return { ok: true, id: id, deleted: false };
  ex.file.setTrashed(true);
  try { var o = rGet_('outbox', 'blogdec-' + id); if (o) o.file.setTrashed(true); } catch (e) { /* noop */ }
  return { ok: true, id: id, deleted: true };
}

/* 아침 요약용 줄 */
function v4DigestLines_() {
  var tz = 'Asia/Seoul', y = Utilities.formatDate(new Date(Date.now() - 86400000), tz, 'yyyy-MM-dd');
  var all = rList_('blog').map(function (x) { return x.data; }).filter(Boolean);
  var lines = [];
  var rv = all.filter(function (d) { return d.state === 'review'; });
  if (rv.length) lines.push('검토 대기 ' + rv.length + '건: ' + rv.slice(0, 3).map(function (d) { return d.post && d.post.title; }).join(' / '));
  var ap = all.filter(function (d) { return d.state === 'approved'; });
  if (ap.length) lines.push('게시 대기(승인됨) ' + ap.length + '건');
  var ps = all.filter(function (d) { return d.state === 'posted' && d.postedAt && Utilities.formatDate(new Date(d.postedAt), tz, 'yyyy-MM-dd') === y; });
  if (ps.length) lines.push('어제 게시 ' + ps.length + '건: ' + ps.map(function (d) { return (d.post && d.post.title) + (d.url ? ' ' + d.url : '') + (d.postedAs === 'draft' ? ' (임시저장)' : ''); }).join(' / '));
  var fl = all.filter(function (d) { return d.state === 'failed'; });
  if (fl.length) lines.push('게시 실패 ' + fl.length + '건 (DMS에서 다시 승인하면 재시도)');
  return lines;
}

/* 설정: R5 규칙 행 추가(OFF) */
function v4Setup_() {
  var sh = v2Ops_().getSheetByName('자동승인규칙');
  var n = sh.getLastRow(); var ids = n > 1 ? sh.getRange(2, 1, n - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  if (ids.indexOf('R5') < 0) sh.appendRow(V4_RULE);
  relayDir_('blog');
  return { ok: true, rules: v2Rules_().map(function (r) { return r.id + ':' + r.action + ':' + r.enabled; }) };
}
function setupV4() { Logger.log(JSON.stringify(v4Setup_())); }

/* ───── 휴대폰 승인함 · 블로그 탭 (?page=blog) ───── */
function v4NavHTML_(active) {
  var base = ''; try { base = (v2PageUrl_() || '').replace(/\?page=approve$/, ''); } catch (e) { base = ''; }
  if (!base) return '';
  var t = function (k, l) { return '<a target="_top" href="' + base + '?page=' + k + '" style="color:#fff;text-decoration:none;padding:6px 10px;border-radius:8px;' + (active === k ? 'background:rgba(255,255,255,.22);font-weight:700' : 'opacity:.85') + '">' + l + '</a>'; };
  return '<nav style="display:flex;gap:4px;margin-top:8px;font-size:14px">' + t('approve', '승인') + t('blog', '블로그') + t('insights', '인사이트') + '</nav>';
}
function v4BlogPage_() {
  var html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>우리두리 블로그 승인</title><style>' +
    'body{font-family:-apple-system,"Malgun Gothic",sans-serif;margin:0;background:#f6f4ef;color:#222}header{background:#1F3864;color:#fff;padding:14px 16px 10px;font-weight:700}' +
    '.wrap{padding:12px}.card{background:#fff;border-radius:12px;padding:14px;margin-bottom:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}h3{margin:0 0 6px;font-size:17px}h4{margin:14px 0 4px;font-size:15px;color:#1F3864}' +
    '.muted{color:#777;font-size:12px}p{line-height:1.6;margin:6px 0}.b{display:inline-block;font-size:11px;border-radius:6px;padding:2px 6px;margin-right:4px}.rv{background:#fff3d6;color:#8a5a00}.ap{background:#e3f1e7;color:#276738}.ps{background:#e3ecf7;color:#1F3864}.fl{background:#fde2e2;color:#a33}' +
    '.warn{background:#fde2e2;color:#a33;border-radius:8px;padding:8px 10px;margin:8px 0;font-weight:700}table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}td,th{border:1px solid #e5e5e5;padding:4px;vertical-align:top;text-align:left}th{background:#E2EFDA}' +
    'img{max-width:100%;border-radius:8px}details{margin-top:8px}summary{cursor:pointer;color:#1F3864;font-size:14px}.tag{display:inline-block;background:#f0f0f0;border-radius:10px;padding:1px 8px;font-size:12px;margin:2px}' +
    'button{border:0;border-radius:8px;padding:10px 12px;font-size:14px;margin:6px 6px 0 0}.ok{background:#1F3864;color:#fff}.pub{background:#2e7d32;color:#fff}.no{background:#eee}input,select{width:100%;padding:10px;margin:4px 0 10px;border:1px solid #ccc;border-radius:8px;font-size:15px;box-sizing:border-box}' +
    '.seg{display:flex;gap:6px;margin:4px 0 10px}.seg button{margin:0;flex:1}.seg .on{background:#1F3864;color:#fff}</style></head><body><header>우리두리 블로그 승인' + v4NavHTML_('blog') + '</header><div class="wrap" id="app">불러오는 중…</div><script>' +
    'var K="wd_approve_cfg",ST="review";function cfg(){try{return JSON.parse(localStorage.getItem(K)||"{}")}catch(e){return{}}}' +
    'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}' +
    'function login(){document.getElementById("app").innerHTML=\'<div class="card"><h3>처음 한 번만 입력</h3><p class="muted">승인 키는 이 휴대폰에만 저장됩니다(승인함과 같은 키).</p><label>승인 키</label><input id="k" type="password"><label>이름</label><input id="n"><label>역할</label><select id="r"><option>대표</option><option>관리자</option></select><button class="ok" onclick="save()">저장</button></div>\'}' +
    'function save(){localStorage.setItem(K,JSON.stringify({k:document.getElementById("k").value.trim(),n:document.getElementById("n").value.trim(),r:document.getElementById("r").value}));load()}' +
    'function call(op,x,cb){var c=cfg();google.script.run.withSuccessHandler(function(r){if(r&&r.error==="approve-key"){localStorage.removeItem(K);alert("승인 키가 맞지 않습니다.");return login()}cb(r)}).withFailureHandler(function(e){alert("오류: "+e.message)}).v4BlogPageApi(Object.assign({op:op,approveKey:c.k,approvedBy:{role:c.r,name:c.n}},x||{}))}' +
    'function load(){if(!cfg().k)return login();document.getElementById("app").innerHTML="불러오는 중…";call("list",{state:ST},render)}' +
    'function seg(){return \'<div class="seg">\'+[["review","검토 대기"],["approved","게시 대기"],["posted","게시됨"],["rejected","반려"]].map(function(x){return \'<button class="\'+(ST===x[0]?"on":"no")+\'" onclick="ST=\\\'\'+x[0]+\'\\\';load()">\'+x[1]+"</button>"}).join("")+"</div>"}' +
    'function imgH(m){if(!m)return"";return m.url?\'<img src="\'+esc(m.url)+\'" alt="\'+esc(m.alt)+\'">\'+(m.caption?\'<div class="muted">\'+esc(m.caption)+"</div>":""):\'<div class="muted">[이미지: \'+esc(m.alt||m.fileId)+"]</div>"}' +
    'function postH(p){var h="";if(p.intro)h+="<p>"+esc(p.intro)+"</p>";(p.sections||[]).forEach(function(s){h+="<h4>"+esc(s.h)+"</h4>"+(s.p||[]).map(function(t){return"<p>"+esc(t)+"</p>"}).join("")+imgH(s.img)});if(p.outro)h+="<p>"+esc(p.outro)+"</p>";' +
    'if((p.tags||[]).length)h+="<div>"+p.tags.map(function(t){return\'<span class="tag">#\'+esc(t)+"</span>"}).join("")+"</div>";return h}' +
    'function verH(p){var c=(p.verify&&p.verify.claims)||[];var h="";if(c.length)h+=\'<table><tr><th>주장</th><th>판정</th><th>출처</th></tr>\'+c.map(function(x){var col=x.verdict==="참"?"#276738":x.verdict==="상충"?"#a33":"#8a5a00";return"<tr><td>"+esc(x.text)+\'</td><td style="color:\'+col+\';font-weight:700">\'+esc(x.verdict)+"</td><td>"+(x.sources||[]).map(function(u,i){return\'<a target="_blank" href="\'+esc(u)+\'">[\'+(i+1)+"]</a>"}).join(" ")+"</td></tr>"}).join("")+"</table>";' +
    'if((p.sources||[]).length)h+=\'<div class="muted" style="margin-top:6px">출처: \'+p.sources.map(function(s){return\'<a target="_blank" href="\'+esc(s.url)+\'">\'+esc(s.title||s.url)+"</a>"}).join(" · ")+"</div>";return h}' +
    'function render(res){if(!res.ok){document.getElementById("app").innerHTML=seg()+\'<div class="card">\'+esc(res.error)+"</div>";return}var h=seg();' +
    'if(!res.posts.length)h+=\'<div class="card"><h3>\'+(ST==="review"?"검토할 블로그 글이 없습니다":"글이 없습니다")+\'</h3><p class="muted">서버가 새 글을 쓰면 메일로 알려 드려요.</p></div>\';' +
    'res.posts.forEach(function(it){var p=it.post||{};var cls={review:"rv",approved:"ap",posted:"ps",rejected:"fl",failed:"fl"}[it.state]||"rv";var lbl={review:"검토 대기",approved:"게시 대기",posted:"게시됨",rejected:"반려",failed:"게시 실패"}[it.state]||it.state;' +
    'h+=\'<div class="card"><span class="b \'+cls+\'">\'+lbl+"</span>"+(it.publishMode==="publish"?\'<span class="b pub" style="background:#e8f5e9;color:#2e7d32">바로 발행</span>\':\'<span class="b">임시저장</span>\')+\'<h3 style="margin-top:6px">\'+esc(p.title)+"</h3>";' +
    'h+=\'<div class="muted">\'+esc((p.seo&&p.seo.mainKeyword)?"키워드 "+p.seo.mainKeyword+" · ":"")+(p.seo&&p.seo.length?p.seo.length+"자 · ":"")+esc((it.updatedAt||"").slice(0,16).replace("T"," "))+"</div>";' +
    'if(p.privacy)h+=\'<div class="warn">⚠ 개인정보(수강생 이름·얼굴 등)가 들어 있을 수 있어요\'+(p.privacyNote?": "+esc(p.privacyNote):"")+" — 대표만 승인 가능</div>";' +
    'if(it.error)h+=\'<div class="warn">마지막 오류: \'+esc(it.error)+" (시도 "+it.attempts+"회)</div>";if(it.url)h+=\'<p><a target="_blank" href="\'+esc(it.url)+\'">게시된 글 열기</a></p>\';if(it.reason)h+=\'<div class="muted">반려 사유: \'+esc(it.reason)+"</div>";' +
    'h+="<details"+(ST==="review"?" open":"")+"><summary>미리보기</summary>"+postH(p)+"</details><details><summary>검증표·출처</summary>"+verH(p)+"</details>";' +
    'if(it.state==="review"||it.state==="failed"){h+=\'<div><button class="ok" onclick="dec(\\\'\'+it.id+\'\\\',\\\'approve\\\',\\\'draft\\\')">임시저장으로 승인</button><button class="pub" onclick="dec(\\\'\'+it.id+\'\\\',\\\'approve\\\',\\\'publish\\\')">바로 발행 승인</button><button class="no" onclick="dec(\\\'\'+it.id+\'\\\',\\\'reject\\\')">반려</button></div>\'}h+="</div>"});' +
    'h+=\'<p class="muted" style="text-align:center"><a href="#" onclick="localStorage.removeItem(K);login();return false">승인 키 다시 입력</a></p>\';document.getElementById("app").innerHTML=h}' +
    'function dec(id,d,mode){var reason="";if(d==="reject"){reason=prompt("반려 사유 (다음 글에 반영돼요)");if(reason===null)return}else if(!confirm(mode==="publish"?"이 글을 네이버 블로그에 바로 발행하도록 승인할까요?":"이 글을 네이버 블로그 임시저장으로 승인할까요?"))return;' +
    'call("decide",{id:id,decision:d,publishMode:mode,reason:reason},function(r){if(!r.ok)alert("실패: "+(r.error||""));load()})}' +
    'load();</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('우리두리 블로그 승인').addMetaTag('viewport', 'width=device-width, initial-scale=1').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function v4BlogPageApi(x) {
  x = x || {};
  try { v2Approve_(x); } catch (e) { return { ok: false, error: String(e.message || e) }; }
  if (x.op === 'list') return v4List_({ state: x.state || 'review', limit: 30 });
  if (x.op === 'decide') { var lock = LockService.getScriptLock(); lock.waitLock(25000); try { return v4Decide_(x); } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; } finally { lock.releaseLock(); } }
  return { ok: false, error: 'op' };
}
