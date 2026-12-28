import {readFileSync} from 'node:fs';
import type {Socket} from 'node:net';
import {Duplex} from 'node:stream';
import {createSecureContext, TLSSocket} from 'node:tls';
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
        it(`authenticates, transfers HTTP data and rejects invalid peers on ${backend}`, async () => {
            const secureContext = createSecureContext({
                cert: readFileSync(fixtures + 'server.pem'), key: readFileSync(fixtures + 'server.key'),
                minVersion: 'TLSv1.2',
            });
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
                card.addFile('/test-ca.pem', Uint8Array.from(readFileSync(fixtures + 'ca.pem')).buffer);
                card.addFile('/bad-ca.pem', new TextEncoder().encode('not a certificate').buffer);
                context.fileManager.mount('ms0', card);
                const string = (address: number, text: string) => memory.getPointerStream(address, 256)!.writeStringz(text);
                const object = (host: string) => {
                    string(url, `https://${host}:${port}/`);
                    string(path, '/encrypted?check=1');
                    const connection = http(0xCDF8ECB9, template, url, 1);
                    const request = http(0x47347B50, connection, 0, path, 0, 0, 0);
                    assert.ok(request >= 0x02000001 && request < 0x03000000);
                    return request;
                };
                const exchange = async (host: string, expected: 'accepted' | 'rejected' | 'truncate' | 'end') => {
                    const id = object(host);
                    http(0xBB70706F, id, 0, 0);
                    assert.ok(client.waitingPromise);
                    inet(0xDB094E1B, listener, 0, 0);
                    await waitFor(() => !server.waitingPromise);
                    const peer = server.state.V0 >>> 0;
                    assert.ok(peer > 0 && peer <= 255);
                    let peerClosed = false;

                    // Node TLS sees only the bytes read from the accepted PSP socket.
                    const records: Uint8Array[] = [];
                    const bridge = new Duplex({
                        read() {},
                        write(bytes: Buffer, _encoding, done) { records.push(Uint8Array.from(bytes)); done(); },
                    });
                    const socket = new TLSSocket(bridge as Socket, {isServer: true, secureContext});
                    socket.on('error', () => {});
                    let request = '';
                    let clientHello = false;
                    socket.on('data', (chunk: Buffer) => {
                        request += chunk.toString('ascii');
                        if (request.endsWith('\r\n\r\n')) {
                            socket.write(expected === 'truncate' ? 'HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n' :
                                'HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n');
                            socket.write('pong');
                        }
                    });
                    const pump = async () => {
                        const count = inet(0xCDA85C99, peer, buffer, 4096, 0x80);
                        if (count > 0 && count <= 4096) {
                            const bytes = memory.getPointerStream(buffer, count)!.readBytes(count);
                            if (!clientHello) {
                                assert.equal(bytes[0], 22, 'The first virtual TCP bytes must be a TLS handshake record');
                                clientHello = true;
                            }
                            bridge.push(Buffer.from(bytes));
                        }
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
                        await waitFor(() => !client.waitingPromise, pump);
                        assert.ok(clientHello);
                        assert.equal(result(), expected === 'rejected' ? Errors.ERROR_HTTP_SSL : 0);
                        if (expected === 'rejected') {
                            assert.equal(request, '');
                            return;
                        }
                        assert.ok(request.startsWith('GET /encrypted?check=1 HTTP/1.1\r\n'));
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
                            return;
                        }
                        assert.equal(http(0xEDEEB999, id, output, 4), 0);
                    } finally {
                        socket.destroy();
                        if (!peerClosed) assert.equal(inet(0x8D7284EA, peer), 0);
                    }
                };

                assert.equal(http(0xF9D8EB63), Errors.ERROR_HTTP_NOT_INIT);
                assert.equal(http(0xBB70706F, object('127.0.0.1'), 0, 0), Errors.ERROR_HTTP_SSL);
                string(path, 'ms0:/bad-ca.pem');
                http(0x68AB0F86, path, 0, 0);
                assert.equal(await settle(), Errors.ERROR_HTTP_SSL);
                string(path, 'ms0:/test-ca.pem');
                http(0x68AB0F86, path, 0, 0);
                assert.equal(await settle(), 0);
                assert.equal(http(0xE4D21302, 0, 0, 0, 0), Errors.ERROR_HTTP_ALREADY_INIT);
                await exchange('127.0.0.1', 'accepted');
                await exchange('127.0.0.1', 'truncate');
                await exchange('127.0.0.2', 'rejected');
                http(0x87797BDD, 0, 0);
                assert.equal(await settle(), 0);
                await exchange('127.0.0.1', 'rejected');
                assert.equal(http(0xF9D8EB63), 0);
                string(path, 'ms0:/test-ca.pem');
                http(0x68AB0F86, path, 0, 0);
                assert.equal(await settle(), 0);
                await exchange('127.0.0.1', 'end');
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
