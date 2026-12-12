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

function doGet() {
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

function relay_(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var now = rNow_();
    switch (req.action) {
      case 'relay_enqueue': {
        var r = req.request || {};
        var id = rId_(r);
        if (rGet_('requests', id)) return { ok: true, id: id, duplicate: true };
        rMeta_(r).state = 'queued'; r._relay.updatedAt = now;
        r._relay.dispatch = rDispatch_(id, false);
        rPut_('requests', id, r); rBump_('IN');
        return { ok: true, id: id, state: 'queued', dispatch: r._relay.dispatch };
      }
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
          var id = rId_(t); var ex = rGet_('inbox', id);
          if (ex && ex.data && rMeta_(ex.data).state === 'imported') { skipped++; return; }
          rMeta_(t).state = 'pending'; t._relay.updatedAt = now; rPut_('inbox', id, t, ex); ni++;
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
      default: return { ok: false, error: 'unknown action' };
    }
  } finally {
    lock.releaseLock();
  }
}
