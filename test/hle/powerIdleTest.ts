import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP power idle timers', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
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
