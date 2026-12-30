// Bundle with esbuild --platform=browser --global-name=WasmArtifactTest and call WasmArtifactTest.checkRetention().
import {WasmResumeArtifacts} from '../src/emu/wasm_resume_artifacts';

function result<T>(request: IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function complete(transaction: IDBTransaction) {
    return new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
    });
}

export async function checkFlushDuringCompilation() {
    const database = 'wasm-artifact-test-' + crypto.randomUUID();
    const regions = [{start: 0x08804000, entries: [0x08804000], words: Int32Array.of(0)}];
    const binaries = [{bytes: new Uint8Array(8), entries: regions[0].entries}];
    const cache = new WasmResumeArtifacts('compiler', database);
    const db = await result(indexedDB.open(database));
    let batch = 0;
    const remember = () => cache.remember(`compiler/test/${batch++}`, regions, binaries);
    remember();
    const ongoing = setInterval(remember, 20);
    try {
        await new Promise(resolve => setTimeout(resolve, 425));
        if (batch < 4) throw new Error('The fixture did not produce a stream of compilation results');
        const store = db.transaction('batches').objectStore('batches');
        if (!await result(store.get('compiler/test/0'))) {
            throw new Error('Continued compilation postponed the first artifact write');
        }
    } finally {
        clearInterval(ongoing);
        clearTimeout(cache['timer']);
        cache['db']?.close();
        db.close();
        await result(indexedDB.deleteDatabase(database));
    }
}

export async function checkRetention() {
    const database = 'wasm-artifact-test-' + crypto.randomUUID();
    const regions = [{start: 0x08804000, entries: [0x08804000], words: Int32Array.of(0)}];
    const small = [{bytes: new Uint8Array(8), entries: regions[0].entries}];
    const key = (n: number) => `compiler/test/${n}`;
    const open = indexedDB.open(database, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('batches').createIndex('created', 'created');
    const original = await result(open);
    const seed = original.transaction('batches', 'readwrite');
    const seedStore = seed.objectStore('batches');
    for (let n = 0; n < 512; n++) {
        seedStore.put({regions, binaries: small, created: n, bytes: 20}, key(n));
    }
    await complete(seed);
    original.close();

    const cache = new WasmResumeArtifacts('compiler', database);
    const otherCache = new WasmResumeArtifacts('compiler', database);
    const db = await result(indexedDB.open(database));
    try {
        const flush = (instance: WasmResumeArtifacts) => {
            clearTimeout(instance['timer']);
            instance['flush']();
        };
        const store = () => db.transaction('batches').objectStore('batches');
        cache.remember(key(512), regions, small);
        otherCache.remember(key(513), regions, small);
        flush(cache);
        flush(otherCache);
        if (await result(store().count()) !== 514 || !await result(store().get(key(0)))) {
            throw new Error('Evicted an existing artifact while under budget');
        }
        if (!await cache.read(key(0), regions)) throw new Error('Legacy artifact was not readable after upgrade');

        // Queue large, real payloads both by replacement and as new entries.
        const budget = 64 * 1024 * 1024;
        const batchBytes = 128 * 1024;
        const large = [{bytes: new Uint8Array(batchBytes - 12), entries: regions[0].entries}];
        for (let group = 0; group < 9; group++) {
            for (let n = 0; n < 64; n++) {
                cache.remember(key(group * 64 + n), regions, large);
            }
            flush(cache);
            await result(store().count());
        }
        const all = await result(store().getAll());
        if (all.length !== 512 || all.reduce((bytes, entry) => bytes + entry.bytes, 0) !== budget) {
            throw new Error('Cache retention exceeded its byte budget or counted replacements twice');
        }
        if (await result(store().get(key(0))) || !await result(store().get(key(575)))) {
            throw new Error('Cache did not evict the oldest batch');
        }
    } finally {
        cache['db']?.close();
        otherCache['db']?.close();
        db.close();
        await result(indexedDB.deleteDatabase(database));
    }
}
