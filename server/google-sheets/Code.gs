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
      default: return out_({ ok: false, error: 'unknown action' });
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
