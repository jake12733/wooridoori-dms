/* ───────────── 우리두리 자동화 v2 · _server/AUTOMATION-V2.md ─────────────
 * 중앙 DB·백업 / 승인함·알림·아침 요약 / 자동승인 규칙 / 신청서·운영DB / 문자 어댑터 / 건강 점검
 * Code.gs 의 relay·sec 헬퍼(rProps_, rSetProp_, rGet_, rPut_, rList_, rMeta_, rId_, rNow_, rEnqueue_, secExec_, secRows_, secSheet_, SEC_RUN ...)를 사용. */

var V2_OPS = '우리두리 운영DB';
var V2_TABS = {
  '회원': ['회원ID', '이름', '연락처', '보호자', '나이/학년', '첫등록일', '최근참여', '참여횟수', '동의일', '메모', '상태'],
  '프로그램': ['프로그램ID', '이름', '분류', '시작일', '종료일', '회차', '정원', '참가비', '강사ID', '장소', '보조금사업ID', '상태', '담당'],
  '신청': ['신청ID', '회원ID', '프로그램ID', '신청일', '경로', '결제상태', '상태'],
  '출석': ['프로그램ID', '회차', '날짜', '회원ID', '출석'],
  '만족도': ['프로그램ID', '회원ID', '점수', '의견', '날짜'],
  '강사': ['강사ID', '이름', '연락처', '분야', '계약시작', '계약종료', '회당강사료', '원천세율', '메모'],
  '보조금사업': ['사업ID', '사업명', '기관', '교부액', '자부담', '사업기간시작', '사업기간종료', '정산마감', '집행액', '증빙누락', '상태'],
  '자동승인규칙': ['규칙ID', '사용', 'action', '조건', '설명', '수정자', '수정시각'],
  '인사이트': ['ID', '날짜', '분류', '제목', '요약', '근거·출처', '우리두리적용안', '확신도', '상태', '대표반응', '반응시각']
};
var V2_RULES = [
  ['R1', false, 'ledger.commit', '{"maxAmount":50000,"recurringOnly":true}', '5만원 이하 매달 반복되는 결제는 장부 확정 자동'],
  ['R2', false, 'consult.reply', '{"faqOnly":true,"maxRecipients":1}', 'FAQ에 있는 문의 답장은 자동 발송'],
  ['R3', false, 'calendar.create', '{"internalOnly":true}', '내부 일정 등록은 자동'],
  ['R4', false, 'ledger.commit', '{"maxAmount":30000,"accountIn":["재료비","운영비"]}', '3만원 이하 재료비·운영비 장부 확정 자동']
];
var V2_GATE = { 'crm.upsert': 'auto', 'program.create': 'auto', 'attendance.mark': 'auto', 'msg.send': 'approve' };
var V2_DB_BACKUP_KEEP = 30, V2_FILE_MAX = 30 * 1024 * 1024;

function v2Approve_(req, ceoOnly) {
  var ak = rProps_()['APPROVE_KEY'];
  if (!ak || String(req.approveKey || '') !== ak) throw new Error('approve-key');
  var a = req.approvedBy || {}; var role = String(a.role || '');
  if (role !== '대표' && role !== '관리자') throw new Error('대표·관리자만 할 수 있습니다.');
  if (ceoOnly && role !== '대표') throw new Error('대표만 할 수 있습니다.');
  return { role: role, name: String(a.name || '').slice(0, 20), who: role + (a.name ? '(' + String(a.name).slice(0, 20) + ')' : '') };
}

function v2_(req) {
  var a = String(req.action || '');
  var lockNeeded = /^(db_push|db_restore|brief_decide|rules_set|crm_upsert|insight_)/.test(a);
  var lock = lockNeeded ? LockService.getScriptLock() : null;
  if (lock) lock.waitLock(25000);
  try {
    switch (a) {
      case 'db_pull': return v2DbPull_(req);
      case 'db_push': return v2DbPush_(req);
      case 'db_backups': return v2DbBackups_();
      case 'db_restore': return v2DbRestore_(req);
      case 'file_put': return v2FilePut_(req);
      case 'file_get': return v2FileGet_(req);
      case 'file_list': return v2FileList_();
      case 'briefs_list': return v2BriefsList_(req);
      case 'brief_decide': return v2BriefDecide_(req);
      case 'relay_notify': v2Notify_(req.level, req.title, req.body); return { ok: true };
      case 'notify_settings_get': v2Approve_(req); return { ok: true, settings: v2NotifySettings_() };
      case 'notify_settings_set': v2Approve_(req); return { ok: true, settings: v2NotifySet_(req.settings || {}) };
      case 'rules_get': return { ok: true, rules: v2Rules_() };
      case 'rules_set': return v2RulesSet_(req);
      case 'rules_stats': return v2RulesStats_();
      case 'forms_info': return v2FormsInfo_();
      case 'acct_upload': return v2AcctUpload_(req);
      case 'crm_get': return v2CrmGet_(req);
      case 'crm_upsert': return v2CrmUpsert_(req.tab, req.rows);
      case 'insight_push': return v2InsightPush_(req.items);
      case 'insight_list': return v2InsightList_(req);
      case 'insight_feedback': return v2InsightFeedback_(req);
      case 'v2_setup': v2Approve_(req, false); return setupV2_();
      default: return { ok: false, error: 'unknown action' };
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  } finally { if (lock) lock.releaseLock(); }
}
function v2Handles_(a) { return /^(db_|file_(put|get|list)$|briefs_list$|brief_decide$|relay_notify$|notify_settings_|rules_|forms_info$|acct_upload$|crm_|insight_|v2_setup$)/.test(String(a || '')); }

/* ───── 1-1. 중앙 DB ───── */
function v2DbDir_(sub) {
  var root = relayFolderCached_('v2_db', function () { return acctSub_(folder_(), '_db'); });
  if (!sub) return root;
  return relayFolderCached_('v2_db_' + sub, function () { return acctSub_(root, sub); });
}
function v2DbFile_() { var it = v2DbDir_().getFilesByName('wd_db.json'); return it.hasNext() ? it.next() : null; }
function v2DbPull_(req) {
  var p = rProps_(); var ver = Number(p['V2_DB_VER'] || 0);
  var f = v2DbFile_(); if (!f) return { ok: true, version: 0, data: null };
  var meta = { ok: true, version: ver, updatedAt: p['V2_DB_AT'] || null, by: p['V2_DB_BY'] || '' };
  if (req.have != null && Number(req.have) === ver) { meta.data = null; meta.unchanged = true; return meta; }
  meta.data = rRead_(f); return meta;
}
function v2DbPush_(req) {
  if (!req.data || typeof req.data !== 'object') throw new Error('data가 필요합니다.');
  var p = rProps_(); var ver = Number(p['V2_DB_VER'] || 0);
  if (Number(req.baseVersion || 0) !== ver) { var f0 = v2DbFile_(); return { ok: false, error: 'conflict', version: ver, data: f0 ? rRead_(f0) : null }; }
  var s = JSON.stringify(req.data); if (s.length > 45 * 1024 * 1024) throw new Error('DB가 너무 큽니다(45MB 초과).');
  var f = v2DbFile_(); if (f) f.setContent(s); else v2DbDir_().createFile('wd_db.json', s, 'application/json');
  var now = rNow_(); ver += 1;
  rSetProp_('V2_DB_VER', String(ver)); rSetProp_('V2_DB_AT', now); rSetProp_('V2_DB_BY', String(req.by || '').slice(0, 40));
  return { ok: true, version: ver, updatedAt: now };
}
function v2DbBackups_() {
  var out = []; var it = v2DbDir_('backup').getFiles();
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) out.push({ name: f.getName(), size: f.getSize(), at: f.getDateCreated().toISOString() }); }
  out.sort(function (a, b) { return b.name.localeCompare(a.name); });
  return { ok: true, backups: out };
}
function v2DbRestore_(req) {
  var who = v2Approve_(req, true);
  var name = String(req.name || ''); if (!/^[\w.-]+\.json$/.test(name)) throw new Error('name 오류');
  var it = v2DbDir_('backup').getFilesByName(name); if (!it.hasNext()) throw new Error('백업을 찾을 수 없습니다.');
  var src = it.next(); var cur = v2DbFile_();
  if (cur) v2DbDir_('backup').createFile('pre-restore_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmmss') + '.json', cur.getBlob().getDataAsString('UTF-8'), 'application/json');
  var s = src.getBlob().getDataAsString('UTF-8');
  if (cur) cur.setContent(s); else v2DbDir_().createFile('wd_db.json', s, 'application/json');
  var ver = Number(rProps_()['V2_DB_VER'] || 0) + 1, now = rNow_();
  rSetProp_('V2_DB_VER', String(ver)); rSetProp_('V2_DB_AT', now); rSetProp_('V2_DB_BY', 'restore:' + who.who);
  return { ok: true, version: ver, restored: name };
}
function v2DbBackup() {
  var f = v2DbFile_(); if (!f) return;
  var dir = v2DbDir_('backup'); var name = 'wd_db_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd') + '.json';
  var it = dir.getFilesByName(name); var s = f.getBlob().getDataAsString('UTF-8');
  if (it.hasNext()) it.next().setContent(s); else dir.createFile(name, s, 'application/json');
  var all = []; var it2 = dir.getFiles(); while (it2.hasNext()) { var x = it2.next(); if (/^wd_db_\d{8}\.json$/.test(x.getName())) all.push(x); }
  all.sort(function (a, b) { return b.getName().localeCompare(a.getName()); });
  all.slice(V2_DB_BACKUP_KEEP).forEach(function (x) { x.setTrashed(true); });
  rSetProp_('V2_LAST_BACKUP', rNow_());
}
function v2FileId_(id) { id = String(id || ''); if (!/^[\w.-]{1,120}$/.test(id)) throw new Error('id 오류'); return id; }
function v2FilePut_(req) {
  var id = v2FileId_(req.id); var bytes = Utilities.base64Decode(String(req.base64 || ''));
  if (bytes.length > V2_FILE_MAX) throw new Error('파일이 너무 큽니다(30MB).');
  var blob = Utilities.newBlob(bytes, String(req.mime || 'application/octet-stream'), id);
  var dir = v2DbDir_('files'); var it = dir.getFilesByName(id); while (it.hasNext()) it.next().setTrashed(true);
  var f = dir.createFile(blob); f.setDescription(JSON.stringify({ name: String(req.name || id).slice(0, 200), mime: String(req.mime || '') }));
  return { ok: true, id: id, size: bytes.length };
}
function v2FileGet_(req) {
  var id = v2FileId_(req.id); var it = v2DbDir_('files').getFilesByName(id); if (!it.hasNext()) return { ok: false, error: 'not found' };
  var f = it.next(); var d = {}; try { d = JSON.parse(f.getDescription() || '{}'); } catch (e) { /* noop */ }
  return { ok: true, id: id, name: d.name || id, mime: d.mime || f.getMimeType(), base64: Utilities.base64Encode(f.getBlob().getBytes()) };
}
function v2FileList_() {
  var out = []; var it = v2DbDir_('files').getFiles();
  while (it.hasNext()) { var f = it.next(); if (f.isTrashed()) continue; var d = {}; try { d = JSON.parse(f.getDescription() || '{}'); } catch (e) { /* noop */ } out.push({ id: f.getName(), name: d.name || f.getName(), size: f.getSize(), at: f.getLastUpdated().toISOString() }); }
  return { ok: true, files: out };
}

/* ───── 1-2. 브리핑 보관·승인함·알림 ───── */
function v2BriefStore_(t, now) {
  try {
    if (!t || t.type !== 'brief') return;
    var b = t.brief || (t.content && t.content.brief) || null; if (!b) return;
    var id = rId_(t); var ex = rGet_('briefs', id);
    var rec = (ex && ex.data) || { id: id, state: 'open', steps: {}, createdAt: now };
    rec.brief = b; rec.requestId = t.requestId || rec.requestId || ''; rec.updatedAt = now;
    (b.plan || []).forEach(function (s) { var n = String(s.n); if (!rec.steps[n]) rec.steps[n] = { status: s.status === 'done' ? 'done' : 'pending', gate: s.gate, action: s.action }; });
    rec.state = v2BriefState_(rec);
    rPut_('briefs', id, rec, ex);
    var waiting = (b.plan || []).filter(function (s) { return s.gate === 'approve' && rec.steps[String(s.n)].status === 'pending'; }).length;
    if (waiting && !(ex && ex.data)) {
      var q = []; try { q = JSON.parse(rProps_()['V2_ALERTQ'] || '[]'); } catch (e) { q = []; }
      q.push({ id: id, title: String(b.title || id).slice(0, 80), n: waiting, at: now }); rSetProp_('V2_ALERTQ', JSON.stringify(q.slice(-30)));
    }
  } catch (e) { /* 보관 실패가 push를 막지 않게 */ }
}
function v2BriefState_(rec) {
  var open = Object.keys(rec.steps).some(function (n) { var s = rec.steps[n]; return s.status === 'pending' && (s.gate === 'approve' || s.gate === 'human'); });
  return open ? 'open' : 'closed';
}
function v2BriefSync_(briefId, results) {
  try {
    var ex = rGet_('briefs', briefId); if (!ex || !ex.data) return;
    (results || []).forEach(function (r) { if (r.status === 'done' || r.status === 'failed') { var s = ex.data.steps[String(r.n)] || {}; s.status = r.status; s.by = r.by; s.at = r.at; if (r.error) s.error = r.error; ex.data.steps[String(r.n)] = s; } });
    ex.data.state = v2BriefState_(ex.data); ex.data.updatedAt = rNow_(); rPut_('briefs', briefId, ex.data, ex);
  } catch (e) { /* noop */ }
}
function v2BriefsList_(req) {
  var st = String(req.state || 'open'); var lim = Math.min(50, Number(req.limit) || 20);
  var items = rList_('briefs').map(function (x) { return x.data; }).filter(function (d) { return st === 'all' || d.state === st; })
    .sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); }).slice(0, lim);
  return { ok: true, briefs: items };
}
function v2BriefDecide_(req) {
  var who = v2Approve_(req);
  var id = rId_({ id: req.briefId }); var ex = rGet_('briefs', id); if (!ex || !ex.data) throw new Error('브리핑을 찾을 수 없습니다.');
  var n = String(req.n); var plan = (ex.data.brief.plan || []).filter(function (s) { return String(s.n) === n; })[0];
  if (!plan) throw new Error('단계를 찾을 수 없습니다.');
  var now = rNow_(), dec = String(req.decision || '');
  if (dec === 'approve') {
    if (plan.gate !== 'approve' && plan.gate !== 'auto') throw new Error('승인으로 실행할 수 없는 단계입니다.');
    var res = secExec_({ briefId: id, steps: [{ n: plan.n, action: plan.action, params: plan.params || {} }], approveKey: req.approveKey, approvedBy: req.approvedBy }, 'approve', now);
    return res;
  }
  var s = ex.data.steps[n] || {}; s.status = dec === 'reject' ? 'rejected' : dec === 'done' ? 'done' : s.status; s.by = who.who; s.at = now; if (req.reason) s.reason = String(req.reason).slice(0, 500);
  ex.data.steps[n] = s; ex.data.state = v2BriefState_(ex.data); ex.data.updatedAt = now; rPut_('briefs', id, ex.data, ex);
  var ob = { id: id + '.s' + n, briefId: id, step: Number(n), decision: dec === 'reject' ? 'rejected' : 'done', reason: String(req.reason || ''), decidedBy: who.role, decidedAt: now, via: req.via || 'api' };
  rMeta_(ob).state = 'new'; ob._relay.updatedAt = now; rPut_('outbox', ob.id, ob);
  secLog_(id, n, plan.action, plan.gate, who.who, s.status, s.reason || '');
  return { ok: true, briefId: id, n: n, status: s.status };
}

function v2NotifySettings_() {
  var p = rProps_();
  return { digestTo: p['DIGEST_TO'] || 'yunt59894@gmail.com,happydrawing2@naver.com', notifyTo: p['NOTIFY_TO'] || 'yunt59894@gmail.com',
    digestHour: Number(p['DIGEST_HOUR'] || 8), instant: p['NOTIFY_INSTANT'] !== 'off', telegram: !!(p['TG_TOKEN'] && p['TG_CHAT']) };
}
function v2NotifySet_(s) {
  var mails = function (v) { var l = String(v || '').split(/[,;\s]+/).filter(Boolean); l.forEach(function (a) { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) throw new Error('메일 주소 오류: ' + a); }); if (l.length > 10) throw new Error('최대 10명'); return l.join(','); };
  if (s.digestTo != null) rSetProp_('DIGEST_TO', mails(s.digestTo));
  if (s.notifyTo != null) rSetProp_('NOTIFY_TO', mails(s.notifyTo));
  if (s.instant != null) rSetProp_('NOTIFY_INSTANT', s.instant ? 'on' : 'off');
  if (s.digestHour != null) { var h = Math.max(5, Math.min(11, Number(s.digestHour) || 8)); rSetProp_('DIGEST_HOUR', String(h)); v2Trigger_('sendDailyDigest', function (b) { return b.timeBased().everyDays(1).atHour(h).nearMinute(0).inTimezone('Asia/Seoul'); }); }
  if (s.execUrl) { if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(String(s.execUrl))) throw new Error('execUrl 형식 오류'); rSetProp_('V2_EXEC_URL', String(s.execUrl)); }
  if (s.tgToken) rSetProp_('TG_TOKEN', String(s.tgToken)); if (s.tgChat) rSetProp_('TG_CHAT', String(s.tgChat));
  return v2NotifySettings_();
}
function v2Tg_(text) {
  var p = rProps_(); if (!p['TG_TOKEN'] || !p['TG_CHAT']) return;
  try { UrlFetchApp.fetch('https://api.telegram.org/bot' + p['TG_TOKEN'] + '/sendMessage', { method: 'post', payload: { chat_id: p['TG_CHAT'], text: String(text).slice(0, 3900), disable_web_page_preview: 'true' }, muteHttpExceptions: true }); } catch (e) { /* noop */ }
}
function v2PageUrl_() { var u = rProps_()['V2_EXEC_URL']; if (u) return u + '?page=approve'; try { var s = ScriptApp.getService().getUrl(); return /\/exec$/.test(s) ? s + '?page=approve' : ''; } catch (e) { return ''; } }
function v2Notify_(level, title, body) {
  var to = v2NotifySettings_().notifyTo; var lv = String(level || 'info');
  var subj = '[우리두리 AI' + (lv === 'error' ? ' · 오류' : lv === 'warn' ? ' · 주의' : '') + '] ' + String(title || '알림').slice(0, 120);
  GmailApp.sendEmail(to, subj, String(body || '').slice(0, 20000), { name: '우리두리 AI 비서' });
  v2Tg_(subj + '\n' + String(body || '').slice(0, 1500));
}
function v2FlushAlerts() {
  if (rProps_()['NOTIFY_INSTANT'] === 'off') return;
  var q = []; try { q = JSON.parse(rProps_()['V2_ALERTQ'] || '[]'); } catch (e) { q = []; }
  if (!q.length) return;
  rSetProp_('V2_ALERTQ', '[]');
  var n = q.reduce(function (s, x) { return s + (x.n || 0); }, 0);
  var body = '승인이 필요한 단계가 ' + n + '개 있습니다.\n\n' + q.map(function (x) { return '· ' + x.title + ' (' + x.n + '단계)'; }).join('\n') + '\n\n휴대폰 승인함: ' + v2PageUrl_() + '\n(DMS「AI 비서」에서도 승인할 수 있습니다)';
  v2Notify_('info', '승인 요청 ' + n + '건', body);
}

/* 아침 요약 */
function sendDailyDigest(opt) {
  opt = opt || {};
  var tz = 'Asia/Seoul', today = new Date(), d7 = new Date(today.getTime() + 7 * 86400000), yest = new Date(today.getTime() - 86400000);
  var ymd = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var sec = [];
  // 승인 대기
  var briefs = rList_('briefs').map(function (x) { return x.data; }).filter(function (d) { return d.state === 'open'; });
  var appr = []; briefs.forEach(function (b) { (b.brief.plan || []).forEach(function (s) { var st = b.steps[String(s.n)] || {}; if (st.status === 'pending' && (s.gate === 'approve' || s.gate === 'human')) appr.push((s.gate === 'human' ? '[사람] ' : '[승인] ') + b.brief.title + ' · ' + s.title); }); });
  if (appr.length) sec.push(['승인·처리 대기 ' + appr.length + '건', appr.slice(0, 12)]);
  // 상담
  try { var cs = secRows_('상담기록').rows.filter(function (r) { return ['접수', '답변초안', '후속필요'].indexOf(String(r[7])) >= 0; });
    if (cs.length) sec.push(['미답변·후속 상담 ' + cs.length + '건', cs.slice(0, 8).map(function (r) { return String(r[4]) + ' · ' + secRedact_(String(r[5]).slice(0, 60)) + (r[8] ? ' (다음 조치 ' + ymd(new Date(r[8])) + ')' : ''); })]); } catch (e) { /* noop */ }
  // 마감
  var dl = [];
  try {
    var ops = v2Ops_();
    v2Rows_(ops, '보조금사업').forEach(function (r) { [['정산마감', r['정산마감']], ['사업종료', r['사업기간종료']]].forEach(function (x) { if (x[1] instanceof Date && x[1] >= today && x[1] <= d7) dl.push(ymd(x[1]) + ' ' + r['사업명'] + ' ' + x[0]); }); });
    v2Rows_(ops, '강사').forEach(function (r) { if (r['계약종료'] instanceof Date && r['계약종료'] >= today && r['계약종료'] <= d7) dl.push(ymd(r['계약종료']) + ' 강사 ' + r['이름'] + ' 계약 종료'); });
    v2Rows_(ops, '프로그램').forEach(function (r) { if (r['시작일'] instanceof Date && r['시작일'] >= today && r['시작일'] <= d7) dl.push(ymd(r['시작일']) + ' ' + r['이름'] + ' 시작'); });
  } catch (e) { /* noop */ }
  if (dl.length) sec.push(['7일 안 마감·일정 ' + dl.length + '건', dl.sort().slice(0, 12)]);
  // 어제 처리
  try { var lg = secRows_('실행기록').rows.filter(function (r) { return r[0] instanceof Date && ymd(r[0]) === ymd(yest); });
    if (lg.length) { var ok = lg.filter(function (r) { return r[6] === 'done'; }).length; sec.push(['어제 AI 처리 ' + lg.length + '건', ['완료 ' + ok + ' · 실패·거부 ' + (lg.length - ok)]]); } } catch (e) { /* noop */ }
  // 장부
  try { var mon = Utilities.formatDate(today, tz, 'yyyy-MM'); var inc = 0, exp = 0, pend = 0;
    secRows_('거래내역').rows.forEach(function (r) { if (!(r[0] instanceof Date) || Utilities.formatDate(r[0], tz, 'yyyy-MM') !== mon) return; if (r[9] === '검토대기') pend++; if (r[9] !== '확정') return; if (r[1] === '수입') inc += Number(r[6]) || 0; else exp += Number(r[6]) || 0; });
    if (inc || exp || pend) sec.push(['이번 달 장부', ['수입 ' + inc.toLocaleString() + '원 · 지출 ' + exp.toLocaleString() + '원' + (pend ? ' · 검토대기 ' + pend + '건' : '')]]); } catch (e) { /* noop */ }
  // 인사이트
  // 블로그
  try { var bl = v4DigestLines_(); if (bl.length) sec.push(['네이버 블로그', bl]); } catch (e) { /* noop */ }
  var insD = { html: '', plain: '', ids: [] }; try { insD = v3DigestInsights_(); } catch (e) { /* noop */ }
  if (!sec.length && !insD.ids.length && !opt.force) return { sent: false, reason: 'empty' };
  var url = v2PageUrl_();
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var html = '<div style="font-family:Malgun Gothic,sans-serif;max-width:560px"><h2 style="color:#1F3864">우리두리 오늘의 요약 · ' + ymd(today) + '</h2>' +
    (sec.length ? sec.map(function (s) { return '<h3 style="margin:16px 0 6px;font-size:15px">' + esc(s[0]) + '</h3><ul style="margin:0;padding-left:18px">' + s[1].map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'; }).join('') : (insD.html ? '' : '<p>오늘은 알릴 내용이 없습니다.</p>')) + insD.html +
    (url ? '<p style="margin-top:20px"><a href="' + url + '" style="background:#1F3864;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">휴대폰 승인함 열기</a></p>' : '') +
    '<p style="color:#888;font-size:12px">우리두리 AI 비서가 보낸 자동 요약입니다. 받는 사람·시각은 DMS「AI 비서」설정에서 바꿀 수 있습니다.</p></div>';
  var plain = sec.map(function (s) { return '■ ' + s[0] + '\n' + s[1].map(function (x) { return ' · ' + x; }).join('\n'); }).join('\n\n') + (insD.plain ? '\n\n' + insD.plain : '') + (url ? '\n\n승인함: ' + url : '');
  var to = opt.to || v2NotifySettings_().digestTo;
  GmailApp.sendEmail(to, '[우리두리 AI] 오늘의 요약 ' + ymd(today), plain, { htmlBody: html, name: '우리두리 AI 비서' });
  v2Tg_('우리두리 오늘의 요약 ' + ymd(today) + '\n\n' + plain);
  if (!opt.noMark) { try { v3MarkInsSent_(insD.ids); } catch (e) { /* noop */ } }
  return { sent: true, sections: sec.length, insights: insD.ids.length };
}

/* 승인함 웹페이지 */
function v2ApprovePage_() {
  var html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>우리두리 승인함</title><style>' +
    'body{font-family:-apple-system,"Malgun Gothic",sans-serif;margin:0;background:#f6f4ef;color:#222}header{background:#1F3864;color:#fff;padding:14px 16px;font-weight:700}' +
    '.wrap{padding:12px}.card{background:#fff;border-radius:12px;padding:14px;margin-bottom:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}h3{margin:0 0 6px;font-size:16px}' +
    '.muted{color:#777;font-size:12px}.step{border-top:1px solid #eee;padding:10px 0}.b{display:inline-block;font-size:11px;border-radius:6px;padding:2px 6px;margin-right:4px}' +
    '.ap{background:#fff3d6;color:#8a5a00}.hu{background:#fde2e2;color:#a33}.au{background:#e3f1e7;color:#276738}.dn{background:#e3f1e7;color:#276738}' +
    'button{border:0;border-radius:8px;padding:9px 12px;font-size:14px;margin:6px 6px 0 0}.ok{background:#1F3864;color:#fff}.no{background:#eee}input,select{width:100%;padding:10px;margin:4px 0 10px;border:1px solid #ccc;border-radius:8px;font-size:15px;box-sizing:border-box}' +
    'ul{padding-left:18px;margin:6px 0}</style></head><body><header>우리두리 승인함' + (typeof v4NavHTML_ === 'function' ? v4NavHTML_('approve') : '') + '</header><div class="wrap" id="app">불러오는 중…</div><script>' +
    'var K="wd_approve_cfg";function cfg(){try{return JSON.parse(localStorage.getItem(K)||"{}")}catch(e){return{}}}' +
    'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}' +
    'function login(){document.getElementById("app").innerHTML=\'<div class="card"><h3>처음 한 번만 입력</h3><p class="muted">승인 키는 이 휴대폰에만 저장됩니다.</p><label>승인 키</label><input id="k" type="password"><label>이름</label><input id="n"><label>역할</label><select id="r"><option>대표</option><option>관리자</option></select><button class="ok" onclick="save()">저장</button></div>\'}' +
    'function save(){localStorage.setItem(K,JSON.stringify({k:document.getElementById("k").value.trim(),n:document.getElementById("n").value.trim(),r:document.getElementById("r").value}));load()}' +
    'function call(op,x,cb){var c=cfg();google.script.run.withSuccessHandler(cb).withFailureHandler(function(e){alert("오류: "+e.message)}).v2PageApi(Object.assign({op:op,approveKey:c.k,approvedBy:{role:c.r,name:c.n}},x||{}))}' +
    'function load(){var c=cfg();if(!c.k)return login();call("list",{},render)}' +
    'function render(res){if(!res.ok){if(res.error==="approve-key"){localStorage.removeItem(K);alert("승인 키가 맞지 않습니다.");return login()}document.getElementById("app").innerHTML=\'<div class="card">\'+esc(res.error)+\'</div>\';return}' +
    'var h="";if(!res.briefs.length)h=\'<div class="card"><h3>대기 중인 승인이 없습니다</h3><p class="muted">새 브리핑이 오면 메일로 알려 드려요.</p></div>\';' +
    'res.briefs.forEach(function(b){var br=b.brief||{};h+=\'<div class="card"><h3>\'+esc(br.title)+\'</h3><div class="muted">\'+esc((b.createdAt||"").slice(0,16).replace("T"," "))+\'</div>\';' +
    'if(br.understanding)h+="<p>"+esc(br.understanding)+"</p>";if((br.analysis||[]).length)h+="<ul>"+br.analysis.slice(0,4).map(function(a){return"<li>"+esc(a)+"</li>"}).join("")+"</ul>";' +
    'if((br.risks||[]).length)h+=\'<div class="muted">위험: \'+esc(br.risks.join(" / "))+"</div>";' +
    '(br.plan||[]).forEach(function(s){var st=(b.steps||{})[String(s.n)]||{};var g=s.gate==="approve"?\'<span class="b ap">승인 필요</span>\':s.gate==="human"?\'<span class="b hu">사람이 직접</span>\':\'<span class="b au">자동</span>\';' +
    'h+=\'<div class="step">\'+g+"<b>"+esc(s.n+". "+s.title)+"</b>"+(st.status&&st.status!=="pending"?\' <span class="b dn">\'+esc(st.status)+"</span>":"");' +
    'if(s.params&&s.action&&s.action.indexOf("mail")===0)h+=\'<div class="muted">받는 사람: \'+esc(s.params.to)+" · 제목: "+esc(s.params.subject)+"</div>";' +
    'if(st.status==="pending"||!st.status){if(s.gate==="approve")h+=\'<br><button class="ok" onclick="dec(\\\'\'+b.id+\'\\\',\'+s.n+\',\\\'approve\\\')">승인하고 실행</button><button class="no" onclick="dec(\\\'\'+b.id+\'\\\',\'+s.n+\',\\\'reject\\\')">반려</button>\';' +
    'else if(s.gate==="human")h+=\'<br><button class="ok" onclick="dec(\\\'\'+b.id+\'\\\',\'+s.n+\',\\\'done\\\')">완료 체크</button>\'}h+="</div>"});h+="</div>"});' +
    'h+=\'<p class="muted" style="text-align:center"><a href="#" onclick="localStorage.removeItem(K);login();return false">승인 키 다시 입력</a></p>\';document.getElementById("app").innerHTML=h}' +
    'function dec(id,n,d){var reason="";if(d==="reject"){reason=prompt("반려 사유");if(reason===null)return}else if(d==="approve"&&!confirm(n+"단계를 승인하고 실행할까요?"))return;' +
    'call("decide",{briefId:id,n:n,decision:d,reason:reason,via:"approve-page"},function(r){if(!r.ok){alert("실패: "+(r.error||""));}else{var x=(r.results||[])[0];if(x&&x.status!=="done")alert("결과: "+x.status+" "+(x.error||""))}load()})}' +
    'load();</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('우리두리 승인함').addMetaTag('viewport', 'width=device-width, initial-scale=1').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function v2PageApi(x) {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    x = x || {};
    try { v2Approve_(x); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    if (x.op === 'list') return v2BriefsList_({ state: 'open', limit: 30 });
    if (x.op === 'decide') return v2BriefDecide_(x);
    return { ok: false, error: 'op' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
  finally { lock.releaseLock(); }
}

/* ───── 1-3. 자동승인 규칙 ───── */
function v2Rules_() {
  return v2Rows_(v2Ops_(), '자동승인규칙').map(function (r) { var c = {}; try { c = JSON.parse(r['조건'] || '{}'); } catch (e) { c = {}; }
    return { id: String(r['규칙ID']), enabled: r['사용'] === true || String(r['사용']).toUpperCase() === 'TRUE', action: String(r['action']), cond: c, desc: String(r['설명'] || ''), by: String(r['수정자'] || ''), at: r['수정시각'] instanceof Date ? r['수정시각'].toISOString() : String(r['수정시각'] || '') }; });
}
function v2RulesSet_(req) {
  var who = v2Approve_(req, true);
  var sh = v2Ops_().getSheetByName('자동승인규칙'); var n = sh.getLastRow(); var vals = n > 1 ? sh.getRange(2, 1, n - 1, 7).getValues() : [];
  (Array.isArray(req.rules) ? req.rules : []).forEach(function (r) {
    var id = String(r.id || ''); if (!/^R\d{1,3}$/.test(id)) throw new Error('규칙ID 오류: ' + id);
    if (r.action && !(SEC_GATE[r.action] || V2_GATE[r.action])) throw new Error('알 수 없는 action: ' + r.action);
    var i = vals.findIndex(function (v) { return String(v[0]) === id; });
    var row = i >= 0 ? vals[i] : [id, false, r.action || '', '{}', '', '', ''];
    if (r.enabled != null) row[1] = !!r.enabled; if (r.action) row[2] = r.action; if (r.cond) row[3] = JSON.stringify(r.cond); if (r.desc != null) row[4] = String(r.desc).slice(0, 200);
    row[5] = who.who; row[6] = new Date();
    if (i >= 0) { sh.getRange(i + 2, 1, 1, 7).setValues([row]); vals[i] = row; } else { sh.appendRow(row); vals.push(row); }
  });
  return { ok: true, rules: v2Rules_() };
}
function v2RuleMatch_(action, p) {
  var rules = v2Rules_().filter(function (r) { return r.enabled && r.action === action; });
  for (var i = 0; i < rules.length; i++) { var r = rules[i]; try { if (v2RuleCheck_(r.cond, action, p || {})) return r.id; } catch (e) { /* 불일치 */ } }
  return null;
}
function v2RuleCheck_(c, action, p) {
  if (action === 'ledger.commit') {
    var ids = (p.rowIds || []).map(String); if (!ids.length) return false;
    var rows = secRows_('거래내역').rows; var all = rows.filter(function (r) { return ids.indexOf(String(r[13])) >= 0; });
    if (all.length !== ids.length) return false;
    return all.every(function (r) {
      var amt = Number(r[6]) || 0; if (amt >= SEC_BIG) return false;
      if (c.maxAmount && amt > Number(c.maxAmount)) return false;
      if (c.accountIn && c.accountIn.indexOf(String(r[2])) < 0) return false;
      if (c.recurringOnly) {
        var v = String(r[4] || '').trim(); if (!v) return false;
        var months = {}; rows.forEach(function (x) { if (String(x[4]).trim() === v && x[9] === '확정' && x[0] instanceof Date) months[Utilities.formatDate(x[0], 'Asia/Seoul', 'yyyy-MM')] = 1; });
        if (Object.keys(months).length < 2) return false;
      }
      return true;
    });
  }
  if (action === 'consult.reply') {
    if (c.faqOnly && !p.faqId) return false;
    var body = String(p.body || ''); if (/\d[\d,]*\s*(만\s*)?원/.test(body)) return false;
    return true;
  }
  if (action === 'calendar.create') { if (c.internalOnly && p.guests) return false; return true; }
  return false;
}
function v2RulesStats_() {
  var rows = []; try { rows = secRows_('실행기록').rows; } catch (e) { rows = []; }
  var by = {};
  rows.forEach(function (r) { var a = String(r[3]); if (!a) return; var x = by[a] = by[a] || { action: a, total: 0, done: 0, rejected: 0, failed: 0, auto: 0 };
    x.total++; if (r[6] === 'done') x.done++; else if (r[6] === 'rejected') x.rejected++; else if (r[6] === 'failed') x.failed++; if (/^자동승인/.test(String(r[5]))) x.auto++; });
  var edits = {}; try { rList_('outbox').forEach(function (o) { var d = o.data; if (d && d.edits && d.edits.changedRatio != null && d.action) { var e = edits[d.action] = edits[d.action] || { n: 0, sum: 0 }; e.n++; e.sum += Number(d.edits.changedRatio) || 0; } }); } catch (e) { /* noop */ }
  var stats = Object.keys(by).map(function (k) { var x = by[k]; var e = edits[k]; x.editRatio = e && e.n ? e.sum / e.n : null;
    x.candidate = (SEC_GATE[k] === 'approve' || V2_GATE[k] === 'approve') && x.total >= 20 && x.rejected === 0 && (x.editRatio == null || x.editRatio < 0.05); return x; });
  return { ok: true, stats: stats };
}

/* ───── 운영DB ───── */
function v2Ops_() {
  var id = rProps_()['V2_OPS_ID'];
  if (id) { try { var s0 = SpreadsheetApp.openById(id); if (!DriveApp.getFileById(id).isTrashed()) return s0; } catch (e) { /* 다시 */ } }
  var it = folder_().getFilesByName(V2_OPS); var ss = it.hasNext() ? SpreadsheetApp.open(it.next()) : null;
  if (!ss) { ss = SpreadsheetApp.create(V2_OPS); DriveApp.getFileById(ss.getId()).moveTo(folder_()); }
  rSetProp_('V2_OPS_ID', ss.getId()); v2EnsureOps_(ss); return ss;
}
function v2EnsureOps_(ss) {
  Object.keys(V2_TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name); var h = V2_TABS[name];
    if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold').setBackground('#E2EFDA'); sh.setFrozenRows(1); }
  });
  var d = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1'); if (d && d.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(d);
  var r = ss.getSheetByName('자동승인규칙'); if (r.getLastRow() === 1) r.getRange(2, 1, V2_RULES.length, 5).setValues(V2_RULES);
  var g = ss.getSheetByName('보조금사업'); g.getRange('D:E').setNumberFormat('#,##0'); g.getRange('I:I').setNumberFormat('#,##0'); g.getRange('F:H').setNumberFormat('yyyy-mm-dd');
  if (!g.getRange('M1').getValue()) g.getRange('M1').setValue('※ 집행액·증빙누락은 회계장부(거래내역의 사업·예산항목 = 사업명)에서 매일 자동 계산됩니다.');
}
function v2Rows_(ss, tab) {
  var sh = ss.getSheetByName(tab); if (!sh) { v2EnsureOps_(ss); sh = ss.getSheetByName(tab); }
  var n = sh.getLastRow(), h = V2_TABS[tab]; if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, h.length).getValues().map(function (v, i) { var o = { _row: i + 2 }; h.forEach(function (k, j) { o[k] = v[j]; }); return o; });
}
function v2CrmUpsert_(tab, rows) {
  if (!V2_TABS[tab] || tab === '자동승인규칙' || tab === '인사이트') throw new Error('tab 오류');
  rows = Array.isArray(rows) ? rows.slice(0, 300) : []; if (!rows.length) throw new Error('rows가 필요합니다.');
  secCheckPII_(rows);
  var ss = v2Ops_(), sh = ss.getSheetByName(tab), h = V2_TABS[tab], key = h[0];
  var cur = v2Rows_(ss, tab), up = 0, ins = 0, ids = [];
  rows.forEach(function (r) {
    var id = String(r[key] || '');
    if (!id && tab !== '출석' && tab !== '만족도') { id = ({ '회원': 'M', '프로그램': 'P', '신청': 'A', '강사': 'T', '보조금사업': 'G' }[tab] || 'X') + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyMMddHHmmss') + Math.floor(Math.random() * 90 + 10); r[key] = id; }
    var ex = id && (tab !== '출석' && tab !== '만족도') ? cur.filter(function (c) { return String(c[key]) === id; })[0] : null;
    var vals = h.map(function (k) { var v = r[k] != null ? r[k] : ex ? ex[k] : ''; if (/일$|날짜|시작|종료|마감/.test(k) && v && !(v instanceof Date)) { try { v = secDate_(v); } catch (e) { /* 그대로 */ } } return v; });
    if (ex) { sh.getRange(ex._row, 1, 1, h.length).setValues([vals]); up++; } else { sh.appendRow(vals); ins++; }
    ids.push(id);
  });
  return { ok: true, updated: up, inserted: ins, ids: ids };
}
function v2Grants_(ss) {
  var led = []; try { led = secRows_('거래내역').rows; } catch (e) { led = []; }
  return v2Rows_(ss, '보조금사업').map(function (g) {
    var spent = 0, miss = 0; led.forEach(function (r) { if (String(r[3]) === String(g['사업명']) && r[1] === '지출' && r[9] === '확정') { spent += Number(r[6]) || 0; if (!r[8]) miss++; } });
    return { g: g, spent: spent, miss: miss };
  });
}
function v2GrantRefresh() {
  var ss = v2Ops_(); var sh = ss.getSheetByName('보조금사업');
  v2Grants_(ss).forEach(function (x) { sh.getRange(x.g._row, 9, 1, 2).setValues([[x.spent, x.miss]]); });
}
function v2CrmGet_(req) {
  var full = false; if (req.mask === false) { v2Approve_(req); full = true; }
  var ss = v2Ops_(); var parts = Array.isArray(req.parts) && req.parts.length ? req.parts : ['회원', '프로그램', '신청', '출석', '만족도', '강사', '보조금사업'];
  var out = { ok: true, tabs: {}, summary: {} };
  var conv = function (o) { var x = {}; Object.keys(o).forEach(function (k) { if (k === '_row') return; var v = o[k]; x[k] = v instanceof Date ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd') : v; if (!full && (k === '연락처' || k === '보호자')) x[k] = secMask_(String(v || '')); if (!full && k === '이름' && v) x[k] = String(v).charAt(0) + '○' + String(v).slice(2); }); return x; };
  parts.forEach(function (t) { if (V2_TABS[t] && t !== '인사이트' && t !== '자동승인규칙') out.tabs[t] = v2Rows_(ss, t).slice(-500).map(conv); });
  var apps = v2Rows_(ss, '신청'), att = v2Rows_(ss, '출석'), sat = v2Rows_(ss, '만족도'), mem = v2Rows_(ss, '회원');
  out.summary.programs = v2Rows_(ss, '프로그램').map(function (p) { var id = String(p['프로그램ID']);
    var a = apps.filter(function (x) { return String(x['프로그램ID']) === id && x['상태'] !== '취소'; }).length;
    var at = att.filter(function (x) { return String(x['프로그램ID']) === id; }); var o = at.filter(function (x) { return x['출석'] === 'O' || x['출석'] === '지각'; }).length;
    var s = sat.filter(function (x) { return String(x['프로그램ID']) === id; }); var avg = s.length ? s.reduce(function (t, x) { return t + (Number(x['점수']) || 0); }, 0) / s.length : null;
    return { id: id, name: p['이름'], status: p['상태'], applied: a, capacity: Number(p['정원']) || null, attendRate: at.length ? o / at.length : null, satisfaction: avg }; });
  out.summary.members = { total: mem.length, returning: mem.filter(function (m) { return Number(m['참여횟수']) >= 2; }).length };
  out.summary.grants = v2Grants_(ss).map(function (x) { var amt = Number(x.g['교부액']) || 0; return { id: x.g['사업ID'], name: x.g['사업명'], granted: amt, spent: x.spent, rate: amt ? x.spent / amt : null, missingProof: x.miss, settleBy: x.g['정산마감'] instanceof Date ? Utilities.formatDate(x.g['정산마감'], 'Asia/Seoul', 'yyyy-MM-dd') : '' }; });
  out.url = full ? ss.getUrl() : undefined;
  return out;
}
function v2InsightPush_(items) {
  items = Array.isArray(items) ? items.slice(0, 50) : []; var ss = v2Ops_(); var sh = ss.getSheetByName('인사이트');
  var cur = v2Rows_(ss, '인사이트'); var seen = {}; cur.forEach(function (r) { seen[String(r['제목']).trim() + '|' + String(r['근거·출처']).slice(0, 120)] = 1; });
  var added = [];
  items.forEach(function (it) {
    var k = String(it.title || '').trim() + '|' + String(it.source || '').slice(0, 120); if (!it.title || seen[k]) return; seen[k] = 1;
    var id = 'I' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyMMddHHmmss') + Math.floor(Math.random() * 90 + 10);
    sh.appendRow([id, new Date(), String(it.category || '업계동향'), String(it.title).slice(0, 200), String(it.summary || '').slice(0, 2000), String(it.source || '').slice(0, 1000), (String(it.apply || '') + (it.effect ? '\n예상 효과: ' + String(it.effect).slice(0, 300) : '') + (it.due || it.deadline ? '\n마감: ' + String(it.due || it.deadline).slice(0, 40) : '')).slice(0, 2400), String(it.confidence || '중간'), '새로움', '', '']);
    added.push(id);
  });
  return { ok: true, added: added };
}
function v2InsightList_(req) {
  var st = req.state ? String(req.state) : ''; var lim = Math.min(200, Number(req.limit) || 50);
  var rows = v2Rows_(v2Ops_(), '인사이트').filter(function (r) { return !st || r['상태'] === st; }).slice(-lim).reverse();
  return { ok: true, insights: rows.map(function (r) { return { id: r['ID'], date: r['날짜'] instanceof Date ? r['날짜'].toISOString() : String(r['날짜']), category: r['분류'], title: r['제목'], summary: r['요약'], source: r['근거·출처'], apply: r['우리두리적용안'], confidence: r['확신도'], state: r['상태'], reaction: r['대표반응'], reactedAt: r['반응시각'] instanceof Date ? r['반응시각'].toISOString() : '' }; }) };
}
function v2InsightFeedback_(req) {
  var ss = v2Ops_(); var sh = ss.getSheetByName('인사이트'); var r = v2Rows_(ss, '인사이트').filter(function (x) { return String(x['ID']) === String(req.id); })[0];
  if (!r) throw new Error('인사이트 없음');
  var vote = req.vote === 'up' ? '👍' : req.vote === 'down' ? '👎' : ''; var txt = (vote + ' ' + String(req.comment || '').slice(0, 500) + (req.by ? ' — ' + String(req.by).slice(0, 20) : '')).trim();
  var state = req.state || (req.vote === 'up' ? '채택' : req.vote === 'down' ? '보류' : '검토중');
  sh.getRange(r._row, 9, 1, 3).setValues([[state, txt, new Date()]]);
  return { ok: true, id: req.id, state: state };
}

/* ───── 2. 신청서 폼·영수증 사진 ───── */
function v2Form_() {
  var id = rProps_()['V2_FORM_ID'];
  if (id) { try { return FormApp.openById(id); } catch (e) { /* 다시 */ } }
  var f = FormApp.create('우리두리 프로그램 신청서');
  f.setDescription('우리두리사회적협동조합 프로그램 신청서입니다. 담당자가 확인 후 안내 연락을 드립니다.').setCollectEmail(false).setConfirmationMessage('신청이 접수되었습니다. 확인 후 연락드리겠습니다. 감사합니다.');
  f.addTextItem().setTitle('이름').setRequired(true);
  f.addTextItem().setTitle('연락처').setHelpText('휴대폰 번호 또는 이메일').setRequired(true);
  f.addTextItem().setTitle('보호자 이름').setHelpText('미성년자인 경우');
  f.addTextItem().setTitle('나이 또는 학년');
  f.addListItem().setTitle('신청 프로그램').setChoiceValues(['기타(문의사항에 적어 주세요)']).setRequired(true);
  f.addParagraphTextItem().setTitle('문의사항');
  f.addMultipleChoiceItem().setTitle('개인정보 수집·이용 동의').setHelpText('수집 목적: 프로그램 신청 접수·안내 / 항목: 이름, 연락처, 보호자 이름, 나이·학년 / 보유 기간: 3년(이후 파기). 동의하지 않으시면 신청이 어렵습니다.').setChoiceValues(['동의합니다']).setRequired(true);
  DriveApp.getFileById(f.getId()).moveTo(folder_());
  rSetProp_('V2_FORM_ID', f.getId());
  return f;
}
function v2FormRefresh() {
  var f = v2Form_(); var progs = v2Rows_(v2Ops_(), '프로그램').filter(function (p) { return p['상태'] === '모집중'; }).map(function (p) { return String(p['이름']); });
  var item = f.getItems(FormApp.ItemType.LIST).filter(function (i) { return i.getTitle() === '신청 프로그램'; })[0];
  if (item) item.asListItem().setChoiceValues(progs.concat(['기타(문의사항에 적어 주세요)']));
}
function v2FormsInfo_() { var f = v2Form_(); return { ok: true, formUrl: f.getPublishedUrl(), shortUrl: (function () { try { return f.shortenFormUrl(f.getPublishedUrl()); } catch (e) { return ''; } })(), editUrl: f.getEditUrl() }; }
function v2OnForm(e) {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var a = {}; e.response.getItemResponses().forEach(function (r) { a[r.getItem().getTitle()] = String(r.getResponse() || ''); });
    var name = a['이름'], contact = a['연락처']; if (!name) return;
    var ss = v2Ops_(); var mem = v2Rows_(ss, '회원').filter(function (m) { return String(m['이름']) === name && String(m['연락처']).replace(/\D/g, '') === String(contact).replace(/\D/g, ''); })[0];
    var now = new Date(); var mid;
    if (mem) { mid = mem['회원ID']; v2CrmUpsert_('회원', [{ '회원ID': mid, '최근참여': now, '참여횟수': (Number(mem['참여횟수']) || 0) + 1 }]); }
    else { mid = v2CrmUpsert_('회원', [{ '이름': name, '연락처': contact, '보호자': a['보호자 이름'] || '', '나이/학년': a['나이 또는 학년'] || '', '첫등록일': now, '최근참여': now, '참여횟수': 1, '동의일': now, '상태': '활동' }]).ids[0]; }
    var progName = a['신청 프로그램'] || ''; var prog = v2Rows_(ss, '프로그램').filter(function (p) { return String(p['이름']) === progName; })[0];
    var aid = v2CrmUpsert_('신청', [{ '회원ID': mid, '프로그램ID': prog ? prog['프로그램ID'] : '', '신청일': now, '경로': '신청서', '결제상태': '미확인', '상태': '신청' }]).ids[0];
    var c = SEC_RUN['consult.log']({ channel: '폼', customer: name, contact: contact, type: '수강신청', summary: '[신청서] ' + progName + (a['문의사항'] ? ' / 문의: ' + a['문의사항'] : ''), status: '접수' }, { briefId: 'form-' + aid, who: 'form' });
    rEnqueue_({ id: 'apply-' + aid, v: 1, mode: 'secretary', domain: 'consult', command: '새 프로그램 신청 접수: ' + progName + ' (신청ID ' + aid + ', 상담행 ' + c.rowId + '). 신청 확인 안내 메일 초안과 필요한 후속 조치를 브리핑으로 정리해줘', from: { role: '시스템', name: '신청서' }, createdAt: rNow_() }, rNow_());
  } finally { lock.releaseLock(); }
}
function v2AcctUpload_(req) {
  var m = acctMonth_(req.month); var bytes = Utilities.base64Decode(String(req.base64 || ''));
  if (bytes.length > ACCT_FILE_MAX) throw new Error('파일이 너무 큽니다(10MB).');
  var name = acctSafeName_(req.name || ('영수증_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmmss') + '.jpg'));
  if (ACCT_DANGER_EXT.test(name)) throw new Error('허용되지 않는 파일 형식');
  var dir = acctSub_(acctInDir_(m, false), '사진'); var f = dir.createFile(Utilities.newBlob(bytes, String(req.mime || 'image/jpeg'), name));
  return { ok: true, month: m, name: name, size: bytes.length, url: f.getUrl() };
}

/* ───── 3·4. 실행 액션 확장 ───── */
var V2_RUN = {
  'crm.upsert': function (p) { return v2CrmUpsert_(p.tab, p.rows); },
  'attendance.mark': function (p) { return v2CrmUpsert_('출석', (p.rows || []).map(function (r) { return { '프로그램ID': r.programId || r['프로그램ID'], '회차': r.session || r['회차'], '날짜': r.date || r['날짜'] || new Date(), '회원ID': r.memberId || r['회원ID'], '출석': r.status || r['출석'] || 'O' }; })); },
  'program.create': function (p, c) {
    var r = v2CrmUpsert_('프로그램', [{ '이름': p.name, '분류': p.kind || '', '시작일': p.start || '', '종료일': p.end || '', '회차': p.sessions || '', '정원': p.capacity || '', '참가비': p.fee || '', '강사ID': p.teacherId || '', '장소': p.place || '', '보조금사업ID': p.grantId || '', '상태': p.status || '기획', '담당': p.owner || '' }]);
    var pid = r.ids[0];
    rEnqueue_({ id: 'bundle-' + pid, v: 1, mode: 'secretary', domain: 'office', command: '프로그램 꾸러미 만들어줘: ' + p.name + ' (프로그램ID ' + pid + ') — 안내문·SNS 홍보·강사 계약서 초안·출석부·결과보고서 틀·예산/정산표를 한 번에', from: { role: '시스템', name: c.who }, createdAt: rNow_() }, rNow_());
    try { v2FormRefresh(); } catch (e) { /* noop */ }
    return { programId: pid, bundleRequest: 'bundle-' + pid };
  },
  'msg.send': function (p, c) {
    var to = [].concat(p.to || []).join(',').split(/[,;\s]+/).filter(Boolean);
    if (!to.length) throw new Error('받는 번호가 필요합니다.'); if (to.length > 20) throw new Error('수신자 20명 초과 — 대량 발송은 사람이 직접 해 주세요.');
    var text = String(p.text || p.body || ''); if (!text) throw new Error('내용이 필요합니다.'); secCheckPII_(text); secMoneyGate_(text, c);
    var pr = rProps_(); if (!pr['SOLAPI_KEY'] || !pr['SOLAPI_SECRET'] || !pr['SENDER']) return { status: 'not-configured', note: '대표 승인 후 문자 서비스(솔라피 등) 가입·발신번호 등록이 필요합니다.' };
    var h = Number(Utilities.formatDate(new Date(), 'Asia/Seoul', 'H')); if (h >= 21 || h < 8) throw new Error('야간(21~08시)에는 문자를 보내지 않습니다.');
    var date = new Date().toISOString(), salt = Utilities.getUuid();
    var sig = Utilities.computeHmacSha256Signature(date + salt, pr['SOLAPI_SECRET']).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
    var auth = 'HMAC-SHA256 apiKey=' + pr['SOLAPI_KEY'] + ', date=' + date + ', salt=' + salt + ', signature=' + sig;
    var res = UrlFetchApp.fetch('https://api.solapi.com/messages/v4/send-many/detail', { method: 'post', contentType: 'application/json', headers: { Authorization: auth }, muteHttpExceptions: true,
      payload: JSON.stringify({ messages: to.map(function (n) { return { to: n.replace(/\D/g, ''), from: pr['SENDER'], text: text }; }) }) });
    return { status: res.getResponseCode() < 300 ? 'sent' : 'failed', code: res.getResponseCode(), count: to.length };
  }
};
function v2Withholding_(r) {
  var acc = String(r.account || r['계정과목'] || ''); if (acc !== '강사료' || r.withholding === false) return '';
  var amt = Number(String(r.amount != null ? r.amount : r['금액']).replace(/[^\d.-]/g, '')) || 0; var rate = Number(r.withholdingRate || 0.033);
  var tax = Math.floor(amt * rate / 10) * 10;
  return ' [원천세 ' + (rate * 100).toFixed(1) + '% ' + tax.toLocaleString() + '원 · 실지급 ' + (amt - tax).toLocaleString() + '원]';
}

/* ───── 5. 건강 점검·보관기간 ───── */
function checkHealth() {
  var p = rProps_(); var issues = []; var now = new Date();
  [['EXPIRY_GH', 'GitHub 디스패치 토큰(GH_TOKEN)'], ['EXPIRY_CLAUDE', 'Claude 토큰(CLAUDE_CODE_OAUTH_TOKEN)']].forEach(function (x) {
    if (!p[x[0]]) return; var d = new Date(p[x[0]] + 'T00:00:00+09:00'); var left = Math.floor((d - now) / 86400000);
    if (left <= 30) issues.push(x[1] + ' 만료까지 ' + left + '일 (' + p[x[0]] + ') — 새로 만들어 교체해 주세요.'); });
  var lb = p['V2_LAST_BACKUP']; if (p['V2_DB_VER'] && (!lb || now - new Date(lb) > 2 * 86400000)) issues.push('DB 자동 백업이 2일 넘게 없습니다.');
  var want = ['relayWatchdog', 'relayConsultIntake', 'acctCollectDaily', 'v2DbBackup', 'sendDailyDigest', 'v2FlushAlerts', 'checkHealth', 'purgeOld', 'v2GrantRefresh'];
  var have = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  want.forEach(function (w) { if (have.indexOf(w) < 0) issues.push('트리거 없음: ' + w); });
  var fk = 'FETCH_' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMdd'); if (Number(p[fk] || 0) > 400) issues.push('링크 읽기 사용량이 하루 한도에 가깝습니다.');
  if (issues.length) v2Notify_('warn', '시스템 점검: 확인할 것 ' + issues.length + '건', issues.join('\n'));
  return { issues: issues };
}
function purgeOld() {
  var cut = new Date(Date.now() - 3 * 365 * 86400000); var n = 0;
  try { var d = secRows_('상담기록'); d.rows.forEach(function (r, i) { if (r[0] instanceof Date && r[0] < cut && r[2] !== '(파기)') { d.sh.getRange(i + 2, 3, 1, 2).setValues([['(파기)', '']]); n++; } }); } catch (e) { /* noop */ }
  try { var ss = v2Ops_(); var sh = ss.getSheetByName('회원'); v2Rows_(ss, '회원').forEach(function (m) { var last = m['최근참여'] instanceof Date ? m['최근참여'] : m['첫등록일']; if (last instanceof Date && last < cut && m['이름'] !== '(파기)') { sh.getRange(m._row, 2, 1, 3).setValues([['(파기)', '', '']]); n++; } }); } catch (e) { /* noop */ }
  return { masked: n };
}

/* ───── 설치 ───── */
function v2Trigger_(fn, build) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t); });
  build(ScriptApp.newTrigger(fn)).create();
}
function setupV2_() {
  var ss = v2Ops_(); v2EnsureOps_(ss); var f = v2Form_();
  var p = rProps_();
  if (!p['DIGEST_TO']) rSetProp_('DIGEST_TO', 'yunt59894@gmail.com,happydrawing2@naver.com');
  if (!p['NOTIFY_TO']) rSetProp_('NOTIFY_TO', 'yunt59894@gmail.com');
  if (!p['EXPIRY_GH']) rSetProp_('EXPIRY_GH', '2027-12-12');
  if (!p['EXPIRY_CLAUDE']) rSetProp_('EXPIRY_CLAUDE', '2027-12-13');
  var h = Number(rProps_()['DIGEST_HOUR'] || 8);
  v2Trigger_('v2DbBackup', function (b) { return b.timeBased().everyDays(1).atHour(3).inTimezone('Asia/Seoul'); });
  v2Trigger_('sendDailyDigest', function (b) { return b.timeBased().everyDays(1).atHour(h).nearMinute(0).inTimezone('Asia/Seoul'); });
  v2Trigger_('v2FlushAlerts', function (b) { return b.timeBased().everyMinutes(30); });
  v2Trigger_('checkHealth', function (b) { return b.timeBased().onMonthDay(1).atHour(9).inTimezone('Asia/Seoul'); });
  v2Trigger_('purgeOld', function (b) { return b.timeBased().onMonthDay(2).atHour(4).inTimezone('Asia/Seoul'); });
  v2Trigger_('v2GrantRefresh', function (b) { return b.timeBased().everyDays(1).atHour(6).inTimezone('Asia/Seoul'); });
  v2Trigger_('v2OnForm', function (b) { return b.forForm(f).onFormSubmit(); });
  return { ok: true, opsUrl: ss.getUrl(), formUrl: f.getPublishedUrl(), formEdit: f.getEditUrl(), triggers: ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }) };
}
function setupV2() { Logger.log(JSON.stringify(setupV2_())); }
