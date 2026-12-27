import {NumberDictionary, sprintf} from "../../global/utils";
import {Memory} from "../../core/memory";
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {VolatileMemory} from "./volatilememory";

enum MemoryPartitions {
    Kernel0 = 0,
    User = 2,
    VolatilePartition = 5,
    UserStacks = 6,
}

export const memoryBlockAlignment = 256;

export enum MemoryAnchor {
    Low = 0,
    High = 1,
    Address = 2,
    LowAligned = 3,
    HighAligned = 4,
}

export class OutOfMemoryError implements Error {
	constructor(public message: string, public name: string = 'OutOfMemoryError') { }
}

export class MemoryPartition {
    private _childPartitions: MemoryPartition[] = [];
    guestAllocation?: {partition: number, size: number};

    get size() { return this.high - this.low; }

    get root():MemoryPartition { return (this.parent) ? this.parent.root : this; }

    get childPartitions() {
        if (this._childPartitions.length == 0) this._childPartitions.push(new MemoryPartition("", this.low, this.high, false));
        return this._childPartitions;
    }

    contains(address: number) {
        return address >= this.low && address < this.high;
    }

    constructor(public name: string, public low: number, public high: number, public allocated: boolean, public parent?: MemoryPartition) {
	}

	deallocate() {
		this.allocated = false;
		if (this.parent) {
			this.parent.cleanup();
		}
	}

    allocate(size: number, anchor: MemoryAnchor, address: number = 0, name: string = '') {
		switch (anchor) {
			case MemoryAnchor.LowAligned: // @TODO: aligned!
			case MemoryAnchor.Low: return this.allocateLow(size, name);
			case MemoryAnchor.High: return this.allocateHigh(size, name);
			case MemoryAnchor.Address: return this.allocateSet(size, address, name);
            default: throw (new Error(sprintf("Not implemented anchor %d:%s", anchor, MemoryAnchor[anchor])));
        }
    }

	allocateSet(size: number, addressLow: number, name: string = '') {
        const childs = this.childPartitions;
        const addressHigh = addressLow + size;

        if (!this.contains(addressLow) || addressHigh > this.high) {
			throw (new OutOfMemoryError(sprintf("Can't allocate [%08X-%08X] in [%08X-%08X]", addressLow, addressHigh, this.low, this.high)));
        }

        for (let n = 0; n < childs.length; n++) {
            const child = childs[n];
            if (!child.contains(addressLow)) continue;
            if (child.allocated) throw (new Error("Memory already allocated"));
            if (!child.contains(addressHigh - 1)) throw (new Error("Can't fit memory"));

            const p1 = new MemoryPartition('', child.low, addressLow, false, this);
            const p2 = new MemoryPartition(name, addressLow, addressHigh, true, this);
            const p3 = new MemoryPartition('', addressHigh, child.high, false, this);

            childs.splice(n, 1, p1, p2, p3);

            this.cleanup();
            return p2;
        }
        console.log(sprintf('address: %08X, size: %d', addressLow, size));
        console.log(this);
        throw (new Error("Can't find the segment"));
    }

	allocateLow(size: number, name: string = '', alignment = 1) {
        return this.allocateLowHigh(size, true, name, alignment);
    }

	allocateHigh(size: number, name: string = '', alignment: number = 1) {
        return this.allocateLowHigh(size, false, name, alignment);
	}

	private _validateChilds() {
        const childs = this._childPartitions;

        if (childs[0].low != this.low) throw(new Error("Invalid state [1]"));
		if (childs[childs.length - 1].high != this.high) throw (new Error("Invalid state [2]"));

		for (let n = 0; n < childs.length - 1; n++) {
			if (childs[n + 0].high != childs[n + 1].low) throw (new Error("Invalid state [3] -> " + n));
		}
	}

	private allocateLowHigh(size: number, low: boolean, name: string, alignment: number) {
        const childs = this.childPartitions
        for (let index = 0; index < childs.length; index++) {
            const n = low ? index : childs.length - 1 - index;
            const child = childs[n]
            if (child.allocated) continue
            if (child.size < size) continue

            const start = low ? Math.ceil(child.low / alignment) * alignment :
                Math.floor((child.high - size) / alignment) * alignment;
            const end = start + size;
            if (start < child.low || end > child.high) continue;
            const allocatedChild = new MemoryPartition(name, start, end, true, this);
            childs.splice(n, 1,
                new MemoryPartition('', child.low, start, false, this),
                allocatedChild,
                new MemoryPartition('', end, child.high, false, this));
            this.cleanup();
            return allocatedChild
        }

        //console.info(this);
        throw (new OutOfMemoryError("Can't find a partition with " + size + " available"));
    }

    unallocate() {
        this.name = '';
        this.allocated = false;
        if (this.parent) this.parent.cleanup();
    }

    resize(left: number, right: number) {
        const parent = this.parent;
        if (!parent || !this.allocated) return false;
        const parts = parent.childPartitions;
        const index = parts.indexOf(this);
        if (index < 0) return false;
        const before = parts[index - 1];
        const after = parts[index + 1];
        const freeBefore = before && !before.allocated;
        const freeAfter = after && !after.allocated;
        const first = freeBefore ? before.low : this.low;
        const last = freeAfter ? after.high : this.high;
        const low = this.low - left;
        const high = this.high + right;
        if (low < first || high > last || high <= low) return false;

        const start = freeBefore ? index - 1 : index;
        const end = freeAfter ? index + 1 : index;
        this.low = low;
        this.high = high;
        parts.splice(start, end - start + 1,
            new MemoryPartition('', first, low, false, parent), this,
            new MemoryPartition('', high, last, false, parent));
        parent.cleanup();
        return true;
    }

	private cleanup() {
        const startTotalFreeMemory = this.getTotalFreeMemory();

        //this._validateChilds();

        // join contiguous free memory
        const childs = this.childPartitions;
        if (childs.length >= 2) {
            for (let n = 0; n < childs.length - 1; n++) {
                const child = childs[n + 0];
                const c1 = childs[n + 1];
				if (!child.allocated && !c1.allocated) {
					//console.log('joining', child, c1, child.low, c1.high);
					childs.splice(n, 2, new MemoryPartition("", child.low, c1.high, false, this));
                    n--;
                }
            }
        }
        // remove empty segments
		for (let n = 0; n < childs.length; n++) {
            const child = childs[n];
            if (!child.allocated && child.size == 0) childs.splice(n, 1);
		}

		//this._validateChilds();

        const endTotalFreeMemory = this.getTotalFreeMemory();

        if (endTotalFreeMemory != startTotalFreeMemory) {
			console.log(`assertion failed! : ${startTotalFreeMemory},${endTotalFreeMemory}`);
		}
    }

    get nonAllocatedPartitions() {
        return this.childPartitions.filter(item => !item.allocated);
    }

    getTotalFreeMemory() {
        return this.nonAllocatedPartitions.reduce<number>((prev, item) => item.size + prev, 0);
    }

	getMaxContiguousFreeMemory(alignment = 1) {
		return this.nonAllocatedPartitions.reduce((largest, item) => {
		    const low = Math.ceil(item.low / alignment) * alignment;
		    const high = Math.floor(item.high / alignment) * alignment;
		    return Math.max(largest, high - low);
		}, 0);
    }

    private findFreeChildWithSize(size: number) {
    }
}

export class MemoryManager {
    memoryPartitionsUid: NumberDictionary<MemoryPartition> = {};
    readonly memoryBlocks = new KernelObjectCollection<MemoryPartition>(this.kernelObjects, KernelObjectType.MemoryBlock);
    private readonly blockIds = new WeakMap<MemoryPartition, number>();
    private readonly stackBlockIds = new Set<number>();

    readonly volatileMemory: VolatileMemory;

    constructor(readonly kernelObjects = new KernelObjects(), private readonly mainRamSize = Memory.STANDARD_RAM_SIZE) {
        this.init();
        this.volatileMemory = new VolatileMemory(this.memoryPartitionsUid[MemoryPartitions.VolatilePartition]);
    }

    private init() {
        this.memoryPartitionsUid[MemoryPartitions.Kernel0] = new MemoryPartition("Kernel Partition 1", 0x88000000, 0x88300000, false);
        for (const id of [1, 3, 4]) this.memoryPartitionsUid[id] = this.kernelPartition;
        this.memoryPartitionsUid[MemoryPartitions.User] = new MemoryPartition("User Partition", 0x08800000, Memory.MAIN_OFFSET + this.mainRamSize, false);
        this.memoryPartitionsUid[MemoryPartitions.UserStacks] = this.memoryPartitionsUid[MemoryPartitions.User];
        this.memoryPartitionsUid[MemoryPartitions.VolatilePartition] = new MemoryPartition("Volatile Partition", 0x08400000, 0x08800000, false);
	}

	get kernelPartition() {
		return this.memoryPartitionsUid[MemoryPartitions.Kernel0];
	}

    get userPartition() {
        return this.memoryPartitionsUid[MemoryPartitions.User];
    }

    get stackPartition() {
        return this.memoryPartitionsUid[MemoryPartitions.UserStacks];
    }

    getMemoryBlockId(block: MemoryPartition) { return this.blockIds.get(block); }

    findMemoryBlock(address: number) {
        const physical = address & Memory.MASK;
        for (const [id, block] of this.memoryBlocks.entries()) {
            if (physical < (block.low & Memory.MASK) || physical >= (block.high & Memory.MASK)) continue;
            const partition = block.guestAllocation?.partition ??
                (block.parent === this.kernelPartition ? 1 : block.parent === this.userPartition ? 2 : 5);
            return {id, partition};
        }
    }

    getMaxUserMemoryBlockSize() {
        return this.userPartition.getMaxContiguousFreeMemory(memoryBlockAlignment);
    }

    getStackBlockId(stack: MemoryPartition) {
        const existing = this.blockIds.get(stack);
        if (existing !== undefined) return existing;
        const id = this.memoryBlocks.allocate(stack);
        this.blockIds.set(stack, id);
        this.stackBlockIds.add(id);
        return id;
    }

    forgetStackBlock(stack: MemoryPartition) {
        const id = this.blockIds.get(stack);
        if (id === undefined) return;
        this.stackBlockIds.delete(id);
        this.memoryBlocks.remove(id);
        this.blockIds.delete(stack);
    }

    allocateMemoryBlock(partition: number, name: string | null, anchor: MemoryAnchor, size: number, address: number, kernel = false) {
        if (anchor < MemoryAnchor.Low || anchor > MemoryAnchor.HighAligned) return Errors.ERROR_KERNEL_ILLEGAL_MEMBLOCK_ALLOC_TYPE;
        const aligned = anchor === MemoryAnchor.LowAligned || anchor === MemoryAnchor.HighAligned;
        if (aligned && (!address || (address & (address - 1)))) return Errors.ERROR_KERNEL_ILLEGAL_ALIGNMENT_SIZE;
        if (partition < 1 || partition > 6) return kernel ? Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID : Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (!kernel && partition !== 2 && partition !== 5 && partition !== 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        if (name === null) return Errors.ERROR_ERROR;
        if (!size) return Errors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK;
        const arena = this.memoryPartitionsUid[partition];
        const alignedSize = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        const alignment = aligned ? Math.max(address, memoryBlockAlignment) : memoryBlockAlignment;
        try {
            let block: MemoryPartition;
            if (anchor === MemoryAnchor.Address) block = arena.allocateSet(alignedSize, Math.floor(address / memoryBlockAlignment) * memoryBlockAlignment, name);
            else if (anchor === MemoryAnchor.High || anchor === MemoryAnchor.HighAligned) block = arena.allocateHigh(alignedSize, name, alignment);
            else block = arena.allocateLow(alignedSize, name, alignment);
            block.guestAllocation = {partition, size};
            const id = this.memoryBlocks.allocate(block);
            this.blockIds.set(block, id);
            return id;
        } catch {
            return Errors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK;
        }
    }

    freeMemoryBlock(id: number) {
        const block = this.memoryBlocks.get(id);
        if (!block) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        if (this.stackBlockIds.has(id)) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        block.deallocate();
        this.blockIds.delete(block);
        this.memoryBlocks.remove(id);
        return 0;
    }

    resizeMemoryBlock(id: number, left: number, right: number) {
        const block = this.memoryBlocks.get(id);
        if (!block) return -1;
        if (this.stackBlockIds.has(id)) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        const leftSize = Math.trunc(left / memoryBlockAlignment) * memoryBlockAlignment;
        const rightSize = Math.trunc(right / memoryBlockAlignment) * memoryBlockAlignment;
        const size = (block.guestAllocation?.size ?? block.size) + leftSize + rightSize;
        if (size <= 0 || !block.resize(leftSize, rightSize)) return Errors.ERROR_KERNEL_FAILED_RESIZE_MEMBLOCK;
        if (block.guestAllocation) block.guestAllocation.size = size;
        return 0;
    }
}
