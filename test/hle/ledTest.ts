import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP LED firmware driver', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`advances LED blink and selective commands at guest VBlank on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {clock} = context.threadManager;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                clock.leaveIdle();
                const {memory, call} = syscallFixture(interpreted, context);
                const setMode = (led: number, mode: number, config = 0) => call('sceLed_driver', 0xEA24BE03, led, mode, config);
                const output = () => context.ledState;
                const step = () => {
                    clock.advanceMicroseconds(16_684);
                    while (clock.runDue()) { }
                    return output();
                };
                const config = 0x08830000;
                assert.equal(setMode(2, 1), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(setMode(0, 4), SceKernelErrors.ERROR_INVALID_MODE);
                assert.equal(setMode(0, 2), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(setMode(1, 1), 0);
                assert.equal(output(), 0);
                assert.equal(step(), 2);

                memory.getPointerStream(config, 20)!.writeInt32(0).writeInt32(2).writeInt32(1).writeInt32(4).writeInt32(0);
                assert.equal(setMode(0, 2, config), 0);
                assert.equal([step(), step(), step(), step(), step()].join(','), '3,2,3,3,2');

                memory.writeUint8Array(config, Uint8Array.of(3, 2, 16, 0x81, 17, 0x81, 4, 0));
                assert.equal(setMode(1, 0), 0);
                assert.equal(setMode(0, 3, config), 0);
                assert.equal([step(), step(), step(), step(), step()].join(','), '1,0,1,0,0');

                memory.writeUint8Array(config, Uint8Array.of(1, 16, 0x82, 17, 0x81, 2));
                assert.equal(setMode(0, 3, config), 0);
                assert.equal([step(), step(), step(), step()].join(','), '1,1,0,1');
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
