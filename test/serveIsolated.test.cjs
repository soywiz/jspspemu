const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const esbuild = require('esbuild');

function compilerArtifactVersion(source) {
    const match = source.match(/wasmCompilerArtifactVersion = "([a-f0-9]{64})"/);
    assert.ok(match, 'Expected a version for the compiler artifacts');
    return match[1];
}

test('Cloudflare builds version the launcher CSS and JS together without changing local URLs', async () => {
    const {versionPlayer} = require('../utils/version_player');
    const html = await readFile('dist/index.html', 'utf8');
    assert.equal(versionPlayer(html, undefined), html);
    const revision = 'ab12'.repeat(10);
    const published = versionPlayer(html, revision);
    assert.ok(published.includes(`href="app.css?v=${revision}"`));
    assert.ok(published.includes(`href="favicon.svg?v=${revision}"`));
    assert.ok(published.includes(`href="manifest.webmanifest?v=${revision}"`));
    assert.ok(published.includes(`href="apple-touch-icon.png?v=${revision}"`));
    assert.ok(published.includes(`src="app.js?v=${revision}"`));
    assert.equal(versionPlayer(published, revision), published);
    const next = 'fedc'.repeat(10);
    assert.equal(versionPlayer(published, next), versionPlayer(html, next));
    assert.throws(() => versionPlayer(html.replace('app.css', 'missing.css'), next));
});

test('Wasm resume artifacts keep their version across player-only builds', async () => {
    const options = require('../utils/build_web');
    const compile = async (revision, date) => {
        const {outputFiles} = await esbuild.build({
            ...options, entryPoints: ['src/emu/wasm_compiler_worker.ts'], sourcemap: false, write: false,
            define: {...options.define, PLAYER_BUILD: JSON.stringify({revision, date})},
        });
        const source = outputFiles[0].text;
        assert.ok(source.includes(revision));
        assert.ok(source.includes(date));
        return compilerArtifactVersion(source);
    };
    const first = await compile('original-build', '2026-12-29T08:00:00.000Z');
    const next = await compile('player-only-build', '2026-12-29T09:00:00.000Z');
    assert.equal(first, next);
});

test('editing a compiler dependency changes the Wasm artifact version on rebuild', async () => {
    const options = require('../utils/build_web');
    const project = await mkdtemp(join(tmpdir(), 'jspspemu-compiler-version-'));
    let context;
    try {
        const directory = join(project, 'src', 'emu');
        await mkdir(directory, {recursive: true});
        await writeFile(join(directory, 'wasm_compiler_artifact_version.ts'), 'export const wasmCompilerArtifactVersion = undefined;');
        await writeFile(join(directory, 'wasm_compiler_worker.ts'),
            "import {wasmCompilerArtifactVersion} from './wasm_compiler_artifact_version';\n" +
            "import {limit} from './compiler_limit';\nconsole.log(wasmCompilerArtifactVersion, limit);");
        const dependency = join(directory, 'compiler_limit.ts');
        await writeFile(dependency, 'export const limit = 128;');
        context = await esbuild.context({
            ...options, absWorkingDir: project, entryPoints: ['src/emu/wasm_compiler_worker.ts'],
            sourcemap: false, write: false,
        });
        const first = compilerArtifactVersion((await context.rebuild()).outputFiles[0].text);
        await writeFile(dependency, 'export const limit = 64;');
        const next = compilerArtifactVersion((await context.rebuild()).outputFiles[0].text);
        assert.notEqual(first, next);
    } finally {
        await context?.dispose();
        await rm(project, {recursive: true, force: true});
    }
});

test('the installed player opens the launcher standalone with full-size icons', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
    assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.match(html, /name="apple-mobile-web-app-title" content="JSPspEmu"/);
    assert.match(html, /<title>JSPspEmu<\/title>/);
    assert.match(html, /rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon\.png"/);
    const manifest = JSON.parse(await readFile('src/ui/pwa/manifest.webmanifest', 'utf8'));
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.name, 'JSPspEmu');
    assert.equal(manifest.short_name, 'JSPspEmu');
    for (const key of ['scope', 'id', 'start_url']) assert.equal(manifest[key], './');
    for (const size of [180, 192, 512]) {
        const icon = size === 180 ? 'apple-touch-icon.png' :
            manifest.icons.find(icon => icon.sizes === `${size}x${size}` && icon.type === 'image/png').src;
        const png = await readFile('src/ui/pwa/' + icon);
        assert.equal(png.toString('ascii', 1, 4), 'PNG');
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size]);
    }
});

test('offline launcher handles game fragments and keeps private data out of its cache', async () => {
    const scope = 'https://example.org/psp/';
    const events = {};
    const cached = new Map();
    const fills = [];
    const store = {
        addAll(requests) {
            fills.push(requests);
            for (const {url} of requests) cached.set(url, new Response(url));
        },
        match(url) { return cached.get(url)?.clone(); },
    };
    const worker = await readFile('src/ui/pwa/service-worker.js', 'utf8');
    let online;
    runInNewContext(worker, {
        self: {location: {href: scope + 'service-worker.js?v=abcd'}, registration: {scope},
            addEventListener(type, cb) { events[type] = cb; }},
        caches: {open: async () => store}, URL, Response, Request,
        fetch: async () => {
            if (!online) throw new Error('offline');
            return new Response(online);
        },
    });
    let installed;
    events.install({waitUntil(task) { installed = task; }});
    await installed;
    function request(url, options = {}) {
        let response;
        events.fetch({request: {url, method: 'GET', headers: new Headers(), ...options},
            respondWith(task) { response = task; }});
        return response;
    }
    const demo = scope + 'samples/lights.pbp';
    assert.equal(await (await request(scope + '#samples/lights.pbp', {mode: 'navigate'})).text(), scope);
    for (const name of ['app.css', 'app.js', 'emulator_worker.js', 'gpu_worker.js', 'wasm_compiler_worker.js',
        'microphone_worklet.js', 'samples/index.json', 'data/tls/slicc-tls-engine.mjs', 'data/tls/slicc-tls-engine.wasm', 'data/tls/roots.der']) {
        const url = scope + name + '?v=abcd';
        assert.equal(await (await request(url)).text(), url);
    }
    assert.equal((await request(demo, {method: 'HEAD'})).body, null);
    assert.equal(await (await request(demo, {headers: new Headers({Range: 'bytes=0-0'})})).text(), demo);
    for (const url of [scope + '?code=private', scope + 'PSP/SAVEDATA/game', scope + 'game.iso', 'https://api.dropboxapi.com/']) {
        assert.equal(request(url, {mode: 'navigate'}), undefined);
        assert.equal(cached.has(url), false);
    }
    assert.equal(request(demo, {method: 'POST'}), undefined);
    assert.equal(request(demo, {headers: new Headers({Authorization: 'test'})}), undefined);
    const refresh = () => request(scope, {headers: new Headers({'X-jspspemu-Refresh': '1'})});
    await assert.rejects(refresh(), /offline/);
    assert.equal(fills.length, 1);
    online = '<script src="app.js?v=abcd"></script>';
    await refresh();
    assert.equal(fills.length, 2);
    assert.deepEqual(fills[1].map(r => r.url), fills[0].map(r => r.url));
    assert.ok(fills[1].every(r => r.cache === 'reload'));
    online = '<script src="app.js?v=ef01"></script>';
    await refresh();
    assert.equal(fills.length, 2, 'Never write the new release into the previous offline cache');
});

test('a new local build refreshes the offline launcher and workers together under their original URLs', async () => {
    const scope = 'http://localhost:8001/';
    const events = {};
    const fills = [];
    const worker = await readFile('src/ui/pwa/service-worker.js', 'utf8');
    runInNewContext(worker, {
        self: {location: {href: scope + 'service-worker.js?build=next'}, registration: {scope},
            addEventListener(type, cb) { events[type] = cb; }},
        caches: {open: async name => {
            assert.equal(name, 'jspspemu-player:' + scope + ':local');
            return {addAll(requests) { fills.push(requests); }};
        }}, URL, Request,
    });
    let installed;
    events.install({waitUntil(task) { installed = task; }});
    await installed;
    assert.equal(fills.length, 1);
    assert.ok(fills[0].every(request => request.cache === 'reload'));
    for (const file of ['', 'app.js', 'app.css', 'emulator_worker.js', 'gpu_worker.js', 'wasm_compiler_worker.js']) {
        assert.ok(fills[0].some(request => request.url === scope + file), file);
    }
});

test('the launcher has a scalable local tab icon before any game provides its own', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="favicon\.svg"/);
    const icon = await readFile('src/ui/favicon.svg', 'utf8');
    assert.match(icon, /viewBox="0 0 64 64"/);
    assert.equal(icon.match(/<circle /g)?.length, 4);
});

test('the console starts on Games, keeps launch actions in order and puts CPU settings in developer tools', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    const games = html.match(/<section id="games"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
    assert.deepEqual([...games.matchAll(/<button[^>]* id="([^"]+)"/g)].map(match => match[1]).slice(0, 5),
        ['resume', 'close-game', 'choose-file', 'install-game', 'show-url']);
    assert.match(games, /id="resume" hidden/);
    assert.match(games, /id="close-game" hidden[^>]*><svg[^>]*><use href="#i-exit"/);
    assert.match(games, /id="show-url"[\s\S]*<ul id="installed-games"/);
    assert.doesNotMatch(html, /id="show-library"/);
    assert.match(html, /<section id="settings"[^>]*>(?:(?!<\/section>)[\s\S])*id="show-backend"/);
    const settings = html.match(/<section id="settings"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
    assert.match(settings, /id="show-ge-worker"/);
    const geWorker = settings.match(/<select id="ge-worker"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';
    assert.deepEqual([...geWorker.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]), ['auto', 'split', 'unified']);
    assert.match(html, /<dialog[^>]+id="developer-tools"[^>]*>(?:(?!<\/dialog>)[\s\S])*id="cpu-backend"/);
    assert.equal(new Set([...html.matchAll(/data-psp-button="([^"]+)"/g)].map(match => match[1])).size, 12);
    assert.match(html, /data-psp-stick/);
});

test('confirmation actions put Cancel first in visual and controller order', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    const dialog = html.match(/<dialog id="confirm-action"[^>]*>([\s\S]*?)<\/dialog>/)[1];
    assert.deepEqual([...dialog.matchAll(/<button id="([^"]+)"/g)].map(m => m[1]), ['confirm-no', 'confirm-yes']);
    assert.match(dialog, /id="confirm-no"[^>]*autofocus/);
});

test('opening save states focuses Back before a mobile slot picker can open', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    const dialog = html.match(/<dialog id="state-dialog"[^>]*>([\s\S]*?)<\/dialog>/)[1];
    assert.match(dialog, /<form method="dialog"><button [^>]*\bautofocus\b/);
    assert.equal(dialog.match(/\bautofocus\b/g)?.length, 1);
});

test('launcher provides sound controls, PSP technology credits and library links', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    assert.match(html, /id="toggle-sounds"/);
    assert.ok(html.includes('id="show-artwork-filter"'));
    const about = html.match(/<section id="about"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
    const footer = html.match(/<footer class="legend">([\s\S]*?)<\/footer>/)[1];
    assert.match(footer, /id="build-version"/);
    assert.doesNotMatch(footer, /ISO · CSO/);
    assert.match(about, /ISO · CSO/);
    assert.match(html, /class="brand">[^\n]*JSPspEmu<\/div>/);
    assert.ok(about.includes('id="refresh-player"'));
    for (const name of ['Web Audio', 'Web Workers', 'WebGPU', 'WebAssembly', 'JavaScript dynarec']) {
        assert.ok(about.includes(name), name);
    }
    for (const library of ['openh264-kmp', 'wasm-audio-decoders', 'swf2es', 'fzstd', 'lzma-wasm', 'carta3', 'jpeg-js', 'Anime4K']) {
        assert.ok(about.includes('/' + library + '"'), library);
    }
});

test('the mobile viewport requests a fixed 1× scale and retains safe area support', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    const viewport = html.match(/<meta name="viewport" content="([^"]+)"/)[1].split(/,\s*/);
    for (const setting of ['width=device-width', 'initial-scale=1', 'minimum-scale=1', 'maximum-scale=1', 'user-scalable=no', 'viewport-fit=cover']) {
        assert.ok(viewport.includes(setting), setting);
    }
});

test('the desktop WebGPU fallback is 4× and the software display is native PSP resolution', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    const dimensions = id => {
        const tag = html.match(new RegExp(`<canvas\\b[^>]*\\bid="${id}"[^>]*>`))[0];
        return ['width', 'height'].map(name => Number(tag.match(new RegExp(`${name}="(\\d+)"`))[1]));
    };
    assert.deepEqual(dimensions('canvas'), [480, 272]);
    assert.deepEqual(dimensions('webgpu_canvas'), [480 * 4, 272 * 4]);
});

test('streams only selected images with CORS, HEAD and byte ranges', async t => {
    const {createGameStreamServer} = require('../utils/serve_game_stream');
    const dir = await mkdtemp(join(tmpdir(), 'jspspemu-stream-test-'));
    const image = join(dir, 'game image.iso');
    await writeFile(image, '0123456789');
    await writeFile(join(dir, 'other.iso'), 'private');
    const server = createGameStreamServer([image]).listen(0, '127.0.0.1');
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await rm(dir, {recursive: true, force: true});
    });
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const url = base + '/games/game%20image.iso';
    const head = await fetch(url, {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10');
    const preflight = await fetch(url, {method: 'OPTIONS', headers: {Origin: 'https://player.example',
        'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'Range'}});
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'Range');
    for (const [request, expected, content] of [
        ['bytes=2-4', 'bytes 2-4/10', '234'], ['bytes=8-', 'bytes 8-9/10', '89'],
        ['bytes=-2', 'bytes 8-9/10', '89'], ['bytes=8-99', 'bytes 8-9/10', '89'],
    ]) {
        const partial = await fetch(url, {headers: {Range: request, Origin: 'https://player.example'}});
        assert.equal(partial.status, 206);
        assert.equal(partial.headers.get('content-range'), expected);
        assert.equal(partial.headers.get('access-control-allow-origin'), '*');
        assert.equal(await partial.text(), content);
    }
    const invalid = await fetch(url, {headers: {Range: 'bytes=10-11'}});
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), 'bytes */10');
    assert.equal((await fetch(base + '/games/other.iso')).status, 404);
});

test('serves the player and its workers with isolation on esbuild’s preferred port', async t => {
    const readPlayerBundle = () => readFile('dist/app.js').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return Buffer.alloc(0);
    });
    const localBundle = await readPlayerBundle();
    const root = process.cwd();
    const project = await mkdtemp(join(tmpdir(), 'jspspemu-serve-test-'));
    t.after(() => rm(project, {recursive: true, force: true}));
    await mkdir(join(project, 'dist'));
    await Promise.all([
        ...['src', 'node_modules'].map(path => symlink(join(root, path), join(project, path), 'junction')),
        ...['dist/index.html', 'package.json', 'tsconfig.json'].map(path => copyFile(join(root, path), join(project, path))),
    ]);
    const probe = await esbuild.context({ stdin: { contents: '' } });
    const { port } = await probe.serve({ host: '127.0.0.1' }).finally(() => probe.dispose());
    const address = `http://127.0.0.1:${port}/`;
    const revision = 'ab79'.repeat(10);
    const server = spawn(process.execPath, [join(root, 'utils/serve_isolated_web.js')], {
        cwd: project,
        env: { ...process.env, PORT: String(port), CF_PAGES_COMMIT_SHA: revision },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stopped = once(server, 'close');
    let errors = '';
    server.stderr.on('data', chunk => errors += chunk);
    try {
        const [output] = await Promise.race([
            once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
            stopped.then(([code]) => { throw new Error(`The development server exited with code ${code}. ${errors}`); }),
        ]);
        assert.equal(String(output).trim(), address);
        const bundle = await (await fetch(new URL('app.js', address))).text();
        assert.ok(bundle.includes(revision));
        assert.match(bundle, /date: "\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/);
        const compiler = await fetch(new URL('wasm_compiler_worker.js', address), {signal: AbortSignal.timeout(10000)});
        assert.ok(compiler.ok);
        compilerArtifactVersion(await compiler.text());
        for (const path of ['', 'emulator_worker.js', 'gpu_worker.js', 'wasm_compiler_worker.js']) {
            const response = await fetch(new URL(path, address), { method: 'HEAD', signal: AbortSignal.timeout(10000) });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
            assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
            assert.equal(response.headers.get('cross-origin-resource-policy'), path === '' ? 'cross-origin' : null);
        }
    } finally {
        server.kill();
        await stopped;
    }
    assert.ok((await readPlayerBundle()).equals(localBundle), 'Serving the test fixture changed the local player bundle');
});
