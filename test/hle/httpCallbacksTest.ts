import {createHash} from 'node:crypto';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {decodeState, encodeState, StateBindings} from '../../src/emu/persistent_state';
import {waitAsync} from '../../src/global/async';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP HTTP guest callbacks', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`uses guest allocation callbacks for HTTP response headers on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const {clock} = threadManager;
            const resume = threadManager.pauseForSnapshot();
            try {
                clock.leaveIdle();
                const client = threadManager.create('HTTP allocator', 0, 0x20, 0x4000);
                const server = threadManager.create('HTTP allocator peer', 0, 0x21, 0x4000);
                const clientCall = syscallFixture(backend === 'interpreter', context, client.state).call;
                const serverCall = syscallFixture(backend === 'interpreter', context, server.state).call;
                const http = (nid: number, ...args: number[]) => clientCall('sceHttp', nid, ...args);
                const inet = (nid: number, ...args: number[]) => serverCall('sceNetInet', nid, ...args);
                const waitFor = async (check: () => boolean, runCallbacks = true) => {
                    for (let count = 0; !check() && count < 150; count++) {
                        await waitAsync(0);
                        clock.advanceMicroseconds(500);
                        while (clock.runDue()) { }
                        if (runCallbacks && client.inCallback) CpuExecutor.executeAtPCAsync(client.state);
                    }
                    assert.ok(check(), `HTTP allocator wait: ${client.waitingName}, ${server.waitingName}`);
                };
                const address = 0x08830000, url = 0x08830100, buffer = 0x08831000, output = 0x08833000;
                const report = output + 0x100, malloc = 0x08834000, realloc = malloc + 0x40, free = malloc + 0x80;
                const firstBlock = 0x08835000, finalBlock = 0x08835200;
                const emit = (where: number, words: number[]) => words.forEach((word, index) => memory.sw(where + index * 4, word));
                emit(malloc, [
                    0xaf840000, // sw a0, 0(gp) — allocation size
                    0xaf990020, // sw t9, 32(gp) — target for PIC
                    0x03e00008, 0x8f820014, // jr ra; load allocation result
                ]);
                emit(realloc, [
                    0xaf840004, 0xaf850008, // initial pointer and new capacity
                    0x8c880000, 0xaf88001c, // read the first word of the staged header
                    0x03e00008, 0x8f820018, // jr ra; load reallocation result
                ]);
                emit(free, [
                    0xaf84000c, // release pointer
                    0x8f880010, 0x25080001, // increment free count
                    0x03e00008, 0xaf880010,
                ]);

                memory.getPointerStream(address, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(0);
                memory.getPointerStream(url, 256)!.writeStringz('http://127.0.0.1:8080/');
                assert.equal(inet(0x17943399), 0);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, address, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                const setAllocator = (m: number, f: number, r: number) => http(0xF49934F6, m, f, r);
                client.state.GP = report;
                assert.equal(setAllocator(malloc, free, realloc), 0);
                assert.equal(setAllocator(malloc, free + 1, realloc), Errors.ERROR_HTTP_INVALID_PARAMETER);
                assert.equal(setAllocator(malloc, 0, realloc), Errors.ERROR_HTTP_INVALID_PARAMETER);
                client.state.GP = 0;
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                const template = http(0x9B1F1F36, 0, 1, 0);
                const connection = http(0xCDF8ECB9, template, url, 0);
                const start = async () => {
                    const request = http(0x47347B50, connection, 0, url, 0, 0, 0);
                    http(0xBB70706F, request, 0, 0);
                    inet(0xDB094E1B, listener, 0, 0);
                    await waitFor(() => !server.waitingPromise);
                    const peer = server.state.V0 >>> 0;
                    inet(0xCDA85C99, peer, buffer, 4096, 0);
                    await waitFor(() => !server.waitingPromise);
                    assert.ok(server.state.V0 > 0);
                    return {request, peer};
                };
                const reply = (peer: number, text: string) => {
                    memory.getPointerStream(buffer, text.length)!.writeString(text);
                    assert.equal(inet(0x7AA671BC, peer, buffer, text.length, 0), text.length);
                };
                const prefix = 'HTTP/1.1 200 OK\r\n', suffix = 'Content-Length: 0\r\nConnection: close\r\n\r\n';
                const finish = async (expected: number) => {
                    await waitFor(() => !client.waitingPromise && !client.inCallback);
                    assert.equal(client.state.V0 >>> 0, expected);
                };

                memory.sw(report + 20, firstBlock);
                memory.sw(report + 24, finalBlock);
                const success = await start();
                reply(success.peer, prefix);
                await waitFor(() => memory.lwu(firstBlock) === 0x50545448);
                assert.equal(memory.lwu(report), prefix.length + 1);
                assert.equal(memory.lwu(report + 32), malloc);
                reply(success.peer, suffix);
                await finish(0);
                assert.equal(memory.lwu(report + 4), firstBlock);
                assert.ok(memory.lwu(report + 8) >= prefix.length + suffix.length + 1);
                assert.equal(memory.lwu(report + 28), 0x50545448);
                assert.equal(http(0xDB266CCF, success.request, output, output + 4), 0);
                assert.equal(memory.lwu(output), finalBlock);
                assert.equal(memory.lwu(output + 4), prefix.length + suffix.length + 1);
                assert.equal(memory.getPointerStream(finalBlock)!.readStringz(), prefix + suffix);
                const bindings = new StateBindings(context, emulator['stateReferences']());
                const state = encodeState(context, bindings, 'http allocator', 0, false);
                decodeState(state, bindings, 'http allocator').restore();
                assert.equal(http(0xDB266CCF, success.request, output, output + 4), 0);
                assert.equal(memory.lwu(output), finalBlock);
                assert.equal(setAllocator(0, 0, 0), 0);
                assert.equal(http(0xA5512E01, success.request), 0);
                assert.equal(memory.lwu(report + 12), finalBlock);
                assert.equal(memory.lwu(report + 16), 1);
                assert.equal(inet(0x8D7284EA, success.peer), 0);

                client.state.GP = report;
                assert.equal(setAllocator(malloc, free, realloc), 0);
                client.state.GP = 0;
                memory.sw(report + 24, 0);
                memory.sw(firstBlock, 0);
                const exhausted = await start();
                reply(exhausted.peer, prefix);
                await waitFor(() => memory.lwu(firstBlock) === 0x50545448);
                reply(exhausted.peer, suffix);
                await finish(Errors.ERROR_HTTP_NO_MEMORY);
                assert.equal(memory.lwu(report + 12), firstBlock);
                assert.equal(memory.lwu(report + 16), 2);
                assert.equal(http(0xA5512E01, exhausted.request), 0);
                assert.equal(memory.lwu(report + 16), 2);
                assert.equal(inet(0x8D7284EA, exhausted.peer), 0);

                memory.sw(report + 24, finalBlock);
                memory.sw(firstBlock, 0);
                const aborted = await start();
                reply(aborted.peer, prefix);
                await waitFor(() => memory.lwu(firstBlock) === 0x50545448);
                reply(aborted.peer, suffix);
                await waitFor(() => client.inCallback, false);
                assert.equal(serverCall('sceHttp', 0xC10B6BD9, aborted.request), 0);
                await finish(Errors.ERROR_HTTP_ABORTED);
                assert.equal(memory.lwu(report + 12), finalBlock);
                assert.equal(memory.lwu(report + 16), 3);
                assert.equal(http(0xA5512E01, aborted.request), 0);
                assert.equal(inet(0x8D7284EA, aborted.peer), 0);

                assert.equal(http(0xA6800C34, 4096), 0);
                assert.equal(http(0x59E6D16F, connection), 0);
                const cacheSource = await start();
                reply(cacheSource.peer, prefix + 'Cache-Control: max-age=60\r\n' + suffix);
                await finish(0);
                assert.equal(inet(0x8D7284EA, cacheSource.peer), 0);
                assert.equal(http(0xA5512E01, cacheSource.request), 0);
                assert.equal(memory.lwu(report + 16), 4);
                const cached = http(0x47347B50, connection, 0, url, 0, 0, 0);
                http(0xBB70706F, cached, 0, 0);
                await finish(0);
                assert.equal(http(0xDB266CCF, cached, output, output + 4), 0);
                assert.equal(memory.lwu(output), firstBlock);
                assert.ok(memory.getPointerStream(firstBlock)!.readStringz().includes('\r\nage: '));
                assert.equal(http(0xD1C8945E), 0);
                assert.equal(memory.lwu(report + 12), firstBlock);
                assert.equal(memory.lwu(report + 16), 5);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`answers Basic and Digest challenges and controls redirects on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const {clock} = threadManager;
            const resume = threadManager.pauseForSnapshot();
            try {
                clock.leaveIdle();
                const client = threadManager.create('HTTP callbacks', 0, 0x20, 0x4000);
                const server = threadManager.create('HTTP peer', 0, 0x21, 0x4000);
                const clientCall = syscallFixture(backend === 'interpreter', context, client.state).call;
                const serverCall = syscallFixture(backend === 'interpreter', context, server.state).call;
                const http = (nid: number, ...args: number[]) => clientCall('sceHttp', nid, ...args);
                const inet = (nid: number, ...args: number[]) => serverCall('sceNetInet', nid, ...args);
                const waitFor = async (condition: () => boolean, runCallbacks = true) => {
                    for (let count = 0; !condition() && count < 150; count++) {
                        await waitAsync(0);
                        clock.advanceMicroseconds(500);
                        while (clock.runDue()) {}
                        if (runCallbacks && client.inCallback) CpuExecutor.executeAtPCAsync(client.state);
                    }
                    assert.ok(condition(), `HTTP wait did not complete: ${client.waitingName}, ${server.waitingName}`);
                };
                const address = 0x08830000, url = 0x08830100, path = 0x08830200, buffer = 0x08831000, output = 0x08833000;
                const report = 0x08833100, authCallback = 0x08834000, redirectCallback = 0x08834100, declineCallback = 0x08834200;
                const emit = (where: number, words: number[]) => words.forEach((word, index) => memory.sw(where + index * 4, word));
                emit(authCallback, [
                    0xaf840000, // sw a0, 0(gp) — request ID
                    0xaf850004, // sw a1, 4(gp) — authentication type
                    0x8cc80000, 0xaf880008, // first realm word
                    0x8fa80014, 0xaf88000c, // needEntity
                    0x8fa80024, 0xaf880010, // user argument
                    0x3c087365, 0x35087567, 0xace80000, // username "guest", followed below
                    0x24080074, 0xa0e80004, // final 't'
                    0x8fa90010, // lw t1, 16(sp) — password pointer
                    0x3c087373, 0x35086170, 0xad280000, // password "pass"
                    0x03e00008, 0x00001021, // jr ra; set v0 to zero
                ]);
                emit(redirectCallback, [
                    0xaf840014, 0xaf850018, // request ID and status
                    0x8cc80000, 0xaf88001c, // proposed method
                    0x8ce80000, 0xaf880020, // first location word
                    0x8fa80010, 0xaf880024, // user argument
                    0x24080002, 0xacc80000, // change the redirect to HEAD
                    0x03e00008, 0x00001021,
                ]);
                emit(declineCallback, [0x03e00008, 0x24020001]); // return 1 to keep the 3xx response

                memory.getPointerStream(address, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(0);
                assert.equal(inet(0x17943399), 0);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, address, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                assert.equal(http(0xAB1ABE07, 0x10000), 0);
                const template = http(0x9B1F1F36, 0, 1, 0);
                assert.equal(http(0x9FC5F10D, 0), Errors.ERROR_HTTP_INVALID_ID);
                assert.equal(http(0x267618F4, template, 1, 0), Errors.ERROR_HTTP_INVALID_PARAMETER);
                client.state.GP = report;
                assert.equal(http(0x267618F4, template, authCallback, 0x1234), 0);
                assert.equal(http(0xA4496DE5, template, redirectCallback, 0x4567), 0);
                memory.getPointerStream(url, 256)!.writeStringz('http://127.0.0.1:8080/');
                const connection = http(0xCDF8ECB9, template, url, 0);
                assert.equal(http(0x0809C831, connection), 0);
                client.state.GP = 0;
                const originalSp = client.state.SP;
                const create = (target: string) => {
                    memory.getPointerStream(path, 256)!.writeStringz(target);
                    const id = http(0x47347B50, connection, 0, path, 0, 0, 0);
                    assert.ok(id >= 0x02000001 && id < 0x03000000);
                    return id;
                };
                const accept = async () => {
                    inet(0xDB094E1B, listener, 0, 0);
                    await waitFor(() => !server.waitingPromise);
                    const peer = server.state.V0 >>> 0;
                    assert.ok(peer > 0 && peer <= 255);
                    return peer;
                };
                const receive = async (peer: number) => {
                    let request = '';
                    do {
                        inet(0xCDA85C99, peer, buffer, 4096, 0);
                        await waitFor(() => !server.waitingPromise);
                        const length = server.state.V0 >>> 0;
                        assert.ok(length > 0 && length <= 4096);
                        request += memory.getPointerStream(buffer, length)!.readString(length);
                    } while (!request.includes('\r\n\r\n'));
                    return request;
                };
                const reply = (peer: number, header: string) => {
                    memory.getPointerStream(buffer, header.length)!.writeString(header);
                    assert.equal(inet(0x7AA671BC, peer, buffer, header.length, 0), header.length);
                    assert.equal(inet(0x8D7284EA, peer), 0);
                };
                const challenge = 'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Digest realm="other", Basic realm="Gate, North"\r\nContent-Length: 0\r\n\r\n';
                const success = 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n';
                const status = async (id: number, expected: number) => {
                    await waitFor(() => !client.waitingPromise && !client.inCallback);
                    assert.equal(client.state.V0 >>> 0, 0);
                    assert.equal(client.state.SP, originalSp);
                    assert.equal(http(0x4CC7D78F, id, output), 0);
                    assert.equal(memory.lwu(output), expected);
                };
                const start = (id: number) => {
                    http(0xBB70706F, id, 0, 0);
                    assert.ok(client.waitingPromise);
                };
                const challenged = async (id: number) => {
                    start(id);
                    const peer = await accept();
                    assert.ok(!(await receive(peer)).includes('\r\nAuthorization:'));
                    reply(peer, challenge);
                };

                const disabled = create('/disabled');
                await challenged(disabled);
                await status(disabled, 401);
                assert.equal(memory.lwu(report), 0);
                assert.equal(http(0x9FC5F10D, connection), 0);
                const protectedPage = create('/private');
                await challenged(protectedPage);
                const retry = await accept();
                assert.ok((await receive(retry)).includes('\r\nAuthorization: Basic Z3Vlc3Q6cGFzcw==\r\n'));
                reply(retry, 'HTTP/1.1 302 Found\r\nLocation: http://127.0.0.2:8080/final\r\nContent-Length: 0\r\n\r\n');
                const target = await accept();
                const redirected = await receive(target);
                assert.ok(redirected.startsWith('HEAD /final HTTP/1.1\r\n'));
                assert.ok(!redirected.includes('\r\nAuthorization:'));
                reply(target, challenge);
                await status(protectedPage, 401);
                assert.equal(memory.lwu(report), protectedPage);
                assert.equal(memory.lwu(report + 4), 0);
                assert.equal(memory.lwu(report + 8), 0x65746147); // "Gate"
                assert.equal(memory.lwu(report + 12), 0);
                assert.equal(memory.lwu(report + 16), 0x1234);
                assert.equal(memory.lwu(report + 20), protectedPage);
                assert.equal(memory.lwu(report + 24), 302);
                assert.equal(memory.lwu(report + 28), 0);
                assert.equal(memory.lwu(report + 32), 0x70747468); // "http"
                assert.equal(memory.lwu(report + 36), 0x4567);

                const legacy = create('/legacy');
                client.state.GP = report;
                assert.equal(http(0x2A6C3296, legacy, authCallback), 0);
                client.state.GP = 0;
                await challenged(legacy);
                const legacyRetry = await accept();
                assert.ok((await receive(legacyRetry)).includes('\r\nAuthorization: Basic Z3Vlc3Q6cGFzcw==\r\n'));
                reply(legacyRetry, success);
                await status(legacy, 200);
                assert.equal(memory.lwu(report + 16), 0);

                const urlCredentials = create('http://guest:pass@127.0.0.1:8080/url-credentials');
                assert.equal(http(0x267618F4, urlCredentials, 0, 0), 0);
                await challenged(urlCredentials);
                const urlRetry = await accept();
                const urlRequest = await receive(urlRetry);
                assert.ok(urlRequest.startsWith('GET /url-credentials HTTP/1.1\r\n'));
                assert.ok(urlRequest.includes('\r\nAuthorization: Basic Z3Vlc3Q6cGFzcw==\r\n'));
                reply(urlRetry, challenge);
                await status(urlCredentials, 401);
                assert.equal(memory.lwu(report), legacy);

                const aborted = create('/aborted');
                await challenged(aborted);
                await waitFor(() => client.inCallback, false);
                assert.equal(serverCall('sceHttp', 0xC10B6BD9, aborted), 0);
                await waitFor(() => !client.inCallback && !client.waitingPromise);
                assert.equal(client.state.V0 >>> 0, Errors.ERROR_HTTP_ABORTED);

                const again = create('/again');
                assert.equal(http(0xAE948FEE, connection), 0);
                await challenged(again);
                await status(again, 401);
                assert.equal(memory.lwu(report), aborted);
                const decline = create('/decline');
                assert.equal(http(0xA4496DE5, decline, declineCallback, 0), 0);
                start(decline);
                const source = await accept();
                await receive(source);
                reply(source, 'HTTP/1.1 302 Found\r\nLocation: /must-not-follow\r\nContent-Length: 0\r\n\r\n');
                await status(decline, 302);

                context.symbolLookup = {getSymbolAt: () => null};
                assert.equal(http(0x9FC5F10D, connection), 0);
                await emulator.saveState();
                assert.equal(http(0xAE948FEE, connection), 0);
                assert.equal(http(0x267618F4, connection, 0, 0), 0);
                await emulator.loadState();
                const restored = create('/after-restore');
                await challenged(restored);
                const restoredRetry = await accept();
                assert.ok((await receive(restoredRetry)).includes('\r\nAuthorization: Basic Z3Vlc3Q6cGFzcw==\r\n'));
                reply(restoredRetry, success);
                await status(restored, 200);
                assert.equal(memory.lwu(report), restored);

                const digest = create('/digest%20path?mode=1');
                start(digest);
                const digestPeer = await accept();
                await receive(digestPeer);
                reply(digestPeer, 'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="other", ' +
                    'Digest qop="auth-int, auth", nonce="psp-nonce", opaque="copy, me", realm="Gate, North", algorithm=MD5-sess\r\n' +
                    'Content-Length: 0\r\n\r\n');
                await waitFor(() => client.inCallback || !client.waitingPromise, false);
                assert.ok(client.inCallback, 'Digest uses the guest password callback');
                CpuExecutor.executeAtPCAsync(client.state);
                const digestRetry = await accept();
                const request = await receive(digestRetry);
                const authorization = /\r\nAuthorization: Digest ([^\r\n]*)\r\n/.exec(request)?.[1] ?? '';
                assert.ok(authorization);
                const cnonce = /cnonce="([a-f0-9]{32})"/.exec(authorization)?.[1];
                assert.ok(cnonce);
                const md5 = (text: string) => createHash('md5').update(text, 'latin1').digest('hex');
                const targetUri = '/digest%20path?mode=1';
                const ha1 = md5(`${md5('guest:Gate, North:pass')}:psp-nonce:${cnonce}`);
                const expected = md5(`${ha1}:psp-nonce:00000001:${cnonce}:auth:${md5('GET:' + targetUri)}`);
                assert.ok(authorization.includes(`uri="${targetUri}"`));
                assert.ok(authorization.includes('opaque="copy, me"'));
                assert.ok(authorization.includes(`response="${expected}"`));
                assert.equal(memory.lwu(report), digest);
                assert.equal(memory.lwu(report + 4), 1);
                assert.equal(memory.lwu(report + 8), 0x65746147);
                reply(digestRetry, success);
                await status(digest, 200);

                const malformed = create('/duplicate-nonce');
                start(malformed);
                const malformedPeer = await accept();
                await receive(malformedPeer);
                reply(malformedPeer, 'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Digest realm="PSP", nonce="one", nonce="two"\r\n' +
                    'Content-Length: 0\r\n\r\n');
                await status(malformed, 401);
                assert.equal(memory.lwu(report), digest);
            } finally {
                emulator.stop();
                resume();
            }
        });
    }
});
