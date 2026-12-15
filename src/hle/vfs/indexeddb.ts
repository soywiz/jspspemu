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
    abstract replaceAsync(entries: ReadonlyArray<readonly [string, any]>, removed: readonly string[]): Promise<void>;
}

class MyStorageIndexedDb extends MyStorage {
	constructor(private db: IDBDatabase) {
		super();
	}

	static async openAsync(name: string) {
		console.info(`MyStorageIndexedDb.openAsync("${name}")`)
		return new Promise<MyStorage>((resolve, reject) => {
            const request = indexedDB.open(name, 1);
            request.onupgradeneeded = function (e) {
                const db = request.result;

                // A versionchange transaction is started automatically.
				//request.transaction.onerror = html5rocks.indexedDB.onerror;
				console.log('upgrade!');

				if (db.objectStoreNames.contains('items')) db.deleteObjectStore('items');
				db.createObjectStore('items', { keyPath: "key" });
			};
			request.onerror = (event) => {
				reject(new Error("Can't open indexedDB"));
			};
			request.onsuccess = (event) => {
				resolve(new MyStorageIndexedDb(request.result));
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
	private items: StringDictionary<string> = Object.create(null);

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
