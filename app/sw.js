/* Mes Artefacts — service worker : app utilisable hors-ligne. */
const VERSION = '__APP_VERSION__';
const SHELL = `ma-shell-${VERSION}`;
const VAULT = 'ma-vault';
const SHELL_FILES = ['./', 'index.html', `app.js?v=${VERSION}`, `app.css?v=${VERSION}`, 'runtime.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ma-shell-') && k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req.url.split('?')[0], res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req.url.split('?')[0]);
    if (hit) return hit;
    throw e;
  }
}
async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req.url, res.clone());
  return res;
}
async function shell(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: req.url.includes('runtime.js') });
  const net = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || Response.error();
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // Réseau d'abord (pour recevoir les mises à jour), mais sans faire attendre :
    // au-delà de 2,5 s ou hors-ligne, on ouvre la copie locale.
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const net = fetch(req).then((res) => { if (res.ok) cache.put('index.html', res.clone()); return res; });
      const cached = await cache.match('index.html', { ignoreSearch: true });
      if (!cached) return net.catch(() => Response.error());
      const timer = new Promise((r) => setTimeout(() => r(cached), 2500));
      return Promise.race([net.catch(() => cached), timer]);
    })());
    return;
  }
  if (/\/vault\/meta\.json$/.test(url.pathname)) { e.respondWith(networkFirst(req, VAULT)); return; }
  if (/\/vault\/[^/]+\.bin$/.test(url.pathname)) { e.respondWith(cacheFirst(req, VAULT)); return; }
  e.respondWith(shell(req));
});

/* Nettoyage des fichiers du coffre qui ne servent plus. */
self.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type !== 'prune' || !Array.isArray(m.keep)) return;
  e.waitUntil((async () => {
    const cache = await caches.open(VAULT);
    const keep = new Set(m.keep);
    for (const req of await cache.keys()) {
      const name = new URL(req.url).pathname.split('/').pop();
      if (name.endsWith('.bin') && !keep.has(name)) await cache.delete(req);
    }
  })());
});
