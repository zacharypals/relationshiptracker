// Platform layer: configuration, storage helpers (localStorage + IndexedDB), session, API calls and Google sign-in.
// Copied from LP Planner's tested code, minus Calendar. Plain script (no imports): build.js concatenates the source files.

// ─────────────────────────────────────────────
// CONFIG — set these three values after creating the Worker and the Google OAuth client (see SETUP.md)
// ─────────────────────────────────────────────
const APP_CONFIG = {
  API_URL: 'https://rolodex-api.plannertracker.workers.dev',   // printed by `wrangler deploy`
  CLIENT_ID: '168069175244-v03iipu8imjjv9fr7i1eje8uhpnn0soa.apps.googleusercontent.com',
  REDIRECT_URI: 'https://zacharypals.github.io/relationshiptracker/oauth.html',
  // Every app on one github.io host shares ONE localStorage, so each app needs its own prefix.
  STORAGE_PREFIX: 'rolo_',
  // Map tiles come from OpenStreetMap. To use CARTO's nicer styles, put your free CARTO key here (see CHANGELOG).
  MAP: { CARTO_KEY: '' },
};
const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.file';   // drive.file: nightly backup to her own Drive

function lsKey(k) { return APP_CONFIG.STORAGE_PREFIX + k; }
function lsGet(k) { try { return localStorage.getItem(lsKey(k)); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(lsKey(k), v); return true; } catch (e) { console.warn('localStorage write failed', k, e && e.name); return false; } }
function lsDel(k) { try { localStorage.removeItem(lsKey(k)); } catch {} }

// ── v5.24.0: never lose a save because the browser is full ──
// localStorage holds only ~5 MB and that quota is shared by EVERY app on zacharypals.github.io
// (including the old Drive-era planner's leftover copy). So nothing that must not be lost lives
// only there. The unsent-changes queue is also kept in IndexedDB (hundreds of MB), and when
// localStorage is full we drop cache copies (rebuildable from the server) to make room.
const Idb = {
  _db: null, _opening: null, _latest: {}, _busy: {},
  open() {
    if (this._db) return Promise.resolve(this._db);
    if (this._opening) return this._opening;
    const p = new Promise(res => {
      let done = false;
      const fin = (db) => { if (!done) { done = true; res(db); } };
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB) { fin(null); return; }
        const rq = indexedDB.open('rolo_' + APP_CONFIG.STORAGE_PREFIX, 1);
        rq.onupgradeneeded = () => { try { rq.result.createObjectStore('kv'); } catch {} };
        rq.onsuccess = () => {
          const db = rq.result;
          db.onclose = () => { this._db = null; this._opening = null; };
          db.onversionchange = () => { try { db.close(); } catch {} this._db = null; this._opening = null; };
          this._db = db; fin(db);
        };
        rq.onerror = () => fin(null);
        rq.onblocked = () => fin(null);
        setTimeout(() => fin(null), 4000);   // never hang the app waiting on IndexedDB
      } catch { fin(null); }
    });
    this._opening = p;
    p.then(db => { if (!db && this._opening === p) this._opening = null; });   // try again next time
    return p;
  },
  async tx(mode, fn) {
    const db = await this.open();
    if (!db) return { ok: false };
    return new Promise(res => {
      try {
        const t = db.transaction('kv', mode);
        let out;
        const rq = fn(t.objectStore('kv'));
        if (rq) rq.onsuccess = () => { out = rq.result; };
        t.oncomplete = () => res({ ok: true, v: out });
        t.onerror = () => res({ ok: false });
        t.onabort = () => res({ ok: false });
      } catch { res({ ok: false }); }
    });
  },
  get(k) { return this.tx('readonly', st => st.get(k)); },          // → { ok, v }
  set(k, v) { return this.tx('readwrite', st => st.put(v, k)); },   // → { ok }
  del(k) { return this.tx('readwrite', st => st.delete(k)); },
  clear() { return this.tx('readwrite', st => st.clear()); },
  // Latest-wins writer: if a write for k is running, only the newest value is written next.
  // Resolves true once a write that included this value (or a newer one) is committed.
  setLatest(k, v) {
    return new Promise(res => {
      const prev = this._latest[k];
      this._latest[k] = { v, waiters: [...(prev ? prev.waiters : []), res] };
      if (this._busy[k]) return;
      this._busy[k] = true;
      (async () => {
        while (this._latest[k]) {
          const cur = this._latest[k]; delete this._latest[k];
          const r = await this.set(k, cur.v);
          cur.waiters.forEach(w => w(r.ok));
        }
        this._busy[k] = false;
      })();
    });
  },
};

const _lsCacheOff = new Set();   // full localStorage keys whose cache copy isn't kept this session (no room) — IndexedDB holds it
const _lsMirrored = new Set();
// Never dropped to make room: sign-in and the sync bookkeeping.
const LS_PROTECTED = ['session', 'email', 'profile', 'oauth_state', 'sync_meta', 'sync_outbox', 'sync_outbox2'];
const LEGACY_LS_KEYS = [];   // (LP Planner leftovers; none for this app)

// Write something that must not fail. If the browser is full, drop cache copies — biggest first —
// until it fits. The cache is only an instant-start copy: the server has the data, and the latest
// text of anything dropped is parked in IndexedDB first.
function lsSetRoom(k, v) {
  if (lsSet(k, v)) return true;
  const pre = APP_CONFIG.STORAGE_PREFIX;
  const keep = new Set(LS_PROTECTED.map(x => pre + x));
  const cacheKeys = new Set(Object.keys(Sync.reg).map(lsKey));
  const sized = [];
  try {
    for (let n = 0; n < localStorage.length; n++) {
      const key = localStorage.key(n);
      if (key && cacheKeys.has(key) && !keep.has(key)) { let t = ''; try { t = localStorage.getItem(key) || ''; } catch {} sized.push({ key, t }); }
    }
  } catch {}
  sized.sort((a, b) => b.t.length - a.t.length);
  for (const { key, t } of sized) {
    _lsMirrored.add(key);
    Idb.setLatest('cache:' + key, t);
    try { localStorage.removeItem(key); } catch {}
    _lsCacheOff.add(key);
    if (lsSet(k, v)) { Sync.pressure = true; return true; }
  }
  return false;
}
// Keep the instant-start copy of a collection. If it doesn't fit, the copy lives in IndexedDB instead.
function lsCacheWrite(key, value) {
  let json;
  try { json = JSON.stringify(value); } catch { return; }
  if (!_lsCacheOff.has(key)) {
    try { localStorage.setItem(key, json); if (_lsMirrored.delete(key)) Idb.del('cache:' + key); return; }
    catch {}
    try { localStorage.removeItem(key); } catch {}   // never leave a stale copy behind
    _lsCacheOff.add(key);
    Sync.pressure = true;
  }
  _lsMirrored.add(key);
  Idb.setLatest('cache:' + key, json);
}

// ── Session (issued by planner-api) and profile ──
function getSession() { return lsGet('session'); }
function setSession(t) { lsSet('session', t); }
function clearSession() { lsDel('session'); }
function getSavedEmail() { return lsGet('email') || ''; }
function saveEmail(email) { lsSet('email', email); }
function clearEmail() { lsDel('email'); }
function readProfile() { try { return JSON.parse(lsGet('profile') || 'null'); } catch { return null; } }
function saveProfile(p) { lsSet('profile', JSON.stringify(p)); }

class ApiError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
  get isAuth() { return this.status === 401 || (this.status === 403 && this.code === 'not_allowed'); }
}

async function api(path, { method = 'GET', body, keepalive } = {}) {
  const session = getSession();
  if (!session) throw new ApiError(401, 'no_session', 'Not signed in');
  const headers = { Authorization: 'Bearer ' + session };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(APP_CONFIG.API_URL + path, {
      method, headers, keepalive: !!keepalive, cache: 'no-store',
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
  } catch (e) {
    throw new ApiError(0, 'network', navigator.onLine === false ? "You're offline" : 'Network error — check your connection');
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const code = (data && data.error) || ('http_' + res.status);
    const msg = code === 'doc_too_large' ? 'One item is too large to save (over 2 MB) — remove pasted images'
      : res.status >= 500 ? 'Server error — will retry' : code;
    throw new ApiError(res.status, code, msg);
  }
  return data;
}

// ── Sign-in: full-page redirect (works in the installed iPhone home-screen app, unlike popups) ──
function startSignIn() {
  try { Sync.captureAllFromStorage(); } catch {}
  const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
  const state = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  lsSet('oauth_state', JSON.stringify({ v: state, t: Date.now() }));
  const params = new URLSearchParams({
    client_id: APP_CONFIG.CLIENT_ID,
    redirect_uri: APP_CONFIG.REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'select_account consent', // consent → Google always returns a refresh token (the nightly Drive backup needs it)
    include_granted_scopes: 'true',
    state,
  });
  window.location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params.toString());
}

const SIGNIN_ERRORS = {
  not_allowed: "This Google account isn't set up for this app.",
  unverified_email: "Google didn't confirm this account's email address.",
  state_mismatch: 'Sign-in took too long or was interrupted — please try again.',
  access_denied: 'Sign-in was cancelled.',
};

// oauth.html forwards Google's reply here as  ./#rolo_oauth=<query string>
async function completeSignInFromRedirect() {
  const m = window.location.hash.match(/^#rolo_oauth=(.*)$/);
  if (!m) return null;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  const p = new URLSearchParams(decodeURIComponent(m[1]));
  const fail = (code) => { const e = new Error(SIGNIN_ERRORS[code] || ('Sign-in failed (' + code + ')')); e.signIn = true; throw e; };
  if (p.get('error')) fail(p.get('error'));
  let expected = null;
  try {
    const saved = JSON.parse(lsGet('oauth_state') || 'null');
    if (saved && Date.now() - saved.t < 10 * 60 * 1000) expected = saved.v;
  } catch {}
  lsDel('oauth_state');
  if (!p.get('code') || !expected || p.get('state') !== expected) fail('state_mismatch');
  let res, data = {};
  try {
    res = await fetch(APP_CONFIG.API_URL + '/auth/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: p.get('code'), redirect_uri: APP_CONFIG.REDIRECT_URI }),
    });
    data = await res.json().catch(() => ({}));
  } catch { fail('network_error'); }
  if (!res.ok || !data.session_token) fail(data.error || 'exchange_failed');
  setSession(data.session_token);
  saveEmail(data.email);
  const profile = { name: data.name || data.email, email: data.email, picture: data.picture || null };
  saveProfile(profile);
  return profile;
}

