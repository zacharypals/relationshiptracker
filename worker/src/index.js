// Rolodex — API Worker
//
// Stores each person's data in D1 as small versioned documents, keeps photos in R2, and handles sign-in.
// See auth.js (sessions + Google token custody), docs.js (data API), photos.js, backup.js (nightly Drive backup).
// Every /api/* request is scoped to the signed-in user taken from the session — never from the request.

import { json, allowedEmails } from './util.js';
import { authExchange, authLogout, authenticate, googleScope } from './auth.js';
import { backupNow, runNightlyBackups } from './backup.js';
import { listDocs, listChanges, putDocs } from './docs.js';
import { photosApi } from './photos.js';
import { keysApi, mcpHandler, uploadHandler, cleanStaged, inboxApi } from './assistant.js';
import { geocode } from './geocode.js';

export const WORKER_VERSION = '0.6.0';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    let res;
    try {
      const path = url.pathname;
      const method = req.method;
      if (path === '/health' && method === 'GET') {
        res = json({ ok: true, version: WORKER_VERSION });
      } else if (path === '/auth/exchange' && method === 'POST') {
        res = await authExchange(req, env);
      } else if (path === '/auth/logout' && method === 'POST') {
        res = await authLogout(req, env);
      } else if (path.startsWith('/upload/')) {
        res = await uploadHandler(req, env, path.slice(8));
      } else if (path.startsWith('/mcp/')) {
        res = await mcpHandler(req, env, path.slice(5));
      } else if (path.startsWith('/api/')) {
        const auth = await authenticate(req, env);
        res = auth.error ? auth.error : await routeApi(req, env, url, auth.user);
      } else {
        res = json({ error: 'not_found' }, 404);
      }
    } catch (err) {
      console.error('Unhandled error', err && err.stack ? err.stack : err);   // never log request content
      res = json({ error: 'server_error' }, 500);
    }
    return withHeaders(res, cors);
  },

  // Nightly Google Drive backups (cron set in wrangler.toml [triggers]).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runNightlyBackups(env, allowedEmails(env)));
    ctx.waitUntil(cleanStaged(env));
  },
};

async function routeApi(req, env, url, user) {
  const path = url.pathname;
  const method = req.method;
  if (path === '/api/me' && method === 'GET') {
    const [b, scope] = await Promise.all([
      env.DB.prepare('SELECT last_backup_at, last_backup_status, last_backup_error, last_backup_file FROM users WHERE id = ?').bind(user.id).first(),
      googleScope(env, user.id),
    ]);
    return json({
      email: user.email, name: user.name, picture: user.picture, worker_version: WORKER_VERSION,
      drive_ok: /drive\.file/.test(scope),
      backup: b && b.last_backup_at ? { at: b.last_backup_at, status: b.last_backup_status, error: b.last_backup_error, file: b.last_backup_file } : null,
    });
  }
  if (path === '/api/backup' && method === 'POST') return backupNow(env, user);
  if (path === '/api/docs' && method === 'GET') return listDocs(env, user);
  if (path === '/api/docs' && method === 'PUT') return putDocs(env, user, await req.json().catch(() => null));
  if (path === '/api/changes' && method === 'GET') return listChanges(env, user, url.searchParams.get('since'));
  if (path === '/api/geocode' && method === 'GET') return geocode(env, url);
  if (path.startsWith('/api/assistant-keys')) return keysApi(req, env, url, user);
  if (path.startsWith('/api/inbox-photos/')) return inboxApi(req, env, url, user);
  if (path.startsWith('/api/photos/')) return photosApi(req, env, url, user);
  return json({ error: 'not_found' }, 404);
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin');
  const h = { Vary: 'Origin' };
  if (origin && origin === env.ALLOWED_ORIGIN) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    h['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

function withHeaders(res, extra) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  if (!r.headers.has('Cache-Control')) r.headers.set('Cache-Control', 'no-store');   // photos set their own (immutable, private)
  return r;
}
