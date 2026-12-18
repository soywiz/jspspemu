import {Emulator} from "../../src/emu/emulator";
import {LoggerLevel, loggerPolicies} from "../../src/global/utils";
import {sceRtc} from "../../src/hle/module/sceRtc";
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
