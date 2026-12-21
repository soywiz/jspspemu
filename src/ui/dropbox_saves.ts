import {isSavePath, type SaveInfo, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import type {MyStorage} from '../hle/vfs/indexeddb';
import {t} from './locale';

// Keep the v1 backup format. Listing slots only needs the index. File contents
// are immutable, so the index can commit a PSP save and its PARAM.SFO together.
export const indexPath = '/jspspemu-memory-stick.json';
const chunkSize = 16 * 1024 * 1024;
type Entry = Omit<SaveInfo, 'created' | 'date'> & {key: string, created?: string, date: string, blocks: string[]};
type Index = {files: Map<string, Entry>, rev: string | null};
export type Transfer = (path: string, body?: Uint8Array<ArrayBuffer>, revision?: string | null) => Promise<Response>;

const invalid = () => new Error(t('La copia de la Memory Stick está dañada o no es compatible.'));
export class SaveConflict extends Error {
    constructor() { super('Dropbox (HTTP 409).'); }
}

async function blockName(bytes: Uint8Array<ArrayBuffer>) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return '/jspspemu-' + Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') + '.bin';
}

function info(file: Entry): SaveInfo {
    const {name, size, created, date, directory, shortName, readOnly} = file;
    return {name, size, date: new Date(date), created: created ? new Date(created) : undefined,
        directory: !!directory, readOnly: !!readOnly, shortName, exists: true};
}

export class DropboxSaves implements SaveMirror {
    private current?: Promise<Index>;
    private pending = Promise.resolve();

    constructor(private transfer: Transfer) {}

    private async load(): Promise<Index> {
        const response = await this.transfer(indexPath);
        const files = new Map<string, Entry>();
        // An empty app folder is distinct from a network or permission failure.
        if (response.status === 409) {
            const {error} = await response.json();
            if (error?.['.tag'] === 'path' && error.path?.['.tag'] === 'not_found') return {files, rev: null};
            throw invalid();
        }
        const rev = JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}').rev;
        const index = await response.json();
        if (!rev || typeof rev !== 'string' || index?.version !== 1 || !Array.isArray(index.files)) throw invalid();
        for (const file of index.files as Entry[]) {
            const {key, name, size, date, created, shortName, blocks} = file;
            // Older backups could also contain unrelated Memory Stick folders.
            if (!isSavePath(key) || !isSavePath(name)) continue;
            const id = name.toLowerCase();
            if (key.toLowerCase() !== id || files.has(id) || !Number.isFinite(Date.parse(date)) ||
                (created !== undefined && !Number.isFinite(Date.parse(created))) ||
                (shortName !== undefined && (typeof shortName !== 'string' || !shortName || /[\\:/\0]/.test(shortName) ||
                    shortName === '.' || shortName === '..')) ||
                !Number.isSafeInteger(size) || size < 0 || !Array.isArray(blocks) || blocks.length !== Math.ceil(size / chunkSize) ||
                blocks.some(path => typeof path !== 'string' || !/^\/jspspemu-[a-f0-9]{64}\.bin$/.test(path))) throw invalid();
            files.set(id, file);
        }
        return {files, rev};
    }

    private index() {
        return this.current ??= this.load().catch(error => {
            this.current = undefined;
            throw error;
        });
    }

    async list() {
        // The last committed index remains readable during an upload.
        return Array.from((await this.index()).files.values(), info);
    }

    async read(name: string) {
        const file = (await this.index()).files.get(name.toLowerCase());
        if (!file) return;
        const {size, ...metadata} = info(file);
        const content = new Uint8Array(size);
        for (let i = 0; i < file.blocks.length; ++i) {
            const path = file.blocks[i];
            const bytes = new Uint8Array(await (await this.transfer(path)).arrayBuffer());
            if (bytes.length !== Math.min(size - i * chunkSize, chunkSize) || await blockName(bytes) !== path) throw invalid();
            content.set(bytes, i * chunkSize);
        }
        return {...metadata, content};
    }

    replace(added: Iterable<StorageRecord> | AsyncIterable<StorageRecord>, removed: string[]) {
        const result = this.pending.then(() => this.commit(added, removed));
        this.pending = result.catch(() => {});
        return result;
    }

    private async commit(added: Iterable<StorageRecord> | AsyncIterable<StorageRecord>, removed: string[]) {
        const base = await this.index();
        const files = new Map(base.files);
        const known = new Set<string>();
        for (const file of files.values()) for (const path of file.blocks) known.add(path);
        let changed = false;
        for (const key of removed) if (isSavePath(key) && files.delete(key.toLowerCase())) changed = true;
        for await (const record of added) {
            const {name, directory, date, created, shortName, readOnly, content} = record;
            if (!record.exists || !isSavePath(name)) continue;
            const blocks: string[] = [];
            for (let i = 0; i < content.length; i += chunkSize) {
                const block = content.slice(i, i + chunkSize);
                const path = await blockName(block);
                if (!known.has(path)) await this.transfer(path, block);
                known.add(path);
                blocks.push(path);
            }
            files.set(name.toLowerCase(), {name, key: name, directory, exists: true, readOnly, shortName,
                date: date.toISOString(), created: created?.toISOString(), blocks, size: content.length});
            changed = true;
        }
        if (!changed) return;
        const body = new TextEncoder().encode(JSON.stringify({version: 1, files: Array.from(files.values())}));
        const response = await this.transfer(indexPath, body, base.rev);
        const {rev} = await response.json();
        if (!rev || typeof rev !== 'string') throw invalid();
        this.current = Promise.resolve({files, rev});
    }
}

// Scope the queue to one Dropbox account. The VFS has already committed the
// bytes and markers together before notifying the page, even in a CPU worker.
export class SaveUploads {
    private active?: Promise<void>;
    private local = new Set<string>();

    constructor(readonly owner: string, private db: Promise<MyStorage>, readonly remote: DropboxSaves) {}

    get running() { return this.active; }

    async list() {
        const files = await this.remote.list();
        const pending = await (await this.db).pendingAsync(this.owner);
        const hidden = new Set(pending.map(change => change.path));
        return files.filter(file => {
            const path = file.name.toLowerCase();
            return !hidden.has(path) && !this.local.has(path);
        });
    }

    flush() {
        return this.active ??= this.drain().finally(() => { this.active = undefined; });
    }

    private async drain() {
        const db = await this.db;
        for (;;) {
            const pending = await db.pendingAsync(this.owner);
            if (!pending.length) return;
            const remote = new Map((await this.remote.list()).map(file => [file.name.toLowerCase(), file]));
            for (const change of pending) {
                if (!isSavePath(change.key)) throw invalid();
                const file = remote.get(change.path);
                // A restart may have picked up a newer revision from another device.
                if (file && file.date.getTime() > change.queuedAt) throw new SaveConflict();
            }
            // A long offline session can contain many large states. Stream one
            // file at a time and abandon the index commit if a writer overtakes us.
            const superseded = new Error('Save changed during upload');
            async function* records() {
                for (const change of pending) {
                    if (change.deleted) continue;
                    const record: StorageRecord | undefined = await db.getAsync(change.key, change.stamp);
                    if (!record) throw superseded;
                    if (!isSavePath(record.name) || record.name.toLowerCase() !== change.path) throw invalid();
                    yield record;
                }
            }
            try {
                await this.remote.replace(records(), pending.filter(c => c.deleted).map(c => c.key));
            } catch (error) {
                if (error !== superseded) throw error;
                const next = await db.pendingAsync(this.owner);
                if (pending.every(c => next.some(n => n.path === c.path && n.stamp === c.stamp))) throw invalid();
                continue;
            }
            for (const change of pending) this.local.add(change.path);
            await db.acknowledgeAsync(pending);
        }
    }
}
