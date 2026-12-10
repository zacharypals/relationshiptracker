// Client sync engine tests: two simulated devices against the real Worker.
// The engine is read straight out of src/engine.js (between the SYNC ENGINE markers) — the same code the app runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { makeD1, installFakeGoogle } from './d1shim.mjs';
import worker from '../src/index.js';
import { SPLITS, assembleBackup } from '../src/backup.js';

const here = dirname(fileURLToPath(import.meta.url));
const engineText = readFileSync(join(here, '..', '..', 'src', 'engine.js'), 'utf8');
const src = engineText.slice(engineText.indexOf('// ═══ SYNC ENGINE START'), engineText.indexOf('// ═══ SYNC ENGINE END'));
assert.ok(src.length > 1000, 'engine block found in src/engine.js');
globalThis.__fakeGoogle = installFakeGoogle();
const ORIGIN = 'https://example.github.io';

function device(env, name) {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
    key: (n) => [...store.keys()][n], get length() { return store.size; },
  };
  const net = { online: true };
  const fetchShim = async (url, init = {}) => {
    if (!net.online) throw new TypeError('Failed to fetch');
    return worker.fetch(new Request(url, { ...init, headers: { ...(init.headers || {}), Origin: ORIGIN } }), env);
  };
  const prelude = `
    const APP_CONFIG = { API_URL: 'https://api.test', STORAGE_PREFIX: 'rolo_' };
    function lsKey(k) { return APP_CONFIG.STORAGE_PREFIX + k; }
    function lsGet(k) { return localStorage.getItem(lsKey(k)); }
    function lsSet(k, v) { localStorage.setItem(lsKey(k), v); return true; }
    function lsSetRoom(k, v) { return lsSet(k, v); }
    const _lsCacheOff = new Set(), _lsMirrored = new Set();
    const LEGACY_LS_KEYS = [];
    const Idb = { get: async () => ({ ok: false }), set: async () => ({ ok: false }), del: async () => ({ ok: false }), clear() {}, setLatest: () => Promise.resolve(false) };
    function lsDel(k) { localStorage.removeItem(lsKey(k)); }
    function getSession() { return lsGet('session'); }
    class ApiError extends Error { constructor(s,c,m){super(m||c);this.status=s;this.code=c;} get isAuth(){return this.status===401||(this.status===403&&this.code==='not_allowed');} }
    async function api(path, { method = 'GET', body, keepalive } = {}) {
      const headers = { Authorization: 'Bearer ' + getSession() };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      let res;
      try { res = await fetch(APP_CONFIG.API_URL + path, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }); }
      catch (e) { throw new ApiError(0, 'network', 'Network error'); }
      let data = null; try { data = await res.json(); } catch {}
      if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'http', (data && data.error) || 'http');
      return data;
    }
  `;
  const factory = new Function('localStorage', 'fetch', 'navigator', 'setTimeout', 'clearTimeout',
    `${prelude}\n${src}\nreturn { Sync, SYNC_SPLITS, syncSplit, syncJoin, syncMerge3, SYNC_NO_BASE, SYNC_DELETED };`);
  const timers = [];
  const fakeSetTimeout = (fn, ms) => (ms <= 100 ? setTimeout(fn, 1) : (timers.push(fn), timers.length));
  const lib = factory(localStorage, fetchShim, { get onLine() { return net.online; } }, fakeSetTimeout, () => {});
  const state = {}, statuses = [];
  const dev = {
    name, store, net, lib, state, statuses, Sync: lib.Sync,
    register(coll, init) {
      state[coll] = init;
      lib.Sync.register(coll, init, (v) => { state[coll] = typeof v === 'function' ? v(state[coll]) : v; store.set('rolo_' + coll, JSON.stringify(state[coll])); });
    },
    edit(coll, fn) { state[coll] = fn(state[coll]); store.set('rolo_' + coll, JSON.stringify(state[coll])); lib.Sync.capture(coll, state[coll]); },
    async signIn(email) {
      const r = await worker.fetch(new Request('https://api.test/auth/exchange', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ code: `code:${email}`, redirect_uri: env.REDIRECT_URI }),
      }), env);
      const d = await r.json(); localStorage.setItem('rolo_session', d.session_token); return d;
    },
    flush() { return lib.Sync.flush({ manual: true }); },
  };
  lib.Sync.onStatus = (s) => statuses.push(s.kind);
  return dev;
}
function makeEnv() {
  return {
    DB: makeD1(join(here, '..', 'migrations')), ALLOWED_ORIGIN: ORIGIN, REDIRECT_URI: 'https://example.github.io/rolodex/oauth.html',
    GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's', ALLOWED_EMAILS: 'christine@example.com,zach@example.com',
    TOKEN_ENC_KEY: Buffer.alloc(32, 3).toString('base64'),
  };
}
const COLLS = { people: {}, interactions: {}, groups: {}, reviews: {}, changesets: {}, settings: {} };
async function boot(env, name, email = 'christine@example.com') {
  const d = device(env, name);
  for (const [c, init] of Object.entries(COLLS)) d.register(c, structuredClone(init));
  await d.signIn(email); await d.Sync.start(email);
  return d;
}
const person = (id, first, extra = {}) => ({ id, name: { first }, createdAt: 'x', updatedAt: 'x', ...extra });

test('the app\'s split table and the backup split table are identical (the known trap)', () => {
  const { lib } = device(makeEnv(), 'x');
  assert.deepEqual(lib.SYNC_SPLITS, SPLITS);
  for (const c of Object.keys(COLLS)) assert.ok(/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(c));
});

test('each person, interaction and group is its own document; settings is one document', () => {
  const { lib } = device(makeEnv(), 'x');
  const people = { p_1: person('p_1', 'Anna'), p_2: person('p_2', 'Ben') };
  assert.deepEqual(Object.keys(lib.syncSplit('people', people)), ['p_1', 'p_2']);
  assert.deepEqual(lib.syncJoin('people', lib.syncSplit('people', people)), people);
  assert.deepEqual(Object.keys(lib.syncSplit('settings', { id: 'main', interactionTypes: [] })), ['_']);
});

test('save, then a new device loads the same data; only changed documents are sent; another person sees nothing', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna'), p_2: person('p_2', 'Ben') }));
  await a.flush();
  assert.equal(a.Sync.pendingCount(), 0);
  const before = env.DB.stats.rowsWritten;
  a.edit('people', (p) => ({ ...p, p_2: person('p_2', 'Benjamin') }));
  await a.flush();
  const docs = (await env.DB.prepare('SELECT doc_id, version FROM docs WHERE collection = ? ORDER BY doc_id').bind('people').all()).results;
  assert.deepEqual(docs.map((d) => [d.doc_id, d.version]), [['p_1', 1], ['p_2', 2]]);
  assert.ok(env.DB.stats.rowsWritten - before < 8, 'only one person document was rewritten');
  const b = await boot(env, 'laptop');
  assert.equal(b.state.people.p_2.name.first, 'Benjamin');
  const z = await boot(env, 'zach-phone', 'zach@example.com');
  assert.deepEqual(z.state.people, {});
});

test('two devices: edits to different people arrive by polling; the same person edited on both merges field by field', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone'), b = await boot(env, 'laptop');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna', { headline: 'Comedian' }) }));
  await a.flush(); await b.Sync.pull();
  assert.equal(b.state.people.p_1.headline, 'Comedian');
  // both edit Anna while offline from each other: different fields
  a.edit('people', (p) => ({ ...p, p_1: { ...p.p_1, notes: 'from phone' } }));
  b.edit('people', (p) => ({ ...p, p_1: { ...p.p_1, work: { company: 'Westbridge' } } }));
  await a.flush(); await b.flush();      // b's save conflicts → merged locally and re-queued
  assert.ok(b.statuses.includes('merged'));
  await b.flush(); await a.Sync.pull(); await b.Sync.pull();
  for (const d of [a, b]) {
    assert.equal(d.state.people.p_1.notes, 'from phone'); assert.equal(d.state.people.p_1.work.company, 'Westbridge'); assert.equal(d.state.people.p_1.headline, 'Comedian');
  }
});

test('lists of items with ids merge item by item (two devices each add a memory cue)', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone'), b = await boot(env, 'laptop');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna', { memoryCues: [{ id: 'c1', text: 'red hair' }] }) }));
  await a.flush(); await b.Sync.pull();
  a.edit('people', (p) => ({ ...p, p_1: { ...p.p_1, memoryCues: [...p.p_1.memoryCues, { id: 'c2', text: 'from phone' }] } }));
  b.edit('people', (p) => ({ ...p, p_1: { ...p.p_1, memoryCues: [...p.p_1.memoryCues, { id: 'c3', text: 'from laptop' }] } }));
  await a.flush(); await b.flush(); await b.flush(); await a.Sync.pull(); await b.Sync.pull();
  for (const d of [a, b]) assert.deepEqual(d.state.people.p_1.memoryCues.map((x) => x.id).sort(), ['c1', 'c2', 'c3']);
});

test('deleting a person propagates; offline edits wait in the outbox, survive a restart, then upload', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone'), b = await boot(env, 'laptop');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna'), p_2: person('p_2', 'Ben') }));
  await a.flush(); await b.Sync.pull();
  a.edit('people', (p) => { const n = { ...p }; delete n.p_1; return n; });
  await a.flush(); await b.Sync.pull();
  assert.deepEqual(Object.keys(b.state.people), ['p_2']);
  // offline edit, then "close the app" (new device object, same storage), then reconnect
  b.net.online = false;
  b.edit('people', (p) => ({ ...p, p_3: person('p_3', 'Cara') }));
  await b.flush();
  assert.equal(b.Sync.pendingCount(), 1);
  const b2 = device(env, 'laptop-restarted'); b2.store = b.store;
  const reopened = device(env, 'reopened');
  for (const [k, v] of b.store) reopened.store.set(k, v);
  for (const [c, init] of Object.entries(COLLS)) reopened.register(c, structuredClone(init));
  await reopened.Sync.start('christine@example.com');
  assert.equal(reopened.Sync.pendingCount(), 1, 'the unsent edit was restored from storage');
  await reopened.flush();
  assert.equal(reopened.Sync.pendingCount(), 0);
  await a.Sync.pull();
  assert.ok(a.state.people.p_3, 'the offline-created person reached the other device');
});

test('signing in as someone else on the same device clears the previous person\'s data', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna') })); await a.flush();
  await a.signIn('zach@example.com');
  await a.Sync.start('zach@example.com');
  assert.deepEqual(a.state.people, {});
  assert.equal(a.store.get('rolo_people'), '{}');
});

test('round trip: app data → D1 → nightly backup file has exactly the same people', async () => {
  const env = makeEnv();
  const a = await boot(env, 'phone');
  a.edit('people', (p) => ({ ...p, p_1: person('p_1', 'Anna'), p_2: person('p_2', 'Ben') }));
  a.edit('interactions', (i) => ({ ...i, i_1: { id: 'i_1', personId: 'p_1', typeId: 'text', when: { value: '2026-12-01', precision: 'day' } } }));
  a.edit('settings', () => ({ id: 'main', interactionTypes: [{ id: 't_1', label: 'WhatsApp' }] }));
  await a.flush();
  const rows = (await env.DB.prepare('SELECT collection, doc_id, data FROM docs WHERE deleted = 0').all()).results;
  const backup = JSON.parse(assembleBackup(rows));
  assert.deepEqual(backup.people, a.state.people);
  assert.deepEqual(backup.interactions, a.state.interactions);
  assert.deepEqual(backup.settings, a.state.settings);
});
