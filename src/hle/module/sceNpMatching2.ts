import type {EmulatorContext} from '../../emu/context';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

const poolHeaderSize = 0x20;
const contextSize = 0x44;
const contextLimit = 7;

const enum MatchingError {
    OutOfMemory = 0x80550C01,
    AlreadyInitialized = 0x80550C02,
    NotInitialized = 0x80550C03,
    ContextMax = 0x80550C04,
    ContextNotFound = 0x80550C06,
    InvalidArgument = 0x80550C0A,
    InvalidContextId = 0x80550C0B,
}

export class sceNpMatching2 {
    private pool?: MemoryPartition;
    private contexts?: Map<number, MemoryPartition>;
    private peakUsage?: number;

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
        this.contexts = undefined;
        this.peakUsage = undefined;
        return 0;
    }

    @nativeFunction(0x5030CC53, 150)
    @I32 sceNpMatching2CreateContext(@U32 communicationId: number, @U32 passphrase: number,
        @U32 output: number, @I32 _options: number) {
        const pool = this.pool;
        if (!pool) return MatchingError.NotInitialized;
        const {memory} = this.context;
        if ((output & 1) !== 0 || !memory.isValidRange(output, 2) ||
            !memory.isValidRange(communicationId, 12) || !memory.isValidRange(passphrase, 128)) {
            return MatchingError.InvalidArgument;
        }

        let id = 1;
        while (this.contexts?.has(id)) id++;
        if (id > contextLimit) return MatchingError.ContextMax;
        const start = pool.low + poolHeaderSize + (id - 1) * contextSize;
        if (start + contextSize > pool.high) return MatchingError.OutOfMemory;

        const block = pool.allocateSet(contextSize, start, 'NP Matching2 context');
        memory.memset(block.low, 0, block.size);
        const contexts = this.contexts ??= new Map();
        contexts.set(id, block);
        this.peakUsage = Math.max(this.peakUsage ?? 0, contexts.size * contextSize);
        memory.writeInt16(output, id);
        return 0;
    }

    @nativeFunction(0x3DE70241, 150)
    @I32 sceNpMatching2DestroyContext(@I32 id: number) {
        if (!this.pool) return MatchingError.NotInitialized;
        if (id < 1 || id > contextLimit) return MatchingError.InvalidContextId;
        const block = this.contexts?.get(id);
        if (!block) return MatchingError.ContextNotFound;
        block.deallocate();
        this.contexts!.delete(id);
        return 0;
    }

    @nativeFunction(0x22F38DAF, 150)
    @I32 sceNpMatching2GetMemoryStat(@U32 output: number) {
        if (!this.pool) return MatchingError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) !== 0 || !memory.isValidRange(output, 12)) return MatchingError.InvalidArgument;
        const capacity = this.pool.size - poolHeaderSize;
        memory.writeInt32(output, capacity);
        memory.writeInt32(output + 4, this.peakUsage ?? 0);
        memory.writeInt32(output + 8, this.pool.getTotalFreeMemory() - poolHeaderSize);
        return 0;
    }
}
