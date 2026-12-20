const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const esbuild = require('esbuild');

test('starts WebGPU at 4× and keeps the software display at native PSP resolution', async () => {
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
