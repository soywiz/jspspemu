import { SceKernelErrors } from '../SceKernelErrors';
import {
    AcceptCallbacks,
    Compensate, CpuBreakException,
    DSet,
    logger,
    Microtask, ProgramExitException,
    PromiseFast,
    sprintf,
    WaitingThreadInfo
} from "../../global/utils";
import {waitAsync} from "../../global/async";
import {Integer64} from "../../global/int64";
import {MathUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {MemoryManager, MemoryPartition, OutOfMemoryError} from "./memory";
import type {KernelTlsManager} from "./kernelTls";
import {
    CpuConfig,
    CpuSpecialAddresses,
    CpuState,
    NativeFunction,
    SyscallManager
} from "../../core/cpu/cpu_core";
import {CallbackManager} from "./callback";
import {Memory} from "../../core/memory";
import {InterruptManager} from "../../core/interrupt";
import {AlarmManager} from "./alarm";
import {VTimerManager} from "./vtimer";
import {EmulatorUI} from "../../ui/emulator_ui";
import {CpuExecutor} from "../../core/cpu/cpu_executor";
import {Component} from "../../core/component";
import {LwMutexManager} from "./lwmutex";
import {SemaphoreManager} from "./semaphore";
import {MailboxManager} from "./mailbox";
import {MutexManager} from "./mutex";
import {MessagePipeManager} from "./messagepipe";
import {TlsPoolManager} from "./tls";
import {EventFlagManager} from "./eventflag";
import {KernelClock} from "./kernelclock";
import {KernelObjectCollection, KernelObjectType} from "./kernelobjects";
import {KernelWaitQueue} from "./waitqueue";
import type {Uri} from "./file";
import {Interop} from "./interop";

const console = logger.named('hle.thread');
// Match the dispatcher budget so compiler replies can run between guest slices.
const wasmCompilerSliceMs = 1;

export const enum ThreadEvent {
    Create = 1,
    Start = 2,
    Exit = 4,
    Delete = 8,
    Mask = 15,
}

export const enum ThreadEventTarget {
    All = -1,
    Kernel = -8,
    User = -16,
}

interface ThreadEventHandler {
    name: string;
    target: number;
    mask: number;
    address: number;
    argument: number;
    gp: number;
    active: boolean;
}

export const enum ThreadStatus {
	RUNNING = 1,
	READY = 2,
	WAIT = 4,
	SUSPEND = 8,
	DORMANT = 16,
	DEAD = 32,

	WAITSUSPEND = WAIT | SUSPEND,
}

export const enum ThreadWaitType {
    None = 0,
    Sleep = 1,
    Delay = 2,
    Semaphore = 3,
    ThreadEnd = 9,
}

export const enum PspThreadAttributes {
	None = 0,
	LowFF = 0x000000FF,
	Kernel = 0x00001000,
	Vfpu = 0x00004000, // Enable VFPU access for the thread.
	V0x2000 = 0x2000,
	LowStack = 0x00400000,
	User = 0x80000000, // Start the thread in user mode (done automatically if the thread creating it is in user mode).
	UsbWlan = 0xa0000000, // Thread is part of the USB/WLAN API.
	Vsh = 0xc0000000, // Thread is part of the VSH API.
	//ScratchRamEnable = 0x00008000, // Allow using scratchpad memory for a thread, NOT USABLE ON V1.0
	NoFillStack = 0x00100000, // Disables filling the stack with 0xFF on creation
	ClearStack = 0x00200000, // Clear the stack when the thread is deleted
	UserErase = 0x78800000,
	UserMask = LowFF | Vfpu | User | UserErase | NoFillStack | ClearStack | V0x2000 | LowStack,
}

interface CallbackFrame {
    state: CpuState;
    running: boolean;
    info: WaitingThreadInfo<any> | null;
    name: string | null;
    object: unknown;
    promise: PromiseFast<any> | null;
    acceptsCallbacks: boolean;
    onReturn: (result: number, resultHigh: number) => void;
}

interface StackFrame {
    partition: MemoryPartition;
    pc: number;
    sp: number;
    ra: number;
}

export class Thread {
    private static readonly sleepAfterCallback = registerStateCallback('thread.sleepAfterCallback', (thread: Thread) => thread.wakeupSleepAsync(AcceptCallbacks.YES));
    private static readonly cancelSleep = registerStateCallback('thread.cancelSleep', (thread: Thread) => {
        thread.wakeupPromise = null;
        thread.wakeupFunc = null;
    });
    private static readonly finishDelay = registerStateCallback('thread.finishDelay', (
        {thread, promise, resolve, result}: {thread: Thread, promise: PromiseFast<number | Integer64>,
            resolve: (value: number | Integer64) => void, result: number | Integer64},
    ) => {
        thread.completeWait(promise, result);
        resolve(result);
    });
    private static readonly finishPromiseWait = registerStateCallback('thread.finishPromiseWait', (
        {thread, promise, startTime}: {thread: Thread, promise: PromiseFast<any>, startTime?: number}, result: unknown,
    ) => thread.completeWait(promise, result, startTime));
    private static readonly finishDeviceWork = registerStateCallback('thread.finishDeviceWork', (
        {thread, promise, resolve, complete}: {thread: Thread, promise: PromiseFast<number>, resolve: (value: number) => void, complete: () => number},
    ) => {
        const result = complete();
        thread.completeWait(promise, result);
        resolve(result);
    });
    private static readonly cancelDeviceWork = registerStateCallback('thread.cancelDeviceWork', (
        {stopTimer, cancel}: {stopTimer: () => void, cancel?: () => void},
    ) => {
        stopTimer();
        cancel?.();
    });
    private static readonly beginDeviceWork = registerStateCallback('thread.beginDeviceWork', (
        {thread, name, deviceTime, complete, cancel}: {thread: Thread, name: string, deviceTime: number, complete: () => number, cancel?: () => void},
    ) => {
        let resolve!: (value: number) => void;
        const promise = new PromiseFast<number>(finish => { resolve = finish; });
        const stopTimer = thread.manager.clock.schedule(deviceTime, Thread.finishDeviceWork({thread, promise, resolve, complete}));
        thread.suspendUntilDone(new WaitingThreadInfo(name, null, promise, AcceptCallbacks.NO, Compensate.NO,
            Thread.cancelDeviceWork({stopTimer, cancel})));
    });
    id: number = 0;
    workingDirectory?: Uri;
	initialPriority: number = 10;
	entryPoint: number = 0;
	priority: number = 10;
    readyOrder = 0;
	//exitStatus: number = 0x800201a2;
	exitStatus: number = SceKernelErrors.ERROR_KERNEL_THREAD_ALREADY_DORMANT;
    onExit?: (status: number) => void;
    kernelEntry?: () => void;
    private busyWork?: {remaining: number, rotateWhenDone: boolean, done?: () => void, cancel?: () => void};
    running: boolean = false;
    suspended = false;
    hasWaited = false;
    runMicroseconds = 0;
    releaseCount = 0;
    hasArmedDelay = false;
    private waitTimeoutPhase = 0;
	stackPartition: MemoryPartition;
    get isKernelMode() { return (this.attributes & PspThreadAttributes.Kernel) !== 0; }
    get isUsbWlanMode() { return (this.attributes >>> 29) === (PspThreadAttributes.UsbWlan >>> 29); }
	preemptionCount: number = 0;
	info: WaitingThreadInfo<any>|null = null;
	waitingName: string|null = null;
	waitingObject: any = null;
	waitingPromise: PromiseFast<any>|null = null;
	private readonly exitWaiters = new KernelWaitQueue<void>(this, 'sceKernelWaitThreadEnd');
	acceptingCallbacks = false;
    pendingWaitCallback = false;

    private callbackFrames: CallbackFrame[] = [];
    private readonly extendedStackFrames: StackFrame[] = [];
    get inCallback() { return this.callbackFrames.length > 0; }
    get active() { return this.manager.threads.has(this); }
    get status() {
        if (!this.active) return ThreadStatus.DORMANT;
        if (this.suspended) return this.running ? ThreadStatus.SUSPEND : ThreadStatus.WAITSUSPEND;
        if (!this.running) return ThreadStatus.WAIT;
        return this.manager.current === this ? ThreadStatus.RUNNING : ThreadStatus.READY;
    }

    get waitType() {
        switch (this.waitingName) {
            case 'sceKernelSleepThread': return ThreadWaitType.Sleep;
            case 'sceKernelDelayThread': return ThreadWaitType.Delay;
            case 'sceKernelWaitSema': return ThreadWaitType.Semaphore;
            case 'sceKernelWaitThreadEnd': return ThreadWaitType.ThreadEnd;
            default: return ThreadWaitType.None;
        }
    }

    get waitId() {
        switch (this.waitType) {
            case ThreadWaitType.Delay: return this.id;
            case ThreadWaitType.Semaphore: return this.manager.semaphores.idOf(this.waitingObject);
            case ThreadWaitType.ThreadEnd: return (this.waitingObject as Thread).id;
            default: return 0;
        }
    }

	constructor(public name: string, public manager: ThreadManager, partition: MemoryPartition, public state: CpuState, stackSize: number, public attributes: PspThreadAttributes) {
        this.state.thread = this;
		this.stackPartition = (attributes & PspThreadAttributes.LowStack)
			? partition.allocateLow(stackSize, name + '-stack', 0x100)
			: partition.allocateHigh(stackSize, name + '-stack', 0x100);
		if (!(attributes & PspThreadAttributes.NoFillStack)) {
			this.state.memory.memset(this.stackPartition.low, 0xFF, this.stackPartition.size);
		}
	}

	delete() {
        this.manager.dispatchThreadEvent(this, ThreadEvent.Delete, this.manager.current?.state ?? this.state);
        this.manager.deleteThreadCallbacks(this);
        this.manager.kernelTls?.releaseOwnedBy(this, this.manager.current?.state ?? this.state);
		if (this.attributes & PspThreadAttributes.ClearStack) {
			this.state.memory.memset(this.stackPartition.low, 0, this.stackPartition.size);
		}
        this.manager.memoryManager.forgetStackBlock(this.stackPartition);
		this.stackPartition.deallocate();
	}

    waitEnd(waiter: Thread, timeout: Stream | null, callbacks: AcceptCallbacks) {
        return this.exitWaiters.wait(waiter, undefined, timeout, callbacks);
	}

    shortWaitDeadlinePassed(microseconds: number) {
        // On PSP the clock can tick between reading the deadline and setting the alarm.
        this.waitTimeoutPhase += microseconds === 0 ? 85 : 50;
        if (this.waitTimeoutPhase < 100) return false;
        this.waitTimeoutPhase -= 100;
        return true;
    }

	private wakeupCount: number = 0;
    get pendingWakeups() { return this.wakeupCount; }
	private wakeupPromise: PromiseFast<number>|null = null;
	private wakeupFunc: ((result: number) => void) | null = null;

	private getWakeupPromise() {
		if (!this.wakeupPromise) {
			this.wakeupPromise = new PromiseFast<number>((resolve, reject) => {
				this.wakeupFunc = resolve;
			});
		}
		return this.wakeupPromise;
	}

	wakeupSleepAsync(callbacks: AcceptCallbacks) {
        if (this.wakeupCount > 0) {
            if (callbacks === AcceptCallbacks.YES) this.manager.runPendingBeforeWait(this, Thread.sleepAfterCallback(this));
            this.wakeupCount--;
            return 0;
        }
        return new WaitingThreadInfo('sceKernelSleepThread', this, this.getWakeupPromise(), callbacks, Compensate.NO, Thread.cancelSleep(this));
	}

	wakeup() {
        if (!this.wakeupFunc) {
            this.wakeupCount++;
            return false;
        }
        this.completeWait(this.wakeupPromise!, 0);
        this.wakeupFunc(0);
        this.wakeupPromise = null;
        this.wakeupFunc = null;
        return true;
	}

    cancelWakeup() {
        const previous = this.wakeupCount;
        this.wakeupCount = 0;
        return previous;
    }

    delayThread(microseconds: number, callbacks: AcceptCallbacks, result?: number) {
        const wait = this.scheduleDelay('sceKernelDelayThread', microseconds, callbacks, result ?? 0);
        if (result !== undefined) wait.resultOnRelease = result;
        return wait;
    }

    delay(microseconds: number, callbacks: AcceptCallbacks): WaitingThreadInfo<number>;
    delay<T extends number | Integer64>(microseconds: number, callbacks: AcceptCallbacks, result: T): WaitingThreadInfo<T>;
    delay(microseconds: number, callbacks: AcceptCallbacks, result: number | Integer64 = 0) {
        return this.scheduleDelay('HLE delay', microseconds, callbacks, result).asInternal();
    }

    private scheduleDelay<T extends number | Integer64>(name: string, microseconds: number, callbacks: AcceptCallbacks, result: T): WaitingThreadInfo<T>;
    private scheduleDelay(name: string, microseconds: number, callbacks: AcceptCallbacks, result: number | Integer64) {
        const delay = Math.max(microseconds, 200) + 10;
        let resolve!: (value: number | Integer64) => void;
        const promise = new PromiseFast<number | Integer64>(finish => { resolve = finish; });
        const cancel = this.manager.clock.schedule(delay, Thread.finishDelay({thread: this, promise, resolve, result}));
        return new WaitingThreadInfo(name, this, promise, callbacks, Compensate.NO, cancel);
    }

	accumulatedMicroseconds = 0;
	async delayMicrosecondsAsync(delayMicroseconds: number, allowCompensating = false) {
		//console.error(delayMicroseconds, this.accumulatedMicroseconds);
		//return waitAsync(delayMicroseconds / 1000).thenFast(() => 0);


		this.accumulatedMicroseconds = Math.min(this.accumulatedMicroseconds, 50000); // Don't accumulate more than 50ms

		if (allowCompensating) {
			//debugger;
            const subtractAccumulatedMicroseconds = Math.min(delayMicroseconds, this.accumulatedMicroseconds);
            delayMicroseconds -= subtractAccumulatedMicroseconds;
			this.accumulatedMicroseconds -= subtractAccumulatedMicroseconds;
		}

		//console.error(delayMicroseconds, this.accumulatedMicroseconds, subtractAccumulatedMicroseconds);

		if (delayMicroseconds <= 0.00001) {
			//console.error('none!');
			//return PromiseFast.resolve(0);
		}

        const start = performance.now();
        await waitAsync(delayMicroseconds / 1000)
        const end = performance.now();
        const elapsedmicroseconds = (end - start) * 1000;

        this.accumulatedMicroseconds += ((elapsedmicroseconds - delayMicroseconds) | 0);

        return 0;
	}

	suspend() {
		//console.log(`suspended ${this.name}`);
        this.running = false;
        this.manager.eventOcurred();
	}

	suspendUntilDone(info: WaitingThreadInfo<any>) {
		this.info = info;
		this.waitingName = info.name;
		this.waitingObject = info.object;
		this.acceptingCallbacks = (info.callbacks == AcceptCallbacks.YES);
		this._suspendUntilPromiseDone(PromiseFast.ensure(info.promise), info.compensate);
        if (this.manager.hasPendingCallback(this)) this.prepareWaitCallback(false);
	}

	suspendUntilPromiseDone(promise: PromiseFast<any>, info: NativeFunction) {
		//this.waitingName = sprintf('%s:0x%08X (PromiseFast)', info.name, info.nid);
		this.waitingName = `${info.name}:0x${info.nid.toString(16)} (PromiseFast)`
		this.waitingObject = info
		this._suspendUntilPromiseDone(promise, Compensate.NO)
	}

	_suspendUntilPromiseDone(promise: PromiseFast<any>, compensate: Compensate) {
        let startTime: number = 0
		if (compensate == Compensate.YES) {
			startTime = performance.now();
		}

		this.waitingPromise = promise;
		this.hasWaited = true;
        this.releaseCount = (this.releaseCount ?? 0) + 1;

		this.suspend();

		//console.log(promise);

        promise.thenFast(Thread.finishPromiseWait({thread: this, promise, startTime: compensate === Compensate.YES ? startTime : undefined}));
    }

    completeWait(promise: PromiseFast<any>, result: any, startTime?: number) {
        if (this.waitingPromise !== promise) {
            const frame = this.callbackFrames.find(frame => frame.promise === promise);
            if (!frame) return;
            frame.info = frame.name = frame.object = frame.promise = null;
            frame.acceptsCallbacks = false;
            frame.running = true;
            this.setWaitResult(frame.state, result);
            return;
        }
        this.info = this.waitingPromise = this.waitingName = this.waitingObject = null;
        this.acceptingCallbacks = false;
        this.setWaitResult(this.state, result);
        if (startTime !== undefined) this.accumulatedMicroseconds += (performance.now() - startTime) * 1000;
        this.resume();
    }

    private setWaitResult(state: CpuState, result: any) {
        if (result === undefined) return;
        if (result instanceof Integer64) {
            state.V0 = result.low;
            state.V1 = result.high;
        } else {
            state.V0 = result;
        }
    }

    isWaitingOn(object: unknown) {
        return this.waitingObject === object || this.callbackFrames.some(frame => frame.object === object);
    }

    releaseWait() {
        const promise = this.waitingPromise;
        const info = this.info;
        if (!promise || !info || info.internal) return false;
        if (info.release?.()) return true;
        info.cancel?.();
        this.completeWait(promise, info.resultOnRelease ?? SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED);
        return true;
    }

    prepareWaitCallback(addToReadyQueue: boolean) {
        if (!this.acceptingCallbacks || this.pendingWaitCallback) return;
        this.pendingWaitCallback = true;
        if (addToReadyQueue) this.readyOrder = this.manager.nextReadyOrder();
        this.info?.pause?.();
    }

    cancelWaitCallback() {
        if (!this.pendingWaitCallback) return;
        this.pendingWaitCallback = false;
        this.info?.resume?.();
    }

    beginCallback(address: number, args: number[], onReturn: (result: number, resultHigh: number) => void) {
        this.pendingWaitCallback = false;
        this.manager.clock.advance(2400);
        this.callbackFrames.push({
            state: this.state, running: this.running, info: this.info,
            name: this.waitingName, object: this.waitingObject, promise: this.waitingPromise,
            acceptsCallbacks: this.acceptingCallbacks, onReturn,
        });
        this.info?.pause?.();
        this.state = this.state.clone();
        this.state.thread = this;
        this.state.setPC(address);
        this.state.RA = CpuSpecialAddresses.EXIT_CALLBACK;
        for (let i = 0; i < args.length; i++) this.state.setGPR(4 + i, args[i]);
        this.info = this.waitingName = this.waitingObject = this.waitingPromise = null;
        this.acceptingCallbacks = false;
        this.running = true;
    }

    returnFromCallback(result: number) {
        const frame = this.callbackFrames.pop();
        if (!frame) throw new Error('Callback returned without a saved thread state');
        const resultHigh = this.state.V1;
        this.state = frame.state;
        this.running = frame.running;
        this.info = frame.info;
        this.waitingName = frame.name;
        this.waitingObject = frame.object;
        this.waitingPromise = frame.promise;
        this.acceptingCallbacks = frame.acceptsCallbacks;
        this.info?.resume?.();
        frame.onReturn(result, resultHigh);
    }

    resume() {
        if (!this.running) this.readyOrder = this.manager.nextReadyOrder();
        this.running = true;
        this.manager.eventOcurred();
    }

    rescheduleAfterWake(result: number | boolean, returnValue = 0) {
        if (typeof result === 'number') return result;
        if (result && this.state.IC && this.manager.dispatchEnabled && !this.state.insideInterrupt) {
            this.state.V0 = returnValue;
            this.state.throwEndCycles();
        }
        return returnValue;
    }

    runKernelWork(microseconds: number, result: number, rotateWhenDone = true) {
        if (!this.state.IC || !this.manager.dispatchEnabled || this.state.insideInterrupt) {
            this.manager.clock.advanceMicroseconds(microseconds);
            return result;
        }
        this.busyWork = {remaining: microseconds, rotateWhenDone};
        this.state.V0 = result;
        return this.state.throwEndCycles();
    }

    runDeviceWork(name: string, cpuTime: number, deviceTime: number, complete: () => number, cancel?: () => void) {
        this.busyWork = {remaining: cpuTime, rotateWhenDone: false, cancel,
            done: Thread.beginDeviceWork({thread: this, name, deviceTime, complete, cancel})};
        return this.state.throwEndCycles();
    }

    ownsStack(partition: MemoryPartition) {
        return this.stackPartition === partition || this.extendedStackFrames.some(frame => frame.partition === partition);
    }

    get hasActiveKernelStack() {
        return this.isKernelMode || this.stackPartition.parent === this.manager.memoryManager.kernelPartition;
    }

    getStackPointerDistance(stackPointer: number) {
        return Math.abs(stackPointer - this.stackPartition.low);
    }

    getStackFreeSize() {
        const {low, high} = this.stackPartition;
        const start = low + 0x10;
        let address = start;
        while (address < high && this.state.memory.lbu(address) === 0xff) address++;
        return address - start;
    }

    extendStack(size: number, entry: number, argument: number, partition = this.manager.memoryManager.stackPartition) {
        const state = this.state;
        if (state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (size < 0x200) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_STACK_SIZE;
        if (entry & 3 || !state.memory.isValidAddress(entry)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD_ENTRY_ADDR;

        let stack: MemoryPartition;
        try {
            stack = partition.allocateHigh(MathUtils.nextAligned(size, 0x100), this.name + '-extended-stack', 0x100);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        state.memory.memset(stack.low, 0xff, stack.size);
        state.memory.sw(stack.low, this.id);
        this.extendedStackFrames.push({partition: this.stackPartition, pc: state.PC, sp: state.SP, ra: state.RA});
        this.stackPartition = stack;

        return state.continueAfterSyscall(() => {
            state.setPC(entry);
            state.SP = stack.high - 0x10;
            state.RA = CpuSpecialAddresses.EXIT_EXTENDED_STACK;
            state.setGPR(4, argument);
        });
    }

    private releaseExtendedStack() {
        const frame = this.extendedStackFrames.pop();
        if (!frame) throw new Error('Extended stack returned without a saved stack');
        this.manager.memoryManager.forgetStackBlock(this.stackPartition);
        this.stackPartition.deallocate();
        this.stackPartition = frame.partition;
        return frame;
    }

    returnFromExtendedStack() {
        const frame = this.releaseExtendedStack();
        this.state.setPC(frame.pc);
        this.state.SP = frame.sp;
        this.state.RA = frame.ra;
    }

    prepareStart(size: number, source: number) {
        const memory = this.state.memory;
        const stack = this.stackPartition;
        const length = source ? size : 0;
        const kernelFrame = stack.high - 0x100;
        const argument = kernelFrame - Math.ceil(length / 16) * 16;
        const stackPointer = argument - 0x40;
        if (size < 0 || source < 0 || stackPointer < stack.low + 0x10 || (length &&
            (!memory.isValidAddress(source) || memory.availableAfterAddress(source) < length))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }

        this.exitStatus = SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_DORMANT;
        this.hasWaited = false;
        this.runMicroseconds = 0;
        this.releaseCount = 0;
        this.hasArmedDelay = false;
        this.waitTimeoutPhase = 0;
        this.state.resetThreadRegisters();
        this.state.setPC(this.entryPoint);
        this.state.setRA(CpuSpecialAddresses.EXIT_THREAD);
        if (!(this.attributes & PspThreadAttributes.NoFillStack)) memory.memset(stack.low, 0xff, stack.size);
        if (length) memory.copy(source, argument, length);
        this.state.setGPR(4, length);
        this.state.setGPR(5, length ? argument : 0);
        this.state.SP = this.state.FP = stackPointer;
        this.state.K0 = kernelFrame;
        memory.memset(kernelFrame, 0, 0x100);
        memory.sw(kernelFrame + 0xc0, this.id);
        memory.sw(kernelFrame + 0xc8, stack.low);
        memory.sw(kernelFrame + 0xf8, 0xffffffff);
        memory.sw(kernelFrame + 0xfc, 0xffffffff);
        memory.sw(stack.low, this.id);
        return 0;
    }

    private startEventPending?: boolean;

    start() {
		this.startEventPending = this.id !== 0;
		this.readyOrder = this.manager.nextReadyOrder();
		this.running = true;
		console.debug('starting thread ', this.name);
		this.manager.threads.add(this);
		this.manager.eventOcurred();
    }

    exit(status: number, reason: string): never {
        this.manager.clock.advance(3300);
        this.finish(status, reason);
        return this.state.throwEndCycles();
    }

    finish(status: number, reason: string) {
        this.exitStatus = status < 0 ? SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT : status;
        this.stop(reason);
    }

    stop(reason: string) {
        if (this.active) this.manager.dispatchThreadEvent(this, ThreadEvent.Exit, this.manager.current?.state ?? this.state);
        this.startEventPending = false;
        this.kernelEntry = undefined;
        this.workingDirectory = undefined;
        this.info?.cancel?.();
        for (const frame of this.callbackFrames) frame.info?.cancel?.();
        if (this.callbackFrames.length) this.state = this.callbackFrames[0].state;
        this.callbackFrames.length = 0;
        while (this.extendedStackFrames.length) this.releaseExtendedStack();
		this.running = false;
		this.suspended = false;
		this.info = null;
		this.waitingPromise = null;
		this.waitingName = null;
		this.waitingObject = null;
		this.acceptingCallbacks = false;
		this.pendingWaitCallback = false;
        this.wakeupCount = 0;
        this.wakeupPromise = null;
        this.wakeupFunc = null;
		this.busyWork?.cancel?.();
		this.busyWork = undefined;
		this.manager.mutexes.releaseOwnedBy(this);
		this.manager.tlsPools.releaseOwnedBy(this);
		this.exitWaiters.finishAll(this.exitStatus, this.priority);
		//debugger;
		console.debug('stopping thread ', this.name, 'reason:', reason);
		this.manager.threads.delete(this);
		const onExit = this.onExit;
		this.onExit = undefined;
		onExit?.(this.exitStatus);
		this.manager.eventOcurred();
    }

	runStep() {
        if (this.manager.current !== this) {
            this.manager.switchTo(this);
            this.state.clearLoadLink();
        }
		this.preemptionCount++;
        // Count guest work only. A syscall ending the slice can unwind via CpuBreakException.
        const clock = this.manager.clock;
        const start = clock.microseconds;
        try {
            this.runSlice();
        } finally {
            // Snapshots made before run accounting have no counters.
            this.runMicroseconds = (this.runMicroseconds ?? 0) + (clock.microseconds - start);
        }
    }

    private runSlice() {
        if (this.startEventPending) {
            this.startEventPending = false;
            this.manager.dispatchThreadEvent(this, ThreadEvent.Start, this.state);
        }
        const work = this.busyWork;
        if (work) {
            // Keep the caller ready at its current priority while timers can wake better threads.
            work.remaining = this.manager.clock.advanceBusyWork(work.remaining);
            if (work.remaining === 0) {
                this.busyWork = undefined;
                work.done?.();
                if (work.rotateWhenDone) this.manager.rotateReadyQueue(this, this.priority);
            }
            return;
        }
        if (this.kernelEntry) {
            this.kernelEntry();
            return;
        }
        const sliceMs = this.state.icache.blocks?.hasCompilerWork ? wasmCompilerSliceMs : 4;
        CpuExecutor.executeAtPC(this.state, performance.now() + sliceMs);
    }
}

registerStatePrototype('Thread', Thread.prototype);

export interface PriorityExceptionHandler { address: number; priority: number; }

export class ThreadManager implements Component {
    readonly threadUids: KernelObjectCollection<Thread>;
    private threadEventHandlers?: KernelObjectCollection<ThreadEventHandler>;
    private static readonly eventInterop = new Interop();
    readonly clock: KernelClock;
    readonly lwMutexes: LwMutexManager;
    readonly mutexes: MutexManager;
    readonly mailboxes: MailboxManager;
    readonly messagePipes: MessagePipeManager;
    readonly tlsPools: TlsPoolManager;
    kernelTls?: KernelTlsManager;
    defaultExceptionHandlers?: number[];
    priorityExceptionHandlers?: Partial<Record<number, PriorityExceptionHandler[]>>;
    readonly semaphores: SemaphoreManager;
    readonly eventFlags: EventFlagManager;
    exitWhenThreadsFinish = false;
    threads: DSet<Thread> = new DSet<Thread>();
	dispatchEnabled = true;
    // The host microtask queue survives a guest rewind. Keep its membership
    // outside snapshots, including old ones that still contain "enqueued".
    private static readonly scheduled = new WeakSet<ThreadManager>();
	running: boolean = false;
	exitPromise: PromiseFast<number>;
    // @ts-ignore
	exitResolve: (errorCode: number) => void;
    // @ts-ignore
	current: Thread;
	private rootCpuState: CpuState;
    private readyOrder = 0;
    private startHandoff?: Thread;
    private pendingResume?: {thread: Thread; readyOrder: number; interruptSequence: number};
    readonly alarms: AlarmManager;
    readonly vtimers: VTimerManager;
    private interruptIdleThread?: Thread;
    private idleSince?: number;
    private vfpuOwner?: number;

    get defaultExceptionHandler() {
        const header = this.defaultExceptionHandlers?.[0];
        return header === undefined ? 0 : (header + 8) >>> 0;
    }

    exceptionHandlerFor(code: number) {
        const head = this.priorityExceptionHandlers?.[code]?.[0];
        return head ? (head.address + 8) >>> 0 : this.defaultExceptionHandler;
    }

    private static newCounters() {
        return {idleMicroseconds: 0, idleWakes: 0, threadSwitches: 0, vfpuSwitches: 0};
    }

    // StateBindings needs the same anchor whether or not an idle interval
    // happened to finish before the game was bound to this launch.
    private counters = ThreadManager.newCounters();

    // Older save states predate system-wide accounting.
    get systemCounters() {
        return this.counters ??= ThreadManager.newCounters();
    }

    switchTo(thread: Thread) {
        if (this.current) {
            this.clock.advance(1150);
            this.systemCounters.threadSwitches++;
        }
        if (thread.attributes & PspThreadAttributes.Vfpu) {
            if (this.vfpuOwner !== undefined && this.vfpuOwner !== thread.id) this.systemCounters.vfpuSwitches++;
            this.vfpuOwner = thread.id;
        }
        this.current = thread;
    }

    nextReadyOrder() { return this.readyOrder++; }

    get threadEvents() {
        return this.threadEventHandlers ??= new KernelObjectCollection(this.memoryManager.kernelObjects, KernelObjectType.ThreadEventHandler);
    }

    dispatchThreadEvent(thread: Thread, event: ThreadEvent, state: CpuState) {
        const collection = this.threadEventHandlers;
        if (!collection || !this.running || this.threadUids.get(thread.id) !== thread) return;
        const category = thread.isKernelMode ? ThreadEventTarget.Kernel : ThreadEventTarget.User;
        const handlers = Array.from(collection.entries());
        const canDispatch = this.dispatchEnabled;
        this.dispatchEnabled = false;
        try {
            for (const target of [thread.id, category, ThreadEventTarget.All]) {
                for (const [id, handler] of handlers) {
                    if (target !== handler.target || !handler.active || (handler.mask & event) === 0 || !collection.has(id)) continue;
                    const result = ThreadManager.eventInterop.execute(state, handler.address, [event, thread.id, handler.argument], handler.gp);
                    if (result !== 0) handler.active = false;
                }
            }
        } finally {
            this.dispatchEnabled = canDispatch;
        }
    }

    get instructionCache() { return this.rootCpuState.icache; }

    revalidateCodeAfterRestore() {
        this.instructionCache.invalidateChangedCode();
    }

    invalidateGuestCode(low: number, high: number) { this.instructionCache.invalidateRange(low, high); }

    handoffToStartedThread(thread: Thread) { this.startHandoff = thread; }

    hasPreemptingWork(current: Thread, includePeers = false) {
        if (this.clock.deadlineReached) return true;
        const priority = current.priority;
        for (const thread of this.threads.elements) {
            if (thread === current || thread.suspended) continue;
            if (thread.priority < priority || (includePeers && thread.priority === priority)) {
                if (thread.running || (thread.acceptingCallbacks && this.callbackManager.hasPendingFor(thread))) return true;
            }
        }
        return false;
    }

    // Keep the CPU slice if rotating our own queue would just pick us again.
    // Check deferred work and the GE mailbox normally polled by the scheduler.
    needsRotation(current: Thread) {
        return this.hasPreemptingWork(current, true) || !!this.startHandoff || current.pendingWaitCallback ||
            this.callbackManager.hasDeferredCallbacks || this.interruptManager.pollPending();
    }

    rotateReadyQueue(current: Thread, priority: number) {
        let first: Thread | undefined;
        for (const candidate of this.threads.elements) {
            if (candidate === current || !candidate.running || candidate.suspended || candidate.priority !== priority) continue;
            if (!first || candidate.readyOrder < first.readyOrder) first = candidate;
        }
        if (first) (current.priority === priority ? current : first).readyOrder = this.nextReadyOrder();
    }

	constructor(
	    private memory: Memory,
        private interruptManager: InterruptManager,
        private callbackManager: CallbackManager,
        readonly memoryManager: MemoryManager,
        private syscallManager: SyscallManager,
        private cpuConfig: CpuConfig,
        followHostTime = false,
    ) {
        this.clock = new KernelClock(() => this.eventOcurred(), followHostTime);
		const registry = memoryManager.kernelObjects;
		this.threadUids = new KernelObjectCollection(registry, KernelObjectType.Thread);
		this.alarms = new AlarmManager(this.clock, interruptManager, registry);
		this.vtimers = new VTimerManager(this.clock, interruptManager, registry);
		this.lwMutexes = new LwMutexManager(memory, registry);
		this.mutexes = new MutexManager(registry);
		this.mailboxes = new MailboxManager(memory, registry);
		this.messagePipes = new MessagePipeManager(memory, memoryManager, registry);
		this.semaphores = new SemaphoreManager(registry);
		this.eventFlags = new EventFlagManager(registry);
		this.tlsPools = new TlsPoolManager(memory, memoryManager);
		this.rootCpuState = new CpuState(this.memory, this.syscallManager, this.cpuConfig);
		this.rootCpuState.resetThreadRegisters();
		this.exitPromise = new PromiseFast((resolve, reject) => {
			this.exitResolve = resolve;
		});
		this.interruptManager.event.add(this.eventOcurred);
		this.interruptManager.stateForInterrupt = () => {
			if (this.current?.running && !this.current.suspended) return this.current.state;
			// The scheduler's idle stack belongs in kernel RAM, even if a game fills user RAM.
			if (!this.interruptIdleThread) {
				this.interruptIdleThread = this.create('idle', 0, 0x7f, 0x1000, 0, this.memoryManager.kernelPartition);
			}
			return this.interruptIdleThread.state;
		};
    }

	create(name: string, entryPoint: number, initialPriority: number, stackSize: number = 0x1000, attributes: PspThreadAttributes = 0,
           stackPartition = this.memoryManager.stackPartition) {
        const thread = new Thread(name, this, stackPartition, this.rootCpuState.clone(), stackSize, attributes);
        thread.entryPoint = entryPoint;
        thread.state.setPC(entryPoint);
        thread.state.setRA(CpuSpecialAddresses.EXIT_THREAD);
		thread.state.SP = thread.stackPartition.high;
		thread.initialPriority = initialPriority;
		thread.priority = initialPriority;
		if ((thread.stackPartition.high & 0xFF) != 0) throw (new Error("Stack not aligned"));

        return thread;
    }

	eventOcurred() {
        if (!this.running || ThreadManager.scheduled.has(this)) return;
        ThreadManager.scheduled.add(this);
        Microtask.queue(() => this.eventOcurredCallback());
    }

    frame() {
	    //this.eventOcurred()
    }

    //get runningThreads() { return this.threads.filter(thread => thread.running); }

    deleteThreadCallbacks(thread: Thread) {
        this.callbackManager.removeForThread(thread);
    }

    hasPendingCallback(thread: Thread) { return this.callbackManager.hasPendingFor(thread); }

    runPendingBeforeWait(thread: Thread, wait: () => number | WaitingThreadInfo<number>) {
        this.callbackManager.runPendingBeforeWait(thread, wait);
    }

    // Independent host operations can pause dispatch without serializing their pauses.
    private static readonly dispatchPauses = new WeakMap<ThreadManager, Set<symbol>>();
    pauseForSnapshot() {
        const pause = Symbol();
        let pauses = ThreadManager.dispatchPauses.get(this);
        if (!pauses) ThreadManager.dispatchPauses.set(this, pauses = new Set());
        pauses.add(pause);
        return () => {
            if (!pauses.delete(pause) || pauses.size) return;
            ThreadManager.dispatchPauses.delete(this);
            this.eventOcurred();
        };
    }

    private hostPending = false;

    // Host GPU readback can be asynchronous even when the guest syscall completes
    // immediately. Resume the caller without yielding its turn to an equal-priority thread.
    waitForHost(thread: Thread, completion: PromiseFast<number>,
                fallback?: {waiting: WaitingThreadInfo<number>; needsGuest: PromiseFast<void>}): never {
        let hostPending = this.hostPending = true;
        completion.thenFast(value => {
            if (!hostPending) return;
            thread.state.V0 = value;
            hostPending = this.hostPending = false;
            this.eventOcurred();
        });
        fallback?.needsGuest.thenFast(() => {
            if (!hostPending) return;
            hostPending = this.hostPending = false;
            thread.suspendUntilDone(fallback.waiting);
            this.eventOcurred();
        });
        return thread.state.throwEndCycles(true);
    }

	eventOcurredCallback() {
        ThreadManager.scheduled.delete(this);
        if (!this.running || ThreadManager.dispatchPauses.has(this)) return;
        this.clock.leaveIdle();
        if (this.idleSince !== undefined) {
            const elapsed = this.clock.microseconds - this.idleSince;
            if (elapsed > 0) {
                this.systemCounters.idleMicroseconds += elapsed;
                this.systemCounters.idleWakes++;
            }
            this.idleSince = undefined;
        }
        const start = window.performance.now();
        if (this.clock.waitForPlayback(start)) return;

        while (!this.hostPending) {
			if (this.threads.elements.length > 0) {
				this.interruptManager.execute(this.threads.elements[0].state);
			}

            const canDispatch = this.dispatchEnabled && this.interruptManager.enabled;
            if (this.interruptManager.enabled && this.clock.runDue()) {
                // Deliver the wake's promise before choosing the next runnable thread.
                this.pendingResume = undefined;
                this.eventOcurred();
                return;
            }
            const schedulable = canDispatch ? this.threads.elements : [this.current];
            let next: Thread | undefined;
            if (canDispatch && this.startHandoff) {
                const started = this.startHandoff;
                this.startHandoff = undefined;
                if (started.running && !started.suspended) next = started;
            }
            const resume = this.pendingResume;
            this.pendingResume = undefined;
            // Resume the caller when execution paused without a request to reschedule.
            if (!next && resume && resume.readyOrder === this.readyOrder && resume.interruptSequence === this.interruptManager.interruptSequence &&
                resume.thread.active && resume.thread.running && !resume.thread.suspended) {
                next = resume.thread;
            }
            if (!next) {
                for (const thread of schedulable) {
                    if (!thread || thread.suspended || (!thread.running && !(canDispatch && thread.acceptingCallbacks && this.callbackManager.hasPendingFor(thread)))) continue;
                    if (!next || thread.priority < next.priority ||
                        (thread.priority === next.priority && thread.readyOrder < next.readyOrder)) next = thread;
                }
            }
            if (!next) break;

            try {
                if (!next.running || next.pendingWaitCallback) this.callbackManager.beginPending(next, next.running);
                this.callbackManager.executeLaterPendingWithinThread(next);
                if (this.runThreadStep(next)) {
                    this.pendingResume = {thread: next, readyOrder: this.readyOrder, interruptSequence: this.interruptManager.interruptSequence};
                }
            } catch (e) {
                if (ProgramExitException.is(e)) {
                    console.error("Stopping game due to error", e);
                    this.exitGame(-1);
                    return;
                }
                throw e;
            }

            const elapsed = window.performance.now() - start;
            // Return to the browser queue sooner while the compiler worker
            // has code to deliver and the CPU can still be interpreting it.
            if (elapsed >= 8 || (elapsed >= wasmCompilerSliceMs && this.rootCpuState.icache.blocks?.hasCompilerWork)) {
                this.eventOcurred();
                Microtask.yieldToHost();
                return;
			}
        }
        if (this.hostPending) return;
        if (this.exitWhenThreadsFinish && !this.threads.elements.length) this.exitGame();
        else {
            this.idleSince = this.clock.microseconds;
            this.clock.idle();
        }
    }

	private runThreadStep(thread: Thread) {
		try {
			do {
				thread.runStep();
				if (!this.interruptManager.enabled) {
					console.log(thread.name, ':interrupts disabled, no thread scheduling!');
				}
			} while (!this.interruptManager.enabled);
		} catch (e) {
			//console.groupEnd();
			//console.log(e);
			//console.log(e['stack']);
			//debugger;
			if (CpuBreakException.is(e)) return e.resumeCurrentThread;
            if (ProgramExitException.is(e)) throw e
            const estack = e instanceof Error ? e.stack ?? e.message : String(e);
            EmulatorUI.openMessageAsync(estack)
			thread.stop(`thread.stop.error:${estack}`)
			throw e
		}
	}

    private debugThreads() {
        let html = '';
        this.threads.forEach((thread) => {
            html += sprintf("%08X:%s:%s", thread.state.PC, thread.name, thread.running);
        });
        document.getElementById('thread_list')!.innerHTML = html;
    }

	private callbackAdded: any = null;
	register() {
		this.running = true
        this.eventOcurred()
		this.callbackAdded = this.callbackManager.onAdded.add(() => {
			this.eventOcurred()
		});
    }

    unregister() {
		this.running = false
		this.clock.stop();
		this.interruptIdleThread?.delete();
		this.interruptIdleThread = undefined;
		this.lwMutexes.stop();
		this.mutexes.stop();
		this.mailboxes.stop();
		this.messagePipes.stop();
		this.tlsPools.stop();
		this.semaphores.stop();
		this.eventFlags.stop();
		this.callbackManager.onAdded.remove(this.callbackAdded)
	}

    stopAsync() {
	    this.unregister()
        return PromiseFast.resolve()
    }

    startAsync() {
        this.register()
        return PromiseFast.resolve()
    }

	exitGame(errorCode: number = 0) {
		this.exitResolve(errorCode);
	}

	waitExitGameAsync(): PromiseFast<number> {
		return this.exitPromise;
	}

    delayThread(microseconds: number) {
    }
}
