// Photos on the device: shrink, keep a durable local copy, upload through a persistent queue, and show from the local copy first.
// Plain script (no imports). Depends on: Idb, api, getSession, lsGet/lsSet, APP_CONFIG (platform.js), newPhotoId (logic.js).
//
// Why a separate queue: a photo is binary and can be large, so it does not travel through the document outbox.
// The person's document only holds the photo's id; the bytes upload on their own and never block saving the text.
// A photo taken offline is kept in IndexedDB (not memory) until the server confirms both sizes.

const PHOTO_FULL_EDGE = 1400;   // long edge in px (tune on her phone)
const PHOTO_THUMB_EDGE = 320;
const Photos = {
  urls: new Map(),        // 'id:variant' → object URL (this session)
  loading: new Map(),     // 'id:variant' → Promise
  subs: new Set(),
  uploading: false,
  onProblem: null,        // app: (message) => void
  notify() { this.subs.forEach((f) => { try { f(); } catch {} }); },

  // File/Blob from the camera or library → { id, width, height } after storing both sizes locally and queueing the upload.
  async add(file) {
    const full = await shrink(file, PHOTO_FULL_EDGE, 0.82);
    const thumb = await shrink(file, PHOTO_THUMB_EDGE, 0.75);
    const id = newPhotoId();
    const a = await Idb.set(`ph:${id}:full`, full.blob), b = await Idb.set(`ph:${id}:thumb`, thumb.blob);
    if (!a.ok || !b.ok) throw new Error("This browser won't let the app keep photos on this device, so the photo wasn't added.");
    this.queueAdd(id);
    this.urls.set(`${id}:full`, URL.createObjectURL(full.blob));
    this.urls.set(`${id}:thumb`, URL.createObjectURL(thumb.blob));
    this.notify();
    this.upload();
    return { id, width: full.width, height: full.height };
  },

  // ── queue (ids waiting to upload, and ids waiting to be deleted on the server) ──
  readQ(name) { try { const a = JSON.parse(lsGet(name) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } },
  writeQ(name, arr) { lsSet(name, JSON.stringify(arr)); },
  queueAdd(id) { const q = this.readQ('ph_up'); if (!q.includes(id)) { q.push(id); this.writeQ('ph_up', q); } },
  pending() { return this.readQ('ph_up').length; },
  remove(id) {   // the photo was taken off a person: forget it locally, delete on the server when we can
    this.writeQ('ph_up', this.readQ('ph_up').filter((x) => x !== id));
    const d = this.readQ('ph_del'); if (!d.includes(id)) { d.push(id); this.writeQ('ph_del', d); }
    for (const v of ['full', 'thumb']) { const u = this.urls.get(`${id}:${v}`); if (u) URL.revokeObjectURL(u); this.urls.delete(`${id}:${v}`); Idb.del(`ph:${id}:${v}`); }
    this.upload();
  },
  async upload() {
    if (this.uploading || !getSession() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    this.uploading = true;
    try {
      for (const id of this.readQ('ph_up')) {
        let ok = true;
        for (const v of ['thumb', 'full']) {
          const blob = await Idb.get(`ph:${id}:${v}`);
          if (!blob.ok || !blob.v) { ok = false; break; }   // local copy missing: nothing to send
          await rawPut(`/api/photos/${id}?v=${v}`, blob.v);
        }
        // Sent, or the local copy is gone (nothing left to send): either way take it off the queue.
        this.writeQ('ph_up', this.readQ('ph_up').filter((x) => x !== id));
        if (!ok) console.warn('A queued photo had no local copy; dropped from the upload queue');
      }
      for (const id of this.readQ('ph_del')) {
        try { await api(`/api/photos/${id}`, { method: 'DELETE' }); } catch (e) { if (e.status !== 404) throw e; }
        this.writeQ('ph_del', this.readQ('ph_del').filter((x) => x !== id));
      }
    } catch (e) {
      if (e && e.isAuth) this.onProblem?.('Sign in again to finish uploading photos.');
      // network trouble: stays queued, retried on the next trigger
    } finally { this.uploading = false; }
  },

  // Object URL for a photo, from this session, then the device, then the server (and kept on the device afterwards).
  async url(id, variant = 'thumb') {
    const key = `${id}:${variant}`;
    if (this.urls.has(key)) return this.urls.get(key);
    if (this.loading.has(key)) return this.loading.get(key);
    const p = (async () => {
      const local = await Idb.get(`ph:${id}:${variant}`);
      let blob = local.ok && local.v ? local.v : null;
      if (!blob) {
        blob = await rawGet(`/api/photos/${id}?v=${variant}`);
        if (blob) Idb.set(`ph:${id}:${variant}`, blob);
      }
      if (!blob) return null;
      const u = URL.createObjectURL(blob);
      this.urls.set(key, u);
      return u;
    })().catch(() => null).finally(() => this.loading.delete(key));
    this.loading.set(key, p);
    return p;
  },
};

async function rawPut(path, blob) {
  const res = await fetch(APP_CONFIG.API_URL + path, { method: 'PUT', headers: { Authorization: 'Bearer ' + getSession(), 'Content-Type': 'image/jpeg' }, body: blob, cache: 'no-store' });
  if (!res.ok) {
    let code = ''; try { code = (await res.json()).error; } catch {}
    throw new ApiError(res.status, code || 'http_' + res.status, code);
  }
}
async function rawGet(path) {
  const res = await fetch(APP_CONFIG.API_URL + path, { headers: { Authorization: 'Bearer ' + getSession() } });
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(res.status, 'http_' + res.status);
  return res.blob();
}

// Scale so the long edge is at most `edge` px, draw to a canvas (this also applies the camera's rotation), export JPEG.
async function shrink(file, edge, quality) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { bmp = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("That file isn't a photo this browser can read.")); im.src = URL.createObjectURL(file); }); }
  const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
  const scale = Math.min(1, edge / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch;
  canvas.getContext('2d').drawImage(bmp, 0, 0, cw, ch);
  if (bmp.close) bmp.close();
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not prepare the photo.');
  return { blob, width: cw, height: ch };
}

// Cuts the chosen square out of a picture (see cropSquare in logic.js) before it is stored.
async function cropToSquare(blob, crop) {
  const url = URL.createObjectURL(blob);
  try {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file isn't a photo this browser can read.")); i.src = url; });
    const { sx, sy, size } = cropSquare(im.naturalWidth, im.naturalHeight, crop);
    const out = Math.min(size, PHOTO_FULL_EDGE);
    const canvas = document.createElement('canvas'); canvas.width = out; canvas.height = out;
    canvas.getContext('2d').drawImage(im, sx, sy, size, size, 0, 0, out, out);
    const cut = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    if (!cut) throw new Error('Could not crop the photo.');
    return cut;
  } finally { URL.revokeObjectURL(url); }
}
