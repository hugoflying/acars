// Garde l'interface disponible hors ligne. Les messages ne sont jamais mis en cache.
const CACHE = 'acars-32';
const SHELL = ['/', '/styles.css', '/lib.js', '/app.js', '/manifest.webmanifest', '/icon-192.png', '/manrope.woff2', '/mono.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.search === '?check') return;
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  // Réseau d'abord : une mise à jour du site est visible dès l'ouverture suivante.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(key, copy))); } return r; }).catch(async () => (await caches.match(key)) || Response.error()));
});

// Notifications des avions suivis. iPhone impose d'en afficher une à chaque réception.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'ACARS', { body: d.body || 'Nouveau message', icon: '/icon-192.png', tag: d.tag || undefined, renotify: !!d.tag, data: { q: d.q || '' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const q = e.notification.data?.q || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async l => {
    const c = l[0];
    if (!c) return self.clients.openWindow(q ? '/?q=' + encodeURIComponent(q) : '/');
    if (q) c.postMessage({ q });
    return c.focus().catch(() => {});
  }));
});
