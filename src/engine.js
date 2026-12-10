// ═══ SYNC ENGINE START ═══
// Copied from LP Planner's engine (tested there). Keeps each collection's data shape and stores it in D1 as small versioned documents.
//   • Each collection (weekData, pagesData, …) is split into documents per SYNC_SPLITS.
//   • Edits are diffed per document, queued in a persisted outbox, and sent ~1s later.
//   • A save names the version it was based on; if another device got there first, the
//     Worker returns its copy and the two are merged (this device wins only where both
//     changed the same thing).
//   • Other devices' changes arrive via /api/changes (on focus and every 30s).
// To sync a new piece of state, create it with useSynced(key, init) — that's all.

// How collections are split into documents. Anything not listed is one document.
// Must match SPLITS in worker/src/backup.js (worker/test/engine.test.mjs checks this).
const SYNC_SPLITS = {
  people: 'map',        // one doc per person, keyed by id (p_…)
  interactions: 'map',  // one doc per logged interaction (i_…)
  groups: 'map',        // one doc per group (g_…)
  reviews: 'map',       // one doc per flashcard state
  changesets: 'map',    // one doc per import batch (c_…)
  proposals: 'map',     // changes an assistant sent for the user to approve (pr_…)
  // settings: one whole document
};
// Collections that were renamed: [from, to]. None yet.
const SYNC_RENAMED = [];
const SYNC_DELETED = Symbol('deleted');   // sentinel for "document removed"
const SYNC_NO_BASE = Symbol('nobase');    // sentinel for "base version content unknown"

function syncIsObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function syncHash(str) { // cyrb53
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + str.length;
}
function syncMonthOf(k) { return /^\d{4}-\d{2}/.test(k) ? k.slice(0, 7) : '_other'; }
function syncListId(item, idx) {
  return item && (typeof item.id === 'string' || typeof item.id === 'number') ? 'p:' + item.id : 'n:' + idx;
}
function syncSame(a, b) {   // cheap "nothing changed" check: same ref, or same children refs
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}
function syncCanon(v) {   // JSON with sorted object keys, for order-insensitive comparison
  if (Array.isArray(v)) return '[' + v.map(syncCanon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + syncCanon(v[k])).join(',') + '}';
  return v === undefined ? 'null' : JSON.stringify(v);
}
function syncEq(a, b) {
  if (a === b) return true;
  if (typeof a === 'symbol' || typeof b === 'symbol' || a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

// Collection value → { docId: value }
function syncSplit(coll, value) {
  const mode = SYNC_SPLITS[coll] || 'whole';
  const out = {};
  if (mode === 'map') {
    if (syncIsObj(value)) for (const k of Object.keys(value)) out[k] = value[k];
  } else if (mode === 'month') {
    if (syncIsObj(value)) for (const k of Object.keys(value)) { const m = syncMonthOf(k); (out[m] || (out[m] = {}))[k] = value[k]; }
  } else if (mode === 'list') {
    const arr = Array.isArray(value) ? value : [];
    const seen = new Set(), order = [];
    arr.forEach((item, idx) => {
      let id = syncListId(item, idx);
      if (seen.has(id)) id = 'n:' + idx;
      seen.add(id); order.push(id); out[id] = item;
    });
    out.__order = order;
  } else {
    out._ = value === undefined ? null : value;
  }
  return out;
}

// { docId: value } → collection value
function syncJoin(coll, docs) {
  const mode = SYNC_SPLITS[coll] || 'whole';
  if (mode === 'map') return { ...docs };
  if (mode === 'month') { const out = {}; for (const id of Object.keys(docs)) if (syncIsObj(docs[id])) Object.assign(out, docs[id]); return out; }
  if (mode === 'list') {
    const order = Array.isArray(docs.__order) ? docs.__order : [];
    const used = new Set(), out = [];
    for (const id of order) if (id in docs && id !== '__order' && !used.has(id)) { used.add(id); out.push(docs[id]); }
    for (const id of Object.keys(docs)) if (id !== '__order' && !used.has(id)) out.push(docs[id]);
    return out;
  }
  return docs._;
}

// Arrays whose items all have unique ids (tasks, habits, exercises…) merge item by item.
function syncIdArray(a) {
  if (!Array.isArray(a)) return null;
  const m = new Map();
  for (const it of a) {
    if (!syncIsObj(it) || (typeof it.id !== 'string' && typeof it.id !== 'number') || m.has(it.id)) return null;
    m.set(it.id, it);
  }
  return m;
}

// Three-way merge of JSON values. base = last version both sides agreed on (or SYNC_NO_BASE).
// Where both sides changed the same thing, `local` (this device's edit) wins.
function syncMerge3(base, local, remote) {
  if (syncEq(local, remote)) return local;
  const hasBase = base !== SYNC_NO_BASE;
  if (hasBase) {
    if (syncEq(local, base)) return remote;
    if (syncEq(remote, base)) return local;
  }
  if (syncIsObj(local) && syncIsObj(remote) && (!hasBase || base === undefined || syncIsObj(base))) {
    const b = hasBase && syncIsObj(base) ? base : null;
    const out = {};
    const keys = new Set([...Object.keys(remote), ...Object.keys(local)]);
    for (const k of keys) {
      const inL = k in local, inR = k in remote, inB = !!b && k in b;
      if (inL && inR) out[k] = syncMerge3(b ? (inB ? b[k] : undefined) : SYNC_NO_BASE, local[k], remote[k]);
      else if (inL) { if (!(inB && syncEq(local[k], b[k]))) out[k] = local[k]; }      // remote removed an untouched key
      else if (inR) { if (!(inB && syncEq(remote[k], b[k]))) out[k] = remote[k]; }    // local removed an untouched key
    }
    return out;
  }
  const L = syncIdArray(local), R = syncIdArray(remote);
  const B = (!hasBase || base === undefined) ? new Map() : syncIdArray(base);
  if (L && R && B) {
    const bm = B;
    const out = [];
    const pick = (id) => {
      const inL = L.has(id), inR = R.has(id), inB = bm.has(id);
      if (inL && inR) return syncMerge3(inB ? bm.get(id) : SYNC_NO_BASE, L.get(id), R.get(id));
      if (inL) return inB && syncEq(L.get(id), bm.get(id)) ? SYNC_DELETED : L.get(id);
      return inB && syncEq(R.get(id), bm.get(id)) ? SYNC_DELETED : R.get(id);
    };
    const done = new Set();
    for (const it of local) { done.add(it.id); const v = pick(it.id); if (v !== SYNC_DELETED) out.push(v); }
    remote.forEach((it, idx) => {      // remote-only items keep their position relative to neighbours
      if (done.has(it.id)) return;
      done.add(it.id);
      const v = pick(it.id); if (v === SYNC_DELETED) return;
      const prev = idx > 0 ? remote[idx - 1].id : null;
      const at = prev == null ? 0 : out.findIndex(x => x.id === prev) + 1;
      out.splice(at > 0 ? at : (prev == null ? 0 : out.length), 0, v);
    });
    return out;
  }
  return local;
}

const Sync = {
  reg: {},            // coll → { set, init }
  base: {},           // coll → docId → { v, j (json text) | null, h, del }
  outbox: {},         // coll → docId → { b, j (json text | null = delete), h }
  seen: {},           // coll → docId → last value captured (reference check)
  cursor: 0,
  email: '',
  ready: false,
  offline: false,
  flushing: false,
  pulling: false,
  inflight: new Set(),
  failures: 0,
  flushTimer: null,
  retryTimer: null,
  onStatus: null,     // App: ({kind:'saving'|'saved'|'merged'|'error'|'idle', message})
  onAuthLost: null,   // App: session expired / revoked
  latest: {},         // coll → newest value React rendered (fallback when the localStorage cache is off)
  obSeq: 0,           // sequence number of the newest saved copy of the outbox
  obLsOk: true,       // newest outbox copy fit in localStorage
  obIdbOk: undefined, // newest outbox copy is committed in IndexedDB (undefined = not answered yet)
  pressure: false,    // localStorage ran out of room at some point this session

  register(coll, init, set) { if (!this.reg[coll]) this.reg[coll] = { init, set }; else this.reg[coll].set = set; },
  status(kind, message) { this.onStatus?.({ kind, message }); },
  key(c, i) { return c + '\u0000' + i; },
  pendingCount() { let n = 0; for (const c in this.outbox) n += Object.keys(this.outbox[c]).length; return n; },

  persist() {
    const vers = {};
    for (const c in this.base) { vers[c] = {}; for (const i in this.base[c]) { const b = this.base[c][i]; vers[c][i] = [b.v, b.del ? 'x' : b.h]; } }
    const meta = JSON.stringify({ email: this.email, cursor: this.cursor, vers, t: Date.now() });
    lsSetRoom('sync_meta', meta);
    Idb.setLatest('meta', meta);
    this.saveOutbox();
  },
  persistOutbox() { this.saveOutbox(); },
  // The unsent-changes queue is kept in TWO places: IndexedDB (roomy) and localStorage (synchronous, so it
  // survives a page close). Each copy carries a sequence number; on start the newest wins.
  saveOutbox() {
    if (this.importing) return;   // an import is re-runnable; don't fill browser storage with a full copy
    const seq = ++this.obSeq;
    const full = JSON.stringify({ s: seq, o: this.outbox });
    let lsOk = lsSetRoom('sync_outbox2', full);
    if (!lsOk) {   // still too big: keep only the new text (merge then falls back to "this device wins")
      const slim = {};
      for (const c in this.outbox) { slim[c] = {}; for (const i in this.outbox[c]) { const { bj, ...rest } = this.outbox[c][i]; slim[c][i] = rest; } }
      lsOk = lsSetRoom('sync_outbox2', JSON.stringify({ s: seq, o: slim }));
    }
    this.obLsOk = lsOk;
    if (lsOk) lsDel('sync_outbox');       // older format; the new key is newer
    else lsDel('sync_outbox2');           // never leave an out-of-date snapshot that could be mistaken for current
    Idb.setLatest('outbox', full).then(ok => {
      if (seq !== this.obSeq) return;     // a newer copy is already on its way
      this.obIdbOk = ok;
      this.settleDurable();
    });
    this.settleDurable();
  },
  // Are the unsent changes safe on this device? Only if one of the two copies was committed.
  isDurable() { return !this.pendingCount() || this.obLsOk || this.obIdbOk === true; },
  settleDurable() {
    if (!this.obLsOk && this.obIdbOk === undefined) return;   // IndexedDB hasn't answered yet
    if (!this.isDurable()) {
      // Neither copy could be saved: the changes exist only in memory. Say so, and upload right now.
      this.status('error', "This device is out of storage, so unsent changes can't be kept here — keep this app open until it says ✓ Saved");
      this.flush();
    }
  },
  // Move every cache copy out of localStorage into IndexedDB (nothing is lost; the app just starts a bit slower offline).
  async freeLocalCache() {
    let freed = 0;
    for (const coll of Object.keys(this.reg)) {
      const key = lsKey(coll);
      let t = null; try { t = localStorage.getItem(key); } catch {}
      if (t == null) continue;
      const w = await Idb.set('cache:' + key, t);
      if (!w.ok) return { error: "This browser won't let the app use its backup storage, so nothing was removed." };
      try { localStorage.removeItem(key); freed += t.length * 2; } catch {}
      _lsCacheOff.add(key); _lsMirrored.add(key);
    }
    this.saveOutbox();
    return { freed };
  },
  // Plain-language numbers for the Data panel.
  async localReport() {
    let total = 0; const rows = [];
    try {
      for (let n = 0; n < localStorage.length; n++) {
        const k = localStorage.key(n); if (!k) continue;
        const len = (k.length + (localStorage.getItem(k) || '').length) * 2;
        total += len; rows.push({ k, len });
      }
    } catch {}
    rows.sort((a, b) => b.len - a.len);
    const idb = await Idb.get('outbox');
    let persisted = null; try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch {}
    return { total, rows: rows.slice(0, 5), pending: this.pendingCount(), idbOk: idb.ok, lsOk: this.obLsOk, pressure: this.pressure,
      off: [..._lsCacheOff].length, persisted };
  },
  // The old Drive-era planner's leftover copy: park it in IndexedDB (verified), then clear it from localStorage.
  async archiveLegacy() {
    try {
      const items = {}; let bytes = 0;
      for (const k of LEGACY_LS_KEYS) { const v = localStorage.getItem(k); if (v != null) { items[k] = v; bytes += v.length; } }
      if (!bytes) return;
      const prev = await Idb.get('legacy_archive');
      if (!prev.ok) return;           // can't park it safely → leave it alone
      let merged = items;
      if (prev.v) { try { merged = { ...JSON.parse(prev.v).items, ...items }; } catch {} }
      const w = await Idb.set('legacy_archive', JSON.stringify({ at: Date.now(), items: merged }));
      if (!w.ok) return;
      for (const k of Object.keys(items)) localStorage.removeItem(k);
      console.info('Archived old planner copy from localStorage:', Math.round(bytes * 2 / 1024), 'KB');
    } catch {}
  },

  setBase(c, i, v, j, del) {
    (this.base[c] || (this.base[c] = {}))[i] = del ? { v, j: null, h: 'x', del: true } : { v, j, h: syncHash(j) };
  },
  baseVal(c, i, forVersion) {
    const b = this.base[c] && this.base[c][i];
    if (!b || b.v !== forVersion) return SYNC_NO_BASE;
    if (b.del) return undefined;
    if (b.j == null) return SYNC_NO_BASE;
    try { return JSON.parse(b.j); } catch { return SYNC_NO_BASE; }
  },
  // Outbox entry: { b: base version, bj: base content (json text; null = didn't exist), j: new content (null = delete), h }
  setOutbox(c, i, j) {
    const box = this.outbox[c] || (this.outbox[c] = {});
    const prev = box[i];
    const entry = { b: 0, j, h: j === null ? 'x' : syncHash(j) };
    if (prev) { entry.b = prev.b; if ('bj' in prev) entry.bj = prev.bj; }
    else {
      const bs = this.base[c] && this.base[c][i];
      entry.b = bs ? bs.v : 0;
      if (!bs || bs.del) entry.bj = null; else if (bs.j != null) entry.bj = bs.j;
    }
    box[i] = entry;
  },
  rebase(ob, v, j) { ob.b = v; ob.bj = j; },   // the queued edit now builds on server version v (content j)
  obBase(c, i, ob) {
    if (ob && 'bj' in ob) { if (ob.bj === null) return undefined; try { return JSON.parse(ob.bj); } catch { return SYNC_NO_BASE; } }
    return this.baseVal(c, i, ob ? ob.b : 0);
  },
  dropOutbox(c, i) { if (this.outbox[c]) { delete this.outbox[c][i]; if (!Object.keys(this.outbox[c]).length) delete this.outbox[c]; } },

  // Diff a collection's current value against what the server has; queue changed documents.
  capture(coll, value) {
    if (!this.ready || !this.reg[coll]) return;
    const docs = syncSplit(coll, value);
    const seen = this.seen[coll] || (this.seen[coll] = {});
    const base = this.base[coll] || {};
    let changed = false;
    for (const id of Object.keys(docs)) {
      const dv = docs[id];
      if (id in seen && syncSame(seen[id], dv)) continue;
      seen[id] = dv;
      const j = JSON.stringify(dv === undefined ? null : dv);
      const h = syncHash(j);
      const ob = this.outbox[coll] && this.outbox[coll][id];
      const known = ob ? ob.h : (base[id] && !base[id].del ? base[id].h : null);
      if (known === h) continue;
      this.setOutbox(coll, id, j); changed = true;
    }
    const ids = new Set([...Object.keys(base), ...Object.keys(this.outbox[coll] || {})]);
    for (const id of ids) {
      if (id in docs) continue;
      delete seen[id];
      const ob = this.outbox[coll] && this.outbox[coll][id];
      if (ob && ob.j === null) continue;
      const b = base[id];
      if ((!b || b.del) && ob && !this.inflight.has(this.key(coll, id))) { this.dropOutbox(coll, id); changed = true; continue; }
      if ((b && !b.del) || ob) { this.setOutbox(coll, id, null); changed = true; }
    }
    if (changed) { this.persistOutbox(); if (!this.importing) this.scheduleFlush(); }
  },

  // Used when the page is being hidden/closed: React may not have re-rendered yet, but every
  // setter has already written its value to localStorage.
  captureAllFromStorage() {
    if (!this.ready) return;
    for (const coll of Object.keys(this.reg)) {
      const s = lsGet(coll);
      if (s != null) { try { this.capture(coll, JSON.parse(s)); } catch {} }
      else if (this.latest[coll] !== undefined && _lsCacheOff.has(lsKey(coll))) this.capture(coll, this.latest[coll]);   // cache is off (no room): use what's on screen
    }
  },

  scheduleFlush(delay = 800) {
    clearTimeout(this.flushTimer);
    this.status('saving');
    this.flushTimer = setTimeout(() => this.flush(), delay);
  },

  async flush({ keepalive = false, manual = false } = {}) {
    clearTimeout(this.flushTimer);
    if (manual) { clearTimeout(this.retryTimer); this.failures = 0; }
    if (!this.ready || !getSession()) return;
    if (this.flushing) { this.flushAgain = true; return; }
    const items = [];
    for (const c in this.outbox) for (const i in this.outbox[c]) items.push({ c, i, e: this.outbox[c][i] });
    if (!items.length) { this.status('idle'); return; }
    this.flushing = true;
    this.flushAgain = false;
    this.status('saving');
    try {
      // Chunks: ≤ 50 docs and ~800 KB each (keepalive requests are capped at 64 KB by browsers).
      const limit = keepalive ? 60000 : 800000;
      let chunk = [], size = 0;
      const chunks = [];
      for (const it of items) {
        const len = (it.e.j ? it.e.j.length : 0) + 100;
        if (chunk.length && (chunk.length >= 50 || size + len > limit)) { chunks.push(chunk); chunk = []; size = 0; }
        chunk.push(it); size += len;
      }
      if (chunk.length) chunks.push(chunk);
      let merged = false;
      for (const ch of chunks) {
        const sent = ch.map(it => ({ c: it.c, i: it.i, b: it.e.b, j: it.e.j, h: it.e.h }));
        const body = JSON.stringify({ docs: sent.map(s => s.j === null ? { c: s.c, i: s.i, b: s.b, x: 1 } : { c: s.c, i: s.i, b: s.b, j: s.j }) });
        const ka = keepalive && body.length < 63000;
        sent.forEach(s => this.inflight.add(this.key(s.c, s.i)));
        let res;
        try { res = await api('/api/docs', { method: 'PUT', body, keepalive: ka }); }
        finally { sent.forEach(s => this.inflight.delete(this.key(s.c, s.i))); }
        const byKey = new Map(sent.map(s => [this.key(s.c, s.i), s]));
        for (const r of res.results || []) {
          const s = byKey.get(this.key(r.c, r.i));
          if (!s) continue;
          if (r.ok) {
            this.setBase(s.c, s.i, r.v, s.j, s.j === null);
            const cur = this.outbox[s.c] && this.outbox[s.c][s.i];
            if (cur && cur.h === s.h && cur.b === s.b) this.dropOutbox(s.c, s.i);
            else if (cur) this.rebase(cur, r.v, s.j);   // edited again while saving — next save builds on this version
          } else if (r.conflict) {
            merged = this.resolveConflict(s, r) || merged;
          }
        }
        this.persist();
        this.onChunk?.(sent.length);
      }
      this.failures = 0;
      this.status(merged ? 'merged' : (this.pendingCount() ? 'saving' : 'saved'));
    } catch (e) {
      if (e.isAuth) { this.flushing = false; this.status('idle'); this.onAuthLost?.(e); return; }
      this.failures++;
      this.lastError = e.message;
      const waits = [2, 5, 10, 20, 30, 60];
      const wait = waits[Math.min(this.failures - 1, waits.length - 1)] * 1000;
      if (this.failures >= 2 || e.code === 'doc_too_large' || navigator.onLine === false) this.status('error', e.message);
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.flush(), wait);
      this.flushing = false;
      return;
    }
    this.flushing = false;
    if (this.flushAgain || this.pendingCount()) this.scheduleFlush(300);
  },

  // Another device saved this document first: merge both edits, apply locally, queue the result.
  resolveConflict(sent, r) {
    const { c, i } = sent;
    const cur = (this.outbox[c] && this.outbox[c][i]) || { b: sent.b, j: sent.j, h: sent.h };
    const local = cur.j === null ? SYNC_DELETED : JSON.parse(cur.j);
    const remote = r.x ? SYNC_DELETED : r.d;
    const merged = this.importing ? local : syncMerge3(this.obBase(c, i, cur), local, remote);   // an import replaces, never merges
    const remoteJ = r.x ? null : JSON.stringify(r.d);
    this.setBase(c, i, r.v, remoteJ, !!r.x);
    if (syncEq(merged, remote)) this.dropOutbox(c, i);
    else {
      const j = merged === SYNC_DELETED ? null : JSON.stringify(merged);
      (this.outbox[c] || (this.outbox[c] = {}))[i] = { b: r.v, bj: remoteJ, j, h: j === null ? 'x' : syncHash(j) };
    }
    if (!syncEq(merged, local)) this.apply(c, { [i]: merged });
    return !syncEq(merged, local);
  },

  // Write specific documents into React state without touching anything else.
  apply(coll, changes) {
    const r = this.reg[coll];
    if (!r) return;
    const mode = SYNC_SPLITS[coll] || 'whole';
    const seen = this.seen[coll] || (this.seen[coll] = {});
    for (const id of Object.keys(changes)) { if (changes[id] === SYNC_DELETED) delete seen[id]; else seen[id] = changes[id]; }
    r.set(prev => {
      if (mode === 'whole') { const v = changes._; return v === SYNC_DELETED || v === undefined ? r.init : v; }
      if (mode === 'map' || mode === 'month') {
        const next = { ...(syncIsObj(prev) ? prev : {}) };
        for (const id of Object.keys(changes)) {
          const v = changes[id];
          if (mode === 'map') { if (v === SYNC_DELETED) delete next[id]; else next[id] = v; }
          else {
            for (const k of Object.keys(next)) if (syncMonthOf(k) === id) delete next[k];
            if (v !== SYNC_DELETED && syncIsObj(v)) Object.assign(next, v);
          }
        }
        return next;
      }
      // list
      const docs = syncSplit(coll, prev);
      for (const id of Object.keys(changes)) { if (changes[id] === SYNC_DELETED) delete docs[id]; else docs[id] = changes[id]; }
      return syncJoin(coll, docs);
    });
  },

  // First load on sign-in / app open. Server is the truth; this device's unsent edits are layered on top.
  async start(email) {
    this.email = email;
    let meta = null;
    try { meta = JSON.parse(lsGet('sync_meta') || 'null'); } catch {}
    try {   // the IndexedDB copy may be newer if localStorage was full
      const m2 = await Idb.get('meta');
      const j = m2.ok && m2.v ? JSON.parse(m2.v) : null;
      if (j && (!meta || (j.t || 0) > (meta.t || 0))) meta = j;
    } catch {}
    if (meta && meta.email !== email) { this.wipeLocal(); meta = null; }
    this.outbox = {};
    if (meta) {   // newest saved copy of the unsent changes wins (IndexedDB, localStorage, or the pre-v5.24 key)
      const snaps = [];
      const take = (txt) => { try { const o = JSON.parse(txt); if (o && typeof o.s === 'number' && o.o && typeof o.o === 'object') snaps.push(o); else if (o && typeof o === 'object' && !('s' in o)) snaps.push({ s: 0, o }); } catch {} };
      const a = lsGet('sync_outbox2'); if (a) take(a);
      const legacy = lsGet('sync_outbox'); if (legacy) take(legacy);
      try { const b = await Idb.get('outbox'); if (b.ok && b.v) take(b.v); } catch {}
      snaps.sort((x, y) => y.s - x.s);
      if (snaps.length) { this.outbox = snaps[0].o; this.obSeq = snaps[0].s; }
    }

    let data;
    try {
      data = await api('/api/docs');
    } catch (e) {
      if (e.isAuth || !meta) throw e;
      // Offline, but this device has synced before: work from the local copy and catch up later.
      this.base = {};
      for (const c in (meta.vers || {})) for (const i in meta.vers[c]) {
        const [v, h] = meta.vers[c][i];
        (this.base[c] || (this.base[c] = {}))[i] = h === 'x' ? { v, j: null, h: 'x', del: true } : { v, j: null, h };
      }
      this.cursor = meta.cursor || 0;
      // Work from our saved copy — localStorage first, then the IndexedDB copy kept when localStorage was full.
      // If a collection that has data on the server has NO copy here, going ahead would make the next edit
      // look like "delete everything else", so refuse to open offline instead.
      const copies = {};
      for (const coll of Object.keys(this.reg)) {
        let txt = lsGet(coll), fromIdb = false;
        if (txt == null) { const m = await Idb.get('cache:' + lsKey(coll)); if (m.ok && m.v != null) { txt = m.v; fromIdb = true; } }
        let val; try { if (txt != null) val = JSON.parse(txt); } catch { val = undefined; }
        if (val === undefined && Object.values(this.base[coll] || {}).some(b => b && !b.del)) {
          this.base = {}; this.outbox = {}; this.cursor = 0;
          throw new ApiError(0, 'no_local_copy', "You're offline and this device doesn't have a complete saved copy of your planner. Connect to the internet and open it again.");
        }
        copies[coll] = { val, fromIdb };
      }
      for (const coll of Object.keys(this.reg)) {
        this.seen[coll] = {};
        const { val, fromIdb } = copies[coll];
        if (val === undefined) continue;
        if (fromIdb) this.reg[coll].set(val);
        this.seenFrom(coll, val);
      }
      this.ready = true; this.offline = true;
      this.status('error', e.message);
      return { offline: true };
    }

    this.base = {};
    const server = {};
    for (const d of data.docs || []) {
      const j = JSON.stringify(d.d);
      this.setBase(d.c, d.i, d.v, j);
      (server[d.c] || (server[d.c] = {}))[d.i] = d.d;
    }
    // v5.96.0 — one-time copy for renamed collections (see SYNC_RENAMED). Only when the server has no document
    // at all under the new name; documents already waiting in the outbox are left alone.
    for (const [from, to] of SYNC_RENAMED) {
      if (!this.reg[to] || (server[to] && Object.keys(server[to]).length) || !server[from]) continue;
      for (const id of Object.keys(server[from])) {
        if (this.outbox[to] && this.outbox[to][id]) continue;
        this.setOutbox(to, id, JSON.stringify(server[from][id]));
      }
    }
    // Layer unsent local edits on top of the server copy.
    for (const c of Object.keys(this.outbox)) {
      for (const i of Object.keys(this.outbox[c])) {
        const ob = this.outbox[c][i];
        const sb = this.base[c] && this.base[c][i];
        const sv = sb ? server[c][i] : SYNC_DELETED;
        const local = ob.j === null ? SYNC_DELETED : JSON.parse(ob.j);
        const merged = (sb ? sb.v : 0) === ob.b ? local : syncMerge3(this.obBase(c, i, ob), local, sv);
        if (syncEq(merged, sv) || (merged === SYNC_DELETED && !sb)) { this.dropOutbox(c, i); continue; }
        this.rebase(ob, sb ? sb.v : 0, sb ? sb.j : null);
        ob.j = merged === SYNC_DELETED ? null : JSON.stringify(merged); ob.h = ob.j === null ? 'x' : syncHash(ob.j);
        const s = server[c] || (server[c] = {});
        if (merged === SYNC_DELETED) delete s[i]; else s[i] = merged;
      }
    }
    this.cursor = data.cursor || 0;
    this.seen = {};
    for (const coll of Object.keys(this.reg)) {
      const docs = server[coll];
      const value = docs && Object.keys(docs).length ? syncJoin(coll, docs) : this.reg[coll].init;
      this.seenFrom(coll, value);
      this.reg[coll].set(value);
    }
    this.ready = true; this.offline = false;
    this.persist();
    this.archiveLegacy();     // frees space the old Drive-era copy was taking
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch {}   // ask the browser not to evict our data
    if (this.pendingCount()) this.scheduleFlush(500); else this.status('idle');
    return { offline: false, empty: !(data.docs || []).length, values: Object.fromEntries(Object.keys(this.reg).map(c => [c, server[c] ? syncJoin(c, server[c]) : this.reg[c].init])) };
  },
  seenFrom(coll, value) { const docs = syncSplit(coll, value); this.seen[coll] = { ...docs }; },

  // Replace ALL of this person's data with `values` (a planner-data.json / backup object), upload it,
  // then read everything back and compare. Collections missing from the file reset to their defaults.
  async waitIdle() {   // wait (up to ~30s) for a save that's already running
    for (let n = 0; this.flushing && n < 300; n++) await new Promise(r => setTimeout(r, 100));
  },
  importValue(values, coll) {
    // Backups made before v5.96.0 hold the Projects under `goals`.
    for (const [from, to] of SYNC_RENAMED) if (coll === to && values && values[to] === undefined && Array.isArray(values[from])) return values[from];
    return values && Object.prototype.hasOwnProperty.call(values, coll) && values[coll] !== undefined ? values[coll] : this.reg[coll].init;
  },
  async importAll(values, onProgress) {
    if (!this.ready || this.offline || !getSession()) throw new Error("You're offline — connect and try again");
    await this.waitIdle();
    await this.pull();
    await this.waitIdle();
    this.importing = true;
    let total = 0;
    try {
      for (const coll of Object.keys(this.reg)) {
        const v = this.importValue(values, coll);
        this.capture(coll, v);
        this.reg[coll].set(v);
      }
      total = this.pendingCount();
      let done = 0;
      onProgress?.(0, total);
      this.onChunk = (n) => { done += n; onProgress?.(Math.min(done, total), total); };
      for (let attempt = 0; this.pendingCount() && attempt < 6; attempt++) {
        await this.waitIdle();
        await this.flush({ manual: true });
        if (this.pendingCount() && this.failures) throw new Error(this.lastError || 'Upload failed');
      }
      if (this.pendingCount()) throw new Error('Some items did not upload — try again');
    } finally {
      this.importing = false; this.onChunk = null;
      clearTimeout(this.retryTimer);
      this.persist();
      if (this.pendingCount()) this.scheduleFlush(5000);
    }
    const data = await api('/api/docs');
    const server = {};
    for (const d of data.docs || []) (server[d.c] || (server[d.c] = {}))[d.i] = d.d;
    const mismatches = [];
    for (const coll of Object.keys(this.reg)) {
      const got = server[coll] ? syncJoin(coll, server[coll]) : this.reg[coll].init;
      if (syncCanon(got) !== syncCanon(this.importValue(values, coll))) mismatches.push(coll);
    }
    this.cursor = Math.max(this.cursor, data.cursor || 0);
    this.persist();
    return { changes: total, mismatches };
  },

  // Fetch what other devices changed since our cursor.
  async pull() {
    if (!this.ready || this.pulling || this.importing || !getSession()) return;
    this.pulling = true;
    let merged = false;
    try {
      let more = true;
      while (more) {
        const r = await api('/api/changes?since=' + this.cursor);
        const changes = {};
        for (const d of r.docs || []) {
          const b = this.base[d.c] && this.base[d.c][d.i];
          if (b && b.v >= d.v) continue;                          // our own save, or older
          if (this.inflight.has(this.key(d.c, d.i))) continue;     // the in-flight save will report a conflict
          const remote = d.x ? SYNC_DELETED : d.d;
          const ob = this.outbox[d.c] && this.outbox[d.c][d.i];
          let value = remote;
          if (ob) {
            const local = ob.j === null ? SYNC_DELETED : JSON.parse(ob.j);
            value = syncMerge3(this.obBase(d.c, d.i, ob), local, remote);
            if (syncEq(value, remote)) this.dropOutbox(d.c, d.i);
            else {
              this.rebase(ob, d.v, d.x ? null : JSON.stringify(d.d));
              ob.j = value === SYNC_DELETED ? null : JSON.stringify(value); ob.h = ob.j === null ? 'x' : syncHash(ob.j);
            }
            if (!syncEq(value, local)) merged = true; else value = local;
          }
          this.setBase(d.c, d.i, d.v, d.x ? null : JSON.stringify(d.d), !!d.x);
          (changes[d.c] || (changes[d.c] = {}))[d.i] = value;
        }
        for (const c of Object.keys(changes)) this.apply(c, changes[c]);
        this.cursor = r.cursor;
        more = !!r.more;
      }
      this.offline = false;
      this.persist();
      if (merged) { this.status('merged'); this.scheduleFlush(300); }
      else if (this.pendingCount() && !this.flushing && this.failures) this.flush();
    } catch (e) {
      if (e.isAuth) this.onAuthLost?.(e);
    } finally { this.pulling = false; }
  },

  // Forget everything stored on this device for this app (sign-out / different account).
  wipeLocal() {
    for (const k of ['sync_meta', 'sync_outbox', 'sync_outbox2']) lsDel(k);
    Idb.clear(); _lsCacheOff.clear(); _lsMirrored.clear();
    try {
      const pre = APP_CONFIG.STORAGE_PREFIX;
      const keep = new Set(['session', 'email', 'profile', 'gtoken', 'gtoken_exp', 'oauth_state'].map(k => pre + k));
      // Collect first, then remove: browsers may reorder keys while items are being removed.
      const doomed = [];
      for (let n = 0; n < localStorage.length; n++) {
        const k = localStorage.key(n);
        if (k && k.startsWith(pre) && !keep.has(k)) doomed.push(k);
      }
      doomed.forEach(k => localStorage.removeItem(k));
    } catch {}
    this.base = {}; this.outbox = {}; this.seen = {}; this.cursor = 0; this.ready = false;
  },
};
// ═══ SYNC ENGINE END ═══
