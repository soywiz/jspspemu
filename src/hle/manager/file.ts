import "../../global/utils"
import {Stream} from "../../global/stream";
import {PromiseFast, sprintf, StringDictionary} from "../../global/utils";
import {FileMode, FileOpenFlags, Vfs, VfsDirectoryFile, VfsEntry, VfsFileReplacement, VfsStat} from "../vfs/vfs";
import {FileNotFoundError, VfsError} from "../vfs/errors";
import {SceKernelErrors} from "../SceKernelErrors";

export class Device {
	cwd: string = '';

	constructor(public name: string, public vfs: Vfs) {
	}

	devctlAsync(command: number, input: Stream | null, output: Stream | null) {
		return this.vfs.devctlAsync(command, input, output, this.name);
	}

	openAsync(uri: Uri, flags: FileOpenFlags, mode: FileMode) {
		return this.vfs.openAsync(uri.pathWithoutDevice, flags, mode);
	}

	openDirectoryAsync(uri: Uri) {
		return this.vfs.openDirectoryAsync(uri.pathWithoutDevice);
	}

	getStatAsync(uri: Uri) {
		return this.vfs.getStatAsync(uri.pathWithoutDevice);
	}

    getStatPromiseAsync(uri: Uri) {
        return this.vfs.getStatPromiseAsync(uri.pathWithoutDevice);
    }
}

function isUmdDevice(name: string) { return /^(disc|umd)[01]$/.test(name); }

export class HleFile {
	cursor = 0;
	onAsyncComplete?: () => void;

	constructor(public entry: VfsEntry, public flags: FileOpenFlags, readonly device = '') {
	}

    get onMemoryStick() { return this.device === 'ms0' || this.device === 'fatms0' || this.device === 'mscmhc0'; }
    get onUmd() { return isUmdDevice(this.device); }

	close() {
		this.entry.close();
	}
}

export class HleDirectory {
	cursor = 0;

	constructor(public childs: VfsStat[], readonly isUmd: boolean) {
	}

	read() {
		return this.childs[this.cursor++];
	}

	get left() {
		return this.childs.length - this.cursor;
	}

	close() {
	}
}

export class Uri {
	constructor(public path: string) {
	}

	get device() {
		return (this.path.split(':'))[0];
	}

	get pathWithoutDevice() {
		return (this.path.split(':'))[1];
	}

	get isAbsolute() {
		return this.path.indexOf(':') >= 0;
	}

	append(that: Uri) {
		const device = that.isAbsolute ? that.device : this.device;
		const suffix = that.isAbsolute ? that.pathWithoutDevice : that.path;
		const path = that.isAbsolute || suffix.startsWith('/') ? suffix : `${this.pathWithoutDevice}/${suffix}`;
		const parts: string[] = [];
		for (const part of path.split('/')) {
			if (part === '..') parts.pop();
			else if (part && part !== '.') parts.push(part);
		}
		return new Uri(`${device}:${path.startsWith('/') ? '/' : ''}${parts.join('/')}`);
	}
}

export class FileManager {
	private devices: StringDictionary<Device> = {};
	cwd: Uri = new Uri('ms0:/');

    // Keep the launch directory for homebrew and PSPLink. On a disc boot
    // the loader's default path is not a guest thread's working directory.
    resolveGuestPath(name: string, directory?: Uri) {
        const path = new Uri(name);
        if (path.isAbsolute) return this.cwd.append(path);
        const base = directory ?? (isUmdDevice(this.cwd.device) ? undefined : this.cwd);
        return base?.append(path);
    }

	chdir(cwd:string) {
		// The kernel resolves paths without a device prefix relative to the current directory.
		this.cwd = this.cwd.append(new Uri(cwd.replace(/^\/+/, '')));
	}

	getDevice(name: string) {
		name = name.replace(/:\/*$/, '').toLowerCase();
        // The raw UMD driver accepts an omitted unit or a decimal unit with leading zeroes.
        let device = this.devices[name];
        if (!device && /^umd0*[01]?$/.test(name)) {
            device = this.devices[name.endsWith('1') ? 'umd1' : 'umd0'];
        }
        if (!device) throw new VfsError(SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE, sprintf("Can't find device '%s'", name));
		return device;
	}

    openImmediate(name: string, flags: FileOpenFlags, mode: FileMode): HleFile | undefined {
        const uri = this.cwd.append(new Uri(name));
        const device = this.getDevice(uri.device);
        const entry = device.vfs.openImmediate(uri.pathWithoutDevice, flags, mode);
        if (entry) return new HleFile(entry, flags, device.name);
    }

	openAsync(name: string, flags: FileOpenFlags, mode: FileMode) {
        const uri = this.cwd.append(new Uri(name));
        const device = this.getDevice(uri.device);
        return device.openAsync(uri, flags, mode).thenFast(entry => {
            if (entry.isDirectory) {
                entry.close();
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, name);
            }
            return new HleFile(entry, flags, device.name);
        });
	}

	devctlAsync(deviceName: string, command: number, input: Stream | null, output: Stream | null) {
		return this.getDevice(deviceName).devctlAsync(command, input, output);
	}

	async openDirectoryAsync(name: string) {
        const uri = this.cwd.append(new Uri(name));
		const device = this.getDevice(uri.device);
		const entry = await device.openDirectoryAsync(uri);
		try {
			if (!entry.isDirectory) throw new FileNotFoundError(name);
			const children = await entry.enumerateAsync();
			if (/^flash[0-3]$/.test(device.name) && !children.some(child => child.name === '.')) {
				return new HleDirectory([{...entry.stat(), name: '.'}, ...children], false);
			}
            return new HleDirectory(children, isUmdDevice(device.name));
		} finally {
			entry.close();
		}
	}

	getStatAsync(name:string) {
        const uri = this.cwd.append(new Uri(name));
        return this.getDevice(uri.device).getStatAsync(uri);
	}

    async mkdirAsync(path: string) {
        const uri = this.cwd.append(new Uri(path));
        return await this.getDevice(uri.device).vfs.mkdirAsync(uri.pathWithoutDevice);
    }

    async writeDirectoryAsync(path: string, files: readonly VfsDirectoryFile[]) {
        const uri = this.cwd.append(new Uri(path));
        if (files.some(({name}) => !name || name === '.' || name === '..' || /[\\/:\0]/.test(name))) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
        }
        await this.getDevice(uri.device).vfs.writeDirectoryAsync(uri.pathWithoutDevice, files);
    }

    async replaceFilesAsync(files: readonly VfsFileReplacement[]) {
        if (files.length === 0) return;
        const paths = files.map(file => this.cwd.append(new Uri(file.path)));
        const vfs = this.getDevice(paths[0].device).vfs;
        if (paths.some(path => this.getDevice(path.device).vfs !== vfs)) {
            throw new VfsError(SceKernelErrors.ERROR_KERNEL_CROSS_DEVICE, 'Atomic file replacement');
        }
        await vfs.replaceFilesAsync(files.map((file, index) => ({...file, path: paths[index].pathWithoutDevice})));
    }

    async rmdirAsync(path: string, recursive = false) {
        const uri = this.cwd.append(new Uri(path));
        return await this.getDevice(uri.device).vfs.rmdirAsync(uri.pathWithoutDevice, recursive);
    }

    async removeAsync(path: string) {
        const uri = this.cwd.append(new Uri(path));
        return await this.getDevice(uri.device).vfs.deleteAsync(uri.pathWithoutDevice);
    }

    async setReadOnlyAsync(path: string, readOnly: boolean) {
        const uri = this.cwd.append(new Uri(path));
        return await this.getDevice(uri.device).vfs.setReadOnlyAsync(uri.pathWithoutDevice, readOnly);
    }

    renameAsync(from: string, to: string) {
        if (!from || !to) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, from);
        }
        const source = this.cwd.append(new Uri(from));
        const target = this.cwd.append(new Uri(to));
        const vfs = this.getDevice(source.device).vfs;
        if (vfs !== this.getDevice(target.device).vfs) {
            throw new VfsError(SceKernelErrors.ERROR_KERNEL_CROSS_DEVICE, to);
        }
        return vfs.renameAsync(source.pathWithoutDevice, target.pathWithoutDevice);
    }

	mount(device: string, vfs: Vfs) {
		this.devices[device] = new Device(device, vfs);
		return this
	}
}
