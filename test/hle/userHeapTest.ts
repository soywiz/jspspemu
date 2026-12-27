import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP user heap', () => {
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
