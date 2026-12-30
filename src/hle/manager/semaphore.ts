import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz} from "../../global/struct";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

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

class Semaphore {
    private static readonly onTimeout = registerStateCallback('semaphore.timeout', (semaphore: Semaphore) => {
        semaphore.waiters.cleanup();
        if (!(semaphore.attributes & PRIORITY_ORDER)) semaphore.wakeAvailable(-Infinity, true);
    });
    private static readonly onResume = registerStateCallback('semaphore.resume', ({semaphore, count}: {semaphore: Semaphore, count: number}) => {
        if (count > semaphore.currentCount) return undefined;
        semaphore.currentCount -= count;
        return 0;
    });
    currentCount: number;
    readonly waiters = new KernelWaitQueue<number>(this, 'sceKernelWaitSema');
    get waitingCount() { return this.waiters.entries.length; }

    constructor(readonly name: string, readonly attributes: number,
                readonly initialCount: number, readonly maximumCount: number) {
        this.currentCount = initialCount;
    }

    canAcquire(count: number) { return !this.waitingCount && count <= this.currentCount; }

    acquire(count: number) {
        if (!this.canAcquire(count)) return false;
        this.currentCount -= count;
        return true;
    }

    wait(thread: Thread, count: number, timeout: Stream | null, callbacks: AcceptCallbacks, finish?: (result: number) => number | void) {
        return this.waiters.wait(thread, count, timeout, callbacks, {
            timeout: Semaphore.onTimeout(this),
            resume: Semaphore.onResume({semaphore: this, count}),
            finish,
        });
    }

    wakeAvailable(currentPriority: number, stopAtFirstBlocked = false) {
        const waiting = this.waiters.entries.slice();
        if (this.attributes & PRIORITY_ORDER) waiting.sort((a, b) => a.thread.priority - b.thread.priority);
        let preempt = false;
        for (const waiter of waiting) {
            if (waiter.value > this.currentCount) {
                if (stopAtFirstBlocked) break;
                continue;
            }
            this.currentCount -= waiter.value;
            waiter.finish(0);
            if (waiter.thread.priority < currentPriority) preempt = true;
        }
        return preempt;
    }

}

export class SemaphoreManager {
    private static readonly waitAfterCallback = registerStateCallback('semaphore.waitAfterCallback', (
        {manager, thread, id, count, timeout, callbacks, finish}: {manager: SemaphoreManager, thread: Thread, id: number, count: number,
            timeout: Stream | null, callbacks: AcceptCallbacks, finish?: (result: number) => number | void},
    ) => manager.wait(thread, id, count, timeout, callbacks, false, finish));
    private readonly semaphores: KernelObjectCollection<Semaphore>;

    constructor(registry: KernelObjects) {
        this.semaphores = new KernelObjectCollection(registry, KernelObjectType.Semaphore);
    }

    idOf(waitingObject: unknown) {
        for (const [id, semaphore] of this.semaphores.entries()) {
            if (semaphore === waitingObject) return id;
        }
        return 0;
    }

    create(name: string | null, attributes: number, initial: number, maximum: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if (attributes >= 0x200) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        return this.semaphores.allocate(new Semaphore(name.slice(0, 31), attributes, initial, maximum));
    }

    delete(id: number, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        this.semaphores.remove(id);
        return semaphore.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    cancel(id: number, count: number, numWaiting: Stream | null, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        if (count > semaphore.maximumCount) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        semaphore.waiters.cleanup();
        if (numWaiting && numWaiting !== Stream.INVALID) numWaiting.writeInt32(semaphore.waitingCount);
        semaphore.currentCount = count < 0 ? semaphore.initialCount : count;
        return semaphore.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, currentPriority);
    }

    wait(thread: Thread, id: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks,
         pendingCallbacks = false, finish?: (result: number) => number | void) {
        if (count <= 0) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        if (count > semaphore.maximumCount) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        if (timeout === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        semaphore.waiters.cleanup();
        if (pendingCallbacks && semaphore.canAcquire(count)) {
            thread.manager.runPendingBeforeWait(thread, SemaphoreManager.waitAfterCallback({manager: this, thread, id, count, timeout, callbacks, finish}));
        }
        if (semaphore.acquire(count)) return 0;
        return semaphore.wait(thread, count, timeout, callbacks, finish);
    }

    poll(id: number, count: number) {
        if (count <= 0) return Errors.ERROR_KERNEL_ILLEGAL_COUNT;
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        semaphore.waiters.cleanup();
        return semaphore.acquire(count) ? 0 : Errors.ERROR_KERNEL_SEMA_ZERO;
    }

    releaseWaiter(id: number, thread: Thread) {
        const waiter = this.semaphores.get(id)?.waiters.entries.find(entry => entry.thread === thread);
        if (!waiter) return false;
        waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED);
        return true;
    }

    signal(id: number, count: number, currentPriority: number) {
        const semaphore = this.semaphores.get(id);
        if (!semaphore) return Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
        semaphore.waiters.cleanup();
        if (semaphore.currentCount + count - semaphore.waitingCount > semaphore.maximumCount) {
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
        semaphore.waiters.cleanup();
        const info = new SemaphoreInfo();
        info.size = SemaphoreInfo.struct.length;
        info.name = semaphore.name;
        info.attributes = semaphore.attributes;
        info.initialCount = semaphore.initialCount;
        info.currentCount = semaphore.currentCount;
        info.maximumCount = semaphore.maximumCount;
        info.waitingCount = semaphore.waitingCount;
        SemaphoreInfo.struct.write(output, info);
        return 0;
    }

    stop() {
        for (const semaphore of this.semaphores.list()) semaphore.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
    }
}

registerStatePrototype('Semaphore', Semaphore.prototype);
