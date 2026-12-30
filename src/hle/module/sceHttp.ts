import type {SerializedCookieJar} from 'tough-cookie';
import type {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, ArrayBufferUtils, Compensate, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {normalizeProxyHostname, type WlanProxy} from "../config";
import {httpUrlCredentials, makeHttpAuthorization, selectHttpChallenge, type HttpCredentials} from "../manager/http_auth";
import {HttpCache, type HttpCacheCapture, type HttpCacheRequest} from "../manager/http_cache";
import {httpFieldName, httpHeaderFields, type HttpInput, type HttpResponse, maxHttpResponseHeaderSize, readHttpBody, readHttpResponse} from "../manager/http_response";
import {decodeHttpCertificates, HttpTlsError, HttpTlsSession, validateHttpClientCredentials, validateHttpTrust} from "../manager/http_tls";
import {MemoryAnchor} from "../manager/memory";
import type {Thread} from "../manager/thread";
import {CPUSTATE, I32, I64, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import type {MyStorage} from "../vfs/indexeddb";
import {FileOpenFlags} from "../vfs/vfs";
import {sceNetApctl} from "./sceNetApctl";
import {inetErrnoToPspError, type InetTcpClient, parseIPv4, type sceNetInet} from "./sceNetInet";
import {sceNetResolver} from "./sceNetResolver";

const methods = ['GET', 'POST', 'HEAD'];
const maxRedirects = 10;
const reservedHeaders = new Set(['host', 'connection', 'content-length', 'transfer-encoding']);
const privateHeaders = new Set(['authorization', 'proxy-authorization', 'cookie']);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const defaultResolveTimeout = 5_000_000;
const defaultConnectTimeout = 30_000_000;
const defaultSendTimeout = 30_000_000;
const defaultReceiveTimeout = 30_000_000;
const systemCookieHeapSize = 130 * 1024;
const systemCookieKey = 'system-v1';
const maxTlsFileSize = 2 * 1024 * 1024;
const authFieldSize = 256;

const enum HttpKind {
    Template = 0x00000000,
    Connection = 0x01000000,
    Request = 0x02000000,
}

interface HttpProxy extends WlanProxy {
    mode: number;
}

interface HttpSettings {
    headers: Map<string, string[]>;
    version: number;
    resolveTimeout?: number;
    resolveRetry?: number;
    connectTimeout?: number;
    sendTimeout?: number;
    recvTimeout?: number;
    responseHeaderLimit?: number;
    cookies?: boolean;
    cacheEnabled?: boolean;
    proxy?: HttpProxy;
    authEnabled?: boolean;
    authCallback?: HttpCallback | null;
    redirectCallback?: HttpCallback | null;
}

interface HttpCallback {
    address: number;
    gp: number;
    argument: number;
}

interface HttpAllocator {
    malloc: number;
    free: number;
    realloc: number;
    gp: number;
}

interface HttpHeaderAllocation {
    allocator: HttpAllocator;
    address: number;
    capacity: number;
}

interface HttpTemplate extends HttpSettings {
    kind: HttpKind.Template;
    keepAlive?: boolean;
    redirect?: boolean;
}

interface HttpConnection extends HttpSettings {
    kind: HttpKind.Connection;
    url: string;
    keepAlive: boolean;
    redirect?: boolean;
    networkPspError?: number;
}

interface HttpRequest extends HttpSettings {
    kind: HttpKind.Request;
    connectionId: number;
    url: string;
    method: number;
    contentLength: Integer64;
    socket?: InetTcpClient;
    secure?: boolean;
    reusableOrigin?: string;
    reusableProxy?: WlanProxy;
    response?: HttpResponse;
    input?: HttpInput;
    cached?: boolean;
    cacheCapture?: {owner: HttpCache; capture: HttpCacheCapture};
    headerBlock?: number;
    guestHeader?: HttpHeaderAllocation;
    error?: number;
    networkErrno?: number;
    networkPspError?: number;
    tlsError?: {code: number; detail: number};
}

type HttpObject = HttpTemplate | HttpConnection | HttpRequest;
type SocketResult = number | WaitingThreadInfo<number>;

interface HttpOperation {
    error?: number;
    cancelLookup?: () => void;
    cancelCallback?: () => void;
    networkErrno?: number;
    header?: HttpHeaderAllocation;
    abandonHeader?: boolean;
}

interface HttpExchange {
    request: HttpRequest;
    inet: sceNetInet;
    thread: Thread;
    operation: HttpOperation;
}

interface HttpMessage {
    url: URL;
    method: number;
    payload?: Uint8Array;
    keepAlive: boolean;
    includePrivateHeaders: boolean;
    cookieHeader?: string;
    proxy?: WlanProxy;
}

interface HttpMessageResult {
    response: HttpResponse;
    input: HttpInput;
    proxyConnectRejected?: boolean;
}

export type PublicResourceResponse = {status: number; bytes?: Uint8Array} | {error: number};

interface HttpAuthentication {
    authorization: () => string;
    active: () => boolean;
}

interface HttpRetry {
    ip: number;
    proxyAuth?: HttpAuthentication;
    originAuth?: HttpAuthentication;
}

interface HttpTrust {
    certificates?: Uint8Array[];
    identity?: HttpClientIdentity;
}

interface HttpClientIdentity {
    chain: Uint8Array;
    keyPath: string;
}

// Active host promises are cancelled on teardown. Between calls the response and its virtual socket are guest state.
const operations = new WeakMap<HttpRequest, HttpOperation>();
const cookieOperations = new WeakMap<sceHttp, object>();
const systemRequests = new WeakMap<sceHttp, Set<HttpRequest>>();
const tlsOperations = new WeakMap<sceHttp, object>();
const tlsSessions = new WeakMap<HttpRequest, HttpTlsSession>();
// Save states carry the public chain and guest path. The engine's copy of the key stays outside the state graph.
const tlsClientKeys = new WeakMap<HttpClientIdentity, Uint8Array>();

export class sceHttp {
    private initialized = false;
    private poolSize?: number;
    private cookieJar?: SerializedCookieJar;
    private systemCookiesLoaded = false;
    private proxyAuthEnabled = false;
    private readonly objects = new Map<number, HttpObject>();
    private idleSockets?: Map<number, {origin: string; proxy?: WlanProxy; client: InetTcpClient}>;
    private cache?: HttpCache;
    private https?: HttpTrust;
    private allocator?: HttpAllocator;

    constructor(private context: EmulatorContext) { context.http = this; }

    @nativeFunction(0xAB1ABE07, 150)
    @I32 sceHttpInit(@U32 poolSize: number) {
        if (this.initialized) return Errors.ERROR_HTTP_ALREADY_INIT;
        this.initialized = true;
        this.poolSize = poolSize;
        return 0;
    }

    @nativeFunction(0xD1C8945E, 150)
    @I32 sceHttpEnd(@CPUSTATE state: CpuState) {
        this.resetGuestSession(state);
        return 0;
    }

    @nativeFunction(0xF49934F6, 150)
    @I32 sceHttpSetMallocFunction(@U32 malloc: number, @U32 free: number, @U32 realloc: number, @CPUSTATE state: CpuState) {
        if (!malloc && !free && !realloc) {
            this.allocator = undefined;
            return 0;
        }
        if ([malloc, free, realloc].some(address => !address || (address & 3) || !this.context.memory.isValidRange(address, 4))) {
            return Errors.ERROR_HTTP_INVALID_PARAMETER;
        }
        this.allocator = {malloc, free, realloc, gp: state.GP};
        return 0;
    }

    @nativeFunction(0xE4D21302, 150)
    @I32 sceHttpsInit(@I32 caCount: number, @U32 caList: number, @U32 clientCert: number, @U32 key: number, @THREAD thread: Thread) {
        if (this.https || tlsOperations.has(this)) return Errors.ERROR_HTTP_ALREADY_INIT;
        if (caCount || caList || clientCert || key) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return this.setHttpsTrust();
    }

    @nativeFunction(0x68AB0F86, 150)
    @I32 sceHttpsInitWithPath(@PTR caPath: Stream | null, @PTR clientCert: Stream | null, @PTR key: Stream | null, @THREAD thread: Thread) {
        if (this.https || tlsOperations.has(this)) return Errors.ERROR_HTTP_ALREADY_INIT;
        const path = tlsFilePath(caPath);
        const certificatePath = tlsFilePath(clientCert);
        const keyPath = tlsFilePath(key);
        if (path === null || certificatePath === null || keyPath === null || !!certificatePath !== !!keyPath) {
            return Errors.ERROR_HTTP_INVALID_PARAMETER;
        }
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const {fileManager} = this.context;
        const client = certificatePath && keyPath ? {
            certificatePath: fileManager.resolvePath(certificatePath).path,
            keyPath: fileManager.resolvePath(keyPath).path,
        } : undefined;
        return this.setHttpsTrust(path ? fileManager.resolvePath(path).path : undefined, client);
    }

    @nativeFunction(0x87797BDD, 150)
    @I32 sceHttpsLoadDefaultCert(@I32 issuer: number, @I32 type: number, @THREAD thread: Thread) {
        if (!this.https) return Errors.ERROR_HTTP_NOT_INIT;
        if (tlsOperations.has(this)) return Errors.ERROR_HTTP_BUSY;
        if (issuer || type) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return this.setHttpsTrust();
    }

    @nativeFunction(0xF9D8EB63, 150)
    @I32 sceHttpsEnd() {
        if (!this.https && !tlsOperations.has(this)) return Errors.ERROR_HTTP_NOT_INIT;
        this.disconnectTls();
        this.https = undefined;
        return 0;
    }

    private async readTlsFile(path: string) {
        const file = await this.context.fileManager.openAsync(path, FileOpenFlags.Read, 0);
        try {
            const size = file.entry.size;
            if (size <= 0 || size > maxTlsFileSize) throw Errors.ERROR_HTTP_INVALID_PARAMETER;
            const bytes = new Uint8Array(await file.entry.readChunkAsync(0, size));
            if (bytes.length !== size) throw Errors.ERROR_HTTP_SSL;
            return bytes;
        } finally {
            file.close();
        }
    }

    private async loadClientKey(identity: HttpClientIdentity) {
        const bytes = await this.readTlsFile(identity.keyPath);
        const pem = bytes[0] !== 0x30;
        const terminated = bytes[bytes.length - 1] === 0;
        if (pem && bytes.subarray(0, terminated ? bytes.length - 1 : bytes.length).includes(0)) throw Errors.ERROR_HTTP_SSL;
        const key = new Uint8Array(bytes.length + (pem && !terminated ? 1 : 0));
        key.set(bytes);
        try {
            await validateHttpClientCredentials({chain: identity.chain, key});
            return key;
        } catch (error) {
            key.fill(0);
            throw error;
        }
    }

    private async setHttpsTrust(path?: string, client?: {certificatePath: string; keyPath: string}) {
        const token = {};
        tlsOperations.set(this, token);
        let key: Uint8Array | undefined;
        try {
            const certificates = path ? decodeHttpCertificates(await this.readTlsFile(path)) : undefined;
            await validateHttpTrust(certificates);
            let identity = this.https?.identity;
            if (client) {
                const chain = ArrayBufferUtils.concatU8(decodeHttpCertificates(await this.readTlsFile(client.certificatePath)));
                identity = {chain, keyPath: client.keyPath};
                key = await this.loadClientKey(identity);
            }
            if (tlsOperations.get(this) !== token) return Errors.ERROR_HTTP_ABORTED;
            if (identity && key) {
                tlsClientKeys.set(identity, key);
                key = undefined;
            }
            this.https = {certificates, identity};
            return 0;
        } catch (error) {
            if (tlsOperations.get(this) !== token) return Errors.ERROR_HTTP_ABORTED;
            return typeof error === 'number' ? error : Errors.ERROR_HTTP_SSL;
        } finally {
            key?.fill(0);
            if (tlsOperations.get(this) === token) tlsOperations.delete(this);
        }
    }

    private forgetClientKey() {
        const identity = this.https?.identity;
        if (!identity) return;
        tlsClientKeys.get(identity)?.fill(0);
        tlsClientKeys.delete(identity);
    }

    private async clientCredentials(identity: HttpClientIdentity, operation: HttpOperation) {
        let key = tlsClientKeys.get(identity);
        if (!key) {
            try {
                key = await this.loadClientKey(identity);
            } catch (error) {
                if (error instanceof HttpTlsError || error === Errors.ERROR_HTTP_NO_MEMORY) throw error;
                throw HttpTlsError.invalidCertificate();
            }
            if (operation.error !== undefined || this.https?.identity !== identity) {
                key.fill(0);
                throw operation.error ?? Errors.ERROR_HTTP_ABORTED;
            }
            const existing = tlsClientKeys.get(identity);
            if (existing) {
                key.fill(0);
                key = existing;
            } else {
                tlsClientKeys.set(identity, key);
            }
        }
        return {chain: identity.chain, key};
    }

    // Payloads already delivered to the guest are in RAM. Live TLS sessions are never saved.
    disconnectTls() {
        tlsOperations.delete(this);
        this.forgetClientKey();
        for (const object of this.objects.values()) {
            if (object.kind !== HttpKind.Request || !object.secure) continue;
            object.error = Errors.ERROR_HTTP_SSL;
            this.cancel(object);
        }
    }

    stop() {
        for (const request of systemRequests.get(this) ?? []) this.cancel(request);
        systemRequests.delete(this);
        this.forgetClientKey();
        this.https = undefined;
        tlsOperations.delete(this);
        this.resetGuestSession();
    }

    private resetGuestSession(state?: CpuState) {
        const requests = [...this.objects.values()].filter(object => object.kind === HttpKind.Request);
        for (const connectionId of this.idleSockets?.keys() ?? []) this.closeIdleSocket(connectionId);
        this.objects.clear();
        this.cache?.clear();
        this.cache = undefined;
        cookieOperations.delete(this);
        this.cookieJar = undefined;
        this.systemCookiesLoaded = false;
        this.proxyAuthEnabled = false;
        this.poolSize = undefined;
        this.allocator = undefined;
        this.initialized = false;
        for (const request of requests) this.disposeRequest(request, state);
    }

    getPublicResource(url: URL, userAgent: string, limit: number, timeout: number, thread: Thread) {
        const request = this.getPublicResourceResponse(url, userAgent, limit, timeout, thread);
        if (typeof request === 'number') return request;
        const {response, cancel, owner} = request;
        const body = response.then(result => 'bytes' in result ? result.bytes : undefined);
        return {body, cancel, owner};
    }

    getPublicResourceResponse(url: URL, userAgent: string, limit: number, timeout: number, thread: Thread) {
        const secure = url.protocol === 'https:';
        if ((!secure && url.protocol !== 'http:') || url.username.length || url.password.length) return Errors.ERROR_HTTP_INVALID_URL;
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const inet = this.context.netManager?.inet;
        if (!inet) return Errors.ERROR_HTTP_NETWORK;

        const request: HttpRequest = {
            kind: HttpKind.Request, connectionId: -1, url: url.href, version: 1, method: 0, secure,
            contentLength: Integer64.fromNumber(0), headers: new Map([['user-agent', [userAgent]], ['accept', ['*/*']]]),
        };
        const operation: HttpOperation = {};
        operations.set(request, operation);
        let active = systemRequests.get(this);
        if (!active) systemRequests.set(this, active = new Set());
        active.add(request);

        const cancel = () => this.cancel(request);
        const cancelTimer = thread.manager.clock.schedule(timeout, cancel);
        const receive = () => this.receive(request, inet, thread, operation);
        let drained = false;
        // System requests use the default trust store and have no guest cookies or client identity.
        const response = this.sendMessage({request, inet, thread, operation}, {
            url, method: 0, keepAlive: false, includePrivateHeaders: false,
        }, undefined, undefined, secure ? {} : undefined).then(async ({response, input}): Promise<PublicResourceResponse> => {
            if (response.status !== 200) return {status: response.status};
            if ((response.contentLength ?? 0) > limit) return {error: Errors.ERROR_HTTP_BAD_RESPONSE};
            const bytes = new Uint8Array(limit);
            let length = 0;
            while (response.mode !== 'complete') {
                const chunk = await readHttpBody(response, input, limit - length + 1, receive);
                if (chunk.length > limit - length) return {error: Errors.ERROR_HTTP_BAD_RESPONSE};
                bytes.set(chunk, length);
                length += chunk.length;
            }
            if (operation.error !== undefined) return {error: operation.error};
            drained = true;
            return {status: response.status, bytes: bytes.subarray(0, length)};
        }).catch((error: unknown): PublicResourceResponse => ({
            error: operation.error ?? (typeof error === 'number' ? error :
                error instanceof HttpTlsError ? Errors.ERROR_HTTP_SSL : Errors.ERROR_HTTP_NETWORK),
        })).finally(() => {
            cancelTimer();
            this.closeSocket(request, !drained);
            operations.delete(request);
            active.delete(request);
        });
        return {response, cancel, owner: inet};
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
        return this.allocate({
            ...template, kind: HttpKind.Connection, headers: new Map(template.headers), url: url.href,
            keepAlive: template.keepAlive ?? (keepAlive !== 0),
        });
    }

    @nativeFunction(0x5152773B, 150)
    @I32 sceHttpDeleteConnection(@I32 id: number) {
        if (this.objects.get(id)?.kind !== HttpKind.Connection) return Errors.ERROR_HTTP_INVALID_ID;
        for (const object of this.objects.values()) {
            if (object.kind === HttpKind.Request && object.connectionId === id) return Errors.ERROR_HTTP_CONNECTION_HAS_REQUESTS;
        }
        this.closeIdleSocket(id);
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
            ...connection, kind: HttpKind.Request, headers: new Map(connection.headers), url: url.href, method, connectionId: id, contentLength,
            authEnabled: undefined, authCallback: undefined, redirectCallback: undefined, networkPspError: undefined,
        });
    }

    @nativeFunction(0xA5512E01, 150)
    @I32 sceHttpDeleteRequest(@I32 id: number, @CPUSTATE state: CpuState) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        this.objects.delete(id);
        this.disposeRequest(request, state);
        return 0;
    }

    @nativeFunction(0x0809C831, 150)
    @I32 sceHttpEnableRedirect(@I32 id: number) { return this.setRedirect(id, true); }

    @nativeFunction(0x1A0EBB69, 150)
    @I32 sceHttpDisableRedirect(@I32 id: number) { return this.setRedirect(id, false); }

    private setRedirect(id: number, enabled: boolean) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        object.redirect = enabled;
        return 0;
    }

    @nativeFunction(0x9FC5F10D, 150)
    @I32 sceHttpEnableAuth(@I32 id: number) { return this.setAuth(id, true); }

    @nativeFunction(0xAE948FEE, 150)
    @I32 sceHttpDisableAuth(@I32 id: number) { return this.setAuth(id, false); }

    private setAuth(id: number, enabled: boolean) {
        const object = this.objects.get(id);
        if (!object) return Errors.ERROR_HTTP_INVALID_ID;
        object.authEnabled = enabled;
        return 0;
    }

    @nativeFunction(0x267618F4, 150)
    @I32 sceHttpSetAuthInfoCallback(@I32 id: number, @U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setHttpCallback(id, 'authCallback', address, argument, state.GP);
    }

    @nativeFunction(0x2A6C3296, 150)
    @I32 sceHttpSetAuthInfoCB(@I32 id: number, @U32 address: number, @CPUSTATE state: CpuState) {
        return this.setHttpCallback(id, 'authCallback', address, 0, state.GP);
    }

    @nativeFunction(0xA4496DE5, 150)
    @I32 sceHttpSetRedirectCallback(@I32 id: number, @U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setHttpCallback(id, 'redirectCallback', address, argument, state.GP);
    }

    private setHttpCallback(id: number, key: 'authCallback' | 'redirectCallback', address: number, argument: number, gp: number) {
        const object = this.objects.get(id);
        if (!object) return Errors.ERROR_HTTP_INVALID_ID;
        if (address && ((address & 3) || !this.context.memory.isValidRange(address, 4))) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        object[key] = address ? {address, gp, argument} : null;
        return 0;
    }

    @nativeFunction(0xA6800C34, 150)
    @I32 sceHttpInitCache(@U32 capacity: number) {
        if (!this.initialized) return Errors.ERROR_HTTP_NOT_INIT;
        if (this.cache) return Errors.ERROR_HTTP_ALREADY_INIT;
        if (!capacity) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (capacity > this.context.memory.mainRamSize) return Errors.ERROR_HTTP_NO_MEMORY;
        this.cache = new HttpCache(capacity);
        return 0;
    }

    @nativeFunction(0x78B54C09, 150)
    @I32 sceHttpEndCache() {
        if (!this.cache) return Errors.ERROR_HTTP_NOT_INIT;
        this.cache.clear();
        this.cache = undefined;
        return 0;
    }

    @nativeFunction(0x59E6D16F, 150)
    @I32 sceHttpEnableCache(@I32 id: number) { return this.setCache(id, true); }

    @nativeFunction(0xCCBD167A, 150)
    @I32 sceHttpDisableCache(@I32 id: number) { return this.setCache(id, false); }

    private setCache(id: number, enabled: boolean) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        object.cacheEnabled = enabled;
        return 0;
    }

    @nativeFunction(0x0DAFA58F, 150)
    @I32 sceHttpEnableCookie(@I32 id: number) { return this.setCookies(id, true); }

    @nativeFunction(0x0B12ABFB, 150)
    @I32 sceHttpDisableCookie(@I32 id: number) { return this.setCookies(id, false); }

    private setCookies(id: number, enabled: boolean) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        object.cookies = enabled;
        return 0;
    }

    private cookieTime() { return new Date(this.context.rtc.getCurrentUnixMicroseconds() / 1000); }

    @nativeFunction(0xF1657B22, 150)
    @I32 sceHttpLoadSystemCookie() {
        if (!this.initialized) return Errors.ERROR_HTTP_NOT_INIT;
        if (this.systemCookiesLoaded) return Errors.ERROR_HTTP_ALREADY_INIT;
        if (this.poolSize !== undefined && this.poolSize < systemCookieHeapSize) return Errors.ERROR_HTTP_NO_MEMORY;
        return this.accessSystemCookies(async (database, active) => {
            const {loadHttpCookies} = await import('../manager/http_cookies');
            const saved = await database.getAsync(systemCookieKey);
            if (!active()) return Errors.ERROR_HTTP_ABORTED;
            this.cookieJar = loadHttpCookies(this.cookieJar, saved, this.cookieTime());
            this.systemCookiesLoaded = true;
            return 0;
        });
    }

    @nativeFunction(0x76D1363B, 150)
    @I32 sceHttpSaveSystemCookie() {
        if (!this.initialized) return Errors.ERROR_HTTP_NOT_INIT;
        if (!this.systemCookiesLoaded) return Errors.ERROR_HTTP_SYSTEM_COOKIE_NOT_LOADED;
        const cookies = this.cookieJar?.cookies ?? [];
        const now = this.cookieTime();
        return this.accessSystemCookies(async (database, active) => {
            const {persistentHttpCookies} = await import('../manager/http_cookies');
            if (!active()) return Errors.ERROR_HTTP_ABORTED;
            await database.replaceAsync([[systemCookieKey, persistentHttpCookies(cookies, now)]], []);
            return active() ? 0 : Errors.ERROR_HTTP_ABORTED;
        });
    }

    private accessSystemCookies(operation: (database: MyStorage, active: () => boolean) => Promise<number>) {
        if (cookieOperations.has(this)) return Errors.ERROR_HTTP_BUSY;
        const storage = this.context.httpCookieStorage;
        if (!storage) return Errors.ERROR_ERRNO_IO_ERROR;
        const token = {};
        cookieOperations.set(this, token);
        const active = () => cookieOperations.get(this) === token;
        return storage.then(database => active() ? operation(database, active) : Errors.ERROR_HTTP_ABORTED)
            .catch(() => active() ? Errors.ERROR_ERRNO_IO_ERROR : Errors.ERROR_HTTP_ABORTED)
            .finally(() => { if (active()) cookieOperations.delete(this); });
    }

    @nativeFunction(0x78A0D3EC, 150)
    @I32 sceHttpEnableKeepAlive(@I32 id: number) { return this.setKeepAlive(id, true); }

    @nativeFunction(0xC7EF2559, 150)
    @I32 sceHttpDisableKeepAlive(@I32 id: number) { return this.setKeepAlive(id, false); }

    private setKeepAlive(id: number, enabled: boolean) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        object.keepAlive = enabled;
        if (!enabled) this.closeIdleSocket(id);
        return 0;
    }

    @nativeFunction(0xF0F46C62, 150)
    @I32 sceHttpSetProxy(@I32 id: number, @I32 enabled: number, @I32 mode: number, @STRING hostname: string | null, @U32 port: number) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        if ((enabled !== 0 && enabled !== 1) || (mode !== 0 && mode !== 1) || port > 0xffff) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const host = hostname ? normalizeProxyHostname(hostname) : '';
        if (host === undefined || (enabled && mode === 1 && (!host || !port))) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        object.proxy = {enabled: enabled !== 0, mode, hostname: host, port};
        this.closeIdleSocket(id);
        return 0;
    }

    @nativeFunction(0xD70D4847, 150)
    @I32 sceHttpGetProxy(@I32 id: number, @PTR enabled: Stream | null, @PTR mode: Stream | null, @PTR hostname: Stream | null,
                        @U32 length: number, @PTR port: Stream | null) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        const configured = object.proxy;
        const selected = this.proxyFor(object);
        if (selected === null) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const endpoint = selected ?? configured;
        const name = endpoint?.hostname ?? '';
        if (!enabled || enabled.available < 4 || !mode || mode.available < 4 || !port || port.available < 2 ||
            !hostname || length < name.length + 1 || hostname.available < length) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        enabled.writeInt32(Number(configured?.enabled ?? false));
        mode.writeInt32(configured?.mode ?? 0);
        hostname.writeStringz(name);
        port.writeUInt16(endpoint?.port ?? 0);
        return 0;
    }

    @nativeFunction(0xCDB0DC58, 300)
    @I32 sceHttpEnableProxyAuth() { return this.setProxyAuth(true); }

    @nativeFunction(0x951D310E, 300)
    @I32 sceHttpDisableProxyAuth() { return this.setProxyAuth(false); }

    private setProxyAuth(enabled: boolean) {
        if (!this.initialized) return Errors.ERROR_HTTP_NOT_INIT;
        this.proxyAuthEnabled = enabled;
        return 0;
    }

    private activeProxyProfile() {
        if (!this.context.netManager?.infrastructureActive) return;
        return this.context.moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl)?.activeProxyProfile;
    }

    private proxyFor(settings: HttpSettings): WlanProxy | null | undefined {
        const proxy = settings.proxy;
        if (!proxy?.enabled) return;
        if (proxy.mode === 1) return proxy;
        const endpoint = this.activeProxyProfile()?.proxy;
        if (!endpoint?.enabled) return;
        const hostname = normalizeProxyHostname(endpoint.hostname);
        if (!hostname || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 0xffff) return null;
        return {...endpoint, hostname};
    }

    private proxyAuthentication(connection: HttpConnection, request: HttpRequest, message: HttpMessage) {
        const settings = connection.proxy;
        const hasGuestHeader = () => message.includePrivateHeaders && request.headers.has('proxy-authorization');
        if (!this.proxyAuthEnabled || !message.proxy || settings?.mode !== 0 || hasGuestHeader()) return;
        const profile = this.activeProxyProfile();
        const lease = this.context.netManager.lan?.lease;
        const username = profile?.proxyCredentials?.username;
        const password = profile?.proxyCredentials?.password;
        if (!lease || !username?.length) return;
        return {
            credentials: {username, password: password ?? new Uint8Array(0)},
            active: () => this.proxyAuthEnabled && connection.proxy === settings && !hasGuestHeader() &&
                this.context.netManager.lan?.lease === lease && this.activeProxyProfile() === profile,
        };
    }

    @nativeFunction(0xC10B6BD9, 150)
    @I32 sceHttpAbortRequest(@I32 id: number) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        request.error = Errors.ERROR_HTTP_ABORTED;
        this.cancel(request);
        return 0;
    }

    private closeSocket(request: HttpRequest, reset: boolean) {
        tlsSessions.get(request)?.dispose();
        tlsSessions.delete(request);
        request.secure = undefined;
        const socket = request.socket;
        request.socket = undefined;
        request.reusableOrigin = undefined;
        request.reusableProxy = undefined;
        if (socket) this.context.netManager?.inet?.closeTcpClient(socket, reset);
    }

    private takeIdleSocket(connectionId: number) {
        const idle = this.idleSockets?.get(connectionId);
        this.idleSockets?.delete(connectionId);
        return idle;
    }

    private closeIdleSocket(connectionId: number) {
        const idle = this.takeIdleSocket(connectionId);
        if (idle) this.context.netManager?.inet?.closeTcpClient(idle.client, false);
    }

    private finishResponse(request: HttpRequest, response: HttpResponse, input: HttpInput) {
        const {socket, reusableOrigin, reusableProxy, connectionId} = request;
        const connection = this.objects.get(connectionId);
        const inet = this.context.netManager?.inet;
        const proxy = connection?.kind === HttpKind.Connection ? this.proxyFor(connection) : undefined;
        if (!socket || !reusableOrigin || connection?.kind !== HttpKind.Connection || !connection.keepAlive ||
            proxy === null || !sameProxy(proxy, reusableProxy) || !response.persistent || input.eof || input.pending.length ||
            !inet?.isTcpClientIdle(socket)) {
            this.closeSocket(request, false);
            return;
        }
        request.socket = undefined;
        request.reusableOrigin = undefined;
        request.reusableProxy = undefined;
        this.closeIdleSocket(connectionId);
        (this.idleSockets ??= new Map()).set(connectionId, {origin: reusableOrigin, proxy: reusableProxy, client: socket});
    }

    private cancel(request: HttpRequest) {
        const operation = operations.get(request);
        if (operation) {
            operation.error = Errors.ERROR_HTTP_ABORTED;
            operation.cancelLookup?.();
            operation.cancelCallback?.();
        }
        this.abortCacheCapture(request);
        this.closeSocket(request, true);
    }

    private abortCacheCapture(request: HttpRequest) {
        const pending = request.cacheCapture;
        pending?.owner.abort(pending.capture);
        request.cacheCapture = undefined;
    }

    private disposeRequest(request: HttpRequest, state?: CpuState) {
        const operation = operations.get(request);
        if (!state && operation) operation.abandonHeader = true;
        this.cancel(request);
        if (request.headerBlock !== undefined) this.context.memoryManager.freeMemoryBlock(request.headerBlock);
        const header = request.guestHeader;
        request.guestHeader = undefined;
        if (state && header) {
            const target = state.getGPR(25);
            state.setGPR(25, header.allocator.free);
            try {
                this.context.interop.execute(state, header.allocator.free, [header.address], header.allocator.gp);
            } finally {
                state.setGPR(25, target);
            }
        }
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

    @nativeFunction(0xC98CBBA7, 150)
    @I32 sceHttpSetResHeaderMaxSize(@I32 id: number, @U32 size: number) {
        const object = this.objects.get(id);
        if (!object) return Errors.ERROR_HTTP_INVALID_ID;
        if (!size || size > maxHttpResponseHeaderSize) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (object.kind === HttpKind.Request) {
            if (operations.has(object)) return Errors.ERROR_HTTP_BUSY;
            if (object.response) return Errors.ERROR_HTTP_AFTER_SEND;
        }
        object.responseHeaderLimit = size;
        return 0;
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
        if (!name || !httpFieldName.test(name) || value === null || !validFieldValue(value) || (mode !== 0 && mode !== 1)) {
            return Errors.ERROR_HTTP_INVALID_PARAMETER;
        }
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
    @I32 sceHttpSendRequest(@I32 id: number, @PTR body: Stream | null, @U32 size: number, @THREAD thread: Thread) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        if (request.error !== undefined) return request.error;
        if (operations.has(request)) return Errors.ERROR_HTTP_BUSY;
        if (request.response) return Errors.ERROR_HTTP_AFTER_SEND;
        if (!methods[request.method]) return Errors.ERROR_HTTP_UNKNOWN_METHOD;
        if (size > (body?.available ?? 0) || request.contentLength.isNegative()) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (![...request.headers.values()].every(values => values.every(validFieldValue))) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const connection = this.objects.get(request.connectionId);
        if (connection?.kind !== HttpKind.Connection) return Errors.ERROR_HTTP_INVALID_ID;
        request.networkErrno = undefined;
        request.networkPspError = undefined;
        request.tlsError = undefined;

        const url = new URL(request.url);
        const proxy = this.proxyFor(connection);
        if (proxy === null) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (url.protocol === 'https:' && !this.https) return Errors.ERROR_HTTP_SSL;
        const hostname = proxy?.hostname ?? url.hostname;
        const network = this.context.netManager;
        const address = resolveNumericHost(hostname);
        const mayUseCache = this.cache && connection.cacheEnabled && request.method !== 1 && !size && url.protocol === 'http:';
        if (!mayUseCache && address === undefined && !network?.lan?.lease) {
            return this.recordNetworkPspError(request, hostname.startsWith('[') ? Errors.ERROR_HTTP_NETWORK : Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER);
        }
        const inet = network?.inet;
        if (!inet || (!mayUseCache && address !== undefined && address >>> 24 !== 127 && !network.lan?.isOnNetwork(address))) {
            return this.recordNetworkPspError(request, Errors.ERROR_HTTP_NETWORK);
        }
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const payload = size ? body!.slice().readBytes(size).slice() : undefined;
        const allocator = this.allocator;
        return this.waitForIo(request, inet, operation => {
            const exchange = {request, inet, thread, operation};
            if (!allocator) return this.exchange(exchange, id, connection, url, payload);
            operation.header = {allocator, address: 0, capacity: 0};
            // Even a cache hit must enter the waiting syscall before running a guest allocator.
            return Promise.resolve().then(() => this.exchange(exchange, id, connection, url, payload)).finally(async () => {
                const header = operation.header;
                if (header?.address && !operation.abandonHeader) {
                    await this.callHeaderAllocator(thread, allocator.free, allocator.gp, [header.address]);
                }
            });
        });
    }

    @nativeFunction(0xD081EC8F, 150)
    @I32 sceHttpGetNetworkErrno(@I32 id: number, @PTR output: Stream | null) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        if (!output || output.available < 4) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        output.writeUInt32(request.networkErrno ?? 0);
        return 0;
    }

    @nativeFunction(0x2255551E, 150)
    @I32 sceHttpGetNetworkPspError(@I32 id: number, @U32 output: number) {
        const object = this.objects.get(id);
        if (!object || object.kind === HttpKind.Template) return Errors.ERROR_HTTP_INVALID_ID;
        const {memory} = this.context;
        if ((output & 3) || !memory.isValidRange(output, 4)) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        memory.writeInt32(output, object.networkPspError ?? 0);
        return 0;
    }

    @nativeFunction(0xAB1540D5, 150)
    @I32 sceHttpsGetSslError(@I32 id: number, @U32 output: number, @U32 detail: number) {
        if (!this.https) return Errors.ERROR_HTTP_NOT_INIT;
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        const {memory} = this.context;
        if (((output | detail) & 3) || !memory.isValidRange(output, 4) || !memory.isValidRange(detail, 4)) {
            return Errors.ERROR_HTTP_INVALID_PARAMETER;
        }
        memory.writeInt32(output, request.tlsError?.code ?? 0);
        memory.writeInt32(detail, request.tlsError?.detail ?? 0);
        return 0;
    }

    @nativeFunction(0x4CC7D78F, 150)
    @I32 sceHttpGetStatusCode(@I32 id: number, @PTR output: Stream | null) {
        const request = this.responseRequest(id);
        if (typeof request === 'number') return request;
        if (!output || output.available < 4) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        output.writeUInt32(request.response!.status);
        return 0;
    }

    @nativeFunction(0x0282A3BD, 150)
    @I32 sceHttpGetContentLength(@I32 id: number, @PTR output: Stream | null) {
        const request = this.responseRequest(id);
        if (typeof request === 'number') return request;
        if (!output || output.available < 8) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const length = request.response!.contentLength;
        if (length === undefined) return Errors.ERROR_HTTP_NO_CONTENT_LENGTH;
        output.writeUInt64(Integer64.fromNumber(length));
        return 0;
    }

    @nativeFunction(0xDB266CCF, 150)
    @I32 sceHttpGetAllHeader(@I32 id: number, @PTR output: Stream | null, @PTR size: Stream | null) {
        const request = this.responseRequest(id);
        if (typeof request === 'number') return request;
        if (!output || output.available < 4 || !size || size.available < 4) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        const {memory, memoryManager} = this.context;
        const raw = request.response!.headers;
        if (request.guestHeader) {
            output.writeUInt32(request.guestHeader.address);
            size.writeUInt32(raw.length + 1);
            return 0;
        }
        let block = request.headerBlock === undefined ? undefined : memoryManager.memoryBlocks.get(request.headerBlock);
        if (!block) {
            const id = memoryManager.allocateMemoryBlock(2, 'SceHttpResponseHeader', MemoryAnchor.Low, raw.length + 1, 0);
            block = memoryManager.memoryBlocks.get(id);
            if (!block) return Errors.ERROR_HTTP_NO_MEMORY;
            request.headerBlock = id;
            memory.getPointerU8Array(block.low, raw.length + 1).set(raw);
            memory.sb(block.low + raw.length, 0);
        }
        output.writeUInt32(block.low);
        size.writeUInt32(raw.length + 1);
        return 0;
    }

    @nativeFunction(0xEDEEB999, 150)
    @I32 sceHttpReadData(@I32 id: number, @PTR output: Stream | null, @U32 size: number, @THREAD thread: Thread) {
        const request = this.responseRequest(id);
        if (typeof request === 'number') return request;
        if (operations.has(request)) return Errors.ERROR_HTTP_BUSY;
        if (size && (!output || output.available < size)) return Errors.ERROR_HTTP_INVALID_PARAMETER;
        if (request.method === 2) return Errors.ERROR_HTTP_READ_BY_HEAD_METHOD;
        const response = request.response!;
        if (!size || response.mode === 'complete') return 0;
        if (request.cached) {
            const input = request.input!;
            const count = Math.min(input.pending.length, size);
            output!.writeBytes(input.pending.subarray(0, count));
            input.pending = input.pending.subarray(count);
            if (!input.pending.length) response.mode = 'complete';
            return count;
        }
        if (!canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const inet = this.context.netManager.inet;
        if (!inet || !request.socket) return Errors.ERROR_HTTP_NETWORK;
        return this.waitForIo(request, inet, async operation => {
            const bytes = await readHttpBody(response, request.input!, size, () => this.receive(request, inet, thread, operation));
            if (operation.error !== undefined) throw operation.error;
            const pending = request.cacheCapture;
            if (pending && !pending.owner.append(pending.capture, bytes, response.mode === 'complete')) request.cacheCapture = undefined;
            if (response.mode === 'complete') this.finishResponse(request, response, request.input!);
            output!.writeBytes(bytes);
            return bytes.length;
        });
    }

    private responseRequest(id: number) {
        const request = this.objects.get(id);
        if (request?.kind !== HttpKind.Request) return Errors.ERROR_HTTP_INVALID_ID;
        return request.error ?? (request.response ? request : Errors.ERROR_HTTP_BEFORE_SEND);
    }

    private recordNetworkPspError(request: HttpRequest, error: number) {
        request.networkPspError = error;
        const connection = this.objects.get(request.connectionId);
        if (connection?.kind === HttpKind.Connection) connection.networkPspError = error;
        return error;
    }

    private callHeaderAllocator(thread: Thread, address: number, gp: number, args: number[]) {
        return new Promise<number>(resolve => {
            thread.beginCallback(address, args, value => resolve(value >>> 0));
            thread.state.GP = gp;
            thread.state.setGPR(25, address);
            thread.readyOrder = thread.manager.nextReadyOrder();
            thread.manager.eventOcurred();
        });
    }

    private async stageResponseHeader({request, thread, operation}: HttpExchange, bytes: Uint8Array) {
        if (operation.error !== undefined) throw operation.error;
        const header = operation.header!;
        const length = bytes.length + 1;
        const {memory} = this.context;
        if (length > header.capacity) {
            const limit = (request.responseHeaderLimit ?? maxHttpResponseHeaderSize) + 1;
            const capacity = Math.min(limit, Math.max(length, header.capacity * 2));
            const {malloc, realloc, gp} = header.allocator;
            const previous = header.address;
            const address = previous ? await this.callHeaderAllocator(thread, realloc, gp, [previous, capacity]) :
                await this.callHeaderAllocator(thread, malloc, gp, [capacity]);
            if (!address) throw Errors.ERROR_HTTP_NO_MEMORY;
            // A non-null realloc result transfers ownership away from the previous block.
            header.address = 0;
            if (!memory.isValidRange(address, capacity)) throw Errors.ERROR_HTTP_NO_MEMORY;
            header.address = address;
            header.capacity = capacity;
            if (operation.error !== undefined) throw operation.error;
        }
        memory.getPointerU8Array(header.address, length).set(bytes);
        memory.sb(header.address + bytes.length, 0);
    }

    private runHttpCallback<T>({thread, operation}: HttpExchange, callback: HttpCallback, argumentCount: number, scratchSize: number,
        prepare: (scratch: number) => number[], finish: (result: number, scratch: number) => T) {
        const {memory} = this.context;
        const argumentSize = Math.max(4, argumentCount) * 4;
        const oldSp = thread.state.SP >>> 0;
        const frame = (oldSp - argumentSize - scratchSize) & ~15;
        const physicalFrame = frame & 0x1fffffff;
        const physicalSp = oldSp & 0x1fffffff;
        const {low, high} = thread.stackPartition;
        if (physicalFrame < (low & 0x1fffffff) || physicalSp > (high & 0x1fffffff) ||
            !memory.isValidRange(frame, argumentSize + scratchSize)) throw Errors.ERROR_HTTP_NO_MEMORY;
        if (operation.error !== undefined) throw operation.error;

        // The suspended sender owns the callback's o32 argument area and temporary strings.
        const scratch = frame + argumentSize;
        memory.memset(frame, 0, argumentSize + scratchSize);
        const args = prepare(scratch);
        for (let index = 4; index < args.length; index++) memory.writeInt32(frame + index * 4, args[index]);
        return new Promise<T | undefined>((resolve, reject) => {
            const cancel = () => resolve(undefined);
            operation.cancelCallback = cancel;
            thread.beginCallback(callback.address, args.slice(0, 4), result => {
                if (operation.cancelCallback === cancel) operation.cancelCallback = undefined;
                try {
                    resolve(operation.error === undefined ? finish(result, scratch) : undefined);
                } catch (error) {
                    reject(error);
                } finally {
                    memory.memset(frame, 0, argumentSize + scratchSize);
                }
            });
            thread.state.SP = frame;
            thread.state.GP = callback.gp;
            thread.readyOrder = thread.manager.nextReadyOrder();
            thread.manager.eventOcurred();
        });
    }

    private credentialsFromCallback(exchange: HttpExchange, id: number, callback: HttpCallback, type: number, realm: string) {
        const {memory} = this.context;
        const size = 12 + 2 * authFieldSize + realm.length + 1;
        return this.runHttpCallback<HttpCredentials | undefined>(exchange, callback, 10, size, scratch => {
            const username = scratch + 12;
            const password = username + authFieldSize;
            const realmAddress = password + authFieldSize;
            memory.getPointerStream(realmAddress, realm.length + 1)!.writeStringz(realm);
            // The sender already has the entity bytes from sceHttpSendRequest.
            return [id, type, realmAddress, username, password, 0, scratch, scratch + 4, scratch + 8, callback.argument];
        }, (result, scratch) => {
            if (result !== 0) return;
            const username = memory.getPointerU8Array(scratch + 12, authFieldSize);
            const password = memory.getPointerU8Array(scratch + 12 + authFieldSize, authFieldSize);
            const usernameEnd = username.indexOf(0);
            const passwordEnd = password.indexOf(0);
            if (usernameEnd < 0 || passwordEnd < 0) return;
            return {username: username.slice(0, usernameEnd), password: password.slice(0, passwordEnd)};
        });
    }

    private redirectFromCallback(exchange: HttpExchange, id: number, callback: HttpCallback, status: number, location: string, method: number) {
        const {memory} = this.context;
        return this.runHttpCallback(exchange, callback, 5, 4 + location.length + 1, scratch => {
            memory.writeInt32(scratch, method);
            memory.getPointerStream(scratch + 4, location.length + 1)!.writeStringz(location);
            return [id, status, scratch, scratch + 4, callback.argument];
        }, (result, scratch) => result === 0 ? memory.readInt32(scratch) : undefined);
    }

    private waitForIo(request: HttpRequest, inet: sceNetInet, work: (operation: HttpOperation) => Promise<number>) {
        const operation: HttpOperation = {};
        operations.set(request, operation);
        const completion = work(operation).then(result => {
            this.recordNetworkPspError(request, 0);
            return result;
        }).catch(error => {
            const tlsError = operation.error === undefined && error instanceof HttpTlsError ? error : undefined;
            const result = operation.error ?? (tlsError ? Errors.ERROR_HTTP_SSL : typeof error === 'number' ? error : Errors.ERROR_HTTP_NETWORK);
            if (tlsError) {
                request.tlsError = {code: tlsError.code, detail: tlsError.detail};
                this.recordNetworkPspError(request, tlsError.code);
            } else if (result === Errors.ERROR_HTTP_NETWORK || result === Errors.ERROR_HTTP_TIMEOUT) {
                const errno = operation.networkErrno ?? 0;
                this.recordNetworkPspError(request, errno > 0 && errno <= 0xffff ? inetErrnoToPspError(errno) : result);
            } else if (result === Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER || result === Errors.ERROR_NET_RESOLVER_INVALID_HOST ||
                result === Errors.ERROR_NET_RESOLVER_TIMEOUT) {
                this.recordNetworkPspError(request, result);
            }
            if (request.response) request.error = result;
            this.abortCacheCapture(request);
            this.closeSocket(request, true);
            return result;
        }).finally(() => {
            request.networkErrno = operation.networkErrno;
            operations.delete(request);
        });
        // The HTTP call parks on the Inet wait owner, so socket completion can advance the exchange without waking the guest early.
        return new WaitingThreadInfo('sceHttp', inet, completion, AcceptCallbacks.NO, Compensate.NO, () => this.cancel(request));
    }

    private async exchange(exchange: HttpExchange, id: number, connection: HttpConnection, initialUrl: URL, payload: Uint8Array | undefined) {
        const {request, inet, operation} = exchange;
        let url = initialUrl;
        let method = request.method;
        let includePrivateHeaders = true;
        for (let hop = 0; hop <= maxRedirects; hop++) {
            const secure = url.protocol === 'https:';
            const trust = secure ? this.https : undefined;
            if (secure && !trust) throw Errors.ERROR_HTTP_SSL;
            request.secure = secure || undefined;
            const cookieHelpers = connection.cookies ? await import('../manager/http_cookies') : undefined;
            if (operation.error !== undefined) throw operation.error;
            const proxy = this.proxyFor(connection);
            if (proxy === null) throw Errors.ERROR_HTTP_INVALID_PARAMETER;
            const keepAlive = !secure && connection.keepAlive && (!proxy || request.version !== 0);
            const cookieHeader = cookieHelpers?.httpCookieHeader(this.cookieJar, url, this.cookieTime());
            const message = {url, method, payload, keepAlive, includePrivateHeaders, cookieHeader, proxy};
            const auth = this.proxyAuthentication(connection, request, message);
            const originCallback = () => request.authCallback === undefined ? connection.authCallback : request.authCallback;
            const originAuth = () => {
                const route = this.proxyFor(connection);
                return includePrivateHeaders && (request.authEnabled ?? connection.authEnabled) === true &&
                    !request.headers.has('authorization') && route !== null && sameProxy(proxy, route);
            };
            const useOriginAuth = originAuth();
            // An authenticated representation must never enter or be served from the public response cache.
            const cache = !secure && !auth && !useOriginAuth && connection.cacheEnabled && method !== 1 &&
                !payload && !url.username && !url.password ? this.cache : undefined;
            const generation = cache?.generation;
            const cacheRequest = cache && makeCacheRequest(request, message);
            const clock = this.context.threadManager.clock.eventMicroseconds / 1000000;
            const cached = cacheRequest && cache?.lookup(cacheRequest, clock);
            if (cached) {
                if (cached.headers.length > (request.responseHeaderLimit ?? maxHttpResponseHeaderSize)) {
                    throw Errors.ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER;
                }
                if (operation.header) await this.stageResponseHeader(exchange, cached.headers);
                if (operation.error !== undefined) throw operation.error;
                const length = cached.body.length;
                const body = method === 2 ? new Uint8Array(0) : cached.body;
                request.cached = true;
                request.input = {pending: body, eof: true};
                request.response = {
                    status: 200, headers: cached.headers, contentLength: length, persistent: false,
                    mode: body.length ? 'fixed' : 'complete', remaining: body.length, chunkEndPending: false,
                };
                request.guestHeader = operation.header;
                operation.header = undefined;
                return 0;
            }
            const idle = this.takeIdleSocket(request.connectionId);
            let client: InetTcpClient | undefined;
            if (idle) {
                if (keepAlive && idle.origin === url.origin && sameProxy(idle.proxy, proxy) && inet.isTcpClientIdle(idle.client)) client = idle.client;
                else inet.closeTcpClient(idle.client, false);
            }
            let result;
            try {
                result = await this.sendMessage(exchange, message, client, undefined, trust);
            } catch (error) {
                // GET and HEAD may retry once when a cached connection has gone away before the response.
                if (!client || method === 1 || error !== Errors.ERROR_HTTP_NETWORK || operation.error !== undefined) throw error;
                this.closeSocket(request, true);
                operation.networkErrno = undefined;
                result = await this.sendMessage(exchange, message);
            }
            if (operation.error !== undefined) throw operation.error;
            let peer = request.socket?.socket.peer;
            let proxyAuth: HttpAuthentication | undefined;
            if (auth?.active() && peer && peer.port === proxy?.port && (!secure || result.proxyConnectRejected) && result.response.status === 407) {
                const challenge = selectHttpChallenge(result.response, 'proxy-authenticate');
                const authorization = challenge && await makeHttpAuthorization(challenge, auth.credentials,
                    secure ? 'CONNECT' : methods[method], secure ? tunnelAuthority(url) : requestTarget(url, proxy), secure ? undefined : payload);
                if (operation.error !== undefined) throw operation.error;
                if (authorization && auth.active()) {
                    proxyAuth = {authorization, active: auth.active};
                    this.closeSocket(request, result.response.mode !== 'complete');
                    request.secure = secure || undefined;
                    operation.networkErrno = undefined;
                    // Retry the challenged TCP peer without another hostname lookup.
                    result = await this.sendMessage(exchange, message, undefined, {proxyAuth, ip: peer.ip}, trust);
                    peer = request.socket?.socket.peer;
                }
            }
            if (result.proxyConnectRejected) throw new HttpTlsError(Errors.ERROR_HTTPS_PROXY_ERROR);
            if (peer && result.response.status === 401 && useOriginAuth && originAuth()) {
                const challenge = selectHttpChallenge(result.response, 'www-authenticate');
                const callback = originCallback();
                const credentials = challenge && (callback ?
                    await this.credentialsFromCallback(exchange, id, callback, challenge.type, challenge.realm) : httpUrlCredentials(url));
                if (operation.error !== undefined) throw operation.error;
                const active = () => originAuth() && originCallback() === callback && (!trust || this.https === trust);
                const authorization = challenge && credentials && active() && await makeHttpAuthorization(challenge, credentials,
                    methods[method], requestTarget(url, secure ? undefined : proxy), payload);
                if (operation.error !== undefined) throw operation.error;
                if (authorization && active()) {
                    this.closeSocket(request, result.response.mode !== 'complete');
                    request.secure = secure || undefined;
                    operation.networkErrno = undefined;
                    result = await this.sendMessage(exchange, message, undefined, {ip: peer.ip, proxyAuth, originAuth: {authorization, active}}, trust);
                    if (result.proxyConnectRejected) throw new HttpTlsError(Errors.ERROR_HTTPS_PROXY_ERROR);
                }
            }
            const {response, input} = result;
            if (operation.error !== undefined) throw operation.error;
            if (method === 1 && response.status < 400) this.invalidateCache(url, response);
            if (connection.cookies && cookieHelpers && response.setCookies?.length && !(proxy && response.status === 407)) {
                this.cookieJar = cookieHelpers.receiveHttpCookies(this.cookieJar, url, response.setCookies, this.cookieTime());
            }
            let next: URL | undefined;
            let nextMethod = method;
            if (connection.redirect && redirectStatuses.has(response.status) && response.location) {
                next = parseHttpUrl(response.location, url.href);
                if (!next) throw Errors.ERROR_HTTP_INVALID_URL;
                if (method === 1 && (response.status === 301 || response.status === 302 || response.status === 303)) nextMethod = 0;
                const callback = request.redirectCallback === undefined ? connection.redirectCallback : request.redirectCallback;
                if (callback) {
                    const selected = await this.redirectFromCallback(exchange, id, callback, response.status, response.location, nextMethod);
                    if (operation.error !== undefined) throw operation.error;
                    if (selected === undefined) next = undefined;
                    else if (!methods[selected]) throw Errors.ERROR_HTTP_UNKNOWN_METHOD;
                    else nextMethod = selected;
                }
            }
            if (!next) {
                request.input = input;
                request.response = response;
                request.guestHeader = operation.header;
                operation.header = undefined;
                if (method === 0 && cacheRequest && cache && this.cache === cache &&
                    cache.generation === generation && connection.cacheEnabled) {
                    const receivedAt = this.context.threadManager.clock.eventMicroseconds / 1000000;
                    const capture = cache.begin(cacheRequest, response, receivedAt, this.cookieTime().getTime() / 1000);
                    if (capture) {
                        if (response.mode === 'complete') cache.append(capture, new Uint8Array(0), true);
                        else request.cacheCapture = {owner: cache, capture};
                    }
                }
                if (response.mode === 'complete') this.finishResponse(request, response, input);
                return 0;
            }
            if (response.mode === 'complete') this.finishResponse(request, response, input);
            else this.closeSocket(request, false);
            if (next.origin !== url.origin) includePrivateHeaders = false;
            method = nextMethod;
            if (method !== 1) payload = undefined;
            url = next;
        }
        throw Errors.ERROR_HTTP_BAD_RESPONSE;
    }

    private invalidateCache(url: URL, response: HttpResponse) {
        if (!this.cache) return;
        this.cache.invalidate(cacheUrl(url));
        const {fields} = httpHeaderFields(response.headers);
        for (const name of ['location', 'content-location']) {
            for (const value of fields.get(name) ?? []) {
                const target = parseHttpUrl(value, url.href);
                if (target?.origin === url.origin) this.cache.invalidate(cacheUrl(target));
            }
        }
    }

    private async sendMessage(exchange: HttpExchange, message: HttpMessage, client?: InetTcpClient,
        retry?: HttpRetry, trust?: HttpTrust): Promise<HttpMessageResult> {
        const {request, inet, thread, operation} = exchange;
        const {url, method, payload, keepAlive, proxy} = message;
        const sendTimeout = request.sendTimeout || defaultSendTimeout;
        const receiveTimeout = request.recvTimeout || defaultReceiveTimeout;
        request.reusableOrigin = keepAlive ? url.origin : undefined;
        request.reusableProxy = keepAlive ? proxy : undefined;
        if (client) {
            request.socket = client;
            inet.setTcpClientTimeouts(client, sendTimeout, receiveTimeout);
        } else {
            const ip = retry?.ip ?? await this.resolveHost(request, proxy?.hostname ?? url.hostname, thread, operation);
            if (operation.error !== undefined) throw operation.error;
            client = inet.openTcpClient(thread, sendTimeout, receiveTimeout);
            if (!client) {
                operation.networkErrno = inet.sceNetInetGetErrno(thread);
                throw Errors.ERROR_HTTP_NETWORK;
            }
            request.socket = client;
            const timeout = request.connectTimeout || defaultConnectTimeout;
            const deadline = thread.manager.clock.microseconds + timeout;
            const port = proxy?.port ?? (url.port ? Number(url.port) : trust ? 443 : 80);
            await this.socketResult(inet.connectTcpClient(client, ip, port, timeout, thread), inet, thread, operation, deadline);
        }
        if ((retry?.proxyAuth && !retry.proxyAuth.active()) || (retry?.originAuth && !retry.originAuth.active())) throw Errors.ERROR_HTTP_ABORTED;
        if (trust) {
            let pending: Uint8Array | undefined;
            if (proxy) {
                const tunnel = await this.connectTunnel(exchange, message, client, retry?.proxyAuth);
                if (tunnel.proxyConnectRejected) return tunnel;
                pending = tunnel.input.pending;
            }
            const credentials = trust.identity && message.includePrivateHeaders ? await this.clientCredentials(trust.identity, operation) : undefined;
            const session = await HttpTlsSession.create(url.hostname, trust.certificates, credentials);
            if (operation.error !== undefined) {
                session.dispose();
                throw operation.error;
            }
            tlsSessions.set(request, session);
            const transport = this.tlsTransport(exchange, client, pending);
            await session.handshake(transport);
            if (retry?.originAuth && !retry.originAuth.active()) throw Errors.ERROR_HTTP_ABORTED;
            await session.write(encodeRequest(request, {...message, proxy: undefined}, retry), transport);
            if (payload?.length) await session.write(payload, transport);
        } else {
            await this.send(client, Stream.fromUint8Array(encodeRequest(request, message, retry)), inet, thread, operation);
            if (payload?.length) await this.send(client, Stream.fromUint8Array(payload), inet, thread, operation);
        }

        const input: HttpInput = {pending: new Uint8Array(0), eof: false};
        let receivedBytes = false;
        try {
            const response = await readHttpResponse(input, method === 2, async () => {
                const bytes = await this.receive(request, inet, thread, operation);
                receivedBytes ||= bytes.length > 0;
                return bytes;
            }, {
                headerLimit: request.responseHeaderLimit,
                stageHeader: operation.header && (bytes => this.stageResponseHeader(exchange, bytes)),
            });
            return {response, input};
        } catch (error) {
            if (error === Errors.ERROR_HTTP_BAD_RESPONSE && !receivedBytes && input.eof) throw Errors.ERROR_HTTP_NETWORK;
            throw error;
        }
    }

    private async connectTunnel({request, inet, thread, operation}: HttpExchange, message: HttpMessage, client: InetTcpClient,
        proxyAuth?: HttpAuthentication): Promise<HttpMessageResult> {
        const authority = tunnelAuthority(message.url);
        let header = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n`;
        if (message.includePrivateHeaders) {
            for (const value of request.headers.get('proxy-authorization') ?? []) header += `Proxy-Authorization: ${value}\r\n`;
        }
        if (proxyAuth) header += `Proxy-Authorization: ${proxyAuth.authorization()}\r\n`;
        await this.send(client, Stream.fromUint8Array(Uint8Array.from(header + '\r\n', char => char.charCodeAt(0))), inet, thread, operation);
        const input: HttpInput = {pending: new Uint8Array(0), eof: false};
        try {
            const response = await readHttpResponse(input, false, () => this.receiveTcp(request, inet, thread, operation), {connect: true});
            return {response, input, proxyConnectRejected: response.status < 200 || response.status >= 300};
        } catch (error) {
            if (error === Errors.ERROR_HTTP_BAD_RESPONSE || error === Errors.ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER) {
                throw new HttpTlsError(Errors.ERROR_HTTPS_PROXY_ERROR);
            }
            throw error;
        }
    }

    private async resolveHost(request: HttpRequest, hostname: string, thread: Thread, operation: HttpOperation) {
        const address = resolveNumericHost(hostname);
        if (address !== undefined) return address;
        const lan = this.context.netManager.lan;
        if (!lan?.lease) throw Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
        const resolver = this.context.moduleManager.getByName('sceNetResolver').getInstance(sceNetResolver)!;
        const servers = resolver.manualServers(lan);
        if (servers?.length === 0) throw Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
        const timeout = request.resolveTimeout || defaultResolveTimeout;
        const retries = Math.max(0, Math.min(20, request.resolveRetry ?? 0));
        const clock = thread.manager.clock;
        for (let attempt = 0; attempt <= (servers ? 0 : retries); attempt++) {
            const result = await new Promise<string | null | undefined>(resolve => {
                let cancelTimer: (() => void) | undefined;
                const receive = (value?: string | null) => {
                    cancelTimer?.();
                    resolve(value);
                };
                const cancelLookup = servers ? resolver.lookupManual(lan, servers, hostname, false, clock, timeout, retries, receive) :
                    lan.lookup(hostname, false, receive);
                if (!servers) cancelTimer = clock.schedule(timeout, () => {
                    cancelLookup();
                    resolve(undefined);
                });
                operation.cancelLookup = () => {
                    cancelLookup();
                    cancelTimer?.();
                    resolve(undefined);
                };
            });
            operation.cancelLookup = undefined;
            if (operation.error !== undefined) throw operation.error;
            if (result === undefined) {
                if (!lan.lease) throw Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
                continue;
            }
            const resolved = result ? resolveNumericHost(result) : undefined;
            if (resolved === undefined) throw Errors.ERROR_NET_RESOLVER_INVALID_HOST;
            if (!lan.isOnNetwork(resolved)) throw Errors.ERROR_HTTP_NETWORK;
            return resolved;
        }
        throw Errors.ERROR_NET_RESOLVER_TIMEOUT;
    }

    private async send(client: InetTcpClient, bytes: Stream, inet: sceNetInet, thread: Thread, operation: HttpOperation) {
        while (bytes.available) {
            const count = await this.socketResult(inet.writeTcpClient(client, bytes.slice(), thread), inet, thread, operation);
            if (!count) throw Errors.ERROR_HTTP_NETWORK;
            bytes.skip(count);
        }
    }

    private tlsTransport({request, inet, thread, operation}: HttpExchange, client: InetTcpClient, pending?: Uint8Array) {
        return {
            send: (bytes: Uint8Array) => this.send(client, Stream.fromUint8Array(bytes), inet, thread, operation),
            receive: async () => {
                if (!pending?.length) return this.receiveTcp(request, inet, thread, operation);
                const bytes = pending;
                pending = undefined;
                return bytes;
            },
        };
    }

    private async receive(request: HttpRequest, inet: sceNetInet, thread: Thread, operation: HttpOperation) {
        if (!request.secure) return this.receiveTcp(request, inet, thread, operation);
        const session = tlsSessions.get(request);
        if (operation.error !== undefined || !session || !request.socket) throw operation.error ?? Errors.ERROR_HTTP_SSL;
        return session.read(this.tlsTransport({request, inet, thread, operation}, request.socket));
    }

    private async receiveTcp(request: HttpRequest, inet: sceNetInet, thread: Thread, operation: HttpOperation) {
        if (operation.error !== undefined || !request.socket) throw operation.error ?? Errors.ERROR_HTTP_NETWORK;
        const packet = Stream.fromSize(4096);
        const count = await this.socketResult(inet.readTcpClient(request.socket, packet, thread), inet, thread, operation);
        return packet.sliceWithLength(0, count).toUInt8Array();
    }

    private async socketResult(result: SocketResult, inet: sceNetInet, thread: Thread, operation: HttpOperation, deadline = Infinity) {
        const value = typeof result === 'number' ? result : await result.promise;
        if (operation.error !== undefined) throw operation.error;
        if (value < 0) {
            operation.networkErrno = inet.sceNetInetGetErrno(thread);
            const timeout = inet.tcpClientTimedOut(thread) || thread.manager.clock.microseconds >= deadline;
            throw timeout ? Errors.ERROR_HTTP_TIMEOUT : Errors.ERROR_HTTP_NETWORK;
        }
        return value;
    }

    private allocate(object: HttpObject) {
        let id = object.kind + 1;
        while (id - object.kind < 0x1000000 && this.objects.has(id)) id++;
        if (id - object.kind >= 0x1000000) return Errors.ERROR_HTTP_NO_MEMORY;
        this.objects.set(id, object);
        return id;
    }
}

function parseHttpUrl(address: string | null, base?: string) {
    if (!address) return undefined;
    try {
        const url = new URL(address, base);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
    } catch {
        return undefined;
    }
}

function tlsFilePath(pointer: Stream | null) {
    if (!pointer) return undefined;
    const path = pointer.readStringz(1024);
    return path && pointer.position === path.length + 1 ? path : null;
}

function resolveNumericHost(host: string) {
    if (host === 'localhost') return 0x7f000001;
    const ip = parseIPv4(host, true);
    if (ip === undefined) return;
    const bytes = Stream.fromSize(4).writeUInt32(ip);
    return bytes.sliceWithLength(0, 4).readUInt32BE();
}

function validFieldValue(value: string) { return !/[\x00-\x08\x0a-\x1f\x7f\u0100-\uffff]/.test(value); }

function canWait(thread: Thread) { return !thread.state.insideInterrupt && thread.state.IC && thread.manager.dispatchEnabled; }

function sameProxy(first: WlanProxy | undefined, second: WlanProxy | undefined) {
    return first?.hostname === second?.hostname && first?.port === second?.port;
}

function cacheUrl(url: URL) { return url.origin + url.pathname + url.search; }

function requestTarget(url: URL, proxy?: WlanProxy) {
    return (proxy ? url.origin : '') + url.pathname + url.search;
}

function tunnelAuthority(url: URL) { return url.hostname + ':' + (url.port || '443'); }

function makeCacheRequest(request: HttpRequest, message: HttpMessage): HttpCacheRequest {
    const {url, proxy, cookieHeader, includePrivateHeaders, keepAlive} = message;
    const headers = new Map(request.headers);
    for (const name of reservedHeaders) headers.delete(name);
    if (!includePrivateHeaders) for (const name of privateHeaders) headers.delete(name);
    if (!proxy) headers.delete('proxy-authorization');
    if (cookieHeader && !headers.has('cookie')) headers.set('cookie', [cookieHeader]);
    headers.set('host', [url.host]);
    headers.set('connection', [keepAlive ? 'keep-alive' : 'close']);
    const route = proxy ? JSON.stringify([proxy.hostname, proxy.port]) : '';
    return {url: cacheUrl(url), route, headers};
}

function encodeRequest(request: HttpRequest, {url, method, payload, keepAlive, includePrivateHeaders, cookieHeader, proxy}: HttpMessage,
    retry?: HttpRetry) {
    const version = request.version === 0 ? '1.0' : '1.1';
    const connection = keepAlive ? 'keep-alive' : 'close';
    const target = requestTarget(url, proxy);
    let header = `${methods[method]} ${target} HTTP/${version}\r\nHost: ${url.host}\r\nConnection: ${connection}\r\n`;
    for (const [name, values] of request.headers) {
        if (reservedHeaders.has(name) || (!includePrivateHeaders && privateHeaders.has(name))) continue;
        if (!proxy && name === 'proxy-authorization') continue;
        for (const value of values) header += `${name}: ${value}\r\n`;
    }
    if (cookieHeader && validFieldValue(cookieHeader) && (!includePrivateHeaders || !request.headers.has('cookie'))) {
        header += `Cookie: ${cookieHeader}\r\n`;
    }
    if (proxy && retry?.proxyAuth) header += `Proxy-Authorization: ${retry.proxyAuth.authorization()}\r\n`;
    if (retry?.originAuth) header += `Authorization: ${retry.originAuth.authorization()}\r\n`;
    const size = payload?.length ?? 0;
    if (size || method === 1) header += `Content-Length: ${size}\r\n`;
    header += '\r\n';
    return Uint8Array.from(header, char => char.charCodeAt(0));
}
