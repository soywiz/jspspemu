import {Emulator} from "../../src/emu/emulator";
import {CpuBreakException, LoggerLevel, loggerPolicies} from "../../src/global/utils";
import {InterruptHandler, PspInterrupts} from "../../src/core/interrupt";
import {sceRtc} from "../../src/hle/module/sceRtc";
import {ThreadManForUser as ThreadModule} from "../../src/hle/module/threadman/ThreadManForUser";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {ThreadManForUser} from "../../src/hle/module/threadman/ThreadManForUser_callbacks";
import {assert, describe, it} from "../@microtest";

describe('PSP RTC', () => {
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

describe('thread polling', () => {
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
