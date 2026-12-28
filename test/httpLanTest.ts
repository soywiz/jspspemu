import {once} from 'node:events';
import {createServer} from 'node:http';
import {create as createMemory} from '../src/core/memory';
import {Emulator} from '../src/emu/emulator';
import {waitAsync} from '../src/global/async';
import {formatIPv4, InetLan} from '../src/hle/manager/inet_lan';
import type {Thread} from '../src/hle/manager/thread';
import {SceKernelErrors as Errors} from '../src/hle/SceKernelErrors';
import {assert, describe, it} from './@microtest';
import {syscallFixture} from './hle/syscallFixture';

const {WebSocket: RelaySocket} = require('ws');
const {connectToServer} = require('../utils/adhoc_server');

describe('PSP HTTP on the infrastructure relay', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`resolves and downloads from a second console on the ${backend}`, async () => {
            const server = createServer();
            const requests: string[] = [];
            let serverIp = 0;
            const relay = connectToServer(server, {resolveName: (name: string, reverse: boolean) => {
                requests.push(name);
                if (reverse) return null;
                if (name === 'guest.psp.test') return formatIPv4(serverIp);
                if (name === 'outside.psp.test') return '192.0.2.7';
                return null;
            }});
            const consoles = [new Emulator(createMemory()), new Emulator(createMemory())];
            const resumes: (() => void)[] = [];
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
                    assert.ok(check(), 'The virtual LAN exchange timed out');
                };
                for (const emulator of consoles) {
                    emulator.interpreted = interpreted;
                    emulator.start();
                    resumes.push(emulator.context.threadManager.pauseForSnapshot());
                    const socket = new RelaySocket(`ws://${endpoint}/adhoc?lan=02:00:00:00:00:03`, 'adhoc', {origin: `http://${endpoint}`});
                    socket.on('error', () => socket.close());
                    emulator.context.netManager.lan = new InetLan(socket, () => {});
                }
                const [client, host] = consoles;
                await waitFor(() => consoles.every(emulator => !!emulator.context.netManager.lan?.lease));
                serverIp = host.context.netManager.lan!.lease!.ip;
                const clientThread = client.context.threadManager.create('LAN HTTP client', 0, 0x20, 0x4000);
                const hostThread = host.context.threadManager.create('LAN HTTP server', 0, 0x20, 0x4000);
                const clientFixture = syscallFixture(interpreted, client.context, clientThread.state);
                const hostFixture = syscallFixture(interpreted, host.context, hostThread.state);
                const inet = (nid: number, ...args: number[]) => hostFixture.call('sceNetInet', nid, ...args);
                const http = (nid: number, ...args: number[]) => clientFixture.call('sceHttp', nid, ...args);
                const settle = async (thread: Thread) => {
                    await waitFor(() => !thread.waitingPromise);
                    return thread.state.V0 >>> 0;
                };
                const base = 0x08830000, buffer = base + 1024;
                hostFixture.memory.getPointerStream(base, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(serverIp);
                assert.equal(inet(0x17943399), 0);
                assert.equal(clientFixture.call('sceNetInet', 0x17943399), 0);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, base, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                const template = http(0x9B1F1F36, 0, 1, 0);
                assert.equal(http(0x0DAFA58F, template), 0);
                const makeRequest = (hostname: string, path = '/hello', existing?: number) => {
                    clientFixture.memory.getPointerStream(base, 256)!.writeStringz(`http://${hostname}:8080${path}`);
                    const connection = existing ?? http(0xCDF8ECB9, template, base, 1);
                    const request = http(0xB509B09E, connection, 0, base, 0, 0, 0);
                    assert.ok(request >= 0x02000001 && request < 0x03000000);
                    return {connection, request};
                };

                const {connection, request} = makeRequest('guest.psp.test');
                http(0xBB70706F, request, 0, 0);
                inet(0xDB094E1B, listener, 0, 0);
                const peer = await settle(hostThread);
                assert.ok(peer > 0 && peer <= 255);
                inet(0xCDA85C99, peer, buffer, 1024, 0);
                const bytes = await settle(hostThread);
                const header = hostFixture.memory.getPointerStream(buffer, bytes)!.readString(bytes);
                assert.ok(header.startsWith('GET /hello HTTP/1.1\r\n'), header);
                assert.ok(header.includes('\r\nHost: guest.psp.test:8080\r\n'), header);
                const reply = 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nSet-Cookie: session=psp; Path=/\r\n' +
                    'Set-Cookie: scoped=path; Path=/reused\r\nSet-Cookie: secure=hidden; Secure\r\n' +
                    'Set-Cookie: unrelated=hidden; Domain=outside.psp.test\r\n' +
                    'Set-Cookie: expired=hidden; Max-Age=0\r\nSet-Cookie: short=lived; Max-Age=1\r\n\r\nPSP';
                hostFixture.memory.getPointerStream(buffer, reply.length)!.writeString(reply);
                assert.equal(inet(0x7AA671BC, peer, buffer, reply.length, 0), reply.length);
                assert.equal(await settle(clientThread), 0);
                http(0xEDEEB999, request, buffer, 20);
                assert.equal(await settle(clientThread), 3);
                assert.equal(clientFixture.memory.getPointerStream(buffer, 3)!.readString(3), 'PSP');
                assert.equal(http(0xA5512E01, request), 0);

                const {request: reused} = makeRequest('guest.psp.test', '/reused', connection);
                http(0xBB70706F, reused, 0, 0);
                inet(0xCDA85C99, peer, buffer, 1024, 0);
                const reusedBytes = await settle(hostThread);
                const reusedHeader = hostFixture.memory.getPointerStream(buffer, reusedBytes)!.readString(reusedBytes);
                assert.ok(reusedHeader.startsWith('GET /reused HTTP/1.1\r\n'));
                assert.ok(reusedHeader.includes('\r\nCookie: scoped=path; session=psp; short=lived\r\n'), reusedHeader);
                const close = 'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n';
                hostFixture.memory.getPointerStream(buffer, close.length)!.writeString(close);
                assert.equal(inet(0x7AA671BC, peer, buffer, close.length, 0), close.length);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xA5512E01, reused), 0);
                assert.equal(http(0x0B12ABFB, connection), 0);
                const {request: disabled} = makeRequest('guest.psp.test', '/disabled', connection);
                assert.equal(http(0x0DAFA58F, disabled), Errors.ERROR_HTTP_INVALID_ID);
                http(0xBB70706F, disabled, 0, 0);
                inet(0xDB094E1B, listener, 0, 0);
                const disabledPeer = await settle(hostThread);
                inet(0xCDA85C99, disabledPeer, buffer, 1024, 0);
                const disabledBytes = await settle(hostThread);
                const disabledHeader = hostFixture.memory.getPointerStream(buffer, disabledBytes)!.readString(disabledBytes);
                assert.ok(disabledHeader.startsWith('GET /disabled HTTP/1.1\r\n'));
                assert.ok(!/\r\ncookie:/i.test(disabledHeader), disabledHeader);
                const disabledResponse = 'HTTP/1.1 204 No Content\r\nSet-Cookie: ignored=disabled\r\nConnection: close\r\n\r\n';
                hostFixture.memory.getPointerStream(buffer, disabledResponse.length)!.writeString(disabledResponse);
                assert.equal(inet(0x7AA671BC, disabledPeer, buffer, disabledResponse.length, 0), disabledResponse.length);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xA5512E01, disabled), 0);
                assert.equal(inet(0x8D7284EA, disabledPeer), 0);

                client.context.threadManager.clock.advanceMicroseconds(2_000_000);
                const {request: enabled} = makeRequest('guest.psp.test', '/enabled', connection);
                assert.equal(http(0x0DAFA58F, connection), 0);
                http(0xBB70706F, enabled, 0, 0);
                inet(0xDB094E1B, listener, 0, 0);
                const enabledPeer = await settle(hostThread);
                inet(0xCDA85C99, enabledPeer, buffer, 1024, 0);
                const enabledBytes = await settle(hostThread);
                const enabledHeader = hostFixture.memory.getPointerStream(buffer, enabledBytes)!.readString(enabledBytes);
                assert.ok(enabledHeader.startsWith('GET /enabled HTTP/1.1\r\n'));
                assert.ok(enabledHeader.includes('\r\nCookie: session=psp\r\n'), enabledHeader);
                hostFixture.memory.getPointerStream(buffer, close.length)!.writeString(close);
                assert.equal(inet(0x7AA671BC, enabledPeer, buffer, close.length, 0), close.length);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xA5512E01, enabled), 0);
                assert.equal(inet(0x8D7284EA, enabledPeer), 0);
                assert.equal(http(0x5152773B, connection), 0);
                assert.equal(inet(0x8D7284EA, peer), 0);

                const {request: outside} = makeRequest('outside.psp.test');
                http(0xBB70706F, outside, 0, 0);
                assert.equal(await settle(clientThread), Errors.ERROR_HTTP_NETWORK);
                assert.equal(requests.join(','), 'guest.psp.test,guest.psp.test,guest.psp.test,outside.psp.test');

                clientFixture.memory.getPointerStream(base + 512, 64)!.writeStringz('guest.psp.test');
                assert.equal(http(0xF0F46C62, template, 1, 1, base + 512, 8080), 0);
                const {request: proxied} = makeRequest('via-proxy.psp.test', '/proxy');
                http(0xBB70706F, proxied, 0, 0);
                inet(0xDB094E1B, listener, 0, 0);
                const proxyPeer = await settle(hostThread);
                assert.ok(proxyPeer > 0 && proxyPeer <= 255);
                inet(0xCDA85C99, proxyPeer, buffer, 1024, 0);
                const proxyBytes = await settle(hostThread);
                const target = hostFixture.memory.getPointerStream(buffer, proxyBytes)!.readString(proxyBytes);
                assert.ok(target.startsWith('GET http://via-proxy.psp.test:8080/proxy HTTP/1.1\r\n'), target);
                assert.ok(!/\r\ncookie:/i.test(target), target);
                hostFixture.memory.getPointerStream(buffer, close.length)!.writeString(close);
                assert.equal(inet(0x7AA671BC, proxyPeer, buffer, close.length, 0), close.length);
                assert.equal(await settle(clientThread), 0);
                assert.equal(requests.join(','), 'guest.psp.test,guest.psp.test,guest.psp.test,outside.psp.test,guest.psp.test');
                assert.equal(inet(0x8D7284EA, proxyPeer), 0);
                assert.equal(http(0xD1C8945E), 0);
                assert.equal(inet(0x8D7284EA, listener), 0);
            } finally {
                for (const emulator of consoles) emulator.stop();
                for (const resume of resumes) resume();
                relay.close();
                server.close();
            }
        });
    }
});
