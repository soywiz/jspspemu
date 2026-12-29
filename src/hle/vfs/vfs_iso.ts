import {registerStatePrototype} from "../../global/state_callback";
import {PromiseFast} from "../../global/utils";
import {FileMode, FileOpenFlags, Vfs, VfsEntry, VfsEntryStream, VfsStat} from "./vfs";
import {IIsoNode, Iso, SECTOR_SIZE, UmdDiscType} from "../../format/iso";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {FileNotFoundError, VfsError} from "./errors";

interface UmdMedia { inserted: boolean }

function readDisc(media: UmdMedia | undefined, read: () => PromiseFast<ArrayBuffer>): PromiseFast<ArrayBuffer> {
    if (media?.inserted === false) return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_UMD_NO_DISC, 'UMD removed'));
    if (!media) return read();
    return read().thenFast(data => {
        if (!media.inserted) throw new VfsError(SceKernelErrors.ERROR_UMD_NO_DISC, 'UMD removed');
        return data;
    });
}

export class IsoVfs extends Vfs {
	constructor(private iso: Iso, private rawDevice = false, private namedRawUnits: 'bytes' | 'sectors' = 'sectors',
                private media?: UmdMedia) {
		super();
	}

    devctlAsync(command: number, input: Stream | null, output: Stream | null, device?: string) {
        if (this.media?.inserted === false) return SceKernelErrors.ERROR_UMD_NO_DISC;
        if (command === 0x01F20001) {
            // Get UMD disc type. Only the second word belongs to the drive.
            if (!output || output.available < 8 || (output.byteOffset & 3)) {
                return SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS;
            }
            output.skipThis(4).writeUInt32(UmdDiscType.Game);
            return 0;
        }
        if (command === 0x01F100A4) {
            // This advisory command queues UMD read-ahead. Subsequent reads work independently of the hint.
            return input && input.available >= 4 ? 0 : SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS;
        }
        return super.devctlAsync(command, input, output, device);
    }

	async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode): Promise<VfsEntry> {
        if (this.media?.inserted === false) throw new VfsError(SceKernelErrors.ERROR_UMD_NO_DISC, path);
        if (this.rawDevice && !(flags & FileOpenFlags._InternalDirOpen)) {
            if (flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_READ_ONLY, path);
            }
            // The raw UMD device uses sector I/O even when opened with a file name.
            const byteAccess = this.namedRawUnits === 'bytes' && /[^/]/.test(path);
            return new UmdBlockDevice(this.iso, this.media, byteAccess);
        }
        return new IsoVfsFile(this.iso, path, this.media);
	}
}

class UmdBlockDevice extends VfsEntryStream {
    constructor(iso: Iso, private media?: UmdMedia, private readonly byteAccess = false) { super(iso); }

    get blockSize() { return this.byteAccess ? 1 : SECTOR_SIZE; }
    get size() { return this.byteAccess ? super.size : Math.floor(super.size / SECTOR_SIZE) * SECTOR_SIZE; }

    ioctl(command: number, input: Stream | null, output: Stream | null, offset = 0) {
        if (this.media?.inserted === false) return SceKernelErrors.ERROR_UMD_NO_DISC;
        if (this.byteAccess || command !== 0x01D20001) return super.ioctl(command, input, output, offset);
        if (!output || output.available < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        output.writeUInt32(offset / SECTOR_SIZE);
        return 0;
    }

    readChunkAsync(offset: number, length: number) {
        return readDisc(this.media, () => {
            if (this.byteAccess) return super.readChunkAsync(offset, length);
            const available = Math.min(length, this.size - offset);
            return available > 0 ? super.readChunkAsync(offset, available) : PromiseFast.resolve(new ArrayBuffer(0));
        });
    }
}

class IsoVfsFile extends VfsEntry {
	private static readonly nodes = new WeakMap<IsoVfsFile, IIsoNode>();

	constructor(private iso: Iso, private path: string, private media?: UmdMedia) {
		super();
        this.resolveNode();
	}

    private resolveNode() {
        const node = this.iso.find(this.path);
        if (!node) throw new FileNotFoundError(this.path);
        IsoVfsFile.nodes.set(this, node);
        return node;
    }

	// Restore the path against the mounted disc without copying its directory tree into the state.
	private get node() {
        return IsoVfsFile.nodes.get(this) ?? this.resolveNode();
	}

	get isDirectory() { return this.node.isDirectory; }
	get size() { return this.node.size; }
	readChunkAsync(offset: number, length: number): PromiseFast<ArrayBuffer> {
        return readDisc(this.media, () => this.node.readChunkAsync(offset, length));
    }
	close() { }

    ioctl(command: number, input: Stream | null, output: Stream | null, offset = 0) {
        if (this.media?.inserted === false) return SceKernelErrors.ERROR_UMD_NO_DISC;
        if (command === 0x0101000A) {
            if (!input || input.available < 4 || this.isDirectory) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            this.iso.prefetch(this.node.extent * SECTOR_SIZE + offset, Math.min(input.readUInt32(), this.size - offset));
            return 0;
        }
        if (command === 0x01020001) {
            if (!output || output.available < SECTOR_SIZE || this.isDirectory) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            this.iso.writePrimaryVolumeDescriptor(output);
            return 0;
        }
        if (command === 0x01020002) {
            const length = this.iso.pathTableSize;
            if (!output || output.available < length || this.isDirectory) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            if (!length) return 0;
            return readDisc(this.media, () => this.iso.readPathTableAsync()).thenFast(data => {
                if (data.byteLength !== length) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
                output.writeBytes(new Uint8Array(data));
                return 0;
            });
        }
        if (command !== 0x01020004 && command !== 0x01020006) return super.ioctl(command, input, output, offset);
        if (!output || output.available < 4 || this.isDirectory) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        output.writeUInt32(command === 0x01020004 ? offset : this.node.extent);
        return 0;
    }

	private static statNode(node: IIsoNode): VfsStat {
		return {
			name: node.name,
			size: node.size,
			isDirectory: node.isDirectory,
			timeCreation: node.date,
			timeLastAccess: node.date,
			timeLastModification: node.date,
			dependentData0: node.extent,
		};
	}

	stat(): VfsStat {
		return IsoVfsFile.statNode(this.node);
	}

	enumerateAsync() {
		if (this.media?.inserted === false) return PromiseFast.reject(new VfsError(SceKernelErrors.ERROR_UMD_NO_DISC, 'UMD removed'));
		return PromiseFast.resolve(this.node.childs.map(node => IsoVfsFile.statNode(node)));
	}
}

registerStatePrototype('IsoVfsFile', IsoVfsFile.prototype);
registerStatePrototype('UmdBlockDevice', UmdBlockDevice.prototype);
