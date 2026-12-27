import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {AcceptCallbacks} from '../../src/global/utils';
import {PspThreadAttributes, ThreadStatus} from '../../src/hle/manager/thread';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel thread exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`queries thread privilege and suspends peer user threads on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                const caller = threadManager.create('Caller', 0, 0x20, 0x2000, PspThreadAttributes.User);
                const kernel = threadManager.create('Kernel', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const running = threadManager.create('Running', 0, 0x30, 0x2000, PspThreadAttributes.User);
                const waiting = threadManager.create('Waiting', 0, 0x30, 0x2000, PspThreadAttributes.User);
                const dormant = threadManager.create('Dormant', 0, 0x30, 0x2000, PspThreadAttributes.User);
                for (const thread of [caller, kernel, running, waiting]) thread.start();
                waiting.suspendUntilDone(waiting.delay(1000, AcceptCallbacks.NO, 123));
                const guest = syscallFixture(interpreted, emulator.context, caller.state).call;
                const privilegedGuest = syscallFixture(interpreted, emulator.context, kernel.state).call;
                assert.equal(guest('ThreadManForKernel', 0x85A2A5BF), 1);
                assert.equal(guest('ThreadManForUser', 0xF6427665), 4);
                assert.equal(privilegedGuest('ThreadManForKernel', 0x85A2A5BF), 0);
                assert.equal(privilegedGuest('ThreadManForKernel', 0xF6427665), 0);
                assert.equal(guest('ThreadManForUser', 0x8FD9F70C), 0);
                assert.equal(caller.suspended, false);
                assert.equal(kernel.suspended, false);
                assert.equal(running.status, ThreadStatus.SUSPEND);
                assert.equal(waiting.status, ThreadStatus.WAITSUSPEND);
                assert.equal(dormant.suspended, false);
                threadManager.clock.advanceMicroseconds(1200);
                while (threadManager.clock.runDue()) { }
                assert.equal(waiting.status, ThreadStatus.SUSPEND);
                assert.equal(waiting.state.V0, 123);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`runs an extended kernel stack callback on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memoryManager, threadManager} = emulator.context;
                const thread = threadManager.create('Kernel stack', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const entry = 0x08830000, out = entry + 0x100;
                // sw sp,0(a0); addiu v0,zero,77; jr ra; nop
                [0xac9d0000, 0x2402004d, 0x03e00008, 0].forEach((word, index) => memory.sw(entry + index * 4, word));
                const originalStack = thread.stackPartition;
                const originalSp = state.SP;
                assert.equal(call('ThreadManForKernel', 0xBC31C1B9, 0, entry + 1, out), SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD_ENTRY_ADDR);
                call('ThreadManForKernel', 0xBC31C1B9, 0, entry, out);
                const extendedStack = thread.stackPartition;
                assert.equal(extendedStack.parent, memoryManager.kernelPartition);
                assert.equal(extendedStack.size, 0x4000);
                CpuExecutor.executeAtPC(state);
                assert.equal(memory.lwu(out), extendedStack.high - 0x10);
                assert.equal(state.V0, 77);
                assert.equal(state.SP, originalSp);
                assert.equal(thread.stackPartition, originalStack);
            } finally {
                emulator.stop();
            }
        });
    }
});
