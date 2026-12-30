import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP user heap', () => {
    for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
        it(`reports mallinfo and releases an empty extension on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context, memory} = emulator;
                const arena = context.memoryManager.userPartition;
                const caller = context.threadManager.create('Heap statistics', 0, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const heapCall = (nid: number, ...args: number[]) => call('sceHeap', nid, ...args);
                const name = 0x08930100, info = name + 0x20, options = info + 0x40;
                memory.getPointerStream(name)!.writeStringz('work');
                const available = arena.getTotalFreeMemory();
                const checkInfo = (heap: number, total: number, allocations: number, regions: number, free: number) => {
                    memory.memset(info, 0xa5, 44);
                    assert.equal(heapCall(0x2A0C2009, heap, info), 0);
                    const words = Array.from({length: 10}, (_, index) => memory.lwu(info + index * 4));
                    assert.equal(words.join(), [total, allocations, 0, regions, total, 0, 0, total - free, free, 0].join());
                    assert.equal(heapCall(0x4929B40D, heap), free);
                    assert.equal(memory.lwu(info + 40), 0xa5a5a5a5);
                };
                const fixed = heapCall(0x7DE281C2, name, 0xfff, 0, 0);
                assert.ok(fixed > 0);
                checkInfo(fixed, 4096, 0, 1, 3960);
                const first = heapCall(0xA8E102A0, fixed, 24);
                const second = heapCall(0xA8E102A0, fixed, 1);
                const third = heapCall(0xA8E102A0, fixed, 25);
                assert.equal(first - fixed, 4064);
                assert.equal(second - fixed, 4048);
                assert.equal(third - fixed, 4008);
                memory.sw(options, 8);
                memory.sw(options + 4, 64);
                const aligned = heapCall(0x2B7299D8, fixed, 40, options);
                assert.equal(aligned - fixed, 3904);
                checkInfo(fixed, 4096, 4, 1, 3824);
                assert.equal(heapCall(0xA8E102A0, fixed, 4096), 0);
                checkInfo(fixed, 4096, 5, 1, 3824);
                assert.equal(heapCall(0x2ABADC63, fixed, second), 0);
                checkInfo(fixed, 4096, 4, 1, 3840);
                assert.equal(heapCall(0x2A0C2009, fixed, info + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(heapCall(0x70210B73, fixed), 0);
                assert.equal(heapCall(0x2A0C2009, fixed, info), SceKernelErrors.ERROR_INVALID_ID);
                assert.equal(memory.lwu(info), 4096);
                assert.equal(arena.getTotalFreeMemory(), available);

                const growing = heapCall(0x7DE281C2, name, 4096, 1, 0);
                const big = heapCall(0xA8E102A0, growing, 4096);
                assert.ok(big > 0);
                checkInfo(growing, 8448, 1, 2, 4168);
                assert.equal(arena.getTotalFreeMemory(), available - 8448);
                assert.equal(heapCall(0x2ABADC63, growing, big), 0);
                checkInfo(growing, 4096, 0, 1, 3960);
                assert.equal(arena.getTotalFreeMemory(), available - 4096);
                assert.equal(heapCall(0x70210B73, growing), 0);
                assert.equal(arena.getTotalFreeMemory(), available);
            } finally {
                emulator.stop();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reuses freed memory, aligns allocations and preserves data on realloc on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const heapCall = (nid: number, ...args: number[]) => call('sceHeap', nid, ...args);
            const name = 0x08820000, options = name + 0x100;
            memory.getPointerStream(name)!.writeStringz('work');
            const heap = heapCall(0x7DE281C2, name, 0x1000, 0, 0);
            assert.ok(memory.isValidRange(heap, 0x1000));
            assert.equal(heapCall(0x4929B40D, heap), 0x1000 - 128 - 8);

            const first = heapCall(0xA8E102A0, heap, 24);
            assert.equal(first, heap + 0x1000 - 32);
            assert.equal(heapCall(0x7012BBDD, heap, first), 1);
            assert.equal(heapCall(0x7012BBDD, heap, first + 4), 0);
            memory.sw(first, 0x12345678);

            memory.sw(options, 8);
            memory.sw(options + 4, 64);
            const aligned = heapCall(0x2B7299D8, heap, 40, options);
            assert.ok(aligned > heap && aligned < first);
            assert.equal(aligned % 64, 0);
            assert.equal(heapCall(0x1C84B58D, heap, first, 0x1000, options), 0);
            assert.equal(memory.lwu(first), 0x12345678);
            assert.equal(heapCall(0x7012BBDD, heap, first), 1);

            const moved = heapCall(0x1C84B58D, heap, first, 120, options);
            assert.ok(moved > heap && moved < aligned);
            assert.equal(moved % 64, 0);
            assert.equal(memory.lwu(moved), 0x12345678);
            assert.equal(heapCall(0x7012BBDD, heap, first), 0);
            assert.equal(heapCall(0x0E875980, heap, moved, 32), moved);
            assert.equal(heapCall(0x2ABADC63, heap, moved + 4), SceKernelErrors.ERROR_INVALID_POINTER);
            assert.equal(heapCall(0x2ABADC63, heap, moved), 0);
            assert.equal(heapCall(0x2ABADC63, heap, aligned), 0);
            assert.equal(heapCall(0x4929B40D, heap), 0x1000 - 128 - 8);
            assert.equal(heapCall(0x70210B73, heap), 0);
            assert.equal(heapCall(0xA8E102A0, heap, 8), SceKernelErrors.ERROR_INVALID_ID);
            assert.equal(heapCall(0x7DE281C2, name, 0x1000, 0, 0), heap);
        });
    }
});
