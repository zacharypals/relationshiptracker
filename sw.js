/* Rolodex service worker — offline app shell.
   - The app's own files (index.html, app.js, app.css, icons): network-first, falling back to the cached copy,
     so updates arrive when online and the app still opens with no connection.
   - API calls (the Worker, Google) are never touched: the app's own sync layer handles those, and photos are kept
     by the app in IndexedDB (not in this cache), so nothing private is ever stored in a shared or public cache.
   Bump CACHE when this file's strategy changes. */
const CACHE = 'rolodex-shell-v1';
const SHELL = ['./', 'index.html', 'app.js', 'app.css', 'manifest.json', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(SHELL.map((u) => c.add(u).catch(() => {})));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rolodex-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                 // API, Google: not ours to cache
  if (url.pathname.endsWith('/oauth.html')) return;               // the sign-in redirect must always hit the network
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await fetch(req, { cache: 'no-cache' });
      if (r.ok) c.put(req, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? (await c.match('index.html')) || (await c.match('./')) : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
