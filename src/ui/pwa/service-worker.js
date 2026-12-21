// Precache one complete player release. Never capture game URLs, saves or OAuth callbacks.
const revision = new URL(self.location.href).searchParams.get('v');
const prefix = 'jspspemu-player:' + self.registration.scope + ':';
const cacheName = prefix + (revision || 'local');
const url = path => new URL(path, self.registration.scope).href;
const home = url('./');
const demo = url('samples/lights.pbp');
const files = [
    'app.js', 'app.css', 'emulator_worker.js', 'gpu_worker.js', 'samples/index.json',
    'favicon.svg', 'manifest.webmanifest', 'apple-touch-icon.png',
];
const assets = new Set([
    ...files.map(path => url(path) + (revision ? '?v=' + encodeURIComponent(revision) : '')),
    url('icon-192.png'), url('icon-512.png'), url('data/codecs/openh264.wasm'), demo,
]);

self.addEventListener('install', event => {
    event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([home, ...assets])));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
        }
        await self.clients.claim();
    })());
});

async function serve(request, key) {
    // Always check for a new launcher online. Local development uses unversioned assets.
    if (key === home || !revision) {
        try { return await fetch(request); } catch { /* Offline */ }
    }
    const cache = await caches.open(cacheName);
    const cached = await cache.match(key);
    if (!cached) return fetch(request);
    // The sample loader probes the length first and accepts a full 200 body for a range.
    return request.method === 'HEAD' ? new Response(null, {headers: cached.headers}) : cached;
}

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET' && !(request.method === 'HEAD' && request.url === demo)) return;
    if (request.headers.has('authorization')) return;
    // A #samples/... deep link loads the same launcher, even when reloaded offline.
    const key = request.url.split('#', 1)[0];
    if (key === home ? request.mode !== 'navigate' : !assets.has(key)) return;
    event.respondWith(serve(request, key));
});
