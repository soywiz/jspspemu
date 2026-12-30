import {isMirrorFolder, isMirrorPath, type SaveInfo, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import type {MyStorage, PendingSave} from '../hle/vfs/indexeddb';

type Method = 'list_folder' | 'list_folder/continue' | 'get_metadata' | 'create_folder_v2' | 'delete_v2' | 'upload' | 'download';
export type Transfer = (method: Method, args: Record<string, unknown>, bytes?: Uint8Array) => Promise<Response>;

export class SaveConflict extends Error {
    constructor() { super('Dropbox (HTTP 409).'); }
}

class ExpiredDirectoryCursor extends SaveConflict {}

type Metadata = {
    '.tag'?: 'file' | 'folder' | 'deleted';
    path_display?: string;
    path_lower?: string;
    client_modified?: string;
    server_modified?: string;
    rev?: string;
    size?: number;
};

function parent(name: string) { return name.substring(0, name.lastIndexOf('/')); }
function invalid() { return new Error('Invalid Dropbox file metadata'); }

const listingLifetime = 60_000;

function info(entry: Metadata): SaveInfo {
    const path = entry.path_display ?? entry.path_lower ?? '';
    const name = path.slice(1);
    const directory = entry['.tag'] === 'folder';
    const size = directory ? 0 : entry.size;
    const date = directory ? new Date(0) : new Date(entry.client_modified ?? entry.server_modified ?? '');
    if (!path.startsWith('/') || !(directory ? isMirrorFolder(name) : isMirrorPath(name)) || size === undefined ||
        !Number.isSafeInteger(size) || size < 0 || !Number.isFinite(date.getTime())) throw invalid();
    return {name, directory, exists: true, date, size};
}

type DirectoryEntry = SaveInfo & {rev?: string};
type DirectoryChange = {name: string; entry?: DirectoryEntry};
type DirectoryState = {
    cursor?: string;
    entries?: DirectoryEntry[];
    checkedAt?: number;
    failedAt?: number;
    confirmations?: DirectoryChange[];
};
export type DropboxDirectoryStore = {
    load(): Promise<DirectoryState | undefined>;
    save(state: DirectoryState): Promise<void>;
};

type DirectoryNode = {entry: DirectoryEntry; children?: Map<string, DirectoryNode>};
const directoryEntry = (name: string): DirectoryEntry => ({name, directory: true, exists: true, size: 0, date: new Date(0)});

class DirectoryTree {
    private readonly root: DirectoryNode = {entry: directoryEntry(''), children: new Map()};

    find(name: string) {
        let node: DirectoryNode | undefined = this.root;
        if (name) for (const part of name.toLowerCase().split('/')) node = node?.children?.get(part);
        return node;
    }

    apply({name, entry}: DirectoryChange) {
        const parts = name.split('/'), leaf = parts.pop()!.toLowerCase();
        let children = this.root.children!;
        let path = '';
        for (const part of parts) {
            path = path ? path + '/' + part : part;
            const key = part.toLowerCase();
            let node = children.get(key);
            if (!node?.children) {
                if (!entry) return;
                node = {entry: directoryEntry(path), children: new Map()};
                children.set(key, node);
            }
            children = node.children!;
        }
        if (!entry) children.delete(leaf);
        else children.set(leaf, {entry, children: entry.directory ? children.get(leaf)?.children ?? new Map() : undefined});
    }

    list(name: string, recursive: boolean, includeVirtual = false) {
        const node = this.find(name);
        if (!node?.children) return;
        const entries: DirectoryEntry[] = [];
        const append = (folder: DirectoryNode) => {
            for (const child of folder.children!.values()) {
                if (includeVirtual || isMirrorPath(child.entry.name)) entries.push(child.entry);
                if (recursive && child.children) append(child);
            }
        };
        append(node);
        return entries;
    }

    copy() {
        const tree = new DirectoryTree();
        for (const entry of this.list('', true, true)!) tree.apply({name: entry.name, entry});
        return tree;
    }
}

// The app folder is the Memory Stick root. Files keep their PSP paths.
export class DropboxSaves implements SaveMirror {
    private snapshot?: {
        checkedAt?: number;
        cursor: string;
        tree: DirectoryTree;
        view: DirectoryTree;
        confirmations: DirectoryChange[];
        recheckWrites: Set<string>;
    };
    private directoryLoaded = false;
    private failedAt?: number;
    private refreshing?: Promise<void>;
    private pending = Promise.resolve();

    constructor(private transfer: Transfer, private directoryStore?: DropboxDirectoryStore, private now = Date.now) {}

    private enqueue<T>(operation: () => Promise<T>) {
        const result = this.pending.then(operation);
        this.pending = result.then(() => {}, () => {});
        return result;
    }

    private async request(method: Method, args: Record<string, unknown>, bytes?: Uint8Array) {
        const response = await this.transfer(method, args, bytes);
        if (response.status === 409) {
            const {error} = await response.json();
            const cause = error?.[error['.tag']];
            if (method === 'list_folder/continue' && (error?.['.tag'] === 'reset' || cause?.['.tag'] === 'not_found')) {
                throw new ExpiredDirectoryCursor();
            }
            if (cause?.['.tag'] === 'not_found' && method !== 'upload' && method !== 'create_folder_v2') return;
            if (method === 'create_folder_v2' && cause?.conflict?.['.tag'] === 'folder') return;
            throw new SaveConflict();
        }
        if (!response.ok) throw new Error('Dropbox (HTTP ' + response.status + ').');
        return response;
    }

    async list(directory: string, recursive = false): Promise<SaveInfo[] | undefined> {
        if (!isMirrorFolder(directory)) return;
        let response = await this.request('list_folder', {path: directory ? '/' + directory : '', recursive});
        if (!response) return;
        const prefix = directory ? directory.toLowerCase() + '/' : '';
        const entries: SaveInfo[] = [];
        for (;;) {
            const page = await response.json();
            for (const entry of page.entries as Metadata[]) {
                if (entry['.tag'] !== 'file' && entry['.tag'] !== 'folder') continue;
                const name = (entry.path_display ?? entry.path_lower ?? '').slice(1);
                if (!isMirrorPath(name) || !name.toLowerCase().startsWith(prefix) ||
                    (!recursive && name.includes('/', prefix.length))) continue;
                entries.push(info(entry));
            }
            if (!page.has_more) return entries;
            if (!page.cursor) throw invalid();
            response = await this.request('list_folder/continue', {cursor: page.cursor});
            if (!response) throw invalid();
        }
    }

    mountedListing(onRefreshError?: (error: unknown) => void): SaveMirror['list'] {
        // Refresh once per mount. Directory walks only use the published tree.
        const ready = this.refreshDirectory().catch(error => onRefreshError?.(error));
        return async (directory, recursive = false) => {
            if (!isMirrorFolder(directory)) return;
            await ready;
            return this.snapshot?.view.list(directory, recursive);
        };
    }

    async refreshDirectory() {
        if (this.directoryIsFresh()) return;
        return this.refreshing ??= this.enqueue(async () => {
            await this.restoreDirectory();
            if (this.directoryIsFresh()) return;
            if (this.isRecent(this.failedAt)) throw new Error('Dropbox directory refresh is waiting to retry.');
            try { await this.fetchDirectory(); }
            catch (error) {
                // Throttle retries even before the first successful recursive listing.
                this.failedAt = this.now();
                await this.saveDirectory();
                throw error;
            }
        }).finally(() => { this.refreshing = undefined; });
    }

    private directoryIsFresh() { return this.isRecent(this.snapshot?.checkedAt); }

    private isRecent(timestamp?: number) {
        if (timestamp === undefined) return false;
        const age = this.now() - timestamp;
        return age >= 0 && age < listingLifetime;
    }

    private async restoreDirectory() {
        if (this.directoryLoaded) return;
        this.directoryLoaded = true;
        const saved = await this.directoryStore?.load().catch(() => undefined);
        this.failedAt = saved?.failedAt;
        if (!saved?.cursor || !Array.isArray(saved.entries)) return;
        const tree = new DirectoryTree();
        for (const entry of saved.entries) tree.apply({name: entry.name, entry});
        const confirmations = saved.confirmations ?? [];
        const view = confirmations.length ? tree.copy() : tree;
        for (const change of confirmations) view.apply(change);
        this.snapshot = {checkedAt: saved.checkedAt, cursor: saved.cursor, tree, view, confirmations, recheckWrites: new Set()};
    }

    private async saveDirectory() {
        if (!this.directoryStore) return;
        const snapshot = this.snapshot;
        const state: DirectoryState = {failedAt: this.failedAt};
        if (snapshot) {
            state.checkedAt = snapshot.checkedAt;
            state.cursor = snapshot.cursor;
            state.entries = snapshot.tree.list('', true, true)!;
            state.confirmations = snapshot.confirmations;
        }
        await this.directoryStore.save(state).catch(() => {});
    }

    private async fetchDirectory() {
        let tree = this.snapshot?.tree ?? new DirectoryTree();
        const cursor = this.snapshot?.cursor;
        let result;
        try { result = await this.directoryChanges(cursor); }
        catch (error) {
            if (!cursor || !(error instanceof ExpiredDirectoryCursor)) throw error;
            tree = new DirectoryTree();
            result = await this.directoryChanges();
        }
        // Publish the tree and cursor together after all pages validate.
        for (const change of result.changes) tree.apply(change);
        this.snapshot = {checkedAt: this.now(), cursor: result.cursor, tree, view: tree, confirmations: [], recheckWrites: new Set()};
        this.failedAt = undefined;
        await this.saveDirectory();
    }

    private async directoryChanges(cursor?: string) {
        let response = cursor ? await this.request('list_folder/continue', {cursor}) :
            await this.request('list_folder', {path: '', recursive: true, include_deleted: true});
        const changes: DirectoryChange[] = [];
        for (;;) {
            if (!response) throw invalid();
            const page = await response.json();
            if (typeof page.cursor !== 'string' || !page.cursor || !Array.isArray(page.entries)) throw invalid();
            for (const entry of page.entries as Metadata[]) {
                const path = entry.path_display ?? entry.path_lower;
                if (!path?.startsWith('/') || path.length === 1) continue;
                const name = path.slice(1);
                if (!isMirrorFolder(name)) continue;
                if (entry['.tag'] === 'deleted') changes.push({name});
                else if (entry['.tag'] === 'folder' || (entry['.tag'] === 'file' && isMirrorPath(name))) {
                    changes.push({name, entry: {...info(entry), rev: entry.rev}});
                }
            }
            if (!page.has_more) return {cursor: page.cursor as string, changes};
            response = await this.request('list_folder/continue', {cursor: page.cursor});
        }
    }

    async read(name: string): Promise<StorageRecord | undefined> {
        if (!isMirrorPath(name)) return;
        const response = await this.request('download', {path: '/' + name});
        if (!response) return;
        const meta = info(JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}'));
        const content = new Uint8Array(await response.arrayBuffer());
        if (meta.name.toLowerCase() !== name.toLowerCase() || content.length !== meta.size) throw invalid();
        return {...meta, content};
    }

    private async metadata(name: string): Promise<Metadata | undefined> {
        const result = await this.request('get_metadata', {path: '/' + name});
        return result?.json();
    }

    private async mkdir(name: string) {
        if (!name) return;
        const existing = await this.metadata(name);
        if (existing?.['.tag'] === 'folder') return;
        if (existing) throw new SaveConflict();
        await this.mkdir(parent(name));
        await this.request('create_folder_v2', {path: '/' + name, autorename: false});
    }

    async write(name: string, record: StorageRecord | undefined, queuedAt = Infinity) {
        if (!isMirrorPath(name)) throw invalid();
        return this.enqueue(async () => {
            await this.restoreDirectory();
            const snapshot = this.snapshot;
            try {
                const change = await this.writeRemote(name, record, queuedAt);
                if (!snapshot) return;
                // Dropbox may collapse an upload followed by a deletion into an empty delta.
                // Keep the tree paired with the cursor separate from the locally confirmed writes.
                if (snapshot.view === snapshot.tree) snapshot.view = snapshot.tree.copy();
                snapshot.view.apply(change);
                snapshot.recheckWrites.delete(name.toLowerCase());
                if (this.directoryStore && this.directoryIsFresh()) {
                    snapshot.confirmations.push(change);
                    await this.saveDirectory();
                }
            } catch (error) {
                // Retry a failed upload against its live revision without re-polling the tree.
                if (record && !record.directory) snapshot?.recheckWrites.add(name.toLowerCase());
                throw error;
            }
        });
    }

    private async writeRemote(name: string, record: StorageRecord | undefined, queuedAt: number): Promise<DirectoryChange> {
        if (record?.directory) {
            await this.mkdir(name);
            return {name, entry: directoryEntry(name)};
        }
        const snapshot = this.snapshot;
        const tree = record && snapshot && this.directoryIsFresh() && !snapshot.recheckWrites.has(name.toLowerCase())
            ? snapshot.view : undefined;
        const indexed = tree?.find(name)?.entry;
        const useIndex = tree && (!indexed || indexed.directory || indexed.rev);
        const metadata = useIndex ? undefined : await this.metadata(name);
        const remote = useIndex ? indexed : metadata && {...info(metadata), rev: metadata.rev};
        if (remote && remote.date.getTime() > queuedAt) throw new SaveConflict();
        const path = '/' + name;
        if (!record) {
            if (!remote) return {name};
            // Dropbox deletes folders recursively. Refuse to remove files that
            // were added by hand after the game enumerated the directory.
            if (remote.directory) {
                const listing = await this.request('list_folder', {path, recursive: false});
                if (!listing) return {name};
                const page = await listing.json();
                if (page.entries.length || page.has_more) throw new SaveConflict();
            }
            await this.request('delete_v2', {path, parent_rev: remote.rev});
            return {name};
        }
        if (remote && !remote.rev) throw new SaveConflict();
        if (!remote && !tree?.find(parent(name))?.children) await this.mkdir(parent(name));
        const mode = remote ? {'.tag': 'update', update: remote.rev} : 'add';
        const client_modified = record.date.toISOString().replace(/\.\d{3}Z$/, 'Z');
        const response = await this.request('upload', {path, mode, client_modified, mute: true, strict_conflict: true}, record.content);
        try {
            const uploaded: Metadata | undefined = await response?.json();
            if (uploaded?.['.tag'] === 'file') {
                const entry = info(uploaded);
                if (entry.name.toLowerCase() === name.toLowerCase()) return {name: entry.name, entry: {...entry, rev: uploaded.rev}};
            }
        } catch { /* The next delta can confirm the successful upload's metadata. */ }
        return {name, entry: {name, directory: false, exists: true, size: record.content.length, date: record.date}};
    }

    async replace(added: Iterable<StorageRecord> | AsyncIterable<StorageRecord>, removed: string[]) {
        for await (const record of added) {
            if (record.exists && isMirrorPath(record.name)) await this.write(record.name, record);
        }
        for (const name of removed.filter(isMirrorPath).sort((a, b) => b.length - a.length)) await this.write(name, undefined);
    }
}

// Commit new paths before removing old ones during a rename. Publish PARAM.SFO
// last so another PSP sees a new save only after its data and icon exist.
function order(change: PendingSave) {
    return change.deleted ? 2 : change.path.endsWith('/param.sfo') ? 1 : 0;
}

export class SaveUploads {
    private active?: Promise<void>;
    constructor(readonly owner: string, private db: Promise<MyStorage>, readonly remote: DropboxSaves) {}

    get running() { return this.active; }

    flush() {
        return this.active ??= this.drain().finally(() => { this.active = undefined; });
    }

    private async drain() {
        const db = await this.db;
        for (;;) {
            const pending = await db.pendingAsync(this.owner);
            if (!pending.length) return;
            pending.sort((a, b) => order(a) - order(b) || (a.deleted ? b.key.length - a.key.length : a.key.length - b.key.length));
            // Keep each local save readable as a unit if the connection drops
            // between uploading the data and publishing its PARAM.SFO.
            const saves = new Map<string, PendingSave[]>();
            for (const change of pending) {
                if (!change.deleted && /^psp\/savedata\/[^/]+\/param\.sfo$/.test(change.path)) {
                    saves.set(parent(change.path), []);
                }
            }
            for (const change of pending) {
                if (!isMirrorPath(change.key) || change.key.toLowerCase() !== change.path) throw invalid();
                const record: StorageRecord | undefined = change.deleted ? undefined : await db.getAsync(change.key, change);
                if (!change.deleted && !record) {
                    if ((await db.pendingAsync(this.owner)).some(c => c.path === change.path && c.stamp === change.stamp)) throw invalid();
                    break;
                }
                if (record && (!record.exists || record.name.toLowerCase() !== change.path)) throw invalid();
                await this.remote.write(change.key, record, change.queuedAt);
                const save = change.deleted ? undefined : saves.get(change.path) ?? saves.get(parent(change.path));
                if (save) {
                    save.push(change);
                    if (!change.path.endsWith('/param.sfo')) continue;
                }
                await db.acknowledgeAsync(save ?? [change]);
            }
        }
    }
}
