// Photos, stored in an R2 bucket bound as env.PHOTOS. Always private to one user.
//
//   PUT    /api/photos/<id>?v=full|thumb   raw JPEG body (the app shrinks photos first)
//   GET    /api/photos/<id>?v=full|thumb   the JPEG (session required: the bucket is never public)
//   DELETE /api/photos/<id>                removes both sizes
//
// R2 key: u/<userId>/<id>[-t].jpg — the user id comes from the session, never from the request,
// so one person can never read or overwrite another person's photos.
// Ids are made by the app ("ph_" + letters/digits). Objects are immutable (a new photo gets a new id),
// so GETs are cacheable by the browser, privately.

import { json } from './util.js';

const PREFIX = '/api/photos/';
export const PHOTO_ID_RE = /^ph_[a-z0-9]{6,40}$/;
export const MAX_BYTES = { full: 3_000_000, thumb: 600_000 };
export const photoKey = (userId, id, v) => `u/${userId}/${id}${v === 'thumb' ? '-t' : ''}.jpg`;

export async function photosApi(req, env, url, user) {
  if (!env.PHOTOS) return json({ error: 'photos_not_configured' }, 501);
  let id;
  try { id = decodeURIComponent(url.pathname.slice(PREFIX.length)); } catch { return json({ error: 'bad_request', detail: 'bad photo id' }, 400); }
  if (!PHOTO_ID_RE.test(id)) return json({ error: 'bad_request', detail: 'bad photo id' }, 400);
  const variant = url.searchParams.get('v') === 'thumb' ? 'thumb' : 'full';

  if (req.method === 'PUT') {
    const buf = await req.arrayBuffer();
    if (!buf.byteLength) return json({ error: 'bad_request', detail: 'empty body' }, 400);
    if (buf.byteLength > MAX_BYTES[variant]) return json({ error: 'photo_too_large', max: MAX_BYTES[variant] }, 413);
    const head = new Uint8Array(buf, 0, Math.min(3, buf.byteLength));
    if (!(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) return json({ error: 'bad_request', detail: 'JPEG only' }, 400);
    await env.PHOTOS.put(photoKey(user.id, id, variant), buf, { httpMetadata: { contentType: 'image/jpeg' } });
    return json({ ok: true, id, variant, bytes: buf.byteLength });
  }
  if (req.method === 'GET') {
    const obj = await env.PHOTOS.get(photoKey(user.id, id, variant));
    if (!obj) return json({ error: 'not_found' }, 404);
    return new Response(obj.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' } });
  }
  if (req.method === 'DELETE') {
    await env.PHOTOS.delete([photoKey(user.id, id, 'full'), photoKey(user.id, id, 'thumb')]);
    return json({ ok: true });
  }
  return json({ error: 'not_found' }, 404);
}
