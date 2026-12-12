/* ───────────── 우리두리 자율 학습연구소 · 대표와 나누기 · _server/LEARNING-LAB.md 4절 ─────────────
 * 인사이트 웹페이지(?page=insights) / 아침 요약 인사이트 카드 / 주간 대표 리포트 / 리포트 답장 → 학습 메모
 * 액션(relay 키): insight_state, insight_delete(★승인 키), learning_notes_pull, weekly_list, v3_setup(★승인 키)
 * v2.gs 의 v2Ops_, v2Rows_, v2Approve_, v2NotifySettings_, v2Tg_, v2InsightFeedback_ 와 Code.gs 의 rGet_/rPut_/rList_/rEnqueue_ 사용. */

var V3_STATES = ['새로움', '검토중', '채택', '보류'];
var V3_CONF_RANK = { '높음': 3, '중간': 2, '낮음': 1 };

function v3Handles_(a) { return /^(insight_state|insight_delete|learning_notes_pull|weekly_list|weekly_send|v3_cleanup|v3_setup)$/.test(String(a || '')); }
function v3_(req) {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    switch (String(req.action)) {
      case 'insight_state': return v3InsightState_(req.id, req.state, req.by);
      case 'insight_delete': v2Approve_(req); return v3InsightDelete_(req.id);
      case 'learning_notes_pull': return v3NotesPull_(req);
      case 'weekly_list': return { ok: true, reports: rList_('weekly').map(function (x) { return { id: x.data.id, createdAt: x.data.createdAt, sentAt: (x.data._weekly || {}).sentAt || null }; }) };
      case 'v3_setup': v2Approve_(req); return setupV3_();
      // 시험·수동 발송: to 를 지정하면 그 주소로만(승인 키)
      case 'weekly_send': v2Approve_(req); return sendWeeklyReport({ to: req.to ? String(req.to).slice(0, 200) : '', id: req.id || '', subjectTag: req.tag ? String(req.tag).slice(0, 20) : '' });
      // 시험 정리: weekly / learning_notes 파일 휴지통(승인 키)
      case 'v3_cleanup': { v2Approve_(req); var dir = String(req.dir || ''); if (['weekly', 'learning_notes'].indexOf(dir) < 0) throw new Error('dir 오류');
        var ex = rGet_(dir, rId_({ id: req.id })); if (ex) ex.file.setTrashed(true);
        if (dir === 'weekly') { var tl = []; try { tl = JSON.parse(rProps_()['V3_WEEKLY_THREADS'] || '[]'); } catch (e) { tl = []; } rSetProp_('V3_WEEKLY_THREADS', JSON.stringify(tl.filter(function (x) { return x.r !== req.id; }))); }
        return { ok: true, trashed: !!ex }; }
      default: return { ok: false, error: 'unknown action' };
    }
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
  finally { lock.releaseLock(); }
}

/* ───── 인사이트 상태·삭제 ───── */
function v3InsRow_(id) {
  var ss = v2Ops_(); var r = v2Rows_(ss, '인사이트').filter(function (x) { return String(x['ID']) === String(id); })[0];
  if (!r) throw new Error('인사이트 없음'); return { ss: ss, sh: ss.getSheetByName('인사이트'), r: r };
}
function v3InsightState_(id, state, by) {
  if (V3_STATES.indexOf(String(state)) < 0) throw new Error('state는 ' + V3_STATES.join('/') + ' 중 하나');
  var o = v3InsRow_(id); o.sh.getRange(o.r._row, 9).setValue(String(state));
  if (by) { var cur = String(o.r['대표반응'] || ''); o.sh.getRange(o.r._row, 10, 1, 2).setValues([[(cur ? cur + ' / ' : '') + state + ' — ' + String(by).slice(0, 20), new Date()]]); }
  return { ok: true, id: String(id), state: String(state) };
}
function v3InsightDelete_(id) { var o = v3InsRow_(id); o.sh.deleteRow(o.r._row); return { ok: true, deleted: String(id) }; }
function v3InsView_(r) {
  var ap = String(r['우리두리적용안'] || ''), eff = '', due = '';
  ap = ap.replace(/\n?예상 효과:\s*([^\n]*)/, function (m, x) { eff = x; return ''; }).replace(/\n?마감:\s*([^\n]*)/, function (m, x) { due = x; return ''; }).trim();
  return { id: String(r['ID']), date: r['날짜'] instanceof Date ? Utilities.formatDate(r['날짜'], 'Asia/Seoul', "yyyy-MM-dd'T'HH:mm:ss'+09:00'") : String(r['날짜'] || ''), category: String(r['분류'] || ''), title: String(r['제목'] || ''),
    summary: String(r['요약'] || ''), source: String(r['근거·출처'] || ''), apply: ap, effect: eff, due: due, confidence: String(r['확신도'] || ''), state: String(r['상태'] || ''), reaction: String(r['대표반응'] || '') };
}

/* ───── 인사이트 웹페이지 ───── */
function v3PageBase_() { var u = rProps_()['V2_EXEC_URL']; if (u) return u; try { var s = ScriptApp.getService().getUrl(); return /\/exec$/.test(s) ? s : ''; } catch (e) { return ''; } }
function v3InsightsUrl_(id, vote) { var b = v3PageBase_(); if (!b) return ''; return b + '?page=insights' + (id ? '&id=' + encodeURIComponent(id) : '') + (vote ? '&vote=' + vote : ''); }
function v3InsightsPage_(e) {
  var p = (e && e.parameter) || {};
  var init = JSON.stringify({ id: String(p.id || '').replace(/[^\w.-]/g, '').slice(0, 40), vote: p.vote === 'up' || p.vote === 'down' ? p.vote : '' });
  var html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>우리두리 인사이트</title><style>' +
    'body{font-family:-apple-system,"Malgun Gothic",sans-serif;margin:0;background:#f6f4ef;color:#222}header{background:#1F3864;color:#fff;padding:14px 16px;font-weight:700}header small{font-weight:400;opacity:.8;display:block;font-size:12px}' +
    '.wrap{padding:12px}.card{background:#fff;border-radius:12px;padding:14px;margin-bottom:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.card.hl{outline:2px solid #1F3864}h3{margin:4px 0 6px;font-size:16px;line-height:1.35}' +
    '.muted{color:#777;font-size:12px}.b{display:inline-block;font-size:11px;border-radius:6px;padding:2px 7px;margin-right:4px;background:#eef2f8;color:#1F3864}.c3{background:#e3f1e7;color:#276738}.c2{background:#fff3d6;color:#8a5a00}.c1{background:#eee;color:#666}' +
    '.st{float:right}.sec{margin-top:8px;font-size:14px;line-height:1.5;white-space:pre-wrap}.lbl{font-size:12px;font-weight:700;color:#1F3864;margin-top:10px}.src a{color:#1F3864;word-break:break-all}' +
    'button{border:0;border-radius:8px;padding:9px 11px;font-size:14px;margin:8px 6px 0 0;background:#eee}.ok{background:#1F3864;color:#fff}.on{outline:2px solid #1F3864}' +
    '.flt{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px}.flt button{margin:0;white-space:nowrap;font-size:13px;padding:7px 10px}.flt .sel{background:#1F3864;color:#fff}' +
    'input,select,textarea{width:100%;padding:10px;margin:4px 0 10px;border:1px solid #ccc;border-radius:8px;font-size:15px;box-sizing:border-box}.toast{position:fixed;left:12px;right:12px;bottom:14px;background:#222;color:#fff;padding:12px;border-radius:10px;font-size:14px;display:none}</style></head>' +
    '<body><header>우리두리 인사이트<small>AI가 스스로 찾아 배운 정보 · 반응하시면 다음 연구에 반영돼요</small></header><div class="wrap"><div class="flt" id="flt"></div><div id="app">불러오는 중…</div></div><div class="toast" id="toast"></div><script>' +
    'var INIT=' + init + ';var K="wd_approve_cfg",DATA=[],CAT="전체",ST="열림";' +
    'function cfg(){try{return JSON.parse(localStorage.getItem(K)||"{}")}catch(e){return{}}}' +
    'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}' +
    'function toast(t){var x=document.getElementById("toast");x.textContent=t;x.style.display="block";setTimeout(function(){x.style.display="none"},2600)}' +
    'function login(){document.getElementById("flt").innerHTML="";document.getElementById("app").innerHTML=\'<div class="card"><h3>처음 한 번만 입력</h3><p class="muted">승인함과 같은 승인 키예요. 이 휴대폰에만 저장됩니다.</p><label>승인 키</label><input id="k" type="password"><label>이름</label><input id="n"><label>역할</label><select id="r"><option>대표</option><option>관리자</option></select><button class="ok" onclick="save()">저장</button></div>\'}' +
    'function save(){localStorage.setItem(K,JSON.stringify({k:document.getElementById("k").value.trim(),n:document.getElementById("n").value.trim(),r:document.getElementById("r").value}));start()}' +
    'function call(op,x,cb){var c=cfg();google.script.run.withSuccessHandler(function(r){if(r&&r.error==="approve-key"){localStorage.removeItem(K);alert("승인 키가 맞지 않습니다.");return login()}cb(r)}).withFailureHandler(function(e){alert("오류: "+e.message)}).v3PageApi(Object.assign({op:op,approveKey:c.k,approvedBy:{role:c.r,name:c.n}},x||{}))}' +
    'function start(){var c=cfg();if(!c.k)return login();if(INIT.id&&INIT.vote){var v=INIT.vote;INIT.vote="";call("vote",{id:INIT.id,vote:v},function(r){toast(r.ok?(v==="up"?"👍 좋아요로 기록했어요":"👎 별로로 기록했어요"):"기록 실패: "+(r.error||""));load()})}else load()}' +
    'function load(){call("list",{},function(r){if(!r.ok){document.getElementById("app").innerHTML=\'<div class="card">\'+esc(r.error)+"</div>";return}DATA=r.insights||[];render()})}' +
    'function render(){var cats=["전체"];DATA.forEach(function(d){if(cats.indexOf(d.category)<0)cats.push(d.category)});' +
    'var f=cats.map(function(c){return\'<button class="\'+(c===CAT?"sel":"")+\'" onclick="CAT=\\\'\'+c+\'\\\';render()">\'+esc(c)+"</button>"}).join("")+["열림","채택","보류"].map(function(s){return\'<button class="\'+(s===ST?"sel":"")+\'" onclick="ST=\\\'\'+s+\'\\\';render()">\'+(s==="열림"?"새로움·검토중":s)+"</button>"}).join("");document.getElementById("flt").innerHTML=f;' +
    'var L=DATA.filter(function(d){return(CAT==="전체"||d.category===CAT)&&(ST==="열림"?(d.state==="새로움"||d.state==="검토중"):d.state===ST)});' +
    'if(INIT.id){L.sort(function(a,b){return(b.id===INIT.id)-(a.id===INIT.id)})}' +
    'var h=L.length?"":\'<div class="card"><h3>여기엔 아직 인사이트가 없어요</h3><p class="muted">AI 학습연구소가 매일 새로 찾아서 채워요.</p></div>\';' +
    'L.forEach(function(d){var cr=d.confidence==="높음"?3:d.confidence==="낮음"?1:2;var src=esc(d.source).replace(/(https?:\\/\\/[^\\s<]+)/g,\'<a href="$1" target="_blank" rel="noopener">$1</a>\');' +
    'h+=\'<div class="card\'+(d.id===INIT.id?" hl":"")+\'" id="c_\'+esc(d.id)+\'"><span class="b">\'+esc(d.category)+\'</span><span class="b c\'+cr+\'">확신도 \'+esc(d.confidence||"중간")+\'</span><span class="b st">\'+esc(d.state)+\'</span><h3>\'+esc(d.title)+\'</h3><div class="muted">\'+esc((d.date||"").slice(0,10))+(d.due?" · 마감 "+esc(d.due):"")+"</div>"+' +
    '\'<div class="sec">\'+esc(d.summary)+"</div>"+(d.apply?\'<div class="lbl">우리두리 적용안</div><div class="sec">\'+esc(d.apply)+"</div>":"")+(d.effect?\'<div class="lbl">예상 효과</div><div class="sec">\'+esc(d.effect)+"</div>":"")+' +
    '(d.source?\'<div class="lbl">근거·출처</div><div class="sec src">\'+src+"</div>":"")+(d.reaction?\'<div class="muted" style="margin-top:8px">반응: \'+esc(d.reaction)+"</div>":"")+' +
    '\'<div><button onclick="vote(\\\'\'+d.id+\'\\\',\\\'up\\\')">👍</button><button onclick="vote(\\\'\'+d.id+\'\\\',\\\'down\\\')">👎</button><button onclick="memo(\\\'\'+d.id+\'\\\')">메모</button>\'+' +
    '(d.state!=="채택"?\'<button class="ok" onclick="adopt(\\\'\'+d.id+\'\\\')">채택 → 실행 브리핑</button>\':"")+(d.state!=="보류"?\'<button onclick="hold(\\\'\'+d.id+\'\\\')">보류</button>\':"")+"</div></div>"});' +
    'document.getElementById("app").innerHTML=h+\'<p class="muted" style="text-align:center"><a href="#" onclick="localStorage.removeItem(K);login();return false">승인 키 다시 입력</a></p>\';' +
    'if(INIT.id){var el=document.getElementById("c_"+INIT.id);if(el)el.scrollIntoView({block:"start"})}}' +
    'function vote(id,v){call("vote",{id:id,vote:v},function(r){toast(r.ok?"기록했어요":"실패: "+r.error);load()})}' +
    'function memo(id){var t=prompt("메모 (다음 연구에 반영돼요)");if(!t)return;call("vote",{id:id,comment:t},function(r){toast(r.ok?"메모를 남겼어요":"실패: "+r.error);load()})}' +
    'function hold(id){call("state",{id:id,state:"보류"},function(r){toast(r.ok?"보류했어요":"실패: "+r.error);load()})}' +
    'function adopt(id){if(!confirm("채택하고 AI 비서에게 실행 계획(브리핑)을 요청할까요?"))return;call("adopt",{id:id},function(r){toast(r.ok?"채택했어요. 실행 브리핑이 곧 AI 비서에 도착해요":"실패: "+r.error);load()})}' +
    'start();</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('우리두리 인사이트').addMetaTag('viewport', 'width=device-width, initial-scale=1').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function v3PageApi(x) {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    x = x || {}; var who;
    try { who = v2Approve_(x); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    if (x.op === 'list') {
      var rows = v2Rows_(v2Ops_(), '인사이트').map(v3InsView_).reverse();
      return { ok: true, insights: rows.slice(0, 150) };
    }
    if (x.op === 'vote') {
      var o = v3InsRow_(x.id);
      var st = x.vote ? null : String(o.r['상태'] || '검토중'); // 메모만이면 상태 유지
      var res = v2InsightFeedback_({ id: x.id, vote: x.vote || '', comment: x.comment || '', by: who.who, state: x.vote ? (x.vote === 'up' ? (o.r['상태'] === '채택' ? '채택' : '검토중') : '보류') : (st === '새로움' ? '검토중' : st) });
      if (x.comment) v3NoteAdd_({ kind: 'insight-memo', insightId: String(x.id), title: String(o.r['제목'] || ''), text: String(x.comment).slice(0, 2000), by: who.who });
      return res;
    }
    if (x.op === 'state') return v3InsightState_(x.id, x.state, who.who);
    if (x.op === 'adopt') return v3Adopt_(x.id, who);
    return { ok: false, error: 'op' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
  finally { lock.releaseLock(); }
}
function v3Adopt_(id, who) {
  var o = v3InsRow_(id); var v = v3InsView_(o.r);
  var now = rNow_();
  var req = { id: 'adopt-' + String(id).replace(/[^\w.-]/g, '') + '-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'MMddHHmm'), v: 1, mode: 'secretary',
    command: '인사이트 채택: ' + v.title + ' — 실행 계획 세워줘',
    content: ['[인사이트 ' + v.id + ' · ' + v.category + ' · 확신도 ' + v.confidence + ']', v.summary, v.apply ? '적용안: ' + v.apply : '', v.effect ? '예상 효과: ' + v.effect : '', v.due ? '마감: ' + v.due : '', v.source ? '출처: ' + v.source : ''].filter(Boolean).join('\n').slice(0, 6000),
    docId: null, attachments: [], format: null, from: { role: who.role, name: who.name }, createdAt: now, insightId: v.id };
  var r = rEnqueue_(req, now);
  o.sh.getRange(o.r._row, 9, 1, 3).setValues([['채택', (String(o.r['대표반응'] || '') ? String(o.r['대표반응']) + ' / ' : '') + '채택 — ' + who.who, new Date()]]);
  return { ok: true, id: v.id, state: '채택', requestId: r.id, dispatch: r.dispatch };
}

/* ───── 아침 요약용 인사이트 카드 (v2 sendDailyDigest 가 호출) ───── */
function v3DigestInsights_(opt) {
  opt = opt || {};
  var sent = {}; try { JSON.parse(rProps_()['V3_SENT_INS'] || '[]').forEach(function (i) { sent[i] = 1; }); } catch (e) { /* noop */ }
  var rows = v2Rows_(v2Ops_(), '인사이트').filter(function (r) { return r['상태'] === '새로움' && !sent[String(r['ID'])]; });
  rows.sort(function (a, b) { return (V3_CONF_RANK[b['확신도']] || 2) - (V3_CONF_RANK[a['확신도']] || 2) || (b['날짜'] > a['날짜'] ? 1 : -1); });
  var pick = rows.slice(0, 3).map(v3InsView_);
  if (!pick.length) return { html: '', plain: '', ids: [] };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var btn = function (href, t, bg) { return href ? '<a href="' + href + '" style="display:inline-block;margin:6px 6px 0 0;padding:7px 12px;border-radius:7px;text-decoration:none;font-size:13px;background:' + bg + ';color:' + (bg === '#1F3864' ? '#fff' : '#222') + '">' + t + '</a>' : ''; };
  var html = '<h3 style="margin:18px 0 6px;font-size:15px">AI가 새로 찾은 정보 ' + pick.length + '건</h3>' + pick.map(function (d) {
    return '<div style="border:1px solid #e5e2da;border-radius:10px;padding:10px 12px;margin:8px 0"><div style="font-size:11px;color:#1F3864">' + esc(d.category) + ' · 확신도 ' + esc(d.confidence || '중간') + (d.due ? ' · 마감 ' + esc(d.due) : '') + '</div>' +
      '<div style="font-weight:700;margin:3px 0">' + esc(d.title) + '</div><div style="font-size:13px;color:#444">' + esc(d.summary.slice(0, 160)) + (d.summary.length > 160 ? '…' : '') + '</div>' +
      (d.apply ? '<div style="font-size:13px;margin-top:4px"><b>우리두리 적용:</b> ' + esc(d.apply.slice(0, 120)) + '</div>' : '') +
      btn(v3InsightsUrl_(d.id, 'up'), '👍 좋아요', '#eef2f8') + btn(v3InsightsUrl_(d.id, 'down'), '👎 별로', '#eef2f8') + btn(v3InsightsUrl_(d.id), '자세히', '#1F3864') + '</div>';
  }).join('');
  var plain = '■ AI가 새로 찾은 정보 ' + pick.length + '건\n' + pick.map(function (d) { return ' · [' + d.category + '] ' + d.title + ' — ' + d.summary.slice(0, 80) + '\n   자세히: ' + v3InsightsUrl_(d.id); }).join('\n');
  return { html: html, plain: plain, ids: pick.map(function (d) { return d.id; }) };
}
function v3MarkInsSent_(ids) {
  if (!ids || !ids.length) return; var l = []; try { l = JSON.parse(rProps_()['V3_SENT_INS'] || '[]'); } catch (e) { l = []; }
  rSetProp_('V3_SENT_INS', JSON.stringify(l.concat(ids).slice(-300)));
}

/* ───── 주간 대표 리포트 ───── */
// relay_push 로 들어온 type "weekly_report" 는 inbox 대신 _relay/weekly/ 에 보관(Code.gs relay_push 훅)
function v3StoreWeekly_(t, now) { var id = rId_(t); t._weekly = { receivedAt: now }; rPut_('weekly', id, t); return id; }
function v3Arr_(v) { return Array.isArray(v) ? v : v ? [v] : []; }
function v3Item_(x, esc) {
  if (typeof x === 'string') return esc(x);
  x = x || {}; var t = x.title || x.name || x.question || x.text || '';
  var parts = [x.summary || x.desc || x.why || '', x.effect ? '예상 효과: ' + x.effect : '', x.firstStep || x.first_step ? '첫 걸음: ' + (x.firstStep || x.first_step) : '', x.reason ? '이유: ' + x.reason : ''].filter(Boolean);
  var src = x.source || x.sources || x.url || '';
  return '<b>' + esc(t) + '</b>' + (parts.length ? '<br><span style="color:#444">' + esc(parts.join(' · ')) + '</span>' : '') + (src ? '<br><span style="font-size:12px;color:#888">출처: ' + esc(Array.isArray(src) ? src.join(', ') : src) + '</span>' : '');
}
function sendWeeklyReport(opt) {
  opt = opt || {};
  var list = rList_('weekly').filter(function (x) { return opt.id ? x.data.id === opt.id : !(x.data._weekly || {}).sentAt; });
  list.sort(function (a, b) { return String(b.data.createdAt || (b.data._weekly || {}).receivedAt) > String(a.data.createdAt || (a.data._weekly || {}).receivedAt) ? 1 : -1; });
  if (!list.length) return { ok: true, sent: false, reason: 'no-report' };
  var it = list[0], d = it.data, rp = d.report || d.content || d;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var tz = 'Asia/Seoul', day = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var secs = [
    ['① 이번 주 배운 것 TOP 5', v3Arr_(rp.learned || rp.top5 || rp.learnings).slice(0, 5)],
    ['② 우리두리 현황 한 장', v3Arr_(rp.status || rp.profile || rp.snapshot)],
    ['③ 발전 제안 3개', v3Arr_(rp.proposals || rp.suggestions || rp.ideas).slice(0, 3)],
    ['④ 다음 주 조사 계획', v3Arr_(rp.nextPlan || rp.next || rp.plan).slice(0, 6)],
    ['⑤ 대표님께 묻는 질문', v3Arr_(rp.questions).slice(0, 3)]
  ];
  var body = secs.map(function (s) {
    if (!s[1].length) return '';
    var inner = s[1].length === 1 && typeof s[1][0] === 'string' && s[1][0].length > 120 ? '<p style="white-space:pre-wrap;margin:4px 0">' + esc(s[1][0]) + '</p>' : '<ol style="margin:4px 0;padding-left:20px">' + s[1].map(function (x) { return '<li style="margin:5px 0">' + v3Item_(x, esc) + '</li>'; }).join('') + '</ol>';
    return '<h3 style="margin:18px 0 4px;font-size:15px;color:#1F3864">' + s[0] + '</h3>' + inner;
  }).join('');
  if (!body) return { sent: false, reason: 'empty-report' };
  var title = rp.title || '우리두리 주간 대표 리포트';
  var link = v3InsightsUrl_();
  var html = '<div style="font-family:Malgun Gothic,sans-serif;max-width:600px;line-height:1.5"><h2 style="color:#1F3864;margin-bottom:2px">' + esc(title) + '</h2><div style="color:#888;font-size:12px">' + day + ' · AI 학습연구소가 이번 주 스스로 조사·학습한 내용</div>' + body +
    (v3Arr_(rp.questions).length ? '<p style="background:#fff8e6;border-radius:8px;padding:10px;font-size:13px">⑤번 질문에는 <b>이 메일에 바로 답장</b>해 주세요. 답장 내용은 다음 주 연구 방향에 반영됩니다.</p>' : '') +
    (link ? '<p><a href="' + link + '" style="background:#1F3864;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">인사이트 모아보기 · 반응하기</a></p>' : '') +
    '<p style="color:#888;font-size:12px">세무·법률 내용은 참고용이며 실제 적용 전 세무사·전문가 확인이 필요합니다. 우리두리 AI 비서 자동 발송.</p></div>';
  var plain = secs.map(function (s) { return s[1].length ? s[0] + '\n' + s[1].map(function (x) { return ' · ' + (typeof x === 'string' ? x : (x.title || x.question || x.text || JSON.stringify(x))); }).join('\n') : ''; }).filter(Boolean).join('\n\n') + (link ? '\n\n인사이트: ' + link : '');
  var to = (typeof opt.to === 'string' && opt.to) || v2NotifySettings_().digestTo;
  var subj = '[우리두리 AI] 주간 대표 리포트 ' + day + (opt.subjectTag ? ' ' + opt.subjectTag : '');
  GmailApp.sendEmail(to, subj, plain, { htmlBody: html, name: '우리두리 AI 비서' });
  Utilities.sleep(2500);
  var th = GmailApp.search('in:sent subject:"' + subj.replace(/"/g, '') + '" newer_than:1d', 0, 1)[0];
  var w = d._weekly || {}; w.sentAt = rNow_(); w.to = to; w.threadId = th ? th.getId() : ''; w.msgCount = th ? th.getMessageCount() : 1; d._weekly = w; rPut_('weekly', d.id, d, it);
  if (th) { var tl = []; try { tl = JSON.parse(rProps_()['V3_WEEKLY_THREADS'] || '[]'); } catch (e) { tl = []; } tl.push({ t: th.getId(), r: d.id, n: th.getMessageCount(), at: w.sentAt }); rSetProp_('V3_WEEKLY_THREADS', JSON.stringify(tl.slice(-12))); }
  v2Tg_(subj + '\n\n' + plain);
  return { ok: true, sent: true, id: d.id, threadId: w.threadId };
}

/* ───── 리포트 답장 → 학습 메모 ───── */
function v3NoteAdd_(n) {
  var id = 'note-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyMMddHHmmss') + '-' + Math.floor(Math.random() * 900 + 100);
  n.id = id; n.createdAt = rNow_(); n.state = 'new'; rPut_('learning_notes', id, n); return id;
}
function v3StripQuote_(s) {
  var lines = String(s || '').replace(/\r/g, '').split('\n'), out = [];
  for (var i = 0; i < lines.length; i++) { var l = lines[i]; if (/^\s*>/.test(l) || /^(On .+wrote:|20\d\d.*(작성|wrote)|-----Original Message|----- 원본 메시지|보낸 사람:|From:)/.test(l.trim())) break; out.push(l); }
  return out.join('\n').trim().slice(0, 3000);
}
function v3WeeklyReplyScan() {
  var tl = []; try { tl = JSON.parse(rProps_()['V3_WEEKLY_THREADS'] || '[]'); } catch (e) { return { scanned: 0 }; }
  var me = 'yunt59894@gmail.com', added = 0, changed = false;
  try { me = Session.getEffectiveUser().getEmail() || me; } catch (e) { /* 권한 없으면 기본값 */ }
  tl.forEach(function (x) {
    try {
      var th = GmailApp.getThreadById(x.t); if (!th) return; var msgs = th.getMessages(); if (msgs.length <= x.n) return;
      msgs.slice(x.n).forEach(function (m) {
        var from = m.getFrom(); var txt = v3StripQuote_(m.getPlainBody()); if (!txt) return;
        var who = /happydrawing2|naver\.com/i.test(from) ? '대표' : (from.indexOf(me) >= 0 ? '관리자' : '기타');
        v3NoteAdd_({ kind: 'weekly-reply', reportId: x.r, from: who, text: txt, at: m.getDate().toISOString() }); added++;
      });
      x.n = msgs.length; changed = true;
    } catch (e) { Logger.log('답장 검사 실패 ' + x.t + ': ' + e); }
  });
  if (changed) rSetProp_('V3_WEEKLY_THREADS', JSON.stringify(tl));
  return { scanned: tl.length, added: added };
}
function v3NotesPull_(req) {
  var scan = null; if (req.scan !== false) { try { scan = v3WeeklyReplyScan(); } catch (e) { scan = { error: String(e).slice(0, 200) }; } } // 가져갈 때 답장도 바로 확인
  var all = rList_('learning_notes'); var st = req.state || 'new';
  var out = all.filter(function (x) { return st === 'all' || x.data.state === st; }).map(function (x) { return x; });
  out.sort(function (a, b) { return String(a.data.createdAt) > String(b.data.createdAt) ? 1 : -1; });
  out = out.slice(0, Math.min(100, Number(req.limit) || 50));
  if (req.ack !== false) out.forEach(function (x) { x.data.state = 'pulled'; x.data.pulledAt = rNow_(); rPut_('learning_notes', x.data.id, x.data, x); });
  return { ok: true, scan: scan, notes: out.map(function (x) { var d = x.data; return { id: d.id, kind: d.kind, text: d.text, from: d.from || d.by || '', insightId: d.insightId || null, title: d.title || '', reportId: d.reportId || null, createdAt: d.createdAt }; }) };
}

/* ───── 설치 ───── */
function setupV3_() {
  v2Trigger_('sendWeeklyReport', function (b) { return b.timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).nearMinute(5).inTimezone('Asia/Seoul'); });
  v2Trigger_('v3WeeklyReplyScan', function (b) { return b.timeBased().everyHours(1); });
  return { ok: true, triggers: ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }) };
}
function setupV3() { Logger.log(JSON.stringify(setupV3_())); }
