// Worker tests against real SQLite + fake Google + fake R2.  Run: node --test worker/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { makeD1, installFakeGoogle } from './d1shim.mjs';
import worker from '../src/index.js';
import { assembleBackup, SPLITS } from '../src/backup.js';

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://example.github.io';
const REDIRECT = 'https://example.github.io/rolodex/oauth.html';
const google = installFakeGoogle();

class FakeR2 {
  constructor() { this.m = new Map(); }
  async put(k, buf) { this.m.set(k, new Uint8Array(buf.slice ? buf.slice(0) : buf)); (this.t = this.t || new Map()).set(k, Date.now()); }
  async get(k) { const v = this.m.get(k); return v ? { body: v, arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) } : null; }
  async delete(keys) { for (const k of [].concat(keys)) this.m.delete(k); }
  async list({ prefix = '', limit = 1000 } = {}) { const objects = [...this.m.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((key) => ({ key, uploaded: new Date((this.t || new Map()).get(key) || 0) })); return { objects, truncated: false }; }
}

function makeEnv() {
  return {
    DB: makeD1(join(here, '..', 'migrations')), PHOTOS: new FakeR2(),
    ALLOWED_ORIGIN: ORIGIN, REDIRECT_URI: REDIRECT, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret',
    ALLOWED_EMAILS: 'christine@example.com, zach@example.com',
    TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
  };
}
async function call(env, method, path, { body, token, raw } = {}) {
  const headers = { Origin: ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  const res = await worker.fetch(new Request('https://api.test' + path, {
    method, headers, body: body === undefined ? undefined : (raw ? body : JSON.stringify(body)),
  }), env);
  const buf = new Uint8Array(await res.arrayBuffer());
  let data = null; try { data = JSON.parse(new TextDecoder().decode(buf)); } catch {}
  return { status: res.status, data, bytes: buf, headers: res.headers };
}
async function signIn(env, email, flag = '') {
  const r = await call(env, 'POST', '/auth/exchange', { body: { code: `code:${email}${flag ? ':' + flag : ''}`, redirect_uri: REDIRECT } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
const put = (env, token, docs) => call(env, 'PUT', '/api/docs', { token, body: { docs } });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test('health, CORS, and no wildcard for other origins', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  const other = await worker.fetch(new Request('https://x/health', { headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await call(env, 'GET', '/nope')).status, 404);
});

test('sign-in: only allowlisted emails; wrong redirect and bad code are refused; sessions expire; removal locks out', async () => {
  const env = makeEnv();
  const ok = await signIn(env, 'christine@example.com');
  assert.ok(ok.session_token && ok.email === 'christine@example.com');
  assert.equal((await call(env, 'POST', '/auth/exchange', { body: { code: 'code:stranger@example.com', redirect_uri: REDIRECT } })).status, 403);
  assert.equal((await call(env, 'POST', '/auth/exchange', { body: { code: 'code:zach@example.com', redirect_uri: 'https://evil.example/x' } })).status, 400);
  assert.equal((await call(env, 'POST', '/auth/exchange', { body: { code: 'bad', redirect_uri: REDIRECT } })).status, 400);
  assert.equal((await call(env, 'GET', '/api/docs')).status, 401);
  assert.equal((await call(env, 'GET', '/api/docs', { token: ok.session_token })).status, 200);
  await env.DB.prepare('UPDATE sessions SET expires_at = ?').bind(Date.now() - 1).run();
  assert.equal((await call(env, 'GET', '/api/docs', { token: ok.session_token })).data.error, 'session_expired');
  const again = await signIn(env, 'christine@example.com');
  env.ALLOWED_EMAILS = 'zach@example.com';
  const gone = await call(env, 'GET', '/api/docs', { token: again.session_token });
  assert.equal(gone.status, 403);
  await call(env, 'POST', '/auth/logout', { token: ok.session_token });
});

test('docs: create, update, conflict, delete, changes feed, isolation between people', async () => {
  const env = makeEnv();
  const a = (await signIn(env, 'christine@example.com')).session_token;
  const b = (await signIn(env, 'zach@example.com')).session_token;
  let r = await put(env, a, [{ c: 'people', i: 'p_aaaaaaaaaaaa', b: 0, j: JSON.stringify({ id: 'p_aaaaaaaaaaaa', name: { full: 'Anna' } }) }]);
  assert.deepEqual(r.data.results.map((x) => [x.ok, x.v]), [[1, 1]]);
  r = await put(env, a, [{ c: 'people', i: 'p_aaaaaaaaaaaa', b: 1, j: '{"name":{"full":"Anna R"}}' }]);
  assert.equal(r.data.results[0].v, 2);
  r = await put(env, a, [{ c: 'people', i: 'p_aaaaaaaaaaaa', b: 1, j: '{"name":{"full":"stale"}}' }]);   // stale base → conflict carries server copy
  assert.equal(r.data.results[0].conflict, 1);
  assert.deepEqual(r.data.results[0].d, { name: { full: 'Anna R' } });
  // Zachary sees none of Christine's data and cannot overwrite it by guessing ids
  assert.deepEqual((await call(env, 'GET', '/api/docs', { token: b })).data.docs, []);
  r = await put(env, b, [{ c: 'people', i: 'p_aaaaaaaaaaaa', b: 0, j: '{"mine":true}' }]);
  assert.equal(r.data.results[0].ok, 1);
  assert.deepEqual((await call(env, 'GET', '/api/docs', { token: a })).data.docs.map((d) => d.d), [{ name: { full: 'Anna R' } }]);
  // changes feed + tombstones
  const cur = (await call(env, 'GET', '/api/docs', { token: a })).data.cursor;
  await put(env, a, [{ c: 'people', i: 'p_aaaaaaaaaaaa', b: 2, x: 1 }]);
  const ch = await call(env, 'GET', `/api/changes?since=${cur}`, { token: a });
  assert.equal(ch.data.docs.length, 1); assert.equal(ch.data.docs[0].x, 1);
  assert.deepEqual((await call(env, 'GET', '/api/docs', { token: a })).data.docs, []);
});

test('docs: validation and limits', async () => {
  const env = makeEnv();
  const a = (await signIn(env, 'christine@example.com')).session_token;
  assert.equal((await put(env, a, [{ c: 'bad name', i: 'x', b: 0, j: '{}' }])).status, 400);
  assert.equal((await put(env, a, [])).status, 400);
  assert.equal((await put(env, a, [{ c: 'people', i: 'x', b: -1, j: '{}' }])).status, 400);
  assert.equal((await put(env, a, [{ c: 'people', i: 'x', b: 0, j: 'x'.repeat(1_900_001) }])).status, 413);
});

test('photos: upload/read/delete are per person; the user id comes from the session; JPEG only; size caps', async () => {
  const env = makeEnv();
  const a = (await signIn(env, 'christine@example.com')).session_token;
  const b = (await signIn(env, 'zach@example.com')).session_token;
  let r = await call(env, 'PUT', '/api/photos/ph_abc12345?v=full', { token: a, body: JPEG, raw: true });
  assert.equal(r.status, 200);
  assert.equal((await call(env, 'PUT', '/api/photos/ph_abc12345?v=thumb', { token: a, body: JPEG, raw: true })).status, 200);
  r = await call(env, 'GET', '/api/photos/ph_abc12345?v=full', { token: a });
  assert.equal(r.status, 200); assert.deepEqual([...r.bytes], [...JPEG]);
  assert.match(r.headers.get('Cache-Control'), /private/);
  assert.equal((await call(env, 'GET', '/api/photos/ph_abc12345?v=full', { token: b })).status, 404);   // Zachary can't see Christine's photo
  assert.equal((await call(env, 'GET', '/api/photos/ph_abc12345?v=full')).status, 401);
  assert.equal([...env.PHOTOS.m.keys()].every((k) => k.startsWith('u/')), true);
  assert.equal((await call(env, 'PUT', '/api/photos/ph_abc12345?v=full', { token: a, body: new Uint8Array([1, 2, 3, 4]), raw: true })).status, 400);
  assert.equal((await call(env, 'PUT', '/api/photos/ph_abc12345?v=thumb', { token: a, body: new Uint8Array(600_001).fill(0xff), raw: true })).status, 413);
  assert.equal((await call(env, 'PUT', '/api/photos/..%2Fx?v=full', { token: a, body: JPEG, raw: true })).status, 400);
  assert.equal((await call(env, 'PUT', '/api/photos/ph_ABC?v=full', { token: a, body: JPEG, raw: true })).status, 400);
  await call(env, 'DELETE', '/api/photos/ph_abc12345', { token: b });                      // Zachary's delete touches only his own keys
  assert.equal((await call(env, 'GET', '/api/photos/ph_abc12345?v=thumb', { token: a })).status, 200);
  await call(env, 'DELETE', '/api/photos/ph_abc12345', { token: a });
  assert.equal(env.PHOTOS.m.size, 0);
});

test('backup: skipped when empty, written when there is data, own Drive per person; manual never overwrites nightly', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com');
  let r = await call(env, 'POST', '/api/backup', { token: a.session_token });
  assert.equal(r.data.status, 'skipped_empty');
  await put(env, a.session_token, [
    { c: 'people', i: 'p_1', b: 0, j: '{"id":"p_1"}' }, { c: 'people', i: 'p_2', b: 0, j: '{"id":"p_2"}' },
    { c: 'settings', i: '_', b: 0, j: '{"id":"main"}' },
  ]);
  await env.DB.prepare('UPDATE users SET last_backup_at = 1').run();
  r = await call(env, 'POST', '/api/backup', { token: a.session_token });
  assert.equal(r.data.status, 'ok'); assert.match(r.data.file, /^rolodex-backup-\d{4}-\d{2}-\d{2}-manual-\d{4}\.json$/);
  const drive = google.drives.get('christine@example.com');
  const files = [...drive.values()].filter((f) => !f.folder);
  assert.equal(files.length, 1);
  const parsed = JSON.parse(files[0].content);
  assert.deepEqual(Object.keys(parsed.people).sort(), ['p_1', 'p_2']);
  assert.deepEqual(parsed.settings, { id: 'main' });
  assert.equal(google.drives.get('zach@example.com'), undefined);
  await env.DB.prepare('UPDATE users SET last_backup_at = 1').run();
  const me = await call(env, 'GET', '/api/me', { token: a.session_token });
  assert.equal(me.data.drive_ok, true);
});

test('backup: no Drive permission is reported, and the nightly cron backs up each allowed person', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com', 'nodrive');
  await put(env, a.session_token, [{ c: 'people', i: 'p_1', b: 0, j: '{"id":"p_1"}' }]);
  await env.DB.prepare('UPDATE users SET last_backup_at = 1').run();
  const r = await call(env, 'POST', '/api/backup', { token: a.session_token });
  assert.equal(r.data.status, 'needs_drive');
  const env2 = makeEnv();
  for (const e of ['christine@example.com', 'zach@example.com']) {
    const s = await signIn(env2, e);
    await put(env2, s.session_token, [{ c: 'people', i: 'p_1', b: 0, j: '{"id":"p_1"}' }]);
  }
  const waits = [];
  await worker.scheduled({}, env2, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  const rows = (await env2.DB.prepare('SELECT email, last_backup_status s FROM users ORDER BY email').all()).results;
  assert.deepEqual(rows.map((x) => x.s), ['ok', 'ok']);
});

test('assembleBackup: map collections become {id: doc}, single-document collections are written whole', () => {
  const text = assembleBackup([
    { collection: 'people', doc_id: 'p_1', data: '{"a":1}' }, { collection: 'people', doc_id: 'p_2', data: '{"a":2}' },
    { collection: 'settings', doc_id: '_', data: '{"id":"main"}' },
  ], new Date('2026-12-09T00:00:00Z'));
  const j = JSON.parse(text);
  assert.deepEqual(j.people, { p_1: { a: 1 }, p_2: { a: 2 } });
  assert.deepEqual(j.settings, { id: 'main' });
  assert.deepEqual(Object.keys(SPLITS).sort(), ['changesets', 'groups', 'interactions', 'people', 'proposals', 'reviews']);
});

// ── Assistant access (keys + MCP connector + proposals) ──
const rpc = (env, key, method, params, id = 1) => call(env, 'POST', `/mcp/${key}`, { body: { jsonrpc: '2.0', id, method, params } });
const tool = async (env, key, name, args = {}) => (await rpc(env, key, 'tools/call', { name, arguments: args })).data.result;
async function makeKey(env, token, label = 'Claude') {
  const r = await call(env, 'POST', '/api/assistant-keys', { token, body: { label } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
const goodImport = { schema: 'relationship-app-import', version: 1, sourceLabel: 'Test', people: [{ ref: 'tmp-1', action: 'create', fields: { name: { first: 'Ada' }, headline: 'Mathematician' } }] };

test('assistant keys: made by a signed-in user, shown once, stored hashed, listed without the key, revocable', async () => {
  const env = makeEnv();
  const { session_token: t } = await signIn(env, 'christine@example.com');
  assert.equal((await call(env, 'POST', '/api/assistant-keys', { body: { label: 'x' } })).status, 401);   // no session
  const k = await makeKey(env, t);
  assert.match(k.key, /^rk_/); assert.ok(k.url.endsWith('/mcp/' + k.key));
  const row = await env.DB.prepare('SELECT key_hash FROM assistant_keys').first();
  assert.ok(row.key_hash && !row.key_hash.includes(k.key));
  const list = await call(env, 'GET', '/api/assistant-keys', { token: t });
  assert.equal(list.data.keys.length, 1); assert.equal(JSON.stringify(list.data).includes(k.key), false);
  assert.equal((await rpc(env, k.key, 'ping')).status, 200);
  assert.equal((await call(env, 'DELETE', '/api/assistant-keys/' + k.id, { token: t })).status, 200);
  assert.equal((await rpc(env, k.key, 'ping')).status, 401);
  assert.equal((await call(env, 'GET', '/api/assistant-keys', { token: t })).data.keys.length, 0);
  for (let i = 0; i < 5; i++) await makeKey(env, t);
  assert.equal((await call(env, 'POST', '/api/assistant-keys', { token: t, body: {} })).status, 400);   // at most 5 active keys
});

test('connector: MCP handshake, tool list, bad keys refused, removed email locks the key out', async () => {
  const env = makeEnv();
  const { session_token: t } = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, t);
  const init = await rpc(env, k.key, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.data.result.serverInfo.name, 'rolodex'); assert.ok(init.data.result.capabilities.tools);
  const note = await call(env, 'POST', `/mcp/${k.key}`, { body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.equal(note.status, 202);
  const tl = await rpc(env, k.key, 'tools/list');
  assert.deepEqual(tl.data.result.tools.map((x) => x.name).sort(), ['add_photo_file', 'get_import_format', 'list_people', 'propose_changes', 'start_photo_upload']);
  assert.equal((await rpc(env, 'rk_' + 'a'.repeat(40), 'ping')).status, 401);
  assert.equal((await rpc(env, 'nonsense', 'ping')).status, 401);
  assert.equal((await call(env, 'GET', `/mcp/${k.key}`)).status, 405);
  assert.ok((await tool(env, k.key, 'get_import_format')).content[0].text.includes('RULES'));
  env.ALLOWED_EMAILS = 'zach@example.com';
  assert.equal((await rpc(env, k.key, 'ping')).status, 401);
});

test('propose_changes: saved only as a pending proposal in that user\'s own data; nothing else is written; roster has no private notes', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com'), b = await signIn(env, 'zach@example.com');
  const k = await makeKey(env, a.session_token);
  await put(env, a.session_token, [
    { c: 'people', i: 'p_1', b: 0, j: JSON.stringify({ id: 'p_1', name: { first: 'Grace', last: 'Hopper' }, headline: 'Admiral', notes: 'SECRET NOTE', contact: { handles: [{ handle: '@grace' }] } }) },
  ]);
  const ros = await tool(env, k.key, 'list_people', { search: 'grace' });
  const rd = JSON.parse(ros.content[0].text);
  assert.equal(rd.roster.length, 1); assert.equal(rd.roster[0].name, 'Grace Hopper'); assert.deepEqual(rd.roster[0].handles, ['@grace']);
  assert.equal(ros.content[0].text.includes('SECRET NOTE'), false);
  const r = await tool(env, k.key, 'propose_changes', { import: goodImport, note: 'from chat' });
  assert.ok(!r.isError, JSON.stringify(r));
  const mine = await call(env, 'GET', '/api/docs', { token: a.session_token });
  const props = mine.data.docs.filter((d) => d.c === 'proposals');
  assert.equal(props.length, 1); assert.equal(props[0].d.status, 'pending'); assert.equal(props[0].d.from, 'Claude'); assert.equal(props[0].d.counts.people, 1);
  assert.equal(mine.data.docs.filter((d) => d.c === 'people').length, 1);   // still only the one person; nothing was added
  const theirs = await call(env, 'GET', '/api/docs', { token: b.session_token });
  assert.equal(theirs.data.docs.length, 0);
});

test('propose_changes: bad or oversized input is refused, and too many waiting proposals are refused', async () => {
  const env = makeEnv();
  const { session_token: t } = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, t);
  for (const bad of [{}, { import: 'x' }, { import: { people: [] } }, { import: { people: Array.from({ length: 51 }, () => ({})) } },
    { import: { people: [{ fields: { notes: 'x'.repeat(250_000) } }] } }]) {
    assert.equal((await tool(env, k.key, 'propose_changes', bad)).isError, true);
  }
  for (let i = 0; i < 20; i++) assert.ok(!(await tool(env, k.key, 'propose_changes', { import: goodImport })).isError);
  assert.equal((await tool(env, k.key, 'propose_changes', { import: goodImport })).isError, true);
  assert.equal((await rpc(env, k.key, 'tools/call', { name: 'nope', arguments: {} })).data.error.code, -32602);
});

test('geocode: needs a session, checks the address, and asks only the Census geocoder', async () => {
  const env = makeEnv();
  const t = (await signIn(env, 'zach@example.com')).session_token;
  const prev = globalThis.fetch; const seen = []; let mode = 'ok';
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('https://geocoding.geo.census.gov/')) return prev(input, init);
    seen.push(url);
    if (mode === 'down') return new Response('nope', { status: 500 });
    if (mode === 'none') return Response.json({ result: { addressMatches: [] } });
    return Response.json({ result: { addressMatches: [{ matchedAddress: '1 MAIN ST, VAN NUYS, CA, 91401', coordinates: { x: -118.44912345, y: 34.18654321 } }] } });
  };
  try {
    assert.equal((await call(env, 'GET', '/api/geocode?address=1%20Main%20St')).status, 401);
    assert.equal((await call(env, 'GET', '/api/geocode?address=', { token: t })).status, 400);
    assert.equal((await call(env, 'GET', '/api/geocode?address=' + 'x'.repeat(201), { token: t })).status, 400);
    assert.equal(seen.length, 0);
    const ok = await call(env, 'GET', '/api/geocode?address=' + encodeURIComponent('1 Main St, Van Nuys, CA'), { token: t });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.data.found, ok.data.lat, ok.data.lng], [true, 34.18654, -118.44912]);
    const u = new URL(seen[0]);
    assert.equal(u.searchParams.get('address'), '1 Main St, Van Nuys, CA');
    assert.equal(u.searchParams.get('format'), 'json');
    mode = 'none';
    assert.deepEqual((await call(env, 'GET', '/api/geocode?address=Nowhere%20Land%20123', { token: t })).data, { found: false });
    mode = 'down';
    const bad = await call(env, 'GET', '/api/geocode?address=1%20Main%20St', { token: t });
    assert.equal(bad.status, 502);
    assert.equal(bad.data.error, 'geocoder_unavailable');
  } finally { globalThis.fetch = prev; }
});

// ── assistant photos: a small photo can ride inside a proposal; the server only checks it ──
const jpegB64 = (n = 3000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]).toString('base64');
const withPhoto = (photo, extra = {}) => ({ ...goodImport, people: [{ ...goodImport.people[0], fields: { ...goodImport.people[0].fields, photo }, ...extra }] });

test('propose_changes: a small photo is accepted, kept only inside the pending proposal, and counted', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, a.session_token);
  const data = jpegB64();
  const r = await tool(env, k.key, 'propose_changes', { import: withPhoto({ data, caption: 'Profile photo' }) });
  assert.ok(!r.isError, JSON.stringify(r)); assert.match(r.content[0].text, /1 with a photo/);
  const docs = (await call(env, 'GET', '/api/docs', { token: a.session_token })).data.docs;
  const prop = docs.find((d) => d.c === 'proposals');
  assert.equal(prop.d.counts.photos, 1); assert.equal(prop.d.data.people[0].fields.photo.data, data);
  assert.equal(docs.filter((d) => d.c === 'people').length, 0);   // nothing was saved as a person, and no photo object was written
});

test('propose_changes: photos are refused when too big, not base64, not JPEG/PNG, malformed, or too many; their bytes do not use up the text limit', async () => {
  const env = makeEnv();
  const { session_token: t } = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, t);
  const bad = [
    withPhoto({ data: jpegB64(70_000) }),                                  // over 80,000 characters of base64
    withPhoto({ data: 'data:image/jpeg;base64,' + jpegB64() }),            // prefix not allowed
    withPhoto({ data: jpegB64().slice(0, 40) + '\n' + jpegB64().slice(40, 80) }),
    withPhoto({ data: Buffer.from('GIF89a-not-allowed-here').toString('base64') }),
    withPhoto({ data: '' }), withPhoto('nope'), withPhoto({ data: 5 }), withPhoto({ data: jpegB64(), caption: 7 }),
    { ...goodImport, people: Array.from({ length: 5 }, (_, i) => ({ ref: 't' + i, fields: { name: { first: 'P' + i }, headline: 'x', photo: { data: jpegB64() } } })) },
  ];
  for (const b of bad) { const r = await tool(env, k.key, 'propose_changes', { import: b }); assert.equal(r.isError, true, JSON.stringify(b).slice(0, 120)); assert.match(r.content[0].text, /Nothing was sent/); }
  // PNG is fine, and four photos of ~58 KB each (over 200,000 characters in total) still pass because photo bytes have their own limits
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]).toString('base64');
  assert.ok(!(await tool(env, k.key, 'propose_changes', { import: withPhoto({ data: png }) })).isError);
  const four = { ...goodImport, people: Array.from({ length: 4 }, (_, i) => ({ ref: 't' + i, fields: { name: { first: 'P' + i }, headline: 'x', photo: { data: jpegB64(58_000) } } })) };
  assert.ok(!(await tool(env, k.key, 'propose_changes', { import: four })).isError);
  // the normal text limit still applies to everything else
  assert.equal((await tool(env, k.key, 'propose_changes', { import: withPhoto({ data: jpegB64() }, { notes: 'x'.repeat(250_000) }) })).isError, true);
});

test('connector text: tells assistants how to send a photo, with its limits', async () => {
  const env = makeEnv();
  const { session_token: t } = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, t);
  const txt = (await tool(env, k.key, 'get_import_format')).content[0].text;
  assert.match(txt, /fields\.photo/); assert.match(txt, /start_photo_upload/); assert.match(txt, /At most 4 photos/);
  assert.equal(/No photos/.test(txt), false);
});

// ── photo uploads: the file goes straight to the server; propose_changes swaps the ref for the stored bytes ──
const realJpeg = (n = 3000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7), Buffer.from([0xff, 0xd9])]);
const upUrl = async (env, key) => { const t = await tool(env, key, 'start_photo_upload'); assert.ok(!t.isError, JSON.stringify(t)); return new URL(t.content[0].text.match(/"(https:\/\/[^"]+\/upload\/[^"]+)"/)[1]).pathname; };
const upload = (env, path, body, method = 'PUT') => call(env, method, path, { body, raw: true });

test('photo upload: start_photo_upload, PUT the file, then propose with the ref; the proposal holds the exact bytes and the parked copy is removed', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, a.session_token);
  const bytes = realJpeg();
  const up = await upload(env, await upUrl(env, k.key), bytes);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.match(up.data.ref, /^up_[a-f0-9]{24}$/); assert.equal(up.data.bytes, bytes.length); assert.equal(up.data.type, 'image/jpeg');
  assert.equal(env.PHOTOS.m.size, 1);
  const r = await tool(env, k.key, 'propose_changes', { import: withPhoto({ ref: up.data.ref, caption: 'c' }) });
  assert.ok(!r.isError, JSON.stringify(r)); assert.match(r.content[0].text, /1 with a photo/);
  const prop = (await call(env, 'GET', '/api/docs', { token: a.session_token })).data.docs.find((d) => d.c === 'proposals');
  assert.equal(prop.d.data.people[0].fields.photo.data, bytes.toString('base64'));
  assert.equal(prop.d.data.people[0].fields.photo.ref, undefined);
  assert.equal(env.PHOTOS.m.size, 0);
  const again = await tool(env, k.key, 'propose_changes', { import: withPhoto({ ref: up.data.ref }) });   // already used
  assert.equal(again.isError, true); assert.match(again.content[0].text, /not found/);
});

test('photo upload: damaged or cut-off files, wrong types, oversize, bad/expired/forged tokens, and other people\'s refs are refused', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com');
  const b = await signIn(env, 'zach@example.com');
  const ka = await makeKey(env, a.session_token), kb = await makeKey(env, b.session_token);
  const path = await upUrl(env, ka.key);
  assert.equal((await upload(env, path, realJpeg().subarray(0, 1500))).status, 400);          // cut off: no end marker
  assert.equal((await upload(env, path, Buffer.from('hello world, not an image'))).status, 400);
  assert.equal((await upload(env, path, realJpeg(70_000))).status, 413);
  assert.equal((await upload(env, path, new Uint8Array(0))).status, 400);
  assert.equal((await call(env, 'GET', path)).status, 405);
  assert.equal((await upload(env, path.slice(0, -3) + 'AAA', realJpeg())).status, 401);        // forged signature
  assert.equal((await upload(env, '/upload/nope', realJpeg())).status, 401);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1), Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])]);
  assert.equal((await upload(env, path, png)).data.type, 'image/png');
  const ok = await upload(env, path, realJpeg());
  const theirs = await tool(env, kb.key, 'propose_changes', { import: withPhoto({ ref: ok.data.ref }) });   // Zachary can't use Christine's upload
  assert.equal(theirs.isError, true);
  const badRef = await tool(env, ka.key, 'propose_changes', { import: withPhoto({ ref: '../../x' }) });
  assert.equal(badRef.isError, true); assert.match(badRef.content[0].text, /not a valid upload ref/);
  const both = await tool(env, ka.key, 'propose_changes', { import: withPhoto({ ref: ok.data.ref, data: jpegB64() }) });
  assert.equal(both.isError, true);
  // expired token
  const realNow = Date.now; Date.now = () => realNow() + 16 * 60_000;
  try { assert.equal((await upload(env, path, realJpeg())).status, 401); } finally { Date.now = realNow; }
  // a removed email's token stops working
  env.ALLOWED_EMAILS = 'zach@example.com';
  assert.equal((await upload(env, await upUrl(env, kb.key), realJpeg())).status, 200);
  assert.equal((await upload(env, path, realJpeg())).status, 401);
});

test('photo upload: at most 20 waiting per person, and the nightly clean-up drops old unused uploads', async () => {
  const env = makeEnv();
  const a = await signIn(env, 'christine@example.com');
  const k = await makeKey(env, a.session_token);
  const path = await upUrl(env, k.key);
  for (let i = 0; i < 20; i++) assert.equal((await upload(env, path, realJpeg())).status, 200);
  assert.equal((await upload(env, path, realJpeg())).status, 429);
  const { cleanStaged } = await import('../src/assistant.js');
  const first = [...env.PHOTOS.m.keys()][0];
  env.PHOTOS.t.set(first, Date.now() - 25 * 3600_000);
  await cleanStaged(env);
  assert.equal(env.PHOTOS.m.size, 19); assert.equal(env.PHOTOS.m.has(first), false);
});

// ── photos by web address and by attached file ──
const serve = (routes) => {
  const prev = globalThis.fetch; const seen = [];
  globalThis.fetch = async (u) => { seen.push(String(u)); const r = routes[String(u)]; return r ? r() : new Response('no', { status: 404 }); };
  return { seen, restore: () => { globalThis.fetch = prev; } };
};
const img = (bytes) => () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } });
const setup = async () => { const env = makeEnv(); const a = await signIn(env, 'christine@example.com'); const k = await makeKey(env, a.session_token); return { env, a, k }; };
const proposal = async (env, a) => (await call(env, 'GET', '/api/docs', { token: a.session_token })).data.docs.find((d) => d.c === 'proposals');

test('photo by url: a small image rides in the proposal; a big one waits in a private inbox only its owner can read', async () => {
  const { env, a, k } = await setup();
  const small = realJpeg(), big = realJpeg(300_000);
  let ph;
  const net = serve({ 'https://img.example.com/s.jpg': img(small), 'https://img.example.com/b.jpg': () => new Response(null, { status: 302, headers: { Location: '/real.jpg' } }), 'https://img.example.com/real.jpg': img(big) });
  try {
    const r = await tool(env, k.key, 'propose_changes', { import: withPhoto({ url: 'https://img.example.com/s.jpg', inbox: 'in_' + 'a'.repeat(24) }) });
    assert.ok(!r.isError, JSON.stringify(r));
    ph = (await proposal(env, a)).d.data.people[0].fields.photo;
    assert.equal(ph.data, small.toString('base64')); assert.equal(ph.source, 'https://img.example.com/s.jpg'); assert.equal(ph.inbox, undefined); assert.equal(ph.url, undefined);
    env.DB && await env.DB.prepare("DELETE FROM docs WHERE collection = 'proposals'").run();
    assert.ok(!(await tool(env, k.key, 'propose_changes', { import: withPhoto({ url: 'https://img.example.com/b.jpg' }) })).isError);
    ph = (await proposal(env, a)).d.data.people[0].fields.photo;
    assert.match(ph.inbox, /^in_[a-f0-9]{24}$/); assert.equal(ph.data, undefined);
  } finally { net.restore(); }
  const got = await call(env, 'GET', '/api/inbox-photos/' + ph.inbox, { token: a.session_token });
  assert.equal(got.status, 200); assert.equal(got.bytes.length, big.length); assert.equal(got.headers.get('Content-Type'), 'image/jpeg');
  assert.equal((await call(env, 'GET', '/api/inbox-photos/' + ph.inbox)).status, 401);
  const other = await signIn(env, 'zach@example.com');
  assert.equal((await call(env, 'GET', '/api/inbox-photos/' + ph.inbox, { token: other.session_token })).status, 404);
  await call(env, 'DELETE', '/api/inbox-photos/' + ph.inbox, { token: a.session_token });
  assert.equal(env.PHOTOS.m.size, 0);
});

test('photo by url: unsafe addresses are never fetched; web pages, errors and huge files are refused and nothing is left behind', async () => {
  const { env, k } = await setup();
  const net = serve({ 'https://x.example.com/page': () => new Response('<html></html>'), 'https://x.example.com/huge': img(realJpeg(5_100_000)), 'https://x.example.com/hop': () => new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/a.jpg' } }), 'https://x.example.com/big': img(realJpeg(100_000)) });
  try {
    for (const url of ['http://x.example.com/a.jpg', 'https://127.0.0.1/a.jpg', 'https://[::1]/a.jpg', 'https://localhost/a.jpg', 'https://box.internal/a.jpg', 'https://u:p@x.example.com/a.jpg', 'https://x.example.com:8443/a.jpg', 'https://2130706433/a.jpg', 'nope', 5]) {
      const r = await tool(env, k.key, 'propose_changes', { import: withPhoto({ url }) });
      assert.equal(r.isError, true, String(url));
    }
    assert.equal(net.seen.length, 0);
    for (const p of ['page', 'huge', 'hop', 'missing']) assert.equal((await tool(env, k.key, 'propose_changes', { import: withPhoto({ url: 'https://x.example.com/' + p }) })).isError, true, p);
    const two = { ...goodImport, people: ['big', 'missing'].map((p, i) => ({ ref: 't' + i, fields: { name: { first: 'P' + i }, headline: 'x', photo: { url: 'https://x.example.com/' + p } } })) };
    assert.equal((await tool(env, k.key, 'propose_changes', { import: two })).isError, true);
    assert.equal(env.PHOTOS.m.size, 0);
  } finally { net.restore(); }
});

test('photo by attached file: add_photo_file is declared as a file input and returns a ref that propose_changes accepts', async () => {
  const { env, a, k } = await setup();
  const tools = (await call(env, 'POST', '/mcp/' + k.key, { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).data.result.tools;
  assert.deepEqual(tools.find((t) => t.name === 'add_photo_file')._meta['openai/fileParams'], ['file']);
  const net = serve({ 'https://files.example.com/x': img(realJpeg(200_000)) });
  let ref;
  try {
    const r = await tool(env, k.key, 'add_photo_file', { file: { download_url: 'https://files.example.com/x', file_id: 'f1' } });
    assert.ok(!r.isError, JSON.stringify(r)); ref = r.content[0].text.match(/up_[a-f0-9]{24}/)[0];
  } finally { net.restore(); }
  assert.ok(!(await tool(env, k.key, 'propose_changes', { import: withPhoto({ ref }) })).isError);
  assert.match((await proposal(env, a)).d.data.people[0].fields.photo.inbox, /^in_/);
  assert.equal(env.PHOTOS.m.size, 1);
  assert.equal((await tool(env, k.key, 'add_photo_file', {})).isError, true);
});
