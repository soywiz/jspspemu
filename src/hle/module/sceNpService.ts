import type {EmulatorContext} from '../../emu/context';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

const enum ServiceError {
    AlreadyInitialized = 0x80550501,
    NotInitialized = 0x80550502,
    InvalidArgument = 0x80550503,
    OutOfMemory = 0x80550504,
}

export class sceNpService {
    private pool?: MemoryPartition;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x0F8F5821, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceInit(@I32 size: number, @I32 _stackSize: number, @I32 _priority: number) {
        if (this.pool) return ServiceError.AlreadyInitialized;
        if (size <= 0) return ServiceError.InvalidArgument;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'NP Service pool', 4);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return ServiceError.OutOfMemory;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x00ACFAC3, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceTerm() {
        if (!this.pool) return ServiceError.NotInitialized;
        this.pool.deallocate();
        this.pool = undefined;
        return 0;
    }

    @nativeFunction(0x250488F9, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceGetMemoryStat(@U32 output: number) {
        if (!this.pool) return ServiceError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) || !memory.isValidRange(output, 12)) return ServiceError.InvalidArgument;
        const capacity = this.pool.size;
        memory.writeInt32(output, capacity);
        memory.writeInt32(output + 4, 0); // The idle pool has no allocated requests.
        memory.writeInt32(output + 8, capacity);
        return 0;
    }
}
