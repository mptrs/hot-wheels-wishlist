// Service worker: makes the app (and the photos of the cars I'm hunting) work in a shop without signal.
// App files: network first, so updates arrive right away; the cached copy is the fallback
// when there is no signal, a very slow one, or a server error.
// Photos and fonts: cache first, they never change.
const APP = 'hw-app-v3';
const SHOP = 'hw-shop-v1';   // photos of what I'm hunting, kept until found
const MEDIA = 'hw-media-v2'; // everything else, oldest out first
// The wiki doesn't allow reading its photos (no CORS), and browsers count each unreadable
// file as several MB of storage. So both photo caches have a limit.
const SHOP_MAX = 200;
const MEDIA_MAX = 150;
const SLOW = 4000; // ms before the saved copy is used instead
const APP_FILES = [
  './', 'index.html', 'app.js', 'style.css', 'icon.svg', 'manifest.webmanifest',
  'img/hot-wheels-logo.svg', 'img/th.svg', 'img/sth.svg',
  'data/catalog-2026.json', 'data/collection.json', 'data/owned.json', 'icon-180.png', 'icon-512.png'
];

self.addEventListener('install', e => {
  // 'reload' skips the browser's own cache, so one install never mixes old and new files.
  e.waitUntil(caches.open(APP)
    .then(c => c.addAll(APP_FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('hw-') && ![APP, SHOP, MEDIA].includes(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const PHOTO_HOST = 'static.wikia.nocookie.net';
const isMedia = url => [PHOTO_HOST, 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname);

async function keep(name, req, res, max) {
  try {
    const cache = await caches.open(name);
    await cache.put(req, res);
    if (!max) return;
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map(k => cache.delete(k)));
  } catch (e) { /* storage full: the app still works online */ }
}

async function cacheFirst(e) {
  const hit = await caches.match(e.request);
  if (hit) return hit;
  const res = await fetch(e.request);
  if (res.ok || res.type === 'opaque') e.waitUntil(keep(MEDIA, e.request, res.clone(), MEDIA_MAX));
  return res;
}

async function networkFirst(e) {
  const req = e.request;
  const saved = async () => (await caches.match(req, { ignoreSearch: true }))
    || (req.mode === 'navigate' ? caches.match('index.html') : undefined);
  const network = fetch(req).then(res => {
    if (res.ok) e.waitUntil(keep(APP, req, res.clone()));
    return res;
  });
  network.catch(() => {}); // may still fail after the saved copy was used
  let timer;
  const slow = new Promise(r => { timer = setTimeout(r, SLOW); });
  try {
    const res = await Promise.race([network, slow]);
    if (res && res.status < 500) return res;
    return (await saved()) || res || await network;
  } catch (err) {
    const hit = await saved();
    if (hit) return hit;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (isMedia(url)) e.respondWith(cacheFirst(e));
  else if (url.origin === self.location.origin) e.respondWith(networkFirst(e));
  // GitHub API calls go straight to the network; the app keeps its own copy of the list.
});

const isPhoto = u => { try { return new URL(u).hostname === PHOTO_HOST; } catch (e) { return false; } };

// The page sends the photo URLs of everything still on the hunt when shop mode opens.
async function cacheShop(urls) {
  const cache = await caches.open(SHOP);
  for (const req of await cache.keys()) if (!urls.includes(req.url)) await cache.delete(req); // found or removed
  for (const url of urls) {
    const req = new Request(url, { mode: 'no-cors', referrerPolicy: 'no-referrer' });
    if (await cache.match(req)) continue;
    try { await cache.put(req, await fetch(req)); } catch (err) { /* offline or blocked: try again next time */ }
  }
}

self.addEventListener('message', e => {
  const { type, urls } = e.data || {};
  if (!Array.isArray(urls)) return;
  const photos = urls.filter(isPhoto).map(u => new URL(u).href).slice(0, SHOP_MAX);
  if (type === 'cache-photos') e.waitUntil(cacheShop(photos));
  // A photo that didn't show: an error page may have been saved in its place.
  if (type === 'forget-photos') {
    e.waitUntil(Promise.all([SHOP, MEDIA].map(async name => {
      const cache = await caches.open(name);
      await Promise.all(photos.map(u => cache.delete(u)));
    })));
  }
});
