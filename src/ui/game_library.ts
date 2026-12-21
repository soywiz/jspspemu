import {GameInfo, readGameInfo} from '../format/game_info';
import {FileAsyncStream} from '../global/stream';

// Keep the File separate from the small library entries. Listing a cached title
// never has to open its disc, and boot can continue to read the disc in slices.
export class GameLibrary {
    private db?: Promise<IDBDatabase>;

    private async request<T>(mode: IDBTransactionMode, operation: (games: IDBObjectStore, info: IDBObjectStore) => IDBRequest<T>) {
        const db = await (this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
            const open = indexedDB.open('jspspemu.games', 2);
            open.onupgradeneeded = event => {
                if (!event.oldVersion) open.result.createObjectStore('games');
                open.result.createObjectStore('info');
            };
            open.onerror = () => reject(open.error);
            let blocked = false;
            open.onblocked = () => {
                blocked = true;
                reject(new Error('Cierra las otras pestañas del emulador y recarga para actualizar la biblioteca.'));
            };
            open.onsuccess = () => {
                const db = open.result;
                if (blocked) { db.close(); this.db = undefined; return; }
                db.onversionchange = () => { db.close(); this.db = undefined; };
                resolve(db);
            };
        }));
        return new Promise<T>((resolve, reject) => {
            const tx = db.transaction(['games', 'info'], mode);
            const request = operation(tx.objectStore('games'), tx.objectStore('info'));
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = () => reject(tx.error ?? new Error('No se pudo acceder a la biblioteca.'));
        });
    }

    async names() {
        return (await this.request('readonly', games => games.getAllKeys())).map(String);
    }

    private scan(file: File): Promise<GameInfo> {
        // A missing or malformed optional resource shouldn't stop the user from playing.
        return readGameInfo(new FileAsyncStream(file)).catch(() => ({}));
    }

    async info(name: string): Promise<GameInfo> {
        const cached = await this.request('readonly', (_, info) => info.get(name));
        if (cached) return cached;
        // Backfill older installs once, including entries without any PSP metadata.
        const file = await this.open(name);
        const result = await this.scan(file);
        await this.request('readwrite', (games, info) => {
            const current = games.getKey(name);
            const existing = info.getKey(name);
            existing.onsuccess = () => {
                // A delete or reinstall from another tab may have completed during the scan.
                if (current.result !== undefined && existing.result === undefined) info.put(result, name);
            };
            return current;
        });
        return result;
    }

    async install(file: File) {
        if (!file.size || !/\.(iso|cso|chd|pbp|elf|prx|zip)$/i.test(file.name)) {
            throw new Error('Elige un archivo ISO, CSO, CHD, PBP, ELF, PRX o ZIP con contenido.');
        }
        const metadata = await this.scan(file);
        await this.request('readwrite', (games, info) => {
            const insert = games.add(file, file.name);
            info.put(metadata, file.name);
            return insert;
        });
    }
    async open(name: string): Promise<File> {
        const file = await this.request('readonly', games => games.get(name));
        if (!(file instanceof File)) throw new Error('El juego ya no está instalado.');
        return file;
    }
    async remove(name: string) {
        await this.request('readwrite', (games, info) => {
            info.delete(name);
            return games.delete(name);
        });
    }
}
