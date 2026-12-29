import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {decodeState, encodeState, StateBindings} from '../../src/emu/persistent_state';
import {Integer64} from '../../src/global/int64';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP power idle timers', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`suspends and resumes immediately through Touch and Go on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('Touch and Go callback', 0, 0x20, 0x2000);
                const waiter = threadManager.create('Touch and Go waiter', 0, 0x21, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const power = (nid: number, ...args: number[]) => call('scePower', nid, ...args);
                const driver = (nid: number, ...args: number[]) => call('scePower_driver', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const event = 0x08830000, callback = event + 0x40, handler = callback + 0x40, log = handler + 0x40;
                new MipsAssembler().assembleToMemory(memory, event, [
                    'addiu r8, r0, 0x100', 'bne r4, r8, done', 'nop',
                    'lw r8, 16(r6)', 'lw r8, 0(r8)', 'sw r8, 0(r28)',
                    ':done', 'jr r31', 'addu r2, r0, r0',
                ]);
                new MipsAssembler().assembleToMemory(memory, callback, ['sw r5, 0(r6)', 'jr r31', 'addu r2, r0, r0']);
                state.GP = log;
                memory.sw(handler, 0x40);
                memory.sw(handler + 8, 0xff00);
                memory.sw(handler + 12, event);
                assert.equal(call('sceSysEventForKernel', 0xCD9E4BB5, handler), 0);
                memory.getPointerStream(log + 32, 16)!.writeStringz('touch and go');
                const callbackId = kernel(0xE81CAF8F, log + 32, callback, log + 4);
                assert.equal(power(0x04B7766E, 0, callbackId), 0);
                const checkCallback = (flag: number) => {
                    assert.equal(kernel(0x349D6D6C), 1);
                    for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                    assert.ok(!owner.inCallback);
                    assert.equal(memory.lwu(log + 4) & 0x000f0000, flag);
                };
                const advance = (microseconds: number) => {
                    const {clock} = threadManager;
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                checkCallback(0);
                const vram = Memory.DEFAULT_FRAME_ADDRESS + 0x400;
                memory.sw(vram, 0xabcd1234);
                for (const [index, condition] of [0x102, 0x8040].entries()) {
                    assert.equal(driver(index ? 0xBA566CD0 : 0xF535D928, condition), 0);
                    const request = index ? driver(0xD1FFF513) : power(0x2875994B);
                    assert.equal(request, 0);
                    assert.equal(power(0x7FA406DD), 1);
                    waitingCall('scePower', 0x3951AF53);
                    assert.ok(waiter.waitingPromise);
                    advance(20_000);
                    assert.equal(memory.lwu(log), condition);
                    checkCallback(0x00010000);
                    assert.equal(power(0x0074EF9B), index);
                    advance(20_000);
                    assert.equal(emulator.isPowerSuspended, false);
                    assert.equal(emulator.context, context);
                    assert.equal(power(0x0074EF9B), index + 1);
                    assert.equal(memory.lwu(vram), 0xabcd1234);
                    checkCallback(0x00020000);
                    advance(40_000);
                    assert.equal(waiter.waitingPromise, null);
                    assert.equal(waiter.state.V0, 0);
                    assert.equal(power(0x7FA406DD), 0);
                    checkCallback(0x00040000);
                }
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`powers off through the PSP standby imports on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('Standby callback', 0, 0x20, 0x2000);
                const waiter = threadManager.create('Standby waiter', 0, 0x21, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const power = (nid: number, ...args: number[]) => call('scePower', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const event = 0x08830000, callback = event + 0x40, handler = callback + 0x40, log = handler + 0x40;
                new MipsAssembler().assembleToMemory(memory, event, [
                    'lw r8, 4(r6)', 'sw r8, 0(r28)', 'sw r4, 4(r28)', 'lw r2, 8(r28)', 'jr r31', 'nop',
                ]);
                new MipsAssembler().assembleToMemory(memory, callback, ['sw r5, 0(r6)', 'addu r2, r0, r0', 'jr r31', 'nop']);
                state.GP = log;
                memory.sw(handler, 0x40);
                memory.sw(handler + 8, 0xff00);
                memory.sw(handler + 12, event);
                memory.sw(log + 8, -1);
                assert.equal(call('sceSysEventForKernel', 0xCD9E4BB5, handler), 0);
                const advance = (microseconds: number) => {
                    const {clock} = threadManager;
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };

                assert.equal(power(0xD6D016EF, 0), 0);
                assert.equal(call('scePower_driver', 0x9B44CFD9), 0);
                assert.equal(power(0x7FA406DD), 1);
                assert.equal(power(0xDB62C9CF), 0);
                waitingCall('scePower', 0x3951AF53);
                assert.ok(waiter.waitingPromise);
                advance(20_000);
                assert.equal(memory.lwu(log), 0);
                assert.equal(power(0xCA3D34C1, 0), 0);
                advance(20_000);
                assert.equal(memory.lwu(log), 1);
                assert.equal(memory.lwu(log + 4), 0x101);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(waiter.waitingPromise, null);
                assert.ok(threadManager.running);

                memory.sw(log + 8, 0);
                memory.getPointerStream(log + 32, 16)!.writeStringz('standby');
                const callbackId = kernel(0xE81CAF8F, log + 32, callback, log + 12);
                assert.equal(power(0x04B7766E, 0, callbackId), 0);
                assert.equal(power(0xA9D22232, 0, 1), 0);
                const checkCallback = () => {
                    assert.equal(kernel(0x349D6D6C), 1);
                    for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                    assert.ok(!owner.inCallback);
                };
                checkCallback();
                assert.equal(memory.lwu(log + 12) & 0x000f0000, 0);
                let poweredOff = 0;
                emulator.onStandby = () => poweredOff++;
                assert.equal(power(0x2B7C7CF4), 0);
                advance(20_000);
                advance(20_000);
                assert.ok(threadManager.running);
                checkCallback();
                assert.equal(memory.lwu(log + 12) & 0x000f0000, 0x00080000);
                const exited = threadManager.waitExitGameAsync();
                advance(20_000);
                assert.equal(await exited, 0);
                assert.equal(poweredOff, 1);
                assert.equal(threadManager.running, false);
                assert.equal(emulator.isPowerSuspended, false);
                emulator.pressPowerSwitch();
                assert.equal(poweredOff, 1);
                assert.equal(threadManager.running, false);
                emulator.start();
                assert.equal(emulator.memory.lwu(log + 12), 0);
                assert.equal(syscallFixture(interpreted, emulator.context).call('scePower', 0x0074EF9B), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`honors a guest system event handler's suspend veto on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('Suspend veto owner', 0, 0x20, 0x2000);
                const waiter = threadManager.create('Suspend request waiter', 0, 0x21, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const power = (nid: number) => call('scePower', nid);
                const callback = 0x08830000, handler = callback + 0x100, log = handler + 0x40;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sltiu r8, r4, 0x103',
                    'beq r8, r0, done',
                    'nop',
                    'lw r9, 4(r28)',
                    'sw r4, 0(r9)',
                    'lw r10, 0(r5)',
                    'sw r10, 4(r9)',
                    'sw r6, 8(r9)',
                    'sltu r10, r0, r7',
                    'sw r10, 12(r9)',
                    'lw r10, 0(r6)',
                    'sw r10, 16(r9)',
                    'lw r10, 16(r6)',
                    'lw r10, 0(r10)',
                    'sw r10, 20(r9)',
                    'lw r10, 20(r6)',
                    'lw r11, 0(r10)',
                    'sw r11, 24(r9)',
                    'lw r10, 52(r10)',
                    'lw r10, 0(r10)',
                    'sw r10, 28(r9)',
                    'addiu r9, r9, 32',
                    'sw r9, 4(r28)',
                    ':done',
                    'lw r2, 0(r28)',
                    'jr r31',
                    'nop',
                ]);
                state.GP = log;
                memory.sw(handler, 0x40);
                memory.sw(handler + 8, 0xff00);
                memory.sw(handler + 12, callback);
                memory.sw(log, -1);
                memory.sw(log + 4, log + 8);
                assert.equal(call('sceSysEventForKernel', 0xCD9E4BB5, handler), 0);
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };
                const expectQueryEvents = (index: number, decision: number) => {
                    const query = log + 8 + index * 32, outcome = query + 32;
                    assert.equal(memory.lwu(log + 4), outcome + 32);
                    assert.equal(memory.lwu(query + 8), memory.lwu(outcome + 8));
                    for (const [address, event, result] of [[query, 0x100, 1], [outcome, decision, 0]]) {
                        assert.equal(memory.lwu(address), event);
                        assert.equal(memory.lwu(address + 4), 0x72657571); // "quer"
                        assert.ok(memory.lwu(address + 8) !== 0);
                        assert.equal(memory.lwu(address + 12), result);
                        assert.equal(memory.lwu(address + 16), 64);
                        assert.equal(memory.lwu(address + 20), 8);
                        assert.equal(memory.lwu(address + 24), 128);
                        assert.equal(memory.lwu(address + 28), 220);
                    }
                };

                assert.equal(power(0xAC32C9CC), 0);
                waitingCall('scePower', 0x3951AF53);
                assert.ok(waiter.waitingPromise);
                advance(20_000);
                expectQueryEvents(0, 0x101);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                advance(20_000);
                assert.equal(emulator.isPowerSuspended, false);

                emulator.pressPowerSwitch();
                advance(160_000);
                advance(20_000);
                expectQueryEvents(2, 0x101);
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(power(0x0074EF9B), 0);

                memory.sw(log, 0);
                assert.equal(power(0xAC32C9CC), 0);
                advance(20_000);
                expectQueryEvents(4, 0x102);
                advance(20_000);
                assert.equal(emulator.isPowerSuspended, true);
                emulator.pressPowerSwitch();
                advance(20_000);
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(power(0x0074EF9B), 1);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`retries busy suspend and resume phases in firmware order on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const {threadManager, interruptManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('System power phase handler', 0, 0x20, 0x2000);
                const waiter = threadManager.create('System resume waiter', 0, 0x21, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const callback = 0x08830000, handler = callback + 0x100, log = handler + 0x40, records = log + 8;
                memory.setDataCacheEnabled(true);
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'lw r8, 4(r28)',
                    'sw r4, 0(r8)',
                    'lw r9, 0(r5)',
                    'sw r9, 4(r8)',
                    'sw r6, 8(r8)',
                    'lw r9, 0(r6)',
                    'sw r9, 12(r8)',
                    'lw r9, 8(r6)',
                    'sw r9, 16(r8)',
                    'lw r9, 12(r6)',
                    'sw r9, 20(r8)',
                    'sltu r9, r0, r7',
                    'sw r9, 24(r8)',
                    'addiu r8, r8, 28',
                    'sw r8, 4(r28)',
                    'lw r9, 0(r28)',
                    'bne r4, r9, done',
                    'addu r2, r0, r0',
                    'addiu r2, r0, -1',
                    ':done',
                    'jr r31',
                    'nop',
                ]);
                state.GP = log;
                memory.sw(handler, 0x40);
                memory.sw(handler + 8, 0xffff00);
                memory.sw(handler + 12, callback);
                memory.sw(log, 0x402);
                memory.sw(log + 4, records);
                assert.equal(call('sceSysEventForKernel', 0xCD9E4BB5, handler), 0);
                assert.equal(call('scePower', 0xAC32C9CC), 0);
                waitingCall('scePower', 0x3951AF53);
                const {clock} = threadManager;
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const entries = () => Array.from({length: (memory.lwu(log + 4) - records) / 28}, (_, index) => {
                    const row = records + index * 28;
                    const event = memory.lwu(row);
                    const name = memory.lwu(row + 4);
                    const payload = memory.lwu(row + 8);
                    const size = memory.lwu(row + 12);
                    const time = memory.lwu(row + 16) + memory.lwu(row + 20) * 0x100000000;
                    return {event, name, payload, size, time, hasResult: memory.lwu(row + 24)};
                });
                const range = (start: number, step: number, count: number) => Array.from({length: count}, (_, i) => start + i * step);
                const expectEvents = (events: number[]) => assert.equal(entries().map(entry => entry.event).join(','), events.join(','));
                const preparing = [0x100, 0x102, ...range(0x210, -1, 17), 0x400, 0x401, 0x402];
                advance(20_000);
                advance(10_000);
                expectEvents(preparing);
                assert.equal(emulator.isPowerSuspended, false);
                assert.ok(waiter.waitingPromise);
                await emulator.saveState();
                const bindings = new StateBindings(context, emulator['stateReferences']());
                const saved = encodeState(context, bindings, 'power-phases', 0, false, undefined, context.moduleManager.initializedModules);
                advance(10_000);
                expectEvents([...preparing, 0x401, 0x402]);
                await emulator.loadState();
                expectEvents(preparing);
                advance(10_000);
                expectEvents([...preparing, 0x401, 0x402]);
                decodeState(saved, bindings, 'power-phases').restore();
                expectEvents(preparing);

                memory.sw(log, 0x100002);
                advance(10_000);
                assert.equal(emulator.isPowerSuspended, true);
                const sleeping = [...preparing, 0x401, 0x402, 0x1000, ...range(0x400f, -1, 16)];
                expectEvents(sleeping);
                const beforeWake = entries();
                assert.equal(new Set(beforeWake.map(entry => entry.payload)).size, 1);
                assert.ok(beforeWake.every(entry => entry.size === 64));
                assert.ok(beforeWake.filter(entry => entry.event === 0x402).every(entry => entry.hasResult === 1));
                const freeze = beforeWake.find(entry => entry.event === 0x1000)!;
                assert.ok(freeze.time >= 40_000 && freeze.time <= clock.microseconds);
                assert.equal(freeze.name, 0x65657266); // "free"

                emulator.pressPowerSwitch();
                const resumed = [...sleeping, ...range(0x10000, 1, 16)];
                expectEvents(resumed);
                assert.equal(emulator.isPowerSuspended, false);
                assert.ok(waiter.waitingPromise);
                advance(20_000);
                const retrying = [...resumed, 0x40000, 0x100000, 0x100001, 0x100002];
                expectEvents(retrying);
                assert.ok(waiter.waitingPromise);
                memory.sw(log, 0);
                advance(5_000);
                expectEvents([...retrying, 0x100001, 0x100002, 0x400000]);
                const resumeRows = entries().slice(sleeping.length);
                assert.ok(resumeRows.every(entry => entry.size === 56 && entry.time === freeze.time && entry.payload !== freeze.payload));
                assert.equal(new Set(resumeRows.map(entry => entry.payload)).size, 1);
                assert.ok(resumeRows.filter(entry => entry.event === 0x100002).every(entry => entry.hasResult === 1));
                assert.equal(resumeRows.find(entry => entry.event === 0x40000)!.name, 0x746c656d); // "melt"
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                assert.equal(interruptManager.enabled, true);
            } finally {
                context.memory.setDataCacheEnabled(false);
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`suspends and wakes the PSP through live power imports on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager, rtc} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            const {clock} = threadManager;
            try {
                const owner = threadManager.create('Power callbacks', 0, 0x20, 0x2000);
                const waiter = threadManager.create('Waiting for resume', 0, 0x21, 0x2000);
                const locker = threadManager.create('Waiting for a power lock', 0, 0x22, 0x2000);
                const {call, memory} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const lockingCall = syscallFixture(interpreted, context, locker.state).call;
                const power = (nid: number, ...args: number[]) => call('scePower', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const code = 0x08830000, record = code + 32, name = record + 32;
                [0xacc50000, 0x00001021, 0x03e00008, 0].forEach((word, index) => memory.sw(code + index * 4, word));
                memory.getPointerStream(name, 16)!.writeStringz('power sleep');
                const expectCallback = (flags: number) => {
                    assert.equal(kernel(0x349D6D6C), 1);
                    for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                    assert.ok(!owner.inCallback);
                    assert.equal(memory.lwu(record), flags >>> 0);
                };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };

                emulator.setBatteryInfo({charging: true, level: .97, lifetime: 3600});
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(power(0x165CE085), 2);
                assert.equal(call('scePower_driver', 0x73785D34, 7), 0);
                assert.equal(call('scePower_driver', 0xE11CDFFA), 3);
                assert.equal(power(0x0CD21B1F, 2), 0);
                const callback = kernel(0xE81CAF8F, name, code, record);
                assert.equal(power(0x04B7766E, -1, callback), 0);
                expectCallback(0x10e1);

                const vram = Memory.DEFAULT_FRAME_ADDRESS + 0x400;
                const volatile = 0x08400400, scratch = 0x00010000;
                const handler = name + 128, suspendResult = handler + 32, resumeResult = suspendResult + 4;
                [0xaca40000, 0x00001021, 0x03e00008, 0].forEach((word, index) => memory.sw(handler + index * 4, word));
                memory.sw(suspendResult, 0x1234);
                memory.sw(resumeResult, 0x5678);
                assert.equal(call('sceSuspendForKernel', 0x91A77137, 8, handler, suspendResult), 0);
                assert.equal(call('sceSuspendForKernel', 0xB43D1A8C, 8, handler, resumeResult), 0);
                memory.sw(vram, 0x1234abcd);
                memory.sw(volatile, 0xef987654);
                memory.sw(scratch, 0xddccbb00);
                assert.equal(power(0xFA97A599, 0, 0, 0), 0);
                assert.equal(power(0xD6D016EF, 0), 0);
                assert.equal(call('sceSuspendForKernel', 0xEADB1BD7, 0), 0);
                assert.equal(power(0xAC32C9CC), 0);
                assert.equal(power(0x7FA406DD), 1);
                assert.equal(power(0xDB62C9CF), 0);
                waitingCall('scePower', 0x3951AF53);
                assert.ok(waiter.waitingPromise);
                advance(20_000);
                assert.equal(kernel(0x349D6D6C), 0);
                assert.equal(power(0xCA3D34C1, 0), 0);
                advance(20_000);
                assert.equal(kernel(0x349D6D6C), 0);
                assert.equal(call('sceSuspendForKernel', 0x3AEE7261, 0), 0);
                advance(20_000);
                expectCallback(0x110e1);
                lockingCall('scePower', 0xD6D016EF, 0);
                assert.ok(locker.waitingPromise);
                advance(30_000);
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(power(0xB3EDD801, 0), 0);
                advance(20_000);
                assert.equal(emulator.isPowerSuspended, true);
                assert.equal(memory.lwu(volatile), 0x1234abcd);
                assert.equal(memory.lwu(vram), 0x1234abcd);
                assert.equal(memory.lwu(scratch), 0xddccbb00);
                assert.equal(memory.lwu(suspendResult), 0);
                assert.equal(memory.lwu(resumeResult), 0x5678);

                const asleep = clock.microseconds, beforeRtc = rtc.getCurrentUnixMicroseconds();
                memory.sw(vram, 0);
                await new Promise(resolve => setTimeout(resolve, 12));
                advance(20_000);
                assert.equal(clock.microseconds, asleep);
                assert.ok(waiter.waitingPromise);
                emulator.setBatteryInfo({charging: true, level: .98, lifetime: 3600});
                emulator.pressPowerSwitch();
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(memory.lwu(vram), 0x1234abcd);
                assert.ok(rtc.getCurrentUnixMicroseconds() - beforeRtc >= 8000);
                assert.equal(power(0x0074EF9B), 1);
                assert.equal(memory.lwu(resumeResult), 0);
                assert.equal(power(0x7FA406DD), 1);
                expectCallback(0x210e2);
                advance(30_000);
                expectCallback(0x410e2);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                assert.equal(locker.waitingPromise, null);
                assert.equal(locker.state.V0, 0);
                assert.equal(power(0xCA3D34C1, 0), 0);
                assert.equal(power(0xFA97A599, 0, 0, 0), 0);

                const switchResult = resumeResult + 4;
                assert.equal(call('sceSyscon_driver', 0xD76A105E, handler, switchResult), 0);
                assert.equal(power(0xD6D016EF, 0), 0);
                emulator.pressPowerSwitch();
                assert.equal(call('sceSyscon_driver', 0x47C04A04), 1);
                advance(0);
                context.interruptManager.execute(owner.state);
                assert.equal(memory.lwu(switchResult), 1);
                expectCallback(0x800010e2);
                advance(150_000);
                assert.equal(call('sceSyscon_driver', 0xEC0DE439), 0);
                context.interruptManager.execute(owner.state);
                assert.equal(memory.lwu(switchResult), 0);
                assert.equal(power(0x7FA406DD), 1);
                assert.equal(call('scePower_driver', 0xDB62C9CF), 2);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(power(0xCA3D34C1, 0), 0);
                advance(30_000);
                assert.equal(emulator.isPowerSuspended, false);

                assert.equal(power(0xB3EDD801, 0), 0);
                emulator.pressPowerSwitch();
                expectCallback(0x800010e2);
                assert.equal(power(0xAC32C9CC), 0);
                advance(20_000);
                expectCallback(0x800110e2);
                advance(20_000);
                assert.equal(emulator.isPowerSuspended, true);
                emulator.pressPowerSwitch();
                expectCallback(0x210e2);
                advance(160_000);
                expectCallback(0x410e2);
                assert.equal(power(0x7FA406DD), 0);
                assert.equal(call('sceSyscon_driver', 0x47C04A04), 0);
                assert.equal(emulator.isPowerSuspended, false);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`wakes a suspended PSP at a guest RTC alarm on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('RTC alarm callback', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(interpreted, context, owner.state);
                const code = 0x08830000, record = code + 32, name = record + 32, tick = name + 32;
                [0xacc40000, 0xacc50004, 0x00001021, 0x03e00008, 0].forEach((word, index) => memory.sw(code + index * 4, word));
                memory.getPointerStream(name, 16)!.writeStringz('rtc alarm');
                const callback = call('ThreadManForUser', 0xE81CAF8F, name, code, record);
                assert.equal(call('sceRtc', 0xFB3B18CD, 0x1337), SceKernelErrors.ERROR_INVALID_ID);
                assert.equal(call('sceRtc', 0xFB3B18CD, callback), 0);
                assert.equal(call('sceRtc_driver', 0x530A903E, callback), SceKernelErrors.ERROR_ALREADY);
                assert.equal(call('sceRtc', 0x3F7AD767, tick), 0);
                const currentTick = memory.getPointerStream(tick, 8)!.readInt64();
                memory.getPointerStream(tick, 8)!.writeUInt64(currentTick.add(Integer64.fromNumber(100_000)));
                assert.equal(call('sceRtc', 0x7D1FBED3, tick), 0);
                assert.equal(call('sceRtc', 0x81FCDA34), 0);
                assert.equal(call('scePower', 0xAC32C9CC), 0);
                const {clock} = threadManager;
                for (let step = 0; step < 2; step++) {
                    clock.advanceMicroseconds(20_000);
                    while (clock.runDue()) { }
                }
                assert.equal(emulator.isPowerSuspended, true);
                const suspendedAt = clock.microseconds;
                for (let step = 0; step < 50 && emulator.isPowerSuspended; step++) {
                    await new Promise(resolve => setTimeout(resolve, 10));
                }
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(clock.microseconds, suspendedAt);
                assert.equal(call('sceRtc', 0x81FCDA34), 1);
                assert.equal(call('scePower', 0x0074EF9B), 1);
                assert.equal(call('ThreadManForUser', 0x349D6D6C), 1);
                for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                assert.equal(memory.lwu(record), 1);
                assert.equal(memory.lwu(record + 4), 1);
                assert.equal(call('sceRtc_driver', 0x7D8E37E1, callback), 0);
                assert.equal(call('sceRtc', 0x6A676D2D, callback), SceKernelErrors.ERROR_NOT_FOUND);
                assert.equal(call('sceRtc', 0x7D1FBED3, 0), 0);
                assert.equal(call('ThreadManForUser', 0x349D6D6C), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`delivers AC and battery status through guest power callbacks on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const thread = emulator.context.threadManager.create('Power callback fixture', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(interpreted, emulator.context, thread.state);
                const code = 0x08830000, record = code + 32, name = record + 32;
                [0xacc40000, 0xacc50004, 0x00001021, 0x03e00008, 0].forEach((word, index) => memory.sw(code + index * 4, word));
                memory.getPointerStream(name, 16)!.writeStringz('battery status');
                const battery = (charging: boolean, level: number, lifetime = 3600) =>
                    emulator.setBatteryInfo({charging, level, lifetime});
                const kernel = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const expectCallback = (count: number, flags: number) => {
                    assert.equal(kernel(0x349D6D6C), 1);
                    assert.ok(thread.inCallback);
                    for (let step = 0; step < 4 && thread.inCallback; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.ok(!thread.inCallback);
                    assert.equal(memory.lwu(record), count);
                    assert.equal(memory.lwu(record + 4), flags);
                };
                battery(true, 0.97);
                const callback = kernel(0xE81CAF8F, name, code, record);
                assert.ok(callback > 0);
                assert.equal(call('scePower', 0x04B7766E, -1, callback), 0);
                expectCallback(1, 0x10e1);
                battery(false, 0.97);
                expectCallback(1, 0xe1);
                assert.equal(call('scePower', 0xB4432BC8), 0);
                battery(false, 0.975, 3400);
                assert.equal(kernel(0x349D6D6C), 0);
                battery(false, 0.1);
                expectCallback(1, 0x18a);
                battery(false, 0.09);
                battery(false, 0.08);
                expectCallback(2, 0x188);
                battery(true, 0.14);
                expectCallback(1, 0x108e);
                assert.equal(call('scePower_driver', 0x67492C52), 0x80);
                assert.equal(call('scePower', 0xDB9D28DD, 0), 0);
                battery(false, 0.14);
                assert.equal(kernel(0x349D6D6C), 0);
            } finally { emulator.stop(); }
        });

        it(`polls a removed and reinserted battery through Power and Syscon on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('Battery detection fixture', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(interpreted, context, thread.state);
                const power = (nid: number) => call('scePower', nid);
                const driver = (nid: number) => call('scePower_driver', nid);
                const kernel = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const code = 0x08830000, record = code + 32, name = record + 32;
                const supplyStatus = name + 32;
                new MipsAssembler().assembleToMemory(memory, code, ['sw r5, 0(r6)', 'jr r31', 'addu r2, r0, r0']);
                memory.getPointerStream(name, 32)!.writeStringz('battery detection');
                const battery = (present?: boolean, acSupplied = true, level = 0.6) =>
                    emulator.setBatteryInfo({present, acSupplied, charging: acSupplied, level, lifetime: 3600});
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };
                const expectCallback = (flags: number) => {
                    assert.equal(kernel(0x349D6D6C), 1);
                    for (let step = 0; step < 4 && thread.inCallback; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.ok(!thread.inCallback);
                    assert.equal(memory.lwu(record), flags);
                };
                const expectStatus = (expected: number) => {
                    for (const nid of [0xFC32141A, 0x22240B41]) {
                        assert.equal(call('sceSyscon_driver', nid, supplyStatus), 0);
                        assert.equal(memory.lwu(supplyStatus), expected);
                    }
                };
                const expectError = (error: number, exists: number) => {
                    assert.equal(power(0x0AFD0D8B), exists);
                    assert.equal(driver(0x8C873AA7), exists);
                    for (const nid of [0xB4432BC8, 0x1E490401, 0x2085D15D, 0x483CE86B, 0xFD18A0FF, 0x94F5A53F, 0x28E12023]) {
                        assert.equal(power(nid), error);
                    }
                    for (const nid of [0x67492C52, 0x7A9EA6DE, 0x31AEA94C, 0xF7DE0E81, 0x003B1E03, 0x41ADFF48, 0x40870DAC]) {
                        assert.equal(driver(nid), error);
                    }
                    assert.equal(power(0xD3075926), 0);
                    assert.equal(driver(0xFA651CE1), 0);
                };

                battery(true);
                const callback = kernel(0xE81CAF8F, name, code, record);
                assert.equal(call('scePower', 0x04B7766E, 0, callback), 0);
                expectCallback(0x10BC);
                expectStatus(0x82);
                assert.equal(call('sceSyscon_driver', 0x22240B41, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(power(0x8EFB3FA2), 0);
                assert.equal(driver(0xC79F9157), 0);

                battery(false);
                battery();
                expectStatus(0);
                assert.equal(power(0x0AFD0D8B), 1);
                assert.equal(power(0x27F3292C), 0);
                advance(0);
                expectError(0x802B0100, 0);
                expectCallback(0x1000);
                assert.equal(power(0x87440F5E), 1);
                assert.equal(driver(0x872F4ECE), 1);

                battery(true, true, 0.1);
                expectStatus(0x82);
                assert.equal(power(0x0AFD0D8B), 0);
                assert.equal(driver(0x0DA940D2), 0);
                advance(0);
                expectError(0x802B0101, 1);
                assert.equal(power(0x27F3292C), 0);
                advance(18_000);
                expectError(0x802B0101, 1);
                battery(false, true, 0.1);
                advance(4_000);
                expectError(0x802B0100, 0);
                expectCallback(0x1000);

                battery(true, true, 0.1);
                advance(5_000_000);
                expectError(0x802B0101, 1);
                advance(21_000);
                assert.equal(power(0x2085D15D), 10);
                assert.equal(driver(0x31AEA94C), 10);
                assert.equal(power(0xB4432BC8), 0x80);
                assert.equal(power(0xD3075926), 1);
                assert.equal(driver(0xFA651CE1), 1);
                expectCallback(0x118A);
                battery(true, false, 0.03);
                assert.equal(power(0x8EFB3FA2), 60);
                assert.equal(driver(0xC79F9157), 60);
                assert.equal(power(0x78A1A796), 1);
                assert.equal(driver(0x88C79735), 1);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`controls AC charging through nested Power requests and the Syscon driver on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const {clock} = context.threadManager;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const {call} = syscallFixture(interpreted, context);
                const power = (nid: number) => call('scePower', nid);
                const driver = (nid: number) => call('scePower_driver', nid);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const status = (expected: number, charging: number) => {
                    assert.equal(power(0xB4432BC8), expected);
                    assert.equal(driver(0x67492C52), expected);
                    assert.equal(power(0x1E490401), charging);
                };
                const supply = (acSupplied: boolean) => emulator.setBatteryInfo({
                    charging: acSupplied, acSupplied, level: 0.6, lifetime: 3600,
                });
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                supply(true);
                status(0x80, 1);
                assert.equal(driver(0x166922EC), 0);
                assert.equal(driver(0x10CE273F), 0);
                assert.equal(power(0x87440F5E), 1);
                status(2, 0);
                assert.equal(driver(0xDD3D4DAC), 0);
                advance(5_000_000);
                status(2, 0);
                assert.equal(driver(0xEF751B4A), 0);
                advance(4_990_000);
                status(0, 0);
                assert.equal(driver(0x10CE273F), 0);
                advance(20_000);
                status(2, 0);
                assert.equal(driver(0xEF751B4A), 0);
                assert.equal(driver(0xEF751B4A), 0);
                advance(4_990_000);
                status(0, 0);
                await emulator.saveState();
                advance(20_000);
                status(0x80, 1);
                await emulator.loadState();
                status(0, 0);
                advance(20_000);
                status(0x80, 1);

                assert.equal(syscon(0x27F94EE6), 0);
                status(0, 0);
                assert.equal(syscon(0xEAB13FBE), 0);
                status(0x80, 1);
                assert.equal(syscon(0xC5075828), 0);
                status(0, 0);
                assert.equal(syscon(0x5EDEDED6), 0);
                status(0x80, 1);
                assert.equal(syscon(0x19D5A97A, 0x100), 0);
                status(0, 0);
                assert.equal(syscon(0x89A2024D, 1), 0);
                status(0x80, 1);

                assert.equal(driver(0x10CE273F), 0);
                supply(false);
                status(0, 0);
                assert.equal(syscon(0x5EDEDED6), 0);
                supply(true);
                status(2, 0);
                assert.equal(driver(0xEF751B4A), 0);
                status(0, 0);
                advance(5_000_000);
                emulator.setBatteryInfo({charging: false, acSupplied: true, level: 1, lifetime: 3600});
                assert.equal(power(0x87440F5E), 1);
                status(0, 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`keeps separate nested user and kernel power locks on the ${backend}`, () => {
            const {call} = syscallFixture(interpreted);
            const power = (nid: number, type = 0) => call('scePower', nid, type);
            const user = (nid: number, type = 0) => call('sceSuspendForUser', nid, type);
            const kernel = (nid: number, type = 0) => call('sceSuspendForKernel', nid, type);

            assert.equal(power(0xD6D016EF, 1), SceKernelErrors.ERROR_INVALID_MODE);
            assert.equal(user(0xEADB1BD7), 0);
            assert.equal(power(0xD6D016EF), 0);
            assert.equal(kernel(0xB53B2147), 0);
            assert.equal(kernel(0xEADB1BD7), 0);
            assert.equal(call('scePower_driver', 0x6CF50928, 0), 0);
            assert.equal(user(0x3AEE7261, 1), SceKernelErrors.ERROR_INVALID_MODE);
            assert.equal(user(0x3AEE7261), 2);
            assert.equal(kernel(0x3AEE7261, 1), 1);
            assert.equal(kernel(0xC7C928C7), 1);
            assert.equal(power(0xCA3D34C1), 0);
            assert.equal(call('scePower_driver', 0xC3024FE6, 0), 0);
            assert.equal(kernel(0x3AEE7261), 0);
            assert.equal(user(0x3AEE7261), 0);
        });

        it(`delivers an idle expiry and reset through guest VBlank on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            const {clock} = context.threadManager;
            try {
                clock.leaveIdle();
                const {memory, call, modules} = syscallFixture(interpreted, context);
                const callback = 0x08830000, record = callback + 64, times = record + 64;
                const results = [record, record + 16];
                memory.memset(record, 0, 32);
                [
                    0xacc40000, 0xacc50004, 0x8cc80008, 0x25080001,
                    0xacc80008, 0x03e00008, 0,
                ].forEach((word, index) => memory.sw(callback + index * 4, word));
                const power = (nid: number, ...args: number[]) => call('scePower', nid, ...args);
                const register = (slot: number, attr: number, due: number, address: number, arg: number) =>
                    call('scePower_driver', 0x1BA2FCAE, slot, attr, due, 0, address, arg);
                const advanceFrame = () => {
                    clock.advanceMicroseconds(16_684);
                    while (clock.runDue()) { }
                };
                const count = (index: number) => memory.lwu(results[index] + 8);

                assert.equal(register(1, 0x100, 30_000, callback, results[0]), 0);
                assert.ok(!modules.getByName('scePower').getByNid(0x1BA2FCAE));
                assert.equal(register(1, 0x100, 30_000, callback, results[0]), SceKernelErrors.ERROR_ALREADY);
                assert.equal(register(3, 0x100, 30_000, callback, results[1]), 0);
                assert.equal(power(0xEDC13FE5, 8, times, 0), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(power(0xEDC13FE5, 1, 4, 0), SceKernelErrors.ERROR_PRIV_REQUIRED);
                advanceFrame();
                assert.equal(count(0), 0);
                advanceFrame();
                assert.equal(count(0), 1);
                assert.equal(count(1), 1);
                assert.equal(memory.lwu(results[0]), 1);
                assert.ok(memory.lwu(results[0] + 4) >= 30_000);
                const elapsed = power(0xEDC13FE5, 1, times, times + 8);
                assert.ok(elapsed >= 30_000);
                assert.equal(memory.lwu(times), elapsed);
                assert.equal(memory.lwu(times + 4), 0);

                assert.equal(call('sceSuspendForKernel', 0x090CCB3F, 6), 0);
                advanceFrame();
                assert.equal(count(0), 2);
                assert.equal(memory.lwu(results[0] + 4), 0);
                assert.equal(count(1), 1);
                await emulator.saveState();
                assert.equal(call('sceSuspendForUser', 0x090CCB3F, 0), 0);
                advanceFrame();
                assert.equal(count(1), 2);
                assert.equal(memory.lwu(results[1] + 4), 0);
                await emulator.loadState();
                clock.leaveIdle();
                assert.equal(count(1), 1);
                assert.equal(call('scePower_driver', 0x0EFEE60E, 0), 0);
                advanceFrame();
                assert.equal(count(1), 2);
                assert.equal(memory.lwu(results[1] + 4), 0);

                assert.equal(power(0x972CE941, 3), 1);
                assert.equal(power(0x972CE941, 1), 0);
                assert.equal(power(0x7F30B3B1, 1), 0);
                assert.equal(power(0x7F30B3B1, 1), 1);
                assert.equal(register(1, 0, 0, 0, 0), 0);
                advanceFrame();
                assert.equal(count(0), 2);

                assert.equal(register(1, 0, 30_000, callback, results[0]), 0);
                advanceFrame();
                advanceFrame();
                assert.equal(count(0), 3);
                assert.equal(memory.lwu(results[0] + 4), 0);
                context.battery.charging = false;
                advanceFrame();
                advanceFrame();
                assert.equal(count(0), 4);
                assert.ok(memory.lwu(results[0] + 4) >= 30_000);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
