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

        it(`keeps stable per-thread kernel TLS and releases it on deletion on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager, memoryManager} = emulator.context;
                const caller = threadManager.create('KTLS caller', 0, 0x20, 0x2000, PspThreadAttributes.Kernel, memoryManager.kernelPartition);
                const peer = threadManager.create('KTLS peer', 0, 0x20, 0x2000, PspThreadAttributes.Kernel, memoryManager.kernelPartition);
                caller.id = threadManager.threadUids.allocate(caller);
                peer.id = threadManager.threadUids.allocate(peer);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, caller.state);
                const ktls = (nid: number, ...args: number[]) => call('ThreadManForKernel', nid, ...args);
                const entry = 0x08830000, out = entry + 0x100;
                // sw a0,0(a1); lw t0,0(a0); sw t0,4(a1); sw gp,8(a1); jr ra; nop
                [0xACA40000, 0x8C880000, 0xACA80004, 0xACBC0008, 0x03E00008, 0].forEach((word, index) => memory.sw(entry + index * 4, word));
                memory.memset(out, 0, 12);
                assert.equal(ktls(0x04E72261, 0, 0, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE);
                state.GP = 0x12345678;
                const id = ktls(0x04E72261, 32, entry, out);
                assert.ok(id < 16);
                state.GP = 0xABCDEF00;

                assert.equal(ktls(0x3AD875C3, id, peer.id, 0), 0);
                assert.equal(ktls(0x3AD875C3, id, peer.id, 2), 0);
                const first = ktls(0xA249EAAE, id);
                const second = ktls(0x3AD875C3, id, peer.id, 1);
                assert.ok(first !== 0 && second !== 0 && first !== second);
                assert.ok(memory.readBytes(first, 32).every(byte => byte === 0));
                assert.ok(memory.readBytes(second, 32).every(byte => byte === 0));
                memory.sw(first, 0x456789AB);
                memory.sw(second, 0x3456789A);
                assert.equal(ktls(0xA249EAAE, id), first);
                assert.equal(ktls(0x3AD875C3, id, peer.id, 0), second);
                assert.equal(ktls(0xD198B811, id), SceKernelErrors.ERROR_KERNEL_KTLS_IS_BUSY);

                assert.equal(ktls(0x9FA03CD3, peer.id), 0);
                assert.equal(memory.lwu(out), second);
                assert.equal(memory.lwu(out + 4), 0x3456789A);
                assert.equal(memory.lwu(out + 8), 0x12345678);
                assert.equal(state.GP >>> 0, 0xABCDEF00);
                assert.equal(ktls(0x3AD875C3, id, peer.id, 1), 0);
                caller.delete();
                assert.equal(memory.lwu(out), first);
                assert.equal(memory.lwu(out + 4), 0x456789AB);

                const observer = threadManager.create('KTLS observer', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const observerGuest = syscallFixture(interpreted, emulator.context, observer.state).call;
                assert.equal(observerGuest('ThreadManForKernel', 0xD198B811, id), 0);
                assert.equal(observerGuest('ThreadManForKernel', 0xA249EAAE, id), 0);
                assert.equal(observerGuest('ThreadManForKernel', 0x04E72261, 16, 0, 0), id);
            } finally {
                emulator.stop();
            }
        });
    }
});
