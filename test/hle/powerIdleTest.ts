import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP power idle timers', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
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
