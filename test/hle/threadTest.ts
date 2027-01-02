import {Emulator} from "../../src/emu/emulator";
import {Stream} from "../../src/global/stream";
import {AcceptCallbacks, CpuBreakException, LoggerLevel, loggerPolicies} from "../../src/global/utils";
import {InterruptHandler, PspInterrupts} from "../../src/core/interrupt";
import {CpuExecutor} from "../../src/core/cpu/cpu_executor";
import {sceRtc} from "../../src/hle/module/sceRtc";
import {Integer64} from "../../src/global/int64";
import {ThreadManForUser as ThreadModule} from "../../src/hle/module/threadman/ThreadManForUser";
import {PspThreadAttributes} from "../../src/hle/manager/thread";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {ThreadManForUser} from "../../src/hle/module/threadman/ThreadManForUser_callbacks";
import {assert, describe, it, Object_definePropertyTemporarilly} from "../@microtest";

describe('PSP RTC', () => {
    it('uses the PSP zone for tick conversions, clock reads and both local RFC formats', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {context, memory} = emulator;
            const {state} = context.threadManager.create('RTC imports', 0, 0x20);
            const utc = 0x08810000, local = utc + 8, text = local + 8;
            const call = (lib: string, nid: number, a: number, b: number) => {
                const fn = context.moduleManager.getByName(lib).getByNid(nid);
                assert.ok(fn, nid.toString(16));
                state.setGPR(4, a);
                state.setGPR(5, b);
                fn.call(context, state);
                return state.V0;
            };
            const tick = Integer64.fromNumber(62135596800000000).add(Integer64.fromInt(7));
            const read = (address: number) => memory.getPointerStream(address, 8)!.readInt64();
            memory.getPointerStream(utc, 8)!.writeUInt64(tick);
            context.config.timezoneMinutes = -210;
            context.config.daylightSavingTime = false;
            assert.equal(call('sceRtc', 0x34885e0d, utc, local), 0);
            assert.equal(read(local).sub(tick).number, -210 * 60000000);
            assert.equal(call('sceRtc_driver', 0x3e66cb7e, local, local), 0);
            assert.ok(read(local).equals(tick));
            assert.equal(call('sceRtc', 0x779242a2, 0, local), 1);
            assert.ok(read(local).equals(tick));
            assert.equal(call('sceRtc', 0x27f98543, text, utc), 0);
            assert.equal(memory.getPointerStream(text, 32)!.readStringz(), '1969-12-31T20:30:00.00-03:30');
            context.config.daylightSavingTime = true;
            assert.equal(call('sceRtc_driver', 0x4e267e02, utc, local), 0);
            assert.equal(read(local).sub(tick).number, -150 * 60000000);
            assert.equal(call('sceRtc_driver', 0x27faec90, text, utc), 0);
            assert.equal(memory.getPointerStream(text, 32)!.readStringz(), 'Wed, 31 Dec 1969 21:30:00 -0230');
            Object_definePropertyTemporarilly(context.rtc, 'getCurrentUnixMicroseconds', {configurable: true, value: () => 7}, () => {
                assert.equal(call('sceRtc', 0xe7c27d1b, text, 0), 0);
                assert.equal(call('sceRtc', 0x6ff40acc, text, local), 0);
                assert.equal(read(local).sub(tick).number, -150 * 60000000);
            });
            assert.equal(call('sceRtc_driver', 0x00f66d06, 2000, 0), 1);
            assert.equal(call('sceRtc_driver', 0x1dab3cf3, 1900, 2), 28);
            assert.equal(call('sceRtc', 0x203ceb0d, local, 0), 0);
            assert.equal(call('sceRtc_driver', 0xe98fec46, utc, 0), 0);
            assert.equal(read(utc).sub(read(local)).number, 365 * 86400 * 1000000);
            assert.equal(call('sceRtc', 0x34885e0d, utc, local + 1), 0);
            assert.equal(read(local + 1).sub(read(utc)).number, -150 * 60000000);
        } finally {
            emulator.stop();
        }
    });

    it('reports an empty RTC alarm, a scheduled guest tick and cancellation', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {context, memory} = emulator;
            const {state} = context.threadManager.create('alarm', 0, 0x20);
            const address = 0x08810000;
            const call = (lib: string, nid: number, arg = 0) => {
                state.setGPR(4, arg);
                context.moduleManager.getByName(lib).getByNid(nid).call(context, state);
                return state.V0;
            };
            memory.memset(address, 255, 12);
            assert.equal(call('sceRtc', 0xc2ddbeb5, address), 0);
            assert.ok(memory.getPointerStream(address, 8)!.readInt64().isZero());
            assert.equal(memory.lw(address + 8), -1);
            let now = 5000;
            Object_definePropertyTemporarilly(context.rtc, 'getCurrentUnixMicroseconds', {configurable: true, value: () => now}, () => {
                const alarm = Integer64.fromNumber(62135596800000000).add(Integer64.fromInt(now + 1));
                memory.getPointerStream(address, 8)!.writeUInt64(alarm);
                assert.equal(call('sceRtc_driver', 0xe09880cf, address), 0);
                memory.memset(address, 0, 8);
                assert.equal(call('sceRtc', 0xc2ddbeb5, address), 0);
                assert.ok(memory.getPointerStream(address, 8)!.readInt64().equals(alarm));
                assert.equal(call('sceRtc', 0x81fcda34), 0);
                now++;
                assert.equal(call('sceRtc_driver', 0xcf76cfe5), 1);
                assert.equal(call('sceRtc', 0x7d1fbed3, 0), 0);
                assert.equal(call('sceRtc', 0x81fcda34), 0);
            });
        } finally {
            emulator.stop();
        }
    });

    it('writes the 64-bit current tick directly to aligned RAM, including low-word carries', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, context} = emulator;
            const rtc = new sceRtc(context);
            const address = context.threadManager.create('RTC poll', 0, 0x20).stackPartition.low;
            const clock = context.threadManager.clock;
            memory.setDataCacheEnabled(false);
            memory.sw(address + 8, 0x1234);
            const epoch = 62135596800000000;
            let now = 0x100000000 - (epoch >>> 0) - 1;
            Object_definePropertyTemporarilly(context.rtc, 'getCurrentUnixMicroseconds', {configurable: true, value: () => now}, () => {
                Object_definePropertyTemporarilly(memory, 'getPointerStream', {configurable: true, value: () => {
                    throw new Error('RTC polling allocated a stream');
                }}, () => {
                    const start = clock.microseconds;
                    assert.equal(rtc.sceRtcGetCurrentTick(address), 0);
                    assert.equal(memory.lw(address), -1);
                    const high = memory.lw(address + 4);
                    assert.equal(high, Math.floor(epoch / 0x100000000));
                    now += 2;
                    assert.equal(rtc.sceRtcGetCurrentTick(address), 0);
                    assert.equal(memory.lw(address), 1);
                    assert.equal(memory.lw(address + 4), high + 1);
                    assert.equal(Math.round((clock.microseconds - start) * 222), 600);
                });
            });
            rtc.sceRtcGetCurrentTick(address + 2);
            assert.equal(memory.lw(address), 1);
            assert.equal(memory.lw(address + 8), 0x1234);
        } finally {
            emulator.stop();
        }
    });

    it('advances browser RTC ticks in guest microseconds between calls in the same host millisecond', () => {
        const emulator = new Emulator();
        emulator.canvas = {getContext: () => null} as unknown as HTMLCanvasElement;
        emulator.start();
        try {
            const rtc = new sceRtc(emulator.context);
            const address = emulator.context.threadManager.create('RTC reader', 0, 0x20).stackPartition.low;
            const readTick = () => {
                rtc.sceRtcGetCurrentTick(address);
                return emulator.memory.getPointerStream(address, 8)!.readInt64();
            };
            const now = Date.now();
            Object_definePropertyTemporarilly(Date, 'now', {configurable: true, value: () => now}, () => {
                const first = readTick();
                emulator.context.threadManager.clock.advanceMicroseconds(500);
                const elapsed = readTick().sub(first).number;
                assert.ok(elapsed === 501 || elapsed === 502);
            });
        } finally {
            emulator.stop();
        }
    });

    it('returns an advancing 64-bit accumulative tick in the current RTC epoch', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const thread = emulator.context.threadManager.create('RTC reader', 0, 0x20);
            const rtc = new sceRtc(emulator.context);
            const address = thread.stackPartition.low;
            rtc.sceRtcGetCurrentTick(address);
            const first = emulator.memory.getPointerStream(address, 8)!.readInt64();
            emulator.context.threadManager.clock.advanceMicroseconds(50000);
            const second = rtc.sceRtcGetAccumulativeTime();
            assert.ok(second.high > 0);
            const elapsed = second.sub(first).number;
            assert.ok(elapsed >= 50000 && elapsed <= 50004);
        } finally {
            emulator.stop();
        }
    });
});

describe('thread logging', () => {
    it('only logs thread starts and stops in debug mode', () => {
        const emulator = new Emulator();
        emulator.start();
        const thread = emulator.context.threadManager.create('test thread', 0, 0x20);
        const originalLevel = loggerPolicies.minLogLevel;
        const originalInfo = console.info;
        const originalDebug = console.debug;
        const messages: string[] = [];
        const capture = (level: string) => (source: string, message: string, name: string) => {
            if (source === 'hle.thread:' && name === thread.name) messages.push(`${level}: ${message.trim()}`);
        };
        console.info = capture('info');
        console.debug = capture('debug');
        try {
            loggerPolicies.minLogLevel = LoggerLevel.LOG;
            thread.start();
            thread.stop('test complete');
            assert.equal(messages.length, 0);

            loggerPolicies.minLogLevel = LoggerLevel.DEBUG;
            thread.start();
            thread.stop('test complete');
            assert.equal(messages.join(', '), 'debug: starting thread, debug: stopping thread');
        } finally {
            loggerPolicies.minLogLevel = originalLevel;
            console.info = originalInfo;
            console.debug = originalDebug;
            emulator.stop();
        }
    });
});

describe('thread wait release', () => {
    it('preserves a delayed HLE result while allowing a real kernel delay to be released', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const module = new ThreadModule(emulator.context);
            const caller = manager.create('interrupt', 0, 0x10);
            const target = manager.create('main', 0, 0x20);
            target.id = manager.threadUids.allocate(target);
            target.start();
            manager.current = caller;
            const handle = 0x08f60060;
            target.suspendUntilDone(target.delay(30000, AcceptCallbacks.NO, handle));
            for (let i = 0; i < 2; i++) {
                assert.equal(module.sceKernelReleaseWaitThread(caller, target.id), SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_WAIT);
                assert.ok(!target.running);
                manager.clock.advanceMicroseconds(16000);
                while (manager.clock.runDue()) {}
            }
            assert.ok(target.running);
            assert.equal(target.state.V0, handle);
            const delay = module.sceKernelDelayThread(target, 30000);
            if (typeof delay === 'number') throw new Error('Expected a pending guest delay');
            target.suspendUntilDone(delay);
            assert.equal(module.sceKernelReleaseWaitThread(caller, target.id), 0);
            assert.equal(target.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED);
        } finally {
            emulator.stop();
        }
    });
});

describe('thread polling', () => {
    it('yields the host earlier only while the Wasm compiler worker has pending work', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const thread = manager.create('compile while running', 0, 0x20);
            manager.clock.setFastForward(true);
            let now = performance.now(), steps = 0, pending = true;
            thread.kernelEntry = () => { now++; steps++; };
            thread.start();
            const blocks = {get hasCompilerWork() { return pending; }};
            Object_definePropertyTemporarilly(thread.state.icache, 'blocks', {configurable: true, value: blocks}, () => {
                Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => now}, () => {
                    manager.eventOcurredCallback();
                    assert.equal(steps, 1);
                    pending = false;
                    steps = 0;
                    manager.eventOcurredCallback();
                    assert.equal(steps, 8);
                });
            });
        } finally {
            emulator.stop();
        }
    });

    it('sets the CPU slice deadline to match the host yield while Wasm compiles', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const thread = emulator.context.threadManager.create('wasm slice', 0, 0x20);
            let pending = true;
            const blocks = {get hasCompilerWork() { return pending; }};
            const now = 100;
            const sliceLengths: number[] = [];
            const executeAtPC: typeof CpuExecutor.executeAtPC = (_state, deadline = Infinity) => {
                sliceLengths.push(deadline - now);
            };
            Object_definePropertyTemporarilly(thread.state.icache, 'blocks', {configurable: true, value: blocks}, () => {
                Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => now}, () => {
                    Object_definePropertyTemporarilly(CpuExecutor, 'executeAtPC', {configurable: true, value: executeAtPC}, () => {
                        thread.runStep();
                        pending = false;
                        thread.runStep();
                    });
                });
            });
            assert.equal(sliceLengths[0], 1);
            assert.equal(sliceLengths[1], 4);
        } finally {
            emulator.stop();
        }
    });

    it('reports a normal system status over a dirty stack and counts real thread switches', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const status = emulator.context.moduleManager.getByName('ThreadManForUser').getByNid(0x627E6F3A);
            assert.ok(status);
            const caller = manager.create('user_main', 0, 0x20, 0x1000, PspThreadAttributes.Vfpu);
            const peer = manager.create('peer', 0, 0x20, 0x1000, PspThreadAttributes.Vfpu);
            caller.id = manager.threadUids.allocate(caller);
            peer.id = manager.threadUids.allocate(peer);
            const address = caller.stackPartition.low + 0x14;
            const memory = emulator.memory;
            const query = (size: number) => {
                memory.memset(address - 4, 0xff, 36);
                memory.sw(address, size);
                caller.state.setGPR(4, address);
                status.call(emulator.context, caller.state);
                assert.equal(caller.state.V0, 0);
                assert.equal(memory.lwu(address - 4), 0xffffffff);
                assert.equal(memory.lwu(address + 28), 0xffffffff);
            };
            caller.kernelEntry = peer.kernelEntry = () => manager.clock.advanceMicroseconds(20);
            caller.runStep();
            query(28);
            assert.equal(memory.lwu(address), 28);
            assert.equal(memory.lwu(address + 4), 0);
            assert.equal(memory.lwu(address + 20), 0);
            peer.runStep();
            peer.runStep();
            caller.runStep();
            query(28);
            assert.equal(memory.lwu(address + 20), 2);
            assert.equal(memory.lwu(address + 24), 2);
            query(8);
            assert.equal(memory.lwu(address), 28);
            assert.equal(memory.lwu(address + 4), 0);
            assert.equal(memory.lwu(address + 8), 0xffffffff);
            // Finish the initial idle interval and advance to a guest timer without a host sleep.
            manager.clock.setFastForward(true);
            manager.clock.schedule(500, () => {});
            manager.eventOcurredCallback();
            query(28);
            const idle = memory.lwu(address + 8), wakes = memory.lwu(address + 16);
            manager.eventOcurredCallback();
            query(28);
            assert.equal(memory.lwu(address + 8) - idle, 500);
            assert.equal(memory.lwu(address + 12), 0);
            assert.equal(memory.lwu(address + 16) - wakes, 1);
            const module = new ThreadModule(emulator.context);
            assert.equal(module.sceKernelReferSystemStatus(null), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            const short = Stream.fromSize(12);
            short.slice().writeUInt32(28);
            assert.equal(module.sceKernelReferSystemStatus(short), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(short.position, 0);
        } finally {
            emulator.stop();
        }
    });

    it('advances guest time for status polling and rotation without a ready peer', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const thread = manager.create('poller', 0, 0x20);
            thread.id = manager.threadUids.allocate(thread);
            thread.start();
            manager.current = thread;
            const module = new ThreadModule(emulator.context);
            const address = thread.stackPartition.low;
            const status = emulator.memory.getPointerStream(address, 108)!;
            emulator.memory.sw(address, 104);
            const before = manager.clock.microseconds;
            for (let poll = 0; poll < 64; poll++) {
                const id = module.sceKernelGetThreadId(thread);
                assert.equal(id, thread.id);
                assert.equal(module.sceKernelReferThreadStatus(id, status.slice()), 0);
                assert.equal(module.sceKernelRotateThreadReadyQueue(thread, 0), 0);
            }
            assert.equal(Math.round((manager.clock.microseconds - before) * 222), 64 * (180 + 1400 + 250));
        } finally {
            emulator.stop();
        }
    });

    it('still yields on rotation for ready peers, preemption, interrupts, callbacks and timers', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const current = manager.create('current', 0, 0x20);
            current.start();
            manager.current = current;
            const module = new ThreadModule(emulator.context);
            const checkYield = () => {
                let caught: unknown;
                try { module.sceKernelRotateThreadReadyQueue(current, 0); } catch (e) { caught = e; }
                assert.ok(CpuBreakException.is(caught));
                assert.equal(current.state.V0, 0);
            };
            const peer = manager.create('peer', 0, 0x20);
            peer.start();
            checkYield();
            assert.ok(peer.readyOrder < current.readyOrder);
            peer.priority = 0x10;
            checkYield();
            peer.priority = 0x30;
            assert.equal(module.sceKernelRotateThreadReadyQueue(current, 0), 0);
            const interrupts = emulator.context.interruptManager;
            const handler = new InterruptHandler(0, PspInterrupts.PSP_GE_INT);
            interrupts.setExternalSource(() => handler);
            checkYield();
            interrupts.setExternalSource();
            interrupts.execute(null);
            manager.clock.schedule(1, () => {});
            checkYield();
            assert.ok(manager.clock.runDue());
            emulator.context.callbackManager.executeLater(0, []);
            checkYield();
        } finally {
            emulator.stop();
        }
    });

    it('writes thread status directly for both SDK layouts and respects short buffers', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const thread = manager.create('poller', 0x08801234, 0x20);
            thread.id = manager.threadUids.allocate(thread);
            thread.priority = 0x22;
            const module = new ThreadModule(emulator.context);
            for (const size of [104, 108]) {
                emulator.context.compiledSdkVersion = size === 108 ? 0x03000000 : 0x02060010;
                const output = Stream.fromSize(116);
                output.writeByteRepeated(0xcc);
                output.position = 4;
                output.slice().writeUInt32(size);
                Object_definePropertyTemporarilly(Stream, 'fromSize', {
                    configurable: true, value: () => { throw new Error('Unnecessary status buffer'); },
                }, () => assert.equal(module.sceKernelReferThreadStatus(thread.id, output), 0));
                assert.equal(output.position, 4 + size);
                assert.equal(output.get(3), 0xcc);
                assert.equal(output.get(4 + size), 0xcc);
                const info = output.sliceWithLength(4, size);
                assert.equal(info.readUInt32(), size);
                assert.equal(info.readString(6), 'poller');
                for (let i = 10; i < 36; i++) assert.equal(info.get(i), 0);
                assert.equal(info.sliceFrom(44).readUInt32(), 0x08801234);
                assert.equal(info.sliceFrom(64).readUInt32(), 0x22);
                for (let i = 84; i < size; i++) assert.equal(info.get(i), 0);
                for (const length of [1, 39, 67, 103, 104]) {
                    const partial = Stream.fromSize(length + 4);
                    partial.writeByteRepeated(0xcc);
                    partial.sliceFrom(0).writeUInt32(length);
                    partial.position = 0;
                    assert.equal(module.sceKernelReferThreadStatus(thread.id, partial), 0);
                    assert.equal(partial.position, length);
                    for (let i = 0; i < length; i++) assert.equal(partial.get(i), info.get(i));
                    if (length >= 4) assert.equal(partial.get(length), 0xcc);
                }
            }
        } finally {
            emulator.stop();
        }
    });

    it('links the compact thread run status and accounts for guest execution across slices', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const module = new ThreadModule(emulator.context);
            assert.ok(emulator.context.moduleManager.getByName('ThreadManForUser').getByNid(0xFFC36A14));
            const thread = manager.create('runner', 0, 0x20);
            thread.id = manager.threadUids.allocate(thread);
            thread.start();
            thread.wakeup();
            thread.priority = 0x25;
            thread.kernelEntry = () => manager.clock.advanceMicroseconds(34);
            thread.runStep();
            manager.clock.advanceMicroseconds(500);
            thread.runStep();

            const output = Stream.fromSize(52);
            output.writeByteRepeated(0xcc);
            output.position = 4;
            assert.equal(module.sceKernelReferThreadRunStatus(0, output), 0);
            assert.equal(output.position, 48);
            assert.equal(output.get(3), 0xcc);
            assert.equal(output.get(48), 0xcc);
            const info = output.sliceFrom(4);
            for (const word of [44, 1, 0x25, 0, 0, 1, 68, 0, 0, 0, 0]) assert.equal(info.readUInt32(), word);

            const full = Stream.fromSize(104);
            full.slice().writeUInt32(104);
            assert.equal(module.sceKernelReferThreadStatus(thread.id, full), 0);
            assert.equal(full.sliceFrom(84).readInt64().number, 68);
            assert.equal(module.sceKernelReferThreadRunStatus(-1, null), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD);
            assert.equal(module.sceKernelReferThreadRunStatus(thread.id, null), -1);
            const short = Stream.fromSize(43);
            assert.equal(module.sceKernelReferThreadRunStatus(thread.id, short), -1);
            assert.equal(short.position, 0);
        } finally {
            emulator.stop();
        }
    });

    it('charges status queries even for zero length, invalid threads and oversized requests', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.context.compiledSdkVersion = 0x03000000;
            const manager = emulator.context.threadManager;
            const thread = manager.create('poller', 0, 0x20);
            thread.id = manager.threadUids.allocate(thread);
            const module = new ThreadModule(emulator.context);
            const address = thread.stackPartition.low;
            const status = emulator.memory.getPointerStream(address, 108)!;
            emulator.memory.sw(address, 0);
            const before = manager.clock.microseconds;
            assert.equal(module.sceKernelReferThreadStatus(thread.id, status), 0);
            assert.equal(module.sceKernelReferThreadStatus(-1, status), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD);
            emulator.memory.sw(address, 109);
            assert.equal(module.sceKernelReferThreadStatus(thread.id, status), SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE);
            assert.equal(Math.round((manager.clock.microseconds - before) * 222), 1400 + 700 + 1200);
        } finally {
            emulator.stop();
        }
    });
});

describe('callback polling', () => {
    it('charges guest CPU cycles even when there are no pending callbacks', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.threadManager;
            const thread = manager.create('callback polling', 0, 0x20);
            const module = new ThreadManForUser(emulator.context);
            const before = manager.clock.microseconds;
            for (let poll = 0; poll < 64; poll++) assert.equal(module.sceKernelCheckCallback(thread), 0);
            assert.equal(Math.round((manager.clock.microseconds - before) * 222), 64 * 230);
        } finally {
            emulator.stop();
        }
    });
});
