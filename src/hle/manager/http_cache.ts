import {registerStateTypes} from '../../global/state_callback';
import {httpFieldName, httpHeaderFields, type HttpResponse} from './http_response';

type Headers = ReadonlyMap<string, readonly string[]>;
type Variant = [name: string, values: readonly string[]][];

export interface HttpCacheRequest {
    url: string;
    route: string;
    headers: Headers;
}

interface CachePolicy {
    variant: Variant;
    lifetime: number;
    initialAge: number;
}

interface CacheMetadata extends CachePolicy {
    url: string;
    route: string;
    statusLine: string;
    fields: Map<string, string[]>;
    storedAt: number;
    size: number;
}

interface CacheEntry extends CacheMetadata {
    body: Uint8Array;
}

export interface HttpCacheCapture extends CacheMetadata {
    key: string;
    body: Uint8Array;
    bodySize: number;
}

function cacheControl(headers: Headers) {
    const directives = new Map<string, string | undefined>();
    const combined = headers.get('cache-control')?.join(',') ?? '';
    const tokens = /\s*(?:([!#$%&'*+.^_`|~\w-]+)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([!#$%&'*+.^_`|~\w-]+)))?)?\s*(?:,|$)/gy;
    while (tokens.lastIndex < combined.length) {
        const match = tokens.exec(combined);
        if (!match) return;
        const [, name, quoted, value] = match;
        if (!name) continue;
        const key = name.toLowerCase();
        directives.set(key, directives.has(key) ? undefined : quoted ?? value);
    }
    return directives;
}

function seconds(value: string | undefined) {
    return value !== undefined && /^\d+$/.test(value) ? Math.min(2147483648, Number(value)) : undefined;
}

function headerSeconds(headers: Headers, name: string) {
    const value = headers.get(name)?.[0];
    return value === undefined ? undefined : seconds(value);
}

function headerTime(headers: Headers, name: string) {
    const value = headers.get(name)?.[0];
    const timestamp = value === undefined ? NaN : Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp / 1000 : undefined;
}

function canStore(headers: Headers) {
    const directives = cacheControl(headers);
    return !!directives && !directives.has('no-store') &&
        !['authorization', 'proxy-authorization', 'cookie', 'range', 'if-match', 'if-none-match', 'if-modified-since',
            'if-unmodified-since', 'if-range'].some(name => headers.has(name));
}

function responsePolicy(fields: Headers, request: Headers, now: number): CachePolicy | undefined {
    const directives = cacheControl(fields);
    if (!directives || directives.has('no-store') || directives.has('no-cache') || fields.has('set-cookie')) return;
    const vary = [...new Set(fields.get('vary')?.flatMap(value => value.toLowerCase().split(',').map(name => name.trim())) ?? [])].sort();
    if (vary.some(name => name === '*' || !httpFieldName.test(name))) return;
    const date = headerTime(fields, 'date') ?? now;
    const expires = headerTime(fields, 'expires');
    const lifetime = directives.has('max-age') ? seconds(directives.get('max-age')) : expires === undefined ? undefined : expires - date;
    const initialAge = Math.max(0, now - date, headerSeconds(fields, 'age') ?? 0);
    if (lifetime === undefined || lifetime <= initialAge) return;
    return {variant: vary.map(name => [name, request.get(name)?.slice() ?? []]), lifetime, initialAge};
}

function entryKey(url: string, route: string, variant: Variant) {
    return JSON.stringify([url, route, variant]);
}

export class HttpCache {
    private readonly entries = new Map<string, CacheEntry>();
    private readonly captures = new Set<HttpCacheCapture>();
    private bytes = 0;
    private invalidations = 0;

    constructor(readonly capacity: number) {}

    get generation() { return this.invalidations; }

    lookup(request: HttpCacheRequest, clock: number) {
        const directives = cacheControl(request.headers);
        if (!directives || !canStore(request.headers) || directives.has('no-cache') ||
            request.headers.get('pragma')?.some(value => value.toLowerCase().split(',').some(token => token.trim() === 'no-cache'))) return;
        const maximumAge = seconds(directives.get('max-age')) ?? Infinity;
        const minimumFresh = seconds(directives.get('min-fresh')) ?? 0;
        // Newer matching variants take precedence over a previously cached representation.
        for (const [key, entry] of [...this.entries].reverse()) {
            if (!this.matches(entry, request)) continue;
            const age = entry.initialAge + Math.max(0, clock - entry.storedAt);
            if (age >= entry.lifetime || age > maximumAge || entry.lifetime - age < minimumFresh) return;
            this.entries.delete(key);
            this.entries.set(key, entry);
            const fields = new Map(entry.fields);
            fields.set('content-length', [String(entry.body.length)]);
            fields.set('age', [String(Math.min(2147483648, Math.floor(age)))]);
            const lines = [...fields].flatMap(([name, values]) => values.map(value => `${name}: ${value}\r\n`));
            const headers = Uint8Array.from(entry.statusLine + '\r\n' + lines.join('') + '\r\n', char => char.charCodeAt(0));
            return {body: entry.body, headers};
        }
    }

    begin(request: HttpCacheRequest, response: HttpResponse, clock: number, now: number) {
        if (!canStore(request.headers)) return;
        if (response.status < 500 && response.status !== 304) this.discard(request);
        if (response.status !== 200) return;
        const {statusLine, fields} = httpHeaderFields(response.headers);
        const policy = responsePolicy(fields, request.headers, now);
        if (!policy) return;
        const key = entryKey(request.url, request.route, policy.variant);
        const size = response.headers.length + key.length * 2;
        if (size + (response.contentLength ?? 0) > this.capacity || !this.reserve(size)) return;
        const connectionFields = fields.get('connection')?.flatMap(value => value.toLowerCase().split(',').map(name => name.trim())) ?? [];
        for (const field of [...connectionFields, 'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']) {
            fields.delete(field);
        }
        const capture = {url: request.url, route: request.route, ...policy, statusLine, fields, storedAt: clock,
            key, size, body: new Uint8Array(0), bodySize: 0};
        this.captures.add(capture);
        return capture;
    }

    append(capture: HttpCacheCapture, bytes: Uint8Array, complete: boolean) {
        if (!this.captures.has(capture)) return false;
        const required = capture.bodySize + bytes.length;
        if (required > capture.body.length) {
            const available = this.capacity - capture.size + capture.body.length;
            const length = Math.min(available, Math.max(required, capture.body.length * 2, 256));
            const additional = length - capture.body.length;
            if (length < required || !this.reserve(additional)) {
                this.abort(capture);
                return false;
            }
            const buffer = new Uint8Array(length);
            buffer.set(capture.body.subarray(0, capture.bodySize));
            capture.body = buffer;
            capture.size += additional;
        }
        capture.body.set(bytes, capture.bodySize);
        capture.bodySize = required;
        if (!complete) return true;

        const {body: buffer, bodySize, key, ...metadata} = capture;
        const body = buffer.length === bodySize ? buffer : buffer.slice(0, bodySize);
        this.captures.delete(capture);
        capture.body = new Uint8Array(0);
        this.bytes -= buffer.length - bodySize;
        metadata.size -= buffer.length - bodySize;
        const vary = metadata.variant.map(([name]) => name).join(',');
        for (const [oldKey, entry] of this.entries) {
            if (oldKey === key || (entry.url === metadata.url && entry.route === metadata.route &&
                entry.variant.map(([name]) => name).join(',') !== vary)) this.remove(oldKey, entry);
        }
        this.entries.set(key, {...metadata, body});
        return false;
    }

    abort(capture: HttpCacheCapture) {
        if (!this.captures.delete(capture)) return;
        this.bytes -= capture.size;
        capture.body = new Uint8Array(0);
    }

    private discard(request: HttpCacheRequest) {
        for (const [key, entry] of this.entries) if (this.matches(entry, request)) this.remove(key, entry);
    }

    invalidate(url: string) {
        this.invalidations++;
        for (const [key, entry] of this.entries) if (entry.url === url) this.remove(key, entry);
        for (const capture of this.captures) if (capture.url === url) this.abort(capture);
    }

    clear() {
        this.entries.clear();
        for (const capture of this.captures) this.abort(capture);
        this.bytes = 0;
    }

    private remove(key: string, entry: CacheEntry) {
        this.entries.delete(key);
        this.bytes -= entry.size;
    }

    private matches(entry: CacheMetadata, request: HttpCacheRequest) {
        return entry.url === request.url && entry.route === request.route && entry.variant.every(([name, values]) => {
            const actual = request.headers.get(name) ?? [];
            return values.length === actual.length && values.every((value, index) => value === actual[index]);
        });
    }

    private reserve(bytes: number) {
        if (bytes > this.capacity) return false;
        for (const [key, entry] of this.entries) {
            if (this.bytes + bytes <= this.capacity) break;
            this.remove(key, entry);
        }
        if (this.bytes + bytes > this.capacity) return false;
        this.bytes += bytes;
        return true;
    }
}

registerStateTypes('hle.httpCache', {HttpCache});
