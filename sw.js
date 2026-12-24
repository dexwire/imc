// Disc Flyer service worker: once the game has been opened, it starts and plays offline too.
// The game page is fetched fresh whenever there is a connection (so updates arrive straight away) and the cached copy
// is used without one. three.js and the icons come from the cache. The online database is never cached.
const CACHE = 'discflyer-v6';
const THREE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js';
const CORE = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png',
  './icons/maskable-512.png', './icons/apple-touch-icon.png', './icons/favicon-32.png'];

const GAME = /\/(index\.html)?$/;

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE.map(u => new Request(u, { cache: 'reload' }))); // past the browser's own cache, which may still hold an older version
    try { const r = await fetch(THREE_URL, { mode: 'cors' }); if (r.ok) await c.put(THREE_URL, r); } catch (err) { /* fetched on first use instead */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter(k => k !== CACHE);
    for (const k of old) await caches.delete(k);
    await self.clients.claim();
    // game pages from v5 and before can't notice an update themselves: reload them (not awaited, the reload waits for this to finish)
    if (old.some(k => /^discflyer-v[1-5]$/.test(k))) for (const c of await self.clients.matchAll({ type: 'window' })) if (GAME.test(new URL(c.url).pathname)) c.navigate(c.url).catch(() => {});
  })());
});

async function pageFirst(req) { // the newest game page when online (always checked with the server), the saved one when not
  const c = await caches.open(CACHE);
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(req, { signal: ctl.signal, cache: 'no-cache' }); clearTimeout(t);
    if (r.ok) c.put('./index.html', r.clone());
    return r;
  } catch (err) {
    return (await c.match('./index.html')) || (await c.match('./')) || Response.error();
  }
}
async function cacheFirst(req) {
  const c = await caches.open(CACHE), hit = await c.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) c.put(req, r.clone());
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate' && url.origin === location.origin && GAME.test(url.pathname)) { e.respondWith(pageFirst(req)); return; }
  if (url.href === THREE_URL || (url.origin === location.origin && /\.(png|webmanifest)$/.test(url.pathname))) { e.respondWith(cacheFirst(req)); return; }
  // everything else (the game's own check for updates, other pages, which must never be saved as the game, and the SpacetimeDB database) goes straight to the network
});
