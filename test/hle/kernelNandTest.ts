import {create, Memory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP NAND geometry', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reports both emulated PSP models through NAND driver imports on the ${backend}`, () => {
            for (const [ramSize, model, totalBlocks] of [
                [Memory.STANDARD_RAM_SIZE, 0, 2048],
                [Memory.STANDARD_RAM_SIZE * 2, 1, 4096],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, modules} = syscallFixture(interpreted, context);
                assert.equal(call('SysMemForKernel', 0x07C586A1), model);
                assert.equal(call('sceNand_driver', 0xCE9843E6), 512);
                assert.equal(call('sceNand_driver', 0xB07C41D4), 32);
                assert.equal(call('sceNand_driver', 0xC1376222), totalBlocks);
                assert.equal(modules.findByName('sceNand')?.getByNid(0xC1376222), undefined);
            }
        });
    }
});
