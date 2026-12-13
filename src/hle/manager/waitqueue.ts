import {Stream} from "../../global/stream";
import {AcceptCallbacks, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";

interface Waiter<T> {
    thread: Thread;
    value: T;
    finish: (result: number, resume?: boolean) => void;
}

export class KernelWaitQueue<T> {
    readonly entries: Waiter<T>[] = [];

    constructor(private owner: object, private name: string) { }

    wait(thread: Thread, value: T, timeout: Stream | null, callbacks: AcceptCallbacks,
         onFinish?: (result: number) => void, onTimeout?: () => void) {
        const micros = timeout?.slice().readUInt32();
        const deadline = micros === undefined ? undefined : performance.now() + micros / 1000;
        const promise = new PromiseFast<number>(resolve => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const waiter: Waiter<T> = {
                thread, value,
                finish: (result, resume = true) => {
                    const index = this.entries.indexOf(waiter);
                    if (index < 0) return;
                    this.entries.splice(index, 1);
                    if (timer !== undefined) clearTimeout(timer);
                    if (!resume || thread.waitingObject !== this.owner) return;
                    if (timeout && deadline !== undefined) {
                        const remaining = result === Errors.ERROR_KERNEL_WAIT_TIMEOUT ? 0 :
                            Math.min(micros!, Math.max(0, Math.ceil((deadline - performance.now()) * 1000)));
                        timeout.slice().writeUInt32(remaining);
                    }
                    onFinish?.(result);
                    resolve(result);
                },
            };
            this.entries.push(waiter);
            if (micros !== undefined) {
                timer = setTimeout(() => {
                    waiter.finish(Errors.ERROR_KERNEL_WAIT_TIMEOUT);
                    onTimeout?.();
                }, micros / 1000);
            }
        });
        return new WaitingThreadInfo(this.name, this.owner, promise, callbacks);
    }

    cleanup() {
        for (const waiter of this.entries.slice()) {
            if (waiter.thread.waitingObject !== this.owner) waiter.finish(Errors.ERROR_KERNEL_WAIT_STATUS_RELEASED, false);
        }
    }

    finishAll(result: number, currentPriority: number, resume = true) {
        this.cleanup();
        const preempt = this.entries.some(waiter => waiter.thread.priority < currentPriority);
        for (const waiter of this.entries.slice()) waiter.finish(result, resume);
        return preempt;
    }
}
