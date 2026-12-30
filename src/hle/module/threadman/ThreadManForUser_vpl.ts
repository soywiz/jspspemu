import type {Memory} from "../../../core/memory";
import {EmulatorContext} from "../../../emu/context";
import {Stream} from "../../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../../global/struct";
import {KernelObjectCollection, KernelObjectType} from "../../manager/kernelobjects";
import {AcceptCallbacks} from "../../../global/utils";
import {SceKernelErrors as Errors} from "../../SceKernelErrors";
import {MemoryPartition, OutOfMemoryError} from "../../manager/memory";
import {Thread} from "../../manager/thread";
import {KernelWaitQueue} from "../../manager/waitqueue";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {registerStateCallback, registerStateTypes} from "../../../global/state_callback";

const PRIORITY_ORDER = 0x100;
const SKIP_BLOCKED_WAITERS = 0x200;
const HIGH_MEMORY = 0x4000;
const BLOCK_HEADER_SIZE = 8;
const POOL_OVERHEAD = 32;

class VariablePoolInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructUInt32 capacity = 0;
    @StructUInt32 freeSize = 0;
    @StructInt32 waitingCount = 0;
}

interface AllocationRequest {
    size: number;
    output: Stream | null;
}

class VariablePool {
    readonly waiters = new KernelWaitQueue<AllocationRequest>(this, 'sceKernelAllocateVpl');
    readonly capacity: number;
    private allocated = 0;
    private cursor: number;
    private readonly first: number;
    private readonly last: number;
    private readonly blocks = new Map<number, number>();

    constructor(private memory: Memory, readonly name: string, readonly attributes: number,
                readonly partition: MemoryPartition, size: number) {
        const start = partition.low;
        this.capacity = size - POOL_OVERHEAD;
        this.first = start + 24;
        this.last = start + size - BLOCK_HEADER_SIZE;
        this.cursor = this.first;
        // The PSP places the allocator header and circular free list directly in the pool.
        memory.writeInt32(start, start);
        memory.writeInt32(start + 4, start);
        memory.writeInt32(start + 8, start + 7);
        memory.writeInt32(start + 12, size - BLOCK_HEADER_SIZE);
        this.updateHeader(this.first, 0);
        this.writeBlock(this.first, this.last, this.capacity);
        this.writeBlock(this.last, this.first, 0);
    }

    get freeSize() { return this.capacity - this.allocated; }
    get strictFifo() { return !(this.attributes & (PRIORITY_ORDER | SKIP_BLOCKED_WAITERS)); }
    private get sentinel() { return this.partition.low + 8; }

    private updateHeader(cursor: number, change: number) {
        this.allocated += change;
        this.cursor = cursor;
        this.memory.writeInt32(this.partition.low + 16, this.allocated / BLOCK_HEADER_SIZE);
        this.memory.writeInt32(this.partition.low + 20, cursor);
    }

    private writeBlock(address: number, next: number, size: number) {
        this.memory.writeInt32(address, next);
        this.memory.writeInt32(address + 4, size / BLOCK_HEADER_SIZE);
    }

    private readSize(address: number) { return this.memory.readUInt32(address + 4) * BLOCK_HEADER_SIZE; }

    private validBlock(address: number) {
        return address >= this.first && address <= this.last && (address & (BLOCK_HEADER_SIZE - 1)) === 0;
    }

    allocate(size: number, output: Stream | null) {
        if (!output) return false;
        const address = this.tryAllocate(size);
        if (address === undefined) return false;
        output.writeUInt32(address);
        return true;
    }

    tryAllocate(size: number) {
        if (size <= 0) return undefined;
        const needed = Math.ceil(size / BLOCK_HEADER_SIZE) * BLOCK_HEADER_SIZE + BLOCK_HEADER_SIZE;
        if (needed > this.freeSize) return undefined;
        let previous = this.cursor;
        for (let scanned = 0; scanned <= this.capacity / BLOCK_HEADER_SIZE; scanned++) {
            const block = this.memory.readUInt32(previous);
            if (!this.validBlock(block)) return undefined;
            const available = this.readSize(block);
            if (block + available > this.last) return undefined;
            if (available >= needed) {
                const remainder = available - needed;
                const split = remainder >= 2 * BLOCK_HEADER_SIZE;
                const address = split ? block + remainder : block;
                const allocated = split ? needed : available;
                if (split) {
                    this.memory.writeInt32(block + 4, remainder / BLOCK_HEADER_SIZE);
                } else {
                    const next = this.memory.readUInt32(block);
                    if (!this.validBlock(next)) return undefined;
                    this.memory.writeInt32(previous, next);
                }
                this.writeBlock(address, this.sentinel, allocated);
                this.blocks.set(address, allocated);
                this.updateHeader(previous, allocated);
                return address + BLOCK_HEADER_SIZE;
            }
            if (block === this.cursor) break;
            previous = block;
        }
        return undefined;
    }

    allocationSize(address: number) {
        const size = this.blocks.get(address - BLOCK_HEADER_SIZE);
        return size === undefined ? 0 : size - BLOCK_HEADER_SIZE;
    }

    free(address: number) {
        const block = address - BLOCK_HEADER_SIZE;
        const size = this.blocks.get(block);
        if (!size || this.memory.readUInt32(block) !== this.sentinel || this.readSize(block) !== size) return false;

        let previous = this.last;
        let next = this.memory.readUInt32(previous);
        while (this.validBlock(next) && next < block) {
            if (next <= previous && previous !== this.last) return false;
            previous = next;
            next = this.memory.readUInt32(previous);
        }
        if (!this.validBlock(next) || next === block || block + size > next) return false;
        const joinNext = next !== this.last && block + size === next;
        const endLink = joinNext ? this.memory.readUInt32(next) : next;
        const combined = joinNext ? size + this.readSize(next) : size;
        if (!this.validBlock(endLink) || block + combined > this.last) return false;
        this.writeBlock(block, endLink, combined);
        const previousSize = this.readSize(previous);
        if (previous + previousSize === block) this.writeBlock(previous, endLink, previousSize + combined);
        else this.memory.writeInt32(previous, block);
        this.blocks.delete(block);
        this.updateHeader(previous, -size);
        return true;
    }

    handoff(currentPriority: number) {
        this.waiters.cleanup();
        const waiting = this.waiters.entries.slice();
        if (this.attributes & PRIORITY_ORDER) waiting.sort((left, right) => left.thread.priority - right.thread.priority);
        let preempt = false;
        for (const waiter of waiting) {
            if (!this.allocate(waiter.value.size, waiter.value.output)) {
                if (this.strictFifo) break;
                continue;
            }
            waiter.finish(0);
            preempt ||= waiter.thread.priority < currentPriority;
        }
        return preempt;
    }
}

export class ThreadManForUser {
    private static readonly allocationTimeout = registerStateCallback('vpl.allocationTimeout', (pool: VariablePool) => {
        if (pool.strictFifo) pool.handoff(Infinity);
    });
    private static readonly resumeAllocation = registerStateCallback('vpl.resumeAllocation', (
        {pool, size, output}: {pool: VariablePool, size: number, output: Stream | null},
    ) => pool.allocate(size, output) ? 0 : undefined);
    constructor(private context: EmulatorContext) { }

    private readonly pools = new KernelObjectCollection<VariablePool>(this.context.kernelObjects, KernelObjectType.VariablePool);

    getPool(id: number) { return this.pools.get(id); }

    @nativeFunction(0x56C039B5, 150)
    @I32 sceKernelCreateVpl(@STRING name: string | null, @U32 partitionId: number, @U32 attributes: number, @U32 size: number, @THREAD thread: Thread) {
        if (name === null) return Errors.ERROR_ERROR;
        if (partitionId < 1 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (!thread.isKernelMode && partitionId !== 2 && partitionId !== 5 && partitionId !== 6) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        if (attributes & ~(PRIORITY_ORDER | SKIP_BLOCKED_WAITERS | HIGH_MEMORY | 0xff)) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        if (!size) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        const poolSize = size <= 48 ? 4096 : Math.ceil(size / BLOCK_HEADER_SIZE) * BLOCK_HEADER_SIZE;
        const capacity = Math.ceil(poolSize / 256) * 256;
        const arena = this.context.memoryManager.memoryPartitionsUid[partitionId];
        const tag = `VPL/${name}`;
        try {
            const partition = attributes & HIGH_MEMORY ? arena.allocateHigh(capacity, tag, 256) : arena.allocateLow(capacity, tag, 256);
            return this.pools.allocate(new VariablePool(this.context.memory, name.slice(0, 31), attributes, partition, poolSize));
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
    }

    @nativeFunction(0x89B3D48C, 150)
    @I32 sceKernelDeleteVpl(@THREAD thread: Thread, @I32 id: number) {
        return thread.rescheduleAfterWake(this.deletePool(id, thread.priority));
    }

    deletePool(id: number, priority: number) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        this.pools.remove(id);
        const preempt = pool.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, priority);
        pool.partition.deallocate();
        return preempt;
    }

    private allocate(thread: Thread, id: number, size: number, output: Stream | null, timeout: Stream | null, callbacks?: AcceptCallbacks) {
        if (callbacks !== undefined) {
            if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
            if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        if (!size || size > pool.capacity) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        if (output && output.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        pool.waiters.cleanup();
        const queued = pool.waiters.entries.length > 0;
        if (!(callbacks !== undefined && pool.strictFifo && queued) && pool.allocate(size, output)) {
            if (callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(thread, 0);
            return 0;
        }
        if (callbacks === undefined) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (timeout && timeout.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (timeout?.slice().readUInt32() === 0) return Errors.ERROR_KERNEL_WAIT_TIMEOUT;
        return pool.waiters.wait(thread, {size, output}, timeout, callbacks, {
            timeout: ThreadManForUser.allocationTimeout(pool),
            resume: ThreadManForUser.resumeAllocation({pool, size, output}),
        });
    }

    @nativeFunction(0xBED27435, 150)
    @I32 sceKernelAllocateVpl(@THREAD thread: Thread, @I32 id: number, @U32 size: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.allocate(thread, id, size, output, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0xEC0A693F, 150)
    @I32 sceKernelAllocateVplCB(@THREAD thread: Thread, @I32 id: number, @U32 size: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.allocate(thread, id, size, output, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0xAF36D708, 150)
    @I32 sceKernelTryAllocateVpl(@THREAD thread: Thread, @I32 id: number, @U32 size: number, @PTR output: Stream | null) {
        return this.allocate(thread, id, size, output, null);
    }

    @nativeFunction(0xB736E9FF, 150)
    @I32 sceKernelFreeVpl(@THREAD thread: Thread, @I32 id: number, @U32 address: number) {
        if (address && !this.context.memory.isValidAddress(address)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        if (!pool.free(address)) return Errors.ERROR_KERNEL_ILLEGAL_MEMBLOCK;
        return thread.rescheduleAfterWake(pool.handoff(thread.priority));
    }

    @nativeFunction(0x1D371B8A, 150)
    @I32 sceKernelCancelVpl(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        pool.waiters.cleanup();
        if (output && output.available >= 4) output.writeInt32(pool.waiters.entries.length);
        return thread.rescheduleAfterWake(pool.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, thread.priority));
    }

    @nativeFunction(0x39810265, 150)
    @I32 sceKernelReferVplStatus(@I32 id: number, @PTR output: Stream | null) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        if (!output || output.available < VariablePoolInfo.struct.length || !output.slice().readUInt32()) return 0;
        pool.waiters.cleanup();
        const info = new VariablePoolInfo();
        info.size = VariablePoolInfo.struct.length;
        info.name = pool.name;
        info.attributes = pool.attributes;
        info.capacity = pool.capacity;
        info.freeSize = pool.freeSize;
        info.waitingCount = pool.waiters.entries.length;
        VariablePoolInfo.struct.write(output, info);
        return 0;
    }
}

registerStateTypes('hle.thread', {VariablePool});
