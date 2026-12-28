import {PromiseFast} from "../../global/utils";
import type {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {FileNotFoundError, VfsError} from "./errors";
import {MyStorage, indexedDbOpenAsync, type PendingSave} from "./indexeddb";
import {fatAliasFormatter, nextFatAlias, plainFatName} from "./fat_names";
import {deviceSyncCommand, FileMode, FileOpenFlags, Vfs, VfsDirectoryFile, VfsEntry, VfsFileReplacement, VfsStat} from "./vfs";

export const memoryStickDirectories = ['PSP', 'PSP/GAME', 'PSP/GAME/virtual', 'PSP/SAVEDATA', 'PSP/SAVESTATES'];

// Explicit transfers of an existing local stick are limited to save data.
export function isSavePath(path: string) {
    return isMirrorPath(path) && /^PSP\/(SAVEDATA|SAVESTATES)\//i.test(path);
}

// A mounted stick also exposes folders created by hand and homebrew saves.
// The player supplies the standard directories even on a new, empty stick.
const virtualFolder = /^(?:PSP(?:\/(?:SAVEDATA|SAVESTATES))?)?$/i;
const stateSlot = /^PSP\/SAVESTATES\/(?:[A-Z0-9_-]+\/)?[^\/~\\:\0]+\.state$/i;
export function isMirrorPath(path: string) {
    if (typeof path !== 'string' || virtualFolder.test(path) || /[\\:\0]/.test(path)) return false;
    if (/^(?:ISO|PSP\/GAME(?:\d{3})?)(?:\/|$)/i.test(path)) return false;
    if (/^jspspemu-(?:[a-f0-9]{64}\.bin|memory-stick\.json)$/i.test(path)) return false;
    return path.split('/').every(part => !!part && part !== '.' && part !== '..');
}

export function isMirrorFolder(path: string) {
    return virtualFolder.test(path) || isMirrorPath(path);
}

export interface StorageRecord {
    name: string;
    content: Uint8Array;
    date: Date;
    created?: Date;
    exists: boolean;
    directory?: boolean;
    readOnly?: boolean;
    shortName?: string;
}

export type SaveInfo = Omit<StorageRecord, 'content'> & {size: number};
export interface SaveMirror {
    list(directory: string, recursive?: boolean): Promise<SaveInfo[] | undefined>;
    read(key: string): Promise<StorageRecord | undefined>;
    replace(added: StorageRecord[], removed: string[]): Promise<void>;
    // A mirror sharing the Memory Stick database only needs a wake-up.
    uploadOwner?(): Promise<string | undefined>;
    queued?(): void;
}

interface StoragePath {
    name: string;
    key?: string;
    remote?: SaveInfo;
    pending?: PendingSave;
}

interface OpenFile {
    key: string;
    record: StorageRecord;
    handles: number;
    pendingEmpty?: boolean;
}

export class StorageVfs extends Vfs {
    private readonly mountedAt = new Date();
    private db?: Promise<MyStorage>;
    private pending = Promise.resolve();
    private queued = 0;
    private files = new Map<string, OpenFile>();
    private entries = new Set<StorageVfsEntry>();
    private readonly recent = new Map<string, OpenFile>();

    constructor(private key: string, private directories: readonly string[] = [], private mirror?: SaveMirror) { super(); }

    async initializeOnceAsync() {
        await this.database();
        return this;
    }

    private database() {
        return this.db ??= indexedDbOpenAsync(this.key, 3, ['files']);
    }

    private enqueue<T>(operation: () => Promise<T>, clearRecent = true) {
        this.queued++;
        const result = this.pending.then(() => {
            if (clearRecent) this.recent.clear();
            return operation();
        });
        this.pending = result.then(() => { this.queued--; }, () => { this.queued--; });
        return result;
    }

    devctlAsync(command: number, input: Stream | null, output: Stream | null, device?: string) {
        if (command !== deviceSyncCommand) return super.devctlAsync(command, input, output, device);
        if (!input || input.available < 4) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        return this.queued ? PromiseFast.ensure(this.pending).thenFast(() => 0) : 0;
    }

    openImmediate(path: string, flags: FileOpenFlags) {
        if (flags !== FileOpenFlags.Read || this.queued) return undefined;
        const name = path.replace(/^\/+|\/+$/g, '').toLowerCase();
        const cached = this.recent.get(name);
        if (!cached) return undefined;
        const file = this.files.get(cached.key) ?? cached;
        return this.openFile(file);
    }

    private async paths(db: MyStorage, directories: string | string[], recursive = false, lookup?: string) {
        const paths = new Map<string, StoragePath>();
        for (const name of ['', ...this.directories]) paths.set(name.toLowerCase(), {name});
        const add = (key: string, remote?: SaveInfo, pending?: PendingSave) => {
            const name = key.replace(/^\/+|\/+$/g, '');
            const local = paths.get(name.toLowerCase());
            paths.set(name.toLowerCase(), {name, key: local?.key ?? key, remote, pending});
            for (let parent = parentPath(name); parent; parent = parentPath(parent)) {
                if (!paths.has(parent.toLowerCase())) paths.set(parent.toLowerCase(), {name: parent});
            }
        };
        // Snapshot pending writes first. If one finishes during the listing,
        // its published version is available when record() opens the file.
        const [keys, owner] = await Promise.all([db.keysAsync(), this.mirror?.uploadOwner?.()]);
        // While connected, only installed games come from the local stick.
        // Never fill gaps with another device's local-only progress.
        for (const key of keys) if (!owner || !isMirrorPath(key.replace(/^\/+|\/+$/g, ''))) add(key);
        if (!this.mirror) return paths;
        const changes = owner ? await db.pendingAsync(owner) : [];
        const hidden = new Set(changes.map(change => change.path));
        // An exact lookup can use the uncommitted version immediately. Actual
        // directory enumerations still include files added on another device.
        if (lookup && changes.some(change => !change.deleted && change.path === lookup.toLowerCase())) directories = [];
        for (let folder of new Set(typeof directories === 'string' ? [directories] : directories)) {
            folder = folder.replace(/^\/+|\/+$/g, '');
            if (!isMirrorFolder(folder)) continue;
            let entries = await this.mirror.list(folder, recursive);
            // A literal tilde in a Dropbox folder has priority over FAT aliases.
            if (!entries && folder.includes('~')) {
                folder = parentPath(folder.slice(0, folder.indexOf('~')));
                entries = await this.mirror.list(folder, true);
            }
            if (!entries) continue;
            if (isMirrorPath(folder) && !hidden.has(folder.toLowerCase()) && !paths.has(folder.toLowerCase())) {
                paths.set(folder.toLowerCase(), {name: folder});
            }
            for (const item of entries) {
                if (isMirrorPath(item.name) && !hidden.has(item.name.toLowerCase())) add(item.name, item);
            }
        }
        for (const change of changes) if (!change.deleted && isMirrorPath(change.key)) add(change.key, undefined, change);
        for (const [key, file] of this.files) {
            if (file.pendingEmpty && file.record.exists) add(key);
        }
        return paths;
    }

    private async commit(db: MyStorage, added: [string, StorageRecord][], removed: string[], uploadOwner?: string) {
        const mirror = this.mirror;
        if (!mirror) return db.replaceAsync(added, removed);
        const saves = added.filter(([key, record]) => isMirrorPath(key) && isMirrorPath(record.name));
        const deleted = removed.filter(isMirrorPath);
        if (!saves.length && !deleted.length) return db.replaceAsync(added, removed);
        const owner = uploadOwner ?? await mirror.uploadOwner?.();
        if (!owner) {
            await db.replaceAsync(added, removed);
            return mirror.replace(saves.map(([, record]) => record), deleted);
        }
        const stamp = crypto.randomUUID(), queuedAt = Date.now();
        const mark = (key: string, deleted: boolean) => ({key, path: key.toLowerCase(), stamp, owner, deleted, queuedAt});
        await db.replaceAsync(added, removed, [
            ...deleted.map(key => mark(key, true)),
            ...saves.map(([key]) => mark(key, false)),
        ]);
        mirror.queued?.();
    }

    async filterExistingPaths(names: readonly string[]) {
        return this.enqueue(async () => {
            // Check the directory keys without loading the contents of every save state.
            const paths = await this.paths(await this.database(), names.map(parentPath));
            return new Set(names.filter(name => paths.has(name.replace(/^\/+|\/+$/g, '').toLowerCase())));
        }, false);
    }

    private async record(db: MyStorage, path: StoragePath): Promise<StorageRecord> {
        if (path.key === undefined) return makeRecord(path.name, true, this.mountedAt);
        const open = this.files.get(path.key);
        if (open) return open.record;
        if (path.remote?.directory) return {...path.remote, content: new Uint8Array(0)};
        if (path.pending) {
            const staged = await db.getAsync(path.key, path.pending);
            if (staged) return staged;
        }
        // An upload may have completed between listing and opening the file.
        const record = path.remote || path.pending ? await this.mirror!.read(path.name) : await db.getAsync(path.key);
        if (!record) throw missing(path.name);
        return record;
    }

    private async info(db: MyStorage, path: StoragePath) {
        if (path.remote && !this.files.has(path.key!)) return path.remote;
        return this.record(db, path);
    }

    async getStatPromiseAsync(path: string) {
        if (!this.mirror) return super.getStatPromiseAsync(path);
        return this.enqueue(async () => {
            const db = await this.database();
            const name = path.replace(/^\/+|\/+$/g, '');
            const node = await this.resolvePath(db, await this.paths(db, parentPath(name), false, name), name);
            if (!node) throw missing(path);
            return toStat(await this.info(db, node));
        }, false);
    }

    private async requireParent(db: MyStorage, paths: Map<string, StoragePath>, path: string) {
        const parent = await this.resolvePath(db, paths, parentPath(path));
        if (!parent || !(await this.info(db, parent)).directory) throw missing(path);
        return parent.name;
    }

    private async resolvePath(db: MyStorage, paths: Map<string, StoragePath>, path: string) {
        const direct = paths.get(path.toLowerCase());
        if (direct || !path.includes('~')) return direct;

        let parent = '';
        let node: StoragePath | undefined;
        for (const component of path.split('/')) {
            node = paths.get(joinPath(parent, component).toLowerCase());
            if (!node && component.includes('~')) {
                const alias = component.toUpperCase();
                const aliases = await this.directoryAliases(db, this.directoryMembers(paths, parent), [alias]);
                node = aliases.get(alias);
            }
            if (!node) return;
            parent = node.name;
        }
        return node;
    }

    private directoryMembers(paths: Map<string, StoragePath>, directory: string) {
        const prefix = directory ? directory.toLowerCase() + '/' : '';
        const members: StoragePath[] = [];
        for (const [path, node] of paths) {
            if (path.startsWith(prefix) && path.length > prefix.length && !path.includes('/', prefix.length)) members.push(node);
        }
        return members;
    }

    private async directoryEntries(db: MyStorage, members: StoragePath[]) {
        const entries = await Promise.all(members.map(async node => ({node, record: await this.info(db, node)})));
        const taken = new Set(entries.map(({node, record}) => record.shortName ?? plainFatName(baseName(node.name))));
        const updated: [string, StorageRecord][] = [];

        for (const entry of entries) {
            if (entry.record.shortName !== undefined) continue;
            const name = baseName(entry.node.name);
            const shortName = plainFatName(name) ?? nextFatAlias(name, taken);
            taken.add(shortName);
            entry.record = {...entry.record, shortName};
            if (!entry.node.pending && !entry.node.remote && entry.node.key !== undefined && 'content' in entry.record) {
                updated.push([entry.node.key, entry.record]);
            }
        }
        if (updated.length > 0) {
            await db.replaceAsync(updated, []);
            for (const [key, record] of updated) {
                const opened = this.files.get(key);
                if (opened) opened.record = record;
            }
        }
        return entries;
    }

    private async directoryAliases(db: MyStorage, members: StoragePath[], candidates: readonly string[]) {
        const aliases = new Map<string, StoragePath>();
        if (!members.length) return aliases;
        const {indexed, matches} = await db.shortNamesAsync(candidates);
        for (const node of members) {
            if (node.pending || node.remote) {
                const shortName = (await this.info(db, node)).shortName;
                if (shortName) {
                    aliases.set(shortName, node);
                    continue;
                }
            } else if (node.key !== undefined && indexed.has(node.key)) {
                const match = matches.get(node.key);
                if (match) aliases.set(match, node);
                continue;
            }
            const shortName = plainFatName(baseName(node.name));
            if (shortName === undefined) {
                // Older sticks and implicit folders need aliases assigned in directory order.
                const entries = await this.directoryEntries(db, members);
                for (const entry of entries) aliases.set(entry.record.shortName!, entry.node);
                break;
            }
            aliases.set(shortName, node);
        }
        return aliases;
    }

    private async newShortName(db: MyStorage, paths: Map<string, StoragePath>, name: string, omit?: StoragePath, reserved: readonly string[] = []) {
        const fileName = baseName(name);
        const plain = plainFatName(fileName);
        if (plain !== undefined && !reserved.includes(plain)) return plain;
        const members = this.directoryMembers(paths, parentPath(name));
        // Each sibling or pending creation can occupy at most one candidate.
        const format = fatAliasFormatter(fileName);
        const candidates = Array.from({length: members.length + reserved.length + 1}, (_, i) => format(i + 1));
        const aliases = await this.directoryAliases(db, members, candidates);
        const taken = new Set(reserved);
        for (const [alias, node] of aliases) if (node !== omit) taken.add(alias);
        return candidates.find(candidate => !taken.has(candidate))!;
    }

    async writeDirectoryAsync(path: string, files: readonly VfsDirectoryFile[]) {
        const directory = path.replace(/^\/+|\/+$/g, '');
        // Complete game saves supply their own bytes. Only FAT aliases need
        // a remote directory listing to determine the real destination.
        if (!this.mirror?.uploadOwner || !/^PSP\/SAVEDATA\/[^/~]+$/i.test(directory) || !isSavePath(directory) ||
            files.some(({name}) => /[~/]/.test(name) || !isSavePath(joinPath(directory, name)))) {
            return super.writeDirectoryAsync(path, files);
        }
        const owner = await this.mirror.uploadOwner();
        if (!owner) return super.writeDirectoryAsync(path, files);
        await this.enqueue(async () => {
            const db = await this.database();
            const records = new Map<string, StorageRecord>();
            records.set(directory.toLowerCase(), makeRecord(directory, true));
            for (const {name, data} of files) {
                const key = joinPath(directory, name);
                records.set(key.toLowerCase(), {...makeRecord(key), content: new Uint8Array(data)});
            }
            // Stage the directory, data, optional icon and SFO in one IndexedDB
            // transaction. The uploader checks remote revisions in the background.
            await this.commit(db, Array.from(records.values(), record => [record.name, record]), [], owner);
            for (const [key, file] of this.files) {
                const record = records.get(key.toLowerCase());
                if (!record) continue;
                file.record = record;
                file.pendingEmpty = false;
            }
        });
    }

    async replaceFilesAsync(files: readonly VfsFileReplacement[]) {
        await this.enqueue(async () => {
            const db = await this.database();
            // A whole emulator slot needs no previous bytes. Stage it
            // immediately, then check the revision on upload.
            const folders = files.filter(({path, data, previous}) => !this.mirror?.uploadOwner ||
                previous !== undefined || data === null || !stateSlot.test(path));
            // MAKEDATA can be followed by WRITE calls for additional files.
            // A pending SFO supplies the local version to compare and its
            // parent, even if the new payload does not exist in Dropbox yet.
            const sfo = folders.find(file => file.previous && /^\/?PSP\/SAVEDATA\/[^/~]+\/PARAM\.SFO$/i.test(file.path));
            const local = sfo && folders.every(file => file.data && !file.path.includes('~') &&
                parentPath(file.path) === parentPath(sfo.path) && (file === sfo || !file.previous));
            const paths = await this.paths(db, folders.map(file => parentPath(file.path)), false,
                local ? sfo.path.replace(/^\//, '') : undefined);
            const replacements = new Map<string, StorageRecord>();
            const removals: string[] = [];
            const names = new Set<string>();
            for (const {path, data, previous} of files) {
                const name = path.replace(/^\/+|\/+$/g, '');
                const node = await this.resolvePath(db, paths, name);
                let record: StorageRecord;
                let key: string;
                if (node) {
                    // A complete replacement needs permissions and timestamps only.
                    if (node.remote && previous === undefined && !this.files.has(node.key!)) {
                        const {size, ...metadata} = node.remote;
                        record = {...metadata, content: new Uint8Array(0)};
                    } else record = await this.record(db, node);
                    if (record.directory || record.readOnly) throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
                    key = node.key!;
                } else {
                    if (previous !== undefined || data === null) throw missing(path);
                    // Like other implicit parents in paths(), the game folder
                    // exists locally as soon as its first file commits. Dropbox
                    // creates the physical folder when that file is uploaded.
                    const folder = parentPath(name);
                    if (stateSlot.test(name) && parentPath(folder).toUpperCase() === 'PSP/SAVESTATES' &&
                        !paths.has(folder.toLowerCase())) {
                        const root = await this.requireParent(db, paths, folder);
                        paths.set(folder.toLowerCase(), {name: joinPath(root, baseName(folder))});
                    }
                    key = joinPath(await this.requireParent(db, paths, name), baseName(name));
                    const siblings = Array.from(replacements.values()).filter(file => parentPath(file.name) === parentPath(key));
                    const shortName = await this.newShortName(db, paths, key, undefined, siblings.map(file => file.shortName!));
                    record = {...makeRecord(key), shortName};
                }
                const normalized = key.toLowerCase();
                if (names.has(normalized) || (previous !== undefined &&
                    (previous.length !== record.content.length || previous.some((byte, index) => byte !== record.content[index])))) {
                    throw new VfsError(SceKernelErrors.ERROR_ERRNO_DEVICE_BUSY, path);
                }
                names.add(normalized);
                if (data === null) {
                    if (this.files.has(key)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
                    removals.push(key);
                } else {
                    replacements.set(key, withContent(record, new Uint8Array(data.slice(0))));
                }
            }
            await this.commit(db, Array.from(replacements), removals);
            for (const [key, record] of replacements) {
                const file = this.files.get(key);
                if (file) file.record = record;
            }
        });
    }

    async openPromiseAsync(path: string, flags: FileOpenFlags, _mode: FileMode) {
        return this.enqueue(async () => {
            const db = await this.database();
            const name = path.replace(/^\/+|\/+$/g, '');
            const paths = await this.paths(db, parentPath(name), false, name);
            let node = await this.resolvePath(db, paths, name);
            const directoryRequested = !!(flags & FileOpenFlags._InternalDirOpen);
            const created = !node;
            let initial: StorageRecord | undefined;
            if (!node) {
                if (!(flags & FileOpenFlags.Create) || directoryRequested) throw missing(path);
                const canonical = joinPath(await this.requireParent(db, paths, name), baseName(name));
                const shortName = await this.newShortName(db, paths, canonical);
                initial = {...makeRecord(canonical), shortName};
                if (!this.mirror || !isMirrorPath(canonical)) await db.replaceAsync([[canonical, initial]], []);
                node = {name: canonical, key: canonical};
            } else if ((flags & (FileOpenFlags.Create | FileOpenFlags.Excl)) === (FileOpenFlags.Create | FileOpenFlags.Excl)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, path);
            }

            const record = initial ?? (node.remote?.directory ? node.remote : await this.record(db, node));
            if (record.readOnly && (flags & (FileOpenFlags.Write | FileOpenFlags.Truncate))) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            if (record.directory) {
                if (flags & (FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate)) {
                    throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
                }
                return new StorageDirectory(record, () => this.enumerate(record.name));
            }
            if (directoryRequested || !('content' in record)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_NOT_A_DIRECTORY, path);
            const key = node.key!;
            const file: OpenFile = this.files.get(key) ?? {key, record, handles: 0};
            // Avoid publishing a transient zero-length save before the first write.
            if (this.mirror && (created || flags & FileOpenFlags.Truncate)) file.pendingEmpty = true;
            if (flags & FileOpenFlags.Truncate) {
                this.recent.delete(record.name.toLowerCase());
                const truncated = withContent(record, new Uint8Array(0));
                if (!this.mirror || !isMirrorPath(key)) await db.replaceAsync([[key, truncated]], []);
                file.record = truncated;
                // PSP O_TRUNC reports an empty file immediately, but seeking
                // before the first write recovers the bytes up to that offset.
                const entry = this.openFile(file);
                if (record.content.length) entry.truncatedContent = record.content;
                return entry;
            }
            return this.openFile(file);
        }, false);
    }

    private openFile(file: OpenFile) {
        file.handles++;
        this.files.set(file.key, file);
        const entry: StorageVfsEntry = new StorageVfsEntry(file, (offset, data, truncate) => this.write(file, entry, offset, data, truncate), () => {
            this.entries.delete(entry);
            this.release(file);
        });
        this.entries.add(entry);
        return entry;
    }

    getOpenFileEntries() { return Array.from(this.entries); }

    private write(file: OpenFile, entry: StorageVfsEntry, position: number | undefined, data: ArrayBuffer, truncate: boolean) {
        return this.enqueue(async () => {
            this.recent.delete(file.record.name.toLowerCase());
            const old = file.record.content;
            const offset = position ?? old.byteLength;
            const size = truncate ? offset + data.byteLength : Math.max(old.byteLength, offset + data.byteLength);
            const content = new Uint8Array(size);
            if (!old.length && entry.truncatedContent) content.set(entry.truncatedContent.subarray(0, offset));
            else content.set(old.subarray(0, size));
            content.set(new Uint8Array(data), offset);
            const record = withContent(file.record, content);
            await this.commit(await this.database(), [[file.key, record]], []);
            file.pendingEmpty = false;
            entry.truncatedContent = undefined;
            file.record = record;
            return offset + data.byteLength;
        }, false);
    }

    private release(file: OpenFile) {
        // Keep the shared file record alive through any writes already queued by the handle.
        const close = () => {
            if (--file.handles !== 0) return;
            this.files.delete(file.key);
            if (!file.record.exists || file.record.content.byteLength > 512 * 1024) return;
            const name = file.record.name.toLowerCase();
            // A cloud refresh can replace a closed save without a local write.
            if (!this.mirror || !isMirrorPath(name)) {
                this.recent.delete(name);
                if (this.recent.size >= 16) this.recent.delete(this.recent.keys().next().value!);
                this.recent.set(name, file);
            }
            if (file.pendingEmpty) {
                file.pendingEmpty = false;
                return this.database().then(db => this.commit(db, [[file.key, file.record]], []));
            }
        };
        if (this.queued || file.pendingEmpty) void this.enqueue(async () => close(), false);
        else close();
    }

    // Host browsing must not assign FAT aliases. Read one entry at a time
    // because each IndexedDB record includes the entire file, even for states.
    async browseAsync(name: string, signal?: AbortSignal) {
        const db = await this.database();
        const entries = [];
        for (const node of this.directoryMembers(await this.paths(db, name), name)) {
            if (signal?.aborted) break;
            const leaf = baseName(node.name);
            if (!leaf || leaf === '.' || leaf === '..' || leaf.includes('\\')) continue;
            const record = await this.info(db, node);
            if (record?.exists) entries.push({...toStat(record), name: leaf});
        }
        return entries;
    }

    private async enumerate(name: string) {
        return this.enqueue(async () => {
            const db = await this.database();
            const entries = await this.directoryEntries(db, this.directoryMembers(await this.paths(db, name), name));
            return entries.map(({node, record}) => ({...toStat(record), name: baseName(node.name)}));
        });
    }

    mkdirAsync(path: string) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const paths = await this.paths(db, parentPath(path));
            const name = path.replace(/^\/+|\/+$/g, '');
            if (!name) throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, path);
            if (await this.resolvePath(db, paths, name)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, path);
            const canonical = joinPath(await this.requireParent(db, paths, name), baseName(name));
            const shortName = await this.newShortName(db, paths, canonical);
            await this.commit(db, [[canonical, {...makeRecord(canonical, true), shortName}]], []);
        }));
    }

    deleteAsync(path: string) { return this.remove(path, false); }
    rmdirAsync(path: string, recursive = false) { return this.remove(path, true, recursive); }

    setReadOnlyAsync(path: string, readOnly: boolean) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const name = path.replace(/^\/+|\/+$/g, '').toLowerCase();
            const node = await this.resolvePath(db, await this.paths(db, parentPath(name)), name);
            if (!node) throw missing(path);
            const key = node.key ?? node.name;
            const record = {...await this.record(db, node), readOnly};
            await this.commit(db, [[key, record]], []);
            const file = this.files.get(key);
            if (file) file.record = record;
        }));
    }

    private remove(path: string, directory: boolean, recursive = false) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            const db = await this.database();
            const paths = await this.paths(db, parentPath(path), directory);
            const node = await this.resolvePath(db, paths, path.replace(/^\/+|\/+$/g, ''));
            if (!node) throw missing(path);
            const name = node.name.toLowerCase();
            const record = await this.info(db, node);
            if (!!record.directory !== directory) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            const children = directory ? Array.from(paths.values()).filter(child => child.name.toLowerCase().startsWith(name + '/')) : [];
            if ((!recursive && children.length > 0) || (recursive && (!name || record.readOnly)) ||
                (!recursive && node.key === undefined) || (node.key !== undefined && this.files.has(node.key))) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, path);
            }
            const removals = node.key === undefined ? [] : [node.key];
            for (const child of children) {
                if (child.key === undefined) continue;
                if (this.files.has(child.key) || (await this.info(db, child)).readOnly) {
                    throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, child.name);
                }
                removals.push(child.key);
            }
            await this.commit(db, [], removals);
        }));
    }

    renameAsync(from: string, to: string) {
        return PromiseFast.fromPromise(this.enqueue(async () => {
            if (/[?*]/.test(from) || /[?*]/.test(to)) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT, from);
            }
            const db = await this.database();
            const paths = await this.paths(db, [parentPath(from), parentPath(to)], true);
            const node = await this.resolvePath(db, paths, from.replace(/^\/+|\/+$/g, ''));
            if (!node) throw missing(from);
            const source = node.name.toLowerCase();
            const targetPath = to.replace(/^\/+|\/+$/g, '');
            if (await this.resolvePath(db, paths, targetPath)) throw new VfsError(SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS, to);
            const target = joinPath(await this.requireParent(db, paths, targetPath), baseName(targetPath));
            if (!source || (node.key === undefined && this.directories.includes(node.name)) ||
                target.toLowerCase().startsWith(source + '/')) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_NO_PERM, from);
            }

            const shortName = await this.newShortName(db, paths, target, node);
            const added: [string, StorageRecord][] = [];
            const removed: string[] = [];
            const openFiles: [string, string, StorageRecord][] = [];
            for (const [path, child] of paths) {
                if (path !== source && !path.startsWith(source + '/')) continue;
                if (child.key === undefined && path !== source) continue;
                const name = target + child.name.slice(node.name.length);
                const record = {...await this.record(db, child), name};
                if (path === source) record.shortName = shortName;
                added.push([name, record]);
                if (child.key !== undefined) {
                    removed.push(child.key);
                    openFiles.push([child.key, name, record]);
                }
            }
            await this.commit(db, added, removed);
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
function joinPath(parent: string, name: string) { return parent ? parent + '/' + name : name; }
function missing(path: string) { return new FileNotFoundError(`File '${path}' doesn't exist`); }

function makeRecord(name: string, directory = false, date = new Date()): StorageRecord {
    return {name, directory, content: new Uint8Array(0), date, exists: true};
}

function withContent(record: StorageRecord, content: Uint8Array): StorageRecord {
    return {...record, content, created: record.created ?? record.date, date: new Date()};
}

function toStat(record: StorageRecord | SaveInfo): VfsStat {
    const creation = new Date(record.created ?? record.date);
    const access = new Date(creation);
    const modification = new Date(record.date);
    // FAT keeps the access date and stores modification time in two-second steps.
    creation.setMilliseconds(0);
    access.setHours(0, 0, 0, 0);
    modification.setSeconds(modification.getSeconds() & ~1, 0);
    return {
        name: record.name,
        size: 'content' in record ? record.content.byteLength : record.size,
        isDirectory: !!record.directory,
        readOnly: record.readOnly,
        shortName: record.shortName,
        timeCreation: creation,
        timeLastAccess: access,
        timeLastModification: modification,
    };
}

class StorageDirectory extends VfsEntry {
    constructor(private record: StorageRecord | SaveInfo, private enumerate: () => Promise<VfsStat[]>) { super(); }
    stat() { return toStat(this.record); }
    enumerateAsync() { return PromiseFast.fromPromise(this.enumerate()); }
}

export class StorageVfsEntry extends VfsEntry {
    private closed = false;
    truncatedContent?: Uint8Array;

    constructor(private file: OpenFile, private write: (offset: number | undefined, data: ArrayBuffer, truncate: boolean) => Promise<number>,
        private release: () => void) { super(); }

    get openPath() { return this.closed ? undefined : this.file.record.name; }

    readChunkImmediate(offset: number, length: number) { return this.file.record.content.slice(offset, offset + length).buffer; }
    readChunkAsync(offset: number, length: number) { return PromiseFast.resolve(this.readChunkImmediate(offset, length)); }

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
