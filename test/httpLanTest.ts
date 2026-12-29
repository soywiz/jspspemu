import {createHash} from 'node:crypto';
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

function dnsResponse(query: Uint8Array, address: number, overTcp = false) {
    const labels: string[] = [];
    for (let offset = 12; query[offset];) {
        const length = query[offset++];
        labels.push(new TextDecoder().decode(query.subarray(offset, offset + length)));
        offset += length;
    }
    const name = labels.join('.');
    const error = name === 'fallback.psp.test' ? 2 : name === 'missing.psp.test' ? 3 : 0;
    const truncated = !overTcp && [
        'truncated.psp.test', 'cancel-tcp.psp.test', 'refused.psp.test', 'guest.psp.test', 'without-inet.psp.test',
    ].includes(name);
    const alias = name === 'alias.psp.test' ? new TextEncoder().encode('\x06target\x03psp\x04test\0') : undefined;
    const reverse = name.endsWith('.in-addr.arpa');
    const data = reverse ? new TextEncoder().encode('\x05guest\x03psp\x04test\0') : new Uint8Array(4);
    if (!reverse) new DataView(data.buffer).setUint32(0, address);
    const additionalLength = overTcp ? 17 * 256 : 0;
    const response = new Uint8Array(query.length + (error || truncated ? 0 :
        12 + data.length + (alias ? 12 + alias.length : 0) + (additionalLength ? 12 + additionalLength : 0)));
    response.set(query);
    const header = new DataView(response.buffer);
    header.setUint16(2, (truncated ? 0x8380 : 0x8180) | error);
    if (!error && !truncated) {
        let answer = query.length;
        header.setUint16(6, alias ? 2 : 1);
        if (alias) {
            header.setUint16(answer, 0xc00c);
            header.setUint16(answer + 2, 5);
            header.setUint16(answer + 4, 1);
            header.setUint16(answer + 10, alias.length);
            response.set(alias, answer + 12);
            answer += 12 + alias.length;
        }
        header.setUint16(answer, 0xc000 | (alias ? query.length + 12 : 12));
        header.setUint16(answer + 2, reverse ? 12 : 1);
        header.setUint16(answer + 4, 1);
        header.setUint16(answer + 10, data.length);
        response.set(data, answer + 12);
        if (additionalLength) {
            const additional = answer + 12 + data.length;
            header.setUint16(10, 1);
            header.setUint16(additional, 0xc00c);
            header.setUint16(additional + 2, 16); // TXT data makes the reply larger than a UDP response.
            header.setUint16(additional + 4, 1);
            header.setUint16(additional + 10, additionalLength);
            response.fill(0x61, additional + 12);
            for (let offset = additional + 12; offset < response.length; offset += 256) response[offset] = 255;
        }
    }
    return {name, response};
}

describe('PSP HTTP on the infrastructure relay', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        const interpreted = backend === 'interpreter';
        it(`uses direct and proxy HTTP routes, a response cache and saved cookies on the ${backend}`, async () => {
            const server = createServer();
            const requests: string[] = [];
            let serverIp = 0;
            const relay = connectToServer(server, {resolveName: (name: string, reverse: boolean) => {
                requests.push(name);
                if (reverse) return null;
                if (['guest.psp.test', 'fallback.psp.test', 'silent.psp.test', 'refused.psp.test'].includes(name)) return formatIPv4(serverIp);
                if (name === 'outside.psp.test') return '192.0.2.7';
                return null;
            }});
            const consoles = [new Emulator(createMemory()), new Emulator(createMemory())];
            const resumes: (() => void)[] = [];
            const globals = ['location', 'WebSocket'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
            try {
                server.listen(0, '127.0.0.1');
                await once(server, 'listening');
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('The local relay has no TCP address');
                const endpoint = `127.0.0.1:${address.port}`;
                const origin = `http://${endpoint}`;
                let ignoreStaticAddress = false;
                class LocalRelaySocket extends RelaySocket {
                    constructor(url: string, protocol: string) {
                        const relayUrl = new URL(url);
                        if (ignoreStaticAddress) {
                            relayUrl.searchParams.delete('ip');
                            relayUrl.searchParams.delete('mask');
                            relayUrl.searchParams.delete('gateway');
                        }
                        super(relayUrl.toString(), protocol, {origin});
                        this.on('error', () => this.close());
                    }
                }
                Object.defineProperty(globalThis, 'location', {configurable: true, value: new URL(origin)});
                Object.defineProperty(globalThis, 'WebSocket', {configurable: true, value: LocalRelaySocket});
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
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    resumes.push(emulator.context.threadManager.pauseForSnapshot());
                }
                const [client, host] = consoles;
                host.context.netManager.lan = new InetLan(new LocalRelaySocket(`ws://${endpoint}/adhoc?lan=02:00:00:00:00:03`, 'adhoc'), () => {});
                await waitFor(() => !!host.context.netManager.lan?.lease);
                serverIp = host.context.netManager.lan!.lease!.ip;
                const clientThread = client.context.threadManager.create('LAN HTTP client', 0, 0x20, 0x4000);
                const hostThread = host.context.threadManager.create('LAN HTTP server', 0, 0x20, 0x4000);
                const clientFixture = syscallFixture(interpreted, client.context, clientThread.state);
                const hostFixture = syscallFixture(interpreted, host.context, hostThread.state);
                const inet = (nid: number, ...args: number[]) => hostFixture.call('sceNetInet', nid, ...args);
                const http = (nid: number, ...args: number[]) => clientFixture.call('sceHttp', nid, ...args);
                const profile = (nid: number, ...args: number[]) => clientFixture.call('sceUtility_netparam_internal', nid, ...args);
                const utility = (nid: number, ...args: number[]) => clientFixture.call('sceUtility', nid, ...args);
                const apctl = (nid: number, ...args: number[]) => clientFixture.call('sceNetApctl', nid, ...args);
                const hostApctl = (nid: number, ...args: number[]) => hostFixture.call('sceNetApctl', nid, ...args);
                const settle = async (thread: Thread) => {
                    await waitFor(() => !thread.waitingPromise);
                    return thread.state.V0 >>> 0;
                };
                const base = 0x08830000, buffer = base + 1024;
                hostFixture.memory.getPointerStream(base, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(serverIp);
                assert.equal(inet(0x17943399), 0);
                assert.equal(clientFixture.call('sceNetInet', 0x17943399), 0);
                client.config.wlanAccessPoints = [{ssid: 'PSP LAN', bssid: Uint8Array.of(2, 0, 0, 0, 0, 3),
                    channel: 6, strength: 90, security: 0, localNetwork: true}];
                assert.equal(profile(0x6B1BC62C, 4), 0);
                assert.equal(utility(0x5EEE6548, 4), 0);
                const param = base + 512;
                const profileAddress = (id: number, field: number, library = 'sceUtility', nid = 0x434D4B3A) => {
                    const {memory} = clientFixture;
                    memory.memset(param, 0xA5, 17);
                    assert.equal(clientFixture.call(library, nid, id, field, param), 0);
                    assert.equal(memory.lbu(param + 15), 0);
                    assert.equal(memory.lbu(param + 16), 0xA5);
                    return memory.getPointerStream(param, 16)!.readStringz();
                };
                for (const [field, value] of [
                    [0, 'Proxy profile'], [1, 'PSP LAN'], [11, 'psp'], [12, 'caf\xe9:guest'], [14, 'guest.psp.test'],
                ] as const) {
                    clientFixture.memory.getPointerStream(param, 128)!.writeStringz(value);
                    assert.equal(profile(0xFC4516F3, field, param), 0);
                }
                clientFixture.memory.sw(param, 1);
                assert.equal(profile(0x5D63AA06, 13, param), 0);
                assert.equal(profile(0x5D63AA06, 23, param), 0);
                clientFixture.memory.sw(param, 8080);
                assert.equal(profile(0xFC4516F3, 15, param), 0);
                clientFixture.memory.sw(param, 65536);
                assert.equal(profile(0xFC4516F3, 15, param), Errors.ERROR_NETPARAM_BAD_PARAM);
                clientFixture.memory.getPointerStream(param, 128)!.writeStringz('http://guest.psp.test/');
                assert.equal(profile(0xFC4516F3, 14, param), Errors.ERROR_NETPARAM_BAD_PARAM);
                assert.equal(profile(0x4CB183A4, 0, 4), 0);
                clientFixture.memory.sw(param, 0);
                assert.equal(profile(0xFC4516F3, 13, param), 0);
                assert.equal(utility(0x434D4B3A, 4, 13, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 1);
                assert.equal(utility(0x434D4B3A, 4, 14, param), 0);
                assert.equal(clientFixture.memory.getPointerStream(param, 128)!.readStringz(), 'guest.psp.test');
                assert.equal(utility(0x434D4B3A, 4, 15, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 8080);

                client.config.wlanProfiles[7] = 'PSP LAN';
                delete client.config.wlanProfiles[0];
                assert.equal(profileAddress(4, 5), '');
                assert.equal(apctl(0xE2F91F9B, 0x1600, 0x30), 0);
                apctl(0xCFB957C6, 4);
                assert.equal(await settle(clientThread), 0);
                const clock = client.context.threadManager.clock;
                clock.advanceMicroseconds(2_600_000);
                while (clock.runDue()) { }
                await waitFor(() => !!client.context.netManager.lan?.lease);
                assert.equal(profileAddress(4, 5), '');
                clock.advanceMicroseconds(4_100_000);
                while (clock.runDue()) { }
                assert.equal(apctl(0x5DEAC81B, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 4);
                assert.equal(apctl(0x2BEFDF23, 0, param), 0);
                assert.equal(clientFixture.memory.getPointerStream(param, 64)!.readStringz(), 'Proxy profile');
                assert.equal(apctl(0x2BEFDF23, 13, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 1);
                assert.equal(apctl(0x2BEFDF23, 17, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 1);
                assert.equal(apctl(0x2BEFDF23, 14, param), 0);
                assert.equal(clientFixture.memory.getPointerStream(param, 128)!.readStringz(), 'guest.psp.test');
                clientFixture.memory.sw(param, 0xa5a5a5a5);
                assert.equal(apctl(0x2BEFDF23, 15, param), 0);
                assert.equal(clientFixture.memory.lhu(param), 8080);
                assert.equal(clientFixture.memory.lhu(param + 2), 0xa5a5);
                const lease = client.context.netManager.lan!.lease!;
                const clientInet = (nid: number, ...args: number[]) => clientFixture.call('sceNetInet', nid, ...args);
                const udpClient = clientInet(0x8B7B220F, 2, 2, 0), udpHost = inet(0x8B7B220F, 2, 2, 0);
                assert.ok(udpClient > 0 && udpHost > 0);
                const udpAddress = base + 0x100;
                hostFixture.memory.getPointerStream(udpAddress, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(9876).writeUInt32BE(serverIp);
                clientFixture.memory.getPointerStream(udpAddress, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(9876).writeUInt32BE(lease.ip);
                assert.equal(inet(0x1A33F9AE, udpHost, udpAddress, 16), 0);
                assert.equal(clientInet(0x1A33F9AE, udpClient, udpAddress, 16), 0);
                clientFixture.memory.getPointerStream(udpAddress + 4, 4)!.writeUInt32BE(serverIp);
                hostFixture.memory.getPointerStream(udpAddress + 4, 4)!.writeUInt32BE(lease.ip);
                const drop = (rate: number) => clientFixture.call('sceNetIfhandle', 0xFD8585E1, rate, 0);
                const sendUdp = (value: number, fromClient: boolean) => {
                    const fixture = fromClient ? clientFixture : hostFixture;
                    fixture.memory.sw(buffer, value);
                    return fixture.call('sceNetInet', 0x05038FC7, fromClient ? udpClient : udpHost, buffer, 4, 0, udpAddress, 16);
                };
                assert.equal(drop(100), 0);
                assert.equal(sendUdp(0xbad1, true), 4);
                let incoming = false;
                client.context.netManager.lan!['socket'].addEventListener('message', () => incoming = true, {once: true});
                assert.equal(sendUdp(0xbad2, false), 4);
                await waitFor(() => incoming);
                assert.equal(clientInet(0xCDA85C99, udpClient, buffer, 4, 0x80), 0xffffffff);
                assert.equal(clientInet(0xFBABE411), 11);
                assert.equal(drop(0), 0);
                assert.equal(sendUdp(0x600d, true), 4);
                await waitFor(() => inet(0xCDA85C99, udpHost, buffer, 4, 0x80) === 4);
                assert.equal(hostFixture.memory.lwu(buffer), 0x600d);
                assert.equal(sendUdp(0x600e, false), 4);
                await waitFor(() => clientInet(0xCDA85C99, udpClient, buffer, 4, 0x80) === 4);
                assert.equal(clientFixture.memory.lwu(buffer), 0x600e);
                assert.equal(clientInet(0x8D7284EA, udpClient), 0);
                assert.equal(inet(0x8D7284EA, udpHost), 0);
                for (const [field, info, address] of [
                    [5, 8, lease.ip], [6, 9, lease.mask], [7, 10, lease.gateway], [9, 11, lease.gateway], [10, 12, 0],
                ]) {
                    const text = formatIPv4(address);
                    assert.equal(profileAddress(4, field), text);
                    assert.equal(profileAddress(7, field), '');
                    assert.equal(apctl(0x2BEFDF23, info, param), 0);
                    assert.equal(clientFixture.memory.getPointerStream(param, 16)!.readStringz(), text);
                }
                assert.equal(profileAddress(4, 5, 'sceUtility_netparam_internal', 0x67C2105B), formatIPv4(lease.ip));
                assert.equal(utility(0x434D4B3A, 4, 5, 0), Errors.ERROR_INVALID_POINTER);
                assert.equal(utility(0x434D4B3A, 25, 5, param), Errors.ERROR_NETPARAM_BAD_NETCONF);
                profile(0x6D77B975, 4);
                assert.equal(await settle(clientThread), 0);
                assert.equal(profileAddress(0, 5), formatIPv4(lease.ip));
                assert.equal(profile(0x4CB183A4, 7, 0), 0);
                assert.equal(profileAddress(0, 5), '');
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, base, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                const accept = async (socketId = listener) => {
                    inet(0xDB094E1B, socketId, 0, 0);
                    const socket = await settle(hostThread);
                    assert.ok(socket > 0 && socket <= 255);
                    return socket;
                };
                const receive = async (socket: number) => {
                    inet(0xCDA85C99, socket, buffer, 1024, 0);
                    const bytes = await settle(hostThread);
                    assert.ok(bytes > 0 && bytes <= 1024);
                    return hostFixture.memory.getPointerStream(buffer, bytes)!.readString(bytes);
                };
                const respond = (socket: number, response: string) => {
                    hostFixture.memory.getPointerStream(buffer, response.length)!.writeString(response);
                    assert.equal(inet(0x7AA671BC, socket, buffer, response.length, 0), response.length);
                };
                assert.equal(http(0xF1657B22), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xA6800C34, 4096), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xCDB0DC58), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                assert.equal(http(0xF1657B22), Errors.ERROR_HTTP_NO_MEMORY);
                assert.equal(http(0xD1C8945E), 0);
                assert.equal(http(0xAB1ABE07, 0x30000), 0);
                assert.equal(http(0x76D1363B), Errors.ERROR_HTTP_SYSTEM_COOKIE_NOT_LOADED);
                const cookieStorage = client.context.httpCookieStorage!;
                client.context.setHttpCookieStorage(() => Promise.reject(new Error('Simulated cookie storage error')));
                try {
                    http(0xF1657B22);
                    assert.equal(await settle(clientThread), Errors.ERROR_ERRNO_IO_ERROR);
                } finally {
                    client.context.setHttpCookieStorage(() => cookieStorage);
                }
                http(0xF1657B22);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xF1657B22), Errors.ERROR_HTTP_ALREADY_INIT);
                let template = http(0x9B1F1F36, 0, 1, 0);
                assert.equal(http(0x0DAFA58F, template), 0);
                const makeRequest = (hostname: string, path = '/hello', existing?: number, method = 0) => {
                    clientFixture.memory.getPointerStream(base, 256)!.writeStringz(`http://${hostname}:8080${path}`);
                    const connection = existing ?? http(0xCDF8ECB9, template, base, 1);
                    const request = http(0xB509B09E, connection, method, base, 0, 0, 0);
                    assert.ok(request >= 0x02000001 && request < 0x03000000);
                    return {connection, request};
                };

                assert.equal(http(0x78B54C09), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xA6800C34, 0), Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(http(0xA6800C34, 4096), 0);
                assert.equal(http(0xA6800C34, 4096), Errors.ERROR_HTTP_ALREADY_INIT);
                assert.equal(http(0x59E6D16F, template), 0);
                const cachePath = '/cache-test';
                const cacheRequest = (language: string, method = 0) => {
                    const ids = makeRequest('guest.psp.test', cachePath, undefined, method);
                    clientFixture.memory.getPointerStream(param, 32)!.writeStringz('Accept-Language');
                    clientFixture.memory.getPointerStream(param + 32, 32)!.writeStringz(language);
                    assert.equal(http(0x3EABA285, ids.request, param, param + 32, 0), 0);
                    return ids;
                };
                const readCachedBody = async (id: number, body: string) => {
                    for (let offset = 0; offset < body.length; offset += 2) {
                        const length = Math.min(2, body.length - offset);
                        http(0xEDEEB999, id, buffer, length);
                        assert.equal(await settle(clientThread), length);
                        assert.equal(clientFixture.memory.getPointerStream(buffer, length)!.readString(length), body.slice(offset, offset + length));
                    }
                    assert.equal(http(0xEDEEB999, id, buffer, 1), 0);
                };
                const destroyCacheRequest = ({request, connection}: {request: number; connection: number}) => {
                    assert.equal(http(0xA5512E01, request), 0);
                    assert.equal(http(0x5152773B, connection), 0);
                };
                const requestFromServer = async (ids: ReturnType<typeof cacheRequest>, body: string,
                                                 control = 'max-age=2', method = 'GET') => {
                    http(0xBB70706F, ids.request, 0, 0);
                    const socket = await accept();
                    const wire = await receive(socket);
                    assert.ok(wire.startsWith(`${method} ${cachePath} HTTP/1.1\r\n`), wire);
                    respond(socket, 'HTTP/1.1 200 OK\r\nConnection: close\r\nVary: Accept-Language\r\n' +
                        `Content-Length: ${body.length}\r\nCache-Control: ${control}\r\n\r\n${body}`);
                    assert.equal(await settle(clientThread), 0);
                    await readCachedBody(ids.request, body);
                    destroyCacheRequest(ids);
                    assert.equal(inet(0x8D7284EA, socket), 0);
                };
                const requestFromCache = async (language: string, body: string, method = 0) => {
                    const ids = cacheRequest(language, method);
                    const resolved = requests.length;
                    http(0xBB70706F, ids.request, 0, 0);
                    assert.equal(await settle(clientThread), 0);
                    assert.equal(requests.length, resolved);
                    assert.equal(http(0x0282A3BD, ids.request, param), 0);
                    assert.equal(clientFixture.memory.lwu(param), body.length);
                    assert.equal(http(0xDB266CCF, ids.request, param, param + 4), 0);
                    const raw = clientFixture.memory.getPointerStream(clientFixture.memory.lwu(param), clientFixture.memory.lwu(param + 4))!.readStringz();
                    assert.ok(/\r\nage: \d+\r\n/.test(raw), raw);
                    if (method === 2) assert.equal(http(0xEDEEB999, ids.request, buffer, 1), Errors.ERROR_HTTP_READ_BY_HEAD_METHOD);
                    else await readCachedBody(ids.request, body);
                    destroyCacheRequest(ids);
                };
                await requestFromServer(cacheRequest('en'), 'hello');
                await requestFromCache('en', 'hello');
                await requestFromCache('en', 'hello', 2);

                const setHeaderLimit = (id: number, limit: number) => http(0xC98CBBA7, id, limit);
                const limitedHeaders = 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\n';
                assert.equal(setHeaderLimit(-1, limitedHeaders.length), Errors.ERROR_HTTP_INVALID_ID);
                assert.equal(setHeaderLimit(template, limitedHeaders.length - 1), 0);
                assert.equal(setHeaderLimit(template, 0), Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(setHeaderLimit(template, 0xFFFFFFFF), Errors.ERROR_HTTP_INVALID_PARAMETER);
                const oversized = makeRequest('guest.psp.test', '/oversized-header');
                http(0xBB70706F, oversized.request, 0, 0);
                const oversizedPeer = await accept();
                assert.ok((await receive(oversizedPeer)).startsWith('GET /oversized-header HTTP/1.1\r\n'));
                respond(oversizedPeer, limitedHeaders.slice(0, -2));
                await waitAsync(0);
                assert.ok(clientThread.waitingPromise);
                respond(oversizedPeer, limitedHeaders.slice(-2) + 'abc');
                assert.equal(await settle(clientThread), Errors.ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER);
                assert.equal(http(0xDB266CCF, oversized.request, param, param + 4), Errors.ERROR_HTTP_BEFORE_SEND);
                assert.equal(http(0xA5512E01, oversized.request), 0);
                assert.equal(inet(0x8D7284EA, oversizedPeer), 0);

                assert.equal(setHeaderLimit(oversized.connection, limitedHeaders.length), 0);
                const exact = makeRequest('guest.psp.test', '/exact-header', oversized.connection);
                http(0xBB70706F, exact.request, 0, 0);
                const exactPeer = await accept();
                assert.ok((await receive(exactPeer)).startsWith('GET /exact-header HTTP/1.1\r\n'));
                respond(exactPeer, limitedHeaders + 'abc');
                assert.equal(await settle(clientThread), 0);
                assert.equal(setHeaderLimit(exact.request, limitedHeaders.length + 1), Errors.ERROR_HTTP_AFTER_SEND);
                await readCachedBody(exact.request, 'abc');
                destroyCacheRequest(exact);
                assert.equal(inet(0x8D7284EA, exactPeer), 0);

                const limitedCacheHit = cacheRequest('en');
                assert.equal(setHeaderLimit(limitedCacheHit.request, 24), 0);
                const resolvedBeforeCacheHit = requests.length;
                http(0xBB70706F, limitedCacheHit.request, 0, 0);
                assert.equal(await settle(clientThread), Errors.ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER);
                assert.equal(requests.length, resolvedBeforeCacheHit);
                assert.equal(setHeaderLimit(limitedCacheHit.request, 0x10000), 0);
                http(0xBB70706F, limitedCacheHit.request, 0, 0);
                assert.equal(await settle(clientThread), 0);
                assert.equal(requests.length, resolvedBeforeCacheHit);
                await readCachedBody(limitedCacheHit.request, 'hello');
                destroyCacheRequest(limitedCacheHit);
                assert.equal(setHeaderLimit(template, 0x10000), 0);

                await requestFromServer(cacheRequest('es'), 'hola');
                await requestFromCache('es', 'hola');
                await requestFromCache('en', 'hello');
                await requestFromServer(cacheRequest('en', 1), '', 'no-store', 'POST');
                await requestFromServer(cacheRequest('en'), 'fresh');
                clock.advanceMicroseconds(3_000_000);
                await requestFromServer(cacheRequest('en'), 'updated', 'no-store');
                await requestFromServer(cacheRequest('en'), 'new');
                const bypass = cacheRequest('en');
                assert.equal(http(0xCCBD167A, bypass.request), Errors.ERROR_HTTP_INVALID_ID);
                assert.equal(http(0xCCBD167A, bypass.connection), 0);
                await requestFromServer(bypass, 'uncached');
                await requestFromCache('en', 'new');
                assert.equal(http(0x78B54C09), 0);
                assert.equal(http(0x78B54C09), Errors.ERROR_HTTP_NOT_INIT);
                await requestFromServer(cacheRequest('en'), 'after end');
                assert.equal(http(0xA6800C34, 400), 0);
                await requestFromServer(cacheRequest('en'), 'one');
                await requestFromCache('en', 'one');
                await requestFromServer(cacheRequest('es'), 'two');
                await requestFromCache('es', 'two');
                await requestFromServer(cacheRequest('en'), 'evicted');
                assert.equal(http(0x78B54C09), 0);
                requests.length = 0;

                const {connection, request} = makeRequest('guest.psp.test');
                http(0xBB70706F, request, 0, 0);
                const peer = await accept();
                const header = await receive(peer);
                assert.ok(header.startsWith('GET /hello HTTP/1.1\r\n'), header);
                assert.ok(header.includes('\r\nHost: guest.psp.test:8080\r\n'), header);
                const reply = 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nSet-Cookie: session=psp; Path=/\r\n' +
                    'Set-Cookie: scoped=path; Path=/reused\r\nSet-Cookie: secure=hidden; Secure\r\n' +
                    'Set-Cookie: unrelated=hidden; Domain=outside.psp.test\r\n' +
                    'Set-Cookie: expired=hidden; Max-Age=0\r\nSet-Cookie: short=lived; Max-Age=1\r\n' +
                    'Set-Cookie: durable=psp; Max-Age=120; Path=/persisted\r\n\r\nPSP';
                respond(peer, reply);
                assert.equal(await settle(clientThread), 0);
                http(0xEDEEB999, request, buffer, 20);
                assert.equal(await settle(clientThread), 3);
                assert.equal(clientFixture.memory.getPointerStream(buffer, 3)!.readString(3), 'PSP');
                assert.equal(http(0xA5512E01, request), 0);

                const {request: reused} = makeRequest('guest.psp.test', '/reused', connection);
                http(0xBB70706F, reused, 0, 0);
                const reusedHeader = await receive(peer);
                assert.ok(reusedHeader.startsWith('GET /reused HTTP/1.1\r\n'));
                assert.ok(reusedHeader.includes('\r\nCookie: scoped=path; session=psp; short=lived\r\n'), reusedHeader);
                const close = 'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n';
                respond(peer, close);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xA5512E01, reused), 0);
                assert.equal(http(0x0B12ABFB, connection), 0);
                const {request: disabled} = makeRequest('guest.psp.test', '/disabled', connection);
                assert.equal(http(0x0DAFA58F, disabled), Errors.ERROR_HTTP_INVALID_ID);
                http(0xBB70706F, disabled, 0, 0);
                const disabledPeer = await accept();
                const disabledHeader = await receive(disabledPeer);
                assert.ok(disabledHeader.startsWith('GET /disabled HTTP/1.1\r\n'));
                assert.ok(!/\r\ncookie:/i.test(disabledHeader), disabledHeader);
                const disabledResponse = 'HTTP/1.1 204 No Content\r\nSet-Cookie: ignored=disabled\r\nConnection: close\r\n\r\n';
                respond(disabledPeer, disabledResponse);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xA5512E01, disabled), 0);
                assert.equal(inet(0x8D7284EA, disabledPeer), 0);

                client.context.threadManager.clock.advanceMicroseconds(2_000_000);
                const {request: enabled} = makeRequest('guest.psp.test', '/enabled', connection);
                assert.equal(http(0x0DAFA58F, connection), 0);
                http(0xBB70706F, enabled, 0, 0);
                const enabledPeer = await accept();
                const enabledHeader = await receive(enabledPeer);
                assert.ok(enabledHeader.startsWith('GET /enabled HTTP/1.1\r\n'));
                assert.ok(enabledHeader.includes('\r\nCookie: session=psp\r\n'), enabledHeader);
                respond(enabledPeer, close);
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
                const proxyPeer = await accept();
                const target = await receive(proxyPeer);
                assert.ok(target.startsWith('GET http://via-proxy.psp.test:8080/proxy HTTP/1.1\r\n'), target);
                assert.ok(!/\r\ncookie:/i.test(target), target);
                respond(proxyPeer, close);
                assert.equal(await settle(clientThread), 0);
                assert.equal(requests.join(','), 'guest.psp.test,guest.psp.test,guest.psp.test,outside.psp.test,guest.psp.test');
                assert.equal(inet(0x8D7284EA, proxyPeer), 0);

                const {connection: automatic, request: autoRequest} = makeRequest('via-auto.psp.test', '/auto');
                assert.equal(http(0xF0F46C62, automatic, 1, 0, 0, 0), 0);
                assert.equal(http(0xD70D4847, automatic, param, param + 4, param + 16, 128, param + 8), 0);
                assert.equal(clientFixture.memory.lwu(param), 1);
                assert.equal(clientFixture.memory.lwu(param + 4), 0);
                assert.equal(clientFixture.memory.lhu(param + 8), 8080);
                assert.equal(clientFixture.memory.getPointerStream(param + 16, 128)!.readStringz(), 'guest.psp.test');
                http(0xBB70706F, autoRequest, 0, 0);
                const automaticPeer = await accept();
                assert.ok((await receive(automaticPeer)).startsWith('GET http://via-auto.psp.test:8080/auto HTTP/1.1\r\n'));
                const keepOpen = 'HTTP/1.1 204 No Content\r\n\r\n';
                respond(automaticPeer, keepOpen);
                assert.equal(await settle(clientThread), 0);
                const {request: reusedAuto} = makeRequest('via-auto.psp.test', '/auto-reused', automatic);
                http(0xBB70706F, reusedAuto, 0, 0);
                assert.ok((await receive(automaticPeer)).startsWith('GET http://via-auto.psp.test:8080/auto-reused HTTP/1.1\r\n'));
                respond(automaticPeer, keepOpen);
                assert.equal(await settle(clientThread), 0);
                assert.equal(requests.join(','), 'guest.psp.test,guest.psp.test,guest.psp.test,outside.psp.test,guest.psp.test,guest.psp.test');
                assert.equal(http(0xF0F46C62, automatic, 0, 0, 0, 0), 0);
                inet(0xCDA85C99, automaticPeer, buffer, 1024, 0);
                assert.equal(await settle(hostThread), 0);
                assert.equal(inet(0x8D7284EA, automaticPeer), 0);
                const {request: withoutAuto} = makeRequest('via-auto.psp.test', '/without-auto', automatic);
                http(0xBB70706F, withoutAuto, 0, 0);
                assert.equal(await settle(clientThread), Errors.ERROR_NET_RESOLVER_INVALID_HOST);
                assert.equal(http(0x2255551E, withoutAuto, param), 0);
                assert.equal(clientFixture.memory.lwu(param), Errors.ERROR_NET_RESOLVER_INVALID_HOST);
                assert.equal(requests[requests.length - 1], 'via-auto.psp.test');

                assert.equal(http(0xF0F46C62, automatic, 1, 0, 0, 0), 0);
                assert.equal(http(0xA6800C34, 4096), 0);
                const proxyAuthHeader = (header: string) => /\r\nproxy-authorization: ([^\r\n]*)\r\n/i.exec(header)?.[1];
                const challenge = (scheme: string) => 'HTTP/1.1 407 Proxy Authentication Required\r\n' +
                    `Proxy-Authenticate: ${scheme}\r\nSet-Cookie: proxy=discard; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`;
                const basic = 'Basic realm="PSP LAN"';
                const digest = 'Digest realm="Proxy, PSP", nonce="relay-nonce"';
                const verifyDigest = (header: string, method: string, target: string, body?: string) => {
                    const auth = proxyAuthHeader(header) ?? '';
                    assert.ok(auth.startsWith('Digest '), auth);
                    assert.ok(auth.includes(`uri="${target}"`), auth);
                    const md5 = (text: string) => createHash('md5').update(text, 'latin1').digest('hex');
                    const ha1 = md5('psp:Proxy, PSP:caf\xe9:guest');
                    const ha2 = md5(`${method}:${target}` + (body === undefined ? '' : ':' + md5(body)));
                    const cnonce = /cnonce="([a-f0-9]{32})"/.exec(auth)?.[1];
                    if (body === undefined) assert.equal(cnonce, undefined);
                    else {
                        assert.ok(cnonce, auth);
                        assert.ok(auth.includes('qop=auth-int, nc=00000001'), auth);
                    }
                    const digestInput = body === undefined ? `${ha1}:relay-nonce:${ha2}` :
                        `${ha1}:relay-nonce:00000001:${cnonce}:auth-int:${ha2}`;
                    assert.ok(auth.includes(`response="${md5(digestInput)}"`), auth);
                };
                const readProxyRequest = async (socket: number, body: string) => {
                    let message = await receive(socket);
                    let headerEnd = message.indexOf('\r\n\r\n');
                    while (headerEnd < 0 || message.length < headerEnd + 4 + body.length) {
                        message += await receive(socket);
                        headerEnd = message.indexOf('\r\n\r\n');
                    }
                    assert.equal(message.slice(headerEnd + 4), body);
                    return message.slice(0, headerEnd + 4);
                };
                const startProxyRequest = async (id: number, explicit?: string, body = '') => {
                    if (explicit) {
                        clientFixture.memory.getPointerStream(param, 32)!.writeStringz('Proxy-Authorization');
                        clientFixture.memory.getPointerStream(param + 32, 32)!.writeStringz(explicit);
                        assert.equal(http(0x3EABA285, id, param, param + 32, 0), 0);
                    }
                    if (body) clientFixture.memory.getPointerStream(buffer, body.length)!.writeString(body);
                    http(0xBB70706F, id, body ? buffer : 0, body.length);
                    const socket = await accept();
                    const header = await readProxyRequest(socket, body);
                    assert.equal(proxyAuthHeader(header), explicit);
                    assert.ok(!header.includes('proxy=discard'));
                    return socket;
                };
                const checkStatus = async (id: number, status: number) => {
                    assert.equal(await settle(clientThread), 0);
                    assert.equal(http(0x4CC7D78F, id, param), 0);
                    assert.equal(clientFixture.memory.lwu(param), status);
                };
                const cacheReply = (body: string) => 'HTTP/1.1 200 OK\r\nCache-Control: max-age=60\r\n' +
                    `Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`;

                const publicResponse = makeRequest('via-auto.psp.test', '/proxy-cache', automatic).request;
                const publicPeer = await startProxyRequest(publicResponse);
                respond(publicPeer, cacheReply('public'));
                await checkStatus(publicResponse, 200);
                await readCachedBody(publicResponse, 'public');
                assert.equal(inet(0x8D7284EA, publicPeer), 0);

                const expectNoRetry = async (path: string, response: string, status: number, explicit?: string) => {
                    const id = makeRequest('via-auto.psp.test', path, automatic).request;
                    const socket = await startProxyRequest(id, explicit);
                    respond(socket, response);
                    await checkStatus(id, status);
                    assert.equal(inet(0x8D7284EA, socket), 0);
                };
                await expectNoRetry('/proxy-default', challenge(basic), 407);
                assert.equal(http(0xCDB0DC58), 0);
                await expectNoRetry('/proxy-digest-unsupported', challenge('Digest realm="text, Basic realm=ignored", nonce="test", algorithm=SHA-256'), 407);
                await expectNoRetry('/proxy-explicit', challenge(basic), 407, 'Basic guest');
                await expectNoRetry('/origin-auth', 'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: ' + basic +
                    '\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', 401);
                clientFixture.memory.getPointerStream(param, 64)!.writeStringz('guest.psp.test');
                assert.equal(http(0xF0F46C62, automatic, 1, 1, param, 8080), 0);
                await expectNoRetry('/same-endpoint-manual', challenge(basic), 407);
                assert.equal(http(0xF0F46C62, automatic, 1, 0, 0, 0), 0);

                const challengeRequest = async (path: string, body = '') => {
                    const id = makeRequest('via-auto.psp.test', path, automatic, body ? 1 : 0).request;
                    const first = await startProxyRequest(id, undefined, body);
                    const lookups = requests.length;
                    respond(first, challenge('Digest realm="other, proxy", nonce="test", algorithm=SHA-256, bAsIc realm="PSP LAN"'));
                    const second = await accept();
                    const retry = await readProxyRequest(second, body);
                    assert.ok(retry.startsWith(`${body ? 'POST' : 'GET'} http://via-auto.psp.test:8080${path} HTTP/1.1\r\n`));
                    assert.equal(proxyAuthHeader(retry), `Basic ${btoa('psp:caf\xe9:guest')}`);
                    assert.ok(!/\r\nauthorization:/i.test(retry));
                    assert.equal(requests.length, lookups);
                    assert.equal(inet(0x8D7284EA, first), 0);
                    return {id, socket: second};
                };
                const authenticated = await challengeRequest('/proxy-cache');
                respond(authenticated.socket, cacheReply('private'));
                await checkStatus(authenticated.id, 200);
                await readCachedBody(authenticated.id, 'private');
                assert.equal(inet(0x8D7284EA, authenticated.socket), 0);
                const rejected = await challengeRequest('/proxy-rejected');
                respond(rejected.socket, challenge(basic));
                await checkStatus(rejected.id, 407);
                assert.equal(inet(0x8D7284EA, rejected.socket), 0);

                const digestBody = 'a\x00b\xff';
                const digestUpload = makeRequest('via-auto.psp.test', '/proxy-digest', automatic, 1).request;
                const digestFirst = await startProxyRequest(digestUpload, undefined, digestBody);
                const digestLookups = requests.length;
                respond(digestFirst, challenge(digest + ', qop="auth-int"'));
                const digestRetry = await accept();
                verifyDigest(await readProxyRequest(digestRetry, digestBody), 'POST', 'http://via-auto.psp.test:8080/proxy-digest', digestBody);
                assert.equal(requests.length, digestLookups);
                respond(digestRetry, close);
                await checkStatus(digestUpload, 204);
                assert.equal(inet(0x8D7284EA, digestFirst), 0);
                assert.equal(inet(0x8D7284EA, digestRetry), 0);

                http(0xE4D21302, 0, 0, 0, 0);
                assert.equal(await settle(clientThread), 0);
                clientFixture.memory.getPointerStream(base, 256)!.writeStringz('https://tunneled.psp.test:9443/');
                const tunnelConnection = http(0xCDF8ECB9, template, base, 1);
                assert.equal(http(0xF0F46C62, tunnelConnection, 1, 0, 0, 0), 0);
                clientFixture.memory.getPointerStream(base, 32)!.writeStringz('/protected');
                const tunnel = http(0x47347B50, tunnelConnection, 0, base, 0, 0, 0);
                assert.ok(tunnel >= 0x02000001 && tunnel < 0x03000000);
                const lookupsBeforeTunnel = requests.length;
                http(0xBB70706F, tunnel, 0, 0);
                assert.ok(clientThread.waitingPromise);
                const firstTunnel = await accept();
                const connect = await readProxyRequest(firstTunnel, '');
                assert.equal(connect, 'CONNECT tunneled.psp.test:9443 HTTP/1.1\r\nHost: tunneled.psp.test:9443\r\n\r\n');
                respond(firstTunnel, challenge(digest));
                const retryTunnel = await accept();
                const tunnelRetry = await readProxyRequest(retryTunnel, '');
                assert.ok(tunnelRetry.startsWith('CONNECT tunneled.psp.test:9443 HTTP/1.1\r\nHost: tunneled.psp.test:9443\r\n'));
                verifyDigest(tunnelRetry, 'CONNECT', 'tunneled.psp.test:9443');
                assert.equal(requests.slice(lookupsBeforeTunnel).join(','), 'guest.psp.test');
                respond(retryTunnel, challenge(basic));
                assert.equal(await settle(clientThread), Errors.ERROR_HTTP_SSL);
                assert.equal(http(0xAB1540D5, tunnel, param, param + 4), 0);
                assert.equal(clientFixture.memory.lwu(param), Errors.ERROR_HTTPS_PROXY_ERROR);
                assert.equal(clientFixture.memory.lwu(param + 4), 0);
                assert.equal(inet(0x8D7284EA, firstTunnel), 0);
                assert.equal(inet(0x8D7284EA, retryTunnel), 0);
                assert.equal(http(0xF9D8EB63), 0);

                assert.equal(http(0x0809C831, automatic), 0);
                const upload = await challengeRequest('/proxy-upload', 'same guest upload');
                respond(upload.socket, 'HTTP/1.1 303 See Other\r\nLocation: http://redirected.psp.test:8080/receipt\r\n' +
                    'Content-Length: 0\r\nConnection: close\r\n\r\n');
                const redirected = await accept();
                const receipt = await readProxyRequest(redirected, '');
                assert.ok(receipt.startsWith('GET http://redirected.psp.test:8080/receipt HTTP/1.1\r\n'));
                assert.equal(proxyAuthHeader(receipt), undefined);
                respond(redirected, close);
                await checkStatus(upload.id, 204);
                assert.equal(inet(0x8D7284EA, upload.socket), 0);
                assert.equal(inet(0x8D7284EA, redirected), 0);

                assert.equal(http(0x951D310E), 0);
                await expectNoRetry('/proxy-disabled', challenge(basic), 407);
                const cachedPublic = makeRequest('via-auto.psp.test', '/proxy-cache', automatic).request;
                http(0xBB70706F, cachedPublic, 0, 0);
                await checkStatus(cachedPublic, 200);
                await readCachedBody(cachedPublic, 'public');
                assert.equal(http(0x78B54C09), 0);

                assert.equal(profile(0x61D0686E, 4), 0);
                assert.equal(utility(0x5EEE6548, 4), Errors.ERROR_NETPARAM_BAD_NETCONF);

                http(0x76D1363B);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xD1C8945E), 0);
                assert.equal(http(0xAB1ABE07, 0x30000), 0);
                http(0xF1657B22);
                assert.equal(await settle(clientThread), 0);
                template = http(0x9B1F1F36, 0, 1, 0);
                assert.equal(http(0x0DAFA58F, template), 0);
                const {request: persisted} = makeRequest('guest.psp.test', '/persisted');
                http(0xBB70706F, persisted, 0, 0);
                const persistedPeer = await accept();
                const persistedHeader = await receive(persistedPeer);
                assert.ok(persistedHeader.startsWith('GET /persisted HTTP/1.1\r\n'));
                assert.ok(persistedHeader.includes('\r\nCookie: durable=psp\r\n'), persistedHeader);
                respond(persistedPeer, close);
                assert.equal(await settle(clientThread), 0);
                assert.equal(inet(0x8D7284EA, persistedPeer), 0);

                assert.equal(apctl(0x24FE91A1), 0);
                clock.advanceMicroseconds(1_100_000);
                while (clock.runDue()) { }
                assert.equal(apctl(0x5DEAC81B, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 0);
                apctl(0xCFB957C6, 7);
                assert.equal(await settle(clientThread), 0);
                clock.advanceMicroseconds(2_500_000);
                while (clock.runDue()) { }
                await waitFor(() => !!client.context.netManager.lan?.lease);
                clock.advanceMicroseconds(1_200_000);
                while (clock.runDue()) { }
                assert.equal(apctl(0x5DEAC81B, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 4);
                const {connection: direct, request: fallback} = makeRequest('guest.psp.test', '/direct-profile');
                assert.equal(http(0xF0F46C62, direct, 1, 0, 0, 0), 0);
                http(0xBB70706F, fallback, 0, 0);
                const directPeer = await accept();
                assert.ok((await receive(directPeer)).startsWith('GET /direct-profile HTTP/1.1\r\n'));
                respond(directPeer, close);
                assert.equal(await settle(clientThread), 0);
                assert.equal(inet(0x8D7284EA, directPeer), 0);
                const dynamicAddress = client.context.netManager.lan!.lease!.ip;
                assert.equal(apctl(0x24FE91A1), 0);
                clock.advanceMicroseconds(1_100_000);
                while (clock.runDue()) { }
                assert.equal(profileAddress(7, 5), '');

                assert.equal(profile(0x4CB183A4, 7, 0), 0);
                clientFixture.memory.sw(param, 1);
                assert.equal(profile(0x5D63AA06, 4, param), 0);
                assert.equal(apctl(0xCFB957C6, 0), Errors.ERROR_NET_APCTL_INVALID_ARGUMENT);
                for (const [field, address] of [[5, '192.168.77.42'], [6, '255.255.255.0'], [7, '192.168.77.1']] as const) {
                    clientFixture.memory.getPointerStream(param, 16)!.writeStringz(address);
                    assert.equal(profile(0x5D63AA06, field, param), 0);
                }
                clientFixture.memory.sw(param, 1);
                assert.equal(profile(0x5D63AA06, 8, param), 0);
                const gateway = client.context.config.wlanProfile(0)!.ipv4!.gateway!;
                for (const [field, address] of [[9, formatIPv4(serverIp)], [10, formatIPv4(gateway)]] as const) {
                    clientFixture.memory.getPointerStream(param, 16)!.writeStringz(address);
                    assert.equal(profile(0x5D63AA06, field, param), 0);
                }
                assert.equal(profile(0x4CB183A4, 0, 7), 0);
                assert.equal(profileAddress(7, 5), '192.168.77.42');
                assert.equal(profileAddress(7, 9), formatIPv4(serverIp));
                apctl(0xCFB957C6, 7);
                assert.equal(await settle(clientThread), 0);
                clock.advanceMicroseconds(2_500_000);
                while (clock.runDue()) { }
                await waitFor(() => !!client.context.netManager.lan?.lease);
                assert.equal(apctl(0x5DEAC81B, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 4);
                const staticAddress = client.context.netManager.lan!.lease!.ip;
                assert.equal(formatIPv4(staticAddress), '192.168.77.42');
                assert.ok(staticAddress !== dynamicAddress);
                assert.equal(apctl(0x2BEFDF23, 8, param), 0);
                assert.equal(clientFixture.memory.getPointerStream(param, 16)!.readStringz(), '192.168.77.42');
                assert.equal(apctl(0x2BEFDF23, 11, param), 0);
                assert.equal(clientFixture.memory.getPointerStream(param, 16)!.readStringz(), formatIPv4(serverIp));

                const hostLan = host.context.netManager.lan!;
                const manualRequests: string[] = [];
                const udpTransactions = new Map<string, number>();
                const dnsSubscription = hostLan.onPacket.add(packet => {
                    if (packet.protocol !== 'udp' || packet.port !== 53) return;
                    const {name, response} = dnsResponse(packet.data, serverIp);
                    manualRequests.push(name);
                    udpTransactions.set(name, new DataView(packet.data.buffer, packet.data.byteOffset, packet.data.byteLength).getUint16(0));
                    assert.equal(packet.from, staticAddress);
                    if (name === 'silent.psp.test' || name === 'stopped.psp.test') return;
                    assert.ok(hostLan.send('udp', packet.from, 53, packet.sourcePort, response));
                });
                const dnsListener = inet(0x8B7B220F, 2, 1, 0);
                hostFixture.memory.getPointerStream(base + 512, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(53).writeUInt32BE(serverIp);
                assert.equal(inet(0x1A33F9AE, dnsListener, base + 512, 16), 0);
                assert.equal(inet(0xD10A1A7A, dnsListener, 4), 0);
                const readTcpDns = async (peer: number, size: number) => {
                    const data = new Uint8Array(size);
                    for (let offset = 0; offset < size;) {
                        inet(0xCDA85C99, peer, buffer, size - offset, 0);
                        const count = await settle(hostThread);
                        assert.ok(count > 0 && count <= size - offset);
                        data.set(hostFixture.memory.getPointerStream(buffer, count)!.readBytes(count), offset);
                        offset += count;
                    }
                    return data;
                };
                const readTcpDnsQuery = async (expectedName: string) => {
                    const peer = await accept(dnsListener);
                    const length = new DataView((await readTcpDns(peer, 2)).buffer).getUint16(0);
                    const query = await readTcpDns(peer, length);
                    const {name, response} = dnsResponse(query, serverIp, true);
                    assert.equal(name, expectedName);
                    assert.equal(new DataView(query.buffer).getUint16(0), udpTransactions.get(name));
                    return {peer, response};
                };
                const serveTcpDns = async (expectedName: string) => {
                    const {peer, response} = await readTcpDnsQuery(expectedName);
                    const frame = new Uint8Array(response.length + 2);
                    new DataView(frame.buffer).setUint16(0, response.length);
                    frame.set(response, 2);
                    for (const fragment of [frame.subarray(0, 1), frame.subarray(1, 9), frame.subarray(9)]) {
                        hostFixture.memory.getPointerStream(buffer, fragment.length)!.writeBytes(fragment);
                        assert.equal(inet(0x7AA671BC, peer, buffer, fragment.length, 0), fragment.length);
                    }
                    assert.equal(inet(0x8D7284EA, peer), 0);
                };
                const resolver = (nid: number, ...args: number[]) => clientFixture.call('sceNetResolver', nid, ...args);
                const result = param + 128;
                assert.equal(resolver(0xF3370E61), 0);
                assert.equal(resolver(0x244172AF, param, result + 128, 128), 0);
                const resolverId = clientFixture.memory.lwu(param);
                const lookUp = async (name: string) => {
                    clientFixture.memory.getPointerStream(param, 128)!.writeStringz(name);
                    resolver(0x224C5F44, resolverId, param, result, 1, 0);
                    assert.equal(await settle(clientThread), 0);
                    return clientFixture.memory.getPointerStream(result, 4)!.readUInt32BE();
                };
                const priorGatewayRequests = requests.length;
                assert.equal(await lookUp('manual.psp.test'), serverIp);
                assert.equal(await lookUp('alias.psp.test'), serverIp);
                const truncated = lookUp('truncated.psp.test');
                await serveTcpDns('truncated.psp.test');
                assert.equal(await truncated, serverIp);
                clientFixture.memory.getPointerStream(param, 128)!.writeStringz('cancel-tcp.psp.test');
                assert.equal(resolver(0x14C17EF9, resolverId, param, result, 1, 0), 0);
                const canceledTcp = await readTcpDnsQuery('cancel-tcp.psp.test');
                assert.equal(resolver(0x808F6063, resolverId), 0);
                inet(0xCDA85C99, canceledTcp.peer, buffer, 1, 0);
                assert.equal(await settle(hostThread), 0xffffffff);
                assert.equal(inet(0x8D7284EA, canceledTcp.peer), 0);
                assert.equal(requests.length, priorGatewayRequests);
                const reverse = '42.77.168.192.in-addr.arpa';
                // The input to AtoN is a network-order address rather than a hostname.
                clientFixture.memory.getPointerStream(param, 4)!.writeUInt32BE(staticAddress);
                resolver(0x629E2FB7, resolverId, param, result, 128, 1, 0);
                assert.equal(await settle(clientThread), 0);
                assert.equal(clientFixture.memory.getPointerStream(result, 128)!.readStringz(), 'guest.psp.test');
                assert.equal(await lookUp('fallback.psp.test'), serverIp);
                clientFixture.memory.getPointerStream(param, 128)!.writeStringz('silent.psp.test');
                resolver(0x224C5F44, resolverId, param, result, 1, 0);
                await waitFor(() => manualRequests.includes('silent.psp.test'));
                clock.advanceMicroseconds(1_010_000);
                while (clock.runDue()) { }
                assert.equal(await settle(clientThread), 0);
                assert.equal(clientFixture.memory.getPointerStream(result, 4)!.readUInt32BE(), serverIp);
                clientFixture.memory.getPointerStream(param, 128)!.writeStringz('missing.psp.test');
                resolver(0x224C5F44, resolverId, param, result, 1, 0);
                assert.equal(await settle(clientThread), Errors.ERROR_NET_RESOLVER_INVALID_HOST);
                clientFixture.memory.getPointerStream(param, 128)!.writeStringz('stopped.psp.test');
                assert.equal(resolver(0x14C17EF9, resolverId, param, result, 1, 0), 0);
                await waitFor(() => manualRequests.includes('stopped.psp.test'));
                assert.equal(resolver(0x808F6063, resolverId), 0);
                clock.advanceMicroseconds(1_010_000);
                while (clock.runDue()) { }
                const {request: staticRequest} = makeRequest('guest.psp.test', '/static-address');
                http(0xBB70706F, staticRequest, 0, 0);
                await serveTcpDns('guest.psp.test');
                const staticPeer = await accept();
                hostFixture.memory.sw(base + 512, 16);
                assert.equal(inet(0xE247B6D6, staticPeer, base + 528, base + 512), 0);
                assert.equal(hostFixture.memory.getPointerStream(base + 532, 4)!.readUInt32BE(), staticAddress);
                assert.ok((await receive(staticPeer)).startsWith('GET /static-address HTTP/1.1\r\n'));
                respond(staticPeer, close);
                assert.equal(await settle(clientThread), 0);
                assert.equal(http(0xD1C8945E), 0);
                assert.equal(clientFixture.call('sceNetInet', 0xA9ED66B9), 0);
                const noInet = lookUp('without-inet.psp.test');
                await serveTcpDns('without-inet.psp.test');
                assert.equal(await noInet, serverIp);
                assert.equal(inet(0x8D7284EA, dnsListener), 0);
                assert.equal(await lookUp('refused.psp.test'), serverIp);
                assert.equal(manualRequests.join(','), [
                    'manual.psp.test', 'alias.psp.test', 'truncated.psp.test', 'cancel-tcp.psp.test', reverse,
                    'fallback.psp.test', 'silent.psp.test', 'missing.psp.test', 'stopped.psp.test', 'guest.psp.test',
                    'without-inet.psp.test', 'refused.psp.test',
                ].join(','));
                assert.equal(requests.slice(priorGatewayRequests).join(','), 'fallback.psp.test,silent.psp.test,refused.psp.test');
                dnsSubscription.cancel();
                assert.equal(resolver(0x6138194A), 0);
                assert.equal(inet(0x8D7284EA, staticPeer), 0);
                assert.equal(inet(0x8D7284EA, listener), 0);

                // A competing PSP can request the slot again as soon as the owner disconnects.
                host.config.wlanAccessPoints = client.config.wlanAccessPoints;
                host.config.wlanProfiles[7] = client.config.wlanProfile(7)!;
                assert.equal(hostApctl(0xE2F91F9B, 0x1600, 0x30), 0);
                const hostClock = host.context.threadManager.clock;
                const requestStaticAddress = async () => {
                    hostApctl(0xCFB957C6, 7);
                    assert.equal(await settle(hostThread), 0);
                    hostClock.advanceMicroseconds(2_600_000);
                    while (hostClock.runDue()) { }
                };
                await requestStaticAddress();
                assert.ok(host.context.netManager.lan);
                await waitFor(() => !host.context.netManager.lan);
                assert.equal(hostApctl(0x5DEAC81B, buffer), 0);
                assert.equal(hostFixture.memory.lwu(buffer), 0);
                assert.equal(client.context.netManager.lan!.lease!.ip, staticAddress);
                // Reset the radio through Syscon while the real relay lease is active.
                assert.equal(clientFixture.call('sceSyscon_driver', 0x8CBC7987, 4, 1), 0);
                assert.equal(apctl(0x5DEAC81B, param), 0);
                assert.equal(clientFixture.memory.lwu(param), 0);
                assert.equal(client.context.netManager.lan, undefined);
                assert.equal(apctl(0xB3EDD0EC), 0);
                await waitFor(() => relay.clients.size === 0);

                ignoreStaticAddress = true;
                await requestStaticAddress();
                await waitFor(() => !host.context.netManager.lan);
                assert.equal(hostApctl(0x5DEAC81B, buffer), 0);
                assert.equal(hostFixture.memory.lwu(buffer), 0);
                await waitFor(() => relay.clients.size === 0);
                ignoreStaticAddress = false;
                await requestStaticAddress();
                await waitFor(() => !!host.context.netManager.lan?.lease);
                assert.equal(host.context.netManager.lan!.lease!.ip, staticAddress);
                assert.equal(hostApctl(0xB3EDD0EC), 0);
            } finally {
                for (const emulator of consoles) emulator.stop();
                for (const resume of resumes) resume();
                for (const [key, descriptor] of globals) {
                    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                    else Reflect.deleteProperty(globalThis, key);
                }
                relay.close();
                server.close();
            }
        });
    }
});
