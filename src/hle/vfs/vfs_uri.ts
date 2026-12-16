import {PromiseFast} from "../../global/utils";
import {UrlAsyncStream} from "../../global/stream";
import {HostDirectory, HostDirectoryEntry, readLocalDirectory, statFileAsync} from "../../global/async";
import {MemoryVfsEntry} from "./vfs_memory";
import {FileMode, FileOpenFlags, Vfs, VfsEntry, VfsEntryStream, VfsStat} from "./vfs";
import {FileNotFoundError} from "./errors";
import {nextFatAlias, plainFatName} from "./fat_names";
import {registerStateTypes} from "../../global/state_callback";

export type UriDirectoryReader = (url: string) => Promise<HostDirectory>;

export class UriVfs extends Vfs {
	constructor(public baseUri: string, private readonly fatNames = false, private readonly readDirectory: UriDirectoryReader | undefined = readLocalDirectory) {
		super();
	}

	private getAbsoluteUrl(path: string) {
		return path ? `${this.baseUri}/${path.replace(/^\/+/, '')}` : this.baseUri;
	}

	async openPromiseAsync(path: string, flags: FileOpenFlags, mode: FileMode) {
		if (flags & FileOpenFlags.Write) {
			return PromiseFast.resolve(new MemoryVfsEntry(path, new ArrayBuffer(0)));
		}

		return new VfsEntryStream(await this.openUrl(path, UrlAsyncStream.fromUrlAsync));
	}

	openDirectoryAsync(path: string) {
		return PromiseFast.fromPromise(this.openDirectory(path));
	}

	private async openDirectory(path: string) {
		if (!this.readDirectory) throw new FileNotFoundError(path);
		const directory = await this.openUrl(path, this.readDirectory);
		return new UriDirectory(toStat(directory.stat), this.directoryEntries(directory).map(entry => entry.stat));
	}

	private async openUrl<T>(path: string, open: (url: string) => Promise<T>): Promise<T> {
		try {
			return await open(this.getAbsoluteUrl(path));
		} catch (error) {
			if (this.readDirectory && this.fatNames && path) {
				const resolved = await this.resolveFatPath(path, this.readDirectory).catch(() => undefined);
				if (resolved && resolved !== path.replace(/^\/+/, '')) return await open(this.getAbsoluteUrl(resolved));
			}
			throw error;
		}
	}

	private async resolveFatPath(path: string, readDirectory: UriDirectoryReader) {
		let parent = '';
		for (const part of path.split('/').filter(Boolean)) {
			const directory = await readDirectory(this.getAbsoluteUrl(parent));
			const key = part.toUpperCase();
			const entry = this.directoryEntries(directory).find(({name, stat}) => name.toUpperCase() === key || stat.shortName === key);
			if (!entry) return;
			parent = parent ? `${parent}/${entry.name}` : entry.name;
		}
		return parent;
	}

	private directoryEntries(directory: HostDirectory) {
		const plainNames = directory.children.map(entry => this.fatNames ? plainFatName(entry.name, true) : undefined);
		const used = new Set(plainNames);
		return directory.children.map((entry, index) => {
			const stat = toStat(entry);
			if (this.fatNames) {
				stat.shortName = plainNames[index] ?? nextFatAlias(entry.name, used);
				stat.name = plainNames[index] ?? entry.name;
				used.add(stat.shortName);
			}
			return {name: entry.name, stat};
		});
	}

	async getStatPromiseAsync(path: string): Promise<VfsStat> {
		try {
			const info = await this.openUrl(path, statFileAsync);
			return {name: path.split('/').pop(), size: info.size, isDirectory: false,
				timeCreation: info.date, timeLastAccess: info.date, timeLastModification: info.date};
		} catch (error) {
			if (!this.readDirectory) throw error;
			return (await this.openDirectory(path)).stat();
		}
	}
}

function toStat(info: HostDirectoryEntry): VfsStat {
	return {name: info.name, size: info.directory ? 0 : info.size, isDirectory: info.directory,
		timeCreation: new Date(info.created || info.modified), timeLastAccess: new Date(info.accessed),
		timeLastModification: new Date(info.modified)};
}

class UriDirectory extends VfsEntry {
	constructor(private info: VfsStat, private children: VfsStat[]) { super(); }
	stat() { return this.info; }
	enumerateAsync() { return PromiseFast.resolve(this.children); }
}

registerStateTypes('hle.vfs', {UriDirectory});
