import {Config} from '../../src/hle/config';
import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {PspInterrupts} from '../../src/core/interrupt';
import {create as createMemory} from '../../src/core/memory';
import {makeDnsQuery, readDnsReply} from '../../src/hle/manager/inet_dns';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {CpuBreakException} from '../../src/global/utils';
import {KernelObjectType} from '../../src/hle/manager/kernelobjects';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP network utility exports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        for (const version of [0x0101, 0x0102]) it(`accounts for PSP network thread records for Ad Hoc ${version.toString(16)} on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            context.moduleManager.getGuestModuleVersion = name => name === 'sceNetAdhoc_Library' ? version : undefined;
            const keepSemaphore = version === 0x0102;
            const allocation = keepSemaphore ? 96 : 104;
            const {threadManager, kernelObjects} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const attach = (name: string) => {
                    const thread = threadManager.create(name, 0, 0x20, 0x3000);
                    thread.id = threadManager.threadUids.allocate(thread);
                    return {thread, ...syscallFixture(backend === 'interpreter', context, thread.state)};
                };
                const {thread, memory, call} = attach('Network thread info fixture');
                const other = attach('Other network thread');
                thread.state.SP = thread.stackPartition.high - 64;
                const lib = 'sceNet_lib', status = 0x08931000;
                const poolFree = () => {
                    assert.equal(call('sceNet', 0xCC393E48, status), 0);
                    return memory.lwu(status + 8);
                };
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
                assert.equal(call('sceNetInet', 0x17943399), 0);
                const available = poolFree();
                assert.equal(call(lib, 0xBB2B3DDB, thread.id), 0);
                assert.equal(call(lib, 0x435843CB), SceKernelErrors.ERROR_NET_NO_SPACE);
                const reserved = call('sceNetIfhandle_driver', 0x15CFE3C0, available);
                assert.ok(reserved);
                assert.equal(call(lib, 0xCA3CF5EB), 0);
                assert.equal(call(lib, 0xBB2B3DDB, thread.id), 0);
                assert.equal(call('sceNetIfhandle_driver', 0x76BAD213, reserved), 0);
                const optionalError = status + 16;
                memory.sw(optionalError, 0x1234);
                const record = call(lib, 0xCA3CF5EB, optionalError);
                assert.ok(memory.isValidRange(record, 100));
                assert.equal(memory.lwu(optionalError), 0x1234);
                assert.equal(memory.lwu(record + 8), thread.id);
                assert.equal(memory.lhu(record + 12), 1);
                assert.equal(memory.lhu(record + 80), keepSemaphore ? 0 : 1);
                assert.equal(poolFree(), available - allocation);
                const firstSemaphore = memory.lwu(record + 76);
                assert.ok(kernelObjects.ids(KernelObjectType.Semaphore).includes(firstSemaphore));
                assert.equal(call(lib, 0x45452B7B), 0x80410105);
                assert.equal(call('sceNet', 0x50647530, thread.id), 0x80410105);
                assert.equal(call(lib, 0xD861EF33, 17), 0);
                assert.equal(call(lib, 0x435843CB), 17);
                assert.equal(call('sceNetInet', 0xFBABE411), 17);
                assert.equal(call('sceNetInet', 0x8D7284EA, 200), 0xffffffff);
                assert.equal(call(lib, 0x435843CB), 9);
                assert.equal(call(lib, 0xCA3CF5EB), record);
                assert.equal(call(lib, 0x435843CB), 0);
                assert.equal(memory.lwu(record + 76), firstSemaphore);
                assert.equal(memory.lhu(record + 12), 2);

                const second = other.call(lib, 0xCA3CF5EB, 0);
                assert.ok(second && second !== record);
                assert.equal(memory.lwu(record), second);
                assert.equal(memory.lwu(second + 4), record);
                assert.equal(other.call(lib, 0x6D5D42D7, thread.id), record);
                assert.equal(memory.lhu(record + 12), 3);
                assert.equal(other.call(lib, 0xC21E18B2, record), 0);
                assert.equal(call(lib, 0x757085B0, record, 19), 0xffffffff);
                assert.equal(call(lib, 0x435843CB), 19);
                assert.equal(call(lib, 0x757085B0, record, 0), 0);
                assert.equal(kernelObjects.ids(KernelObjectType.Semaphore).includes(firstSemaphore), keepSemaphore);
                assert.equal(call(lib, 0xBB2B3DDB, thread.id), record);
                assert.equal(call(lib, 0xCA3CF5EB), record);
                assert.equal(memory.lwu(record + 76) === firstSemaphore, keepSemaphore);
                assert.equal(call(lib, 0x757085B0, record, 0), 0);
                const callback = status + 64, callout = record + 36;
                new MipsAssembler().assembleToMemory(memory, callback, ['jr r31', 'nop']);
                assert.equal(call(lib, 0x7C86FBA4, callout, 50, callback, 0), 0);
                const alarm = memory.lwu(callout + 32);
                assert.ok(kernelObjects.ids(KernelObjectType.Alarm).includes(alarm));
                assert.equal(call('sceNet', 0x50647530, thread.id), 0);
                assert.ok(!kernelObjects.ids(KernelObjectType.Alarm).includes(alarm));
                assert.equal(call(lib, 0xBB2B3DDB, thread.id), 0);
                assert.equal(call(lib, 0xBB2B3DDB, other.thread.id), second);
                assert.equal(poolFree(), available - allocation);
                assert.equal(other.call(lib, 0x757085B0, second, 0), 0);
                assert.equal(call('sceNet', 0x50647530, other.thread.id), 0);
                assert.equal(call(lib, 0x45452B7B), 0);
                assert.equal(poolFree(), available);

                const live = call(lib, 0xCA3CF5EB);
                const liveSemaphore = memory.lwu(live + 76);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.ok(!kernelObjects.ids(KernelObjectType.Semaphore).includes(liveSemaphore));
                assert.equal(call(lib, 0xBB2B3DDB, thread.id), 0);
            } finally {
                resume();
                emulator.stop();
            }
        });

        for (const version of [0x0101, 0x0102]) it(`dispatches network callbacks for Ad Hoc ${version.toString(16)} on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            emulator.display.unregister();
            const {context} = emulator;
            const {threadManager, kernelObjects, memory} = context;
            context.moduleManager.getGuestModuleVersion = name => name === 'sceNetAdhoc_Library' ? version : undefined;
            const resume = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Network callback fixture', 0x08800000, 0x20, 0x4000);
                caller.id = threadManager.threadUids.allocate(caller);
                caller.prepareStart(0, 0);
                caller.start();
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const lib = 'sceNet_lib', log = 0x08931000;
                const input = log + 0x100, event = input + 0x80, alert = event + 0x80;
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, input, [
                    `lui r8,${log >>> 16}`, `ori r8,r8,${log & 0xFFFF}`,
                    'lw r9,0(r8)', 'addiu r9,r9,1', 'sw r9,0(r8)', 'jr r31', 'nop',
                ]);
                assembler.assembleToMemory(memory, event, [
                    `lui r8,${log >>> 16}`, `ori r8,r8,${log & 0xFFFF}`, 'sw r4,4(r8)', 'li r9,1', 'sw r9,8(r8)', 'jr r31', 'nop',
                ]);
                assembler.assembleToMemory(memory, alert, [
                    `lui r8,${log >>> 16}`, `ori r8,r8,${log & 0xFFFF}`, 'sw r4,12(r8)', 'sw r5,16(r8)', 'li r2,87', 'jr r31', 'nop',
                ]);
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x31, 0x2200), 0);
                assert.equal(call(lib, 0xB3A48B7F, input, event), 0);
                const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
                assert.equal(worker.priority, 0x31);
                assert.equal(worker.stackPartition.size, 0x2200);
                const step = (thread: typeof caller) => {
                    try { thread.runStep(); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                };
                const waitWorker = () => {
                    for (let i = 0; i < 48 && worker.running; i++) step(worker);
                    assert.ok(!worker.running);
                };
                waitWorker();
                const eventId = kernelObjects.ids(KernelObjectType.EventFlag).find(id => {
                    memory.sw(log + 0x30, 52);
                    return threadManager.eventFlags.refer(id, memory.getPointerStream(log + 0x30, 52)) === 0 &&
                        memory.readStringz(log + 0x34) === 'SceNetNetintr';
                });
                assert.ok(eventId);
                assert.equal(call(lib, 0x94B44F26), 1);
                assert.equal(call(lib, 0x05D525E4, 29), 0);
                assert.equal(call(lib, 0x05D525E4, 29), 0);
                waitWorker();
                assert.equal(memory.lwu(log), 0);
                assert.ok(worker.waitingPromise);
                assert.equal(call(lib, 0x515B2F33, 1), 0);
                waitWorker();
                assert.equal(memory.lwu(log), 1);
                assert.equal(call('ThreadManForUser', 0x1FB15A32, eventId!, 8), 0);
                waitWorker();
                assert.equal(memory.lwu(log + 4), version === 0x0101 ? 0xFFFFFFFF : 0);
                assert.equal(memory.lwu(log + 8), version === 0x0101 ? 1 : 0);
                assert.equal(call(lib, 0x05D525E4, 29), 0);
                assert.equal(call(lib, 0x949F1FBB), 0);
                waitWorker();
                assert.equal(memory.lwu(log), 1);

                assert.equal(call(lib, 0x2E005032, alert), 0);
                call(lib, 0x6B294EE4, 44, 13);
                for (let i = 0; i < 16 && caller.inCallback; i++) step(caller);
                assert.ok(!caller.inCallback);
                assert.equal(caller.state.V0, 0);
                assert.equal(memory.lwu(log + 12), 44);
                assert.equal(memory.lwu(log + 16), 13);
                assert.equal(call(lib, 0x33B230BD), 0);
                assert.equal(call(lib, 0x6B294EE4, 200, 200), 0);
                assert.equal(memory.lwu(log + 12), 44);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.ok(!threadManager.threadUids.has(worker.id));
                assert.ok(!kernelObjects.ids(KernelObjectType.EventFlag).includes(eventId!));
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`uses the PSP thread record semaphore for targeted network waits on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            emulator.display.unregister();
            const {context} = emulator;
            const {threadManager, kernelObjects, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const attach = (name: string, priority: number) => {
                    const thread = threadManager.create(name, 0, priority, 0x3000);
                    thread.id = threadManager.threadUids.allocate(thread);
                    return {thread, call: syscallFixture(backend === 'interpreter', context, thread.state).call};
                };
                const caller = attach('Network wakeup caller', 0x20);
                const first = attach('First recorded sleeper', 0x30);
                const next = attach('Second recorded sleeper', 0x40);
                const lib = 'sceNet_lib', key = 0x08931000;
                const runTimers = (micros: number) => {
                    threadManager.clock.advanceMicroseconds(micros);
                    while (threadManager.clock.runDue()) {}
                };
                assert.equal(caller.call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
                const record = first.call(lib, 0xCA3CF5EB);
                const other = next.call(lib, 0xCA3CF5EB);
                const sema = memory.lwu(record + 76);
                first.call(lib, 0xF6DB0A0B, key, 0);
                next.call(lib, 0xF6DB0A0B, key, 0);
                assert.equal(first.thread.waitId, sema);
                assert.equal(next.thread.waitId, memory.lwu(other + 76));
                assert.equal(memory.lwu(record + 32), key);
                const status = key + 0x80;
                memory.sw(status, 56);
                assert.equal(caller.call('ThreadManForUser', 0xBC6FEBC5, sema, status), 0);
                assert.equal(memory.lwu(status + 52), 1);
                assert.equal(caller.call(lib, 0xB8C4A858, first.thread.id, key + 4), 0);
                assert.ok(first.thread.waitingPromise && next.thread.waitingPromise);
                assert.equal(caller.call(lib, 0xB8C4A858, first.thread.id, key), 0);
                assert.equal(first.thread.state.V0, 0);
                assert.equal(memory.lwu(record + 32), 0);
                assert.ok(next.thread.waitingPromise);
                assert.equal(caller.call(lib, 0xB8C4A858, -1, key), 0);
                assert.equal(next.thread.waitingPromise, null);

                assert.equal(caller.call(lib, 0xC9C97945, record), 0);
                assert.equal(memory.lwu(record + 72) & 2, 2);
                assert.equal(first.call(lib, 0xF6DB0A0B, key, 0), 4);
                first.call(lib, 0xF6DB0A0B, key, 5000);
                const timeout = memory.lwu(record + 68);
                assert.ok(kernelObjects.ids(KernelObjectType.Alarm).includes(timeout));
                assert.equal(memory.lwu(record + 60), 5000);
                memory.sw(status, 20);
                assert.equal(caller.call('ThreadManForUser', 0xDAA3F564, timeout, status), 0);
                assert.equal(memory.lwu(status + 16), record + 36);
                runTimers(4500);
                assert.ok(first.thread.waitingPromise);
                runTimers(1000);
                assert.equal(first.thread.state.V0, 11);
                assert.equal(memory.lwu(record + 72) & 1, 0);

                first.call(lib, 0xF6DB0A0B, key, 90000);
                const canceled = memory.lwu(record + 68);
                assert.ok(kernelObjects.ids(KernelObjectType.Alarm).includes(canceled));
                assert.equal(caller.call(lib, 0xC9C97945, record), 0);
                assert.equal(first.thread.state.V0, 4);
                assert.ok(!kernelObjects.ids(KernelObjectType.Alarm).includes(canceled));

                assert.equal(first.call(lib, 0x94B44F26), 1);
                first.call(lib, 0xF6DB0A0B, key, 90000);
                assert.equal(caller.call(lib, 0x94B44F26), 1);
                assert.equal(caller.call('ThreadManForUser', 0x2C34E053, first.thread.id), 0);
                assert.ok(first.thread.waitingPromise && first.thread.waitId !== sema);
                assert.equal(caller.call(lib, 0x515B2F33, 1), 0);
                assert.equal(first.thread.state.V0, 0);
                assert.equal(first.call(lib, 0x94B44F26), 0);
                assert.equal(first.call(lib, 0x515B2F33, 1), 0);

                const raw = key + 0x100, handler = raw + 0x100;
                new MipsAssembler().assembleToMemory(memory, handler, ['jr r31', 'nop']);
                assert.equal(caller.call(lib, 0x25CC373A, raw), 0);
                assert.equal(caller.call(lib, 0xA8B6205A, raw, 0, handler, 0), 0);
                assert.equal(memory.lwu(raw + 24), 1);
                assert.equal(caller.call(lib, 0xA8B6205A, raw, 12345, handler, 0), 0);
                assert.equal(memory.lwu(raw + 24), 12345);
                assert.equal(caller.call('sceNet', 0x281928A9), 0);
                assert.equal(kernelObjects.ids(KernelObjectType.Alarm).length, 0);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`releases and reacquires the PSP network lock across channel sleeps on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            emulator.display.unregister();
            const {context} = emulator;
            const {threadManager, kernelObjects} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const attach = (name: string, priority: number) => {
                    const thread = threadManager.create(name, 0, priority, 0x3000);
                    thread.id = threadManager.threadUids.allocate(thread);
                    const {call} = syscallFixture(backend === 'interpreter', context, thread.state);
                    return {thread, call};
                };
                const owner = attach('Network lock fixture', 0x20);
                const waiter = attach('Network channel fixture', 0x30);
                const peer = attach('Second network channel fixture', 0x40);
                const lib = 'sceNet_lib', key = 0x08931000;
                const runTimers = (micros: number) => {
                    threadManager.clock.advanceMicroseconds(micros);
                    while (threadManager.clock.runDue()) {}
                };
                assert.equal(owner.call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
                assert.equal(owner.call(lib, 0x94B44F26), 1);
                assert.equal(owner.call(lib, 0x94B44F26), 0);
                waiter.call(lib, 0x94B44F26);
                assert.ok(waiter.thread.waitingPromise);
                const lock = waiter.thread.waitId;
                assert.ok(kernelObjects.ids(KernelObjectType.Semaphore).includes(lock));
                assert.equal(owner.call(lib, 0x515B2F33, 0), 0);
                assert.ok(waiter.thread.waitingPromise);
                assert.equal(owner.call(lib, 0x515B2F33, 1), 0);
                assert.equal(waiter.thread.waitingPromise, null);
                assert.equal(waiter.thread.state.V0, 1);

                waiter.call(lib, 0xF6DB0A0B, key, 0);
                peer.call(lib, 0xF6DB0A0B, key, 0);
                assert.equal(owner.call(lib, 0x94B44F26), 1);
                assert.equal(owner.call(lib, 0x7574FDA1, key + 0x80000000), 0);
                assert.ok(waiter.thread.waitingPromise && peer.thread.waitingPromise);
                assert.equal(owner.call(lib, 0x7574FDA1, key), 0);
                assert.ok(waiter.thread.waitingPromise);
                assert.equal(waiter.thread.waitId, lock);
                assert.equal(peer.thread.waitingPromise, null);
                assert.equal(peer.thread.state.V0, 0);
                assert.equal(owner.call(lib, 0x515B2F33, 1), 0);
                assert.equal(waiter.thread.waitingPromise, null);
                assert.equal(waiter.thread.state.V0, 0);
                assert.equal(waiter.call(lib, 0x94B44F26), 0);
                assert.equal(waiter.call(lib, 0x515B2F33, 1), 0);

                assert.equal(owner.call(lib, 0x7574FDA1, key), 0);
                assert.equal(waiter.call(lib, 0x205E8D17, key, 0x68db9), 22);
                waiter.call(lib, 0x205E8D17, key, 2);
                runTimers(11000);
                assert.ok(waiter.thread.waitingPromise);
                runTimers(10000);
                assert.equal(waiter.thread.state.V0, 11);
                assert.equal(waiter.thread.waitingPromise, null);

                waiter.call(lib, 0xF6DB0A0B, key, 1000);
                assert.equal(owner.call('sceNet', 0xAD6844C6, waiter.thread.id), 0);
                assert.equal(waiter.thread.state.V0, 4);
                waiter.call(lib, 0xF6DB0A0B, key, 0);
                runTimers(2000);
                assert.ok(waiter.thread.waitingPromise);
                assert.equal(owner.call(lib, 0x7574FDA1, key), 0);

                assert.equal(owner.call('sceNet', 0xAD6844C6, waiter.thread.id), 0);
                assert.equal(waiter.call(lib, 0xF6DB0A0B, key, 0), 4);
                assert.equal(waiter.call(lib, 0x94B44F26), 1);
                waiter.call(lib, 0xF6DB0A0B, key, 0);
                assert.equal(owner.call(lib, 0x94B44F26), 1);
                assert.equal(owner.call(lib, 0x7574FDA1, key), 0);
                assert.equal(waiter.thread.waitId, lock);
                assert.equal(owner.call('sceNet', 0xAD6844C6, waiter.thread.id), 0);
                assert.equal(owner.call(lib, 0x515B2F33, 1), 0);
                assert.equal(waiter.thread.state.V0, 4);
                assert.equal(waiter.call(lib, 0x515B2F33, 1), 0);

                waiter.call(lib, 0xF6DB0A0B, key, 0);
                assert.equal(owner.call('sceNet', 0x281928A9), 0);
                assert.equal(waiter.thread.waitingPromise, null);
                assert.equal(waiter.thread.state.V0, 4);
                assert.ok(!kernelObjects.ids(KernelObjectType.Semaphore).includes(lock));
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`replaces, cancels and delivers PSP network callouts on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, kernelObjects} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Network callout fixture', 0, 0x20, 0x3000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const record = 0x08930100, results = record + 64, handler = record + 128;
                const alarmStatus = handler + 128, lib = 'sceNet_lib';
                const runTimers = (elapsed: number) => {
                    threadManager.clock.advanceMicroseconds(elapsed);
                    while (threadManager.clock.runDue()) { }
                };
                const drain = () => {
                    const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetCallout')!;
                    assert.equal(worker.priority, 0x28);
                    for (let i = 0; i < 12 && worker.running; i++) {
                        try { worker.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.ok(!worker.running);
                };
                new MipsAssembler().assembleToMemory(memory, handler, [
                    `lui r8,${results >>> 16}`, `ori r8,r8,${results & 0xFFFF}`,
                    'lw r9,0(r8)', 'addiu r9,r9,1', 'sw r9,0(r8)', 'sw r4,4(r8)', 'jr r31', 'nop',
                ]);
                memory.memset(record, 0x5a, 40);
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
                assert.equal(call(lib, 0x25CC373A, record), 0);
                assert.equal(memory.getPointerU32Array(record, 36)?.some(word => word !== 0), false);
                assert.equal(memory.lwu(record + 36), 0x5a5a5a5a);
                const reset = (ticks: number, argument: number) => call(lib, 0x7C86FBA4, record, ticks, handler, argument);
                const stop = () => call(lib, 0xA93A93E9, record);

                assert.equal(reset(0, 10), 0);
                const calloutWorker = threadManager.threads.elements.find(thread => thread.name === 'SceNetCallout')!.id;
                assert.equal(memory.lwu(record + 24), 10000);
                assert.equal(memory.lwu(record + 28), 3);
                const oldAlarm = memory.lwu(record + 32);
                memory.sw(alarmStatus, 20);
                assert.equal(call('ThreadManForUser', 0xDAA3F564, oldAlarm, alarmStatus), 0);
                runTimers(5000);
                drain();
                assert.equal(memory.lwu(results), 0);
                assert.equal(reset(3, 20), 0);
                assert.equal(call('ThreadManForUser', 0xDAA3F564, oldAlarm, alarmStatus), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_ALARM);
                assert.equal(reset(0x68db9, 99), 0);
                assert.equal(memory.lwu(record + 20), 20);
                runTimers(31000);
                drain();
                assert.equal(memory.lwu(results), 1);
                assert.equal(memory.lwu(results + 4), 20);
                assert.equal(memory.lwu(record + 16), 0);
                assert.equal(memory.lwu(record + 28), 1);
                assert.equal(stop(), 0);
                assert.equal(memory.lwu(record + 28), 0);

                assert.equal(reset(1, 30), 0);
                runTimers(11000);
                assert.equal(stop(), 0);
                drain();
                assert.equal(memory.lwu(results), 1);
                assert.equal(reset(5, 40), 0);
                assert.equal(call('sceNet', 0x281928A9), 0);
                runTimers(51000);
                assert.equal(kernelObjects.ids(KernelObjectType.Alarm).length, 0);
                assert.ok(!threadManager.threadUids.has(calloutWorker));
                assert.equal(memory.lwu(results), 1);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`releases external network buffers synchronously during a guest interrupt on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            // This fixture injects VBlank while the scheduler is paused.
            emulator.display.unregister();
            const {context} = emulator;
            const {threadManager, interruptManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('Network interrupt release fixture', 0, 0x20, 0x3000);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                interruptManager.stateForInterrupt = () => state;
                const assembler = new MipsAssembler();
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const intr = 'InterruptManager', line = PspInterrupts.PSP_VBLANK_INT;
                const command = 0x08930100, log = command + 0x40, handler = log + 0x40, release = handler + 0x80;
                const stubs = release + 0x100;
                const makeStub = (library: string, nid: number, address: number) => {
                    const syscall = state.syscallManager.register(modules.getByName(library).getByNid(nid));
                    assembler.assembleToMemory(memory, address, ['jr r31', 'syscall ' + syscall]);
                    return address;
                };
                const freeOne = makeStub(driver, 0xF8825DC4, stubs);
                const concat = makeStub(lib, 0x3E8DD3F8, stubs + 8);
                const prepend = makeStub(driver, 0xC3325FDC, stubs + 16);
                const isInterrupt = makeStub(intr, 0xFE28C6D9, stubs + 24);
                const wait = makeStub(kernel, 0x4E3A1105, stubs + 32);
                memory.getPointerStream(log + 48)!.writeStringz('ReleaseIrq');
                const semaphore = call(kernel, 0xD6DA4BA1, log + 48, 0, 0, 1);
                assert.ok(semaphore > 0 && semaphore < 0x80000000);
                assembler.assembleToMemory(memory, handler, [
                    'addiu r29, r29, -16', 'sw r31, 12(r29)', 'sw r16, 8(r29)', 'addu r16, r5, r0',
                    'lw r25, 0(r16)', 'lw r4, 4(r16)', 'lw r5, 8(r16)', 'lw r6, 12(r16)',
                    'jalr r25', 'nop', 'sw r2, 16(r16)', 'li r8, 1', 'sw r8, 20(r16)',
                    'lw r16, 8(r29)', 'lw r31, 12(r29)', 'jr r31', 'addiu r29, r29, 16',
                ]);
                assembler.assembleToMemory(memory, release, [
                    'addiu r29, r29, -16', 'sw r31, 12(r29)', 'sw r16, 8(r29)', 'addu r16, r5, r0',
                    'lw r8, 0(r16)', 'addiu r8, r8, 1', 'sw r8, 0(r16)', 'sw r4, 4(r16)', 'sw r6, 8(r16)',
                    'jal ' + isInterrupt, 'nop', 'sw r2, 12(r16)',
                    'li r4, ' + semaphore, 'li r5, 1', 'li r6, 0', 'jal ' + wait, 'nop', 'sw r2, 16(r16)',
                    'lw r16, 8(r29)', 'lw r31, 12(r29)', 'addiu r29, r29, 16', 'jr r31', 'li r2, 0x77',
                ]);
                const wasmEntries = new Set<number>();
                if (backend === 'wasm') {
                    const blocks = state.icache.prepareWasmBlocks()!;
                    state.icache.prepareWasmRegion(handler, blocks);
                    state.icache.prepareWasmRegion(release, blocks);
                    await blocks.flush();
                    const execute = blocks.execute.bind(blocks);
                    blocks.execute = (state, budget) => {
                        const address = state.PC;
                        const ran = execute(state, budget);
                        if (ran) wasmEntries.add(address);
                        return ran;
                    };
                }
                const slot = 4;
                assert.equal(call(intr, 0xCA04A2B9, line, slot, handler, command), 0);
                assert.equal(call(intr, 0xFB8E22EC, line, slot), 0);
                const invoke = (stub: number, packet: number, argument = 0) => {
                    memory.sw(command, stub);
                    memory.sw(command + 4, packet);
                    memory.sw(command + 8, argument);
                    memory.sw(command + 20, 0);
                    const registers = [state.PC, state.SP, state.RA, state.V0, state.getGPR(16)];
                    interruptManager.interrupt(line);
                    assert.equal(memory.lwu(command + 20), 1);
                    assert.equal([state.PC, state.SP, state.RA, state.V0, state.getGPR(16)].join(), registers.join());
                    assert.equal(state.insideInterrupt, false);
                    assert.equal(thread.waitingPromise, null);
                    return memory.lwu(command + 16);
                };
                assert.ok(call(lib, 0x0C391E9F, 0x1400) < 0x80000000);
                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, log + 20), 0);
                    return memory.lwu(log + 28);
                };
                const capacity = freeBytes();
                const make = () => {
                    const message = call(lib, 0xA493AA5F, 0, 3);
                    assert.ok(message > 0);
                    memory.sw(message + 12, 4);
                    memory.sw(message + 20, 0x04030201);
                    return message;
                };
                const external = () => {
                    const message = make(), payload = call(lib, 0x15CFE3C0, 64);
                    assert.ok(payload > 0);
                    memory.sw(payload, 0x08070605);
                    memory.sh(message + 18, 1);
                    memory.sw(message + 8, payload);
                    memory.sw(message + 48, payload);
                    memory.sw(message + 52, release);
                    memory.sw(message + 56, 64);
                    memory.sw(message + 60, log);
                    memory.sw(message + 68, message);
                    memory.sw(message + 72, message);
                    return {message, payload};
                };
                const verifyRelease = (calls: number, payload: number) => {
                    assert.equal(memory.lwu(log), calls);
                    assert.equal(memory.lwu(log + 4), payload);
                    assert.equal(memory.lwu(log + 8), 64);
                    assert.equal(memory.lwu(log + 12), 1);
                    assert.equal(memory.lwu(log + 16), SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT);
                    assert.equal(call(lib, 0x76BAD213, payload), 0);
                };
                const first = external(), next = make();
                memory.sw(first.message, next);
                assert.equal(invoke(freeOne, first.message), next);
                verifyRelease(1, first.payload);
                const suffix = external();
                invoke(concat, next, suffix.message);
                assert.equal(memory.lwu(next + 12), 8);
                assert.equal(memory.lwu(next + 24), 0x08070605);
                verifyRelease(2, suffix.payload);
                assert.equal(call(lib, 0xF56FAC82, next), 0);
                const last = external();
                const reserved = call(lib, 0x15CFE3C0, freeBytes() - 128);
                assert.ok(reserved > 0);
                assert.equal(invoke(prepend, last.message, 8), 0);
                verifyRelease(3, last.payload);
                assert.equal(call(lib, 0x76BAD213, reserved), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
                if (backend === 'wasm') assert.ok(wasmEntries.has(handler) && wasmEntries.has(release));
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`writes packet ranges and extends network buffer chains on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network packet write fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const stats = 0x08930100, source = stats + 0x20;
                memory.writeUint8Array(source, Uint8Array.from({length: 16}, (_, index) => 0x80 + index));
                assert.ok(call(lib, 0x0C391E9F, 0x1400) < 0x80000000);
                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                const capacity = freeBytes();
                const make = (header: boolean, bytes: number[]) => {
                    const address = call(lib, header ? 0x4CF15C43 : 0xA493AA5F, 0, header ? 4 : 3);
                    assert.ok(address > 0);
                    memory.sw(address + 12, bytes.length);
                    memory.writeUint8Array(memory.lwu(address + 8), Uint8Array.from(bytes));
                    return address;
                };
                const free = (address: number) => assert.equal(call(lib, 0xF56FAC82, address), 0);
                const head = make(true, [1, 2, 3, 4]), tail = make(false, [5, 6, 7, 8, 9]);
                memory.sw(head, tail);
                memory.sw(head + 24, 9);
                call(lib, 0x1560F143, head, 2, 5, source);
                assert.equal(memory.lwu(head), tail);
                assert.equal(memory.lwu(head + 24), 9);
                assert.equal(memory.readBytes(head + 48, 4).join(), '1,2,128,129');
                assert.equal(memory.readBytes(tail + 20, 5).join(), '130,131,132,8,9');
                call(driver, 0x1560F143, head, 9, 3, source);
                const appended = memory.lwu(tail);
                assert.ok(appended > 0);
                assert.equal(memory.lhu(appended + 16), 3);
                assert.equal(memory.lwu(appended + 12), 3);
                assert.equal(memory.lwu(head + 24), 12);
                free(head);

                const gap = make(true, [1, 2, 3, 4]), dirty = make(false, []);
                memory.sw(gap + 24, 4);
                memory.memset(dirty + 20, 0x55, 236);
                free(dirty);
                call(lib, 0x1560F143, gap, 252, 5, source);
                const blank = memory.lwu(gap), after = memory.lwu(blank);
                assert.equal(blank, dirty);
                assert.equal(memory.lwu(blank + 12), 236);
                assert.ok(memory.readBytes(blank + 20, 236).every(byte => byte === 0));
                assert.equal(memory.lwu(after + 12), 17);
                assert.equal(memory.lwu(gap + 24), 257);
                assert.equal(memory.readBytes(after + 32, 5).join(), '128,129,130,131,132');
                free(gap);
                assert.equal(freeBytes(), capacity);

                const limited = make(true, [1, 2, 3, 4]);
                memory.sw(limited + 24, 4);
                const reserved = call(lib, 0x15CFE3C0, freeBytes() - 400);
                assert.ok(reserved > 0);
                call(driver, 0x1560F143, limited, 239, 8, source);
                const partial = memory.lwu(limited);
                assert.ok(partial > 0);
                assert.equal(memory.lwu(limited + 24), 240);
                assert.equal(memory.lbu(partial + 255), 128);
                assert.equal(memory.lwu(partial), 0);
                free(limited);
                assert.equal(call(lib, 0x76BAD213, reserved), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`makes a middle packet range contiguous and preserves surrounding buffers on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network packet pulldown fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const stats = 0x08930100, out = stats + 0x20;
                assert.ok(call(lib, 0x0C391E9F, 0x1400) < 0x80000000);
                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                const capacity = freeBytes();
                const make = (header: boolean, start: number, bytes: number[]) => {
                    const address = call(lib, header ? 0x4CF15C43 : 0xA493AA5F, 0, header ? 4 : 3);
                    assert.ok(address > 0);
                    memory.sw(address + 8, address + start);
                    memory.sw(address + 12, bytes.length);
                    memory.writeUint8Array(address + start, Uint8Array.from(bytes));
                    return address;
                };
                const free = (address: number) => assert.equal(call(lib, 0xF56FAC82, address), 0);
                const single = make(true, 48, [1, 2, 3, 4, 5, 6]);
                memory.sw(single + 24, 6);
                assert.equal(call(lib, 0xE80F00A4, single, 2, 2, out), single);
                assert.equal(memory.lwu(out), 2);
                const split = call(driver, 0xE80F00A4, single, 2, 2, 0);
                assert.ok(split > 0 && split !== single);
                assert.equal(memory.lwu(single), split);
                assert.equal(memory.lwu(single + 12), 2);
                assert.equal(memory.lwu(split + 12), 4);
                assert.equal(memory.readBytes(split + 20, 4).join(), '3,4,5,6');
                free(single);

                const exact = make(true, 48, [1, 2]), exactTail = make(false, 20, [3, 4, 5, 6]);
                memory.sw(exact, exactTail);
                const exactRange = call(driver, 0xE80F00A4, exact, 3, 3, 0);
                assert.ok(exactRange > 0 && exactRange !== exactTail);
                assert.equal(memory.lhu(exactRange + 16), 4);
                assert.equal(memory.lwu(exactTail + 12), 1);
                assert.equal(memory.readBytes(exactRange + 20, 3).join(), '4,5,6');
                free(exact);

                const left = make(true, 252, [1, 2, 3, 4]), right = make(false, 40, [5, 6, 7, 8, 9]);
                memory.sw(left, right);
                assert.equal(call(lib, 0xE80F00A4, left, 1, 6, out), right);
                assert.equal(memory.lwu(out), 0);
                assert.equal(memory.lwu(left + 12), 1);
                assert.equal(memory.lwu(right + 8), right + 37);
                assert.equal(memory.readBytes(right + 37, 8).join(), '2,3,4,5,6,7,8,9');
                free(left);

                const head = make(true, 252, [11, 12, 13, 14]), tail = make(false, 20, [15, 16, 17, 18, 19]);
                memory.sw(head, tail);
                memory.sw(head + 24, 9);
                const inserted = call(driver, 0xE80F00A4, head, 1, 6, out);
                assert.ok(inserted > 0 && inserted !== head && inserted !== tail);
                assert.equal(memory.lwu(out), 0);
                assert.equal(memory.lwu(head + 24), 9);
                assert.equal(memory.lwu(head), inserted);
                assert.equal(memory.lwu(inserted), tail);
                assert.equal(memory.readBytes(inserted + 20, 6).join(), '12,13,14,15,16,17');
                assert.equal(memory.lwu(tail + 12), 2);
                assert.equal(memory.lwu(tail + 8), tail + 23);
                assert.equal(call(lib, 0xE80F00A4, head, 1, 12, out), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`copies ranges and duplicates external network buffers on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network copy fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const stats = 0x08930100, copyAll = 1_000_000_000;
                assert.ok(call(lib, 0x0C391E9F, 0x4000) < 0x80000000);
                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                const capacity = freeBytes();
                const make = (header: boolean, bytes: number[]) => {
                    const address = call(lib, header ? 0x4CF15C43 : 0xA493AA5F, 0, header ? 4 : 3);
                    assert.ok(address > 0);
                    memory.sw(address + 12, bytes.length);
                    memory.writeUint8Array(memory.lwu(address + 8), Uint8Array.from(bytes));
                    return address;
                };
                const makeExternal = (length: number) => {
                    const header = make(true, []), storage = call(lib, 0x15CFE3C0, length);
                    assert.ok(storage > 0);
                    memory.sh(header + 18, 11);
                    memory.sw(header + 8, storage);
                    memory.sw(header + 12, length);
                    memory.sw(header + 24, length);
                    memory.sw(header + 48, storage);
                    memory.sw(header + 52, 0);
                    memory.sw(header + 56, 0);
                    memory.sw(header + 60, length);
                    memory.sw(header + 68, header);
                    memory.sw(header + 72, header);
                    memory.writeUint8Array(storage, Uint8Array.from({length}, (_, index) => index * 3 + (index >>> 8)));
                    return {header, storage};
                };
                const free = (address: number) => assert.equal(call(lib, 0xF56FAC82, address), 0);

                const input = make(true, [1, 2, 3, 4]), tail = make(false, [5, 6, 7, 8, 9]), auxiliary = make(false, []);
                memory.sw(input, tail);
                memory.sw(input + 24, 9);
                memory.sw(input + 28, auxiliary);
                memory.sw(input + 36, 0x12345678);
                const ranged = call(lib, 0x456E3146, input, 0, 7, 0);
                assert.ok(ranged > 0 && ranged !== input);
                assert.equal(memory.lwu(ranged + 24), 7);
                assert.equal(memory.lwu(ranged + 28), auxiliary);
                assert.equal(memory.lwu(ranged + 36), 0x12345678);
                assert.equal(memory.lhu(input + 18), 2);
                assert.equal(memory.lwu(input + 28), 0);
                assert.equal(memory.readBytes(memory.lwu(memory.lwu(ranged) + 8), 3).join(), '5,6,7');
                free(ranged);
                const offset = call(driver, 0x456E3146, input, 4, 3, 0);
                assert.ok(offset > 0);
                assert.equal(memory.lhu(offset + 18), 0);
                assert.equal(memory.readBytes(offset + 20, 3).join(), '5,6,7');
                free(offset);
                assert.equal(call(lib, 0x456E3146, input, 0, 0, 0), 0);
                free(input);
                assert.equal(freeBytes(), capacity);

                const external = makeExternal(2300);
                const shared = call(driver, 0x456E3146, external.header, 17, 7, 0);
                assert.equal(memory.lwu(shared + 8), external.storage + 17);
                assert.equal(memory.lwu(shared + 68), external.header);
                assert.equal(memory.lwu(external.header + 68), shared);
                const separate = call(lib, 0x6AB53C27, external.header, 0, copyAll, 0);
                const second = memory.lwu(separate);
                assert.ok(separate > 0 && second > 0);
                assert.equal(memory.lwu(separate + 12), 2048);
                assert.equal(memory.lwu(second + 12), 252);
                assert.equal(memory.lwu(separate + 24), 2300);
                assert.equal(memory.lhu(separate + 18), 11);
                assert.equal(memory.lhu(second + 18), 9);
                assert.equal(memory.lbu(memory.lwu(second + 8)), 8);
                const independent = memory.lwu(separate + 8);
                assert.ok(independent !== external.storage);
                memory.sb(external.storage + 17, 0x9a);
                assert.equal(memory.lbu(memory.lwu(shared + 8)), 0x9a);
                assert.equal(memory.lbu(independent + 17), 51);
                free(separate);
                free(external.header);
                assert.equal(memory.lwu(shared + 68), shared);
                assert.equal(memory.lbu(memory.lwu(shared + 8)), 0x9a);
                free(shared);
                assert.equal(freeBytes(), capacity);

                const limited = makeExternal(352);
                const reservation = call(lib, 0x15CFE3C0, freeBytes() - 920);
                assert.ok(reservation > 0);
                const inline = call(driver, 0x6AB53C27, limited.header, 0, 350, 0);
                assert.equal(memory.lhu(inline + 18), 2);
                assert.equal(memory.lwu(inline + 12), 208);
                const rest = memory.lwu(inline);
                assert.equal(memory.lwu(rest + 12), 142);
                assert.equal(memory.lbu(memory.lwu(rest + 8)), 112);
                free(inline);
                free(limited.header);
                assert.equal(call(lib, 0x76BAD213, reservation), 0);
                assert.equal(freeBytes(), capacity);

                const shortPool = make(true, [1, 2, 3]), shortTail = make(false, [4, 5, 6]), shortAux = make(false, []);
                memory.sw(shortPool, shortTail);
                memory.sw(shortPool + 28, shortAux);
                const nearlyFull = call(lib, 0x15CFE3C0, freeBytes() - 400);
                const beforeFailure = freeBytes();
                assert.ok(nearlyFull > 0 && beforeFailure > 264 && beforeFailure < 528);
                assert.equal(call(lib, 0x456E3146, shortPool, 0, 6, 0), 0);
                assert.equal(memory.lwu(shortPool + 28), 0);
                assert.equal(freeBytes(), beforeFailure + 264);
                assert.equal(memory.lwu(shortPool), shortTail);
                free(shortPool);
                assert.equal(call(lib, 0x76BAD213, nearlyFull), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`pulls up fragmented network headers with the firmware configuration on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network pullup fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const stats = 0x08930100, config = stats + 0x20;
                assert.equal(call(lib, 0x5FB31C72, config, config + 4, config + 8, config + 12), 0);
                assert.equal(memory.lwu(config + 4), 0);
                call(driver, 0x62B20015, 0x102, 10, 0x304, 0xffffaabb);
                memory.sw(config + 4, 0x1234);
                assert.equal(call(lib, 0x5FB31C72, config, 0, config + 8, config + 12), 0);
                assert.equal(memory.lwu(config), 0x102);
                assert.equal(memory.lwu(config + 4), 0x1234);
                assert.equal(memory.lwu(config + 8), 0x304);
                assert.equal(memory.lwu(config + 12), 0xffffaabb);
                assert.equal(call(driver, 0x5FB31C72, config, (config + 4) | 0x80000000, 0, 0), SceKernelErrors.ERROR_NET_INVALID_ARG);
                assert.equal(call('sceNet', 0x39AF39A6, 0x1000, 0x20, 0x1000, 0x20, 0x1000), 0);
                assert.equal(call(lib, 0x5FB31C72, config, config + 4, config + 8, config + 12), 0);
                assert.ok(memory.readBytes(config, 16).every(byte => byte === 0));
                assert.equal(call('sceNet', 0x281928A9), 0);
                call(driver, 0x62B20015, 0, 10, 0, 0);

                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                assert.ok(call(lib, 0x0C391E9F, 0x1200) < 0x80000000);
                const capacity = freeBytes();
                const make = (header: boolean, bytes: number[]) => {
                    const address = call(lib, header ? 0x4CF15C43 : 0xA493AA5F, 0, 1);
                    assert.ok(address > 0);
                    memory.sw(address + 12, bytes.length);
                    memory.writeUint8Array(memory.lwu(address + 8), Uint8Array.from(bytes));
                    return address;
                };
                const header = make(true, [1, 2]), tail = make(false, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
                memory.sw(header, tail);
                memory.sw(header + 24, 14);
                assert.equal(call(driver, 0x49EDBB18, header, 5), header);
                assert.equal(memory.lwu(header + 12), 12);
                assert.equal(memory.lwu(header + 24), 14);
                assert.equal(memory.readBytes(header + 48, 12).join(), '1,2,3,4,5,6,7,8,9,10,11,12');
                assert.equal(memory.lwu(tail + 8), tail + 30);
                assert.equal(memory.lwu(tail + 12), 2);
                assert.equal(call(lib, 0xF56FAC82, header), 0);

                call(lib, 0x0FB8AE0D);
                assert.equal(call(driver, 0x5FB31C72, config, config + 4, config + 8, config + 12), 0);
                assert.ok(memory.readBytes(config, 16).every(byte => byte === 0));
                const terminal = make(true, [101, 102, 103, 104]);
                memory.sw(terminal + 24, 4);
                memory.sw(terminal + 36, 0xaabbccdd);
                const pulled = call(lib, 0x49EDBB18, terminal, 2);
                assert.ok(pulled > 0 && pulled !== terminal);
                assert.equal(memory.lwu(pulled), terminal);
                assert.equal(memory.lhu(pulled + 18), 2);
                assert.equal(memory.lhu(terminal + 18), 0);
                assert.equal(memory.lwu(pulled + 36), 0xaabbccdd);
                assert.equal(memory.lwu(pulled + 12), 2);
                assert.equal(memory.lwu(terminal + 12), 2);
                assert.equal(call(lib, 0xF56FAC82, pulled), 0);
                const short = make(false, [1, 2]);
                memory.sw(short, make(false, [3]));
                assert.equal(call(lib, 0x49EDBB18, short, 4), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`releases shared external network storage in the guest thread on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                let caller = context.threadManager.create('Network buffer release', 0, 0x20, 0x2000);
                let signaler = context.threadManager.create('Network buffer release signaler', 0, 0x30, 0x2000);
                caller.id = context.threadManager.threadUids.allocate(caller);
                signaler.id = context.threadManager.threadUids.allocate(signaler);
                context.symbolLookup = {getSymbolAt: () => null};
                const interpreted = backend === 'interpreter';
                let {memory, call} = syscallFixture(interpreted, context, caller.state);
                let signal = syscallFixture(interpreted, context, signaler.state).call;
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const stats = 0x08930100, name = stats + 0x20, log = name + 0x20, callback = log + 0x40, wait = callback + 0x80;
                const freeBytes = () => {
                    assert.equal(signal(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                memory.getPointerStream(name)!.writeStringz('ReleaseBuffer');
                const uid = signal(kernel, 0xD6DA4BA1, name, 0, 0, 1);
                assert.ok(uid > 0 && uid < 0x80000000);
                const syscall = caller.state.syscallManager.register(context.moduleManager.getByName(kernel).getByNid(0x4E3A1105));
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, wait, ['jr r31', 'syscall ' + syscall]);
                assembler.assembleToMemory(memory, callback, [
                    'lw r8, 0(r5)', 'addiu r8, r8, 1', 'sw r8, 0(r5)', 'sw r4, 4(r5)', 'sw r6, 8(r5)',
                    'addiu r29, r29, -16', 'sw r31, 12(r29)',
                    'li r4, ' + uid, 'li r5, 1', 'li r6, 0', 'jal ' + wait, 'nop',
                    'lw r31, 12(r29)', 'addiu r29, r29, 16', 'jr r31', 'li r2, 123',
                ]);
                const runCallback = () => {
                    for (let step = 0; step < 20 && caller.state.PC !== CpuSpecialAddresses.EXIT_INTERRUPT && !caller.waitingPromise; step++) {
                        CpuExecutor.executeAtPCAsync(caller.state);
                    }
                    return caller.state.V0 >>> 0;
                };
                assert.ok(call(lib, 0x0C391E9F, 0x1800) < 0x80000000);
                const capacity = freeBytes();
                const first = call(lib, 0x4CF15C43, 0, 1), last = call(driver, 0xA493AA5F, 0, 1);
                const auxiliary = call(lib, 0x4CF15C43, 0, 1), nested = call(lib, 0xA493AA5F, 0, 1);
                const successor = call(lib, 0xA493AA5F, 0, 1), data = call(lib, 0x15CFE3C0, 64);
                assert.ok([first, last, auxiliary, nested, successor, data].every(address => address > 0));
                const markExternal = (message: number, storage: number, flags: number) => {
                    memory.sh(message + 18, flags | memory.lhu(message + 18));
                    memory.sw(message + 8, storage);
                    memory.sw(message + 12, 4);
                    memory.sw(message + 48, storage);
                    memory.sw(message + 52, callback);
                    memory.sw(message + 56, 64);
                    memory.sw(message + 60, log);
                    memory.sw(message + 68, message);
                    memory.sw(message + 72, message);
                };
                markExternal(first, data, 1);
                markExternal(last, data, 1);
                for (const offset of [68, 72]) {
                    memory.sw(first + offset, last);
                    memory.sw(last + offset, first);
                }
                memory.sw(first + 28, auxiliary);
                memory.sw(auxiliary + 28, nested);
                memory.sw(first, successor);
                memory.sw(last, successor);
                assert.equal(call(driver, 0xF8825DC4, first), successor);
                assert.equal(memory.lwu(last + 68), last);
                assert.equal(memory.lwu(last + 72), last);
                assert.equal(memory.lwu(log), 0);
                assert.equal(freeBytes(), capacity - 2 * 264 - 72);

                call(lib, 0xF8825DC4, last);
                runCallback();
                assert.ok(caller.waitingPromise);
                assert.equal(memory.lwu(log), 1);
                assert.equal(memory.lwu(log + 4), data);
                assert.equal(memory.lwu(log + 8), 64);
                assert.equal(freeBytes(), capacity - 2 * 264 - 72);
                signal(lib, 0x62B20015, 0x10, 10, 0x30, 0x40);
                await emulator.saveState();
                signal(driver, 0x0FB8AE0D);
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                assert.equal(runCallback(), successor);
                assert.equal(freeBytes(), capacity - 264 - 72);
                await emulator.loadState();
                caller = context.threadManager.threadUids.get(caller.id)!;
                signaler = context.threadManager.threadUids.get(signaler.id)!;
                ({memory, call} = syscallFixture(interpreted, context, caller.state));
                signal = syscallFixture(interpreted, context, signaler.state).call;
                assert.ok(caller.waitingPromise);
                assert.equal(signal(lib, 0x5FB31C72, 0, stats + 12, 0, 0), 0);
                assert.equal(memory.lwu(stats + 12), 10);
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                assert.equal(runCallback(), successor);
                ({memory, call} = syscallFixture(interpreted, context, caller.state));
                assert.equal(memory.lwu(log), 1);
                assert.equal(call(lib, 0x76BAD213, data), 0);
                const restoredSyscall = caller.state.syscallManager.register(context.moduleManager.getByName(kernel).getByNid(0x4E3A1105));
                assembler.assembleToMemory(memory, wait, ['jr r31', 'syscall ' + restoredSyscall]);

                const suffix = call(lib, 0xA493AA5F, 0, 1), payload = call(lib, 0x15CFE3C0, 64);
                const afterSuffix = call(lib, 0x4CF15C43, 0, 1);
                markExternal(suffix, payload, 1);
                markExternal(afterSuffix, call(lib, 0x15CFE3C0, 64), 9);
                memory.sw(suffix, afterSuffix);
                memory.sw(successor + 12, 0);
                memory.sw(payload, 0x12345678);
                memory.sw(memory.lwu(afterSuffix + 8), 0x89abcdef);
                call(driver, 0x3E8DD3F8, successor, suffix);
                assert.equal(memory.lwu(successor + 12), 4);
                assert.equal(caller.state.PC, callback);
                runCallback();
                assert.ok(caller.waitingPromise, 'The concatenation callback must wait inside the caller');
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                runCallback();
                assert.equal(memory.lwu(log), 2);
                assert.equal(memory.lwu(successor + 12), 8);
                assert.equal(memory.lwu(successor + 20), 0x12345678);
                assert.equal(memory.lwu(successor + 24), 0x89abcdef);
                assert.equal(call(lib, 0x76BAD213, payload), 0);
                assert.equal(call(lib, 0xF56FAC82, successor), 0);

                const externalHead = call(lib, 0x4CF15C43, 0, 1), externalData = call(lib, 0x15CFE3C0, 64);
                const unconsumed = call(lib, 0xA493AA5F, 0, 1);
                markExternal(externalHead, externalData, 1);
                memory.sw(externalHead, unconsumed);
                memory.sw(unconsumed + 12, 6);
                memory.sw(externalData, 0x66554433);
                call(driver, 0x62B20015, 0, 10, 0, 0);
                call(driver, 0x49EDBB18, externalHead, 4);
                runCallback();
                assert.ok(caller.waitingPromise);
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                const pulled = runCallback();
                assert.ok(pulled > 0 && pulled !== externalHead);
                assert.equal(memory.lwu(pulled + 12), 4);
                assert.equal(memory.lwu(pulled), unconsumed);
                assert.equal(memory.lwu(pulled + 48), 0x66554433);
                assert.equal(memory.lwu(log), 3);
                assert.equal(call(lib, 0x76BAD213, externalData), 0);
                assert.equal(call(lib, 0xF56FAC82, pulled), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`allocates, extends and releases inline network buffers on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network buffer fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const stats = 0x08930100;
                const freeBytes = () => {
                    assert.equal(call(lib, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                assert.equal(call(lib, 0xA493AA5F, 0, 1), 0);
                const id = call(lib, 0x0C391E9F, 0x500);
                assert.ok(id > 0 && id < 0x80000000);
                const capacity = freeBytes();
                const dirty = () => {
                    const address = call(lib, 0x15CFE3C0, 256);
                    assert.ok(address > 0);
                    memory.memset(address, 0xa7, 256);
                    assert.equal(call(lib, 0x76BAD213, address), 0);
                    return address;
                };
                const ordinary = dirty();
                assert.equal(call(driver, 0xA493AA5F, 0, 0x1abcd), ordinary);
                assert.equal(memory.lwu(ordinary), 0);
                assert.equal(memory.lwu(ordinary + 4), 0);
                assert.equal(memory.lwu(ordinary + 8), ordinary + 20);
                assert.equal(memory.lwu(ordinary + 12), 0xa7a7a7a7);
                assert.equal(memory.lhu(ordinary + 16), 0xabcd);
                assert.equal(memory.lhu(ordinary + 18), 0);
                assert.equal(memory.lbu(ordinary + 255), 0xa7);
                const header = dirty();
                assert.equal(call(lib, 0x4CF15C43, 0, 7), header);
                assert.equal(memory.lwu(header + 8), header + 48);
                assert.equal(memory.lhu(header + 18), 2);
                assert.equal(memory.lwu(header + 28), 0);
                const cleared = dirty();
                assert.equal(call(driver, 0x59F0D619, 0, 8), cleared);
                assert.equal(memory.lwu(cleared + 12), 0xa7a7a7a7);
                assert.ok(memory.readBytes(cleared + 20, 236).every(byte => byte === 0));
                const charge = 264;
                assert.equal(freeBytes(), capacity - 3 * charge);

                memory.sw(ordinary, header);
                memory.sw(ordinary + 4, cleared);
                assert.equal(call(driver, 0xF8825DC4, ordinary), header);
                assert.equal(freeBytes(), capacity - 2 * charge);
                memory.sw(header + 28, cleared);
                memory.sw(header + 12, 3);
                memory.sw(header + 24, 3);
                memory.sw(header + 36, 0x12345678);
                memory.writeUint8Array(header + 48, Uint8Array.of(7, 8, 9));
                const prefix = call(lib, 0xC3325FDC, header, 5, 0);
                assert.ok(prefix > 0 && prefix !== header);
                assert.equal(memory.lwu(prefix), header);
                assert.equal(memory.lwu(prefix + 8), prefix + 248);
                assert.equal(memory.lwu(prefix + 12), 5);
                assert.equal(memory.lwu(prefix + 24), 3);
                assert.equal(memory.lwu(prefix + 28), cleared);
                assert.equal(memory.lwu(prefix + 36), 0x12345678);
                assert.equal(memory.lhu(header + 18), 0);
                assert.equal(memory.lwu(header + 28), 0);
                assert.equal(call(lib, 0xF8825DC4, prefix), header);
                assert.equal(freeBytes(), capacity - charge);

                const next = call(driver, 0x59F0D619, 0, 8);
                memory.sw(next + 12, 2);
                memory.writeUint8Array(next + 20, Uint8Array.of(10, 11));
                memory.sw(header + 4, stats);
                call(driver, 0x3E8DD3F8, header, next);
                assert.equal(memory.lwu(header), 0);
                assert.equal(memory.lwu(header + 4), stats);
                assert.equal(memory.lwu(header + 12), 5);
                assert.equal(memory.readBytes(header + 48, 5).join(), '7,8,9,10,11');
                const last = call(driver, 0xA493AA5F, 0, 7);
                memory.sw(last + 12, 1);
                memory.sw(header + 8, header + 250);
                call(lib, 0x3E8DD3F8, header, last);
                assert.equal(memory.lwu(header), last, 'A merged end exactly at the inline buffer limit must remain a linked fragment');
                const auxiliary = call(lib, 0xA493AA5F, 0, 7);
                memory.sh(header + 18, 2);
                memory.sw(header + 28, auxiliary);
                assert.equal(call(lib, 0xF56FAC82, header), 0);
                assert.equal(freeBytes(), capacity);

                const full: number[] = [];
                for (let buffer = call(lib, 0xA493AA5F, 0, 1); buffer; buffer = call(lib, 0xA493AA5F, 0, 1)) full.push(buffer);
                assert.ok(full.length > 1);
                const remaining = freeBytes();
                assert.equal(call(lib, 0xC3325FDC, full.shift()!, 8, 0), 0);
                assert.equal(freeBytes(), remaining + charge);
                for (const buffer of full) assert.equal(call(lib, 0xF8825DC4, buffer), 0);
                assert.equal(freeBytes(), capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`waits for interface semaphores shared with the kernel on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const waiter = context.threadManager.create('Network semaphore waiter', 0, 0x20, 0x2000);
                const signaler = context.threadManager.create('Network semaphore signaler', 0, 0x30, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, waiter.state);
                const signal = syscallFixture(backend === 'interpreter', context, signaler.state).call;
                const name = 0x08930100, timeout = name + 0x20;
                memory.getPointerStream(name)!.writeStringz('SceNetFixture');
                const id = call('ThreadManForUser', 0xD6DA4BA1, name, 0, 1, 2, 0);
                assert.ok(id > 0 && id < 0x80000000);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';

                assert.equal(call(lib, 0x2162EE67, id, 1), 0);
                assert.equal(call(driver, 0x2162EE67, id, 1), SceKernelErrors.ERROR_KERNEL_SEMA_ZERO);
                assert.equal(call(driver, 0x30602CE9, id, 2), 0);
                assert.equal(call('ThreadManForUser', 0x58B1F937, id, 2), 0);
                assert.equal(call(driver, 0xD5DA7B3C, id, 1, timeout | 0x80000000), SceKernelErrors.ERROR_NET_INVALID_ARG);
                assert.equal(call(lib, 0x2162EE67, id, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_COUNT);

                memory.sw(timeout, 100000);
                call(lib, 0xD5DA7B3C, id, 1, timeout);
                assert.ok(waiter.waitingPromise);
                assert.equal(signal(lib, 0x30602CE9, id, 1), 0);
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                assert.ok(memory.lwu(timeout) > 0 && memory.lwu(timeout) < 100000);
                assert.equal(call(driver, 0x2162EE67, id, 1), SceKernelErrors.ERROR_KERNEL_SEMA_ZERO);

                assert.equal(signal('ThreadManForUser', 0x3F53E640, id, 1), 0);
                assert.equal(call(driver, 0xD5DA7B3C, id, 1, 0), 0);
                assert.equal(call('ThreadManForUser', 0x28B6489C, id), 0);
                assert.equal(call(lib, 0xD5DA7B3C, id, 1, 0), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
            } finally {
                emulator.stop();
            }
        });

        it(`moves Ethernet packets through the driver and library queues on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network interface queue fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const name = 0x08930100, stats = name + 0x20;
                const handle = 0x08930200, interfaceRecord = handle + 0x40;
                memory.getPointerStream(name)!.writeStringz('SceNetQueue');
                const flag = call(kernel, 0x55C20A00, name, 0x200, 0);
                const semaphore = call(kernel, 0xD6DA4BA1, name, 0, 0, 1);
                assert.ok(flag > 0 && flag < 0x80000000 && semaphore > 0 && semaphore < 0x80000000);
                memory.sw(handle, interfaceRecord);
                memory.sw(interfaceRecord + 0x100, semaphore);

                assert.equal(call(driver, 0xFD8585E1, 100, 5000), 0);
                assert.equal(call(lib, 0x30F69334, flag), 0);
                const pool = call(lib, 0x0C391E9F, 0x1000);
                assert.ok(pool > 0 && pool < 0x80000000);
                const packet = (broadcast = false) => {
                    const address = call(lib, 0x15CFE3C0, 96);
                    assert.ok(address > 0);
                    memory.memset(address, 0, 96);
                    const data = address + 40;
                    memory.sw(address + 8, data);
                    memory.sw(address + 12, 14);
                    memory.sh(address + 18, 2);
                    memory.sw(address + 24, 14);
                    memory.writeUint8Array(data, Uint8Array.of(...(broadcast ? [255, 255, 255, 255, 255, 255] : [2, 1, 2, 3, 4, 5]),
                        2, 0, 0, 0, 0, 1, 8, 0));
                    return address;
                };
                const first = packet(), second = packet(true), third = packet();
                call(driver, 0xC28F6FF2, handle, first);
                call(driver, 0xC28F6FF2, handle, second);
                assert.equal(call(kernel, 0x30FD48F0, flag, 4, 0x20, 0), 0);
                assert.equal(memory.lwu(first + 20), interfaceRecord);
                assert.equal(memory.lwu(first + 4), second);
                assert.equal(memory.lhu(second + 18), 0x102);
                assert.equal(call(driver, 0xE440A7D8), first);
                assert.equal(memory.lwu(first + 4), 0);
                assert.equal(call(lib, 0xE440A7D8), second);
                assert.equal(call(lib, 0xE440A7D8), 0);

                call(driver, 0x16246B99, handle, first);
                call(driver, 0x16246B99, handle, second);
                assert.equal(memory.lwu(handle + 24), second);
                assert.equal(memory.lwu(handle + 28), first);
                assert.equal(memory.lwu(handle + 32), 2);
                assert.equal(call(driver, 0xE2F4F1C9, handle), second);
                assert.equal(memory.lwu(second + 4), 0);
                assert.equal(call(driver, 0xE2F4F1C9, handle), first);
                assert.equal(memory.lwu(handle + 28), 0);
                assert.equal(memory.lwu(handle + 32), 0);
                assert.equal(call(kernel, 0x30FD48F0, flag, 8, 0x20, 0), 0);
                assert.equal(call(driver, 0xE2F4F1C9, handle), 0);
                assert.equal(call(kernel, 0x30FD48F0, flag, 8, 0x20, 0), 0);

                call(driver, 0xF94BAF52, handle, 0x1234, 0x89abcdef);
                assert.equal(memory.lwu(interfaceRecord + 0x10c), 0x89abcdef);
                assert.equal(call(kernel, 0x58B1F937, semaphore, 1), 0);
                assert.equal(call(lib, 0x76BAD213, first), 0);
                assert.equal(call(lib, 0x76BAD213, second), 0);

                call(driver, 0xC28F6FF2, handle, third);
                assert.equal(call(kernel, 0x30FD48F0, flag, 4, 0x20, 0), 0);
                call(driver, 0xB9096E48);
                assert.equal(call(lib, 0xE440A7D8), 0);
                assert.equal(call(lib, 0x4C2886CB, stats), 0);
                assert.equal(memory.lwu(stats + 8), 0xfe0);
                assert.equal(call(driver, 0xE2F4F1C9, handle), 0);
                assert.equal(call(kernel, 0x30FD48F0, flag, 8, 0, 0), SceKernelErrors.ERROR_KERNEL_EVENT_FLAG_POLL_FAILED);
                assert.equal(call(driver, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`waits for guest acknowledgement when attaching and detaching an Ethernet interface on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                let driverThread = context.threadManager.create('Network device', 0, 0x20, 0x2000);
                let workerThread = context.threadManager.create('Network worker', 0, 0x30, 0x2000);
                driverThread.id = context.threadManager.threadUids.allocate(driverThread);
                workerThread.id = context.threadManager.threadUids.allocate(workerThread);
                context.symbolLookup = {getSymbolAt: () => null};
                let {memory, call} = syscallFixture(backend === 'interpreter', context, driverThread.state);
                let worker = syscallFixture(backend === 'interpreter', context, workerThread.state).call;
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const handle = 0x08930200, name = handle + 0x40, mac = name + 0x20, output = mac + 0x10;
                const other = handle + 0x100;
                memory.getPointerStream(name)!.writeStringz('eth0');
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                const flag = worker(kernel, 0x55C20A00, name, 0x200, 0);
                assert.equal(call(lib, 0x30F69334, flag), 0);
                assert.equal(call(driver, 0x16042084, handle), SceKernelErrors.ERROR_OUT_OF_MEMORY);
                assert.ok(call(lib, 0x0C391E9F, 0x2000) < 0x80000000);
                assert.equal(call(driver, 0x16042084, handle), 0);
                const record = memory.lwu(handle);
                assert.ok(record !== 0);
                const ioctlWait = memory.lwu(record + 0x100), ioctlLock = memory.lwu(record + 0x104);
                assert.equal(worker(kernel, 0x58B1F937, ioctlWait, 1), SceKernelErrors.ERROR_KERNEL_SEMA_ZERO);
                assert.equal(worker(kernel, 0x58B1F937, ioctlLock, 1), 0);

                call(driver, 0xAE81C0CB, handle, mac, name);
                assert.ok(driverThread.waitingPromise);
                assert.equal(memory.getPointerStream(record + 20)!.readStringz(16), 'eth0');
                assert.equal(memory.readBytes(record + 0xec, 6).join(), '2,1,2,3,4,5');
                assert.equal(worker(driver, 0xAE81C0CB, handle, mac, name), SceKernelErrors.ERROR_BUSY);
                assert.equal(worker(kernel, 0x30FD48F0, flag, 1, 0x20, 0), 0);
                assert.equal(worker(lib, 0xB8188F96, output, output + 4), 0);
                assert.equal(memory.lwu(output), record);
                const attach = memory.lwu(output + 4);
                assert.equal(worker(driver, 0xB8188F96, output, output + 4), SceKernelErrors.ERROR_NET_NO_INTERFACE_EVENT);
                await emulator.saveState();
                assert.ok(driverThread.releaseWait());
                assert.equal(worker(kernel, 0x58B1F937, attach, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                await emulator.loadState();
                driverThread = context.threadManager.threadUids.get(driverThread.id)!;
                workerThread = context.threadManager.threadUids.get(workerThread.id)!;
                ({memory, call} = syscallFixture(backend === 'interpreter', context, driverThread.state));
                worker = syscallFixture(backend === 'interpreter', context, workerThread.state).call;
                assert.ok(driverThread.waitingPromise);
                assert.equal(worker(kernel, 0x3F53E640, attach, 1), 0);
                assert.equal(driverThread.waitingPromise, null);
                assert.equal(driverThread.state.V0, 0);
                assert.equal(worker(kernel, 0x58B1F937, attach, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);

                const packet = () => {
                    const address = call(lib, 0x15CFE3C0, 96);
                    assert.ok(address > 0);
                    memory.memset(address, 0, 96);
                    memory.sw(address + 8, address + 40);
                    memory.sw(address + 12, 14);
                    memory.sh(address + 18, 2);
                    memory.sw(address + 24, 14);
                    memory.sb(address + 40, 2);
                    memory.sb(address + 52, 8);
                    return address;
                };
                const ownRx = packet(), otherRx = packet(), ownTx = packet();
                memory.sw(other, other + 0x20);
                call(driver, 0xC28F6FF2, handle, ownRx);
                call(driver, 0xC28F6FF2, other, otherRx);
                call(driver, 0x16246B99, handle, ownTx);
                call(driver, 0x54D1AEA1, handle);
                assert.ok(driverThread.waitingPromise);
                assert.equal(memory.lwu(handle + 24), ownTx);
                assert.equal(worker(driver, 0x54D1AEA1, handle), SceKernelErrors.ERROR_BUSY);
                assert.equal(worker(lib, 0xE440A7D8), otherRx);
                assert.equal(worker(lib, 0xE440A7D8), 0);
                assert.equal(worker(kernel, 0x30FD48F0, flag, 2, 0x20, 0), 0);
                assert.equal(worker(driver, 0x4FB43BCE, output, output + 4), 0);
                assert.equal(memory.lwu(output), record);
                const detach = memory.lwu(output + 4);
                assert.equal(worker(lib, 0x4FB43BCE, output, output + 4), SceKernelErrors.ERROR_NET_NO_INTERFACE_EVENT);
                assert.equal(worker(kernel, 0x3F53E640, detach, 1), 0);
                assert.equal(driverThread.waitingPromise, null);
                assert.equal(memory.lwu(handle + 24), 0);
                assert.equal(memory.lwu(handle + 28), 0);
                assert.equal(memory.lwu(handle + 32), 0);
                assert.equal(worker(kernel, 0x58B1F937, detach, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                call(lib, 0x76BAD213, otherRx);
                assert.equal(call(driver, 0xC9344A59, handle), 0);
                assert.equal(call(driver, 0xC9344A59, handle), SceKernelErrors.ERROR_NOT_FOUND);
                assert.equal(worker(kernel, 0x58B1F937, ioctlWait, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                assert.equal(worker(kernel, 0x58B1F937, ioctlLock, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                assert.equal(call(lib, 0x4C2886CB, output), 0);
                assert.equal(memory.lwu(output + 8), 0x1fe0);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`delivers per-interface events and exposes the registered Ethernet identity on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const sender = context.threadManager.create('Network event sender', 0, 0x30, 0x2000);
                const reader = context.threadManager.create('Network event reader', 0, 0x20, 0x2000);
                const interpreted = backend === 'interpreter';
                const {memory, call} = syscallFixture(interpreted, context, sender.state);
                const receive = syscallFixture(interpreted, context, reader.state).call;
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const handle = 0x08930200, name = handle + 0x40, mac = name + 0x20, out = mac + 0x10;
                memory.getPointerStream(name)!.writeStringz('eth0');
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                const events = receive(kernel, 0x55C20A00, name, 0, 0);
                const lifecycle = receive(kernel, 0x55C20A00, name, 0, 0);
                assert.equal(call(lib, 0x30F69334, lifecycle), 0);
                assert.ok(call(lib, 0x0C391E9F, 0x1000) < 0x80000000);
                assert.equal(call(driver, 0x16042084, handle), 0);
                const record = memory.lwu(handle);
                call(driver, 0xAE81C0CB, handle, mac, name);
                assert.ok(sender.waitingPromise);
                assert.equal(receive(lib, 0xB8188F96, out, out + 4), 0);
                assert.equal(receive(kernel, 0x3F53E640, memory.lwu(out + 4), 1), 0);
                assert.equal(sender.waitingPromise, null);

                assert.equal(call(driver, 0x9CBA24D4, name), handle);
                assert.equal(call(driver, 0xC5623112, handle, out), 0);
                assert.equal(memory.readBytes(out, 6).join(), '2,1,2,3,4,5');
                assert.equal(call(driver, 0xC6D14282, handle, 0x89abcdef), 0);
                assert.equal(call(driver, 0xD5AD6DEA, handle), 0x89abcdef);
                assert.equal(memory.lwu(handle + 4), 0x89abcdef);
                assert.equal(call(driver, 0xD5AD6DEA, 0), 0);

                const other = handle + 0xc0, secondName = other + 0x30;
                assert.equal(call(driver, 0x16042084, other), 0);
                memory.getPointerStream(memory.lwu(other) + 20)!.writeStringz('eth1');
                memory.getPointerStream(secondName)!.writeStringz('eth1');
                assert.equal(call(driver, 0x9CBA24D4, secondName), other);
                assert.equal(call(driver, 0xC9344A59, other), 0);

                // This is the list and flag registration written by the guest network worker.
                const firstLink = record + 0x110, tailLink = record + 0x114;
                memory.sw(firstLink, 0);
                memory.sw(tailLink, firstLink);
                call(driver, 0x263767F6, handle, 0x51, 0x10203040);
                assert.equal(memory.lwu(firstLink), 0);

                const bit = 0x20;
                memory.sw(record + 0x118, events);
                memory.sw(record + 0x11c, bit);
                receive(kernel, 0x402FCF22, events, bit, 0x20, out, 0);
                assert.ok(reader.waitingPromise);
                call(driver, 0x263767F6, handle, 0x52, 0x11223344);
                assert.equal(reader.waitingPromise, null);
                assert.equal(memory.lwu(out), bit);
                call(driver, 0x263767F6, handle, 0x53, 0x99aabbcc);
                assert.equal(receive(kernel, 0x30FD48F0, events, bit, 0x20, out), 0);
                const first = memory.lwu(firstLink), second = memory.lwu(first);
                assert.ok(first > 0 && second > 0 && first !== second);
                assert.equal(memory.lwu(first + 4), firstLink);
                assert.equal(memory.lwu(first + 8), 0x52);
                assert.equal(memory.lwu(first + 12), 0x11223344);
                assert.equal(memory.lwu(second), 0);
                assert.equal(memory.lwu(second + 4), first);
                assert.equal(memory.lwu(second + 8), 0x53);
                assert.equal(memory.lwu(second + 12), 0x99aabbcc);
                assert.equal(memory.lwu(tailLink), second);
                assert.equal(call(lib, 0x4C2886CB, out), 0);
                assert.equal(memory.lwu(out + 8), 0xfe0 - 328 - 48);

                assert.equal(call(driver, 0xC9344A59, handle), 0);
                assert.equal(call(driver, 0x9CBA24D4, name), 0);
                assert.equal(call(driver, 0xC5623112, handle, out), SceKernelErrors.ERROR_NOT_FOUND);
                assert.equal(call(lib, 0x4C2886CB, out), 0);
                assert.equal(memory.lwu(out + 8), 0xfe0);
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`dispatches Ethernet controls through their registered guest callbacks on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                let caller = context.threadManager.create('Network control caller', 0, 0x20, 0x2000);
                let signaler = context.threadManager.create('Network control reply', 0, 0x30, 0x2000);
                caller.id = context.threadManager.threadUids.allocate(caller);
                signaler.id = context.threadManager.threadUids.allocate(signaler);
                context.symbolLookup = {getSymbolAt: () => null};
                const interpreted = backend === 'interpreter';
                let {memory, call} = syscallFixture(interpreted, context, caller.state);
                let signal = syscallFixture(interpreted, context, signaler.state).call;
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const handle = 0x08930200, name = handle + 0x40, observed = handle + 0x80;
                const up = handle + 0x100, down = up + 0x40, start = down + 0x40, ioctl = start + 0x40;
                const waitStub = ioctl + 0x80, argument = waitStub + 0x20;
                const assembler = new MipsAssembler();
                const observe = ['lui r8, ' + (observed >>> 16), 'ori r8, r8, ' + (observed & 0xffff)];
                memory.getPointerStream(name)!.writeStringz('SceNetControl');
                const uid = signal(kernel, 0xD6DA4BA1, name, 0, 0, 1);
                assert.ok(uid > 0 && uid < 0x80000000);
                const waitExport = context.moduleManager.getByName(kernel).getByNid(0x4E3A1105);
                const syscall = caller.state.syscallManager.register(waitExport);
                assembler.assembleToMemory(memory, waitStub, ['jr r31', 'syscall ' + syscall]);
                assembler.assembleToMemory(memory, up, [...observe, 'sw r4, 0(r8)', 'jr r31', 'li r2, 67']);
                assembler.assembleToMemory(memory, down, [...observe, 'sw r4, 4(r8)', 'jr r31', 'li r2, 71']);
                assembler.assembleToMemory(memory, start, [...observe, 'sw r4, 8(r8)', 'lw r9, 24(r4)', 'sw r9, 12(r8)',
                    'lw r9, 32(r4)', 'sw r9, 16(r8)', 'jr r31', 'li r2, 73']);
                assembler.assembleToMemory(memory, ioctl, [
                    ...observe, 'sw r4, 20(r8)', 'sw r5, 24(r8)', 'sw r6, 28(r8)',
                    'addiu r29, r29, -16', 'sw r31, 12(r29)',
                    'li r4, ' + uid, 'li r5, 1', 'li r6, 0', 'jal ' + waitStub, 'nop',
                    ...observe, 'sw r2, 32(r8)', 'lw r31, 12(r29)', 'addiu r29, r29, 16', 'jr r31', 'li r2, -37',
                ]);
                assert.ok(call(lib, 0x0C391E9F, 0x2000) < 0x80000000);
                assert.equal(call(driver, 0x16042084, handle), 0);
                const record = memory.lwu(handle);
                memory.sw(handle + 8, up);
                memory.sw(handle + 12, down);
                memory.sw(handle + 16, start);
                memory.sw(handle + 20, ioctl);
                const runCallback = () => {
                    for (let step = 0; step < 20 && caller.state.PC !== CpuSpecialAddresses.EXIT_INTERRUPT && !caller.waitingPromise; step++) {
                        CpuExecutor.executeAtPCAsync(caller.state);
                    }
                    return caller.state.V0 >>> 0;
                };
                const run = (library: string, nid: number, ...args: number[]) => {
                    call(library, nid, ...args);
                    return runCallback();
                };

                run(lib, 0x8FCB05A1, handle);
                assert.equal(memory.lwu(observed), 0);
                assert.equal(run(lib, 0x8FCB05A1, record), 67);
                assert.equal(run(driver, 0xEAD3A759, record), 71);
                assert.equal(memory.lwu(observed), handle);
                assert.equal(memory.lwu(observed + 4), handle);

                const first = call(lib, 0x15CFE3C0, 96), second = call(driver, 0x15CFE3C0, 96);
                assert.ok(first > 0 && second > 0);
                memory.memset(first, 0, 96);
                memory.memset(second, 0, 96);
                assert.equal(run(lib, 0xB1F5BB87, record, first), 73);
                assert.equal(run(driver, 0xB1F5BB87, record, second), 73);
                assert.equal(memory.lwu(observed + 8), handle);
                assert.equal(memory.lwu(observed + 12), first);
                assert.equal(memory.lwu(observed + 16), 2);
                assert.equal(memory.lwu(handle + 28), second);
                assert.equal(memory.lwu(first + 4), second);
                assert.equal(call(driver, 0xE2F4F1C9, handle), first);
                assert.equal(call(driver, 0xE2F4F1C9, handle), second);
                call(lib, 0x76BAD213, first);
                call(lib, 0x76BAD213, second);

                run(lib, 0x0296C7D6, record, 0x37, 0);
                run(driver, 0x0296C7D6, record, 0x37, argument | 0x80000000);
                assert.equal(memory.lwu(observed + 20), 0);
                run(lib, 0x0296C7D6, record, 0x37, argument);
                assert.ok(caller.waitingPromise);
                assert.equal(memory.lwu(observed + 20), handle);
                assert.equal(memory.lwu(observed + 24), 0x37);
                assert.equal(memory.lwu(observed + 28), argument);

                memory.sw(observed + 32, 0x11223344);
                await emulator.saveState();
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                assert.equal(runCallback(), -37 >>> 0);
                assert.equal(memory.lwu(observed + 32), 0);
                await emulator.loadState();
                caller = context.threadManager.threadUids.get(caller.id)!;
                signaler = context.threadManager.threadUids.get(signaler.id)!;
                ({memory, call} = syscallFixture(interpreted, context, caller.state));
                signal = syscallFixture(interpreted, context, signaler.state).call;
                assert.ok(caller.waitingPromise);
                assert.equal(memory.lwu(observed + 32), 0x11223344);
                assert.equal(signal(kernel, 0x3F53E640, uid, 1), 0);
                assert.equal(runCallback(), -37 >>> 0);
                assert.equal(memory.lwu(observed + 32), 0);
                assert.equal(call(driver, 0xC9344A59, handle), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`routes interface frames through the registered protocol callbacks on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network protocol filter', 0, 0x20, 0x2000);
                const {memory, call, modules, state} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const intr = 'InterruptManager', line = PspInterrupts.PSP_VBLANK_INT, slot = 4;
                const handle = 0x08930200, name = handle + 0x30, observed = handle + 0x80;
                const filterRx = handle + 0xc0, filterTx = filterRx + 0x40, consume = filterTx + 0x40;
                const release = consume + 0x40, interrupt = release + 0x40, command = interrupt + 0x40;
                const assembler = new MipsAssembler();
                const syscall = (library: string, nid: number) => state.syscallManager.register(modules.getByName(library).getByNid(nid));
                const inInterrupt = syscall(intr, 0xFE28C6D9);
                const makeFilter = (address: number, output: number, result: number) => {
                    assembler.assembleToMemory(memory, address, [
                        'addiu r29, r29, -16', 'sw r16, 0(r29)',
                        'lui r16, ' + (observed >>> 16), 'ori r16, r16, ' + (observed & 0xffff),
                        'sw r4, ' + output + '(r16)', 'lw r9, ' + (output + 24) + '(r16)',
                        'addiu r9, r9, 1', 'sw r9, ' + (output + 24) + '(r16)',
                        'syscall ' + inInterrupt, 'sw r2, ' + (output + 36) + '(r16)',
                        'lw r2, ' + result + '(r16)', 'lw r16, 0(r29)', 'jr r31', 'addiu r29, r29, 16',
                    ]);
                };
                makeFilter(filterRx, 0, 4);
                makeFilter(filterTx, 8, 12);
                makeFilter(consume, 16, 20);
                memory.getPointerStream(name)!.writeStringz('SceNetProtocol');
                const flag = call(kernel, 0x55C20A00, name, 0x200, 0);
                assert.equal(call(lib, 0x30F69334, flag), 0);
                memory.sw(handle, handle + 0x20);
                assert.ok(call(lib, 0x0C391E9F, 0x2000) < 0x80000000);
                assert.equal(call(driver, 0x0542835F, filterRx, filterTx, consume), 0);
                const allocate = (size: number) => {
                    const address = call(lib, 0x15CFE3C0, size);
                    assert.ok(address > 0);
                    memory.memset(address, 0, size);
                    return address;
                };
                const packet = (subtype: number, size = 48, split = false) => {
                    const address = allocate(112);
                    const frame = address + 40;
                    memory.sw(address + 8, frame);
                    memory.sw(address + 12, split ? 15 : size);
                    memory.sh(address + 18, 2);
                    memory.sw(address + 24, size);
                    memory.writeUint8Array(frame + 12, Uint8Array.of(0x88, 0xc8, 0, subtype));
                    if (split) {
                        const next = allocate(96);
                        memory.sw(address, next);
                        memory.sw(next + 8, next + 40);
                        memory.sw(next + 12, size - 15);
                        memory.sb(next + 40, subtype);
                    }
                    return address;
                };
                const run = (nid: number, ...args: number[]) => {
                    call(driver, nid, ...args);
                    for (let step = 0; step < 20 && thread.state.PC !== CpuSpecialAddresses.EXIT_INTERRUPT; step++) {
                        CpuExecutor.executeAtPCAsync(thread.state);
                    }
                    assert.equal(thread.state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
                    return thread.state.V0 >>> 0;
                };
                const checkPool = () => {
                    assert.equal(call(lib, 0x4C2886CB, name + 0x18), 0);
                    assert.equal(memory.lwu(name + 0x20), 0x1fe0);
                };

                const accepted = packet(2, 48, true);
                run(0xC28F6FF2, handle, accepted);
                assert.equal(memory.lwu(observed), accepted);
                assert.equal(call(kernel, 0x30FD48F0, flag, 4, 0x20, 0), 0);
                assert.equal(call(lib, 0xE440A7D8), accepted);
                call(lib, 0xF56FAC82, accepted);

                const consumed = packet(1);
                run(0xC28F6FF2, handle, consumed);
                assert.equal(memory.lwu(observed + 16), consumed);
                assert.equal(call(lib, 0xE440A7D8), 0);
                assert.equal(call(kernel, 0x30FD48F0, flag, 4, 0, 0), SceKernelErrors.ERROR_KERNEL_EVENT_FLAG_POLL_FAILED);
                call(lib, 0xF56FAC82, consumed);

                memory.sw(observed + 4, -1);
                const refused = packet(2);
                run(0xC28F6FF2, handle, refused);
                assert.equal(memory.lwu(observed), refused);
                assert.equal(call(lib, 0xE440A7D8), 0);
                memory.sw(observed, 0);
                const short = packet(2, 47);
                run(0xC28F6FF2, handle, short);
                assert.equal(memory.lwu(observed), 0);
                checkPool();

                const tx = packet(1);
                memory.sh(tx + 18, 0x8002);
                call(driver, 0x16246B99, handle, tx);
                assert.equal(run(0xE2F4F1C9, handle), tx);
                assert.equal(memory.lwu(observed + 8), tx);
                call(lib, 0xF56FAC82, tx);

                const normal = packet(1), rejectTx = packet(2), rejectTxFirst = packet(2);
                memory.sw(observed + 12, -1);
                memory.sh(rejectTx + 18, 0x8002);
                memory.sh(rejectTxFirst + 18, 0x8002);
                call(driver, 0x16246B99, handle, normal);
                call(driver, 0x16246B99, handle, rejectTx);
                call(driver, 0x16246B99, handle, rejectTxFirst);
                assert.equal(run(0xE2F4F1C9, handle), normal);
                assert.equal(memory.lwu(observed + 8), rejectTx);
                assert.equal(memory.lwu(observed + 32), 3);
                call(lib, 0xF56FAC82, normal);
                assert.equal(call(kernel, 0x30FD48F0, flag, 8, 0x20, 0), 0);

                assert.equal(call(driver, 0x773FC77C), 0);
                memory.sw(observed + 16, 0);
                memory.sw(observed + 8, 0);
                run(0xC28F6FF2, handle, packet(1));
                assert.equal(memory.lwu(observed + 16), 0);
                const unhandled = packet(1);
                memory.sh(unhandled + 18, 0x8002);
                call(driver, 0x16246B99, handle, unhandled);
                assert.equal(run(0xE2F4F1C9, handle), 0);
                assert.equal(memory.lwu(observed + 8), 0);
                checkPool();

                const irq = context.interruptManager;
                irq.stateForInterrupt = () => state;
                assembler.assembleToMemory(memory, release, [
                    'addiu r29, r29, -16', 'sw r16, 0(r29)', 'addu r16, r5, r0',
                    'lw r8, 0(r16)', 'addiu r8, r8, 1', 'sw r8, 0(r16)', 'sw r4, 4(r16)',
                    'syscall ' + inInterrupt, 'sw r2, 8(r16)', 'lw r16, 0(r29)', 'jr r31', 'addiu r29, r29, 16',
                ]);
                assembler.assembleToMemory(memory, interrupt, [
                    'addiu r29, r29, -16', 'sw r31, 12(r29)', 'sw r16, 8(r29)', 'addu r16, r5, r0',
                    'lw r25, 0(r16)', 'lw r4, 4(r16)', 'lw r5, 8(r16)', 'jalr r25', 'nop', 'sw r2, 12(r16)',
                    'lw r16, 8(r29)', 'lw r31, 12(r29)', 'jr r31', 'addiu r29, r29, 16',
                ]);
                const rxStub = command + 32, txStub = rxStub + 8, releases = txStub + 8;
                assembler.assembleToMemory(memory, rxStub, ['jr r31', 'syscall ' + syscall(driver, 0xC28F6FF2)]);
                assembler.assembleToMemory(memory, txStub, ['jr r31', 'syscall ' + syscall(driver, 0xE2F4F1C9)]);
                const invoke = (stub: number, mbuf = 0) => {
                    memory.sw(command, stub);
                    memory.sw(command + 4, handle);
                    memory.sw(command + 8, mbuf);
                    irq.interrupt(line);
                    return memory.lwu(command + 12);
                };
                const external = (subtype: number, transmit: boolean) => {
                    const mbuf = packet(subtype), payload = allocate(64);
                    memory.copy(memory.lwu(mbuf + 8), payload, 48);
                    memory.sw(mbuf + 8, payload);
                    memory.sh(mbuf + 18, transmit ? 0x8003 : 3);
                    memory.sw(mbuf + 48, payload);
                    memory.sw(mbuf + 52, release);
                    memory.sw(mbuf + 56, 64);
                    memory.sw(mbuf + 60, releases);
                    memory.sw(mbuf + 68, mbuf);
                    memory.sw(mbuf + 72, mbuf);
                    return {mbuf, payload};
                };
                assert.equal(call(intr, 0xCA04A2B9, line, slot, interrupt, command), 0);
                assert.equal(call(intr, 0xFB8E22EC, line, slot), 0);
                assert.equal(call(driver, 0x0542835F, filterRx, filterTx, consume), 0);
                memory.sw(observed + 4, 0);
                const rx = packet(2);
                invoke(rxStub, rx);
                assert.equal(memory.lwu(observed), rx);
                assert.equal(memory.lwu(observed + 36), 1);
                assert.equal(call(lib, 0xE440A7D8), rx);
                call(lib, 0xF56FAC82, rx);
                const taken = packet(1);
                invoke(rxStub, taken);
                assert.equal(memory.lwu(observed + 16), taken);
                assert.equal(memory.lwu(observed + 52), 1);
                assert.equal(call(lib, 0xE440A7D8), 0);
                call(lib, 0xF56FAC82, taken);

                memory.sw(observed + 4, -1);
                const rxRejected = external(2, false);
                invoke(rxStub, rxRejected.mbuf);
                assert.equal(memory.lwu(observed), rxRejected.mbuf);
                assert.equal(memory.lwu(releases), 1);
                assert.equal(memory.lwu(releases + 4), rxRejected.payload);
                assert.equal(memory.lwu(releases + 8), 1);
                call(lib, 0x76BAD213, rxRejected.payload);

                const acceptedTx = packet(1), txRejected = external(2, true);
                call(driver, 0x16246B99, handle, acceptedTx);
                call(driver, 0x16246B99, handle, txRejected.mbuf);
                assert.equal(invoke(txStub), acceptedTx);
                assert.equal(memory.lwu(observed + 8), txRejected.mbuf);
                assert.equal(memory.lwu(observed + 44), 1);
                assert.equal(memory.lwu(releases), 2);
                assert.equal(memory.lwu(releases + 4), txRejected.payload);
                call(lib, 0x76BAD213, txRejected.payload);
                call(lib, 0xF56FAC82, acceptedTx);

                const droppedTx = external(1, false);
                assert.equal(call(driver, 0xFD8585E1, 100, 5000), 0);
                call(driver, 0x16246B99, handle, droppedTx.mbuf);
                assert.equal(invoke(txStub), 0);
                assert.equal(memory.lwu(releases), 3);
                assert.equal(memory.lwu(releases + 4), droppedTx.payload);
                call(lib, 0x76BAD213, droppedTx.payload);
                checkPool();
                assert.equal(call(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`restores transmit dequeue while a rejected packet releases external storage on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                let caller = context.threadManager.create('Network transmit release', 0, 0x20, 0x2000);
                let signaler = context.threadManager.create('Network transmit release signaler', 0, 0x30, 0x2000);
                caller.id = context.threadManager.threadUids.allocate(caller);
                signaler.id = context.threadManager.threadUids.allocate(signaler);
                context.symbolLookup = {getSymbolAt: () => null};
                const interpreted = backend === 'interpreter';
                let {memory, call} = syscallFixture(interpreted, context, caller.state);
                let signal = syscallFixture(interpreted, context, signaler.state).call;
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const handle = 0x08930200, name = handle + 0x40, stats = name + 0x20, log = stats + 0x20;
                const reject = log + 0x20, release = reject + 0x20, wait = release + 0x60;
                memory.getPointerStream(name)!.writeStringz('TransmitRelease');
                const semaphore = signal(kernel, 0xD6DA4BA1, name, 0, 0, 1);
                const waitExport = context.moduleManager.getByName(kernel).getByNid(0x4E3A1105);
                const waitSyscall = caller.state.syscallManager.register(waitExport);
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, reject, ['jr r31', 'li r2, -1']);
                assembler.assembleToMemory(memory, wait, ['jr r31', 'syscall ' + waitSyscall]);
                assembler.assembleToMemory(memory, release, [
                    'lw r8, 0(r5)', 'addiu r8, r8, 1', 'sw r8, 0(r5)', 'sw r4, 4(r5)',
                    'addiu r29, r29, -16', 'sw r31, 12(r29)', 'li r4, ' + semaphore, 'li r5, 1', 'li r6, 0',
                    'jal ' + wait, 'nop', 'lw r31, 12(r29)', 'addiu r29, r29, 16', 'jr r31', 'li r2, 0x77',
                ]);
                assert.ok(call(lib, 0x0C391E9F, 0x2000) < 0x80000000);
                assert.equal(call(driver, 0x0542835F, reject, reject, reject), 0);
                const first = call(lib, 0x4CF15C43, 0, 3), next = call(lib, 0x4CF15C43, 0, 3);
                const payload = call(lib, 0x15CFE3C0, 64);
                assert.ok(first > 0 && next > 0 && payload > 0);
                memory.sh(first + 18, 0x8003);
                memory.sw(first + 8, payload);
                memory.sw(first + 48, payload);
                memory.sw(first + 52, release);
                memory.sw(first + 56, 64);
                memory.sw(first + 60, log);
                memory.sw(first + 68, first);
                memory.sw(first + 72, first);
                call(driver, 0x16246B99, handle, next);
                call(driver, 0x16246B99, handle, first);

                const finish = () => {
                    for (let step = 0; step < 20 && caller.state.PC !== CpuSpecialAddresses.EXIT_INTERRUPT && !caller.waitingPromise; step++) {
                        CpuExecutor.executeAtPCAsync(caller.state);
                    }
                    return caller.state.V0 >>> 0;
                };
                call(driver, 0xE2F4F1C9, handle);
                finish();
                assert.ok(caller.waitingPromise);
                assert.equal(memory.lwu(log), 1);
                assert.equal(memory.lwu(log + 4), payload);
                assert.equal(memory.lwu(handle + 24), next);
                await emulator.saveState();
                assert.equal(signal(kernel, 0x3F53E640, semaphore, 1), 0);
                assert.equal(finish(), next);
                assert.equal(memory.lwu(handle + 24), 0);

                await emulator.loadState();
                caller = context.threadManager.threadUids.get(caller.id)!;
                signaler = context.threadManager.threadUids.get(signaler.id)!;
                ({memory} = syscallFixture(interpreted, context, caller.state));
                signal = syscallFixture(interpreted, context, signaler.state).call;
                assert.ok(caller.waitingPromise);
                assert.equal(memory.lwu(handle + 24), next);
                assert.equal(signal(kernel, 0x3F53E640, semaphore, 1), 0);
                assert.equal(finish(), next);
                assert.equal(memory.lwu(log), 1);
                assert.equal(memory.lwu(handle + 24), 0);
                assert.equal(signal(lib, 0x76BAD213, payload), 0);
                assert.equal(signal(lib, 0xF56FAC82, next), 0);
                assert.equal(signal(lib, 0x4C2886CB, stats), 0);
                assert.equal(memory.lwu(stats + 8), 0x1fe0);
                assert.equal(signal(lib, 0x29ED84C5), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`opens, restores and closes the firmware network variable pool on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network VPL fixture', 0, 0x20, 0x2000);
                thread.id = context.threadManager.threadUids.allocate(thread);
                context.symbolLookup = {getSymbolAt: () => null};
                let {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const lib = 'sceNetIfhandle_lib', driver = 'sceNetIfhandle_driver';
                const info = 0x08930100, stats = info + 0x40;
                const freeMemory = () => context.memoryManager.userPartition.getTotalFreeMemory();
                const freeBefore = freeMemory();
                const capacity = 0xfe8;
                const checkStats = (peak: number, free: number) => {
                    for (const library of [lib, driver]) {
                        assert.equal(call(library, 0x4C2886CB, stats), 0);
                        assert.equal(memory.lwu(stats), capacity);
                        assert.equal(memory.lwu(stats + 4), peak);
                        assert.equal(memory.lwu(stats + 8), free);
                    }
                };

                assert.equal(call(lib, 0x0C391E9F, 0, 2, 0x1001), SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE);
                const id = call(lib, 0x0C391E9F, 0x1001);
                assert.ok(id > 0 && id < 0x80000000);
                assert.equal(freeBefore - freeMemory(), 0x1100);
                memory.sw(info, 52);
                assert.equal(call('ThreadManForUser', 0x39810265, id, info), 0);
                assert.equal(memory.getPointerStream(info + 4)!.readStringz(32), 'SceNet');
                assert.equal(memory.lwu(info + 40), capacity);
                checkStats(0, capacity);

                const first = call(lib, 0x15CFE3C0, 17);
                const second = call(driver, 0x15CFE3C0, 96);
                assert.ok(first > second && second > 0);
                checkStats(136, capacity - 136);
                assert.equal(call(driver, 0x15CFE3C0, 0x1001), 0);
                assert.equal(call(driver, 0x76BAD213, first), 0);
                checkStats(136, capacity - 104);
                const third = call(lib, 0x15CFE3C0, 24);
                assert.equal(third, first);
                memory.sw(second, third);
                memory.sw(third, 0);
                await emulator.saveState();
                assert.equal(call(driver, 0xF56FAC82, second), 0);
                checkStats(136, capacity);
                assert.equal(call(driver, 0x29ED84C5), 0);

                await emulator.loadState();
                ({memory, call} = syscallFixture(backend === 'interpreter', context, context.threadManager.threadUids.get(thread.id)!.state));
                assert.equal(memory.lwu(second), third);
                assert.equal(freeBefore - freeMemory(), 0x1100);
                checkStats(136, capacity - 136);
                assert.equal(call(driver, 0xF56FAC82, second), 0);
                checkStats(136, capacity);

                assert.equal(call(driver, 0x29ED84C5), 0);
                assert.equal(call(lib, 0x29ED84C5), 0);
                assert.equal(call('ThreadManForUser', 0x39810265, id, info), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VPOOL);
                assert.equal(call(driver, 0x15CFE3C0, 32), 0);
                memory.sw(stats, 0x11223344);
                assert.equal(call(lib, 0x4C2886CB, stats), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VPOOL);
                assert.equal(memory.lwu(stats), 0x11223344);
                assert.equal(freeMemory(), freeBefore);
                const restarted = call(driver, 0x0C391E9F, 0x1001);
                assert.ok(restarted > 0 && restarted < 0x80000000);
                checkStats(0, capacity);
                assert.equal(call(lib, 0x29ED84C5), 0);
                assert.equal(freeMemory(), freeBefore);

                assert.equal(call('sceNet', 0x39AF39A6, 0x1000, 0x20, 0x1000, 0x20, 0x1000), 0);
                const common = call(lib, 0x15CFE3C0, 32);
                assert.ok(common > 0);
                assert.equal(call(driver, 0x4C2886CB, stats), 0);
                assert.equal(memory.lwu(stats + 8), 0xfc0);
                assert.equal(call(driver, 0x76BAD213, common), 0);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.equal(freeMemory(), freeBefore);
            } finally {
                emulator.stop();
            }
        });

        it(`copies, trims and releases chained interface packet buffers on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network message chain', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const driver = 'sceNetIfhandle_driver', library = 'sceNetIfhandle_lib';
                const allocate = () => call(library, 0x15CFE3C0, 80);
                const copy = (header: number, offset: number, bytes: number, output: number) =>
                    call(driver, 0x9A6261EC, header, offset, bytes, output);
                const output = 0x08930000;
                const reserved = 0x1000 - 0x20;
                const expectFree = (bytes: number) => {
                    assert.equal(call('sceNet', 0xCC393E48, output + 0x20), 0);
                    assert.equal(memory.lwu(output + 0x28), bytes);
                };
                assert.equal(call('sceNet', 0x39AF39A6, 0x1000, 32, 0x1000, 32, 0x1000), 0);
                const first = allocate(), empty = allocate(), last = allocate(), nextPacket = allocate();
                assert.ok(first > 0 && last > empty && nextPacket > last);
                const header = (node: number, next: number, packet: number, data: number[]) => {
                    memory.sw(node, next);
                    memory.sw(node + 4, packet);
                    memory.sw(node + 8, node + 64);
                    memory.sw(node + 12, data.length);
                    memory.writeUint8Array(node + 64, Uint8Array.from(data));
                };
                header(first, empty, nextPacket, [1, 2, 3]);
                header(empty, last, 0, []);
                header(last, 0, 0, [4, 5, 6, 7]);
                header(nextPacket, 0, 0, [8, 9]);
                expectFree(reserved - 320);

                memory.memset(output, 0xa5, 8);
                assert.equal(copy(first, 1, 5, output), 0);
                assert.equal(memory.readBytes(output, 8).join(), '2,3,4,5,6,165,165,165');
                assert.equal(call(library, 0x9A6261EC, first, 3, 4, output), 0);
                assert.equal(memory.readBytes(output, 4).join(), '4,5,6,7');
                memory.memset(output, 0x19, 8);
                assert.equal(copy(first, 6, 2, output), SceKernelErrors.ERROR_NET_INVALID_ARGUMENT);
                assert.equal(copy(first, 0, 1, 0x0f000000), SceKernelErrors.ERROR_NET_INVALID_ARGUMENT);
                assert.equal(memory.lhu(output), 0x1919);
                memory.sw(last, first | 0x40000000);
                assert.equal(copy(first, 1, 7, output), SceKernelErrors.ERROR_NET_INVALID_ARGUMENT);
                assert.equal(memory.lhu(output), 0x1919);
                memory.sw(last, 0);

                memory.sh(first + 18, 2);
                memory.sw(first + 24, 7);
                call(library, 0xBFF3CEA5, first, 4);
                assert.equal(memory.lwu(first + 12), 0);
                assert.equal(memory.lwu(first + 8), first + 64);
                assert.equal(memory.lwu(last + 8), last + 65);
                assert.equal(memory.lwu(last + 12), 3);
                assert.equal(memory.lwu(first + 24), 3);
                assert.equal(copy(first, 0, 3, output), 0);
                assert.equal(memory.readBytes(output, 3).join(), '5,6,7');

                header(first, empty, nextPacket, [1, 2, 3]);
                header(last, 0, 0, [4, 5, 6, 7]);
                memory.sw(first + 24, 7);
                call(driver, 0xBFF3CEA5, first, -2);
                assert.equal(memory.lwu(first + 12), 3);
                assert.equal(memory.lwu(last + 8), last + 64);
                assert.equal(memory.lwu(last + 12), 2);
                assert.equal(memory.lwu(first + 24), 5);
                call(library, 0xBFF3CEA5, first, -3);
                assert.equal(memory.lwu(first + 12), 2);
                assert.equal(memory.lwu(last + 12), 0);
                assert.equal(memory.lwu(first + 24), 2);
                call(driver, 0xBFF3CEA5, first, -0x80000000);
                assert.equal(memory.lwu(first + 12), 0);
                assert.equal(memory.lwu(first + 24), 0);
                assert.equal(memory.lwu(first + 4), nextPacket);
                assert.equal(memory.lwu(first), empty);
                assert.equal(memory.lwu(empty), last);

                memory.sw(last, first | 0x40000000);
                memory.sw(first + 12, 3);
                memory.sw(first + 24, 3);
                call(driver, 0xBFF3CEA5, first, 1);
                assert.equal(memory.lwu(first + 12), 3);
                assert.equal(memory.lwu(first + 24), 3);
                memory.sw(last, 0);
                memory.sh(first + 18, 0);
                call(driver, 0xBFF3CEA5, first, 2);
                assert.equal(memory.lwu(first + 8), first + 66);
                assert.equal(memory.lwu(first + 12), 1);
                assert.equal(memory.lwu(first + 24), 3);

                assert.equal(call(library, 0xF56FAC82, first), 0);
                expectFree(reserved - 80);
                assert.equal(memory.lbu(nextPacket + 64), 8);
                assert.equal(allocate(), first);
                header(first, 0, 0, []);
                assert.equal(call(driver, 0xF56FAC82, nextPacket), 0);
                assert.equal(call(driver, 0xF56FAC82, first), 0);
                assert.equal(call(library, 0xF56FAC82, 0), 0);
                expectFree(reserved);
            } finally {
                emulator.stop();
            }
        });

        it(`reserves the common network pool in guest RAM on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network pool test', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const arena = context.memoryManager.userPartition;
                const output = 0x08930000;
                const freeBefore = arena.getTotalFreeMemory();
                const init = (size: number, priority = 0x20) => call('sceNet', 0x39AF39A6, size, priority, 0x1000, 0x20, 0x1000);
                const term = () => call('sceNet', 0x281928A9);
                const stat = () => call('sceNet', 0xCC393E48, output);

                for (const library of ['sceNetIfhandle_lib', 'sceNetIfhandle_driver']) {
                    assert.equal(call(library, 0x4C2886CB, 0), SceKernelErrors.ERROR_NET_INVALID_ARGUMENT);
                }

                assert.equal(init(0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE);
                assert.equal(init(0x20000, 7), SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY);
                assert.equal(init(freeBefore + 0x100), SceKernelErrors.ERROR_KERNEL_NO_MEMORY);
                assert.equal(arena.getTotalFreeMemory(), freeBefore);
                assert.equal(stat(), 0);
                assert.equal(memory.lwu(output), 0);

                assert.equal(init(0x20000), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x20000);
                assert.equal(stat(), 0);
                assert.equal(memory.lwu(output), 0x1ffe0);
                for (const library of ['sceNetIfhandle_lib', 'sceNetIfhandle_driver']) {
                    const internal = output + 16;
                    memory.memset(internal, 0xa5, 16);
                    assert.equal(call(library, 0x4C2886CB, internal), 0);
                    for (let offset = 0; offset < 12; offset += 4) {
                        assert.equal(memory.lwu(internal + offset), memory.lwu(output + offset));
                    }
                    assert.equal(memory.lwu(internal + 12), 0xa5a5a5a5);
                }
                assert.equal(init(0x20000), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x20000);
                assert.equal(init(freeBefore + 0x100), SceKernelErrors.ERROR_KERNEL_NO_MEMORY);
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x20000);
                assert.equal(stat(), 0);
                assert.equal(memory.lwu(output), 0x1ffe0);

                const neighbour = arena.allocateLow(0x100, 'Network pool resize guard', 0x100);
                memory.sw(neighbour.low, 0x91827364);
                assert.equal(init(0x30000), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x30100);
                assert.equal(memory.lwu(neighbour.low), 0x91827364);
                neighbour.deallocate();
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x30000);
                assert.equal(init(0x10021), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore - 0x10100);
                assert.equal(stat(), 0);
                assert.equal(memory.lwu(output), 0x10001);
                assert.equal(term(), 0);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore);
                assert.equal(stat(), 0);
                assert.equal(memory.lwu(output), 0);
                assert.equal(call('sceNetIfhandle_lib', 0x4C2886CB, output + 16), 0);
                for (let offset = 0; offset < 12; offset += 4) {
                    assert.equal(memory.lwu(output + 16 + offset), memory.lwu(output + offset));
                }
            } finally {
                emulator.stop();
            }
        });

        it(`closes infrastructure sockets and APCTL when releasing the common network pool on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, memory} = emulator;
            const {threadManager, netManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            const caller = threadManager.create('Network teardown', 0, 0x20, 0x3000);
            const reader = threadManager.create('Blocking UDP receive', 0, 0x30, 0x3000);
            const poller = threadManager.create('Blocking empty poll', 0, 0x30, 0x3000);
            const guest = (thread: typeof caller) => syscallFixture(backend === 'interpreter', context, thread.state).call;
            const call = guest(caller);
            const net = 'sceNet', inet = 'sceNetInet', apctl = 'sceNetApctl';
            const output = 0x08930200, stats = output + 0x20;
            const freeBefore = memoryManager.userPartition.getTotalFreeMemory();
            const kernelFreeBefore = memoryManager.kernelPartition.getTotalFreeMemory();
            try {
                for (let cycle = 0; cycle < 2; cycle++) {
                    assert.equal(call(net, 0x39AF39A6, 0x2000, 0x20, 0x1000, 0x20, 0x1000), 0);
                    assert.equal(call(inet, 0x17943399), 0);
                    assert.equal(call(net, 0xCC393E48, stats), 0);
                    assert.equal(memory.lwu(stats + 8), 0x1FC0);
                    assert.equal(call(apctl, 0xE2F91F9B, 0x2000, 0x30), 0);
                    assert.equal(call('sceNetApDialogDummy', 0xBB73FF67), 0);
                    assert.equal(call(apctl, 0xE9B2E5E6), 0);
                    threadManager.clock.leaveIdle();
                    threadManager.clock.advanceMicroseconds(1001);
                    while (threadManager.clock.runDue()) {}
                    assert.equal(call(apctl, 0x5DEAC81B, output), 0);
                    assert.equal(memory.lwu(output), 1);
                    const socket = call(inet, 0x8B7B220F, 2, 2, 0);
                    assert.equal(socket, 1);
                    memory.memset(output, 0xa5, 16);
                    const read = guest(reader), poll = guest(poller);
                    read(inet, 0xC91142E4, socket, output, 16, 0, 0, 0);
                    poll(inet, 0xFAABB1DD, 0, 0, -1);
                    assert.ok(reader.waitingPromise && poller.waitingPromise);

                    assert.equal(call(net, 0x281928A9), 0);
                    assert.ok(!reader.waitingPromise && !poller.waitingPromise);
                    assert.equal(reader.state.V0, -1);
                    assert.equal(read(inet, 0xFBABE411), 9);
                    assert.equal(poller.state.V0, -1);
                    assert.equal(poll(inet, 0xFBABE411), 4);
                    assert.ok(memory.readBytes(output, 16).every(byte => byte === 0xa5));
                    assert.equal(call(inet, 0x8B7B220F, 2, 2, 0), 0xffffffff);
                    assert.equal(call(apctl, 0x5DEAC81B, output), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                    assert.equal(memoryManager.userPartition.getTotalFreeMemory(), freeBefore);
                    assert.equal(memoryManager.kernelPartition.getTotalFreeMemory(), kernelFreeBefore);
                    assert.ok(!netManager.hasActiveRelay);
                    threadManager.clock.leaveIdle();
                    threadManager.clock.advanceMicroseconds(4000000);
                    while (threadManager.clock.runDue()) {}
                    assert.equal(call(apctl, 0x5DEAC81B, output), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                }
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`shares the seeded network random sequence across both libraries on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Network random fixture', 0x08800000, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const seed = (microseconds: number) => {
                    Object.defineProperty(threadManager.clock, 'microseconds', {configurable: true, get: () => microseconds});
                    try {
                        assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                    } finally {
                        Reflect.deleteProperty(threadManager.clock, 'microseconds');
                    }
                };
                seed(0x12345678);
                const values = Array.from({length: 522}, (_, index) =>
                    call(index % 2 === 0 ? 'sceNet_lib' : 'sceNet', 0x1858883D));
                assert.equal(values.slice(0, 2).join(), [0x0432E2C2, 0xDBCE2D4B].join());
                assert.equal(values.slice(519).join(), [0xD59B581D, 0x09107725, 0x147A1C0F].join());
                assert.equal(call('sceNet', 0x281928A9), 0);
                seed(0xFEDCBA98);
                assert.equal(call('sceNet_lib', 0x1858883D), 0xA922E7A3);
                assert.equal(call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`looks up Ethernet records by MAC after the network worker acknowledges attachment on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Ethernet driver caller', 0x08800000, 0x20, 0x2000);
                const observer = threadManager.create('Ad Hoc interface lookup', 0x08800000, 0x21, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const {call: observe} = syscallFixture(backend === 'interpreter', context, observer.state);
                const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib';
                const first = 0x08930200, second = first + 0x40, mac = second + 0x41, name = mac + 7;
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                memory.getPointerStream(name)!.writeStringz('eth');
                const lookup = (address = mac) => observe(lib, 0xD60225A3, address);
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                assert.equal(call(driver, 0x16042084, first), 0);
                assert.equal(call(driver, 0x16042084, second), 0);
                assert.equal(lookup(), 0);
                const runWorker = () => {
                    const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
                    for (let i = 0; i < 32 && worker.running; i++) {
                        try { worker.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.ok(worker.waitingPromise);
                    assert.equal(caller.waitingPromise, null);
                    assert.equal(caller.state.V0, 0);
                };
                call(driver, 0xAE81C0CB, first, mac, name);
                assert.ok(caller.waitingPromise);
                assert.equal(lookup(), 0);
                runWorker();
                assert.equal(lookup(), memory.lwu(first));
                assert.equal(lookup(mac + 1), 0);
                assert.equal(lookup(0), 0);
                call(driver, 0xAE81C0CB, second, mac, name);
                runWorker();
                assert.equal(lookup(), memory.lwu(first));
                call(driver, 0x54D1AEA1, first);
                runWorker();
                assert.equal(lookup(), memory.lwu(second));
                assert.equal(call(driver, 0xC9344A59, second), 0);
                assert.equal(lookup(), 0);
                assert.equal(call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        for (const version of [0x0101, 0x0102]) it(`dispatches and reads interface notices for Ad Hoc ${version.toString(16)} on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, kernelObjects, memory} = context;
            context.moduleManager.getGuestModuleVersion = name => name === 'sceNetAdhoc_Library' ? version : undefined;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Interface notification fixture', CpuSpecialAddresses.EXIT_INTERRUPT, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const lib = 'sceNet_lib', driver = 'sceNetIfhandle_driver', kernel = 'ThreadManForUser';
                const first = 0x08930200, second = first + 0x40, mac = second + 0x40;
                const firstName = mac + 8, secondName = firstName + 0x10, output = secondName + 0x10;
                const log = output + 0x40, callback = log + 0x40;
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                memory.getPointerStream(firstName)!.writeStringz('eth0');
                memory.getPointerStream(secondName)!.writeStringz('eth1');
                new MipsAssembler().assembleToMemory(memory, callback, [
                    `lui r8,${log >>> 16}`, `ori r8,r8,${log & 0xFFFF}`,
                    'lw r9,0(r8)', 'sll r10,r9,2', 'addu r10,r10,r8', 'sw r4,4(r10)',
                    'addiu r9,r9,1', 'sw r9,0(r8)', 'jr r31', 'nop',
                ]);
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                assert.equal(call(lib, 0xB3A48B7F, 0, callback), 0);
                const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
                const runWorker = () => {
                    for (let i = 0; i < 48 && worker.running; i++) {
                        try { worker.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.ok(worker.waitingPromise);
                };
                const attach = (handle: number, name: number) => {
                    assert.equal(call(driver, 0x16042084, handle), 0);
                    call(driver, 0xAE81C0CB, handle, mac, name);
                    runWorker();
                    assert.equal(caller.state.V0, 0);
                    return memory.lwu(handle);
                };
                const firstRecord = attach(first, firstName);
                const secondRecord = attach(second, secondName);
                const event = kernelObjects.ids(KernelObjectType.EventFlag).find(id => {
                    memory.sw(output, 52);
                    return call(kernel, 0xA66B0120, id, output) === 0 && memory.readStringz(output + 4) === 'SceNetNetintr';
                })!;
                assert.ok(event);
                assert.equal(call(lib, 0x8D33C11D, firstName, output + 1), 0);
                assert.equal(memory.readBytes(output + 1, 6).join(), '2,1,2,3,4,5');
                assert.equal(call(lib, 0xAB7DD9A5, firstName, event, 8), 0);
                assert.equal(call(lib, 0x80E1933E, firstName, output, output + 4), 0);
                assert.equal(memory.lwu(output), event);
                assert.equal(memory.lwu(output + 4), 8);
                call(driver, 0x263767F6, first, 0x51, 0x10203040);
                call(driver, 0x263767F6, first, 0x52, 0x99aabbcc);
                assert.equal(memory.lwu(log), 0);
                runWorker();
                const count = memory.lwu(log), records = Array.from({length: count}, (_, i) => memory.lwu(log + 4 + i * 4));
                assert.equal(records.join(), (version === 0x0101
                    ? [secondRecord, secondRecord] : [firstRecord, secondRecord, firstRecord, secondRecord]).join());
                const readNotice = () => call(lib, 0xD1BE2CE9, firstName, output, output + 4);
                for (const [type, argument] of [[0x51, 0x10203040], [0x52, 0x99aabbcc]]) {
                    assert.equal(readNotice(), 0);
                    assert.equal(memory.lwu(output), type);
                    assert.equal(memory.lwu(output + 4), argument);
                }
                memory.sw(output, 0xdeadbeef);
                assert.equal(readNotice(), SceKernelErrors.ERROR_NET_NO_EVENT);
                assert.equal(memory.lwu(output), 0xdeadbeef);
                const external = call(kernel, 0x55C20A00, firstName, 0, 0);
                assert.equal(call(lib, 0xAB7DD9A5, firstName, external, 0x20), 0);
                call(driver, 0x263767F6, first, 0x53, 0x11);
                assert.equal(call(kernel, 0x30FD48F0, external, 0x20, 0, 0), 0);
                assert.equal(call(lib, 0xAB7DD9A5, firstName, event, 8), 0);
                assert.equal(readNotice(), 0);
                assert.equal(memory.lwu(output), 0x53);
                call(driver, 0x263767F6, first, 0x54, 0x22);
                assert.equal(call(lib, 0xAB7DD9A5, firstName, event, 0), 0);
                assert.equal(readNotice(), SceKernelErrors.ERROR_NET_NO_EVENT);
                assert.equal(call(lib, 0xAB7DD9A5, firstName, event, 8), 0);
                call(driver, 0x263767F6, first, 0x55, 0x33);
                assert.equal(call(lib, 0xAB7DD9A5, firstName, 0, 0x40), 0);
                assert.equal(readNotice(), SceKernelErrors.ERROR_NET_NO_EVENT);
                assert.equal(memory.lwu(firstRecord + 0x114), firstRecord + 0x110);
                assert.equal(call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`serializes link changes until the Ethernet driver acknowledges them on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const client = (name: string) => {
                    const thread = threadManager.create(name, CpuSpecialAddresses.EXIT_INTERRUPT, 0x20, 0x2000);
                    return {thread, call: syscallFixture(backend === 'interpreter', context, thread.state).call};
                };
                const first = client('Interface up'), second = client('Interface down'), driverThread = client('Ethernet driver');
                const {call} = first;
                const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib';
                const handle = 0x08930200, mac = handle + 0x40, name = mac + 8, missing = name + 0x20;
                const result = handle + 0x80, callback = handle + 0x100;
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, callback, [
                    `lui r8,${result >>> 16}`, `ori r8,r8,${result & 0xFFFF}`,
                    'lw r9,0(r8)', 'addiu r9,r9,1', 'sw r9,0(r8)', 'sw r4,4(r8)',
                    'lw r9,0(r4)', 'lhu r9,48(r9)', 'sw r9,8(r8)', 'sw r5,12(r8)', 'sw r6,16(r8)', 'jr r31', 'li r2,-9',
                ]);
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                memory.getPointerStream(name)!.writeStringz('eth');
                memory.getPointerStream(missing)!.writeStringz('unused');
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                assert.equal(call(lib, 0x5216CBF5, missing), SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE);
                assert.equal(call(driver, 0x16042084, handle), 0);
                call(driver, 0xAE81C0CB, handle, mac, name);
                const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
                const run = (thread: typeof worker) => {
                    for (let i = 0; i < 32 && thread.running; i++) {
                        if (!thread.kernelEntry && thread.state.PC === CpuSpecialAddresses.EXIT_INTERRUPT) break;
                        try { thread.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                };
                run(worker);
                const record = memory.lwu(handle);
                const completion = memory.lwu(record + 0x100), lock = memory.lwu(record + 0x104);
                assert.equal(memory.lhu(record + 48), 0x8822);
                memory.sw(handle + 8, callback);
                memory.sw(handle + 12, callback);
                call(lib, 0x5216CBF5, name);
                run(first.thread);
                assert.equal(first.thread.waitId, completion);
                assert.equal(memory.lhu(record + 48), 0x8863);
                assert.equal(memory.lwu(result + 8), 0x8823);
                assert.equal(memory.lwu(result + 4), handle);
                second.call(lib, 0xD2422E4D, name);
                assert.equal(second.thread.waitId, lock);
                assert.equal(memory.lwu(result), 1);
                driverThread.call(driver, 0xF94BAF52, handle, 0, -37);
                assert.equal(first.thread.state.V0 >>> 0, 0xFFFFFFDB);
                run(second.thread);
                assert.equal(second.thread.waitId, completion);
                assert.equal(memory.lhu(record + 48), 0x8822);
                assert.equal(memory.lwu(result + 8), 0x8862);
                driverThread.call(driver, 0xF94BAF52, handle, 0, 17);
                assert.equal(second.thread.state.V0, 17);
                assert.equal(memory.lwu(record + 0x108), 0);
                assert.equal(second.call(lib, 0xD2422E4D, name), 0);
                assert.equal(memory.lwu(result), 2);

                call(lib, 0x5216CBF5, name);
                run(first.thread);
                assert.equal(first.thread.waitId, completion);
                driverThread.call(driver, 0xF94BAF52, handle, 0, 0);
                memory.sh(record + 48, 0x8963);
                memory.sw(handle + 20, callback);
                call(lib, 0x5216CBF5, name);
                run(first.thread);
                assert.equal(first.thread.waitId, completion);
                assert.equal(memory.lwu(result + 12), 5);
                const request = memory.lwu(result + 16);
                assert.equal(memory.getPointerStream(request, 16)!.readStringz(), 'eth');
                assert.equal(memory.lhu(request + 16), 0x8963);
                driverThread.call(driver, 0xF94BAF52, handle, 0, 0);

                call(lib, 0xD2422E4D, name);
                run(first.thread);
                assert.equal(first.thread.waitId, completion);
                second.call(lib, 0x5216CBF5, name);
                assert.equal(second.thread.waitId, lock);
                assert.equal(driverThread.call(driver, 0xC9344A59, handle), 0);
                assert.equal(first.thread.waitingPromise, null);
                assert.equal(second.thread.waitingPromise, null);
                assert.equal(first.thread.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
                assert.equal(second.thread.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
                assert.equal(driverThread.call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`polls generic interface commands and returns the Ethernet driver's result on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const client = (name: string) => {
                    const thread = threadManager.create(name, CpuSpecialAddresses.EXIT_INTERRUPT, 0x20, 0x2000);
                    return {thread, call: syscallFixture(backend === 'interpreter', context, thread.state).call};
                };
                const sender = client('Interface command'), waiter = client('Queued interface command'), device = client('Driver acknowledgement');
                const {call} = sender;
                const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib';
                const handle = 0x08930200, mac = handle + 0x40, request = handle + 0x60;
                const status = handle + 0x80, log = handle + 0xa0, callback = handle + 0x100;
                const getFlags = 0xC0206911, setFlags = 0x80206910, getMtu = 0xC020697E, setMtu = 0x8020697F;
                const ioctl = (command: number, wait = 1) => call(lib, 0x13A8B98A, 0, command, request, wait);
                const sync = () => call(lib, 0xEA42B353, request, status);
                const run = (thread: typeof sender.thread) => {
                    for (let i = 0; i < 32 && thread.running; i++) {
                        if (!thread.kernelEntry && thread.state.PC === CpuSpecialAddresses.EXIT_INTERRUPT) break;
                        try { thread.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                };
                new MipsAssembler().assembleToMemory(memory, callback, [
                    `lui r8,${log >>> 16}`, `ori r8,r8,${log & 0xFFFF}`,
                    'sw r4,0(r8)', 'sw r5,4(r8)', 'sw r6,8(r8)', 'jr r31', 'li r2,-9',
                ]);
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                memory.getPointerStream(request)!.writeStringz('eth');
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                assert.equal(call(driver, 0x16042084, handle), 0);
                call(driver, 0xAE81C0CB, handle, mac, request);
                run(threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!);
                const record = memory.lwu(handle);
                memory.sw(handle + 8, callback);
                memory.sw(handle + 12, callback);
                memory.sw(handle + 20, callback);

                assert.equal(ioctl(0xC02069FF), SceKernelErrors.ERROR_NET_INTERFACE_COMMAND_UNSUPPORTED);
                assert.equal(ioctl(getFlags, 0), 0);
                assert.equal(memory.lhu(request + 16), 0x8822);
                assert.equal(ioctl(getFlags, 0), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
                assert.equal(sync(), 0);
                assert.equal(memory.lwu(status), 0);
                assert.equal(ioctl(0xC0206921), 0);
                assert.equal(memory.readBytes(request + 18, 6).join(), '2,1,2,3,4,5');
                assert.equal(ioctl(getMtu), 0);
                assert.equal(memory.lwu(request + 16), 1500);

                memory.sh(request + 16, 0x8823);
                ioctl(setFlags, 0);
                run(sender.thread);
                assert.equal(sender.thread.state.V0, 0);
                assert.equal(sender.thread.waitingPromise, null);
                assert.equal(memory.lwu(log), handle);
                memory.sw(status, 0xdeadbeef);
                assert.equal(sync(), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
                assert.equal(memory.lwu(status), 0xdeadbeef);
                waiter.call(lib, 0x13A8B98A, 0, getFlags, request, 1);
                assert.equal(waiter.thread.waitId, memory.lwu(record + 0x104));
                device.call(driver, 0xF94BAF52, handle, 0, -37);
                assert.equal(sync(), 0);
                assert.equal(memory.lw(status), -37);
                run(waiter.thread);
                assert.equal(waiter.thread.state.V0, 0);
                assert.equal(memory.lhu(request + 16), 0x8863);

                memory.sw(request + 16, 1460);
                ioctl(setMtu, 1);
                run(sender.thread);
                assert.equal(sender.thread.waitId, memory.lwu(record + 0x100));
                assert.equal(memory.lwu(log + 4), 1);
                assert.equal(memory.lwu(log + 8), request);
                device.call(driver, 0xF94BAF52, handle, 0, 17);
                assert.equal(sender.thread.state.V0, 17);
                assert.equal(ioctl(getMtu), 0);
                assert.equal(memory.lwu(request + 16), 1460);

                memory.sw(request + 16, 1501);
                assert.equal(ioctl(setMtu), SceKernelErrors.ERROR_NET_INTERFACE_COMMAND_UNSUPPORTED);
                memory.sh(request + 16, 0x8822);
                ioctl(setFlags, 0);
                run(sender.thread);
                assert.equal(sync(), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
                assert.equal(device.call(driver, 0xC9344A59, handle), 0);
                assert.equal(sync(), SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE);
                assert.equal(call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`routes filtered Ethernet packets through the guest receive context on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('Receive-context driver fixture', 0x08800000, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib';
                const handle = 0x08930200, mac = handle + 0x40, name = mac + 8, queue = handle + 0x60;
                const result = handle + 0x80, stats = handle + 0xA0;
                const filter = handle + 0x100, select = filter + 0x40, receive = select + 0x80, release = receive + 0x40;
                const activate = release + 0x40, acknowledge = activate + 0x40;
                const assembler = new MipsAssembler();
                const resultAddress = [`lui r8,${result >>> 16}`, `ori r8,r8,${result & 0xFFFF}`];
                assembler.assembleToMemory(memory, filter, [...resultAddress, 'lw r2,16(r8)', 'jr r31', 'nop']);
                assembler.assembleToMemory(memory, select, [
                    ...resultAddress, 'sw r4,0(r8)', 'sw r5,4(r8)',
                    `lui r9,${queue >>> 16}`, `ori r9,r9,${queue & 0xFFFF}`, 'sw r9,0(r6)',
                    'lw r9,8(r8)', 'addiu r9,r9,1', 'sw r9,8(r8)', 'lw r2,20(r8)', 'jr r31', 'nop',
                ]);
                assembler.assembleToMemory(memory, receive, [
                    ...resultAddress, 'lw r9,12(r8)', 'addiu r9,r9,1', 'sw r9,12(r8)', 'jr r31', 'nop',
                ]);
                assembler.assembleToMemory(memory, release, [
                    ...resultAddress, 'sw r4,24(r8)', 'jr r31', 'nop',
                ]);
                const sendEvent = context.moduleManager.getByName(driver).getByNid(0xF94BAF52);
                assembler.assembleToMemory(memory, acknowledge, ['jr r31', `syscall ${caller.state.syscallManager.register(sendEvent)}`]);
                assembler.assembleToMemory(memory, activate, [
                    'addiu r29,r29,-16', 'sw r31,12(r29)', 'li r5,0', 'li r6,0', `jal ${acknowledge}`, 'nop',
                    'lw r31,12(r29)', 'jr r31', 'addiu r29,r29,16',
                ]);
                memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
                memory.getPointerStream(name)!.writeStringz('eth');
                assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x20, 0x1000, 0x30, 0x2000), 0);
                assert.equal(call(lib, 0x1F94AFD9, select), 0);
                assert.equal(call(lib, 0xB3A48B7F, receive, 0), 0);
                assert.equal(call(driver, 0x16042084, handle), 0);
                call(driver, 0xAE81C0CB, handle, mac, name);
                const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
                const step = (thread: typeof caller) => {
                    try { thread.runStep(); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                };
                const runWorker = () => {
                    for (let i = 0; i < 48 && worker.running; i++) step(worker);
                    assert.ok(worker.waitingPromise);
                };
                runWorker();
                const record = memory.lwu(handle);
                memory.sw(handle + 8, activate);
                call(lib, 0x5216CBF5, name);
                for (let i = 0; i < 16 && caller.inCallback; i++) step(caller);
                assert.equal(caller.waitingPromise, null);
                assert.equal(caller.state.V0, 0);
                assert.equal(memory.lhu(record + 48), 0x8863);
                assert.equal(call(driver, 0x0542835F, filter, 0, 0), 0);
                const room = () => {
                    assert.equal(call(driver, 0x4C2886CB, stats), 0);
                    return memory.lwu(stats + 8);
                };
                const initialFree = room();
                const frame = (external = 0) => {
                    const packet = call(driver, 0x4CF15C43, 0, 1);
                    assert.ok(memory.isValidRange(packet, 96));
                    const data = external || memory.lwu(packet + 8);
                    memory.memset(data, 0, 48);
                    memory.writeUint8Array(data, memory.readBytes(mac, 6));
                    memory.writeUint8Array(data + 12, Uint8Array.of(0x88, 0xC8, 0, 2));
                    memory.sw(packet + 8, data);
                    memory.sw(packet + 12, 48);
                    memory.sw(packet + 24, 48);
                    if (external) {
                        memory.sh(packet + 18, 3);
                        memory.sw(packet + 48, external);
                        memory.sw(packet + 52, release);
                        memory.sw(packet + 56, 64);
                        memory.sw(packet + 68, packet);
                        memory.sw(packet + 72, packet);
                    }
                    return packet;
                };
                const enqueue = (packet: number) => {
                    call(driver, 0xC28F6FF2, handle, packet);
                    for (let i = 0; i < 16 && caller.inCallback; i++) step(caller);
                    assert.ok(!caller.inCallback);
                };
                const first = frame(), next = frame(), external = call(driver, 0x15CFE3C0, 64);
                memory.sw(queue + 12, 2);
                enqueue(first);
                enqueue(next);
                enqueue(frame(external));
                assert.equal(memory.lwu(queue + 8), 0);
                runWorker();
                assert.equal(memory.lwu(result), record);
                assert.equal(memory.lwu(result + 8), 3);
                assert.equal(memory.lwu(result + 12), 1);
                assert.equal(memory.lwu(result + 24), external);
                assert.equal(memory.lwu(queue), first);
                assert.equal(memory.lwu(queue + 4), next);
                assert.equal(memory.lwu(first + 4), next);
                assert.equal(memory.lwu(next + 4), 0);
                assert.equal(memory.lwu(queue + 8), 2);
                assert.equal(memory.lwu(queue + 16), 1);
                assert.equal(call(driver, 0xF56FAC82, first), 0);
                assert.equal(call(driver, 0xF56FAC82, next), 0);
                assert.equal(call(driver, 0x76BAD213, external), 0);
                assert.equal(room(), initialFree);

                memory.memset(queue, 0, 12);
                memory.sw(result + 20, -1);
                const owned = frame();
                enqueue(owned);
                runWorker();
                assert.equal(memory.lwu(result + 4), owned);
                assert.equal(memory.lwu(queue + 8), 0);
                assert.equal(memory.lwu(result + 12), 1);
                assert.ok(room() < initialFree);
                assert.equal(call(driver, 0xF56FAC82, owned), 0);
                memory.sw(result + 16, -1);
                enqueue(frame());
                runWorker();
                assert.equal(memory.lwu(result + 8), 4);
                assert.equal(room(), initialFree);

                memory.sw(result + 16, 0);
                enqueue(frame());
                assert.equal(call(lib, 0x0A5A8751), 0);
                runWorker();
                assert.equal(memory.lwu(result + 8), 4);
                assert.equal(room(), initialFree);
                assert.equal(call('sceNet', 0x281928A9), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`closes Ethernet interfaces before releasing the common network pool on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network teardown fixture', 0, 0x20, 0x2000);
                const allocator = context.threadManager.create('Waiting network allocator', 0, 0x30, 0x2000);
                allocator.id = context.threadManager.threadUids.allocate(allocator);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const wait = syscallFixture(backend === 'interpreter', context, allocator.state).call;
                const net = 'sceNet', driver = 'sceNetIfhandle_driver', lib = 'sceNetIfhandle_lib', kernel = 'ThreadManForUser';
                const handle = 0x08930200, name = handle + 0x40, status = name + 0x20, allocated = status + 0x40;
                memory.getPointerStream(name)!.writeStringz('Network teardown');
                const arena = context.memoryManager.userPartition;
                const freeBefore = arena.getTotalFreeMemory();
                const init = () => call(net, 0x39AF39A6, 0x2000, 0x20, 0x1000, 0x20, 0x1000);
                const term = () => call(net, 0x281928A9);
                const packet = () => {
                    const address = call(lib, 0x4CF15C43, 0, 1);
                    assert.ok(address);
                    const data = memory.lwu(address + 8);
                    memory.memset(data, 0, 14);
                    memory.sw(address + 12, 14);
                    memory.sw(address + 24, 14);
                    return address;
                };

                for (const useDriverPool of [false, true, false]) {
                    assert.equal(init(), 0);
                    const pool = useDriverPool ? call(lib, 0x0C391E9F, 0x2000) : 0;
                    if (useDriverPool) assert.ok(pool > 0 && pool < 0x80000000);
                    const flag = call(kernel, 0x55C20A00, name, 0x200, 0);
                    assert.equal(call(lib, 0x30F69334, flag), 0);
                    assert.equal(call(driver, 0x16042084, handle), 0);
                    const record = memory.lwu(handle);
                    const signal = memory.lwu(record + 0x100);
                    const lock = memory.lwu(record + 0x104);
                    call(driver, 0xC28F6FF2, handle, packet());
                    call(driver, 0x16246B99, handle, packet());
                    assert.equal(memory.lwu(handle + 32), 1);
                    if (pool) {
                        memory.sw(allocated, 0x5a5a5a5a);
                        wait(kernel, 0xBED27435, pool, 0x1d00, allocated, 0);
                        assert.ok(allocator.waitingPromise);
                    }
                    assert.equal(term(), 0);
                    assert.equal(call(lib, 0xE440A7D8), 0);
                    assert.equal(call(driver, 0xE2F4F1C9, handle), 0);
                    assert.equal(call(kernel, 0x58B1F937, signal, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                    assert.equal(call(kernel, 0x58B1F937, lock, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
                    assert.equal(call(kernel, 0x30FD48F0, flag, 8, 0, 0), SceKernelErrors.ERROR_KERNEL_EVENT_FLAG_POLL_FAILED);
                    if (pool) {
                        assert.equal(allocator.waitingPromise, null);
                        assert.equal(allocator.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
                        assert.equal(memory.lwu(allocated), 0x5a5a5a5a);
                        memory.sw(status, 52);
                        assert.equal(call(kernel, 0x39810265, pool, status), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VPOOL);
                    }
                    assert.equal(call(kernel, 0xEF9E4C70, flag), 0);
                    assert.equal(arena.getTotalFreeMemory(), freeBefore);
                }
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), freeBefore);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`accounts for allocations in the common network pool on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Network pool accounting', 0, 0x20, 0x2000);
                thread.id = context.threadManager.threadUids.allocate(thread);
                context.symbolLookup = {getSymbolAt: () => null};
                const {memory} = context;
                let {call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const output = 0x08930000;
                const pool = context.memoryManager.userPartition;
                const allocate = (size: number) => call('sceNetIfhandle_lib', 0x15CFE3C0, size);
                const free = (address: number) => call('sceNetIfhandle_driver', 0x76BAD213, address);
                const init = (size: number) => call('sceNet', 0x39AF39A6, size, 0x20, 0x1000, 0x20, 0x1000);
                const expectStats = (capacity: number, peak: number, available: number, library = 'sceNet') => {
                    const nid = library === 'sceNet' ? 0xCC393E48 : 0x4C2886CB;
                    assert.equal(call(library, nid, output), 0);
                    assert.equal(memory.lwu(output), capacity);
                    assert.equal(memory.lwu(output + 4), peak);
                    assert.equal(memory.lwu(output + 8), available);
                };
                const reserved = pool.getTotalFreeMemory();
                const capacity = 0x1000 - 0x20;
                assert.equal(init(0x1000), 0);
                expectStats(capacity, 0, capacity);

                const first = allocate(65);
                const second = allocate(40);
                assert.ok(first > 0 && second >= first + 65);
                memory.sw(first, 0x87654321);
                assert.equal(pool.getTotalFreeMemory(), reserved - 0x1000);
                expectStats(capacity, 112, capacity - 112, 'sceNetIfhandle_lib');
                assert.equal(free(first + 4), 0);
                assert.equal(allocate(capacity), 0);
                assert.equal(init(0x80), SceKernelErrors.ERROR_KERNEL_NO_MEMORY);
                assert.equal(memory.lwu(first), 0x87654321);
                expectStats(capacity, 112, capacity - 112);
                assert.equal(free(first), 0);
                assert.equal(free(first), 0);
                expectStats(capacity, 112, capacity - 40, 'sceNetIfhandle_driver');
                assert.equal(allocate(65), first);
                assert.equal(free(first), 0);
                assert.equal(free(second), 0);
                expectStats(capacity, 112, capacity);

                assert.equal(call('sceNetInet', 0x17943399), 0);
                expectStats(capacity, 112, capacity - 32);
                const socket = call('sceNetInet', 0x8B7B220F, 2, 2, 0);
                assert.ok(socket > 0 && socket < 256);
                const outstanding = allocate(128);
                assert.ok(outstanding > 0);
                memory.sw(outstanding, 0x34128765);
                expectStats(capacity, 160, capacity - 160);
                await emulator.saveState();
                assert.equal(call('sceNetInet', 0x8D7284EA, socket), 0);
                assert.equal(free(outstanding), 0);
                expectStats(capacity, 160, capacity - 32);
                assert.equal(call('sceNetInet', 0xA9ED66B9), 0);
                expectStats(capacity, 160, capacity);

                await emulator.loadState();
                ({call} = syscallFixture(backend === 'interpreter', context, context.threadManager.threadUids.get(thread.id)!.state));
                expectStats(capacity, 160, capacity - 160);
                assert.equal(memory.lwu(outstanding), 0x34128765);
                assert.equal(call('sceNetInet', 0x8D7284EA, socket), 0);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.equal(pool.getTotalFreeMemory(), reserved);
                expectStats(0, 0, 0);
                assert.equal(init(0x1000), 0);
                expectStats(capacity, 0, capacity);
            } finally {
                emulator.stop();
            }
        });
    }

    it('matches DNS replies to the request before reading the wire answer', () => {
        const query = makeDnsQuery(0x1234, 'DNS.PSP.TEST.', false)!;
        const answer = new Uint8Array(query.packet.length + 16);
        answer.set(query.packet);
        const data = new DataView(answer.buffer);
        const offset = query.packet.length;
        data.setUint16(2, 0x8180);
        data.setUint16(6, 1);
        data.setUint16(offset, 0xc00c);
        data.setUint16(offset + 2, 1);
        data.setUint16(offset + 4, 1);
        data.setUint16(offset + 10, 4);
        data.setUint32(offset + 12, 0xc0a84d2a);
        const valid = readDnsReply(answer, query);
        assert.equal(valid && 'value' in valid ? valid.value : undefined, '192.168.77.42');
        assert.equal(readDnsReply(answer.subarray(0, -1), query), undefined);
        answer[13] = 0x78;
        assert.equal(readDnsReply(answer, query), undefined);
        answer[13] = query.packet[13];
        data.setUint16(0, 0x2345);
        assert.equal(readDnsReply(answer, query), undefined);
        data.setUint16(0, query.id);
        data.setUint16(2, 0x8380);
        const truncated = readDnsReply(answer, query);
        assert.ok(truncated && 'retry' in truncated && truncated.truncated === true);
        assert.equal(makeDnsQuery(1, 'dns..psp.test', false), undefined);
    });

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`allocates shared network driver blocks and dequeues packets from guest memory on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const driver = 'sceNetIfhandle_driver', library = 'sceNetIfhandle_lib';
            const allocate = 0x15CFE3C0, free = 0x76BAD213, dequeue = 0xE2F4F1C9;
            assert.equal(call(library, allocate, 0), 0);
            assert.equal(call(library, allocate, -1), 0);
            const first = call(library, allocate, 76);
            const second = call(driver, allocate, 76);
            assert.ok(first > 0 && second >= first + 76);
            memory.sw(first, 0x12345678);
            memory.sw(first + 4, second);
            memory.sw(second + 4, 0);
            const handle = 0x08830000;
            memory.memset(handle, 0xa5, 44);
            memory.sw(handle + 24, first);
            memory.sw(handle + 28, second);
            memory.sw(handle + 32, 2);
            assert.equal(call(driver, dequeue, 0), 0);
            assert.equal(call(driver, dequeue, handle + 1), 0);
            memory.sw(handle + 24, 0xDEADBEEF);
            assert.equal(call(driver, dequeue, handle), 0);
            assert.equal(memory.lwu(handle + 32), 2);
            memory.sw(handle + 24, first);
            assert.equal(call(driver, dequeue, handle), first);
            assert.equal(memory.lwu(handle + 24), second);
            assert.equal(memory.lwu(handle + 28), second);
            assert.equal(memory.lwu(handle + 32), 1);
            assert.equal(memory.lwu(first), 0x12345678);
            assert.equal(call(driver, dequeue, handle), second);
            assert.equal(call(driver, dequeue, handle), 0);
            assert.equal(memory.lwu(handle + 24), 0);
            assert.equal(memory.lwu(handle + 28), 0);
            assert.equal(memory.lwu(handle + 32), 0);
            assert.equal(memory.lwu(handle + 20), 0xa5a5a5a5);
            assert.equal(memory.lwu(handle + 36), 0xa5a5a5a5);
            assert.equal(call(driver, free, first + 4), 0);
            const extra = call(library, allocate, 76);
            assert.ok(extra >= second + 76);
            assert.equal(call(driver, free, first), 0);
            assert.equal(call(library, free, first), 0);
            assert.equal(call(library, allocate, 76), first);
            assert.equal(call(library, free, second), 0);
            assert.equal(call(driver, allocate, 76), second);
        });

        it(`round-trips the network driver drop settings on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const result = 0x08830000;
            memory.memset(result, 0xA5, 12);
            assert.equal(call('sceNetIfhandle', 0xC80181A2, result, result + 4), 0);
            assert.equal(memory.lwu(result), 0);
            assert.equal(memory.lwu(result + 4), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xFD8585E1, 25, 300), 0);
            assert.equal(call('sceNetIfhandle', 0xC80181A2, result, result + 4), 0);
            assert.equal(memory.lwu(result), 25);
            assert.equal(memory.lwu(result + 4), 300);
            assert.equal(memory.lwu(result + 8), 0xA5A5A5A5);
            assert.equal(call('sceNetIfhandle', 0xFD8585E1, 50, 900), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xC80181A2, 0, result + 4), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xC80181A2, result + 1, 0), 0);
            assert.equal(memory.lwu(result), 25);
            assert.equal(memory.lwu(result + 4), 900);
        });

        it(`writes the guest WLAN system settings through utility imports on the ${backend}`, () => {
            const context = new EmulatorContext();
            context.config = new Config();
            const {memory, call} = syscallFixture(interpreted, context);
            const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
            const result = 0x08830000;
            const set = 0x45C18506, get = 0xA5DA2406;
            assert.equal(utility(set, 2, 11), 0);
            assert.equal(utility(get, 2, result), 0);
            assert.equal(memory.lwu(result), 11);
            assert.equal(utility(set, 2, 7), SceKernelErrors.ERROR_UTILITY_INVALID_ADHOC_CHANNEL);
            assert.equal(context.config.adhocChannel, 11);
            assert.equal(utility(set, 3, 0), 0);
            assert.equal(utility(get, 3, result), 0);
            assert.equal(memory.lwu(result), 0);
            assert.equal(context.config.wlanPowerSave, false);
            assert.equal(utility(set, 3, 1), 0);
            assert.equal(context.config.wlanPowerSave, true);
            assert.equal(utility(set, 9, 0), SceKernelErrors.ERROR_UTILITY_INVALID_SYSTEM_PARAM_ID);
        });

        it(`reads saved WLAN profiles through the public and internal utility libraries on the ${backend}`, () => {
            const context = new EmulatorContext();
            const config = context.config = new Config();
            config.wlanProfiles[4] = 'Guest PSP';
            config.wlanProfiles[7] = 'Offline PSP';
            config.wlanAccessPoints = [{ssid: 'Guest PSP', bssid: new Uint8Array(6), channel: 6, strength: 90, security: 2}];
            const {memory, modules, call} = syscallFixture(interpreted, context);
            const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
            const internal = (nid: number, ...args: number[]) => call('sceUtility_netparam_internal', nid, ...args);
            const result = 0x08830000;
            const check = 0x5EEE6548, get = 0x434D4B3A, latest = 0x4FED24D8;
            assert.equal(utility(check, 4), 0);
            assert.equal(utility(check, 7), 0);
            assert.equal(utility(check, 1), SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF);
            assert.equal(utility(check, 25), SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF);
            assert.equal(utility(get, 0, 0, result), SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF);
            assert.equal(utility(latest, result), 0);
            assert.equal(memory.lwu(result), 1);
            assert.equal(internal(0x6D77B975, 4), 0);
            assert.equal(utility(check, 0), 0);
            assert.equal(utility(latest, result), 0);
            assert.equal(memory.lwu(result), 4);
            memory.memset(result, 0xA5, 65);
            assert.equal(utility(get, 0, 0, result), 0);
            assert.equal(memory.getPointerStream(result)!.readStringz(), 'Guest PSP');
            assert.equal(memory.lbu(result + 63), 0);
            assert.equal(memory.lbu(result + 64), 0xA5);
            memory.memset(result, 0xA5, 33);
            assert.equal(utility(get, 7, 1, result), 0);
            assert.equal(memory.getPointerStream(result)!.readStringz(), 'Offline PSP');
            assert.equal(memory.lbu(result + 31), 0);
            assert.equal(memory.lbu(result + 32), 0xA5);
            assert.equal(internal(0x67C2105B, 4, 2, result), 0);
            assert.equal(memory.lwu(result), 3);
            assert.equal(internal(0x3FD8CCFB, 4, 4, result), 0);
            assert.equal(memory.lwu(result), 0);
            assert.equal(utility(get, 4, 0, 0), SceKernelErrors.ERROR_INVALID_POINTER);
            assert.equal(utility(get, 4, 22, result), 0);
            assert.equal(memory.lbu(result), 0);
            assert.equal(utility(get, 7, 2, result), 0);
            assert.equal(memory.lwu(result), 0);
            config.wlanAccessPoints.push({ssid: 'Offline PSP', bssid: new Uint8Array(6), channel: 6, strength: 90, security: 3});
            assert.equal(utility(get, 7, 2, result), SceKernelErrors.ERROR_NETPARAM_BAD_PARAM);
            config.wlanAccessPoints.pop();
            assert.equal(utility(get, 7, 99, result), SceKernelErrors.ERROR_NETPARAM_BAD_PARAM);
            assert.equal(internal(0x8E8E3AA3, 25), SceKernelErrors.ERROR_NETPARAM_BAD_CONFIG_ID);
            assert.equal(internal(0x8E8E3AA3, 7), 0);
            assert.equal(utility(latest, result), 0);
            assert.equal(memory.lwu(result), 7);

            assert.equal(internal(0x072DEBF2, 12), 0);
            memory.getPointerStream(result, 64)!.writeStringz('Offline PSP');
            assert.equal(internal(0xFC4516F3, 0, result), 0);
            const exactSsid = '12345678901234567890123456789012';
            memory.getPointerStream(result, 32)!.writeString(exactSsid);
            assert.equal(internal(0xFC4516F3, 1, result), 0);
            assert.equal(internal(0xFB0C4840, 0, 12), 0);
            assert.equal(utility(get, 12, 1, result), 0);
            assert.equal(memory.getPointerStream(result, 32)!.readString(32), exactSsid);
            assert.equal(internal(0xFB0C4840, 12, 13), 0);
            assert.equal(internal(0x9CE50172, 12), 0);
            assert.equal(utility(check, 12), SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF);
            assert.equal(utility(get, 13, 0, result), 0);
            assert.equal(memory.getPointerStream(result)!.readStringz(), 'Offline PSP');
            assert.equal(internal(0x9CE50172, 0), 0);
            assert.equal(config.wlanProfiles[0], undefined);
            assert.equal(internal(0x072DEBF2, 0), 0);
            assert.equal(utility(check, 0), 0);

            const user = modules.getByName('sceUtility');
            assert.ok(user.getByNid(0x67C2105B)?.unimplemented);
            assert.ok(user.getByNid(0x6D77B975)?.unimplemented);
            assert.ok(!user.getByNid(0xFC4516F3));
        });

        it(`exports only the matching network library alias NIDs on the ${backend}`, () => {
            const {memory, modules, call} = syscallFixture(interpreted);
            const user = modules.getByName('sceNet');
            const alias = modules.getByName('sceNet_lib');
            const nids = [0x1858883D, 0x2A73ADDC, 0x4753D878, 0x80C9F02A, 0x94DCA9F0, 0x9CFBC7E3,
                0xA0F16ABD, 0xB5CE388A, 0xBCBE14CF, 0xD8722983, 0xE0A81C7C, 0xEF097716];
            for (const nid of nids) {
                assert.ok(user.getByNid(nid));
                assert.ok(alias.getByNid(nid) === user.getByNid(nid));
            }
            assert.ok(!alias.getByNid(0x39AF39A6)); // sceNetInit belongs to the user library.
            assert.ok(!alias.getByNid(0xCF705E46));

            const src = 0x08820000, dst = src + 0x100;
            memory.writeUint8Array(src, Uint8Array.of(0x81, 0, 0xff));
            memory.memset(dst, 0xa5, 4);
            assert.equal(call('sceNet_lib', 0xEF097716, dst, src, 3), dst);
            assert.equal(memory.readBytes(dst, 4).join(), '129,0,255,165');
            memory.getPointerStream(src)!.writeStringz('Hello');
            assert.equal(call('sceNet_lib', 0x80C9F02A, dst, src), dst);
            assert.equal(call('sceNet_lib', 0xD8722983, dst), 5);
            assert.equal(call('sceNet_lib', 0xBCBE14CF, dst, 0x6C), dst + 2);
            assert.equal(call('sceNet_lib', 0x4753D878, dst + 1, dst, 6), dst + 1);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), 'HHello');
            assert.equal(call('sceNet_lib', 0xE0A81C7C, dst + 1, src, 6), 0);
            assert.equal(call('sceNet_lib', 0xA0F16ABD, dst + 1, src), 0);
            assert.equal(call('sceNet_lib', 0x94DCA9F0, dst + 1, src, 2), 0);
            memory.getPointerStream(src)!.writeStringz('HELLO');
            assert.equal(call('sceNet_lib', 0x9CFBC7E3, dst + 1, src), 0);
            assert.equal(call('sceNet_lib', 0xB5CE388A, dst, src, 8), dst);
            assert.equal(memory.getPointerU8Array(dst + 5, 3).join(), '0,0,0');
            memory.getPointerStream(src)!.writeStringz('0x1f?');
            assert.equal(call('sceNet_lib', 0x2A73ADDC, src, dst, 0), 31);
            assert.equal(memory.lwu(dst), src + 4);
        });

        it(`formats, copies and swaps guest data without a transport on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const net = (nid: number, ...args: number[]) => call('sceNet', nid, ...args);
            const src = 0x08820000, dst = src + 0x100, fmt = src + 0x200, args = src + 0x300;
            assert.equal(net(0x39C1BF02, 0x1234), 0x3412);
            assert.equal(net(0x4CE03207, 0x3412), 0x1234);
            assert.equal(net(0xF5805EFE, 0x12345678), 0x78563412);
            assert.equal(net(0x93C4AF7E, 0x78563412), 0x12345678);
            assert.equal(net(0x750F705D, 0x41), 0x41);
            assert.equal(net(0x96EF9DA1, 0x41), 0x61);
            assert.equal(net(0xC13C9307, 0x61), 0x41);

            memory.getPointerStream(src)!.writeStringz(' -42abc');
            assert.equal(net(0x1FB2FDDD, src), 0xFFFFFFD6);
            assert.equal(net(0x2F305274, src, dst, 8), dst);
            assert.equal(net(0xB9085A96, src, dst, 8), 0);
            assert.equal(net(0xF48963C6, dst, 0x63), dst + 6);
            assert.equal(net(0x5705F6F9, dst, src), dst);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc -42abc');

            memory.getPointerStream(fmt)!.writeStringz('%s %02X');
            assert.equal(net(0xCF705E46, dst, fmt, src, 0xF), 10);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc 0F');
            memory.sw(args, src);
            memory.sw(args + 4, 0xAC);
            assert.equal(net(0x8687B5AB, dst, fmt, args), 10);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc AC');
            assert.ok(new Set(Array.from({length: 4}, () => net(0x1858883D))).size > 1);
        });
    }
});
