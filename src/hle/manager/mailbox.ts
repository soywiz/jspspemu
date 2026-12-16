import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import type {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../global/struct";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

const THREAD_PRIORITY = 0x100;
const MESSAGE_PRIORITY = 0x400;

class MailboxInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructInt32 waitingCount = 0;
    @StructInt32 messageCount = 0;
    @StructUInt32 firstMessage = 0;
}

class Mailbox {
    readonly waiters = new KernelWaitQueue<Stream | null>(this, 'sceKernelReceiveMbx');
    private messageCount = 0;
    private firstMessage = 0;

    constructor(private memory: Memory, readonly name: string, readonly attributes: number) { }

    get hasMessages() { return this.messageCount > 0; }

    private validLink(address: number) {
        return (address & 3) === 0 && this.memory.isValidAddress(address);
    }

    send(address: number, currentPriority: number) {
        if (!this.validLink(address) || !this.memory.isValidAddress(address + 7)) {
            return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        if (!this.hasMessages) {
            this.waiters.cleanup();
            const waiting = this.waiters.entries;
            let first = waiting[0];
            if (first) {
                if (this.attributes & THREAD_PRIORITY) {
                    for (const waiter of waiting) {
                        if (waiter.thread.priority < first.thread.priority) first = waiter;
                    }
                }
                first.value?.writeUInt32(address);
                first.finish(0);
                return first.thread.priority < currentPriority;
            }
            this.memory.writeInt32(address, address);
            this.firstMessage = address;
            this.messageCount++;
            return 0;
        }

        // The circular links live in guest RAM, where the sender can inspect or change them.
        let next = this.firstMessage;
        let previous = 0;
        let insertBefore = 0;
        let insertAfter = 0;
        const priority = this.memory.readUInt8(address + 4);
        for (let index = 0; index < this.messageCount; index++) {
            if (next === address) return Errors.ERROR_KERNEL_MESSAGEBOX_DUPLICATE_MESSAGE;
            if (!this.validLink(next)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
            if (!insertBefore && (this.attributes & MESSAGE_PRIORITY) && priority < this.memory.readUInt8(next + 4)) {
                insertBefore = next;
                insertAfter = previous;
            }
            previous = next;
            next = this.memory.readUInt32(next);
        }
        this.memory.writeInt32(insertAfter || previous, address);
        this.memory.writeInt32(address, insertBefore || this.firstMessage);
        if (insertBefore === this.firstMessage) this.firstMessage = address;
        this.messageCount++;
        return 0;
    }

    receive(output: Stream | null) {
        if (!this.hasMessages) return Errors.ERROR_KERNEL_MESSAGEBOX_NO_MESSAGE;
        const address = this.firstMessage;
        for (let index = 0; index <= this.messageCount; index++) {
            const previous = this.firstMessage;
            if (!this.validLink(previous)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
            const next = this.memory.readUInt32(previous);
            if (!this.validLink(next)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
            if (next === address) {
                if (previous === address) {
                    if (this.messageCount > 1) return Errors.ERROR_KERNEL_MESSAGEBOX_DUPLICATE_MESSAGE;
                    this.firstMessage = 0;
                } else {
                    const head = this.memory.readUInt32(address);
                    this.memory.writeInt32(previous, head);
                    this.firstMessage = head;
                }
                output?.writeUInt32(address);
                this.messageCount--;
                return 0;
            }
            this.firstMessage = next;
        }
        return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
    }

    refer(output: Stream | null) {
        if (!output || output.available < MailboxInfo.struct.length) return -1;

        // A broken chain can move the head without changing the kernel's message count.
        const head = this.firstMessage;
        let packet = head;
        for (let index = 0; index < this.messageCount * 2; index++) {
            if (!this.validLink(packet)) {
                this.firstMessage = 0;
                break;
            }
            const next = this.memory.readUInt32(packet);
            if (!next) {
                this.firstMessage = 0;
                break;
            }
            if (next === packet || next === head) {
                if (next === packet || index >= this.messageCount) this.firstMessage = packet;
                break;
            }
            packet = next;
        }

        if (output.slice().readUInt32() === 0) return 0;
        this.waiters.cleanup();
        const info = new MailboxInfo();
        info.size = MailboxInfo.struct.length;
        info.name = this.name;
        info.attributes = this.attributes;
        info.waitingCount = this.waiters.entries.length;
        info.messageCount = this.messageCount;
        info.firstMessage = this.firstMessage;
        MailboxInfo.struct.write(output, info);
        return 0;
    }
}

export class MailboxManager {
    private static readonly resumeReceive = registerStateCallback('mailbox.resumeReceive', (
        {mailbox, output}: {mailbox: Mailbox, output: Stream | null},
    ) => mailbox.hasMessages ? mailbox.receive(output) : undefined);
    private readonly mailboxes: KernelObjectCollection<Mailbox>;

    constructor(private memory: Memory, registry: KernelObjects) {
        this.mailboxes = new KernelObjectCollection(registry, KernelObjectType.Mailbox);
    }

    create(name: string | null, attributes: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if (attributes & ~(THREAD_PRIORITY | MESSAGE_PRIORITY | 0xff)) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        return this.mailboxes.allocate(new Mailbox(this.memory, name.slice(0, 31), attributes));
    }

    delete(id: number, currentPriority: number) {
        const mailbox = this.mailboxes.get(id);
        if (!mailbox) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
        this.mailboxes.remove(id);
        return mailbox.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    send(id: number, address: number, currentPriority: number) {
        const mailbox = this.mailboxes.get(id);
        return mailbox ? mailbox.send(address, currentPriority) : Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
    }

    poll(id: number, output: Stream | null) {
        const mailbox = this.mailboxes.get(id);
        if (!mailbox) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
        if (output && output.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        return mailbox.receive(output);
    }

    receive(thread: Thread, id: number, output: Stream | null, timeout: Stream | null, callbacks: AcceptCallbacks) {
        const mailbox = this.mailboxes.get(id);
        if (!mailbox) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
        if ((output && output.available < 4) || (timeout && timeout.available < 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (mailbox.hasMessages) return mailbox.receive(output);
        return mailbox.waiters.wait(thread, output, timeout, callbacks, {
            resume: MailboxManager.resumeReceive({mailbox, output}),
        });
    }

    cancel(id: number, output: Stream | null, currentPriority: number) {
        const mailbox = this.mailboxes.get(id);
        if (!mailbox) return Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
        mailbox.waiters.cleanup();
        if (output && output.available >= 4) output.writeInt32(mailbox.waiters.entries.length);
        return mailbox.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, currentPriority);
    }

    refer(id: number, output: Stream | null) {
        const mailbox = this.mailboxes.get(id);
        return mailbox ? mailbox.refer(output) : Errors.ERROR_KERNEL_NOT_FOUND_MESSAGE_BOX;
    }

    stop() {
        for (const mailbox of this.mailboxes.list()) mailbox.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
    }
}

registerStatePrototype('Mailbox', Mailbox.prototype);
