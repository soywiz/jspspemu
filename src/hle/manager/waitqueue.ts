import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

interface Waiter<T> {
    thread: Thread;
    value: T;
    finish: (result: number, resume?: boolean) => void;
}

export class KernelWaitQueue<T> {
    readonly entries: Waiter<T>[] = [];

    constructor(private owner: object, private name: string, private onCountChanged?: (count: number) => void) { }

    wait(thread: Thread, value: T, timeout: Stream | null, callbacks: AcceptCallbacks,
         onFinish?: (result: number) => void, onTimeout?: () => void) {
        const micros = timeout?.slice().readUInt32();
        const clock = thread.manager.clock;
        // On PSP the kernel's alarm has a minimum interval and delivery latency.
        const delay = micros === undefined ? undefined : Math.max(micros, 205) + 12;
        const deadline = delay === undefined ? undefined : clock.microseconds + delay;
        let cancelWait!: () => void;
        const promise = new PromiseFast<number>(resolve => {
            let cancelTimer: (() => void) | undefined;
            const waiter: Waiter<T> = {
                thread, value,
                finish: (result, resume = true) => {
                    const index = this.entries.indexOf(waiter);
                    if (index < 0) return;
                    this.entries.splice(index, 1);
                    cancelTimer?.();
                    this.onCountChanged?.(this.entries.length);
                    if (!resume || !thread.isWaitingOn(this.owner)) return;
                    if (timeout && deadline !== undefined) {
                        const remaining = result === Errors.ERROR_KERNEL_WAIT_TIMEOUT ? 0 :
                            Math.max(0, Math.floor(deadline - clock.microseconds));
                        timeout.slice().writeUInt32(remaining);
                    }
                    onFinish?.(result);
                    // This is a PSP kernel wake, so the thread is ready before the syscall returns.
                    thread.completeWait(promise, result);
                    resolve(result);
                },
            };
            this.entries.push(waiter);
            this.onCountChanged?.(this.entries.length);
            cancelWait = () => waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
            if (delay !== undefined) {
                cancelTimer = clock.schedule(delay + 18, () => {
                    waiter.finish(Errors.ERROR_KERNEL_WAIT_TIMEOUT);
                    onTimeout?.();
                });
            }
        });
        return new WaitingThreadInfo(this.name, this.owner, promise, callbacks, Compensate.NO, cancelWait);
    }

    cleanup() {
        for (const waiter of this.entries.slice()) {
            if (!waiter.thread.isWaitingOn(this.owner)) waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
        }
    }

    finishAll(result: number, currentPriority: number, resume = true) {
        this.cleanup();
        const preempt = this.entries.some(waiter => waiter.thread.priority < currentPriority);
        for (const waiter of this.entries.slice()) waiter.finish(result, resume);
        return preempt;
    }
}
