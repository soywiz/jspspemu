import type {TlsEngineModule} from '@ai-ecoverse/wasm-tls-engine';
import {SceKernelErrors as Errors} from '../SceKernelErrors';

const enginePackage = '@ai-ecoverse/wasm-tls-engine';
const wasmFile = 'slicc-tls-engine.wasm';
const rootsFile = 'roots.der';
const bufferSize = 4096;

let enginePromise: Promise<TlsEngineModule> | undefined;
let defaultRoots: Promise<Uint8Array> | undefined;

function browserAsset(file: string) {
    const url = new URL('data/tls/' + file, globalThis.location.href);
    const revision = new URL(globalThis.location.href).searchParams.get('v');
    if (revision) url.searchParams.set('v', revision);
    return url.href;
}

async function loadAsset(file: string) {
    if (typeof XMLHttpRequest !== 'undefined') {
        const response = await fetch(browserAsset(file));
        if (!response.ok) throw Errors.ERROR_HTTP_SSL;
        return new Uint8Array(await response.arrayBuffer());
    }

    const filesystem = 'node:fs/promises';
    const {readFile} = await import(filesystem) as typeof import('fs').promises;
    return readFile(require.resolve(enginePackage + '/' + file, {paths: [__dirname, process.cwd()]}));
}

async function loadEngine() {
    if (typeof XMLHttpRequest === 'undefined' && !globalThis.crypto?.getRandomValues) {
        const nodeCrypto = 'node:crypto';
        const {webcrypto} = await import(nodeCrypto);
        // Node 18 exposes Web Crypto through the built-in module.
        Object.defineProperty(globalThis, 'crypto', {configurable: true, writable: true, value: webcrypto});
    }
    const entry = typeof XMLHttpRequest === 'undefined' ? enginePackage : browserAsset('slicc-tls-engine.mjs');
    const [factory, wasmBinary] = await Promise.all([
        import(entry) as Promise<typeof import('@ai-ecoverse/wasm-tls-engine')>,
        loadAsset(wasmFile),
    ]);
    return factory.default({wasmBinary});
}

function engine() {
    return enginePromise ??= loadEngine().catch(() => {
        enginePromise = undefined;
        throw Errors.ERROR_HTTP_SSL;
    });
}

function roots() {
    return defaultRoots ??= loadAsset(rootsFile).catch(() => {
        defaultRoots = undefined;
        throw Errors.ERROR_HTTP_SSL;
    });
}

function withTlsBytes<T>(wasm: TlsEngineModule, bytes: Uint8Array, use: (pointer: number) => T, wipe = false) {
    const pointer = wasm._malloc(bytes.length);
    if (!pointer) throw Errors.ERROR_HTTP_NO_MEMORY;
    try {
        wasm.HEAPU8.set(bytes, pointer);
        return use(pointer);
    } finally {
        if (wipe) wasm.HEAPU8.fill(0, pointer, pointer + bytes.length);
        wasm._free(pointer);
    }
}

function createTrustStore(wasm: TlsEngineModule, certificates: Uint8Array | Uint8Array[]) {
    const store = wasm._tls_ca_new();
    if (!store) throw Errors.ERROR_HTTP_NO_MEMORY;
    try {
        if (Array.isArray(certificates)) {
            for (const certificate of certificates) {
                const result = withTlsBytes(wasm, certificate, pointer => wasm._tls_ca_add_der(store, pointer, certificate.length));
                if (result !== 0) throw Errors.ERROR_HTTP_SSL;
            }
        } else {
            const count = withTlsBytes(wasm, certificates, pointer => wasm._tls_ca_add_bundle(store, pointer, certificates.length));
            if (count < 1) throw Errors.ERROR_HTTP_SSL;
        }
        return store;
    } catch (error) {
        wasm._tls_ca_free(store);
        throw error;
    }
}

export async function validateHttpTrust(certificates?: Uint8Array[]) {
    const [wasm, trusted] = await Promise.all([engine(), certificates ?? roots()]);
    wasm._tls_ca_free(createTrustStore(wasm, trusted));
}

export function decodeHttpCertificates(bytes: Uint8Array) {
    if (bytes[0] === 0x30) return [bytes];
    const pem = new TextDecoder().decode(bytes);
    const certificates: Uint8Array[] = [];
    const remainder = pem.replace(/-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/g, (_, contents: string) => {
        const decoded = atob(contents.replace(/\s/g, ''));
        const certificate = new Uint8Array(decoded.length);
        for (let index = 0; index < decoded.length; index++) certificate[index] = decoded.charCodeAt(index);
        certificates.push(certificate);
        return '';
    });
    if (!certificates.length || remainder.trim()) throw Errors.ERROR_HTTP_SSL;
    return certificates;
}

interface TlsTransport {
    send(ciphertext: Uint8Array): Promise<void>;
    receive(): Promise<Uint8Array>;
}

export interface TlsClientCredentials {
    chain: Uint8Array;
    key: Uint8Array;
}

function withTlsCredentials<T>(wasm: TlsEngineModule, {chain, key}: TlsClientCredentials,
    use: (chainPointer: number, chainSize: number, keyPointer: number, keySize: number) => T) {
    return withTlsBytes(wasm, chain, chainPointer =>
        withTlsBytes(wasm, key, keyPointer => use(chainPointer, chain.length, keyPointer, key.length), true));
}

export class HttpTlsError extends Error {
    constructor(readonly code: number, readonly detail = 0) { super('HTTPS connection failed'); }

    static invalidCertificate() {
        return new HttpTlsError(Errors.ERROR_HTTPS_CERT_ERROR, HttpsDetail.InvalidCertificate);
    }
}

// Mbed TLS X.509 verification flags reported by tls_verify_result.
const enum CertificateFailure {
    Expired = 0x01,
    Identity = 0x04,
    Untrusted = 0x08,
    NotYetValid = 0x0200,
}

const enum HttpsDetail {
    Internal = 0x01,
    InvalidCertificate = 0x02,
    Identity = 0x04,
    Expired = 0x08,
    NotYetValid = 0x10,
    Untrusted = 0x20,
}

export async function validateHttpClientCredentials(credentials: TlsClientCredentials) {
    const wasm = await engine();
    const leaf = withTlsCredentials(wasm, credentials, (chain, chainSize, key, keySize) =>
        wasm._tls_leaf_import(chain, chainSize, key, keySize, 0, 0));
    if (!leaf) throw HttpTlsError.invalidCertificate();
    wasm._tls_leaf_free(leaf);
}

function handshakeError(flags: number) {
    if (flags <= 0) return new HttpTlsError(Errors.ERROR_HTTPS_HANDSHAKE_ERROR, HttpsDetail.Internal);
    let detail = 0;
    if (flags & CertificateFailure.Identity) detail |= HttpsDetail.Identity;
    if (flags & CertificateFailure.Expired) detail |= HttpsDetail.Expired;
    if (flags & CertificateFailure.NotYetValid) detail |= HttpsDetail.NotYetValid;
    if (flags & CertificateFailure.Untrusted) detail |= HttpsDetail.Untrusted;
    if (flags & ~(CertificateFailure.Identity | CertificateFailure.Expired | CertificateFailure.NotYetValid | CertificateFailure.Untrusted)) {
        detail |= HttpsDetail.InvalidCertificate;
    }
    return new HttpTlsError(Errors.ERROR_HTTPS_CERT_ERROR, detail);
}

export class HttpTlsSession {
    private encrypted: Uint8Array = new Uint8Array(0);

    private constructor(private wasm: TlsEngineModule, private session: number, private buffer: number) {}

    static async create(hostname: string, certificates?: Uint8Array[], credentials?: TlsClientCredentials) {
        const [wasm, trusted] = await Promise.all([engine(), certificates ?? roots()]);
        const store = createTrustStore(wasm, trusted);
        try {
            const name = new TextEncoder().encode(hostname);
            const session = withTlsBytes(wasm, name, pointer => wasm._tls_client_new_name(store, pointer, name.length, 0, 0, 0));
            if (!session) throw Errors.ERROR_HTTP_SSL;
            try {
                if (credentials) {
                    const result = withTlsCredentials(wasm, credentials, (chain, chainSize, key, keySize) =>
                        wasm._tls_client_cert(session, chain, chainSize, key, keySize, 0, 0));
                    if (result !== 0) throw HttpTlsError.invalidCertificate();
                }
                const buffer = wasm._malloc(bufferSize);
                if (!buffer) throw Errors.ERROR_HTTP_NO_MEMORY;
                return new HttpTlsSession(wasm, session, buffer);
            } catch (error) {
                wasm._tls_session_free(session);
                throw error;
            }
        } finally {
            wasm._tls_ca_free(store);
        }
    }

    async handshake(transport: TlsTransport) {
        for (;;) {
            const {wasm, session} = this.active();
            const result = wasm._tls_handshake(session);
            if (result < 0) throw handshakeError(wasm._tls_verify_result(session));
            await this.flush(transport);
            if (result === 1) {
                const flags = wasm._tls_verify_result(this.active().session);
                if (flags !== 0) throw handshakeError(flags);
                return;
            }
            await this.fill(transport);
        }
    }

    async write(bytes: Uint8Array, transport: TlsTransport) {
        let offset = 0;
        while (offset < bytes.length) {
            const {wasm, session, buffer} = this.active();
            const chunk = bytes.subarray(offset, offset + bufferSize);
            wasm.HEAPU8.set(chunk, buffer);
            const count = wasm._tls_write(session, buffer, chunk.length);
            if (count < 0) throw new HttpTlsError(Errors.ERROR_HTTPS_IO_ERROR);
            const sent = await this.flush(transport);
            if (!count && !sent) throw new HttpTlsError(Errors.ERROR_HTTPS_IO_ERROR);
            offset += count;
        }
    }

    async read(transport: TlsTransport) {
        for (;;) {
            const {wasm, session, buffer} = this.active();
            const count = wasm._tls_read(session, buffer, bufferSize);
            const bytes = count > 0 ? wasm.HEAPU8.slice(buffer, buffer + count) : undefined;
            if (count < -1) throw new HttpTlsError(Errors.ERROR_HTTPS_IO_ERROR);
            await this.flush(transport);
            if (bytes) return bytes;
            if (count === -1) return new Uint8Array(0);
            await this.fill(transport);
        }
    }

    dispose() {
        if (!this.session) return;
        this.wasm._tls_session_free(this.session);
        this.wasm._free(this.buffer);
        this.session = 0;
    }

    private active() {
        if (!this.session) throw Errors.ERROR_HTTP_SSL;
        return this;
    }

    private async flush(transport: TlsTransport) {
        let sent = false;
        for (;;) {
            const {wasm, session, buffer} = this.active();
            if (!wasm._tls_out_size(session)) return sent;
            const count = wasm._tls_out_take(session, buffer, bufferSize);
            if (count <= 0) throw new HttpTlsError(Errors.ERROR_HTTPS_INTERNAL_ERROR, HttpsDetail.Internal);
            await transport.send(wasm.HEAPU8.slice(buffer, buffer + count));
            sent = true;
        }
    }

    private async fill(transport: TlsTransport) {
        const encrypted = this.encrypted.length ? this.encrypted : await transport.receive();
        const {wasm, session, buffer} = this.active();
        const length = Math.min(encrypted.length, bufferSize, wasm._tls_in_room(session));
        if (!length) throw new HttpTlsError(Errors.ERROR_HTTPS_IO_ERROR);
        wasm.HEAPU8.set(encrypted.subarray(0, length), buffer);
        const taken = wasm._tls_feed(session, buffer, length);
        if (taken <= 0) throw new HttpTlsError(Errors.ERROR_HTTPS_IO_ERROR);
        this.encrypted = encrypted.subarray(taken);
    }
}
