// Service worker: makes the app (and the photos of the cars I'm hunting) work in a shop without signal.
// App files: network first, so updates arrive right away; the cached copy is the offline fallback.
// Photos and fonts: cache first, they never change.
const APP = 'hw-app-v2';
const MEDIA = 'hw-media-v1';
const APP_FILES = [
  './', 'index.html', 'app.js', 'style.css', 'icon.svg', 'manifest.webmanifest',
  'img/hot-wheels-logo.svg', 'img/th.svg', 'img/sth.svg',
  'data/catalog-2026.json', 'data/collection.json', 'data/owned.json', 'icon-180.png', 'icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== APP && k !== MEDIA).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isMedia = url =>
  url.hostname === 'static.wikia.nocookie.net' ||
  url.hostname === 'fonts.googleapis.com' ||
  url.hostname === 'fonts.gstatic.com';

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') (await caches.open(MEDIA)).put(req, res.clone());
  return res;
}

async function networkFirst(req) {
  try {
    const res = await fetch(req);
    if (res.ok) (await caches.open(APP)).put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return caches.match('index.html');
    throw e;
  }
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (isMedia(url)) e.respondWith(cacheFirst(e.request));
  else if (url.origin === self.location.origin) e.respondWith(networkFirst(e.request));
  // GitHub API calls go straight to the network; the app keeps its own copy of the list.
});

// The page sends the photo URLs of everything still on the hunt when shop mode opens.
self.addEventListener('message', e => {
  if (e.data?.type !== 'cache-photos') return;
  e.waitUntil((async () => {
    const cache = await caches.open(MEDIA);
    for (const url of e.data.urls.slice(0, 200)) {
      const req = new Request(url, { mode: 'no-cors', referrerPolicy: 'no-referrer' });
      if (await cache.match(req)) continue;
      try { await cache.put(req, await fetch(req)); } catch (err) { /* offline or blocked: try again next time */ }
    }
  })());
});
