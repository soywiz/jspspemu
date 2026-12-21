// Store the browser's File object directly. Reading a disc later still uses
// the normal File.slice path, even when it is larger than guest memory.
export class GameLibrary {
    private db?: Promise<IDBDatabase>;

    private async request<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
        const db = await (this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
            const open = indexedDB.open('jspspemu.games', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('games');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => resolve(open.result);
        }));
        return new Promise<T>((resolve, reject) => {
            const transaction = db.transaction('games', mode);
            const request = operation(transaction.objectStore('games'));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error ?? new Error('No se pudo acceder a la biblioteca.'));
        });
    }

    async names() {
        return (await this.request('readonly', store => store.getAllKeys())).map(String);
    }
    async install(file: File) {
        if (!file.size || !/\.(iso|cso|chd|pbp|elf|prx|zip)$/i.test(file.name)) {
            throw new Error('Elige un archivo ISO, CSO, CHD, PBP, ELF, PRX o ZIP con contenido.');
        }
        await this.request('readwrite', store => store.add(file, file.name));
    }
    async open(name: string): Promise<File> {
        const file = await this.request('readonly', store => store.get(name));
        if (!(file instanceof File)) throw new Error('El juego ya no está instalado.');
        return file;
    }
    async remove(name: string) {
        await this.request('readwrite', store => store.delete(name));
    }
}
