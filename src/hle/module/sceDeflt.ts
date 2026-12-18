import {EmulatorContext} from '../../emu/context';
import {ZlibOutputLimitError, zlib_inflate} from '../../format/zlib';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const crc32Table = Uint32Array.from({length: 256}, (_value, byte) => {
    for (let bit = 0; bit < 8; bit++) {
        byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
    }
    return byte;
});

export class sceDeflt {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xA9E4FB28, 150)
    @I32 sceZlibDecompress(@U32 dst: number, @I32 capacity: number, @U32 src: number, @U32 crcAddress: number) {
        const memory = this.context.memory;
        if (!memory.isValidAddress(src) || !memory.isValidAddress(dst) ||
            (crcAddress && (!memory.isValidAddress(crcAddress) || memory.availableAfterAddress(crcAddress) < 4))) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        if (capacity < 0 || capacity > memory.availableAfterAddress(dst)) return SceKernelErrors.ERROR_INVALID_SIZE;

        let output: Uint8Array;
        try {
            output = zlib_inflate(memory.getPointerU8Array(src), capacity);
        } catch (error) {
            return error instanceof ZlibOutputLimitError ? SceKernelErrors.ERROR_INVALID_SIZE : SceKernelErrors.ERROR_INVALID_FORMAT;
        }
        memory.writeUint8Array(dst, output);
        if (crcAddress) {
            // The zlib trailer stores Adler-32. The syscall returns CRC-32 of the output separately.
            let crc = -1;
            for (let index = 0; index < output.length; index++) {
                crc = (crc >>> 8) ^ crc32Table[(crc ^ output[index]) & 0xff];
            }
            memory.writeInt32(crcAddress, ~crc);
        }
        return output.length;
    }
}
