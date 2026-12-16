import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../global/struct";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

const PRIORITY_ORDER = 0x100;
const RECURSIVE = 0x200;

class MutexInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructInt32 initialCount = 0;
    @StructInt32 currentCount = 0;
    @StructInt32 owner = -1;
    @StructInt32 waitingCount = 0;
}

class Mutex {
    readonly waiters = new KernelWaitQueue<number>(this, 'sceKernelLockMutex');
    count: number;

    constructor(readonly name: string, readonly attributes: number, readonly initialCount: number, public owner: Thread | null) {
        this.count = initialCount;
    }

    validCount(count: number) { return count > 0 && (count === 1 || (this.attributes & RECURSIVE) !== 0); }

    checkLock(thread: Thread, count: number) {
        if (!this.validCount(count)) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        if (count + this.count > 0x7fffffff) return Errors.ERROR_KERNEL_MUTEX_LOCK_OVERFLOW;
        if (this.owner && this.owner !== thread) return Errors.ERROR_KERNEL_MUTEX_LOCKED;
        if (this.owner && !(this.attributes & RECURSIVE)) return Errors.ERROR_KERNEL_MUTEX_RECURSIVE_NOT_ALLOWED;
        return 0;
    }

    acquire(thread: Thread, count: number) {
        const result = this.checkLock(thread, count);
        if (result) return result;
        this.count += count;
        this.owner = thread;
        return 0;
    }

    release() {
        this.waiters.cleanup();
        const waiting = this.waiters.entries;
        let next = waiting[0];
        if (this.attributes & PRIORITY_ORDER) {
            for (const waiter of waiting) {
                if (waiter.thread.priority < next.thread.priority) next = waiter;
            }
        }
        this.owner = next?.thread ?? null;
        this.count = next?.value ?? 0;
        next?.finish(0);
        return this.owner;
    }
}

export class MutexManager {
    private static readonly lockAfterCallback = registerStateCallback('mutex.lockAfterCallback', (
        {manager, thread, id, count, timeout, callbacks}: {manager: MutexManager, thread: Thread, id: number, count: number,
            timeout: Stream | null, callbacks: AcceptCallbacks},
    ) => manager.lock(thread, id, count, timeout, callbacks));
    private static readonly resumeLock = registerStateCallback('mutex.resumeLock', (
        {mutex, thread, count}: {mutex: Mutex, thread: Thread, count: number},
    ) => {
        const result = mutex.acquire(thread, count);
        return result === Errors.ERROR_KERNEL_MUTEX_LOCKED ? undefined : result;
    });
    private readonly mutexes: KernelObjectCollection<Mutex>;

    constructor(registry: KernelObjects) {
        this.mutexes = new KernelObjectCollection(registry, KernelObjectType.Mutex);
    }

    create(thread: Thread, name: string | null, attributes: number, count: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if (attributes & ~0xbff) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        if (count < 0 || (count > 1 && !(attributes & RECURSIVE))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        return this.mutexes.allocate(new Mutex(name.slice(0, 31), attributes, count, count ? thread : null));
    }

    delete(id: number, currentPriority: number) {
        const mutex = this.mutexes.get(id);
        if (!mutex) return Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
        this.mutexes.remove(id);
        return mutex.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    lock(thread: Thread, id: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks,
         pendingCallbacks = false) {
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const mutex = this.mutexes.get(id);
        if (!mutex) return Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
        if (pendingCallbacks && mutex.checkLock(thread, count) === 0) {
            thread.manager.runPendingBeforeWait(thread, MutexManager.lockAfterCallback({manager: this, thread, id, count, timeout, callbacks}));
        }
        const result = mutex.acquire(thread, count);
        if (result !== Errors.ERROR_KERNEL_MUTEX_LOCKED) return result;
        if (timeout && timeout.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        return mutex.waiters.wait(thread, count, timeout, callbacks, {
            resume: MutexManager.resumeLock({mutex, thread, count}),
        });
    }

    tryLock(thread: Thread, id: number, count: number) {
        const mutex = this.mutexes.get(id);
        return mutex ? mutex.acquire(thread, count) : Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
    }

    unlock(thread: Thread, id: number, count: number) {
        const mutex = this.mutexes.get(id);
        if (!mutex) return Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
        if (!mutex.validCount(count)) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        if (!mutex.count || mutex.owner !== thread) return Errors.ERROR_KERNEL_MUTEX_UNLOCKED;
        if (count > mutex.count) return Errors.ERROR_KERNEL_MUTEX_UNLOCK_UNDERFLOW;
        mutex.count -= count;
        if (mutex.count) return 0;
        const next = mutex.release();
        return next !== null && next.priority < thread.priority;
    }

    cancel(thread: Thread, id: number, count: number, output: Stream | null) {
        const mutex = this.mutexes.get(id);
        if (!mutex) return Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
        if (count > 0 && !mutex.validCount(count)) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        mutex.waiters.cleanup();
        if (output && output.available >= 4) output.writeInt32(mutex.waiters.entries.length);
        mutex.count = Math.max(0, count);
        mutex.owner = count > 0 ? thread : null;
        return mutex.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, thread.priority);
    }

    refer(id: number, output: Stream | null) {
        const mutex = this.mutexes.get(id);
        if (!mutex) return Errors.ERROR_KERNEL_MUTEX_NOT_FOUND;
        if (!output || output.available < MutexInfo.struct.length) return -1;
        if (output.slice().readUInt32() === 0) return 0;
        mutex.waiters.cleanup();
        const info = new MutexInfo();
        info.size = MutexInfo.struct.length;
        info.name = mutex.name;
        info.attributes = mutex.attributes;
        info.initialCount = mutex.initialCount;
        info.currentCount = mutex.count;
        info.owner = mutex.owner?.id ?? -1;
        info.waitingCount = mutex.waiters.entries.length;
        MutexInfo.struct.write(output, info);
        return 0;
    }

    releaseOwnedBy(thread: Thread) {
        for (const mutex of this.mutexes.list()) {
            if (mutex.owner === thread) mutex.release();
        }
    }

    stop() {
        for (const mutex of this.mutexes.list()) mutex.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
    }
}

registerStatePrototype('Mutex', Mutex.prototype);
