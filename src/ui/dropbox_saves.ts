import {isMirrorFolder, isMirrorPath, type SaveInfo, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import type {MyStorage, PendingSave} from '../hle/vfs/indexeddb';

type Method = 'list_folder' | 'list_folder/continue' | 'get_metadata' | 'create_folder_v2' | 'delete_v2' | 'upload' | 'download';
export type Transfer = (method: Method, args: Record<string, unknown>, bytes?: Uint8Array) => Promise<Response>;

export class SaveConflict extends Error {
    constructor() { super('Dropbox (HTTP 409).'); }
}

type Metadata = {
    '.tag'?: 'file' | 'folder' | 'deleted';
    path_display: string;
    client_modified?: string;
    server_modified?: string;
    rev?: string;
    size?: number;
};

function parent(name: string) { return name.substring(0, name.lastIndexOf('/')); }
function invalid() { return new Error('Invalid Dropbox file metadata'); }

const savedata = 'PSP/SAVEDATA';
const savedataKey = savedata.toLowerCase();
const listingLifetime = 5000;

function isSavedata(name: string) {
    const key = name.toLowerCase();
    return key === savedataKey || key.startsWith(savedataKey + '/');
}

function indexSavedata(entries: SaveInfo[] | undefined) {
    if (!entries) return;
    const folders = new Map<string, SaveInfo[]>([[savedataKey, []]]);
    for (const entry of entries) {
        const key = entry.name.toLowerCase();
        if (entry.directory && !folders.has(key)) folders.set(key, []);
        const directory = parent(key);
        const children = folders.get(directory);
        if (children) children.push(entry);
        else folders.set(directory, [entry]);
    }
    return {entries, folders};
}

function info(entry: Metadata): SaveInfo {
    const name = entry.path_display.slice(1);
    const directory = entry['.tag'] === 'folder';
    const size = directory ? 0 : entry.size;
    const date = directory ? new Date(0) : new Date(entry.client_modified ?? entry.server_modified ?? '');
    if (!entry.path_display.startsWith('/') || !isMirrorPath(name) || size === undefined ||
        !Number.isSafeInteger(size) || size < 0 || !Number.isFinite(date.getTime())) throw invalid();
    return {name, directory, exists: true, date, size};
}

// The app folder is the Memory Stick root. Files keep their PSP paths.
export class DropboxSaves implements SaveMirror {
    private savedataRevision = 0;

    constructor(private transfer: Transfer) {}

    private async request(method: Method, args: Record<string, unknown>, bytes?: Uint8Array) {
        const response = await this.transfer(method, args, bytes);
        if (response.status === 409) {
            const {error} = await response.json();
            const cause = error?.[error['.tag']];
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
                const name = entry.path_display.slice(1);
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

    mountedListing(): SaveMirror['list'] {
        let snapshot: {revision: number; expires: number; tree: ReturnType<typeof indexSavedata>} | undefined;
        let refreshing: Promise<void> | undefined;
        return async (directory, recursive = false) => {
            if (!isMirrorFolder(directory) || !isSavedata(directory)) return this.list(directory, recursive);
            // Some games enumerate every save directory serially across the worker port.
            while (!snapshot || snapshot.revision !== this.savedataRevision || snapshot.expires <= performance.now()) {
                const revision = this.savedataRevision;
                refreshing ??= this.list(savedata, true).then(entries => {
                    snapshot = {revision, expires: performance.now() + listingLifetime, tree: indexSavedata(entries)};
                }).finally(() => { refreshing = undefined; });
                await refreshing;
            }
            const tree = snapshot.tree;
            const key = directory.toLowerCase();
            const children = tree?.folders.get(key);
            if (!recursive || !children || !tree) return children;
            if (key === savedataKey) return tree.entries;
            return tree.entries.filter(entry => entry.name.toLowerCase().startsWith(key + '/'));
        };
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
        try {
            await this.writeRemote(name, record, queuedAt);
        } finally {
            // Invalidate before the uploader removes its local pending marker.
            if (isSavedata(name)) this.savedataRevision++;
        }
    }

    private async writeRemote(name: string, record: StorageRecord | undefined, queuedAt: number) {
        if (record?.directory) return this.mkdir(name);
        const remote = await this.metadata(name);
        if (remote && info(remote).date.getTime() > queuedAt) throw new SaveConflict();
        const path = '/' + name;
        if (!record) {
            if (!remote) return;
            // Dropbox deletes folders recursively. Refuse to remove files that
            // were added by hand after the game enumerated the directory.
            if (remote['.tag'] === 'folder') {
                const listing = await this.request('list_folder', {path, recursive: false});
                if (!listing) return;
                const page = await listing.json();
                if (page.entries.length || page.has_more) throw new SaveConflict();
            }
            await this.request('delete_v2', {path, parent_rev: remote.rev});
            return;
        }
        if (remote && !remote.rev) throw new SaveConflict();
        if (!remote) await this.mkdir(parent(name));
        const mode = remote ? {'.tag': 'update', update: remote.rev} : 'add';
        const client_modified = record.date.toISOString().replace(/\.\d{3}Z$/, 'Z');
        await this.request('upload', {path, mode, client_modified, mute: true, strict_conflict: true}, record.content);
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
