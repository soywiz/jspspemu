import {Stream} from "../../global/stream";
import {Struct, StructClass, StructUInt32, UInt32} from "../../global/struct";
import {SceKernelErrors} from "../SceKernelErrors";
import {deviceSyncCommand, FileMode, FileOpenFlags, ProxyVfs, Vfs, VfsDirectoryFile, VfsEntry, VfsFileReplacement, VfsStat} from "./vfs";
import {CallbackManager} from "../manager/callback";
import {Memory} from "../../core/memory";
import {PromiseFast} from "../../global/utils";
import {Uri} from "../manager/file";
import {FileNotFoundError, VfsError} from "./errors";
import {defaultMemoryStickFreeBytes, memoryStickClusterBytes} from "../config";
import {registerStateTypes} from "../../global/state_callback";

export class MemoryStickVfs extends ProxyVfs {
    openImmediate(path: string, flags: FileOpenFlags, mode: FileMode) {
        return this.isAvailable() ? this.parentVfsList[0].openImmediate(path, flags, mode) : undefined;
    }
	constructor(parentVfsList: Vfs[], private callbackManager: CallbackManager, private memory: Memory,
                private isInserted: () => boolean = () => true,
                private freeBytes: () => number = () => defaultMemoryStickFreeBytes,
                private isPowered: () => boolean = () => true) {
		super(parentVfsList);
	}

    private isAvailable() { return this.isInserted() && this.isPowered(); }

    private unavailableError() {
        return new VfsError(SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE, 'Memory Stick is unavailable');
    }

    async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode) {
        if (!this.isAvailable()) throw this.unavailableError();
        if (/[?*]/.test(path)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
        return flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)
            ? this.parentVfsList[0].openPromiseAsync(path, flags, mode)
            : super.openPromiseAsync(path, flags, mode);
    }

    async writeDirectoryAsync(path: string, files: readonly VfsDirectoryFile[]) {
        if (!this.isAvailable()) throw this.unavailableError();
        if (/[?*]/.test(path) || files.some(file => /[?*]/.test(file.name))) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
        }
        await this.parentVfsList[0].writeDirectoryAsync(path, files);
    }

    async replaceFilesAsync(files: readonly VfsFileReplacement[]) {
        if (!this.isAvailable()) throw this.unavailableError();
        if (files.some(file => /[?*]/.test(file.path))) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, 'Atomic file replacement');
        }
        await this.parentVfsList[0].replaceFilesAsync(files);
    }

    openDirectoryAsync(path: string) {
        return PromiseFast.fromPromise(this.openMergedDirectory(path));
    }

    private async openMergedDirectory(path: string) {
        if (!this.isAvailable()) throw this.unavailableError();
        const children = new Map<string, VfsStat>();
        let directoryStat: VfsStat | undefined;
        let firstError: unknown;
        for (const vfs of this.parentVfsList) {
            try {
                const directory = await vfs.openDirectoryAsync(path);
                try {
                    if (!directory.isDirectory) continue;
                    const entries = await directory.enumerateAsync();
                    directoryStat ??= directory.stat();
                    for (const entry of entries) {
                        const name = (entry.name ?? '').toLowerCase();
                        if (!children.has(name)) children.set(name, entry);
                    }
                } finally {
                    directory.close();
                }
            } catch (error) {
                firstError ??= error;
            }
        }
        if (!directoryStat) throw firstError ?? new Error(`Directory '${path}' doesn't exist`);
        if (path && path !== '/') {
            for (const name of ['.', '..']) {
                if (!children.has(name)) children.set(name, {...directoryStat, name, size: name === '..' ? 4096 : 0, shortName: name});
            }
        }
        return new MemoryStickDirectory(directoryStat, Array.from(children.values()));
    }

    async getStatPromiseAsync(path: string) {
        if (!this.isAvailable()) throw this.unavailableError();
        let firstError: unknown;
        for (const vfs of this.parentVfsList) {
            try {
                return await vfs.getStatPromiseAsync(path);
            } catch (error) {
                firstError ??= error;
            }
        }
        throw firstError ?? new FileNotFoundError(path);
    }

    private mutate(operation: (storage: Vfs) => PromiseFast<void>) {
        return this.isAvailable() ? operation(this.parentVfsList[0]) : PromiseFast.reject(this.unavailableError());
    }

    deleteAsync(path: string) { return this.mutate(storage => storage.deleteAsync(path)); }
    mkdirAsync(path: string) { return this.mutate(storage => storage.mkdirAsync(path)); }
    rmdirAsync(path: string, recursive = false) { return this.mutate(storage => storage.rmdirAsync(path, recursive)); }
    setReadOnlyAsync(path: string, readOnly: boolean) { return this.mutate(storage => storage.setReadOnlyAsync(path, readOnly)); }
    renameAsync(from: string, to: string) {
        // The Memory Stick driver's rename operation retains the source directory.
        const directory = from.slice(0, from.lastIndexOf('/') + 1);
        const name = to.slice(to.lastIndexOf('/') + 1);
        return this.mutate(storage => storage.renameAsync(from, directory + name));
    }

	devctlAsync(command: number, input: Stream | null, output: Stream | null, device?: string): number | PromiseFast<number> {
		switch (command) {
            case deviceSyncCommand:
                if (device !== 'ms0' && device !== 'fatms0') return SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION;
                if (!this.isAvailable()) return SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE;
                return this.parentVfsList[0].devctlAsync(command, input, output, device);
            case CommandType.Move:
                if (device !== 'ms0' && device !== 'fatms0') return SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED;
                return this.isAvailable() ? this.moveDevicePaths(input) : SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE;
            case CommandType.SetControllerParameters:
                if (device !== 'mscmhc0') return SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED;
                if (!input || input.length < 20) return SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS;
                return 0;
            case CommandType.InvalidateFatCache:
                return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION;
			case CommandType.CheckInserted:
				if (output == null || output.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
				output.writeInt32(Number(this.isInserted()));
				return 0;
			case CommandType.MScmRegisterMSInsertEjectCallback:
				if (input == null || input.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
                const callbackId = input.readInt32();

                if (this.isInserted()) this.callbackManager.notify(callbackId, 1);

				return 0
			case CommandType.MScmUnregisterMSInsertEjectCallback:
				// Ignore.
				return 0
			case CommandType.GetMemoryStickCapacity:
				if (!this.isAvailable()) return SceKernelErrors.ERROR_ERRNO_DEVICE_NOT_FOUND;
				if (input == null || input.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT

                const structAddress = input.readInt32()
                const structStream = this.memory.getPointerStream(structAddress, SizeInfoStruct.struct.length)!

                const sizeInfo = new SizeInfoStruct();
				sizeInfo.sectorSize = 0x200;
				sizeInfo.sectorCount = memoryStickClusterBytes / sizeInfo.sectorSize;
				sizeInfo.maxClusters = Math.floor(this.freeBytes() / memoryStickClusterBytes);
				sizeInfo.freeClusters = sizeInfo.maxClusters;
				sizeInfo.maxSectors = sizeInfo.maxClusters;

				SizeInfoStruct.struct.write(structStream, sizeInfo);

				return 0;
			case CommandType.CheckMemoryStickIsInserted:
                if (!output || output.length < 4) return SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS;
				output.writeInt32(this.isInserted() ? 1 : 2);
				return 0;
			case CommandType.CheckMemoryStickStatus:
                if (!output || output.length < 4) return SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS;
				output.writeInt32(this.isAvailable() ? 4 : 1);
				return 0;
			default:
				throw new Error(`Invalid MemoryStick command '${command}'`);
		}
	}

    private moveDevicePaths(input: Stream | null): number | PromiseFast<number> {
        if (!input || input.length < 8) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        const from = this.readDevicePath(input.readUInt32());
        const to = this.readDevicePath(input.readUInt32());
        if (!from || !to) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        return this.parentVfsList[0].renameAsync(from, to).thenFast(() => 0).catch(error =>
            error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_IO_ERROR);
    }

    private readDevicePath(address: number) {
        if (!address || !this.memory.isValidAddress(address)) return;
        const stream = this.memory.getPointerStream(address)!;
        const path = stream.readStringz();
        if (stream.position === path.length || !path || path.includes(':')) return;
        return new Uri('ms0:/').append(new Uri(path)).pathWithoutDevice;
    }
}

class MemoryStickDirectory extends VfsEntry {
    constructor(private info: VfsStat, private children: VfsStat[]) { super(); }
    stat() { return this.info; }
    enumerateAsync() { return PromiseFast.resolve(this.children); }
}

export class MemoryStickStorageVfs extends Vfs {
    constructor(private isInserted: () => boolean = () => true) { super(); }

    openImmediate(path: string) {
        if (path && path !== '/') throw new FileNotFoundError(path);
        return new MemoryStickStorageEntry(this.isInserted);
    }

    async openPromiseAsync(path: string) { return this.openImmediate(path); }

    devctlAsync(command: number, input: Stream | null, output: Stream | null) {
        if (command === 0x02125801 && (!output || output.length < 5)) return SceKernelErrors.ERROR_MSSTOR_BAD_PARAMS;
        if (command !== 0x02125802) return SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED;
        if (!output || output.length < 4) return SceKernelErrors.ERROR_MSSTOR_BAD_PARAMS;
        output.writeUInt32(0x40); // Memory Stick PRO
        return 0;
    }
}

class MemoryStickStorageEntry extends VfsEntry {
    constructor(private isInserted: () => boolean) { super(); }

    get isDirectory() { return false; }
    get size() { return 0; }
    readChunkAsync() { return PromiseFast.resolve(new ArrayBuffer(0)); }

    ioctl(command: number, input: Stream | null, output: Stream | null) {
        if (command !== 0x02125008 && command !== 0x02125009) return super.ioctl(command, input, output);
        if (!output || output.length < 4) return SceKernelErrors.ERROR_MSSTOR_BAD_PARAMS;
        output.writeUInt32(command === 0x02125008 && this.isInserted() ? 1 : 0); // Inserted, writable media
        return 0;
    }
}

export const enum CommandType {
	CheckInserted = 0x02425823,
	MScmRegisterMSInsertEjectCallback = 0x02415821,
	MScmUnregisterMSInsertEjectCallback = 0x02415822,
	GetMemoryStickCapacity = 0x02425818,
	CheckMemoryStickIsInserted = 0x02025806,
	CheckMemoryStickStatus = 0x02025801,
    Move = 0x02415830,
    SetControllerParameters = 0x0201580B,
    InvalidateFatCache = 0x0240D81E,
}

class SizeInfoStruct extends Struct {
	@StructUInt32 maxClusters: number = 0
    @StructUInt32 freeClusters: number = 0
    @StructUInt32 maxSectors: number = 0
    @StructUInt32 sectorSize: number = 0
    @StructUInt32 sectorCount: number = 0
}

registerStateTypes('hle.vfs', {MemoryStickDirectory, MemoryStickStorageEntry});
