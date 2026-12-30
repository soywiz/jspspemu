import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {MathUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {Pbp, PbpNames} from "../../format/pbp";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {PspThreadAttributes, Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {ElfPspModuleInfoAtributesEnum, KernelModuleInUserLoadError, PspElfLoader, PspModuleLoadError, PspModuleState} from "../elf_psp";
import {isWrappedPspExecutable, unwrapPspExecutable} from "../elf_crypted_prx";
import {OutOfMemoryError} from "../manager/memory";
import {FileOpenFlags} from "../vfs/vfs";
import {VfsError} from "../vfs/errors";
import {registerStateCallback} from "../../global/state_callback";
import {IoFileMgrForUser} from "./iofilemgr/IoFileMgrForUser";
import type {HleFile} from "../manager/file";

interface ModuleThreadOptions {
	partition: number;
	stackSize: number;
	priority: number;
	attributes: number;
}

interface ModuleBlockTarget {
	id: number;
	output: number;
	dataPartition: number;
}

export class ModuleMgrForUser {
	private startModuleHandler = 0;
	private static readonly finishStartModuleHandler = registerStateCallback('modules.finishStartModuleHandler', () => {})(undefined);

	private static readonly finishModuleLoad = registerStateCallback('modules.finishLoad', (
		{module, data, fromTop, thread}: {module: ModuleMgrForUser, data: Stream, fromTop: boolean, thread: Thread},
	) => module.loadModuleData(data, fromTop, thread));
	private static readonly finishModuleRead = registerStateCallback('modules.finishRead', (
		{module, data, fromTop, thread, resolve, block, userOnly}: {module: ModuleMgrForUser, data: Stream, fromTop: boolean,
			thread: Thread, resolve: (value: number) => void, block?: ModuleBlockTarget, userOnly?: boolean},
	) => resolve(module.loadModuleData(data, fromTop, thread, userOnly, block)));
	private static readonly cancelModuleRead = registerStateCallback('modules.cancelRead', (read: {cancelled: boolean, cancelTimer?: () => void}) => {
		read.cancelled = true;
		read.cancelTimer?.();
	});
	private static readonly finishModuleWorker = registerStateCallback('modules.finishWorker', (
		{manager, worker, caller, status, starting, unloading, id, module, selfExitCode, resolve}: {
			manager: ModuleMgrForUser, worker: Thread, caller: Thread, status: number, starting: boolean, unloading: boolean,
			id: number, module: PspElfLoader, selfExitCode?: number, resolve: (value: number) => void}, exitStatus: number,
	) => {
		const waiting = caller.isWaitingOn(worker);
		if (status && waiting) manager.context.memory.writeInt32(status, exitStatus);
		const result = manager.finishModuleEntry(starting, unloading, id, module, exitStatus, caller);
		worker.delete();
		worker.manager.threadUids.remove(worker.id);
		if (selfExitCode !== undefined && exitStatus === 0 && waiting) manager.exitUnloadedThread(caller, selfExitCode);
		resolve(result);
	});

	constructor(private context: EmulatorContext) { }

	replaceStartModuleHandler(address: number) {
		const previous = this.startModuleHandler;
		this.startModuleHandler = address;
		return previous;
	}

	@nativeFunction(0xD1FF982A, 150)
	@nativeFunction(0xE5D6087B, 660)
	@U32 sceKernelStopModule(@I32 id: number, @I32 size: number, @U32 args: number, @U32 status: number, @U32 options: number, @THREAD thread: Thread) {
		return this.runModuleEntry(false, id, size, args, status, options, thread);
	}

	@nativeFunction(0x2E0911AA, 150)
	@nativeFunction(0x387E3CA9, 660)
	@U32 sceKernelUnloadModule(@I32 id: number, @THREAD thread: Thread) {
		const module = this.context.moduleManager.getGuestModule(id);
		if (!module) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		if (module.state !== PspModuleState.Loaded && module.state !== PspModuleState.Stopped) {
			return SceKernelErrors.ERROR_KERNEL_MODULE_CANNOT_REMOVE;
		}
		this.removeModule(id, module, thread);
		// Unloading makes the caller spend about 400 microseconds in the kernel.
		return thread.runKernelWork(400, id);
	}

	private removeModule(id: number, module: PspElfLoader, thread: Thread) {
		this.context.moduleManager.unregisterGuestModule(id);
		module.clearUnloadedMemory();
		thread.state.icache.invalidateRange(module.partition.low, module.partition.high);
		module.release();
	}

	@nativeFunction(0xD675EBB8, 150)
	@U32 sceKernelSelfStopUnloadModule(@I32 exitCode: number, @I32 size: number, @U32 args: number, @THREAD thread: Thread) {
		return this.stopUnloadSelfModule(exitCode, size, args, 0, 0, thread);
	}

	@nativeFunction(0xCC1D3699, 150)
	@U32 sceKernelStopUnloadSelfModule(@I32 size: number, @U32 args: number, @U32 status: number, @U32 options: number, @THREAD thread: Thread) {
		return this.stopUnloadSelfModule(0, size, args, status, options, thread);
	}

	@nativeFunction(0x8F2DF740, 150)
	@U32 sceKernelStopUnloadSelfModuleWithStatus(@I32 exitCode: number, @I32 size: number, @U32 args: number, @U32 status: number, @U32 options: number, @THREAD thread: Thread) {
		return this.stopUnloadSelfModule(exitCode, size, args, status, options, thread);
	}

	private stopUnloadSelfModule(exitCode: number, size: number, args: number, status: number, options: number, thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		const id = this.context.moduleManager.findGuestModuleId(thread.state.RA) ?? -1;
		return this.runModuleEntry(false, id, size, args, status, options, thread, exitCode);
	}

	private exitUnloadedThread(thread: Thread, exitCode: number) {
		thread.finish(exitCode, 'sceKernelStopUnloadSelfModule');
		if (thread.id !== 0 && !thread.manager.threadUids.has(thread.id)) return;
		thread.delete();
		thread.manager.threadUids.remove(thread.id);
	}

	@nativeFunction(0x977DE386, 150)
	@nativeFunction(0x24C5ABC2, 395)
	@nativeFunction(0xC5A281C5, 501)
	@nativeFunction(0xE3CCC6EA, 600)
	@nativeFunction(0xFFB9B760, 630)
	@nativeFunction(0x939E4270, 660)
	@U32 sceKernelLoadModule(@STRING path: string | null, @U32 _flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		return this.loadModule(path, optionAddress, thread);
	}

	loadModule(path: string | null, optionAddress: number, thread: Thread, kernelAddresses = false) {
		if (path === null) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const position = this.getLoadPosition(optionAddress, kernelAddresses);
		if (position !== 0 && position !== 1) return position;
		const canWait = this.canWaitForLoad(thread);
		const resident = canWait ? this.readResidentModule(path) : undefined;
		if (resident) {
			const {data, fileSize} = resident;
			const cpuTime = 7650 + fileSize / 90;
			const mediumTime = 4200 + fileSize / 9.8;
			return thread.runDeviceWork('sceKernelLoadModule', cpuTime, mediumTime,
				ModuleMgrForUser.finishModuleLoad({module: this, data, fromTop: position === 1, thread}));
		}
		const openUs = /^(disc0|umd0):/i.test(path) ? 4000 : 10000;
		return this.waitForModuleLoad('sceKernelLoadModule', path, () => this.readModuleFile(path), position === 1, thread, openUs);
	}

	loadModuleToBlock(pathAddress: number, id: number, output: number, options: number, thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.isKernelMode) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const {memory} = this.context;
		const limit = Math.min(1023, memory.validRangeSize(pathAddress));
		if (!limit) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const pathBytes = memory.readBytes(pathAddress, limit);
		const end = pathBytes.indexOf(0);
		if (end < 0) return limit < 1023 ? SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR : SceKernelErrors.ERROR_KERNEL_FILENAME_TOO_LONG;
		const path = String.fromCharCode(...pathBytes.subarray(0, end));
		if (path.includes('%')) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE;
		const optionError = this.validateLoadOptions(options, true);
		if (optionError) return optionError;
		const position = options ? memory.readUInt8(options + 0x10) : 0;
		if (!output || position > 1) return SceKernelErrors.ERROR_KERNEL_INVALID_ARGUMENT;
		if ((output & 3) || !memory.isValidRange(output, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (!this.canWaitForLoad(thread)) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const dataPartition = options ? memory.readInt32(options + 8) : 0;
		const openUs = /^(disc0|umd0):/i.test(path) ? 4000 : 10000;
		return this.waitForModuleLoad('sceKernelLoadModuleToBlock', path, () => this.readModuleBlockFile(path), position === 1,
			thread, openUs, {id, output, dataPartition});
	}

	@nativeFunction(0xA1A78C58, 150)
	@U32 sceKernelLoadModuleForLoadExecVSHDisc(@STRING path: string | null, @U32 flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		return this.sceKernelLoadModule(path, flags, optionAddress, thread);
	}

	@nativeFunction(0xA4370E7C, 150)
	@nativeFunction(0xBDFEEC4F, 150)
	@nativeFunction(0xCCDE84A8, 501)
	@nativeFunction(0x329C89DB, 150)
	@nativeFunction(0x8909A807, 150)
	@nativeFunction(0xD5DDAB1F, 150)
	@nativeFunction(0xFE586962, 150)
	@U32 sceKernelLoadModuleVSH(@STRING path: string | null, @U32 flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		return this.sceKernelLoadModule(path, flags, optionAddress, thread);
	}

	@nativeFunction(0xBA889C07, 150)
	@U32 sceKernelLoadModuleBuffer(@U32 address: number, @U32 size: number, @U32 _flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		return this.loadModuleBuffer(address, size, optionAddress, thread);
	}

	@nativeFunction(0xC6DE0B9C, 660)
	@U32 sceKernelLoadModuleBufferVSH(@U32 size: number, @U32 address: number, @U32 _flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		return this.loadModuleBuffer(address, size, optionAddress, thread);
	}

	@nativeFunction(0xF9275D98, 150)
	@U32 sceKernelLoadModuleBufferUsbWlan(@U32 size: number, @U32 address: number, @U32 _flags: number, @U32 options: number,
		@THREAD thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		const {moduleManager} = this.context;
		const callerId = moduleManager.findGuestModuleId(thread.entryPoint);
		const caller = callerId === undefined ? undefined : moduleManager.getGuestModule(callerId);
		const level = (caller?.moduleInfo.moduleAtributes ?? 0) & ElfPspModuleInfoAtributesEnum.PrivilegeMask;
		if (thread.isKernelMode || (!thread.isUsbWlanMode && level !== ElfPspModuleInfoAtributesEnum.MemoryStick && level !== ElfPspModuleInfoAtributesEnum.UsbWlan)) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		}
		return this.loadModuleBuffer(address, size, options, thread, true);
	}

	private loadModuleBuffer(address: number, size: number, optionAddress: number, thread: Thread, userOnly = false) {
		if (size === 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
		const {memory} = this.context;
		if (userOnly ? !this.validUserRange(address, size) : !memory.isValidRange(address, size)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const position = this.getLoadPosition(optionAddress);
		if (position !== 0 && position !== 1) return position;
		const data = Stream.fromArrayBuffer(memory.readArrayBuffer(address, size));
		if (userOnly && isWrappedPspExecutable(data)) {
			return this.waitForModuleLoad('sceKernelLoadModuleBufferUsbWlan', address, () => this.prepareModuleFile(data, true),
				position === 1, thread, 0, undefined, true);
		}
		return this.loadModuleData(data, position === 1, thread, userOnly);
	}

	@nativeFunction(0xD86DD11B, 150)
	@U32 sceKernelSearchModuleByName(@STRING name: string | null) {
		if (name === null) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		return this.context.moduleManager.findGuestModuleIdByName(name) ?? SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
	}

	private validateLoadOptions(address: number, kernelAddresses: boolean) {
		if (!address) return 0;
		const {memory, compiledSdkVersion} = this.context;
		const size = 0x14;
		const valid = kernelAddresses ? memory.isValidRange(address, size) : this.validUserRange(address, size);
		if (!valid) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if ((compiledSdkVersion >>> 16) >= 0x0208 && memory.readUInt32(address) !== size) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
		}
		return 0;
	}

	private getLoadPosition(optionAddress: number, kernelAddresses = false) {
		const error = this.validateLoadOptions(optionAddress, kernelAddresses);
		if (error) return error;
		const position = optionAddress ? this.context.memory.readUInt8(optionAddress + 0x10) : 0;
		if (position > 4) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMBLOCK_ALLOC_TYPE;
		if (position >= 3) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ALIGNMENT_SIZE;
		if (position === 2) return SceKernelErrors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK;
		return position;
	}

	private canWaitForLoad(thread: Thread) {
		return thread.manager.dispatchEnabled && thread.state.IC && !thread.state.insideInterrupt;
	}

	private waitForModuleLoad(name: string, source: string | number, readModule: () => Promise<{data: Stream, fileSize: number}>,
		fromTop: boolean, thread: Thread, openUs: number, block?: ModuleBlockTarget, userOnly = false) {
		const manager = thread.manager;
		const canWait = this.canWaitForLoad(thread);
		const read: {cancelled: boolean, cancelTimer?: () => void} = {cancelled: false};
		const promise = new PromiseFast<number>(resolve => {
			PromiseFast.fromPromise(readModule()).thenFast(({data, fileSize}) => {
				if (read.cancelled || !manager.running) return;
				if (!canWait) {
					resolve(this.loadModuleData(data, fromTop, thread, userOnly, block));
					return;
				}
				// The PSP waits for the file and loader work before the new module reaches guest RAM.
				const readUs = Math.max(100, Math.floor(fileSize / 100));
				const loadUs = 1000 + Math.floor(fileSize / 34);
				read.cancelTimer = manager.clock.schedule(openUs + readUs + loadUs,
					ModuleMgrForUser.finishModuleRead({module: this, data, fromTop, thread, resolve, block, userOnly}));
				manager.eventOcurred();
			}, error => {
				if (!read.cancelled) resolve(error instanceof VfsError ? error.code : SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
			});
		});
		return new WaitingThreadInfo(name, source, promise, AcceptCallbacks.NO, Compensate.NO, ModuleMgrForUser.cancelModuleRead(read)).asInternal();
	}

	private async readModuleFile(path: string) {
		const file = await this.context.fileManager.openAsync(path, FileOpenFlags.Read, 0);
		let data: Stream;
		try {
			data = Stream.fromArrayBuffer(await file.entry.readAllAsync());
		} finally {
			file.close();
		}
		return this.prepareModuleFile(data);
	}

	private async readModuleBlockFile(path: string) {
		const file = await this.context.fileManager.openAsync(path, FileOpenFlags.Read | FileOpenFlags.Encrypted, 0o777);
		try {
			const permission = await file.entry.ioctl(0x208007, null, null, 0);
			if ((permission | 0) < 0) throw new VfsError(SceKernelErrors.ERROR_KERNEL_PROHIBIT_LOADMODULE_DEVICE, path);
			await file.entry.ioctl(0x208081, null, null, 0);
			const signaturePolicy = await file.entry.ioctl(0x208082, null, null, 0);
			if ((signaturePolicy | 0) < 0) throw new VfsError(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE, path);
			const bytes = await file.entry.readAllAsync();
			if (!bytes.byteLength) throw new VfsError(SceKernelErrors.ERROR_KERNEL_FILE_READ_ERROR, path);
			const data = Stream.fromArrayBuffer(bytes);
			if (isWrappedPspExecutable(data)) throw new VfsError(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE, path);
			return {data, fileSize: data.length};
		} finally {
			file.close();
		}
	}

	private async readModuleDescriptor(file: HleFile) {
		const offset = file.cursor;
		const length = Math.max(0, file.entry.size - offset);
		const bytes = length > 0 ? await file.entry.readChunkAsync(offset, length) : new ArrayBuffer(0);
		file.cursor = offset + bytes.byteLength;
		return this.prepareModuleFile(Stream.fromArrayBuffer(bytes));
	}

	private async prepareModuleFile(data: Stream, userOnly = false) {
		const fileSize = data.length;
		data = this.unwrapPbp(data);
		if (isWrappedPspExecutable(data)) {
			const {executable, moduleAttributes} = await unwrapPspExecutable(data);
			if (userOnly && ((moduleAttributes ?? 0) & ElfPspModuleInfoAtributesEnum.KernelMode)) {
				throw new VfsError(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE, 'Kernel module in a user buffer');
			}
			data = executable;
		}
		return {data, fileSize};
	}

	private readResidentModule(path: string) {
		try {
			const file = this.context.fileManager.openImmediate(path, FileOpenFlags.Read, 0);
			if (!file) return undefined;
			try {
				const bytes = file.onMemoryStick ? file.entry.readChunkImmediate(0, file.entry.size) : undefined;
				if (!bytes) return undefined;
				const data = this.unwrapPbp(Stream.fromArrayBuffer(bytes));
				if (!isWrappedPspExecutable(data)) return {data, fileSize: bytes.byteLength};
			} finally {
				file.close();
			}
		} catch {
			// The general loader provides the usual filesystem and executable errors.
		}
	}

	private unwrapPbp(data: Stream) {
		return data.available >= 4 && data.clone().readUInt32() === 0x50425000 ? Pbp.fromStream(data).get(PbpNames.PspData) : data;
	}

	private loadModuleData(data: Stream, fromTop: boolean, thread: Thread, userOnly = false, block?: ModuleBlockTarget) {
		const {memory, memoryManager, moduleManager} = this.context;
		try {
			const icache = thread.state.icache;
			const module = new PspElfLoader(memory, memoryManager, moduleManager, icache.syscallManager);
			if (block) {
				const {id, remainder} = module.loadToBlock(data, block.id, fromTop, block.dataPartition);
				icache.invalidateRange(module.partition.low, module.partition.high);
				memory.writeInt32(block.output, remainder);
				return id;
			}
			const id = module.load(data, fromTop ? 'high' : 'low', userOnly);
			icache.invalidateRange(module.partition.low, module.partition.high);
			return id;
		} catch (error) {
			if (error instanceof PspModuleLoadError) return error.code;
			if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
			if (error instanceof KernelModuleInUserLoadError) return SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE;
			return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE;
		}
	}

	@nativeFunction(0x50F0C1EC, 150)
	@nativeFunction(0x63A3CAFB, 395)
	@nativeFunction(0xBB8C8FDF, 501)
	@nativeFunction(0xDF8FFFAB, 600)
	@nativeFunction(0xE6BF3960, 630)
	@nativeFunction(0x3FF74DF1, 660)
	@U32 sceKernelStartModule(@I32 id: number, @I32 size: number, @U32 args: number, @U32 status: number, @U32 options: number, @THREAD thread: Thread) {
		return this.runModuleEntry(true, id, size, args, status, options, thread);
	}

	private readThreadOptions(address: number): ModuleThreadOptions | number | undefined {
		if (!address) return undefined;
		if (!this.validUserRange(address, 0x14)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const memory = this.context.memory;
		if ((this.context.compiledSdkVersion >>> 16) > 0x0207 && memory.readUInt32(address) !== 0x14) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
		}
		const attributes = memory.readUInt32(address + 0x10);
		if (attributes & ~0x00f06000) return SceKernelErrors.ERROR_ERROR;
		return {partition: memory.readInt32(address + 4), stackSize: memory.readUInt32(address + 8),
			priority: memory.readUInt32(address + 12), attributes};
	}

	private runModuleEntry(starting: boolean, id: number, size: number, args: number, status: number, optionAddress: number, caller: Thread,
	                       selfExitCode?: number) {
		if (caller.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!caller.manager.dispatchEnabled || !caller.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const options = this.readThreadOptions(optionAddress);
		if (typeof options === 'number') return options;
		const {memory, memoryManager, moduleManager} = this.context;
		const module = moduleManager.getGuestModule(id);
		const unloading = selfExitCode !== undefined;
		if (unloading && (!module || (module.moduleInfo.moduleAtributes & 1))) return SceKernelErrors.ERROR_KERNEL_MODULE_CANNOT_STOP;
		if (!module) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		if (starting) {
			if (module.state !== PspModuleState.Loaded) return SceKernelErrors.ERROR_ERROR;
		} else if (module.state !== PspModuleState.Started) {
			switch (module.state) {
				case PspModuleState.Loaded: return SceKernelErrors.ERROR_KERNEL_MODULE_NOT_STARTED;
				case PspModuleState.Stopped: return SceKernelErrors.ERROR_KERNEL_MODULE_ALREADY_STOPPED;
				case PspModuleState.Stopping:
				case PspModuleState.Unloading: return SceKernelErrors.ERROR_KERNEL_MODULE_ALREADY_STOPPING;
				default: return SceKernelErrors.ERROR_ERROR;
			}
		}
		if (status && !this.validUserRange(status, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (size < 0 || (args && !this.validUserRange(args, size))) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const entry = module.getLifecycleEntry(starting);
		if (!entry || entry === 0xffffffff) {
			if (selfExitCode !== undefined) {
				this.removeModule(id, module, caller);
				this.exitUnloadedThread(caller, selfExitCode);
				return caller.state.throwEndCycles();
			}
			module.setState(starting ? PspModuleState.Started : PspModuleState.Stopped);
			if (starting && status) memory.writeInt32(status, 0);
			return starting ? id : 0;
		}
		if ((entry & 3) !== 0 || !memory.isValidAddress(entry)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;

		const kernel = (module.moduleInfo.moduleAtributes & ElfPspModuleInfoAtributesEnum.KernelMode) !== 0;
		const partition = options?.partition || 0;
		let stackPartition = kernel ? memoryManager.kernelPartition : memoryManager.stackPartition;
		if (partition) {
			if (kernel ? ![1, 3, 4].includes(partition) : ![2, 5, 6].includes(partition)) {
				return SceKernelErrors.ERROR_KERNEL_PARTITION_MISMATCH;
			}
			if (!kernel) stackPartition = memoryManager.memoryPartitionsUid[partition];
		}
		const defaults = module.getLifecycleThreadParameters(starting);
		const priority = options?.priority || defaults?.priority || 0x20;
		if (priority < (kernel ? 1 : 8) || priority > (kernel ? 0x7e : 0x77)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
		const stackSize = options?.stackSize || defaults?.stackSize || (kernel ? 0x1000 : 0x40000);
		if (stackSize < 0x200) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_STACK_SIZE;
		const attributes = (((defaults?.attributes ?? 0) | (options?.attributes ?? 0)) & 0x0fffffff) |
			PspThreadAttributes.LowFF | (kernel ? PspThreadAttributes.Kernel : PspThreadAttributes.User);
		const manager = caller.manager;
		let worker: Thread;
		try {
			worker = manager.create(module.moduleInfo.name, entry, priority, MathUtils.nextAligned(stackSize, 0x100), attributes, stackPartition);
		} catch (error) {
			if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
			throw error;
		}
		worker.id = manager.threadUids.allocate(worker);
		const prepared = worker.prepareStart(size, args);
		if (prepared !== 0) {
			worker.delete();
			manager.threadUids.remove(worker.id);
			return prepared;
		}
		worker.state.GP = module.moduleInfo.gp;
		module.setState(starting ? PspModuleState.Starting : unloading ? PspModuleState.Unloading : PspModuleState.Stopping);
		const promise = new PromiseFast<number>(resolve => {
			worker.onExit = ModuleMgrForUser.finishModuleWorker({manager: this, worker, caller, status, starting, unloading,
				id, module, selfExitCode, resolve});
		});
		worker.start();
		if (starting && this.startModuleHandler) {
			const descriptor = moduleManager.getGuestModuleDescriptor(id);
			if (descriptor) worker.beginCallback(this.startModuleHandler, [descriptor], ModuleMgrForUser.finishStartModuleHandler);
		}
		const syscall = starting ? 'sceKernelStartModule' : unloading ? 'sceKernelStopUnloadSelfModule' : 'sceKernelStopModule';
		return new WaitingThreadInfo(syscall, worker, promise, AcceptCallbacks.NO, Compensate.NO).asInternal();
	}

	private finishModuleEntry(starting: boolean, unloading: boolean, id: number, module: PspElfLoader, status: number, caller: Thread) {
		if (starting) {
			if (status === 0) {
				module.setState(PspModuleState.Started);
				return id;
			}
			this.removeModule(id, module, caller);
			return status === 1 ? 0 : status;
		}
		// Account for the kernel work of starting and reaping the stop thread.
		caller.manager.clock.advanceMicroseconds(1000);
		module.setState(status === 0 ? PspModuleState.Stopped : PspModuleState.Started);
		if (status === 1) return SceKernelErrors.ERROR_KERNEL_MODULE_CANNOT_STOP;
		if (!unloading) return status;
		if (status !== 0) return SceKernelErrors.ERROR_KERNEL_MODULE_CANNOT_REMOVE;
		this.removeModule(id, module, caller);
		return 0;
	}

	@nativeFunction(0xD8B73127, 150)
    @U32 sceKernelGetModuleIdByAddress(@U32 address: number) {
		if (address >= 0x80000000) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		return this.context.moduleManager.findGuestModuleId(address) ?? SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
	}

	@nativeFunction(0xF0A26395, 150)
    @U32 sceKernelGetModuleId(@THREAD thread: Thread) {
		return this.sceKernelGetModuleIdByAddress(thread.state.RA);
	}

	@nativeFunction(0xD2FBC957, 150)
	@U32 sceKernelGetModuleGPByAddress(@U32 address: number, @U32 output: number) {
		if (address >= 0x80000000 || !this.validUserRange(output, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const manager = this.context.moduleManager;
		const id = manager.findGuestModuleId(address);
		if (id === undefined) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		this.context.memory.writeInt32(output, manager.getGuestModule(id)!.moduleInfo.gp);
		return 0;
	}

	@nativeFunction(0x644395E2, 150)
	@U32 sceKernelGetModuleIdList(@U32 list: number, @I32 bytes: number, @U32 count: number) {
		const ids = this.context.moduleManager.getGuestModuleIds();
		const written = Math.min(ids.length, Math.ceil(bytes / 4));
		if (bytes < 0 || !this.validUserRange(list, Math.max(bytes, written * 4)) || !this.validUserRange(count, 4)) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		const memory = this.context.memory;
		for (let index = 0; index < written; index++) memory.writeInt32(list + index * 4, ids[index]);
		memory.writeInt32(count, ids.length);
		return 0;
	}

	@nativeFunction(0x748CBED9, 150)
	@U32 sceKernelQueryModuleInfo(@I32 id: number, @U32 address: number) {
		return this.queryModuleInfo(id, address, false);
	}

	queryModuleInfo(id: number, address: number, kernelAddresses: boolean) {
		const memory = this.context.memory;
		const available = memory.isValidAddress(address) ? memory.availableAfterAddress(address) : 0;
		if ((!kernelAddresses && address >= 0x80000000) || available < 0x40) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const requested = memory.readUInt32(address);
		if ((this.context.compiledSdkVersion >>> 16) > 0x0207 && requested !== 0x40 && requested !== 0x60) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
		}
		const module = this.context.moduleManager.getGuestModule(id);
		if (!module) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		const extended = requested === 0x60;
		if (extended && available < 0x60) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const output = memory.getPointerStream(address, extended ? 0x60 : 0x40)!;
		const segments = module.segments.slice(0, 4);
		output.position = 4;
		output.writeUInt8(segments.length);
		output.position = 8;
		for (let index = 0; index < 4; index++) output.writeUInt32(segments[index]?.address ?? 0);
		for (let index = 0; index < 4; index++) output.writeUInt32(segments[index]?.size ?? 0);
		const info = module.moduleInfo;
		output.writeUInt32(info.pc).writeUInt32(info.gp);
		output.writeUInt32(module.textAddress).writeUInt32(module.textSize);
		output.writeUInt32(module.dataSize).writeUInt32(module.bssSize);
		if (extended) {
			output.writeUInt16(info.moduleAtributes).writeUInt16(info.moduleVersion);
			output.writeString(info.name.slice(0, 28).padEnd(28, '\0'));
		}
		return 0;
	}

	private validUserRange(address: number, bytes: number) {
		const memory = this.context.memory;
		return address < 0x80000000 && memory.isValidAddress(address) && memory.availableAfterAddress(address) >= bytes;
	}

	@nativeFunction(0xB7F46618, 150)
	@U32 sceKernelLoadModuleByID(@U32 fileId: number, @U32 flags: number, @U32 optionAddress: number, @THREAD thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		const io = this.context.moduleManager.getByName('IoFileMgrForUser').getInstance(IoFileMgrForUser);
		const file = io?.getFileById(fileId);
		if (!file || !(file.flags & FileOpenFlags.Read)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		const position = this.getLoadPosition(optionAddress);
		if (position !== 0 && position !== 1) return position;
		return this.waitForModuleLoad('sceKernelLoadModuleByID', fileId, () => this.readModuleDescriptor(file), position === 1, thread, 0);
	}
}

export class ModuleMgrForKernel {
	constructor(private readonly context: EmulatorContext) { }

	private get loader() {
		return this.context.moduleManager.getByName('ModuleMgrForUser').getInstance(ModuleMgrForUser)!;
	}

	@nativeFunction(0x22BDBEFF, 660)
	@U32 sceKernelQueryModuleInfo(@I32 id: number, @U32 address: number, @THREAD thread: Thread) {
		return this.loader.queryModuleInfo(id, address, thread.isKernelMode);
	}

	@nativeFunction(0xCE0A74A5, 660)
	@U32 sceKernelLoadModuleForLoadExecVSHDisc(@STRING path: string | null, @U32 _flags: number, @U32 options: number, @THREAD thread: Thread) {
		return this.loader.loadModule(path, options, thread, thread.isKernelMode);
	}

	@nativeFunction(0x3E4FEDDC, 200)
	@nativeFunction(0xEF4B241D, 380)
	@nativeFunction(0xD0F3018A, 395)
	@nativeFunction(0x7E6628EB, 420)
	@nativeFunction(0x31757B4D, 500)
	@nativeFunction(0x558B2274, 570)
	@nativeFunction(0x07290699, 600)
	@nativeFunction(0xAFBC3911, 630)
	@nativeFunction(0xD4EE2D26, 660)
	@U32 sceKernelLoadModuleToBlock(@U32 path: number, @I32 blockId: number, @U32 output: number,
		@U32 _flags: number, @U32 options: number, @THREAD thread: Thread) {
		return this.loader.loadModuleToBlock(path, blockId, output, options, thread);
	}
}
