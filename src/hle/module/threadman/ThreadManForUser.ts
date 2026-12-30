import {
	AcceptCallbacks,
	logger,
	sprintf
} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {Integer64} from "../../../global/int64";
import {SceKernelErrors} from "../../SceKernelErrors";
import {EmulatorContext} from "../../../emu/context";
import {PspThreadAttributes, Thread, ThreadEvent, ThreadEventTarget, ThreadWaitType} from "../../manager/thread";
import {KernelObjectType} from "../../manager/kernelobjects";
import {CPUSTATE, I32, I64, nativeFunction, PTR, STRING, THREAD, U32, VOID} from "../../utils";
import {OutOfMemoryError} from "../../manager/memory";
import {CpuState} from "../../../core/cpu/cpu_core";
import {Memory} from "../../../core/memory";

const console = logger.named('module.ThreadManForUser');

export class ThreadManForKernel {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x4FE44D5E, 150)
    @I32 sceKernelCheckThreadKernelStack(@THREAD thread: Thread) {
        if (!thread.hasActiveKernelStack) return SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
        const sp = thread.state.SP & Memory.MASK;
        const low = thread.stackPartition.low & Memory.MASK;
        const free = sp - low;
        return free >= 0 && free <= thread.stackPartition.size ? free : SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
    }

    @nativeFunction(0xD890B370, 150)
    @I32 sceKernelGetThreadKernelStackFreeSize(@I32 threadId: number, @THREAD current: Thread) {
        const thread = threadId === 0 ? current : this.context.threadManager.threadUids.get(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.hasActiveKernelStack) return SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
        return thread.getStackFreeSize();
    }
}

export class ThreadManForUser {
	constructor(private context: EmulatorContext) { }

	private get threadUids() { return this.context.threadManager.threadUids; }

	@nativeFunction(0x0C106E53, 150, {disableInsideInterrupt: true})
	@U32 sceKernelRegisterThreadEventHandler(@STRING name: string | null, @I32 target: number, @U32 mask: number,
		@U32 address: number, @U32 argument: number, @THREAD current: Thread) {
		if (name === null) return SceKernelErrors.ERROR_ERROR;
		if (mask & ~ThreadEvent.Mask) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MASK;
		if (target === 0) {
			if (mask !== ThreadEvent.Exit) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ATTR;
			target = current.id;
		}
		if (target === ThreadEventTarget.Kernel || target === ThreadEventTarget.All) {
			if (!current.isKernelMode) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
		} else if (target !== ThreadEventTarget.User && !this.threadUids.has(target)) {
			return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
		}
		if (!address || (address & 3) || !this.context.memory.isValidAddress(address)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		return current.manager.threadEvents.allocate({name: name.slice(0, 31), target, mask, address, argument, gp: current.state.GP, active: true});
	}

	@nativeFunction(0x72F3C145, 150, {disableInsideInterrupt: true})
	@U32 sceKernelReleaseThreadEventHandler(@I32 id: number) {
		const handlers = this.context.threadManager.threadEvents;
		if (!handlers.has(id)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD_EVENT_HANDLER;
		handlers.remove(id);
		return 0;
	}

	@nativeFunction(0x369EEB6B, 150)
	@U32 sceKernelReferThreadEventHandlerStatus(@I32 id: number, @PTR output: Stream | null) {
		const handler = this.context.threadManager.threadEvents.get(id);
		if (!handler) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD_EVENT_HANDLER;
		if (!output || output.available < 4) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const size = Math.min(52, output.slice().readUInt32());
		if (output.available < size) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const info = Stream.fromSize(52);
		info.writeUInt32(52).writeStringz(handler.name);
		info.sliceFrom(36).writeInt32(handler.target).writeUInt32(handler.mask).writeUInt32(handler.address).writeUInt32(handler.argument);
		output.writeBytes(info.toUInt8Array().subarray(0, size));
		return 0;
	}

	@nativeFunction(0x6652B8CA, 150)
	@I32 sceKernelSetAlarm(@U32 delay: number, @U32 handler: number, @U32 common: number, @CPUSTATE state: CpuState) {
		return this.context.threadManager.alarms.create(Integer64.fromUnsignedInt(delay), handler, common, state);
	}

	@nativeFunction(0xB2C25152, 150)
	@I32 sceKernelSetSysClockAlarm(@U32 address: number, @U32 handler: number, @U32 common: number, @CPUSTATE state: CpuState) {
		const memory = this.context.memory;
		if ((address & 3) !== 0 || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < 8) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		return this.context.threadManager.alarms.create(memory.getPointerStream(address, 8)!.readInt64(), handler, common, state);
	}

	@nativeFunction(0x7E65B999, 150)
	@I32 sceKernelCancelAlarm(@I32 id: number) {
		return this.context.threadManager.alarms.cancel(id);
	}

	@nativeFunction(0xDAA3F564, 150)
	@I32 sceKernelReferAlarmStatus(@I32 id: number, @PTR info: Stream | null) {
		return this.context.threadManager.alarms.refer(id, info);
	}

	@nativeFunction(0x0E927AED, 150)
	@VOID _sceKernelReturnFromTimerHandler(@CPUSTATE state: CpuState) {
		if (state.insideInterrupt && this.context.interruptManager.inTimerHandler) state.throwInterruptBreakException();
	}

	@nativeFunction(0x3AD58B8C, 150)
	@I32 sceKernelSuspendDispatchThread(@CPUSTATE state: CpuState) {
		if (!this.context.interruptManager.enabled || state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_INTERRUPTS_ALREADY_DISABLED;
		const manager = this.context.threadManager;
		const previous = manager.dispatchEnabled;
		manager.dispatchEnabled = false;
		return previous ? 1 : 0;
	}

	@nativeFunction(0x27E22EC2, 150)
	@I32 sceKernelResumeDispatchThread(@U32 previous: number, @CPUSTATE state: CpuState) {
		if (!this.context.interruptManager.enabled || state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_INTERRUPTS_ALREADY_DISABLED;
		this.context.threadManager.dispatchEnabled = previous !== 0;
		state.V0 = 0;
		state.throwEndCycles();
	}

	@nativeFunction(0x446D8DE6, 150)
    @I32 sceKernelCreateThread(
        @STRING name: string,
        @U32 entryPoint: number, @I32 initPriority: number, @U32 stackSize: number,
        @I32 attributes: PspThreadAttributes, @I32 optionPtr: number,
        @THREAD currentThread: Thread
    ) {
		if (name == null) return SceKernelErrors.ERROR_ERROR;
		if (stackSize < 0x200) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_STACK_SIZE;
		const kernel = currentThread.isKernelMode;
		if (initPriority < (kernel ? 1 : 8) || initPriority > (kernel ? 0x7e : 0x77)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;

		if (entryPoint && !this.context.memory.isValidAddress(entryPoint)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (name.length > 31) name = name.substr(0, 31);
		if (!kernel && (attributes & ~PspThreadAttributes.UserMask)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ATTR;
		attributes &= ~PspThreadAttributes.UserErase;

		const kernelThread = kernel && !(attributes & PspThreadAttributes.User);
		const userMode = currentThread.isUsbWlanMode ? PspThreadAttributes.UsbWlan : PspThreadAttributes.User;
		attributes |= kernelThread ? PspThreadAttributes.Kernel : userMode;
		attributes |= PspThreadAttributes.LowFF;

		try {
			stackSize = Math.ceil(stackSize / 0x100) * 0x100;

            const memory = this.context.memoryManager;
            const stackPartition = kernelThread ? memory.kernelPartition : memory.stackPartition;
            const newThread = this.context.threadManager.create(name, entryPoint, initPriority, stackSize, attributes, stackPartition);
            newThread.id = this.threadUids.allocate(newThread);

			newThread.state.GP = currentThread.state.GP;

			console.info(sprintf('sceKernelCreateThread: %d:"%s":priority=%d, currentPriority=%d, entryPC=%08X', newThread.id, newThread.name, newThread.priority, currentThread.priority, entryPoint));

			const manager = currentThread.manager;
			manager.dispatchThreadEvent(newThread, ThreadEvent.Create, currentThread.state);
			manager.dispatchEnabled = true;
			// Kernel setup is followed by interruptible stack initialization on PSP.
			manager.clock.advance(35000);
			const fillCycles = attributes & PspThreadAttributes.NoFillStack ? 0 : stackSize - Math.floor(stackSize / 64);
			return currentThread.runKernelWork(manager.clock.cyclesToMicroseconds(fillCycles), newThread.id, false);
		} catch (e) {
			if (e instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
			throw(e);
		}
	}
	
	getThreadById(id: number) {
		if (id == 0) return this.context.threadManager.current;
		return this.threadUids.get(id);
	}

    private checkWait(thread: Thread) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return 0;
    }

	private _sceKernelDelayThreadCB(thread: Thread, delayInMicroseconds: number, acceptCallbacks: AcceptCallbacks) {
        const error = this.checkWait(thread);
        if (error) return error;
        const clock = thread.manager.clock;
        const cold = !thread.hasWaited && !thread.hasArmedDelay;
        thread.hasArmedDelay = true;
        // The alarm uses integer microseconds. The first wait takes longer to arm with cold kernel code.
        if (delayInMicroseconds < 2) {
            // Stagger the initial phase to model the cache timing across new threads deterministically.
            const phase = clock.microseconds + (cold ? ((thread.id * 73) & 255) / 256 : 0);
            const elapsed = Math.floor(phase + (cold ? 1.65 : 0.6)) - Math.floor(phase);
            if (elapsed > delayInMicroseconds && (acceptCallbacks === AcceptCallbacks.NO || !thread.manager.hasPendingCallback(thread))) {
                clock.advance(600);
                return 0;
            }
        }
        clock.advance(2000);
        return thread.delayThread(Math.max(210, delayInMicroseconds + 6), acceptCallbacks);
	}

	@nativeFunction(0xCEADEB47, 150)
    @U32 sceKernelDelayThread(@THREAD thread: Thread, @U32 delayInMicroseconds: number) {
		return this._sceKernelDelayThreadCB(thread, delayInMicroseconds, AcceptCallbacks.NO);
	}

	@nativeFunction(0x68DA9E36, 150)
    @U32 sceKernelDelayThreadCB(@THREAD thread: Thread, @U32 delayInMicroseconds: number) {
		return this._sceKernelDelayThreadCB(thread, delayInMicroseconds, AcceptCallbacks.YES);
	}

	private delaySysClock(thread: Thread, clock: Stream | null, callbacks: AcceptCallbacks) {
		if (!clock || clock.available < 8) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const low = clock.readUInt32();
		const high = clock.readUInt32();
		return this._sceKernelDelayThreadCB(thread, high * 0x100000000 + low, callbacks);
	}

	@nativeFunction(0xBD123D9E, 150)
	@U32 sceKernelDelaySysClockThread(@THREAD thread: Thread, @PTR clock: Stream | null) {
		return this.delaySysClock(thread, clock, AcceptCallbacks.NO);
	}

	@nativeFunction(0x1181E963, 150)
	@U32 sceKernelDelaySysClockThreadCB(@THREAD thread: Thread, @PTR clock: Stream | null) {
		return this.delaySysClock(thread, clock, AcceptCallbacks.YES);
	}

    private waitThreadEnd(current: Thread, threadId: number, timeout: Stream | null, callbacks: AcceptCallbacks) {
        if (threadId === 0 || current.id === threadId) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const error = this.checkWait(current);
        if (error) return error;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.active) {
            if (callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(current, thread.exitStatus);
            return thread.exitStatus;
        }
        if (timeout === Stream.INVALID) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (timeout?.slice().readUInt32() === 0) return SceKernelErrors.ERROR_KERNEL_WAIT_TIMEOUT;
        return thread.waitEnd(current, timeout, callbacks);
    }

	@nativeFunction(0x840E8133, 150)
    @U32 sceKernelWaitThreadEndCB(@THREAD current: Thread, @U32 threadId: number, @PTR timeoutPtr: Stream | null) {
		return this.waitThreadEnd(current, threadId, timeoutPtr, AcceptCallbacks.YES);
	}

	@nativeFunction(0x278C0DF5, 150)
    @U32 sceKernelWaitThreadEnd(@THREAD current: Thread, @U32 threadId: number, @PTR timeoutPtr: Stream | null) {
		return this.waitThreadEnd(current, threadId, timeoutPtr, AcceptCallbacks.NO);
	}

	@nativeFunction(0x94AA61EE, 150)
    @I32 sceKernelGetThreadCurrentPriority(@THREAD currentThread: Thread) {
		return currentThread.priority;
	}

	@nativeFunction(0x52089CA1, 150)
	@I32 sceKernelGetThreadStackFreeSize(@I32 threadId: number, @THREAD currentThread: Thread) {
		const thread = threadId === 0 ? currentThread : this.getThreadById(threadId);
		return thread?.getStackFreeSize() ?? SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
	}

	@nativeFunction(0xD13BDE95, 150)
	@I32 sceKernelCheckThreadStack(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
		return thread.getStackPointerDistance(state.SP);
	}

	@nativeFunction(0xF475845D, 150)
    @U32 sceKernelStartThread(@THREAD currentThread: Thread, @I32 threadId: number, @I32 userDataLength: number, @I32 userDataPointer: number):any {
		if (currentThread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (threadId === 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
		if (userDataLength < 0 || (userDataPointer < 0 && !currentThread.isKernelMode)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const newThread = this.threadUids.get(threadId);
        if (!newThread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (newThread.manager.threads.has(newThread)) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_DORMANT;

        const result = newThread.prepareStart(userDataLength, userDataPointer >>> 0);
        if (result !== 0) return result;
        if (newThread.priority < currentThread.priority) newThread.priority = newThread.initialPriority;
		newThread.start();
		currentThread.manager.dispatchEnabled = true;
		if (newThread.priority < currentThread.priority && this.context.interruptManager.enabled) {
			currentThread.manager.clock.advance(6500);
			currentThread.manager.handoffToStartedThread(newThread);
			currentThread.state.V0 = 0;
			currentThread.state.throwEndCycles();
		}
		currentThread.manager.clock.advance(3000);
		return 0;
	}

	@nativeFunction(0x71BC9871, 150)
    @U32 sceKernelChangeThreadPriority(@THREAD currentThread: Thread, @I32 threadId: number, @I32 priority: number) {
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.active) return SceKernelErrors.ERROR_KERNEL_THREAD_ALREADY_DORMANT;
        if (priority === 0) priority = currentThread.priority;
        if (priority < 0x08 || priority > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
        thread.priority = priority;
        if (thread.running) thread.readyOrder = thread.manager.nextReadyOrder();
        return currentThread.rescheduleAfterWake(thread.running && !thread.suspended &&
            (thread === currentThread || priority < currentThread.priority));
	}

    @nativeFunction(0xBC80EC7C, 620)
    @I32 sceKernelExtendThreadStack(@THREAD thread: Thread, @U32 size: number, @U32 entry: number, @U32 argument: number) {
        return thread.extendStack(size, entry, argument);
    }

    @nativeFunction(0xBC31C1B9, 150)
    @I32 sceKernelExtendKernelStack(@THREAD thread: Thread, @I32 _type: number, @U32 entry: number, @U32 argument: number) {
        // One 16 KiB stack covers the firmware's kernel stack presets.
        return thread.extendStack(0x4000, entry, argument, this.context.memoryManager.kernelPartition);
    }

    @nativeFunction(0x912354A7, 150)
    @I32 sceKernelRotateThreadReadyQueue(@THREAD current: Thread, @I32 priority: number) {
        if (priority === 0) priority = current.priority;
        if (priority < 0x08 || priority > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
        // A polling loop pays the syscall cost even when there is no peer to switch to.
        current.manager.clock.advance(250);
        if (priority === current.priority && !current.manager.needsRotation(current)) return 0;
        current.manager.rotateReadyQueue(current, priority);
        return current.rescheduleAfterWake(true);
    }

    @nativeFunction(0x532A522E, 150)
    @VOID _sceKernelExitThread(@THREAD thread: Thread) {
        thread.exit(thread.state.V0 | 0, '_sceKernelExitThread');
    }

	@nativeFunction(0xAA73C935, 150)
    @I32 sceKernelExitThread(@I32 exitStatus: number, @THREAD currentThread: Thread) {
		console.info(sprintf('sceKernelExitThread: %d', exitStatus));

		return currentThread.exit(exitStatus, 'sceKernelExitThread');
	}

	@nativeFunction(0x3B183E26, 150)
    @I32 sceKernelGetThreadExitStatus(@I32 threadId: number) {
        const thread = this.threadUids.get(threadId);
        return thread ? thread.exitStatus : SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
	}

    private deleteThread(thread: Thread) {
        // A module worker's exit handler can already have released it.
        if (!this.threadUids.has(thread.id)) return;
        thread.delete();
        this.threadUids.remove(thread.id);
    }

    private terminateThread(current: Thread, threadId: number, remove: boolean) {
        const modernSdk = this.context.compiledSdkVersion >= 0x03080000;
        if (current.state.insideInterrupt && (remove || modernSdk)) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (modernSdk && !current.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        if (threadId === 0 || threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.threadUids.get(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (thread.active) {
            thread.exitStatus = SceKernelErrors.ERROR_KERNEL_THREAD_IS_TERMINATED;
            thread.stop(remove ? 'sceKernelTerminateDeleteThread' : 'sceKernelTerminateThread');
            thread.priority = thread.initialPriority;
        } else if (!remove) {
            return SceKernelErrors.ERROR_KERNEL_THREAD_ALREADY_DORMANT;
        }
        if (remove) this.deleteThread(thread);
        return 0;
    }

	@nativeFunction(0x9FA03CD3, 150)
    @I32 sceKernelDeleteThread(@THREAD current: Thread, @I32 threadId: number) {
        if (current.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (thread.active) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_DORMANT;
        this.deleteThread(thread);
        current.manager.clock.advance(14000);
        return 0;
    }

	@nativeFunction(0x616403BA, 150)
    @I32 sceKernelTerminateThread(@THREAD current: Thread, @I32 threadId: number) {
        return this.terminateThread(current, threadId, false);
    }

	@nativeFunction(0x809CE29B, 150)
    @U32 sceKernelExitDeleteThread(@I32 exitStatus: number, @THREAD currentThread: Thread, @CPUSTATE state: CpuState) {
		if (!currentThread.manager.dispatchEnabled && this.context.compiledSdkVersion >= 0x03080000) {
			return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		}
		currentThread.exitStatus = exitStatus;
		currentThread.stop('sceKernelExitDeleteThread');
		this.deleteThread(currentThread);
		state.throwEndCycles();
	}

	@nativeFunction(0x383F7BCC, 150)
    @I32 sceKernelTerminateDeleteThread(@THREAD current: Thread, @I32 threadId: number) {
        return this.terminateThread(current, threadId, true);
    }

	@nativeFunction(0x82826F70, 150)
    @U32 sceKernelSleepThreadCB(@THREAD currentThread: Thread) {
		return this.checkWait(currentThread) || currentThread.wakeupSleepAsync(AcceptCallbacks.YES);
	}

	@nativeFunction(0x9ACE131E, 150)
    @U32 sceKernelSleepThread(@THREAD currentThread: Thread) {
		return this.checkWait(currentThread) || currentThread.wakeupSleepAsync(AcceptCallbacks.NO);
	}

	@nativeFunction(0xD59EAD2F, 150)
    @U32 sceKernelWakeupThread(@THREAD current: Thread, @I32 threadId: number) {
        if (threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.threadUids.get(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        return current.rescheduleAfterWake(thread.wakeup() && thread.priority < current.priority);
	}

    @nativeFunction(0xFCCFAD26, 150)
    @I32 sceKernelCancelWakeupThread(@THREAD current: Thread, @I32 threadId: number) {
        const thread = threadId === 0 ? current : this.getThreadById(threadId);
        return thread ? thread.cancelWakeup() : SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
    }

	_getCurrentMicroseconds() {
        return Math.floor(this.context.threadManager.clock.microseconds);
	}

	@nativeFunction(0x110DEC9A, 150)
    @U32 sceKernelUSec2SysClock(@U32 microseconds: number, @PTR clockPtr: Stream) {
		if (clockPtr != null) clockPtr.writeInt64(Integer64.fromUnsignedInt(microseconds));
		return 0;
	}

    private writeSysClockParts(clock: Integer64, seconds: Stream | null, micros: Stream | null) {
        // Divide each 32-bit word separately so the low bits survive conversion to a number.
        const high = clock.high >>> 0;
        const remainder = high * (0x100000000 % 1000000) + clock.lowUnsigned;
        const carry = Math.floor(remainder / 1000000);
        if (seconds && seconds !== Stream.INVALID) {
            seconds.writeInt32(high * Math.floor(0x100000000 / 1000000) + carry);
        }
        if (micros && micros !== Stream.INVALID) micros.writeInt32(remainder - carry * 1000000);
        return 0;
    }

    @nativeFunction(0xBA6B92E2, 150)
    @I32 sceKernelSysClock2USec(@PTR clock: Stream | null, @PTR seconds: Stream | null, @PTR micros: Stream | null) {
        if (!clock || clock.length < 8) return -1;
        return this.writeSysClockParts(clock.readInt64(), seconds, micros);
    }

    @nativeFunction(0xE1619D7C, 150)
    @I32 sceKernelSysClock2USecWide(@I64 clock: Integer64, @PTR seconds: Stream | null, @PTR micros: Stream | null) {
        if (seconds && seconds !== Stream.INVALID) return this.writeSysClockParts(clock, seconds, micros);
        if (micros && micros !== Stream.INVALID) micros.writeInt32(clock.low);
        return 0;
    }

	@nativeFunction(0x369ED59D, 150)
    @U32 sceKernelGetSystemTimeLow() {
		return this._getCurrentMicroseconds();
	}

	@nativeFunction(0xDB738F35, 150)
    @U32 sceKernelGetSystemTime(@PTR timePtr: Stream) {
		if (timePtr == null) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		timePtr.writeInt64(Integer64.fromNumber(this._getCurrentMicroseconds()));
		return 0;
	}

	@nativeFunction(0x82BC5777, 150)
    @I64 sceKernelGetSystemTimeWide() {
		this.context.threadManager.clock.advanceMicroseconds(0.8);
		return Integer64.fromNumber(this._getCurrentMicroseconds());
	}

    @I32 @nativeFunction(0x293B45B8, 150)
	sceKernelGetThreadId(@THREAD currentThread: Thread) {
		currentThread.manager.clock.advance(180);
		return currentThread.state.insideInterrupt ? -1 : currentThread.id;
	}

    @nativeFunction(0x85A2A5BF, 150)
    @I32 sceKernelIsUserModeThread(@THREAD thread: Thread) { return Number(!thread.isKernelMode); }

    @nativeFunction(0xF6427665, 150)
    @I32 sceKernelGetUserLevel(@THREAD thread: Thread) { return thread.isKernelMode ? 0 : thread.isUsbWlanMode ? 5 : 4; }

	@nativeFunction(0x9944F31F, 150)
    @I32 sceKernelSuspendThread(@THREAD current: Thread, @I32 threadId: number) {
        if (threadId === 0 || threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.active) return SceKernelErrors.ERROR_KERNEL_THREAD_ALREADY_DORMANT;
        if (thread.suspended) return SceKernelErrors.ERROR_KERNEL_THREAD_ALREADY_SUSPEND;
        thread.suspended = true;
        return 0;
	}

    @nativeFunction(0x8FD9F70C, 150)
    @I32 sceKernelSuspendAllUserThreads(@THREAD current: Thread) {
        for (const thread of current.manager.threads.elements) {
            if (thread !== current && !thread.isKernelMode) thread.suspended = true;
        }
        return 0;
    }

	@nativeFunction(0x75156E8F, 150)
    @I32 sceKernelResumeThread(@THREAD current: Thread, @I32 threadId: number) {
        if (threadId === 0 || threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.suspended) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_SUSPEND;
        thread.suspended = false;
        if (thread.running) thread.readyOrder = thread.manager.nextReadyOrder();
        return current.rescheduleAfterWake(thread.running && thread.priority < current.priority);
	}

    @nativeFunction(0x627E6F3A, 150)
    @I32 sceKernelReferSystemStatus(@PTR output: Stream | null) {
        if (!output || output.available < 4) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const size = Math.min(output.clone().readUInt32(), SYSTEM_STATUS_SIZE);
        if (size > output.available) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (!size) return 0;
        const counters = this.context.threadManager.systemCounters;
        const status = size === SYSTEM_STATUS_SIZE ? output : Stream.fromSize(SYSTEM_STATUS_SIZE);
        status.writeUInt32(SYSTEM_STATUS_SIZE);
        status.writeUInt32(0); // Normal operation.
        status.writeInt64(Integer64.fromNumber(Math.floor(counters.idleMicroseconds)));
        status.writeUInt32(counters.idleWakes);
        status.writeUInt32(counters.threadSwitches);
        status.writeUInt32(counters.vfpuSwitches);
        if (status !== output) output.writeBytes(status.sliceWithLength(0, size).readBytes(size));
        return 0;
    }

    // Retail PSP firmware exposes no profiling register block.
    @nativeFunction(0x64D4540E, 150)
    @U32 sceKernelReferThreadProfiler() { return 0; }

    @nativeFunction(0x8218B4DD, 150)
    @U32 sceKernelReferGlobalProfiler() { return 0; }

    @nativeFunction(0x2C34E053, 150)
    @I32 sceKernelReleaseWaitThread(@THREAD current: Thread, @I32 threadId: number) {
        if (threadId === 0 || threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.releaseWait()) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_WAIT;
        return current.rescheduleAfterWake(thread.running && !thread.suspended && thread.priority < current.priority);
    }

    @nativeFunction(0xFFC36A14, 150)
    @I32 sceKernelReferThreadRunStatus(@I32 threadId: number, @PTR output: Stream | null) {
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!output || output.available < THREAD_RUN_STATUS_SIZE) return -1;
        output.writeUInt32(THREAD_RUN_STATUS_SIZE);
        output.writeUInt32(thread.status);
        writeThreadWaitFields(output, thread);
        writeThreadCounters(output, thread);
        return 0;
    }

	@nativeFunction(0x17C1684E, 150)
    @I32 sceKernelReferThreadStatus(@I32 threadId: number, @PTR output: Stream | null) {
        const clock = this.context.threadManager.clock;
        const thread = this.getThreadById(threadId);
        if (!thread) {
            clock.advance(700);
            return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        }
        if (!output || output.available < 4) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;

        const wantedSize = output.readUInt32();
        output.position -= 4;
        const extended = this.context.compiledSdkVersion > 0x02060010;
        const infoSize = extended ? 108 : 104;
        if (extended && wantedSize > infoSize) {
            clock.advance(1200);
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
        }
        const copySize = Math.min(wantedSize, infoSize);
        if (copySize > output.available) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        clock.advance(1400);
        if (copySize === 0) return 0;

        // Pollers normally request the full structure. Only a short prefix
        // ending inside the populated fields needs a temporary buffer.
        const target = copySize >= THREAD_STATUS_FIELDS_SIZE ? output : Stream.fromSize(THREAD_STATUS_FIELDS_SIZE);
        writeThreadStatusFields(target, thread, infoSize);
        if (target === output) {
            // The newer SDK appends an extra word after the counters.
            output.writeByteRepeated(0, copySize - THREAD_STATUS_FIELDS_SIZE);
        } else {
            target.position = 0;
            output.writeBytes(target.readBytes(copySize));
        }
        return 0;
	}

	@nativeFunction(0x57CF62DD, 150)
	@I32 sceKernelGetThreadmanIdType(@I32 id: number) {
		const type = this.context.kernelObjects.typeOf(id);
		return type !== undefined && type <= KernelObjectType.TlsPool ? type : SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
	}

	@nativeFunction(0x94416130, 150)
	@I32 sceKernelGetThreadmanIdList(@I32 type: KernelObjectType, @U32 buffer: number, @U32 capacity: number, @U32 count: number) {
		const memory = this.context.memory;
		if (capacity >= 0x08000000 || (capacity > 0 && !memory.isValidAddress(buffer))) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const ids = this.getThreadmanIds(type);
		if (!ids) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_TYPE;
		const written = Math.min(capacity, ids.length);
		if ((written && memory.availableAfterAddress(buffer) < written * 4) ||
			(count && (!memory.isValidAddress(count) || memory.availableAfterAddress(count) < 4))) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		for (let index = 0; index < written; index++) memory.writeInt32(buffer + index * 4, ids[index]);
		if (count) memory.writeInt32(count, ids.length);
		return written;
	}

	private getThreadmanIds(type: KernelObjectType) {
		if (type >= KernelObjectType.Thread && type <= KernelObjectType.TlsPool) return this.context.kernelObjects.ids(type);
		let matches: (thread: Thread) => boolean;
		switch (type) {
			case KernelObjectType.SleepingThread: matches = thread => thread.waitType === ThreadWaitType.Sleep; break;
			case KernelObjectType.DelayingThread: matches = thread => thread.waitType === ThreadWaitType.Delay; break;
			case KernelObjectType.SuspendedThread: matches = thread => thread.suspended; break;
			case KernelObjectType.DormantThread: matches = thread => !thread.active; break;
			default: return undefined;
		}
		return this.threadUids.list().filter(matches).map(thread => thread.id);
	}

	@nativeFunction(0xEA748E31, 150)
    @I32 sceKernelChangeCurrentThreadAttr(@THREAD currentThread: Thread, @U32 removeAttributes: number, @U32 addAttributes: number) {
		if ((removeAttributes | addAttributes) & ~PspThreadAttributes.Vfpu) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ATTR;
		currentThread.attributes &= ~removeAttributes;
		currentThread.attributes |= addAttributes;
		return 0;
	}

	@nativeFunction(0xC8CD158C, 150)
    @I64 sceKernelUSec2SysClockWide(@U32 microseconds: number) {
		return Integer64.fromUnsignedInt(microseconds);
	}
}

const SYSTEM_STATUS_SIZE = 28;
const THREAD_RUN_STATUS_SIZE = 44;
const THREAD_STATUS_FIELDS_SIZE = 104;

function writeThreadStatusFields(output: Stream, thread: Thread, infoSize: number) {
    output.writeUInt32(infoSize);
    const nameLength = Math.min(thread.name.length, 31);
    for (let i = 0; i < nameLength; i++) output.writeUInt8(thread.name.charCodeAt(i));
    output.writeByteRepeated(0, 32 - nameLength);
    output.writeUInt32(thread.attributes);
    output.writeUInt32(thread.status);
    output.writeUInt32(thread.entryPoint);
    output.writeUInt32(thread.stackPartition.low);
    output.writeInt32(thread.stackPartition.size);
    output.writeUInt32(thread.state.GP);
    output.writeInt32(thread.initialPriority);
    writeThreadWaitFields(output, thread);
    output.writeInt32(thread.exitStatus);
    writeThreadCounters(output, thread);
}

function writeThreadWaitFields(output: Stream, thread: Thread) {
    output.writeInt32(thread.priority);
    output.writeUInt32(thread.waitType);
    output.writeInt32(thread.waitId);
    output.writeInt32(thread.pendingWakeups);
}

function writeThreadCounters(output: Stream, thread: Thread) {
    const us = Math.floor(thread.runMicroseconds ?? 0);
    output.writeUInt32(us);
    output.writeUInt32(Math.floor(us / 0x100000000));
    // A JS execution slice may end without a PSP interrupt or thread preemption.
    output.writeUInt32(0);
    output.writeUInt32(0);
    output.writeUInt32(thread.releaseCount ?? 0);
}

