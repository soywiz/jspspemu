import {logger, StringDictionary} from "../../global/utils";

const console = logger.named('indexeddb');

//declare const indexedDB: any;
// One marker per case-insensitive save path. The file bytes stay in items.
export interface PendingSave {
    path: string;
    key: string;
    owner: string;
    stamp: string;
    deleted: boolean;
    queuedAt: number;
}

export abstract class MyStorage {
	abstract putAsync(key: string, value: any): Promise<void>;
	abstract deleteAsync(key: string): Promise<void>;
	abstract hasAsync(key: string): Promise<boolean>;
	abstract getAsync(key: string, stamp?: string): Promise<any>;
    abstract keysAsync(): Promise<string[]>;
    abstract shortNamesAsync(candidates: readonly string[]): Promise<{indexed: Set<string>, matches: Map<string, string>}>;
    abstract replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[], pending?: PendingSave[]): Promise<void>;
    abstract pendingAsync(owner: string): Promise<PendingSave[]>;
    abstract acknowledgeAsync(changes: PendingSave[]): Promise<void>;
}

class MyStorageIndexedDb extends MyStorage {
	constructor(private db: IDBDatabase) {
		super();
	}

	static async openAsync(name: string) {
		console.info(`MyStorageIndexedDb.openAsync("${name}")`)
		return new Promise<MyStorage>((resolve, reject) => {
            const request = indexedDB.open(name, 3);
            let stopTimer = () => {};
            let cancelled = false;
            request.onblocked = () => {
                // Allow a closing tab to finish its last transaction.
                const timer = setTimeout(() => {
                    cancelled = true;
                    reject(new Error('Close older emulator tabs and reload to update the Memory Stick index.'));
                }, 3000);
                stopTimer = () => clearTimeout(timer);
            };
            request.onupgradeneeded = event => {
                stopTimer();
                const tx = request.transaction!;
                if (cancelled) return tx.abort();
                // Version 1 already contains the user's files. Index their
                // existing aliases in place, keeping unaliased records intact.
                const store = event.oldVersion === 0 ? request.result.createObjectStore('items', {keyPath: 'key'})
                    : tx.objectStore('items');
                if (event.oldVersion < 2) store.createIndex('shortName', 'value.shortName');
                request.result.createObjectStore('pendingSaves', {keyPath: 'path'});
            };
            request.onerror = () => {
                stopTimer();
                reject(request.error);
            };
            request.onsuccess = () => {
                stopTimer();
                const db = request.result;
                if (cancelled) return db.close();
                db.onversionchange = () => db.close();
                resolve(new MyStorageIndexedDb(db));
            };
		});
	}

	getItemsStore() {
		return this.db.transaction(['items'], "readwrite").objectStore('items');
	}

    keysAsync(): Promise<string[]> {
        const request = this.db.transaction('items', 'readonly').objectStore('items').getAllKeys();
        return new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result as string[]);
            request.onerror = () => reject(request.error);
        });
    }

    async shortNamesAsync(candidates: readonly string[]) {
        // Queue all key-only lookups together. A cursor would have to yield
        // to the emulator's event loop once per file on the Memory Stick.
        const index = this.db.transaction('items', 'readonly').objectStore('items').index('shortName');
        const keys = (name?: string) => new Promise<string[]>((resolve, reject) => {
            const request = index.getAllKeys(name);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result as string[]);
        });
        const [all, ...groups] = await Promise.all([keys(), ...candidates.map(name => keys(name))]);
        const matches = new Map<string, string>();
        groups.forEach((group, i) => {
            for (const key of group) matches.set(key, candidates[i]);
        });
        return {indexed: new Set(all), matches};
    }

    replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[], pending: PendingSave[] = []): Promise<void> {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['items', 'pendingSaves'], 'readwrite');
            const store = transaction.objectStore('items');
            const queue = transaction.objectStore('pendingSaves');
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(transaction.error);
            // A subsequent local-only write must never go to an earlier account.
            const stamps = new Map(pending.map(change => [change.key, change.stamp]));
            for (const key of removed) {
                store.delete(key);
                queue.delete(key.toLowerCase());
            }
            for (const [key, value] of entries) {
                store.put({key, value, stamp: stamps.get(key)});
                if (!stamps.has(key)) queue.delete(key.toLowerCase());
            }
            for (const change of pending) queue.put(change);
        });
    }

    pendingAsync(owner: string): Promise<PendingSave[]> {
        return new Promise((resolve, reject) => {
            const request = this.db.transaction('pendingSaves').objectStore('pendingSaves').getAll();
            request.onsuccess = () => resolve(request.result.filter(change => change.owner === owner));
            request.onerror = () => reject(request.error);
        });
    }

    acknowledgeAsync(changes: PendingSave[]): Promise<void> {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('pendingSaves', 'readwrite');
            const queue = tx.objectStore('pendingSaves');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            for (const change of changes) {
                const request = queue.get(change.path);
                request.onsuccess = () => {
                    if (request.result?.stamp === change.stamp) queue.delete(change.path);
                };
            }
        });
    }

    async putAsync(key: string, value: any): Promise<void> {
		console.log('putAsync', key, value);
        const store = this.getItemsStore();
        return new Promise<void>((resolve, reject) => {
            const request = store.put({key: key, value: value});
            request.onsuccess = function (e) {
				resolve();
			};
			request.onerror = function (e:any) {
				reject(e['value']);
			};
		});
	}

    async deleteAsync(key: string): Promise<void> {
		console.log('deleteAsync', key);
        const store = this.getItemsStore();
        return new Promise<void>((resolve, reject) => {
            const request = store.delete(key);

            request.onsuccess = function (e) {
				resolve();
			};

			request.onerror = function (e:any) {
				reject(e['value']);
			};
		});
	}

    async hasAsync(key: string): Promise<boolean> {
		console.log('hasAsync', key);
		try {
            await this.getAsync(key)
            return true
        } catch (e) {
		    return false
        }
	}

    async getAsync(key: string, stamp?: string): Promise<any> {
        const store = this.db.transaction('items').objectStore('items');
        return new Promise((resolve, reject) => {
			//console.log('rr');
			//const keyRange = IDBKeyRange.only(key);
			//const keyRange = IDBKeyRange.lowerBound(0);

            const request = store.get(key);

            request.onsuccess = (e:any) => {
                const result = e.target['result'];
                if (!result || (stamp !== undefined && result.stamp !== stamp)) {
					console.log('getAsync', key, undefined);
					resolve(undefined);
				} else {
					console.log('getAsync', key, result.value);
					resolve(result.value);
				}
			};

			request.onerror = (e:any) => {
				console.log('getAsync', key, e);
				reject(e['value']);
			};
		});
	}
}

class MyStorageFake extends MyStorage {
    private pending = new Map<string, PendingSave>();
	private items: StringDictionary<{shortName?: string}> = Object.create(null);

	constructor(private name: string) {
		super();
		//console.log(`new MyStorageFake(${name})`);
	}

	putAsync(key: string, value: any): Promise<void> {
		console.log('putAsync', key, value);
		this.items[key] = value;
		return Promise.resolve();
	}

	deleteAsync(key: string): Promise<void> {
		console.log('deleteAsync', key);
		delete this.items[key];
		return Promise.resolve();
	}

	hasAsync(key: string): Promise<boolean> {
        const value = this.items[key] !== undefined;
        console.log('hasAsync', key, value);
		return Promise.resolve(value);
	}

	getAsync(key: string, stamp?: string): Promise<any> {
        if (stamp !== undefined && this.pending.get(key.toLowerCase())?.stamp !== stamp) return Promise.resolve(undefined);
        const result = this.items[key];
        console.log('getAsync', key, result);
		return Promise.resolve(result);
	}

    keysAsync() { return Promise.resolve(Object.keys(this.items)); }

    async shortNamesAsync(candidates: readonly string[]) {
        const indexed = new Set<string>();
        const matches = new Map<string, string>();
        for (const [key, record] of Object.entries(this.items)) {
            if (!record?.shortName) continue;
            indexed.add(key);
            if (candidates.includes(record.shortName)) matches.set(key, record.shortName);
        }
        return {indexed, matches};
    }

    async replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[], pending: PendingSave[] = []) {
        for (const key of removed) delete this.items[key];
        for (const [key, value] of entries) this.items[key] = value;
        for (const key of removed) this.pending.delete(key.toLowerCase());
        for (const [key] of entries) this.pending.delete(key.toLowerCase());
        for (const change of pending) this.pending.set(change.path, change);
    }

    async pendingAsync(owner: string) {
        return Array.from(this.pending.values()).filter(change => change.owner === owner);
    }

    async acknowledgeAsync(changes: PendingSave[]) {
        for (const change of changes) {
            if (this.pending.get(change.path)?.stamp === change.stamp) this.pending.delete(change.path);
        }
    }
}

export async function indexedDbOpenAsync(name: string, version: number, stores: string[]): Promise<MyStorage> {
	if (typeof indexedDB == "undefined") {
		return new MyStorageFake(name);
	} else {
		return await MyStorageIndexedDb.openAsync(name + '_v2');
	}
}
