/**
 * 우리두리 DMS → 구글 시트 커넥터 (Google Apps Script 웹앱)
 *
 * DMS는 정적 사이트라 구글 로그인 토큰을 갖지 않습니다. 이 스크립트를 조합 Google 계정으로
 * 웹앱 배포하면 DMS가 "연결 키"와 함께 표 데이터를 보내고, 스크립트가 그 계정의 드라이브에
 * 스프레드시트를 만들거나 행을 추가합니다.
 *
 * 설치: docs/GOOGLE-SHEETS.md
 *  1) script.google.com 새 프로젝트 → 이 파일 내용 붙여넣기 → 저장
 *  2) 편집기에서 setup 함수 1회 실행(권한 허용) → 실행 로그에 연결 키 표시
 *  3) 배포 > 새 배포 > 웹 앱 · 실행: 나 · 액세스: 모든 사용자 → /exec 주소 복사
 *  4) DMS > AI 학습 센터 > 자동화·연결 > "구글 시트 연결"에 /exec 주소와 연결 키 입력
 *
 * 보안: 키가 맞지 않으면 아무것도 하지 않습니다. 만들고 고칠 수 있는 파일은
 *       "우리두리 DMS" 폴더 안의 스프레드시트로 한정됩니다.
 */
var FOLDER_NAME = '우리두리 DMS';
var MAX_ROWS = 5000, MAX_COLS = 60, MAX_SHEETS = 20;

function doGet(e) {
  if (e && e.parameter && e.parameter.page === 'approve') return v2ApprovePage_();
  if (e && e.parameter && e.parameter.page === 'insights') return v3InsightsPage_(e);
  if (e && e.parameter && e.parameter.page === 'blog') return v4BlogPage_();
  return out_({ ok: true, service: 'wooridoori-dms-sheets', v: 1 });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var key = PropertiesService.getScriptProperties().getProperty('DMS_KEY');
    if (!key || !req.key || String(req.key) !== key) return out_({ ok: false, error: 'unauthorized' });
    switch (req.action) {
      case 'ping': return out_({ ok: true, folder: FOLDER_NAME });
      case 'create': return out_(create_(req));
      case 'append': return out_(append_(req));
      case 'list': return out_(list_());
      case 'delete': return out_(remove_(req));
      default:
        if (v4Handles_(req.action)) return out_(v4_(req));
        if (v3Handles_(req.action)) return out_(v3_(req));
        if (v2Handles_(req.action)) return out_(v2_(req));
        if (req.action === 'relay_fetch_url') return out_(fetchUrl_(req));
        if (String(req.action || '').indexOf('relay_acct_') === 0) return out_(acct_(req));
        if (String(req.action || '').indexOf('relay_') === 0) return out_(relay_(req));
        return out_({ ok: false, error: 'unknown action' });
    }
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** 처음 1회 실행: 연결 키를 만들어 스크립트 속성 DMS_KEY에 저장 (다시 실행하면 키가 바뀜) */
function setup() {
  var k = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('DMS_KEY', k);
  folder_();
  Logger.log('연결 키(DMS에 붙여넣기): ' + k);
  return k;
}

function folder_() {
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function inFolder_(fileId) {
  var f = folder_().getId();
  var parents = DriveApp.getFileById(fileId).getParents();
  while (parents.hasNext()) if (parents.next().getId() === f) return true;
  return false;
}

function clean_(rows) {
  if (!Array.isArray(rows)) throw new Error('rows는 2차원 배열이어야 합니다.');
  rows = rows.slice(0, MAX_ROWS).map(function (r) { return (Array.isArray(r) ? r : [r]).slice(0, MAX_COLS); });
  var w = 1;
  rows.forEach(function (r) { w = Math.max(w, r.length); });
  return rows.map(function (r) {
    var o = [];
    for (var i = 0; i < w; i++) {
      var v = r[i];
      o.push(v === null || v === undefined ? '' : typeof v === 'number' || typeof v === 'boolean' ? v : String(v).slice(0, 50000));
    }
    return o;
  });
}

function write_(sh, rows, header) {
  rows = clean_(rows);
  if (!rows.length) return;
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  if (header !== false) {
    sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold').setBackground('#E8EEF5');
    sh.setFrozenRows(1);
  }
  rows.forEach(function (r, i) {
    if (/^(합\s*계|총\s*계|소\s*계|계)$/.test(String(r[0]).trim())) sh.getRange(i + 1, 1, 1, r.length).setFontWeight('bold');
  });
  try { sh.autoResizeColumns(1, rows[0].length); } catch (e) { /* noop */ }
}

function create_(req) {
  var title = String(req.title || 'DMS 문서').slice(0, 200);
  var sheets = Array.isArray(req.sheets) ? req.sheets.slice(0, MAX_SHEETS) : [];
  if (!sheets.length) throw new Error('보낼 표가 없습니다.');
  var ss = SpreadsheetApp.create(title);
  DriveApp.getFileById(ss.getId()).moveTo(folder_());
  sheets.forEach(function (s, i) {
    var name = String(s.name || ('시트' + (i + 1))).replace(/[\\\/?*\[\]:]/g, ' ').slice(0, 90);
    var sh = i === 0 ? ss.getSheets()[0].setName(name) : ss.insertSheet(name);
    write_(sh, s.rows || []);
  });
  return { ok: true, id: ss.getId(), url: ss.getUrl(), title: title };
}

function append_(req) {
  var id = String(req.id || '').trim() || (String(req.url || '').match(/\/d\/([\w-]+)/) || [])[1];
  if (!id) throw new Error('id 또는 url이 필요합니다.');
  if (!inFolder_(id)) throw new Error('"' + FOLDER_NAME + '" 폴더의 시트에만 추가할 수 있습니다.');
  var ss = SpreadsheetApp.openById(id);
  var sh = req.sheet ? (ss.getSheetByName(String(req.sheet)) || ss.insertSheet(String(req.sheet).slice(0, 90))) : ss.getSheets()[0];
  var rows = clean_(req.rows || []);
  if (!rows.length) return { ok: true, added: 0, url: ss.getUrl() };
  var start = sh.getLastRow() + 1;
  sh.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
  return { ok: true, added: rows.length, url: ss.getUrl() };
}

function list_() {
  var out = [];
  var it = folder_().getFilesByType(MimeType.GOOGLE_SHEETS);
  while (it.hasNext() && out.length < 50) {
    var f = it.next();
    out.push({ id: f.getId(), name: f.getName(), url: f.getUrl(), updated: f.getLastUpdated().toISOString() });
  }
  out.sort(function (a, b) { return a.updated < b.updated ? 1 : -1; });
  return { ok: true, files: out };
}

function remove_(req) {
  var id = String(req.id || '');
  if (!id || !inFolder_(id)) throw new Error('"' + FOLDER_NAME + '" 폴더의 시트만 지울 수 있습니다.');
  DriveApp.getFileById(id).setTrashed(true);
  return { ok: true, trashed: id };
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}


/* ───────────── 24시간 릴레이 (DMS ⇄ 이 웹앱 ⇄ PC 릴레이) · docs/OPCT-BRIDGE.md, _server/RELAY-API.md ───────────── */
var RELAY_ROOT = '_relay';
var RELAY_ID = /^[\w.-]{1,80}$/;

var RELAY_MEMO_ = {};
var RELAY_P_ = null;
function rProps_() { if (!RELAY_P_) RELAY_P_ = PropertiesService.getScriptProperties().getProperties(); return RELAY_P_; }
function rSetProp_(k, v) { PropertiesService.getScriptProperties().setProperty(k, v); if (RELAY_P_) RELAY_P_[k] = v; }
/** 변경 번호: IN = DMS→PC(요청·outbox·kb), OUT = PC→DMS(응답·inbox·ack). 같으면 빠르게 "변화 없음" 응답 */
function rSeq_(name) { return String(rProps_()['RELAY_SEQ_' + name] || '0'); }
function rBump_(name) { var n = String(Number(rSeq_(name)) + 1); rSetProp_('RELAY_SEQ_' + name, n); return n; }
function rSaveHb_(hb) { rSetProp_('RELAY_HB', JSON.stringify(hb).slice(0, 8000)); }
/** 폴더 id를 스크립트 속성에 기억해 매번 이름 검색(느림)을 하지 않음 */
function relayFolderCached_(key, make) {
  if (RELAY_MEMO_[key]) return RELAY_MEMO_[key];
  var id = rProps_()['RELAY_DIR_' + key];
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return (RELAY_MEMO_[key] = f); } catch (e) { /* 다시 찾기 */ } }
  var made = make();
  rSetProp_('RELAY_DIR_' + key, made.getId());
  return (RELAY_MEMO_[key] = made);
}
function relayRoot_() {
  return relayFolderCached_('root', function () { var f = folder_(); var it = f.getFoldersByName(RELAY_ROOT); return it.hasNext() ? it.next() : f.createFolder(RELAY_ROOT); });
}
function relayDir_(name) {
  return relayFolderCached_(name, function () { var r = relayRoot_(); var it = r.getFoldersByName(name); return it.hasNext() ? it.next() : r.createFolder(name); });
}
function rRead_(file) {
  try { return JSON.parse(file.getBlob().getDataAsString('UTF-8')); } catch (e) { return null; }
}
function rGet_(dir, id) {
  var it = relayDir_(dir).getFilesByName(id + '.json');
  if (!it.hasNext()) return null;
  var file = it.next();
  return { file: file, data: rRead_(file) };
}
function rPut_(dir, id, obj, existing) {
  var s = JSON.stringify(obj);
  var ex = existing || rGet_(dir, id);
  if (ex) { ex.file.setContent(s); return ex.file; }
  return relayDir_(dir).createFile(id + '.json', s, 'application/json');
}
function rList_(dir) {
  var out = []; var it = relayDir_(dir).getFiles();
  while (it.hasNext()) { var f = it.next(); if (f.isTrashed()) continue; var d = rRead_(f); if (d) out.push({ file: f, data: d }); }
  return out;
}
function rMeta_(d) { d._relay = d._relay || {}; return d._relay; }
function rId_(x) {
  var id = String((x && x.id) || '');
  if (!RELAY_ID.test(id)) throw new Error('id는 영문·숫자·_.- 1~80자여야 합니다.');
  return id;
}
function rNow_() { return new Date().toISOString(); }
function rHeartbeat_() {
  var s = rProps_()['RELAY_HB'];
  if (s) { try { return JSON.parse(s); } catch (e) { /* 아래 */ } }
  return null;
}
function rHbFrom_(req, now) {
  return { host: String(req.host || ''), opct: !!req.opct, queues: req.queues || {}, running: Array.isArray(req.running) ? req.running.slice(0, 20) : [], version: String(req.version || ''), mode: String(req.mode || ''), at: String(req.at || now), receivedAt: now };
}

/** 24시간 클라우드 실행기(GitHub Actions) 깨우기. 스크립트 속성 GH_TOKEN, GH_REPO 필요. 결과: ok | skipped-recent | no-config | HTTP nnn | error */
function rDispatch_(id, force) {
  var P = PropertiesService.getScriptProperties();
  var tok = P.getProperty('GH_TOKEN'), repo = P.getProperty('GH_REPO');
  if (!tok || !repo) return 'no-config';
  var last = Number(P.getProperty('GH_LAST_DISPATCH') || 0);
  if (!force && Date.now() - last < 60000) return 'skipped-recent';
  try {
    var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/dispatches', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      payload: JSON.stringify({ event_type: 'wd-request', client_payload: { id: String(id || '') } })
    });
    var c = res.getResponseCode();
    if (c === 204) { P.setProperty('GH_LAST_DISPATCH', String(Date.now())); return 'ok'; }
    return 'HTTP ' + c;
  } catch (e) { return 'error: ' + String((e && e.message) || e).slice(0, 120); }
}

/** 5분마다(시간 트리거): 3분 넘게 queued 인 요청이 있으면 실행기를 다시 깨움(연속 요청 사이에 끼어 놓친 경우 대비) */
function relayWatchdog() {
  var cut = new Date(Date.now() - 3 * 60000).toISOString();
  var stale = rList_('requests').filter(function (x) { var m = rMeta_(x.data); return m.state === 'queued' && String(m.updatedAt || '') < cut; });
  if (!stale.length) return 'none';
  var P = PropertiesService.getScriptProperties();
  if (Date.now() - Number(P.getProperty('GH_LAST_DISPATCH') || 0) < 3 * 60000) return 'recent';
  var d = rDispatch_('watchdog', true); Logger.log('watchdog kick: ' + d + ' (' + stale.length + '건)'); return d;
}

/** 편집기에서 1회 실행: relayWatchdog 5분 트리거 설치(중복 설치 방지) */
function installRelayTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'relayWatchdog') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('relayWatchdog').timeBased().everyMinutes(5).create();
  Logger.log('relayWatchdog 5분 트리거 설치됨');
}

/** 요청 넣기(락은 호출자가 잡음) — relay_enqueue, 상담 메일 접수가 같이 씀 */
function rEnqueue_(r, now) {
  var id = rId_(r);
  if (rGet_('requests', id)) return { ok: true, id: id, duplicate: true };
  rMeta_(r).state = 'queued'; r._relay.updatedAt = now;
  r._relay.dispatch = rDispatch_(id, false);
  rPut_('requests', id, r); rBump_('IN');
  return { ok: true, id: id, state: 'queued', dispatch: r._relay.dispatch };
}

function relay_(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var now = rNow_();
    switch (req.action) {
      case 'relay_enqueue': return rEnqueue_(req.request || {}, now);
      case 'relay_kick': {
        return { ok: true, dispatch: rDispatch_(String(req.id || 'kick'), true) };
      }
      case 'relay_pull': {
        if (req.heartbeat && typeof req.heartbeat === 'object') rSaveHb_(rHbFrom_(req.heartbeat, now));
        var seqIn = rSeq_('IN');
        if (req.seq != null && String(req.seq) === seqIn) return { ok: true, requests: [], outbox: [], kb: null, seq: seqIn, unchanged: true, now: now };
        var max = Math.max(1, Math.min(50, Number(req.max) || 10));
        var reqs = rList_('requests').filter(function (x) { return rMeta_(x.data).state === 'queued'; })
          .sort(function (a, b) { return String(a.data.createdAt || a.data._relay.updatedAt).localeCompare(String(b.data.createdAt || b.data._relay.updatedAt)); })
          .slice(0, max);
        var outReq = reqs.map(function (x) { x.data._relay.state = 'delivered'; x.data._relay.deliveredAt = now; x.data._relay.updatedAt = now; rPut_('requests', x.data.id, x.data, x); return x.data; });
        var outs = rList_('outbox').filter(function (x) { return rMeta_(x.data).state === 'new'; }).slice(0, max);
        var outOut = outs.map(function (x) { x.data._relay.state = 'delivered'; x.data._relay.deliveredAt = now; x.data._relay.updatedAt = now; rPut_('outbox', x.data.id, x.data, x); return x.data; });
        var kb = null; var k = rGet_('kb', 'latest');
        if (k && k.data) { var m = rMeta_(k.data); if (!m.pulledAt || String(m.updatedAt) > String(m.pulledAt)) { kb = k.data.kb || null; m.pulledAt = now; rPut_('kb', 'latest', k.data, k); } }
        var more = outReq.length >= max || outOut.length >= max;
        return { ok: true, requests: outReq, outbox: outOut, kb: kb, seq: more ? '' : seqIn, now: now };
      }
      case 'relay_push': {
        var nr = 0, ni = 0, skipped = 0;
        (Array.isArray(req.responses) ? req.responses : []).slice(0, 100).forEach(function (r) {
          var id = rId_(r); var ex = rGet_('responses', id);
          rMeta_(r).state = 'stored'; r._relay.updatedAt = now; rPut_('responses', id, r, ex); nr++;
        });
        (Array.isArray(req.inbox) ? req.inbox : []).slice(0, 100).forEach(function (t) {
          if (t && t.type === 'weekly_report') { v3StoreWeekly_(t, now); ni++; return; }
          var id = rId_(t); var ex = rGet_('inbox', id);
          if (ex && ex.data && rMeta_(ex.data).state === 'imported') { skipped++; return; }
          rMeta_(t).state = 'pending'; t._relay.updatedAt = now; rPut_('inbox', id, t, ex); ni++;
          v2BriefStore_(t, now);
        });
        if (nr || ni) rBump_('OUT');
        return { ok: true, responses: nr, inbox: ni, skipped: skipped, now: now };
      }
      case 'relay_sync': {
        var since = String(req.since || '');
        var seqOut = rSeq_('OUT');
        if (since && req.seq != null && String(req.seq) === seqOut) return { ok: true, responses: [], inbox: [], heartbeat: rHeartbeat_(), seq: seqOut, unchanged: true, now: now };
        var resps = rList_('responses').filter(function (x) { return !since || String(rMeta_(x.data).updatedAt) > since; }).map(function (x) { return x.data; });
        var inb = rList_('inbox').filter(function (x) { return rMeta_(x.data).state !== 'imported'; }).map(function (x) { return x.data; });
        return { ok: true, responses: resps, inbox: inb, heartbeat: rHeartbeat_(), seq: seqOut, now: now };
      }
      case 'relay_ack': {
        var n = 0;
        (Array.isArray(req.inboxIds) ? req.inboxIds : []).slice(0, 200).forEach(function (id) {
          id = String(id); if (!RELAY_ID.test(id)) return;
          var ex = rGet_('inbox', id); if (!ex || !ex.data) return;
          var m = rMeta_(ex.data); m.state = 'imported'; m.ackAt = now; m.updatedAt = now; rPut_('inbox', id, ex.data, ex); n++;
        });
        if (n) rBump_('OUT');
        return { ok: true, acked: n };
      }
      case 'relay_outbox': {
        var no = 0;
        (Array.isArray(req.items) ? req.items : []).slice(0, 100).forEach(function (o) {
          var id = rId_(o); var ex = rGet_('outbox', id);
          rMeta_(o).state = 'new'; o._relay.updatedAt = now; rPut_('outbox', id, o, ex); no++;
        });
        if (no) rBump_('IN');
        return { ok: true, outbox: no };
      }
      case 'relay_kb': {
        if (!req.kb || typeof req.kb !== 'object') throw new Error('kb 객체가 필요합니다.');
        var hash = String(req.hash || '');
        var exk = rGet_('kb', 'latest');
        if (exk && exk.data && hash && exk.data.hash === hash) return { ok: true, unchanged: true };
        rPut_('kb', 'latest', { hash: hash, kb: req.kb, _relay: { state: 'stored', updatedAt: now, pulledAt: '' } }, exk);
        rBump_('IN');
        return { ok: true, stored: true };
      }
      case 'relay_heartbeat': {
        rSaveHb_(rHbFrom_(req, now));
        return { ok: true };
      }
      case 'relay_status': {
        var rq = rList_('requests');
        return { ok: true, heartbeat: rHeartbeat_(), now: now, counts: {
          queued: rq.filter(function (x) { return rMeta_(x.data).state === 'queued'; }).length,
          delivered: rq.filter(function (x) { return rMeta_(x.data).state === 'delivered'; }).length,
          inboxPending: rList_('inbox').filter(function (x) { return rMeta_(x.data).state !== 'imported'; }).length } };
      }
      case 'relay_cleanup': {
        var days = Math.max(1, Number(req.olderThanDays) || 30);
        var cut = new Date(Date.now() - days * 86400000).toISOString(); var trashed = 0;
        var old = function (x) { return String(rMeta_(x.data).updatedAt || '') < cut; };
        rList_('inbox').forEach(function (x) { if (x.data._relay.state === 'imported' && old(x)) { x.file.setTrashed(true); trashed++; } });
        rList_('responses').forEach(function (x) { if (/^(done|failed)$/.test(String(x.data.status)) && old(x)) { x.file.setTrashed(true); trashed++; } });
        rList_('requests').forEach(function (x) { if (x.data._relay.state === 'delivered' && old(x)) { x.file.setTrashed(true); trashed++; } });
        rList_('outbox').forEach(function (x) { if (x.data._relay.state === 'delivered' && old(x)) { x.file.setTrashed(true); trashed++; } });
        return { ok: true, trashed: trashed };
      }
      case 'relay_delete': {
        // 시험·정리용: dir 의 id 파일을 휴지통으로
        var dir = String(req.dir || ''); if (['requests', 'responses', 'inbox', 'outbox', 'kb'].indexOf(dir) < 0) throw new Error('dir 오류');
        var exd = rGet_(dir, rId_({ id: req.id })); if (exd) exd.file.setTrashed(true);
        return { ok: true, trashed: !!exd };
      }
      default: return sec_(req, now);
    }
  } finally {
    lock.releaseLock();
  }
}


/* ───────────── AI 비서: 회계·상담 데이터 + 승인 실행기 · _server/AI-SECRETARY.md ───────────── */
var SEC_BOOK = '우리두리 회계장부';
var SEC_TABS = {
  '거래내역': ['일자', '구분', '계정과목', '사업·예산항목', '거래처', '적요', '금액', '결제수단', '증빙', '상태', '입력', 'briefId', '입력시각', '행ID'],
  '예산': ['연도', '사업·예산항목', '계정과목', '예산액', '비고'],
  '월별요약': [],
  '상담기록': ['접수일시', '경로', '고객·기관', '연락처', '유형', '요약', '담당', '상태', '다음조치일', 'threadId', 'briefId', '행ID'],
  '실행기록': ['시각', 'briefId', '단계', 'action', 'gate', '승인자', '결과', '상세']
};
var SEC_GATE = {
  'doc.create': 'server', 'sns.draft': 'server', 'report': 'server', 'sns.schedule': 'dms',
  'ledger.draft': 'auto', 'consult.log': 'auto', 'mail.draft': 'auto',
  'ledger.add': 'approve', 'ledger.commit': 'approve', 'mail.send': 'approve', 'consult.reply': 'approve',
  'calendar.create': 'approve', 'calendar.delete': 'approve',
  'human': 'human'
};
var SEC_MAIL_DAY = 50, SEC_MAIL_TO = 20, SEC_BIG = 1000000;
var SEC_LABEL = '우리두리/상담', SEC_LABEL_DONE = '우리두리/상담-접수됨';
var SEC_TZ_ = null;
function secTz_() { return SEC_TZ_ || (SEC_TZ_ = Session.getScriptTimeZone() || 'Asia/Seoul'); }
function secFmt_(d, f) { return Utilities.formatDate(d, secTz_(), f); }

/** 하이픈 숫자열이 계좌번호처럼 보이는지: 숫자 10자리 이상, 전화번호·날짜 제외 */
function secIsAcct_(m) {
  if (/^0\d{1,2}-\d{3,4}-\d{4}$/.test(m)) return false;
  if (/^(19|20)\d{2}-\d{1,2}-\d{1,2}$/.test(m)) return false;
  return m.replace(/\D/g, '').length >= 10;
}
/** 계좌·주민·카드번호 감지(저장 거부). 전화번호는 허용 */
function secPII_(s) {
  s = String(s == null ? '' : s);
  if (/\d{6}\s*-\s*[1-4]\d{6}/.test(s)) return '주민등록번호';
  if (/\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/.test(s) || /\b\d{16}\b/.test(s)) return '카드번호';
  var acc = s.match(/\b\d{2,6}-\d{2,6}-\d{2,7}(-\d{1,3})?\b/g) || [];
  for (var i = 0; i < acc.length; i++) if (secIsAcct_(acc[i])) return '계좌번호';
  if (/(계좌|입금|통장)[^\n]{0,12}\d[\d -]{9,}\d/.test(s)) return '계좌번호';
  return '';
}
function secCheckPII_(obj) {
  var hit = secPII_(JSON.stringify(obj || {}));
  if (hit) throw new Error('개인정보(' + hit + ')는 저장할 수 없습니다. 뒷 4자리만 적어 주세요.');
}
/** 본문 속 민감번호 가리기(상담 메일 접수용) */
function secRedact_(s) {
  return String(s || '').replace(/\d{6}\s*-\s*[1-4]\d{6}/g, '[주민번호 가림]')
    .replace(/\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/g, '[카드번호 가림]')
    .replace(/\b\d{2,6}-\d{2,6}-\d{2,7}(-\d{1,3})?\b/g, function (m) { return secIsAcct_(m) ? '[계좌번호 가림]' : m; });
}
/** 출력용 마스킹: 전화 가운데, 이메일 앞부분 */
function secMask_(s) {
  return secRedact_(s).replace(/(01[016789]|0\d{1,2})-(\d{3,4})-(\d{4})/g, '$1-****-$3')
    .replace(/([\w.+-]{1,2})[\w.+-]*@([\w-]+\.[\w.-]+)/g, '$1***@$2');
}

function secBook_() {
  var id = rProps_()['SEC_BOOK_ID'];
  if (id) { try { var s0 = SpreadsheetApp.openById(id); if (!DriveApp.getFileById(id).isTrashed()) return s0; } catch (e) { /* 다시 만들기 */ } }
  var it = folder_().getFilesByName(SEC_BOOK);
  var ss = it.hasNext() ? SpreadsheetApp.open(it.next()) : null;
  if (!ss) { ss = SpreadsheetApp.create(SEC_BOOK); DriveApp.getFileById(ss.getId()).moveTo(folder_()); }
  rSetProp_('SEC_BOOK_ID', ss.getId());
  secEnsureTabs_(ss);
  return ss;
}
function secEnsureTabs_(ss) {
  Object.keys(SEC_TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    var h = SEC_TABS[name];
    if (h.length && sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold').setBackground('#E2EFDA');
      sh.setFrozenRows(1);
    }
  });
  var d = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (d && ss.getSheets().length > 1 && d.getLastRow() === 0) ss.deleteSheet(d);
  var t = ss.getSheetByName('거래내역'); t.getRange('A:A').setNumberFormat('yyyy-mm-dd'); t.getRange('G:G').setNumberFormat('#,##0');
  var m = ss.getSheetByName('월별요약');
  if (m.getLastRow() === 0) {
    m.getRange('A1').setValue('월별 수입·지출 (확정 기준)').setFontWeight('bold');
    m.getRange('A2').setFormula("=IFERROR(QUERY({ARRAYFORMULA(IF('거래내역'!A2:A=\"\",,TEXT('거래내역'!A2:A,\"yyyy-mm\"))),'거래내역'!B2:B,'거래내역'!G2:G,'거래내역'!J2:J},\"select Col1, sum(Col3) where Col4='확정' and Col1 is not null group by Col1 pivot Col2 label Col1 '월'\",0),\"확정된 거래가 없습니다\")");
    m.getRange('F1').setValue('사업·예산항목별 집행률 (확정 지출 / 올해 예산)').setFontWeight('bold');
    m.getRange('F2').setFormula("=IFERROR(QUERY({'거래내역'!D2:D,'거래내역'!G2:G,'거래내역'!B2:B,'거래내역'!J2:J},\"select Col1, sum(Col2) where Col3='지출' and Col4='확정' and Col1 is not null group by Col1 label Col1 '사업·예산항목', sum(Col2) '집행액'\",0),\"\")");
    m.getRange('H2').setValue('예산액'); m.getRange('I2').setValue('집행률');
    m.getRange('H3').setFormula("=ARRAYFORMULA(IF(F3:F=\"\",,SUMIFS('예산'!D2:D,'예산'!B2:B,F3:F,'예산'!A2:A,YEAR(TODAY()))))");
    m.getRange('I3').setFormula("=ARRAYFORMULA(IF((F3:F=\"\")+(H3:H=0),,G3:G/H3:H))");
    m.getRange('I3:I').setNumberFormat('0.0%'); m.getRange('B:D').setNumberFormat('#,##0'); m.getRange('G:H').setNumberFormat('#,##0');
  }
}
function secSheet_(name) { var ss = secBook_(); var sh = ss.getSheetByName(name); if (!sh) { secEnsureTabs_(ss); sh = ss.getSheetByName(name); } return sh; }
function secRows_(name) {
  var sh = secSheet_(name); var n = sh.getLastRow();
  if (n < 2) return { sh: sh, rows: [] };
  var w = SEC_TABS[name].length;
  return { sh: sh, rows: sh.getRange(2, 1, n - 1, w).getValues() };
}
function secDate_(v) {
  if (v instanceof Date) return v;
  var m = String(v || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  var d = new Date(v); if (isNaN(d.getTime())) throw new Error('날짜 형식 오류: ' + v); return d;
}
function secAmount_(v) { var n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')); if (!(n > 0)) throw new Error('금액 오류: ' + v); return Math.round(n); }
function secRowId_(p, i) { return p + secFmt_(new Date(), 'yyMMddHHmmss') + '-' + Math.floor(Math.random() * 9000 + 1000) + (i == null ? '' : '-' + i); }

/* ── 실행 액션 ── */
var SEC_RUN = {
  'ledger.draft': function (p, c) { return secLedgerAppend_(p, c, '검토대기', 'AI'); },
  'ledger.add': function (p, c) { return secLedgerAppend_(p, c, '확정', '승인:' + c.who); },
  'ledger.commit': function (p, c) {
    var ids = (p.rowIds || []).map(String); if (!ids.length) throw new Error('rowIds가 필요합니다.');
    var d = secRows_('거래내역'), done = [], miss = [];
    ids.forEach(function (id) {
      var i = d.rows.findIndex(function (r) { return String(r[13]) === id; });
      if (i < 0) { miss.push(id); return; }
      if (Number(d.rows[i][6]) >= SEC_BIG && c.role !== '대표') throw new Error('100만원 이상 거래(' + id + ')는 대표 승인만 확정할 수 있습니다.');
    });
    ids.forEach(function (id) {
      var i = d.rows.findIndex(function (r) { return String(r[13]) === id; }); if (i < 0) return;
      d.sh.getRange(i + 2, 10, 1, 2).setValues([['확정', String(d.rows[i][10] || 'AI') + '→승인:' + c.who]]); done.push(id);
    });
    return { committed: done, missing: miss };
  },
  'consult.log': function (p, c) {
    secCheckPII_(p);
    var d = secRows_('상담기록');
    var map = { received: 0, channel: 1, customer: 2, contact: 3, type: 4, summary: 5, owner: 6, status: 7, nextDate: 8, threadId: 9 };
    if (p.rowId) {
      var i = d.rows.findIndex(function (r) { return String(r[11]) === String(p.rowId); });
      if (i < 0) throw new Error('상담 행 없음: ' + p.rowId);
      var row = d.rows[i].slice();
      Object.keys(map).forEach(function (k) { if (p[k] != null && p[k] !== '') row[map[k]] = (k === 'nextDate' || k === 'received') ? secDate_(p[k]) : String(p[k]).slice(0, 2000); });
      d.sh.getRange(i + 2, 1, 1, row.length).setValues([row]);
      return { rowId: p.rowId, updated: true };
    }
    var id = secRowId_('C');
    d.sh.appendRow([p.received ? secDate_(p.received) : new Date(), p.channel || '기타', p.customer || '', p.contact || '', p.type || '기타',
      String(p.summary || '').slice(0, 2000), p.owner || '', p.status || '접수', p.nextDate ? secDate_(p.nextDate) : '', p.threadId || '', c.briefId, id]);
    return { rowId: id, created: true };
  },
  'mail.draft': function (p, c) { var m = secMailArgs_(p, c, false); var dr = GmailApp.createDraft(m.to, m.subject, m.body, m.opt); return { draftId: dr.getId(), to: secMask_(m.to) }; },
  'mail.send': function (p, c) {
    var m = secMailArgs_(p, c, true); secMailQuota_(1);
    GmailApp.sendEmail(m.to, m.subject, m.body, m.opt);
    return { sent: true, to: secMask_(m.to), subject: m.subject };
  },
  'consult.reply': function (p, c) {
    if (!p.threadId) throw new Error('threadId가 필요합니다.');
    var body = String(p.body || ''); if (!body) throw new Error('답장 본문이 필요합니다.');
    secCheckPII_(body); secMoneyGate_(body, c); secMailQuota_(1);
    var th = GmailApp.getThreadById(String(p.threadId)); if (!th) throw new Error('메일 스레드를 찾을 수 없습니다.');
    th.reply(body);
    if (p.rowId) SEC_RUN['consult.log']({ rowId: p.rowId, status: '답변완료' }, c);
    return { replied: true, threadId: String(p.threadId) };
  },
  'calendar.create': function (p, c) {
    if (!p.title || !p.start) throw new Error('title, start가 필요합니다.');
    var s = secDate_(p.start), e = p.end ? secDate_(p.end) : new Date(s.getTime() + 3600000);
    var ev = CalendarApp.getDefaultCalendar().createEvent(String(p.title).slice(0, 200), s, e, { location: String(p.location || ''), description: String(p.description || '') + '\n(우리두리 AI 비서 · ' + c.briefId + ')' });
    return { eventId: ev.getId(), start: secFmt_(s, 'yyyy-MM-dd HH:mm') };
  },
  'calendar.delete': function (p, c) {
    var ev = CalendarApp.getDefaultCalendar().getEventById(String(p.eventId || '')); if (!ev) throw new Error('일정을 찾을 수 없습니다.');
    ev.deleteEvent(); return { deleted: true };
  }
};
function secLedgerAppend_(p, c, status, by) {
  var rows = Array.isArray(p.rows) ? p.rows.slice(0, 200) : []; if (!rows.length) throw new Error('rows가 필요합니다.');
  secCheckPII_(rows);
  var ids = [], vals = rows.map(function (r, i) {
    var type = String(r.type || r['구분'] || ''); if (type !== '수입' && type !== '지출') throw new Error('구분은 수입/지출이어야 합니다.');
    var amt = secAmount_(r.amount != null ? r.amount : r['금액']);
    if (status === '확정' && amt >= SEC_BIG && c.role !== '대표') throw new Error('100만원 이상 거래는 대표 승인만 확정할 수 있습니다.');
    var id = secRowId_('L', i); ids.push(id);
    return [secDate_(r.date || r['일자']), type, r.account || r['계정과목'] || '', r.budgetItem || r['사업·예산항목'] || '', r.vendor || r['거래처'] || '',
      (String(r.memo || r['적요'] || '') + v2Withholding_(r)).slice(0, 500), amt, r.method || r['결제수단'] || '', r.evidence || r['증빙'] || '', status, by, c.briefId, new Date(), id];
  });
  var sh = secSheet_('거래내역'); sh.getRange(sh.getLastRow() + 1, 1, vals.length, vals[0].length).setValues(vals);
  return { rowIds: ids, status: status, count: ids.length };
}
function secMoneyGate_(text, c) { if (/\d[\d,]*\s*(만\s*)?원|₩\s*\d/.test(String(text)) && c.role !== '대표') throw new Error('금액이 들어간 메일은 대표 승인만 보낼 수 있습니다.'); }
function secMailArgs_(p, c, sending) {
  var list = [].concat(p.to || []).join(',').split(/[,;\s]+/).filter(Boolean);
  var cc = [].concat(p.cc || []).join(',').split(/[,;\s]+/).filter(Boolean);
  if (!list.length) throw new Error('받는 사람이 필요합니다.');
  if (list.length + cc.length > SEC_MAIL_TO) throw new Error('수신자 ' + SEC_MAIL_TO + '명 초과 — 대량 발송은 사람이 직접 해 주세요.');
  list.concat(cc).forEach(function (a) { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) throw new Error('메일 주소 오류: ' + a); });
  var subject = String(p.subject || '').slice(0, 200), body = String(p.body || '');
  if (!subject || !body) throw new Error('제목과 본문이 필요합니다.');
  secCheckPII_(subject + '\n' + body);
  if (sending) secMoneyGate_(subject + '\n' + body, c);
  var opt = { name: String(p.fromName || '우리두리사회적협동조합') }; if (cc.length) opt.cc = cc.join(',');
  return { to: list.join(','), subject: subject, body: body, opt: opt };
}
function secMailQuota_(n) {
  var k = 'SEC_MAIL_' + secFmt_(new Date(), 'yyyyMMdd'); var used = Number(rProps_()[k] || 0);
  if (used + n > SEC_MAIL_DAY) throw new Error('오늘 메일 발송 한도(' + SEC_MAIL_DAY + '통)를 넘었습니다.');
  rSetProp_(k, String(used + n));
}

/* ── 실행기 ── */
function secLog_(briefId, n, action, gate, who, status, detail) {
  try { secSheet_('실행기록').appendRow([new Date(), briefId, n, action, gate, who, status, String(detail || '').slice(0, 500)]); } catch (e) { /* 기록 실패는 무시 */ }
}
function secExec_(req, mode, now) {
  var briefId = rId_({ id: req.briefId });
  var steps = Array.isArray(req.steps) ? req.steps.slice(0, 20) : [];
  if (!steps.length) throw new Error('steps가 필요합니다.');
  var who = 'server', role = '';
  if (mode === 'approve') {
    var ak = rProps_()['APPROVE_KEY'];
    if (ak && String(req.approveKey || '') !== ak) return { ok: false, error: 'approve-key' };
    var a = req.approvedBy || {}; role = String(a.role || '');
    if (role !== '대표' && role !== '관리자') return { ok: false, error: '승인은 대표·관리자만 할 수 있습니다.' };
    who = role + (a.name ? '(' + String(a.name).slice(0, 20) + ')' : '');
  }
  var ex = rGet_('exec', briefId);
  var rec = (ex && ex.data) || { briefId: briefId, steps: {}, createdAt: now };
  var results = [];
  steps.forEach(function (st) {
    var n = String(st.n != null ? st.n : results.length + 1), action = String(st.action || ''), gate = SEC_GATE[action] || V2_GATE[action];
    var r = { n: n, action: action, gate: gate || 'unknown', at: now };
    var prev = rec.steps[n];
    if (prev && prev.status === 'done' && prev.action === action) { r.status = 'done'; r.duplicate = true; r.result = prev.result; results.push(r); return; }
    if (!gate) { r.status = 'failed'; r.error = '알 수 없는 action'; }
    else if (gate === 'human') { r.status = 'rejected'; r.error = '사람이 직접 하는 단계입니다(AI 실행 불가).'; }
    else if (gate === 'server' || gate === 'dms') { r.status = 'skipped'; r.note = gate === 'server' ? '서버 부서가 처리하는 단계' : 'DMS SNS 봇이 처리하는 단계'; }
    else if (mode === 'auto' && gate !== 'auto' && !(gate === 'approve' && (r.rule = v2RuleMatch_(action, st.params || {})))) { r.status = 'rejected'; r.error = '승인 필요 단계 — DMS에서 대표·관리자 승인으로만 실행됩니다.'; }
    else {
      var whoX = r.rule ? '자동승인(' + r.rule + ')' : who;
      try { r.result = (SEC_RUN[action] || V2_RUN[action])(st.params || {}, { briefId: briefId, who: whoX, role: r.rule ? '' : role, n: n }); r.status = 'done'; }
      catch (e) { r.status = 'failed'; r.error = String((e && e.message) || e).slice(0, 300); }
    }
    r.by = r.rule ? '자동승인(' + r.rule + ')' : who;
    if (r.status !== 'skipped') rec.steps[n] = r;
    secLog_(briefId, n, action, r.gate, who, r.status, r.error || JSON.stringify(r.result || r.note || ''));
    results.push(r);
  });
  rec.updatedAt = now; rMeta_(rec).updatedAt = now;
  rPut_('exec', briefId, rec, ex);
  v2BriefSync_(briefId, results);
  return { ok: true, briefId: briefId, results: results };
}

/* ── 분석 데이터 ── */
function secData_(req) {
  var parts = Array.isArray(req.parts) && req.parts.length ? req.parts : ['ledger', 'budget', 'consult', 'sns'];
  var months = Math.max(1, Math.min(24, Number(req.months) || 3));
  var out = { ok: true, generatedAt: rNow_(), months: months, bookId: secBook_().getId() };
  var now = new Date(), from = new Date(now.getFullYear(), now.getMonth() - months + 1, 1);
  if (parts.indexOf('ledger') >= 0 || parts.indexOf('budget') >= 0) {
    var L = secRows_('거래내역').rows, mm = {}, acc = {}, items = {}, pending = 0, unproven = 0, recent = [];
    L.forEach(function (r) {
      if (!r[0]) return; var d = r[0] instanceof Date ? r[0] : secDate_(r[0]);
      var st = String(r[9]), type = String(r[1]), amt = Number(r[6]) || 0;
      if (st === '검토대기') pending++;
      if (st !== '확정') return;
      if (type === '지출' && !String(r[8]).trim()) unproven++;
      if (type === '지출' && d.getFullYear() === now.getFullYear()) { var it = String(r[3] || '(미지정)'); items[it] = (items[it] || 0) + amt; }
      if (d < from) return;
      var k = secFmt_(d, 'yyyy-MM'); mm[k] = mm[k] || { month: k, income: 0, expense: 0 };
      if (type === '수입') mm[k].income += amt; else mm[k].expense += amt;
      var a = String(r[2] || '(미지정)'); acc[a] = acc[a] || { account: a, income: 0, expense: 0 }; acc[a][type === '수입' ? 'income' : 'expense'] += amt;
    });
    L.slice(-20).forEach(function (r) {
      if (!r[0]) return;
      recent.push({ date: r[0] instanceof Date ? secFmt_(r[0], 'yyyy-MM-dd') : String(r[0]), type: r[1], account: r[2], budgetItem: r[3], vendor: secMask_(r[4]), memo: secMask_(r[5]), amount: Number(r[6]) || 0, evidence: r[8] ? 'Y' : '', status: r[9], rowId: r[13] });
    });
    var B = secRows_('예산').rows, bud = {};
    B.forEach(function (r) { if (Number(r[0]) === now.getFullYear() && r[1]) bud[String(r[1])] = (bud[String(r[1])] || 0) + (Number(r[3]) || 0); });
    var budget = Object.keys(Object.assign({}, bud, items)).map(function (k) { var b = bud[k] || 0, s = items[k] || 0; return { item: k, budget: b, spent: s, rate: b ? Math.round(s / b * 1000) / 10 : null }; });
    var ms = Object.keys(mm).sort().map(function (k) { mm[k].net = mm[k].income - mm[k].expense; return mm[k]; });
    out.ledger = { months: ms, byAccount: Object.keys(acc).map(function (k) { return acc[k]; }), pending: pending, unproven: unproven, rows: L.length, recent: recent };
    out.budget = { year: now.getFullYear(), items: budget };
  }
  if (parts.indexOf('consult') >= 0) {
    var C = secRows_('상담기록').rows, counts = {}, open = [];
    C.forEach(function (r) {
      var st = String(r[7] || '접수'); counts[st] = (counts[st] || 0) + 1;
      if (st !== '종결' && st !== '답변완료') open.push({ received: r[0] instanceof Date ? secFmt_(r[0], 'yyyy-MM-dd HH:mm') : String(r[0]), channel: r[1], customer: secMask_(r[2]), contact: secMask_(r[3]), type: r[4], summary: secMask_(String(r[5]).slice(0, 300)), owner: r[6], status: st, nextDate: r[8] instanceof Date ? secFmt_(r[8], 'yyyy-MM-dd') : String(r[8] || ''), threadId: r[9], rowId: r[11] });
    });
    out.consult = { total: C.length, counts: counts, open: open.slice(-30) };
  }
  if (parts.indexOf('sns') >= 0) {
    var inb = rList_('inbox').filter(function (x) { return rMeta_(x.data).state !== 'imported'; });
    out.sns = { inboxPending: inb.filter(function (x) { return /sns/i.test(String(x.data.type || x.data.kind || x.data.dept || x.data.id || '')); }).length, inboxPendingAll: inb.length };
  }
  return out;
}

/* ── 상담 메일 접수 (10분 트리거) ── */
function secLabel_(name) { return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); }
function secGuessType_(s) {
  if (/수강|수업|교실|프로그램|등록|신청/.test(s)) return '수강문의';
  if (/대관|장소|공간/.test(s)) return '대관';
  if (/협력|제휴|협약|후원|강사/.test(s)) return '협력';
  if (/불편|민원|환불|항의/.test(s)) return '민원';
  return '기타';
}
function secIntake_() {
  var lab = secLabel_(SEC_LABEL), done = secLabel_(SEC_LABEL_DONE);
  var threads = lab.getThreads(0, 20), made = [];
  threads.forEach(function (th) {
    if (th.getLabels().some(function (l) { return l.getName() === SEC_LABEL_DONE; })) return;
    var msgs = th.getMessages(), m = msgs[msgs.length - 1], first = msgs[0];
    var from = first.getFrom(), em = (from.match(/<([^>]+)>/) || [0, from])[1], nm = from.replace(/<[^>]*>/, '').replace(/"/g, '').trim() || em;
    var subj = th.getFirstMessageSubject() || '(제목 없음)', body = secRedact_(m.getPlainBody()).slice(0, 3000);
    var now = rNow_(), c = { briefId: '', who: 'intake', role: '' };
    var row = SEC_RUN['consult.log']({ received: secFmt_(first.getDate(), 'yyyy-MM-dd HH:mm'), channel: '메일', customer: nm, contact: em, type: secGuessType_(subj + ' ' + body), summary: secRedact_(subj + ' — ' + body.replace(/\s+/g, ' ').slice(0, 300)), status: '접수', threadId: th.getId() }, c);
    var id = ('consult-' + th.getId()).replace(/[^\w.-]/g, '').slice(0, 80);
    var r = rEnqueue_({ id: id, command: '상담 응대: ' + subj, domain: 'consult', content: '보낸 사람: ' + nm + ' <' + secMask_(em) + '>\n제목: ' + subj + '\n\n' + body,
      consult: { rowId: row.rowId, threadId: th.getId(), channel: '메일' }, from: 'gmail-intake', createdAt: now }, now);
    th.addLabel(done);
    made.push({ id: id, rowId: row.rowId, dispatch: r.dispatch || '' });
  });
  return { ok: true, intake: made.length, items: made };
}
/** 시간 트리거용(10분) */
function relayConsultIntake() {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try { var r = secIntake_(); if (r.intake) Logger.log('상담 접수 ' + r.intake + '건'); return r; } finally { lock.releaseLock(); }
}
/** 편집기에서 1회: 회계장부·라벨·승인 키·트리거 준비 (승인 키는 처음 1번만 생성) */
function setupSecretary() {
  var ss = secBook_(); secEnsureTabs_(ss);
  secLabel_(SEC_LABEL); secLabel_(SEC_LABEL_DONE);
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'relayConsultIntake') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('relayConsultIntake').timeBased().everyMinutes(10).create();
  if (!rProps_()['APPROVE_KEY']) rSetProp_('APPROVE_KEY', Utilities.getUuid().replace(/-/g, ''));
  CalendarApp.getDefaultCalendar();
  Logger.log('회계장부: ' + ss.getUrl());
  Logger.log('승인 키(DMS AI 비서 설정에 입력): ' + rProps_()['APPROVE_KEY']);
}

function sec_(req, now) {
  switch (req.action) {
    case 'relay_exec': return secExec_(req, 'approve', now);
    case 'relay_exec_auto': return secExec_(req, 'auto', now);
    case 'relay_exec_status': {
      var ex = rGet_('exec', rId_({ id: req.briefId }));
      return { ok: true, briefId: String(req.briefId), steps: ex && ex.data ? ex.data.steps : {}, updatedAt: ex && ex.data ? ex.data.updatedAt : null };
    }
    case 'relay_data': return secData_(req);
    case 'relay_consult_intake': return secIntake_();
    case 'relay_exec_cleanup': {
      // 시험 정리용: briefId 로 만든 장부·상담 행과 실행 기록 삭제 (승인 키 필요)
      var ak = rProps_()['APPROVE_KEY']; if (ak && String(req.approveKey || '') !== ak) return { ok: false, error: 'approve-key' };
      var bid = rId_({ id: req.briefId }), del = 0;
      [['거래내역', 11], ['상담기록', 10]].forEach(function (t) {
        var d = secRows_(t[0]);
        for (var i = d.rows.length - 1; i >= 0; i--) if (String(d.rows[i][t[1]]) === bid || (req.rowIds || []).indexOf(String(d.rows[i][t[0] === '거래내역' ? 13 : 11])) >= 0) { d.sh.deleteRow(i + 2); del++; }
      });
      var e2 = rGet_('exec', bid); if (e2) e2.file.setTrashed(true);
      return { ok: true, deletedRows: del, execTrashed: !!e2 };
    }
    default: return { ok: false, error: 'unknown action' };
  }
}


/* ───────────── 회계 키트 자료 창구 · _server/AI-SECRETARY.md 8절 ─────────────
 * 드라이브: 우리두리 DMS/우리두리 회계/받은자료/YYYY-MM/(메일/)  ·  우리두리 DMS/우리두리 회계/마감/YYYY-MM/
 * relay_acct_collect · relay_acct_files · relay_acct_put · relay_acct_folder · relay_acct_setup (모두 relay 키)
 * 파일 내용은 저장만 하고 로그·시트에 남기지 않음(수집 기록엔 메시지 id·보낸 도메인·파일 수만). */
var ACCT_ROOT = '우리두리 회계', ACCT_IN = '받은자료', ACCT_OUT = '마감', ACCT_MAIL = '메일';
var ACCT_LOG_TAB = '회계수집', ACCT_LOG_HEAD = ['메시지ID', '월', '저장시각', '받은날짜', '보낸곳', '파일수', '상태', '사유'];
var ACCT_FILE_MAX = 10 * 1024 * 1024, ACCT_PAGE_MAX = 25 * 1024 * 1024, ACCT_TIME_MAX = 270000;
var ACCT_Q = '(영수증 OR 세금계산서 OR 전자계산서 OR "카드 승인" OR 승인내역 OR 결제 OR receipt OR invoice)';
var ACCT_SAVE_EXT = /\.(pdf|png|jpe?g|gif|webp|heic|tiff?|xlsx?|csv|xml|hwpx?|docx?|zip|txt|eml|html?)$/i;
var ACCT_DANGER_EXT = /\.(exe|scr|js|vbs|bat|cmd|msi|jar|apk|lnk|iso|com|ps1)$/i;

function acctMonth_(m) {
  m = String(m || secFmt_(new Date(), 'yyyy-MM'));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new Error('month 형식 오류(YYYY-MM)');
  return m;
}
function acctSub_(parent, name) { var it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); }
function acctRoot_() { return relayFolderCached_('acct_root', function () { return acctSub_(folder_(), ACCT_ROOT); }); }
function acctInDir_(m, mail) { var d = acctSub_(acctSub_(acctRoot_(), ACCT_IN), m); return mail ? acctSub_(d, ACCT_MAIL) : d; }
function acctOutDir_(m) { return acctSub_(acctSub_(acctRoot_(), ACCT_OUT), m); }
function acctSafeName_(s) { return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file'; }

function acctLogSheet_() {
  var ss = secBook_(), sh = ss.getSheetByName(ACCT_LOG_TAB);
  if (!sh) { sh = ss.insertSheet(ACCT_LOG_TAB); sh.getRange(1, 1, 1, ACCT_LOG_HEAD.length).setValues([ACCT_LOG_HEAD]).setFontWeight('bold').setBackground('#E2EFDA'); sh.setFrozenRows(1); }
  return sh;
}
function acctSeen_(sh) {
  var n = sh.getLastRow(), seen = {};
  if (n >= 2) sh.getRange(2, 1, n - 1, 1).getValues().forEach(function (r) { seen[String(r[0])] = 1; });
  return seen;
}
/** 피싱 의심: 카드번호·비밀번호 재입력 요구, 계정 정지 협박, 위험 첨부 */
function acctPhish_(text, atts) {
  var t = String(text || '');
  if (/(카드\s*번호|카드정보|CVC|CVV|유효\s*기간)[^\n]{0,30}(재\s*입력|다시\s*입력|입력해|입력하여|입력\s*바랍|확인해\s*주|업데이트)/i.test(t)) return '카드정보 재입력 요구';
  if (/(비밀번호|보안카드|OTP|인증서\s*암호)[^\n]{0,20}(입력|확인|변경)해/i.test(t)) return '비밀번호·보안정보 입력 요구';
  if (/(계정|카드|결제)[^\n]{0,15}(정지|잠금|해지)[^\n]{0,30}(링크|클릭|접속)/.test(t)) return '정지 협박 링크';
  for (var i = 0; i < (atts || []).length; i++) if (ACCT_DANGER_EXT.test(atts[i].getName() || '')) return '위험 첨부(' + atts[i].getName().split('.').pop() + ')';
  return '';
}
function acctMentions_(text, m) {
  var y = m.slice(0, 4), mo = Number(m.slice(5));
  var re = new RegExp('(' + y + '\\s*[.\\-/년]\\s*0?' + mo + '(\\D|$))|((^|\\D)' + mo + '\\s*월)');
  return re.test(String(text || ''));
}

/** Gmail 영수증 메일 → 받은자료/월/메일/. 해당 월 메일 저장, 다음 달 앞 7일 메일은 그 달을 언급할 때만. 메시지 id 전역 중복 방지 */
function acctCollect_(m, started) {
  m = acctMonth_(m); started = started || Date.now();
  var P = PropertiesService.getScriptProperties(), run = Number(P.getProperty('ACCT_COLLECT_RUN') || 0);
  if (run && Date.now() - run < 360000) return { ok: false, error: 'busy', month: m };
  P.setProperty('ACCT_COLLECT_RUN', String(Date.now()));
  try {
    var y = Number(m.slice(0, 4)), mo = Number(m.slice(5)) - 1;
    var start = new Date(y, mo, 1), end = new Date(y, mo + 1, 1), endPad = new Date(y, mo + 1, 8);
    var q = ACCT_Q + ' after:' + secFmt_(new Date(y, mo, 0), 'yyyy/MM/dd') + ' before:' + secFmt_(endPad, 'yyyy/MM/dd') + ' -in:drafts -in:chats -in:spam -in:trash';
    var sh = acctLogSheet_(), seen = acctSeen_(sh), dir = null, saved = 0, files = 0, skipped = [], rows = [], partial = false;
    var withAtt = [], noAtt = [];
    [q + ' has:attachment', q + ' -has:attachment'].forEach(function (qq, k) {
      for (var off = 0; off < 300; off += 100) { var th = GmailApp.search(qq, off, 100); (k ? noAtt : withAtt).push.apply(k ? noAtt : withAtt, th); if (th.length < 100) break; }
    });
    var threads = withAtt.concat(noAtt), doneIds = {};
    for (var ti = 0; ti < threads.length; ti++) {
      if (Date.now() - started > ACCT_TIME_MAX) { partial = true; break; }
      var msgs = threads[ti].getMessages();
      for (var mi = 0; mi < msgs.length; mi++) {
        var msg = msgs[mi], id = msg.getId();
        if (seen[id] || doneIds[id]) continue; doneIds[id] = 1;
        var d = msg.getDate(); if (d < start || d >= endPad) continue;
        var subj = msg.getSubject() || '', body = msg.getPlainBody() || '', text = subj + '\n' + body;
        if (!/(영수증|세금계산서|전자계산서|계산서|승인|결제|청구|receipt|invoice)/i.test(text)) continue;
        if (d >= end && !acctMentions_(text, m)) continue;
        var from = msg.getFrom(), dom = ((from.match(/@([\w.-]+)/) || [0, '알수없음'])[1]).toLowerCase();
        var atts = msg.getAttachments({ includeInlineImages: false, includeAttachments: true });
        var ph = acctPhish_(text, atts), when = secFmt_(d, 'yyyy-MM-dd HH:mm');
        if (ph) { skipped.push({ id: id, reason: '피싱 의심: ' + ph }); rows.push([id, m, rNow_(), when, dom, 0, '건너뜀', '피싱 의심: ' + ph]); seen[id] = 1; continue; }
        var keep = atts.filter(function (a) { return ACCT_SAVE_EXT.test(a.getName() || '') || /^(application\/pdf|image\/)/.test(a.getContentType() || ''); });
        var prefix = secFmt_(d, 'yyyyMMdd') + '_' + acctSafeName_(dom.replace(/^(mail|email|noreply|no-reply|help|service)\./, '')).slice(0, 30) + '_' + id.slice(-8) + '_';
        dir = dir || acctInDir_(m, true);
        var n = 0;
        keep.forEach(function (a, i) {
          var nm = acctSafeName_(a.getName() || ('첨부' + (i + 1)));
          dir.createFile(a.copyBlob().setName(prefix + nm)); n++;
        });
        if (!n) {
          if (!/(\d[\d,]*\s*원|₩\s*\d|KRW|\$\s*\d|금액|합계|total)/i.test(text)) { rows.push([id, m, rNow_(), when, dom, 0, '건너뜀', '금액 없음']); seen[id] = 1; continue; }
          var html = '<!doctype html><meta charset="utf-8"><title>' + acctEsc_(subj) + '</title>'
            + '<p style="font:12px sans-serif;color:#555">받은 날짜: ' + when + ' · 보낸 곳: ' + acctEsc_(dom) + ' · 제목: ' + acctEsc_(subj) + '</p><hr>'
            + (msg.getBody() || ('<pre>' + acctEsc_(body) + '</pre>'));
          dir.createFile(Utilities.newBlob(html, 'text/html', prefix + '본문.html')); n = 1;
        }
        saved++; files += n; seen[id] = 1;
        rows.push([id, m, rNow_(), when, dom, n, '저장', '']);
      }
    }
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, ACCT_LOG_HEAD.length).setValues(rows);
    return { ok: true, month: m, saved: saved, files: files, skipped: skipped.length, skippedItems: skipped.slice(0, 20), partial: partial, folder: dir ? dir.getUrl() : acctInDir_(m, true).getUrl() };
  } finally { P.deleteProperty('ACCT_COLLECT_RUN'); }
}
function acctEsc_(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

/** 받은자료/월 파일(하위 폴더 포함) → base64. cursor = 다음 시작 번호. 파일당 10MB, 한 응답 약 25MB */
function acctFiles_(req) {
  var m = acctMonth_(req.month), root = acctInDir_(m, false), list = [];
  (function walk(f, p) {
    var it = f.getFiles(); while (it.hasNext()) { var x = it.next(); if (!x.isTrashed()) list.push({ f: x, path: p + x.getName() }); }
    var sub = f.getFolders(); while (sub.hasNext()) { var s = sub.next(); walk(s, p + s.getName() + '/'); }
  })(root, '');
  list.sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
  var i = Math.max(0, Number(req.cursor || 0)), out = [], bytes = 0, listOnly = !!req.listOnly;
  for (; i < list.length; i++) {
    var x = list[i].f, size = x.getSize(), mime = x.getMimeType();
    var item = { path: list[i].path, name: x.getName(), id: x.getId(), mime: mime, size: size, updated: x.getLastUpdated().toISOString() };
    if (!listOnly) {
      if (/^application\/vnd\.google-apps\./.test(mime)) item.skipped = 'google-doc';
      else if (size > ACCT_FILE_MAX) item.skipped = 'too-large';
      else {
        if (out.length && bytes + size > ACCT_PAGE_MAX) break;
        item.b64 = Utilities.base64Encode(x.getBlob().getBytes()); bytes += size;
      }
    }
    out.push(item);
  }
  return { ok: true, month: m, total: list.length, files: out, next: i < list.length ? i : null, bytes: bytes, folder: root.getUrl() };
}

/** 마감/월 폴더에 저장(같은 이름은 휴지통 후 새로) */
function acctPut_(req) {
  var m = acctMonth_(req.month), name = acctSafeName_(req.name);
  if (!req.base64 && req.base64 !== '') throw new Error('base64 없음');
  if (ACCT_DANGER_EXT.test(name)) throw new Error('저장할 수 없는 파일 형식');
  var dir = acctOutDir_(m), it = dir.getFilesByName(name), replaced = 0;
  while (it.hasNext()) { it.next().setTrashed(true); replaced++; }
  var bytes = Utilities.base64Decode(String(req.base64));
  var f = dir.createFile(Utilities.newBlob(bytes, String(req.mime || 'application/octet-stream'), name));
  return { ok: true, month: m, name: name, id: f.getId(), url: f.getUrl(), size: bytes.length, replaced: replaced };
}

function acctFolder_(req) {
  var m = acctMonth_(req.month), a = acctInDir_(m, false), mail = acctInDir_(m, true), b = acctOutDir_(m);
  return { ok: true, month: m, inbox: { url: a.getUrl(), id: a.getId() }, mail: { url: mail.getUrl(), id: mail.getId() }, close: { url: b.getUrl(), id: b.getId() }, root: { url: acctRoot_().getUrl() } };
}

/** 매일 07:00 KST: 지난달 → 이번 달 순으로 영수증 메일 수집 */
function acctCollectDaily() {
  var t0 = Date.now(), now = new Date(), cur = secFmt_(now, 'yyyy-MM'), prev = secFmt_(new Date(now.getFullYear(), now.getMonth() - 1, 1), 'yyyy-MM');
  var r1 = acctCollect_(prev, t0); Utilities.sleep(10);
  var r2 = (Date.now() - t0 < ACCT_TIME_MAX) ? (function () { PropertiesService.getScriptProperties().deleteProperty('ACCT_COLLECT_RUN'); return acctCollect_(cur, t0); })() : { partial: true };
  Logger.log('영수증 수집 ' + prev + ': ' + (r1.saved || 0) + '건, ' + cur + ': ' + (r2.saved || 0) + '건');
}
function acctSetup_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'acctCollectDaily') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('acctCollectDaily').timeBased().atHour(7).nearMinute(0).everyDays(1).inTimezone('Asia/Seoul').create();
  acctLogSheet_();
  var f = acctFolder_({});
  return { ok: true, trigger: 'acctCollectDaily 07:00 KST', root: f.root, month: f.month };
}
/** 편집기에서 1회 실행해도 됨 */
function setupAcct() { Logger.log(JSON.stringify(acctSetup_())); }

function acct_(req) {
  switch (req.action) {
    case 'relay_acct_collect': return acctCollect_(req.month);
    case 'relay_acct_files': return acctFiles_(req);
    case 'relay_acct_put': return acctPut_(req);
    case 'relay_acct_folder': return acctFolder_(req);
    case 'relay_acct_setup': return acctSetup_();
    default: return { ok: false, error: 'unknown action' };
  }
}


/* ================================================================
 * relay_fetch_url — 링크 분석 (키 필요, 결과 저장 안 함, 본문 로그 금지)
 * 입력 {url, maxChars(기본 40000)} → {ok,url,finalUrl,status,kind,title,description,siteName,image,author,publishedAt,lang,text,truncated,headings,links,tables,needsLogin,note}
 * ================================================================ */
var FETCH_DAY = 500, FETCH_MAX_BYTES = 10 * 1024 * 1024, FETCH_MAX_HOPS = 5;
var FETCH_UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var FETCH_UA_BOT = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

function fetchUrl_(req) {
  var url = String(req.url || '').trim();
  if (/[^\x00-\x7F]/.test(url)) { try { url = encodeURI(decodeURI(url)); } catch (e) { url = encodeURI(url); } }
  var maxChars = Math.min(Math.max(Number(req.maxChars) || 40000, 1000), 200000);
  var bad = fetchCheckUrl_(url);
  if (bad) return { ok: false, error: bad, url: url };
  var props = PropertiesService.getScriptProperties();
  var dk = 'FETCH_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
  var used = Number(props.getProperty(dk) || 0);
  if (used >= FETCH_DAY) return { ok: false, error: '오늘 링크 분석 한도(' + FETCH_DAY + '회)를 넘었습니다.', url: url };
  props.setProperty(dk, String(used + 1));

  var host = fetchHost_(url);
  var social = /(^|\.)(threads\.(com|net)|instagram\.com|facebook\.com|fb\.com)$/.test(host);
  var yt = fetchYtId_(url);
  if (yt) return fetchYoutube_(url, yt, maxChars);

  var r = fetchRaw_(url, social ? FETCH_UA_BOT : FETCH_UA_DESKTOP);
  if (r.error) return { ok: false, error: r.error, url: url, finalUrl: r.finalUrl || url, status: r.status || 0 };
  if (social && r.status >= 400) { var r2 = fetchRaw_(url, FETCH_UA_DESKTOP); if (!r2.error && r2.status < 400) r = r2; }
  var ct = String(r.contentType || '').toLowerCase();
  var base = { ok: r.status < 400, url: url, finalUrl: r.finalUrl, status: r.status };
  if (r.tooBig) return fetchMerge_(base, { kind: 'other', note: '파일이 10MB를 넘어 읽지 않았습니다.' });

  if (ct.indexOf('application/pdf') >= 0 || /\.pdf(\?|$)/i.test(r.finalUrl)) return fetchMerge_(base, fetchPdf_(r.blob, r.finalUrl, maxChars));
  if (ct.indexOf('image/') === 0) return fetchMerge_(base, { kind: 'image', title: fetchFileName_(r.finalUrl), text: '', note: '이미지 링크입니다. 글자가 필요하면 DMS에 이미지로 올려 주세요.' });
  var body = r.blob.getDataAsString(fetchCharset_(ct, r.blob));
  if (ct.indexOf('json') >= 0) {
    var pretty = body; try { pretty = JSON.stringify(JSON.parse(body), null, 1); } catch (e) { }
    return fetchMerge_(base, fetchCut_({ kind: 'json', title: fetchFileName_(r.finalUrl), text: pretty }, maxChars));
  }
  if (ct.indexOf('html') < 0 && ct.indexOf('xml') < 0 && !/^\s*</.test(body)) {
    if (ct.indexOf('text/') === 0 || !ct) return fetchMerge_(base, fetchCut_({ kind: 'text', title: fetchFileName_(r.finalUrl), text: body }, maxChars));
    return fetchMerge_(base, { kind: 'other', title: fetchFileName_(r.finalUrl), text: '', note: '지원하지 않는 형식입니다: ' + ct });
  }
  var out = fetchHtml_(body.slice(0, 3000000), r.finalUrl, maxChars);
  if (/(^|\.)threads\.(com|net)$/.test(host)) fetchThreads_(out, body);
  else if (social) { out.needsLogin = true; out.note = '로그인이 필요한 SNS라 공개된 미리보기 글만 읽었습니다.'; }
  else if (out.needsLogin && !out.note) out.note = '로그인 화면이거나 본문이 비어 있습니다. 내용을 복사해 붙여 넣거나 캡처 이미지로 올려 주세요.';
  return fetchMerge_(base, out);
}

function fetchMerge_(a, b) { for (var k in b) a[k] = b[k]; return a; }

function fetchCheckUrl_(url) {
  if (!/^https?:\/\//i.test(url)) return 'http/https 링크만 분석할 수 있습니다.';
  var h = fetchHost_(url);
  if (!h) return '링크 주소를 읽을 수 없습니다.';
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost|metadata\.google\.internal)$/.test(h)) return '내부 주소는 분석할 수 없습니다.';
  if (/^\[?(::1|fc|fd|fe80)/i.test(h)) return '내부 주소는 분석할 수 없습니다.';
  var m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    var a = +m[1], b = +m[2];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return '사설·내부 IP는 분석할 수 없습니다.';
  }
  return '';
}
function fetchHost_(url) { var m = String(url).match(/^https?:\/\/(?:[^@\/?#]*@)?(\[[^\]]+\]|[^:\/?#]+)/i); return m ? m[1].toLowerCase() : ''; }
function fetchFileName_(u) { return decodeURIComponent((String(u).split(/[?#]/)[0].split('/').pop() || u)).slice(0, 200); }

function fetchRaw_(url, ua) {
  var cur = url, res = null;
  for (var hop = 0; hop <= FETCH_MAX_HOPS; hop++) {
    var bad = fetchCheckUrl_(cur);
    if (bad) return { error: bad, finalUrl: cur };
    try {
      res = UrlFetchApp.fetch(cur, {
        followRedirects: false, muteHttpExceptions: true, validateHttpsCertificates: true,
        headers: { 'User-Agent': ua, 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.7', 'Accept': 'text/html,application/xhtml+xml,application/pdf,application/json;q=0.9,*/*;q=0.8' }
      });
    } catch (e) { return { error: '링크를 열 수 없습니다: ' + String(e.message || e).slice(0, 160), finalUrl: cur }; }
    var code = res.getResponseCode();
    if (code >= 300 && code < 400) {
      var hd = res.getHeaders(), loc = hd.Location || hd.location;
      if (!loc) break;
      cur = fetchAbs_(String(loc), cur);
      continue;
    }
    var hdrs = res.getHeaders(), ct = hdrs['Content-Type'] || hdrs['content-type'] || '';
    var blob = res.getBlob(), size = blob.getBytes().length;
    return { status: code, finalUrl: cur, contentType: String(ct), blob: blob, tooBig: size > FETCH_MAX_BYTES };
  }
  return { error: '리다이렉트가 너무 많습니다.', finalUrl: cur };
}

function fetchCharset_(ct, blob) {
  var m = String(ct).match(/charset=([\w-]+)/i);
  if (m) return /euc-?kr|ks_c_5601|cp949/i.test(m[1]) ? 'EUC-KR' : m[1];
  var head = blob.getDataAsString('ISO-8859-1').slice(0, 3000);
  var m2 = head.match(/<meta[^>]+charset=["']?([\w-]+)/i);
  if (m2 && /euc-?kr|ks_c_5601|cp949/i.test(m2[1])) return 'EUC-KR';
  return 'UTF-8';
}

function fetchAbs_(href, base) {
  href = String(href || '').trim();
  if (/^https?:\/\//i.test(href)) return href;
  if (/^\/\//.test(href)) return base.split(':')[0] + ':' + href;
  var origin = (base.match(/^https?:\/\/[^\/?#]+/i) || [''])[0];
  if (href.charAt(0) === '/') return origin + href;
  var dir = base.split(/[?#]/)[0].replace(/[^\/]*$/, '');
  return dir + href;
}

function fetchDecode_(s) {
  return String(s || '').replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); })
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&middot;/g, '·').replace(/&amp;/g, '&');
}
function fetchStrip_(s) { return fetchDecode_(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }

function fetchMeta_(html) {
  var meta = {}, re = /<meta\s+([^>]+?)\/?>/gi, m;
  while ((m = re.exec(html))) {
    var attrs = {}, ar = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g, a;
    while ((a = ar.exec(m[1]))) attrs[a[1].toLowerCase()] = a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : a[5];
    var k = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (k && attrs.content !== undefined && meta[k] === undefined) meta[k] = fetchDecode_(attrs.content).trim();
  }
  return meta;
}

function fetchJsonLd_(html) {
  var out = [], re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, m;
  while ((m = re.exec(html))) {
    try {
      var j = JSON.parse(m[1].trim());
      (Array.isArray(j) ? j : [j]).forEach(function (x) { if (x && x['@graph']) out = out.concat(x['@graph']); else if (x) out.push(x); });
    } catch (e) { }
  }
  return out;
}
function fetchLdName_(v) { if (!v) return ''; if (Array.isArray(v)) return v.map(fetchLdName_).filter(String).join(', '); if (typeof v === 'object') return v.name || v.alternateName || ''; return String(v); }

function fetchHtml_(html, finalUrl, maxChars) {
  var meta = fetchMeta_(html), ld = fetchJsonLd_(html);
  var art = ld.filter(function (x) { return x && (x.headline || x.articleBody || x.text || x.description); })[0] || {};
  var titleTag = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  var lang = (html.match(/<html[^>]*\blang=["']?([\w-]+)/i) || [])[1] || '';

  var clean = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|form|select|button)\b[\s\S]*?<\/\1>/gi, ' ');
  // 표는 본문 정리 전에 뽑기
  var tables = [], tre = /<table\b[\s\S]*?<\/table>/gi, tm;
  while ((tm = tre.exec(clean)) && tables.length < 5) {
    var rows = [], rre = /<tr\b[\s\S]*?<\/tr>/gi, rm;
    while ((rm = rre.exec(tm[0])) && rows.length < 50) {
      var cells = [], cre = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi, cm;
      while ((cm = cre.exec(rm[0])) && cells.length < 20) cells.push(fetchStrip_(cm[1]).slice(0, 300));
      if (cells.length) rows.push(cells);
    }
    if (rows.length >= 2) tables.push(rows);
  }
  var headings = [], hre = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi, hm;
  while ((hm = hre.exec(clean)) && headings.length < 40) { var ht = fetchStrip_(hm[2]); if (ht) headings.push({ level: +hm[1], text: ht.slice(0, 200) }); }
  var links = [], seen = {}, lre = /<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, lm;
  while ((lm = lre.exec(clean)) && links.length < 30) {
    if (/^(javascript|mailto|tel):/i.test(lm[1])) continue;
    var href = fetchAbs_(fetchDecode_(lm[1]), finalUrl), lt = fetchStrip_(lm[2]);
    if (!lt || lt.length < 2 || seen[href]) continue;
    seen[href] = 1; links.push({ text: lt.slice(0, 120), url: href });
  }
  var main = clean.replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  var pick = (main.match(/<article\b[\s\S]*?<\/article>/i) || [])[0] || (main.match(/<main\b[\s\S]*?<\/main>/i) || [])[0] || '';
  var bodyHtml = (pick && fetchStrip_(pick).length > 400) ? pick : ((main.match(/<body\b[\s\S]*<\/body>/i) || [main])[0]);
  var text = bodyHtml
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|section|article|main|h[1-6]|tr|table|ul|ol|blockquote|pre|figure|figcaption|dd|dt|dl)\b[^>]*>/gi, '\n')
    .replace(/<\/t[hd]>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');
  text = fetchDecode_(text).split('\n').map(function (l) { return l.replace(/[ \t\u00a0]+/g, ' ').trim(); })
    .filter(function (l, i, arr) { return l && !(l === arr[i - 1]); }).join('\n').replace(/\n{3,}/g, '\n\n');
  if (art.articleBody && String(art.articleBody).length > text.length * 0.6) text = String(art.articleBody);

  var title = meta['og:title'] || meta['twitter:title'] || art.headline || fetchStrip_(titleTag || '') || '';
  var out = {
    kind: 'html', title: title.slice(0, 300),
    description: (meta['og:description'] || meta.description || meta['twitter:description'] || art.description || '').slice(0, 2000),
    siteName: meta['og:site_name'] || meta['application-name'] || fetchHost_(finalUrl),
    image: meta['og:image'] || meta['twitter:image'] || '',
    author: meta.author || meta['article:author'] || fetchLdName_(art.author) || '',
    publishedAt: meta['article:published_time'] || art.datePublished || meta.date || '',
    lang: lang, headings: headings, links: links, tables: tables, needsLogin: false, note: ''
  };
  fetchCut_(fetchMerge_(out, { text: text }), maxChars);
  var loginWall = /(로그인|log\s?in|sign\s?in)/i.test(title) && text.length < 1500;
  if (loginWall || (text.length < 200 && !out.description)) out.needsLogin = true;
  return out;
}

function fetchCut_(o, maxChars) {
  var t = String(o.text || '');
  o.truncated = t.length > maxChars;
  o.text = o.truncated ? t.slice(0, maxChars) : t;
  return o;
}

function fetchJsonStr_(s) { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } }

/** Threads 공개 게시물: og:description / JSON-LD / 내장 JSON의 caption.text */
function fetchThreads_(out, html) {
  var posts = [], re = /"caption":\{[^{}]*?"text":"((?:[^"\\]|\\.)*)"/g, m;
  while ((m = re.exec(html)) && posts.length < 10) { var t = fetchJsonStr_(m[1]); if (t && posts.indexOf(t) < 0) posts.push(t); }
  var main = posts[0] || out.description || '';
  var who = (out.title || '').replace(/\s*\|\s*Threads.*$/i, '');
  out.kind = 'html';
  out.siteName = 'Threads';
  if (main) out.text = main + (posts.length > 1 ? '\n\n[같은 페이지의 다른 글(참고, 이어지는 글이 아닐 수 있음)]\n' + posts.slice(1, 4).join('\n\n') : '');
  out.author = out.author || who.replace(/^.*?\(@?/, '@').replace(/\).*$/, '');
  out.needsLogin = true;
  out.note = 'Threads 공개 글만 읽었습니다. 조회수·좋아요·인사이트 수치는 로그인이 필요하니 인사이트 화면을 캡처 이미지로 올려 주세요.';
  out.links = (out.links || []).filter(function (l) { return !/threads\.(com|net)\/(login|legal|about)/.test(l.url); }).slice(0, 10);
  out.headings = [];
}

/** PDF → 구글 문서 변환(Drive REST, 기존 drive 권한) → 텍스트 → 임시 파일 삭제 */
function fetchPdf_(blob, finalUrl, maxChars) {
  var o = { kind: 'pdf', title: fetchFileName_(finalUrl), text: '', needsLogin: false, note: '' };
  var tmpId = null;
  try {
    var token = ScriptApp.getOAuthToken(), boundary = 'wdfetch' + Date.now();
    var meta = JSON.stringify({ name: '_tmp_linkpdf_' + Date.now(), mimeType: 'application/vnd.google-apps.document' });
    var pre = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n--' + boundary + '\r\nContent-Type: application/pdf\r\n\r\n';
    var post = '\r\n--' + boundary + '--';
    var payload = Utilities.newBlob(pre).getBytes().concat(blob.getBytes()).concat(Utilities.newBlob(post).getBytes());
    var up = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=ko&fields=id', {
      method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: payload,
      headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
    });
    if (up.getResponseCode() >= 300) throw new Error('변환 업로드 실패 HTTP ' + up.getResponseCode());
    tmpId = JSON.parse(up.getContentText()).id;
    var ex = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + tmpId + '/export?mimeType=text/plain', { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    if (ex.getResponseCode() >= 300) throw new Error('텍스트 내보내기 실패 HTTP ' + ex.getResponseCode());
    var text = ex.getContentText('UTF-8').replace(/\uFEFF/g, '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    var first = text.split('\n').filter(function (l) { return l.trim().length > 3; })[0];
    if (first && first.length < 120) o.title = first.trim();
    o.text = text;
    if (!text) o.note = 'PDF에서 글자를 찾지 못했습니다(스캔 이미지일 수 있음).';
  } catch (e) {
    o.note = 'PDF 글자 추출 실패: ' + String(e.message || e).slice(0, 160);
  } finally {
    if (tmpId) try { DriveApp.getFileById(tmpId).setTrashed(true); } catch (e2) { }
  }
  return fetchCut_(o, maxChars);
}

function fetchYtId_(url) {
  var m = String(url).match(/(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/i);
  return m ? m[1] : '';
}

/** YouTube: oEmbed + 시청 페이지의 자막 트랙(ko 우선) */
function fetchYoutube_(url, id, maxChars) {
  var o = { ok: true, url: url, finalUrl: 'https://www.youtube.com/watch?v=' + id, status: 200, kind: 'youtube', title: '', description: '', siteName: 'YouTube', image: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', author: '', publishedAt: '', lang: '', text: '', headings: [], links: [], tables: [], needsLogin: false, note: '' };
  try {
    var oe = UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(o.finalUrl), { muteHttpExceptions: true });
    if (oe.getResponseCode() === 200) { var j = JSON.parse(oe.getContentText()); o.title = j.title || ''; o.author = j.author_name || ''; }
  } catch (e) { }
  var notes = [];
  try {
    var pg = UrlFetchApp.fetch(o.finalUrl + '&hl=ko', { muteHttpExceptions: true, headers: { 'User-Agent': FETCH_UA_DESKTOP, 'Accept-Language': 'ko-KR,ko;q=0.9' } }).getContentText();
    var sd = pg.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
    if (sd) o.description = fetchJsonStr_(sd[1]).slice(0, 5000);
    var pd = pg.match(/"publishDate":"([^"]+)"/) || pg.match(/itemprop="datePublished" content="([^"]+)"/);
    if (pd) o.publishedAt = pd[1];
    if (!o.title) { var tt = pg.match(/<meta name="title" content="([^"]*)"/); if (tt) o.title = fetchDecode_(tt[1]); }
    var ctm = pg.match(/"captionTracks":(\[.*?\])/);
    if (ctm) {
      var tracks = JSON.parse(ctm[1]);
      var pick = tracks.filter(function (t) { return /^ko/.test(t.languageCode) && t.kind !== 'asr'; })[0] ||
        tracks.filter(function (t) { return /^ko/.test(t.languageCode); })[0] || tracks[0];
      if (pick && pick.baseUrl) {
        o.lang = pick.languageCode || '';
        var cap = UrlFetchApp.fetch(fetchDecode_(pick.baseUrl.replace(/\\u0026/g, '&')) + '&fmt=json3', { muteHttpExceptions: true, headers: { 'User-Agent': FETCH_UA_DESKTOP } });
        var txt = '';
        if (cap.getResponseCode() === 200 && cap.getContentText()) {
          try {
            var ev = JSON.parse(cap.getContentText()).events || [];
            txt = ev.map(function (e) { return (e.segs || []).map(function (s) { return s.utf8 || ''; }).join(''); }).join(' ').replace(/\s+/g, ' ').trim();
          } catch (e3) { }
        }
        if (txt) { o.text = txt; notes.push('자막(' + (pick.kind === 'asr' ? '자동 생성 ' : '') + (pick.languageCode || '') + ')을 읽었습니다.'); }
        else notes.push('자막 트랙은 있지만 내려받지 못했습니다(유튜브 차단). 설명란으로 대신합니다.');
      }
    } else if (!/ytInitialPlayerResponse/.test(pg) || /not a bot|봇이 아님|consent\.youtube/i.test(pg)) notes.push('유튜브가 구글 서버의 접근을 막아 제목·채널만 읽었습니다. 자막이 필요하면 클라우드 서버(학습연구소)나 자막 파일로 처리해 주세요.');
    else notes.push('공개 자막이 없어 설명란만 읽었습니다.');
  } catch (e) { notes.push('유튜브 페이지를 읽지 못했습니다: ' + String(e.message || e).slice(0, 120)); }
  if (!o.text) o.text = o.description;
  o.note = notes.join(' ');
  return fetchCut_(o, maxChars);
}
