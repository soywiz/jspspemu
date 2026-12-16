import {Emulator} from "../../src/emu/emulator";
import {LoggerLevel, loggerPolicies} from "../../src/global/utils";
import {assert, describe, it} from "../@microtest";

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
