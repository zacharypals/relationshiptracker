// Downloads a photo the assistant pointed at (a web address, or ChatGPT's temporary link to an attached file).
// The address comes from the assistant, so it is treated as untrusted: https only, public host names only,
// redirects followed by hand and re-checked, a time limit, a size cap, and the bytes (not the headers) decide the type.
export const MAX_REMOTE_BYTES = 5_000_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

export function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('[') || /^[0-9.]+$/.test(host)) return null;   // no IP addresses or bare names
  if (/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host)) return null;
  return u;
}

// A complete JPEG, PNG or WebP; anything else (a web page, a cut-off file) is null.
export function imageType(b) {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end--;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && end > 4 && b[end - 2] === 0xff && b[end - 1] === 0xd9) return 'image/jpeg';
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const iend = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
  if (b.length > 20 && sig.every((v, i) => b[i] === v) && iend.every((v, i) => b[b.length - 8 + i] === v)) return 'image/png';
  const at = (i, s) => [...s].every((c, n) => b[i + n] === c.charCodeAt(0));
  if (b.length > 20 && at(0, 'RIFF') && at(8, 'WEBP') && (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0 <= b.length - 8) return 'image/webp';
  return null;
}

// Returns { bytes, type } or { error }.
export async function fetchImage(address) {
  let u = safeUrl(address);
  if (!u) return { error: 'the address must be a public https image link' };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(u.href, { redirect: 'manual', signal, headers: { Accept: 'image/jpeg,image/png,image/webp', 'User-Agent': 'Rolodex/1.0 (personal contact photos)' } });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('Location');
        u = next ? safeUrl(new URL(next, u).href) : null;
        if (!u) return { error: 'the link redirects somewhere that is not allowed' };
        continue;
      }
      if (!res.ok) return { error: `the site refused the download (${res.status})` };
      const tooBig = { error: `the image is larger than ${MAX_REMOTE_BYTES / 1_000_000} MB` };
      if (Number(res.headers.get('Content-Length') || 0) > MAX_REMOTE_BYTES) return tooBig;
      const chunks = []; let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_REMOTE_BYTES) { await reader.cancel(); return tooBig; }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size); let off = 0;
      for (const c of chunks) { bytes.set(c, off); off += c.length; }
      const type = imageType(bytes);
      if (!type) return { error: 'the link did not return a JPEG, PNG or WebP image (it may be a web page rather than the picture itself)' };
      return { bytes, type };
    }
    return { error: 'too many redirects' };
  } catch { return { error: 'the download failed or timed out' }; }
}
