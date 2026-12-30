// Run the built player and the upstream PSP binaries. Only the directory
// and STUN configuration are replaced by default. --mock-rtc is for CI
// environments without usable ICE candidates.
const {chromium} = require('playwright-core');
const {WebSocketServer} = require('ws');
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {once} = require('node:events');
const assert = require('node:assert/strict');

async function run() {
    const fixtures = 'data/pspautotests-disabled/tests/net/adhoc/pair/';
    const split = !process.argv.includes('--no-isolation');
    const executable = split ? 'emulator_worker.js' : 'app.js';
    const app = readFileSync('dist/' + executable, 'utf8');
    assert.ok(app.includes('this.output += str;'));
    const server = createServer((req, res) => {
        const name = req.url.split('?')[0].slice(1) || 'index.html';
        if (name !== 'samples/index.json' && !/^[\w.-]+$/.test(name)) return res.writeHead(404).end();
        try {
            const file = name === executable ? app.replace('this.output += str;', 'this.output += str; console.log("PSP:" + str);') :
                readFileSync((name.endsWith('.prx') ? fixtures : 'dist/') + name);
            const mime = {js: 'text/javascript', css: 'text/css', html: 'text/html'}[name.split('.').pop()];
            if (split) {
                res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
                res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
            }
            res.writeHead(200, {'Content-Type': mime || 'application/octet-stream'}).end(file);
        } catch { res.writeHead(404).end(); }
    });
    const local = process.argv.includes('--ws');
    const relay = local ? require('../utils/adhoc_server').connectToServer(server) : new WebSocketServer({server});
    const ads = new Map();
    const mock = process.argv.includes('--mock-rtc');
    const channels = new Set();
    if (!local) relay.on('connection', (socket, req) => {
        if (mock && req.url === '/channel') {
            channels.add(socket);
            socket.on('message', (raw, binary) => {
                for (const other of channels) if (other !== socket) other.send(raw, {binary});
            });
            socket.on('close', () => {
                channels.delete(socket);
                for (const other of channels) other.close();
            });
            return;
        }
        socket.on('message', raw => {
            const [type, arg, ...filters] = JSON.parse(raw);
            if (type === 'REQ') {
                socket.deliver = event => {
                    if (filters.some(filter => filter.kinds.includes(event.kind) &&
                        event.tags.some(([k, v]) => k === 't' && filter['#t'].includes(v)) &&
                        (!filter['#p'] || filter['#p'].includes(event.tags.find(([k]) => k === 'p')[1])))) {
                        socket.send(JSON.stringify(['EVENT', arg, event]));
                    }
                };
                for (const ad of ads.values()) socket.deliver(ad);
            } else if (type === 'EVENT') {
                if (arg.kind === 30078) ads.set(arg.pubkey, arg);
                for (const client of relay.clients) client.deliver?.(arg);
            }
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    let browser;
    try {
        browser = await chromium.launch({executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
            args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
                '--disable-background-timer-throttling', '--disable-renderer-backgrounding']});
        const settings = await browser.newPage({serviceWorkers: 'block'});
        await settings.addInitScript(() => {
            const NativeSocket = WebSocket;
            window.WebSocket = class extends NativeSocket {
                constructor(url, protocols) {
                    super(/^wss:\/\//.test(url) ? 'ws://' + location.host : url, protocols);
                }
            };
        });
        await settings.goto(origin);
        await settings.click('[aria-controls="settings"]');
        const settingsEntries = settings.locator('#settings > button.entry:visible');
        assert.deepEqual(await settingsEntries.evaluateAll(entries => entries.slice(0, 3).map(entry => entry.id)),
            ['show-cloud', 'receive-game', 'show-console-name']);
        const defaultName = await settings.locator('#console-name-value').textContent();
        assert.match(defaultName, /^Player\d{6}$/);
        await settings.reload();
        assert.equal(await settings.locator('#console-name-value').textContent(), defaultName);
        await settings.click('[aria-controls="settings"]');
        await settings.click('#show-console-name');
        const name = settings.locator('#console-name');
        assert.equal(await name.inputValue(), defaultName);
        await name.fill('   ');
        await name.press('Enter');
        assert.equal(await name.evaluate(input => input.validity.customError), true);
        await settings.click('#console-name-form button[value="cancel"]');
        assert.equal(await settings.locator('#console-name-value').textContent(), defaultName);
        await settings.click('#show-console-name');
        await name.fill('  Ada  ');
        await name.press('Enter');
        await settings.locator('#console-name-dialog').waitFor({state: 'hidden'});
        await settings.reload();
        assert.equal(await settings.locator('#console-name-value').textContent(), 'Ada');
        await settings.click('[aria-controls="settings"]');
        await settingsEntries.nth(1).click();
        await settings.locator('#game-sharing-dialog[open] #game-sharing-search').waitFor();
        assert.equal(await settings.locator('#game-sharing-dialog input').count(), 0);
        if (!local) {
            const {finalizeEvent, generateSecretKey} = await import('nostr-tools/pure');
            const key = generateSecretKey();
            const since = Math.floor(Date.now() / 1000);
            const topic = 'jspspemu-v1-GameSharing-v2';
            const advertise = state => {
                const event = finalizeEvent({kind: 30078, tags: [['t', topic], ['d', topic]],
                    created_at: since + Number(state === 'closed'), content: JSON.stringify({
                        group: 'SHARING', bssid: '02:00:00:00:01:02', channel: 1, state, since, byName: false,
                        gameSharing: {title: 'Shared PSP Demo', player: 'Ada'},
                    })}, key);
                ads.set(event.pubkey, event);
                for (const client of relay.clients) client.deliver?.(event);
            };
            advertise('open');
            const offer = settings.locator('#game-sharing-list button', {hasText: 'Shared PSP Demo'});
            await offer.waitFor();
            assert.deepEqual(await offer.locator('bdi').allTextContents(), ['Shared PSP Demo', 'Ada']);
            advertise('closed');
            await offer.waitFor({state: 'detached'});
            await settings.locator('#game-sharing-search').waitFor();
        }
        await settings.keyboard.press('Escape');
        await settings.locator('#game-sharing-dialog[open]').waitFor({state: 'detached'});
        await settings.click('#show-developer-tools');
        assert.equal(await settings.inputValue('#adhoc-transport'), 'p2p');
        assert.equal(relay.clients.size, 0);
        await settings.selectOption('#adhoc-transport', 'ws');
        await settings.click('#reload-for-adhoc');
        await settings.waitForURL(origin + '/?adhoc=ws');
        assert.equal(await settings.inputValue('#adhoc-transport'), 'ws');
        await settings.close();
        await Promise.all(['host', 'client'].map(async role => {
            const page = await browser.newPage({serviceWorkers: 'block'});
            page.on('pageerror', error => console.error(role, error));
            page.on('console', msg => { if (msg.type() === 'error') console.error(role, msg.text().slice(0, 250)); });
            if (!local) await page.addInitScript(mock => {
                const NativeSocket = WebSocket;
                window.WebSocket = class extends WebSocket {
                    constructor(url) {
                        if (!url.startsWith('wss://')) throw Error('Unexpected WebSocket fallback');
                        super('ws://' + location.host);
                    }
                };
                if (!mock) {
                    window.RTCPeerConnection = class extends RTCPeerConnection {
                        constructor() { super({iceServers: []}); }
                        setRemoteDescription(description) {
                            if (!/^a=candidate:/m.test(description.sdp)) {
                                console.error('Received ' + description.type + ' without ICE candidates');
                            }
                            return super.setRemoteDescription(description);
                        }
                    };
                    return;
                }
                // Exercise signed signaling and the complete guest HLE even
                // where managed Chromium disables direct UDP.
                window.RTCPeerConnection = class {
                    iceGatheringState = 'complete';
                    createDataChannel() {
                        return this.data = {send: value => this.ws.send(value), bufferedAmount: 0};
                    }
                    async setLocalDescription() {
                        this.localDescription = {sdp: 'm=application mock'};
                    }
                    async setRemoteDescription() {
                        const socket = this.ws = new NativeSocket('ws://' + location.host + '/channel');
                        socket.binaryType = 'arraybuffer';
                        socket.onopen = () => {
                            this.data.readyState = 'open';
                            this.data.onopen?.();
                        };
                        socket.onmessage = event => this.data.onmessage?.(event);
                        socket.onclose = () => this.data.onclose?.();
                    }
                    close() { this.ws?.close(); }
                };
            }, mock);
            const fixture = (process.env.PSP_PAIR || 'basic') + '_' + role;
            const expected = readFileSync(fixtures + fixture + '.expected', 'utf8').trim();
            let output = '';
            page.on('console', msg => {
                if (msg.text().startsWith('PSP:')) output += msg.text().slice(4);
            });
            await page.goto(origin + (local ? '/?adhoc=ws#' : '/#') + fixture + '.prx');
            const deadline = Date.now() + 90000;
            while (output.trim().length < expected.length && !output.includes('Peers: 0') && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            const workers = page.workers().map(worker => new URL(worker.url()).pathname);
            assert.equal(workers.includes('/emulator_worker.js'), split);
            assert.equal(workers.includes('/gpu_worker.js'), split);
            assert.equal(output.trim(), expected);
            console.log(fixture, 'matches the PSP transcript', workers);
        }));
    } finally {
        await browser?.close();
        relay.close();
        server.close();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
