/* Mette in cache l'app per l'uso offline. Le note restano in IndexedDB, mai qui. */
const V = 'zanterra-app-4';
const SHELL = ['./', 'index.html', 'app.js', 'vendor/marked.min.js', 'vendor/purify.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.hostname === 'api.github.com') return;
  if (u.origin === location.origin) { /* no-cache: chiede sempre a GitHub Pages se il file è cambiato, così gli aggiornamenti arrivano subito */
    e.respondWith(fetch(new Request(e.request.url, { cache: 'no-cache' })).then(r => { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))); return; }
  if (u.hostname.endsWith('googleapis.com') || u.hostname.endsWith('gstatic.com')) e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { const c = res.clone(); caches.open(V).then(x => x.put(e.request, c)); return res; })));
});
