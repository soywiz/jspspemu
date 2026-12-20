import {PromiseFast} from "../../global/utils";
import {FileMode, FileOpenFlags, Vfs, VfsEntry, VfsStat} from "./vfs";
import {MemoryVfsEntry} from "./vfs_memory";
import {registerStateTypes} from "../../global/state_callback";

export class MountableVfs extends Vfs {
	private mounts: MountableEntry[] = [];

	mountVfs(path: string, vfs: Vfs) {
		this.mounts.unshift(new MountableEntry(this.normalizePath(path), vfs, null as any));
		return this
	}

	mountFileData(path: string, data: ArrayBuffer) {
		const normalized = this.normalizePath(path);
		// LoadExec remounts virtual/EBOOT.ELF. Keeping shadowed copies would
		// make save-state paths depend on the sequence of previous launches.
		const previous = this.mounts.findIndex(entry => entry.file && entry.path === normalized);
		if (previous >= 0) this.mounts.splice(previous, 1);
		this.mounts.unshift(new MountableEntry(normalized, null as any, new MemoryVfsEntry(path, data)));
	}

	private normalizePath(path: string) {
		return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
	}

	private transformPath(path: string) {
		path = this.normalizePath(path);

		for (let n = 0; n < this.mounts.length; n++) {
            const mount = this.mounts[n];
            //console.log(`${mount.path} -- ${path}`);
			if (!mount.path || path === mount.path || path.startsWith(mount.path + '/')) {
                const part = path.substr(mount.path.length);
				return { mount: mount, part: part };
			}
		}
		console.info(this.mounts);
		throw (new Error("MountableVfs: Can't find file '" + path + "'"));
	}

	async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode): Promise<VfsEntry> {
        const info = this.transformPath(path);

        if (info.mount.file) {
			return info.mount.file;
		} else {
			return await info.mount.vfs.openAsync(info.part, flags, mode);
		}
	}

	openDirectoryAsync(path: string) {
        const info = this.transformPath(path);

        if (info.mount.file) {
			return PromiseFast.resolve(info.mount.file);
		} else {
			const directory = this.mountDirectory(path);
			if (directory && !info.mount.path) return PromiseFast.resolve(directory);
			return info.mount.vfs.openDirectoryAsync(info.part);
		}
	}

	async getStatPromiseAsync(path: string): Promise<VfsStat> {
		const directory = this.mountDirectory(path);
		if (directory) return directory.stat();
        const info = this.transformPath(path);

        if (info.mount.file) {
			return info.mount.file.stat()
		} else {
			return await info.mount.vfs.getStatPromiseAsync(info.part);
		}
	}

	private mountDirectory(path: string) {
		const name = this.normalizePath(path);
		const prefix = name ? name + '/' : '';
		const children = new Map<string, VfsStat>();
		let isDirectory = false;
		for (const mount of this.mounts) {
			if (mount.path === name) isDirectory = isDirectory || !!mount.vfs;
			if (!mount.path.startsWith(prefix) || mount.path === name) continue;
			isDirectory = true;
			const relative = mount.path.slice(prefix.length);
			const child = relative.split('/')[0];
			if (children.has(child)) continue;
			children.set(child, relative === child && mount.file ?
				{ ...mount.file.stat(), name: child } : MountedDirectory.stat(child));
		}
		if (isDirectory) return new MountedDirectory(name, Array.from(children.values()));
	}
	
	deleteAsync(path: string): PromiseFast<void> {
        const info = this.transformPath(path);
        return info.mount.vfs.deleteAsync(info.part);
	}
}

class MountedDirectory extends VfsEntry {
	constructor(private name: string, private children: VfsStat[]) { super(); }

	static stat(name: string): VfsStat {
		const epoch = new Date(0);
		return { name, size: 0, isDirectory: true, timeCreation: epoch, timeLastAccess: epoch, timeLastModification: epoch };
	}

	stat() { return MountedDirectory.stat(this.name); }
	enumerateAsync() { return PromiseFast.resolve(this.children); }
}

class MountableEntry {
	constructor(public path: string, public vfs: Vfs, public file: VfsEntry) {
	}
}

//window.indexedDB = window.indexedDB || window.mozIndexedDB || window.webkitIndexedDB || window.msIndexedDB;
//window.IDBTransaction = window.IDBTransaction || window.webkitIDBTransaction || window.msIDBTransaction;
//window.IDBKeyRange = window.IDBKeyRange || window.webkitIDBKeyRange || window.msIDBKeyRange;

//export class IndexedDbVfs extends Vfs {
//	initAsync() {
//		const request = indexedDB.open("mydatabase");
//
//		request.onsuccess = (e) => {
//			const db = <IDBDatabase>request.result;
//
//			const trans = db.transaction(["objectstore1", "objectstore2", READ_WRITE);
//			trans.objectStore("objectstore1").put(myblob, "somekey");
//			trans.objectStore("objectstore2").put(myblob, "otherkey");
//		};
//		request.onerror = (e) => {
//		};
//	}
//}

registerStateTypes('hle.vfs', {MountableEntry, MountedDirectory});
