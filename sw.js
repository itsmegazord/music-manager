// Music Manager service worker: lets the Home Screen app open without a connection.
// Network first, always: when online you get the newest files from GitHub Pages; the saved copy is only used
// when the network fails. Only this app's own files are stored. Spotify requests, tokens and audio never pass through here.
const VERSION = '1.3.1';
const CACHE = 'mm-shell-' + VERSION;
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'organize.js', 'hub.js', 'backup.js', 'sw-register.js', 'manifest.json',
               'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('mm-shell-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // Spotify and everything else: untouched
  if (url.pathname.endsWith('/version.json')) return;                        // update checks always ask the network
  const nav = req.mode === 'navigate';
  e.respondWith((async () => {
    try {
      const res = await (nav ? Promise.race([fetch(req), timeout(8000)]) : fetch(req));
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        const key = nav ? 'index.html' : url.pathname.split('/').pop() || 'index.html';
        caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const c = await caches.open(CACHE);
      const hit = nav ? (await c.match('index.html')) || (await c.match('./'))
                      : (await c.match(url.pathname.split('/').pop() || 'index.html')) || (await c.match(req, { ignoreSearch: true }));
      if (hit) return hit;
      throw err;
    }
  })());
});
