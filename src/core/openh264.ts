import {downloadFileAsync} from '../global/async';
import {registerStatePrototype} from '../global/state_callback';
import type {PspGpu} from './gpu/gpu_core';
import {Memory} from './memory';
import {PixelFormat} from './pixelformat';

interface DecoderExports {
    memory: WebAssembly.Memory;
    _initialize(): void;
    ok_alloc(size: number): number;
    ok_free(pointer: number): void;
    ok_decoder_create(): number;
    ok_decoder_destroy(decoder: number): void;
    ok_decoder_decode(decoder: number, input: number, size: number, pts: bigint): number;
    ok_decoder_flush(decoder: number): number;
    ok_decoder_frame_width(decoder: number): number;
    ok_decoder_frame_height(decoder: number): number;
    ok_decoder_frame_pts(decoder: number): bigint;
    ok_decoder_frame_plane(decoder: number, plane: number, stride: number): number;
}

export interface AvcFrame {
    width: number;
    height: number;
    rgba: Uint8Array;
    timestamp?: number;
    yuv?: {y: Uint8Array; cb: Uint8Array; cr: Uint8Array};
}

let compiledModule: Promise<WebAssembly.Module> | undefined;
let readyModule: WebAssembly.Module | undefined;

async function loadModule() {
    const url = typeof XMLHttpRequest === 'undefined'
        ? require.resolve('@enaium/openh264-kmp/openh264_wasm.wasm', {paths: [__dirname, process.cwd()]})
        : 'data/codecs/openh264.wasm';
    return WebAssembly.compile(await downloadFileAsync(url));
}

function prepareOpenH264() {
    return compiledModule ??= loadModule().then(module => readyModule = module, error => {
        compiledModule = undefined;
        throw error;
    });
}

const instances = new WeakMap<OpenH264Decoder, DecoderExports>();

export class OpenH264Decoder {
    private input = 0;
    private capacity = 0;
    private heap: Uint8Array;

    private constructor(wasm: DecoderExports, private handle: number) {
        this.heap = new Uint8Array(wasm.memory.buffer);
        instances.set(this, wasm);
    }

    static async create() {
        const wasm = this.instantiate(await prepareOpenH264());
        const handle = wasm.ok_decoder_create();
        if (!handle) throw new Error('Could not create the OpenH264 decoder');
        return new OpenH264Decoder(wasm, handle);
    }

    private static instantiate(module: WebAssembly.Module) {
        let wasm!: DecoderExports;
        const view = () => new DataView(wasm.memory.buffer);
        const decoder = new TextDecoder();
        const instance = new WebAssembly.Instance(module, {
            env: {emscripten_notify_memory_growth() {}},
            wasi_snapshot_preview1: {
                clock_time_get(clock: number, _precision: bigint, out: number) {
                    const milliseconds = clock === 0 || typeof performance === 'undefined' ? Date.now() : performance.now();
                    const nanos = BigInt(Math.floor(milliseconds)) * BigInt(1000000) + BigInt(Math.floor(milliseconds % 1 * 1e6));
                    view().setBigUint64(out, nanos, true);
                    return 0;
                },
                fd_write(_fd: number, iovs: number, count: number, written: number) {
                    const data = view();
                    let total = 0;
                    for (let index = 0; index < count; index++) {
                        const pointer = data.getUint32(iovs + index * 8, true);
                        const size = data.getUint32(iovs + index * 8 + 4, true);
                        const message = decoder.decode(new Uint8Array(data.buffer, pointer, size)).trim();
                        if (message) console.warn(message);
                        total += size;
                    }
                    data.setUint32(written, total, true);
                    return 0;
                },
                fd_close() { return 8; }, // WASI EBADF
                fd_seek() { return 8; },
            },
        });
        wasm = instance.exports as unknown as DecoderExports;
        wasm._initialize();
        return wasm;
    }

    private getInstance() {
        const existing = instances.get(this);
        if (existing && existing.memory.buffer === this.heap.buffer) return existing;
        if (!readyModule) throw new Error('The saved OpenH264 decoder is unavailable');
        const wasm = OpenH264Decoder.instantiate(readyModule);
        const growth = (this.heap.byteLength - wasm.memory.buffer.byteLength) / 65536;
        if (growth < 0 || !Number.isInteger(growth)) throw new Error('Invalid OpenH264 memory size');
        if (growth) wasm.memory.grow(growth);
        new Uint8Array(wasm.memory.buffer).set(this.heap);
        this.updateHeap(wasm);
        instances.set(this, wasm);
        return wasm;
    }

    private updateHeap(wasm: DecoderExports) {
        if (this.heap.buffer !== wasm.memory.buffer) this.heap = new Uint8Array(wasm.memory.buffer);
    }

    decode(unit: Uint8Array, includeYuv = false, timestamp = 0) {
        const wasm = this.getInstance();
        try {
            if (unit.length + 4 > this.capacity) {
                const capacity = Math.max((unit.length + 7) & ~3, this.capacity * 2);
                const input = wasm.ok_alloc(capacity);
                if (!input) throw new Error('Could not allocate the OpenH264 input buffer');
                wasm.ok_free(this.input);
                this.input = input;
                this.capacity = capacity;
            }
            new Uint8Array(wasm.memory.buffer, this.input, unit.length).set(unit);
            return wasm.ok_decoder_decode(this.handle, this.input, unit.length, BigInt(timestamp)) === 1 ?
                this.readFrame(wasm, includeYuv) : undefined;
        } finally {
            this.updateHeap(wasm);
        }
    }

    flush(includeYuv = false) {
        const wasm = this.getInstance();
        try { return wasm.ok_decoder_flush(this.handle) === 1 ? this.readFrame(wasm, includeYuv) : undefined; }
        finally { this.updateHeap(wasm); }
    }

    close() {
        if (!this.handle) return;
        const wasm = this.getInstance();
        wasm.ok_free(this.input);
        wasm.ok_decoder_destroy(this.handle);
        this.handle = 0;
    }

    private readFrame(wasm: DecoderExports, includeYuv: boolean): AvcFrame {
        const {handle} = this;
        const width = wasm.ok_decoder_frame_width(handle);
        const height = wasm.ok_decoder_frame_height(handle);
        if (width <= 0 || width > 720 || height <= 0 || height > 480) throw new Error('Invalid PSP AVC dimensions');
        const rgba = new Uint8ClampedArray(width * height * 4);
        const heap = new Uint8Array(wasm.memory.buffer);
        const scratch = this.input + this.capacity - 4;
        const strides = new Uint32Array(heap.buffer, scratch, 1);
        const y = wasm.ok_decoder_frame_plane(handle, 0, scratch), yStride = strides[0];
        const u = wasm.ok_decoder_frame_plane(handle, 1, scratch), uStride = strides[0];
        const v = wasm.ok_decoder_frame_plane(handle, 2, scratch), vStride = strides[0];
        for (let row = 0, dst = 0; row < height; row++) {
            const yRow = y + row * yStride;
            const uRow = u + (row >> 1) * uStride;
            const vRow = v + (row >> 1) * vStride;
            for (let x = 0; x < width; x++) {
                const luma = 298 * (heap[yRow + x] - 16) + 128;
                const cb = heap[uRow + (x >> 1)] - 128;
                const cr = heap[vRow + (x >> 1)] - 128;
                rgba[dst++] = (luma + 409 * cr) >> 8;
                rgba[dst++] = (luma - 100 * cb - 208 * cr) >> 8;
                rgba[dst++] = (luma + 516 * cb) >> 8;
                rgba[dst++] = 0;
            }
        }
        const frame: AvcFrame = {width, height, rgba: new Uint8Array(rgba.buffer)};
        const timestamp = wasm.ok_decoder_frame_pts(handle);
        if (timestamp) frame.timestamp = Number(timestamp);
        if (includeYuv) {
            const copyPlane = (start: number, stride: number, columns: number, rows: number) => {
                const plane = new Uint8Array(columns * rows);
                for (let row = 0; row < rows; row++) {
                    const offset = start + row * stride;
                    plane.set(heap.subarray(offset, offset + columns), row * columns);
                }
                return plane;
            };
            const chromaWidth = (width + 1) >> 1;
            const chromaHeight = (height + 1) >> 1;
            frame.yuv = {y: copyPlane(y, yStride, width, height), cb: copyPlane(u, uStride, chromaWidth, chromaHeight),
                cr: copyPlane(v, vStride, chromaWidth, chromaHeight)};
        }
        return frame;
    }
}

registerStatePrototype('video.OpenH264Decoder', OpenH264Decoder.prototype, prepareOpenH264);

export function writeVideoFrame(memory: Memory, address: number, size: number, frame: AvcFrame, stride: number,
                                format: PixelFormat, ge: Pick<PspGpu, 'finishRenderTargetWrites'>) {
    if (!Memory.isVramAddress(address)) {
        writeVideoPixels(memory.getPointerU8Array(address, size), frame, stride, format);
    } else {
        // A stalled list can already have cleared this buffer. Submit that
        // batch before the new video rows reach the GE with the next stall.
        ge.finishRenderTargetWrites();
        // The game can flip directly to a decoded frame without drawing a GE
        // overlay. Publish only the visible pixels, leaving pitch padding alone.
        const {width, height, rgba} = frame;
        const bytes = format === PixelFormat.RGBA_8888 ? 4 : 2;
        const packed = bytes === 2 ? new Uint8Array(width * bytes) : undefined;
        for (let y = 0; y < height; y++) {
            const row = rgba.subarray(y * width * 4, (y + 1) * width * 4);
            if (packed) writeVideoPixels(packed, {width, height: 1, rgba: row}, width, format);
            memory.writeUint8Array(address + y * stride * bytes, packed ?? row);
        }
    }
    memory.invalidateDataRange.dispatch(address, address + size);
}

export function writeVideoPixels(output: Uint8Array, frame: AvcFrame, stride: number, format: PixelFormat) {
    const {rgba, width, height} = frame;
    if (format === PixelFormat.RGBA_8888) {
        for (let row = 0; row < height; row++) {
            const start = row * width * 4;
            output.set(rgba.subarray(start, start + width * 4), row * stride * 4);
        }
        return;
    }

    const redBits = format === PixelFormat.RGBA_4444 ? 4 : 5;
    const greenBits = format === PixelFormat.RGBA_5650 ? 6 : redBits;
    for (let row = 0, src = 0; row < height; row++) {
        for (let x = 0, dst = row * stride * 2; x < width; x++, src += 4) {
            const red = rgba[src] >> (8 - redBits);
            const green = rgba[src + 1] >> (8 - greenBits);
            const blue = rgba[src + 2] >> (8 - redBits);
            const pixel = red | (green << redBits) | (blue << (redBits + greenBits));
            output[dst++] = pixel;
            output[dst++] = pixel >> 8;
        }
    }
}
