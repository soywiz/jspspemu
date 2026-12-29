import {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';

const lineEnd = [13, 10];
const headerEnd = [13, 10, 13, 10];
export const maxHttpResponseHeaderSize = 64 * 1024;
export const httpFieldName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export interface HttpInput {
    pending: Uint8Array;
    eof: boolean;
}

export interface HttpResponse {
    status: number;
    headers: Uint8Array;
    contentLength?: number;
    location?: string;
    setCookies?: string[];
    persistent: boolean;
    mode: 'complete' | 'fixed' | 'close' | 'chunked';
    remaining: number;
    chunkEndPending: boolean;
}

type Receive = () => Promise<Uint8Array>;

async function receiveMore(input: HttpInput, receive: Receive) {
    if (input.eof) return;
    const bytes = await receive();
    if (!bytes.length) input.eof = true;
    else if (!input.pending.length) input.pending = bytes;
    else {
        const joined = new Uint8Array(input.pending.length + bytes.length);
        joined.set(input.pending);
        joined.set(bytes, input.pending.length);
        input.pending = joined;
    }
}

function take(input: HttpInput, length: number) {
    const bytes = input.pending.subarray(0, length);
    input.pending = input.pending.subarray(length);
    return bytes;
}

async function readThrough(input: HttpInput, delimiter: number[], limit: number, error: Errors, receive: Receive,
    stage?: (bytes: Uint8Array) => Promise<void>) {
    let start = 0;
    for (;;) {
        const end = input.pending.length - delimiter.length;
        for (; start <= end; start++) {
            if (!delimiter.every((byte, offset) => input.pending[start + offset] === byte)) continue;
            const length = start + delimiter.length;
            if (length > limit) throw error;
            const bytes = take(input, length);
            if (stage) await stage(bytes);
            return bytes;
        }
        if (input.pending.length >= limit) throw error;
        if (input.eof) throw Errors.ERROR_HTTP_BAD_RESPONSE;
        if (stage && input.pending.length) await stage(input.pending);
        await receiveMore(input, receive);
    }
}

function text(bytes: Uint8Array) { return Stream.fromUint8Array(bytes).readString(bytes.length); }

function parseHeaderFields(lines: string[]) {
    const fields = new Map<string, string[]>();
    for (const line of lines) {
        const colon = line.indexOf(':');
        const name = line.slice(0, colon);
        const value = line.slice(colon + 1);
        if (colon < 1 || !httpFieldName.test(name) || /[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
            throw Errors.ERROR_HTTP_BAD_RESPONSE;
        }
        const key = name.toLowerCase();
        const values = fields.get(key) ?? [];
        values.push(value.trim());
        fields.set(key, values);
    }
    return fields;
}

export function httpHeaderFields(raw: Uint8Array) {
    const [statusLine, ...lines] = text(raw.subarray(0, raw.length - 4)).split('\r\n');
    return {statusLine, fields: parseHeaderFields(lines)};
}

export async function readHttpResponse(input: HttpInput, head: boolean, receive: Receive,
    {connect = false, headerLimit = maxHttpResponseHeaderSize, stageHeader}: {
        connect?: boolean; headerLimit?: number; stageHeader?: (bytes: Uint8Array) => Promise<void>;
    } = {}): Promise<HttpResponse> {
    for (let interim = 0; interim < 10; interim++) {
        const raw = await readThrough(input, headerEnd, headerLimit, Errors.ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER, receive, stageHeader);
        const [statusLine, ...lines] = text(raw.subarray(0, raw.length - 4)).split('\r\n');
        const statusParts = /^HTTP\/1\.([01]) ([1-5]\d\d)(?: [^\r\n]*)?$/.exec(statusLine);
        const status = Number(statusParts?.[2]);
        if (!status || status === 101) throw Errors.ERROR_HTTP_BAD_RESPONSE;
        if (status < 200) continue;

        const fields = parseHeaderFields(lines);
        // A successful CONNECT switches to the tunnel immediately after the headers.
        if (connect && status >= 200 && status < 300) {
            return {status, headers: raw, persistent: false, mode: 'complete', remaining: 0, chunkEndPending: false};
        }
        let contentLength: number | undefined;
        const lengths = fields.get('content-length')?.flatMap(value => value.split(',').map(part => part.trim()));
        const coding = fields.get('transfer-encoding')?.join(',').toLowerCase();
        if (coding !== undefined && (coding !== 'chunked' || lengths)) throw Errors.ERROR_HTTP_BAD_RESPONSE;
        if (lengths) {
            contentLength = Number(lengths[0]);
            if (!Number.isSafeInteger(contentLength) || !lengths.every(value => /^\d+$/.test(value) && Number(value) === contentLength)) {
                throw Errors.ERROR_HTTP_BAD_RESPONSE;
            }
        }
        const bodyless = head || status === 204 || status === 304;
        const mode = bodyless || contentLength === 0 ? 'complete' : coding ? 'chunked' : lengths ? 'fixed' : 'close';
        const connection = fields.get('connection')?.flatMap(value => value.toLowerCase().split(',').map(token => token.trim())) ?? [];
        const persistent = mode !== 'close' && !connection.includes('close') &&
            (statusParts?.[1] === '1' || connection.includes('keep-alive'));
        return {
            status, headers: raw, contentLength, location: fields.get('location')?.[0], setCookies: fields.get('set-cookie'), mode, persistent,
            remaining: contentLength ?? 0, chunkEndPending: false,
        };
    }
    throw Errors.ERROR_HTTP_BAD_RESPONSE;
}

async function beginChunk(response: HttpResponse, input: HttpInput, receive: Receive) {
    if (response.chunkEndPending) await readThrough(input, lineEnd, 2, Errors.ERROR_HTTP_CHUNK_ENCODING, receive);
    const line = await readThrough(input, lineEnd, 1024, Errors.ERROR_HTTP_CHUNK_ENCODING, receive);
    const size = /^([0-9a-f]+)(?:;[^\r\n]*)?\r\n$/i.exec(text(line));
    response.remaining = size ? Number.parseInt(size[1], 16) : NaN;
    if (!Number.isSafeInteger(response.remaining)) throw Errors.ERROR_HTTP_CHUNK_ENCODING;
    response.chunkEndPending = response.remaining > 0;
    if (response.remaining > 0) return;

    let available = maxHttpResponseHeaderSize;
    for (;;) {
        const trailer = await readThrough(input, lineEnd, available, Errors.ERROR_HTTP_CHUNK_ENCODING, receive);
        available -= trailer.length;
        if (trailer.length === 2) break;
    }
    response.mode = 'complete';
}

export async function readHttpBody(response: HttpResponse, input: HttpInput, length: number, receive: Receive) {
    if (response.mode === 'chunked' && response.remaining === 0) await beginChunk(response, input, receive);
    if (response.mode === 'complete') return new Uint8Array(0);
    if (!input.pending.length) await receiveMore(input, receive);
    if (!input.pending.length) {
        if (response.mode !== 'close') throw Errors.ERROR_HTTP_BAD_RESPONSE;
        response.mode = 'complete';
        return new Uint8Array(0);
    }

    const count = Math.min(input.pending.length, length, response.mode === 'close' ? Infinity : response.remaining);
    const bytes = take(input, count);
    if (response.mode !== 'close') response.remaining -= count;
    if (response.mode === 'fixed' && response.remaining === 0) response.mode = 'complete';
    return bytes;
}
