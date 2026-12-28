import {once} from 'node:events';
import {createServer} from 'node:http';
import {create as createMemory} from '../src/core/memory';
import {Emulator} from '../src/emu/emulator';
import {waitAsync} from '../src/global/async';
import {formatIPv4, InetLan} from '../src/hle/manager/inet_lan';
import type {Thread} from '../src/hle/manager/thread';
import {assert, describe, it} from './@microtest';
import {syscallFixture} from './hle/syscallFixture';

const {WebSocket: RelaySocket} = require('ws');
const {connectToServer} = require('../utils/adhoc_server');
const hostname = 'static-resource.np.community.playstation.net';

describe('PSP NP Matching2 directory discovery', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`discovers, lists and cancels per-title directories over guest TCP on ${backend}`, async () => {
            const server = createServer();
            const names: string[] = [];
            let serverIp = 0;
            const relay = connectToServer(server, {resolveName: (name: string, reverse: boolean) => {
                names.push(name);
                return !reverse && name === hostname && serverIp ? formatIPv4(serverIp) : null;
            }});
            const consoles = [new Emulator(createMemory()), new Emulator(createMemory())];
            const [client, host] = consoles;
            const resume: (() => void)[] = [];
            try {
                server.listen(0, '127.0.0.1');
                await once(server, 'listening');
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('The local relay has no TCP address');
                const endpoint = `127.0.0.1:${address.port}`;
                const waitFor = async (check: () => boolean) => {
                    for (let tick = 0; tick < 200; tick++) {
                        if (check()) return;
                        await waitAsync(2);
                        for (const emulator of consoles) {
                            const clock = emulator.context.threadManager.clock;
                            clock.advanceMicroseconds(500);
                            while (clock.runDue()) { }
                        }
                    }
                    assert.ok(check(), 'The NP directory exchange timed out');
                };
                for (const emulator of consoles) {
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    resume.push(emulator.context.threadManager.pauseForSnapshot());
                }
                for (const emulator of consoles) {
                    const socket = new RelaySocket(`ws://${endpoint}/adhoc?lan=02:00:00:00:00:03`, 'adhoc', {origin: `http://${endpoint}`});
                    emulator.context.netManager.lan = new InetLan(socket, () => {});
                    await waitFor(() => !!emulator.context.netManager.lan?.lease);
                }
                serverIp = host.context.netManager.lan!.lease!.ip;
                const makeGuest = (emu: Emulator, name: string) => {
                    const thread = emu.context.threadManager.create(name, 0, 0x20, 0x2000);
                    return {thread, ...syscallFixture(backend === 'interpreter', emu.context, thread.state)};
                };
                const startGuest = makeGuest(client, 'Matching2 start');
                const control = makeGuest(client, 'Matching2 control');
                const directory = makeGuest(host, 'Matching2 directory server');
                const network = (nid: number, ...args: number[]) => directory.call('sceNetInet', nid, ...args);
                const matching = (nid: number, ...args: number[]) => control.call('sceNpMatching2', nid, ...args);
                const settle = async (thread: Thread) => {
                    await waitFor(() => !thread.waitingPromise);
                    return thread.state.V0 >>> 0;
                };
                const base = 0x08830000, buffer = base + 1024, title = base, phrase = title + 16, output = phrase + 128;
                assert.equal(control.call('sceNetInet', 0x17943399), 0);
                assert.equal(network(0x17943399), 0);
                directory.memory.getPointerStream(base, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(80).writeUInt32BE(serverIp);
                const listener = network(0x8B7B220F, 2, 1, 0);
                assert.equal(network(0x1A33F9AE, listener, base, 16), 0);
                assert.equal(network(0xD10A1A7A, listener, 4), 0);
                const accept = async (requestedTitle: string) => {
                    network(0xDB094E1B, listener, 0, 0);
                    const peer = await settle(directory.thread);
                    assert.ok(peer > 0 && peer <= 255);
                    let request = '';
                    while (!request.includes('\r\n\r\n')) {
                        network(0xCDA85C99, peer, buffer, 1024, 0);
                        const bytes = await settle(directory.thread);
                        assert.ok(bytes > 0 && bytes <= 1024);
                        request += directory.memory.getPointerStream(buffer, bytes)!.readString(bytes);
                    }
                    assert.ok(request.startsWith(`GET /np/resource/psp-title/${requestedTitle}/matching/${requestedTitle}-matching.xml HTTP/1.1\r\n`));
                    assert.ok(request.toLowerCase().includes(`\r\nhost: ${hostname}\r\n`));
                    assert.ok(request.includes('PS3Community-agent/1.0.0 libhttp/1.0.0'));
                    return peer;
                };
                const respond = (peer: number, status: number, body: string) => {
                    const data = `HTTP/1.1 ${status} status\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`;
                    directory.memory.getPointerStream(buffer, data.length)!.writeString(data);
                    assert.equal(network(0x7AA671BC, peer, buffer, data.length, 0), data.length);
                    assert.equal(network(0x8D7284EA, peer), 0);
                };
                const create = (name: string) => {
                    control.memory.getPointerStream(title, 12)!.writeStringz(name);
                    assert.equal(matching(0x5030CC53, title, phrase, output, 0), 0);
                    return control.memory.lhu(output);
                };
                const xml = (name: string) => `<?xml version="1.0"?><directory titleid="${name}">`
                    + '<!-- <agent-fqdn id="999" port="80" status="1">example.test</agent-fqdn> -->'
                    + '<agent-fqdn status="1" port="10075" id="41">one.psp.test</agent-fqdn>'
                    + "<agent-fqdn id='7' port='10076' status='1'>two.psp.test</agent-fqdn></directory>";
                const start = (id: number) => startGuest.call('sceNpMatching2', 0x190FF903, id);
                const stop = (id: number) => matching(0x2B3892FC, id);
                const list = (id: number, count: number) => matching(0xF47342FC, id, output, count);
                assert.equal(start(1), 0x80550C03);
                assert.equal(matching(0x2E61F6E1, 0x2000, 0x20, 0, 0x2000), 0);
                const first = create('NPWR00001'), second = create('NPWR00002');
                assert.equal(start(7), 0x80550C06);
                assert.equal(stop(first), 0x80550C08);
                assert.equal(list(first, 3), 0x80550C08);
                start(first);
                const peer = await accept('NPWR00001_00');
                assert.equal(matching(0x190FF903, first), 0x80550C07);
                assert.equal(control.call('sceHttp', 0xD1C8945E), 0);
                respond(peer, 200, xml('NPWR00001_00'));
                assert.equal(await settle(startGuest.thread), 0);
                control.memory.sw(output + 4, 0xA5A5A5A5);
                assert.equal(list(first, -1), 0x80550C0A);
                assert.equal(matching(0xF47342FC, first, output + 1, 1), 0x80550C0A);
                assert.equal(list(first, 1), 1);
                assert.equal(control.memory.lhu(output), 41);
                assert.equal(list(first, 3), 2);
                assert.equal(control.memory.lhu(output + 2), 7);
                assert.equal(control.memory.lwu(output + 4), 0xA5A5A5A5);

                start(second);
                respond(await accept('NPWR00002_00'), 404, xml('NPWR00002_00'));
                assert.equal(await settle(startGuest.thread), 0x805508A6);
                assert.equal(list(second, 3), 0x80550C08);
                start(second);
                respond(await accept('NPWR00002_00'), 200, xml('NPWR00099_00'));
                assert.equal(await settle(startGuest.thread), 0x805508A6);
                start(second);
                const canceled = await accept('NPWR00002_00');
                assert.equal(stop(second), 0);
                assert.equal(await settle(startGuest.thread), 0x80550C2F);
                network(0x8D7284EA, canceled);
                start(second);
                respond(await accept('NPWR00002_00'), 200, xml('NPWR00002_00').replace('id="41"', 'id="62"'));
                assert.equal(await settle(startGuest.thread), 0);
                assert.equal(list(second, 1), 1);
                assert.equal(control.memory.lhu(output), 62);
                assert.equal(list(first, 1), 1);
                assert.equal(control.memory.lhu(output), 41);
                assert.equal(stop(first), 0);
                assert.equal(list(first, 3), 0x80550C08);
                start(first);
                const pending = await accept('NPWR00001_00');
                assert.equal(matching(0x8BF37D8C), 0);
                assert.equal(await settle(startGuest.thread), 0x80550C2F);
                network(0x8D7284EA, pending);
                assert.equal(names.join(','), Array(6).fill(hostname).join(','));
            } finally {
                for (const release of resume) release();
                for (const emulator of consoles) emulator.stop();
                for (const socket of relay.clients) socket.terminate();
                relay.close();
                await new Promise<void>(resolve => server.close(() => resolve()));
            }
        });
    }
});
