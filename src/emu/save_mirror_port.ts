import type {SaveInfo, SaveMirror, StorageRecord} from '../hle/vfs/vfs_storage';

type Operation = {kind: 'list', directory: string, recursive?: boolean} | {kind: 'uploadOwner' | 'queued'} | {kind: 'read', name: string} |
    {kind: 'replace', added: StorageRecord[], removed: string[]};

// The page keeps the OAuth credentials. The worker cannot submit a Dropbox URL.
export function serveSaveMirror(port: MessagePort, mirror: SaveMirror) {
    port.onmessage = async ({data}: MessageEvent<Operation & {id: number}>) => {
        const {id} = data;
        try {
            switch (data.kind) {
                case 'uploadOwner': port.postMessage({id, value: await mirror.uploadOwner?.()}); break;
                case 'queued': mirror.queued?.(); break;
                case 'list': port.postMessage({id, value: await mirror.list(data.directory, data.recursive)}); break;
                case 'read': {
                    const value = await mirror.read(data.name);
                    port.postMessage({id, value}, value ? [value.content.buffer as ArrayBuffer] : []);
                    break;
                }
                case 'replace':
                    await mirror.replace(data.added, data.removed);
                    port.postMessage({id});
                    break;
            }
        } catch (error) {
            port.postMessage({id, error: String(error)});
        }
    };
}

export function workerSaveMirror(port: MessagePort): SaveMirror {
    let next = 0;
    const pending = new Map<number, (value: unknown, error?: string) => void>();
    port.onmessage = ({data: {id, value, error}}) => {
        pending.get(id)?.(value, error);
        pending.delete(id);
    };
    function request<T>(operation: Operation): Promise<T> {
        return new Promise((resolve, reject) => {
            const id = ++next;
            pending.set(id, (value, error) => error ? reject(new Error(error)) : resolve(value as T));
            port.postMessage({id, ...operation});
        });
    }
    return {
        uploadOwner: () => request<string | undefined>({kind: 'uploadOwner'}),
        queued: () => port.postMessage({kind: 'queued'}),
        list: (directory, recursive) => request<SaveInfo[] | undefined>({kind: 'list', directory, recursive}),
        read: name => request<StorageRecord | undefined>({kind: 'read', name}),
        replace: (added, removed) => request<void>({kind: 'replace', added, removed}),
    };
}
