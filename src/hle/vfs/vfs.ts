import {PromiseFast} from "../../global/utils";
import {AsyncStream, Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {VfsError} from "./errors";

export const deviceSyncCommand = 0x100;

export interface VfsFileReplacement {
    path: string;
    data: ArrayBuffer | null;
    previous?: Uint8Array;
}

export interface VfsDirectoryFile {
    name: string;
    data: ArrayBuffer;
}

export class Vfs {
	devctlAsync(command: number, input: Stream | null, output: Stream | null, device?: string): number | PromiseFast<number> {
		if (command === deviceSyncCommand) return SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION;
		console.error('VfsMustOverride devctlAsync', this);
		throw new Error("Must override devctlAsync : " + this);
	}

	openAsync(path: string, flags: FileOpenFlags, mode: FileMode): PromiseFast<VfsEntry> {
	    return PromiseFast.ensure(this.openPromiseAsync(path, flags, mode))
	}

    openImmediate(path: string, flags: FileOpenFlags, mode: FileMode): VfsEntry | undefined { return undefined; }

    openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode): Promise<VfsEntry> {
        console.error('VfsMustOverride openAsync', this);
        throw new Error("Must override openAsync : " + this);
    }

	async readAllAsync(path: string) {
        let entry = await this.openAsync(path, FileOpenFlags.Read, parseInt('0777', 8));
        try { return await entry.readAllAsync(); }
        finally { entry.close(); }
	}

	async writeAllAsync(path: string, data: ArrayBuffer) {
        let entry = await this.openAsync(path, FileOpenFlags.Create | FileOpenFlags.Truncate | FileOpenFlags.Write, parseInt('0777', 8));
        try { return await entry.writeAllAsync(data); }
        finally { entry.close(); }
	}

    async replaceFilesAsync(_files: readonly VfsFileReplacement[]): Promise<void> {
        throw new VfsError(SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED, 'Atomic file replacement');
    }

    // Create the directory if needed and write only the supplied files.
    async writeDirectoryAsync(path: string, files: readonly VfsDirectoryFile[]): Promise<void> {
        try {
            await this.mkdirAsync(path);
        } catch (error) {
            if (!(error instanceof VfsError) || error.code !== SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS) throw error;
        }
        for (const {name, data} of files) {
            const entry = await this.openAsync(path + '/' + name, FileOpenFlags.Create | FileOpenFlags.Write, 0o777);
            try { await entry.writeAllAsync(data); }
            finally { entry.close(); }
        }
    }
	
	deleteAsync(path: string): PromiseFast<void> {
		return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path));
	}

    mkdirAsync(path: string): PromiseFast<void> {
        return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path));
    }

    rmdirAsync(path: string, _recursive = false): PromiseFast<void> {
        return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path));
    }

    renameAsync(from: string, to: string): PromiseFast<void> {
        return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, from));
    }

    setReadOnlyAsync(path: string, readOnly: boolean): PromiseFast<void> {
        return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path));
    }

	openDirectoryAsync(path: string) {
		return this.openAsync(path, FileOpenFlags.Read | FileOpenFlags._InternalDirOpen, parseInt('0777', 8));
	}

	getStatAsync(path: string): PromiseFast<VfsStat> {
	    return PromiseFast.ensure(this.getStatPromiseAsync(path))
	}

	async getStatPromiseAsync(path: string): Promise<VfsStat> {
        const entry = await this.openPromiseAsync(path, FileOpenFlags.Read, parseInt('0777', 8));
        try { return entry.stat(); }
        finally { entry.close(); }
    }

	existsAsync(path: string): PromiseFast<boolean> {
	    return PromiseFast.ensure(this.existsPromiseAsync(path))
	}

    async existsPromiseAsync(path: string) {
	    try {
            await this.getStatPromiseAsync(path)
            return true
        } catch (e) {
	        return false
        }
    }
}

export class ProxyVfs extends Vfs {
	constructor(public parentVfsList: Vfs[]) { super(); }

	private _callChainWhenError<T>(callback: (vfs:Vfs, e: Error) => void) {
        let promise = PromiseFast.reject(new Error());
        this.parentVfsList.forEach(parentVfs => {
			promise = promise.catch((e) => {
				return callback(parentVfs, e);
			});
		});
		return promise;
	}

    private _callChainWhenErrorPromise<T>(callback: (vfs:Vfs, e: Error) => void) {
        let promise: Promise<any> = Promise.reject(new Error());
        this.parentVfsList.forEach(parentVfs => {
            promise = promise.catch((e) => {
                return callback(parentVfs, e);
            });
        });
        return promise;
    }

    devctlAsync(command: number, input: Stream | null, output: Stream | null, device?: string): number | PromiseFast<number> {
		return this._callChainWhenError<number>((vfs, e) => {
			return vfs.devctlAsync(command, input, output, device);
		});
	}
	async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode): Promise<VfsEntry> {
	    const errors = []
	    for (const vfs of this.parentVfsList) {
            try {
                return await vfs.openPromiseAsync(path, flags, mode)
            } catch (e) {
                errors.push(e)
            }
        }
	    throw errors.first() || new Error("Error ProxyVfs.openPromiseAsync")
	}
	deleteAsync(path: string) {
		return this._callChainWhenError<VfsEntry>((vfs, e) => {
			return vfs.deleteAsync(path);
		});
	}
	openDirectoryAsync(path: string) {
		return this._callChainWhenError<VfsEntry>((vfs, e) => {
			return vfs.openDirectoryAsync(path);
		});
	}
	async getStatPromiseAsync(path: string): Promise<VfsStat> {
		return this._callChainWhenErrorPromise<VfsStat>((vfs, e) => {
			return vfs.getStatPromiseAsync(path);
		});
	}
}

export class VfsEntry {
    readChunkImmediate(_offset: number, _length: number): ArrayBuffer | undefined { return undefined; }
    // Guest I/O counts and seeks use blocks for raw devices. VFS offsets and lengths stay in bytes.
    get blockSize(): number { return 1; }
	get isDirectory(): boolean {
		return this.stat().isDirectory;
	}
	get size(): number { return this.stat().size; }

	readAllAsync() { return this.readChunkAsync(0, this.size); }
	writeAllAsync(data: ArrayBuffer) { return this.writeChunkAsync(0, data, true); }

	enumerateAsync(): PromiseFast<VfsStat[]> { throw (new Error("Must override enumerateAsync : " + this)); }
	readChunkAsync(offset: number, length: number): PromiseFast<ArrayBuffer> { throw (new Error("Must override readChunkAsync : " + this)); }
	writeChunkAsync(offset: number, data: ArrayBuffer, truncate?: boolean): PromiseFast<number> { throw (new Error("Must override writeChunkAsync : " + this)); }
    appendChunkAsync(data: ArrayBuffer): PromiseFast<number> {
        const offset = this.size;
        return this.writeChunkAsync(offset, data).thenFast(written => offset + written);
    }
	stat(): VfsStat { throw (new Error("Must override stat")); }
	close() { }
    ioctl(command: number, input: Stream | null, output: Stream | null, offset?: number): number | PromiseFast<number> {
        return SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED;
    }
}

export class VfsEntryStream extends VfsEntry {
	constructor(private asyncStream: AsyncStream) {
		super();
	}
	get size(): number { return this.asyncStream.size; }
	readChunkAsync(offset: number, length: number): PromiseFast<ArrayBuffer> {
		return this.asyncStream.readChunkAsync(offset, length);
	}
	close() { }
	stat(): VfsStat {
		return {
			name: this.asyncStream.name,
			size: this.asyncStream.size,
			isDirectory: false,
			timeCreation: this.asyncStream.date,
			timeLastAccess: this.asyncStream.date,
			timeLastModification: this.asyncStream.date,
		};
	}
}

export enum FileOpenFlags {
	Read = 0x0001,
	Write = 0x0002,
	ReadWrite = Read | Write,
	NoBlock = 0x0004,
	_InternalDirOpen = 0x0008, // Internal use for dopen
	Append = 0x0100,
	Create = 0x0200,
	Truncate = 0x0400,
	Excl = 0x0800,
	Unknown1 = 0x4000, // something async?
	NoWait = 0x8000,
	Unknown2 = 0xf0000, // seen on Wipeout Pure and Infected
	Unknown3 = 0x2000000, // seen on Puzzle Guzzle, Hammerin' Hero
	Encrypted = 0x04000000,
}

export const enum FileMode {
}

export interface VfsStat {
	name?: string;
    shortName?: string;
	size: number;
	isDirectory: boolean;
    readOnly?: boolean;
	timeCreation: Date;
	timeLastAccess: Date;
	timeLastModification: Date;
	dependentData0?: number;
	dependentData1?: number;
}
