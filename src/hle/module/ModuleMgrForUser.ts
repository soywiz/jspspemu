import {sprintf} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {Pbp, PbpNames} from "../../format/pbp";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {PspElfLoader} from "../elf_psp";
import {decrypt} from "../elf_crypted_prx";
import {OutOfMemoryError} from "../manager/memory";
import {FileOpenFlags} from "../vfs/vfs";
import {VfsError} from "../vfs/errors";

export class ModuleMgrForUser {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xD1FF982A, 150)
    @U32 sceKernelStopModule() {
		return 0;
	}

	@nativeFunction(0x2E0911AA, 150)
	@U32 sceKernelUnloadModule(@I32 id: number, @THREAD thread: Thread) {
		const module = this.context.moduleManager.getGuestModule(id);
		if (!module) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		this.context.moduleManager.unregisterGuestModule(id);
		thread.state.icache.invalidateRange(module.partition.low, module.partition.high);
		module.release();
		return id;
	}

	@nativeFunction(0xD675EBB8, 150)
    @U32 sceKernelSelfStopUnloadModule(@I32 status: number, @I32 argsize: number, @I32 argp: number, @THREAD thread: Thread) {
		thread.exitStatus = status;
		thread.stop('sceKernelSelfStopUnloadModule');
		thread.state.throwEndCycles();
	}

	@nativeFunction(0xCC1D3699, 150)
    @U32 sceKernelStopUnloadSelfModule(@I32 argsize: number, @I32 argp: number, @I32 optionsAddress:number, @THREAD thread: Thread) {
		throw new Error("sceKernelStopUnloadSelfModule");
	}

	@nativeFunction(0x977DE386, 150)
	@U32 async sceKernelLoadModule(@STRING path: string | null, @U32 flags: number, @PTR sceKernelLMOption: Stream, @THREAD thread: Thread) {
		if (path === null) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const {fileManager, memory, memoryManager, moduleManager} = this.context;
		try {
			const file = await fileManager.openAsync(path, FileOpenFlags.Read, 0);
			let data: Stream;
			try {
				data = Stream.fromArrayBuffer(await file.entry.readAllAsync());
			} finally {
				file.close();
			}
			if (data.available >= 4 && data.clone().readUInt32() === 0x50425000) data = Pbp.fromStream(data).get(PbpNames.PspData);
			if (data.available >= 4 && data.clone().readUInt32() === 0x5053507e) data = decrypt(data);
			const icache = thread.state.icache;
			const module = new PspElfLoader(memory, memoryManager, moduleManager, icache.syscallManager);
			const id = module.load(data);
			icache.invalidateRange(module.partition.low, module.partition.high);
			return id;
		} catch (error) {
			if (error instanceof VfsError) return error.code;
			if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
			return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE;
		}
	}

	@nativeFunction(0x50F0C1EC, 150)
    @U32 sceKernelStartModule(@I32 moduleId: number, @I32 argumentSize: number, @U32 argumentPointer: number, @PTR status:Stream, @PTR sceKernelSMOption:Stream) {
		console.warn(sprintf('Not implemented ModuleMgrForUser.sceKernelStartModule(%d, %d, %d)', moduleId, argumentSize, argumentPointer));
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
		if (!this.validUserRange(address, 0x40)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const memory = this.context.memory;
		const requested = memory.readUInt32(address);
		if ((this.context.compiledSdkVersion >>> 16) > 0x0207 && requested !== 0x40 && requested !== 0x60) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
		}
		const module = this.context.moduleManager.getGuestModule(id);
		if (!module) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
		const extended = requested === 0x60;
		if (extended && !this.validUserRange(address, 0x60)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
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
    @U32 sceKernelLoadModuleByID(@U32 fileId: number, @U32 flags: number, @PTR sceKernelLMOption: Stream) {
		console.warn(sprintf('Not implemented ModuleMgrForUser.sceKernelLoadModuleByID(%d, %08X)', fileId, flags));
		return 0;
	}
}
