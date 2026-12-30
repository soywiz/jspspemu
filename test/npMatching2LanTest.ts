import {once} from 'node:events';
import {createServer} from 'node:http';
import {MipsAssembler} from '../src/core/cpu/cpu_assembler';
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
                    emulator.context.symbolLookup = {getSymbolAt: () => null};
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
                    + '<agent-fqdn status="alive" port="10075" id="41">one.psp.test</agent-fqdn>'
                    + "<agent-fqdn id='7' port='10076' status='maintenance'>two.psp.test</agent-fqdn></directory>";
                const start = (id: number) => startGuest.call('sceNpMatching2', 0x190FF903, id);
                const stop = (id: number) => matching(0x2B3892FC, id);
                const list = (id: number, count: number) => matching(0xF47342FC, id, output, count);
                assert.equal(start(1), 0x80550C03);
                assert.equal(matching(0x4EE3A8EC, 1, 0, 0, 0), 0x80550C02);
                assert.equal(matching(0x2E61F6E1, 0x2000, 0x20, 0, 0x2000), 0);
                const first = create('NPWR00001'), second = create('NPWR00002');
                assert.equal(start(7), 0x80550C06);
                assert.equal(stop(first), 0x80550C08);
                assert.equal(list(first, 3), 0x80550C08);
                assert.equal(matching(0x4EE3A8EC, first, 0, 0, 0), 0x80550C09);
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

                const serverRequest = base + 0x140, options = serverRequest + 4, assigned = options + 16;
                const handler = base + 0x180, record = base + 0x240, savedGp = base + 0x260;
                const advanceCallbackClock = () => {
                    const clock = client.context.threadManager.clock;
                    clock.advanceMicroseconds(2_000);
                    while (clock.runDue()) { }
                };
                const pumpCallbacks = () => {
                    advanceCallbackClock();
                    client.context.callbackManager.executeLaterPendingWithinThread(startGuest.thread);
                };
                new MipsAssembler().assembleToMemory(control.memory, handler, [
                    `lui $t2, ${record >>> 16}`, `ori $t2, $t2, ${record & 0xFFFF}`,
                    'sw $a0, 0($t2)', 'sw $a1, 4($t2)', 'sw $a2, 8($t2)', 'sw $a3, 12($t2)',
                    'sw $t1, 16($t2)', 'sw $gp, 20($t2)', 'sw $t0, 28($t2)', 'addu $t3, $zero, $zero',
                    'beq $t0, $zero, done', 'nop', 'lw $t3, 0($t0)',
                    'done:', 'jr $ra', 'sw $t3, 24($t2)',
                ]);
                control.memory.sw(options, handler);
                control.memory.sw(options + 4, 0xABC123);
                control.state.GP = savedGp;
                startGuest.state.GP = savedGp + 4;
                const requestInfo = (contextId: number, id: number, requestOptions = options) => {
                    control.memory.sh(serverRequest, id);
                    control.memory.sw(assigned + 4, 0xEEBBAADD);
                    assert.equal(matching(0x4EE3A8EC, contextId, serverRequest, requestOptions, assigned), 0);
                    assert.equal(control.memory.lwu(assigned + 4), 0xEEBBAADD);
                    return control.memory.lwu(assigned);
                };
                const checkCallback = (contextId: number, id: number, error: number, payload: number, event = 1) => {
                    const words = Array.from({length: 7}, (_, index) => control.memory.lwu(record + 4 * index));
                    assert.equal(words.join(','), [contextId, id, event, error, 0xABC123, savedGp, payload].join(','));
                    assert.equal(control.memory.lwu(record + 28) === 0, error !== 0);
                    assert.equal(startGuest.state.GP, savedGp + 4);
                    control.memory.sw(record, 0);
                };
                assert.equal(matching(0x631682CC, first, options), 0);
                const available = requestInfo(first, 41, 0);
                assert.ok(available > 0);
                assert.equal(control.memory.lwu(record), 0);
                control.memory.sw(options + 4, 0x10);
                pumpCallbacks();
                checkCallback(first, available, 0, 0x00010029);
                control.memory.sw(options + 4, 0xABC123);
                const maintenance = requestInfo(first, 7);
                assert.notEqual(maintenance, available);
                pumpCallbacks();
                checkCallback(first, maintenance, 0, 0x00040007);
                const aborted = requestInfo(first, 41);
                assert.equal(matching(0xFADBA9DB, aborted), 0);
                pumpCallbacks();
                checkCallback(first, aborted, 0x80550C18, 0);
                assert.equal(matching(0xFADBA9DB, aborted), 0x80550C17);
                control.memory.sh(serverRequest, 0);
                assert.equal(matching(0x4EE3A8EC, first, serverRequest, options, assigned), 0x80550CBF);
                control.memory.sh(serverRequest, 62);
                assert.equal(matching(0x4EE3A8EC, first, serverRequest, options, assigned), 0x80550C0A);
                assert.equal(control.memory.lwu(assigned), aborted);

                const requestWorlds = (contextId: number, requestOptions = options) =>
                    matching(0xA53E7C69, contextId, serverRequest, requestOptions, assigned);
                const freeRequestSpace = () => {
                    assert.equal(matching(0x22F38DAF, buffer), 0);
                    return control.memory.lwu(buffer + 8);
                };
                const idleSpace = freeRequestSpace();
                assert.equal(requestWorlds(second), 0x80550C09);
                assert.equal(requestWorlds(first), 0x80550C0A);
                control.memory.sh(serverRequest, 41);
                assert.equal(requestWorlds(first, options + 1), 0x80550CCA);
                assert.equal(control.memory.lwu(assigned), aborted);
                assert.equal(requestWorlds(first, 0), 0);
                const worlds = control.memory.lwu(assigned);
                assert.ok(worlds > aborted);
                assert.equal(freeRequestSpace(), idleSpace - 4);
                assert.equal(control.memory.lwu(record), 0);
                pumpCallbacks();
                checkCallback(first, worlds, 0x80550C0E, 0, 2);
                assert.equal(freeRequestSpace(), idleSpace);
                assert.equal(requestWorlds(first), 0);
                const canceledWorlds = control.memory.lwu(assigned);
                assert.equal(matching(0xFADBA9DB, canceledWorlds), 0);
                pumpCallbacks();
                checkCallback(first, canceledWorlds, 0x80550C18, 0, 2);
                assert.equal(freeRequestSpace(), idleSpace);

                const room = base + 0x800, roomOptions = room + 0x80, roomCallbacks = roomOptions + 0x20;
                const searchRoom = (id: number, request = room, requestOptions = 0, output = assigned) =>
                    matching(0x81C13E6D, id, request, requestOptions, output);
                const createRoom = () => matching(0xAAD0946A, first, room, options, roomOptions, roomCallbacks, assigned);
                const joinRoom = () => matching(0x7BBFC427, first, room, options, roomOptions, roomCallbacks, assigned);
                const leaveRoom = () => matching(0xC870535A, first, room, options, assigned);
                assert.equal(searchRoom(second), 0x80550C09);
                assert.equal(searchRoom(first, room + 1), 0x80550CCA);
                assert.equal(searchRoom(first, room, options + 1), 0x80550CCA);
                assert.equal(searchRoom(first, room, 0, assigned + 1), 0x80550CCA);
                assert.equal(joinRoom(), 0x80550CC2);
                assert.equal(leaveRoom(), 0x80550CC2);
                assert.equal(control.memory.lwu(assigned), canceledWorlds);
                control.memory.sw(room, 1);
                control.memory.sw(room + 4, 2);
                for (const [request, event] of [[() => searchRoom(first), 0x0106], [createRoom, 0x0101], [joinRoom, 0x0102],
                    [leaveRoom, 0x0103]] as const) {
                    assert.equal(request(), 0);
                    const id = control.memory.lwu(assigned);
                    assert.ok(id > canceledWorlds);
                    assert.equal(control.memory.lwu(assigned + 4), 0xEEBBAADD);
                    assert.equal(freeRequestSpace(), idleSpace - 4);
                    assert.equal(control.memory.lwu(record), 0);
                    pumpCallbacks();
                    checkCallback(first, id, 0x80550C0E, 0, event);
                    assert.equal(freeRequestSpace(), idleSpace);
                }
                assert.equal(searchRoom(first), 0);
                const abortedSearch = control.memory.lwu(assigned);
                assert.equal(matching(0xFADBA9DB, abortedSearch), 0);
                pumpCallbacks();
                checkCallback(first, abortedSearch, 0x80550C18, 0, 0x0106);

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
                assert.equal(searchRoom(first), 0);
                const discarded = control.memory.lwu(assigned);
                assert.equal(stop(first), 0);
                assert.equal(matching(0xFADBA9DB, discarded), 0x80550C17);
                pumpCallbacks();
                assert.equal(control.memory.lwu(record), 0);
                const remaining = requestInfo(second, 62);
                pumpCallbacks();
                checkCallback(second, remaining, 0, 0x0001003E);
                assert.equal(list(first, 3), 0x80550C08);
                start(first);
                const pending = await accept('NPWR00001_00');
                assert.equal(matching(0x8BF37D8C), 0);
                assert.equal(await settle(startGuest.thread), 0x80550C2F);
                network(0x8D7284EA, pending);

                assert.equal(matching(0x2E61F6E1, 0x2000, 0x20, 0, 0x2000), 0);
                const restored = create('NPWR00003');
                start(restored);
                respond(await accept('NPWR00003_00'), 200, xml('NPWR00003_00'));
                assert.equal(await settle(startGuest.thread), 0);
                assert.equal(names.join(','), Array(7).fill(hostname).join(','));
                client.context.netManager.leaveInfrastructure();
                const checkSnapshotReplay = async (id: number, error: number, payload: number, event: number) => {
                    advanceCallbackClock();
                    assert.ok(client.context.callbackManager.hasDeferredCallbacks);
                    await client.saveState();
                    pumpCallbacks();
                    checkCallback(restored, id, error, payload, event);
                    await client.loadState();
                    pumpCallbacks();
                    checkCallback(restored, id, error, payload, event);
                };
                await checkSnapshotReplay(requestInfo(restored, 7), 0, 0x00040007, 1);
                assert.equal(requestWorlds(restored), 0);
                await checkSnapshotReplay(control.memory.lwu(assigned), 0x80550C0E, 0, 2);
                assert.equal(searchRoom(restored, room, options), 0);
                await checkSnapshotReplay(control.memory.lwu(assigned), 0x80550C0E, 0, 0x0106);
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
