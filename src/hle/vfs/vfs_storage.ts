import {PromiseFast} from "../../global/utils";
import {SceKernelErrors} from "../SceKernelErrors";
import {FileNotFoundError, VfsError} from "./errors";
import {MyStorage, indexedDbOpenAsync} from "./indexeddb";
import {FileMode, FileOpenFlags, Vfs, VfsEntry, VfsStat} from "./vfs";

interface StorageRecord {
    name: string;
    content: Uint8Array;
    date: Date;
    exists: boolean;
    directory?: boolean;
    readOnly?: boolean;
}

interface StoragePath {
    name: string;
    key?: string;
}

interface OpenFile {
    key: string;
    record: StorageRecord;
    handles: number;
}

export class StorageVfs extends Vfs {
    private db?: Promise<MyStorage>;
    private pending = Promise.resolve();
    private files = new Map<string, OpenFile>();

    constructor(private key: string, private directories: readonly string[] = []) { super(); }

    async initializeOnceAsync() {
        await this.database();
        return this;
    }

    private database() {
        return this.db ??= indexedDbOpenAsync(this.key, 3, ['files']);
    }

    private enqueue<T>(operation: () => Promise<T>) {
        const result = this.pending.then(operation);
        this.pending = result.then(() => {}, () => {});
        return result;
    }

    private async paths(db: MyStorage) {
        const paths = new Map<string, StoragePath>();
        for (const name of ['', ...this.directories]) paths.set(name.toLowerCase(), {name});
        for (const key of await db.keysAsync()) {
            const name = key.replace(/^\/+|\/+$/g, '');
            paths.set(name.toLowerCase(), {name, key});
            for (let parent = parentPath(name); parent; parent = parentPath(parent)) {
                if (!paths.has(parent.toLowerCase())) paths.set(parent.toLowerCase(), {name: parent});
            }
        }
        return paths;
    }

    private async record(db: MyStorage, path: StoragePath): Promise<StorageRecord> {
        if (path.key === undefined) return makeRecord(path.name, true);
        return this.files.get(path.key)?.record ?? await db.getAsync(path.key);
    }

    private async requireParent(db: MyStorage, paths: Map<string, StoragePath>, path: string) {
        const parent = paths.get(parentPath(path).toLowerCase());
        if (!parent || !(await this.record(db, parent)).directory) throw missing(path);
    }

    async openPromiseAsync(path: string, flags: FileOpenFlags, _mode: FileMode) {
        return this.enqueue(async () => {
            const db = await this.database();
            const paths = await this.paths(db);
            const name = path.replace(/^\/+|\/+$/g, '');
            let node = paths.get(name.toLowerCase());
            const directoryRequested = !!(flags & FileOpenFlags._InternalDirOpen);
            if (!node) {
                if (!(flags & FileOpenFlags.Create) || directoryRequested) throw missing(path);
                await this.requireParent(db, paths, name);
                await db.replaceAsync([[name, makeRecord(name)]], []);
                node = {name, key: name};
            } else if ((flags & (FileOpenFlags.Create | FileOpenFlags.Excl)) === (FileOpenFlags.Create | FileOpenFlags.Excl)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, path);
            }

            const record = await this.record(db, node);
            if (record.readOnly && (flags & (FileOpenFlags.Write | FileOpenFlags.Truncate))) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            if (record.directory) {
                if (flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)) {
                    throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
                }
                return new StorageDirectory(record, () => this.enumerate(name));
            }
            if (directoryRequested) throw new VfsError(SceKernelErrors.ERROR_ERRNO_NOT_A_DIRECTORY, path);
            const key = node.key!;
            const file = this.files.get(key) ?? {key, record, handles: 0};
            if (flags & FileOpenFlags.Truncate) {
                const truncated = {...record, content: new Uint8Array(0), date: new Date()};
                await db.replaceAsync([[key, truncated]], []);
                file.record = truncated;
            }
            file.handles++;
            this.files.set(key, file);
            return new StorageVfsEntry(file, (offset, data, truncate) => this.write(file, offset, data, truncate),
                () => this.release(file));
        });
    }

    private write(file: OpenFile, position: number | undefined, data: ArrayBuffer, truncate: boolean) {
        return this.enqueue(async () => {
            const old = file.record.content;
            const offset = position ?? old.byteLength;
            const size = truncate ? offset + data.byteLength : Math.max(old.byteLength, offset + data.byteLength);
            const content = new Uint8Array(size);
            content.set(old.subarray(0, size));
            content.set(new Uint8Array(data), offset);
            const record = {...file.record, content, date: new Date()};
            await (await this.database()).replaceAsync([[file.key, record]], []);
            file.record = record;
            return offset + data.byteLength;
        });
    }

    private release(file: OpenFile) {
        // Keep the shared file record alive through any writes already queued by the handle.
        void this.enqueue(async () => {
            if (--file.handles === 0) this.files.delete(file.key);
        });
    }

    private async enumerate(name: string) {
        return this.enqueue(async () => {
            const db = await this.database();
            const prefix = name ? name.toLowerCase() + '/' : '';
            const entries: VfsStat[] = [];
            for (const [path, node] of await this.paths(db)) {
                if (path.startsWith(prefix) && path.length > prefix.length && !path.includes('/', prefix.length)) {
                    entries.push({...toStat(await this.record(db, node)), name: baseName(node.name)});
                }
            }
            return entries;
        });
    }

    mkdirAsync(path: string) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const paths = await this.paths(db);
            const name = path.replace(/^\/+|\/+$/g, '');
            if (!name) throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
            if (paths.has(name.toLowerCase())) throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, path);
            await this.requireParent(db, paths, name);
            await db.replaceAsync([[name, makeRecord(name, true)]], []);
        }));
    }

    deleteAsync(path: string) { return this.remove(path, false); }
    rmdirAsync(path: string) { return this.remove(path, true); }

    setReadOnlyAsync(path: string, readOnly: boolean) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const name = path.replace(/^\/+|\/+$/g, '').toLowerCase();
            const node = (await this.paths(db)).get(name);
            if (!node) throw missing(path);
            const key = node.key ?? node.name;
            const record = {...await this.record(db, node), readOnly};
            await db.replaceAsync([[key, record]], []);
            const file = this.files.get(key);
            if (file) file.record = record;
        }));
    }

    private remove(path: string, directory: boolean) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const paths = await this.paths(db);
            const name = path.replace(/^\/+|\/+$/g, '').toLowerCase();
            const node = paths.get(name);
            if (!node) throw missing(path);
            const record = await this.record(db, node);
            if (!!record.directory !== directory) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            if (directory && Array.from(paths.keys()).some(child => child.startsWith(name + '/'))) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            if (node.key === undefined || this.files.has(node.key)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            await db.replaceAsync([], [node.key]);
        }));
    }

    renameAsync(from: string, to: string) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            if (/[?*]/.test(from) || /[?*]/.test(to)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, from);
            }
            const db = await this.database();
            const paths = await this.paths(db);
            const source = from.replace(/^\/+|\/+$/g, '').toLowerCase();
            const target = to.replace(/^\/+|\/+$/g, '');
            const node = paths.get(source);
            if (!node) throw missing(from);
            if (paths.has(target.toLowerCase())) throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, to);
            await this.requireParent(db, paths, target);
            if (!source || (node.key === undefined && this.directories.includes(node.name)) ||
                target.toLowerCase().startsWith(source + '/')) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, from);
            }

            const added: [string, StorageRecord][] = [];
            const removed: string[] = [];
            const openFiles: [string, string, StorageRecord][] = [];
            for (const [path, child] of paths) {
                if (path !== source && !path.startsWith(source + '/')) continue;
                if (child.key === undefined && path !== source) continue;
                const name = target + child.name.slice(node.name.length);
                const record = {...await this.record(db, child), name};
                added.push([name, record]);
                if (child.key !== undefined) {
                    removed.push(child.key);
                    openFiles.push([child.key, name, record]);
                }
            }
            await db.replaceAsync(added, removed);
            for (const [oldKey, name, record] of openFiles) {
                const file = this.files.get(oldKey);
                if (!file) continue;
                this.files.delete(oldKey);
                file.key = name;
                file.record = record;
                this.files.set(name, file);
            }
        }));
    }
}

function parentPath(name: string) { return name.substring(0, name.lastIndexOf('/')); }
function baseName(name: string) { return name.substring(name.lastIndexOf('/') + 1); }
function missing(path: string) { return new FileNotFoundError(`File '${path}' doesn't exist`); }

function makeRecord(name: string, directory = false): StorageRecord {
    return {name, directory, content: new Uint8Array(0), date: directory ? new Date(0) : new Date(), exists: true};
}

function toStat(record: StorageRecord): VfsStat {
    return {
        name: record.name,
        size: record.content.byteLength,
        isDirectory: !!record.directory,
        readOnly: record.readOnly,
        timeCreation: record.date,
        timeLastAccess: record.date,
        timeLastModification: record.date,
    };
}

class StorageDirectory extends VfsEntry {
    constructor(private record: StorageRecord, private enumerate: () => Promise<VfsStat[]>) { super(); }
    stat() { return toStat(this.record); }
    enumerateAsync() { return PromiseFast.fromPromise(this.enumerate()); }
}

class StorageVfsEntry extends VfsEntry {
    private closed = false;

    constructor(private file: OpenFile, private write: (offset: number | undefined, data: ArrayBuffer, truncate: boolean) => Promise<number>,
        private release: () => void) { super(); }

    readChunkAsync(offset: number, length: number) {
        return PromiseFast.resolve(this.file.record.content.slice(offset, offset + length).buffer as ArrayBuffer);
    }

    writeChunkAsync(offset: number, data: ArrayBuffer, truncate = false) {
        return PromiseFast.fromPromise(this.write(offset, data, truncate)).thenFast(() => data.byteLength);
    }

    appendChunkAsync(data: ArrayBuffer) { return PromiseFast.fromPromise(this.write(undefined, data, false)); }

    stat() { return toStat(this.file.record); }
    close() {
        if (this.closed) return;
        this.closed = true;
        this.release();
    }
}
