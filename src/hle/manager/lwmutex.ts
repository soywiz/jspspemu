import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

const workAreaSize = 32;
const recursive = 0x200;
const priorityOrder = 0x100;

class LwMutex {
    private static readonly writeCount = registerStateCallback('lwMutex.writeCount', (
        {memory, address}: {memory: Memory, address: number}, count: number,
    ) => memory.writeInt32(address + 12, count));
    readonly waiters: KernelWaitQueue<number>;

    constructor(memory: Memory, readonly address: number, readonly name: string,
                readonly attributes: number, readonly initialCount: number) {
        this.waiters = new KernelWaitQueue<number>(this, 'sceKernelLockLwMutex',
            LwMutex.writeCount({memory, address}));
    }
}

export class LwMutexManager {
    private static readonly resumeLock = registerStateCallback('lwMutex.resumeLock', (
        {manager, thread, area, count}: {manager: LwMutexManager, thread: Thread, area: Stream, count: number},
    ) => {
        const result = manager.acquire(thread, area, count);
        return result === Errors.ERROR_KERNEL_LWMUTEX_LOCKED ? undefined : result;
    });
    private readonly mutexes: KernelObjectCollection<LwMutex>;

    constructor(private memory: Memory, registry: KernelObjects) {
        this.mutexes = new KernelObjectCollection(registry, KernelObjectType.LwMutex);
    }

    private workArea(address: number) {
        if (!address || (address & 3) !== 0 || !this.memory.isValidAddress(address + workAreaSize - 1)) return null;
        return this.memory.getPointerStream(address, workAreaSize);
    }

    create(thread: Thread, address: number, name: string | null, attributes: number, count: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if (attributes >= 0x400) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        if (count < 0 || (count > 1 && !(attributes & recursive))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;

        const uid = this.mutexes.allocate(new LwMutex(this.memory, address, name.slice(0, 31), attributes, count));
        area.writeInt32(count);
        area.writeInt32(count ? thread.id : 0);
        area.writeInt32(attributes);
        area.writeInt32(0);
        area.writeInt32(uid);
        area.writeBytes(new Uint8Array(12));
        return 0;
    }

    delete(address: number, currentPriority: number) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const uid = area.sliceWithLength(16, 4).readInt32();
        const mutex = this.mutexes.get(uid);
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;

        area.writeInt32(0);
        area.writeInt32(-1);
        area.sliceWithLength(12, 8).writeInt32(0).writeInt32(-1);
        this.mutexes.remove(uid);
        return mutex.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    private acquire(thread: Thread, area: Stream, count: number) {
        const attributes = area.sliceWithLength(8, 4).readUInt32();
        if (count <= 0 || (count > 1 && !(attributes & recursive))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const level = area.sliceWithLength(0, 4).readInt32();
        const owner = area.sliceWithLength(4, 4).readInt32();
        if (level + count > 0x7fffffff) return Errors.ERROR_KERNEL_LWMUTEX_LOCK_OVERFLOW;
        const uid = area.sliceWithLength(16, 4).readInt32();
        if (uid === -1 || (!level && owner !== 0 && !this.mutexes.has(uid))) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        if (level && owner !== thread.id) return Errors.ERROR_KERNEL_LWMUTEX_LOCKED;
        if (level && !(attributes & recursive)) return Errors.ERROR_KERNEL_LWMUTEX_RECURSIVE_NOT_ALLOWED;
        area.sliceWithLength(0, 8).writeInt32(level + count).writeInt32(thread.id);
        return 0;
    }

    tryLock(thread: Thread, address: number, count: number, modern: boolean) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const result = this.acquire(thread, area, count);
        return result && !modern ? Errors.ERROR_KERNEL_MUTEX_LOCKED : result;
    }

    lock(thread: Thread, address: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks) {
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const result = this.acquire(thread, area, count);
        if (result !== Errors.ERROR_KERNEL_LWMUTEX_LOCKED) return result;
        const mutex = this.mutexes.get(area.sliceWithLength(16, 4).readInt32());
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        if (timeout && timeout.available < 4) return Errors.ERROR_ACCESS_ERROR;
        return mutex.waiters.wait(thread, count, timeout, callbacks, {
            resume: LwMutexManager.resumeLock({manager: this, thread, area, count}),
        });
    }

    unlock(thread: Thread, address: number, count: number) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const uid = area.sliceWithLength(16, 4).readInt32();
        if (uid === -1) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        const attributes = area.sliceWithLength(8, 4).readUInt32();
        if (count <= 0 || (count > 1 && !(attributes & recursive))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const level = area.readInt32();
        const owner = area.readInt32();
        if (!level || owner !== thread.id) return Errors.ERROR_KERNEL_LWMUTEX_UNLOCKED;
        if (count > level) return Errors.ERROR_KERNEL_LWMUTEX_UNLOCK_UNDERFLOW;
        area.sliceWithLength(0, 4).writeInt32(level - count);
        if (level > count) return 0;

        const mutex = this.mutexes.get(uid);
        if (!mutex) {
            area.sliceWithLength(4, 4).writeInt32(0);
            return 0;
        }
        mutex.waiters.cleanup();
        const waiting = mutex.waiters.entries;
        let waiter = waiting[0];
        if (mutex.attributes & priorityOrder) {
            for (const candidate of waiting) {
                if (candidate.thread.priority < waiter.thread.priority) waiter = candidate;
            }
        }
        area.sliceWithLength(0, 8).writeInt32(waiter?.value ?? 0).writeInt32(waiter?.thread.id ?? 0);
        if (!waiter) return 0;
        waiter.finish(0);
        return waiter.thread.priority < thread.priority;
    }

    refer(uid: number, info: Stream | null) {
        const mutex = this.mutexes.get(uid);
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        const area = this.workArea(mutex.address);
        if (!info || info === Stream.INVALID || info.length < 64 || !area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        if (info.slice().readUInt32() === 0) return 0;

        info.writeInt32(64);
        info.sliceWithLength(4, 32).writeBytes(new Uint8Array(32));
        info.sliceWithLength(4, 32).writeStringz(mutex.name);
        const level = area.readInt32();
        const owner = area.readInt32();
        info.sliceWithLength(36, 28).writeInt32(mutex.attributes).writeInt32(uid).writeInt32(mutex.address)
            .writeInt32(mutex.initialCount).writeInt32(level).writeInt32(level ? owner : -1).writeInt32(mutex.waiters.entries.length);
        return 0;
    }

    referWorkArea(address: number, info: Stream | null) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        return this.refer(area.sliceWithLength(16, 4).readInt32(), info);
    }

    stop() {
        for (const mutex of this.mutexes.list()) {
            mutex.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
        }
    }
}

registerStatePrototype('LwMutex', LwMutex.prototype);
