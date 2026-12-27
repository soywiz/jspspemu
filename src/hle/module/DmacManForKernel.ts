import type {CpuState} from '../../core/cpu/cpu_core';
import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import type {Thread} from '../manager/thread';
import {OutOfMemoryError} from '../manager/memory';
import {SceKernelErrors} from '../SceKernelErrors';
import {CPUSTATE, I32, nativeFunction, THREAD, U32} from '../utils';

const operationSize = 64;
const operationCount = 32;
const burstBytes = [2, 16, 8, 4];
const invalidArgument = SceKernelErrors.ERROR_KERNEL_DMAC_INVALID_ARGUMENT;

interface Transfer {
    source: number;
    destination: number;
    length: number;
    width: number;
    sourceIncrement: boolean;
    destinationIncrement: boolean;
}

interface DmaOperation {
    transfer?: Transfer;
    callback?: {address: number; argument: number; gp: number};
    pending?: {completion: PromiseFast<number>; deadline: number};
    complete: boolean;
}

export class DmacManForKernel {
    private static readonly finishTransfer = registerStateCallback('kernelDmac.finishTransfer', (
        {module, address, operation, state, transfer, resolve}: {module: DmacManForKernel; address: number;
            operation: DmaOperation; state: CpuState; transfer: Transfer; resolve: (value: number) => void},
    ) => {
        module.copy(transfer);
        operation.pending = undefined;
        operation.complete = true;
        const callback = operation.callback;
        try {
            if (callback) module.context.interop.execute(state, callback.address, [address, 0, 0, callback.argument], callback.gp);
        } finally {
            resolve(0);
        }
    });
    private static readonly finishTimeout = registerStateCallback('kernelDmac.finishTimeout', (
        {thread, promise, resolve}: {thread: Thread; promise: PromiseFast<number>; resolve: (value: number) => void},
    ) => {
        const result = SceKernelErrors.ERROR_KERNEL_WAIT_TIMEOUT;
        thread.completeWait(promise, result);
        resolve(result);
    });

    private readonly freeAddresses: number[] = [];
    private readonly operations = new Map<number, DmaOperation>();
    private initialized = false;
    private queuedUntil = 0;

    constructor(private context: EmulatorContext) {}

    private get(address: number) { return this.operations.get(address & Memory.MASK); }

    @nativeFunction(0x59615199, 150)
    @U32 sceKernelDmaOpAlloc() {
        if (!this.initialized) {
            try {
                const pool = this.context.memoryManager.kernelPartition.allocateLow(operationCount * operationSize, 'DMA operations', operationSize);
                const base = pool.low & Memory.MASK;
                for (let index = operationCount - 1; index >= 0; index--) this.freeAddresses.push(base + index * operationSize);
                this.initialized = true;
            } catch (error) {
                if (error instanceof OutOfMemoryError) return 0;
                throw error;
            }
        }
        const address = this.freeAddresses.pop();
        if (address === undefined) return 0;
        this.context.memory.memset(address, 0, operationSize);
        this.operations.set(address, {complete: false});
        return address;
    }

    @nativeFunction(0x745E19EF, 150)
    @I32 sceKernelDmaOpFree(@U32 address: number) {
        address &= Memory.MASK;
        const operation = this.operations.get(address);
        if (!operation) return invalidArgument;
        if (operation.pending) return SceKernelErrors.ERROR_BUSY;
        this.operations.delete(address);
        this.freeAddresses.push(address);
        return 0;
    }

    @nativeFunction(0xF64BAB99, 150)
    @I32 sceKernelDmaOpAssign(@U32 address: number, @I32 channelMask: number, @I32 priority: number, @U32 attributes: number) {
        const operation = this.get(address);
        if (!operation) return invalidArgument;
        if (operation.pending) return SceKernelErrors.ERROR_BUSY;
        this.context.memory.sw(address + 48, attributes);
        this.context.memory.sh(address + 52, (channelMask & 0xFF) | ((priority & 0xFF) << 8));
        return 0;
    }

    @nativeFunction(0xCE467D9B, 150)
    @I32 sceKernelDmaOpSetupNormal(@U32 address: number, @I32 _status: number, @U32 destination: number, @U32 source: number, @U32 attributes: number) {
        const operation = this.get(address);
        if (!operation) return invalidArgument;
        if (operation.pending) return SceKernelErrors.ERROR_BUSY;
        const transfer = this.decodeTransfer(source, destination, attributes);
        if (!transfer) return invalidArgument;
        operation.transfer = transfer;
        operation.complete = false;
        return 0;
    }

    @nativeFunction(0xD0358BE9, 150)
    @I32 sceKernelDmaOpSetCallback(@CPUSTATE state: CpuState, @U32 address: number, @U32 callback: number, @U32 argument: number) {
        const operation = this.get(address);
        if (!operation || (callback && (callback % 4 !== 0 || !this.context.memory.isValidRange(callback, 4)))) return invalidArgument;
        if (operation.pending) return SceKernelErrors.ERROR_BUSY;
        operation.callback = callback ? {address: callback, argument, gp: state.GP} : undefined;
        return 0;
    }

    @nativeFunction(0x3BDEA96C, 150)
    @I32 sceKernelDmaOpEnQueue(@CPUSTATE state: CpuState, @U32 address: number) {
        address &= Memory.MASK;
        const operation = this.operations.get(address);
        const transfer = operation?.transfer;
        if (!operation || !transfer) return invalidArgument;
        if (operation.pending) return SceKernelErrors.ERROR_BUSY;

        const clock = this.context.threadManager.clock;
        const duration = Math.max(1, Math.ceil(transfer.length / 236));
        const deadline = Math.max(this.queuedUntil, clock.microseconds) + duration;
        let resolve!: (value: number) => void;
        const completion = new PromiseFast<number>(finish => { resolve = finish; });
        operation.complete = false;
        operation.pending = {completion, deadline};
        this.queuedUntil = deadline;
        clock.schedule(deadline - clock.microseconds, DmacManForKernel.finishTransfer({module: this, address, operation, state, transfer, resolve}));
        return 0;
    }

    @nativeFunction(0xDB286D65, 150)
    @I32 sceKernelDmaOpSync(@THREAD thread: Thread, @U32 address: number, @I32 waitType: number, @U32 timeout: number) {
        const operation = this.get(address);
        if (!operation || waitType < 0 || waitType > 2) return invalidArgument;
        if (operation.complete) return 0;
        const pending = operation.pending;
        if (!pending) return invalidArgument;
        if (waitType === 0) return SceKernelErrors.ERROR_BUSY;
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;

        const clock = thread.manager.clock;
        if (waitType === 2 && timeout < pending.deadline - clock.microseconds) {
            if (timeout === 0) return SceKernelErrors.ERROR_KERNEL_WAIT_TIMEOUT;
            let resolve!: (value: number) => void;
            const promise = new PromiseFast<number>(finish => { resolve = finish; });
            const cancel = clock.schedule(timeout, DmacManForKernel.finishTimeout({thread, promise, resolve}));
            return new WaitingThreadInfo('sceKernelDmaOpSync', operation, promise, AcceptCallbacks.NO, Compensate.NO, cancel);
        }
        return new WaitingThreadInfo('sceKernelDmaOpSync', operation, pending.completion, AcceptCallbacks.NO);
    }

    private decodeTransfer(source: number, destination: number, attributes: number): Transfer | undefined {
        const units = attributes & 0xFFF;
        const byteCopy = (attributes & 0x02000000) !== 0;
        const contiguous = (attributes & 0x03000000) !== 0;
        const sourceIncrement = contiguous || (attributes & 0x04000000) !== 0;
        const destinationIncrement = contiguous || (attributes & 0x08000000) !== 0;
        const length = byteCopy ? units : units << ((attributes >>> 18) & 7);
        const destinationLength = byteCopy ? units : units << ((attributes >>> 21) & 7);
        const sourceBurst = byteCopy ? 1 : burstBytes[(attributes >>> 12) & 7];
        const destinationBurst = byteCopy ? 1 : burstBytes[(attributes >>> 15) & 7];
        if (!length || !sourceBurst || !destinationBurst || length !== destinationLength) return;
        const width = Math.min(sourceBurst, destinationBurst, 4, length);
        const memory = this.context.memory;
        if (!memory.isValidRange(source, sourceIncrement ? length : width)
            || !memory.isValidRange(destination, destinationIncrement ? length : width)) return;
        return {source, destination, length, width, sourceIncrement, destinationIncrement};
    }

    private copy({source, destination, length, width, sourceIncrement, destinationIncrement}: Transfer) {
        const memory = this.context.memory;
        if (sourceIncrement && destinationIncrement) {
            memory.copy(source, destination, length);
        } else {
            for (let offset = 0; offset < length; offset += width) {
                memory.copy(source + (sourceIncrement ? offset : 0), destination + (destinationIncrement ? offset : 0), Math.min(width, length - offset));
            }
        }
        memory.invalidateDataRange.dispatch(destination, destination + (destinationIncrement ? length : width));
    }
}
