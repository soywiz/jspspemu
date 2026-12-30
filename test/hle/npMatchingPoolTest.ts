import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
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

        it(`allocates and frees Matching2 contexts over guest imports on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const matching = (nid: number, ...args: number[]) => call('sceNpMatching2', nid, ...args);
            const title = 0x08930000, passphrase = title + 0x10, output = title + 0x90, stat = output + 4;
            const capacity = 0x400;
            const contextSize = 0x44;
            const create = (id = output, titleId = title, phrase = passphrase) => matching(0x5030CC53, titleId, phrase, id, 0);
            const destroy = (id: number) => matching(0x3DE70241, id);
            const init = (size = capacity) => matching(0x2E61F6E1, size + 0x20, 0x20, 0, 0x4000);
            const checkStat = (capacity: number, peak: number, free: number) => {
                assert.equal(matching(0x22F38DAF, stat), 0);
                assert.equal(memory.lwu(stat), capacity);
                assert.equal(memory.lwu(stat + 4), peak);
                assert.equal(memory.lwu(stat + 8), free);
            };

            memory.getPointerStream(title, 12)!.writeStringz('NPWR00001');
            memory.memset(passphrase, 0, 128);
            memory.sw(output, 0x5A5AA5A5);
            assert.equal(create(), 0x80550C03);
            assert.equal(destroy(1), 0x80550C03);
            assert.equal(init(), 0);
            assert.equal(create(output + 1), 0x80550C0A);
            assert.equal(create(output, 0), 0x80550C0A);
            assert.equal(create(output, title, 0), 0x80550C0A);
            assert.equal(memory.lwu(output), 0x5A5AA5A5);
            assert.equal(destroy(0), 0x80550C0B);
            assert.equal(destroy(8), 0x80550C0B);
            assert.equal(destroy(1), 0x80550C06);

            for (let id = 1; id <= 7; id++) {
                assert.equal(create(), 0);
                assert.equal(memory.lwu(output), 0x5A5A0000 + id);
                checkStat(capacity, id * contextSize, capacity - id * contextSize);
            }
            assert.equal(create(), 0x80550C04);
            assert.equal(memory.lwu(output), 0x5A5A0007);
            assert.equal(destroy(2), 0);
            assert.equal(destroy(2), 0x80550C06);
            checkStat(capacity, 7 * contextSize, capacity - 6 * contextSize);
            assert.equal(create(), 0);
            assert.equal(memory.lhu(output), 2);
            assert.equal(matching(0x8BF37D8C), 0);

            const smallCapacity = 2 * contextSize - 1;
            assert.equal(init(smallCapacity), 0);
            checkStat(smallCapacity, 0, smallCapacity);
            assert.equal(destroy(1), 0x80550C06);
            assert.equal(create(), 0);
            assert.equal(memory.lhu(output), 1);
            assert.equal(create(), 0x80550C01);
            assert.equal(memory.lhu(output), 1);
            checkStat(smallCapacity, contextSize, smallCapacity - contextSize);
            assert.equal(destroy(1), 0);
            checkStat(smallCapacity, contextSize, smallCapacity);
            assert.equal(matching(0x8BF37D8C), 0);
        });
    }
});

describe('PSP NP Service memory pool', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`owns NP Service RAM independently of NP Auth through guest imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('NP Service pool test', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, thread.state);
                const arena = context.memoryManager.userPartition;
                const available = arena.getTotalFreeMemory(), output = 0x08930000;
                const init = (size: number) => call('sceNpService', 0x0F8F5821, size, 0x4000, 0x20);
                const term = () => call('sceNpService', 0x00ACFAC3);
                const stat = (address: number) => call('sceNpService', 0x250488F9, address);
                assert.equal(term(), 0x80550502);
                assert.equal(stat(output), 0x80550502);
                assert.equal(init(0), 0x80550503);
                assert.equal(init(available + 1), 0x80550504);
                assert.equal(arena.getTotalFreeMemory(), available);

                assert.equal(call('sceNpAuth', 0xA1DE86F8, 0x6000, 0x4000, 0x20), 0);
                assert.equal(init(0x8000), 0);
                assert.equal(init(0x4000), 0x80550501);
                assert.equal(arena.getTotalFreeMemory(), available - 0xe000);

                memory.sw(output + 12, 0x19182736);
                assert.equal(stat(output + 1), 0x80550503);
                assert.equal(stat(0), 0x80550503);
                assert.equal(stat(output), 0);
                assert.equal(memory.lwu(output), 0x8000);
                assert.equal(memory.lwu(output + 4), 0);
                assert.equal(memory.lwu(output + 8), 0x8000);
                assert.equal(memory.lwu(output + 12), 0x19182736);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), available - 0x6000);
                assert.equal(stat(output), 0x80550502);
                assert.equal(call('sceNpAuth', 0x4EC1F667), 0);
                assert.equal(init(0x4000), 0);
                assert.equal(stat(output), 0);
                assert.equal(memory.lwu(output + 8), 0x4000);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), available);
            } finally {
                emulator.stop();
            }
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
