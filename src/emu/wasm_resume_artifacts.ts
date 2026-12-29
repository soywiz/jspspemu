import type {WasmCompileRegion, WasmModuleBytes} from '../core/cpu/cpu_wasm_blocks';

const storeName = 'batches';
const usageStoreName = 'usage';
const ageIndex = 'ageAndSize';
const maxBatches = 4096;
const maxStoredBytes = 64 * 1024 * 1024;
const maxBatchBytes = 128 * 1024;
const maxPendingBytes = 8 * 1024 * 1024;

interface Artifact {
    regions: WasmCompileRegion[];
    binaries: WasmModuleBytes[];
    bytes: number;
    created: number;
}

interface ArtifactUsage { batches: number; bytes: number }

function matches(artifact: Artifact | undefined, regions: WasmCompileRegion[]): artifact is Artifact {
    if (!artifact || artifact.bytes > maxBatchBytes || artifact.regions.length !== regions.length || !artifact.binaries.length) return false;
    if (!artifact.binaries.every(({bytes, entries}) => bytes instanceof Uint8Array && bytes.byteLength <= maxBatchBytes && Array.isArray(entries))) return false;
    return artifact.regions.every(({start, words, entries}, index) => {
        const request = regions[index];
        return start === request.start && words.length === request.words.length && entries.length === request.entries.length &&
            words.every((word, i) => request.words[i] === word) && entries.every((pc, i) => request.entries[i] === pc);
    });
}

// Keep executable artifacts separate from save files and from the profile's raw guest words.
export class WasmResumeArtifacts {
    private db?: IDBDatabase;
    private readonly keys = new Set<IDBValidKey>();
    private pending = new Map<string, Artifact>();
    private pendingBytes = 0;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(private build: string, database = 'psp_wasm_artifacts') {
        try {
            if (typeof indexedDB === 'undefined') return;
            const request = indexedDB.open(database, 2);
            request.onupgradeneeded = event => {
                const store = event.oldVersion === 0 ? request.result.createObjectStore(storeName) :
                    request.transaction!.objectStore(storeName);
                if (event.oldVersion === 1) store.deleteIndex('created');
                // The index exposes sizes without reading the compiled modules.
                store.createIndex(ageIndex, ['created', 'bytes']);
                request.result.createObjectStore(usageStoreName);
            };
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(storeName)) {
                    db.close();
                    return;
                }
                this.db = db;
                db.onversionchange = () => {
                    this.db = undefined;
                    db.close();
                };
                const prefix = this.build + '/';
                const keys = db.transaction(storeName).objectStore(storeName).getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
                keys.onsuccess = () => {
                    for (const key of keys.result) this.keys.add(key);
                };
            };
        } catch { }
    }

    key(settings: string, regions: WasmCompileRegion[]) {
        let hash = 0x811c9dc5, words = 0;
        for (const region of regions) {
            hash = Math.imul(hash ^ region.start, 16777619);
            hash = Math.imul(hash ^ region.words.length, 16777619);
            for (const word of region.words) hash = Math.imul(hash ^ word, 16777619);
            hash = Math.imul(hash ^ region.entries.length, 16777619);
            for (const pc of region.entries) hash = Math.imul(hash ^ pc, 16777619);
            words += region.words.length;
        }
        return `${this.build}/${settings}/${regions.length}/${words}/${hash >>> 0}`;
    }

    read(key: string, regions: WasmCompileRegion[]) {
        const db = this.db;
        // A known miss can emit immediately, without awaiting storage.
        if (!db || !this.keys.has(key)) return;
        return new Promise<WasmModuleBytes[] | undefined>(resolve => {
            try {
                const request = db.transaction(storeName).objectStore(storeName).get(key);
                request.onsuccess = () => {
                    try {
                        const artifact: Artifact | undefined = request.result;
                        if (matches(artifact, regions)) {
                            resolve(artifact.binaries);
                            return;
                        }
                    } catch { }
                    this.keys.delete(key);
                    resolve(undefined);
                };
                request.onerror = () => resolve(undefined);
            } catch { resolve(undefined); }
        });
    }

    remember(key: string, regions: WasmCompileRegion[], binaries: WasmModuleBytes[]) {
        if (!this.db || !binaries.length) return;
        let bytes = 0;
        for (const {words, entries} of regions) bytes += words.byteLength + entries.length * 4;
        for (const binary of binaries) bytes += binary.bytes.byteLength + binary.entries.length * 4;
        const previous = this.pending.get(key)?.bytes ?? 0;
        if (bytes > maxBatchBytes || this.pendingBytes - previous + bytes > maxPendingBytes) return;
        this.pending.set(key, {regions, binaries, bytes, created: Date.now()});
        this.pendingBytes += bytes - previous;
        // Write after the burst of warmup compilations has finished.
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), 750);
    }

    private flush() {
        const db = this.db;
        const pending = this.pending;
        this.timer = undefined;
        this.pending = new Map();
        this.pendingBytes = 0;
        if (!db || !pending.size) return;
        try {
            // Serialize usage and artifact changes across compiler workers.
            const tx = db.transaction([storeName, usageStoreName], 'readwrite');
            const store = tx.objectStore(storeName), removed: IDBValidKey[] = [];
            const usageStore = tx.objectStore(usageStoreName);
            const saved = usageStore.get('total');
            saved.onsuccess = () => {
                const recorded: ArtifactUsage | undefined = saved.result;
                if (recorded) {
                    this.writeBatches(store, usageStore, pending, recorded, removed);
                    return;
                }
                const usage: ArtifactUsage = {batches: 0, bytes: 0};
                const existing = store.index(ageIndex).openKeyCursor();
                existing.onsuccess = () => {
                    const cursor = existing.result;
                    if (!cursor) {
                        this.writeBatches(store, usageStore, pending, usage, removed);
                        return;
                    }
                    usage.batches++;
                    usage.bytes += (cursor.key as [number, number])[1];
                    cursor.continue();
                };
            };
            tx.oncomplete = () => {
                for (const key of pending.keys()) this.keys.add(key);
                for (const key of removed) this.keys.delete(key);
            };
        } catch { }
    }

    private writeBatches(store: IDBObjectStore, usageStore: IDBObjectStore, pending: Map<string, Artifact>,
                         usage: ArtifactUsage, removed: IDBValidKey[]) {
        let remaining = pending.size;
        for (const [key, artifact] of pending) {
            const previous = store.get(key);
            previous.onsuccess = () => {
                const replaced: Artifact | undefined = previous.result;
                if (!replaced) usage.batches++;
                usage.bytes += artifact.bytes - (replaced?.bytes ?? 0);
                store.put(artifact, key);
                if (--remaining === 0) this.trim(store, usageStore, usage, removed);
            };
        }
    }

    private trim(store: IDBObjectStore, usageStore: IDBObjectStore, usage: ArtifactUsage, removed: IDBValidKey[]) {
        const overBudget = () => usage.bytes > maxStoredBytes || usage.batches > maxBatches;
        if (!overBudget()) {
            usageStore.put(usage, 'total');
            return;
        }
        const oldest = store.index(ageIndex).openKeyCursor();
        oldest.onsuccess = () => {
            const cursor = oldest.result;
            if (!cursor || !overBudget()) {
                usageStore.put(usage, 'total');
                return;
            }
            usage.bytes -= (cursor.key as [number, number])[1];
            usage.batches--;
            removed.push(cursor.primaryKey);
            store.delete(cursor.primaryKey);
            cursor.continue();
        };
    }
}
