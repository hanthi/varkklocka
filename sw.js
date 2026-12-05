/*
 * sw.js – service worker för värkklockan.
 *
 * Cachar alla filer när den installeras, så att appen fungerar helt offline.
 * VERSION är en kontrollsumma av filerna i ASSETS och sätts med
 * `npm run stamp`. Ny VERSION → ny cache → telefonerna hämtar den nya
 * versionen nästa gång appen öppnas. `npm test` säger till om du glömt det.
 */
const VERSION = '32da05e93829';
const CACHE_PREFIX = 'varkklocka-';
const CACHE = `${CACHE_PREFIX}${VERSION}`;

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './calc.js',
  './storage.js',
  './pwa.js',
  './alerts.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

// På localhost hämtas filer från nätet först, så att ändringar syns direkt
// under utveckling. Publicerat gäller cachen först: snabbt och helt offline.
const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(IS_LOCAL ? networkFirst(request) : cacheFirst(request));
});

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  if (request.mode === 'navigate') {
    return (await cache.match(request, { ignoreSearch: true })) || cache.match('./index.html');
  }
  return cache.match(request);
}

async function store(request, response) {
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function cacheFirst(request) {
  const cached = await fromCache(request);
  if (cached) return cached;
  try {
    return await store(request, await fetch(request));
  } catch {
    return Response.error();
  }
}

async function networkFirst(request) {
  try {
    return await store(request, await fetch(request));
  } catch {
    return (await fromCache(request)) || Response.error();
  }
}
