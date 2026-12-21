import "./window"
import {Microtask, PromiseFast} from "./utils";

export interface StatInfo {
	size: number;
	date: Date;
	data?: ArrayBuffer;
}

export interface HostDirectoryEntry {
    name: string;
    size: number;
    directory: boolean;
    created: number;
    accessed: number;
    modified: number;
}

export interface HostDirectory {
    stat: HostDirectoryEntry;
    children: HostDirectoryEntry[];
}

export function waitAsync(timems: number, retval?: any) {
	return new PromiseFast((resolve, reject) => {
		setTimeout(() => { resolve(retval) }, timems);
	});
}

export function _downloadFileAsync(method: string, url: string, headers?: any) {
	return new Promise<XMLHttpRequest>((resolve, reject) => {
        const request = new XMLHttpRequest();

        request.open(method, url, true);
		request.overrideMimeType("text/plain; charset=x-user-defined");
		if (headers) {
			for (const headerKey in headers) {
				request.setRequestHeader(headerKey, headers[headerKey]);
			}
		}
		request.responseType = "arraybuffer";
		request.onerror = function (e:any) { reject(e['error']); };
		request.onload = function (e) {
			if (request.status < 400) {
				resolve(request);
			} else {
				reject(new Error("HTTP " + request.status));
			}
		};
		request.send();
	});
}

export function toArrayBuffer(buffer:any) {
    const ab = new ArrayBuffer(buffer.length);
    const view = new Uint8Array(ab);
    for (let i = 0; i < buffer.length; ++i) {
        view[i] = buffer[i];
    }
    return ab;
}

const isNodeJs = (typeof XMLHttpRequest === 'undefined')

const fs: any = isNodeJs ? (globalThis.process as any)?.getBuiltinModule?.('fs') : null;

export const readLocalDirectory: ((path: string) => Promise<HostDirectory>) | undefined = isNodeJs ? async path => {
    const stat = async (name: string, file: string): Promise<HostDirectoryEntry> => {
        const info = await fs.promises.stat(file);
        return {name, size: info.size, directory: info.isDirectory(), created: info.birthtimeMs,
            accessed: info.atimeMs, modified: info.mtimeMs};
    };
    const names: string[] = await fs.promises.readdir(path);
    return {
        stat: await stat(path.split('/').pop()!, path),
        children: await Promise.all(names.sort().map(name => stat(name, `${path}/${name}`))),
    };
} : undefined;

export async function downloadFileAsync(url: string, headers?: any): Promise<ArrayBuffer> {
	if (isNodeJs) {
		return new Promise<ArrayBuffer>((resolve, reject) => {
			fs.readFile(url, (err:any, data:any) => {
			  if (err) {
				  reject(err);
			  } else {
				  resolve(toArrayBuffer(data));
			  }
			});
		});
	} else {
		const request = await _downloadFileAsync('GET', url, headers)
        return request.response;
	}
}

export async function downloadFileChunkAsync(url: string, from: number, count?: number, onFull?: (data: ArrayBuffer) => void): Promise<ArrayBuffer> {
    if (isNodeJs) {
        const file = await fs.promises.open(url, 'r');
        try {
            const length = count ?? Math.max(0, (await file.stat()).size - from);
            const buffer = new Uint8Array(length);
            let offset = 0;
            while (offset < length) {
                const {bytesRead} = await file.read(buffer, offset, length - offset, from + offset);
                if (!bytesRead) break;
                offset += bytesRead;
            }
            return offset === length ? buffer.buffer : buffer.buffer.slice(0, offset);
        } finally {
            await file.close();
        }
    }
    let rangeString: string

    if (count !== undefined) {
        const to = (from + count) - 1;
        rangeString = `bytes=${from}-${to}`
    } else {
        rangeString = `bytes=${from}-`
    }
    const request = await _downloadFileAsync('GET', url, {Range: rangeString});
    const data: ArrayBuffer = request.response;
    if (request.status === 200) {
        // A server may ignore Range. Keep that body for subsequent seeks.
        onFull?.(data);
        return data.slice(from, count === undefined ? undefined : from + count);
    }
    return data;
}

function fileDate(request: XMLHttpRequest): Date {
    return new Date(request.getResponseHeader('last-modified') ?? '');
}

export async function statFileAsync(url: string): Promise<StatInfo> {
    if (isNodeJs) {
        return new PromiseFast((resolve, reject) => {
            fs.stat(url, (err: any, stats: any) => {
                if (err) {
                    reject(new Error(`File not found: '${url}'`))
                } else if (stats.isDirectory()) {
                    reject(new Error(`File is a directory: '${url}'`))
                } else {
                    resolve({size: stats.size, date: stats.mtime})
                }
            });
        })
    } else {
        const head = await _downloadFileAsync('HEAD', url).catch(() => undefined);
        if (head) {
            const size = Number(head.getResponseHeader('content-length'));
            if (Number.isSafeInteger(size) && size > 0) return { size, date: fileDate(head) };
        }

        // A successful HEAD can omit the size. Request one byte to discover the total.
        const range = await _downloadFileAsync('GET', url, { Range: 'bytes=0-0' }).catch(() => undefined);
        if (range?.status === 206) {
            const size = Number(range.getResponseHeader('content-range')?.match(/\/(\d+)$/)?.[1]);
            if (Number.isSafeInteger(size) && size > 0) return { size, date: fileDate(range) };
        }

        // Reuse the body if the server ignored Range and sent the entire file.
        const full = range && range.status !== 206 ? range : await _downloadFileAsync('GET', url);
        const data: ArrayBuffer = full.response ?? new ArrayBuffer(0);
        return { size: data.byteLength, date: fileDate(full), data };
    }
}

/*
export function storePersistentKeyAsync(name:string, value:any) {
}
*/
