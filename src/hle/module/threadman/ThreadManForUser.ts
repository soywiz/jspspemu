import {
	AcceptCallbacks,
	logger,
	sprintf,
	UidCollection
} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {
    Struct,
    StructInt32,
    StructStructStringz,
    StructUInt32
} from "../../../global/struct";
import {MathUtils} from "../../../global/math";
import {Integer64} from "../../../global/int64";
import {SceKernelErrors} from "../../SceKernelErrors";
import {EmulatorContext} from "../../../emu/context";
import {PspThreadAttributes, Thread, ThreadStatus} from "../../manager/thread";
import {CPUSTATE, I32, I64, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {OutOfMemoryError} from "../../manager/memory";
import {CpuSpecialAddresses, CpuState} from "../../../core/cpu/cpu_core";

const console = logger.named('module.ThreadManForUser');

export class ThreadManForUser {
	constructor(private context: EmulatorContext) { }

	private threadUids = new UidCollection<Thread>(1, false);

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

	@nativeFunction(0x3AD58B8C, 150)
	@I32 sceKernelSuspendDispatchThread() {
		if (!this.context.interruptManager.enabled) return SceKernelErrors.ERROR_KERNEL_INTERRUPTS_ALREADY_DISABLED;
		const manager = this.context.threadManager;
		const previous = manager.dispatchEnabled;
		manager.dispatchEnabled = false;
		return previous ? 1 : 0;
	}

	@nativeFunction(0x27E22EC2, 150)
	@I32 sceKernelResumeDispatchThread(@U32 previous: number, @CPUSTATE state: CpuState) {
		if (!this.context.interruptManager.enabled) return SceKernelErrors.ERROR_KERNEL_INTERRUPTS_ALREADY_DISABLED;
		this.context.threadManager.dispatchEnabled = previous !== 0;
		state.V0 = 0;
		state.throwEndCycles();
	}

	@nativeFunction(0x446D8DE6, 150)
    @I32 sceKernelCreateThread(
        @STRING name: string,
        @U32 entryPoint: number, @I32 initPriority: number, @I32 stackSize: number,
        @I32 attributes: PspThreadAttributes, @I32 optionPtr: number,
        @THREAD currentThread: Thread
    ) {
		if (name == null) return SceKernelErrors.ERROR_ERROR;
		if (stackSize < 0x200) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_STACK_SIZE;
		if (initPriority < 0x08 || initPriority > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;

		if (!this.context.memory.isValidAddress(entryPoint) || entryPoint == 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD_ENTRY_ADDR;
		if (name.length > 31) name = name.substr(0, 31);
		if (stackSize > 2 * 1024 * 1024) return -3;
		if ((attributes & (~PspThreadAttributes.ValidMask)) != 0) {
			//console.log(sprintf('Invalid mask %08X, %08X, %08X', attributes, PspThreadAttributes.ValidMask, (attributes & (~PspThreadAttributes.ValidMask))));
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ATTR;
		}

		attributes |= PspThreadAttributes.User;
		attributes |= PspThreadAttributes.LowFF;

		try {
			stackSize = Math.max(stackSize, 0x200); // 512 byte min. (required for interrupts)
			stackSize = MathUtils.nextAligned(stackSize, 0x100); // Aligned to 256 bytes.

            const newThread = this.context.threadManager.create(name, entryPoint, initPriority, stackSize, attributes);
            newThread.id = this.threadUids.allocate(newThread);

			newThread.state.GP = currentThread.state.GP;

			console.info(sprintf('sceKernelCreateThread: %d:"%s":priority=%d, currentPriority=%d, entryPC=%08X', newThread.id, newThread.name, newThread.priority, currentThread.priority, entryPoint));

			return newThread.id;
		} catch (e) {
			if (e instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
			throw(e);
		}
	}
	
	hasThreadById(id: number) { return this.threadUids.has(id);  }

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
        thread.manager.clock.advance(2000);
        return thread.delay(delayInMicroseconds, acceptCallbacks);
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
		if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
		const stack = thread.stackPartition;
		const start = stack.low + 0x10;
		const memory = this.context.memory;
		let address = start;
		while (address < stack.high && memory.lbu(address) === 0xFF) address++;
		return address - start;
	}

	@nativeFunction(0xD13BDE95, 150)
	@I32 sceKernelCheckThreadStack(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
		return Math.abs(state.SP - thread.stackPartition.low);
	}

	@nativeFunction(0xF475845D, 150)
    @U32 sceKernelStartThread(@THREAD currentThread: Thread, @I32 threadId: number, @I32 userDataLength: number, @I32 userDataPointer: number):any {
		if (currentThread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (threadId === 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
		if (userDataLength < 0 || userDataPointer < 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (!this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const newThread = this.getThreadById(threadId);
        if (newThread.manager.threads.has(newThread)) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_DORMANT;

        const newState = newThread.state;
        const memory = newState.memory;
        const currentStack = newThread.stackPartition;
        const argumentLength = userDataPointer ? userDataLength : 0;
        const kernelFrame = currentStack.high - 0x100;
        const copiedDataAddress = kernelFrame - Math.ceil(argumentLength / 16) * 16;
        const stackPointer = copiedDataAddress - 0x40;
        if (stackPointer < currentStack.low + 0x10) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (argumentLength && (!memory.isValidAddress(userDataPointer) ||
            !memory.isValidAddress(userDataPointer + argumentLength - 1))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }

        if (newThread.priority < currentThread.priority) newThread.priority = newThread.initialPriority;
        newThread.exitStatus = SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_DORMANT;

        newState.resetThreadRegisters();
        newState.setPC(newThread.entryPoint);
        newState.setRA(CpuSpecialAddresses.EXIT_THREAD);

		if (!(newThread.attributes & PspThreadAttributes.NoFillStack)) {
			memory.memset(currentStack.low, 0xFF, currentStack.size);
		}

        if (argumentLength) memory.copy(userDataPointer, copiedDataAddress, argumentLength);
		newState.setGPR(4, argumentLength);
		newState.setGPR(5, argumentLength ? copiedDataAddress : 0);
		newState.SP = stackPointer;
		newState.FP = stackPointer;
		newState.K0 = kernelFrame;
		memory.memset(kernelFrame, 0, 0x100);
		memory.sw(kernelFrame + 0xc0, newThread.id);
		memory.sw(kernelFrame + 0xc8, currentStack.low);
		memory.sw(kernelFrame + 0xf8, 0xFFFFFFFF);
		memory.sw(kernelFrame + 0xfc, 0xFFFFFFFF);
		memory.sw(currentStack.low, newThread.id);

		console.info(sprintf('sceKernelStartThread: %d:"%s":priority=%d, currentPriority=%d, SP=%08X, GP=%08X, FP=%08X', threadId, newThread.name, newThread.priority, currentThread.priority, newState.SP, newState.GP, newState.FP));

		newThread.start();
		if (newThread.priority < currentThread.priority && currentThread.manager.dispatchEnabled &&
            this.context.interruptManager.enabled && !currentThread.state.insideInterrupt) {
			currentThread.manager.handoffToStartedThread(newThread);
			currentThread.state.V0 = 0;
			currentThread.state.throwEndCycles();
		}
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

    @nativeFunction(0x912354A7, 150)
    @I32 sceKernelRotateThreadReadyQueue(@THREAD current: Thread, @I32 priority: number) {
        if (priority === 0) priority = current.priority;
        if (priority < 0x08 || priority > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
        current.manager.rotateReadyQueue(current, priority);
        return current.rescheduleAfterWake(true);
    }

	@nativeFunction(0xAA73C935, 150)
    @I32 sceKernelExitThread(@I32 exitStatus: number, @THREAD currentThread: Thread) {
		console.info(sprintf('sceKernelExitThread: %d', exitStatus));

		return currentThread.exit(exitStatus, 'sceKernelExitThread');
	}

	@nativeFunction(0x3B183E26, 150)
    @I32 sceKernelGetThreadExitStatus(@I32 threadId: number) {
		if (!this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const thread = this.getThreadById(threadId);
        return thread.exitStatus;
	}

	_sceKernelTerminateThread(threadId: number) {
		if (!this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const newThread = this.getThreadById(threadId);
		newThread.exitStatus = SceKernelErrors.ERROR_KERNEL_THREAD_IS_TERMINATED;
		newThread.stop('_sceKernelTerminateThread');
		newThread.priority = newThread.initialPriority;
		return 0;
	}

	_sceKernelDeleteThread(threadId: number) {
		if (!this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const newThread = this.getThreadById(threadId);
        newThread.delete();
		this.threadUids.remove(threadId);
		return 0;
	}

	@nativeFunction(0x9FA03CD3, 150)
    @I32 sceKernelDeleteThread(@I32 threadId: number) {
		return this._sceKernelDeleteThread(threadId);
	}

	@nativeFunction(0x616403BA, 150)
    @I32 sceKernelTerminateThread(@I32 threadId: number) {
		console.info(sprintf('sceKernelTerminateThread: %d', threadId));

		return this._sceKernelTerminateThread(threadId);
	}

	@nativeFunction(0x809CE29B, 150)
    @U32 sceKernelExitDeleteThread(@I32 exitStatus: number, @THREAD currentThread: Thread, @CPUSTATE state: CpuState) {
		currentThread.exitStatus = exitStatus;
		currentThread.stop('sceKernelExitDeleteThread');
		this._sceKernelDeleteThread(currentThread.id);
		state.throwEndCycles();
	}

	@nativeFunction(0x383F7BCC, 150)
    @I32 sceKernelTerminateDeleteThread(@I32 threadId: number) {
		this._sceKernelTerminateThread(threadId);
		this._sceKernelDeleteThread(threadId);
		return 0;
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
		if (!this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const thread = this.getThreadById(threadId);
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
		//console.warn('Not implemented ThreadManForUser.sceKernelGetSystemTimeLow');
		return Integer64.fromNumber(this._getCurrentMicroseconds());
	}

    @I32 @nativeFunction(0x293B45B8, 150)
	sceKernelGetThreadId(@THREAD currentThread: Thread) {
		return currentThread.state.insideInterrupt ? -1 : currentThread.id;
	}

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

    @nativeFunction(0x2C34E053, 150)
    @I32 sceKernelReleaseWaitThread(@THREAD current: Thread, @I32 threadId: number) {
        if (threadId === 0 || threadId === current.id) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_THREAD;
        const thread = this.getThreadById(threadId);
        if (!thread) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        if (!thread.releaseWait()) return SceKernelErrors.ERROR_KERNEL_THREAD_IS_NOT_WAIT;
        return current.rescheduleAfterWake(!thread.suspended && thread.priority < current.priority);
    }

	@nativeFunction(0x17C1684E, 150)
    @I32 sceKernelReferThreadStatus(@I32 threadId: number, @PTR sceKernelThreadInfoPtr: Stream) {
        if (threadId !== 0 && !this.hasThreadById(threadId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_THREAD;
        const thread = this.getThreadById(threadId);

        const info = new SceKernelThreadInfo();

        info.size = SceKernelThreadInfo.struct.length;

		info.name = thread.name;
		info.attributes = thread.attributes;
		info.status = thread.status;
		info.threadPreemptionCount = thread.preemptionCount;
		info.entryPoint = thread.entryPoint
		info.stackPointer = thread.stackPartition.low;
		info.stackSize = thread.stackPartition.size;
		info.GP = thread.state.GP;

		info.priorityInit = thread.initialPriority;
		info.priority = thread.priority;
		info.waitType = 0;
		info.waitId = 0;
		info.wakeupCount = thread.pendingWakeups;
		info.exitStatus = thread.exitStatus;
		info.runClocksLow = 0;
		info.runClocksHigh = 0;
		info.interruptPreemptionCount = 0;
		info.threadPreemptionCount = 0;
		info.releaseCount = 0;

		SceKernelThreadInfo.struct.write(sceKernelThreadInfoPtr, info);

		return 0;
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

class SceKernelThreadInfo extends Struct {
    @StructInt32 size: number = 0
    @StructStructStringz(32) name: string = ''
    @StructUInt32 attributes: number = 0
    @StructUInt32 status: ThreadStatus = ThreadStatus.RUNNING
    @StructUInt32 entryPoint: number = 0
    @StructUInt32 stackPointer: number = 0
    @StructInt32 stackSize: number = 0
    @StructUInt32 GP: number = 0
    @StructInt32 priorityInit: number = 0
    @StructInt32 priority: number = 0
    @StructUInt32 waitType: number = 0
    @StructInt32 waitId: number = 0
    @StructInt32 wakeupCount: number = 0
    @StructInt32 exitStatus: number = 0
    @StructInt32 runClocksLow: number = 0
    @StructInt32 runClocksHigh: number = 0
    @StructInt32 interruptPreemptionCount: number = 0
    @StructInt32 threadPreemptionCount: number = 0
    @StructInt32 releaseCount: number = 0
}

