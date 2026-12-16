import {registerStatePrototype} from "../../global/state_callback";
import type {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../global/struct";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {MemoryManager, MemoryPartition, OutOfMemoryError} from "./memory";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";
import {KernelObjectCollection, KernelObjectType} from "./kernelobjects";

const PRIORITY_ORDER = 0x100;
const HIGH_MEMORY = 0x4000;
const UINT32_LIMIT = 0x100000000;

class TlsPoolInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructInt32 index = 0;
    @StructUInt32 blockSize = 0;
    @StructUInt32 blockCount = 0;
    @StructUInt32 freeCount = 0;
    @StructInt32 waitingCount = 0;
}

class TlsPool {
    readonly waiters = new KernelWaitQueue<Stream | null>(this, '_sceKernelAllocateTlspl');
    readonly owners = new Map<Thread, number>();
    private readonly used = new Set<number>();
    private next = 0;

    constructor(private memory: Memory, readonly partition: MemoryPartition, readonly name: string,
                readonly attributes: number, readonly index: number, readonly blockSize: number,
                readonly blockCount: number, private stride: number) { }

    get freeCount() { return this.blockCount - this.owners.size; }
    private address(index: number) { return this.partition.low + index * this.stride; }

    allocate(thread: Thread) {
        const existing = this.owners.get(thread);
        if (existing !== undefined) return this.address(existing);
        if (!this.freeCount) return 0;
        while (this.used.has(this.next)) this.next = (this.next + 1) % this.blockCount;
        const index = this.next;
        this.next = (index + 1) % this.blockCount;
        this.used.add(index);
        this.owners.set(thread, index);
        const address = this.address(index);
        this.memory.memset(address, 0, this.blockSize);
        return address;
    }

    free(thread: Thread) {
        const index = this.owners.get(thread);
        if (index === undefined) return false;
        this.owners.delete(thread);
        const address = this.address(index);
        this.memory.memset(address, 0, this.blockSize);

        this.waiters.cleanup();
        const waiting = this.waiters.entries;
        let next = waiting[0];
        if (this.attributes & PRIORITY_ORDER) {
            for (const waiter of waiting) {
                if (waiter.thread.priority < next.thread.priority) next = waiter;
            }
        }
        if (!next) {
            this.used.delete(index);
            return false;
        }
        this.owners.set(next.thread, index);
        next.value?.writeUInt32(address);
        next.finish(next.value ? 0 : address);
        return next.thread.priority < thread.priority;
    }

    destroy(resume: boolean) {
        this.waiters.cleanup();
        for (const waiter of this.waiters.entries.slice()) waiter.finish(waiter.value ? Errors.ERROR_KERNEL_WAIT_DELETE : 0, resume);
        this.partition.deallocate();
    }
}

export class TlsPoolManager {
    private readonly pools = new KernelObjectCollection<TlsPool>(this.memoryManager.kernelObjects, KernelObjectType.TlsPool);
    private readonly slots = new Array<TlsPool | null>(16).fill(null);

    constructor(private memory: Memory, private memoryManager: MemoryManager) { }

    create(name: string | null, partition: number, attributes: number, size: number, count: number, options: Stream | null, thread: Thread) {
        if (name === null) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (attributes & ~(PRIORITY_ORDER | HIGH_MEMORY | 0xff)) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        if (partition < 1 || partition > 6) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (!thread.isKernelMode && partition !== 2 && partition !== 5 && partition !== 6) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        if (!size || !count || size > Math.floor(UINT32_LIMIT / count) - 4 ||
            Math.ceil(size / 4) * 4 * count >= UINT32_LIMIT) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        const index = this.slots.indexOf(null);
        if (index < 0) return Errors.ERROR_KERNEL_TOO_MANY_TLSPL;

        let alignment = 4;
        if (options && options.available >= 8 && options.slice().readUInt32() >= 8) {
            const requested = options.sliceWithLength(4, 4).readUInt32();
            if (requested & (requested - 1)) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
            alignment = Math.max(4, requested);
        }
        const stride = Math.ceil(size / alignment) * alignment;
        const total = stride * count;
        if (total >= UINT32_LIMIT) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        const capacity = Math.ceil(total / 256) * 256;
        const poolAlignment = Math.max(256, alignment);
        const arena = this.memoryManager.memoryPartitionsUid[partition];
        const tag = `TLS/${name}`;
        try {
            const block = attributes & HIGH_MEMORY ? arena.allocateHigh(capacity, tag, poolAlignment) :
                arena.allocateLow(capacity, tag, poolAlignment);
            const pool = new TlsPool(this.memory, block, name.slice(0, 31), attributes, index, size, count, stride);
            this.slots[index] = pool;
            return this.pools.allocate(pool, index);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
    }

    delete(thread: Thread, id: number) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_UNKNOWN_TLSPL_ID;
        for (const owner of pool.owners.keys()) {
            if (owner !== thread) return Errors.ERROR_KERNEL_TLSPL_IN_USE;
        }
        const preempt = pool.waiters.entries.some(waiter => waiter.thread.priority < thread.priority);
        pool.destroy(true);
        this.pools.remove(id);
        this.slots[pool.index] = null;
        return thread.rescheduleAfterWake(preempt);
    }

    address(thread: Thread, id: number) {
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return 0;
        const pool = this.pools.get(id) ?? (id >= 0 ? this.slots[(id >>> 3) & 15] : null);
        if (!pool) return 0;
        return pool.allocate(thread) || pool.waiters.wait(thread, null, null, AcceptCallbacks.NO);
    }

    private userWord(address: number) {
        return address < 0x80000000 && this.memory.isValidAddress(address) && this.memory.isValidAddress(address + 3);
    }

    allocate(thread: Thread, id: number, output: number, timeout: number) {
        if (!this.userWord(output) || (timeout && !this.userWord(timeout))) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_UNKNOWN_TLSPL_ID;
        const address = pool.allocate(thread);
        if (address) {
            this.memory.writeInt32(output, address);
            return 0;
        }
        if (timeout && this.memory.readUInt32(timeout) <= 1) return Errors.ERROR_KERNEL_WAIT_TIMEOUT;
        return pool.waiters.wait(thread, this.memory.getPointerStream(output, 4), this.memory.getPointerStream(timeout, 4), AcceptCallbacks.NO);
    }

    free(thread: Thread, id: number) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_UNKNOWN_TLSPL_ID;
        return thread.rescheduleAfterWake(pool.free(thread));
    }

    refer(id: number, output: Stream | null) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_UNKNOWN_TLSPL_ID;
        if (!output || output.available < TlsPoolInfo.struct.length || !output.slice().readUInt32()) return 0;
        pool.waiters.cleanup();
        const info = new TlsPoolInfo();
        info.size = TlsPoolInfo.struct.length;
        info.name = pool.name;
        info.attributes = pool.attributes;
        info.index = pool.index;
        info.blockSize = pool.blockSize;
        info.blockCount = pool.blockCount;
        info.freeCount = pool.freeCount;
        info.waitingCount = pool.waiters.entries.length;
        TlsPoolInfo.struct.write(output, info);
        return 0;
    }

    releaseOwnedBy(thread: Thread) {
        for (const pool of this.pools.list()) pool.free(thread);
    }

    stop() {
        for (const [id, pool] of this.pools.entries()) {
            pool.destroy(false);
            this.pools.remove(id);
        }
        this.slots.fill(null);
    }
}

registerStatePrototype('TlsPool', TlsPool.prototype);
