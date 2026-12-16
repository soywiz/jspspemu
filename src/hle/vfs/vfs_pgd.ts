import {decryptKirkCbc, encryptKirkCbc, kirkCmac} from "../../core/kirk/kirk";
import {registerStatePrototype} from "../../global/state_callback";
import {PromiseFast} from "../../global/utils";
import {KeyVault} from "../KeyVault";
import {SceKernelErrors} from "../SceKernelErrors";
import {VfsError} from "./errors";
import {VfsEntry} from "./vfs";

const pgdMagic = 0x44475000;
const headerSize = 0x90;
const cipherBlockSize = 16;

function xor(bytes: Uint8Array, mask: ArrayLike<number>) {
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i];
    return bytes;
}

function verifyMac(bytes: Uint8Array, offset: number, key: ArrayLike<number>, encryptedMac: boolean) {
    const mac = xor(kirkCmac(bytes.subarray(0, offset), 0x38), KeyVault.amHashKey3);
    const expected = encryptKirkCbc(xor(mac, key), 0x38);
    const stored = bytes.subarray(offset, offset + cipherBlockSize);
    const actual = encryptedMac ? decryptKirkCbc(stored, 0x63) : stored;
    return actual.every((value, i) => value === expected[i]);
}

function counterPrefix(headerKey: Uint8Array, versionKey: Uint8Array) {
    const masked = xor(xor(headerKey.slice(), versionKey), KeyVault.amHashKey5);
    return xor(decryptKirkCbc(masked, 0x39), KeyVault.amHashKey4).subarray(0, 12);
}

function crypt(data: Uint8Array, prefix: Uint8Array, offset: number) {
    const counters = new Uint8Array(data.length);
    const view = new DataView(counters.buffer);
    let counter = offset / cipherBlockSize;
    for (let i = 0; i < counters.length; i += cipherBlockSize) {
        counters.set(prefix, i);
        view.setUint32(i + 12, ++counter, true);
    }
    const mask = decryptKirkCbc(counters, 0x63);
    // CBC starts with a zero IV. For a seek, restore the counter before this range.
    if (offset > 0) {
        xor(mask.subarray(0, 12), prefix);
        const firstCounter = offset / cipherBlockSize;
        for (let i = 0; i < 4; i++) mask[12 + i] ^= firstCounter >>> (8 * i);
    }
    return xor(mask, data);
}

export class PgdVfsFile extends VfsEntry {
    private constructor(private source: VfsEntry, private dataSize: number, private dataOffset: number,
                        private prefix: Uint8Array) { super(); }

    static open(file: VfsEntry, key: Uint8Array) {
        const source = file instanceof PgdVfsFile ? file.source : file;
        return source.readChunkAsync(0, Math.min(source.size, headerSize)).thenFast(data => {
            const view = new DataView(data);
            if (data.byteLength < 4 || view.getUint32(0, true) !== pgdMagic) return source;
            const invalidHeader = () => new VfsError(SceKernelErrors.ERROR_PGD_INVALID_HEADER, 'PGD header');
            if (data.byteLength < headerSize || view.getUint32(8, true) !== 1) throw invalidHeader();
            const bytes = new Uint8Array(data);
            const encryptedMac = view.getUint32(4, true) > 1;
            if (!verifyMac(bytes, 0x80, KeyVault.drmDNASKey1, encryptedMac) || !verifyMac(bytes, 0x70, key, encryptedMac)) {
                throw invalidHeader();
            }
            const descriptor = crypt(bytes.subarray(0x30, 0x60), counterPrefix(bytes.subarray(0x10, 0x20), key), 0);
            const fields = new DataView(descriptor.buffer);
            const size = fields.getUint32(0x14, true);
            const blockSize = fields.getUint32(0x18, true);
            const dataOffset = fields.getUint32(0x1c, true);
            if (blockSize < cipherBlockSize || (blockSize & (blockSize - 1)) || dataOffset < headerSize ||
                dataOffset + Math.ceil(size / cipherBlockSize) * cipherBlockSize > source.size) throw invalidHeader();
            return new PgdVfsFile(source, size, dataOffset, counterPrefix(descriptor.subarray(0, 16), key));
        });
    }

    get isDirectory() { return false; }
    get size() { return this.dataSize; }
    close() { this.source.close(); }
    stat() { return {...this.source.stat(), size: this.size}; }

    readChunkAsync(offset: number, length: number) {
        const end = Math.min(offset + length, this.size);
        if (end <= offset) return PromiseFast.resolve(new ArrayBuffer(0));
        const alignedStart = Math.floor(offset / cipherBlockSize) * cipherBlockSize;
        const alignedEnd = Math.ceil(end / cipherBlockSize) * cipherBlockSize;
        return this.source.readChunkAsync(this.dataOffset + alignedStart, alignedEnd - alignedStart).thenFast(data => {
            if (data.byteLength !== alignedEnd - alignedStart) {
                throw new VfsError(SceKernelErrors.ERROR_ERRNO_IO_ERROR, 'Truncated PGD data');
            }
            return crypt(new Uint8Array(data), this.prefix, alignedStart).slice(offset - alignedStart, end - alignedStart).buffer;
        });
    }
}

registerStatePrototype('PgdVfsFile', PgdVfsFile.prototype);
