// Assistant access: lets an AI assistant (e.g. Claude, through a custom connector) SEND proposed changes.
//
//   /api/assistant-keys   (signed-in app session)  create / list / revoke keys
//   /mcp/<key>            (assistant)              MCP tools: get_import_format, list_people, propose_changes
//
//   /upload/<token>      (assistant, one photo)    raw JPEG/PNG bytes → a short-lived upload ref (see below)
//
// A proposal is saved as a document in the user's own "proposals" collection. The app shows it on the Import screen,
// where the user reviews, edits and approves it. The assistant never writes people, interactions or photos directly:
// a photo can only ride inside a proposal (small, base64), and becomes a real photo only when the user approves it.
// Reading is limited to a short roster (names, headlines, handles, group names): no notes, no private items.

import { json, sha256Hex, randomToken, allowedEmails, b64ToBytes, bytesToB64 } from './util.js';
import { putDocs } from './docs.js';
import { IMPORT_FORMAT } from './format.js';

const MAX_ACTIVE_KEYS = 5;
const MAX_PENDING = 20;
const MAX_PROPOSAL_CHARS = 200_000;      // everything except photo bytes
const MAX_PEOPLE_PER_PROPOSAL = 50;
const MAX_PHOTOS_PER_PROPOSAL = 4;
const MAX_PHOTO_CHARS = 80_000;           // base64 text, about 60 KB of image; the app shrinks it again when approved
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const ROSTER_LIMIT = 400;
const PROTOCOL = '2025-03-26';
const MAX_STAGED_BYTES = 60_000;          // an uploaded photo (the app shrinks it again when approved)
const MAX_STAGED_PER_USER = 20;
const STAGE_TTL_MS = 24 * 3600_000;
const UPLOAD_TOKEN_MS = 15 * 60_000;
const REF_RE = /^up_[a-f0-9]{24}$/;
const stageKey = (userId, ref) => `stage/${userId}/${ref}`;

// ── Key management (signed-in app) ──
export async function keysApi(req, env, url, user) {
  const method = req.method;
  const m = url.pathname.match(/^\/api\/assistant-keys(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (!m) return json({ error: 'not_found' }, 404);
  const id = m[1];
  if (!id && method === 'GET') {
    const r = await env.DB.prepare('SELECT id, label, created_at, last_used_at, revoked_at FROM assistant_keys WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all();
    return json({ keys: r.results.filter((k) => !k.revoked_at) });
  }
  if (!id && method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const label = String((body && body.label) || 'Assistant').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40) || 'Assistant';
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM assistant_keys WHERE user_id = ? AND revoked_at IS NULL').bind(user.id).first();
    if (n && n.n >= MAX_ACTIVE_KEYS) return json({ error: 'too_many_keys' }, 400);
    const key = 'rk_' + randomToken();
    const kid = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO assistant_keys (id, user_id, key_hash, label, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(kid, user.id, await sha256Hex(key), label, Date.now()).run();
    return json({ id: kid, label, key, url: `${new URL(req.url).origin}/mcp/${key}` });   // the key is shown this once
  }
  if (id && method === 'DELETE') {
    await env.DB.prepare('UPDATE assistant_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(Date.now(), id, user.id).run();
    return json({ ok: true });
  }
  return json({ error: 'not_found' }, 404);
}

// ── MCP endpoint (assistant) ──
const TOOLS = [
  {
    name: 'get_import_format',
    description: 'Returns the rules and JSON format for people to add or update. Read this before the first propose_changes call.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_people',
    description: 'Returns a short roster of people already in the app (id, name, headline, handles, groups), plus groups and interaction types. Use it so updates match existing people instead of making duplicates. Optional "search" filters by name or headline.',
    inputSchema: { type: 'object', properties: { search: { type: 'string', description: 'Optional text to filter by' } }, additionalProperties: false },
  },
  {
    name: 'start_photo_upload',
    description: 'Gives a short-lived address to upload ONE photo file to (JPEG or PNG, at most 60 KB). Upload the file itself with curl; the answer is a ref to use in propose_changes as fields.photo = {ref, caption}. Use this instead of typing image data.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'propose_changes',
    description: 'Sends people to add or update to the app as a PROPOSAL. Nothing is saved until the user reviews and approves it in the app (More → Import). Follow the format from get_import_format. For people already in the app use action "update" with match.existingId from list_people. A small photo can be attached per person (fields.photo, see the format).',
    inputSchema: {
      type: 'object',
      properties: {
        import: { type: 'object', description: 'The import object: {schema:"relationship-app-import", version:1, sourceLabel, people:[…], groups:[…], skipped:[…]}' },
        note: { type: 'string', description: 'Optional short note to the user about this proposal' },
      },
      required: ['import'],
      additionalProperties: false,
    },
  },
];

export async function mcpHandler(req, env, key) {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  const auth = await keyUser(env, key);
  if (!auth) return json({ error: 'invalid_key' }, 401);
  auth.origin = new URL(req.url).origin;
  const body = await req.json().catch(() => null);
  if (body === null) return rpcError(null, -32700, 'Parse error');
  const batch = Array.isArray(body);
  const replies = [];
  for (const msg of batch ? body : [body]) {
    const r = await rpc(env, auth, msg);
    if (r) replies.push(r);
  }
  if (!replies.length) return new Response(null, { status: 202 });
  return json(batch ? replies : replies[0]);
}

async function keyUser(env, key) {
  if (!/^rk_[A-Za-z0-9_-]{20,80}$/.test(key || '')) return null;
  const row = await env.DB.prepare(
    `SELECT k.id AS key_id, k.label, k.last_used_at, u.id AS user_id, u.email, u.name
       FROM assistant_keys k JOIN users u ON u.id = k.user_id
      WHERE k.key_hash = ? AND k.revoked_at IS NULL`).bind(await sha256Hex(key)).first();
  if (!row) return null;
  if (!allowedEmails(env).includes(String(row.email).toLowerCase())) return null;   // removing an email locks its keys out too
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 60_000) await env.DB.prepare('UPDATE assistant_keys SET last_used_at = ? WHERE id = ?').bind(now, row.key_id).run();
  return row;
}

const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result });
function rpcError(id, code, message) { return json({ jsonrpc: '2.0', id, error: { code, message } }); }
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

async function rpc(env, auth, msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcErr(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid request');
  const id = msg.id;
  if (id === undefined) return null;   // notification (e.g. notifications/initialized): no reply
  switch (msg.method) {
    case 'initialize':
      return rpcOk(id, {
        protocolVersion: (msg.params && msg.params.protocolVersion) || PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'rolodex', version: '0.4.0' },
        instructions: 'Add or update people in the user\'s Rolodex app. Call get_import_format first. Changes are only proposals: the user approves them in the app.',
      });
    case 'ping': return rpcOk(id, {});
    case 'tools/list': return rpcOk(id, { tools: TOOLS });
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      try {
        if (name === 'get_import_format') return rpcOk(id, text(IMPORT_FORMAT + '\n\nFORMAT EXAMPLE and field list: see the FORMAT section above. Send the JSON object as `import` to propose_changes.'));
        if (name === 'list_people') return rpcOk(id, text(await roster(env, auth.user_id, String(args.search || ''))));
        if (name === 'start_photo_upload') return rpcOk(id, text(...(await startUpload(env, auth))));
        if (name === 'propose_changes') return rpcOk(id, text(...(await propose(env, auth, args))));
        return rpcErr(id, -32602, 'Unknown tool');
      } catch (e) {
        console.error('mcp tool error', e && e.message);
        return rpcOk(id, text('Something went wrong on the server. Nothing was saved.', true));
      }
    }
    default: return rpcErr(id, -32601, 'Method not found');
  }
}

async function docsOf(env, userId, collection) {
  const r = await env.DB.prepare('SELECT doc_id, data FROM docs WHERE user_id = ? AND collection = ? AND deleted = 0').bind(userId, collection).all();
  return r.results.map((x) => { try { return { id: x.doc_id, ...JSON.parse(x.data) }; } catch { return null; } }).filter(Boolean);
}

async function roster(env, userId, search) {
  const [people, groups, settings] = await Promise.all([docsOf(env, userId, 'people'), docsOf(env, userId, 'groups'), docsOf(env, userId, 'settings')]);
  const gname = Object.fromEntries(groups.map((g) => [g.id, g.name]));
  const full = (p) => [(p.name || {}).first, (p.name || {}).last].filter(Boolean).join(' ') || (p.name || {}).nickname || '';
  const s = search.trim().toLowerCase();
  let list = people.filter((p) => !p.mergedInto).map((p) => ({
    id: p.id, name: full(p) || undefined, headline: p.headline || undefined,
    handles: ((p.contact || {}).handles || []).map((h) => h.handle).filter(Boolean),
    groups: (p.groupIds || []).map((g) => gname[g]).filter(Boolean),
  }));
  if (s) list = list.filter((p) => `${p.name || ''} ${p.headline || ''}`.toLowerCase().includes(s));
  const total = list.length;
  list = list.slice(0, ROSTER_LIMIT);
  const types = ((settings[0] || {}).interactionTypes || []).filter((t) => !t.hidden).map((t) => ({ id: t.id, label: t.label, passive: !!t.passive }));
  return JSON.stringify({
    roster: list, shown: list.length, total,
    groups: groups.filter((g) => !g.mergedInto).map((g) => ({ id: g.id, name: g.name, aliases: g.aliases || [] })),
    customInteractionTypes: types,
  });
}

async function propose(env, auth, args) {
  const imp = args.import;
  if (!imp || typeof imp !== 'object' || Array.isArray(imp)) return ['`import` must be a JSON object. Nothing was sent.', true];
  if (!Array.isArray(imp.people) || imp.people.length === 0) return ['`import.people` must be a non-empty list. Nothing was sent.', true];
  if (imp.people.length > MAX_PEOPLE_PER_PROPOSAL) return [`Too many people (${imp.people.length}). Send at most ${MAX_PEOPLE_PER_PROPOSAL} per call.`, true];
  const staged = [];
  const refErr = await resolveRefs(env, auth, imp, staged);
  if (refErr) return [refErr + ' Nothing was sent.', true];
  const photoCheck = checkPhotos(imp);
  if (photoCheck.error) return [photoCheck.error + ' Nothing was sent.', true];
  // The size cap covers everything except the photo bytes, which have their own limits above.
  const serialized = JSON.stringify(imp, (k, v) => (k === 'photo' && v && typeof v === 'object' && typeof v.data === 'string' ? { ...v, data: '' } : v));
  if (serialized.length > MAX_PROPOSAL_CHARS) return ['That proposal is too large. Split it into smaller calls.', true];
  const pending = (await docsOf(env, auth.user_id, 'proposals')).filter((p) => p.status === 'pending');
  if (pending.length >= MAX_PENDING) return [`There are already ${pending.length} proposals waiting. Ask the user to review them in the app first.`, true];
  const id = 'pr_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const doc = {
    id, status: 'pending', createdAt: new Date().toISOString(), from: auth.label,
    note: typeof args.note === 'string' ? args.note.slice(0, 500) : '',
    counts: { people: imp.people.length, skipped: Array.isArray(imp.skipped) ? imp.skipped.length : 0, ...(photoCheck.count ? { photos: photoCheck.count } : {}) },
    data: imp,
  };
  const res = await putDocs(env, { id: auth.user_id }, { docs: [{ c: 'proposals', i: id, b: 0, j: JSON.stringify(doc) }] });
  if (res.status !== 200) return ['The proposal could not be saved. Nothing was sent.', true];
  await Promise.all(staged.map((k) => env.PHOTOS.delete(k).catch(() => {})));
  const withPhotos = photoCheck.count ? ` (${photoCheck.count} with a photo)` : '';
  return [`Sent ${doc.counts.people} ${doc.counts.people === 1 ? 'person' : 'people'}${withPhotos} for review. Nothing is saved yet. The user must open the app, go to More, then Import, and approve it. They can edit it first.`];
}

// Photos ride inside the proposal as base64 text (fields.photo = { data, caption }). They are only checked here, never decoded or stored:
// the app turns an approved one into a normal private photo. Returns { count } or { error }.
function checkPhotos(imp) {
  let count = 0;
  for (const [i, p] of imp.people.entries()) {
    const f = p && typeof p === 'object' ? p.fields : null;
    if (!f || f.photo === undefined) continue;
    const who = `people[${i}]`;
    const ph = f.photo;
    if (!ph || typeof ph !== 'object' || Array.isArray(ph) || typeof ph.data !== 'string') return { error: `${who}.fields.photo must be {data, caption} with data as a base64 string.` };
    if (ph.caption !== undefined && typeof ph.caption !== 'string') return { error: `${who}.fields.photo.caption must be text.` };
    if (!ph.data.length || ph.data.length > MAX_PHOTO_CHARS) return { error: `${who}.fields.photo.data is ${ph.data.length ? 'too large (' + ph.data.length + ' characters; the limit is ' + MAX_PHOTO_CHARS + ')' : 'empty'}. Shrink the image to a long edge of 400 px or less.` };
    if (!BASE64_RE.test(ph.data) || ph.data.length % 4 === 1) return { error: `${who}.fields.photo.data is not plain base64 (no "data:" prefix, no line breaks).` };
    if (!(ph.data.startsWith('/9j/') || ph.data.startsWith('iVBORw0KGgo'))) return { error: `${who}.fields.photo.data is not a JPEG or PNG.` };
    if (++count > MAX_PHOTOS_PER_PROPOSAL) return { error: `Too many photos in one call (the limit is ${MAX_PHOTOS_PER_PROPOSAL}).` };
  }
  return { count };
}


// ── Photo uploads: the file goes straight to the server, so nobody retypes image bytes ──
// start_photo_upload hands out a signed address that works for 15 minutes. PUT the file there; it is checked
// (a complete JPEG or PNG, small), parked in R2 under stage/<user>/<ref> for 24 hours, and the answer is a ref.
// propose_changes swaps a ref for the stored bytes (so the app needs no change) and deletes the parked copy.
async function hmacKey(env) {
  const raw = b64ToBytes(String(env.TOKEN_ENC_KEY || '').trim());
  if (raw.length !== 32) throw new Error('TOKEN_ENC_KEY missing');
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const b64u = (bytes) => bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => b64ToBytes(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

async function startUpload(env, auth) {
  if (!env.PHOTOS) return ['Photo uploads are not set up on the server.', true];
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ u: auth.user_id, e: Date.now() + UPLOAD_TOKEN_MS })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(payload)));
  const url = `${auth.origin}/upload/${payload}.${b64u(sig)}`;
  return [`Upload ONE photo file (JPEG or PNG, at most ${MAX_STAGED_BYTES / 1000} KB; shrink it to a long edge of 400 px first) with:\n\ncurl -sS -X PUT --data-binary @photo.jpg -H "Content-Type: image/jpeg" "${url}"\n\nThe address works for 15 minutes. The answer is JSON with a "ref". Then call propose_changes with fields.photo = {"ref": "<that ref>", "caption": ""}. Refs expire after 24 hours. Call this tool again for each further photo.`];
}

export async function uploadHandler(req, env, token) {
  if (req.method !== 'PUT' && req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'PUT' } });
  if (!env.PHOTOS) return json({ error: 'photos_not_configured' }, 501);
  const m = String(token).match(/^([A-Za-z0-9_-]{20,300})\.([A-Za-z0-9_-]{20,100})$/);
  if (!m) return json({ error: 'invalid_token' }, 401);
  let claims;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(m[2]), new TextEncoder().encode(m[1]));
    if (!ok) return json({ error: 'invalid_token' }, 401);
    claims = JSON.parse(new TextDecoder().decode(unb64u(m[1])));
  } catch { return json({ error: 'invalid_token' }, 401); }
  if (!claims || typeof claims.u !== 'string' || typeof claims.e !== 'number' || claims.e < Date.now()) return json({ error: 'expired', detail: 'Ask for a new upload address.' }, 401);
  const user = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(claims.u).first();
  if (!user || !allowedEmails(env).includes(String(user.email).toLowerCase())) return json({ error: 'invalid_token' }, 401);
  const declared = Number(req.headers.get('Content-Length') || 0);
  if (declared > MAX_STAGED_BYTES) return json({ error: 'photo_too_large', max: MAX_STAGED_BYTES }, 413);
  const buf = new Uint8Array(await req.arrayBuffer());
  if (!buf.length) return json({ error: 'bad_request', detail: 'empty body' }, 400);
  if (buf.length > MAX_STAGED_BYTES) return json({ error: 'photo_too_large', max: MAX_STAGED_BYTES, got: buf.length }, 413);
  const type = imageType(buf);
  if (!type) return json({ error: 'bad_image', detail: 'Not a complete JPEG or PNG: the file is damaged or cut off.' }, 400);
  const have = await env.PHOTOS.list({ prefix: `stage/${claims.u}/`, limit: MAX_STAGED_PER_USER + 1 });
  if (have.objects.length >= MAX_STAGED_PER_USER) return json({ error: 'too_many_uploads', detail: 'Too many photos are waiting. Send a proposal first.' }, 429);
  const ref = 'up_' + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await env.PHOTOS.put(stageKey(claims.u, ref), buf, { httpMetadata: { contentType: type } });
  return json({ ref, bytes: buf.length, type, sha256: [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('') });
}

// A complete JPEG (starts FFD8FF, ends FFD9) or PNG (signature, ends with the IEND chunk); anything else is cut off or damaged.
function imageType(b) {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end--;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && end > 4 && b[end - 2] === 0xff && b[end - 1] === 0xd9) return 'image/jpeg';
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const iend = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
  if (b.length > 20 && sig.every((v, i) => b[i] === v) && iend.every((v, i) => b[b.length - 8 + i] === v)) return 'image/png';
  return null;
}

// Replaces each fields.photo.ref with the stored image (as base64, the same shape the app already reads). Returns an error text or null.
async function resolveRefs(env, auth, imp, staged) {
  for (const [i, p] of imp.people.entries()) {
    const ph = p && typeof p === 'object' && p.fields && typeof p.fields === 'object' ? p.fields.photo : undefined;
    if (!ph || typeof ph !== 'object' || ph.ref === undefined) continue;
    if (ph.data !== undefined) return `people[${i}].fields.photo has both ref and data; use only ref.`;
    if (typeof ph.ref !== 'string' || !REF_RE.test(ph.ref)) return `people[${i}].fields.photo.ref is not a valid upload ref.`;
    const key = stageKey(auth.user_id, ph.ref);
    const obj = env.PHOTOS ? await env.PHOTOS.get(key) : null;
    if (!obj) return `people[${i}].fields.photo.ref was not found. It may have expired (24 hours) or already been used; upload the file again with start_photo_upload.`;
    const bytes = new Uint8Array(await obj.arrayBuffer());
    ph.data = bytesToB64(bytes);
    delete ph.ref;
    staged.push(key);
  }
  return null;
}

// Nightly: drop uploads that were never used.
export async function cleanStaged(env) {
  if (!env.PHOTOS || !env.PHOTOS.list) return;
  const cutoff = Date.now() - STAGE_TTL_MS;
  let cursor;
  for (let n = 0; n < 20; n++) {
    const r = await env.PHOTOS.list({ prefix: 'stage/', cursor, limit: 500 });
    const old = r.objects.filter((o) => new Date(o.uploaded).getTime() < cutoff).map((o) => o.key);
    if (old.length) await env.PHOTOS.delete(old);
    if (!r.truncated) break;
    cursor = r.cursor;
  }
}
