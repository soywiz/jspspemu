import {EmulatorContext} from '../../emu/context';
import {adler32, crc32, gzip_inflate, ZlibOutputLimitError, zlib_inflate, zlib_inflate_raw} from '../../format/zlib';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

export class sceAdler {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x9702EF11, 150)
    @U32 sceAdler32(@U32 seed: number, @U32 src: number, @U32 length: number) {
        const memory = this.context.memory;
        if (!memory.isValidAddress(src) || length > memory.availableAfterAddress(src)) return -1;
        return adler32(seed, memory.readBytes(src, length));
    }
}

export class sceDeflt {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xA9E4FB28, 150)
    @I32 sceZlibDecompress(@U32 dst: number, @I32 capacity: number, @U32 src: number, @U32 crcAddress: number) {
        return this.decompress(zlib_inflate, dst, capacity, src, crcAddress);
    }

    @nativeFunction(0x44054E03, 150)
    @I32 sceDeflateDecompress(@U32 dst: number, @I32 capacity: number, @U32 src: number, @U32 crcAddress: number) {
        return this.decompress(zlib_inflate_raw, dst, capacity, src, crcAddress);
    }

    @nativeFunction(0x6DBCF897, 150)
    @I32 sceGzipDecompress(@U32 dst: number, @I32 capacity: number, @U32 src: number, @U32 crcAddress: number) {
        return this.decompress(gzip_inflate, dst, capacity, src, crcAddress);
    }

    @nativeFunction(0x1B5B82BC, 150)
    @I32 sceGzipIsValid(@U32 src: number) {
        const memory = this.context.memory;
        return Number(memory.isValidAddress(src) && memory.availableAfterAddress(src) >= 2 &&
            memory.readUInt8(src) === 0x1f && memory.readUInt8(src + 1) === 0x8b);
    }

    private decompress(inflate: typeof zlib_inflate, dst: number, capacity: number, src: number, crcAddress: number) {
        const memory = this.context.memory;
        if (!memory.isValidAddress(src) || !memory.isValidAddress(dst) ||
            (crcAddress && (!memory.isValidAddress(crcAddress) || memory.availableAfterAddress(crcAddress) < 4))) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        if (capacity < 0 || capacity > memory.availableAfterAddress(dst)) return SceKernelErrors.ERROR_INVALID_SIZE;

        let output: Uint8Array;
        try {
            output = inflate(memory.getPointerU8Array(src), capacity);
        } catch (error) {
            return error instanceof ZlibOutputLimitError ? SceKernelErrors.ERROR_INVALID_SIZE : SceKernelErrors.ERROR_INVALID_FORMAT;
        }
        memory.writeUint8Array(dst, output);
        if (crcAddress) memory.writeInt32(crcAddress, crc32(output));
        return output.length;
    }
}
