import type {EmulatorContext} from '../../emu/context';
import {AcceptCallbacks} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32} from '../utils';

export class sceJpeg {
    private initialized = false;
    private decoderCreated = false;
    private converted = false;

    constructor(private context: EmulatorContext) {
        context.jpeg = this;
    }

    reset() {
        this.initialized = false;
        this.decoderCreated = false;
        this.converted = false;
    }

    @nativeFunction(0xAC9E70E6, 271)
    @I32 sceJpegInitMJpeg(@THREAD thread: Thread) {
        if (this.initialized) return SceKernelErrors.ERROR_JPEG_ALREADY_INIT;
        this.initialized = true;
        return this.converted ? 0 : this.delay(thread, 130);
    }

    @nativeFunction(0x9D47469C, 271)
    @I32 sceJpegCreateMJpeg(@I32 width: number, @I32 _height: number) {
        if (!this.initialized || this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        if (width > 1024) return SceKernelErrors.ERROR_JPEG_INVALID_SIZE;
        this.decoderCreated = true;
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
        this.reset();
        return this.delay(thread, 120);
    }

    @nativeFunction(0x8F2BB012, 271)
    @I32 sceJpegGetOutputInfo(@U32 input: number, @I32 size: number, @U32 colorInfo: number,
                            @I32 _dhtMode: number, @THREAD thread: Thread) {
        if ((input | size | (input + size)) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const memory = this.context.memory;
        if (!input || !memory.isValidAddress(input) || memory.availableAfterAddress(input) < size) {
            return this.delay(thread, 250, SceKernelErrors.ERROR_JPEG_NO_SOI);
        }
        const result = getYCbCrSize(memory.getPointerU8Array(input, size));
        if (result > 0 && colorInfo && (colorInfo & 0x80000003) === 0 && memory.isValidAddress(colorInfo) &&
            memory.availableAfterAddress(colorInfo) >= 4) {
            // Three components with half-resolution chroma in both directions.
            memory.writeInt32(colorInfo, 0x00020202);
        }
        return this.delay(thread, 250, result);
    }

    @nativeFunction(0x67F0ED84, 271)
    @I32 sceJpegCsc(@U32 output: number, @U32 input: number, @U32 dimensions: number, @I32 stride: number,
                   @U32 colorInfo: number, @THREAD thread: Thread) {
        const format = colorInfo & 0xfffff;
        if (format !== 0x20202 && format !== 0x20201 && format !== 0x20101) return SceKernelErrors.ERROR_JPEG_INVALID_COLORSPACE;
        const width = dimensions >>> 16, height = dimensions & 0xffff;
        const rows = Math.max(1, height);
        const xShift = ((format >>> 8) & 3) - 1, yShift = (format & 3) - 1;
        const lumaSize = width * rows;
        const chromaWidth = width >>> xShift;
        const chromaSize = Math.floor(lumaSize / (1 << (xShift + yShift)));
        const inputSize = lumaSize + chromaSize * 2;
        const rowStride = Math.max(0, stride) * 4;
        const outputSize = (rows - 1) * rowStride + width * 4;
        const memory = this.context.memory;
        if (!width || !memory.isValidAddress(input) || !memory.isValidAddress(output) ||
            inputSize > memory.availableAfterAddress(input) || outputSize > memory.availableAfterAddress(output)) {
            return SceKernelErrors.ERROR_JPEG_INVALID_VALUE;
        }

        const pixels = memory.readBytes(input, inputSize);
        const row = new Uint8Array(width * 4);
        const clampChannel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
        for (let y = 0; y < rows; y++) {
            const chromaRow = (y >>> yShift) * chromaWidth;
            for (let x = 0; x < width; x++) {
                const luma = pixels[y * width + x];
                const chroma = chromaRow + (x >>> xShift);
                const blueDifference = (pixels[lumaSize + chroma] ?? 128) - 128;
                const redDifference = (pixels[lumaSize + chromaSize + chroma] ?? 128) - 128;
                row[x * 4] = clampChannel(luma + 1.402 * redDifference);
                row[x * 4 + 1] = clampChannel(luma - 0.344136 * blueDifference - 0.714136 * redDifference);
                row[x * 4 + 2] = clampChannel(luma + 1.772 * blueDifference);
            }
            memory.writeUint8Array(output + y * rowStride, row);
        }
        this.converted = true;
        return this.delay(thread, 60 + 6 * rows + Math.floor(width * 0.75), height === 0 ? -1 : 0);
    }

    private delay(thread: Thread, microseconds: number, result = 0) {
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
        return thread.delay(microseconds, AcceptCallbacks.NO, result);
    }
}

function getYCbCrSize(input: Uint8Array) {
    if (input.length === 0) return SceKernelErrors.ERROR_JPEG_INVALID_DATA | 0;
    if (input[0] !== 0xff || input[1] !== 0xd8) return SceKernelErrors.ERROR_JPEG_NO_SOI | 0;

    let outputSize = 0;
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
            outputSize = Math.floor(width * height / 2) * 3;
        } else if (marker === 0xda) { // Start of scan.
            if (outputSize > 0 && outputSize <= 0x7fffffff) return outputSize;
            break;
        } else if (marker === 0xd9) {
            break;
        }
        offset += length;
    }
    return SceKernelErrors.ERROR_JPEG_INVALID_DATA | 0;
}
