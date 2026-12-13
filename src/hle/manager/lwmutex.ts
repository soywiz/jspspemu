import {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, PromiseFast, UidCollection, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

const workAreaSize = 32;
const recursive = 0x200;
const priorityOrder = 0x100;

interface LockWait {
    thread: Thread;
    count: number;
    finish: (result: number) => void;
}

interface LwMutex {
    address: number;
    name: string;
    attributes: number;
    initialCount: number;
    waiting: LockWait[];
}

export class LwMutexManager {
    private readonly mutexes = new UidCollection<LwMutex>();

    constructor(private memory: Memory) {}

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

        const uid = this.mutexes.allocate({address, name: name.slice(0, 31), attributes, initialCount: count, waiting: []});
        area.writeInt32(count);
        area.writeInt32(count ? thread.id : 0);
        area.writeInt32(attributes);
        area.writeInt32(0);
        area.writeInt32(uid);
        area.writeBytes(new Uint8Array(12));
        return 0;
    }

    delete(address: number) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const uid = area.sliceWithLength(16, 4).readInt32();
        const mutex = this.mutexes.get(uid);
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;

        area.writeInt32(0);
        area.writeInt32(-1);
        area.sliceWithLength(12, 8).writeInt32(0).writeInt32(-1);
        this.mutexes.remove(uid);
        const waiting = mutex.waiting.slice();
        for (const waiter of waiting) waiter.finish(Errors.ERROR_KERNEL_WAIT_DELETE);
        return waiting.length ? PromiseFast.resolve(0) : 0;
    }

    private acquire(thread: Thread, area: Stream, mutex: LwMutex, count: number) {
        if (count <= 0 || (count > 1 && !(mutex.attributes & recursive))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const level = area.sliceWithLength(0, 4).readInt32();
        const owner = area.sliceWithLength(4, 4).readInt32();
        if (level + count > 0x7fffffff) return Errors.ERROR_KERNEL_LWMUTEX_LOCK_OVERFLOW;
        if (level && owner !== thread.id) return Errors.ERROR_KERNEL_LWMUTEX_LOCKED;
        if (level && !(mutex.attributes & recursive)) return Errors.ERROR_KERNEL_LWMUTEX_RECURSIVE_NOT_ALLOWED;
        area.sliceWithLength(0, 8).writeInt32(level + count).writeInt32(thread.id);
        return 0;
    }

    tryLock(thread: Thread, address: number, count: number, modern: boolean) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const mutex = this.mutexes.get(area.sliceWithLength(16, 4).readInt32());
        const result = mutex ? this.acquire(thread, area, mutex, count) : Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        return result && !modern ? Errors.ERROR_KERNEL_MUTEX_LOCKED : result;
    }

    lock(thread: Thread, address: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const mutex = this.mutexes.get(area.sliceWithLength(16, 4).readInt32());
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        const result = this.acquire(thread, area, mutex, count);
        if (result !== Errors.ERROR_KERNEL_LWMUTEX_LOCKED) return result;
        if (!thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        if (timeout === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const usec = timeout?.slice().readUInt32();
        if (usec === 0) return Errors.ERROR_KERNEL_WAIT_TIMEOUT;

        const deadline = usec === undefined ? undefined : performance.now() + usec / 1000;
        const promise = new PromiseFast<number>(resolve => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const waiter: LockWait = {
                thread, count,
                finish: code => {
                    const index = mutex.waiting.indexOf(waiter);
                    if (index < 0) return;
                    mutex.waiting.splice(index, 1);
                    if (timer !== undefined) clearTimeout(timer);
                    area.sliceWithLength(12, 4).writeInt32(mutex.waiting.length);
                    if (timeout && deadline !== undefined) {
                        timeout.slice().writeUInt32(Math.max(0, Math.ceil((deadline - performance.now()) * 1000)));
                    }
                    if (thread.manager.threads.has(thread)) resolve(code);
                },
            };
            mutex.waiting.push(waiter);
            area.sliceWithLength(12, 4).writeInt32(mutex.waiting.length);
            if (usec !== undefined) timer = setTimeout(() => waiter.finish(Errors.ERROR_KERNEL_WAIT_TIMEOUT), usec / 1000);
        });
        return new WaitingThreadInfo('sceKernelLockLwMutex', mutex, promise, callbacks);
    }

    unlock(thread: Thread, address: number, count: number) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        const mutex = this.mutexes.get(area.sliceWithLength(16, 4).readInt32());
        if (!mutex) return Errors.ERROR_KERNEL_LWMUTEX_NOT_FOUND;
        if (count <= 0 || (count > 1 && !(mutex.attributes & recursive))) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const level = area.readInt32();
        const owner = area.readInt32();
        if (!level || owner !== thread.id) return Errors.ERROR_KERNEL_LWMUTEX_UNLOCKED;
        if (count > level) return Errors.ERROR_KERNEL_LWMUTEX_UNLOCK_UNDERFLOW;
        area.sliceWithLength(0, 4).writeInt32(level - count);
        if (level > count) return 0;

        for (const waiter of mutex.waiting.slice()) {
            if (!thread.manager.threads.has(waiter.thread)) waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED);
        }
        if (mutex.attributes & priorityOrder) mutex.waiting.sort((a, b) => a.thread.priority - b.thread.priority);
        const waiter = mutex.waiting[0];
        area.sliceWithLength(0, 8).writeInt32(waiter?.count ?? 0).writeInt32(waiter?.thread.id ?? 0);
        if (!waiter) return 0;
        waiter.finish(0);
        return PromiseFast.resolve(0);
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
            .writeInt32(mutex.initialCount).writeInt32(level).writeInt32(level ? owner : -1).writeInt32(mutex.waiting.length);
        return 0;
    }

    referWorkArea(address: number, info: Stream | null) {
        const area = this.workArea(address);
        if (!area || area === Stream.INVALID) return Errors.ERROR_ACCESS_ERROR;
        return this.refer(area.sliceWithLength(16, 4).readInt32(), info);
    }

    stop() {
        for (const mutex of this.mutexes.list()) {
            for (const waiter of mutex.waiting.slice()) waiter.finish(Errors.ERROR_KERNEL_WAIT_DELETE);
        }
    }
}
