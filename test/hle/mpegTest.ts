import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {NativeFunction} from "../../src/core/cpu/cpu_core";
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {GpuOpCodes} from "../../src/core/gpu/gpu_opcodes";
import {PrimitiveType} from "../../src/core/gpu/gpu_state";
import {create as createMemory} from "../../src/core/memory";
import {PixelFormat} from "../../src/core/pixelformat";
import {Emulator} from "../../src/emu/emulator";
import {decodeState, encodeState, StateBindings} from "../../src/emu/persistent_state";
import {downloadFileAsync, waitAsync} from "../../src/global/async";
import {CpuBreakException, Microtask, PromiseFast} from "../../src/global/utils";
import {OpenH264Decoder} from "../../src/core/openh264";
import {PsmfProgramReader, PsmfVideoReader, readPsmfHeader} from "../../src/format/psmf";
import {ElfPspModuleInfo, PspElfLoader} from "../../src/hle/elf_psp";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {writeAvcYCbCr} from "../../src/hle/module/mpeg_ycbcr";
import {sceMpeg} from "../../src/hle/module/sceMpeg";
import {sceDisplay} from "../../src/hle/module/sceDisplay";
import {assert, describe, it} from "../@microtest";
import {syscallFixture} from './syscallFixture';

describe('MPEG ring buffer', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`delivers zero-delay pictures through a legacy MPEG work area on ${backend}`, async () => {
            const data = await downloadFileAsync('data/pspautotests/tests/video/psmfplayer/test.pmf');
            const header = readPsmfHeader(data, data.byteLength)!;
            const reader = new PsmfVideoReader(new PsmfProgramReader(header.size,
                async (offset, size) => data.slice(header.offset + offset, header.offset + offset + size)), header.video[0].id);
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Legacy MPEG timing', 0, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const library = new PspElfLoader(memory, memoryManager, moduleManager, thread.state.syscallManager);
                library.moduleInfo = Object.assign(new ElfPspModuleInfo(), {name: 'sceMpeg_library', moduleVersion: 0x0104});
                moduleManager.registerGuestModule(library);
                const mpeg = (nid: number, ...args: number[]) => call('sceMpeg', nid, ...args);
                const work = 0x08830000, ring = work + 0xb3e8, handle = ring + 44, au = handle + 0x40;
                const buffer = au + 0x40, status = buffer + 4, frame = 0x08900000;
                threadManager.dispatchEnabled = false;
                assert.equal(mpeg(0x37295ED8, ring, 4, 0x08850000, mpeg(0xD7A29F46, 4), 0, 0), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, 0xb3db, ring, 512, 0, 0), 0);
                threadManager.dispatchEnabled = true;
                const video = mpeg(0x42560F23, handle, 0, 0);
                const module = moduleManager.getByName('sceMpeg').getInstance(sceMpeg)!;
                const session = module['getMpeg'](handle)!;
                assert.equal(session.videoCodec, undefined);
                const track = session.streams.get(video)!;
                const unit = (await reader.nextFrame())!;
                const decode = (accessUnit: typeof unit) => {
                    session.units.set(au, {track, unit: accessUnit});
                    memory.sw(au + 20, accessUnit.bytes.length);
                    memory.sw(buffer, frame);
                    mpeg(0x0E3C2E9D, handle, au, 512, buffer, status);
                    assert.ok(thread.waitingPromise);
                    clock.advanceMicroseconds(4000);
                    while (clock.runDue()) { }
                    Microtask.execute();
                    assert.equal(thread.state.V0, 0);
                    return memory.lwu(status);
                };

                session.decoder = await OpenH264Decoder.create();
                assert.equal(decode(unit), 0);
                mpeg(0x4571CC64, handle);
                clock.advanceMicroseconds(2000);
                while (clock.runDue()) { }
                Microtask.execute();

                session.decoder = await OpenH264Decoder.create();
                for (const accessUnit of [unit, (await reader.nextFrame())!, (await reader.nextFrame())!]) {
                    const bytes = accessUnit.bytes.slice();
                    const sei = bytes.findIndex((byte, i) => byte === 6 && bytes[i - 1] === 1 && bytes[i + 1] === 1);
                    assert.ok(sei >= 0);
                    assert.equal(bytes[sei + 4] & 0xfc, 8);
                    bytes[sei + 4] &= 3;
                    assert.equal(decode({...accessUnit, bytes}), 1);
                }
                assert.equal(mpeg(0x740FCCD1, handle, 512, buffer, status), 0);
                assert.equal(memory.lwu(status), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reports the distance between MPEG packet heads across a ring wrap on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG cursor query', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const mpeg = (nid: number, ...args: number[]) => call('sceMpeg', nid, ...args);
                const handle = 0x08830000, ring = handle + 0x100, data = ring + 0x1000, work = 0x08900000;
                const result = handle + 0x200, callback = result + 0x100, au = callback + 0x100;
                memory.sw(callback, 0x03e00008); // jr ra
                memory.sw(callback + 4, 0x00a01021); // addu v0, a1, zero
                assert.equal(mpeg(0x37295ED8, ring, 2, data, mpeg(0xD7A29F46, 2), callback, 0), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, sceMpeg.MPEG_MEMSIZE, ring, 512, 0, 0), 0);
                const video = mpeg(0x42560F23, handle, 0, 0);
                const audio = mpeg(0x42560F23, handle, 1, 0);
                const query = () => mpeg(0xC2F02CDD, handle, video, audio, result);
                const pes = (id: number, payload: number[]) => [0, 0, 1, id, 0, payload.length + 3, 0x80, 0, 0, ...payload];
                const slice = [0, 0, 1, 0x65, 0x80, 0x22];
                const picture = pes(0xe0, [...slice, 0, 0, 1, 0x09, 0xf0, ...slice]);
                const sound = pes(0xbd, [0, 0, 0, 0, 0x0f, 0xd0, ...Array(14).fill(0)]);
                const put = (sector: number, ...content: number[]) => {
                    const bytes = memory.getPointerU8Array(data + sector * 2048, 2048);
                    bytes.fill(0xff);
                    bytes.set(content);
                    mpeg(0xB240A59E, ring, 1, 1);
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    assert.equal(state.V0, 1);
                };

                memory.sw(result, 0xA5A5A5A5);
                assert.equal(mpeg(0xC2F02CDD, handle, 0, audio, result), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(mpeg(0xC2F02CDD, handle, video, audio, result + 1), SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
                assert.equal(query(), SceKernelErrors.ERROR_MPEG_NO_DATA);
                put(0, ...picture);
                assert.equal(query(), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(memory.lwu(result), 0xA5A5A5A5);
                put(1, ...sound);
                assert.equal(query(), 0);
                assert.equal(memory.lw(result), -1);
                assert.equal(query(), 0);
                assert.equal(memory.lw(result), -1);

                assert.equal(mpeg(0x500F0429, handle, video), 0);
                assert.equal(query(), SceKernelErrors.ERROR_MPEG_NO_DATA);
                put(0, ...picture);
                assert.equal(query(), 0);
                assert.equal(memory.lw(result), 1);
                assert.equal(mpeg(0xE1CE83A7, handle, audio, au, 0), 0);
                assert.equal(query(), SceKernelErrors.ERROR_MPEG_NO_DATA);

                assert.equal(mpeg(0x707B7629, handle), 0);
                put(0, ...picture, ...sound);
                assert.equal(query(), 0);
                assert.equal(memory.lw(result), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`advances AVC to the selected recovery packet on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG recovery point', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const mpeg = (nid: number, ...args: number[]) => call('sceMpeg', nid, ...args);
                const handle = 0x08830000, ring = handle + 0x100, data = ring + 0x1000, work = 0x08900000;
                const callback = handle + 0x200, au = callback + 0x100;
                memory.sw(callback, 0x03e00008); // jr ra
                memory.sw(callback + 4, 0x00a01021); // addu v0, a1, zero
                assert.equal(mpeg(0x37295ED8, ring, 2, data, mpeg(0xD7A29F46, 2), callback, 0), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, sceMpeg.MPEG_MEMSIZE, ring, 512, 0, 0), 0);
                const video = mpeg(0x42560F23, handle, 0, 0);
                const audio = mpeg(0x42560F23, handle, 1, 0);
                const advance = () => mpeg(0x3C37A7A6, handle, video);
                const picture = (pts: number, singleFrame = false) => {
                    const slice = [0, 0, 1, 0x65, 0x80, pts];
                    const payload = singleFrame ? slice : [...slice, 0, 0, 1, 0x09, 0xf0, ...slice];
                    return [0, 0, 1, 0xe0, 0, payload.length + 8, 0x80, 0x80, 5, 0x21, 0, 1, 0, pts * 2 + 1, ...payload];
                };
                const marker = (channel: number) => [0, 0, 1, 0xbf, 0, 3, 1, 0xe0 + channel, 0];
                const put = (sector: number, content: number[]) => {
                    const bytes = memory.getPointerU8Array(data + sector * 2048, 2048);
                    bytes.fill(0xff);
                    bytes.set(content);
                    mpeg(0xB240A59E, ring, 1, 1);
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    assert.equal(state.V0, 1);
                };

                assert.equal(mpeg(0x3C37A7A6, handle, audio), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(mpeg(0x591A4AA2, handle, audio), 0);
                memory.sw(video + 16, 3);
                memory.sw(video + 44, 99);
                memory.sw(video + 48, 0x84);
                assert.equal(advance(), SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA);
                assert.equal(memory.lwu(video + 16), 0x7fff);
                assert.equal(memory.lwu(video + 44), 0);
                assert.equal(memory.lwu(video + 48), 0x80);

                put(0, [...picture(10), ...marker(1)]);
                assert.equal(mpeg(0xFE246728, handle, video, au, 0), 0);
                assert.equal(memory.lwu(au + 4), 10);
                assert.equal(advance(), SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA);
                assert.equal(mpeg(0xFE246728, handle, video, au + 0x20, 0), SceKernelErrors.ERROR_MPEG_NO_DATA);

                put(1, [...picture(20), ...marker(0)]);
                assert.equal(advance(), 0);
                assert.equal(advance(), 0);
                put(0, picture(30));
                // This fixture disables delayed guest calls. The first call fills the prefetch slot.
                assert.equal(mpeg(0xFE246728, handle, video, au + 0x40, 0), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(mpeg(0xFE246728, handle, video, au + 0x40, 0), 0);
                assert.equal(memory.lwu(au + 0x44), 30);
                assert.equal(advance(), SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA);

                // This put prefetches an old frame and reads the marker while locating its end.
                put(1, [...picture(40, true), ...marker(0), ...picture(50)]);
                assert.equal(advance(), 0);
                assert.equal(mpeg(0xFE246728, handle, video, au + 0x60, 0), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(mpeg(0xFE246728, handle, video, au + 0x60, 0), 0);
                assert.equal(memory.lwu(au + 0x64), 50);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`copies pending AVC PES payloads without consuming the stream on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG packet peek', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const mpeg = (nid: number, ...args: number[]) => call('sceMpeg', nid, ...args);
                const handle = 0x08830000, ring = handle + 0x100, data = ring + 0x1000, work = 0x08900000;
                const callback = handle + 0x200, au = callback + 0x100, header = data + 0x2000;
                const output = header + 0x1000, scratch = output + 0x1000;
                memory.sw(callback, 0x03e00008); // jr ra
                memory.sw(callback + 4, 0x00a01021); // addu v0, a1, zero
                assert.equal(mpeg(0x37295ED8, ring, 2, data, mpeg(0xD7A29F46, 2), callback, 0), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, sceMpeg.MPEG_MEMSIZE, ring, 512, 0, 0), 0);
                const setVersion = (version: string) => {
                    memory.writeUint8Array(header, new TextEncoder().encode('PSMF' + version));
                    const sizes = memory.getPointerDataView(header + 8, 8);
                    sizes.setUint32(0, 2048);
                    sizes.setUint32(4, 4096);
                    assert.equal(mpeg(0x21FF80E4, handle, header, au), 0);
                };
                setVersion('0015');
                const video = mpeg(0x42560F23, handle, 0, 0);
                const peek = (index: number) => mpeg(0xB27711A8, handle, video, index, output);
                const slice = (value: number) => [0, 0, 1, 0x65, 0x80, value, ...Array(9).fill(0x99), 0xff, 0x11, 0];
                const packet = (pts: number) => {
                    const payload = slice(pts);
                    return [0, 0, 1, 0xe0, 0, payload.length + 8, 0x80, 0x80, 5, 0x21, 0, 1, 0, pts * 2 + 1, ...payload];
                };
                const put = (sector: number, content: number[]) => {
                    const bytes = memory.getPointerU8Array(data + sector * 2048, 2048);
                    bytes.fill(0xff);
                    bytes.set(content);
                    mpeg(0xB240A59E, ring, 1, 1);
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    assert.equal(state.V0, 1);
                };

                memory.memset(output - 1, 0x78, 2058);
                assert.equal(mpeg(0xB27711A8, handle, video + 1, 0, output), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(peek(0), SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA);
                assert.equal(memory.lbu(output), 0x78);
                put(0, [...packet(10), ...packet(20)]);
                put(1, packet(30));
                assert.equal(peek(2), 0);
                assert.equal(memory.lwu(output), 0);
                assert.equal(memory.lwu(output + 4), 0);
                const expected = slice(30);
                assert.ok(memory.readBytes(output + 8, expected.length).every((byte, index) => byte === expected[index]));
                assert.equal(memory.lbu(output + 26), 0x78);
                assert.equal(peek(3), SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA);
                setVersion('0012');
                assert.equal(peek(2), 0);
                assert.equal(memory.lbu(output + 23), 0x7f);
                assert.equal(mpeg(0xFE246728, handle, video, au, 0), 0);
                assert.equal(memory.lwu(au + 4), 10);

                setVersion('0015');
                memory.memset(scratch, 0x44, 2048);
                memory.sw(video + 12, scratch);
                memory.sw(video + 16, 2);
                memory.sw(video + 44, 17);
                assert.equal(peek(0), 0);
                assert.equal(memory.lwu(output), 2);
                assert.equal(memory.lwu(output + 4), 17);
                assert.equal(memory.lbu(output + 2055), 0x44);
                assert.equal(memory.lbu(output + 2056), 0x78);
                assert.equal(memory.lbu(output - 1), 0x78);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`copies wrapped MPEG private data across ring puts and snapshot restore on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG private data', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const mpeg = (nid: number, ...args: number[]) => call('sceMpeg', nid, ...args);
                const handle = 0x08830000, ring = handle + 0x100, data = ring + 0x1000, work = 0x08900000;
                const callback = handle + 0x200, au = callback + 0x100, output = au + 0x40, es = data + 0x2000;
                memory.sw(callback, 0x03e00008); // jr ra
                memory.sw(callback + 4, 0x00a01021); // addu v0, a1, zero
                assert.equal(mpeg(0x37295ED8, ring, 2, data, mpeg(0xD7A29F46, 2), callback, 0), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, sceMpeg.MPEG_MEMSIZE, ring, 512, 0, 0), 0);
                const stream = mpeg(0x42560F23, handle, 5, 0);
                const read = () => mpeg(0xD4DD6E75, handle, stream, au, output);
                const frame = Uint8Array.from({length: 104}, (_, index) => index ^ 0x73);
                new DataView(frame.buffer).setUint32(0, frame.length - 4);
                frame[13] = 3;
                memory.sw(au + 16, es);
                memory.sb(es + frame.length, 0x39);

                const packet = (payload: Uint8Array, pts?: number) => {
                    const time = pts === undefined ? [] : [0x21, 0, 1, 0, pts * 2 + 1];
                    return [0, 0, 1, 0xbd, 0, payload.length + time.length + 5,
                        0x80, time.length ? 0x80 : 0, time.length, ...time, 0x80, 0, ...payload];
                };
                const put = (sector: number, content: number[]) => {
                    const bytes = memory.getPointerU8Array(data + sector * 2048, 2048);
                    bytes.fill(0xff);
                    bytes.set(content);
                    mpeg(0xB240A59E, ring, 1, 1);
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    assert.equal(state.V0, 1);
                };

                assert.equal(read(), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.ok(stream >= work && stream < work + sceMpeg.MPEG_MEMSIZE);
                const flush = () => mpeg(0x500F0429, handle, stream);
                assert.equal(flush(), 0);
                put(0, [...packet(Uint8Array.of(0xff, 0xff)), ...packet(frame.subarray(0, 2), 17)]);
                assert.equal(read(), 0);
                assert.equal(memory.lwu(au + 4), 17);
                assert.equal(memory.lwu(au + 20), 2);
                assert.equal(memory.lwu(stream + 44), 2);

                const {context} = emulator;
                const module = context.moduleManager.getByName('sceMpeg').getInstance(sceMpeg)!;
                const root = {mpeg: module, memory, avcContexts: context.avcContexts};
                const bindings = new StateBindings(root, {context, invalidateAll: memory.invalidateDataAll,
                    invalidateRange: memory.invalidateDataRange});
                threadManager.clock.leaveIdle();
                const snapshot = encodeState(root, bindings, 'mpeg-private', 0, false);
                assert.equal(flush(), 0);
                memory.sw(au + 4, 0);
                assert.equal(memory.lwu(stream + 44), 0);
                decodeState(snapshot, bindings, 'mpeg-private').restore();
                assert.equal(memory.lwu(au + 4), 17);
                assert.equal(memory.lwu(stream + 44), 2);

                put(1, packet(frame.subarray(2, 41)));
                assert.equal(read(), 0);
                assert.equal(memory.lwu(au + 4), 17);
                assert.equal(memory.lwu(au + 20), 41);
                put(0, packet(frame.subarray(41)));
                assert.equal(read(), 0);
                assert.equal(memory.lwu(au + 20), 104);
                assert.equal(memory.lwu(output), es + 88);
                assert.equal(memory.lwu(stream + 44), 0);
                assert.ok(memory.readBytes(es, frame.length).every((byte, index) => byte === frame[index]));
                assert.equal(memory.lbu(es + frame.length), 0x39);
                assert.equal(read(), SceKernelErrors.ERROR_MPEG_NO_DATA);

                put(1, packet(frame.subarray(0, 2), 25));
                assert.equal(read(), 0);
                assert.equal(memory.lwu(stream + 44), 2);
                assert.equal(flush(), 0);
                assert.equal(memory.lwu(stream + 44), 0);
                assert.equal(memory.lwu(stream + 56), 0);
                put(0, packet(frame, 31));
                assert.equal(read(), 0);
                assert.equal(memory.lwu(au + 4), 31);
                assert.equal(memory.lwu(au + 20), frame.length);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }

    it('queries elementary stream sizes through the PCM, userdata and ATRAC imports', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager, moduleManager} = emulator.context;
            const handle = 0x08810000, es = handle + 8, out = handle + 16;
            const thread = threadManager.create('Stream sizes', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const module = moduleManager.getByName('sceMpeg');
            const mpeg = module.getInstance(sceMpeg)!;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            for (const [nid, size, output] of [[0xC02CF6B5, 320, 320], [0xC45C99CC, 0xa0000, 0xa0000], [0xF8DCB679, 2112, 8192]]) {
                const fn = module.getByNid(nid);
                assert.ok(fn);
                const query = (mpegAddress: number, outputAddress: number) => {
                    thread.state.setGPR(4, mpegAddress);
                    thread.state.setGPR(5, es);
                    thread.state.setGPR(6, outputAddress);
                    fn.call(emulator.context, thread.state);
                    return thread.state.V0 | 0;
                };
                memory.memset(es, 0x5a, 16);
                assert.equal(query(0, out), -1);
                assert.equal(query(handle, 0), -1);
                assert.equal(query(handle, out + 1), -1);
                assert.equal(memory.lwu(es), 0x5a5a5a5a);
                assert.equal(memory.lwu(out), 0x5a5a5a5a);
                assert.equal(query(handle, out), 0);
                assert.equal(memory.lwu(es), size);
                assert.equal(memory.lwu(out), output);
                assert.equal(memory.lwu(es + 4), 0x5a5a5a5a);
                assert.equal(memory.lwu(out + 4), 0x5a5a5a5a);
            }
        } finally {
            emulator.stop();
        }
    });

    it('keeps the handle immediately following a 1.04 MPEG work area and ring intact', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const work = 0x08820000, address = work + 0xb3e8, handle = address + 44;
            const thread = threadManager.create('Legacy MPEG', 0x08810000, 0x20);
            threadManager.dispatchEnabled = false;
            const mpeg = new sceMpeg(emulator.context);
            const library = new PspElfLoader(memory, memoryManager, moduleManager, thread.state.syscallManager);
            library.moduleInfo = Object.assign(new ElfPspModuleInfo(), {name: 'sceMpeg_library', moduleVersion: 0x0104});
            const id = moduleManager.registerGuestModule(library);
            assert.equal(mpeg.sceMpegQueryMemSize(0), 0xb3db);
            thread.state.GP = 0x08812340;
            memory.memset(work + 0xb3db, 0x5a, 0x200);
            const construct = (length: number) => mpeg.sceMpegRingbufferConstruct(memory.getPointerStream(address, length),
                4, 0x08812000, mpeg.sceMpegRingbufferQueryMemSize(4), 0, 0, thread.state);
            assert.equal(construct(44), 0);
            assert.equal(construct(48), 0);
            assert.equal(memory.readUInt32(handle), 0x5a5a5a5a);
            assert.equal(mpeg.sceMpegCreate(handle, work, 0xb3da, address, 512, 0, 0, thread), SceKernelErrors.ERROR_MPEG_NO_MEMORY);
            assert.equal(mpeg.sceMpegCreate(handle, work, 0xb3db, address, 512, 0, 0, thread), 0);
            assert.equal(memory.readUInt32(work + 0xb3dc), 0x5a5a5a5a);
            assert.equal(memory.readUInt32(handle), work);
            assert.equal(memory.readUInt32(handle + 4), 0x5a5a5a5a);
            assert.ok(mpeg.sceMpegRegistStream(handle, 0, 0) > 0);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(memory.getPointerStream(address, 44)), 4);
            assert.equal(mpeg.sceMpegDelete(handle, thread), 0);
            moduleManager.unregisterGuestModule(id);
            assert.equal(mpeg.sceMpegQueryMemSize(0), 0x10000);
            library.moduleInfo.moduleVersion = 0x0105;
            moduleManager.registerGuestModule(library);
            assert.equal(mpeg.sceMpegQueryMemSize(0), 0x10000);
            assert.equal(construct(44), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(construct(48), 0);
            assert.equal(memory.readUInt32(handle), thread.state.GP);
        } finally {
            emulator.stop();
        }
    });

    it('submits a queued GE clear before decoding into its VRAM target, but leaves RAM decodes alone', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, gpu, threadManager} = emulator.context;
            const handle = 0x08810000, target = 0x04000000;
            const thread = threadManager.create('Movie display', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            const session = mpeg['getMpeg'](handle)!;
            const status = memory.getPointerStream(handle + 4, 4)!;
            const frame = {width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255)};
            let clears = 0;
            gpu.state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            gpu.state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            gpu.state.data[GpuOpCodes.CLEAR] = 0x701;
            gpu.queueBatch(gpu.drawBuffer.createBatch(gpu.state, PrimitiveType.Sprites));
            gpu.onDrawBatches.add(() => {
                clears++;
                memory.sw(target, 0);
                gpu.sync();
            });
            assert.equal(mpeg['outputVideo'](session, frame, handle + 16, 512, status), 0);
            assert.equal(clears, 0);
            assert.equal(mpeg['outputVideo'](session, frame, target, 512, status), 0);
            gpu.finishRenderTargetWrites();
            assert.equal(clears, 1);
            assert.equal(memory.readUInt32(target), 0xff030201);
        } finally {
            emulator.stop();
        }
    });

    it('publishes each decoded picture to the GE even when there is no subtitle draw', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000;
            const thread = threadManager.create('Movie display', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            const session = mpeg['getMpeg'](handle)!;
            const status = memory.getPointerStream(handle + 4, 4)!;
            const frame = {width: 2, height: 2, rgba: new Uint8Array(16)};
            for (const [index, address] of [0x04000000, 0x0408c000, 0x44000000].entries()) {
                const base = address & 0x0fffffff;
                memory.memset(base, 0x5a, 2 * 512 * 4);
                memory.takeCpuVramWriteRanges();
                frame.rgba.fill(index + 1);
                assert.equal(mpeg['outputVideo'](session, frame, address, 512, status), 0);
                assert.equal(memory.readUInt32(handle + 4), 1);
                assert.equal(memory.readUInt8(base + 2048), index + 1);
                assert.equal(memory.readUInt8(base + 8), 0x5a);
                assert.ok(memory.cpuVramWritesCover(base, 8));
                assert.ok(memory.cpuVramWritesCover(base + 2048, 8));
                assert.equal(memory.hasCpuVramWrites(base + 8, 2040), false);
            }
            memory.takeCpuVramWriteRanges();
            session.pixelFormat = PixelFormat.RGBA_5650;
            assert.equal(mpeg['outputVideo'](session, undefined, 0x04000000, 512, status), 0);
            assert.equal(memory.takeCpuVramWriteRanges().length, 0);
            frame.rgba.fill(255);
            assert.equal(mpeg['outputVideo'](session, frame, 0x04000000, 512, status), 0);
            assert.equal(memory.readUInt32(0x04000400), 0xffffffff);
            assert.ok(memory.cpuVramWritesCover(0x04000400, 4));
            assert.equal(memory.hasCpuVramWrites(0x04000404, 4), false);
        } finally {
            emulator.stop();
        }
    });

    it('keeps a pending video access unit alive when an alarm tries to release the caller', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, au = handle + 64;
            const thread = threadManager.create('Movie reader', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            const track = mpeg['getMpeg'](handle)!.streams.get(video)!;
            threadManager.dispatchEnabled = true;
            const wait = mpeg.sceMpegGetAvcAu(handle, video, au, null, thread);
            if (typeof wait === 'number') throw new Error('Expected a pending video access unit');
            thread.suspendUntilDone(wait);
            assert.equal(thread.releaseWait(), false);
            track.next = {bytes: new Uint8Array([1, 2, 3]), endOffset: 3, endsPacket: true};
            threadManager.clock.advanceMicroseconds(500);
            while (threadManager.clock.runDue()) {}
            Microtask.execute();
            assert.equal(thread.state.V0, 0);
            assert.equal(memory.readUInt32(au + 20), 3);
        } finally {
            emulator.stop();
        }
    });

    it('completes a warm AVC decode at the guest deadline while another PSP thread stays busy', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.display.pauseHostTimers();
            emulator.controller.pauseHostSampling();
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, au = handle + 64, output = handle + 128;
            const thread = threadManager.create('Busy movie', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            const stream = mpeg.sceMpegRegistStream(handle, 0, 0);
            const session = mpeg['getMpeg'](handle)!;
            const track = session.streams.get(stream)!;
            const frame = {width: 1, height: 1, rgba: new Uint8Array([9, 8, 7, 6])};
            session.decoder = {decode: () => frame, close: () => {}} as unknown as OpenH264Decoder;
            threadManager.dispatchEnabled = true;
            const clock = threadManager.clock;
            clock.leaveIdle();
            const decode = () => {
                session.units.set(au, {track, unit: {bytes: new Uint8Array([1]), endOffset: 1, endsPacket: true}});
                memory.writeInt32(au + 20, 1);
                memory.writeInt32(output, output + 16);
                const wait = mpeg.sceMpegAvcDecode(handle, au, 512, memory.getPointerStream(output, 4),
                    memory.getPointerStream(output + 4, 4), thread);
                if (typeof wait === 'number') throw new Error('Expected a device wait');
                return wait;
            };
            const tick = (us: number) => {
                clock.advanceMicroseconds(us);
                while (clock.runDue()) {}
                Microtask.execute();
            };
            // Bind live PSP resources separately so the snapshot must carry
            // the pending result, its output pointers and both callbacks.
            const root = {clock, wait: undefined as ReturnType<typeof decode> | undefined};
            const bindings = new StateBindings(root, {thread, mpeg, session, ram: memory.getPointerU8Array(handle, 4)!.buffer});
            const wait = root.wait = decode();
            thread.suspendUntilDone(wait);
            assert.equal(thread.releaseWait(), false);
            tick(3009);
            assert.equal(memory.readInt32(output + 4), 0);
            clock.leaveIdle();
            const saved = encodeState(root, bindings, 'avc', 0, false);
            tick(1);
            assert.equal(memory.readInt32(output + 4), 1);
            assert.equal(memory.readInt32(output + 16), 0x06070809);
            assert.ok(wait.promise instanceof PromiseFast && wait.promise.settled);
            memory.writeInt32(output + 4, 0);
            memory.writeInt32(output + 16, 0);
            decodeState(saved, bindings, 'avc').restore();
            tick(1);
            assert.equal(memory.readInt32(output + 4), 1);
            assert.equal(memory.readInt32(output + 16), 0x06070809);
            decode().cancel!();
            tick(3010);
            assert.equal(memory.readInt32(output + 4), 0);
        } finally {
            emulator.stop();
        }
    });

    it('consumes skipped MPEG units with timestamps and resumes decoding on the same stream', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager, moduleManager} = emulator.context;
            const handle = 0x08810000, au = handle + 64;
            const thread = threadManager.create('Stream selection', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const module = moduleManager.getByName('sceMpeg');
            const mpeg = module.getInstance(sceMpeg)!;
            const change = module.getByNid(0x9DCFB7EA);
            assert.ok(change);
            const mode = (id: number, value: number) => {
                thread.state.setGPR(4, handle);
                thread.state.setGPR(5, id);
                thread.state.setGPR(6, value);
                change.call(emulator.context, thread.state);
                return thread.state.V0 >>> 0;
            };
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, 512, 0, 0, thread), 0);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            const session = mpeg['getMpeg'](handle)!;
            memory.writeInt32(video + 48, 0x80);
            assert.equal(mode(video + 1, 1), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
            assert.equal(mode(video, 2), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
            assert.equal(mode(video, 1), 0);
            assert.equal(memory.readUInt32(video + 48), 0x81);
            assert.equal(mpeg.sceMpegFlushAllStream(handle), 0);
            const track = session.streams.get(video)!;
            const read = (pts: number) => {
                track.next = {bytes: new Uint8Array([1, 2, 3]), pts, endOffset: 3, endsPacket: true};
                assert.equal(mpeg.sceMpegGetAvcAu(handle, video, au, null, thread), 0);
                assert.equal(memory.readUInt32(au + 4), pts);
                assert.equal(memory.readUInt32(au + 20), 3);
                assert.equal(track.next, undefined);
            };
            read(90000);
            read(93003);
            assert.equal(session.units.has(au), false);
            assert.equal(mode(video, 0), 0);
            assert.equal(memory.readUInt32(video + 48), 0x80);
            read(96006);
            assert.equal(session.units.get(au)!.unit.pts, 96006);
        } finally {
            emulator.stop();
        }
    });

    it('demuxes both streams from a populated ring before the next host task', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.display.pauseHostTimers();
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, ringAddress = 0x08811000, data = 0x08812000, au = 0x0881b000;
            const thread = threadManager.create('Movie startup', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            const ring = memory.getPointerStream(ringAddress, 48)!;
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 1, data, mpeg.sceMpegRingbufferQueryMemSize(1), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            const audio = mpeg.sceMpegRegistStream(handle, 1, 0);
            const session = mpeg['getMpeg'](handle)!;
            const slice = [0, 0, 1, 0x65, 0x80, 0x55];
            memory.getPointerU8Array(data, 2048)!.set([
                0, 0, 1, 0xbd, 0, 23, 0x80, 0, 0, 0, 0, 0, 0,
                0x0f, 0xd0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8,
                0, 0, 1, 0xe0, 0, 20, 0x80, 0, 0, ...slice, 0, 0, 1, 9, 0xf0, ...slice,
            ]);
            session.addPackets(1);
            threadManager.dispatchEnabled = true;
            const sound = mpeg.sceMpegGetAtracAu(handle, audio, au, null, thread);
            const picture = mpeg.sceMpegGetAvcAu(handle, video, au + 32, null, thread);
            // A busy PSP can reach both deadlines before native promises run.
            threadManager.clock.advanceMicroseconds(500);
            while (threadManager.clock.runDue()) {}
            assert.equal(typeof sound === 'number' ? sound : await sound.promise, 0);
            assert.equal(typeof picture === 'number' ? picture : await picture.promise, 0);
            assert.equal(session.units.get(au)!.unit.bytes.join(), '1,2,3,4,5,6,7,8');
            assert.equal(session.units.get(au + 32)!.unit.bytes.join(), slice.join());
        } finally {
            emulator.stop();
        }
    });

    it('advances to the next vblank while a movie polls the ring without consuming packets', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.display.pauseHostTimers();
            const {memory, threadManager} = emulator.context;
            const thread = threadManager.create('Movie poll', 0x08810000, 0x20);
            threadManager.dispatchEnabled = false;
            const mpeg = new sceMpeg(emulator.context);
            const display = new sceDisplay(emulator.context);
            const address = 0x08811000;
            const ring = memory.getPointerStream(address, 48)!;
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 4, 0x08812000, mpeg.sceMpegRingbufferQueryMemSize(4), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(0x08810000, 0x08820000, sceMpeg.MPEG_MEMSIZE, address, 512, 0, 0, thread), 0);
            // Older ring layouts omit the trailing GP. Read from a nonzero stream position.
            const view = memory.getPointerStream(address - 4, 48)!;
            view.position = 4;
            memory.writeInt32(address + 12, 1);
            const clock = threadManager.clock;
            const start = clock.microseconds;
            const frame = display.sceDisplayGetVcount();
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(view), 3);
            const elapsedCycles = (clock.microseconds - start) / clock.cyclesToMicroseconds(1);
            assert.equal(Math.round(elapsedCycles), 2020 + 150);
            memory.writeInt32(address + 12, 2);
            for (let i = 0; i < 1800; i++) {
                assert.equal(mpeg.sceMpegRingbufferAvailableSize(view), 2);
                if (display.sceDisplayGetVcount() !== frame) break;
            }
            assert.equal(display.sceDisplayGetVcount(), frame + 1);
            assert.equal(view.position, 4);
            assert.equal(memory.readInt32(address + 12), 2);
        } finally {
            emulator.stop();
        }
    });

    it('restores a registered video stream waiting for packets on an empty ring', async () => {
        const freshRuntime = () => {
            const memory = createMemory();
            const emulator = new Emulator(memory);
            emulator.start();
            emulator.display.pauseHostTimers();
            emulator.controller.pauseHostSampling();
            const {context} = emulator;
            const mpeg = new sceMpeg(context);
            const root = {mpeg, memory, avcContexts: context.avcContexts};
            const bindings = new StateBindings(root, {context, invalidateAll: memory.invalidateDataAll,
                invalidateRange: memory.invalidateDataRange});
            const thread = context.threadManager.create('MPEG state', 0x08810000, 0x20);
            thread.manager.dispatchEnabled = false;
            return {emulator, memory, bindings, mpeg, root, thread};
        };
        const original = freshRuntime();
        const restored = freshRuntime();
        try {
            const handle = 0x08810000, work = 0x08820000, ringAddress = 0x08811000;
            const data = 0x08812000, au = 0x0881b000;
            const ring = original.memory.getPointerStream(ringAddress, 48)!;
            const {mpeg, thread} = original;
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 2, data, mpeg.sceMpegRingbufferQueryMemSize(2), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(handle, work, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            assert.ok(video > 0);
            assert.equal(mpeg.sceMpegGetAvcAu(handle, video, au, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);

            // Mirror the emulator's snapshot boundary in both runtimes.
            original.emulator.context.threadManager.clock.leaveIdle();
            const state = encodeState(original.root, original.bindings, 'mpeg', 0, false);
            restored.emulator.context.threadManager.clock.leaveIdle();
            decodeState(state, restored.bindings, 'mpeg').restore();
            const restoredRing = restored.memory.getPointerStream(ringAddress, 48)!;
            assert.equal(restored.mpeg.sceMpegRingbufferAvailableSize(restoredRing), 2);
            assert.equal(restored.mpeg.sceMpegGetAvcAu(handle, video, au, null, restored.thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);
            restored.memory.writeInt32(ringAddress, 3);
            assert.equal(restored.mpeg.sceMpegRingbufferAvailableSize(restoredRing), 3);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 2);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('reads the requested ATRAC substream when a PSMF header only lists the first language', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, work = 0x08820000, ringAddress = 0x08811000;
            const data = 0x08812000, au = 0x0881b000, header = 0x0881c000;
            const ring = memory.getPointerStream(ringAddress, 48)!;
            const thread = threadManager.create('MPEG languages', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const mpeg = new sceMpeg(emulator.context);
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 1, data, mpeg.sceMpegRingbufferQueryMemSize(1), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(handle, work, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            const view = memory.getPointerDataView(header, 2048);
            view.setUint32(0, 0x50534d46);
            view.setUint32(8, 2048);
            view.setUint32(12, 8192);
            view.setUint16(0x80, 2);
            view.setUint8(0x82, 0xe0);
            view.setUint16(0x92, 0xbd00);
            assert.equal(mpeg.sceMpegQueryStreamOffset(handle, header, memory.getPointerStream(au, 4)!), 0);
            const session = mpeg['getMpeg'](handle)!;
            assert.equal(session.audioStreams?.join(), '0');
            const spanish = mpeg.sceMpegRegistStream(handle, 1, 2);
            const missing = mpeg.sceMpegRegistStream(handle, 1, 3);
            const sector = memory.getPointerU8Array(data, 2048)!;
            const packet = (id: number) => [0, 0, 1, 0xbd, 0, 23, 0x80, 0, 0, id, 0, 0, 0,
                0x0f, 0xd0, 0, 0, 0, 0, 0, 0, ...new Uint8Array(8).fill(id)];
            // Unrequested languages must not pin the first sector. Reuse it for the next pair of packets.
            sector.fill(0xff);
            session.addPackets(1);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 1);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            sector.set([...packet(0), ...packet(2)]);
            session.addPackets(1);
            assert.equal(mpeg.sceMpegGetAtracAu(handle, spanish, au, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            assert.equal(mpeg.sceMpegGetAtracAu(handle, missing, au + 32, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);
            mpeg.sceMpegUnRegistStream(handle, video);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 0);
            assert.equal(mpeg.sceMpegGetAtracAu(handle, spanish, au, null, thread), 0);
            assert.equal(session.units.get(au)!.unit.bytes.join(), '2,2,2,2,2,2,2,2');
            assert.equal(mpeg.sceMpegGetAtracAu(handle, missing, au + 32, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 1);
        } finally {
            emulator.stop();
        }
    });

    it('reads successive guest-supplied programs beyond the PSMF size without replaying stale sectors', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, ringAddress = 0x08811000, data = 0x08812000, au = 0x0881b000;
            const ring = memory.getPointerStream(ringAddress, 48)!;
            const thread = threadManager.create('MPEG background', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const mpeg = new sceMpeg(emulator.context);
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 2, data, mpeg.sceMpegRingbufferQueryMemSize(2), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            const session = mpeg['getMpeg'](handle)!;
            session.streamSize = 2048;
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            const put = (sector: number, tag: number) => {
                const bytes = memory.getPointerU8Array(data + sector * 2048, 2048)!;
                bytes.fill(0xff);
                bytes.set([0, 0, 1, 0xba, 0x44, 0, 5, 0, 4, 1, 1, 0x86, 0xa3, 0xf8,
                    0, 0, 1, 0xe0, 0, 9, 0x80, 0, 0, 0, 0, 1, 0x65, 0x80, tag, 0, 0, 1, 0xb9]);
                session.addPackets(1);
            };
            const get = () => mpeg.sceMpegGetAvcAu(handle, video, au, null, thread);
            const take = (tag: number) => {
                // With dispatch disabled, the first poll can prime the synchronous demuxer.
                const result = get();
                assert.equal(result === SceKernelErrors.ERROR_MPEG_NO_DATA ? get() : result, 0);
                assert.equal(session.units.get(au)!.unit.bytes[5], tag);
                session.units.delete(au);
                Microtask.execute();
            };
            put(0, 1);
            put(1, 2);
            take(1);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 1);
            take(2);
            assert.equal(get(), SceKernelErrors.ERROR_MPEG_NO_DATA);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 2);
            put(0, 3);
            take(3);
            assert.equal(get(), SceKernelErrors.ERROR_MPEG_NO_DATA);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 2);
        } finally {
            emulator.stop();
        }
    });

    it('reuses a sector while an AVC delimiter straddles a ring wrap', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000, work = 0x08820000, ringAddress = 0x08811000;
            const data = 0x08812000, au = 0x0881b000;
            const ring = memory.getPointerStream(ringAddress, 48)!;
            const thread = threadManager.create('MPEG wrap', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const mpeg = new sceMpeg(emulator.context);
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 1, data, mpeg.sceMpegRingbufferQueryMemSize(1), 0, 0, thread.state), 0);
            assert.equal(mpeg.sceMpegCreate(handle, work, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            const video = mpeg.sceMpegRegistStream(handle, 0, 0);
            const audio = mpeg.sceMpegRegistStream(handle, 1, 0);
            const session = mpeg['getMpeg'](handle)!;
            const put = (payload: number[]) => {
                const sector = memory.getPointerStream(data, 2048)!;
                sector.writeBytes(new Uint8Array(2048).fill(0xff));
                sector.position = 0;
                sector.writeBytes(new Uint8Array([0, 0, 1, 0xe0, 0, payload.length + 3, 0x80, 0, 0, ...payload]));
                session.addPackets(1);
            };

            const slice = [0, 0, 1, 0x65, 0x80, 0x55];
            put([...slice, 0, 0, 1]);
            assert.equal(mpeg.sceMpegGetAvcAu(handle, video, au, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 0); // Audio has not read it yet.
            assert.equal(mpeg.sceMpegGetAtracAu(handle, audio, au + 32, null, thread), SceKernelErrors.ERROR_MPEG_NO_DATA);
            await waitAsync(0);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 1);

            put([9, 0xf0, ...slice]);
            await waitAsync(0);
            assert.equal(mpeg.sceMpegGetAvcAu(handle, video, au, null, thread), 0);
            assert.equal(session.units.get(au)!.unit.bytes.join(), slice.join());
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 0);
        } finally {
            emulator.stop();
        }
    });

    it('advances the write position after a callback that blocks and resumes', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const entry = 0x08810000;
            const callback = entry + 0x100;
            const handle = entry + 0x200;
            const ringAddress = entry + 0x300;
            const data = entry + 0x400;
            const work = entry + 0x2000;
            const ring = memory.getPointerStream(ringAddress, 48)!;
            const thread = threadManager.create('MPEG test', entry, 0x20);
            thread.id = threadManager.threadUids.allocate(thread);
            assert.equal(thread.prepareStart(0, 0), 0);

            const mpeg = new sceMpeg(emulator.context);
            const createGp = data + 0x120;
            thread.state.GP = createGp;
            assert.equal(mpeg.sceMpegRingbufferConstruct(ring, 2, data, mpeg.sceMpegRingbufferQueryMemSize(2), callback, 7, thread.state), 0);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, work, sceMpeg.MPEG_MEMSIZE, ringAddress, 512, 0, 0, thread), 0);
            threadManager.dispatchEnabled = true;
            mpeg.sceMpegRegistStream(handle, 0, 0);
            thread.state.GP = createGp + 4;

            let finishRead!: (packets: number) => void;
            const read = new PromiseFast<number>(resolve => { finishRead = resolve; });
            let readArguments!: (args: number[]) => void;
            const readStarted = new Promise<number[]>(resolve => { readArguments = resolve; });
            const exited = new Promise<number>(resolve => { thread.onExit = resolve; });
            const waitForRead = new NativeFunction();
            waitForRead.name = 'test movie read';
            waitForRead.call = (_context, state) => {
                readArguments([state.getGPR(4), state.getGPR(5), state.getGPR(6), state.GP]);
                state.thread!.suspendUntilPromiseDone(read, waitForRead);
                state.throwEndCycles();
            };
            const put = new NativeFunction();
            put.call = (_context, state) => { state.V0 = mpeg.sceMpegRingbufferPut(ring, 2, 2, thread); };
            const syscalls = thread.state.syscallManager;
            const assembler = new MipsAssembler();
            assembler.assembleToMemory(memory, entry, [`syscall ${syscalls.register(put)}`, 'jr $31', 'nop']);
            assembler.assembleToMemory(memory, callback, [`syscall ${syscalls.register(waitForRead)}`, 'jr $31', 'nop']);
            thread.start();

            assert.equal((await readStarted).join(), [data, 2, 7, createGp].join());
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 2);
            finishRead(2);
            assert.equal(await exited, 2);
            assert.equal(mpeg.sceMpegRingbufferAvailableSize(ring), 0);
            assert.equal(thread.state.GP, createGp + 4);
        } finally {
            emulator.stop();
        }
    });
});

describe('MPEG AVC YCbCr', () => {
    it('copies decoded AVC planes into an independent display buffer through the guest import', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager, moduleManager} = emulator.context;
            const handle = 0x08810000, source = 0x08900000, destination = 0x08902000;
            const width = 48, height = 32, length = width * height * 3 / 2;
            const thread = threadManager.create('Video presenter', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const module = moduleManager.getByName('sceMpeg');
            const mpeg = module.getInstance(sceMpeg)!;
            const fn = module.getByNid(0x0558B075);
            assert.ok(fn);
            const copy = () => {
                thread.state.setGPR(4, handle);
                thread.state.setGPR(5, destination);
                thread.state.setGPR(6, source);
                fn.call(emulator.context, thread.state);
                return thread.state.V0 >>> 0;
            };
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, width, 0, 0, thread), 0);
            for (const address of [source, destination]) {
                assert.equal(mpeg.sceMpegAvcInitYCbCr(handle, 1, width, height, address), 0);
            }
            const y = new Uint8Array(width * height).fill(81);
            const cb = new Uint8Array(y.length / 4).fill(90);
            const cr = new Uint8Array(cb.length).fill(240);
            assert.ok(writeAvcYCbCr(memory, source, {width, height, rgba: new Uint8Array(0), yuv: {y, cb, cr}}));
            const lastPlane = memory.readUInt32(destination + 44);
            memory.writeInt32(destination + 44, 0);
            memory.memset(destination + 128, 0x5a, length);
            assert.equal(copy(), SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
            assert.equal(memory.readUInt32(destination + 128), 0x5a5a5a5a);
            memory.writeInt32(destination + 44, lastPlane);
            assert.equal(copy(), 0);
            assert.equal(memory.readUInt32(destination + 16), destination + 128);
            assert.equal(memory.readUInt32(destination + 44), lastPlane);
            assert.equal(memory.readBytes(source + 128, length).join(), memory.readBytes(destination + 128, length).join());
            memory.memset(source, 0, 128 + length);
            const range = memory.getPointerStream(handle + 8, 16)!;
            range.writeInt32(0).writeInt32(0).writeInt32(width).writeInt32(height);
            assert.equal(mpeg.sceMpegAvcCsc(handle, destination, range.sliceFrom(0), width, source, thread), 0);
            assert.equal(memory.readUInt32(source + (width * height - 1) * 4), 0x000000ff);
        } finally {
            emulator.stop();
        }
    });

    it('decodes into a mode 2 picture descriptor and exports planar Y, Cb and Cr through the PSP import', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager, moduleManager} = emulator.context;
            const handle = 0x08810000, source = 0x08900000, output = 0x08901000, tiled = 0x08902000;
            const width = 48, height = 32, pixels = width * height;
            const thread = threadManager.create('Planar movie', handle, 0x20);
            threadManager.dispatchEnabled = false;
            const module = moduleManager.getByName('sceMpeg');
            const mpeg = module.getInstance(sceMpeg)!;
            assert.equal(mpeg.sceMpegCreate(handle, 0x08820000, sceMpeg.MPEG_MEMSIZE, 0, width, 0, 0, thread), 0);
            const size = () => memory.getPointerStream(handle + 4, 4)!;
            assert.equal(mpeg.sceMpegAvcQueryYCbCrSize(handle, 2, width, height, size()), 0);
            assert.equal(memory.readUInt32(handle + 4), 128);
            memory.writeInt32(source + 128, 1234);
            assert.equal(mpeg.sceMpegAvcInitYCbCr(handle, 2, width, height, source), 0);
            for (let i = 16; i < 48; i += 4) assert.equal(memory.readUInt32(source + i), 2);
            assert.equal(mpeg.sceMpegAvcQueryYCbCrSize(handle, 3, width, height, size()), 0);
            assert.equal(memory.readUInt32(handle + 4), pixels * 3 / 2);
            assert.equal(mpeg.sceMpegAvcInitYCbCr(handle, 3, width, height, output), 0);
            assert.equal(memory.readUInt32(output), 0x10101010);
            assert.equal(memory.readUInt32(output + pixels), 0x80808080);
            const y = Uint8Array.from({length: pixels}, (_, i) => i * 7);
            const cb = Uint8Array.from({length: pixels / 4}, (_, i) => i + 17);
            const cr = Uint8Array.from({length: pixels / 4}, (_, i) => 255 - i);
            const frame = {width, height, rgba: new Uint8Array(0), yuv: {y, cb, cr}};
            mpeg['getMpeg'](handle)!.decoder = {flush: () => frame, close: () => {}} as unknown as OpenH264Decoder;
            memory.writeInt32(handle + 8, source);
            assert.equal(mpeg.sceMpegAvcDecodeStopYCbCr(handle, memory.getPointerStream(handle + 8, 4), size()), 0);
            assert.equal(memory.readUInt32(handle + 4), 1);
            assert.equal(memory.readUInt32(source + 128), 1234);
            const fn = module.getByNid(0xF5E7EA31);
            assert.ok(fn);
            const convert = (src: number, dst: number) => {
                for (const [i, arg] of [handle, dst, src, 0].entries()) thread.state.setGPR(4 + i, arg);
                fn.call(emulator.context, thread.state);
                return thread.state.V0 >>> 0;
            };
            const lastWord = 0x09fffffc;
            memory.writeInt32(lastWord, 42);
            assert.equal(convert(source, lastWord), SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
            assert.equal(memory.readUInt32(lastWord), 42);
            assert.equal(mpeg.sceMpegAvcInitYCbCr(handle, 1, width, height, tiled), 0);
            assert.equal(mpeg.sceMpegAvcCopyYCbCr(handle, tiled, source), 0);
            for (const src of [source, tiled]) {
                memory.memset(output, 0, pixels * 3 / 2);
                assert.equal(convert(src, output), width << 16 | height);
                assert.equal(memory.readBytes(output, pixels * 3 / 2).join(), [...y, ...cb, ...cr].join());
            }
            memory.writeInt32(source + 48, 9);
            assert.equal(convert(source, output), SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
        } finally {
            emulator.stop();
        }
    });

    it('converts a macroblock range from the caller’s YCbCr buffer and preserves the destination stride', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager} = emulator.context;
            const handle = 0x08810000;
            const work = 0x08820000;
            const source = 0x08900000;
            const destination = 0x08901000;
            const width = 48;
            const height = 16;
            const stride = 40;
            const thread = threadManager.create('MPEG YCbCr test', handle, 0x20);
            const mpeg = new sceMpeg(emulator.context);
            threadManager.dispatchEnabled = false;
            assert.equal(mpeg.sceMpegCreate(handle, work, sceMpeg.MPEG_MEMSIZE, 0, stride, 0, 0, thread), 0);

            const size = memory.getPointerStream(handle + 4, 4)!;
            assert.equal(mpeg.sceMpegAvcQueryYCbCrSize(handle, 1, width, height, size), 0);
            assert.equal(memory.readUInt32(handle + 4), 128 + width * height * 3 / 2);
            assert.equal(mpeg.sceMpegAvcInitYCbCr(handle, 1, width, height, source), 0);
            assert.equal(memory.readUInt32(source + 16), source + 128);
            assert.equal(memory.readUInt32(source + 32), source + 128 + 512);
            assert.equal(memory.readUInt32(source + 36), source + 128 + 1024);

            const y = new Uint8Array(width * height).fill(16);
            const cb = new Uint8Array(width * height / 4).fill(128);
            const cr = new Uint8Array(cb.length).fill(128);
            y.fill(81, 16, 32);
            cb.fill(90, 8, 16);
            cr.fill(240, 8, 16);
            y.fill(235, width * 3 + 32, width * 4);
            assert.equal(writeAvcYCbCr(memory, source, {width, height, rgba: new Uint8Array(0), yuv: {y, cb, cr}}), true);

            const range = memory.getPointerStream(handle + 8, 16)!;
            range.writeInt32(16).writeInt32(0).writeInt32(32).writeInt32(height);
            memory.memset(destination, 0x5a, stride * height * 4);
            assert.equal(mpeg.sceMpegAvcCsc(handle, source, range.sliceFrom(0), stride, destination, thread), 0);
            assert.equal(memory.readUInt32(destination), 0x000000ff);
            assert.equal(memory.readUInt32(destination + 16 * 4), 0);
            assert.equal(memory.readUInt32(destination + (stride * 3 + 16) * 4), 0x00ffffff);
            assert.equal(memory.readUInt32(destination + 32 * 4), 0x5a5a5a5a);
        } finally {
            emulator.stop();
        }
    });
});
