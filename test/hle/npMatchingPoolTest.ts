import {EmulatorContext} from '../../src/emu/context';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP NP Matching2 memory pool', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`accounts for real guest RAM over the pool lifecycle on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const matching = (nid: number, ...args: number[]) => call('sceNpMatching2', nid, ...args);
            const partition = context.memoryManager.userPartition;
            const available = partition.getTotalFreeMemory(), output = 0x08830000, size = 0x6000;
            const init = (bytes: number) => matching(0x2E61F6E1, bytes, 0x20, 0, 0x4000);
            const term = () => matching(0x8BF37D8C);
            const stat = (address: number) => matching(0x22F38DAF, address);
            memory.writeInt32(output + 12, 0x91827364);
            assert.equal(term(), 0x80550C03);
            assert.equal(stat(output), 0x80550C03);
            assert.equal(init(0x20), 0x80550C0A);
            assert.equal(init(-1), 0x80550C0A);
            assert.equal(init(available + 1), 0x80550C01);
            assert.equal(partition.getTotalFreeMemory(), available);
            assert.equal(init(size), 0);
            assert.equal(partition.getTotalFreeMemory(), available - size);
            assert.equal(init(size * 2), 0x80550C02);
            assert.equal(stat(output + 1), 0x80550C0A);
            assert.equal(stat(0), 0x80550C0A);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), size - 0x20);
            assert.equal(memory.lwu(output + 4), 0);
            assert.equal(memory.lwu(output + 8), size - 0x20);
            assert.equal(memory.lwu(output + 12), 0x91827364);
            assert.equal(term(), 0);
            assert.equal(partition.getTotalFreeMemory(), available);
            assert.equal(stat(output), 0x80550C03);
            assert.equal(init(size * 2), 0);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), size * 2 - 0x20);
            assert.equal(term(), 0);
            assert.equal(partition.getTotalFreeMemory(), available);
        });
    }
});

describe('PSP NP Auth memory pool', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reserves Auth RAM independently of Matching2 and reports its idle pool on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const auth = (nid: number, ...args: number[]) => call('sceNpAuth', nid, ...args);
            const arena = context.memoryManager.userPartition;
            const available = arena.getTotalFreeMemory(), output = 0x08830000;
            const init = (size: number) => auth(0xA1DE86F8, size, 0x4000, 0x20);
            const term = () => auth(0x4EC1F667);
            const stat = (address: number) => auth(0xF4531ADC, address);
            assert.equal(stat(output), 0x80550302);
            assert.equal(term(), 0x80550302);
            assert.equal(init(0), 0x80550311);
            assert.equal(init(available + 1), 0x80550304);

            assert.equal(call('sceNpMatching2', 0x2E61F6E1, 0x6000, 0x20, 0, 0x4000), 0);
            assert.equal(init(0x4000), 0);
            assert.equal(init(0x8000), 0x80550301);
            assert.equal(arena.getTotalFreeMemory(), available - 0xa000);
            memory.writeInt32(output + 12, 0x19182736);
            assert.equal(stat(output + 1), 0x80550311);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), 0x3fe0);
            assert.equal(memory.lwu(output + 4), 0);
            assert.equal(memory.lwu(output + 8), 0x3fe0);
            assert.equal(memory.lwu(output + 12), 0x19182736);
            assert.equal(term(), 0);
            assert.equal(arena.getTotalFreeMemory(), available - 0x6000);
            assert.equal(stat(output), 0x80550302);
            assert.equal(call('sceNpMatching2', 0x8BF37D8C), 0);
            assert.equal(arena.getTotalFreeMemory(), available);
        });
    }
});
