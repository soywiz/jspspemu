import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {Heap} from "../manager/heap";
import {memoryBlockAlignment, OutOfMemoryError} from "../manager/memory";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, U32} from "../utils";

const HIGH_MEMORY = 0x4000;

export class sceHeap {
    private heaps = new Map<number, Heap>();

    constructor(private context: EmulatorContext) {}

    @nativeFunction(0x7DE281C2, 500)
    @U32 sceHeapCreateHeap(@PTR name: Stream | null, @U32 size: number, @U32 attributes: number, @PTR _options: Stream | null) {
        const partition = this.context.memoryManager.userPartition;
        if (!name || !name.available || size === 0 || size > partition.size) return 0;
        const label = name.readStringz(31);
        const capacity = Math.ceil(size / 4) * 4;
        const reserve = Math.ceil(capacity / memoryBlockAlignment) * memoryBlockAlignment;
        try {
            const backing = attributes & HIGH_MEMORY
                ? partition.allocateHigh(reserve, label, memoryBlockAlignment)
                : partition.allocateLow(reserve, label, memoryBlockAlignment);
            const heap = new Heap(backing, capacity);
            this.heaps.set(heap.address, heap);
            return heap.address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0x70210B73, 500)
    @I32 sceHeapDeleteHeap(@U32 address: number) {
        const heap = this.heaps.get(address);
        if (!heap) return SceKernelErrors.ERROR_INVALID_ID;
        heap.delete();
        this.heaps.delete(address);
        return 0;
    }

    @nativeFunction(0xA8E102A0, 500)
    @U32 sceHeapAllocHeapMemory(@U32 address: number, @U32 size: number) {
        const heap = this.heaps.get(address);
        return heap ? heap.allocate(size, 4) : SceKernelErrors.ERROR_INVALID_ID;
    }

    @nativeFunction(0x2B7299D8, 500)
    @U32 sceHeapAllocHeapMemoryWithOption(@U32 address: number, @U32 size: number, @PTR options: Stream | null) {
        return this.heaps.get(address)?.allocate(size, this.getAlignment(options)) ?? 0;
    }

    @nativeFunction(0x0E875980, 500)
    @U32 sceHeapReallocHeapMemory(@U32 address: number, @U32 memory: number, @I32 size: number) {
        return this.heaps.get(address)?.reallocate(memory, size, 4, this.context.memory) ?? 0;
    }

    @nativeFunction(0x1C84B58D, 500)
    @U32 sceHeapReallocHeapMemoryWithOption(@U32 address: number, @U32 memory: number, @I32 size: number, @PTR options: Stream | null) {
        return this.heaps.get(address)?.reallocate(memory, size, this.getAlignment(options), this.context.memory) ?? 0;
    }

    @nativeFunction(0x2ABADC63, 500)
    @I32 sceHeapFreeHeapMemory(@U32 address: number, @U32 memory: number) {
        const heap = this.heaps.get(address);
        if (!heap) return SceKernelErrors.ERROR_INVALID_ID;
        return heap.free(memory) ? 0 : SceKernelErrors.ERROR_INVALID_POINTER;
    }

    @nativeFunction(0x4929B40D, 500)
    @I32 sceHeapGetTotalFreeSize(@U32 address: number) {
        return this.heaps.get(address)?.freeSize ?? SceKernelErrors.ERROR_INVALID_ID;
    }

    @nativeFunction(0x7012BBDD, 500)
    @I32 sceHeapIsAllocatedHeapMemory(@U32 address: number, @U32 memory: number) {
        if (!this.context.memory.isValidRange(memory, 1)) return SceKernelErrors.ERROR_INVALID_POINTER;
        return Number(this.heaps.get(address)?.has(memory) ?? false);
    }

    private getAlignment(options: Stream | null) {
        if (!options) return 4;
        if (options.available < 8 || options.readUInt32() < 8) return 0;
        const alignment = options.readUInt32() || 4;
        return alignment >= 4 && (alignment & (alignment - 1)) === 0 ? alignment : 0;
    }
}
