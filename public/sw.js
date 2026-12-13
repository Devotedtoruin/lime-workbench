// Vite prepends the release manifest to dist/sw.js. An unbuilt worker must not activate.
const { html, chunks, images } = self.__LIME_PRECACHE;
const CACHE_VERSION = 'v51';
const SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = `lime-workbench-${encodeURIComponent(SCOPE.href)}-`;
const CACHE = `${CACHE_PREFIX}${CACHE_VERSION}-${html}`;
const SHELL = ['./index.html', ...Object.keys(chunks)].map(p => new URL(p, SCOPE).href);
const OPTIONAL = ['./manifest.webmanifest', ...images].map(p => new URL(p, SCOPE).href);
const ASSETS = new Set([...SHELL.slice(1), ...OPTIONAL]);
const HOME = SHELL[0];

function precacheRequest(url, options) {
  return new Request(url, { mode: 'same-origin', credentials: 'omit', redirect: 'error', ...options });
}

// Avoid blocking activation indefinitely on missing or stalled artwork. Share a small
// queue and one deadline across the entire optional set, not a timeout per file.
async function cacheOptional(cache) {
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), 8000);
  const queue = OPTIONAL.values();
  async function download() {
    while (!signal.aborted) {
      const { value, done } = queue.next();
      if (done) return;
      try {
        const request = precacheRequest(value, { signal });
        const fresh = await fetch(request);
        if (fresh.ok && fresh.type === 'basic') await cache.put(request, fresh);
      } catch { /* A missing icon must not prevent an offline launch. */ }
    }
  }
  try { await Promise.all(Array.from({ length: 8 }, download)); }
  finally { clearTimeout(timeout); }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Atomic addAll rejects opaque/error responses. Integrity also rejects an old shell or
    // a 200 HTML fallback served instead of a lazy chunk during a rolling deployment.
    const hashes = [html, ...Object.values(chunks)];
    await cache.addAll(SHELL.map((url, i) => precacheRequest(url, {
      cache: url === HOME ? 'reload' : 'default', integrity: hashes[i]
    })));
    await cacheOptional(cache);
    // A running tab can still import a chunk from its release. Let upgrades wait for those
    // tabs to close before activation deletes the previous generation.
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;

  // Only the two shell URLs (including ?page=...) and exact build assets belong to this
  // worker. Never turn an API response into the shell, even on the same origin.
  let key = url.href;
  if (request.mode === 'navigate') {
    if (url.pathname !== SCOPE.pathname && url.origin + url.pathname !== HOME) return;
    key = HOME;
  } else if (!ASSETS.has(key)) return;
  event.respondWith(caches.match(key, { cacheName: CACHE }).then(hit => hit || fetch(request)));
});
