import {createPrivateKey} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Duplex} from 'node:stream';
import {createServer, type TLSSocket} from 'node:tls';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {waitAsync} from '../../src/global/async';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {MemoryVfs} from '../../src/hle/vfs/vfs_memory';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

const fixtures = 'test/hle/fixtures/https/';

describe('PSP HTTPS over virtual TCP', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`authenticates direct and tunneled HTTPS and reports failures on ${backend}`, async () => {
            const key = readFileSync(fixtures + 'server.key');
            const ca = readFileSync(fixtures + 'ca.pem');
            const clientCertificate = readFileSync(fixtures + 'client.pem');
            const clientDer = Buffer.from(clientCertificate.toString('ascii').replace(/-----[^-]+-----|\s/g, ''), 'base64');
            const clientKey = readFileSync(fixtures + 'client.key');
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {clock} = context.threadManager;
            const resume = context.threadManager.pauseForSnapshot();
            try {
                clock.leaveIdle();
                const client = context.threadManager.create('HTTPS client', 0, 0x20, 0x4000);
                const server = context.threadManager.create('TLS guest TCP server', 0, 0x21, 0x4000);
                const {call, memory} = syscallFixture(backend === 'interpreter', context, client.state);
                const serverCall = syscallFixture(false, context, server.state).call;
                const http = (nid: number, ...args: number[]) => call('sceHttp', nid, ...args);
                const inet = (nid: number, ...args: number[]) => serverCall('sceNetInet', nid, ...args);
                const tick = async () => {
                    await waitAsync(0);
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) {}
                };
                const waitFor = async (condition: () => boolean, pump = async () => {}) => {
                    for (let attempt = 0; !condition() && attempt < 400; attempt++) {
                        await tick();
                        await pump();
                    }
                    assert.ok(condition(), `Guest waits did not settle: ${client.waitingName}, ${server.waitingName}`);
                };
                const result = () => client.state.V0 >>> 0;
                const settle = async () => {
                    await waitFor(() => !client.waitingPromise);
                    return result();
                };
                const address = 0x08830000, url = 0x08830100, path = 0x08830200, buffer = 0x08831000, output = 0x08833000;
                const port = 8443;
                memory.getPointerStream(address, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(port).writeUInt32BE(0);
                assert.equal(inet(0x17943399), 0);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, address, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                const template = http(0x9B1F1F36, 0, 1, 0);

                const card = new MemoryVfs();
                card.addFile('/test-ca.pem', Uint8Array.from(ca).buffer);
                card.addFile('/bad-ca.pem', new TextEncoder().encode('not a certificate').buffer);
                card.addFile('/client.pem', Uint8Array.from(Buffer.concat([clientCertificate, ca])).buffer);
                card.addFile('/client.key', Uint8Array.from(clientKey).buffer);
                card.addFile('/client.der', Uint8Array.from(createPrivateKey(clientKey).export({format: 'der', type: 'pkcs8'})).buffer);
                card.addFile('/wrong.key', Uint8Array.from(key).buffer);
                context.fileManager.mount('ms0', card);
                const string = (address: number, text: string) => memory.getPointerStream(address, 256)!.writeStringz(text);
                const object = (host: string, proxied = false) => {
                    string(url, `https://${host}${proxied ? '' : ':' + port}/`);
                    string(path, '/encrypted?check=1');
                    const connection = http(0xCDF8ECB9, template, url, 1);
                    if (proxied) {
                        string(url, '127.0.0.1');
                        assert.equal(http(0xF0F46C62, connection, 1, 1, url, port), 0);
                    }
                    const request = http(0x47347B50, connection, 0, path, 0, 0, 0);
                    assert.ok(request >= 0x02000001 && request < 0x03000000);
                    return {request, connection, proxied};
                };
                const certificateDetails = {identity: 0x04, expired: 0x08, future: 0x10, trust: 0x20};
                type Outcome = keyof typeof certificateDetails | 'accepted' | 'truncate' | 'end' | 'proxy-denied' | 'no-client' |
                    'invalid-client' | 'game-update-trust';
                interface PeerOptions {
                    requireClient?: boolean;
                    version?: 'TLSv1.2' | 'TLSv1.3';
                    redirectPort?: number;
                    targetPort?: number;
                }
                const startExchange = (host: string, proxied: boolean, redirect = false) => {
                    const target = object(host, proxied);
                    const id = target.request;
                    if (proxied) {
                        for (const [name, value] of [['Proxy-Authorization', 'Basic proxy-test'], ['Authorization', 'Basic origin-test'],
                            ['Cookie', 'origin=yes']]) {
                            string(url, name);
                            string(path, value);
                            assert.equal(http(0x3EABA285, id, url, path, 0), 0);
                        }
                    }
                    if (redirect) assert.equal(http(0x0809C831, target.connection), 0);
                    http(0xBB70706F, id, 0, 0);
                    assert.ok(client.waitingPromise);
                    return target;
                };
                const serve = async ({request: id, connection, proxied}: ReturnType<typeof object>, host: string, expected: Outcome,
                    options: PeerOptions = {}) => {
                    const diagnostics = (code: number, detail = 0) => {
                        assert.equal(http(0xAB1540D5, id, output, output + 4), 0);
                        assert.equal(memory.lwu(output), code);
                        assert.equal(memory.lwu(output + 4), detail);
                        assert.equal(http(0x2255551E, id, output), 0);
                        assert.equal(memory.lwu(output), code);
                        assert.equal(http(0x2255551E, connection, output + 4), 0);
                        assert.equal(memory.lwu(output + 4), code);
                    };
                    inet(0xDB094E1B, listener, 0, 0);
                    await waitFor(() => !server.waitingPromise);
                    const peer = server.state.V0 >>> 0;
                    assert.ok(peer > 0 && peer <= 255);
                    let peerClosed = false;
                    if (proxied) {
                        let header = '';
                        do {
                            inet(0xCDA85C99, peer, buffer, 4096, 0);
                            await waitFor(() => !server.waitingPromise);
                            const count = server.state.V0 >>> 0;
                            assert.ok(count > 0 && count <= 4096);
                            header += memory.getPointerStream(buffer, count)!.readString(count);
                        } while (!header.endsWith('\r\n\r\n'));
                        const authority = `${host}:${options.targetPort ?? 443}`;
                        const proxyHeader = options.targetPort ? '' : 'Proxy-Authorization: Basic proxy-test\r\n';
                        assert.equal(header, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${proxyHeader}\r\n`);
                        const reply = expected === 'proxy-denied' ?
                            'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="guest"\r\nContent-Length: 0\r\n\r\n' :
                            'HTTP/1.1 200 Connection Established\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n';
                        memory.getPointerStream(buffer, reply.length)!.writeString(reply);
                        assert.equal(inet(0x7AA671BC, peer, buffer, reply.length, 0), reply.length);
                        if (expected === 'proxy-denied') {
                            assert.equal(await settle(), Errors.ERROR_HTTP_SSL);
                            diagnostics(Errors.ERROR_HTTPS_PROXY_ERROR);
                            assert.equal(http(0x4CC7D78F, id, output), Errors.ERROR_HTTP_BEFORE_SEND);
                            assert.equal(inet(0x8D7284EA, peer), 0);
                            return;
                        }
                    }

                    // Node TLS sees only the bytes read from the accepted PSP socket.
                    const records: Uint8Array[] = [];
                    const bridge = new Duplex({
                        read() {},
                        write(bytes: Buffer, _encoding, done) { records.push(Uint8Array.from(bytes)); done(); },
                    });
                    const certificate = expected === 'expired' || expected === 'future' ? `server-${expected}.pem` : 'server.pem';
                    let request = '';
                    let clientHello = false;
                    let tcpEnded = false;
                    let tlsFailed = false;
                    let socket: TLSSocket | undefined;
                    const tlsServer = createServer({
                        cert: readFileSync(fixtures + certificate), key, ca,
                        minVersion: options.version ?? 'TLSv1.2', maxVersion: options.version,
                        requestCert: options.requireClient, rejectUnauthorized: true,
                    }, accepted => {
                        socket = accepted;
                        accepted.on('error', () => {});
                        accepted.on('data', (chunk: Buffer) => {
                            request += chunk.toString('ascii');
                            if (!request.endsWith('\r\n\r\n')) return;
                            if (options.redirectPort) {
                                accepted.write(`HTTP/1.1 302 Found\r\nLocation: https://${host}:${options.redirectPort}/next\r\nContent-Length: 0\r\n\r\n`);
                                return;
                            }
                            accepted.write(expected === 'truncate' ? 'HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n' :
                                'HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n');
                            accepted.write('pong');
                        });
                    });
                    tlsServer.on('tlsClientError', () => { tlsFailed = true; });
                    tlsServer.emit('connection', bridge);
                    const pump = async () => {
                        if (peerClosed) return;
                        if (tlsFailed && !records.length) {
                            assert.equal(inet(0x8D7284EA, peer), 0);
                            peerClosed = true;
                            return;
                        }
                        const count = inet(0xCDA85C99, peer, buffer, 4096, 0x80);
                        if (count > 0 && count <= 4096) {
                            const bytes = memory.getPointerStream(buffer, count)!.readBytes(count);
                            if (!clientHello) {
                                assert.equal(bytes[0], 22, 'The first virtual TCP bytes must be a TLS handshake record');
                                clientHello = true;
                            }
                            bridge.push(Buffer.from(bytes));
                        }
                        if (count === 0) tcpEnded = true;
                        const record = records[0];
                        if (record) {
                            const chunk = record.subarray(0, 257);
                            memory.getPointerStream(buffer, chunk.length)!.writeBytes(chunk);
                            assert.equal(inet(0x7AA671BC, peer, buffer, chunk.length, 0x80), chunk.length);
                            if (record.length === chunk.length) records.shift();
                            else records[0] = record.subarray(chunk.length);
                        }
                    };
                    try {
                        await waitFor(() => !client.waitingPromise || !!options.redirectPort && tcpEnded, pump);
                        if (expected === 'invalid-client') {
                            assert.equal(result(), Errors.ERROR_HTTP_SSL);
                            assert.ok(!clientHello);
                            diagnostics(Errors.ERROR_HTTPS_CERT_ERROR, 0x02);
                            return;
                        }
                        assert.ok(clientHello);
                        if (expected === 'game-update-trust') {
                            assert.equal(result(), 0x80560006);
                            assert.equal(request, '');
                            return;
                        }
                        if (expected === 'no-client') {
                            assert.equal(result(), Errors.ERROR_HTTP_SSL);
                            assert.equal(request, '');
                            assert.ok(!socket);
                            return;
                        }
                        if (expected === 'identity' || expected === 'trust' || expected === 'expired' || expected === 'future') {
                            assert.equal(result(), Errors.ERROR_HTTP_SSL);
                            diagnostics(Errors.ERROR_HTTPS_CERT_ERROR, certificateDetails[expected]);
                            assert.equal(request, '');
                            return;
                        }
                        if (options.requireClient) {
                            assert.ok(socket?.authorized);
                            assert.ok(socket && Buffer.from(socket.getPeerCertificate().raw).equals(clientDer));
                            if (options.version) assert.equal(socket?.getProtocol(), options.version);
                        }
                        if (options.redirectPort) {
                            assert.ok(client.waitingPromise);
                            return;
                        }
                        assert.equal(result(), 0);
                        diagnostics(0);
                        assert.ok(request.startsWith('GET /encrypted?check=1 HTTP/1.1\r\n'));
                        if (proxied) {
                            assert.ok(request.includes('\r\nauthorization: Basic origin-test\r\n'));
                            assert.ok(request.includes('\r\ncookie: origin=yes\r\n'));
                            assert.ok(!request.includes('proxy-test'));
                        }
                        assert.equal(http(0x4CC7D78F, id, output), 0);
                        assert.equal(memory.lwu(output), 200);
                        if (expected === 'end') {
                            assert.equal(http(0xF9D8EB63), 0);
                            assert.equal(http(0xEDEEB999, id, output, 4), Errors.ERROR_HTTP_SSL);
                            return;
                        }
                        http(0xEDEEB999, id, output, 4);
                        await waitFor(() => !client.waitingPromise, pump);
                        assert.equal(result(), 4);
                        assert.equal(memory.getPointerStream(output, 4)!.readString(4), 'pong');
                        if (expected === 'truncate') {
                            assert.equal(inet(0x8D7284EA, peer), 0);
                            peerClosed = true;
                            http(0xEDEEB999, id, output, 4);
                            assert.equal(await settle(), Errors.ERROR_HTTP_SSL);
                            diagnostics(Errors.ERROR_HTTPS_IO_ERROR);
                            return;
                        }
                        assert.equal(http(0xEDEEB999, id, output, 4), 0);
                    } finally {
                        socket?.destroy();
                        bridge.destroy();
                        if (!peerClosed) assert.equal(inet(0x8D7284EA, peer), 0);
                    }
                };
                const exchange = (host: string, expected: Outcome, proxied = false, options: PeerOptions = {}) =>
                    serve(startExchange(host, proxied, !!options.redirectPort), host, expected, options);
                const initIdentity = (keyFile: string) => {
                    string(url, 'ms0:/test-ca.pem');
                    string(path, 'ms0:/client.pem');
                    string(path + 256, keyFile);
                    http(0x68AB0F86, url, path, path + 256);
                    return settle();
                };

                assert.equal(http(0xF9D8EB63), Errors.ERROR_HTTP_NOT_INIT);
                const {request: inactive} = object('127.0.0.1');
                assert.equal(http(0xAB1540D5, inactive, output, output + 4), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xBB70706F, inactive, 0, 0), Errors.ERROR_HTTP_SSL);
                string(path, 'ms0:/bad-ca.pem');
                http(0x68AB0F86, path, 0, 0);
                assert.equal(await settle(), Errors.ERROR_HTTP_SSL);
                string(path, 'ms0:/test-ca.pem');
                http(0x68AB0F86, path, 0, 0);
                assert.equal(await settle(), 0);
                memory.sw(output, 0x1234);
                assert.equal(http(0xAB1540D5, inactive, output, output + 5), Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(memory.lwu(output), 0x1234);
                assert.equal(http(0x2255551E, template, output), Errors.ERROR_HTTP_INVALID_ID);
                assert.equal(http(0xE4D21302, 0, 0, 0, 0), Errors.ERROR_HTTP_ALREADY_INIT);
                await exchange('127.0.0.1', 'accepted');

                // The system updater should use TLS and reject this CA even though the game trusts it.
                const systemHttp = context.http!;
                const getPublicResource = systemHttp.getPublicResourceResponse;
                systemHttp.getPublicResourceResponse = (target, userAgent, limit, timeout, thread) => {
                    assert.equal(target.href, 'https://a0.ww.np.dl.playstation.net/tpl/np/UCES01421/UCES01421-ver.xml');
                    return getPublicResource.call(systemHttp, new URL(`https://127.0.0.1:${port}${target.pathname}`),
                        userAgent, limit, timeout, thread);
                };
                context.gameParameters = {
                    product: 'UCES01421', appVersion: '1.00', parental: 0, savedataId: '',
                    bootable: 1, opnssmpVersion: 0, firmwareVersion: '',
                };
                assert.equal(call('sceGameUpdate', 0xCBE69FB3, 0), 0);
                memory.sw(output, 16);
                memory.sw(output + 4, 0xA1B2C3D4);
                call('sceGameUpdate', 0x596AD78C, output);
                await serve({request: 0, connection: 0, proxied: false}, '127.0.0.1', 'game-update-trust');
                assert.equal(memory.lwu(output + 4), 0xA1B2C3D4);
                assert.equal(call('sceGameUpdate', 0xBB4B68DE), 0);
                systemHttp.getPublicResourceResponse = getPublicResource;

                await exchange('127.0.0.1', 'no-client', false, {requireClient: true, version: 'TLSv1.2'});
                await exchange('127.0.0.1', 'truncate');
                await exchange('127.0.0.2', 'identity');
                await exchange('127.0.0.1', 'expired');
                await exchange('127.0.0.1', 'future');
                await exchange('127.0.0.1', 'accepted', true);
                await exchange('127.0.0.2', 'identity', true);
                await exchange('127.0.0.1', 'proxy-denied', true);
                http(0x87797BDD, 0, 0);
                assert.equal(await settle(), 0);
                await exchange('127.0.0.1', 'trust');
                assert.equal(http(0xF9D8EB63), 0);
                string(path, 'ms0:/client.pem');
                assert.equal(http(0x68AB0F86, 0, path, 0), Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(await initIdentity('ms0:/wrong.key'), Errors.ERROR_HTTP_SSL);
                assert.equal(await initIdentity('client.key'), 0);
                card.addFile('/client.key', Uint8Array.from(key).buffer);
                await exchange('127.0.0.1', 'accepted', false, {requireClient: true, version: 'TLSv1.2'});
                await exchange('127.0.0.1', 'accepted', true, {requireClient: true, version: 'TLSv1.3'});
                const redirected = startExchange('127.0.0.1', true, true);
                await serve(redirected, '127.0.0.1', 'accepted', {requireClient: true, redirectPort: 9443});
                await serve(redirected, '127.0.0.1', 'no-client', {requireClient: true, targetPort: 9443});
                card.addFile('/client.key', Uint8Array.from(clientKey).buffer);
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                await emulator.loadState();
                const wrongCard = new MemoryVfs();
                wrongCard.addFile('/client.key', Uint8Array.from(key).buffer);
                context.fileManager.mount('ms0', wrongCard);
                await exchange('127.0.0.1', 'invalid-client');
                context.fileManager.mount('ms0', card);
                await exchange('127.0.0.1', 'accepted', false, {requireClient: true});
                assert.equal(http(0xF9D8EB63), 0);
                assert.equal(await initIdentity('ms0:/client.der'), 0);
                await exchange('127.0.0.1', 'end', false, {requireClient: true});
                http(0xE4D21302, 0, 0, 0, 0);
                assert.equal(await settle(), 0);
                assert.equal(http(0xF9D8EB63), 0);
            } finally {
                emulator.stop();
                resume();
            }
        });
    }
});
