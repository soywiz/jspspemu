import {registerStatePrototype} from "../../global/state_callback";
import {PromiseFast} from "../../global/utils";
import {FileMode, FileOpenFlags, Vfs, VfsEntry, VfsEntryStream, VfsStat} from "./vfs";
import {IIsoNode, Iso, SECTOR_SIZE} from "../../format/iso";
import {SceKernelErrors} from "../SceKernelErrors";
import {VfsError} from "./errors";

export class IsoVfs extends Vfs {
	constructor(private iso: Iso, private rawDevice = false) {
		super();
	}

	async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode): Promise<VfsEntry> {
        if (this.rawDevice && !(flags & FileOpenFlags._InternalDirOpen)) {
            if (flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_READ_ONLY, path);
            }
            return /[^/]/.test(path) ? new VfsEntryStream(this.iso) : new UmdBlockDevice(this.iso);
        }
        return new IsoVfsFile(this.iso.get(path));
	}
}

class UmdBlockDevice extends VfsEntryStream {
    get blockSize() { return SECTOR_SIZE; }
    get size() { return Math.floor(super.size / SECTOR_SIZE) * SECTOR_SIZE; }

    readChunkAsync(offset: number, length: number) {
        const available = Math.min(length, this.size - offset);
        return available > 0 ? super.readChunkAsync(offset, available) : PromiseFast.resolve(new ArrayBuffer(0));
    }
}

class IsoVfsFile extends VfsEntry {
	constructor(private node: IIsoNode) {
		super();
	}

	get isDirectory() { return this.node.isDirectory; }
	get size() { return this.node.size; }
	readChunkAsync(offset: number, length: number): PromiseFast<ArrayBuffer> { return this.node.readChunkAsync(offset, length); }
	close() { }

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
		return PromiseFast.resolve(this.node.childs.map(node => IsoVfsFile.statNode(node)));
	}
}

registerStatePrototype('IsoVfsFile', IsoVfsFile.prototype);
registerStatePrototype('UmdBlockDevice', UmdBlockDevice.prototype);
