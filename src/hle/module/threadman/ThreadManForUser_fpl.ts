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
const HIGH_MEMORY = 0x4000;
const UINT32_LIMIT = 0x100000000;

class FixedPoolInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructUInt32 blockSize = 0;
    @StructUInt32 blockCount = 0;
    @StructUInt32 freeCount = 0;
    @StructInt32 waitingCount = 0;
}

class FixedPool {
    readonly waiters = new KernelWaitQueue<Stream>(this, 'sceKernelAllocateFpl');
    private readonly used: Uint8Array;
    private next = 0;
    freeCount: number;

    constructor(readonly name: string, readonly attributes: number, readonly partition: MemoryPartition,
                readonly blockSize: number, readonly blockCount: number, private stride: number) {
        this.used = new Uint8Array(blockCount);
        this.freeCount = blockCount;
    }

    allocate(output: Stream) {
        if (!this.freeCount) return false;
        while (this.used[this.next]) this.next = (this.next + 1) % this.blockCount;
        const index = this.next;
        this.used[index] = 1;
        this.freeCount--;
        this.next = (index + 1) % this.blockCount;
        output.writeUInt32(this.partition.low + index * this.stride);
        return true;
    }

    free(address: number) {
        const index = Math.floor((address - this.partition.low) / this.stride);
        if (!this.used[index]) return false;
        this.used[index] = 0;
        this.freeCount++;
        return true;
    }

    handoff(thread: Thread) {
        this.waiters.cleanup();
        const waiting = this.waiters.entries;
        let next = waiting[0];
        if (this.attributes & PRIORITY_ORDER) {
            for (const waiter of waiting) {
                if (waiter.thread.priority < next.thread.priority) next = waiter;
            }
        }
        if (!next || !this.allocate(next.value)) return 0;
        next.finish(0);
        return thread.rescheduleAfterWake(next.thread.priority < thread.priority);
    }
}

export class ThreadManForUser {
    private static readonly resumeAllocation = registerStateCallback('fpl.resumeAllocation', (
        {pool, output}: {pool: FixedPool, output: Stream},
    ) => pool.allocate(output) ? 0 : undefined);
    constructor(private context: EmulatorContext) { }

    private readonly pools = new KernelObjectCollection<FixedPool>(this.context.kernelObjects, KernelObjectType.FixedPool);

    @nativeFunction(0xC07BB470, 150)
    @I32 sceKernelCreateFpl(@STRING name: string | null, @U32 partitionId: number, @U32 attributes: number,
                           @U32 size: number, @U32 blocks: number, @PTR options: Stream | null, @THREAD thread: Thread) {
        if (name === null) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (partitionId < 1 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (!thread.isKernelMode && partitionId !== 2 && partitionId !== 5 && partitionId !== 6) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        if (attributes & ~(PRIORITY_ORDER | HIGH_MEMORY | 0xff)) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        if (!size || !blocks || size > Math.floor(UINT32_LIMIT / blocks) - 4 ||
            Math.ceil(size / 4) * 4 * blocks >= UINT32_LIMIT) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;

        let alignment = 4;
        if (options && options.available >= 8 && options.slice().readUInt32() >= 4) {
            const requested = options.sliceWithLength(4, 4).readUInt32();
            if (requested & (requested - 1)) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
            alignment = Math.max(4, requested);
        }
        const stride = Math.ceil(size / alignment) * alignment;
        const total = stride * blocks;
        if (total >= UINT32_LIMIT) return Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        const capacity = Math.ceil(total / 256) * 256;
        const arena = this.context.memoryManager.memoryPartitionsUid[partitionId];
        const tag = `FPL/${name}`;
        try {
            const poolAlignment = Math.max(alignment, 256);
            const partition = attributes & HIGH_MEMORY ? arena.allocateHigh(capacity, tag, poolAlignment) :
                arena.allocateLow(capacity, tag, poolAlignment);
            return this.pools.allocate(new FixedPool(name.slice(0, 31), attributes, partition, size, blocks, stride));
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
    }

    @nativeFunction(0xED1410E0, 150)
    @I32 sceKernelDeleteFpl(@THREAD thread: Thread, @I32 id: number) {
        thread.manager.clock.advance(600);
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_FPOOL;
        this.pools.remove(id);
        const preempt = pool.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, thread.priority);
        pool.partition.deallocate();
        return thread.rescheduleAfterWake(preempt);
    }

    private allocate(thread: Thread, id: number, output: Stream | null, timeout: Stream | null, callbacks?: AcceptCallbacks) {
        if (callbacks !== undefined) {
            if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
            if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_FPOOL;
        if (!output || output.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (pool.allocate(output)) return 0;
        if (callbacks === undefined) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (timeout && timeout.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        return pool.waiters.wait(thread, output, timeout, callbacks, {
            resume: ThreadManForUser.resumeAllocation({pool, output}),
        });
    }

    @nativeFunction(0xD979E9BF, 150)
    @I32 sceKernelAllocateFpl(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.allocate(thread, id, output, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0xE7282CB6, 150)
    @I32 sceKernelAllocateFplCB(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.allocate(thread, id, output, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0x623AE665, 150)
    @I32 sceKernelTryAllocateFpl(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null) {
        return this.allocate(thread, id, output, null);
    }

    @nativeFunction(0xF6414A71, 150)
    @I32 sceKernelFreeFpl(@THREAD thread: Thread, @I32 id: number, @U32 address: number) {
        if (address > this.context.memoryManager.userPartition.high) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_FPOOL;
        if (!pool.free(address)) return Errors.ERROR_KERNEL_ILLEGAL_MEMBLOCK;
        return pool.handoff(thread);
    }

    @nativeFunction(0xA8AA591F, 150)
    @I32 sceKernelCancelFpl(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null) {
        thread.manager.clock.advance(600);
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_FPOOL;
        pool.waiters.cleanup();
        if (output && output.available >= 4) output.writeInt32(pool.waiters.entries.length);
        return thread.rescheduleAfterWake(pool.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, thread.priority));
    }

    @nativeFunction(0xD8199E4C, 150)
    @I32 sceKernelReferFplStatus(@I32 id: number, @PTR output: Stream | null) {
        const pool = this.pools.get(id);
        if (!pool) return Errors.ERROR_KERNEL_NOT_FOUND_FPOOL;
        if (!output || output.available < FixedPoolInfo.struct.length || !output.slice().readUInt32()) return 0;
        pool.waiters.cleanup();
        const info = new FixedPoolInfo();
        info.size = FixedPoolInfo.struct.length;
        info.name = pool.name;
        info.attributes = pool.attributes;
        info.blockSize = pool.blockSize;
        info.blockCount = pool.blockCount;
        info.freeCount = pool.freeCount;
        info.waitingCount = pool.waiters.entries.length;
        FixedPoolInfo.struct.write(output, info);
        return 0;
    }
}

registerStateTypes('hle.thread', {FixedPool});
