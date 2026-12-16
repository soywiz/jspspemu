import {EmulatorContext} from '../../emu/context';
import {MathUtils} from '../../global/math';
import {Stream} from '../../global/stream';
import {UidCollection} from '../../global/utils';
import {MemoryAnchor, MemoryPartition, OutOfMemoryError} from '../manager/memory';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, PTR, STRING, U32} from '../utils';
import {registerStateTypes} from "../../global/state_callback";

class KernelHeap {
    private readonly regions: MemoryPartition[];
    private readonly allocations = new Map<number, MemoryPartition>();

    constructor(private partition: MemoryPartition, private initial: MemoryPartition) {
        this.regions = [initial];
    }

    allocate(size: number, alignment: number) {
        if (size < 0 || size > this.partition.size) return 0;
        // Heap blocks have an eight-byte header before the aligned payload.
        const header = MathUtils.nextAligned(8, alignment);
        const bytes = header + MathUtils.nextAligned(Math.max(size, 1), 8);
        for (const region of this.regions) {
            const address = this.allocateIn(region, bytes, alignment, header);
            if (address) return address;
        }

        const regionSize = MathUtils.nextAligned(Math.max(this.initial.size, bytes), 0x100);
        try {
            const region = this.partition.allocateLow(regionSize, this.initial.name, 0x100);
            const address = this.allocateIn(region, bytes, alignment, header);
            if (address) this.regions.push(region);
            else region.deallocate();
            return address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    private allocateIn(region: MemoryPartition, size: number, alignment: number, header: number) {
        try {
            const block = region.allocateLow(size, '', alignment);
            const address = block.low + header;
            this.allocations.set(address, block);
            return address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    free(address: number) {
        const block = this.allocations.get(address);
        if (!block) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        this.allocations.delete(address);
        block.deallocate();
        const region = block.parent!;
        if (region !== this.initial && region.getTotalFreeMemory() === region.size) {
            this.regions.splice(this.regions.indexOf(region), 1);
            region.deallocate();
        }
        return 0;
    }

    delete() {
        for (const region of this.regions) region.deallocate();
    }
}

export class SysMemForKernel {
    private readonly heaps = new UidCollection<KernelHeap>(1, false);

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x237DBD4F, 150)
    @I32 sceKernelAllocPartitionMemory(@I32 partition: number, @STRING name: string | null, @I32 anchor: MemoryAnchor,
                                      @U32 size: number, @U32 address: number) {
        return this.context.memoryManager.allocateMemoryBlock(partition, name, anchor, size, address, true);
    }

    @nativeFunction(0xB6D61D02, 150)
    @nativeFunction(0x50F61D8A, 150)
    @I32 sceKernelFreePartitionMemory(@I32 id: number) {
        return this.context.memoryManager.freeMemoryBlock(id);
    }

    @nativeFunction(0x1C1FBFE7, 150)
    @nativeFunction(0x58148F07, 660)
    @I32 sceKernelCreateHeap(@I32 partitionId: number, @I32 size: number, @I32 flags: number, @STRING name: string | null) {
        if (partitionId <= 0 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        if (name === null) return Errors.ERROR_ERROR;
        if (size <= 0) return Errors.ERROR_KERNEL_FAILED_ALLOC_HEAPBLOCK;
        const partition = this.context.memoryManager.memoryPartitionsUid[partitionId];
        try {
            const region = partition.allocateLow(MathUtils.nextAligned(size, 0x100), name, 0x100);
            return this.heaps.allocate(new KernelHeap(partition, region));
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_FAILED_ALLOC_HEAPBLOCK;
            throw error;
        }
    }

    @nativeFunction(0xC9805775, 150)
    @nativeFunction(0xDD6512D0, 660)
    @I32 sceKernelDeleteHeap(@I32 id: number) {
        const heap = this.heaps.get(id);
        if (!heap) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        heap.delete();
        this.heaps.remove(id);
        return 0;
    }

    @nativeFunction(0x636C953B, 150)
    @nativeFunction(0x23D81675, 660)
    @U32 sceKernelAllocHeapMemory(@I32 id: number, @I32 size: number) {
        return this.heaps.get(id)?.allocate(size, 8) ?? 0;
    }

    @nativeFunction(0xEB7A74DB, 150)
    @nativeFunction(0xF2284ECC, 600)
    @U32 sceKernelAllocHeapMemoryWithOption(@I32 id: number, @I32 size: number, @PTR options: Stream | null) {
        let alignment = 8;
        if (options) {
            if (options.available < 8) return 0;
            options.readUInt32(); // The PSP accepts legacy option sizes and still reads the alignment.
            alignment = options.readUInt32() || 8;
            if (alignment < 4 || alignment > 0x80 || (alignment & (alignment - 1))) return 0;
        }
        return this.heaps.get(id)?.allocate(size, alignment) ?? 0;
    }

    @nativeFunction(0x7B749390, 150)
    @nativeFunction(0x87C2AB85, 660)
    @I32 sceKernelFreeHeapMemory(@I32 id: number, @U32 address: number) {
        return this.heaps.get(id)?.free(address) ?? Errors.ERROR_KERNEL_UNKNOWN_UID;
    }

    @nativeFunction(0x9697CD32, 150)
    @I32 sceKernelPartitionTotalFreeMemSize(@I32 partitionId: number) {
        if (partitionId <= 0 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        return this.context.memoryManager.memoryPartitionsUid[partitionId].getTotalFreeMemory();
    }
}

registerStateTypes('hle.sysmem', {KernelHeap});
