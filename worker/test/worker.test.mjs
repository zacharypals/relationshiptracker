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
  async put(k, buf) { this.m.set(k, new Uint8Array(buf.slice ? buf.slice(0) : buf)); }
  async get(k) { const v = this.m.get(k); return v ? { body: v } : null; }
  async delete(keys) { for (const k of [].concat(keys)) this.m.delete(k); }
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
  assert.deepEqual(Object.keys(SPLITS).sort(), ['changesets', 'groups', 'interactions', 'people', 'reviews']);
});
