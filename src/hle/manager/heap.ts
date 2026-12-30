import {Memory} from "../../core/memory";
import {registerStateTypes} from "../../global/state_callback";
import {memoryBlockAlignment, MemoryPartition, OutOfMemoryError} from "./memory";

const EXTENSION_HEADER_SIZE = 32;
const BLOCK_ALIGNMENT = 8;
const BLOCK_OVERHEAD = 8;

interface HeapBlock {
    range: MemoryPartition;
    size: number;
}

interface HeapExtension {
    backing: MemoryPartition;
    area: MemoryPartition;
}

export class Heap {
    private readonly area: MemoryPartition;
    private readonly blocks = new Map<number, HeapBlock>();
    private allocationCount?: number;
    private extensions?: HeapExtension[];

    constructor(private backing: MemoryPartition, capacity: number, headerSize: number,
                private readonly growthSize: number, private readonly highMemory: boolean) {
        const start = backing.low + Math.min(capacity, headerSize);
        this.area = new MemoryPartition(backing.name, start, backing.low + capacity, false);
    }

    get address() { return this.backing.low; }

    delete() {
        this.blocks.clear();
        for (const extension of this.extensions ?? []) extension.backing.deallocate();
        this.extensions = undefined;
        this.backing.deallocate();
    }

    get freeSize() {
        let free = this.usableFreeSize(this.area);
        for (const extension of this.extensions ?? []) free += this.usableFreeSize(extension.area);
        return free;
    }

    get statistics() {
        const extensions = this.extensions ?? [];
        let total = this.area.high - this.backing.low;
        for (const extension of extensions) total += extension.backing.size;
        return {total, allocations: this.allocationCount ?? this.blocks.size, regions: 1 + extensions.length, free: this.freeSize};
    }

    private usableFreeSize(area: MemoryPartition) {
        const free = area.getTotalFreeMemory();
        return free >= BLOCK_OVERHEAD ? free - BLOCK_OVERHEAD : free;
    }
    has(address: number) { return this.blocks.has(address); }

    private reservedSize(size: number) {
        return Math.max(BLOCK_ALIGNMENT, Math.ceil(size / BLOCK_ALIGNMENT) * BLOCK_ALIGNMENT) + BLOCK_OVERHEAD;
    }

    allocate(size: number, alignment: number) {
        if (size > 0xFFFFFF00 || size < 0 || !alignment) return 0;
        // The firmware counts each valid allocation attempt and decrements only on free.
        this.allocationCount = (this.allocationCount ?? this.blocks.size) + 1;
        return this.allocateBlock(size, Math.max(BLOCK_ALIGNMENT, alignment));
    }

    private allocateBlock(size: number, alignment: number) {
        const reserve = this.reservedSize(size);
        let range = this.tryAllocate(this.area, reserve, alignment);
        for (const extension of this.extensions ?? []) {
            if (range) break;
            range = this.tryAllocate(extension.area, reserve, alignment);
        }
        if (!range && this.growthSize) range = this.extend(reserve, alignment);
        if (!range) return 0;
        this.blocks.set(range.low, {range, size});
        return range.low;
    }

    private tryAllocate(area: MemoryPartition, reserve: number, alignment: number) {
        try {
            return area.allocateHigh(reserve, '', alignment);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return undefined;
            throw error;
        }
    }

    private extend(reserve: number, alignment: number) {
        const partition = this.backing.parent!;
        const header = Math.ceil(EXTENSION_HEADER_SIZE / alignment) * alignment;
        const length = Math.ceil(Math.max(this.growthSize, header + reserve) / memoryBlockAlignment) * memoryBlockAlignment;
        const placement = Math.max(memoryBlockAlignment, alignment);
        let backing: MemoryPartition;
        try {
            backing = this.highMemory ? partition.allocateHigh(length, this.backing.name, placement) :
                partition.allocateLow(length, this.backing.name, placement);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return undefined;
            throw error;
        }
        const area = new MemoryPartition(backing.name, backing.low + EXTENSION_HEADER_SIZE, backing.high, false);
        const range = area.allocateHigh(reserve, '', alignment);
        (this.extensions ??= []).push({backing, area});
        return range;
    }

    free(address: number) {
        if (address === 0) return true;
        const block = this.blocks.get(address);
        if (!block) return false;
        this.allocationCount = (this.allocationCount ?? this.blocks.size) - 1;
        this.releaseBlock(address, block);
        return true;
    }

    private releaseBlock(address: number, block: HeapBlock) {
        const area = block.range.parent!;
        block.range.deallocate();
        this.blocks.delete(address);
        if (!this.extensions || area === this.area || area.getTotalFreeMemory() !== area.size) return;
        const index = this.extensions.findIndex(extension => extension.area === area);
        const [extension] = this.extensions.splice(index, 1);
        extension.backing.deallocate();
    }

    reallocate(address: number, size: number, alignment: number, memory: Memory) {
        if (address === 0) return this.allocate(size, alignment);
        const block = this.blocks.get(address);
        if (!block || size < 0 || size > 0xFFFFFF00 || !alignment) return 0;
        if (size === 0) {
            this.free(address);
            return 0;
        }
        alignment = Math.max(BLOCK_ALIGNMENT, alignment);
        const reserve = this.reservedSize(size);
        if (address % alignment === 0 && block.range.resize(0, reserve - block.range.size)) {
            block.size = size;
            return address;
        }
        const replacement = this.allocateBlock(size, alignment);
        if (!replacement) return 0;
        memory.copy(address, replacement, Math.min(block.size, size));
        this.releaseBlock(address, block);
        return replacement;
    }
}

registerStateTypes("hle.userHeap", {Heap});
