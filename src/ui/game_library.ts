import {GameInfo, readGameInfo} from '../format/game_info';
import {FileAsyncStream} from '../global/stream';

type Progress = (written: number, total: number) => void;

async function gameDirectory() {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle('jspspemu.games', {create: true});
}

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

    async install(name: string, source: File | Response, signal: AbortSignal, progress: Progress) {
        if (!/\.(iso|cso|chd|pbp|elf|prx|zip)$/i.test(name)) {
            throw new Error('Elige un archivo ISO, CSO, CHD, PBP, ELF, PRX o ZIP.');
        }
        if (await this.request('readonly', games => games.getKey(name)) !== undefined) {
            throw new DOMException('Ya hay un juego instalado con ese nombre.', 'ConstraintError');
        }
        const total = source instanceof File ? source.size :
            source.headers.has('content-encoding') ? 0 : Number(source.headers.get('content-length')) || 0;
        signal.throwIfAborted();
        progress(0, total);
        const dir = typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function'
            ? await gameDirectory().catch(() => undefined) : undefined;
        const id = dir ? crypto.randomUUID() : '';
        let written = 0;
        let file: File;
        try {
            // Stream to private browser storage with backpressure. Only publish
            // the new entry once the entire file has been written and indexed.
            const handle = dir && await dir.getFileHandle(id, {create: true});
            if (source instanceof File && handle) {
                const sink = await handle.createWritable();
                try {
                    const chunk = 4 * 1024 * 1024;
                    while (written < total) {
                        signal.throwIfAborted();
                        const part = source.slice(written, written + chunk);
                        await sink.write(part);
                        written += part.size;
                        progress(written, total);
                    }
                    await sink.close();
                } catch (error) {
                    await sink.abort().catch(() => {});
                    throw error;
                }
                file = await handle.getFile();
            } else if (source instanceof Response) {
                if (!source.body) throw new Error('La descarga está vacía.');
                const stream = source.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
                    transform(chunk, controller) {
                        written += chunk.byteLength;
                        progress(written, total);
                        controller.enqueue(chunk);
                    },
                }), {signal});
                if (handle) {
                    await stream.pipeTo(await handle.createWritable(), {signal});
                    file = await handle.getFile();
                } else {
                    file = new File([await new Response(stream).blob()], name);
                }
            } else {
                // Older browsers can store File objects but cannot report IDB write progress.
                progress(0, 0);
                file = source;
            }
            if (!file.size) throw new Error('El archivo está vacío.');
            signal.throwIfAborted();
            const metadata = await this.scan(file);
            signal.throwIfAborted();
            await this.request('readwrite', (games, info) => {
                const insert = games.add(handle ? id : file, name);
                info.put(metadata, name);
                return insert;
            });
        } catch (error) {
            await dir?.removeEntry(id).catch(() => {});
            throw error;
        }
        progress(file.size, file.size);
    }

    async open(name: string): Promise<File> {
        const value = await this.request('readonly', games => games.get(name));
        if (value instanceof File) return value;
        if (typeof value !== 'string') throw new Error('El juego ya no está instalado.');
        const handle = await (await gameDirectory()).getFileHandle(value);
        return new File([await handle.getFile()], name);
    }

    async remove(name: string) {
        const id = await this.request('readwrite', (games, info) => {
            const previous = games.get(name);
            info.delete(name);
            games.delete(name);
            return previous;
        });
        if (typeof id === 'string') await (await gameDirectory()).removeEntry(id);
    }
}
