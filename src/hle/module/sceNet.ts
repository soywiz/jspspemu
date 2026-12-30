import {Memory} from "../../core/memory";
import {AcceptCallbacks, mac2string} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {compareBytes} from "../libc";
import {memoryBlockAlignment, MemoryPartition, OutOfMemoryError} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {KernelWaitQueue} from '../manager/waitqueue';
import {FBYTES, I32, nativeFunction, PTR, THREAD, U32, VOID} from "../utils";
import {sceNetAdhoc} from './sceNetAdhoc';
import {sceNetAdhocDiscover} from './sceNetAdhocDiscover';
import {sceNetAdhocMatching} from './sceNetAdhocMatching';
import {sceNetApctl} from './sceNetApctl';
import {sceNetApDialogDummy} from './sceNetApDialogDummy';
import {ThreadManForUser as ThreadManForUserSema} from './threadman/ThreadManForUser_sema';
import {ThreadManForUser as ThreadManForUserVpl} from './threadman/ThreadManForUser_vpl';

const poolHeaderSize = 0x20;
const poolBlockAlignment = 8;
const calloutSize = 36;
const calloutCallback = 0x10;
const calloutArgument = 0x14;
const calloutDelay = 0x18;
const calloutFlags = 0x1c;
const calloutAlarm = 0x20;
const calloutActive = 1;
const calloutPending = 2;
const calloutTickMicroseconds = 10000;
const maximumNetworkTicks = Math.floor(0xffffffff / calloutTickMicroseconds);
const networkWaitInterrupted = 4;
const networkWaitTimeout = 11;
const networkWaitInvalidTime = 22;
const threadInfoSize = 96;
const legacyThreadInfoSize = 100;
const threadInfoUid = 8;
const threadInfoReferences = 12;
const threadInfoErrno = 16;
const threadInfoChannel = 32;
const threadInfoCallout = 36;
const threadInfoWaitFlags = 72;
const threadInfoSemaphore = 76;
const threadInfoEntries = 80;
const threadWaitTimedOut = 1;
const threadWaitAborted = 2;
const interfaceAllocation = 'sceNetMallocInternal';
// An mbuf chains payload fragments at +0 and separately links queued packets at +4.
const messageDataOffset = 8;
const messageLengthOffset = 12;
const messageHeaderSize = 16;
const messageKindOffset = 16;
const messageTypeOffset = 18;
const messageInterfaceOffset = 20;
const messageTotalLengthOffset = 24;
const messageAuxiliaryOffset = 28;
const mbufSize = 256;
const mbufCopyAll = 1_000_000_000;
const mbufClusterSize = 2048;
const mbufInlineDataOffset = 20;
const mbufPacketDataOffset = 48;
const messageExternalStorage = 1;
const messageHasPacketHeader = 2;
const messageExternalPool = 8;
const messageExternalFlags = messageExternalStorage | messageExternalPool;
const mbufExternalDataOffset = 48;
const mbufExternalReleaseOffset = 52;
const mbufExternalSizeOffset = 56;
const mbufExternalArgumentOffset = 60;
const mbufExternalNextOffset = 68;
const mbufExternalPreviousOffset = 72;
const messageBroadcast = 0x100;
const messageMulticast = 0x200;
const messageRequiresTransmitFilter = 0x8000;
const interfaceProtocolEtherType = 0x88c8;
const transmitHeadOffset = 24;
const transmitTailOffset = 28;
const transmitCountOffset = 32;
const ethernetContextOffset = 4;
const ethernetUpCallbackOffset = 8;
const ethernetDownCallbackOffset = 12;
const ethernetStartCallbackOffset = 16;
const ethernetIoctlCallbackOffset = 20;
const ethernetHandleLimit = 8;
const ethernetRecordSize = 0x140;
const ethernetNameOffset = 20;
const ethernetFlagsOffset = 48;
const ethernetInterfaceUp = 1;
const ethernetInterfaceRunning = 0x40;
const ethernetInterfacePromiscuous = 0x100;
const ethernetInterfaceDefaultFlags = 0x8822;
const ethernetInterfaceMutableFlags = 0x71ad;
const ethernetMtuOffset = 64;
const ethernetDefaultMtu = 1500;
const ethernetMacOffset = 0xec;
const ethernetCommandSignalOffset = 0x100;
const ethernetCommandLockOffset = 0x104;
const ethernetCommandPendingOffset = 0x108;
const ethernetCommandResultOffset = 0x10c;
const ethernetEventHeadOffset = 0x110;
const ethernetEventTailOffset = 0x114;
const ethernetEventFlagOffset = 0x118;
const ethernetEventMaskOffset = 0x11c;
const ethernetEventSize = 16;
const attachEventBit = 1;
const detachEventBit = 2;
const receiveEventBit = 4;
const transmitEventBit = 8;
const netintrDeviceEvent = 8;
const netintrRequestEvent = 16;
const netintrReceiveRequest = 1 << 29;
const receiveContextTail = 4;
const receiveContextCount = 8;
const receiveContextLimit = 12;
const receiveContextDrops = 16;

const enum EthernetIoctlCommand {
    SetFlags = 0x80206910,
    GetFlags = 0xc0206911,
    GetAddress = 0xc0206921,
    GetEvent = 0xc020693d,
    SetEventFlag = 0x8020693e,
    GetEventFlag = 0xc020693e,
    GetMtu = 0xc020697e,
    SetMtu = 0x8020697f,
}
const networkRandomWords = 521;
const networkRandomLag = 32;

interface MessageFragment {
    address: number;
    data: number;
    length: number;
}

interface MbufReleaseFrame {
    message: number;
    chain: boolean;
    auxiliaryPending: boolean;
}

interface MbufRelease {
    frames: MbufReleaseFrame[];
    next: number;
    result: number;
    preempt: boolean;
    finish: (release: MbufRelease) => void;
}

interface MbufConcat {
    tail: MessageFragment;
    seen: Set<number>;
    preempt: boolean;
}

interface MbufPullup {
    head: number;
    remaining: number;
    preempt: boolean;
}

interface EthernetTransition {
    handle: number;
    record: number;
    semaphore: number;
    bit: typeof attachEventBit | typeof detachEventBit;
}

interface NetCallout {
	address: number;
	callback: number;
	argument: number;
	gp: number;
	alarm?: number;
}

interface NetThreadInfo {
	block: MemoryPartition;
	keepSemaphore: boolean;
	semaphore?: number;
	sleep?: NetThreadSleep;
}

interface NetThreadSleep {
	thread: Thread;
	channel: number;
	ownsSpl: boolean;
	result: number;
	alarm?: number;
}

interface NetWorkerOptions {
	priority: number;
	stackSize: number;
}

type EthernetInterfaceQuery =
    | {kind: 'address'; output: number}
    | {kind: 'setEventFlag'; flag: number; mask: number}
    | {kind: 'eventFlag' | 'event'; output: number; argument: number};

type EthernetInterfaceOperation =
    | EthernetInterfaceQuery
    | {kind: 'ioctl'; command: number; request: number; blocking: boolean}
    | {kind: 'syncIoctl'; output: number};

interface EthernetLinkChange {
    thread: Thread;
    net: sceNet_lib;
    record: number;
    handle: number;
    up: boolean;
    query?: EthernetInterfaceOperation;
    lock: number;
    signal: number;
    splToken?: number;
    pending?: boolean;
    previousExit?: Thread['onExit'];
    exit?: Thread['onExit'];
}

interface NetGuestCallback {
	address: number;
	gp: number;
}

interface SocketAlert {
	thread: Thread;
	socket: number;
	flags: number;
	semaphore: number;
}

export class sceNet {
	private poolSize = 0;
	private pool?: MemoryPartition;
	private poolArena?: MemoryPartition;
	private peakPoolUsage = 0;
	private randomState?: Uint32Array;
	private randomIndex = networkRandomWords;
	calloutOptions?: NetWorkerOptions;
	netintrOptions?: NetWorkerOptions;
	constructor(private context: EmulatorContext) { }

	get hasMemoryPool() { return this.pool !== undefined; }

	private get poolFreeSize() { return this.poolArena?.getTotalFreeMemory() ?? this.poolSize; }

	allocatePoolMemory(size: number, name: string) {
		const pool = this.pool;
		if (!pool || size <= 0 || size > this.poolFreeSize) return undefined;
		const low = pool.low + poolHeaderSize;
		const arena = this.poolArena ??= new MemoryPartition('sceNet allocations', low, low + this.poolSize, true);
		const aligned = Math.ceil(size / poolBlockAlignment) * poolBlockAlignment;
		try {
			const block = arena.allocateLow(aligned, name, poolBlockAlignment);
			this.peakPoolUsage = Math.max(this.peakPoolUsage ?? 0, this.poolSize - this.poolFreeSize);
			return block;
		} catch (error) {
			if (error instanceof OutOfMemoryError) return undefined;
			throw error;
		}
	}

	findPoolMemory(address: number, name: string) {
		return this.poolArena?.childPartitions.find(block => block.allocated && block.low === address && block.name === name);
	}

	private seedRandom(seed: number) {
		const words = this.randomState ??= new Uint32Array(networkRandomWords);
		for (let index = 0; index < 17; index++) {
			let word = 0;
			for (let bit = 0; bit < 32; bit++) {
				seed = (Math.imul(seed, 0x5d588b65) + 1) | 0;
				word = (word >>> 1) | (seed & 0x80000000);
			}
			words[index] = word;
		}
		words[16] = (words[16] << 23) ^ (words[0] >>> 9) ^ words[15];
		for (let index = 17; index < words.length; index++) {
			words[index] = (words[index - 17] << 23) ^ (words[index - 16] >>> 9) ^ words[index - 1];
		}
		for (let i = 0; i < 3; i++) this.refreshRandom(words);
		this.randomIndex = words.length;
	}

	private refreshRandom(words: Uint32Array) {
		for (let i = 0; i < networkRandomLag; i++) words[i] ^= words[i + words.length - networkRandomLag];
		for (let i = networkRandomLag; i < words.length; i++) words[i] ^= words[i - networkRandomLag];
	}

	@nativeFunction(0x1858883D, 150, {preferGuestExport: true})
	@I32 sceNetRand() {
		// Keep the existing standalone libc behavior until sceNet initializes the network generator.
		const words = this.randomState;
		if (!words) return (Math.random() * 0x100000000) | 0;
		if (this.randomIndex === words.length) {
			this.refreshRandom(words);
			this.randomIndex = 0;
		}
		return words[this.randomIndex++] | 0;
	}

	@nativeFunction(0x39AF39A6, 150)
	@I32 sceNetInit(
        @I32 memoryPoolSize: number,
        @I32 calloutprio: number,
        @I32 calloutstack: number,
        @I32 netintrprio: number,
        @I32 netintrstack: number,
        @THREAD thread: Thread
    ) {
		if (memoryPoolSize <= 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
		if (calloutprio < 8 || calloutprio > 0x77 || netintrprio < 8 || netintrprio > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
		const reserved = Math.ceil(memoryPoolSize / memoryBlockAlignment) * memoryBlockAlignment;
		const capacity = Math.max(0, memoryPoolSize - poolHeaderSize);
		const replacingPool = this.poolSize !== capacity || this.pool?.size !== reserved;
		// Reallocation can change the address of every block handed to the driver.
		if (replacingPool && this.poolFreeSize !== this.poolSize) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
		const previous = this.pool;
		if (previous?.size !== reserved && (!previous || !previous.resize(0, reserved - previous.size))) {
			try {
				this.pool = this.context.memoryManager.userPartition.allocateLow(reserved, 'sceNet pool', memoryBlockAlignment);
			} catch (error) {
				if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
				throw error;
			}
			previous?.deallocate();
		}
		if (replacingPool) {
			this.poolArena = undefined;
			this.peakPoolUsage = 0;
		}
		if (!previous) {
			this.context.moduleManager.getInitializedInstance('sceNetIfhandle_driver', sceNetIfhandle_driver)?.sceNetIfhandleResetMbufConfig();
		}
		this.poolSize = capacity;
		this.seedRandom(Math.floor(thread.manager.clock.microseconds));
		this.calloutOptions = {priority: calloutprio, stackSize: Math.max(calloutstack, 0x200)};
		this.netintrOptions = {priority: netintrprio, stackSize: Math.max(netintrstack, 0x200)};
		thread.manager.clock.advanceMicroseconds(305 + this.poolSize / 640);
		return 0;
	}

	@nativeFunction(0x281928A9, 150)
	@I32 sceNetTerm(@THREAD thread: Thread) {
		const modules = this.context.moduleManager;
		const initialized = modules.initializedModules;
		// Games can shut down the parent library without explicitly terminating its ad hoc children.
		sceNetAdhocDiscover.getInitialized(modules)?.terminate();
		const waiting = initialized.includes('sceNetAdhocMatching') &&
			modules.getByName('sceNetAdhocMatching').getInstance(sceNetAdhocMatching)?.terminate(thread);
		if (initialized.includes('sceNetAdhoc')) modules.getByName('sceNetAdhoc').getInstance(sceNetAdhoc)?.terminate();
		this.context.adhocControl?.terminate();
		const network = this.context.netManager;
		const inetWake = network.inet?.terminate();
		modules.getInitializedInstance('sceNetApDialogDummy', sceNetApDialogDummy)?.sceNetApDialogDummyTerm();
		const apctl = modules.getInitializedInstance('sceNetApctl', sceNetApctl);
		if (apctl) apctl.terminate();
		else network.leaveInfrastructure();
		const driver = modules.getInitializedInstance('sceNetIfhandle_driver', sceNetIfhandle_driver);
		const interfaceWake = driver?.terminateCommonNetwork(thread);
		const netLib = modules.getInitializedInstance('sceNet_lib', sceNet_lib);
		const synchronizationWake = netLib?.stopSynchronization(thread);
		netLib?.stopCallouts(thread);
		const netintrWake = netLib?.stopNetintr(thread);
		const threadInfoWake = netLib?.stopThreadInfo(thread);
		this.calloutOptions = undefined;
		this.netintrOptions = undefined;
		for (const block of this.poolArena?.childPartitions.slice() ?? []) {
			if (block.allocated) block.deallocate();
		}
		this.poolArena = undefined;
		this.pool?.deallocate();
		this.pool = undefined;
		this.poolSize = 0;
		this.peakPoolUsage = 0;
		thread.manager.clock.advanceMicroseconds(240);
		return thread.rescheduleAfterWake(synchronizationWake === true || threadInfoWake === true || netintrWake === true ||
			interfaceWake === true || waiting === true || inetWake === true);
	}

	@nativeFunction(0x50647530, 150)
	@I32 sceNetFreeThreadinfo(@I32 threadId: number, @THREAD caller: Thread) {
		const lib = this.context.moduleManager.getInitializedInstance('sceNet_lib', sceNet_lib);
		const result = lib?.freeThreadInfo(threadId, caller);
		if (typeof result === 'number') return result;
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread && result === undefined) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		if (thread) {
			this.context.netManager.inet?.freeThreadInfo(thread);
			lib?.clearSleepAbort(thread);
		}
		return caller.rescheduleAfterWake(result ?? false);
	}

	@nativeFunction(0xAD6844c6, 150)
	@I32 sceNetThreadAbort(@I32 threadId: number, @THREAD caller: Thread) {
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		this.context.netManager.inet?.abortThread(thread);
		const wake = this.hasMemoryPool &&
			this.context.moduleManager.getByName('sceNet_lib').getInstance(sceNet_lib)?.abortSleep(thread, caller.priority);
		return caller.rescheduleAfterWake(wake === true);
	}

	/** Convert string to a Mac address **/
	@nativeFunction(0xD27961C9, 150)
	@I32 sceNetEtherStrton(@PTR text: Stream | null, @PTR mac: Stream | null) {
		if (!text || !mac || mac.available < 6) return 0;
		const bytes = text.readBytes(Math.min(text.available, 17));
		let digit = 0;
		// The PSP samples six pairs at fixed offsets, including after embedded
		// NUL bytes. Keep those reads within the mapped guest memory.
		for (let offset = 0; offset < 17; offset += 3) {
			digit = this.macDigit(bytes[offset] ?? 0) * 16 + this.macDigit(bytes[offset + 1] ?? 0);
			mac.writeUInt8(digit);
		}
		return digit;
	}

	private macDigit(byte: number) {
		if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
		const upper = byte & ~0x20;
		if (upper >= 0x41 && upper <= 0x5A) return upper - 0x41 + 10;
		return 0x7F;
	}

	/** Convert Mac address to a string **/
	@nativeFunction(0x89360950, 150)
	@I32 sceNetEtherNtostr(@PTR mac: Stream | null, @PTR output: Stream | null) {
		if (!mac || mac.available < 6 || !output || output.available < 18) return 0;
		const text = mac2string(mac.readBytes(6));
		output.writeStringz(text);
		return text.length;
	}

	/** Retrieve the local Mac address **/
	@nativeFunction(0x0BF0A3AE, 150)
	@I32 sceNetGetLocalEtherAddr(@FBYTES(6) macOut: Uint8Array) {
		if (this.context.netManager.adhocGroup === undefined) return SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE;
		macOut.set(this.context.netManager.mac);
		this.context.threadManager.clock.advanceMicroseconds(1.2);
		return 0;
	}

	@nativeFunction(0xCC393E48, 150)
	@I32 sceNetGetMallocStat(@PTR stat: Stream | null) {
		if (!stat || stat.available < 12) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		stat.writeUInt32(this.poolSize).writeUInt32(this.peakPoolUsage ?? 0).writeUInt32(this.poolFreeSize);
		return 0;
	}
}

export class sceNet_lib {
	private calloutWorker?: Thread;
	private callouts?: Map<number, NetCallout>;
	private readyCallouts?: NetCallout[];
	private splSemaphore?: number;
	private splOwner?: Thread;
	private channelWaits?: KernelWaitQueue<number>;
	private pendingSleepAborts?: Set<Thread>;
	private threadInfos?: Map<number, NetThreadInfo>;
	private threadInfoList?: MemoryPartition;
	private netintrWorker?: Thread;
	private netintrEventFlag?: number;
	private netintrRequests = 0;
	private netintrLastInterface?: number;
	private netintrDeviceInterfaces?: number[];
	private receiveCallback?: NetGuestCallback;
	private receiveContextCallback?: NetGuestCallback;
	private deviceEventCallback?: NetGuestCallback;
	private socketAlertCallback?: NetGuestCallback;
	private socketAlertSemaphore?: number;

	private static readonly finishSplWait = registerStateCallback('scenet.finishSplWait',
		({net, thread, acquired, resumeSleep}: {net: sceNet_lib; thread: Thread; acquired: number; resumeSleep: boolean}, result: number) => {
			if (result !== 0) return result;
			net.splOwner = thread;
			return resumeSleep ? net.channelWaitResult(thread, acquired) : acquired;
		});
	private static readonly finishChannelWait = registerStateCallback('scenet.finishChannelWait',
		({net, thread}: {net: sceNet_lib; thread: Thread}, result: number) => net.finishSleep(thread, result, true));

	private static readonly finishRecordWait = registerStateCallback('scenet.finishRecordWait',
		({net, info, sleep}: {net: sceNet_lib; info: NetThreadInfo; sleep: NetThreadSleep}) => {
			net.clearRecordWait(info, sleep);
			return net.finishSleep(sleep.thread, sleep.result, sleep.ownsSpl);
		});
	private static readonly cancelRecordWait = registerStateCallback('scenet.cancelRecordWait',
		({net, info, sleep, cancel}: {net: sceNet_lib; info: NetThreadInfo; sleep: NetThreadSleep; cancel?: () => void}) => {
			cancel?.();
			net.clearRecordWait(info, sleep);
		});
	private static readonly releaseRecordWait = registerStateCallback('scenet.releaseRecordWait',
		({thread, semaphore}: {thread: Thread; semaphore: number}) => thread.manager.semaphores.releaseWaiter(semaphore, thread));
	private static readonly expireRecordWait = registerStateCallback('scenet.expireRecordWait',
		({net, info, sleep}: {net: sceNet_lib; info: NetThreadInfo; sleep: NetThreadSleep}) => {
			if (info.sleep !== sleep) return;
			const address = info.block.low + threadInfoWaitFlags;
			net.context.memory.sw(address, net.context.memory.lwu(address) | threadWaitTimedOut);
			net.signalRecordWait(info, sleep, networkWaitTimeout, Infinity);
		});

	private static readonly activateCallout = registerStateCallback('scenet.activateCallout',
		({net, callout}: {net: sceNet_lib; callout: NetCallout}) => {
			if (net.callouts?.get(callout.address) !== callout) return;
			callout.alarm = undefined;
			(net.readyCallouts ??= []).push(callout);
			const worker = net.calloutWorker;
			if (worker && !worker.inCallback) worker.resume();
		});
	private static readonly runCallout = registerStateCallback('scenet.runCallout',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => net.runCallout(thread));
	private static readonly finishCallout = registerStateCallback('scenet.finishCallout',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => {
			if (net.calloutWorker === thread) thread.kernelEntry = sceNet_lib.runCallout({net, thread});
			else net.deleteWorker(thread, 'Network callout worker stopped');
		});

	private static readonly waitNetintr = registerStateCallback('scenet.waitNetintr',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => net.waitNetintr(thread));
	private static readonly lockNetintr = registerStateCallback('scenet.lockNetintr',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => net.lockNetintr(thread));
	private static readonly dispatchNetintr = registerStateCallback('scenet.dispatchNetintr',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => net.dispatchNetintr(thread));
	private static readonly finishNetintr = registerStateCallback('scenet.finishNetintr',
		({net, thread}: {net: sceNet_lib; thread: Thread}) => net.resumeNetintr(thread));
	private static readonly finishReceiveContext = registerStateCallback('scenet.finishReceiveContext',
		({net, thread, driver, packet}: {net: sceNet_lib; thread: Thread; driver: sceNetIfhandle_driver; packet: number}, result: number) => {
			net.finishReceiveContext(thread, driver, packet, result);
		});

	private static readonly beginSocketAlert = registerStateCallback('scenet.beginSocketAlert',
		({net, alert}: {net: sceNet_lib; alert: SocketAlert}) => net.beginSocketAlert(alert));
	private static readonly grantSocketAlert = registerStateCallback('scenet.grantSocketAlert',
		({net, alert}: {net: sceNet_lib; alert: SocketAlert}, result: number) => {
			if (result === 0) return net.beginSocketAlert(alert);
		});
	private static readonly finishSocketAlert = registerStateCallback('scenet.finishSocketAlert',
		({net, alert}: {net: sceNet_lib; alert: SocketAlert}) => net.finishSocketAlert(alert));

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xB3A48B7F, 150, {preferGuestExport: true})
	@I32 sceNetRegisterNetintrCallbacks(@U32 receive: number, @U32 deviceEvent: number, @THREAD caller: Thread) {
		if ((receive && !this.isCallbackAddress(receive)) || (deviceEvent && !this.isCallbackAddress(deviceEvent))) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		const options = this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.netintrOptions;
		if (options && !this.startNetintr(options)) return SceKernelErrors.ERROR_NET_NO_SPACE;
		this.receiveCallback = receive ? {address: receive, gp: caller.state.GP} : undefined;
		this.deviceEventCallback = deviceEvent ? {address: deviceEvent, gp: caller.state.GP} : undefined;
		return 0;
	}

	@nativeFunction(0x949F1FBB, 150, {preferGuestExport: true})
	@I32 sceNetUnregisterNetintrCallbacks() {
		this.receiveCallback = this.deviceEventCallback = undefined;
		this.netintrDeviceInterfaces = undefined;
		return 0;
	}

	@nativeFunction(0x1F94AFD9, 150, {preferGuestExport: true})
	@I32 sceNetRegisterReceiveContext(@U32 address: number, @THREAD caller: Thread) {
		if (!address || !this.isCallbackAddress(address)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		this.receiveContextCallback = {address, gp: caller.state.GP};
		return 0;
	}

	@nativeFunction(0x0A5A8751, 150, {preferGuestExport: true})
	@I32 sceNetUnregisterReceiveContext() {
		this.receiveContextCallback = undefined;
		return 0;
	}

	@nativeFunction(0x05D525E4, 150, {preferGuestExport: true})
	@I32 sceNetSignalNetintr(@I32 request: number, @THREAD caller: Thread) {
		const options = this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.netintrOptions;
		if (!options) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_EVENT_FLAG;
		if (!this.startNetintr(options)) return SceKernelErrors.ERROR_NET_NO_SPACE;
		this.netintrRequests |= 1 << request;
		return caller.rescheduleAfterWake(caller.manager.eventFlags.set(this.netintrEventFlag!, netintrRequestEvent, caller.priority));
	}

	getNetintrEventFlag() {
		const options = this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.netintrOptions;
		return options && this.startNetintr(options) ? this.netintrEventFlag : undefined;
	}

	@nativeFunction(0xD60225A3, 150, {preferGuestExport: true})
	@U32 sceNetFindInterfaceByMac(@U32 address: number) {
		const driver = this.context.moduleManager.getInitializedInstance('sceNetIfhandle_driver', sceNetIfhandle_driver);
		return driver?.findAttachedEthernetRecord(address) ?? 0;
	}

	@nativeFunction(0x5216CBF5, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigUpInterface(@PTR name: Stream | null, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, true);
	}

	@nativeFunction(0xD2422E4D, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigDownInterface(@PTR name: Stream | null, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, false);
	}

	@nativeFunction(0x8D33C11D, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigGetEtherAddr(@PTR name: Stream | null, @U32 output: number, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, {kind: 'address', output});
	}

	@nativeFunction(0xAB7DD9A5, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigSetIfEventFlag(@PTR name: Stream | null, @I32 flag: number, @U32 mask: number, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, {kind: 'setEventFlag', flag, mask});
	}

	@nativeFunction(0x80E1933E, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigGetIfEventFlag(@PTR name: Stream | null, @U32 output: number, @U32 mask: number, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, {kind: 'eventFlag', output, argument: mask});
	}

	@nativeFunction(0xD1BE2CE9, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetConfigGetIfEvent(@PTR name: Stream | null, @U32 output: number, @U32 argument: number, @THREAD thread: Thread) {
		return this.configureInterface(name, thread, {kind: 'event', output, argument});
	}

	@nativeFunction(0x13A8B98A, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetIfIoctl(@U32 _socket: number, @U32 command: number, @U32 request: number, @I32 wait: number, @THREAD thread: Thread) {
		const {memory} = this.context;
		if (!memory.isValidRange(request, 32)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		return this.configureInterface(memory.getPointerStream(request, 16), thread, {kind: 'ioctl', command, request, blocking: wait > 0});
	}

	@nativeFunction(0xEA42B353, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetIfIoctlSync(@PTR name: Stream | null, @U32 output: number, @THREAD thread: Thread) {
		if ((output & 3) || !this.context.memory.isValidRange(output, 4)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		return this.configureInterface(name, thread, {kind: 'syncIoctl', output});
	}

	private configureInterface(name: Stream | null, thread: Thread, operation: boolean | EthernetInterfaceOperation) {
		const driver = this.context.moduleManager.getInitializedInstance('sceNetIfhandle_driver', sceNetIfhandle_driver);
		return driver?.configureEthernetInterface(this, thread, name, operation) ?? SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE;
	}

	private startNetintr(options: NetWorkerOptions) {
		if (this.netintrWorker) return true;
		try {
			const thread = this.createWorker('SceNetNetintr', options);
			this.netintrEventFlag = thread.manager.eventFlags.create('SceNetNetintr', 0, 0);
			this.netintrWorker = thread;
			thread.kernelEntry = sceNet_lib.waitNetintr({net: this, thread});
			thread.start();
			return true;
		} catch (error) {
			if (error instanceof OutOfMemoryError) return false;
			throw error;
		}
	}

	private waitNetintr(thread: Thread) {
		const output = this.context.memory.getPointerStream(thread.stackPartition.low, 4);
		const wait = thread.manager.eventFlags.wait(thread, this.netintrEventFlag!, 0xffffffff, 0x11, output, null, AcceptCallbacks.NO);
		if (typeof wait !== 'number') {
			thread.kernelEntry = sceNet_lib.lockNetintr({net: this, thread});
			thread.suspendUntilDone(wait);
		} else if (wait === 0) this.lockNetintr(thread);
		else thread.suspend();
	}

	private lockNetintr(thread: Thread) {
		const lock = this.sceNetSplLock(thread);
		if (typeof lock !== 'number') {
			thread.kernelEntry = sceNet_lib.dispatchNetintr({net: this, thread});
			thread.suspendUntilDone(lock);
		} else if (lock >= 0) this.dispatchNetintr(thread);
		else thread.suspend();
	}

	private dispatchNetintr(thread: Thread) {
		const {memory} = this.context;
		const eventOutput = thread.stackPartition.low;
		let events = memory.lwu(eventOutput);
		const driver = this.context.moduleManager.getInitializedInstance('sceNetIfhandle_driver', sceNetIfhandle_driver);
		const transitions = events & (attachEventBit | detachEventBit);
		if (transitions) {
			events &= ~transitions;
			memory.sw(eventOutput, events);
			const record = driver?.acknowledgeNetintrTransitions(thread, transitions);
			if (record) this.netintrLastInterface = record;
		}
		if (events & receiveEventBit) {
			const packet = driver?.dequeueFilteredReceive();
			if (driver && packet) return this.dispatchReceiveContext(thread, driver, packet);
			events &= ~receiveEventBit;
			memory.sw(eventOutput, events);
		}
		if (events & netintrDeviceEvent) {
			memory.sw(eventOutput, events & ~netintrDeviceEvent);
			const earlyWorker = this.context.moduleManager.getGuestModuleVersion('sceNetAdhoc_Library') === 0x0101;
			this.netintrDeviceInterfaces = earlyWorker ? [this.netintrLastInterface ?? -1] : driver?.listAttachedEthernetRecords();
		}
		const notice = this.netintrDeviceInterfaces?.shift();
		if (notice !== undefined && this.deviceEventCallback) {
			this.runNetintrCallback(thread, this.deviceEventCallback, [notice]);
			return;
		}
		this.netintrDeviceInterfaces = undefined;
		if ((this.netintrRequests & netintrReceiveRequest) && this.receiveCallback) {
			this.netintrRequests &= ~netintrReceiveRequest;
			this.runNetintrCallback(thread, this.receiveCallback, []);
			return;
		}
		if (this.splOwner === thread) this.releaseSpl(thread);
		thread.kernelEntry = sceNet_lib.waitNetintr({net: this, thread});
	}

	private resumeNetintr(thread: Thread) {
		if (this.netintrWorker === thread) thread.kernelEntry = sceNet_lib.dispatchNetintr({net: this, thread});
		else this.deleteWorker(thread, 'Network interrupt worker stopped');
	}

	private dispatchReceiveContext(thread: Thread, driver: sceNetIfhandle_driver, packet: number) {
		const {memory} = this.context;
		const record = memory.lwu(packet + messageInterfaceOffset);
		if (record) this.netintrLastInterface = record;
		const callback = this.receiveContextCallback;
		if (!callback || !memory.isValidRange(record, ethernetFlagsOffset + 2) ||
			!(memory.lhu(record + ethernetFlagsOffset) & ethernetInterfaceUp)) {
			this.releaseReceivedPacket(thread, driver, packet);
			return;
		}
		const output = thread.stackPartition.low + 4;
		memory.sw(output, 0);
		this.runNetintrCallback(thread, callback, [record, packet, output],
			sceNet_lib.finishReceiveContext({net: this, thread, driver, packet}));
	}

	private finishReceiveContext(thread: Thread, driver: sceNetIfhandle_driver, packet: number, result: number) {
		// The callback owns the packet on a negative return.
		if (this.netintrWorker !== thread || result < 0) return this.resumeNetintr(thread);
		const {memory} = this.context;
		const queue = memory.lwu(thread.stackPartition.low + 4);
		if ((queue & 3) || !memory.isValidRange(queue, receiveContextDrops + 4)) return this.releaseReceivedPacket(thread, driver, packet);
		const count = memory.lw(queue + receiveContextCount);
		if (count >= memory.lw(queue + receiveContextLimit)) {
			memory.sw(queue + receiveContextDrops, memory.lw(queue + receiveContextDrops) + 1);
			return this.releaseReceivedPacket(thread, driver, packet);
		}
		const tail = memory.lwu(queue + receiveContextTail);
		if (tail && ((tail & 3) || !memory.isValidRange(tail, 8))) return this.releaseReceivedPacket(thread, driver, packet);
		memory.sw(packet + 4, 0);
		memory.sw(tail ? tail + 4 : queue, packet);
		memory.sw(queue + receiveContextTail, packet);
		memory.sw(queue + receiveContextCount, count + 1);
		this.netintrRequests |= netintrReceiveRequest;
		thread.manager.eventFlags.set(this.netintrEventFlag!, netintrRequestEvent, thread.priority);
		this.resumeNetintr(thread);
	}

	private releaseReceivedPacket(thread: Thread, driver: sceNetIfhandle_driver, packet: number) {
		thread.kernelEntry = undefined;
		driver.releaseFilteredReceive(thread, packet, sceNet_lib.finishNetintr({net: this, thread}));
	}

	private runNetintrCallback(thread: Thread, callback: NetGuestCallback, args: number[],
		finish: (result: number) => void = sceNet_lib.finishNetintr({net: this, thread})) {
		thread.kernelEntry = undefined;
		thread.beginCallback(callback.address, args, finish);
		thread.state.GP = callback.gp;
	}

	@nativeFunction(0x2E005032, 150, {preferGuestExport: true})
	@I32 sceNetRegisterSocketAlert(@U32 address: number, @THREAD caller: Thread) {
		if (address && !this.isCallbackAddress(address)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		this.socketAlertCallback = address ? {address, gp: caller.state.GP} : undefined;
		return 0;
	}

	@nativeFunction(0x33B230BD, 150, {preferGuestExport: true})
	@I32 sceNetUnregisterSocketAlert() {
		this.socketAlertCallback = undefined;
		return 0;
	}

	@nativeFunction(0x6B294EE4, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetNotifySocketAlert(@I32 socket: number, @U32 flags: number, @THREAD thread: Thread) {
		if (this.socketAlertSemaphore === undefined && !this.socketAlertCallback) return 0;
		if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) {
			return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		}
		const {semaphores} = thread.manager;
		const semaphore = this.socketAlertSemaphore ??= semaphores.create('SceNetSlpque', 0, 1, 1);
		const alert = {thread, socket, flags, semaphore};
		const wait = semaphores.wait(thread, semaphore, 1, null, AcceptCallbacks.NO, false, sceNet_lib.grantSocketAlert({net: this, alert}));
		if (wait !== 0) return wait;
		return thread.state.continueAfterSyscall(sceNet_lib.beginSocketAlert({net: this, alert}));
	}

	private beginSocketAlert(alert: SocketAlert) {
		const callback = this.socketAlertCallback;
		if (!callback) {
			const wake = alert.thread.manager.semaphores.signal(alert.semaphore, 1, alert.thread.priority);
			const result = typeof wake === 'number' ? wake : 0;
			alert.thread.state.V0 = result;
			return result;
		}
		alert.thread.beginCallback(callback.address, [alert.socket, alert.flags], sceNet_lib.finishSocketAlert({net: this, alert}));
		alert.thread.state.GP = callback.gp;
	}

	private finishSocketAlert({thread, semaphore}: SocketAlert) {
		const wake = thread.manager.semaphores.signal(semaphore, 1, thread.priority);
		thread.state.V0 = thread.rescheduleAfterWake(wake);
	}

	private isCallbackAddress(address: number) { return !(address & 3) && this.context.memory.isValidRange(address, 4); }

	stopNetintr(caller: Thread) {
		const worker = this.netintrWorker, flag = this.netintrEventFlag, semaphore = this.socketAlertSemaphore;
		this.netintrWorker = undefined;
		this.netintrEventFlag = this.socketAlertSemaphore = undefined;
		this.netintrRequests = 0;
		this.netintrLastInterface = undefined;
		this.sceNetUnregisterNetintrCallbacks();
		this.sceNetUnregisterReceiveContext();
		this.sceNetUnregisterSocketAlert();
		if (worker && (worker !== caller || !worker.inCallback)) this.deleteWorker(worker, 'Network interrupt worker stopped');
		if (flag !== undefined) caller.manager.eventFlags.delete(flag, caller.priority);
		return semaphore !== undefined && caller.manager.semaphores.delete(semaphore, caller.priority) === true;
	}

	private createWorker(name: string, {priority, stackSize}: NetWorkerOptions) {
		const threadManager = this.context.threadManager;
		const thread = threadManager.create(name, 0, priority, stackSize);
		thread.id = threadManager.threadUids.allocate(thread);
		thread.prepareStart(0, 0);
		return thread;
	}

	@nativeFunction(0x94B44F26, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetSplLock(@THREAD thread: Thread) {
		if (this.splOwner === thread) return 0;
		if (!this.networkPoolReady) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) {
			return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		}
		this.splSemaphore ??= thread.manager.semaphores.create('SceNetSpl', 0, 1, 1);
		return this.takeSpl(thread, 1);
	}

	@nativeFunction(0x515B2F33, 150, {preferGuestExport: true})
	@I32 sceNetSplUnlock(@I32 token: number, @THREAD thread: Thread) {
		return token ? thread.rescheduleAfterWake(this.releaseSpl(thread)) : 0;
	}

	private get networkPoolReady() {
		return this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.hasMemoryPool;
	}

	private takeSpl(thread: Thread, acquired: number, resumeSleep = false) {
		const finish = sceNet_lib.finishSplWait({net: this, thread, acquired, resumeSleep});
		const wait = thread.manager.semaphores.wait(thread, this.splSemaphore!, 1, null, AcceptCallbacks.NO, false, finish);
		return typeof wait === 'number' ? finish(wait) : wait;
	}

	private releaseSpl(thread: Thread) {
		if (this.splSemaphore === undefined) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_SEMAPHORE;
		this.splOwner = undefined;
		return thread.manager.semaphores.signal(this.splSemaphore, 1, thread.priority);
	}

	releaseOwnedSpl(thread: Thread) {
		if (this.splOwner === thread) return this.releaseSpl(thread);
	}

	@nativeFunction(0x205E8D17, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetSleepTicks(@U32 channel: number, @U32 ticks: number, @THREAD thread: Thread) {
		if (ticks > maximumNetworkTicks) return networkWaitInvalidTime;
		return this.sceNetSleepMicroseconds(channel, ticks * calloutTickMicroseconds, thread);
	}

	@nativeFunction(0xF6DB0A0B, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetSleepMicroseconds(@U32 channel: number, @U32 micros: number, @THREAD thread: Thread) {
		if (!this.networkPoolReady) return networkWaitInvalidTime;
		if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) return networkWaitInterrupted;
		if (this.clearSleepAbort(thread)) return networkWaitInterrupted;
		const ownsSpl = this.splOwner === thread;
		const info = this.threadInfos?.get(thread.id);
		if (info?.semaphore !== undefined) return this.waitOnThreadRecord(info, info.semaphore, thread, channel, micros, ownsSpl);
		const queue = this.channelWaits ??= new KernelWaitQueue(this, 'sceNetChannelSleep');
		const wait = queue.wait(thread, channel, micros || null, AcceptCallbacks.NO, {
			timeoutResult: networkWaitTimeout,
			finish: ownsSpl ? sceNet_lib.finishChannelWait({net: this, thread}) : undefined,
		});
		if (ownsSpl) this.releaseSpl(thread);
		return wait;
	}

	private waitOnThreadRecord(info: NetThreadInfo, semaphore: number, thread: Thread, channel: number, micros: number, ownsSpl: boolean) {
		const sleep: NetThreadSleep = {thread, channel, ownsSpl, result: 0};
		const finish = sceNet_lib.finishRecordWait({net: this, info, sleep});
		const wait = thread.manager.semaphores.wait(thread, semaphore, 1, null, AcceptCallbacks.NO, false, finish);
		if (typeof wait === 'number') return wait === 0 ? this.channelWaitResult(thread, 0) : wait;

		info.sleep = sleep;
		this.context.memory.sw(info.block.low + threadInfoChannel, channel);
		if (micros) {
			const callout = info.block.low + threadInfoCallout;
			sleep.alarm = thread.manager.alarms.createInternal(micros, callout, sceNet_lib.expireRecordWait({net: this, info, sleep}));
			this.context.memory.sw(callout + calloutArgument, info.block.low);
			this.context.memory.sw(callout + calloutDelay, micros);
			this.context.memory.sw(callout + calloutFlags, calloutActive | calloutPending);
			this.context.memory.sw(callout + calloutAlarm, sleep.alarm);
		}
		wait.resultOnRelease = 0;
		wait.cancel = sceNet_lib.cancelRecordWait({net: this, info, sleep, cancel: wait.cancel});
		wait.release = sceNet_lib.releaseRecordWait({thread, semaphore});
		if (ownsSpl) this.releaseSpl(thread);
		return wait;
	}

	private clearRecordWait(info: NetThreadInfo, sleep: NetThreadSleep) {
		if (info.sleep !== sleep) return;
		info.sleep = undefined;
		this.context.memory.sw(info.block.low + threadInfoChannel, 0);
		if (sleep.alarm !== undefined) {
			sleep.thread.manager.alarms.cancel(sleep.alarm);
			this.context.memory.sw(info.block.low + threadInfoCallout + calloutFlags, 0);
		}
	}

	private signalRecordWait(info: NetThreadInfo, sleep: NetThreadSleep, result: number, priority: number) {
		sleep.result = result;
		const preempt = sleep.thread.manager.semaphores.signal(info.semaphore!, 1, priority);
		return preempt === true && sleep.thread.running;
	}

	private finishSleep(thread: Thread, result: number, ownsSpl: boolean) {
		if (!ownsSpl || this.splSemaphore === undefined) return this.channelWaitResult(thread, result);
		const lock = this.takeSpl(thread, result, true);
		if (typeof lock === 'number') return lock;
		// Return the channel result only after reacquiring the network lock.
		thread.suspendUntilDone(lock);
	}

	private channelWaitResult(thread: Thread, result: number) {
		if (result !== networkWaitTimeout) return this.clearSleepAbort(thread) ? networkWaitInterrupted : result;
		const info = this.threadInfos?.get(thread.id);
		if (info) {
			const address = info.block.low + threadInfoWaitFlags;
			this.context.memory.sw(address, this.context.memory.lwu(address) & ~threadWaitTimedOut);
		}
		return result;
	}

	@nativeFunction(0x7574FDA1, 150, {preferGuestExport: true})
	@I32 sceNetWakeup(@U32 channel: number, @THREAD caller: Thread) {
		return this.wakeChannel(-1, channel, caller);
	}

	@nativeFunction(0xB8C4A858, 150, {preferGuestExport: true})
	@I32 sceNetWakeThreadOnChannel(@I32 threadId: number, @U32 channel: number, @THREAD caller: Thread) {
		return this.wakeChannel(threadId, channel, caller);
	}

	private wakeChannel(threadId: number, channel: number, caller: Thread) {
		let reschedule = false;
		for (const info of this.threadInfos?.values() ?? []) {
			const sleep = info.sleep;
			if (!sleep || sleep.channel !== channel || (threadId >= 0 && sleep.thread.id !== threadId)) continue;
			reschedule = this.signalRecordWait(info, sleep, 0, caller.priority) || reschedule;
		}
		for (const waiter of this.channelWaits?.entries.slice() ?? []) {
			if (waiter.value !== channel || (threadId >= 0 && waiter.thread.id !== threadId)) continue;
			waiter.finish(0);
			if (waiter.thread.running && waiter.thread.priority < caller.priority) reschedule = true;
		}
		return caller.rescheduleAfterWake(reschedule);
	}

	@nativeFunction(0xC9C97945, 150, {preferGuestExport: true})
	@I32 sceNetAbortThreadRecord(@U32 address: number, @THREAD caller: Thread) {
		const info = this.findThreadInfo(address);
		return info ? caller.rescheduleAfterWake(this.abortRecordWait(info, caller.priority)) : SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
	}

	private abortRecordWait(info: NetThreadInfo, priority: number) {
		// Older saves can have a record whose sleeper still uses the shared queue.
		const legacyWait = this.channelWaits?.entries.find(waiter => this.threadInfos?.get(waiter.thread.id) === info);
		if (legacyWait) {
			legacyWait.finish(networkWaitInterrupted);
			return legacyWait.thread.running && legacyWait.thread.priority < priority;
		}
		const address = info.block.low + threadInfoWaitFlags;
		this.context.memory.sw(address, this.context.memory.lwu(address) | threadWaitAborted);
		return info.sleep ? this.signalRecordWait(info, info.sleep, networkWaitInterrupted, priority) : false;
	}

	abortSleep(thread: Thread, priority: number) {
		const info = this.threadInfos?.get(thread.id);
		if (info) return this.abortRecordWait(info, priority);
		const waiter = this.channelWaits?.entries.find(entry => entry.thread === thread);
		if (!waiter) {
			const pending = this.pendingSleepAborts ??= new Set();
			for (const target of pending) {
				if (thread.manager.threadUids.get(target.id) !== target) pending.delete(target);
			}
			pending.add(thread);
			return false;
		}
		waiter.finish(networkWaitInterrupted);
		return thread.running && thread.priority < priority;
	}

	clearSleepAbort(thread: Thread) {
		const pending = this.pendingSleepAborts?.delete(thread) ?? false;
		const info = this.threadInfos?.get(thread.id);
		if (!info) return pending;
		const address = info.block.low + threadInfoWaitFlags;
		const flags = this.context.memory.lwu(address);
		if (!(flags & threadWaitAborted)) return pending;
		this.context.memory.sw(address, flags & ~threadWaitAborted);
		return true;
	}

	stopSynchronization(thread: Thread) {
		const semaphore = this.splSemaphore;
		this.splOwner = this.splSemaphore = undefined;
		this.pendingSleepAborts?.clear();
		let sleepers = this.channelWaits?.finishAll(networkWaitInterrupted, thread.priority) ?? false;
		for (const info of this.threadInfos?.values() ?? []) {
			if (info.sleep) sleepers = this.signalRecordWait(info, info.sleep, networkWaitInterrupted, thread.priority) || sleepers;
		}
		const contenders = semaphore !== undefined && thread.manager.semaphores.delete(semaphore, thread.priority);
		return sleepers === true || contenders === true;
	}

	@nativeFunction(0xCA3CF5EB, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@U32 sceNetThreadEnter(@THREAD thread: Thread) {
		const info = this.threadInfos?.get(thread.id) ?? this.createThreadInfo(thread);
		if (!info) return 0;
		const {memory} = this.context, address = info.block.low;
		if (info.semaphore === undefined) {
			info.semaphore = thread.manager.semaphores.create('SceNetThreadInfo', 0, 0, 1);
			memory.sw(address + threadInfoSemaphore, info.semaphore);
		}
		if (!info.keepSemaphore) memory.sh(address + threadInfoEntries, memory.lhu(address + threadInfoEntries) + 1);
		this.changeThreadInfoReferences(address, 1);
		memory.sw(address + threadInfoErrno, 0);
		return address;
	}

	@nativeFunction(0x757085B0, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetThreadLeave(@U32 address: number, @I32 error: number, @THREAD thread: Thread) {
		const info = this.findThreadInfo(address);
		if (!info) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const {memory} = this.context;
		const entries = info.keepSemaphore ? undefined : memory.lhu(address + threadInfoEntries);
		if (entries === 0) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		memory.sw(address + threadInfoErrno, error);
		this.changeThreadInfoReferences(address, -1);
		if (entries !== undefined) memory.sh(address + threadInfoEntries, entries - 1);
		const wake = entries === 1 && this.deleteThreadInfoSemaphore(info, thread);
		return thread.rescheduleAfterWake(wake, error ? -1 : 0);
	}

	@nativeFunction(0xBB2B3DDB, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@U32 sceNetGetThreadInfo(@I32 threadId: number) {
		return this.threadInfos?.get(threadId)?.block.low ?? 0;
	}

	@nativeFunction(0x6D5D42D7, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@U32 sceNetLockThreadInfo(@I32 threadId: number) {
		const address = this.sceNetGetThreadInfo(threadId);
		if (address) this.changeThreadInfoReferences(address, 1);
		return address;
	}

	@nativeFunction(0xC21E18B2, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetUnlockThreadInfo(@U32 address: number) {
		if (!this.findThreadInfo(address)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		this.changeThreadInfoReferences(address, -1);
		return 0;
	}

	private changeThreadInfoReferences(address: number, delta: number) {
		const {memory} = this.context;
		memory.sh(address + threadInfoReferences, memory.lhu(address + threadInfoReferences) + delta);
	}

	@nativeFunction(0x435843CB, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetGetThreadErrno(@THREAD thread: Thread) {
		return this.getThreadErrno(thread.id) ?? SceKernelErrors.ERROR_NET_NO_SPACE;
	}

	getThreadErrno(threadId: number) {
		const address = this.sceNetGetThreadInfo(threadId);
		return address ? this.context.memory.lw(address + threadInfoErrno) : undefined;
	}

	@nativeFunction(0xD861EF33, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetSetThreadErrno(@I32 error: number, @THREAD thread: Thread) {
		const address = this.sceNetGetThreadInfo(thread.id);
		if (!address) return SceKernelErrors.ERROR_NET_NO_SPACE;
		this.context.memory.sw(address + threadInfoErrno, error);
		return 0;
	}

	@nativeFunction(0x45452B7B, 150, {preferGuestExport: true, disableInsideInterrupt: true})
	@I32 sceNetThreadBusyCount() {
		for (const {block} of this.threadInfos?.values() ?? []) {
			if (this.context.memory.lh(block.low + threadInfoReferences) > 0) return SceKernelErrors.ERROR_NET_THREAD_BUSY;
		}
		return 0;
	}

	private createThreadInfo(thread: Thread) {
		const {moduleManager, memory} = this.context;
		const net = moduleManager.getInitializedInstance('sceNet', sceNet);
		// The paired sceNet binaries share a version number. Their Ad Hoc client
		// revisions distinguish the two thread record lifetimes seen on disc.
		const keepSemaphore = moduleManager.getGuestModuleVersion('sceNetAdhoc_Library') === 0x0102;
		const size = keepSemaphore ? threadInfoSize : legacyThreadInfoSize;
		const block = net?.allocatePoolMemory(size, 'SceNetThreadInfo');
		if (!block) return undefined;
		try {
			this.threadInfoList ??= this.context.memoryManager.userPartition.allocateLow(8, 'SceNetThreadList', 4);
		} catch (error) {
			block.deallocate();
			if (error instanceof OutOfMemoryError) return undefined;
			throw error;
		}
		memory.memset(block.low, 0, size);
		memory.sw(block.low + threadInfoUid, thread.id);
		const info: NetThreadInfo = {block, keepSemaphore};
		(this.threadInfos ??= new Map()).set(thread.id, info);
		this.writeThreadInfoLinks();
		return info;
	}

	private writeThreadInfoLinks() {
		const {memory} = this.context;
		const root = this.threadInfoList!.low;
		const records = [...this.threadInfos!.values()];
		let previous = root;
		for (const {block} of records) {
			memory.sw(previous, block.low);
			memory.sw(block.low + 4, previous);
			previous = block.low;
		}
		memory.sw(previous, 0);
		memory.sw(root + 4, previous);
	}

	private findThreadInfo(address: number) {
		for (const info of this.threadInfos?.values() ?? []) {
			if (info.block.low === (address & Memory.MASK)) return info;
		}
	}

	private deleteThreadInfoSemaphore(info: NetThreadInfo, thread: Thread) {
		const semaphore = info.semaphore;
		info.semaphore = undefined;
		return semaphore !== undefined && thread.manager.semaphores.delete(semaphore, thread.priority) === true;
	}

	freeThreadInfo(threadId: number, caller: Thread) {
		const info = this.threadInfos?.get(threadId);
		if (!info) return undefined;
		if (this.context.memory.lh(info.block.low + threadInfoReferences) > 0) return SceKernelErrors.ERROR_NET_THREAD_BUSY;
		this.threadInfos!.delete(threadId);
		this.writeThreadInfoLinks();
		this.cancelCallout(info.block.low + threadInfoCallout);
		const wake = this.deleteThreadInfoSemaphore(info, caller);
		info.block.deallocate();
		return wake;
	}

	stopThreadInfo(caller: Thread) {
		let wake = false;
		for (const info of this.threadInfos?.values() ?? []) {
			wake = this.deleteThreadInfoSemaphore(info, caller) || wake;
			info.block.deallocate();
		}
		this.threadInfos?.clear();
		this.threadInfoList?.deallocate();
		this.threadInfoList = undefined;
		return wake;
	}

	@nativeFunction(0x25CC373A, 150, {preferGuestExport: true})
	@I32 sceNetCalloutInit(@U32 address: number) {
		const {memory} = this.context;
		if ((address & 3) || !memory.isValidRange(address, calloutSize)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		this.cancelCallout(address & Memory.MASK);
		memory.memset(address, 0, calloutSize);
		return 0;
	}

	@nativeFunction(0x7C86FBA4, 150, {preferGuestExport: true})
	@I32 sceNetCalloutReset(@U32 address: number, @U32 ticks: number, @U32 callback: number, @U32 argument: number, @THREAD caller: Thread) {
		if (ticks > maximumNetworkTicks) return 0;
		return this.setCallout(address, Math.max(1, ticks) * calloutTickMicroseconds, callback, argument, caller);
	}

	@nativeFunction(0xA8B6205A, 150, {preferGuestExport: true})
	@I32 sceNetCalloutResetMicroseconds(@U32 address: number, @U32 micros: number, @U32 callback: number, @U32 argument: number, @THREAD caller: Thread) {
		return this.setCallout(address, Math.max(1, micros), callback, argument, caller);
	}

	private setCallout(address: number, delay: number, callback: number, argument: number, caller: Thread) {
		const {memory, threadManager} = this.context;
		if ((address & 3) || !memory.isValidRange(address, calloutSize) || !memory.isValidRange(callback, 4)) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		const options = this.context.moduleManager.getByName('sceNet').getInstance(sceNet)!.calloutOptions;
		if (!options) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		if (!this.calloutWorker) {
			try {
				const thread = this.createWorker('SceNetCallout', options);
				thread.kernelEntry = sceNet_lib.runCallout({net: this, thread});
				this.calloutWorker = thread;
				thread.start();
				thread.suspend();
			} catch (error) {
				if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_NET_NO_SPACE;
				throw error;
			}
		}

		const key = address & Memory.MASK;
		this.cancelCallout(key);
		const callout: NetCallout = {address: key, callback, argument, gp: caller.state.GP};
		(this.callouts ??= new Map()).set(key, callout);
		callout.alarm = threadManager.alarms.createInternal(delay, address, sceNet_lib.activateCallout({net: this, callout}));
		memory.writeInt32(address + calloutCallback, callback);
		memory.writeInt32(address + calloutArgument, argument);
		memory.writeInt32(address + calloutDelay, delay);
		memory.writeInt32(address + calloutFlags, calloutActive | calloutPending);
		memory.writeInt32(address + calloutAlarm, callout.alarm);
		return 0;
	}

	@nativeFunction(0xA93A93E9, 150, {preferGuestExport: true})
	@I32 sceNetCalloutStop(@U32 address: number) {
		const {memory} = this.context;
		if ((address & 3) || !memory.isValidRange(address, calloutSize)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (this.cancelCallout(address & Memory.MASK)) memory.writeInt32(address + calloutCallback, 0);
		memory.writeInt32(address + calloutFlags, memory.readUInt32(address + calloutFlags) & ~(calloutActive | calloutPending));
		return 0;
	}

	private cancelCallout(address: number) {
		const callout = this.callouts?.get(address);
		if (!callout) return false;
		this.callouts!.delete(address);
		if (callout.alarm !== undefined) this.context.threadManager.alarms.cancel(callout.alarm);
		else {
			const index = this.readyCallouts?.indexOf(callout) ?? -1;
			if (index >= 0) this.readyCallouts!.splice(index, 1);
		}
		return true;
	}

	private runCallout(thread: Thread) {
		const callout = this.readyCallouts?.shift();
		if (!callout) {
			thread.suspend();
			return;
		}
		this.callouts!.delete(callout.address);
		const {memory} = this.context;
		memory.writeInt32(callout.address + calloutFlags, memory.readUInt32(callout.address + calloutFlags) & ~calloutPending);
		memory.writeInt32(callout.address + calloutCallback, 0);
		thread.state.GP = callout.gp;
		thread.kernelEntry = undefined;
		thread.beginCallback(callout.callback, [callout.argument], sceNet_lib.finishCallout({net: this, thread}));
	}

	stopCallouts(caller: Thread) {
		for (const address of this.callouts?.keys() ?? []) this.cancelCallout(address);
		const worker = this.calloutWorker;
		this.calloutWorker = undefined;
		if (worker && (worker !== caller || !worker.inCallback)) this.deleteWorker(worker, 'Network callout worker stopped');
	}

	private deleteWorker(worker: Thread, reason: string) {
		worker.stop(reason);
		if (worker.manager.threadUids.get(worker.id) !== worker) return;
		worker.delete();
		worker.manager.threadUids.remove(worker.id);
	}
}

export class sceNetIfhandle {
	private dropRate = 0;
	private dropDuration = 0;
	private dropUntil = 0;
	private dropRandom = 0x12345678;

	constructor(private context: EmulatorContext) {
		this.context.netManager?.setPacketDropCheck(() => this.shouldDropPacket());
	}

	@nativeFunction(0xFD8585E1, 150, {disableInsideInterrupt: true})
	@I32 sceNetSetDropRate(@U32 rate: number, @U32 duration: number) {
		this.dropRate = rate;
		this.dropDuration = duration;
		this.dropUntil = 0;
		return 0;
	}

	shouldDropPacket() {
		const rate = this.dropRate ?? 0;
		if (!rate) return false;
		const now = this.context.threadManager.clock.eventMicroseconds;
		if (now < this.dropUntil) return true;
		if (rate < 100) {
			// Keep the simulated loss sequence reproducible across save states.
			this.dropRandom = (Math.imul(this.dropRandom ?? 0x12345678, 1664525) + 1013904223) >>> 0;
			if (this.dropRandom >= rate * (0x100000000 / 100)) return false;
		}
		this.dropUntil = now + (this.dropDuration ?? 0) * 1000;
		return true;
	}

	@nativeFunction(0xC80181A2, 150, {disableInsideInterrupt: true})
	@I32 sceNetGetDropRate(@U32 rate: number, @U32 duration: number) {
		const memory = this.context.memory;
		if ((rate & 3) === 0 && memory.isValidRange(rate, 4)) memory.sw(rate, this.dropRate ?? 0);
		if ((duration & 3) === 0 && memory.isValidRange(duration, 4)) memory.sw(duration, this.dropDuration ?? 0);
		return 0;
	}
}

export class sceNetIfhandle_driver {
    private readonly allocations = new Map<number, MemoryPartition>();
    // Undefined selects the HLE allocator. -1 records that the guest sceNet PRX closed its VPL.
    private interfacePoolId?: number;
    private interfacePoolPeak = 0;
    private interfaceEventFlag = 0;
    private receiveHead = 0;
    private receiveTail = 0;
    private filteredReceivePackets?: number[];
    private ethernetHandles?: Map<number, number>;
    private attachedEthernetRecords?: Set<number>;
    private ethernetTransitions?: Map<number, EthernetTransition>;
    private pendingAttach?: EthernetTransition;
    private pendingDetach?: EthernetTransition;
    private packetCallbacks?: {filterReceive: number; filterTransmit: number; consumeReceive: number};
    private mbufConfiguration?: readonly [number, number, number, number];

    private static readonly finishEthernetTransition = registerStateCallback('netIfhandle.finishEthernetTransition', (
        {driver, thread, notice}: {driver: sceNetIfhandle_driver; thread: Thread; notice: EthernetTransition}, result: number,
    ) => {
        driver.finishTransition(thread, notice, result);
    });

    private static readonly cancelEthernetTransition = registerStateCallback('netIfhandle.cancelEthernetTransition', (
        {driver, thread, notice, cancel}: {driver: sceNetIfhandle_driver; thread: Thread; notice: EthernetTransition; cancel?: () => void},
    ) => {
        cancel?.();
        driver.removeTransition(notice, thread.priority);
    });

    private static readonly finishDeviceCallback = registerStateCallback('netIfhandle.finishDeviceCallback',
        (thread: Thread, result: number, resultHigh: number) => {
            thread.state.V0 = result;
            thread.state.V1 = resultHigh;
        });

    private static readonly beginLinkChange = registerStateCallback('netIfhandle.beginLinkChange',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}) => driver.beginLinkChange(change));

    private static readonly grantLinkLock = registerStateCallback('netIfhandle.grantLinkLock',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}, result: number) => {
            if (result !== 0) return;
            driver.armLinkChange(change);
            change.thread.kernelEntry = sceNetIfhandle_driver.beginLinkChange({driver, change});
        });

    private static readonly applyLinkChange = registerStateCallback('netIfhandle.applyLinkChange',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}) => driver.applyLinkChange(change, change.thread.state.V0));

    private static readonly finishLinkCallback = registerStateCallback('netIfhandle.finishLinkCallback',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}) => driver.waitForLinkResult(change));

    private static readonly finishLinkChange = registerStateCallback('netIfhandle.finishLinkChange',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}, result: number) => driver.finishLinkChange(change, result));

    private static readonly releaseLinkWait = registerStateCallback('netIfhandle.releaseLinkWait',
        ({thread, signal}: EthernetLinkChange) => thread.manager.semaphores.releaseWaiter(signal, thread));

    private static readonly abandonLinkChange = registerStateCallback('netIfhandle.abandonLinkChange',
        ({driver, change}: {driver: sceNetIfhandle_driver; change: EthernetLinkChange}, status: number) => {
            change.net.releaseOwnedSpl(change.thread);
            change.splToken = undefined;
            driver.finishLinkChange(change, SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED);
            change.previousExit?.(status);
        });

    private static readonly finishReceiveFilter = registerStateCallback('netIfhandle.finishReceiveFilter', (
        {driver, thread, packet, consumed}: {driver: sceNetIfhandle_driver; thread: Thread; packet: number; consumed: boolean},
        result: number,
    ) => {
        if (result < 0) driver.releaseMbufs(thread, packet, true, 'result', true);
        else if (!consumed) driver.queueFilteredReceive(thread, packet);
    });

    private static readonly finishTransmitFilter = registerStateCallback('netIfhandle.finishTransmitFilter', (
        {driver, thread, handle, packet, wake}: {driver: sceNetIfhandle_driver; thread: Thread; handle: number; packet: number; wake: boolean},
        result: number,
    ) => {
        if (result >= 0) {
            const next = driver.finishTransmitPacket(thread, packet, wake, true);
            if (next !== undefined) thread.state.V0 = next;
            return;
        }
        const release = driver.releaseRejectedTransmit(thread, handle, packet, wake, true);
        if (release) release.finish(release);
    });

    private static readonly resumeTransmitDequeue = registerStateCallback('netIfhandle.resumeTransmitDequeue', (
        {driver, thread, handle}: {driver: sceNetIfhandle_driver; thread: Thread; handle: number}, release: MbufRelease,
    ) => {
        const next = driver.dequeueTransmitPacket(thread, handle, true, release.preempt);
        if (next !== undefined) thread.state.V0 = next;
    });

    private static readonly finishExternalRelease = registerStateCallback('netIfhandle.finishExternalRelease', (
        {driver, thread, release}: {driver: sceNetIfhandle_driver; thread: Thread; release: MbufRelease},
    ) => {
        driver.finishReleasedMbuf(thread, release, true);
        if (driver.runMbufRelease(thread, release, true)) release.finish(release);
    });

    private static readonly finishMbufReturn = registerStateCallback('netIfhandle.finishMbufReturn', (
        {thread, returnField}: {thread: Thread; returnField: 'next' | 'result' | null}, release: MbufRelease,
    ) => {
        const value = returnField === null ? 0 : release[returnField];
        thread.state.V0 = value;
        if (release.preempt) thread.rescheduleAfterWake(true, value);
    });

    private static readonly resumeMbufConcat = registerStateCallback('netIfhandle.resumeMbufConcat', (
        {driver, thread, concat}: {driver: sceNetIfhandle_driver; thread: Thread; concat: MbufConcat}, release: MbufRelease,
    ) => {
        concat.preempt = release.preempt || concat.preempt;
        driver.appendMbufs(thread, concat, release.next, true);
    });

    private static readonly resumeMbufPullup = registerStateCallback('netIfhandle.resumeMbufPullup', (
        {driver, thread, pullup}: {driver: sceNetIfhandle_driver; thread: Thread; pullup: MbufPullup}, release: MbufRelease,
    ) => {
        pullup.preempt = release.preempt || pullup.preempt;
        const head = driver.gatherMbufPrefix(thread, pullup, release.next, true);
        if (head !== undefined) thread.state.V0 = head;
    });

    constructor(private context: EmulatorContext) { }

    private get net() { return this.context.moduleManager.getByName('sceNet').getInstance(sceNet)!; }

    private get dropControl() {
        return this.context.moduleManager.getByName('sceNetIfhandle').getInstance(sceNetIfhandle)!;
    }

    private get semaphores() {
        return this.context.moduleManager.getByName('ThreadManForUser').getInstance(ThreadManForUserSema)!;
    }

    private get variablePools() {
        return this.context.moduleManager.getByName('ThreadManForUser').getInstance(ThreadManForUserVpl)!;
    }

    private get selectedInterfacePoolId() {
        const id = this.interfacePoolId;
        if (id === -1 && this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.hasMemoryPool) {
            return undefined;
        }
        return id;
    }

    @nativeFunction(0x0C391E9F, 150)
    @I32 sceNetIfhandleCreatePool(@THREAD thread: Thread, @U32 size: number) {
        const id = this.variablePools.sceKernelCreateVpl('SceNet', 2, 0, size, thread);
        if (id > 0) {
            this.interfacePoolId = id;
            this.interfacePoolPeak = 0;
        }
        return id;
    }

    @nativeFunction(0x29ED84C5, 150)
    @I32 sceNetIfhandleDeletePool(@THREAD thread: Thread) {
        return thread.rescheduleAfterWake(this.deleteInterfacePool(thread.priority));
    }

    private deleteInterfacePool(priority: number) {
        const id = this.interfacePoolId;
        this.interfacePoolId = -1;
        return id !== undefined && id > 0 && this.variablePools.deletePool(id, priority) === true;
    }

    @nativeFunction(0x2162EE67, 150)
    @I32 sceNetIfhandlePollSema(@I32 id: number, @I32 count: number) {
        return this.semaphores.sceKernelPollSema(id, count);
    }

    @nativeFunction(0x30602CE9, 150)
    @I32 sceNetIfhandleSignalSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number) {
        return this.semaphores.sceKernelSignalSema(thread, id, count);
    }

    @nativeFunction(0xD5DA7B3C, 150)
    @I32 sceNetIfhandleWaitSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @U32 timeout: number) {
        if (!thread.isKernelMode && timeout >= 0x80000000) return SceKernelErrors.ERROR_NET_INVALID_ARG;
        return this.semaphores.sceKernelWaitSema(thread, id, count, this.context.memory.getPointerStream(timeout));
    }

    @nativeFunction(0x30F69334, 150)
    @I32 sceNetIfhandleInit(@THREAD thread: Thread, @I32 eventFlag: number) {
        const preempt = this.closeEthernetHandles(thread);
        this.interfaceEventFlag = eventFlag;
        this.receiveHead = this.receiveTail = 0;
        this.dropControl.sceNetSetDropRate(0, 0);
        return preempt ? thread.rescheduleAfterWake(true) : 0;
    }

    @nativeFunction(0xB9096E48, 150)
    @VOID sceNetIfhandleTerm(@THREAD thread: Thread) {
        thread.rescheduleAfterWake(this.terminateInterfaces(thread));
    }

    terminateCommonNetwork(thread: Thread) {
        const id = this.interfacePoolId;
        const pool = id !== undefined && id > 0 ? this.variablePools.getPool(id) : undefined;
        // Draining queued packets must not give a waiting allocator memory from a pool about to be deleted.
        const poolWake = pool?.waiters.finishAll(SceKernelErrors.ERROR_KERNEL_WAIT_DELETE, thread.priority);
        const interfaceWake = this.terminateInterfaces(thread);
        const deleteWake = id !== undefined && id > 0 && this.deleteInterfacePool(thread.priority);
        return interfaceWake || poolWake === true || deleteWake;
    }

    private terminateInterfaces(thread: Thread) {
        this.interfaceEventFlag = 0;
        const {preempt} = this.releasePackets(thread, this.takeReceivePackets());
        return this.closeEthernetHandles(thread) || preempt === true;
    }

    private closeEthernetHandles(thread: Thread) {
        let wake = false;
        for (const [handle, record] of this.ethernetHandles ?? []) {
            wake = this.destroyEthernetHandle(thread, handle, record) || wake;
        }
        return wake;
    }

    @nativeFunction(0x16042084, 150)
    @I32 sceNetCreateIfhandleEther(@U32 handle: number) {
        const {memory, threadManager} = this.context;
        if (!handle || (handle & 3) || !memory.isValidRange(handle, 4)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const handles = this.ethernetHandles ??= new Map();
        if (handles.has(handle)) return SceKernelErrors.ERROR_BUSY;
        if (handles.size >= ethernetHandleLimit) return SceKernelErrors.ERROR_OUT_OF_MEMORY;
        const record = this.interfacePoolId === undefined && !this.net.hasMemoryPool
            ? 0 : this.sceNetMallocInternal(ethernetRecordSize);
        memory.sw(handle, record);
        if (!record) return SceKernelErrors.ERROR_OUT_OF_MEMORY;
        memory.memset(record, 0, ethernetRecordSize);
        const semaphores = threadManager.semaphores;
        memory.sw(record + ethernetCommandSignalOffset, semaphores.create('SceNetIoctlSema', 1, 0, 255));
        memory.sw(record + ethernetCommandLockOffset, semaphores.create('SceNetIoctlOKSema', 1, 1, 1));
        handles.set(handle, record);
        return 0;
    }

    @nativeFunction(0xC9344A59, 150)
    @I32 sceNetDestroyIfhandleEther(@THREAD thread: Thread, @U32 handle: number) {
        if (!handle) return SceKernelErrors.ERROR_INVALID_POINTER;
        const record = this.ethernetHandles?.get(handle);
        if (!record) return SceKernelErrors.ERROR_NOT_FOUND;
        return thread.rescheduleAfterWake(this.destroyEthernetHandle(thread, handle, record));
    }

    private destroyEthernetHandle(thread: Thread, handle: number, record: number) {
        const {memory, threadManager} = this.context;
        this.ethernetHandles!.delete(handle);
        this.attachedEthernetRecords?.delete(record);
        let wake = false;
        for (const notice of this.ethernetTransitions?.values() ?? []) {
            if (notice.handle === handle) wake = this.removeTransition(notice, thread.priority) || wake;
        }
        const semaphores = threadManager.semaphores;
        const sendWake = semaphores.delete(memory.lw(record + ethernetCommandSignalOffset), thread.priority);
        const lockWake = semaphores.delete(memory.lw(record + ethernetCommandLockOffset), thread.priority);
        const packets = this.takeReceivePackets(record).concat(this.takeTransmitPackets(handle));
        // Interface event records use the same next-pointer slot as packet fragments.
        const eventHead = memory.lwu(record + ethernetEventHeadOffset);
        const packetWake = this.releasePackets(thread, [...packets, eventHead]).preempt;
        const recordWake = this.freeInterfaceAllocation(thread, record);
        return packetWake || recordWake || sendWake === true || lockWake === true || wake;
    }

    @nativeFunction(0x9CBA24D4, 150)
    @U32 sceNetFindIfhandleEther(@PTR name: Stream | null) {
        if (!name?.available) return 0;
        const {memory} = this.context;
        for (const [handle, record] of this.ethernetHandles ?? []) {
            const storedName = memory.getPointerStream(record + ethernetNameOffset);
            if (compareBytes(storedName, name.slice(), Infinity, true) === 0) return handle;
        }
        return 0;
    }

    findAttachedEthernetRecord(address: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, 6)) return 0;
        const mac = memory.readBytes(address, 6);
        for (const record of this.attachedEthernetRecords ?? []) {
            if (memory.readBytes(record + ethernetMacOffset, 6).every((byte, index) => byte === mac[index])) return record;
        }
        return 0;
    }

    listAttachedEthernetRecords() { return Array.from(this.attachedEthernetRecords ?? []); }

    @nativeFunction(0xC5623112, 150)
    @I32 sceNetGetIfhandleEtherMac(@U32 handle: number, @U32 output: number) {
        const {memory} = this.context;
        const record = this.ethernetHandles?.get(handle);
        if (!record) return SceKernelErrors.ERROR_NOT_FOUND;
        if (!memory.isValidRange(output, 6)) return SceKernelErrors.ERROR_INVALID_POINTER;
        memory.copy(record + ethernetMacOffset, output, 6);
        return 0;
    }

    @nativeFunction(0xC6D14282, 150)
    @I32 sceNetSetIfhandleContext(@U32 handle: number, @U32 value: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 8)) return SceKernelErrors.ERROR_INVALID_POINTER;
        memory.sw(handle + ethernetContextOffset, value);
        return 0;
    }

    @nativeFunction(0xD5AD6DEA, 150)
    @U32 sceNetGetIfhandleContext(@U32 handle: number) {
        const {memory} = this.context;
        return (handle & 3) === 0 && memory.isValidRange(handle, 8) ? memory.lwu(handle + ethernetContextOffset) : 0;
    }

    @nativeFunction(0xAE81C0CB, 150)
    @I32 sceNetAttachIfhandleEther(@THREAD thread: Thread, @U32 handle: number, @U32 mac: number, @PTR name: Stream | null) {
        const {memory} = this.context;
        if (!handle || !name?.available || !memory.isValidRange(mac, 6)) return SceKernelErrors.ERROR_INVALID_POINTER;
        if (this.pendingAttach) return SceKernelErrors.ERROR_BUSY;
        const record = this.ethernetHandles?.get(handle);
        if (!record) return SceKernelErrors.ERROR_NOT_FOUND;
        if (!memory.isValidRange(handle, 44)) return SceKernelErrors.ERROR_INVALID_POINTER;

        const nameBytes = name.readBytes(Math.min(name.available, 16));
        const terminator = nameBytes.indexOf(0);
        memory.memset(handle + transmitHeadOffset, 0, 20);
        memory.memset(record + ethernetNameOffset, 0, 16);
        memory.writeUint8Array(record + ethernetNameOffset, terminator < 0 ? nameBytes : nameBytes.subarray(0, terminator));
        memory.writeUint8Array(record + ethernetMacOffset, memory.readBytes(mac, 6));
        return this.beginTransition(thread, handle, record, attachEventBit);
    }

    @nativeFunction(0x54D1AEA1, 150)
    @I32 sceNetDetachIfhandleEther(@THREAD thread: Thread, @U32 handle: number) {
        if (!handle) return SceKernelErrors.ERROR_INVALID_POINTER;
        if (this.pendingDetach) return SceKernelErrors.ERROR_BUSY;
        const record = this.ethernetHandles?.get(handle);
        if (!record) return SceKernelErrors.ERROR_NOT_FOUND;
        const {preempt} = this.releasePackets(thread, this.takeReceivePackets(record));
        const wait = this.beginTransition(thread, handle, record, detachEventBit);
        return typeof wait === 'number' && preempt ? thread.rescheduleAfterWake(true, wait) : wait;
    }

    private beginTransition(thread: Thread, handle: number, record: number, bit: EthernetTransition['bit']) {
        const {semaphores, eventFlags} = this.context.threadManager;
        const netintr = this.interfaceEventFlag === 0
            ? this.context.moduleManager.getByName('sceNet_lib').getInstance(sceNet_lib)
            : undefined;
        const eventFlag = netintr?.getNetintrEventFlag() ?? this.interfaceEventFlag;
        const semaphore = semaphores.create(bit === attachEventBit ? 'SceNetAttachIfhandleEther' : 'SceNetDetachIfhandleEther', 1, 0, 1);
        const notice = {handle, record, semaphore, bit};
        (this.ethernetTransitions ??= new Map()).set(semaphore, notice);
        if (bit === attachEventBit) this.pendingAttach = notice;
        else this.pendingDetach = notice;
        const signal = eventFlags.set(eventFlag, bit, thread.priority);
        if (typeof signal === 'number') {
            this.removeTransition(notice, thread.priority);
            return signal;
        }
        const finish = sceNetIfhandle_driver.finishEthernetTransition({driver: this, thread, notice});
        const wait = this.semaphores.wait(thread, semaphore, 1, null, AcceptCallbacks.NO, finish);
        if (typeof wait === 'number') {
            this.finishTransition(thread, notice, wait);
            return thread.rescheduleAfterWake(signal, wait);
        }
        wait.cancel = sceNetIfhandle_driver.cancelEthernetTransition({driver: this, thread, notice, cancel: wait.cancel});
        return wait;
    }

    private removeTransition(notice: EthernetTransition, priority: number) {
        if (!this.ethernetTransitions?.delete(notice.semaphore)) return false;
        if (this.pendingAttach === notice) this.pendingAttach = undefined;
        if (this.pendingDetach === notice) this.pendingDetach = undefined;
        return this.context.threadManager.semaphores.delete(notice.semaphore, priority) === true;
    }

    private finishTransition(thread: Thread, notice: EthernetTransition, result: number) {
        const current = this.ethernetTransitions?.has(notice.semaphore);
        this.removeTransition(notice, thread.priority);
        if (!current || result !== 0) return;
        if (notice.bit === attachEventBit) {
            (this.attachedEthernetRecords ??= new Set()).add(notice.record);
        } else {
            this.attachedEthernetRecords?.delete(notice.record);
            this.releasePackets(thread, this.takeTransmitPackets(notice.handle));
        }
    }

    acknowledgeNetintrTransitions(thread: Thread, events: number) {
        let record: number | undefined;
        const {semaphores} = thread.manager;
        if ((events & attachEventBit) && this.pendingAttach) {
            const {memory} = this.context;
            record = this.pendingAttach.record;
            const flags = record + ethernetFlagsOffset;
            memory.sh(flags, memory.lhu(flags) | ethernetInterfaceDefaultFlags);
            memory.sw(record + ethernetMtuOffset, ethernetDefaultMtu);
            memory.sw(record + ethernetEventTailOffset, record + ethernetEventHeadOffset);
            semaphores.signal(this.pendingAttach.semaphore, 1, thread.priority);
        }
        if ((events & detachEventBit) && this.pendingDetach) {
            record = this.pendingDetach.record;
            semaphores.signal(this.pendingDetach.semaphore, 1, thread.priority);
        }
        return record;
    }

    configureEthernetInterface(net: sceNet_lib, thread: Thread, name: Stream | null, operation: boolean | EthernetInterfaceOperation) {
        const {memory} = this.context;
        const record = this.findAttachedRecordByName(name);
        const handle = record && this.findEthernetHandle(thread, record);
        if (!handle || !record) return SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE;
        if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const lock = memory.lw(record + ethernetCommandLockOffset);
        const signal = memory.lw(record + ethernetCommandSignalOffset);
        const change: EthernetLinkChange = {
            thread, net, record, handle, lock, signal, up: operation === true,
            query: typeof operation === 'boolean' ? undefined : operation,
        };
        const {semaphores} = thread.manager;
        if (change.query?.kind === 'ioctl' && !change.query.blocking) {
            if (semaphores.poll(lock, 1) !== 0) return SceKernelErrors.ERROR_NET_INTERFACE_BUSY;
        } else if (change.query?.kind !== 'syncIoctl') {
            const wait = semaphores.wait(thread, lock, 1, null, AcceptCallbacks.NO, false,
                sceNetIfhandle_driver.grantLinkLock({driver: this, change}));
            if (wait !== 0) return wait;
        }
        this.armLinkChange(change);
        return thread.state.continueAfterSyscall(sceNetIfhandle_driver.beginLinkChange({driver: this, change}));
    }

    private findAttachedRecordByName(name: Stream | null) {
        if (!name?.available) return undefined;
        for (const record of this.attachedEthernetRecords ?? []) {
            const stored = this.context.memory.getPointerStream(record + ethernetNameOffset, 16);
            if (compareBytes(stored, name.slice(), 16, true) === 0) return record;
        }
        return undefined;
    }

    private armLinkChange(change: EthernetLinkChange) {
        change.previousExit = change.thread.onExit;
        change.thread.onExit = change.exit = sceNetIfhandle_driver.abandonLinkChange({driver: this, change});
    }

    private beginLinkChange(change: EthernetLinkChange) {
        const {net, thread} = change;
        thread.kernelEntry = undefined;
        const spl = net.sceNetSplLock(thread);
        if (typeof spl === 'number') return this.applyLinkChange(change, spl);
        thread.kernelEntry = sceNetIfhandle_driver.applyLinkChange({driver: this, change});
        thread.suspendUntilDone(spl);
    }

    private applyLinkChange(change: EthernetLinkChange, spl: number) {
        const {memory} = this.context;
        const {thread, handle, record, up, query} = change;
        thread.kernelEntry = undefined;
        if (spl !== 0 && spl !== 1) {
            thread.state.V0 = this.finishLinkChange(change, spl);
            return;
        }
        change.splToken = spl;
        if (!this.attachedEthernetRecords?.has(record) || this.ethernetHandles?.get(handle) !== record) {
            thread.state.V0 = this.finishLinkChange(change, SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE);
            return;
        }
        if (query?.kind === 'ioctl') {
            this.applyInterfaceIoctl(change, query.command, query.request);
            return;
        }
        if (query) {
            const result = query.kind === 'syncIoctl' ? this.pollInterfaceIoctl(change, query.output)
                : this.dispatchInterfaceQuery(thread, record, query);
            thread.state.V0 = this.finishLinkChange(change, result);
            return;
        }

        const previous = memory.lhu(record + ethernetFlagsOffset);
        this.applyInterfaceFlags(change, up ? previous | ethernetInterfaceUp : previous & ~ethernetInterfaceUp);
    }

    private applyInterfaceFlags(change: EthernetLinkChange, flags: number, ioctlRequest?: number) {
        const {memory} = this.context;
        const {thread, handle, record} = change;
        const up = change.up = (flags & ethernetInterfaceUp) !== 0;
        const address = record + ethernetFlagsOffset;
        memory.sh(address, flags);
        memory.sw(record + ethernetCommandResultOffset, 0);
        const running = (flags & ethernetInterfaceRunning) !== 0;
        const updateDriverFlags = up && running && (flags & ethernetInterfacePromiscuous) !== 0;
        if (up === running && !updateDriverFlags) {
            thread.state.V0 = this.finishLinkChange(change, 0);
            return;
        }
        const offset = updateDriverFlags ? ethernetIoctlCallbackOffset : up ? ethernetUpCallbackOffset : ethernetDownCallbackOffset;
        const callback = memory.lwu(handle + offset);
        const args = [handle];
        let stack: number | undefined;
        if (updateDriverFlags && ioctlRequest === undefined) {
            stack = thread.state.SP - 48;
            if (stack < thread.stackPartition.low || !memory.isValidRange(stack, 32)) {
                thread.state.V0 = this.finishLinkChange(change, SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                return;
            }
            memory.memset(stack, 0, 32);
            memory.copy(record + ethernetNameOffset, stack, 16);
            memory.sh(stack + 16, flags);
            ioctlRequest = stack;
        }
        if (updateDriverFlags) args.push(5, ioctlRequest!);
        this.issueInterfaceCommand(change, callback, args, stack);
    }

    private issueInterfaceCommand(change: EthernetLinkChange, callback: number, args: number[], stack?: number) {
        const {memory} = this.context;
        const {thread, record} = change;
        change.pending = true;
        memory.sw(record + ethernetCommandPendingOffset, memory.lw(record + ethernetCommandPendingOffset) + 1);
        if (this.isGuestCallbackAddress(callback)) {
            thread.beginCallback(callback, args, sceNetIfhandle_driver.finishLinkCallback({driver: this, change}));
            if (stack !== undefined) thread.state.SP = stack;
        } else {
            this.waitForLinkResult(change);
        }
    }

    private waitForLinkResult(change: EthernetLinkChange) {
        const {memory} = this.context;
        const {net, thread, handle, record, up, signal, query} = change;
        if (this.ethernetHandles?.get(handle) === record) {
            if (query?.kind === 'ioctl' && query.command === EthernetIoctlCommand.SetMtu) {
                const mtu = memory.lw(query.request + 16);
                memory.sw(record + ethernetMtuOffset, mtu);
                memory.sw(record + ethernetMtuOffset + 4, mtu >> 31);
            } else {
                const address = record + ethernetFlagsOffset;
                const flags = memory.lhu(address);
                memory.sh(address, up ? flags | ethernetInterfaceRunning : flags & ~ethernetInterfaceRunning);
            }
        }
        if (query?.kind === 'ioctl' && !query.blocking) {
            thread.state.V0 = this.finishLinkChange(change, 0);
            return;
        }
        if (change.splToken) {
            net.releaseOwnedSpl(thread);
            change.splToken = undefined;
        }
        const wait = thread.manager.semaphores.wait(thread, signal, 1, null, AcceptCallbacks.NO, false,
            sceNetIfhandle_driver.finishLinkChange({driver: this, change}));
        if (typeof wait === 'number') {
            thread.state.V0 = this.finishLinkChange(change, wait);
        } else {
            wait.release = sceNetIfhandle_driver.releaseLinkWait(change);
            thread.suspendUntilDone(wait);
        }
    }

    private finishLinkChange(change: EthernetLinkChange, result: number) {
        const {memory} = this.context;
        const {net, thread, handle, record, lock, previousExit, query} = change;
        const live = this.ethernetHandles?.get(handle) === record;
        const deferred = query?.kind === 'ioctl' && !query.blocking && result === 0;
        if (change.pending && live && !deferred) {
            const pending = record + ethernetCommandPendingOffset;
            memory.sw(pending, Math.max(0, memory.lw(pending) - 1));
            if (result === 0) result = memory.lw(record + ethernetCommandResultOffset);
        }
        if (change.splToken) net.releaseOwnedSpl(thread);
        if (thread.onExit === change.exit) thread.onExit = previousExit;
        if (live && !deferred && (query?.kind !== 'syncIoctl' || result === 0)) {
            thread.manager.semaphores.signal(lock, 1, thread.priority);
        }
        return result;
    }

    private pollInterfaceIoctl({thread, record, signal}: EthernetLinkChange, output: number) {
        const {memory} = this.context;
        const pending = record + ethernetCommandPendingOffset;
        while (memory.lw(pending) > 0) {
            if (thread.manager.semaphores.poll(signal, 1) !== 0) return SceKernelErrors.ERROR_NET_INTERFACE_BUSY;
            memory.sw(pending, memory.lw(pending) - 1);
        }
        memory.sw(output, memory.lwu(record + ethernetCommandResultOffset));
        return 0;
    }

    private applyInterfaceIoctl(change: EthernetLinkChange, command: number, request: number) {
        const {memory} = this.context;
        const {thread, handle, record} = change;
        memory.sw(record + ethernetCommandPendingOffset, 0);
        memory.sw(record + ethernetCommandResultOffset, 0);
        if (command === EthernetIoctlCommand.SetFlags) {
            const previous = memory.lhu(record + ethernetFlagsOffset);
            const requested = memory.lhu(request + 16);
            const flags = (previous & ~ethernetInterfaceMutableFlags) | (requested & ethernetInterfaceMutableFlags);
            this.applyInterfaceFlags(change, flags, request);
            return;
        }
        if (command === EthernetIoctlCommand.SetMtu && memory.lw(request + 16) <= ethernetDefaultMtu) {
            const callback = memory.lwu(handle + ethernetIoctlCallbackOffset);
            this.issueInterfaceCommand(change, callback, [handle, 1, request]);
            return;
        }
        const result = this.queryInterfaceIoctl(thread, record, command, request);
        thread.state.V0 = this.finishLinkChange(change, result);
    }

    private queryInterfaceIoctl(thread: Thread, record: number, command: number, request: number) {
        const {memory} = this.context;
        switch (command) {
            case EthernetIoctlCommand.GetFlags:
                memory.sh(request + 16, memory.lhu(record + ethernetFlagsOffset));
                return 0;
            case EthernetIoctlCommand.GetMtu:
                memory.sw(request + 16, memory.lwu(record + ethernetMtuOffset));
                return 0;
            case EthernetIoctlCommand.GetAddress:
                return this.dispatchInterfaceQuery(thread, record, {kind: 'address', output: request + 18});
        }
        const output = memory.lwu(request + 16);
        switch (command) {
            case EthernetIoctlCommand.SetEventFlag:
                if ((output & 3) || !memory.isValidRange(output, 8)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                return this.dispatchInterfaceQuery(thread, record, {kind: 'setEventFlag', flag: memory.lw(output), mask: memory.lwu(output + 4)});
            case EthernetIoctlCommand.GetEventFlag:
                return this.dispatchInterfaceQuery(thread, record, {kind: 'eventFlag', output, argument: output + 4});
            case EthernetIoctlCommand.GetEvent:
                return this.dispatchInterfaceQuery(thread, record, {kind: 'event', output, argument: output + 4});
            default:
                return SceKernelErrors.ERROR_NET_INTERFACE_COMMAND_UNSUPPORTED;
        }
    }

    private dispatchInterfaceQuery(thread: Thread, record: number, request: EthernetInterfaceQuery) {
        const {memory} = this.context;
        if (request.kind === 'address') {
            if (!memory.isValidRange(request.output, 6)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
            memory.copy(record + ethernetMacOffset, request.output, 6);
            return 0;
        }
        if (request.kind === 'setEventFlag') {
            memory.sw(record + ethernetEventFlagOffset, request.flag);
            memory.sw(record + ethernetEventMaskOffset, request.mask);
            const head = record + ethernetEventHeadOffset;
            if (!request.flag || !request.mask) {
                this.releasePackets(thread, [memory.lwu(head)]);
                memory.sw(head, 0);
                memory.sw(record + ethernetEventTailOffset, head);
            } else if (!memory.lwu(head)) {
                memory.sw(record + ethernetEventTailOffset, head);
            }
            return 0;
        }
        const {output, argument} = request;
        if ((output & 3) || (argument & 3) || !memory.isValidRange(output, 4) || !memory.isValidRange(argument, 4)) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        if (request.kind === 'eventFlag') {
            const flag = memory.lwu(record + ethernetEventFlagOffset);
            const mask = memory.lwu(record + ethernetEventMaskOffset);
            memory.sw(output, flag);
            memory.sw(argument, mask);
            return 0;
        }
        const head = record + ethernetEventHeadOffset;
        const notice = memory.lwu(head);
        if ((notice & 3) || !memory.isValidRange(notice, ethernetEventSize)) return SceKernelErrors.ERROR_NET_NO_EVENT;
        const next = memory.lwu(notice);
        const event = memory.lwu(notice + 8);
        const value = memory.lwu(notice + 12);
        memory.sw(head, next);
        if (next && !(next & 3) && memory.isValidRange(next, 8)) memory.sw(next + 4, head);
        else memory.sw(record + ethernetEventTailOffset, head);
        this.freeInterfaceAllocation(thread, notice);
        memory.sw(output, event);
        memory.sw(argument, value);
        return 0;
    }

    @nativeFunction(0xB8188F96, 150)
    @I32 sceNetIfhandleGetAttachEther(@THREAD thread: Thread, @U32 record: number, @U32 semaphore: number) {
        return this.readEthernetNotice(thread, record, semaphore, attachEventBit);
    }

    @nativeFunction(0x4FB43BCE, 150)
    @I32 sceNetIfhandleGetDetachEther(@THREAD thread: Thread, @U32 record: number, @U32 semaphore: number) {
        return this.readEthernetNotice(thread, record, semaphore, detachEventBit);
    }

    @nativeFunction(0x8FCB05A1, 150)
    @VOID sceNetIfhandleIfUp(@THREAD thread: Thread, @U32 record: number) {
        const handle = this.findEthernetHandle(thread, record);
        if (handle) this.callDeviceCallback(thread, handle, ethernetUpCallbackOffset);
    }

    @nativeFunction(0xEAD3A759, 150)
    @VOID sceNetIfhandleIfDown(@THREAD thread: Thread, @U32 record: number) {
        const handle = this.findEthernetHandle(thread, record);
        if (handle) this.callDeviceCallback(thread, handle, ethernetDownCallbackOffset);
    }

    @nativeFunction(0x0296C7D6, 150)
    @VOID sceNetIfhandleIfIoctl(@THREAD thread: Thread, @U32 record: number, @U32 command: number, @U32 argument: number) {
        if (!this.context.memory.isValidAddress(argument) || (!thread.isKernelMode && argument >= 0x80000000)) return;
        const handle = this.findEthernetHandle(thread, record);
        if (handle) this.callDeviceCallback(thread, handle, ethernetIoctlCallbackOffset, [command, argument]);
    }

    @nativeFunction(0xB1F5BB87, 150)
    @VOID sceNetIfhandleIfStart(@THREAD thread: Thread, @U32 record: number, @U32 packet: number) {
        const handle = this.findEthernetHandle(thread, record);
        const {memory} = this.context;
        if (!handle || (packet & 3) || !memory.isValidRange(packet, 8)) return;
        const tail = memory.lwu(handle + transmitTailOffset);
        if (tail && ((tail & 3) || !memory.isValidRange(tail, 8))) return;
        memory.sw(packet + 4, 0);
        if (tail) memory.sw(tail + 4, packet);
        else memory.sw(handle + transmitHeadOffset, packet);
        memory.sw(handle + transmitTailOffset, packet);
        memory.sw(handle + transmitCountOffset, memory.lw(handle + transmitCountOffset) + 1);
        this.callDeviceCallback(thread, handle, ethernetStartCallbackOffset);
    }

    private findEthernetHandle(thread: Thread, record: number) {
        if (!record || (!thread.isKernelMode && record >= 0x80000000)) return undefined;
        const {memory} = this.context;
        for (const [handle, registered] of this.ethernetHandles ?? []) {
            if (registered === record && memory.isValidRange(handle, 36) && memory.lwu(handle) === record) return handle;
        }
        return undefined;
    }

    private callDeviceCallback(thread: Thread, handle: number, offset: number, args: number[] = []) {
        const address = this.context.memory.lwu(handle + offset);
        if (!this.canInvokeGuestCallback(thread, address)) return;
        this.invokeGuestCallback(thread, address, [handle, ...args], sceNetIfhandle_driver.finishDeviceCallback(thread));
    }

    private invokeGuestCallback(thread: Thread, address: number, args: number[], finish: (result: number, high: number) => void) {
        // The driver routine runs in the caller's thread and may wait for an interface completion.
        return thread.state.continueAfterSyscall(() => thread.beginCallback(address, args, finish));
    }

    private canInvokeGuestCallback(thread: Thread, address: number) {
        return !thread.state.insideInterrupt && this.isGuestCallbackAddress(address);
    }

    private isGuestCallbackAddress(address: number) {
        return (address & 3) === 0 && this.context.memory.isValidRange(address, 4);
    }

    private readEthernetNotice(thread: Thread, record: number, semaphore: number, bit: EthernetTransition['bit']) {
        const {memory} = this.context;
        if ((record & 3) || (semaphore & 3) || !memory.isValidRange(record, 4) || !memory.isValidRange(semaphore, 4) ||
            (!thread.isKernelMode && (record >= 0x80000000 || semaphore >= 0x80000000))) {
            return SceKernelErrors.ERROR_NET_INVALID_ARG;
        }
        const notice = bit === attachEventBit ? this.pendingAttach : this.pendingDetach;
        if (!notice) return SceKernelErrors.ERROR_NET_NO_INTERFACE_EVENT;
        memory.sw(record, notice.record);
        memory.sw(semaphore, notice.semaphore);
        if (bit === attachEventBit) this.pendingAttach = undefined;
        else this.pendingDetach = undefined;
        return 0;
    }

    private allocationAt(address: number) {
        const physical = address & Memory.MASK;
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        return this.allocations.get(physical) ?? net?.findPoolMemory(physical, interfaceAllocation);
    }

    private releaseAllocation(block: MemoryPartition) {
        this.allocations.delete(block.low);
        block.deallocate();
    }

    private *messageFragments(address: number): Generator<MessageFragment | undefined> {
        const memory = this.context.memory;
        const visited = new Set<number>();
        while (address) {
            const physical = address & Memory.MASK;
            if ((address & 3) || !memory.isValidRange(address, messageHeaderSize) || visited.has(physical)) {
                yield undefined;
                return;
            }
            const length = memory.lw(address + messageLengthOffset);
            if (length < 0) {
                yield undefined;
                return;
            }
            visited.add(physical);
            const next = memory.lwu(address);
            yield {address, data: memory.lwu(address + messageDataOffset), length};
            address = next;
        }
    }

    @nativeFunction(0x4C2886CB, 150)
    @I32 sceNetGetMallocStatInternal(@THREAD thread: Thread, @U32 stat: number) {
        const output = this.context.memory.getPointerStream(stat);
        const id = this.selectedInterfacePoolId;
        if (id === undefined) return this.net.sceNetGetMallocStat(output);
        if (!output || output.available < 12 || (!thread.isKernelMode && stat >= 0x80000000)) {
            return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        }
        const pool = this.variablePools.getPool(id);
        if (!pool) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        output.writeUInt32(pool.capacity).writeUInt32(this.interfacePoolPeak).writeUInt32(pool.freeSize);
        return 0;
    }

    @nativeFunction(0x15CFE3C0, 150)
    @U32 sceNetMallocInternal(@U32 size: number) {
        const id = this.selectedInterfacePoolId;
        if (id !== undefined) {
            const pool = this.variablePools.getPool(id);
            if (!pool) return 0;
            const address = pool.tryAllocate(size);
            if (address === undefined) return 0;
            this.interfacePoolPeak = Math.max(this.interfacePoolPeak, pool.capacity - pool.freeSize);
            return address;
        }
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        if (net?.hasMemoryPool) return net.allocatePoolMemory(size, interfaceAllocation)?.low ?? 0;
        const partition = this.context.memoryManager.userPartition;
        if (!size || size > partition.size) return 0;
        const reserved = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        try {
            const block = partition.allocateLow(reserved, interfaceAllocation, memoryBlockAlignment);
            this.allocations.set(block.low, block);
            return block.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0x76BAD213, 150)
    @I32 sceNetFreeInternal(@THREAD thread: Thread, @U32 address: number) {
        return this.freeInterfaceAllocation(thread, address) ? thread.rescheduleAfterWake(true) : 0;
    }

    private freeInterfaceAllocation(thread: Thread, address: number) {
        const block = this.allocationAt(address);
        if (block) {
            this.releaseAllocation(block);
            return false;
        }
        const id = this.selectedInterfacePoolId;
        if (id === undefined || !address || (!thread.isKernelMode && address >= 0x80000000)) return false;
        const pool = this.variablePools.getPool(id);
        return pool?.free(address & Memory.MASK) ? pool.handoff(thread.priority) : false;
    }

    private allocateMbuf(kind: number, header: boolean) {
        if (this.selectedInterfacePoolId === undefined && !this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.hasMemoryPool) {
            return 0;
        }
        const address = this.sceNetMallocInternal(mbufSize);
        if (!address) return 0;
        const {memory} = this.context;
        memory.sw(address, 0);
        memory.sw(address + 4, 0);
        memory.sw(address + messageDataOffset, address + (header ? mbufPacketDataOffset : mbufInlineDataOffset));
        memory.sh(address + messageKindOffset, kind);
        memory.sh(address + messageTypeOffset, header ? messageHasPacketHeader : 0);
        if (header) memory.sw(address + messageAuxiliaryOffset, 0);
        return address;
    }

    @nativeFunction(0x0FB8AE0D, 150)
    @VOID sceNetIfhandleResetMbufConfig() {
        this.mbufConfiguration = undefined;
    }

    @nativeFunction(0x62B20015, 150)
    @VOID sceNetIfhandleSetMbufConfig(@U32 first: number, @U32 pullupMinimum: number, @U32 third: number, @U32 fourth: number) {
        this.mbufConfiguration = [first, pullupMinimum, third, fourth];
    }

    @nativeFunction(0x5FB31C72, 150)
    @I32 sceNetIfhandleGetMbufConfig(@THREAD thread: Thread, @U32 first: number, @U32 second: number, @U32 third: number, @U32 fourth: number) {
        const {memory} = this.context;
        const outputs = [first, second, third, fourth];
        for (const address of outputs) {
            if (address && ((address & 3) || !memory.isValidRange(address, 4) || (!thread.isKernelMode && address >= 0x80000000))) {
                return SceKernelErrors.ERROR_NET_INVALID_ARG;
            }
        }
        for (const [index, address] of outputs.entries()) {
            if (address) memory.sw(address, this.mbufConfiguration?.[index] ?? 0);
        }
        return 0;
    }

    @nativeFunction(0xA493AA5F, 150)
    @U32 sceNetMGet(@I32 _allocationMode: number, @I32 kind: number) {
        return this.allocateMbuf(kind, false);
    }

    @nativeFunction(0x59F0D619, 150)
    @U32 sceNetMGetclr(@I32 _allocationMode: number, @I32 kind: number) {
        const address = this.allocateMbuf(kind, false);
        if (address) this.context.memory.memset(address + mbufInlineDataOffset, 0, mbufSize - mbufInlineDataOffset);
        return address;
    }

    @nativeFunction(0x4CF15C43, 150)
    @U32 sceNetMGethdr(@I32 _allocationMode: number, @I32 kind: number) {
        return this.allocateMbuf(kind, true);
    }

    @nativeFunction(0xF8825DC4, 150)
    @U32 sceNetMFree(@THREAD thread: Thread, @U32 message: number) {
        return this.releaseMbufs(thread, message, false, 'next');
    }

    private newMbufRelease(message: number, chain: boolean, finish: MbufRelease['finish']): MbufRelease {
        return {frames: message ? [{message, chain, auxiliaryPending: false}] : [], next: 0, result: 0, preempt: false, finish};
    }

    private releaseMbufs(thread: Thread, message: number, chain: boolean, returnField: 'next' | 'result' | null, resuming = false) {
        const release = this.newMbufRelease(message, chain, sceNetIfhandle_driver.finishMbufReturn({thread, returnField}));
        if (!this.runMbufRelease(thread, release, resuming)) return;
        const value = returnField === null ? 0 : release[returnField];
        return release.preempt ? thread.rescheduleAfterWake(true, value) : value;
    }

    private runMbufRelease(thread: Thread, release: MbufRelease, resuming: boolean): boolean {
        const {memory} = this.context;
        const id = this.selectedInterfacePoolId;
        const pool = id === undefined ? undefined : this.variablePools.getPool(id);
        while (release.frames.length) {
            const frame = release.frames[release.frames.length - 1];
            const {message} = frame;
            const size = this.allocationAt(message)?.size ?? pool?.allocationSize(message & Memory.MASK) ?? 0;
            if (size < messageHeaderSize || (message & 3) || (!thread.isKernelMode && message >= 0x80000000)) {
                if (release.frames.length === 1) release.result = SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                release.frames.pop();
                continue;
            }
            const flags = size >= mbufInlineDataOffset ? memory.lhu(message + messageTypeOffset) : 0;
            if (frame.auxiliaryPending) memory.sw(message + messageAuxiliaryOffset, 0);
            else if ((flags & messageHasPacketHeader) && size >= messageAuxiliaryOffset + 4) {
                const auxiliary = memory.lwu(message + messageAuxiliaryOffset);
                if (auxiliary && !release.frames.some(frame => (frame.message & Memory.MASK) === (auxiliary & Memory.MASK))) {
                    frame.auxiliaryPending = true;
                    release.frames.push({message: auxiliary, chain: true, auxiliaryPending: false});
                    continue;
                }
            }
            const external = (flags & messageExternalStorage) !== 0 && size >= mbufExternalPreviousOffset + 4;
            if (external) {
                // The circular links connect headers sharing the same external storage.
                const next = memory.lwu(message + mbufExternalNextOffset);
                if ((next & Memory.MASK) === (message & Memory.MASK)) {
                    const data = memory.lwu(message + mbufExternalDataOffset);
                    const callback = memory.lwu(message + mbufExternalReleaseOffset);
                    if (!(flags & messageExternalPool) && callback) {
                        if (this.isGuestCallbackAddress(callback)) {
                            const args = [data, memory.lwu(message + mbufExternalArgumentOffset), memory.lwu(message + mbufExternalSizeOffset)];
                            if (thread.state.insideInterrupt) {
                                // The release must finish on the interrupt stack before freeing the packet header.
                                this.context.interruptManager.callGuestHandler(thread.state, callback, args);
                            } else {
                                const finish = sceNetIfhandle_driver.finishExternalRelease({driver: this, thread, release});
                                if (!resuming) this.invokeGuestCallback(thread, callback, args, finish);
                                else thread.beginCallback(callback, args, finish);
                                return false;
                            }
                        }
                    } else release.preempt = this.freeInterfaceAllocation(thread, data) || release.preempt;
                } else {
                    const previous = memory.lwu(message + mbufExternalPreviousOffset);
                    if (memory.isValidRange(next, mbufExternalPreviousOffset + 4) && memory.isValidRange(previous, mbufExternalNextOffset + 4)) {
                        memory.sw(next + mbufExternalPreviousOffset, previous);
                        memory.sw(previous + mbufExternalNextOffset, next);
                    }
                }
            }
            this.finishReleasedMbuf(thread, release, external);
        }
        return true;
    }

    private finishReleasedMbuf(thread: Thread, release: MbufRelease, external: boolean) {
        const {memory} = this.context;
        const frame = release.frames[release.frames.length - 1];
        const {message} = frame;
        if (external) {
            // A guest release callback can still inspect the owning header until it returns.
            memory.sh(message + messageTypeOffset, memory.lhu(message + messageTypeOffset) & ~messageExternalFlags);
            memory.sw(message + mbufExternalArgumentOffset, 0);
        }
        const next = memory.lwu(message);
        release.preempt = this.freeInterfaceAllocation(thread, message) || release.preempt;
        if (release.frames.length === 1) release.next = next;
        if (frame.chain && next && !release.frames.some(parent => (parent.message & Memory.MASK) === (next & Memory.MASK))) {
            frame.message = next;
            frame.auxiliaryPending = false;
        } else release.frames.pop();
    }

    @nativeFunction(0xC3325FDC, 150)
    @U32 sceNetMPrepend(@THREAD thread: Thread, @U32 message: number, @U32 length: number, @I32 _allocationMode: number) {
        const {memory} = this.context;
        if ((message & 3) || !memory.isValidRange(message, mbufInlineDataOffset) || (!thread.isKernelMode && message >= 0x80000000)) return 0;
        const flags = memory.lhu(message + messageTypeOffset);
        const hasHeader = (flags & messageHasPacketHeader) !== 0;
        if (hasHeader && !memory.isValidRange(message, mbufPacketDataOffset)) return 0;
        const prefix = this.allocateMbuf(memory.lhu(message + messageKindOffset), hasHeader);
        if (!prefix) return this.releaseMbufs(thread, message, true, null);

        if (hasHeader) this.moveMbufPacketHeader(message, prefix, flags);
        const headroom = mbufSize - mbufPacketDataOffset;
        if (length < headroom) {
            const data = memory.lwu(prefix + messageDataOffset);
            memory.sw(prefix + messageDataOffset, data + ((headroom - length) & ~3));
        }
        memory.sw(prefix, message);
        memory.sw(prefix + messageLengthOffset, length);
        return prefix;
    }

    private moveMbufPacketHeader(from: number, to: number, flags: number) {
        const {memory} = this.context;
        this.copyMbufPacketHeader(from, to, flags);
        memory.sh(from + messageTypeOffset, flags & ~messageHasPacketHeader);
    }

    private copyMbufPacketHeader(from: number, to: number, flags: number) {
        const {memory} = this.context;
        memory.copy(from + messageInterfaceOffset, to + messageInterfaceOffset, mbufPacketDataOffset - messageInterfaceOffset);
        memory.sh(to + messageTypeOffset, flags & ~messageExternalFlags);
        memory.sw(from + messageAuxiliaryOffset, 0);
    }

    @nativeFunction(0x49EDBB18, 150)
    @U32 sceNetMPullup(@THREAD thread: Thread, @U32 message: number, @I32 length: number) {
        const {memory} = this.context;
        if (!message || (message & 3) || !memory.isValidRange(message, mbufInlineDataOffset) ||
            (!thread.isKernelMode && message >= 0x80000000)) return 0;
        const flags = memory.lhu(message + messageTypeOffset);
        const data = memory.lwu(message + messageDataOffset);
        const fragmentLength = memory.lw(message + messageLengthOffset);
        const next = memory.lwu(message);
        const reuse = !(flags & messageExternalStorage) && next !== 0 && data >= message + mbufInlineDataOffset &&
            length >= 0 && data + length < message + mbufSize;
        if (reuse && fragmentLength >= length) return message;
        if (reuse && fragmentLength >= 0) {
            return this.gatherMbufPrefix(thread, {head: message, remaining: length - fragmentLength, preempt: false}, next, false);
        }

        if (length < 0 || length > mbufSize - mbufPacketDataOffset) return this.releaseMbufs(thread, message, true, null);
        const hasHeader = (flags & messageHasPacketHeader) !== 0;
        if (hasHeader && !memory.isValidRange(message, mbufPacketDataOffset)) return 0;
        const head = this.allocateMbuf(memory.lhu(message + messageKindOffset), hasHeader);
        if (!head) return this.releaseMbufs(thread, message, true, null);
        memory.sw(head + messageLengthOffset, 0);
        if (hasHeader) this.moveMbufPacketHeader(message, head, flags);
        return this.gatherMbufPrefix(thread, {head, remaining: length, preempt: false}, message, false);
    }

    private gatherMbufPrefix(thread: Thread, pullup: MbufPullup, source: number, resuming: boolean): number | undefined {
        const {memory} = this.context;
        const {head} = pullup;
        while ((!resuming || pullup.remaining > 0) && source && source !== head && !(source & 3) && memory.isValidRange(source, messageHeaderSize)) {
            const length = memory.lw(head + messageLengthOffset);
            const inputLength = memory.lw(source + messageLengthOffset);
            const output = memory.lwu(head + messageDataOffset) + length;
            const input = memory.lwu(source + messageDataOffset);
            const room = head + mbufSize - output;
            const count = Math.min(inputLength, room, Math.max(pullup.remaining, this.mbufConfiguration?.[1] ?? 0));
            if (count < 0 || (count > 0 && (!memory.isValidRange(input, count) || !memory.isValidRange(output, count)))) break;
            memory.copy(input, output, count);
            memory.sw(head + messageLengthOffset, length + count);
            memory.sw(source + messageLengthOffset, inputLength - count);
            pullup.remaining -= count;
            if (count === inputLength) {
                const release = this.newMbufRelease(source, false, sceNetIfhandle_driver.resumeMbufPullup({driver: this, thread, pullup}));
                if (!this.runMbufRelease(thread, release, resuming)) return;
                pullup.preempt = release.preempt || pullup.preempt;
                source = release.next;
            } else {
                memory.sw(source + messageDataOffset, input + count);
                if (!count && pullup.remaining > 0) break;
            }
            if (pullup.remaining <= 0) break;
        }

        if (pullup.remaining <= 0) {
            memory.sw(head, source);
            return pullup.preempt ? thread.rescheduleAfterWake(true, head) : head;
        }
        // The input is consumed even when a short chain cannot satisfy the pullup.
        memory.sw(head, source === head ? 0 : source);
        const release = this.newMbufRelease(head, true, sceNetIfhandle_driver.finishMbufReturn({thread, returnField: null}));
        release.preempt = pullup.preempt;
        if (!this.runMbufRelease(thread, release, resuming)) return;
        return release.preempt ? thread.rescheduleAfterWake(true) : 0;
    }

    @nativeFunction(0x3E8DD3F8, 150)
    @VOID sceNetMCat(@THREAD thread: Thread, @U32 message: number, @U32 suffix: number) {
        const {memory} = this.context;
        if (!message || !suffix || (!thread.isKernelMode && (message >= 0x80000000 || suffix >= 0x80000000))) return;
        const seen = new Set<number>();
        let tail: MessageFragment | undefined;
        for (const fragment of this.messageFragments(message)) {
            if (!fragment) return;
            if ((fragment.address & Memory.MASK) === (suffix & Memory.MASK)) return;
            seen.add(fragment.address & Memory.MASK);
            tail = fragment;
        }
        if (!tail || !memory.isValidRange(tail.address, mbufInlineDataOffset)) return;

        this.appendMbufs(thread, {tail, seen, preempt: false}, suffix, false);
    }

    private appendMbufs(thread: Thread, concat: MbufConcat, suffix: number, resuming: boolean) {
        const {memory} = this.context;
        const {tail, seen} = concat;
        const external = memory.lhu(tail.address + messageTypeOffset) & messageExternalStorage;
        for (const fragment of this.messageFragments(suffix)) {
            if (!fragment || seen.has(fragment.address & Memory.MASK) || !memory.isValidRange(fragment.address, mbufInlineDataOffset)) break;
            const end = tail.data + tail.length;
            if (external || tail.data < tail.address + mbufInlineDataOffset || end + fragment.length >= tail.address + mbufSize ||
                !memory.isValidRange(end, fragment.length) || !memory.isValidRange(fragment.data, fragment.length)) {
                memory.sw(tail.address, fragment.address);
                break;
            }
            memory.copy(fragment.data, end, fragment.length);
            tail.length += fragment.length;
            memory.sw(tail.address + messageLengthOffset, tail.length);
            seen.add(fragment.address & Memory.MASK);
            const release = this.newMbufRelease(fragment.address, false, sceNetIfhandle_driver.resumeMbufConcat({driver: this, thread, concat}));
            if (!this.runMbufRelease(thread, release, resuming)) return;
            concat.preempt = release.preempt || concat.preempt;
            if (!release.next) break;
        }
        if (concat.preempt) thread.rescheduleAfterWake(true);
    }

    @nativeFunction(0x456E3146, 150)
    @U32 sceNetMCopym(@THREAD thread: Thread, @U32 message: number, @I32 offset: number, @I32 length: number, @I32 _allocationMode: number) {
        return this.copyMbufChain(thread, message, offset, length, false);
    }

    @nativeFunction(0x6AB53C27, 150)
    @U32 sceNetMDup(@THREAD thread: Thread, @U32 message: number, @I32 offset: number, @I32 length: number, @I32 _allocationMode: number) {
        return this.copyMbufChain(thread, message, offset, length, true);
    }

    private copyMbufChain(thread: Thread, message: number, offset: number, length: number, deep: boolean) {
        const {memory} = this.context;
        if (!message || offset < 0 || length <= 0 || (!thread.isKernelMode && message >= 0x80000000)) return 0;
        const whole = length === mbufCopyAll;
        const copyPacketHeader = offset === 0;
        let head = 0;
        let tail = 0;
        let remaining = length;
        for (const fragment of this.messageFragments(message)) {
            if (!fragment || !memory.isValidRange(fragment.address, mbufInlineDataOffset)) {
                return this.releaseMbufs(thread, head, true, null);
            }
            if (offset > 0 && offset >= fragment.length) {
                offset -= fragment.length;
                continue;
            }
            const flags = memory.lhu(fragment.address + messageTypeOffset);
            const external = (flags & messageExternalStorage) !== 0;
            if ((external && !memory.isValidRange(fragment.address, mbufExternalPreviousOffset + 4)) ||
                (fragment.length > 0 && !memory.isValidRange(fragment.data, fragment.length))) {
                return this.releaseMbufs(thread, head, true, null);
            }
            do {
                const hasHeader = !head && copyPacketHeader && (flags & messageHasPacketHeader) !== 0;
                if (hasHeader && !memory.isValidRange(fragment.address, mbufPacketDataOffset)) return 0;
                const copy = this.allocateMbuf(memory.lhu(fragment.address + messageKindOffset), hasHeader);
                if (!copy) return this.releaseMbufs(thread, head, true, null);
                if (tail) memory.sw(tail, copy);
                else head = copy;
                tail = copy;
                if (hasHeader) {
                    // The firmware transfers the auxiliary link while retaining the source packet header.
                    this.copyMbufPacketHeader(fragment.address, copy, flags);
                    if (!whole) memory.sw(copy + messageTotalLengthOffset, length);
                }

                const input = fragment.data + offset;
                let count = Math.min(remaining, fragment.length - offset);
                if (external && !deep) {
                    if (!this.shareMbufExternalStorage(fragment.address, copy, input, flags)) return this.releaseMbufs(thread, head, true, null);
                } else {
                    const cluster = external ? this.allocateMbufCluster(copy) : 0;
                    const output = cluster || memory.lwu(copy + messageDataOffset);
                    const capacity = cluster ? mbufClusterSize : copy + mbufSize - output;
                    count = Math.min(count, capacity);
                    memory.copy(input, output, count);
                }
                memory.sw(copy + messageLengthOffset, count);
                offset += count;
                if (!whole) remaining -= count;
                if (!remaining) return head;
            } while (offset < fragment.length);
            offset = 0;
        }
        return whole ? head : this.releaseMbufs(thread, head, true, null);
    }

    private shareMbufExternalStorage(from: number, to: number, data: number, flags: number) {
        const {memory} = this.context;
        const next = memory.lwu(from + mbufExternalNextOffset);
        if ((next & 3) || !memory.isValidRange(next, mbufExternalPreviousOffset + 4)) return false;
        memory.copy(from + mbufExternalDataOffset, to + mbufExternalDataOffset, mbufExternalNextOffset - mbufExternalDataOffset);
        memory.sh(to + messageTypeOffset, memory.lhu(to + messageTypeOffset) | (flags & messageExternalFlags));
        memory.sw(to + messageDataOffset, data);
        memory.sw(to + mbufExternalNextOffset, next);
        memory.sw(to + mbufExternalPreviousOffset, from);
        memory.sw(from + mbufExternalNextOffset, to);
        memory.sw(next + mbufExternalPreviousOffset, to);
        return true;
    }

    private allocateMbufCluster(message: number) {
        const data = this.sceNetMallocInternal(mbufClusterSize);
        const {memory} = this.context;
        memory.sw(message + mbufExternalDataOffset, data);
        if (!data) return 0;
        memory.sw(message + mbufExternalReleaseOffset, 0);
        memory.sw(message + mbufExternalSizeOffset, 0);
        memory.sw(message + mbufExternalArgumentOffset, mbufClusterSize);
        memory.sw(message + mbufExternalNextOffset, message);
        memory.sw(message + mbufExternalPreviousOffset, message);
        memory.sw(message + messageDataOffset, data);
        memory.sh(message + messageTypeOffset, memory.lhu(message + messageTypeOffset) | messageExternalFlags);
        return data;
    }

    @nativeFunction(0x1560F143, 150)
    @VOID sceNetMCopyback(@THREAD thread: Thread, @U32 message: number, @I32 offset: number, @I32 length: number, @U32 source: number) {
        const {memory} = this.context;
        if (!message || (message & 3) || !memory.isValidRange(message, mbufInlineDataOffset) ||
            offset < 0 || length < 0 || (length && !memory.isValidRange(source, length)) ||
            (!thread.isKernelMode && message >= 0x80000000)) return;
        const visited = new Set<number>();
        let current = message;
        let writtenEnd = 0;
        let remaining = length;
        while (current && !(current & 3) && memory.isValidRange(current, mbufInlineDataOffset)) {
            const physical = current & Memory.MASK;
            const fragmentLength = memory.lw(current + messageLengthOffset);
            if (fragmentLength < 0 || visited.has(physical)) break;
            visited.add(physical);
            const gap = offset > fragmentLength;
            if (gap) {
                writtenEnd += fragmentLength;
                offset -= fragmentLength;
            } else {
                if (!remaining) break;
                const count = Math.min(remaining, fragmentLength - offset);
                const destination = memory.lwu(current + messageDataOffset) + offset;
                if (count && !memory.isValidRange(destination, count)) break;
                memory.copy(source + length - remaining, destination, count);
                writtenEnd += offset + count;
                remaining -= count;
                if (!remaining) break;
                offset = 0;
            }

            let next = memory.lwu(current);
            if (!next) {
                const kind = memory.lhu(current + messageKindOffset);
                next = gap ? this.sceNetMGetclr(0, kind) : this.allocateMbuf(kind, false);
                if (!next) break;
                memory.sw(next + messageLengthOffset, Math.min(mbufSize - mbufInlineDataOffset, offset + remaining));
                memory.sw(current, next);
            }
            current = next;
        }
        if (memory.isValidRange(message, messageTotalLengthOffset + 4) && (memory.lhu(message + messageTypeOffset) & messageHasPacketHeader) &&
            writtenEnd > memory.lw(message + messageTotalLengthOffset)) {
            memory.sw(message + messageTotalLengthOffset, writtenEnd);
        }
    }

    @nativeFunction(0xE80F00A4, 150)
    @U32 sceNetMPulldown(@THREAD thread: Thread, @U32 message: number, @I32 offset: number, @I32 length: number, @U32 outputOffset: number) {
        const {memory} = this.context;
        if (!message || (message & 3) || !memory.isValidRange(message, mbufInlineDataOffset) ||
            (!thread.isKernelMode && message >= 0x80000000) ||
            (outputOffset && ((outputOffset & 3) || !memory.isValidRange(outputOffset, 4)))) return 0;
        if (offset < 0 || length < 0 || length > mbufClusterSize) return this.releaseMbufs(thread, message, true, null);
        let start: MessageFragment | undefined;
        for (const fragment of this.messageFragments(message)) {
            if (!fragment) break;
            if (offset < fragment.length) {
                start = fragment;
                break;
            }
            offset -= fragment.length;
        }
        if (!start || !memory.isValidRange(start.address, mbufInlineDataOffset)) return this.releaseMbufs(thread, message, true, null);
        const {address, data} = start;
        const suffix = start.length - offset;
        const next = memory.lwu(address);
        if (suffix >= length && (offset === 0 || outputOffset)) {
            if (outputOffset) memory.sw(outputOffset, offset);
            return address;
        }
        if (suffix > length) {
            const split = this.copyMbufChain(thread, address, offset, suffix, false);
            if (!split) return this.releaseMbufs(thread, message, true, null);
            memory.sw(address + messageLengthOffset, offset);
            memory.sw(split, next);
            memory.sw(address, split);
            return split;
        }

        const needed = length - suffix;
        const following = this.readMessageData(next, 0, needed);
        const from = data + offset;
        if (!following || !memory.isValidRange(from, suffix)) return this.releaseMbufs(thread, message, true, null);
        const external = (memory.lhu(address + messageTypeOffset) & messageExternalStorage) !== 0;
        const externalValid = external && memory.isValidRange(address, mbufExternalPreviousOffset + 4);
        const readOnly = external && (!externalValid || memory.lwu(address + mbufExternalReleaseOffset) !== 0 ||
            memory.lwu(address + mbufExternalNextOffset) !== address);
        const end = externalValid ? memory.lwu(address + mbufExternalDataOffset) + memory.lwu(address + mbufExternalArgumentOffset) : address + mbufSize;
        if ((!offset || outputOffset) && !readOnly) {
            const trailing = data + start.length;
            if (end - trailing >= needed && memory.isValidRange(trailing, needed)) {
                memory.writeUint8Array(trailing, following);
                memory.sw(address + messageLengthOffset, start.length + needed);
                this.sceNetMAdj(next, needed);
                if (outputOffset) memory.sw(outputOffset, offset);
                return address;
            }
            if (memory.isValidRange(next, mbufInlineDataOffset)) {
                const nextFlags = memory.lhu(next + messageTypeOffset);
                const nextData = memory.lwu(next + messageDataOffset);
                const dataStart = next + (nextFlags & messageHasPacketHeader ? mbufPacketDataOffset : mbufInlineDataOffset);
                const shifted = nextData - suffix;
                if (!(nextFlags & messageExternalStorage) && shifted >= dataStart && memory.isValidRange(shifted, suffix)) {
                    memory.copy(from, shifted, suffix);
                    memory.sw(next + messageDataOffset, shifted);
                    memory.sw(next + messageLengthOffset, memory.lw(next + messageLengthOffset) + suffix);
                    memory.sw(address + messageLengthOffset, offset);
                    if (outputOffset) memory.sw(outputOffset, 0);
                    return next;
                }
            }
        }

        const insert = this.allocateMbuf(memory.lhu(message + messageKindOffset), false);
        if (!insert) return this.releaseMbufs(thread, message, true, null);
        const destination = length > mbufSize - mbufPacketDataOffset ? this.allocateMbufCluster(insert) : memory.lwu(insert + messageDataOffset);
        if (!destination) {
            // Release the original chain first, as the firmware does if it cannot extend the new header.
            const release = this.newMbufRelease(message, true, sceNetIfhandle_driver.finishMbufReturn({thread, returnField: null}));
            release.frames.unshift({message: insert, chain: false, auxiliaryPending: false});
            if (!this.runMbufRelease(thread, release, false)) return;
            return release.preempt ? thread.rescheduleAfterWake(true) : 0;
        }
        memory.copy(from, destination, suffix);
        memory.writeUint8Array(destination + suffix, following);
        memory.sw(insert + messageLengthOffset, length);
        memory.sw(address + messageLengthOffset, offset);
        this.sceNetMAdj(next, needed);
        memory.sw(insert, next);
        memory.sw(address, insert);
        if (outputOffset) memory.sw(outputOffset, 0);
        return insert;
    }

    @nativeFunction(0x9A6261EC, 150)
    @I32 sceNetMCopydata(@U32 message: number, @I32 offset: number, @I32 length: number, @U32 output: number) {
        if (offset < 0 || length < 0) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        if (!output || !length) return 0;
        const memory = this.context.memory;
        if (!memory.isValidRange(output, length)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        const copied = this.readMessageData(message, offset, length);
        if (!copied) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        memory.writeUint8Array(output, copied);
        return 0;
    }

    private readMessageData(message: number, offset: number, length: number) {
        const memory = this.context.memory;
        const parts: {address: number; length: number}[] = [];
        let remaining = length;
        // Validate the requested span before writing, including links through empty fragments.
        for (const fragment of this.messageFragments(message)) {
            if (!fragment) return undefined;
            if (offset >= fragment.length) {
                offset -= fragment.length;
                continue;
            }
            const count = Math.min(remaining, fragment.length - offset);
            if (!memory.isValidRange(fragment.data, offset + count)) return undefined;
            parts.push({address: fragment.data + offset, length: count});
            remaining -= count;
            if (!remaining) break;
            offset = 0;
        }
        if (remaining) return undefined;

        const copied = new Uint8Array(length);
        let position = 0;
        for (const part of parts) {
            copied.set(memory.readBytes(part.address, part.length), position);
            position += part.length;
        }
        return copied;
    }

    @nativeFunction(0xBFF3CEA5, 150)
    @VOID sceNetMAdj(@U32 message: number, @I32 adjustment: number) {
        const memory = this.context.memory;
        if (!adjustment || !memory.isValidRange(message, messageTotalLengthOffset + 4)) return;
        const fragments: MessageFragment[] = [];
        let total = 0;
        for (const fragment of this.messageFragments(message)) {
            if (!fragment || (fragment.length > 0 && !memory.isValidRange(fragment.data, fragment.length))) return;
            fragments.push(fragment);
            total += fragment.length;
        }
        if (total > 0x7fffffff) return;

        const trim = Math.min(Math.abs(adjustment), total);
        const fromHead = adjustment > 0;
        if (!fromHead) fragments.reverse();
        let remaining = trim;
        for (const {address, data, length} of fragments) {
            if (!remaining) break;
            const removed = Math.min(remaining, length);
            memory.sw(address + messageLengthOffset, length - removed);
            // A whole fragment stays linked as an empty buffer.
            if (fromHead && removed < length) memory.sw(address + messageDataOffset, data + removed);
            remaining -= removed;
        }
        if (memory.lhu(message + messageTypeOffset) & messageHasPacketHeader) {
            memory.sw(message + messageTotalLengthOffset, total - trim);
        }
    }

    @nativeFunction(0xF56FAC82, 150)
    @I32 sceNetMFreem(@THREAD thread: Thread, @U32 message: number) {
        return this.releaseMbufs(thread, message, true, 'result');
    }

    private releasePackets(thread: Thread, packets: readonly number[]) {
        const memory = this.context.memory;
        const id = this.selectedInterfacePoolId;
        const pool = id === undefined ? undefined : this.variablePools.getPool(id);
        let result = 0;
        let freedPoolBuffer = false;
        for (let message of packets) {
            while (message) {
                const block = this.allocationAt(message);
                const address = message & Memory.MASK;
                const size = block?.size ?? pool?.allocationSize(address) ?? 0;
                if (size < messageHeaderSize) {
                    result = SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                    break;
                }
                const next = memory.lwu(message);
                if (block) this.releaseAllocation(block);
                else if (pool?.free(address)) freedPoolBuffer = true;
                else {
                    result = SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                    break;
                }
                message = next;
            }
        }
        return {result, preempt: pool && freedPoolBuffer ? pool.handoff(thread.priority) : false};
    }

    private setInterfaceEvent(thread: Thread | null, bit: number) {
        const id = this.interfaceEventFlag;
        return id > 0 && this.context.threadManager.eventFlags.set(id, bit, thread?.priority ?? -Infinity) === true;
    }

    @nativeFunction(0x0542835F, 150)
    @I32 sceNetIfhandleRegisterPacketCallbacks(@U32 filterReceive: number, @U32 filterTransmit: number, @U32 consumeReceive: number) {
        this.packetCallbacks = {filterReceive, filterTransmit, consumeReceive};
        return 0;
    }

    @nativeFunction(0x773FC77C, 150)
    @I32 sceNetIfhandleUnregisterPacketCallbacks() {
        this.packetCallbacks = undefined;
        return 0;
    }

    @nativeFunction(0xC28F6FF2, 150)
    @VOID sceNetIfEnqueue(@THREAD thread: Thread, @U32 handle: number, @U32 packet: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 4) ||
            (packet & 3) || !memory.isValidRange(packet, messageInterfaceOffset + 4)) return;
        if (this.dropControl.shouldDropPacket()) {
            this.sceNetMFreem(thread, packet);
            return;
        }
        const data = memory.lwu(packet + messageDataOffset);
        if (!memory.isValidRange(data, 14)) return;
        memory.sw(packet + messageInterfaceOffset, memory.lwu(handle));
        if (memory.lbu(data) & 1) {
            const broadcast = memory.readBytes(data, 6).every(byte => byte === 0xff);
            const flag = broadcast ? messageBroadcast : messageMulticast;
            memory.sh(packet + messageTypeOffset, memory.lhu(packet + messageTypeOffset) | flag);
        }
        const etherType = (memory.lbu(data + 12) << 8) | memory.lbu(data + 13);
        if (etherType === interfaceProtocolEtherType) {
            const length = memory.isValidRange(packet + messageTotalLengthOffset, 4) ? memory.lw(packet + messageTotalLengthOffset) : 0;
            const identifier = length >= 16 ? this.readMessageData(packet, 14, 2) : undefined;
            const subtype = identifier ? (identifier[0] << 8) | identifier[1] : 0;
            const consumed = subtype === 1;
            const callback = consumed ? this.packetCallbacks?.consumeReceive :
                subtype === 2 && length >= 48 ? this.packetCallbacks?.filterReceive : undefined;
            if (callback && this.isGuestCallbackAddress(callback)) {
                const finish = sceNetIfhandle_driver.finishReceiveFilter({driver: this, thread, packet, consumed});
                if (!thread.state.insideInterrupt) return this.invokeGuestCallback(thread, callback, [packet], finish);
                finish(this.context.interruptManager.callGuestHandler(thread.state, callback, [packet]));
                return;
            }
            this.sceNetMFreem(thread, packet);
            return;
        }
        this.queueReceivePacket(thread, packet);
    }

    private queueReceivePacket(thread: Thread, packet: number) {
        this.appendReceivePacket(packet);
        if (this.setInterfaceEvent(thread, receiveEventBit)) thread.rescheduleAfterWake(true);
    }

    private queueFilteredReceive(thread: Thread, packet: number) {
        const record = this.context.memory.lwu(packet + messageInterfaceOffset);
        const netintr = this.interfaceEventFlag === 0 && this.attachedEthernetRecords?.has(record)
            ? this.context.moduleManager.getInitializedInstance('sceNet_lib', sceNet_lib)
            : undefined;
        const flag = netintr?.getNetintrEventFlag();
        if (flag === undefined) return this.queueReceivePacket(thread, packet);
        const wake = thread.manager.eventFlags.set(flag, receiveEventBit, thread.priority);
        if (typeof wake === 'number') return this.queueReceivePacket(thread, packet);
        (this.filteredReceivePackets ??= []).push(packet);
        thread.rescheduleAfterWake(wake);
    }

    dequeueFilteredReceive() { return this.filteredReceivePackets?.shift(); }

    releaseFilteredReceive(thread: Thread, packet: number, finish: () => void) {
        const release = this.newMbufRelease(packet, true, finish);
        if (this.runMbufRelease(thread, release, true)) finish();
    }

    private appendReceivePacket(packet: number) {
        const {memory} = this.context;
        memory.sw(packet + 4, 0);
        if (this.receiveTail) memory.sw(this.receiveTail + 4, packet);
        else this.receiveHead = packet;
        this.receiveTail = packet;
    }

    private takeReceivePackets(record?: number) {
        const packets: number[] = [];
        for (let packet = this.sceNetIfhandleIfDequeue(); packet; packet = this.sceNetIfhandleIfDequeue()) {
            packets.push(packet);
        }
        const filtered = this.filteredReceivePackets ?? [];
        if (record === undefined) {
            this.filteredReceivePackets = undefined;
            return packets.concat(filtered);
        }
        this.filteredReceivePackets = filtered.filter(packet => {
            if (this.context.memory.lwu(packet + messageInterfaceOffset) !== record) return true;
            packets.push(packet);
            return false;
        });
        return packets.filter(packet => {
            if (this.context.memory.lwu(packet + messageInterfaceOffset) === record) return true;
            this.appendReceivePacket(packet);
            return false;
        });
    }

    @nativeFunction(0xE440A7D8, 150)
    @U32 sceNetIfhandleIfDequeue() {
        const {memory} = this.context;
        const packet = this.receiveHead;
        if (!packet || (packet & 3) || !memory.isValidRange(packet, 8)) {
            this.receiveHead = this.receiveTail = 0;
            return 0;
        }
        this.receiveHead = memory.lwu(packet + 4);
        if (!this.receiveHead) this.receiveTail = 0;
        memory.sw(packet + 4, 0);
        return packet;
    }

    @nativeFunction(0x16246B99, 150)
    @VOID sceNetIfPrepend(@U32 handle: number, @U32 packet: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 36) ||
            (packet & 3) || !memory.isValidRange(packet, 8)) return;
        memory.sw(packet + 4, memory.lwu(handle + transmitHeadOffset));
        if (!memory.lwu(handle + transmitTailOffset)) memory.sw(handle + transmitTailOffset, packet);
        memory.sw(handle + transmitHeadOffset, packet);
        memory.sw(handle + transmitCountOffset, memory.lw(handle + transmitCountOffset) + 1);
    }

    @nativeFunction(0xF94BAF52, 150)
    @VOID sceNetSendIfEvent(@THREAD thread: Thread, @U32 handle: number, @U32 _event: number, @U32 result: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 4)) return;
        const record = memory.lwu(handle);
        if ((record & 3) || !memory.isValidRange(record, 0x110)) return;
        memory.sw(record + ethernetCommandResultOffset, result);
        this.semaphores.sceKernelSignalSema(thread, memory.lw(record + ethernetCommandSignalOffset), 1);
    }

    @nativeFunction(0x263767F6, 150)
    @VOID sceNetFlagIfEvent(@THREAD thread: Thread, @U32 handle: number, @U32 event: number, @U32 argument: number) {
        const {memory, threadManager} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 4)) return;
        const record = memory.lwu(handle);
        if ((record & 3) || !memory.isValidRange(record, ethernetEventMaskOffset + 4)) return;
        const flag = memory.lw(record + ethernetEventFlagOffset), mask = memory.lwu(record + ethernetEventMaskOffset);
        const tail = memory.lwu(record + ethernetEventTailOffset);
        if (!flag || !mask || (tail & 3) || !memory.isValidRange(tail, 4)) return;
        const node = this.sceNetMallocInternal(ethernetEventSize);
        if (!node) return;
        memory.sw(node, 0);
        memory.sw(node + 4, tail);
        memory.sw(node + 8, event);
        memory.sw(node + 12, argument);
        memory.sw(tail, node);
        memory.sw(record + ethernetEventTailOffset, node);
        thread.rescheduleAfterWake(threadManager.eventFlags.set(flag, mask, thread.priority));
    }

    @nativeFunction(0xE2F4F1C9, 150)
    @U32 sceNetIfDequeue(@THREAD thread: Thread, @U32 handle: number) {
        if ((handle & 3) || !this.context.memory.isValidRange(handle, 36)) return 0;
        return this.dequeueTransmitPacket(thread, handle, false, false);
    }

    private dequeueTransmitPacket(thread: Thread, handle: number, resuming: boolean, wake: boolean) {
        const {memory} = this.context;
        while (true) {
            const packet = this.takeTransmitPacket(handle);
            wake = this.setInterfaceEvent(thread, transmitEventBit) || wake;
            if (!packet || !memory.isValidRange(packet + messageTypeOffset, 2) ||
                !(memory.lhu(packet + messageTypeOffset) & messageRequiresTransmitFilter)) {
                return this.finishTransmitPacket(thread, packet, wake, resuming);
            }
            const callback = this.packetCallbacks?.filterTransmit;
            if (callback && this.isGuestCallbackAddress(callback)) {
                if (!thread.state.insideInterrupt) {
                    const finish = sceNetIfhandle_driver.finishTransmitFilter({driver: this, thread, handle, packet, wake});
                    if (!resuming) return this.invokeGuestCallback(thread, callback, [packet], finish);
                    thread.beginCallback(callback, [packet], finish);
                    return;
                }
                const result = this.context.interruptManager.callGuestHandler(thread.state, callback, [packet]);
                if (result >= 0) return this.finishTransmitPacket(thread, packet, wake, resuming);
            }
            const release = this.releaseRejectedTransmit(thread, handle, packet, wake, resuming);
            if (!release) return;
            wake = release.preempt;
        }
    }

    private releaseRejectedTransmit(thread: Thread, handle: number, packet: number, wake: boolean, resuming: boolean) {
        const release = this.newMbufRelease(packet, true, sceNetIfhandle_driver.resumeTransmitDequeue({driver: this, thread, handle}));
        release.preempt = wake;
        if (this.runMbufRelease(thread, release, resuming)) return release;
    }

    private finishTransmitPacket(thread: Thread, packet: number, wake: boolean, resuming: boolean) {
        if (packet && this.dropControl.shouldDropPacket()) {
            const release = this.newMbufRelease(packet, true, sceNetIfhandle_driver.finishMbufReturn({thread, returnField: null}));
            release.preempt = wake;
            if (!this.runMbufRelease(thread, release, resuming)) return;
            return release.preempt ? thread.rescheduleAfterWake(true) : 0;
        }
        return wake ? thread.rescheduleAfterWake(true, packet) : packet;
    }

    private takeTransmitPacket(handle: number) {
        const {memory} = this.context;
        const headAddress = handle + transmitHeadOffset, tailAddress = handle + transmitTailOffset;
        const countAddress = handle + transmitCountOffset;
        if ((handle & 3) || !memory.isValidRange(handle, 36)) return 0;
        const head = memory.lwu(headAddress);
        const count = memory.lw(countAddress);
        if (count <= 0 || !head || (head & 3) || !memory.isValidRange(head, 8)) return 0;
        const next = memory.lwu(head + 4);
        memory.sw(headAddress, next);
        if (!next) memory.sw(tailAddress, 0);
        memory.sw(countAddress, count - 1);
        memory.sw(head + 4, 0);
        return head;
    }

    private takeTransmitPackets(handle: number) {
        const packets: number[] = [];
        if (!this.context.memory.isValidRange(handle, 36)) return packets;
        for (let packet = this.takeTransmitPacket(handle); packet; packet = this.takeTransmitPacket(handle)) {
            packets.push(packet);
        }
        return packets;
    }
}
