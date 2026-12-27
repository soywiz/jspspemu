import {Memory} from "../../core/memory";
import {registerStateTypes} from "../../global/state_callback";
import {MemoryPartition, OutOfMemoryError} from "./memory";

const HEAP_HEADER_SIZE = 128;
const BLOCK_OVERHEAD = 8;

interface HeapBlock {
    range: MemoryPartition;
    size: number;
}

export class Heap {
    private readonly area: MemoryPartition;
    private readonly blocks = new Map<number, HeapBlock>();

    constructor(private backing: MemoryPartition, capacity: number) {
        const start = backing.low + Math.min(capacity, HEAP_HEADER_SIZE);
        this.area = new MemoryPartition(backing.name, start, backing.low + capacity, false);
    }

    get address() { return this.backing.low; }

    delete() {
        this.blocks.clear();
        this.backing.deallocate();
    }

    get freeSize() {
        const free = this.area.getTotalFreeMemory();
        return free >= BLOCK_OVERHEAD ? free - BLOCK_OVERHEAD : free;
    }

    has(address: number) { return this.blocks.has(address); }

    private reservedSize(size: number, alignment: number) {
        return Math.ceil((size + BLOCK_OVERHEAD) / alignment) * alignment;
    }

    allocate(size: number, alignment: number) {
        if (size > 0xFFFFFF00 || size < 0 || !alignment) return 0;
        try {
            const range = this.area.allocateHigh(this.reservedSize(size, alignment), "", alignment);
            this.blocks.set(range.low, {range, size});
            return range.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    free(address: number) {
        if (address === 0) return true;
        const block = this.blocks.get(address);
        if (!block) return false;
        block.range.deallocate();
        this.blocks.delete(address);
        return true;
    }

    reallocate(address: number, size: number, alignment: number, memory: Memory) {
        if (address === 0) return this.allocate(size, alignment);
        const block = this.blocks.get(address);
        if (!block || size < 0 || size > 0xFFFFFF00 || !alignment) return 0;
        if (size === 0) {
            this.free(address);
            return 0;
        }
        const reserve = this.reservedSize(size, alignment);
        if (address % alignment === 0 && block.range.resize(0, reserve - block.range.size)) {
            block.size = size;
            return address;
        }
        const replacement = this.allocate(size, alignment);
        if (!replacement) return 0;
        memory.copy(address, replacement, Math.min(block.size, size));
        this.free(address);
        return replacement;
    }
}

registerStateTypes("hle.userHeap", {Heap});
