import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP headset callbacks', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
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
