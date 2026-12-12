/* =========================================================================
 * 우리두리사회적협동조합 문서관리시스템 — LocalDB (MVP 데이터 계층)
 * -------------------------------------------------------------------------
 * MVP는 브라우저 localStorage를 PostgreSQL 테이블의 "모의 DB"로 사용합니다.
 * 테이블 구조는 docs/schema.sql 과 1:1로 대응하며, 운영 전환 시
 * WD.tx()/WD.audit() 호출부를 REST API(server/) 호출로 교체하면 됩니다.
 * 대표 전용 보관 DB(vault)는 별도 저장소 키로 분리되어 있습니다.
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  WD.BRAND = '우리두리사회적협동조합 문서관리시스템';
  WD.ORG = '우리두리사회적협동조합';
  WD.DB_KEY = 'wd_db_v1';
  WD.VAULT_KEY = 'wd_vault_v1';

  const pad = (n) => String(n).padStart(2, '0');
  WD.pad = pad;
  WD.uid = (p = 'id') => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  WD.now = () => new Date().toISOString();
  WD.ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  WD.hm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  WD.addDays = (n, base = new Date()) => { const d = new Date(base); d.setDate(d.getDate() + n); return WD.ymd(d); };
  WD.fmtDT = (iso) => { if (!iso) return '-'; const d = new Date(iso); return `${WD.ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  WD.daysLeft = (ymd) => Math.round((new Date(ymd + 'T00:00:00') - new Date(WD.ymd() + 'T00:00:00')) / 86400000);
  WD.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  WD.won = (n) => (Number(n) || 0).toLocaleString('ko-KR') + '원';
  WD.monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  WD.sha256 = async (s) => {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  };

  /* ---------- 저장/불러오기 ----------
   * 2026-12-13: 본 DB를 localStorage(사이트당 약 5MB, 같은 github.io 주소의 다른 앱과 공유) 대신
   * IndexedDB(wd_store_v1 / kv / 'wd_db_v1')에 저장합니다. 앱은 메모리 캐시(WD.db)를 쓰고,
   * 변경은 즉시 IndexedDB에 기록(쓰기 중이면 한 번으로 합침)합니다.
   * - 첫 실행: localStorage의 기존 DB를 IndexedDB로 옮기고, 다시 읽어 같은지 확인한 뒤에만 localStorage에서 지움.
   * - IndexedDB를 쓸 수 없는 브라우저: 예전처럼 localStorage에 저장(폴백).
   * - 다른 탭: BroadcastChannel로 저장을 알리고, 받은 탭은 다시 읽은 뒤 'storage' 이벤트를 흉내 내 기존 화면 로직을 그대로 씀.
   * - 감사 로그: 최근 AUDIT_KEEP건만 본 DB에 두고, 더 오래된 기록은 IndexedDB 'audit_archive'에 보관(삭제 아님, 내려받기 가능). */
  const ST = (WD.storage = {
    mode: 'pending', // 'idb' | 'ls' | 'pending'
    error: '', movedAt: '', lastSaveAt: '', lastSize: 0, archived: 0,
    IDB_NAME: 'wd_store_v1', MOVED_KEY: 'wd_db_moved_v1', AUDIT_KEEP: 3000,
  });
  let idb = null, dirty = false, writing = false, warned = false, chan = null;
  const tabId = Math.random().toString(36).slice(2);
  const idbReq = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const idbOpen = () => new Promise((ok, no) => {
    if (!window.indexedDB) return no(new Error('IndexedDB 없음'));
    const r = indexedDB.open(ST.IDB_NAME, 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('audit_archive')) d.createObjectStore('audit_archive', { keyPath: 'id' }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('IndexedDB가 다른 탭에 의해 잠겨 있습니다.'));
  });
  const kvGet = (k) => idbReq(idb.transaction('kv').objectStore('kv').get(k));
  const kvPut = (k, v) => new Promise((ok, no) => { const t = idb.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('저장 중단')); });
  const warnOnce = (msg) => {
    console.error('[WD.storage]', msg); if (warned) return; warned = true;
    const show = () => (WD.ui?.toast ? WD.ui.toast(msg, 'error', 9000) : alert(msg));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else setTimeout(show, 0);
  };
  const lsSave = (s) => {
    try { localStorage.setItem(WD.DB_KEY, s); }
    catch (e) { warnOnce('이 브라우저의 저장 공간(localStorage 약 5MB, 같은 주소의 다른 앱과 공유)이 가득 차서 방금 변경을 저장하지 못했습니다. 이 브라우저는 IndexedDB를 쓸 수 없어 예전 방식으로 동작 중입니다. 크롬·엣지 최신 버전으로 접속하거나 같은 주소의 다른 앱 데이터를 정리해 주세요.'); }
  };
  async function flush() {
    if (ST.mode !== 'idb' || writing || !dirty) return;
    writing = true; dirty = false;
    try { const s = JSON.stringify(WD.db); await kvPut(WD.DB_KEY, s); ST.lastSaveAt = WD.now(); ST.lastSize = s.length; chan?.postMessage({ t: 'saved', from: tabId }); }
    catch (e) { dirty = true; warnOnce('IndexedDB 저장 실패: ' + (e?.message || e) + ' — 디스크 공간이 부족하거나 브라우저가 저장을 막았을 수 있습니다. 새로고침 후 다시 시도해 주세요.'); }
    finally { writing = false; if (dirty) setTimeout(flush, 50); }
  }
  /** 감사 로그 중 AUDIT_KEEP을 넘는 오래된 기록을 archive로 옮김 (메모리 → IndexedDB) */
  function archiveAudit() {
    const logs = WD.db?.auditLogs; if (ST.mode !== 'idb' || !Array.isArray(logs) || logs.length <= ST.AUDIT_KEEP) return;
    const old = logs.splice(ST.AUDIT_KEEP);
    try { const t = idb.transaction('audit_archive', 'readwrite'); const os = t.objectStore('audit_archive'); old.forEach((r) => os.put(r)); t.oncomplete = () => { ST.archived += old.length; }; t.onerror = () => console.error('audit archive', t.error); }
    catch (e) { console.error('audit archive', e); logs.push(...old); }
  }
  async function reloadFromIdb() {
    try { const s = await kvGet(WD.DB_KEY); if (typeof s === 'string') { WD.db = JSON.parse(s); try { window.dispatchEvent(new StorageEvent('storage', { key: WD.DB_KEY })); } catch (e) { /* noop */ } } }
    catch (e) { console.warn('reload', e); }
  }
  /** 부팅 시 반드시 await (WD.seedIfEmpty가 기다림). 실패하면 예전 localStorage 방식으로 동작 */
  WD.dbReady = (async () => {
    const moved = localStorage.getItem(ST.MOVED_KEY);
    try {
      idb = await idbOpen();
      let s = await kvGet(WD.DB_KEY);
      const ls = localStorage.getItem(WD.DB_KEY);
      if (typeof s !== 'string' && ls) {
        // 이전: 쓰고 → 다시 읽어 같은지 확인 → 그때만 localStorage 정리
        await kvPut(WD.DB_KEY, ls);
        const back = await kvGet(WD.DB_KEY);
        if (back !== ls) throw new Error('이전 검증 실패(읽은 내용이 다름)');
        JSON.parse(back);
        localStorage.removeItem(WD.DB_KEY); localStorage.setItem(ST.MOVED_KEY, WD.now());
        s = back;
      } else if (typeof s === 'string' && ls) {
        // 이전 뒤에 옛 버전 탭이 localStorage에 다시 쓴 경우: 지우지 않고 보관본으로 옮김
        await kvPut('wd_db_v1_ls_copy_' + Date.now(), ls);
        localStorage.removeItem(WD.DB_KEY);
      }
      WD.db = typeof s === 'string' ? JSON.parse(s) : null;
      ST.mode = 'idb'; ST.movedAt = localStorage.getItem(ST.MOVED_KEY) || '';
      if (!ST.movedAt) localStorage.setItem(ST.MOVED_KEY, (ST.movedAt = WD.now()));
      try { chan = new BroadcastChannel('wd_db'); chan.onmessage = (ev) => { if (ev.data?.from !== tabId && ev.data?.t === 'saved' && !dirty && !writing) reloadFromIdb(); }; } catch (e) { /* 미지원: 탭 간 즉시 반영만 생략 */ }
      if (WD.db) { const n = WD.db.auditLogs?.length || 0; archiveAudit(); if ((WD.db.auditLogs?.length || 0) !== n) { dirty = true; flush(); } }
      try { navigator.storage?.persist?.(); } catch (e) { /* noop */ }
    } catch (e) {
      console.error('[WD.storage] IndexedDB 사용 불가 → localStorage 폴백', e);
      ST.error = String(e?.message || e);
      if (moved && !localStorage.getItem(WD.DB_KEY)) {
        // 데이터가 이미 IndexedDB에 있는데 지금 열 수 없음 → 빈 DB로 시작하면 안 됨
        ST.mode = 'blocked';
        throw new Error('데이터 저장소(IndexedDB)를 열 수 없습니다: ' + ST.error + ' — 다른 탭을 닫고 새로고침해 주세요. (데이터는 지워지지 않았습니다)');
      }
      ST.mode = 'ls'; WD.db = (() => { try { return JSON.parse(localStorage.getItem(WD.DB_KEY)); } catch (x) { return null; } })();
    }
  })();
  WD.dbReady.catch(() => {});
  /* 어떤 버전의 seed.js가 와도(캐시 섞임 포함) 저장소 준비 전에는 초기화 판단을 하지 않게 감쌈 */
  (() => { let _seed = null; try { Object.defineProperty(WD, 'seedIfEmpty', { configurable: true, enumerable: true, get() { return _seed; }, set(fn) { _seed = typeof fn === 'function' ? async (...a) => { await WD.dbReady; return fn(...a); } : fn; } }); } catch (e) { /* noop */ } })();
  WD.load = () => {
    if (ST.mode === 'ls') { try { WD.db = JSON.parse(localStorage.getItem(WD.DB_KEY)); } catch (e) { WD.db = null; } }
    return WD.db; // idb 모드: 메모리 캐시가 최신 (다른 탭 변경은 BroadcastChannel로 반영)
  };
  WD.save = () => {
    if (ST.mode === 'idb') { archiveAudit(); dirty = true; flush(); return; }
    if (ST.mode === 'ls') { lsSave(JSON.stringify(WD.db)); return; }
    console.warn('[WD.storage] 준비 전 저장 요청 무시'); // dbReady 전에는 seed가 실행되지 않음
  };
  const flushNow = () => { if (ST.mode === 'idb' && dirty && !writing) flush(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
  window.addEventListener('pagehide', flushNow);
  window.addEventListener('beforeunload', (e) => { if (ST.mode === 'idb' && (dirty || writing)) { flushNow(); e.preventDefault(); e.returnValue = ''; } });
  /** 사용량 정보 */
  ST.info = async () => {
    const out = { mode: ST.mode, dbBytes: 0, quota: 0, usage: 0, archived: 0, persisted: null, lsBytes: 0 };
    try { out.dbBytes = (JSON.stringify(WD.db || {}).length) * 2; } catch (e) { /* noop */ }
    try { let n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += (k.length + (localStorage.getItem(k) || '').length) * 2; } out.lsBytes = n; } catch (e) { /* noop */ }
    try { const est = await navigator.storage?.estimate?.(); if (est) { out.quota = est.quota || 0; out.usage = est.usage || 0; } } catch (e) { /* noop */ }
    try { out.persisted = await navigator.storage?.persisted?.(); } catch (e) { /* noop */ }
    if (ST.mode === 'idb') { try { out.archived = await idbReq(idb.transaction('audit_archive').objectStore('audit_archive').count()); } catch (e) { /* noop */ } }
    return out;
  };
  ST.exportAuditArchive = async () => {
    if (!WD.isTop(WD.auth?.current?.())) throw new Error('대표·관리자만 내려받을 수 있습니다.');
    if (ST.mode !== 'idb') throw new Error('보관된 감사 로그가 없습니다.');
    const rows = await idbReq(idb.transaction('audit_archive').objectStore('audit_archive').getAll());
    rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(rows, null, 1)], { type: 'application/json' }));
    a.download = 'wooridoori_audit_archive_' + WD.ymd() + '.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return rows.length;
  };
  const mb = (b) => (b / 1048576).toFixed(b < 1048576 ? 2 : 1) + 'MB';
  /** 자동화·연결 화면의 "저장 공간" 한 줄 */
  ST.renderLine = async (el) => {
    if (!el) return; const i = await ST.info();
    const modeTxt = i.mode === 'idb' ? 'IndexedDB (용량 넉넉함)' : i.mode === 'ls' ? 'localStorage 폴백 (약 5MB 한도)' : i.mode;
    el.innerHTML = '<p class="tiny muted mt-s"><b>저장 공간</b>: ' + WD.esc(modeTxt) + ' · DB 약 ' + mb(i.dbBytes) +
      (i.quota ? ' · 이 사이트 사용 ' + mb(i.usage) + ' / 허용 ' + mb(i.quota) : '') + (i.persisted ? ' · 영구 보존' : '') +
      ' · localStorage ' + mb(i.lsBytes) + (i.archived ? ' · 보관된 감사 로그 ' + i.archived + '건 <button type="button" class="btn sm" data-audit-arch>내려받기</button>' : '') + '</p>';
    el.querySelector('[data-audit-arch]')?.addEventListener('click', async () => { try { const n = await ST.exportAuditArchive(); WD.ui.toast('보관 감사 로그 ' + n + '건을 내려받았습니다.'); } catch (e) { WD.ui.toast(e.message, 'error'); } });
  };
  /** 트랜잭션: 최신 DB를 읽고 → 변경 → 저장 (탭 간 동시성 최소화) */
  WD.tx = (fn) => {
    WD.load();
    // 세션이 회수된(비활성화된) 계정의 탭은 어떤 쓰기도 하지 못하고 즉시 강제 로그아웃
    const sid = sessionStorage.getItem('wd_sid');
    if (sid && WD.db) {
      const s = WD.db.sessions.find((x) => x.id === sid);
      const u = s && WD.db.users.find((x) => x.id === s.userId);
      if (!s || s.revokedAt || !u || u.status !== 'ACTIVE') {
        const reason = s?.revokedReason === 'RESIGNED' ? '계정이 비활성화(퇴사 처리)되어 모든 세션이 만료되었습니다.' : '세션이 종료되었습니다.';
        setTimeout(() => WD.auth?.force(reason), 0);
        throw new Error(reason);
      }
    }
    const r = fn(WD.db); WD.save(); return r;
  };

  /* ---------- 조회 헬퍼 ---------- */
  WD.user = (id) => (WD.db?.users || []).find((u) => u.id === id);
  WD.userName = (id) => WD.user(id)?.name || (id ? '(퇴사/삭제된 사용자)' : '-');
  WD.activeUsers = () => WD.db.users.filter((u) => u.status === 'ACTIVE');
  /** 대표를 제외한 활성 구성원 (관리자·실장·직원) */
  WD.staffUsers = () => WD.db.users.filter((u) => u.status === 'ACTIVE' && !WD.isTop(u));
  WD.ROLES = ['ceo', 'admin', 'manager', 'staff'];
  /** 최고 권한: 대표('ceo')와 관리자('admin')는 동일 권한 */
  WD.TOP_ROLES = ['ceo', 'admin'];
  WD.isTop = (u) => !!u && (u.role === 'ceo' || u.role === 'admin');
  /** 이메일 고정 직급 (DB 값과 무관하게 항상 우선 적용·보호) */
  WD.FIXED_ROLES = { 'happydrawing2@naver.com': 'ceo', 'yunt59894@gmail.com': 'admin' };
  WD.fixedRole = (email) => WD.FIXED_ROLES[String(email || '').trim().toLowerCase()] || null;
  /** 적용 직급: 고정 이메일 → DB role → 기본 'staff' */
  /** 직원 화면 미리보기 중에는 데이터 등록·저장·발송을 막음 (화면 확인용) */
  WD.blockPreview = () => { if (WD.auth?.currentRaw()?.preview) throw new Error('직원 화면 미리보기 중에는 저장·등록·발송이 되지 않습니다. [원래 권한으로 돌아가기]를 눌러 주세요.'); };
  WD.effectiveRole = (u) => WD.fixedRole(u?.email || u?.loginId) || (WD.ROLES.includes(u?.role) ? u.role : 'staff');
  WD.ROLE_LABEL = { ceo: '대표', admin: '관리자', manager: '실장', staff: '직원' };
  WD.roleBadge = (role) => `<span class="role-badge r-${role}">${WD.ROLE_LABEL[role] || role}</span>`;
  /** 전역 상태: 로그인 사용자·직급 (매 화면 진입 시 DB에서 재조회, 새로고침에도 유지) */
  WD.state = { user: null, role: null };
  WD.ceos = () => WD.db.users.filter((u) => WD.isTop(u) && u.status === 'ACTIVE');
  WD.folder = (id) => WD.db.folders.find((f) => f.id === id);
  WD.folderPath = (id) => {
    const f = WD.folder(id); if (!f) return '-';
    const p = f.parentId ? WD.folder(f.parentId) : null;
    return p ? `${p.name} / ${f.name}` : f.name;
  };
  WD.doc = (id) => WD.db.documents.find((d) => d.id === id);
  WD.versions = (docId) => WD.db.versions.filter((v) => v.docId === docId).sort((a, b) => a.version - b.version);
  WD.latest = (docId) => { const vs = WD.versions(docId); return vs[vs.length - 1]; };

  /* ---------- 감사 로그 (Audit Trail) ----------
   * 모든 민감 행위는 이 함수를 거쳐 append-only 로 기록됩니다.
   * 운영 버전: audit_logs 테이블 INSERT 전용 권한 + 해시 체인(prev_hash)으로 위변조 탐지. */
  /* ---------- 접속 IP ----------
   * 정적 웹앱이라 서버가 없어서, 공용 IP 확인 서비스(ipify → ipinfo)로 이 기기의 공인 IP를 조회해 기록합니다.
   * 세션마다 1회 조회(sessionStorage 'wd_ip'). 조회 전에 생긴 기록은 IP가 확인되면 채워 넣습니다.
   * 운영 버전: 서버가 요청의 실제 접속 IP(X-Forwarded-For 등)를 audit_logs.ip 에 기록하도록 교체하세요. */
  WD.clientIp = sessionStorage.getItem('wd_ip') || '';
  const ipPending = new Set();
  const fetchJson = async (url) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
    try { const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' }); return r.ok ? await r.json() : null; }
    catch (e) { return null; } finally { clearTimeout(t); }
  };
  WD.ipReady = (async () => {
    if (WD.clientIp) return WD.clientIp;
    const j = (await fetchJson('https://api.ipify.org?format=json')) || (await fetchJson('https://ipinfo.io/json'));
    const ip = j && typeof j.ip === 'string' && /^[0-9a-fA-F:.]{3,45}$/.test(j.ip) ? j.ip : '';
    if (ip) {
      WD.clientIp = ip; sessionStorage.setItem('wd_ip', ip);
      if (ipPending.size) {
        try { WD.load(); (WD.db?.auditLogs || []).forEach((l) => { if (ipPending.has(l.id) && !l.ip) l.ip = ip; }); WD.save(); } catch (e) { console.warn('ip backfill', e); }
        ipPending.clear();
      }
    }
    return ip;
  })();

  WD.audit = (action, target = {}, detail = '') => {
    if (!WD.db) return;
    const u = WD.auth?.currentRaw?.();
    const prev = WD.db.auditLogs[0];
    const row = {
      id: WD.uid('log'), at: WD.now(),
      userId: u?.id || null, userName: u?.name || target.actorName || '시스템', role: u?.role || '-',
      action, targetType: target.type || '', targetId: target.id || '', targetName: target.name || '',
      detail: String(detail || ''), ip: WD.clientIp || '', ua: navigator.userAgent.replace(/\s+/g, ' ').slice(0, 80),
      prevId: prev?.id || null,
    };
    if (!row.ip) ipPending.add(row.id);
    WD.db.auditLogs.unshift(row);
    if (WD.storage?.mode !== 'idb' && WD.db.auditLogs.length > 5000) WD.db.auditLogs.length = 5000; // idb 모드는 save 시 오래된 기록을 archive로 이동
    return row;
  };
  WD.auditTx = (action, target, detail) => WD.tx(() => WD.audit(action, target, detail));

  WD.AUDIT_LABEL = {
    LOGIN: '로그인', LOGIN_FAIL: '로그인 실패', LOGIN_BLOCKED: '퇴사자 로그인 차단', LOGOUT: '로그아웃', SESSION_EXPIRED: '세션 만료',
    DOC_VIEW: '문서 열람', DOC_CREATE: '문서 생성', DOC_EDIT: '문서 수정(버전)', DOC_UPLOAD: '파일 업로드', DOC_MOVE: '폴더 이동',
    DOC_DOWNLOAD: '반출(다운로드)', DOWNLOAD_DENIED: '다운로드·내보내기 차단', PRINT_DENIED: '인쇄 차단', COPY_DENIED: '복사 차단', CAPTURE_DENIED: '캡처키 감지',
    DISPATCH: '원클릭 발송', WF_SUBMIT: '결재 제출', WF_APPROVE: '최종 승인·잠금', WF_REVISION: '보완 요청(반려)', WF_RESUBMIT: '재제출',
    CONTRACT_CREATE: '계약서 작성', CONTRACT_SIGN: '전자서명', CONTRACT_SEAL: '대표 직인 날인·잠금', CONTRACT_RENEW: '갱신 초안 생성',
    ATTEND_IN: '출근', ATTEND_OUT: '퇴근', ATTEND_EDIT: '근태 수정',
    RESIGN_HANDOVER: '퇴사 인수인계', RESIGN_CONFIRM: '퇴사 확정', SESSION_REVOKE: '세션·권한 회수', VAULT_MOVE: '보관 DB 이관', VAULT_VIEW: '보관 DB 열람', VAULT_DENIED: '보관 DB 접근 차단',
    TEMPLATE_SAVE: '템플릿 저장', TEMPLATE_DELETE: '템플릿 삭제', USER_CREATE: '직원 등록', CHECKLIST_EDIT: '필수서류 세트 수정',
    FINANCE_ADD: '장부 기록', LAUNCHER_EDIT: '런처 편집', ACCESS_DENIED: '권한 없는 접근 차단', DEMO_RESET: '데모 초기화',
  };

  /* ---------- 알림 / 수신함 ---------- */
  WD.notify = (userId, { title, body = '', link = '', type = 'INFO', docId = null }) => {
    WD.db.notifications.unshift({ id: WD.uid('ntf'), userId, title, body, link, type, docId, read: false, at: WD.now() });
  };

  /* ---------- 대표 전용 보관 DB (분리 저장소) ---------- */
  WD.vault = {
    _raw() { try { return JSON.parse(localStorage.getItem(WD.VAULT_KEY)) || { records: [] }; } catch (e) { return { records: [] }; } },
    read() {
      if (!WD.auth.isCEO()) { WD.auditTx('VAULT_DENIED', { type: 'vault' }); throw new Error('대표 전용 보관 DB입니다.'); }
      return this._raw();
    },
    put(records) {
      // 퇴사 확정 트랜잭션(대표 권한) 내부에서만 호출
      // 퇴사 처리(대표·관리자) 시 쓰기만 허용, 읽기는 대표만
      const r = WD.auth.current()?.role;
      if (r !== 'ceo' && r !== 'admin') throw new Error('권한 없음');
      const v = this._raw(); v.records.push(...records);
      localStorage.setItem(WD.VAULT_KEY, JSON.stringify(v));
    },
  };
})();
