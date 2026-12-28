import type {EmulatorContext} from '../../emu/context';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

const poolHeaderSize = 0x20;

const enum MatchingError {
    OutOfMemory = 0x80550C01,
    AlreadyInitialized = 0x80550C02,
    NotInitialized = 0x80550C03,
    InvalidArgument = 0x80550C0A,
}

export class sceNpMatching2 {
    private pool?: MemoryPartition;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x2E61F6E1, 150)
    @I32 sceNpMatching2Init(@I32 size: number, @I32 _priority: number, @I32 _affinity: number, @I32 _stackSize: number) {
        if (this.pool) return MatchingError.AlreadyInitialized;
        if (size <= poolHeaderSize) return MatchingError.InvalidArgument;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'NP Matching2 pool', poolHeaderSize);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return MatchingError.OutOfMemory;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x8BF37D8C, 150)
    @I32 sceNpMatching2Term() {
        if (!this.pool) return MatchingError.NotInitialized;
        this.pool.deallocate();
        this.pool = undefined;
        return 0;
    }

    @nativeFunction(0x22F38DAF, 150)
    @I32 sceNpMatching2GetMemoryStat(@U32 output: number) {
        if (!this.pool) return MatchingError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) !== 0 || !memory.isValidRange(output, 12)) return MatchingError.InvalidArgument;
        const capacity = this.pool.size - poolHeaderSize;
        memory.writeInt32(output, capacity);
        // The idle pool has no matching contexts or outstanding requests.
        memory.writeInt32(output + 4, 0);
        memory.writeInt32(output + 8, capacity);
        return 0;
    }
}
