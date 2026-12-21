const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const esbuild = require('esbuild');

test('Cloudflare builds version the launcher CSS and JS together without changing local URLs', async () => {
    const {versionPlayer} = require('../utils/version_player');
    const html = await readFile('dist/index.html', 'utf8');
    assert.equal(versionPlayer(html, undefined), html);
    const revision = 'ab12'.repeat(10);
    const published = versionPlayer(html, revision);
    assert.ok(published.includes(`href="app.css?v=${revision}"`));
    assert.ok(published.includes(`href="favicon.svg?v=${revision}"`));
    assert.ok(published.includes(`src="app.js?v=${revision}"`));
    assert.equal(versionPlayer(published, revision), published);
    const next = 'fedc'.repeat(10);
    assert.equal(versionPlayer(published, next), versionPlayer(html, next));
    assert.throws(() => versionPlayer(html.replace('app.css', 'missing.css'), next));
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
    assert.match(html, /<dialog[^>]+id="developer-tools"[^>]*>(?:(?!<\/dialog>)[\s\S])*id="cpu-backend"/);
    assert.equal(new Set([...html.matchAll(/data-psp-button="([^"]+)"/g)].map(match => match[1])).size, 12);
    assert.match(html, /data-psp-stick/);
});

test('launcher provides sound controls, PSP technology credits and library links', async () => {
    const html = await readFile('dist/index.html', 'utf8');
    assert.match(html, /id="toggle-sounds"/);
    assert.ok(html.includes('id="show-artwork-filter"'));
    const about = html.match(/<section id="about"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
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

test('serves the player and both workers with isolation on esbuild’s preferred port', async () => {
    const probe = await esbuild.context({ stdin: { contents: '' } });
    const { port } = await probe.serve({ host: '127.0.0.1' }).finally(() => probe.dispose());
    const address = `http://127.0.0.1:${port}/`;
    const server = spawn(process.execPath, ['utils/serve_isolated_web.js'], {
        env: { ...process.env, PORT: String(port) },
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
        for (const path of ['', 'emulator_worker.js', 'gpu_worker.js']) {
            const response = await fetch(new URL(path, address), { method: 'HEAD', signal: AbortSignal.timeout(10000) });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
            assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
        }
    } finally {
        server.kill();
        await stopped;
    }
});
