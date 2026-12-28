import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {MemoryPartition} from "./memory";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";
import {registerStateTypes} from "../../global/state_callback";
import {Memory} from "../../core/memory";

export class VolatileMemory {
    private locked = false;
    private readonly waiters = new KernelWaitQueue<void>(this, 'sceKernelVolatileMemLock');

    constructor(private partition: MemoryPartition) { }

    get inUse() { return this.locked; }

    saveEdramForSuspend(memory: Memory, onLocked: () => void) {
        this.locked = true;
        try {
            onLocked();
            memory.writeBytes(this.partition.low, memory.readArrayBuffer(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE));
        } catch (error) {
            this.release();
            throw error;
        }
    }

    restoreEdramAfterSuspend(memory: Memory, onRestored: () => void) {
        try {
            memory.writeBytes(Memory.DEFAULT_FRAME_ADDRESS, memory.readArrayBuffer(this.partition.low, Memory.EDRAM_SIZE));
            onRestored();
        } finally {
            this.release();
        }
    }

    private writeRange(address: Stream | null, size: Stream | null) {
        if (address && address !== Stream.INVALID && address.available >= 4) address.writeUInt32(this.partition.low);
        if (size && size !== Stream.INVALID && size.available >= 4) size.writeUInt32(this.partition.size);
    }

    lock(thread: Thread, mode: number, address: Stream | null, size: Stream | null, wait: boolean) {
        if (wait && (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled)) {
            this.writeRange(address, size);
            return thread.state.insideInterrupt ? Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT : Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        if (mode !== 0) return Errors.ERROR_INVALID_MODE;
        if (this.locked) {
            if (!wait) return Errors.ERROR_POWER_VMEM_IN_USE;
            return this.waiters.wait(thread, undefined, null, AcceptCallbacks.NO, {
                finish: result => { if (result === 0) this.writeRange(address, size); },
            });
        }
        this.locked = true;
        this.writeRange(address, size);
        thread.manager.clock.advance(1200);
        return 0;
    }

    unlock(thread: Thread, mode: number) {
        if (mode !== 0) return Errors.ERROR_INVALID_MODE;
        if (!this.locked) return Errors.ERROR_KERNEL_SEMA_OVERFLOW;
        const next = this.release();
        return next ? thread.rescheduleAfterWake(!next.thread.suspended && next.thread.priority < thread.priority) : 0;
    }

    private release() {
        this.waiters.cleanup();
        const next = this.waiters.entries[0];
        this.locked = next !== undefined;
        next?.finish(0);
        return next;
    }
}

registerStateTypes('hle.memory', {VolatileMemory});
