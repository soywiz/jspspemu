import type {EmulatorContext} from '../../../emu/context';
import {Integer64} from '../../../global/int64';
import type {Stream} from '../../../global/stream';
import {AcceptCallbacks, PromiseFast, UidCollection} from '../../../global/utils';
import type {HleFile} from '../../manager/file';
import {OutOfMemoryError} from '../../manager/memory';
import {PspThreadAttributes, Thread} from '../../manager/thread';
import {KernelWaitQueue} from '../../manager/waitqueue';
import {SceKernelErrors as Errors} from '../../SceKernelErrors';
import {VfsError} from '../../vfs/errors';
import {registerStateCallback, registerStateTypes} from "../../../global/state_callback";

export class FileOperation {
    worker?: Thread;
    result?: Integer64;
    closeOnCollect: boolean;
    closedWhileRunning = false;
    hadWaiterAtClose = false;
    readonly waiters = new KernelWaitQueue<Stream | null>(this, 'sceIoWaitAsync');
    readonly closeWaiters = new KernelWaitQueue<void>(this, 'sceIoClose');

    constructor(readonly asynchronousClose: boolean) { this.closeOnCollect = asynchronousClose; }
}

interface FileAsyncState {
    priority: number;
    workerPriority?: number;
    operation?: FileOperation;
}

interface AsyncFileWork {
    io: AsyncIo;
    id: number;
    file: HleFile;
    worker: Thread;
    operation: FileOperation;
    state: FileAsyncState;
    microseconds: number;
    run: (operation: FileOperation) => Integer64 | PromiseFast<Integer64>;
}

interface AsyncFileCompletion {
    work: AsyncFileWork;
    deadline: number;
}

export class AsyncIo {
    private static readonly dispatchWork = registerStateCallback('io.dispatchAsync', (work: AsyncFileWork) => {
        const {operation, worker, run, microseconds} = work;
        operation.worker = undefined;
        worker.stop('I/O dispatched');
        worker.delete();
        const completion = {work, deadline: worker.manager.clock.microseconds + microseconds};
        const finish = AsyncIo.completeWork(completion);
        const fail = AsyncIo.failWork(completion);
        try {
            const result = run(operation);
            if (result instanceof PromiseFast) result.thenFast(finish, fail);
            else finish(result);
        } catch (error) {
            fail(error);
        }
    });
    private static readonly publishResult = registerStateCallback('io.publishAsyncResult', (
        {io, id, file, operation, result}: {io: AsyncIo, id: number, file: HleFile, operation: FileOperation, result: Integer64},
    ) => io.complete(id, file, operation, result));
    private static readonly completeWork = registerStateCallback('io.completeAsync', ({work, deadline}: AsyncFileCompletion, result: Integer64) => {
        const {io, id, file, state, operation, worker} = work;
        const manager = worker.manager;
        if (!manager.running || state.operation !== operation) return;
        const remaining = deadline - manager.clock.microseconds;
        if (remaining > 0) {
            manager.clock.schedule(remaining, AsyncIo.publishResult({io, id, file, operation, result}));
            manager.eventOcurred();
        } else {
            io.complete(id, file, operation, result);
        }
    });
    private static readonly failWork = registerStateCallback('io.failAsync', (completion: AsyncFileCompletion, error: unknown) => {
        AsyncIo.completeWork(completion)(Integer64.fromInt((error instanceof VfsError ? error.code : Errors.ERROR_ERRNO_IO_ERROR) | 0));
    });
    private readonly states = new WeakMap<HleFile, FileAsyncState>();
    private defaultPriority = -1;

    constructor(private context: EmulatorContext, private files: UidCollection<HleFile>) { }

    register(file: HleFile) {
        this.states.set(file, {priority: this.defaultPriority});
        return this.files.allocate(file);
    }

    busy(file: HleFile) { return this.states.get(file)?.operation !== undefined; }

    changePriority(id: number, priority: number, caller: Thread) {
        if (priority !== -1 && (priority < 8 || priority > 0x77)) return Errors.ERROR_KERNEL_ILLEGAL_PRIORITY;
        if (id === -1) {
            this.defaultPriority = priority;
            return 0;
        }
        const file = this.files.get(id);
        if (!file) return Errors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const state = this.states.get(file)!;
        state.priority = priority;
        if (state.workerPriority !== undefined && (priority !== -1 || this.context.compiledSdkVersion < 0x04020000)) {
            state.workerPriority = priority === -1 ? caller.priority : priority;
            const worker = state.operation?.worker;
            if (worker) worker.priority = state.workerPriority;
        }
        return 0;
    }

    start(id: number, file: HleFile, caller: Thread, microseconds: number,
          run: (operation: FileOperation) => Integer64 | PromiseFast<Integer64>, closeOnCollect = false, success = 0) {
        const state = this.states.get(file)!;
        if (state.operation) return Errors.ERROR_KERNEL_ASYNC_BUSY;
        const manager = caller.manager;
        const priority = state.priority !== -1 ? state.priority : this.context.compiledSdkVersion >= 0x04020000 ?
            caller.priority : state.workerPriority ?? caller.priority;
        const operation = new FileOperation(closeOnCollect);
        let worker: Thread;
        try {
            worker = manager.create('SceIoAsync', 0, priority, 0x200, PspThreadAttributes.Kernel, this.context.memoryManager.kernelPartition);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        state.workerPriority = priority;
        state.operation = operation;
        operation.worker = worker;
        worker.kernelEntry = AsyncIo.dispatchWork({io: this, id, file, worker, operation, state, microseconds, run});
        worker.start();
        if (caller.state.IC && !caller.state.insideInterrupt) manager.dispatchEnabled = true;
        return caller.rescheduleAfterWake(priority < caller.priority, success);
    }

    collect(id: number, pointer: Stream | null, caller: Thread, poll: boolean, callbacks: AcceptCallbacks) {
        const file = this.files.get(id);
        if (!file) return Errors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (caller.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!pointer && this.context.compiledSdkVersion > 0x0506ffff) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const operation = this.states.get(file)?.operation;
        if (!operation) return Errors.ERROR_KERNEL_NO_ASYNC_OP;
        if (operation.result) {
            this.writeResult(pointer, operation.result);
            this.retire(id, file, operation);
            // CloseAsync's completion callback is processed by a later callback-enabled syscall.
            if (callbacks === AcceptCallbacks.YES && !operation.asynchronousClose) {
                this.context.callbackManager.runPendingFromSyscall(caller, 0);
            }
            return 0;
        }
        if (poll) return 1;
        if (!caller.state.IC || !caller.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return operation.waiters.wait(caller, pointer, null, callbacks, {
            resume: () => operation.result ? 0 : undefined,
            finish: result => {
                if (result === 0 && operation.result) {
                    this.writeResult(pointer, operation.result);
                    if (this.states.get(file)?.operation === operation) this.retire(id, file, operation);
                }
            },
        });
    }

    close(id: number, file: HleFile, caller: Thread) {
        const operation = this.states.get(file)?.operation;
        if (operation && this.context.compiledSdkVersion > 0x02060010) return Errors.ERROR_KERNEL_ASYNC_BUSY;
        if (operation) {
            if (!caller.state.IC || !caller.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
            if (!operation.worker && !operation.result) {
                operation.waiters.cleanup();
                operation.closedWhileRunning = true;
                operation.hadWaiterAtClose = operation.waiters.entries.length > 0;
                return operation.closeWaiters.wait(caller, undefined, null, AcceptCallbacks.NO);
            }
            if (operation.worker) {
                operation.worker.stop('I/O cancelled');
                operation.worker.delete();
            }
            const wake = operation.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, caller.priority);
            this.remove(id, file);
            return caller.rescheduleAfterWake(wake);
        }
        this.remove(id, file);
        return 0;
    }

    private complete(id: number, file: HleFile, operation: FileOperation, result: Integer64) {
        if (this.states.get(file)?.operation !== operation) return;
        operation.result = result;
        if (!operation.asynchronousClose) file.onAsyncComplete?.();
        operation.waiters.cleanup();
        const waiter = operation.waiters.entries[0];
        if (waiter) {
            if (operation.closedWhileRunning && !operation.hadWaiterAtClose) {
                this.writeResult(waiter.value, result);
                waiter.finish(Errors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE);
            } else {
                waiter.finish(0);
            }
        }
        if (operation.closedWhileRunning) {
            operation.closeWaiters.finishAll(0, Infinity);
            if (this.files.get(id) === file) this.remove(id, file);
        }
        if (operation.asynchronousClose) file.onAsyncComplete?.();
    }

    private writeResult(pointer: Stream | null, result: Integer64) {
        if (pointer && pointer.available >= 8) pointer.slice().writeInt64(result);
    }

    private retire(id: number, file: HleFile, operation: FileOperation) {
        this.states.get(file)!.operation = undefined;
        operation.waiters.finishAll(operation.closeOnCollect ? Errors.ERROR_KERNEL_WAIT_DELETE : Errors.ERROR_KERNEL_NO_ASYNC_OP, Infinity);
        if (operation.closeOnCollect && !operation.closedWhileRunning) this.remove(id, file);
    }

    private remove(id: number, file: HleFile) {
        this.states.delete(file);
        this.files.remove(id);
        file.close();
    }
}

registerStateTypes('hle.io', {FileOperation});
