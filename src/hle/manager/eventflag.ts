import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../global/struct";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Thread} from "./thread";
import {KernelWaitQueue} from "./waitqueue";

const enum WaitMode {
    Or = 0x01,
    ClearAll = 0x10,
    Clear = 0x20,
}

const WAIT_MODE_MASK = WaitMode.Or | WaitMode.ClearAll | WaitMode.Clear;
const ALLOW_MULTIPLE = 0x200;

class EventFlagInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructUInt32 attributes = 0;
    @StructUInt32 initialPattern = 0;
    @StructUInt32 currentPattern = 0;
    @StructInt32 waitingCount = 0;
}

interface WaitCondition {
    bits: number;
    mode: number;
    output: Stream | null;
}

type EventFlagTimeout = Stream | number | null;

function writeOutput(pointer: Stream | null, value: number) {
    if (pointer && pointer !== Stream.INVALID && pointer.length >= 4) pointer.writeUInt32(value);
}

class EventFlag {
    currentPattern: number;
    readonly waiters = new KernelWaitQueue<WaitCondition>(this, 'sceKernelWaitEventFlag');
    get waitingCount() { return this.waiters.entries.length; }
    get waitOccupied() { return !(this.attributes & ALLOW_MULTIPLE) && this.waitingCount > 0; }

    constructor(readonly name: string, readonly attributes: number, readonly initialPattern: number) {
        this.currentPattern = initialPattern;
    }

    matches(bits: number, mode: number) {
        const intersection = (this.currentPattern & bits) >>> 0;
        return mode & WaitMode.Or ? intersection !== 0 : intersection === bits;
    }

    match(bits: number, mode: number, output: Stream | null) {
        if (!this.matches(bits, mode)) return false;
        writeOutput(output, this.currentPattern);
        if (mode & WaitMode.ClearAll) this.currentPattern = 0;
        else if (mode & WaitMode.Clear) this.currentPattern &= ~bits;
        return true;
    }

    set(bits: number, currentPriority: number) {
        this.currentPattern |= bits;
        this.waiters.cleanup();
        let preempt = false;
        for (const waiter of this.waiters.entries.slice()) {
            const {bits, mode, output} = waiter.value;
            if (!this.match(bits, mode, output)) continue;
            waiter.finish(0);
            if (waiter.thread.priority < currentPriority) preempt = true;
        }
        return preempt;
    }
}

export class EventFlagManager {
    private static readonly waitAfterCallback = registerStateCallback('eventFlag.waitAfterCallback', (
        {manager, thread, id, bits, mode, output, timeout, callbacks}: WaitCondition & {manager: EventFlagManager, thread: Thread,
            id: number, timeout: EventFlagTimeout, callbacks: AcceptCallbacks},
    ) => manager.wait(thread, id, bits, mode, output, timeout, callbacks));
    private static readonly onWaitFinish = registerStateCallback('eventFlag.waitFinish', (
        {flag, output}: {flag: EventFlag, output: Stream | null}, result: number,
    ) => { if (result !== 0) writeOutput(output, flag.currentPattern); });
    private static readonly onWaitResume = registerStateCallback('eventFlag.waitResume', (
        {flag, bits, mode, output}: {flag: EventFlag} & WaitCondition,
    ) => flag.match(bits, mode, output) ? 0 : undefined);
    private readonly flags: KernelObjectCollection<EventFlag>;

    constructor(registry: KernelObjects) {
        this.flags = new KernelObjectCollection(registry, KernelObjectType.EventFlag);
    }

    create(name: string | null, attributes: number, pattern: number) {
        if (name === null) return Errors.ERROR_ERROR;
        if ((attributes & 0x100) || attributes >= 0x300) return Errors.ERROR_KERNEL_ILLEGAL_ATTR;
        return this.flags.allocate(new EventFlag(name.slice(0, 31), attributes, pattern));
    }

    set(id: number, bits: number, currentPriority: number) {
        const flag = this.flags.get(id);
        return flag ? flag.set(bits, currentPriority) : Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
    }

    clear(id: number, keepBits: number) {
        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        flag.currentPattern &= keepBits;
        return 0;
    }

    cancel(id: number, pattern: number, numWaiting: Stream | null, currentPriority: number) {
        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        flag.waiters.cleanup();
        writeOutput(numWaiting, flag.waitingCount);
        flag.currentPattern = pattern;
        return flag.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_CANCELLED, currentPriority);
    }

    delete(id: number, currentPriority: number) {
        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        this.flags.remove(id);
        return flag.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, currentPriority);
    }

    wait(thread: Thread, id: number, bits: number, mode: number, output: Stream | null, timeout: EventFlagTimeout,
         callbacks: AcceptCallbacks, pendingCallbacks = false) {
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (mode & ~WAIT_MODE_MASK) return Errors.ERROR_KERNEL_ILLEGAL_MODE;
        if (!bits) return Errors.ERROR_KERNEL_EVENT_FLAG_ILLEGAL_WAIT_PATTERN;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;

        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        if (pendingCallbacks && flag.matches(bits, mode)) {
            thread.manager.runPendingBeforeWait(thread, EventFlagManager.waitAfterCallback({manager: this, thread, id, bits, mode, output, timeout, callbacks}));
        }
        if (flag.match(bits, mode, output)) return 0;
        flag.waiters.cleanup();
        if (flag.waitOccupied) return Errors.ERROR_KERNEL_EVENT_FLAG_NO_MULTI_PERM;
        if (timeout === Stream.INVALID) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (!pendingCallbacks && (typeof timeout === 'number' ? timeout : timeout?.slice().readUInt32()) === 0) {
            return Errors.ERROR_KERNEL_WAIT_TIMEOUT;
        }
        return flag.waiters.wait(thread, {bits, mode, output}, timeout, callbacks, {
            finish: EventFlagManager.onWaitFinish({flag, output}),
            resume: EventFlagManager.onWaitResume({flag, bits, mode, output}),
        });
    }

    poll(id: number, bits: number, mode: number, output: Stream | null) {
        const clearModes = WaitMode.Clear | WaitMode.ClearAll;
        if ((mode & ~WAIT_MODE_MASK) || (mode & clearModes) === clearModes) return Errors.ERROR_KERNEL_ILLEGAL_MODE;
        if (!bits) return Errors.ERROR_KERNEL_EVENT_FLAG_ILLEGAL_WAIT_PATTERN;
        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        if (flag.match(bits, mode, output)) return 0;
        writeOutput(output, flag.currentPattern);
        flag.waiters.cleanup();
        return flag.waitOccupied ? Errors.ERROR_KERNEL_EVENT_FLAG_NO_MULTI_PERM : Errors.ERROR_KERNEL_EVENT_FLAG_POLL_FAILED;
    }

    refer(id: number, output: Stream | null) {
        const flag = this.flags.get(id);
        if (!flag) return Errors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
        if (!output || output.length < EventFlagInfo.struct.length) return -1;
        if (output.slice().readUInt32() === 0) return 0;
        flag.waiters.cleanup();
        const status = new EventFlagInfo();
        status.size = EventFlagInfo.struct.length;
        status.name = flag.name;
        status.attributes = flag.attributes;
        status.initialPattern = flag.initialPattern;
        status.currentPattern = flag.currentPattern;
        status.waitingCount = flag.waitingCount;
        EventFlagInfo.struct.write(output, status);
        return 0;
    }

    stop() {
        for (const flag of this.flags.list()) flag.waiters.finishAll(Errors.ERROR_KERNEL_WAIT_DELETE, -Infinity, false);
    }
}

registerStatePrototype('EventFlag', EventFlag.prototype);
