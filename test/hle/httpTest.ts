import {Emulator} from '../../src/emu/emulator';
import {decodeState, encodeState, StateBindings} from '../../src/emu/persistent_state';
import {waitAsync} from '../../src/global/async';
import {Thread} from '../../src/hle/manager/thread';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP HTTP over virtual TCP', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        const interpreted = backend === 'interpreter';
        it(`exchanges streamed HTTP messages with a guest TCP server on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const client = threadManager.create('HTTP client', 0, 0x20, 0x4000);
                client.id = threadManager.threadUids.allocate(client);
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
                assert.equal(http(0x0DAFA58F, connection), 0);
                const createRequest = (target: string, method = 0, length = 0, parent = connection) => {
                    memory.getPointerStream(path, 256)!.writeStringz(target);
                    const id = http(0x47347B50, parent, method, path, 0, length, 0);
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
                const checkNetworkFailure = (request: number, errno: number, pspError: number) => {
                    assert.equal(http(0xD081EC8F, request, output), 0);
                    assert.equal(memory.lwu(output), errno);
                    for (const id of [request, connection]) {
                        assert.equal(http(0x2255551E, id, output), 0);
                        assert.equal(memory.lwu(output), pspError);
                    }
                };
                const get = createRequest('/hello?q=1');
                assert.equal(http(0x4CC7D78F, get, output), Errors.ERROR_HTTP_BEFORE_SEND);
                const sendResult = http(0xBB70706F, get, 0, 0);
                assert.ok(client.waitingPromise, `SendRequest must wait for the TCP response, returned 0x${sendResult.toString(16)}`);
                const peer = await accept();
                const request = await receive(peer);
                assert.ok(request.startsWith('GET /hello?q=1 HTTP/1.1\r\n'));
                assert.ok(request.toLowerCase().includes('\r\nhost: 127.0.0.1:8080\r\n'));
                const headers = 'HTTP/1.1 200 OK\r\nContent-Length: 6\r\nX-PSP: ready\r\nSet-Cookie: saved=state\r\n\r\n';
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

                context.http!.stop();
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
                const redirectRequest = await receive(source);
                assert.ok(redirectRequest.startsWith('GET /redirect HTTP/1.1\r\n'));
                assert.ok(redirectRequest.includes('\r\nCookie: saved=state\r\n'));
                reply(source, 'HTTP/1.1 302 Found\r\nLocation: /chunked\r\nContent-Length: 0\r\nSet-Cookie: follow=only; Path=/chunked\r\n\r\n');
                const target = await accept();
                const redirectTarget = await receive(target);
                assert.ok(redirectTarget.startsWith('GET /chunked HTTP/1.1\r\n'));
                assert.ok(redirectTarget.includes('\r\nCookie: follow=only; saved=state\r\n'));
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

                const interrupted = createRequest('/interrupted');
                http(0xBB70706F, interrupted, 0, 0);
                const interruptedPeer = await accept();
                assert.ok((await receive(interruptedPeer)).startsWith('GET /interrupted HTTP/1.1\r\n'));
                assert.equal(serverCall('sceNet', 0xAD6844C6, client.id), 0);
                assert.equal(await settle(client), Errors.ERROR_HTTP_NETWORK);
                checkNetworkFailure(interrupted, 4, 0x80010004);
                assert.equal(http(0xA5512E01, interrupted), 0);
                assert.equal(inet(0x8D7284EA, interruptedPeer), 0);

                assert.equal(http(0x1F0FC3E3, connection, 7000), 0);
                const timedOut = createRequest('/timeout');
                http(0xBB70706F, timedOut, 0, 0);
                const stalledPeer = await accept();
                assert.ok((await receive(stalledPeer)).startsWith('GET /timeout HTTP/1.1\r\n'));
                clock.advanceMicroseconds(10_000);
                assert.equal(await settle(client), Errors.ERROR_HTTP_TIMEOUT);
                checkNetworkFailure(timedOut, 11, Errors.ERROR_ERRNO_RESOURCE_UNAVAILABLE);
                assert.equal(http(0xA5512E01, timedOut), 0);
                assert.equal(inet(0x8D7284EA, stalledPeer), 0);

                assert.equal(http(0x1F0FC3E3, connection, 0), 0);
                assert.equal(http(0x78A0D3EC, connection), 0);
                const first = createRequest('/persistent');
                http(0xBB70706F, first, 0, 0);
                const persistentPeer = await accept();
                assert.ok((await receive(persistentPeer)).includes('\r\nConnection: keep-alive\r\n'));
                reply(persistentPeer, 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nPSP');
                assert.equal(await settle(client), 0);
                checkNetworkFailure(first, 0, 0);

                const overlapping = createRequest('/while-body-unread');
                http(0xBB70706F, overlapping, 0, 0);
                const otherPeer = await accept();
                assert.ok(otherPeer !== persistentPeer);
                assert.ok((await receive(otherPeer)).startsWith('GET /while-body-unread HTTP/1.1\r\n'));
                reply(otherPeer, 'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, overlapping), 0);
                assert.equal(inet(0x8D7284EA, otherPeer), 0);

                http(0xEDEEB999, first, output, 6);
                assert.equal(await settle(client), 3);
                assert.equal(http(0xA5512E01, first), 0);
                const reused = createRequest('/reused');
                http(0xBB70706F, reused, 0, 0);
                assert.ok((await receive(persistentPeer)).startsWith('GET /reused HTTP/1.1\r\n'));
                reply(persistentPeer, 'HTTP/1.1 204 No Content\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, reused), 0);
                assert.equal(inet(0x8D7284EA, persistentPeer), 0);

                const disconnected = createRequest('/after-idle-close');
                http(0xBB70706F, disconnected, 0, 0);
                const recurringPeer = await accept();
                assert.ok((await receive(recurringPeer)).startsWith('GET /after-idle-close HTTP/1.1\r\n'));
                reply(recurringPeer, 'HTTP/1.1 204 No Content\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, disconnected), 0);

                const retry = createRequest('/retry-get');
                http(0xBB70706F, retry, 0, 0);
                assert.ok((await receive(recurringPeer)).startsWith('GET /retry-get HTTP/1.1\r\n'));
                assert.equal(inet(0x8D7284EA, recurringPeer), 0);
                const replacement = await accept();
                assert.ok((await receive(replacement)).startsWith('GET /retry-get HTTP/1.1\r\n'));
                reply(replacement, 'HTTP/1.1 204 No Content\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, retry), 0);

                const unsafe = createRequest('/submit-once', 1);
                http(0xBB70706F, unsafe, 0, 0);
                assert.ok((await receive(replacement)).startsWith('POST /submit-once HTTP/1.1\r\n'));
                assert.equal(inet(0x805502DD, replacement), 0);
                assert.equal(await settle(client), Errors.ERROR_HTTP_NETWORK);
                checkNetworkFailure(unsafe, 104, Errors.ERROR_ERRNO_CONNECTION_RESET);
                assert.equal(http(0xA5512E01, unsafe), 0);

                const last = createRequest('/before-disable');
                http(0xBB70706F, last, 0, 0);
                const idlePeer = await accept();
                assert.ok((await receive(idlePeer)).includes('\r\nConnection: keep-alive\r\n'));
                reply(idlePeer, 'HTTP/1.1 204 No Content\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, last), 0);
                assert.equal(http(0xC7EF2559, connection), 0);
                inet(0xCDA85C99, idlePeer, serverBuffer, 6, 0);
                assert.equal(await settle(server), 0);
                assert.equal(inet(0x8D7284EA, idlePeer), 0);
                assert.equal(http(0x78A0D3EC, 0), Errors.ERROR_HTTP_INVALID_ID);

                const template10 = http(0x9B1F1F36, 0, 0, 0);
                assert.equal(http(0x78A0D3EC, template10), 0);
                const connection10 = http(0xCDF8ECB9, template10, url, 0);
                const first10 = createRequest('/http10', 0, 0, connection10);
                http(0xBB70706F, first10, 0, 0);
                const peer10 = await accept();
                const headers10 = await receive(peer10);
                assert.ok(headers10.startsWith('GET /http10 HTTP/1.0\r\n'));
                assert.ok(headers10.includes('\r\nConnection: keep-alive\r\n'));
                reply(peer10, 'HTTP/1.0 200 OK\r\nConnection: Keep-Alive\r\nContent-Length: 0\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, first10), 0);
                const reused10 = createRequest('/http10-reused', 0, 0, connection10);
                http(0xBB70706F, reused10, 0, 0);
                assert.ok((await receive(peer10)).startsWith('GET /http10-reused HTTP/1.0\r\n'));
                reply(peer10, 'HTTP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, reused10), 0);
                inet(0xCDA85C99, peer10, serverBuffer, 6, 0);
                assert.equal(await settle(server), 0);
                assert.equal(inet(0x8D7284EA, peer10), 0);
                assert.equal(http(0x5152773B, connection10), 0);

                const proxyTemplate = http(0x9B1F1F36, 0, 1, 0);
                const proxyHost = output + 0x40;
                memory.getPointerStream(proxyHost, 32)!.writeStringz('127.0.0.1');
                assert.equal(http(0xF0F46C62, proxyTemplate, 1, 1, proxyHost, 8080), 0);
                memory.getPointerStream(url, 256)!.writeStringz('http://origin.psp.test:1234/');
                const proxiedConnection = http(0xCDF8ECB9, proxyTemplate, url, 1);
                memory.memset(output, 0xa5, 64);
                assert.equal(http(0xD70D4847, proxiedConnection, output, output + 4, output + 16, 8, output + 8),
                    Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(memory.lwu(output), 0xa5a5a5a5);
                assert.equal(http(0xD70D4847, proxiedConnection, output, output + 4, output + 16, 32, output + 8), 0);
                assert.equal(memory.lwu(output), 1);
                assert.equal(memory.lwu(output + 4), 1);
                assert.equal(memory.lhu(output + 8), 8080);
                assert.equal(memory.lhu(output + 10), 0xa5a5);
                assert.equal(memory.getPointerStream(output + 16, 32)!.readStringz(), '127.0.0.1');

                const proxied = createRequest('/proxy?q=1', 0, 0, proxiedConnection);
                http(0xBB70706F, proxied, 0, 0);
                const proxyPeer = await accept();
                const forwarded = await receive(proxyPeer);
                assert.ok(forwarded.startsWith('GET http://origin.psp.test:1234/proxy?q=1 HTTP/1.1\r\n'));
                assert.ok(forwarded.includes('\r\nHost: origin.psp.test:1234\r\n'));
                reply(proxyPeer, 'HTTP/1.1 204 No Content\r\n\r\n');
                assert.equal(await settle(client), 0);
                assert.equal(http(0xA5512E01, proxied), 0);

                assert.equal(http(0xF0F46C62, proxiedConnection, 0, 0, 0, 0), 0);
                inet(0xCDA85C99, proxyPeer, serverBuffer, 6, 0);
                assert.equal(await settle(server), 0);
                const withoutProxy = createRequest('/direct', 0, 0, proxiedConnection);
                assert.equal(http(0xBB70706F, withoutProxy, 0, 0), Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER);
                assert.equal(http(0xA5512E01, withoutProxy), 0);
                assert.equal(http(0x5152773B, proxiedConnection), 0);
                assert.equal(inet(0x8D7284EA, proxyPeer), 0);
                assert.equal(http(0x5152773B, connection), 0);
                assert.equal(http(0xD1C8945E), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
