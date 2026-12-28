import {decode} from 'jpeg-js';
import {DataCacheOperation} from '../../core/cpu_data_cache';
import {writeVideoPixels} from '../../core/openh264';
import {PixelConverter, PixelFormat} from '../../core/pixelformat';
import type {EmulatorContext} from '../../emu/context';
import {AcceptCallbacks} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32} from '../utils';

interface JpegCscOptions {
    motionJpeg?: boolean;
    interpolate?: boolean;
    format?: PixelFormat;
    studioRange?: boolean;
    colorOptionImport?: boolean;
}

export class sceJpeg {
    private initialized = false;
    private decoderCreated = false;
    private converted = false;
    private motionCscUsed = false;
    private frameWidth = 0;
    private frameHeight = 0;
    private planarDestination?: {address: number; capacity: number; lumaOffset: number};

    constructor(private context: EmulatorContext) {
        context.jpeg = this;
    }

    reset() {
        this.initialized = false;
        this.decoderCreated = false;
        this.converted = false;
        this.motionCscUsed = false;
        this.frameWidth = this.frameHeight = 0;
        this.planarDestination = undefined;
    }

    @nativeFunction(0xAC9E70E6, 271)
    @I32 sceJpegInitMJpeg(@THREAD thread: Thread) {
        if (this.initialized) return SceKernelErrors.ERROR_JPEG_ALREADY_INIT;
        this.initialized = true;
        return this.converted ? 0 : this.delay(thread, 130);
    }

    @nativeFunction(0x9D47469C, 271)
    @I32 sceJpegCreateMJpeg(@I32 width: number, @I32 height: number) {
        if (!this.initialized || this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        if (width > 1024) return SceKernelErrors.ERROR_JPEG_INVALID_SIZE;
        this.decoderCreated = true;
        this.frameWidth = width;
        this.frameHeight = height;
        return 0;
    }

    @nativeFunction(0x48B602B7, 271)
    @I32 sceJpegDeleteMJpeg() {
        if (!this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        this.decoderCreated = false;
        return 0;
    }

    @nativeFunction(0x7D2F3D7F, 271)
    @I32 sceJpegFinishMJpeg(@THREAD thread: Thread) {
        if (!this.initialized || this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        this.initialized = false;
        this.converted = false;
        this.planarDestination = undefined;
        const convertedMotionFrame = this.motionCscUsed;
        this.motionCscUsed = false;
        return convertedMotionFrame ? 0 : this.delay(thread, 120);
    }

    @nativeFunction(0x8F2BB012, 271)
    @I32 sceJpegGetOutputInfo(@U32 input: number, @I32 size: number, @U32 colorInfo: number,
                            @I32 _dhtMode: number, @THREAD thread: Thread) {
        if ((input | size | (input + size)) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const memory = this.context.memory;
        if (!input || !memory.isValidAddress(input) || memory.availableAfterAddress(input) < size) {
            return this.delay(thread, 250, SceKernelErrors.ERROR_JPEG_NO_SOI);
        }
        const info = readJpegInfo(memory.getPointerU8Array(input, size));
        if (typeof info === 'number') return this.delay(thread, 250, info);
        if (colorInfo && (colorInfo & 0x80000003) === 0 && memory.isValidAddress(colorInfo) &&
            memory.availableAfterAddress(colorInfo) >= 4) {
            // Three components with half-resolution chroma in both directions.
            memory.writeInt32(colorInfo, 0x00020202);
        }
        return this.delay(thread, 250, info.ycbcrSize);
    }

    @nativeFunction(0x04B93CEF, 271)
    @I32 sceJpegDecodeMJpeg(@U32 input: number, @I32 size: number, @U32 output: number, @I32 dhtMode: number, @THREAD thread: Thread) {
        return this.decodeJpeg(thread, input, size, output, dhtMode);
    }

    @nativeFunction(0x64B6F978, 271)
    @I32 sceJpegDecodeMJpegSuccessively(@U32 input: number, @I32 size: number, @U32 output: number, @I32 dhtMode: number, @THREAD thread: Thread) {
        return this.decodeJpeg(thread, input, size, output, dhtMode);
    }

    @nativeFunction(0x91EED83C, 271)
    @I32 sceJpegDecodeMJpegYCbCr(@U32 input: number, @I32 size: number, @U32 output: number, @I32 outputSize: number,
                                @I32 dhtMode: number, @THREAD thread: Thread) {
        return this.decodeJpeg(thread, input, size, output, dhtMode, {size: outputSize});
    }

    @nativeFunction(0x227662D7, 271)
    @I32 sceJpegDecodeMJpegYCbCrSuccessively(@U32 input: number, @I32 size: number, @U32 output: number, @I32 outputSize: number,
                                            @I32 dhtMode: number, @THREAD thread: Thread) {
        return this.decodeJpeg(thread, input, size, output, dhtMode, {size: outputSize, successive: true});
    }

    private decodeJpeg(thread: Thread, input: number, size: number, output: number, dhtMode: number,
                       planar?: {size: number; successive?: boolean}) {
        const outputSize = planar?.size ?? 0;
        if ((input | size | (input + size) | output | outputSize | (output + outputSize)) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const memory = this.context.memory;
        if (!input || !memory.isValidAddress(input) || size > memory.availableAfterAddress(input)) {
            return planar && !planar.successive ? SceKernelErrors.ERROR_JPEG_INVALID_VALUE :
                this.delay(thread, 300, SceKernelErrors.ERROR_JPEG_NO_SOI);
        }
        const bytes = memory.getPointerU8Array(input, size);
        const info = readJpegInfo(bytes);
        if (typeof info === 'number') return this.delay(thread, 300, info);
        const {width, height, ycbcrSize} = info;
        const lumaSize = width * height;
        const decodeTime = 300 + Math.floor(lumaSize / 14);
        if (!planar && (width > this.frameWidth || height > this.frameHeight)) {
            return this.delay(thread, decodeTime, SceKernelErrors.ERROR_JPEG_INVALID_SIZE);
        }
        if (!planar && !this.initialized) return this.delay(thread, decodeTime, SceKernelErrors.ERROR_NOT_INITIALIZED);
        if (planar && outputSize < ycbcrSize) return this.delay(thread, decodeTime, SceKernelErrors.ERROR_JPEG_OUT_OF_MEMORY);
        const writeSize = planar ? ycbcrSize : ((height - 1) * this.frameWidth + width) * 4;
        const resumeLuma = output === 0 && planar && !planar.successive;
        if (!resumeLuma && (!output || !memory.isValidAddress(output) || writeSize > memory.availableAfterAddress(output))) {
            return this.delay(thread, decodeTime, planar?.successive ? SceKernelErrors.ERROR_JPEG_INVALID_OUTPUT : SceKernelErrors.ERROR_INVALID_POINTER);
        }

        let pixels: Uint8Array;
        try {
            const compressed = dhtMode === 1 && !info.hasHuffmanTable ? addDefaultHuffmanTables(bytes, info.scanOffset) : bytes;
            pixels = decode(compressed, {useTArray: true, colorTransform: !planar, formatAsRGBA: !planar,
                tolerantDecoding: false, maxResolutionInMP: 2, maxMemoryUsageInMB: 64}).data;
        } catch {
            return this.delay(thread, decodeTime, SceKernelErrors.ERROR_JPEG_INVALID_DATA);
        }

        if (planar) {
            const planes = new Uint8Array(ycbcrSize);
            const chromaSize = (ycbcrSize - lumaSize) / 2;
            for (let index = 0; index < lumaSize; index++) planes[index] = pixels[index * 3];
            for (let y = 0, chroma = 0; y < height; y += 2) {
                for (let x = 0; x < width; x += 2, chroma++) {
                    const source = (y * width + x) * 3;
                    planes[lumaSize + chroma] = pixels[source + 1];
                    planes[lumaSize + chromaSize + chroma] = pixels[source + 2];
                }
            }
            if (!planar.successive) this.writePlanarOutput(output, outputSize, planes, width, height);
            else memory.writeUint8Array(output, planes);
        } else {
            for (let index = 3; index < pixels.length; index += 4) pixels[index] = 0;
            const rowBytes = width * 4;
            for (let y = 0; y < height; y++) {
                memory.writeUint8Array(output + y * this.frameWidth * 4, pixels.subarray(y * rowBytes, (y + 1) * rowBytes));
            }
        }
        return this.delay(thread, decodeTime + Math.floor(lumaSize / 110), (width << 16) | height);
    }

    private writePlanarOutput(output: number, outputSize: number, planes: Uint8Array, width: number, height: number) {
        const memory = this.context.memory;
        // The ME's 4:2:0 luma write cursor remains in the final 16-row MCU band after a decode.
        const advance = (Math.floor((height - 1) / 16) * 16 + 1) * width;
        if (output) {
            memory.writeUint8Array(output, planes);
            this.planarDestination = {address: output, capacity: Math.min(outputSize, memory.availableAfterAddress(output)), lumaOffset: advance};
            return;
        }

        // A null destination leaves the old luma DMA register in place. Limit continuation to the declared buffer.
        const transfer = this.planarDestination;
        if (!transfer) return;
        const available = Math.min(transfer.capacity, outputSize) - transfer.lumaOffset;
        if (available > 0) memory.writeUint8Array(transfer.address + transfer.lumaOffset, planes.subarray(0, Math.min(available, width * height)));
        transfer.lumaOffset += advance;
    }

    @nativeFunction(0x67F0ED84, 271)
    @I32 sceJpegCsc(@U32 output: number, @U32 input: number, @U32 dimensions: number, @I32 stride: number,
                   @U32 colorInfo: number, @THREAD thread: Thread) {
        const format = colorInfo & 0xfffff;
        if (format !== 0x20202 && format !== 0x20201 && format !== 0x20101) return SceKernelErrors.ERROR_JPEG_INVALID_COLORSPACE;
        const width = dimensions >>> 16, height = dimensions & 0xffff;
        const xShift = ((format >>> 8) & 3) - 1, yShift = (format & 3) - 1;
        const interpolate = format === 0x20202 && !!(colorInfo & 0x100000);
        return this.convertYCbCr(thread, output, input, width, height, Math.max(0, stride), xShift, yShift, {interpolate});
    }

    @nativeFunction(0x04B5AE02, 271)
    @I32 sceJpegMJpegCsc(@U32 output: number, @U32 input: number, @U32 dimensions: number, @I32 stride: number, @THREAD thread: Thread) {
        if (!this.initialized) return SceKernelErrors.ERROR_NOT_INITIALIZED;
        return this.convertMotionJpeg(thread, output, input, dimensions, stride);
    }

    @nativeFunction(0xA06A75C4, 271)
    @I32 sceJpegMJpegCscWithColorOption(@U32 output: number, @U32 input: number, @U32 dimensions: number, @U32 stride: number,
        @U32 colorOption: number, @THREAD thread: Thread) {
        return this.convertMotionJpeg(thread, output, input, dimensions, stride, colorOption);
    }

    private convertMotionJpeg(thread: Thread, output: number, input: number, dimensions: number, stride: number, colorOption?: number) {
        const width = (dimensions >>> 16) & 0xfff, height = dimensions & 0xfff;
        if (width > 720 || height > 480 || stride > 1024) return SceKernelErrors.ERROR_JPEG_INVALID_SIZE;
        const format = (colorOption ?? PixelFormat.RGBA_8888) & 15;
        if (format > PixelFormat.RGBA_8888 || (colorOption ?? 0) > 0x1f) return SceKernelErrors.ERROR_JPEG_INVALID_COLOR_FORMAT;
        if (colorOption !== undefined && (output | input) < 0 && !thread.isKernelMode) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const bufferWidth = stride < 0 ? Math.max(0, 901 + stride) : stride;
        const paddedWidth = (width & 0x70) === 0x70 ? width + 16 : width;
        return this.convertYCbCr(thread, output, input, paddedWidth, height, bufferWidth, 1, 1, {
            motionJpeg: true, format, studioRange: !!((colorOption ?? 0) & 0x10), colorOptionImport: colorOption !== undefined,
        });
    }

    private convertYCbCr(thread: Thread, output: number, input: number, width: number, height: number,
                         stride: number, xShift: number, yShift: number, options: JpegCscOptions) {
        const {motionJpeg, interpolate, format = PixelFormat.RGBA_8888, studioRange, colorOptionImport} = options;
        const rows = Math.max(1, height);
        const lumaSize = width * rows;
        const chromaWidth = width >>> xShift;
        const chromaSize = Math.floor(lumaSize / (1 << (xShift + yShift)));
        const inputSize = lumaSize + chromaSize * 2;
        const bytesPerPixel = PixelConverter.getSizeInBytes(format, 1);
        const rowStride = stride * bytesPerPixel;
        // The filtered Media Engine path stages the horizontally expanded Cr line 1 KiB past the output row.
        const scratchOffset = 0x400;
        const scratchBytes = (width + 1) & ~1;
        const outputSize = (rows - 1) * rowStride + Math.max(width * bytesPerPixel, interpolate ? scratchOffset + scratchBytes : 0);
        const memory = this.context.memory;
        if (!memory.isValidAddress(output) || outputSize > memory.availableAfterAddress(output)) {
            return motionJpeg ? SceKernelErrors.ERROR_INVALID_POINTER : SceKernelErrors.ERROR_JPEG_INVALID_VALUE;
        }
        const validInput = memory.isValidAddress(input) && inputSize <= memory.availableAfterAddress(input);
        if (!motionJpeg && (!width || !validInput)) return SceKernelErrors.ERROR_JPEG_INVALID_VALUE;
        if (colorOptionImport && !validInput) return SceKernelErrors.ERROR_INVALID_POINTER;

        const pixels = validInput ? memory.readBytes(input, inputSize) : undefined;
        const row = new Uint8Array(width * 4);
        const packed = format === PixelFormat.RGBA_8888 ? undefined : new Uint8Array(width * bytesPerPixel);
        const frame = {width, height: 1, rgba: row};
        const scratch = interpolate ? new Uint8Array(scratchBytes) : undefined;
        const clampChannel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
        const minDifference = motionJpeg && !studioRange ? -127 : -128;
        const redFactor = studioRange ? 204 / 128 : motionJpeg ? 179 / 128 : 1.402;
        const blueFactor = studioRange ? 258 / 128 : motionJpeg ? 227 / 128 : 1.772;
        const greenCbFactor = studioRange ? 50 / 128 : motionJpeg ? 44 / 128 : 0.344136;
        const greenCrFactor = studioRange ? 104 / 128 : motionJpeg ? 91 / 128 : 0.714136;
        const lumaOffset = studioRange ? 16 : 0;
        const lumaScale = studioRange ? 149 / 128 : 1;
        const destinationSize = height * rowStride;
        if (colorOptionImport && destinationSize && !((output | destinationSize) & 63)) {
            memory.maintainDataCache(DataCacheOperation.Invalidate, output, destinationSize);
            memory.invalidateDataRange.dispatch(output, output + destinationSize);
        }
        const neutral = pixels ? 128 : 0;
        const sample = (offset: number, x: number, y: number) => {
            const column = x >>> xShift, line = y >>> yShift;
            const value = pixels?.[offset + line * chromaWidth + column] ?? neutral;
            if (!interpolate || !pixels) return value;
            const nextColumn = Math.max(0, Math.min(chromaWidth - 1, column + (x & 1 ? 1 : -1)));
            const nextLine = Math.max(0, Math.min((rows - 1) >>> 1, line + (y & 1 ? 1 : -1)));
            const horizontal = pixels[offset + line * chromaWidth + nextColumn] ?? neutral;
            const vertical = pixels[offset + nextLine * chromaWidth + column] ?? neutral;
            const diagonal = pixels[offset + nextLine * chromaWidth + nextColumn] ?? neutral;
            return (9 * value + 3 * horizontal + 3 * vertical + diagonal + 7) >> 4;
        };
        for (let y = 0; y < rows; y++) {
            const rowOffset = motionJpeg ? (y * stride & ~1) * bytesPerPixel : y * rowStride;
            for (let x = 0; x < width; x++) {
                const luma = ((pixels?.[y * width + x] ?? 0) - lumaOffset) * lumaScale;
                const blueDifference = Math.max(minDifference, sample(lumaSize, x, y) - 128);
                const red = sample(lumaSize + chromaSize, x, y);
                if (scratch) scratch[x] = red;
                const redDifference = Math.max(minDifference, red - 128);
                row[x * 4] = clampChannel(luma + redFactor * redDifference);
                row[x * 4 + 1] = clampChannel(luma - greenCbFactor * blueDifference - greenCrFactor * redDifference);
                row[x * 4 + 2] = clampChannel(luma + blueFactor * blueDifference);
            }
            if (scratch && y > 0) {
                if (scratch.length > width) scratch[width] = scratch[width - 1];
                memory.writeUint8Array(output + rowOffset + scratchOffset, scratch);
            }
            if (packed) writeVideoPixels(packed, frame, width, format);
            memory.writeUint8Array(output + rowOffset, packed ?? row);
        }
        this.converted = true;
        if (motionJpeg) {
            this.motionCscUsed = true;
            return height >= 16 ? this.delay(thread, 9 * height) : 0;
        }
        return this.delay(thread, 60 + 6 * rows + Math.floor(width * 0.75), height === 0 ? -1 : 0);
    }

    private delay(thread: Thread, microseconds: number, result = 0) {
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
        return thread.delay(microseconds, AcceptCallbacks.NO, result);
    }
}

function readJpegInfo(input: Uint8Array) {
    if (input.length === 0) return SceKernelErrors.ERROR_JPEG_INVALID_DATA | 0;
    if (input[0] !== 0xff || input[1] !== 0xd8) return SceKernelErrors.ERROR_JPEG_NO_SOI | 0;

    let info: {width: number; height: number; ycbcrSize: number} | undefined;
    let hasHuffmanTable = false;
    for (let offset = 2; offset + 3 < input.length;) {
        if (input[offset++] !== 0xff) break;
        while (input[offset] === 0xff) offset++;
        const marker = input[offset++];
        const length = (input[offset] << 8) | input[offset + 1];
        if (length < 2 || offset + length > input.length) break;

        if (marker === 0xc0) { // Baseline start of frame.
            const precision = input[offset + 2];
            const height = (input[offset + 3] << 8) | input[offset + 4];
            const width = (input[offset + 5] << 8) | input[offset + 6];
            const components = input[offset + 7];
            if (precision !== 8 || !width || !height || !components || length !== 8 + components * 3) break;
            if (components !== 3 || input[offset + 9] !== 0x22 || input[offset + 12] !== 0x11 || input[offset + 15] !== 0x11) {
                return SceKernelErrors.ERROR_JPEG_UNSUPPORTED_COLOR_FORMAT | 0;
            }
            info = {width, height, ycbcrSize: width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2)};
        } else if (marker === 0xc4) {
            hasHuffmanTable = true;
        } else if (marker === 0xda) { // Start of scan.
            if (info && info.ycbcrSize <= 0x7fffffff) return {...info, hasHuffmanTable, scanOffset: offset - 2};
            break;
        } else if (marker === 0xd9) {
            break;
        }
        offset += length;
    }
    return SceKernelErrors.ERROR_JPEG_INVALID_DATA | 0;
}

function addDefaultHuffmanTables(input: Uint8Array, scanOffset: number) {
    // Standard luminance and chrominance tables from JPEG Annex K, packed as a DHT segment.
    const tables = atob('/8QBogAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoLEAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGR' +
        'oQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImK' +
        'kpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+foBAAMBAQEBAQEBAQE' +
        'AAAAAAAABAgMEBQYHCAkKCxEAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcY' +
        'GRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3' +
        'uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6');
    const result = new Uint8Array(input.length + tables.length);
    result.set(input.subarray(0, scanOffset));
    for (let index = 0; index < tables.length; index++) result[scanOffset + index] = tables.charCodeAt(index);
    result.set(input.subarray(scanOffset), scanOffset + tables.length);
    return result;
}
