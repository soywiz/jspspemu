import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {AcceptCallbacks, CpuBreakException} from '../../src/global/utils';
import {Callback} from '../../src/hle/manager/callback';
import {PspThreadAttributes, ThreadStatus} from '../../src/hle/manager/thread';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it, Object_definePropertyTemporarilly} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel thread exports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports the live and high-water sizes of kernel stacks on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const library = 'ThreadManForKernel', check = 0x4FE44D5E, free = 0xD890B370;
                const thread = threadManager.create('Kernel stack check', 0, 0x20, 0x2000, PspThreadAttributes.Kernel, memoryManager.kernelPartition);
                const peer = threadManager.create('Kernel stack peer', 0, 0x20, 0x1800, PspThreadAttributes.Kernel, memoryManager.kernelPartition);
                const user = threadManager.create('User stack', 0, 0x20, 0x1000, PspThreadAttributes.User);
                thread.id = threadManager.threadUids.allocate(thread);
                peer.id = threadManager.threadUids.allocate(peer);
                user.id = threadManager.threadUids.allocate(user);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const original = thread.stackPartition;
                assert.equal(call(library, check), 0x2000);
                assert.equal(call(library, free, 0), 0x1ff0);
                assert.equal(modules.getByName('ThreadManForUser').getByNid(check), undefined);
                assert.equal(modules.getByName('ThreadManForUser').getByNid(free), undefined);
                state.SP = (original.high - 0x100) | 0x80000000;
                assert.equal(call(library, check), 0x1f00);
                assert.equal(call(library, free, 0), 0x1ff0);
                state.SP = original.low - 4;
                assert.equal(call(library, check), SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS);
                state.SP = original.high - 0x100;

                memory.sw(peer.stackPartition.low + 0x328, 0);
                assert.equal(call(library, free, peer.id), 0x318);
                assert.equal(call(library, free, user.id), SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS);
                assert.equal(call(library, free, 0x7fffffff), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD);

                const callback = 0x08830000, record = callback + 0x100;
                const syscall = (nid: number) => 0x0c | (state.syscallManager.register(modules.getByName(library).getByNid(nid)) << 6);
                [
                    0x00808021, 0x27bdff80, 0xafa00000, // Save the output pointer and consume 128 stack bytes.
                    syscall(check), 0xae020000,         // Record the live free size.
                    0x00002021, syscall(free), 0xae020004, // Record the high-water size of this stack.
                    0x03e00008, 0x2402004d,
                ].forEach((word, index) => memory.sw(callback + index * 4, word));
                call(library, 0xBC31C1B9, 0, callback, record);
                CpuExecutor.executeAtPC(state);
                assert.equal(memory.lwu(record), 0x3f70);
                assert.equal(memory.lwu(record + 4), 0x3f60);
                assert.equal(state.V0, 77);
                assert.equal(thread.stackPartition, original);
                assert.equal(call(library, check), 0x1f00);
                assert.equal(call(library, free, 0), 0x1ff0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }

    it('skips iteration for threads without registered callbacks', () => {
        const emulator = new Emulator();
        emulator.start();
        const {threadManager, callbackManager} = emulator.context;
        const resumeScheduler = threadManager.pauseForSnapshot();
        try {
            const thread = threadManager.create('Callback owner', 0, 0x20);
            const iterator = Array.prototype[Symbol.iterator];
            let emptyIterations = 0;
            const pending = Object_definePropertyTemporarilly(Array.prototype, Symbol.iterator, {
                value: function (this: unknown[]) {
                    if (!this.length) emptyIterations++;
                    return iterator.call(this);
                },
            }, () => callbackManager.hasPendingFor(thread));
            assert.equal(pending, false);
            assert.equal(emptyIterations, 0);

            const callback = new Callback(thread, 'Registered callback', 0, 0);
            callbackManager.register(callback);
            assert.equal(callbackManager.hasPendingFor(thread), false);
            assert.equal(callbackManager.notify(callback.id, 123), 0);
            assert.equal(callbackManager.hasPendingFor(thread), true);
            assert.equal(callbackManager.remove(callback.id), 0);
            assert.equal(callbackManager.hasPendingFor(thread), false);
        } finally {
            emulator.stop();
            resumeScheduler();
        }
    });

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`exits through the ThreadMan return import using v0 on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const parent = threadManager.create('Exit status observer', 0, 0x20, 0x2000, PspThreadAttributes.User);
                const {memory, call} = syscallFixture(interpreted, emulator.context, parent.state);
                const guest = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const entry = 0x08830000, name = entry + 32;
                memory.getPointerU32Array(entry, 8).set([0x03e00008, 0]);
                memory.getPointerStream(name, 32)!.writeStringz('thread return');
                for (const [result, expected] of [[73, 73], [-73, SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT]]) {
                    const id = guest(0x446D8DE6, name, entry, 0x30, 0x1000, PspThreadAttributes.User, 0);
                    assert.equal(guest(0xF475845D, id, 0, 0), 0);
                    const child = threadManager.threadUids.get(id)!;
                    threadManager.switchTo(child);
                    child.state.V0 = result;
                    syscallFixture(interpreted, emulator.context, child.state).call('ThreadManForUser', 0x532A522E, 99);
                    assert.equal(child.status, ThreadStatus.DORMANT);
                    threadManager.switchTo(parent);
                    assert.equal(guest(0x3B183E26, id), expected);
                    assert.equal(guest(0x9FA03CD3, id), 0);
                }
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`delivers kernel thread lifecycle events through ordinary guest thread syscalls on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Event subscriber', 0, 0x20, 0x2000, PspThreadAttributes.User);
                caller.id = threadManager.threadUids.allocate(caller);
                const {memory, call} = syscallFixture(interpreted, emulator.context, caller.state);
                const guest = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const handler = 0x08830000, entry = handler + 32, name = handler + 64;
                const status = handler + 128, output = handler + 256, oneShot = handler + 384, oneShotOutput = oneShot + 32;
                const code = memory.getPointerStream(handler, 32)!;
                // Store each event and target UID at common + event * 8.
                [0x000440c0, 0x01064021, 0xad040000, 0xad050004, 0x03e00008, 0x00001021]
                    .forEach(word => code.writeUInt32(word));
                memory.getPointerStream(entry, 8)!.writeUInt32(0x03e00008).writeUInt32(0x00001021);
                memory.getPointerStream(name, 32)!.writeStringz('lifecycle');

                assert.equal(guest(0x0C106E53, name, -1, 15, handler, output), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD);
                assert.equal(guest(0x0C106E53, name, -16, 16, handler, output), SceKernelErrors.ERROR_KERNEL_ILLEGAL_MASK);
                const subscription = guest(0x0C106E53, name, -16, 15, handler, output);
                assert.ok(subscription > 0);
                memory.sw(status, 52);
                assert.equal(call('ThreadManForKernel', 0x369EEB6B, subscription, status), 0);
                assert.equal(memory.lwu(status), 52);
                assert.equal(memory.getPointerStream(status + 4, 32)!.readStringz(), 'lifecycle');
                assert.equal(memory.lw(status + 36), -16);
                assert.equal(memory.lwu(status + 40), 15);
                assert.equal(memory.lwu(status + 44), handler);
                assert.equal(memory.lwu(status + 48), output);

                const childId = guest(0x446D8DE6, name, entry, 0x30, 0x1000, PspThreadAttributes.User, 0);
                const child = threadManager.threadUids.get(childId)!;
                assert.ok(child);
                assert.equal(memory.lwu(output + 8), 1);
                assert.equal(memory.lwu(output + 12), childId);
                const oneShotCode = memory.getPointerStream(oneShot, 16)!;
                // Store the event at common and disable future calls by returning one.
                [0xacc40000, 0x03e00008, 0x24020001].forEach(word => oneShotCode.writeUInt32(word));
                const childSubscription = guest(0x0C106E53, name, childId, 6, oneShot, oneShotOutput);
                assert.equal(guest(0xF475845D, childId, 0, 0), 0);
                assert.equal(memory.lwu(output + 16), 0);
                try { child.runStep(); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
                assert.equal(memory.lwu(output + 16), 2);
                assert.equal(memory.lwu(output + 20), childId);
                assert.equal(memory.lwu(output + 32), 4);
                assert.equal(memory.lwu(output + 36), childId);
                assert.equal(memory.lwu(oneShotOutput), 2);
                assert.equal(guest(0x9FA03CD3, childId), 0);
                assert.equal(memory.lwu(output + 64), 8);
                assert.equal(memory.lwu(output + 68), childId);
                assert.equal(guest(0x72F3C145, childSubscription), 0);
                assert.equal(guest(0x72F3C145, subscription), 0);
                assert.equal(guest(0x369EEB6B, subscription, status), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD_EVENT_HANDLER);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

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
