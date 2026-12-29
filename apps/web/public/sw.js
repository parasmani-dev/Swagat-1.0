const offlinePage = '/offline.html';
const cachePrefix = 'swagat-offline-';
const cacheName = cachePrefix + 'v1';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => {
    return cache.add(new Request(offlinePage, { cache: 'reload', credentials: 'omit', redirect: 'error' }));
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate' ||
      request.destination !== 'document' || new URL(request.url).origin !== self.location.origin) return;

  // Fetch workspace pages live and cache only the public offline page.
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(offlinePage)) ?? Response.error();
  }));
});
