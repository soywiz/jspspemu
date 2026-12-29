import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP headset callbacks', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`latches virtual remote key transitions across user and driver imports on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('Headphone remote latch', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const latch = 0x08831000, peek = 0x2BCEC83E, read = 0x40D2F9F0, driverRead = 0xE9B776BE;
                const driver = fixture.modules.getByName('sceHprm_driver');
                const user = fixture.modules.getByName('sceHprm');
                for (const nid of [read, driverRead, 0xF0AA1FB9, 0x8C728076, 0xA6E8D4F0, 0x605DEA7A, 0x5FC5E53B, 0xA3A87975]) {
                    assert.equal(driver.getByNid(nid), user.getByNid(nid));
                }
                const checkLatch = (library: string, nid: number, expected: number[]) => {
                    assert.equal(fixture.call(library, nid, latch), 0);
                    assert.equal([0, 4, 8, 12].map(offset => memory.lwu(latch + offset)).join(), expected.join());
                    assert.equal(memory.lwu(latch + 16), 0xfeedface);
                };
                const setKeys = (keys: number) => emulator.setHeadphoneRemoteInput({keys, wakeup: false});
                const power = (control: number) => assert.equal(fixture.call('sceSyscon_driver', 0xBB7260C8, control), 0);
                memory.sw(latch + 16, 0xfeedface);
                setKeys(0x41);
                checkLatch('sceHprm', peek, [0, 0, 0, 0]);
                power(1);
                checkLatch('sceHprm', peek, [1, 0, 1, 0xbc]);
                setKeys(0x44);
                setKeys(0x48);
                checkLatch('sceHprm_driver', peek, [0xd, 5, 0xd, 0xbd]);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(fixture.call('sceHprm', read, latch + 1), 0);
                checkLatch('sceHprm_driver', driverRead, [0xd, 5, 0xd, 0xbd]);
                checkLatch('sceHprm', read, [0, 0, 0, 0]);
                setKeys(0x08);
                checkLatch('sceHprm', peek, [0, 0, 0, 0]);
                power(0);
                checkLatch('sceHprm', read, [0, 8, 0, 0xbd]);

                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                checkLatch('sceHprm_driver', driverRead, [0xd, 5, 0xd, 0xbd]);
                emulator.setHeadphoneRemoteInput(undefined);
                checkLatch('sceHprm', read, [0, 8, 0, 0xbd]);
                checkLatch('sceHprm_driver', peek, [0, 0, 0, 0]);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`delivers independent wired remote power and wake edges on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Headphone remote power', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const syscon = (nid: number, ...args: number[]) => fixture.call('sceSyscon_driver', nid, ...args);
                const hprm = (nid: number, ...args: number[]) => fixture.call('sceHprm', nid, ...args);
                const callback = 0x08830000, power = 0x08831000, wake = power + 16, keys = wake + 16;
                const gp = 0x08832000, wakeGp = gp + 0x80;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                const flush = () => {
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };
                const verify = (record: number, value: number, callbackGp: number, count: number) => {
                    assert.equal(memory.lwu(record), value);
                    assert.equal(memory.lwu(record + 4), callbackGp);
                    assert.equal(memory.lwu(record + 8), count);
                };
                const readStatus = (expectedPower: number, expectedWake: number) => {
                    for (const nid of [0x71AE1BCE, 0xE58B9388, 0x3C739F57, 0xD38A3708]) {
                        assert.equal(syscon(nid), expectedPower);
                    }
                    for (const nid of [0xF953EF93, 0xEF31EF4E]) assert.equal(syscon(nid), expectedWake);
                };
                const readKeys = (expected: number) => {
                    assert.equal(hprm(0x1910B327, keys), 0);
                    assert.equal(memory.lwu(keys), expected);
                };

                readStatus(0, 0);
                emulator.setHeadphoneConnection(true);
                assert.equal(hprm(0x7E69EDA4), 1);
                assert.equal(hprm(0x208DB1BD), 0);
                readKeys(0);
                fixture.state.GP = gp;
                assert.equal(syscon(0x805180D1, callback, power), 0);
                assert.equal(syscon(0x21AC8621, callback + 1, power), Errors.ERROR_INVALID_POINTER);
                fixture.state.GP = wakeGp;
                assert.equal(syscon(0x39456DE1, callback, wake), 0);
                fixture.state.GP = 0;
                emulator.setHeadphoneRemoteInput({keys: 0xff, wakeup: false});
                assert.equal(hprm(0x208DB1BD), 1);
                readKeys(0);
                assert.equal(hprm(0x1910B327, 0), Errors.ERROR_INVALID_POINTER);
                readStatus(0, 0);

                assert.equal(syscon(0xBB7260C8, 0x101), 0);
                readStatus(1, 0);
                readKeys(0xbd);
                flush();
                verify(power, 1, gp, 1);
                verify(wake, 0, 0, 0);
                assert.equal(syscon(0x44439604, 1), 0);
                flush();
                verify(power, 1, gp, 1);
                emulator.setHeadphoneRemoteInput({keys: 0x4, wakeup: true});
                emulator.setHeadphoneRemoteInput({keys: 0x8, wakeup: true});
                readStatus(1, 1);
                readKeys(0x8);
                flush();
                verify(wake, 1, wakeGp, 1);
                verify(power, 1, gp, 1);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(syscon(0x44439604, 0x100), 0);
                readStatus(0, 1);
                readKeys(0);
                flush();
                verify(power, 0, gp, 2);
                verify(wake, 1, wakeGp, 1);
                emulator.setHeadphoneRemoteInput(undefined);
                flush();
                readStatus(0, 0);
                verify(wake, 0, wakeGp, 2);
                assert.equal(hprm(0x208DB1BD), 0);
                assert.equal(hprm(0x7E69EDA4), 1);

                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                readStatus(1, 1);
                readKeys(0x8);
                verify(power, 1, gp, 1);
                assert.equal(syscon(0xA8E34316, 0, 0), 0);
                emulator.setHeadphoneRemoteInput(undefined);
                flush();
                verify(wake, 1, wakeGp, 1);
                readStatus(1, 0);
                readKeys(0);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`delivers headphone changes to the registered callback slots on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                const owner = threadManager.create('HPRM callback owner', 0, 0x20, 0x2000);
                const other = threadManager.create('HPRM callback observer', 0, 0x21, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, owner.state);
                const observer = syscallFixture(backend === 'interpreter', context, other.state).call;
                const kernel = (nid: number, ...args: number[]) => fixture.call('ThreadManForUser', nid, ...args);
                const hprm = (nid: number, ...args: number[]) => fixture.call('sceHprm', nid, ...args);
                const driver = (nid: number, ...args: number[]) => fixture.call('sceHprm_driver', nid, ...args);
                const code = 0x08830000, result = 0x08831000, name = 0x08832000;
                new MipsAssembler().assembleToMemory(memory, code, [
                    'sw r4, 0(r6)', 'sw r5, 4(r6)', 'lw r8, 8(r6)', 'addiu r8, r8, 1', 'addiu r2, r0, 0', 'jr r31', 'sw r8, 8(r6)',
                ]);
                memory.getPointerStream(name, 16)!.writeStringz('headphones');
                const reg = 0xC7154136, unregister = 0xFD7DE6CD, legacyUnregister = 0x444ED0B7;
                const reg660 = 0xDFC57C88, unreg660 = 0xEB0CFCCC;
                const check = () => {
                    const result = kernel(0x349D6D6C);
                    for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                    assert.ok(!owner.inCallback);
                    return result;
                };
                const count = (id: number) => kernel(0x2A3D44FF, id);
                const first = kernel(0xE81CAF8F, name, code, result);
                const second = kernel(0xE81CAF8F, name, code, result + 16);
                assert.equal(hprm(reg, -1, first), 0);
                assert.equal(driver(reg660, 4, second), 0);
                assert.equal(hprm(reg, 4, first), Errors.ERROR_ALREADY);
                assert.equal(hprm(reg, 32, first), Errors.ERROR_INVALID_INDEX);
                assert.equal(hprm(reg, 1, 0), Errors.ERROR_KERNEL_NOT_FOUND_CALLBACK);
                assert.ok(!fixture.modules.getByName('sceHprm').getByNid(reg660));
                assert.ok(!fixture.modules.getByName('sceHprm').getByNid(unreg660));
                assert.ok(!fixture.modules.getByName('sceHprm_driver').getByNid(unregister));
                assert.equal(count(first), 0);
                assert.equal(count(second), 0);

                emulator.setHeadphoneConnection(true);
                emulator.setHeadphoneConnection(true);
                assert.equal(count(first), 1);
                assert.equal(count(second), 1);
                assert.equal(memory.lwu(result + 8), 0);
                assert.equal(observer('ThreadManForUser', 0x349D6D6C), 0);
                assert.equal(check(), 1);
                for (const address of [result, result + 16]) {
                    assert.equal(memory.lwu(address), 1);
                    assert.equal(memory.lwu(address + 4), 1);
                    assert.equal(memory.lwu(address + 8), 1);
                }

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(hprm(unregister, 0), 0);
                assert.equal(driver(unreg660, 4), 0);
                emulator.setHeadphoneConnection(false);
                assert.equal(check(), 0);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, owner.state);
                assert.equal(hprm(0x7E69EDA4), 1);
                emulator.setHeadphoneConnection(false);
                assert.equal(hprm(legacyUnregister, 0), 0);
                assert.equal(check(), 1);
                assert.equal(memory.lwu(result + 4), 0);
                assert.equal(memory.lwu(result + 8), 2);
                assert.equal(memory.lwu(result + 24), 2);
                assert.equal(driver(unreg660, 4), 0);

                assert.equal(driver(reg, -1, first), 0);
                assert.equal(kernel(0xEDBA5844, first), 0);
                assert.equal(hprm(reg, -1, second), 0);
                for (let slot = 1; slot < 32; slot++) assert.equal(hprm(reg, -1, second), slot);
                assert.equal(hprm(reg, -1, second), Errors.ERROR_OUT_OF_MEMORY);
                assert.equal(hprm(unregister, 31), 0);
                assert.equal(hprm(unregister, 31), Errors.ERROR_KERNEL_NOT_FOUND_CALLBACK);
                assert.equal(hprm(reg, -1, second), 31);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});
