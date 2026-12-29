import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP power callback delivery', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports sampled Hold switch changes to game callbacks on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, controller} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                const input = new class extends PspControllerContributor {}();
                controller.addContributor(input);
                const thread = threadManager.create('Power Hold callback', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const power = (nid: number, ...args: number[]) => fixture.call('scePower', nid, ...args);
                const checkCallback = () => fixture.call('ThreadManForUser', 0x349D6D6C);
                const code = 0x08830000, record = code + 32, name = record + 32;
                new MipsAssembler().assembleToMemory(memory, code, [
                    'sw r4, 0(r6)', 'sw r5, 4(r6)', 'jr r31', 'addu r2, r0, r0',
                ]);
                memory.getPointerStream(name, 32)!.writeStringz('power Hold callback');
                emulator.setBatteryInfo({charging: true, level: 0.6, lifetime: 3600});

                const sample = (buttons: PspCtrlButtons) => {
                    input.data.buttons = buttons;
                    controller.frame(clock.microseconds);
                    while (clock.runDue()) { }
                };
                const expectCallback = (count: number, flags: number) => {
                    assert.equal(checkCallback(), 1);
                    for (let step = 0; step < 4 && thread.inCallback; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.ok(!thread.inCallback);
                    assert.equal(memory.lwu(record), count);
                    assert.equal(memory.lwu(record + 4), flags);
                };
                sample(PspCtrlButtons.hold);
                const callback = fixture.call('ThreadManForUser', 0xE81CAF8F, name, code, record);
                assert.equal(power(0x04B7766E, 0, callback), 0);
                expectCallback(1, 0x400010bc);
                sample(PspCtrlButtons.hold | PspCtrlButtons.cross);
                assert.equal(checkCallback(), 0);
                sample(PspCtrlButtons.cross);
                expectCallback(1, 0x10bc);
                sample(PspCtrlButtons.hold);
                emulator.setBatteryInfo({charging: false, level: 0.5, lifetime: 3600});
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                expectCallback(2, 0x400000b2);
                sample(PspCtrlButtons.none);
                expectCallback(1, 0xb2);

                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                expectCallback(2, 0x400000b2);
                sample(PspCtrlButtons.none);
                expectCallback(1, 0xb2);

                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                for (const [sdk, holdOnResume] of [[0x06000000, 0x40000000], [0x06060010, 0]]) {
                    assert.equal(fixture.call('SysMemUserForUser', 0x7591C7DB, sdk), 0);
                    sample(PspCtrlButtons.hold);
                    expectCallback(1, 0x400000b2);
                    assert.equal(power(0xAC32C9CC), 0);
                    advance(20_000);
                    expectCallback(1, 0x400100b2);
                    advance(20_000);
                    assert.ok(emulator.isPowerSuspended);
                    emulator.pressPowerSwitch();
                    assert.ok(!emulator.isPowerSuspended);
                    expectCallback(1, holdOnResume | 0x200b2);
                    advance(30_000);
                    expectCallback(1, holdOnResume | 0x400b2);
                    sample(PspCtrlButtons.none);
                    expectCallback(1, 0xb2);
                }

                assert.equal(power(0xDFA8BAF8, 0), 0);
                sample(PspCtrlButtons.hold);
                assert.equal(checkCallback(), 0);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`preserves pending one-off flags alongside the latest battery state on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                const thread = threadManager.create('Power one-off notifications', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const power = (nid: number, ...args: number[]) => fixture.call('scePower', nid, ...args);
                const threadman = (nid: number, ...args: number[]) => fixture.call('ThreadManForUser', nid, ...args);
                const code = 0x08830000, record = code + 32, name = record + 32;
                new MipsAssembler().assembleToMemory(memory, code, [
                    'sw r4, 0(r6)', 'sw r5, 4(r6)', 'jr r31', 'addu r2, r0, r0',
                ]);
                memory.getPointerStream(name, 32)!.writeStringz('power one-off notifications');
                const battery = (charging: boolean, level: number) => emulator.setBatteryInfo({charging, level, lifetime: 3600});
                const checkCallback = (count: number, flags: number) => {
                    assert.equal(threadman(0x349D6D6C), 1);
                    for (let step = 0; step < 4 && thread.inCallback; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.ok(!thread.inCallback);
                    assert.equal(memory.lwu(record), count);
                    assert.equal(memory.lwu(record + 4), flags);
                };
                const pressAndRelease = () => {
                    emulator.pressPowerSwitch();
                    clock.advanceMicroseconds(160_000);
                    while (clock.runDue()) { }
                };
                battery(true, 0.6);
                const callback = threadman(0xE81CAF8F, name, code, record);
                assert.equal(power(0x04B7766E, 0, callback), 0);
                assert.equal(power(0x0CD21B1F, 1), 0);
                checkCallback(1, 0x10bc);
                pressAndRelease();
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                battery(false, 0.5);
                checkCallback(4, 0x200000b2);
                battery(false, 0.6);
                checkCallback(1, 0xbc);

                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                battery(false, 0.5);
                checkCallback(4, 0x200000b2);
                pressAndRelease();
                assert.equal(threadman(0xBA4051D6, callback), 0);
                battery(true, 0.6);
                checkCallback(1, 0x10bc);
                assert.equal(power(0x0CD21B1F, 0), 0);
                pressAndRelease();
                checkCallback(2, 0x10bc);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`uses per-slot callback modes to wait for suspend on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const user = threadManager.create('Power user callback', 0, 0x20, 0x2000);
                const driver = threadManager.create('Power kernel callback', 0, 0x21, 0x2000, PspThreadAttributes.Kernel);
                const userCall = syscallFixture(backend === 'interpreter', context, user.state).call;
                const driverCall = syscallFixture(backend === 'interpreter', context, driver.state).call;
                const power = (nid: number, ...args: number[]) => userCall('scePower', nid, ...args);
                const powerDriver = (nid: number, ...args: number[]) => driverCall('scePower_driver', nid, ...args);
                const code = 0x08830000, name = code + 32, output = name + 32;
                new MipsAssembler().assembleToMemory(memory, code, ['jr r31', 'addu r2, r0, r0']);
                memory.getPointerStream(name, 32)!.writeStringz('power callback modes');
                const userId = userCall('ThreadManForUser', 0xE81CAF8F, name, code, 0);
                const driverId = driverCall('ThreadManForKernel', 0xE81CAF8F, name, code, 0);
                assert.equal(power(0x04B7766E, 2, driverId), Errors.ERROR_PRIV_REQUIRED);
                assert.equal(power(0x04B7766E, 16, userId), Errors.PSP_POWER_ERROR_PRIVATE_SLOT);
                assert.equal(powerDriver(0x766CD857, -1, driverId), Errors.ERROR_NOT_SUPPORTED);
                assert.equal(powerDriver(0x766CD857, 16, driverId), 0);
                assert.equal(power(0xDFA8BAF8, 16), Errors.PSP_POWER_ERROR_PRIVATE_SLOT);
                assert.equal(userCall('scePower_driver', 0x29E23416, 16, 0), Errors.PSP_POWER_ERROR_PRIVATE_SLOT);
                assert.equal(power(0x04B7766E, 0, userId), 0);

                assert.equal(power(0xBAFA3DF0, 1, output), Errors.PSP_POWER_ERROR_EMPTY_SLOT);
                assert.equal(power(0xA9D22232, 1, 1), Errors.PSP_POWER_ERROR_EMPTY_SLOT);
                assert.equal(power(0xBAFA3DF0, 32, output), Errors.PSP_POWER_ERROR_INVALID_SLOT);
                assert.equal(power(0xBAFA3DF0, 0, output), 0);
                assert.equal(memory.lwu(output), 0);
                assert.equal(power(0xBAFA3DF0, 0, 0), 0);
                assert.equal(power(0xBAFA3DF0, 0, output | 0x80000000), Errors.ERROR_PRIV_REQUIRED);
                assert.equal(powerDriver(0x29E23416, 16, -2), 0);
                assert.equal(powerDriver(0x17EEA285, 16, output), 0);
                assert.equal(memory.lwu(output), 0xfffffffe);
                assert.equal(power(0xA9D22232, 16, 0), Errors.PSP_POWER_ERROR_PRIVATE_SLOT);
                assert.equal(power(0xA9D22232, 0, 1), 0);

                const advance = () => {
                    const {clock} = threadManager;
                    clock.advanceMicroseconds(20_000);
                    while (clock.runDue()) { }
                };
                assert.equal(power(0xAC32C9CC), 0);
                advance();
                advance();
                assert.ok(!emulator.isPowerSuspended);
                assert.equal(power(0xA9D22232, 0, 0), 0);
                advance();
                assert.ok(!emulator.isPowerSuspended);
                assert.equal(driverCall('ThreadManForKernel', 0x349D6D6C), 1);
                for (let step = 0; step < 4 && driver.inCallback; step++) CpuExecutor.executeAtPCAsync(driver.state);
                assert.ok(!driver.inCallback);
                assert.equal(powerDriver(0x315B8CB6, 16), 0);
                assert.equal(powerDriver(0x17EEA285, 16, output), Errors.PSP_POWER_ERROR_EMPTY_SLOT);
                advance();
                assert.ok(emulator.isPowerSuspended);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});
