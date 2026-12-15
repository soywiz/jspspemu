import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {NativeFunction} from "../../src/core/cpu/cpu_core";
import {Emulator} from "../../src/emu/emulator";
import {PromiseFast} from "../../src/global/utils";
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
