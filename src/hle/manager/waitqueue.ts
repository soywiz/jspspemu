import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

interface Waiter<T> {
    thread: Thread;
    value: T;
    cancelTimer?: () => void;
    finish: (result: number, resume?: boolean) => void;
}

interface WaitHooks {
    finish?: (result: number) => void;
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
        let cancelWait!: () => void;
        let pauseWait!: () => void;
        let resumeWait!: () => void;
        const promise = new PromiseFast<number>(resolve => {
            const waiter: Waiter<T> = {
                thread, value,
                finish: (result, resume = true) => {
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
                        const expired = result === Errors.ERROR_KERNEL_WAIT_TIMEOUT ||
                            (wasPaused && result === Errors.ERROR_KERNEL_WAIT_DELETE);
                        const remaining = expired ? 0 :
                            Math.max(0, Math.floor(deadline - clock.microseconds));
                        timeoutPointer.slice().writeUInt32(remaining);
                    }
                    hooks?.finish?.(result);
                    // This is a PSP kernel wake, so the thread is ready before the syscall returns.
                    thread.completeWait(promise, result);
                    resolve(result);
                },
            };
            this.entries.push(waiter);
            this.onCountChanged?.(this.entries.length);
            cancelWait = () => waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
            const timeOut = () => {
                waiter.finish(hooks?.timeoutResult ?? Errors.ERROR_KERNEL_WAIT_TIMEOUT);
                hooks?.timeout?.();
            };
            if (delay !== undefined) {
                waiter.cancelTimer = clock.schedule(delay + deliveryLatency, timeOut);
            }
            pauseWait = () => {
                const index = this.entries.indexOf(waiter);
                if (index < 0) return;
                this.entries.splice(index, 1);
                this.paused.add(waiter);
                this.onCountChanged?.(this.entries.length);
                waiter.cancelTimer?.();
            };
            resumeWait = () => {
                if (!this.paused.delete(waiter)) return;
                this.entries.push(waiter);
                this.onCountChanged?.(this.entries.length);
                // A resource released during the callback is available before the timeout is checked.
                const result = hooks?.resume?.();
                if (result !== undefined) waiter.finish(result);
                else if (deadline !== undefined && this.entries.includes(waiter)) {
                    const remaining = deadline + deliveryLatency - clock.microseconds;
                    if (remaining <= 0) timeOut();
                    else waiter.cancelTimer = clock.schedule(remaining, timeOut);
                }
            };
        });
        return new WaitingThreadInfo(this.name, this.owner, promise, callbacks, Compensate.NO, cancelWait, pauseWait, resumeWait);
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
