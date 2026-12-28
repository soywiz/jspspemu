import {Emulator} from '../../src/emu/emulator';
import {decodeState, encodeState, StateBindings} from '../../src/emu/persistent_state';
import {waitAsync} from '../../src/global/async';
import {Thread} from '../../src/hle/manager/thread';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP HTTP over virtual TCP', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`exchanges streamed HTTP messages with a guest TCP server on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const client = threadManager.create('HTTP client', 0, 0x20, 0x4000);
                const server = threadManager.create('HTTP TCP server', 0, 0x21, 0x4000);
                const {call, memory} = syscallFixture(interpreted, context, client.state);
                const serverCall = syscallFixture(interpreted, context, server.state).call;
                const http = (nid: number, ...args: number[]) => call('sceHttp', nid, ...args);
                const inet = (nid: number, ...args: number[]) => serverCall('sceNetInet', nid, ...args);
                const settle = async (thread: Thread) => {
                    for (let tick = 0; thread.waitingPromise && tick < 25; tick++) {
                        await waitAsync(0);
                        clock.advanceMicroseconds(500);
                        while (clock.runDue()) { }
                    }
                    assert.equal(thread.waitingPromise, null, `${thread.name} did not complete ${thread.waitingName}`);
                    return thread.state.V0 >>> 0;
                };

                const sockaddr = 0x08830000, url = 0x08830100, path = 0x08830200, serverBuffer = 0x08831000, output = 0x08833000;
                memory.getPointerStream(sockaddr, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(0x7f000001);
                memory.getPointerStream(url, 256)!.writeStringz('http://127.0.0.1:8080/');
                assert.equal(inet(0x17943399), 0);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.ok(listener > 0 && listener <= 255);
                assert.equal(inet(0x1A33F9AE, listener, sockaddr, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                const template = http(0x9B1F1F36, 0, 1, 0);
                const connection = http(0xCDF8ECB9, template, url, 0);
                const createRequest = (target: string, method = 0, length = 0) => {
                    memory.getPointerStream(path, 256)!.writeStringz(target);
                    const id = http(0x47347B50, connection, method, path, 0, length, 0);
                    assert.ok(id >= 0x02000001 && id < 0x03000000);
                    return id;
                };
                const accept = async () => {
                    inet(0xDB094E1B, listener, 0, 0);
                    const fd = await settle(server);
                    assert.ok(fd > 0 && fd <= 255);
                    return fd;
                };
                const receive = async (fd: number) => {
                    inet(0xCDA85C99, fd, serverBuffer, 4096, 0);
                    const count = await settle(server);
                    assert.ok(count > 0 && count <= 4096);
                    return memory.getPointerStream(serverBuffer, count)!.readString(count);
                };
                const reply = (fd: number, bytes: string) => {
                    memory.getPointerStream(serverBuffer, bytes.length)!.writeString(bytes);
                    assert.equal(inet(0x7AA671BC, fd, serverBuffer, bytes.length, 0), bytes.length);
                };
                const get = createRequest('/hello?q=1');
                assert.equal(http(0x4CC7D78F, get, output), Errors.ERROR_HTTP_BEFORE_SEND);
                const sendResult = http(0xBB70706F, get, 0, 0);
                assert.ok(client.waitingPromise, `SendRequest must wait for the TCP response, returned 0x${sendResult.toString(16)}`);
                const peer = await accept();
                const request = await receive(peer);
                assert.ok(request.startsWith('GET /hello?q=1 HTTP/1.1\r\n'));
                assert.ok(request.toLowerCase().includes('\r\nhost: 127.0.0.1:8080\r\n'));
                const headers = 'HTTP/1.1 200 OK\r\nContent-Length: 6\r\nX-PSP: ready\r\n\r\n';
                reply(peer, headers.slice(0, -2));
                await waitAsync(0);
                assert.ok(client.waitingPromise, 'A partial header must keep SendRequest waiting');
                reply(peer, '\r\nhe');
                assert.equal(await settle(client), 0);
                assert.equal(http(0x4CC7D78F, get, output), 0);
                assert.equal(memory.lwu(output), 200);
                assert.equal(http(0x0282A3BD, get, output), 0);
                assert.equal(memory.lwu(output), 6);
                assert.equal(memory.lwu(output + 4), 0);
                assert.equal(http(0xDB266CCF, get, output, output + 4), 0);
                const headerAddress = memory.lwu(output), headerSize = memory.lwu(output + 4);
                assert.equal(headerSize, headers.length + 1);
                assert.equal(memory.getPointerStream(headerAddress, headerSize)!.readStringz(), headers);
                const blockCount = memoryManager.memoryBlocks.list().length;
                http(0xEDEEB999, get, output, 6);
                assert.equal(await settle(client), 2);
                assert.equal(memory.getPointerStream(output, 2)!.readString(2), 'he');
                const bindings = new StateBindings(context, emulator['stateReferences']());
                const checkpoint = encodeState(context, bindings, 'http', 0, false);
                http(0xEDEEB999, get, output, 6);
                assert.ok(client.waitingPromise, 'ReadData must wait for later TCP data');
                reply(peer, 'llo!');
                assert.equal(await settle(client), 4);
                assert.equal(memory.getPointerStream(output, 4)!.readString(4), 'llo!');
                assert.equal(http(0xEDEEB999, get, output, 6), 0);

                decodeState(checkpoint, bindings, 'http').restore();
                assert.equal(http(0xDB266CCF, get, output, output + 4), 0);
                assert.equal(memory.lwu(output), headerAddress);
                http(0xEDEEB999, get, output, 6);
                reply(peer, 'LLO?');
                assert.equal(await settle(client), 4);
                assert.equal(memory.getPointerStream(output, 4)!.readString(4), 'LLO?');
                assert.equal(http(0xA5512E01, get), 0);
                assert.equal(memoryManager.memoryBlocks.list().length, blockCount - 1);
                assert.equal(inet(0x8D7284EA, peer), 0);

                const redirected = createRequest('/redirect');
                assert.equal(http(0x0809C831, connection), 0);
                http(0xBB70706F, redirected, 0, 0);
                const source = await accept();
                assert.ok((await receive(source)).startsWith('GET /redirect HTTP/1.1\r\n'));
                reply(source, 'HTTP/1.1 302 Found\r\nLocation: /chunked\r\nContent-Length: 0\r\n\r\n');
                const target = await accept();
                assert.ok((await receive(target)).startsWith('GET /chunked HTTP/1.1\r\n'));
                reply(target, 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nAB\r\n3;opt=x\r\nCDE\r\n0\r\nX-Trailer: ok\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0x0282A3BD, redirected, output), Errors.ERROR_HTTP_NO_CONTENT_LENGTH);
                for (const chunk of ['AB', 'CDE', '']) {
                    http(0xEDEEB999, redirected, output, 6);
                    assert.equal(await settle(client), chunk.length);
                    assert.equal(memory.getPointerStream(output, chunk.length)!.readString(chunk.length), chunk);
                }
                assert.equal(http(0xA5512E01, redirected), 0);
                assert.equal(inet(0x8D7284EA, source), 0);
                assert.equal(inet(0x8D7284EA, target), 0);

                assert.equal(http(0x1A0EBB69, connection), 0);
                const head = createRequest('/head', 2);
                http(0xBB70706F, head, 0, 0);
                const headPeer = await accept();
                assert.ok((await receive(headPeer)).startsWith('HEAD /head HTTP/1.1\r\n'));
                reply(headPeer, 'HTTP/1.1 302 Found\r\nLocation: /unused\r\nContent-Length: 42\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0x4CC7D78F, head, output), 0);
                assert.equal(memory.lwu(output), 302);
                assert.equal(http(0x0282A3BD, head, output), 0);
                assert.equal(memory.lwu(output), 42);
                assert.equal(http(0xEDEEB999, head, output, 6), Errors.ERROR_HTTP_READ_BY_HEAD_METHOD);
                assert.equal(http(0xA5512E01, head), 0);
                assert.equal(inet(0x8D7284EA, headPeer), 0);

                const payloadAddress = 0x08835000;
                const payload = '0123456789abcdef'.repeat(1280) + 'end';
                const post = createRequest('/post', 1, payload.length);
                memory.getPointerStream(payloadAddress, payload.length)!.writeString(payload);
                http(0xBB70706F, post, payloadAddress, payload.length);
                memory.sb(payloadAddress, 0xff);
                const postPeer = await accept();
                let posted = await receive(postPeer);
                const headerLength = posted.indexOf('\r\n\r\n') + 4;
                assert.ok(headerLength > 3 && posted.startsWith('POST /post HTTP/1.1\r\n'));
                assert.ok(posted.slice(0, headerLength).includes(`\r\nContent-Length: ${payload.length}\r\n`));
                while (posted.length - headerLength < payload.length) posted += await receive(postPeer);
                assert.equal(posted.slice(headerLength), payload);
                reply(postPeer, 'HTTP/1.0 200 OK\r\n\r\nEOF');
                assert.equal(inet(0x8D7284EA, postPeer), 0);
                assert.equal(await settle(client), 0);
                http(0xEDEEB999, post, output, 6);
                assert.equal(await settle(client), 3);
                assert.equal(memory.getPointerStream(output, 3)!.readString(3), 'EOF');
                http(0xEDEEB999, post, output, 6);
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, post), 0);

                const blocked = createRequest('/blocked');
                http(0xBB70706F, blocked, 0, 0);
                const blockedPeer = await accept();
                assert.ok((await receive(blockedPeer)).startsWith('GET /blocked HTTP/1.1\r\n'));
                assert.equal(serverCall('sceHttp', 0xC10B6BD9, blocked), 0);
                assert.equal(await settle(client), Errors.ERROR_HTTP_ABORTED);
                assert.equal(http(0xA5512E01, blocked), 0);
                assert.equal(inet(0x8D7284EA, blockedPeer), 0);

                assert.equal(http(0x1F0FC3E3, connection, 7000), 0);
                const timedOut = createRequest('/timeout');
                http(0xBB70706F, timedOut, 0, 0);
                const stalledPeer = await accept();
                assert.ok((await receive(stalledPeer)).startsWith('GET /timeout HTTP/1.1\r\n'));
                clock.advanceMicroseconds(10_000);
                assert.equal(await settle(client), Errors.ERROR_HTTP_TIMEOUT);
                assert.equal(http(0xA5512E01, timedOut), 0);
                assert.equal(inet(0x8D7284EA, stalledPeer), 0);
                assert.equal(http(0x5152773B, connection), 0);
                assert.equal(http(0xD1C8945E), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
