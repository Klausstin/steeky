// Guarda la app para que abra aunque no haya señal. Siempre intenta la red primero
// (así las actualizaciones llegan enseguida) y usa la copia guardada si no hay conexión.
const CACHE = 'steeky-v5';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'js/app.js',
  'js/render.js',
  'js/cutout.js',
  'js/export.js',
  'js/store.js',
  'js/library.js',
  'js/video.js',
  'js/whatsapp.js',
  'js/native.js',
  'manifest.webmanifest',
  'icons/favicon.png',
  'icons/icon-192.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 'no-cache' pregunta siempre al servidor si hay versión nueva (si no la hay, responde rapidísimo).
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('index.html'))),
  );
});
