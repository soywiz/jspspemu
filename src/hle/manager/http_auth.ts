import {md5} from '@noble/hashes/legacy.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {Stream} from '../../global/stream';
import {httpFieldName, httpHeaderFields, type HttpResponse} from './http_response';

export interface HttpCredentials {
    username: Uint8Array;
    password: Uint8Array;
}

interface BasicChallenge {
    type: 0;
    realm: string;
}

interface DigestChallenge {
    type: 1;
    realm: string;
    nonce: string;
    algorithm: 'MD5' | 'MD5-sess';
    qop?: 'auth' | 'auth-int';
    opaque?: string;
}

type HttpChallenge = BasicChallenge | DigestChallenge;

const authParameter = /^([^\s=]+)[ \t]*=[ \t]*("(?:[^"\\]|\\.)*"|[^\s,]+)$/;

function* authChallenges(header: string) {
    let challenge: {scheme: string; fields: Map<string, string>; invalid: boolean} | undefined;
    // A quoted value can contain commas. A bare name=value continues the current challenge.
    const parts = /(?:[^",]|"(?:[^"\\]|\\.)*")+(?:,|$)|,/gy;
    let parsedLength = 0;
    for (let part = parts.exec(header); part; part = parts.exec(header)) {
        parsedLength = parts.lastIndex;
        const field = part[0].replace(/,$/, '').trim();
        if (!field) continue;
        let param = authParameter.exec(field);
        if (!param) {
            const start = /^([^\s]+)(?:[ \t]+(.+))?$/.exec(field);
            if (!start || !httpFieldName.test(start[1]) || start[2]?.startsWith('=')) {
                if (challenge) challenge.invalid = true;
                continue;
            }
            if (challenge && !challenge.invalid) yield challenge;
            param = start[2] ? authParameter.exec(start[2]) : null;
            challenge = {scheme: start[1].toLowerCase(), fields: new Map(), invalid: !!start[2] && !param};
        }
        if (!challenge || !param) continue;
        const key = param[1].toLowerCase();
        const raw = param[2];
        const value = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
        if (!httpFieldName.test(key) || challenge.fields.has(key) || /[\x00-\x1f\x7f]/.test(value) ||
            (!raw.startsWith('"') && !httpFieldName.test(value))) challenge.invalid = true;
        challenge.fields.set(key, value);
    }
    if (challenge && !challenge.invalid && parsedLength === header.length) yield challenge;
}

export function selectHttpChallenge(response: HttpResponse, header: string): HttpChallenge | undefined {
    let basic: BasicChallenge | undefined;
    for (const value of httpHeaderFields(response.headers).fields.get(header) ?? []) {
        for (const {scheme, fields} of authChallenges(value)) {
            const realm = fields.get('realm');
            if (realm === undefined) continue;
            if (scheme === 'basic') {
                basic ??= {type: 0, realm};
                continue;
            }
            if (scheme !== 'digest') continue;
            const nonce = fields.get('nonce');
            const algorithm = (fields.get('algorithm') ?? 'MD5').toLowerCase();
            const offered = fields.get('qop')?.toLowerCase().split(',').map(value => value.trim());
            const qop = offered?.includes('auth') ? 'auth' : offered?.includes('auth-int') ? 'auth-int' : undefined;
            if (!nonce || (algorithm !== 'md5' && algorithm !== 'md5-sess') ||
                (!qop && (offered || algorithm === 'md5-sess')) || fields.get('userhash')?.toLowerCase() === 'true') continue;
            return {type: 1, realm, nonce, algorithm: algorithm === 'md5' ? 'MD5' : 'MD5-sess', qop, opaque: fields.get('opaque')};
        }
    }
    return basic;
}

export function httpUrlCredentials(url: URL): HttpCredentials | undefined {
    if (!url.username && !url.password) return;
    try {
        const encoder = new TextEncoder();
        return {username: encoder.encode(decodeURIComponent(url.username)), password: encoder.encode(decodeURIComponent(url.password))};
    } catch {
        return;
    }
}

const bytes = (value: string) => Uint8Array.from(value, char => char.charCodeAt(0));
const digest = (value: string) => bytesToHex(md5(bytes(value)));
const quote = (value: string) => '"' + value.replace(/["\\]/g, '\\$&') + '"';

async function digestClientNonce() {
    if (globalThis.crypto) return bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    const nodeCrypto = 'node:crypto';
    const {randomBytes} = await import(nodeCrypto) as typeof import('node:crypto');
    return bytesToHex(randomBytes(16));
}

export async function makeHttpAuthorization(challenge: HttpChallenge, {username, password}: HttpCredentials,
    method: string, target: string, body?: Uint8Array): Promise<(() => string) | undefined> {
    const isControl = (byte: number) => byte < 0x20 || byte === 0x7f;
    if (username.includes(0x3a) || username.some(isControl) || password.some(isControl)) return;
    const user = String.fromCharCode(...username);
    const secret = String.fromCharCode(...password);
    if (challenge.type === 0) {
        const authorization = 'Basic ' + Stream.fromUint8Array(bytes(user + ':' + secret)).toBase64();
        return () => authorization;
    }
    const {algorithm, nonce, opaque, qop, realm} = challenge;
    const cnonce = qop ? await digestClientNonce() : '';
    const credentials = digest([user, realm, secret].join(':'));
    const ha1 = algorithm === 'MD5-sess' ? digest([credentials, nonce, cnonce].join(':')) : credentials;
    const entity = qop === 'auth-int' ? ':' + bytesToHex(md5(body ?? new Uint8Array(0))) : '';
    const ha2 = digest(method + ':' + target + entity);
    const fields = ['username=' + quote(user), 'realm=' + quote(realm), 'nonce=' + quote(nonce),
        'uri=' + quote(target), 'algorithm=' + algorithm];
    if (opaque !== undefined) fields.push('opaque=' + quote(opaque));
    const prefix = 'Digest ' + fields.join(', ');
    let count = 0;
    return () => {
        if (!qop) return prefix + ', response=' + quote(digest([ha1, nonce, ha2].join(':')));
        const nc = (++count).toString(16).padStart(8, '0');
        const response = digest([ha1, nonce, nc, cnonce, qop, ha2].join(':'));
        return prefix + ', response=' + quote(response) + ', qop=' + qop + ', nc=' + nc + ', cnonce=' + quote(cnonce);
    };
}
