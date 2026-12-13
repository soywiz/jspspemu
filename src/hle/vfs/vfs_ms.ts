import {Stream} from "../../global/stream";
import {Struct, StructClass, StructUInt32, UInt32} from "../../global/struct";
import {SceKernelErrors} from "../SceKernelErrors";
import {FileMode, FileOpenFlags, ProxyVfs, Vfs, VfsEntry, VfsStat} from "./vfs";
import {CallbackManager} from "../manager/callback";
import {Memory} from "../../core/memory";
import {PromiseFast} from "../../global/utils";

export class MemoryStickVfs extends ProxyVfs {
	constructor(parentVfsList: Vfs[], private callbackManager: CallbackManager, private memory: Memory) {
		super(parentVfsList);
	}

    openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode) {
        return flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)
            ? this.parentVfsList[0].openPromiseAsync(path, flags, mode)
            : super.openPromiseAsync(path, flags, mode);
    }

    openDirectoryAsync(path: string) {
        return PromiseFast.fromPromise(this.openMergedDirectory(path));
    }

    private async openMergedDirectory(path: string) {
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
        return new MemoryStickDirectory(directoryStat, Array.from(children.values()));
    }

    deleteAsync(path: string) { return this.parentVfsList[0].deleteAsync(path); }
    mkdirAsync(path: string) { return this.parentVfsList[0].mkdirAsync(path); }
    rmdirAsync(path: string) { return this.parentVfsList[0].rmdirAsync(path); }
    setReadOnlyAsync(path: string, readOnly: boolean) { return this.parentVfsList[0].setReadOnlyAsync(path, readOnly); }
    renameAsync(from: string, to: string) {
        // The Memory Stick driver's rename operation retains the source directory.
        const directory = from.slice(0, from.lastIndexOf('/') + 1);
        const name = to.slice(to.lastIndexOf('/') + 1);
        return this.parentVfsList[0].renameAsync(from, directory + name);
    }

	devctlAsync(command: CommandType, input: Stream, output: Stream): any {
		switch (command) {
			case CommandType.CheckInserted:
				if (output == null || output.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
				// 0 - Device is not assigned (callback not registered).
				// 1 - Device is assigned (callback registered).
				output.writeInt32(1);
				return 0;
			case CommandType.MScmRegisterMSInsertEjectCallback:
				if (input == null || input.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
                const callbackId = input.readInt32();

                this.callbackManager.notify(callbackId, 1);

				return 0
			case CommandType.MScmUnregisterMSInsertEjectCallback:
				// Ignore.
				return 0
			case CommandType.GetMemoryStickCapacity:
				if (input == null || input.length < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT

                const structAddress = input.readInt32()
                const structStream = this.memory.getPointerStream(structAddress, SizeInfoStruct.struct.length)!

                const sizeInfo = new SizeInfoStruct();
                const memoryStickSectorSize = (32 * 1024);
				//const TotalSpaceInBytes = 2L * 1024 * 1024 * 1024;
				const freeSpaceInBytes = 1 * 1024 * 1024 * 1024;

				sizeInfo.sectorSize = 0x200;
				sizeInfo.sectorCount = (memoryStickSectorSize / sizeInfo.sectorSize);
				sizeInfo.maxClusters = (freeSpaceInBytes * 95 / 100) / (sizeInfo.sectorSize * sizeInfo.sectorCount);
				sizeInfo.freeClusters = sizeInfo.maxClusters;
				sizeInfo.maxSectors = sizeInfo.maxClusters;

				SizeInfoStruct.struct.write(structStream, sizeInfo);

				return 0;
			case CommandType.CheckMemoryStickIsInserted:
				output.writeInt32(1);
				return 0;
			case CommandType.CheckMemoryStickStatus:
				// 0 <- Busy
				// 1 <- Ready
				output.writeInt32(4);
				return 0;
			default:
				throw new Error(`Invalid MemoryStick command '${command}'`);
		}
	}
}

class MemoryStickDirectory extends VfsEntry {
    constructor(private info: VfsStat, private children: VfsStat[]) { super(); }
    stat() { return this.info; }
    enumerateAsync() { return PromiseFast.resolve(this.children); }
}

export const enum CommandType {
	CheckInserted = 0x02425823,
	MScmRegisterMSInsertEjectCallback = 0x02415821,
	MScmUnregisterMSInsertEjectCallback = 0x02415822,
	GetMemoryStickCapacity = 0x02425818,
	CheckMemoryStickIsInserted = 0x02025806,
	CheckMemoryStickStatus = 0x02025801,
}

class SizeInfoStruct extends Struct {
	@StructUInt32 maxClusters: number = 0
    @StructUInt32 freeClusters: number = 0
    @StructUInt32 maxSectors: number = 0
    @StructUInt32 sectorSize: number = 0
    @StructUInt32 sectorCount: number = 0
}
