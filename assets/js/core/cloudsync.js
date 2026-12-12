/* =========================================================================
 * 중앙 DB 동기화 (2026-12-13) — 구글 드라이브(우체통 Apps Script)에 DMS DB를 한 벌 두고
 * 여러 PC·휴대폰이 같은 데이터를 보게 합니다. 계약: _server/AUTOMATION-V2.md 1순위-1
 *  - 켜짐 조건: 구글 시트 연결(wd_fmtx_cfg.gsUrl/gsKey)이 저장돼 있으면 자동
 *  - 시작: 로그인 화면 전에 db_pull → 서버가 더 새로우면 반영(로컬 미전송 변경은 3방향 병합)
 *  - 저장: WD.save 후 3초 모아서 db_push, 충돌이면 컬렉션 배열을 id 기준 병합 후 재시도
 *  - 다른 기기 변경: 탭이 보일 때 30초마다 db_pull(have=버전)
 *  - 첨부 원본: WD.files.put 뒤 file_put(지연), 이 기기에 없으면 file_get으로 받아 옴
 *  - 동기화 제외: sessions(로그인 세션 토큰)
 * 서버에 db_* 액션이 아직 없으면 "서버 준비 중"으로 표시하고 로컬로만 동작합니다.
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const LS_VER = 'wd_cloud_ver', LS_DIRTY = 'wd_cloud_dirty', LS_FILES = 'wd_cloud_files_pending', LS_AT = 'wd_cloud_at';
  const BASE_KEY = 'wd_cloud_base';
  const EXCLUDE = ['sessions'];
  const S = (WD.cloud = {
    state: 'off', // off | idle | syncing | offline | server-pending | error
    version: Number(localStorage.getItem(LS_VER) || 0), lastAt: localStorage.getItem(LS_AT) || '', conflicts: 0, error: '',
    dirty: localStorage.getItem(LS_DIRTY) === '1', pendingFiles: (() => { try { return JSON.parse(localStorage.getItem(LS_FILES) || '[]'); } catch (e) { return []; } })(),
  });
  const cfg = () => { try { return JSON.parse(localStorage.getItem('wd_fmtx_cfg') || '{}') || {}; } catch (e) { return {}; } };
  const enabled = () => { const c = cfg(); return !!(c.gsUrl && c.gsKey && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(c.gsUrl)); };
  S.enabled = enabled;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const setDirty = (v) => { S.dirty = !!v; try { localStorage.setItem(LS_DIRTY, v ? '1' : '0'); } catch (e) { /* noop */ } };
  const setVer = (v) => { S.version = Number(v) || 0; S.lastAt = new Date().toISOString(); try { localStorage.setItem(LS_VER, String(S.version)); localStorage.setItem(LS_AT, S.lastAt); } catch (e) { /* noop */ } };
  const saveFilesQ = () => { try { localStorage.setItem(LS_FILES, JSON.stringify(S.pendingFiles.slice(-200))); } catch (e) { /* noop */ } };

  class ServerPending extends Error {}
  async function call(action, body = {}, timeoutMs = 45000) {
    const c = cfg();
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    let r;
    try { r = await fetch(c.gsUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, action, key: c.gsKey }), redirect: 'follow', signal: ctl.signal }); }
    catch (e) { const er = new Error('offline'); er.offline = true; throw er; }
    finally { clearTimeout(t); }
    let j = null; try { j = await r.json(); } catch (e) { throw new Error('서버 응답을 읽지 못했습니다'); }
    if (j && j.ok === false && j.error !== 'conflict') {
      if (/unknown|지원하지|알 수 없는|unsupported|no such|invalid action/i.test(String(j.error))) throw new ServerPending(String(j.error));
      throw new Error(String(j.error || 'error'));
    }
    return j;
  }
  S.call = call;

  /* ---------- 저장소 접근 (db.js의 IndexedDB kv 재사용) ---------- */
  const idbOpen = () => new Promise((ok, no) => { const r = indexedDB.open('wd_store_v1', 1); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('audit_archive')) d.createObjectStore('audit_archive', { keyPath: 'id' }); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function baseGet() { try { const d = await idbOpen(); const v = await new Promise((ok, no) => { const q = d.transaction('kv').objectStore('kv').get(BASE_KEY); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); d.close(); return typeof v === 'string' ? JSON.parse(v) : null; } catch (e) { return null; } }
  async function basePut(obj) { try { const d = await idbOpen(); await new Promise((ok, no) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(JSON.stringify(obj), BASE_KEY); t.oncomplete = ok; t.onerror = () => no(t.error); }); d.close(); } catch (e) { console.warn('[cloud] base 저장 실패', e); } }

  /* ---------- 병합 ---------- */
  const stamp = (r) => String(r?.updatedAt || r?.at || r?.createdAt || r?.decidedAt || '');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const isIdArray = (a) => Array.isArray(a) && a.length > 0 && a.every((x) => x && typeof x === 'object' && x.id != null);
  function mergeArray(base = [], local = [], remote = []) {
    const B = new Map((base || []).filter((x) => x && x.id != null).map((x) => [x.id, x]));
    const L = new Map((local || []).map((x) => [x.id, x]));
    const R = new Map((remote || []).map((x) => [x.id, x]));
    const out = []; const seen = new Set();
    const pick = (id) => {
      const b = B.get(id), l = L.get(id), r = R.get(id);
      if (l && r) {
        if (same(l, r)) return l;
        const lc = !b || !same(l, b), rc = !b || !same(r, b);
        if (lc && !rc) return l; if (rc && !lc) return r;
        if (l._deleted || r._deleted) return stamp(l) >= stamp(r) ? l : r;
        S.conflicts++; return stamp(l) > stamp(r) ? l : r; // 둘 다 바뀜: 더 늦은 쪽(같으면 서버)
      }
      if (l && !r) { if (b && same(l, b)) return null; return l; } // 서버에서 지워짐(로컬은 안 바뀜) → 지움 / 로컬 새로 만듦·바꿈 → 유지
      if (r && !l) { if (b && same(r, b)) return null; return r; } // 로컬에서 지움 → 지움 / 서버 새것 → 추가
      return null;
    };
    // 순서: 로컬 순서 유지 + 서버에만 있는 것은 서버 순서대로 앞쪽(대부분 unshift로 최신이 앞)
    for (const x of remote || []) { if (!L.has(x.id) && !seen.has(x.id)) { const v = pick(x.id); seen.add(x.id); if (v) out.push(v); } }
    for (const x of local || []) { if (seen.has(x.id)) continue; seen.add(x.id); const v = pick(x.id); if (v) out.push(v); }
    // 서버 전용 항목이 최신순 배열의 뒤에 있어야 하는 경우는 드묾 → 감사 로그 등 at 기준 배열은 정렬
    return out;
  }
  function merge(base, local, remote) {
    base = base || {}; local = local || {}; remote = remote || {};
    const out = {};
    const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
    for (const k of keys) {
      if (EXCLUDE.includes(k)) { out[k] = local[k] ?? []; continue; }
      const b = base[k], l = local[k], r = remote[k];
      if (Array.isArray(l) || Array.isArray(r)) {
        const all = [...(l || []), ...(r || []), ...(b || [])];
        if (all.length && all.every((x) => x && typeof x === 'object' && x.id != null)) {
          let m = mergeArray(b || [], l || [], r || []);
          if (k === 'auditLogs' || k === 'notifications') m = m.sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')));
          out[k] = m; continue;
        }
      }
      if (l === undefined) { out[k] = r; continue; }
      if (r === undefined) { out[k] = l; continue; }
      out[k] = !same(l, b) ? l : r; // 값: 로컬이 바뀌었으면 로컬, 아니면 서버
    }
    return out;
  }
  S._merge = merge;
  const strip = (db) => { const o = { ...db }; for (const k of EXCLUDE) delete o[k]; return o; };
  const meaningful = (db) => !!db && ((db.users || []).length > 0 || (db.documents || []).length > 0);

  /* ---------- 로컬 반영 ---------- */
  let applying = false;
  const origSave = () => WD.__cloudOrigSave ? WD.__cloudOrigSave() : null;
  function applyLocal(data, { notify = true } = {}) {
    const sessions = WD.db?.sessions || [];
    WD.db = { ...clone(data), sessions };
    if (!Array.isArray(WD.db.sessions)) WD.db.sessions = [];
    applying = true; try { origSave(); } finally { applying = false; }
    if (notify) { try { window.dispatchEvent(new StorageEvent('storage', { key: WD.DB_KEY })); } catch (e) { /* noop */ } }
  }

  /* ---------- 끌어오기 / 올리기 ---------- */
  let busy = null;
  const by = () => { const u = WD.auth?.currentRaw?.(); return u ? `${WD.ROLE_LABEL?.[WD.effectiveRole?.(u)] || u.role || ''} ${u.name || ''}`.trim() : '로그인 전'; };
  async function pull({ initial = false } = {}) {
    if (!enabled()) { S.state = 'off'; badge(); return; }
    const j = await call('db_pull', { have: S.version });
    const remoteVer = Number(j.version) || 0;
    if (remoteVer === 0 || (!j.data && remoteVer <= S.version)) {
      if (remoteVer === 0 && meaningful(WD.db)) { setDirty(true); await push(); } // 첫 업로드
      return;
    }
    if (!j.data) return; // 같은 버전
    const remote = j.data;
    const base = await baseGet();
    if (S.dirty || (S.version === 0 && meaningful(WD.db))) {
      const merged = merge(S.version === 0 ? {} : base, strip(WD.db || {}), remote);
      applyLocal(merged, { notify: !initial });
      await basePut(remote); setVer(remoteVer); setDirty(true);
      await push();
    } else {
      applyLocal(remote, { notify: !initial });
      await basePut(remote); setVer(remoteVer);
    }
  }
  async function push(tries = 0) {
    if (!enabled() || !WD.db) return;
    const data = strip(WD.db);
    const j = await call('db_push', { baseVersion: S.version, data, by: by() }, 60000);
    if (j.ok === false && j.error === 'conflict') {
      if (tries >= 3) throw new Error('충돌 병합 재시도 한도');
      const base = await baseGet();
      const merged = merge(base || {}, data, j.data || {});
      applyLocal(merged);
      await basePut(j.data || {}); setVer(j.version);
      return push(tries + 1);
    }
    setVer(j.version); await basePut(data); setDirty(false);
  }
  async function run(fn) {
    if (busy) return busy;
    if (!enabled()) { S.state = 'off'; badge(); return; }
    S.state = 'syncing'; badge();
    busy = (async () => {
      try { await fn(); S.state = 'idle'; S.error = ''; }
      catch (e) {
        if (e instanceof ServerPending) { S.state = 'server-pending'; S.error = ''; }
        else if (e?.offline || !navigator.onLine) { S.state = 'offline'; S.error = ''; }
        else { S.state = 'error'; S.error = String(e?.message || e); console.warn('[cloud]', e); }
      } finally { busy = null; badge(); }
    })();
    return busy;
  }
  S.sync = () => run(async () => { await pull(); if (S.dirty) await push(); await flushFiles(); });
  S.pushNow = () => run(async () => { if (S.dirty) await push(); });

  /* ---------- WD.save 감싸기 (3초 디바운스) ---------- */
  let timer = null;
  function wrapSave() {
    if (WD.__cloudOrigSave || typeof WD.save !== 'function') return;
    WD.__cloudOrigSave = WD.save;
    WD.save = function () {
      const r = WD.__cloudOrigSave.apply(this, arguments);
      if (!applying && enabled()) { setDirty(true); clearTimeout(timer); timer = setTimeout(() => S.pushNow(), 3000); badge(); }
      return r;
    };
  }
  wrapSave();

  /* ---------- 부팅: 로그인 화면 전에 한 번 끌어오기 (최대 8초) ---------- */
  if (WD.dbReady && !WD.__cloudBoot) {
    WD.__cloudBoot = true;
    const orig = WD.dbReady;
    WD.dbReady = orig.then(async () => {
      wrapSave();
      if (!enabled()) return;
      await Promise.race([run(() => pull({ initial: true })), new Promise((r) => setTimeout(r, 8000))]);
    });
    WD.dbReady.catch(() => {});
  }

  /* ---------- 주기 동기화 ---------- */
  setInterval(() => { if (document.visibilityState === 'visible' && enabled()) S.sync(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && S.dirty && enabled()) S.pushNow(); });
  window.addEventListener('online', () => { if (enabled()) S.sync(); });

  /* ---------- 첨부 원본 ---------- */
  const b64 = (blob) => new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = () => no(fr.error); fr.readAsDataURL(blob); });
  async function flushFiles() {
    if (!enabled() || !S.pendingFiles.length || !WD.files?.__get) return;
    for (const id of [...S.pendingFiles]) {
      const rec = await WD.files.__get(id);
      if (rec?.blob && rec.blob.size <= 30 * 1048576) await call('file_put', { id, name: rec.name, mime: rec.type, base64: await b64(rec.blob) }, 120000);
      S.pendingFiles = S.pendingFiles.filter((x) => x !== id); saveFilesQ();
    }
  }
  function wrapFiles() {
    if (!WD.files || WD.files.__get) return;
    const put = WD.files.put.bind(WD.files), get = WD.files.get.bind(WD.files);
    WD.files.__get = get;
    WD.files.put = async (blob, meta) => { const id = await put(blob, meta); if (enabled()) { S.pendingFiles.push(id); saveFilesQ(); setTimeout(() => run(flushFiles), 500); } return id; };
    WD.files.get = async (id) => {
      const rec = await get(id); if (rec || !id || !enabled()) return rec;
      try {
        const j = await call('file_get', { id }, 120000); if (!j?.base64) return null;
        const bin = atob(j.base64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const blob = new Blob([u8], { type: j.mime || 'application/octet-stream' });
        const row = { blob, name: j.name || 'file', type: blob.type, size: blob.size, at: WD.now ? WD.now() : new Date().toISOString() };
        const db = await new Promise((ok, no) => { const r = indexedDB.open('wd_files_v1', 1); r.onupgradeneeded = () => r.result.createObjectStore('blobs'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        await new Promise((ok) => { const t = db.transaction('blobs', 'readwrite'); t.objectStore('blobs').put(row, id); t.oncomplete = ok; t.onerror = ok; }); db.close();
        return row;
      } catch (e) { console.warn('[cloud] file_get', e); return null; }
    };
  }
  if (WD.files) wrapFiles(); else document.addEventListener('DOMContentLoaded', wrapFiles);
  setTimeout(wrapFiles, 0);

  /* ---------- 상태 배지 (상단) ---------- */
  const ago = (iso) => { if (!iso) return '-'; const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000)); return s < 60 ? s + '초 전' : s < 3600 ? Math.round(s / 60) + '분 전' : s < 86400 ? Math.round(s / 3600) + '시간 전' : Math.round(s / 86400) + '일 전'; };
  S.label = () => {
    if (!enabled()) return '';
    const q = (S.dirty ? 1 : 0) + S.pendingFiles.length;
    const tail = (q ? ` · 대기 ${q}` : '') + (S.conflicts ? ` · 충돌 병합 ${S.conflicts}` : '');
    switch (S.state) {
      case 'syncing': return '☁️ 동기화 중…' + tail;
      case 'offline': return '☁️ 오프라인 · 연결되면 보냄' + tail;
      case 'server-pending': return '☁️ 서버 준비 중 · 이 기기에만 저장';
      case 'error': return '☁️ 동기화 오류' + tail;
      default: return `☁️ 동기화됨 ${ago(S.lastAt)}` + tail;
    }
  };
  function badge() {
    try {
      const host = document.querySelector('.topbar .top-actions'); const text = S.label();
      let el = document.getElementById('wd-cloud-badge');
      if (!text) { el?.remove(); return; }
      if (!host) return;
      if (!el) { el = document.createElement('button'); el.id = 'wd-cloud-badge'; el.type = 'button'; el.className = 'btn sm ghost'; el.style.cssText = 'font-size:12px;white-space:nowrap'; el.addEventListener('click', () => S.sync()); host.prepend(el); }
      el.textContent = text; el.title = S.error ? '오류: ' + S.error : '눌러서 지금 동기화 (중앙 DB: 구글 드라이브 "우리두리 DMS/_db")';
    } catch (e) { /* noop */ }
  }
  setInterval(badge, 5000);
  new MutationObserver(() => { if (!document.getElementById('wd-cloud-badge') && enabled()) badge(); }).observe(document.documentElement, { childList: true, subtree: true });

  /* ---------- 설정 카드: 자동화·연결 화면의 저장 공간 줄 아래 ---------- */
  const isCeo = () => { const u = WD.auth?.current?.() || WD.auth?.currentRaw?.(); return !!u && (WD.effectiveRole ? WD.effectiveRole(u) : u.role) === 'ceo'; };
  const isTop = () => { const u = WD.auth?.current?.() || WD.auth?.currentRaw?.(); return !!u && WD.isTop?.(u); };
  S.renderCard = async (el) => {
    if (!el || !isTop()) return;
    const box = document.createElement('div'); box.className = 'card mt-s'; box.dataset.cloudCard = '1';
    const esc = WD.esc || ((s) => String(s));
    box.innerHTML = `<h4>☁️ 중앙 DB · 자동 백업</h4>
      <p class="tiny muted">구글 시트 연결이 저장된 모든 기기(PC·휴대폰)가 같은 DB를 씁니다. 원본은 관리자 구글 드라이브 "우리두리 DMS/_db"에 있고, 매일 03:00 백업(30일 보관)됩니다. 대표 전용 폴더 문서도 함께 저장됩니다(드라이브는 관리자 계정 소유).</p>
      <p class="tiny" data-cloud-st>${esc(enabled() ? S.label() : '구글 시트 연결이 없어 이 기기에만 저장 중입니다.')} · 버전 ${S.version}</p>
      <div class="row gap-s wrap"><button type="button" class="btn sm" data-cloud-sync>지금 동기화</button><button type="button" class="btn sm ghost" data-cloud-dl>이 브라우저 DB 내려받기</button>${isCeo() ? '<button type="button" class="btn sm ghost" data-cloud-bk>백업 목록</button>' : ''}</div>
      <div data-cloud-list class="mt-s"></div>`;
    el.appendChild(box);
    const $ = (s) => box.querySelector(s);
    const toast = (m, t) => (WD.ui?.toast ? WD.ui.toast(m, t) : alert(m));
    $('[data-cloud-sync]').addEventListener('click', async () => { await S.sync(); $('[data-cloud-st]').textContent = S.label() + ' · 버전 ' + S.version + (S.error ? ' · ' + S.error : ''); });
    $('[data-cloud-dl]').addEventListener('click', () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(strip(WD.db || {}), null, 1)], { type: 'application/json' }));
      a.download = 'wooridoori_db_' + (WD.ymd ? WD.ymd() : 'backup') + '.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      try { WD.auditTx?.('DOC_DOWNLOAD', { type: 'db', id: 'wd_db', name: 'DB 내려받기' }, '이 브라우저 DB 전체 내려받기'); } catch (e) { /* noop */ }
    });
    $('[data-cloud-bk]')?.addEventListener('click', async () => {
      const list = $('[data-cloud-list]'); list.innerHTML = '<p class="tiny muted">불러오는 중…</p>';
      try {
        const j = await call('db_backups'); const rows = j.backups || j.items || j.list || [];
        list.innerHTML = rows.length ? `<table class="tbl tiny"><tr><th>백업</th><th>크기</th><th></th></tr>${rows.map((b) => `<tr><td>${esc(b.name)}</td><td>${Math.round((b.size || 0) / 1024)}KB</td><td><button type="button" class="btn sm ghost" data-restore="${esc(b.name)}">이 시점으로 복원</button></td></tr>`).join('')}</table>` : '<p class="tiny muted">아직 백업이 없습니다(매일 03:00 생성).</p>';
        list.querySelectorAll('[data-restore]').forEach((btn) => btn.addEventListener('click', async () => {
          const name = btn.dataset.restore; const ak = localStorage.getItem('wd_sec_approve_key');
          if (!ak) { toast('AI 비서 화면에서 승인 키를 먼저 넣어 주세요.', 'error'); return; }
          if (!confirm(`"${name}" 시점으로 모든 기기의 DB를 되돌립니다. 지금 DB는 서버에 따로 보존됩니다. 계속할까요?`)) return;
          try {
            const u = WD.auth?.currentRaw?.();
            await call('db_restore', { name, approveKey: ak, approvedBy: { role: '대표', name: u?.name || '' } });
            setVer(0); setDirty(false); await basePut({});
            await run(() => pull()); toast('복원했습니다. 화면을 새로 불러옵니다.'); setTimeout(() => location.reload(), 800);
          } catch (e) { toast('복원 실패: ' + e.message, 'error'); }
        }));
      } catch (e) { list.innerHTML = `<p class="tiny muted">${esc(e instanceof ServerPending ? '서버 준비 중입니다(우체통 업데이트 후 사용 가능).' : '불러오기 실패: ' + e.message)}</p>`; }
    });
  };
  // 저장 공간 줄(WD.storage.renderLine)을 그릴 때 카드도 함께
  const hookLine = () => {
    const ST = WD.storage; if (!ST || ST.__cloudHooked || typeof ST.renderLine !== 'function') return;
    ST.__cloudHooked = true; const orig = ST.renderLine;
    ST.renderLine = async (el) => { await orig(el); try { if (el && !el.querySelector('[data-cloud-card]')) await S.renderCard(el); } catch (e) { console.warn('[cloud] card', e); } };
  };
  hookLine(); setTimeout(hookLine, 0);
})();
