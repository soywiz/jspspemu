import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import type {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../global/struct";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {MemoryManager, MemoryPartition, OutOfMemoryError} from "./memory";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

const SEND_PRIORITY = 0x100;
const RECEIVE_PRIORITY = 0x1000;
const HIGH_MEMORY = 0x4000;

class MessagePipeInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructUInt32 capacity = 0;
    @StructUInt32 available = 0;
    @StructInt32 sending = 0;
    @StructInt32 receiving = 0;
}

class Transfer {
    transferred = 0;

    constructor(readonly address: number, readonly size: number, readonly partial: boolean,
                private output: Stream | null, readonly streaming = false,
                readonly source?: Uint8Array, private readonly resultOnCompletion?: number) { }

    get cursor() { return this.address + this.transferred; }
    get remaining() { return this.size - this.transferred; }
    get complete() { return !this.remaining || (this.partial && this.transferred > 0); }
    get result() { return this.streaming ? (this.resultOnCompletion ?? this.transferred) : 0; }

    view(memory: Memory, size: number) {
        return this.source?.subarray(this.transferred, this.transferred + size) ?? memory.getPointerU8Array(this.cursor, size);
    }

    writeCount() {
        if (this.output && this.output.available >= 4) this.output.slice().writeUInt32(this.transferred);
    }
}

class MessagePipe {
    private static readonly resumeTransfer = registerStateCallback('messagePipe.resumeTransfer', (
        {pipe, transfer, sending, thread}: {pipe: MessagePipe, transfer: Transfer, sending: boolean, thread: Thread},
    ) => {
        if (pipe.capacity) {
            pipe.drainBufferedWaiters(sending, thread);
            return undefined;
        }
        pipe.exchangeWithWaiters(transfer, sending, thread);
        transfer.writeCount();
            return transfer.complete ? transfer.result : undefined;
    });
    readonly senders = new KernelWaitQueue<Transfer>(this, 'sceKernelSendMsgPipe');
    readonly receivers = new KernelWaitQueue<Transfer>(this, 'sceKernelReceiveMsgPipe');
    private readonly bytes: Uint8Array;
    private buffered = 0;
    private head = 0;

    constructor(private memory: Memory, readonly name: string, readonly attributes: number,
                readonly capacity: number, private allocation: MemoryPartition | null) {
        this.bytes = new Uint8Array(capacity);
    }

    get free() { return this.capacity - this.buffered; }

    private copyBuffer(transfer: Transfer, count: number, sending: boolean) {
        if (!count) return;
        const offset = sending ? (this.head + this.buffered) % this.capacity : this.head;
        const first = Math.min(count, this.capacity - offset);
        const guest = transfer.view(this.memory, count);
        if (sending) {
            this.bytes.set(guest.subarray(0, first), offset);
            this.bytes.set(guest.subarray(first), 0);
            this.buffered += count;
        } else {
            guest.set(this.bytes.subarray(offset, offset + first), 0);
            guest.set(this.bytes.subarray(0, count - first), first);
            this.buffered -= count;
            this.head = (offset + count) % this.capacity;
        }
        transfer.transferred += count;
    }

    private firstWaiter(sending: boolean) {
        const queue = sending ? this.senders : this.receivers;
        let next = queue.entries[0];
        if (this.attributes & (sending ? SEND_PRIORITY : RECEIVE_PRIORITY)) {
            for (const waiter of queue.entries) {
                if (waiter.thread.priority < next.thread.priority) next = waiter;
            }
        }
        return next;
    }

    private drainBufferedWaiters(sending: boolean, current: Thread) {
        let preempt = false;
        let transferred: boolean;
        do {
            transferred = false;
            for (const direction of [sending, !sending]) {
                const waiter = this.firstWaiter(direction);
                if (!waiter) continue;
                const available = direction ? this.free : this.buffered;
                const count = Math.min(available, waiter.value.remaining);
                if (!count) continue;
                this.copyBuffer(waiter.value, count, direction);
                waiter.value.writeCount();
                transferred = true;
                if (waiter.value.complete) {
                    waiter.finish(waiter.value.result);
                    preempt ||= waiter.thread.priority < current.priority;
                }
            }
        } while (transferred);
        return preempt;
    }

    private exchangeWithWaiters(transfer: Transfer, sending: boolean, current: Thread) {
        let preempt = false;
        while (transfer.remaining) {
            const waiter = this.firstWaiter(!sending);
            if (!waiter) break;
            const other = waiter.value;
            const count = Math.min(transfer.remaining, other.remaining);
            const source = sending ? transfer : other;
            const destination = sending ? other : transfer;
            if (source.source) this.memory.writeUint8Array(destination.cursor, source.view(this.memory, count));
            else this.memory.copy(source.cursor, destination.cursor, count);
            transfer.transferred += count;
            other.transferred += count;
            other.writeCount();
            if (other.complete) {
                waiter.finish(other.result);
                preempt ||= waiter.thread.priority < current.priority;
            }
        }
        return preempt;
    }

    transfer(thread: Thread, transfer: Transfer, sending: boolean, timeout: Stream | null, callbacks?: AcceptCallbacks) {
        this.senders.cleanup();
        this.receivers.cleanup();
        let preempt = false;
        if (!this.capacity) {
            preempt = this.exchangeWithWaiters(transfer, sending, thread);
        } else if (sending) {
            if (!this.senders.entries.length && (transfer.streaming || transfer.partial || transfer.remaining <= this.free)) {
                do {
                    this.copyBuffer(transfer, Math.min(transfer.remaining, this.free), true);
                    preempt = this.drainBufferedWaiters(false, thread) || preempt;
                } while (transfer.streaming && transfer.remaining && this.free);
            }
        } else {
            while (transfer.remaining && this.buffered) {
                this.copyBuffer(transfer, Math.min(transfer.remaining, this.buffered), false);
                preempt = this.drainBufferedWaiters(true, thread) || preempt;
            }
        }

        if (transfer.complete) {
            transfer.writeCount();
            return thread.rescheduleAfterWake(preempt, transfer.result);
        }
        if (callbacks === undefined) {
            if (!this.capacity && transfer.partial) transfer.writeCount();
            return thread.rescheduleAfterWake(preempt, sending ? Errors.ERROR_KERNEL_MESSAGE_PIPE_FULL : Errors.ERROR_KERNEL_MESSAGE_PIPE_EMPTY);
        }
        transfer.writeCount();
        if (timeout && timeout.slice().readUInt32() <= 2) {
            return thread.rescheduleAfterWake(preempt, Errors.ERROR_KERNEL_WAIT_TIMEOUT);
        }
        const queue = sending ? this.senders : this.receivers;
        return queue.wait(thread, transfer, timeout, callbacks, {
            resume: MessagePipe.resumeTransfer({pipe: this, transfer, sending, thread}),
        });
    }

    cancel(senders: Stream | null, receivers: Stream | null) {
        this.senders.cleanup();
        this.receivers.cleanup();
        if (senders && senders.available >= 4) senders.writeInt32(this.senders.entries.length);
        if (receivers && receivers.available >= 4) receivers.writeInt32(this.receivers.entries.length);
        this.senders.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, -Infinity);
        this.receivers.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, -Infinity);
        this.head = this.buffered = 0;
    }

    destroy(resume: boolean) {
        this.senders.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, resume);
        this.receivers.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, resume);
        this.allocation?.deallocate();
        this.allocation = null;
    }
}

export class MessagePipeManager {
    private readonly pipes: KernelObjectCollection<MessagePipe>;

    constructor(private memory: Memory, private memoryManager: MemoryManager, registry: KernelObjects) {
        this.pipes = new KernelObjectCollection(registry, KernelObjectType.MessagePipe);
    }

    has(id: number) { return this.pipes.has(id); }

    writeStream(thread: Thread, id: number, address: number, size: number) {
        return this.writeStreamingTransfer(thread, id, new Transfer(address, size, false, null, true));
    }

    writeGeneratedStream(thread: Thread, id: number, bytes: Uint8Array, result: number) {
        return this.writeStreamingTransfer(thread, id, new Transfer(0, bytes.length, false, null, true, bytes, result));
    }

    private writeStreamingTransfer(thread: Thread, id: number, transfer: Transfer) {
        const pipe = this.pipes.get(id);
        if (!pipe) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE;
        if (!transfer.source && !this.memory.isValidRange(transfer.address, transfer.size)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        thread.manager.clock.advance(2400);
        return pipe.transfer(thread, transfer, true, null, AcceptCallbacks.NO);
    }

    create(name: string | null, partition: number, attributes: number, size: number, thread: Thread) {
        if (name === null) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (partition < 1 || partition > 6) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (!thread.isKernelMode && partition !== 2 && partition !== 5 && partition !== 6) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        if (attributes & ~(SEND_PRIORITY | RECEIVE_PRIORITY | HIGH_MEMORY | 0xff)) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        const arena = this.memoryManager.memoryPartitionsUid[partition];
        let buffer: MemoryPartition | null = null;
        try {
            if (size) {
                const nameTag = `MsgPipe/${name}`;
                const alignedSize = Math.ceil(size / 256) * 256;
                buffer = attributes & HIGH_MEMORY ? arena.allocateHigh(alignedSize, nameTag, 256) : arena.allocateLow(alignedSize, nameTag, 256);
            }
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        return this.pipes.allocate(new MessagePipe(this.memory, name.slice(0, 31), attributes, size, buffer));
    }

    delete(thread: Thread, id: number) {
        thread.manager.clock.advance(900);
        const pipe = this.pipes.get(id);
        if (!pipe) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE;
        thread.manager.clock.advance(pipe.senders.entries.length || pipe.receivers.entries.length ? 7100 : 3100);
        pipe.destroy(true);
        this.pipes.remove(id);
        return 0;
    }

    cancel(thread: Thread, id: number, senders: Stream | null, receivers: Stream | null) {
        thread.manager.clock.advance(900);
        const pipe = this.pipes.get(id);
        if (!pipe) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE;
        thread.manager.clock.advance(pipe.senders.entries.length || pipe.receivers.entries.length ? 5100 : 1100);
        pipe.cancel(senders, receivers);
        return 0;
    }

    transfer(thread: Thread, id: number, address: number, size: number, mode: number, output: Stream | null,
             sending: boolean, timeout: Stream | null, callbacks?: AcceptCallbacks) {
        if (size < 0 || (size && !this.memory.isValidAddress(address))) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (mode !== 0 && mode !== 1) return Errors.ERROR_KERNEL_ILLEGAL_MODE;
        if (callbacks !== undefined) {
            if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
            if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const pipe = this.pipes.get(id);
        if (!pipe) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE;
        if (pipe.capacity && size > pipe.capacity) return Errors.ERROR_KERNEL_ILLEGAL_SIZE;
        if (timeout && timeout.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (sending) thread.manager.clock.advance(2400);
        return pipe.transfer(thread, new Transfer(address, size, mode === 1, output), sending, timeout, callbacks);
    }

    refer(id: number, output: Stream | null) {
        const pipe = this.pipes.get(id);
        if (!pipe) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE;
        if (!output || output.available < MessagePipeInfo.struct.length) return -1;
        if (output.slice().readUInt32() === 0) return 0;
        pipe.senders.cleanup();
        pipe.receivers.cleanup();
        const info = new MessagePipeInfo();
        info.size = MessagePipeInfo.struct.length;
        info.name = pipe.name;
        info.attributes = pipe.attributes;
        info.capacity = pipe.capacity;
        info.available = pipe.free;
        info.sending = pipe.senders.entries.length;
        info.receiving = pipe.receivers.entries.length;
        MessagePipeInfo.struct.write(output, info);
        return 0;
    }

    stop() {
        for (const pipe of this.pipes.list()) pipe.destroy(false);
    }
}

registerStatePrototype('Transfer', Transfer.prototype);
registerStatePrototype('MessagePipe', MessagePipe.prototype);
