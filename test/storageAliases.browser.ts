// Bundle with esbuild --platform=browser --global-name=AliasTest and call AliasTest.checkUpgrade().
import '../src/emu/global';
import {StorageVfs} from '../src/hle/vfs/vfs_storage';

function openLegacy(database: string) {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(database, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('items', {keyPath: 'key'});
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

export async function checkUpgrade() {
    const key = 'alias-test-' + crypto.randomUUID();
    const database = key + '_v2';
    const path = (i: number) => 'states/ULES00703-slot-' + i + '.state';
    const check = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
    const legacy = await openLegacy(database);
    const tx = legacy.transaction('items', 'readwrite');
    for (let i = 1; i <= 10; i++) {
        const name = path(i);
        const shortName = i === 10 ? 'ULES0~10.STA' : 'ULES00~' + i + '.STA';
        tx.objectStore('items').put({key: name, value: {name, content: Uint8Array.of(i), shortName, date: new Date(), exists: true}});
    }
    await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
    });
    // A permanently blocked upgrade should fail with a useful message.
    try {
        await new StorageVfs(key).initializeOnceAsync();
        throw new Error('Opened database while blocked');
    } catch (error) {
        check(String(error).includes('Close older emulator tabs'), String(error));
    } finally {
        legacy.close();
    }
    // The failed open must not upgrade the database in the background.
    const retry = await openLegacy(database);
    retry.onversionchange = () => setTimeout(() => retry.close(), 80);
    const storage = await new StorageVfs(key, ['states']).initializeOnceAsync();
    const db = await storage['database']();
    try {
        const get = db.getAsync.bind(db);
        const reads: string[] = [];
        db.getAsync = name => { reads.push(name); return get(name); };
        const save = (i: number) => storage.replaceFilesAsync([{path: path(i), data: Uint8Array.of(i).buffer}]);
        await save(11);
        check(reads.length === 0, 'Read state contents during allocation: ' + reads.length);
        check((await storage.getStatAsync(path(11))).shortName === 'ULES0~11.STA', 'Lost legacy aliases');
        check(new Uint8Array(await storage.readAllAsync(path(10)))[0] === 10, 'Lost legacy data');
        await storage.deleteAsync(path(2));
        await save(12);
        check((await storage.getStatAsync(path(12))).shortName === 'ULES00~2.STA', 'Deletion left a stale alias');
        check((await storage.getStatAsync(path(3))).shortName === 'ULES00~3.STA', 'Renumbered an existing slot');
    } finally {
        indexedDB.deleteDatabase(database);
    }
}
