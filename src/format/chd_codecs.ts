import {FLACDecoder} from '@wasm-audio-decoders/flac';
import {decompress as decompressZstd} from 'fzstd';
import {inflateChdHuffman} from './chd_huffman';
import {decompressToBuffer, initWasmSync} from './lzma-wasm.js';
import {zlib_inflate_raw} from './zlib';

export const chdCodecs = ['lzma', 'zlib', 'huff', 'flac', 'zstd'];

function inflateLzma(input: Uint8Array, size: number) {
    // CHD omits the LZMA-alone header and stores the uncompressed size in the image header.
    const stream = new Uint8Array(input.length + 13);
    const header = new DataView(stream.buffer);
    stream[0] = 0x5d; // lc=3, lp=0, pb=2
    header.setUint32(1, Math.max(4096, size), true);
    header.setUint32(5, size, true);
    stream.set(input, 13);
    initWasmSync();
    const output = new Uint8Array(size);
    if (decompressToBuffer(stream, output, 4 * 1024 * 1024) !== size) throw new Error('Invalid CHD LZMA size');
    return output;
}

export class ChdCodecs {
    private flac?: FLACDecoder;

    decode(codec: string, input: Uint8Array, size: number): Uint8Array | Promise<Uint8Array> {
        switch (codec) {
            case 'zlib': return zlib_inflate_raw(input, size);
            case 'lzma': return inflateLzma(input, size);
            case 'huff': return inflateChdHuffman(input, size);
            case 'zstd': return decompressZstd(input, new Uint8Array(size));
            case 'flac': return this.inflateFlac(input, size);
            default: throw new Error(`Unsupported CHD codec ${codec}`);
        }
    }

    private async inflateFlac(input: Uint8Array, size: number) {
        const order = input[0];
        if (order !== 0x4c && order !== 0x42) throw new Error('Invalid CHD FLAC byte order');
        const decoder = this.flac ??= new FLACDecoder();
        await decoder.ready;
        const audio = await decoder.decodeFrames([input.subarray(1)]);
        if (audio.errors.length || audio.channelData.length !== 2 || audio.bitDepth !== 16 || audio.samplesDecoded * 4 !== size) {
            throw new Error('Invalid CHD FLAC samples');
        }
        const output = new Uint8Array(size);
        const view = new DataView(output.buffer);
        const [left, right] = audio.channelData;
        const littleEndian = order === 0x4c;
        for (let frame = 0; frame < audio.samplesDecoded; frame++) {
            view.setInt16(frame * 4, Math.round(left[frame] * 32767), littleEndian);
            view.setInt16(frame * 4 + 2, Math.round(right[frame] * 32767), littleEndian);
        }
        return output;
    }
}
