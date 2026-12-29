import "../../global/utils"
import {Stream} from "../../global/stream";
import {PromiseFast, sprintf, StringDictionary} from "../../global/utils";
import {FileMode, FileOpenFlags, Vfs, VfsDirectoryFile, VfsEntry, VfsFileReplacement, VfsStat} from "../vfs/vfs";
import {FileNotFoundError, VfsError} from "../vfs/errors";
import {SceKernelErrors} from "../SceKernelErrors";

export class Device {
	cwd: string = '';

	constructor(public name: string, public vfs: Vfs, readonly readOnly = false) {
	}

	devctlAsync(command: number, input: Stream | null, output: Stream | null) {
		return this.vfs.devctlAsync(command, input, output, this.name);
	}

	openAsync(uri: Uri, flags: FileOpenFlags, mode: FileMode) {
		this.checkOpenFlags(uri, flags);
		return this.vfs.openAsync(uri.pathWithoutDevice, flags, mode);
	}

    openImmediate(uri: Uri, flags: FileOpenFlags, mode: FileMode) {
        this.checkOpenFlags(uri, flags);
        return this.vfs.openImmediate(uri.pathWithoutDevice, flags, mode);
    }

    private checkOpenFlags(uri: Uri, flags: FileOpenFlags) {
        if (this.readOnly && (flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate))) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_READ_ONLY, uri.path);
        }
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
function isMemoryStickDevice(name: string) { return name === 'ms0' || name === 'fatms0' || name === 'mscmhc0'; }
function deviceKey(name: string) { return name.replace(/:\/*$/, '').toLowerCase(); }

function assignmentKey(name: string) {
    const key = deviceKey(name);
    if (!key || /[:/\\]/.test(key)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, name);
    return key;
}

export class HleFile {
	cursor = 0;
	onAsyncComplete?: () => void;

	constructor(public entry: VfsEntry, public flags: FileOpenFlags, readonly device = '') {
	}

    get onMemoryStick() { return isMemoryStickDevice(this.device); }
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
    private assignments?: Map<string, {device: string; readOnly: boolean}>;
	cwd: Uri = new Uri('ms0:/');
    host0Directory?: Uri;

    private normalizeSeparators(name: string, directory: Uri) {
        if (!name.includes('\\')) return name;
        const colon = name.indexOf(':');
        const device = deviceKey(colon >= 0 ? name.slice(0, colon) : directory.device);
        const target = this.assignments?.get(device)?.device ?? device;
        return isMemoryStickDevice(target) ? name.replace(/\\/g, '/') : name;
    }

    resolvePath(name: string, directory = this.cwd) {
        const path = new Uri(this.normalizeSeparators(name, directory));
        const host0Directory = this.host0Directory;
        // LoadExec redirects device-relative host0 paths to the loaded module's directory.
        if (host0Directory && path.device.toLowerCase() === 'host0' && path.isAbsolute && !path.pathWithoutDevice.startsWith('/')) {
            return host0Directory.append(new Uri(path.pathWithoutDevice));
        }
        return directory.append(path);
    }

    // Keep the launch directory for homebrew and PSPLink. On a disc boot
    // the loader's default path is not a guest thread's working directory.
    resolveGuestPath(name: string, directory?: Uri) {
        if (name.includes(':')) return this.resolvePath(name);
        const base = directory ?? (isUmdDevice(this.cwd.device) ? undefined : this.cwd);
        // A leading slash without a device is still relative to the guest working directory.
        return base?.append(new Uri(this.normalizeSeparators(name, base).replace(/^\/+/, '')));
    }

	chdir(cwd:string) {
		// The kernel resolves paths without a device prefix relative to the current directory.
		this.cwd = this.resolvePath(this.normalizeSeparators(cwd, this.cwd).replace(/^\/+/, ''));
	}

	getDevice(name: string, writable = false) {
		name = deviceKey(name);
        const assignment = this.assignments?.get(name);
        const target = assignment?.device ?? name;
        // The raw UMD driver accepts an omitted unit or a decimal unit with leading zeroes.
        let device = Object.prototype.hasOwnProperty.call(this.devices, target) ? this.devices[target] : undefined;
        if (!device && /^umd0*[01]?$/.test(target)) {
            device = this.devices[target.endsWith('1') ? 'umd1' : 'umd0'];
        }
        if (!device) throw new VfsError(SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE, sprintf("Can't find device '%s'", name));
		const readOnly = !!(assignment?.readOnly || device.readOnly);
        if (readOnly && writable) throw new VfsError(SceKernelErrors.ERROR_ERRNO_READ_ONLY, name);
        return readOnly && !device.readOnly ? new Device(device.name, device.vfs, true) : device;
	}

    assignDevice(alias: string, filesystem: string, readOnly: boolean) {
        const key = assignmentKey(alias);
        const fs = assignmentKey(filesystem).replace(/^isofs([01])$/, 'disc$1').replace(/^flashfat([0-3])$/, 'flash$1');
        const device = this.getDevice(fs);
        (this.assignments ??= new Map()).set(key, {device: device.name, readOnly: readOnly || device.readOnly});
    }

    unassignDevice(alias: string) {
        const key = assignmentKey(alias);
        this.assignments?.delete(key);
    }

    openImmediate(name: string, flags: FileOpenFlags, mode: FileMode, resolvedDevice?: Device): HleFile | undefined {
        const uri = this.resolvePath(name);
        const device = resolvedDevice ?? this.getDevice(uri.device);
        const entry = device.openImmediate(uri, flags, mode);
        if (entry) return new HleFile(entry, flags, device.name);
    }

	openAsync(name: string, flags: FileOpenFlags, mode: FileMode, resolvedDevice?: Device) {
        const uri = this.resolvePath(name);
        const device = resolvedDevice ?? this.getDevice(uri.device);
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
        const uri = this.resolvePath(name);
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
        const uri = this.resolvePath(name);
        return this.getDevice(uri.device).getStatAsync(uri);
	}

    async mkdirAsync(path: string) {
        const uri = this.resolvePath(path);
        return await this.getDevice(uri.device, true).vfs.mkdirAsync(uri.pathWithoutDevice);
    }

    async writeDirectoryAsync(path: string, files: readonly VfsDirectoryFile[]) {
        const uri = this.resolvePath(path);
        if (files.some(({name}) => !name || name === '.' || name === '..' || /[\\/:\0]/.test(name))) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
        }
        await this.getDevice(uri.device, true).vfs.writeDirectoryAsync(uri.pathWithoutDevice, files);
    }

    async replaceFilesAsync(files: readonly VfsFileReplacement[]) {
        if (files.length === 0) return;
        const paths = files.map(file => this.resolvePath(file.path));
        const vfs = this.getDevice(paths[0].device, true).vfs;
        if (paths.some(path => this.getDevice(path.device, true).vfs !== vfs)) {
            throw new VfsError(SceKernelErrors.ERROR_KERNEL_CROSS_DEVICE, 'Atomic file replacement');
        }
        await vfs.replaceFilesAsync(files.map((file, index) => ({...file, path: paths[index].pathWithoutDevice})));
    }

    async rmdirAsync(path: string, recursive = false) {
        const uri = this.resolvePath(path);
        return await this.getDevice(uri.device, true).vfs.rmdirAsync(uri.pathWithoutDevice, recursive);
    }

    async removeAsync(path: string) {
        const uri = this.resolvePath(path);
        return await this.getDevice(uri.device, true).vfs.deleteAsync(uri.pathWithoutDevice);
    }

    async setReadOnlyAsync(path: string, readOnly: boolean) {
        const uri = this.resolvePath(path);
        return await this.getDevice(uri.device, true).vfs.setReadOnlyAsync(uri.pathWithoutDevice, readOnly);
    }

    renameAsync(from: string, to: string) {
        if (!from || !to) {
            throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, from);
        }
        const source = this.resolvePath(from);
        const target = this.resolvePath(to);
        const vfs = this.getDevice(source.device, true).vfs;
        if (vfs !== this.getDevice(target.device, true).vfs) {
            throw new VfsError(SceKernelErrors.ERROR_KERNEL_CROSS_DEVICE, to);
        }
        return vfs.renameAsync(source.pathWithoutDevice, target.pathWithoutDevice);
    }

	mount(device: string, vfs: Vfs) {
		this.devices[device] = new Device(device, vfs);
		return this
	}
}
