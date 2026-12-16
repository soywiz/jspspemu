const {spawn} = require('child_process');
const {once} = require('events');
const fs = require('fs').promises;
const http = require('http');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');
const {connectToServer} = require('./adhoc_server');

async function directoryStats(directory) {
    const stat = async file => {
        const info = await fs.stat(file);
        return {name: path.basename(file), size: info.size, directory: info.isDirectory(), created: info.birthtimeMs,
            accessed: info.atimeMs, modified: info.mtimeMs};
    };
    const names = await fs.readdir(directory);
    return {
        stat: await stat(directory),
        children: await Promise.all(names.sort().map(name => stat(path.join(directory, name)))),
    };
}

async function main() {
    const root = path.resolve(__dirname, '..');
    const dataRoot = path.join(root, 'data');
    const args = process.argv.slice(2);
    const cases = args.filter(arg => arg.startsWith('--psp-test=')).map(arg => arg.slice('--psp-test='.length));
    const shard = args.find(arg => arg.startsWith('--shard='))?.slice('--shard='.length);
    const longAudioTest = cases.includes('audio/sascore/adsrcurve') || cases.includes('audio/reverb/volume');
    const longTextureTest = cases.length === 0 || cases.includes('gpu/texcolors/dxt5');
    const pairedTest = cases.some(name => /^net\/(?:adhoc|inet)\/pair\//.test(name));
    const wifiTiming = cases.includes('net/inet/sizes') || cases.includes('net/inet/timing');
    // Secureversion opens and shuts down hundreds of PSP utility dialogs.
    const longJoinTest = !cases.length || cases.some(name => name.startsWith('net/adhoc/pair/joinrace_'));
    const longGameModeTest = cases.some(name => name.startsWith('net/adhoc/pair/gamemodesync_'));
    const longVanishTest = cases.some(name => name.startsWith('net/adhoc/pair/vanishtiming_'));
    const adhocTiming = !cases.length || cases.some(name => name === 'net/adhoc/timing' || name.startsWith('net/adhoc/pair/timing_'));
    const watchdogMs = cases.includes('net/adhoc/abandon') ? 310000 :
        cases.includes('utility/savedata/secureversion') || adhocTiming ? 250000 :
        longJoinTest ? 220000 :
        longTextureTest || longVanishTest ? 190000 : longAudioTest || longGameModeTest ? 160000 :
        cases.includes('utility/savedata/loaddata') || cases.includes('net/adhoc/scanstate') ? 130000 :
        cases.includes('utility/savedata/deletebroken') || cases.includes('video/pmf/pmf') || pairedTest || wifiTiming ? 100000 : 70000;
    const backends = args.includes('--interpreted') ? ['interpreter'] :
        args.includes('--wasm') ? ['wasm'] : args.includes('--dynarec') ? ['javascript'] : ['interpreter', 'javascript', 'wasm'];
    const config = JSON.stringify({cases, backends, shard}).replace(/</g, '\\u003c');
    const {outputFiles} = await esbuild.build({
        entryPoints: [path.join(root, 'test/pspautotests-browser.ts')],
        platform: 'browser',
        bundle: true,
        write: false,
        logLevel: 'silent',
    });

    let done, fail, watchdog;
    let passed = 0, failed = 0;
    let browserLog = '';
    const finished = new Promise((resolve, reject) => { done = resolve; fail = reject; });
    const restartWatchdog = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => fail(new Error(`The browser autotests stopped reporting results\n${browserLog}`)), watchdogMs);
    };
    const server = http.createServer(async (request, response) => {
        try {
            const url = new URL(request.url, 'http://localhost');
            if (request.method === 'POST' && url.pathname === '/result') {
                let body = '';
                for await (const chunk of request) {
                    body += chunk;
                    if (body.length > 16384) throw new Error('Autotest report exceeded 16 KiB');
                }
                const result = JSON.parse(body);
                response.writeHead(204).end();
                if (result.finished) {
                    if (result.error) fail(new Error(result.error));
                    else done();
                } else {
                    if (result.error) {
                        failed++;
                        console.error(`FAIL ${result.backend} ${result.test}\n${result.error}`);
                    } else {
                        passed++;
                        console.log(`PASS ${result.backend} ${result.test}`);
                    }
                    restartWatchdog();
                }
                return;
            }
            if (url.pathname === '/') {
                response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
                response.end(`<!doctype html><meta charset="utf-8"><title>PSP autotests</title><script id="config" type="application/json">${config}</script><script defer src="/autotests.js"></script>`);
                return;
            }
            if (url.pathname === '/autotests.js') {
                response.writeHead(200, {'Content-Type': 'text/javascript'});
                response.end(outputFiles[0].contents);
                return;
            }
            if (url.pathname === '/data/codecs/openh264.wasm') {
                const bytes = await fs.readFile(require.resolve('@enaium/openh264-kmp/openh264_wasm.wasm'));
                response.writeHead(200, {'Content-Type': 'application/wasm'}).end(bytes);
                return;
            }
            const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
            if (!file.startsWith(dataRoot + path.sep)) {
                response.writeHead(404).end();
                return;
            }
            if (request.method === 'GET' && url.searchParams.has('directory')) {
                const directory = await directoryStats(file);
                response.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(directory));
                return;
            }
            const bytes = await fs.readFile(file);
            response.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length});
            response.end(request.method === 'HEAD' ? undefined : bytes);
        } catch (error) {
            if (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR') response.writeHead(404).end();
            else response.writeHead(500).end();
        }
    });
    // Use a local DNS zone so the infrastructure tests need no public network access.
    const resolveName = (name, reverse) => !reverse && name === 'www.ppsspp.org' ? '192.0.2.40' : null;
    const needsRelay = !cases.length || pairedTest || wifiTiming;
    const relay = needsRelay ? connectToServer(server, {resolveName}) : undefined;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jspspemu-chromium-'));
    const chromiumArgs = [
        '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--enable-logging=stderr', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
        `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`,
    ];
    if (process.env.CHROMIUM_NO_SANDBOX === '1') chromiumArgs.unshift('--no-sandbox');
    const browser = spawn(process.env.CHROMIUM_BIN || 'chromium', chromiumArgs, {stdio: ['ignore', 'ignore', 'pipe']});
    const closed = once(browser, 'close');
    browser.stderr.on('data', chunk => { browserLog = (browserLog + chunk).slice(-4096); });
    restartWatchdog();
    try {
        await Promise.race([finished, closed.then(([code]) => {
            throw new Error(`Chromium closed before reporting results (exit ${code})\n${browserLog}`);
        })]);
        console.log(`${passed} passed, ${failed} failed`);
        if (failed || passed === 0) process.exitCode = 1;
    } finally {
        clearTimeout(watchdog);
        browser.kill();
        await closed.catch(() => {});
        if (relay) {
            for (const socket of relay.clients) socket.terminate();
            relay.close();
        }
        await new Promise(resolve => server.close(resolve));
        await fs.rm(profile, {recursive: true, force: true});
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
