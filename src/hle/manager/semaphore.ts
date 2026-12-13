import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz} from "../../global/struct";
import {AcceptCallbacks, PromiseFast, UidCollection, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

const PRIORITY_ORDER = 0x100;

class SemaphoreInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructInt32 attributes = 0;
    @StructInt32 initialCount = 0;
    @StructInt32 currentCount = 0;
    @StructInt32 maximumCount = 0;
    @StructInt32 waitingCount = 0;
}

interface Waiter {
    thread: Thread;
    count: number;
    finish: (result: number, resume?: boolean) => void;
}

class Semaphore {
    currentCount: number;
    readonly waiting: Waiter[] = [];

    constructor(readonly name: string, readonly attributes: number,
                readonly initialCount: number, readonly maximumCount: number) {
        this.currentCount = initialCount;
    }

    cleanupWaiters() {
        for (const waiter of this.waiting.slice()) {
            if (waiter.thread.waitingObject !== this) waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
        }
    }

    acquire(count: number) {
        if (this.waiting.length || count > this.currentCount) return false;
        this.currentCount -= count;
        return true;
    }

    wait(thread: Thread, count: number, timeout: Stream | null, callbacks: AcceptCallbacks) {
        const micros = timeout?.slice().readUInt32();
        const deadline = micros === undefined ? undefined : performance.now() + micros / 1000;
        const promise = new PromiseFast<number>(resolve => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const waiter: Waiter = {
                thread, count,
                finish: (result, resume = true) => {
                    const index = this.waiting.indexOf(waiter);
                    if (index < 0) return;
                    this.waiting.splice(index, 1);
                    if (timer !== undefined) clearTimeout(timer);
                    if (!resume || thread.waitingObject !== this) return;
                    if (timeout && deadline !== undefined) {
                        const remaining = result === Errors.ERROR_KERNEL_WAIT_TIMEOUT ? 0 :
                            Math.min(micros!, Math.max(0, Math.ceil((deadline - performance.now()) * 1000)));
                        timeout.slice().writeUInt32(remaining);
                    }
                    resolve(result);
                },
            };
            this.waiting.push(waiter);
            if (micros !== undefined) {
                timer = setTimeout(() => {
                    waiter.finish(Errors.ERROR_KERNEL_WAIT_TIMEOUT);
                    this.cleanupWaiters();
                    if (!(this.attributes & PRIORITY_ORDER)) this.wakeAvailable(-Infinity, true);
                }, micros / 1000);
            }
        });
        return new WaitingThreadInfo('sceKernelWaitSema', this, promise, callbacks);
    }

    wakeAvailable(currentPriority: number, stopAtFirstBlocked = false) {
        if (this.attributes & PRIORITY_ORDER) this.waiting.sort((a, b) => a.thread.priority - b.thread.priority);
        let preempt = false;
        for (const waiter of this.waiting.slice()) {
            if (waiter.count > this.currentCount) {
                if (stopAtFirstBlocked) break;
                continue;
            }
            this.currentCount -= waiter.count;
            waiter.finish(0);
            if (waiter.thread.priority < currentPriority) preempt = true;
        }
        return preempt;
    }

    finishWaiters(result: number, currentPriority: number, resume = true) {
        this.cleanupWaiters();
        const preempt = this.waiting.some(waiter => waiter.thread.priority < currentPriority);
        for (const waiter of this.waiting.slice()) waiter.finish(result, resume);
        return preempt;
    }
}

export class SemaphoreManager {
    private readonly semaphores = new UidCollection<Semaphore>(1);

    create(name: string | null, attributes: number, initial: number, maximum: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if (attributes >= 0x200) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        return this.semaphores.allocate(new Semaphore(name.slice(0, 31), attributes, initial, maximum));
    }

    delete(id: number, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        this.semaphores.remove(id);
        return semaphore.finishWaiters(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    cancel(id: number, count: number, numWaiting: Stream | null, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        if (count > semaphore.maximumCount) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        semaphore.cleanupWaiters();
        if (numWaiting && numWaiting !== Stream.INVALID) numWaiting.writeInt32(semaphore.waiting.length);
        semaphore.currentCount = count < 0 ? semaphore.initialCount : count;
        return semaphore.finishWaiters(Errors.ERROR_KERNEL_WAIT_CANCELLED, currentPriority);
    }

    wait(thread: Thread, id: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks) {
        if (count <= 0) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        if (count > semaphore.maximumCount) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        if (timeout === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        semaphore.cleanupWaiters();
        if (semaphore.acquire(count)) return 0;
        return semaphore.wait(thread, count, timeout, callbacks);
    }

    poll(id: number, count: number) {
        if (count <= 0) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        semaphore.cleanupWaiters();
        return semaphore.acquire(count) ? 0 : Errors.ERROR_KERNEL_SEMA_ZERO;
    }

    signal(id: number, count: number, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        semaphore.cleanupWaiters();
        if (semaphore.currentCount + count - semaphore.waiting.length > semaphore.maximumCount) {
            return Errors.ERROR_KERNEL_SEMA_OVERFLOW;
        }
        semaphore.currentCount = (semaphore.currentCount + count) | 0;
        return semaphore.wakeAvailable(currentPriority);
    }

    refer(id: number, output: Stream | null) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        if (!output || output.length < SemaphoreInfo.struct.length) return -1;
        if (output.slice().readUInt32() === 0) return 0;
        semaphore.cleanupWaiters();
        const info = new SemaphoreInfo();
        info.size = SemaphoreInfo.struct.length;
        info.name = semaphore.name;
        info.attributes = semaphore.attributes;
        info.initialCount = semaphore.initialCount;
        info.currentCount = semaphore.currentCount;
        info.maximumCount = semaphore.maximumCount;
        info.waitingCount = semaphore.waiting.length;
        SemaphoreInfo.struct.write(output, info);
        return 0;
    }

    stop() {
        for (const semaphore of this.semaphores.list()) semaphore.finishWaiters(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
    }
}
