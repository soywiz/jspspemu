import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

interface Waiter<T> {
    thread: Thread;
    value: T;
    queue: KernelWaitQueue<T>;
    timeoutPointer: Stream | null;
    deadline?: number;
    deliveryLatency: number;
    hooks?: WaitHooks;
    promise: PromiseFast<number>;
    resolve: (value: number) => void;
    cancelTimer?: () => void;
    finish: (result: number, resume?: boolean) => void;
}

interface WaitHooks {
    finish?: (result: number) => number | void;
    timeout?: () => void;
    timeoutResult?: number;
    resume?: () => number | undefined;
}

export class KernelWaitQueue<T> {
    readonly entries: Waiter<T>[] = [];
    private readonly paused = new Set<Waiter<T>>();

    constructor(private owner: object, private name: string, private onCountChanged?: (count: number) => void) { }

    wait(thread: Thread, value: T, timeout: Stream | number | null, callbacks: AcceptCallbacks, hooks?: WaitHooks) {
        const timeoutPointer = typeof timeout === 'number' ? null : timeout;
        const micros = timeoutPointer?.slice().readUInt32();
        const clock = thread.manager.clock;
        if (micros !== undefined && micros <= 1 && thread.shortWaitDeadlinePassed(micros) &&
            (callbacks === AcceptCallbacks.NO || !thread.manager.hasPendingCallback(thread))) {
            return hooks?.timeoutResult ?? Errors.ERROR_KERNEL_WAIT_TIMEOUT;
        }
        // On PSP the kernel's alarm has a minimum interval and delivery latency.
        const delay = typeof timeout === 'number' ? timeout : micros === undefined ? undefined : Math.max(micros, 205) + 20;
        const deliveryLatency = timeoutPointer ? 10 : 0;
        const deadline = delay === undefined ? undefined : clock.microseconds + delay;
        let resolve!: (value: number) => void;
        const promise = new PromiseFast<number>(finish => { resolve = finish; });
        const waiter: Waiter<T> = {
            queue: this, thread, value, timeoutPointer, deadline, deliveryLatency, hooks, promise, resolve,
            finish: undefined!,
        };
        waiter.finish = KernelWaitQueue.finishWaiter(waiter);
        this.entries.push(waiter);
        this.onCountChanged?.(this.entries.length);
        if (delay !== undefined) waiter.cancelTimer = clock.schedule(delay + deliveryLatency, KernelWaitQueue.timeOut(waiter));
        return new WaitingThreadInfo(this.name, this.owner, promise, callbacks, Compensate.NO,
            KernelWaitQueue.cancelWait(waiter), KernelWaitQueue.pauseWait(waiter), KernelWaitQueue.resumeWait(waiter));
    }

    private static readonly finishWaiter = registerStateCallback('waitQueue.finish', (waiter: Waiter<any>, result: number, resume: boolean = true) => {
        waiter.queue.finish(waiter, result, resume);
    });
    private static readonly cancelWait = registerStateCallback('waitQueue.cancel', (waiter: Waiter<any>) => {
        waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
    });
    private static readonly timeOut = registerStateCallback('waitQueue.timeout', (waiter: Waiter<any>) => {
        waiter.finish(waiter.hooks?.timeoutResult ?? Errors.ERROR_KERNEL_WAIT_TIMEOUT);
        waiter.hooks?.timeout?.();
    });
    private static readonly pauseWait = registerStateCallback('waitQueue.pause', (waiter: Waiter<any>) => waiter.queue.pause(waiter));
    private static readonly resumeWait = registerStateCallback('waitQueue.resume', (waiter: Waiter<any>) => waiter.queue.resume(waiter));

    private finish(waiter: Waiter<T>, result: number, resume: boolean) {
        const {thread, timeoutPointer, deadline, hooks, promise, resolve} = waiter;
        const index = this.entries.indexOf(waiter);
        const wasPaused = this.paused.delete(waiter);
        if (index < 0 && !wasPaused) return;
        if (index >= 0) {
            this.entries.splice(index, 1);
            this.onCountChanged?.(this.entries.length);
        }
        waiter.cancelTimer?.();
        if (!resume || !thread.isWaitingOn(this.owner)) return;
        if (timeoutPointer && deadline !== undefined) {
            const expired = result === Errors.ERROR_KERNEL_WAIT_TIMEOUT || (wasPaused && result === Errors.ERROR_KERNEL_WAIT_DELETE);
            const remaining = expired ? 0 : Math.max(0, Math.floor(deadline - thread.manager.clock.microseconds));
            timeoutPointer.slice().writeUInt32(remaining);
        }
        const completion = hooks?.finish?.(result) ?? result;
        // This is a PSP kernel wake, so the thread is ready before the syscall returns.
        thread.completeWait(promise, completion);
        resolve(completion);
    }

    private pause(waiter: Waiter<T>) {
        const index = this.entries.indexOf(waiter);
        if (index < 0) return;
        this.entries.splice(index, 1);
        this.paused.add(waiter);
        this.onCountChanged?.(this.entries.length);
        waiter.cancelTimer?.();
    }

    private resume(waiter: Waiter<T>) {
        if (!this.paused.delete(waiter)) return;
        this.entries.push(waiter);
        this.onCountChanged?.(this.entries.length);
        // A resource released during the callback is available before the timeout is checked.
        const {deadline, deliveryLatency, thread, hooks} = waiter;
        const result = hooks?.resume?.();
        if (result !== undefined) waiter.finish(result);
        else if (deadline !== undefined && this.entries.includes(waiter)) {
            const clock = thread.manager.clock;
            const remaining = deadline + deliveryLatency - clock.microseconds;
            const timeOut = KernelWaitQueue.timeOut(waiter);
            if (remaining <= 0) timeOut();
            else waiter.cancelTimer = clock.schedule(remaining, timeOut);
        }
    }

    cleanup() {
        for (const waiter of this.entries.slice()) {
            if (!waiter.thread.isWaitingOn(this.owner)) waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
        }
    }

    finishAll(result: number, currentPriority: number, resume = true) {
        this.cleanup();
        const waiting = this.entries.slice();
        if (result !== Errors.ERROR_KERNEL_WAIT_CANCELLED) waiting.push(...this.paused);
        const preempt = waiting.some(waiter => waiter.thread.priority < currentPriority);
        for (const waiter of waiting) waiter.finish(result, resume);
        return preempt;
    }
}
