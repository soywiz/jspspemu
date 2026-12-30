import "../../emu/global";

import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {Signal1, WaitingThreadInfo} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {SceKernelErrors} from "../SceKernelErrors";
import {Interop} from "./interop";
import type {Thread} from "./thread";

export class Callback {
    id = 0;
    count = 0;
    notifyArgument = 0;

    constructor(readonly owner: Thread, readonly name: string, readonly funcptr: number, readonly argument: number) { }
}

export class CallbackManager {
    private static readonly finishPending = registerStateCallback('callback.finishPending', (
        {manager, thread, callback, force, onComplete}: {manager: CallbackManager, thread: Thread,
            callback: Callback, force: boolean, onComplete?: () => void}, result: number,
    ) => {
        if (result !== 0 && manager.get(callback.id) === callback) manager.remove(callback.id);
        if (force && !manager.beginPending(thread, true, onComplete)) onComplete?.();
    });
    private static readonly retryWait = registerStateCallback('callback.retryWait', (
        {thread, wait}: {thread: Thread, wait: () => number | WaitingThreadInfo<number>},
    ) => {
        const result = wait();
        if (result instanceof WaitingThreadInfo) thread.suspendUntilDone(result);
        else thread.state.V0 = result;
    });
    private readonly uids: KernelObjectCollection<Callback>;
    private readonly callbacksByThread = new Map<Thread, Set<Callback>>();
    private readonly normalCallbacks: Array<{callback: number, args: number[], release?: () => void} | {run: (thread: Thread) => void}> = [];
    readonly onAdded = new Signal1<number>();

    constructor(private interop: Interop, registry: KernelObjects) {
        this.uids = new KernelObjectCollection(registry, KernelObjectType.Callback);
    }

    register(callback: Callback) {
        callback.id = this.uids.allocate(callback);
        let callbacks = this.callbacksByThread.get(callback.owner);
        if (!callbacks) this.callbacksByThread.set(callback.owner, callbacks = new Set());
        callbacks.add(callback);
        return callback.id;
    }

    remove(id: number) {
        const callback = this.get(id);
        if (!callback) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        const callbacks = this.callbacksByThread.get(callback.owner);
        callbacks?.delete(callback);
        if (callbacks?.size === 0) this.callbacksByThread.delete(callback.owner);
        this.uids.remove(id);
        if (!this.hasPendingFor(callback.owner)) callback.owner.cancelWaitCallback();
        return 0;
    }

    removeForThread(thread: Thread) {
        for (const callback of this.callbacksByThread.get(thread) ?? []) this.remove(callback.id);
    }

    get(id: number) {
        return this.uids.get(id);
    }

    notify(id: number, argument: number) {
        const callback = this.get(id);
        if (!callback) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        callback.count++;
        callback.notifyArgument = argument;
        callback.owner.prepareWaitCallback(true);
        this.onAdded.dispatch(callback.count);
        return 0;
    }

    cancel(id: number) {
        const callback = this.get(id);
        if (!callback) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        callback.count = callback.notifyArgument = 0;
        if (!this.hasPendingFor(callback.owner)) callback.owner.cancelWaitCallback();
        return 0;
    }

    private findPending(thread: Thread) {
        const callbacks = this.callbacksByThread.get(thread);
        if (!callbacks) return;
        for (const callback of callbacks) {
            if (callback.count > 0) return callback;
        }
        return undefined;
    }

    hasPendingFor(thread: Thread) {
        return this.findPending(thread) !== undefined;
    }

    beginPending(thread: Thread, force = false, onComplete?: () => void) {
        const callback = this.findPending(thread);
        if (!callback) return false;
        const args = [callback.count, callback.notifyArgument, callback.argument];
        callback.count = callback.notifyArgument = 0;
        thread.beginCallback(callback.funcptr, args, CallbackManager.finishPending({manager: this, thread, callback, force, onComplete}));
        return true;
    }

    runPendingFromSyscall(thread: Thread, returnValue: number) {
        if (thread.inCallback || thread.state.insideInterrupt) return;
        const caller = thread.state;
        if (!this.beginPending(thread, true)) return;
        caller.V0 = returnValue;
        caller.throwEndCycles();
    }

    runPendingBeforeWait(thread: Thread, wait: () => number | WaitingThreadInfo<number>) {
        const caller = thread.state;
        if (this.beginPending(thread, true, CallbackManager.retryWait({thread, wait}))) caller.throwEndCycles();
    }

    executeLater(callback: number, args: number[], release?: () => void) {
        this.normalCallbacks.push({callback, args, release});
    }

    deferAction(run: (thread: Thread) => void) {
        this.normalCallbacks.push({run});
    }

    get hasDeferredCallbacks() { return this.normalCallbacks.length !== 0; }

    executeLaterPendingWithinThread(thread: Thread) {
        while (this.normalCallbacks.length > 0) {
            const pending = this.normalCallbacks.shift()!;
            if ('run' in pending) {
                pending.run(thread);
                continue;
            }
            const {callback, args, release} = pending;
            try {
                this.interop.execute(thread.state, callback, args);
            } finally {
                release?.();
            }
        }
    }
}
