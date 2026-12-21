import {logger, StringDictionary} from "../../global/utils";

const console = logger.named('indexeddb');

//declare const indexedDB: any;
declare const IDBKeyRange: IDBKeyRange;

export abstract class MyStorage {
	abstract putAsync(key: string, value: any): Promise<void>;
	abstract deleteAsync(key: string): Promise<void>;
	abstract hasAsync(key: string): Promise<boolean>;
	abstract getAsync(key: string): Promise<any>;
    abstract keysAsync(): Promise<string[]>;
    abstract shortNamesAsync(candidates: readonly string[]): Promise<{indexed: Set<string>, matches: Map<string, string>}>;
    abstract replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[]): Promise<void>;
}

class MyStorageIndexedDb extends MyStorage {
	constructor(private db: IDBDatabase) {
		super();
	}

	static async openAsync(name: string) {
		console.info(`MyStorageIndexedDb.openAsync("${name}")`)
		return new Promise<MyStorage>((resolve, reject) => {
            const request = indexedDB.open(name, 2);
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
                store.createIndex('shortName', 'value.shortName');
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

    replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[]): Promise<void> {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction('items', 'readwrite');
            const store = transaction.objectStore('items');
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(transaction.error);
            for (const key of removed) store.delete(key);
            for (const [key, value] of entries) store.put({key, value});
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

    async getAsync(key: string): Promise<any> {
        const store = this.getItemsStore();
        return new Promise((resolve, reject) => {
			//console.log('rr');
			//const keyRange = IDBKeyRange.only(key);
			//const keyRange = IDBKeyRange.lowerBound(0);

            const request = store.get(key);

            request.onsuccess = (e:any) => {
                const result = e.target['result'];
                if (!result) {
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

	getAsync(key: string): Promise<any> {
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

    async replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[]) {
        for (const key of removed) delete this.items[key];
        for (const [key, value] of entries) this.items[key] = value;
    }
}

export async function indexedDbOpenAsync(name: string, version: number, stores: string[]): Promise<MyStorage> {
	if (typeof indexedDB == "undefined") {
		return new MyStorageFake(name);
	} else {
		return await MyStorageIndexedDb.openAsync(name + '_v2');
	}
}
