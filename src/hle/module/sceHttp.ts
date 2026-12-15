import {EmulatorContext} from "../../emu/context";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {I32, I64, nativeFunction, PTR, STRING, U32} from "../utils";

const enum HttpKind {
    Template = 0x00000000,
    Connection = 0x01000000,
    Request = 0x02000000,
}

interface HttpSettings {
    headers: Map<string, string[]>;
    version: number;
    resolveTimeout?: number;
    resolveRetry?: number;
    connectTimeout?: number;
    sendTimeout?: number;
    recvTimeout?: number;
}

interface HttpTemplate extends HttpSettings {
    kind: HttpKind.Template;
}

interface HttpConnection extends HttpSettings {
    kind: HttpKind.Connection;
    url: URL;
    keepAlive: boolean;
}

interface HttpRequest extends HttpSettings {
    kind: HttpKind.Request;
    connectionId: number;
    url: URL;
    method: number;
    contentLength: Integer64;
}

type HttpObject = HttpTemplate | HttpConnection | HttpRequest;

export class sceHttp {
    private initialized = false;
    private readonly objects = new Map<number, HttpObject>();

    constructor(_context: EmulatorContext) { }

    @nativeFunction(0xAB1ABE07, 150)
    @I32 sceHttpInit(@U32 _poolSize: number) {
        if (this.initialized) return Errors.ERROR_HTTP_ALREADY_INIT;
        this.initialized = true;
        return 0;
    }

    @nativeFunction(0xD1C8945E, 150)
    @I32 sceHttpEnd() {
        this.objects.clear();
        this.initialized = false;
        return 0;
    }

    @nativeFunction(0x9B1F1F36, 150)
    @I32 sceHttpCreateTemplate(@STRING userAgent: string | null, @I32 version: number, @I32 _proxyMode: number) {
        if (!this.initialized) return Errors.ERROR_HTTP_NOT_INIT;
        const headers = new Map<string, string[]>();
        if (userAgent) headers.set('user-agent', [userAgent]);
        return this.allocate({kind: HttpKind.Template, version, headers});
    }

    @nativeFunction(0xFCF8C055, 150)
    @I32 sceHttpDeleteTemplate(@I32 id: number) {
        if (this.objects.get(id)?.kind !== HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        this.objects.delete(id);
        return 0;
    }

    @nativeFunction(0x8EEFD953, 150)
    @I32 sceHttpCreateConnection(@I32 id: number, @STRING host: string | null, @STRING scheme: string | null,
        @U32 port: number, @I32 keepAlive: number) {
        const template = this.objects.get(id);
        if (template?.kind !== HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        if (!scheme || !host || port > 0xFFFF) return Errors.ERROR_HTTP_INVALID_URL;
        const url = parseHttpUrl(`${scheme}://${host}${port ? ':' + port : ''}/`);
        return this.createConnection(template, url, keepAlive);
    }

    @nativeFunction(0xCDF8ECB9, 150)
    @I32 sceHttpCreateConnectionWithURL(@I32 id: number, @STRING address: string | null, @I32 keepAlive: number) {
        const template = this.objects.get(id);
        if (template?.kind !== HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        return this.createConnection(template, parseHttpUrl(address), keepAlive);
    }

    private createConnection(template: HttpTemplate, url: URL | undefined, keepAlive: number) {
        if (!url) return Errors.ERROR_HTTP_INVALID_URL;
        return this.allocate({...template, kind: HttpKind.Connection, headers: new Map(template.headers), url, keepAlive: keepAlive !== 0});
    }

    @nativeFunction(0x5152773B, 150)
    @I32 sceHttpDeleteConnection(@I32 id: number) {
        if (this.objects.get(id)?.kind !== HttpKind.Connection) return Errors.ERROR_HTTP_INVALID_ID;
        for (const object of this.objects.values()) {
            if (object.kind === HttpKind.Request && object.connectionId === id) return Errors.ERROR_HTTP_CONNECTION_HAS_REQUESTS;
        }
        this.objects.delete(id);
        return 0;
    }

    @nativeFunction(0x47347B50, 150)
    @I32 sceHttpCreateRequest(@I32 id: number, @I32 method: number, @STRING path: string | null, @I64 contentLength: Integer64) {
        return this.createRequest(id, method, path, contentLength);
    }

    @nativeFunction(0xB509B09E, 150)
    @I32 sceHttpCreateRequestWithURL(@I32 id: number, @I32 method: number, @STRING address: string | null, @I64 contentLength: Integer64) {
        return this.createRequest(id, method, address, contentLength);
    }

    private createRequest(id: number, method: number, address: string | null, contentLength: Integer64) {
        const connection = this.objects.get(id);
        if (connection?.kind !== HttpKind.Connection) return Errors.ERROR_HTTP_INVALID_ID;
        const url = parseHttpUrl(address, connection.url);
        if (!url) return Errors.ERROR_HTTP_INVALID_URL;
        return this.allocate({
            ...connection, kind: HttpKind.Request, headers: new Map(connection.headers), url, method, connectionId: id, contentLength,
        });
    }

    @nativeFunction(0xA5512E01, 150)
    @I32 sceHttpDeleteRequest(@I32 id: number) {
        if (this.objects.get(id)?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        this.objects.delete(id);
        return 0;
    }

    @nativeFunction(0x47940436, 150)
    @I32 sceHttpSetResolveTimeOut(@I32 id: number, @U32 timeout: number) {
        const template = this.objects.get(id);
        if (template?.kind !== HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        template.resolveTimeout = timeout;
        return 0;
    }

    @nativeFunction(0x03D9526F, 150)
    @I32 sceHttpSetResolveRetry(@I32 id: number, @I32 retry: number) {
        const template = this.objects.get(id);
        if (template?.kind !== HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        template.resolveRetry = retry;
        return 0;
    }

    @nativeFunction(0x8ACD1F73, 150)
    @I32 sceHttpSetConnectTimeOut(@I32 id: number, @U32 timeout: number) {
        return this.setTimeout(id, 'connectTimeout', timeout);
    }

    @nativeFunction(0x9988172D, 150)
    @I32 sceHttpSetSendTimeOut(@I32 id: number, @U32 timeout: number) {
        return this.setTimeout(id, 'sendTimeout', timeout);
    }

    @nativeFunction(0x1F0FC3E3, 150)
    @I32 sceHttpSetRecvTimeOut(@I32 id: number, @U32 timeout: number) {
        return this.setTimeout(id, 'recvTimeout', timeout);
    }

    private setTimeout(id: number, option: 'connectTimeout' | 'sendTimeout' | 'recvTimeout', value: number) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        object[option] = value;
        return 0;
    }

    @nativeFunction(0x3EABA285, 150)
    @I32 sceHttpAddExtraHeader(@I32 id: number, @STRING name: string | null, @STRING value: string | null, @I32 mode: number) {
        const object = this.objects.get(id);
        if (!object) return Errors.ERROR_HTTP_INVALID_ID;
        if (!name || value === null || (mode !== 0 && mode !== 1)) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const key = name.toLowerCase();
        const previous = mode === 1 ? object.headers.get(key) ?? [] : [];
        object.headers.set(key, [...previous, value]);
        return 0;
    }

    @nativeFunction(0x15540184, 150)
    @I32 sceHttpDeleteHeader(@I32 id: number, @STRING name: string | null) {
        const object = this.objects.get(id);
        if (!object) return Errors.ERROR_HTTP_INVALID_ID;
        if (!name) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        return object.headers.delete(name.toLowerCase()) ? 0 : Errors.ERROR_HTTP_NOT_FOUND;
    }

    @nativeFunction(0xBB70706F, 150)
    @I32 sceHttpSendRequest(@I32 id: number, @PTR body: Stream | null, @U32 size: number) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        if (request.method < 0 || request.method > 2) return Errors.ERROR_HTTP_UNKNOWN_METHOD;
        if (size > (body?.available ?? 0) || request.contentLength.isNegative()) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        // The emulated infrastructure network has no route to an HTTP server or DNS resolver.
        const hostname = request.url.hostname;
        return /^[\d.]+$/.test(hostname) || hostname.startsWith('[') ? Errors.ERROR_HTTP_NETWORK : Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
    }

    @nativeFunction(0x4CC7D78F, 150)
    @I32 sceHttpGetStatusCode(@I32 id: number, @PTR _output: Stream | null) {
        return this.responseError(id);
    }

    @nativeFunction(0x0282A3BD, 150)
    @I32 sceHttpGetContentLength(@I32 id: number, @PTR _output: Stream | null) {
        return this.responseError(id);
    }

    @nativeFunction(0xDB266CCF, 150)
    @I32 sceHttpGetAllHeader(@I32 id: number, @PTR _output: Stream | null, @PTR _size: Stream | null) {
        return this.responseError(id);
    }

    @nativeFunction(0xEDEEB999, 150)
    @I32 sceHttpReadData(@I32 id: number, @PTR _output: Stream | null, @U32 _size: number) {
        return this.responseError(id);
    }

    private responseError(id: number) {
        return this.objects.get(id)?.kind === HttpKind.Request ? Errors.ERROR_HTTP_BEFORE_SEND : Errors.ERROR_HTTP_INVALID_ID;
    }

    private allocate(object: HttpObject) {
        let id = object.kind + 1;
        while (id - object.kind < 0x1000000 && this.objects.has(id)) id++;
        if (id - object.kind >= 0x1000000) return Errors.ERROR_HTTP_NO_MEMORY;
        this.objects.set(id, object);
        return id;
    }
}

function parseHttpUrl(address: string | null, base?: URL) {
    if (!address) return undefined;
    try {
        const url = new URL(address, base);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
    } catch {
        return undefined;
    }
}
