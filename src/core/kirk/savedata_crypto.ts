import {Stream} from "../../global/stream";
import {decryptKirkCbc, encryptKirkCbc, kirkCmac, savedataFuseKey} from "./kirk";
import {decrypt_aes128_cbc, encrypt_aes128_cbc} from "./jsaes2";

export type SavedataCryptMode = 1 | 3 | 5;

// sceChnnlsv selects different KIRK slots and masks for the three savedata formats.
const modes = {
    1: {headerSeed: 0x04, memberSeed: 0x53, macSeed: 0x03, fuseMacSeed: 0x05},
    3: {headerSeed: 0x0e, memberSeed: 0x57, macSeed: 0x0c, fuseMacSeed: 0x0d,
        headerInputMask: new Uint8Array([0x36, 0xa5, 0x3e, 0xac, 0xc5, 0x26, 0x9e, 0xa3, 0x83, 0xd9, 0xec, 0x25, 0x6c, 0x48, 0x48, 0x72]),
        headerOutputMask: new Uint8Array([0xd8, 0xc0, 0xb0, 0xf3, 0x3e, 0x6b, 0x76, 0x85, 0xfd, 0xfb, 0x4d, 0x7d, 0x45, 0x1e, 0x92, 0x03]),
        macMask: new Uint8Array([0xfa, 0xaa, 0x50, 0xec, 0x2f, 0xde, 0x54, 0x93, 0xad, 0x14, 0xb2, 0xce, 0xa5, 0x30, 0x05, 0xdf])},
    5: {headerSeed: 0x12, memberSeed: 0x64, macSeed: 0x10, fuseMacSeed: 0x11,
        headerInputMask: new Uint8Array([0x70, 0x44, 0xa3, 0xae, 0xef, 0x5d, 0xa5, 0xf2, 0x85, 0x7f, 0xf2, 0xd6, 0x94, 0xf5, 0x36, 0x3b]),
        headerOutputMask: new Uint8Array([0xec, 0x6d, 0x29, 0x59, 0x26, 0x35, 0xa5, 0x7f, 0x97, 0x2a, 0x0d, 0xbc, 0xa3, 0x26, 0x33, 0x00]),
        macMask: new Uint8Array([0xcb, 0x15, 0xf4, 0x07, 0xf9, 0x6a, 0x52, 0x3c, 0x04, 0xb9, 0xb2, 0xee, 0x5c, 0x53, 0xfa, 0x86])},
};

const blockSize = 16;

function alignedSize(length: number) { return Math.ceil(length / blockSize) * blockSize; }

function xor(target: Uint8Array, mask?: Uint8Array) {
    if (mask) for (let index = 0; index < target.length; index++) target[index] ^= mask[index];
    return target;
}

function mac(data: Uint8Array, mode: SavedataCryptMode | 0, key?: Uint8Array, fuseKey?: Uint8Array, chain?: Uint8Array) {
    const settings = modes[mode || 5];
    const seed = fuseKey ? settings.fuseMacSeed : settings.macSeed;
    let tag = xor(kirkCmac(data, seed, chain), mode && 'macMask' in settings ? settings.macMask : undefined);
    if (fuseKey) tag = encryptKirkCbc(encrypt_aes128_cbc(tag, fuseKey), seed);
    if (key) tag = encryptKirkCbc(xor(tag, key), seed);
    return tag;
}

function macFamily(mode: number): SavedataCryptMode | 0 {
    return mode >= 1 && mode <= 6 ? ((mode - 1) | 1) as SavedataCryptMode : 0;
}

export function updateSavedataMac(mode: number, chain: Uint8Array, pending: Uint8Array, pendingSize: number, data: Uint8Array) {
    const total = pendingSize + data.length;
    if (total <= blockSize) {
        pending.set(data, pendingSize);
        return total;
    }

    const family = macFamily(mode);
    const settings = modes[family || 5];
    const seed = family && !(mode & 1) ? settings.fuseMacSeed : settings.macSeed;
    // CMAC retains the last complete or partial block for finalization.
    const tailSize = (total - 1) % blockSize + 1;
    let remaining = total - tailSize;
    let offset = 0;
    while (remaining > 0) {
        const chunk = new Uint8Array(Math.min(remaining, 0x800));
        chunk.set(pending.subarray(0, pendingSize));
        const incoming = chunk.length - pendingSize;
        chunk.set(data.subarray(offset, offset + incoming), pendingSize);
        xor(chunk.subarray(0, blockSize), chain);
        const encrypted = encryptKirkCbc(chunk, seed);
        chain.set(encrypted.subarray(encrypted.length - blockSize));
        offset += incoming;
        remaining -= chunk.length;
        pendingSize = 0;
    }
    pending.set(data.subarray(offset));
    return tailSize;
}

export function finishSavedataMac(mode: number, chain: Uint8Array, tail: Uint8Array, key?: Uint8Array) {
    const family = macFamily(mode);
    const fuse = family && !(mode & 1) ? (fuseKey ??= savedataFuseKey()) : undefined;
    return mac(tail, family, key, fuse, chain);
}

function randomNonce() {
    const nonce = new Uint8Array(blockSize);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(nonce.subarray(0, 12));
    else if (typeof module !== 'undefined' && module.require) nonce.set(module.require('crypto').randomBytes(12));
    else throw new Error('Random source unavailable');
    return nonce;
}

function savedataHeader(mode: number) {
    const family = macFamily(mode);
    const settings = modes[family || 5];
    const nonce = randomNonce();
    if ('headerInputMask' in settings) xor(nonce, settings.headerInputMask);
    const iv = family && !(mode & 1)
        ? encrypt_aes128_cbc(nonce, fuseKey ??= savedataFuseKey()) : encryptKirkCbc(nonce, settings.headerSeed);
    if ('headerOutputMask' in settings) xor(iv, settings.headerOutputMask);
    return iv;
}

export function createSavedataCipher(mode: number, header?: Uint8Array, key?: Uint8Array) {
    const iv = header ?? savedataHeader(mode);
    return {iv, vector: xor(iv.slice(), key)};
}

export function cryptSavedataMember(data: Uint8Array, mode: number, vector: Uint8Array, firstCounter: number) {
    if (!data.length) return firstCounter;
    const family = macFamily(mode);
    const settings = modes[family || 5];
    const seed = xor(vector.slice(), 'headerOutputMask' in settings ? settings.headerOutputMask : undefined);
    const prefix = family && !(mode & 1)
        ? decrypt_aes128_cbc(seed, fuseKey ??= savedataFuseKey()) : decryptKirkCbc(seed, settings.headerSeed);
    if ('headerInputMask' in settings) xor(prefix, settings.headerInputMask);

    let counter = firstCounter;
    for (let start = 0; start < data.length; start += 0x800) {
        const chunk = data.subarray(start, start + 0x800);
        const counters = new Uint8Array(alignedSize(chunk.length));
        const view = new DataView(counters.buffer);
        const chunkCounter = counter;
        for (let offset = 0; offset < counters.length; offset += blockSize) {
            counters.set(prefix.subarray(0, 12), offset);
            view.setUint32(offset + 12, counter, true);
            counter = (counter + 1) >>> 0;
        }
        const keystream = decryptKirkCbc(counters, settings.memberSeed);
        if (chunkCounter !== 1) {
            // Resume the CBC stream with the previous counter block as its IV.
            view.setUint32(12, chunkCounter - 1, true);
            xor(keystream.subarray(0, blockSize), counters.subarray(0, blockSize));
        }
        xor(chunk, keystream);
    }
    return counter;
}

export function encryptSavedata(data: Uint8Array, mode: SavedataCryptMode, key?: Uint8Array) {
    const {iv, vector} = createSavedataCipher(mode, undefined, key);
    const padded = new Uint8Array(blockSize + alignedSize(data.length));
    padded.set(iv);
    padded.set(data, blockSize);
    cryptSavedataMember(padded.subarray(blockSize, blockSize + data.length), mode, vector, 1);
    return {data: padded.slice(0, blockSize + data.length), hash: mac(padded, mode, key)};
}

export function decryptSavedata(data: Uint8Array, mode: SavedataCryptMode, hash: Uint8Array, key?: Uint8Array) {
    if (data.length < blockSize) return;
    const padded = new Uint8Array(alignedSize(data.length));
    padded.set(data);
    const actualHash = mac(padded, mode, key);
    if (!actualHash.every((byte, index) => byte === hash[index])) return;
    const payload = data.slice(blockSize);
    const {vector} = createSavedataCipher(mode, data.subarray(0, blockSize), key);
    cryptSavedataMember(payload, mode, vector, 1);
    return payload;
}

let fuseKey: Uint8Array | undefined;

export function signSavedataSfo(bytes: Uint8Array, params: Stream, mode: SavedataCryptMode) {
    // The SFO has a console-specific hash, an optional keyed-format hash, and a common hash.
    const padded = new Uint8Array(alignedSize(bytes.length));
    const hash = (hashMode: SavedataCryptMode, key?: Uint8Array) => {
        padded.set(bytes);
        return mac(padded, hashMode, undefined, key);
    };
    params.sliceFrom(0x20).writeBytes(hash(mode, fuseKey ??= savedataFuseKey()));
    params.sliceFrom(0).writeUInt8(1 | ((mode & 6) << 4));
    if (mode !== 1) params.sliceFrom(0x70).writeBytes(hash(mode));
    params.sliceFrom(0x10).writeBytes(hash(1));
}
