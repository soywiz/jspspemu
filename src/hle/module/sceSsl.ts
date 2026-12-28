import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {OutOfMemoryError} from '../manager/memory';
import type {MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

export class sceSsl {
    private heap?: MemoryPartition;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x957ECBE2, 150)
    @I32 sceSslInit(@I32 heapSize: number) {
        if (this.heap) return Errors.ERROR_SSL_ALREADY_INIT;
        if (heapSize <= 0) return Errors.ERROR_SSL_INVALID_PARAMETER;
        try {
            this.heap = this.context.memoryManager.userPartition.allocateLow(heapSize, 'SSL heap', 64);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_SSL_OUT_OF_MEMORY;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x191CDEFF, 150)
    @I32 sceSslEnd() {
        if (!this.heap) return Errors.ERROR_SSL_NOT_INIT;
        this.heap.deallocate();
        this.heap = undefined;
        return 0;
    }

    @nativeFunction(0xB99EDE6A, 150)
    @I32 sceSslGetUsedMemoryMax(@U32 output: number) {
        return this.writeMemorySize(output, this.heap?.size);
    }

    @nativeFunction(0x0EB43B06, 150)
    @I32 sceSslGetUsedMemoryCurrent(@U32 output: number) {
        const {heap} = this;
        return this.writeMemorySize(output, heap && heap.size - heap.getTotalFreeMemory());
    }

    private writeMemorySize(output: number, size?: number) {
        if (size === undefined) return Errors.ERROR_SSL_NOT_INIT;
        const {memory} = this.context;
        if ((output & 3) !== 0 || !memory.isValidRange(output, 4)) return Errors.ERROR_SSL_INVALID_PARAMETER;
        memory.writeInt32(output, size);
        return 0;
    }
}
