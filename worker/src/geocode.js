// Address → point, using the US Census geocoder (free, no key, US addresses only).
// GET /api/geocode?address=...  (signed-in only). The address is sent to the Census Bureau from the Worker, not from the phone,
// and is never logged or stored here. The app keeps the result on the person.

import { json } from './util.js';

const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const MAX_ADDRESS = 200;

export async function geocode(env, url) {
  const address = String(url.searchParams.get('address') || '').replace(/\s+/g, ' ').trim();
  if (address.length < 5) return json({ error: 'bad_request', detail: 'address too short' }, 400);
  if (address.length > MAX_ADDRESS) return json({ error: 'bad_request', detail: 'address too long' }, 400);
  const q = new URL(CENSUS);
  q.searchParams.set('address', address);
  q.searchParams.set('benchmark', 'Public_AR_Current');
  q.searchParams.set('format', 'json');
  let res;
  try {
    res = await fetch(q.toString(), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  } catch { return json({ error: 'geocoder_unavailable' }, 502); }
  if (!res.ok) return json({ error: 'geocoder_unavailable' }, 502);
  let data;
  try { data = await res.json(); } catch { return json({ error: 'geocoder_unavailable' }, 502); }
  const m = data && data.result && Array.isArray(data.result.addressMatches) ? data.result.addressMatches[0] : null;
  const c = m && m.coordinates;
  if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return json({ found: false });
  return json({ found: true, lat: Math.round(c.y * 1e5) / 1e5, lng: Math.round(c.x * 1e5) / 1e5, matched: String(m.matchedAddress || '').slice(0, 200) });
}
