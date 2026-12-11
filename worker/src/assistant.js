// Assistant access: lets an AI assistant (e.g. Claude, through a custom connector) SEND proposed changes.
//
//   /api/assistant-keys   (signed-in app session)  create / list / revoke keys
//   /mcp/<key>            (assistant)              MCP tools: get_import_format, list_people, propose_changes
//
// A proposal is saved as a document in the user's own "proposals" collection. The app shows it on the Import screen,
// where the user reviews, edits and approves it. The assistant never writes people, interactions or photos directly:
// a photo can only ride inside a proposal (small, base64), and becomes a real photo only when the user approves it.
// Reading is limited to a short roster (names, headlines, handles, group names): no notes, no private items.

import { json, sha256Hex, randomToken, allowedEmails } from './util.js';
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
        serverInfo: { name: 'rolodex', version: '0.3.0' },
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
