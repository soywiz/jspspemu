import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {NativeFunction} from "../../src/core/cpu/cpu_core";
import {Emulator} from "../../src/emu/emulator";
import {PromiseFast} from "../../src/global/utils";
import {writeAvcYCbCr} from "../../src/hle/module/mpeg_ycbcr";
import {sceMpeg} from "../../src/hle/module/sceMpeg";
import {assert, describe, it} from "../@microtest";

describe('MPEG ring buffer', () => {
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
