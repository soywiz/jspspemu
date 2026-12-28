// Precache one complete player release. Never capture game URLs, saves or OAuth callbacks.
const revision = new URL(self.location.href).searchParams.get('v');
const prefix = 'jspspemu-player:' + self.registration.scope + ':';
const cacheName = prefix + (revision || 'local');
const url = path => new URL(path, self.registration.scope).href;
const home = url('./');
const demo = url('samples/lights.pbp');
const files = [
    'app.js', 'app.css', 'emulator_worker.js', 'gpu_worker.js', 'wasm_compiler_worker.js', 'microphone_worklet.js', 'samples/index.json',
    'favicon.svg', 'manifest.webmanifest', 'apple-touch-icon.png',
    'data/tls/slicc-tls-engine.mjs', 'data/tls/slicc-tls-engine.wasm', 'data/tls/roots.der',
];
const assets = new Set([
    ...files.map(path => url(path) + (revision ? '?v=' + encodeURIComponent(revision) : '')),
    url('icon-192.png'), url('icon-512.png'), url('data/codecs/openh264.wasm'), demo,
]);

async function cachePlayer(mode) {
    const cache = await caches.open(cacheName);
    // addAll replaces the complete set atomically, retaining the offline copy on failure.
    await cache.addAll([home, ...assets].map(url => new Request(url, {cache: mode})));
}

// Local builds share one cache and stable filenames. Revalidate the whole
// set on installation so the offline CPU worker opens the current save schema.
self.addEventListener('install', event => event.waitUntil(cachePlayer(revision ? 'default' : 'reload')));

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
        try { return await fetch(request, {cache: 'no-cache'}); } catch { /* Offline */ }
    }
    const cache = await caches.open(cacheName);
    const cached = await cache.match(key);
    if (!cached) return fetch(request);
    // The sample loader probes the length first and accepts a full 200 body for a range.
    return request.method === 'HEAD' ? new Response(null, {headers: cached.headers}) : cached;
}

async function refreshPlayer() {
    const latest = await fetch(home, {cache: 'reload'});
    const script = revision ? 'app.js?v=' + revision : 'app.js';
    // A changed script URL will install a new worker and cache on the next navigation.
    if (latest.ok && (await latest.clone().text()).includes(`src="${script}"`)) {
        await cachePlayer('reload');
    }
    return latest;
}

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET' && !(request.method === 'HEAD' && request.url === demo)) return;
    if (request.headers.has('authorization')) return;
    // A #samples/... deep link loads the same launcher, even when reloaded offline.
    const key = request.url.split('#', 1)[0];
    if (key === home && request.headers.get('X-jspspemu-Refresh') === '1') {
        event.respondWith(refreshPlayer());
        return;
    }
    if (key === home ? request.mode !== 'navigate' : !assets.has(key)) return;
    event.respondWith(serve(request, key));
});
