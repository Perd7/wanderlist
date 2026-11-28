// Lets Wanderlist open quickly and work offline (shows your last-loaded lists and photos).
const VERSION = 'wanderlist-v3';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/backend.js',
  'js/config.js',
  'js/icons.js',
  'js/images.js',
  'js/faceid.js',
  'js/places.js',
  'js/reviews.js',
  'icons/icon.svg',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
];
const IMAGES = 'wanderlist-images';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== IMAGES).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The app's own files: use the newest version when online, the saved copy when offline.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then(c => c.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(VERSION);
          return (await cache.match(req, { ignoreSearch: true }))
            || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
        }),
    );
    return;
  }

  // The database library: keep a copy.
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(
      caches.open(VERSION).then(async cache => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // Photos: keep a copy so they load instantly next time (and offline).
  if (url.pathname.includes('/storage/v1/object/sign/')) {
    const key = url.origin + url.pathname;
    event.respondWith(
      caches.open(IMAGES).then(async cache => {
        const hit = await cache.match(key);
        if (hit) return hit;
        const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (res.ok) cache.put(key, res.clone());
        return res;
      }),
    );
  }
});
