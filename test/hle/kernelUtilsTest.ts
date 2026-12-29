import {deflateRawSync, gzipSync} from 'node:zlib';
import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {WasmRegionCompiler} from '../../src/core/cpu/cpu_wasm_blocks';
import {create as createMemory, Memory} from '../../src/core/memory';
import {kirkCmac} from '../../src/core/kirk/kirk';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP instruction cache probe', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports cache tags from guest execution on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            let observedCompilation = false;
            if (backend === 'wasm') emulator.cpuConfig.compileWasmRegions = (settings, regions) => {
                observedCompilation ||= settings.observesFetches === true;
                return new WasmRegionCompiler(settings).compile(regions);
            };
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const thread = emulator.context.threadManager.create('Cache probe', 0, 0x20, 0x2000);
                emulator.context.threadManager.current = thread;
                const {call, memory, state} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const user = 'UtilsForUser', kernel = 'UtilsForKernel';
                const probe = (address: number, library = user) => call(library, 0x4FD31C9D, address);
                const assertTags = (library: string, nid: number, address: number, low: number, high: number) => {
                    assert.equal(call(library, nid, address), low);
                    assert.equal(state.V1 >>> 0, high);
                };
                const validTag = (address: number) => (address >>> 13) | 0x80000;
                const first = 0x08850440, second = first + 0x2000, third = second + 0x2000;
                const prefetch = 0x08900000, lock = prefetch + 0x40, invalidate = lock + 0x40, indirectCall = invalidate + 0x40;
                const dataLoad = indirectCall + 0x40, dataStore = dataLoad + 0x40;
                const write = (address: number, words: number[]) => words.forEach((word, i) => memory.sw(address + i * 4, word));
                for (const address of [first, second, third]) {
                    // Enter the next cache line before returning the fixture's result.
                    write(address, [...Array<number>(16).fill(0), 0x2402002a, 0x03e00008, 0]);
                }
                write(prefetch, [0xbc8a0000, 0x03e00008, 0]);
                write(lock, [0xbc8b0000, 0x03e00008, 0]);
                write(invalidate, [0xbc880000, 0x03e00008, 0]);
                write(indirectCall, [0x03e08021, 0x0080f809, 0, 0x02000008, 0]); // Save RA, call A0, return via S0.
                write(dataLoad, [0x8c820000, 0x03e00008, 0]); // lw v0, 0(a0)
                write(dataStore, [0x2409002a, 0xac890000, 0x03e00008, 0]); // sw 42, 0(a0)
                const execute = (entry: number, address = 0) => {
                    thread.manager.clock.runDue();
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setPC(entry);
                    state.setGPR(4, address);
                    CpuExecutor.executeAtPC(state);
                };

                assertTags(user, 0xFB05FAD0, first, 0, 0);
                assert.equal(probe(first), 0);
                state.icache.functionGenerator.getFunctionInfo(first, 0);
                let ranCompiledFirst = false;
                if (backend === 'wasm') {
                    const blocks = state.icache.prepareWasmBlocks()!;
                    for (const address of [first, second, third, prefetch, lock, invalidate, indirectCall]) {
                        state.icache.prepareWasmRegion(address, blocks);
                    }
                    await blocks.flush();
                    const executeBlock = blocks.execute.bind(blocks);
                    blocks.execute = (state, budget) => {
                        const pc = state.PC;
                        const executed = executeBlock(state, budget);
                        if (pc === first && executed) ranCompiledFirst = true;
                        return executed;
                    };
                }
                assert.equal(probe(first), 0);
                execute(first | 0x40000000);
                assert.equal(state.V0, 42);
                assert.equal(probe(first), 0);
                execute(indirectCall, first | 0x40000000);
                assert.equal(state.V0, 42);
                assert.equal(probe(first), 0);
                execute(indirectCall, first | 0xA0000000);
                assert.equal(state.V0, 42);
                assert.equal(probe(first | 0xA0000000, kernel), 0);
                assert.equal(probe(first), 0);
                execute(first);
                assert.equal(state.V0, 42);
                if (backend === 'wasm') {
                    assert.ok(observedCompilation);
                    assert.ok(ranCompiledFirst);
                }
                assert.equal(probe(first + 63), 1);
                assert.equal(probe(first + 64), 1);
                assert.equal(call(user, 0xF0155BCA, first), 1);
                execute(second);
                assert.equal(probe(first | 0x80000000, kernel), 0);
                assert.equal(probe(first, kernel), 1);
                assert.equal(probe(second + 64), 1);
                execute(third);
                assert.equal(probe(first), 0);
                assert.equal(probe(second), 1);
                assert.equal(probe(third), 1);

                assert.equal(call('UtilsForKernel', 0x920F104A), 0);
                assert.equal(probe(third), 0);
                execute(lock, first);
                assert.equal(probe(first), 1);
                assert.equal(probe(first + 64), 0);
                execute(prefetch, second);
                execute(prefetch, third);
                assert.equal(probe(first), 1);
                assert.equal(probe(second), 0);
                assert.equal(probe(third), 1);
                execute(invalidate, first + 63);
                assert.equal(probe(first), 0);
                assert.equal(probe(third), 1);
                assert.equal(call('UtilsForUser', 0xC2DF770E, third + 63, 2), 0);
                assert.equal(probe(third), 0);

                assert.equal(call(kernel, 0x920F104A), 0);
                const kernelCode = (second | 0x80000000) >>> 0;
                execute(first);
                execute(indirectCall, kernelCode);
                for (const nid of [0xFB05FAD0, 0x5C7F2B1A]) {
                    assertTags(kernel, nid, third + 7, validTag(first), validTag(kernelCode));
                    assertTags(user, nid, third + 7, validTag(first), 0);
                }
                assert.equal(probe(kernelCode, kernel), 1);
                assert.equal(call(kernel, 0xF0155BCA, kernelCode), 1);
                assert.equal(probe(second, kernel), 0);
                assert.equal(call(user, 0xC2DF770E, 0x08A00000, 0x4000), 0);
                assert.equal(probe(first), 1);
                assert.equal(call(user, 0xC2DF770E, second, 64), 0);
                assert.equal(probe(kernelCode, kernel), 1);
                call(kernel, 0xC2DF770E, kernelCode, 64);
                assert.equal(probe(kernelCode, kernel), 0);

                const data = first + 0x800, kernelData = ((data + 0x2000) | 0x80000000) >>> 0;
                memory.setDataCacheEnabled(true);
                assert.equal(call(kernel, 0xB435DEC5), 0);
                assertTags(user, 0x16641D70, data, 0, 0);
                execute(dataLoad, data);
                execute(dataStore, kernelData);
                for (const nid of [0x16641D70, 0x515B4FAF]) {
                    assertTags(kernel, nid, kernelData + 23, validTag(data), validTag(kernelData) | 0x100000);
                    assertTags(user, nid, kernelData + 23, validTag(data), 0);
                }
                assert.equal(call(user, 0x80001C4C, data), 1);
                assert.equal(call(kernel, 0x80001C4C, kernelData), 2);
                assert.equal(call(kernel, 0x80001C4C, kernelData & Memory.MASK), 0);
                assert.equal(call(kernel, 0x3EE30821, kernelData, 64), 0);
                assert.equal(call(kernel, 0x80001C4C, kernelData), 1);
                assertTags(kernel, 0x16641D70, data, validTag(data), validTag(kernelData));
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});

describe('PSP data cache range probe', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`walks resident tags in firmware order on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const thread = emulator.context.threadManager.create('Data cache range', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const user = 'UtilsForUser', kernel = 'UtilsForKernel';
                const load = 0x08900000, store = load + 0x40;
                const outside = 0x08854040, inside = outside + 0x2000, replacement = inside + 0x2000;
                const clear = () => assert.equal(call(kernel, 0xB435DEC5), 0);
                const point = (address: number, library = kernel) => call(library, 0x740DF7F0, address);
                const range = (address: number, size: number, library = kernel) => call(library, 0xDBBE9A46, address, size);
                const legacyRange = (address: number, size: number, library = kernel) => call(library, 0x77DFF087, address, size);
                const execute = (entry: number, address: number) => {
                    thread.manager.clock.runDue();
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setPC(entry);
                    state.setGPR(4, address);
                    CpuExecutor.executeAtPC(state);
                };
                memory.setDataCacheEnabled(false);
                [0x8c820000, 0x03e00008, 0].forEach((word, i) => memory.sw(load + i * 4, word));
                [0x2409002a, 0xac890000, 0x03e00008, 0].forEach((word, i) => memory.sw(store + i * 4, word));
                for (const library of [user, kernel]) {
                    assert.equal(point(inside, library), 0);
                    assert.equal(range(inside, 0, library), 0);
                    assert.equal(legacyRange(inside, 1, library), 1);
                }
                clear();
                assert.equal(call(kernel, 0x3EE30821, inside, 64), 0);
                memory.setDataCacheEnabled(true);
                if (backend === 'wasm') {
                    const blocks = state.icache.prepareWasmBlocks()!;
                    state.icache.prepareWasmRegion(load, blocks);
                    state.icache.prepareWasmRegion(store, blocks);
                    await blocks.flush();
                }

                assert.equal(range(inside, 1), 1);
                execute(load, outside);
                execute(store, inside);
                assert.equal(point(inside, user), 2);
                assert.equal(range(inside, 1, user), 0);
                assert.equal(legacyRange(outside + 63, inside - outside - 62), 2);
                assert.equal(range(outside, inside - outside + 1), 2);
                assert.equal(call(kernel, 0x3EE30821, inside, 64), 0);
                assert.equal(range(outside, inside - outside + 1), 1);
                assert.equal(range(inside, 64), 0);

                clear();
                execute(store, inside);
                execute(load, outside);
                assert.equal(legacyRange(inside + 63, 1, user), 2);
                assert.equal(range(inside, 0), 0);
                execute(load, replacement);
                assert.equal(point(inside), 0);
                assert.equal(point(outside), 1);

                clear();
                const kernelAddress = (inside | 0x80000000) >>> 0;
                execute(store, kernelAddress);
                assert.equal(range(inside, 64), 0);
                assert.equal(range(kernelAddress, 64), 2);
                clear();
                execute(store, inside);
                assert.equal(range(0xfffffffe, inside + 3), 2);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});

describe('PSP kernel utility exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reads virtual debug switches and drives the debug LEDs on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {call} = syscallFixture(interpreted, context);
            const input = () => call('UtilsForUser', 0x37FB5C42);
            const output = (value: number) => call('UtilsForUser', 0x6AD345D7, value);
            assert.equal(input(), 0);
            context.debugSwitches = 0x1a5;
            assert.equal(input(), 0xa5);
            assert.equal(output(0x1234), 0);
            assert.equal(context.debugLeds, 0x34);
            assert.equal(input(), 0xa5);
            assert.equal(output(0), 0);
            assert.equal(context.debugLeds, 0);
        });

        it(`verifies caller-supplied DDRDB signatures on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const point = 0x08830000, digest = point + 0x40, signature = digest + 0x40;
            const truncated = Memory.MAIN_OFFSET + memory.mainRamSize - 39;
            const rejected = 0x80530300;
            const publicKey = Buffer.from('cdfc05622ca8a5fbb8c7bf50d8a45a8efaf2180c6bcb3f0d0106148d89829903b7bccae3d6738f42', 'hex');
            const hash = Buffer.from('70b9c5bbd3ca36c675330d2aab71a5dd7c8ce405', 'hex');
            const validSignature = Buffer.from('70f61f71f6307494d132dbcb91c583c6a7f580224326e8f9abbee32140b850ac0d77ebfdcf3b12e5', 'hex');
            const verify = (key = point) => call('sceDdrdb_driver', 0xE27CE4CB, key, digest, signature);
            memory.writeUint8Array(point, publicKey);
            memory.writeUint8Array(digest, hash);
            memory.writeUint8Array(signature, validSignature);
            assert.equal(verify(), 0);
            assert.equal(verify(truncated), rejected);
            memory.sb(digest + 19, memory.lbu(digest + 19) ^ 1);
            assert.equal(verify(), rejected);
            memory.writeUint8Array(digest, hash);
            memory.memset(signature, 0, 20);
            assert.equal(verify(), rejected);
            memory.writeUint8Array(signature, validSignature);
            memory.memset(point, 0, 40);
            assert.equal(verify(), rejected);
        });

        it(`initializes and clears the savedata work records on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const mac = 0x08830000, cipher = mac + 0x80;
            const initialize = 0xE7833020, clean = 0x21BE78B4, invalid = 0xFFFFFEFD;
            const last = Memory.MAIN_OFFSET + memory.mainRamSize - 20;
            memory.memset(mac - 1, 0x5d, 42);
            memory.memset(cipher - 1, 0x6a, 26);
            memory.memset(last, 0x7b, 20);
            assert.equal(call('sceChnnlsv', initialize, mac, 5), 0);
            assert.equal(memory.lwu(mac), 5);
            assert.ok(memory.readBytes(mac + 4, 36).every(byte => byte === 0));
            assert.equal(memory.lbu(mac - 1), 0x5d);
            assert.equal(memory.lbu(mac + 40), 0x5d);
            assert.equal(call('sceChnnlsv_driver', clean, cipher), 0);
            assert.ok(memory.readBytes(cipher, 24).every(byte => byte === 0));
            assert.equal(memory.lbu(cipher - 1), 0x6a);
            assert.equal(memory.lbu(cipher + 24), 0x6a);
            assert.equal(call('sceChnnlsv_driver', initialize, last, 3), invalid);
            assert.equal(call('sceChnnlsv', clean, last), invalid);
            assert.ok(memory.readBytes(last, 20).every(byte => byte === 0x7b));
        });

        it(`accumulates and finalizes PSP savedata authentication tags on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const ctx = 0x08830000, copy = ctx + 0x40, data = copy + 0x40, tag = data + 0x80, key = tag + 0x40;
            const initialize = 0xE7833020, update = 0xF21A1FCA, finish = 0xC4C494F8;
            const user = 'sceChnnlsv', driver = 'sceChnnlsv_driver';
            const vectors = [
                [1, '7e89dc570947b9e99226a1b79087bdd08b8034', 'f8f3f4f685cb4967e39fbba5e3d41771'],
                [3, 'a31f23460e3ccd0c869e7639018773fd13a1e4', 'fcc6ef944ac805244d63206f4a7b65e5'],
                [5, '9c7941c67fc72af36efbcbdad225c4d59646fc', '4a39ec6d92f6e7c7154f176a01ac9c32'],
            ] as const;
            memory.writeUint8Array(key, Uint8Array.from({length: 16}, (_, index) => index));
            for (const [mode, payload, expected] of vectors) {
                memory.memset(data, 0, 48);
                memory.writeUint8Array(data, Buffer.from('101112131415161718191a1b1c1d1e1f' + payload, 'hex'));
                assert.equal(call(user, initialize, ctx, mode), 0);
                assert.equal(call(driver, update, ctx, 0, 0), 0);
                assert.equal(call(driver, update, ctx, data, 1), 0);
                assert.equal(memory.lbu(ctx + 20), 0x10);
                assert.equal(memory.lwu(ctx + 36), 1);
                assert.equal(call(user, update, ctx, data + 1, 16), 0);
                assert.ok(memory.readBytes(ctx + 4, 16).some(byte => byte !== 0));
                assert.equal(memory.lbu(ctx + 20), memory.lbu(data + 16));
                memory.copy(ctx, copy, 40);
                assert.equal(call(driver, update, copy, data + 17, 7), 0);
                assert.equal(call(user, update, copy, data + 24, 24), 0);
                assert.equal(call(user, finish, copy, tag, mode === 1 ? 0 : key), 0);
                assert.equal(Buffer.from(memory.readBytes(tag, 16)).toString('hex'), expected);
                assert.ok(memory.readBytes(copy, 40).every(byte => byte === 0));
                assert.equal(memory.lwu(ctx), mode);
            }

            // These tags come from the original whole-buffer SFO implementation with virtual fuses.
            const fused = [[2, 'd7244a9c310d91744c83c055f06092d2'], [4, '1ec7f7b4b62107a833e185db1aedf7cc'],
                [6, 'f5af3247c2544177e4a104600f4a8a48']] as const;
            memory.writeUint8Array(data, Uint8Array.from({length: 48}, (_, index) => index));
            for (const [mode, expected] of fused) {
                assert.equal(call(driver, initialize, ctx, mode), 0);
                assert.equal(call(user, update, ctx, data, 48), 0);
                assert.equal(call(driver, finish, ctx, tag, 0), 0);
                assert.equal(Buffer.from(memory.readBytes(tag, 16)).toString('hex'), expected);
            }

            memory.sw(ctx + 36, 17);
            assert.equal(call(user, update, ctx, data, 1), 0xfffffbfe);
            assert.equal(call(user, finish, ctx, tag, 0), 0xfffffbfe);
            assert.equal(call(driver, finish, ctx, 0, 0), 0xfffffefd);

            const largeInput = data + 0x1000;
            for (const size of [0, 0x829]) {
                const bytes = Uint8Array.from({length: size}, (_, index) => index & 0xff);
                memory.writeUint8Array(largeInput, bytes);
                assert.equal(call(user, initialize, ctx, 1), 0);
                assert.equal(call(driver, update, ctx, largeInput, size), 0);
                assert.equal(call(user, finish, ctx, tag, 0), 0);
                assert.equal(Buffer.from(memory.readBytes(tag, 16)).toString('hex'), Buffer.from(kirkCmac(bytes, 3)).toString('hex'));
            }
        });

        it(`advances PSP savedata cipher records across calls on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const ctx = 0x08830000, copy = ctx + 0x40, iv = copy + 0x40, key = iv + 0x20, data = key + 0x40;
            const user = 'sceChnnlsv', driver = 'sceChnnlsv_driver';
            const create = 0xABFDFC8B, crypt = 0x850A7FA1;
            const vectors = [
                [1, '7e89dc570947b9e99226a1b79087bdd08b8034'],
                [3, 'a31f23460e3ccd0c869e7639018773fd13a1e4'],
                [5, '9c7941c67fc72af36efbcbdad225c4d59646fc'],
            ] as const;
            const originalIv = Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex');
            memory.writeUint8Array(key, Uint8Array.from({length: 16}, (_, index) => index));
            for (const [mode, payload] of vectors) {
                memory.writeUint8Array(iv, originalIv);
                memory.memset(data, 0, 32);
                memory.writeUint8Array(data, Buffer.from(payload, 'hex'));
                assert.equal(call(user, create, ctx, mode, 2, iv, mode === 1 ? 0 : key), 0);
                assert.equal(memory.lwu(ctx + 4), 1);
                assert.equal(call(driver, crypt, ctx, 0, 0), 0);
                assert.equal(call(driver, crypt, ctx, data, 17), 0xfffffbff);
                assert.equal(memory.lwu(ctx + 4), 1);
                assert.equal(call(driver, crypt, ctx, data, 16), 0);
                memory.copy(ctx, copy, 24);
                assert.equal(call(user, crypt, copy, data + 16, 16), 0);
                assert.equal(memory.lwu(copy + 4), 3);
                assert.equal(Buffer.from(memory.readBytes(data, payload.length / 2)).toString(), 'PSP savedata bytes!');
                assert.ok(memory.readBytes(iv, 16).every((byte, index) => byte === originalIv[index]));
            }

            const bytes = Uint8Array.from({length: 0x830}, (_, index) => index & 0xff);
            for (const mode of [1, 2, 3, 4, 5, 6]) {
                memory.writeUint8Array(data, bytes);
                assert.equal(call(driver, create, ctx, mode, 1, iv, key), 0);
                assert.equal(call(user, crypt, ctx, data, bytes.length), 0);
                assert.ok(memory.readBytes(data, bytes.length).some((byte, index) => byte !== bytes[index]));
                assert.equal(call(driver, create, copy, mode, 2, iv, key), 0);
                assert.equal(call(driver, crypt, copy, data, 16), 0);
                assert.equal(call(user, crypt, copy, data + 16, bytes.length - 16), 0);
                assert.ok(memory.readBytes(data, bytes.length).every((byte, index) => byte === bytes[index]));
                assert.equal(memory.lwu(copy + 4), 1 + bytes.length / 16);
                assert.equal(call(user, 0x21BE78B4, copy), 0);
                assert.ok(memory.readBytes(copy, 24).every(byte => byte === 0));
            }
        });

        it(`reads the same NP environment through user and kernel SysMem imports on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const input = 0x08830000, output = input + 0x100;
            const user = 'SysMemUserForUser', kernel = 'SysMemForKernel';
            memory.memset(output, 0x71, 10);
            assert.equal(call(user, 0x945E45DA, output), 0);
            assert.equal(memory.readStringz(output), 'np');
            assert.equal(memory.lbu(output + 9), 0x71);
            memory.getPointerStream(input, 16)!.writeStringz('test-env-long');
            assert.equal(call(kernel, 0xA03CB480, input), 0);
            assert.equal(call(kernel, 0xC5A01FE3, output), 0);
            assert.equal(memory.readStringz(output), 'test-env');
            assert.equal(memory.lbu(output + 8), 0);
            assert.equal(memory.lbu(output + 9), 0x71);
            assert.equal(call(kernel, 0x60AD6915, 0), SceKernelErrors.ERROR_INVALID_POINTER);
            assert.equal(call(user, 0x945E45DA, output), 0);
            assert.equal(memory.readStringz(output), 'test-env');
            assert.equal(call(kernel, 0x7FF2F35A, 0), SceKernelErrors.ERROR_INVALID_POINTER);
        });

        it(`returns the raw DEFLATE cursor and gzip CRC on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x1000, result = src + 0x2000;
            const payload = Buffer.from('123456789');
            for (const raw of [deflateRawSync(payload), deflateRawSync(payload, {level: 0})]) {
                memory.getPointerU8Array(src, raw.length + 4).set(Buffer.concat([raw, Buffer.alloc(4, 0xFF)]));
                assert.equal(kernel(0xE8DB3CE6, dst, payload.length, src, result), payload.length);
                assert.equal(memory.lwu(result), src + raw.length);
                assert.equal(memory.getPointerU8Array(dst, payload.length).join(), payload.join());
                assert.equal(kernel(0xE8DB3CE6, dst, payload.length - 1, src, result), SceKernelErrors.ERROR_ERROR);
                assert.equal(memory.lwu(result), src + raw.length);
            }
            const gzip = gzipSync(payload);
            memory.getPointerU8Array(src, gzip.length).set(gzip);
            assert.equal(kernel(0x78934841, dst, payload.length, src, result), payload.length);
            assert.equal(memory.lwu(result), 0xCBF43926);
        });

        it(`uses the current hash and cache engines on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x1000;
            memory.getPointerU8Array(src, 3).set([0x61, 0x62, 0x63]);
            assert.equal(kernel(0x840259F1, src, 3, dst), 0);
            assert.equal(Buffer.from(memory.getPointerU8Array(dst, 20)).toString('hex'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
            const ranges: number[][] = [];
            let all = 0;
            const rangeListener = memory.invalidateDataRange.add((start, end) => ranges.push([start, end]));
            const allListener = memory.invalidateDataAll.add(() => { all++; });
            try {
                assert.equal(kernel(0x3EE30821, src | 0x80000000, 64), 0);
                assert.equal(kernel(0xBFA98062, src | 0x80000000, 64), 0);
                assert.equal(ranges.map(range => range.join(':')).join(','), `${src}:${src + 64},${src}:${src + 64}`);
                assert.equal(kernel(0xBFA98062, src + 1, 64), SceKernelErrors.ERROR_KERNEL_NOT_CACHE_ALIGNED);
                assert.equal(kernel(0x79D1C3FA), 0);
                assert.equal(kernel(0xB435DEC5), 0);
                assert.equal(all, 2);
            } finally {
                rangeListener.cancel();
                allListener.cancel();
            }
            assert.equal(kernel(0x920F104A), 0);
        });

        it(`probes resident data cache lines without moving them on the ${backend}`, () => {
            const context = new EmulatorContext();
            context.memory = createMemory();
            const {memory, state, call} = syscallFixture(interpreted, context);
            memory.setDataCacheEnabled(true);
            const load = 0x08900000, prefetch = load + 16;
            // Keep the data in a separate set from the call fixture's import stubs.
            const first = 0x08850400, second = first + 0x2000, third = second + 0x2000;
            [0x8c820000, 0x03e00008, 0].forEach((word, i) => memory.sw(load + i * 4, word));
            [0xbc9e0000, 0x03e00008, 0].forEach((word, i) => memory.sw(prefetch + i * 4, word));
            const execute = (entry: number, address: number) => {
                state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                state.setPC(entry);
                state.setGPR(4, address);
                CpuExecutor.executeAtPCAsync(state);
            };
            const probe = (address: number, library = 'UtilsForUser') => call(library, 0x80001C4C, address);

            assert.equal(probe(first), 0);
            assert.equal(probe(first), 0);
            assert.equal(probe(0), 0);
            execute(load, first | 0x40000000);
            execute(prefetch, first | 0x40000000);
            assert.equal(probe(first), 0);
            execute(load, first);
            execute(load, second);
            assert.equal(probe(second + 63), 1);
            assert.equal(probe((first | 0x80000000) >>> 0, 'UtilsForKernel'), 0);
            assert.equal(probe(first, 'UtilsForKernel'), 1);
            execute(prefetch, third);
            assert.equal(probe(first), 0);
            assert.equal(probe(second), 1);
            assert.equal(probe(third), 1);

            assert.equal(call('UtilsForUser', 0x3EE30821, third, 64), 0);
            assert.equal(probe(third), 1);
            assert.equal(call('UtilsForKernel', 0xBFA98062, (third | 0x80000000) >>> 0, 64), 0);
            assert.equal(probe(third), 0);
            memory.setDataCacheEnabled(false);
            execute(load, third);
            assert.equal(probe(second), 0);
            assert.equal(probe(third), 0);
        });

        it(`dispatches and releases guest RTC hooks on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const user = (nid: number, ...args: number[]) => call('UtilsForUser', nid, ...args);
            const input = 0x08820000, output = input + 0x200;
            const clock = input, store = input + 0x40;
            [0x03801025, 0x03e00008, 0].forEach((word, i) => memory.sw(clock + 4 * i, word));
            [0xac9c0000, 0x24020003, 0x03e00008, 0].forEach((word, i) => memory.sw(store + 4 * i, word));
            assert.equal(user(0xBDBFCA89, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
            state.setGPR(28, 0x12345678);
            assert.equal(kernel(0x23A0C5BA, clock, store, store, store), 0);
            assert.equal(kernel(0x23A0C5BA, clock + 1, store, store, store), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            state.setGPR(28, 0x33333333);
            assert.equal(user(0x91E4F6A7), 0x12345678);
            for (const nid of [0x27CC57F0, 0x71EC4271, 0xBDBFCA89]) {
                memory.sw(output, -1);
                assert.equal(user(nid, output, 0), 3);
                assert.equal(memory.lwu(output), 0x12345678);
            }
            assert.equal(state.getGPR(28) >>> 0, 0x33333333);
            assert.equal(kernel(0x41887EF4), 0);
            assert.equal(user(0xBDBFCA89, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
            assert.ok(user(0x27CC57F0, 0) > 0);
        });
    }
});

describe('PSP FPU helper exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`uses floating-point argument registers and the caller's FPU controls on the ${backend}`, () => {
            const {state, call} = syscallFixture(interpreted);
            const fpu = (nid: number, ...args: number[]) => call('sceFpu', nid, ...args);
            for (const [value, expected] of [[1.5, 2], [-1.5, -1], [1.49, 1], [-1.51, -2], [Infinity, 0x7fffffff],
                [-Infinity, -0x80000000], [NaN, 0]]) {
                state.fpr[12] = value;
                assert.equal(fpu(0x3AF6984A, 0x42c80000) | 0, expected);
            }
            state.fcr31 = 0x01800903;
            assert.equal(fpu(0x6CF7A73F), 0x01800003);
            assert.equal(fpu(0xB9EEFCEA, 0x0081fffd), 0x01800003);
            assert.equal(fpu(0x6CF7A73F), 0x00800001);
            assert.equal(state.fcr31, 0x00800901);
            assert.equal(fpu(0xB9EEFCEA, 0), 0x00800001);
            assert.equal(state.fcr31, 0x900);
        });
    }
});

describe('PSP SystemCtrl utilities', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`shares ARK and SE configuration records between firmware libraries on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = 'SystemCtrlForKernel', user = 'SystemCtrlForUser', ark = 'ArkCtrl';
            const input = 0x08830000, output = input + 0x200;
            const getArk = 0xB00B1E55, setArk = 0x6EAFC03D, getSe = 0x16C3B7EE, setSe = 0x1DDDAD0C;
            const arkAddress = call(ark, getArk, 0);
            assert.ok(arkAddress >= 0x88000000);
            assert.equal(memory.lwu(arkAddress), getArk);
            assert.equal(call(kernel, getArk, input), arkAddress);
            assert.equal(memory.lbu(input + 144), 4);
            memory.getPointerStream(input + 124, 20)!.writeStringz('MENU.PBP');
            assert.equal(call(ark, setArk, input), 0);
            assert.equal(call(ark, setArk, 0), 0xffffffff);
            memory.memset(output, 0x59, 149);
            assert.equal(call(user, getArk, output), arkAddress);
            assert.equal(memory.readStringz(output + 124), 'MENU.PBP');
            assert.equal(memory.lbu(output + 148), 0x59);

            const seAddress = call(kernel, 0xD67E7551);
            assert.ok(seAddress >= 0x88000000 && seAddress !== arkAddress);
            assert.equal(memory.lwu(seAddress), getArk);
            memory.memset(input, 0x21, 34);
            assert.equal(call(user, setSe, input), 0);
            assert.equal(call(kernel, setSe, 0), 0xffffffff);
            memory.memset(output, 0x3e, 37);
            assert.equal(call(user, getSe, output), seAddress);
            assert.ok(memory.readBytes(output, 34).every(byte => byte === 0x21));
            assert.equal(memory.lhu(output + 34), 0);
            assert.equal(memory.lbu(output + 36), 0x3e);
        });

        it(`recognizes the active ARK launcher from its configured path on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const runningLauncher = () => call('ArkCtrl', 0x65C8280F);
            const config = 0x08830000;
            assert.equal(runningLauncher(), 0);

            context.executablePath = 'ms0:/PSP/SAVEDATA/ARK_01234/VBOOT.PBP';
            assert.equal(runningLauncher(), 1);
            context.executablePath = 'ms0:/PSP/GAME/other/VBOOT.PBP';
            assert.equal(runningLauncher(), 0);

            assert.ok(call('ArkCtrl', 0xB00B1E55, config));
            const installPath = 'ef0:/PSP/SAVEDATA/ARK/';
            memory.getPointerStream(config + 4, 108)!.writeStringz(installPath);
            memory.getPointerStream(config + 124, 20)!.writeStringz('MENU.PBP');
            assert.equal(call('ArkCtrl', 0x6EAFC03D, config), 0);
            context.executablePath = installPath + 'VBOOT.PBP';
            assert.equal(runningLauncher(), 0);
            context.executablePath = installPath + 'MENU.PBP';
            assert.equal(runningLauncher(), 1);
            context.executablePath = installPath + 'menu.pbp';
            assert.equal(runningLauncher(), 0);
        });

        it(`stores the boot mode and bounded UMD path across SystemCtrl libraries on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = 'SystemCtrlForKernel', user = 'SystemCtrlForUser';
            const getMode = 0x70B92B45, setMode = 0xBC939DC1, getDisc = 0xBA21998E, setDisc = 0x5A35C948;
            assert.equal(call(kernel, getMode), 0);
            assert.equal(call(user, setMode, 0x103), 0);
            assert.equal(call(kernel, getMode), 3);
            const path = 0x08830000;
            const stable = call(kernel, getDisc);
            assert.ok(stable >= 0x88000000);
            memory.getPointerStream(path, 300)!.writeStringz('ms0:/ISO/' + 'A'.repeat(270));
            assert.equal(call(user, setDisc, path), 0);
            assert.equal(call(user, getDisc), stable);
            assert.equal(memory.readStringz(stable), 'ms0:/ISO/' + 'A'.repeat(246));
            assert.equal(call(kernel, setDisc, stable), 0);
            assert.equal(memory.lbu(stable + 254), 65);
            assert.equal(memory.lbu(stable + 255), 0);
            assert.equal(call(kernel, setDisc, 0), 0);
            assert.equal(memory.readStringz(stable), '');
        });

        it(`exposes the shared ARK reboot record and its ISO fields on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = 'SystemCtrlForKernel', user = 'SystemCtrlForUser';
            const output = 0x08830000, path = output + 0x300;
            const getReboot = 0x18B687A6, setType = 0x31C6160D, getType = 0xABEF849B;
            assert.equal(call(user, 0xBC939DC1, 0x103), 0);
            memory.getPointerStream(path, 64)!.writeStringz('ms0:/ISO/game.iso');
            assert.equal(call(user, 0x5A35C948, path), 0);
            const isoPath = call(kernel, 0xBA21998E);
            const record = call(kernel, getReboot, 0);
            assert.ok(record >= 0x88000000);
            assert.equal(record + 10, isoPath);
            assert.equal(call(kernel, getType), 0);
            call(user, setType, 0x124);
            assert.equal(call(kernel, getType), 0x24);

            memory.memset(output - 1, 0x4b, 0x242);
            assert.equal(call(kernel, getReboot, output), record);
            assert.equal(memory.lwu(output), 0xB00B1E55);
            assert.equal(memory.lwu(output + 4), 0x5000);
            assert.equal(memory.lbu(output + 8), 3);
            assert.equal(memory.lbu(output + 9), 0x24);
            assert.equal(memory.readStringz(output + 10), 'ms0:/ISO/game.iso');
            assert.equal(memory.lwu(output + 0x23c), 0);
            assert.equal(memory.lbu(output - 1), 0x4b);
            assert.equal(memory.lbu(output + 0x240), 0x4b);
            memory.sb(record + 8, 7);
            memory.sb(record + 9, 0x40);
            assert.equal(call(user, 0x70B92B45), 7);
            assert.equal(call(user, getType), 0x40);
            assert.equal(call(kernel, getReboot, 2), 0);
        });

        it(`finds guest threads, flushes both caches and owns kernel allocations on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memoryManager, threadManager} = emulator.context;
                const thread = threadManager.create('SystemCtrl caller', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const kernel = (nid: number, ...args: number[]) => call('SystemCtrlForKernel', nid, ...args);
                const name = 0x08830000, code = name + 0x100;
                memory.sw(code, 0x03e00008);
                memory.sw(code + 4, 0);
                memory.getPointerStream(name)!.writeStringz('SystemCtrl target');
                const targetId = call('ThreadManForUser', 0x446D8DE6, name, code, 0x20, 0x1000, 0, 0);
                assert.ok(targetId > 0 && targetId < 0x80000000);
                assert.equal(kernel(0x23833651, name), targetId);
                assert.equal(kernel(0x23833651, 0), 0xffffffff);
                assert.equal(call('ThreadManForUser', 0x9FA03CD3, targetId), 0);
                assert.equal(kernel(0x23833651, name), 0xffffffff);

                const cached = state.getFunction(code), revision = cached.revision;
                let flushed = 0;
                const observer = memory.invalidateDataAll.add(() => { flushed++; });
                try {
                    assert.equal(kernel(0x17691875), 0);
                    assert.equal(call('SystemCtrlForUser', 0x17691875), 0);
                    assert.equal(cached.revision, revision + 2);
                    assert.equal(flushed, 2);
                } finally {
                    observer.cancel();
                }

                const partition = memoryManager.kernelPartition;
                const kernelFree = partition.getTotalFreeMemory(), userFree = memoryManager.userPartition.getTotalFreeMemory();
                assert.equal(kernel(0xF9584CAD, 0), 0);
                assert.equal(kernel(0xF9584CAD, 0xffffffff), 0);
                const block = kernel(0xF9584CAD, 0x101);
                assert.ok(partition.contains(block));
                assert.equal(partition.getTotalFreeMemory(), kernelFree - 0x200);
                assert.equal(kernel(0xA65E8BC4, block & 0x1fffffff), 0);
                assert.equal(kernel(0xA65E8BC4, block), 0);
                assert.equal(partition.getTotalFreeMemory(), kernelFree);
                const userBlock = call('SysclibForUser', 0x4C0FE24C, 0x100);
                assert.equal(memoryManager.userPartition.getTotalFreeMemory(), userFree - 0x100);
                assert.equal(kernel(0xA65E8BC4, userBlock), 0);
                assert.equal(memoryManager.userPartition.getTotalFreeMemory(), userFree);
            } finally {
                emulator.stop();
            }
        });

        it(`decompresses raw LZ4 blocks and reports the input cursor on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const input = 0x08830000, output = input + 0x100;
            const decode = (source: number, size: number) => call('SystemCtrlForKernel', 0x16100529, source, output, size) | 0;
            const compressed = Uint8Array.of(0x45, 65, 66, 67, 68, 4, 0, 0x50, 116, 97, 105, 108, 33);
            memory.writeUint8Array(input, compressed);
            memory.memset(output - 1, 0xA5, 64);
            assert.equal(decode(input, 18), compressed.length);
            assert.equal(memory.getPointerStream(output, 18)!.readString(18), 'ABCDABCDABCDAtail!');
            assert.equal(memory.lbu(output - 1), 0xA5);
            assert.equal(memory.lbu(output + 18), 0xA5);

            memory.writeUint8Array(input, Uint8Array.of(0xF0, 5, ...new Uint8Array(20).fill(0x52)));
            assert.equal(decode(input, 20), 22);
            assert.equal(memory.getPointerStream(output, 20)!.readString(20), 'R'.repeat(20));
            assert.ok(decode(input, 19) < 0);
            memory.writeUint8Array(input, compressed);
            memory.writeInt8(input + 5, 0);
            assert.ok(decode(input, 18) < 0);
            assert.equal(memory.getPointerStream(output, 20)!.readString(20), 'R'.repeat(20));
            assert.ok(decode(0, 18) < 0);
        });

        it(`decompresses miniLZO streams through both SystemCtrl libraries on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const input = 0x08830000, length = input + 0x100, output = input + 0x200;
            const decode = (library: string, size: number, destination = output) =>
                call(library, 0x76C382FF, input, size, destination, length, 0) | 0;
            // Produced by miniLZO 2.10 from a sector with repeating eight-byte runs.
            const sector = Buffer.from('06000000000000000001c10002c10003c10004c10005c10006c10007c10008c10009c1000ac1000bc1000cc1000dc1000ec1000fc000200000000000000052fc0100020d0d0d0d0e0e0e0e0e0e0e0e0f0f0f0f0f0f0f0f110000', 'hex');
            memory.writeUint8Array(input, sector);
            for (const library of ['SystemCtrlForKernel', 'SystemCtrlForUser']) {
                memory.sw(length, 0);
                memory.memset(output - 1, 0xa5, 2050);
                assert.equal(decode(library, sector.length), 0);
                assert.equal(memory.lwu(length), 2048);
                assert.ok(memory.readBytes(output, 2048).every((byte, index) => byte === (index >>> 3) % 16));
                assert.equal(memory.lbu(output - 1), 0xa5);
                assert.equal(memory.lbu(output + 2048), 0xa5);
            }

            const decodeKernel = (size: number, destination?: number) => decode('SystemCtrlForKernel', size, destination);
            memory.memset(output, 0xa5, 2048);
            memory.sb(input + sector.length, 0);
            assert.equal(decodeKernel(sector.length + 1), -8);
            assert.equal(decodeKernel(sector.length - 1), -4);
            assert.ok(memory.readBytes(output, 2048).every(byte => byte === 0xa5));
            assert.equal(memory.lwu(length), 2048);

            const endOfRam = Memory.MAIN_OFFSET + memory.mainRamSize - 2;
            memory.writeUint8Array(input, Buffer.from('14505350110000', 'hex'));
            memory.memset(endOfRam, 0xa5, 2);
            assert.equal(decodeKernel(7, endOfRam), -5);
            assert.equal(memory.lhu(endOfRam), 0xa5a5);
            assert.equal(memory.lwu(length), 2048);
            assert.equal(decodeKernel(7), 0);
            assert.equal(memory.lwu(length), 3);
            assert.equal(memory.getPointerStream(output, 3)!.readString(3), 'PSP');

            memory.writeUint8Array(input, Buffer.from('110000', 'hex'));
            assert.equal(decodeKernel(3), 0);
            assert.equal(memory.lwu(length), 0);
            assert.equal(memory.getPointerStream(output, 3)!.readString(3), 'PSP');

            // A 16,382-byte overlapping match followed by a match 16,385 bytes back.
            const longMatches = Buffer.concat([
                Buffer.from('1450535020', 'hex'), Buffer.alloc(64), Buffer.from('1d0000110400110000', 'hex'),
            ]);
            memory.writeUint8Array(input, longMatches);
            assert.equal(decodeKernel(longMatches.length), 0);
            assert.equal(memory.lwu(length), 16388);
            assert.equal(Buffer.from(memory.readBytes(output, 16388)).toString(), 'PS' + 'P'.repeat(16383) + 'PSP');
        });
    }
});
