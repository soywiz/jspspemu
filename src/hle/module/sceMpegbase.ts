import {Memory} from '../../core/memory';
import {writeVideoPixels} from '../../core/openh264';
import {PixelFormat} from '../../core/pixelformat';
import {EmulatorContext} from '../../emu/context';
import {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, PTR, U32} from '../utils';

const formats = [PixelFormat.RGBA_8888, PixelFormat.RGBA_5650, PixelFormat.RGBA_5551, PixelFormat.RGBA_4444];
const defaultCscMatrix = [149, 0, 204, 149, -50, -104, 149, 258, 0];

export class sceMpegbase {
    private stride = 0;
    private format = PixelFormat.RGBA_8888;
    private csc?: {coefficients: number[]; footroom: number};

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xBEA18F91, 150)
    @I32 sceMpegBasePESpacketCopy(@U32 address: number) {
        const {memory, mediaEngine} = this.context;
        const seen = new Set<number>();
        const packets: {source: number; destination: number; size: number; local: boolean}[] = [];
        while (address) {
            const physical = address & Memory.MASK;
            if ((address & 3) || !memory.isValidRange(address, 16)) return Errors.ERROR_MPEG_INVALID_ADDR;
            if (seen.has(physical)) return Errors.ERROR_MPEG_INVALID_VALUE;
            seen.add(physical);
            const source = memory.lwu(address), destination = memory.lwu(address + 4);
            const size = memory.lwu(address + 12) & 0xfff;
            const local = mediaEngine.isLocalRamRange(destination, size);
            if (size === 0) return Errors.ERROR_INVALID_SIZE;
            if (!memory.isValidRange(source, size) || (!local && !memory.isValidRange(destination, size))) {
                return Errors.ERROR_MPEG_INVALID_ADDR;
            }
            packets.push({source, destination, size, local});
            address = memory.lwu(address + 8);
        }
        for (const packet of packets) {
            if (packet.local) mediaEngine.writeLocalRam(packet.destination, memory.readBytes(packet.source, packet.size));
            else memory.copy(packet.source, packet.destination, packet.size);
        }
        return 0;
    }

    @nativeFunction(0x7AC0321A, 150)
    @I32 sceMpegBaseYCrCbCopy(@PTR destination: Stream | null, @PTR source: Stream | null, @I32 flags: number) {
        if (!destination || destination.available < 48 || !source || source.available < 48) return Errors.ERROR_MPEG_INVALID_ADDR;
        const height = source.readInt32(), width = source.readInt32();
        if (!validDimensions(width, height)) return Errors.ERROR_INVALID_SIZE;
        const left = ((width + 16) >> 5) * (height >> 1) * 16;
        const right = (width >> 5) * (height >> 1) * 16;
        const sizes = [left, right, left, right, left >> 1, right >> 1, left >> 1, right >> 1];
        const {memory, mediaEngine} = this.context;
        const from = source.sliceFrom(16), to = destination.sliceFrom(16);
        const planes: {address: number; data: Uint8Array}[] = [];
        for (let index = 0; index < sizes.length; index++) {
            const sourceAddress = from.readUInt32(), address = to.readUInt32();
            const size = sizes[index], flag = (index & 2) === 0 ? 1 : 2;
            if (!size || !(flags & flag)) continue;
            if (!memory.isValidRange(address, size)) return Errors.ERROR_MPEG_INVALID_ADDR;
            const data = mediaEngine.readLocalRam(sourceAddress, size) ??
                (memory.isValidRange(sourceAddress, size) ? memory.readBytes(sourceAddress, size) : undefined);
            if (!data) return Errors.ERROR_MPEG_INVALID_ADDR;
            planes.push({address, data});
        }
        for (const {address, data} of planes) memory.writeUint8Array(address, data);
        return 0;
    }

    @nativeFunction(0x492B5E4B, 150)
    @I32 sceMpegBaseCscInit(@I32 stride: number) {
        if (stride < 0 || stride > 2048) return Errors.ERROR_INVALID_SIZE;
        this.stride = stride;
        this.format = PixelFormat.RGBA_8888;
        this.csc = undefined;
        return 0;
    }

    @nativeFunction(0xAC9E717E, 150)
    @I32 sceMpegBaseCscInitMatrix(@I32 stride: number, @U32 address: number) {
        const {memory} = this.context;
        if (stride < 0 || stride > 2048) return Errors.ERROR_INVALID_SIZE;
        if (!memory.isValidRange(address, 22)) return -1;
        const matrix = Stream.fromUint8Array(memory.readBytes(address, 22));
        const coefficients = Array.from({length: 9}, () => (matrix.readUInt16() << 22) >> 22);
        const footroom = matrix.readUInt16(), mode = matrix.readUInt16();
        // The firmware's standard table uses mode 1. Other control bits need hardware verification.
        if (footroom > 255 || mode !== 1) return Errors.ERROR_MPEG_INVALID_VALUE;
        this.stride = stride || 512;
        this.csc = {coefficients, footroom};
        return 0;
    }

    @nativeFunction(0x0530BE4E, 150)
    @I32 sceMpegBaseCscSetPixelMode(@I32 mode: number) {
        const format = formats[mode];
        if (format === undefined) return Errors.ERROR_MPEG_INVALID_VALUE;
        this.format = format;
        return 0;
    }

    @nativeFunction(0xBE45C284, 150)
    @I32 sceMpegBaseYCrCbCopyVme(@PTR destination: Stream | null, @PTR source: Stream | null, @I32 flags: number) {
        if (!destination || destination.available < 40 || !source || source.available < 40) return Errors.ERROR_MPEG_INVALID_ADDR;
        const height = source.readInt32();
        const width = source.readInt32();
        if (width <= 0 || height <= 0 || width > 720 || height > 512) return Errors.ERROR_INVALID_SIZE;
        // The Media Engine DMA adds two macroblocks of padding, with an extra one at this alignment.
        const paddedWidth = width + ((width & 0x7F) === 0x50 ? 48 : 32);
        const lumaSize = paddedWidth * (height >> 1);
        const from = source.sliceFrom(16);
        const to = destination.sliceFrom(16);
        const memory = this.context.memory;
        const copies = [];
        for (let plane = 0; plane < 6; plane++) {
            const sourceAddress = from.readUInt32();
            const destinationAddress = to.readUInt32();
            const field = plane < 2 ? plane : (plane - 2) >> 1;
            if (!(flags & (1 << field))) continue;
            const size = plane < 2 ? lumaSize : lumaSize >> 2;
            if (!validRange(memory, sourceAddress, size) || !validRange(memory, destinationAddress, size)) return Errors.ERROR_MPEG_INVALID_ADDR;
            copies.push({from: sourceAddress, to: destinationAddress, size});
        }
        for (const copy of copies) memory.copy(copy.from, copy.to, copy.size);
        return 0;
    }

    @nativeFunction(0xCE8EB837, 150)
    @I32 sceMpegBaseCscVme(@U32 first: number, @U32 second: number, @I32 stride: number, @PTR descriptor: Stream | null) {
        if (!descriptor || descriptor.available < 40) return Errors.ERROR_MPEG_INVALID_ADDR;
        const height = descriptor.readInt32() * 16;
        const width = descriptor.readInt32() * 16;
        if (!validDimensions(width, height)) return Errors.ERROR_INVALID_SIZE;
        const size = width * (height >> 1);
        const readSecond = first !== second;
        const planes = this.readPlanes(descriptor.sliceFrom(16), [size, readSecond ? size : 0, size >> 2, size >> 2,
            readSecond ? size >> 2 : 0, readSecond ? size >> 2 : 0]);
        if (!planes) return Errors.ERROR_MPEG_INVALID_ADDR;
        const matrix = this.csc?.coefficients ?? defaultCscMatrix, footroom = this.csc?.footroom ?? 16;
        return this.writeFields(first, second, width, height, stride, PixelFormat.RGBA_8888, readSecond, (field, row, output) => {
            const luma = planes[field];
            const cb = planes[2 + field * 2];
            const cr = planes[3 + field * 2];
            const yOffset = row * width;
            const chromaOffset = (row >> 1) * (width >> 1);
            for (let x = 0; x < width; x++) {
                const uv = chromaOffset + (x >> 1);
                writeColor(output, x, luma[yOffset + x] - footroom, cb[uv], cr[uv], matrix);
            }
        });
    }

    @nativeFunction(0x91929A21, 150)
    @I32 sceMpegBaseCscAvc(@U32 first: number, @U32 second: number, @I32 stride: number, @PTR descriptor: Stream | null) {
        return this.convertAvc(first, second, stride, descriptor);
    }

    @nativeFunction(0x304882E1, 150)
    @I32 sceMpegBaseCscAvcRange(@U32 first: number, @U32 second: number, @PTR span: Stream | null, @I32 stride: number,
        @PTR descriptor: Stream | null) {
        if (!span || span.available < 16) return Errors.ERROR_MPEG_INVALID_ADDR;
        const x = span.readInt32() * 16, y = span.readInt32() * 16;
        const width = span.readInt32() * 16, height = span.readInt32() * 16;
        return this.convertAvc(first, second, stride, descriptor, {x, y, width, height});
    }

    private convertAvc(first: number, second: number, stride: number, descriptor: Stream | null,
        range?: {x: number; y: number; width: number; height: number}) {
        if (!descriptor || descriptor.available < 48) return Errors.ERROR_MPEG_INVALID_ADDR;
        const height = descriptor.readInt32() * 16;
        const width = descriptor.readInt32() * 16;
        const firstFieldOnly = descriptor.readInt32() !== 0 || first === second;
        if (!validDimensions(width, height)) return Errors.ERROR_INVALID_SIZE;
        stride ||= this.stride || width;
        const x = range?.x ?? 0, y = range?.y ?? 0;
        const outputWidth = range ? Math.min(range.width, width - x, stride) : width;
        const outputHeight = range ? Math.min(range.height, height - y) : height;
        if (range && (range.width === 0 || range.height === 0)) return 0;
        if (x < 0 || y < 0 || outputWidth <= 0 || outputHeight <= 0) return Errors.ERROR_INVALID_SIZE;
        const fieldHeight = height >> 1;
        const firstLumaSize = Math.ceil(width / 32) * fieldHeight * 16;
        const secondLumaSize = Math.floor(width / 32) * fieldHeight * 16;
        const planes = this.readPlanes(descriptor.sliceFrom(16), [firstLumaSize, secondLumaSize,
            firstFieldOnly ? 0 : firstLumaSize, firstFieldOnly ? 0 : secondLumaSize,
            firstLumaSize >> 1, firstLumaSize >> 1, secondLumaSize >> 1, secondLumaSize >> 1]);
        if (!planes) return Errors.ERROR_MPEG_INVALID_ADDR;
        const matrix = this.csc?.coefficients ?? defaultCscMatrix, footroom = this.csc?.footroom ?? 16;
        return this.writeFields(first, second, outputWidth, outputHeight, stride, this.format, !firstFieldOnly, (field, row, output) => {
            // The AVC descriptor separates even and odd rows, and alternates 16-pixel columns between buffers.
            const sourceRow = (y >> 1) + row;
            for (let pixel = 0; pixel < outputWidth; pixel++) {
                const sourceX = x + pixel;
                const tile = sourceX >> 5;
                const column = (sourceX >> 4) & 1;
                const luma = planes[field * 2 + column][(tile * fieldHeight + sourceRow) * 16 + (sourceX & 15)];
                const chroma = planes[4 + column * 2 + (sourceRow & 1)];
                const uv = (tile * (fieldHeight >> 1) + (sourceRow >> 1)) * 16 + (sourceX & 14);
                writeColor(output, pixel, luma - footroom, chroma[uv], chroma[uv + 1], matrix);
            }
        });
    }

    private readPlanes(descriptor: Stream, sizes: number[]) {
        const {memory, mediaEngine} = this.context;
        const planes: Uint8Array[] = [];
        for (const size of sizes) {
            const address = descriptor.readUInt32();
            const data = !size ? new Uint8Array(0) : validRange(memory, address, size) ? memory.readBytes(address, size) :
                address ? mediaEngine.readLocalRam(address, size) : undefined;
            if (!data) return;
            planes.push(data);
        }
        return planes;
    }

    private writeFields(first: number, second: number, width: number, height: number, stride: number, format: PixelFormat,
        writeSecond: boolean, convertRow: (field: number, row: number, output: Uint8ClampedArray) => void) {
        stride ||= this.stride || width;
        if (stride < width || stride > 2048) return Errors.ERROR_INVALID_SIZE;
        const memory = this.context.memory;
        const fieldHeight = height >> 1;
        const bytesPerPixel = format === PixelFormat.RGBA_8888 ? 4 : 2;
        const pitch = stride * bytesPerPixel;
        const fieldPitch = second ? pitch : pitch * 2;
        const starts = writeSecond ? [first, second || first + pitch] : [first];
        const size = (fieldHeight - 1) * fieldPitch + width * bytesPerPixel;
        if (starts.some(address => !validRange(memory, address, size))) return Errors.ERROR_MPEG_INVALID_ADDR;

        const rgba = new Uint8ClampedArray(width * 4);
        const bytes = new Uint8Array(rgba.buffer);
        const rowFrame = {width, height: 1, rgba: bytes};
        const pixels = format === PixelFormat.RGBA_8888 ? bytes : new Uint8Array(width * bytesPerPixel);
        for (let field = starts.length - 1; field >= 0; field--) {
            const start = starts[field];
            for (let row = 0; row < fieldHeight; row++) {
                convertRow(field, row, rgba);
                if (pixels !== bytes) writeVideoPixels(pixels, rowFrame, width, format);
                memory.writeUint8Array(start + row * fieldPitch, pixels);
            }
            memory.invalidateDataRange.dispatch(start, start + size);
        }
        return 0;
    }
}

function validDimensions(width: number, height: number) {
    return width > 0 && width <= 720 && height > 0 && height <= 512;
}

function validRange(memory: Memory, address: number, size: number) {
    return memory.isValidAddress(address) && size <= memory.availableAfterAddress(address);
}

function writeColor(output: Uint8ClampedArray, pixel: number, luma: number, cb: number, cr: number, matrix: number[]) {
    const u = cb - 128;
    const v = cr - 128;
    const index = pixel * 4;
    output[index] = (matrix[0] * luma + matrix[1] * u + matrix[2] * v + 64) >> 7;
    output[index + 1] = (matrix[3] * luma + matrix[4] * u + matrix[5] * v + 64) >> 7;
    output[index + 2] = (matrix[6] * luma + matrix[7] * u + matrix[8] * v + 64) >> 7;
}
