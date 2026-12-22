import type {Memory} from '../../core/memory';
import type {AvcFrame} from '../../core/openh264';

const HEADER_SIZE = 128;

function planeSizes(width: number, height: number) {
    const even = Math.ceil(width / 32) * height * 8;
    const odd = Math.floor(width / 32) * height * 8;
    return [even, odd, even, odd, even >> 1, odd >> 1, even >> 1, odd >> 1];
}

export function getAvcYCbCrSize(width: number, height: number) {
    if (width <= 16 || width > 480 || height <= 0 || height > 272 || ((width | height) & 15)) return 0;
    return HEADER_SIZE + (width * height * 3 >> 1);
}

export function initAvcYCbCr(memory: Memory, address: number, width: number, height: number, length: number) {
    if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < length) return false;
    memory.memset(address, 0, HEADER_SIZE);
    const pointers = memory.getPointerStream(address + 16, 32)!;
    const sizes = planeSizes(width, height);
    let plane = address + HEADER_SIZE;
    for (const index of [0, 2, 4, 6, 1, 3, 5, 7]) {
        pointers.sliceFrom(index * 4).writeUInt32(plane);
        plane += sizes[index];
    }
    return true;
}

function getPlanes(memory: Memory, address: number, width: number, height: number) {
    if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < 48) return;
    const descriptor = memory.getPointerStream(address + 16, 32)!;
    const planes: Uint8Array[] = [];
    const pointers: number[] = [];
    for (const size of planeSizes(width, height)) {
        const pointer = descriptor.readUInt32();
        if (size && (!memory.isValidAddress(pointer) || memory.availableAfterAddress(pointer) < size)) return;
        planes.push(size ? memory.getPointerU8Array(pointer, size) : new Uint8Array(0));
        pointers.push(pointer);
    }
    return {planes, pointers};
}

export function writeAvcYCbCr(memory: Memory, address: number, frame: AvcFrame) {
    const {yuv} = frame;
    if (!yuv) return false;
    const width = (frame.width + 15) & ~15;
    const height = (frame.height + 15) & ~15;
    if (!getAvcYCbCrSize(width, height)) return false;
    const buffers = getPlanes(memory, address, width, height);
    if (!buffers) return false;
    const {planes, pointers} = buffers;
    const chromaWidth = (frame.width + 1) >> 1;

    // The Media Engine splits even and odd scanlines and alternating 16-pixel columns into separate buffers.
    for (let tile = 0; tile < width; tile += 16) {
        const column = (tile >> 4) & 1;
        const offset = (tile >> 5) * (height >> 1) * 16;
        for (let row = 0; row < height; row++) {
            const luma = planes[column + (row & 1) * 2];
            const dst = offset + (row >> 1) * 16;
            const src = Math.min(row, frame.height - 1) * frame.width;
            for (let x = 0; x < 16; x++) luma[dst + x] = yuv.y[src + Math.min(tile + x, frame.width - 1)];
        }
        for (let row = 0; row < height >> 1; row++) {
            const chroma = planes[4 + column + (row & 1) * 2];
            const dst = (offset >> 1) + (row >> 1) * 16;
            const src = Math.min(row, (frame.height - 1) >> 1) * chromaWidth;
            for (let x = 0; x < 16; x += 2) {
                const index = src + Math.min((tile + x) >> 1, chromaWidth - 1);
                chroma[dst + x] = yuv.cb[index];
                chroma[dst + x + 1] = yuv.cr[index];
            }
        }
    }
    finishAvcYCbCr(memory, address, width, height, planes, pointers);
    return true;
}

function finishAvcYCbCr(memory: Memory, address: number, width: number, height: number, planes: Uint8Array[], pointers: number[]) {
    memory.getPointerStream(address, 16)!.writeUInt32(height >> 4).writeUInt32(width >> 4).writeUInt32(0).writeUInt32(0);
    for (const [index, plane] of planes.entries()) {
        if (plane.length) memory.invalidateDataRange.dispatch(pointers[index], pointers[index] + plane.length);
    }
}

export function copyAvcYCbCr(memory: Memory, destination: number, source: number) {
    if (!memory.isValidAddress(source) || memory.availableAfterAddress(source) < 48) return false;
    const height = memory.readUInt32(source) * 16;
    const width = memory.readUInt32(source + 4) * 16;
    if (!getAvcYCbCrSize(width, height)) return false;
    // Both descriptors own their plane pointers. The player can recycle the
    // decoded picture as soon as its display copy has been made.
    const src = getPlanes(memory, source, width, height);
    const dst = getPlanes(memory, destination, width, height);
    if (!src || !dst) return false;
    for (let i = 0; i < dst.planes.length; i++) dst.planes[i].set(src.planes[i]);
    finishAvcYCbCr(memory, destination, width, height, dst.planes, dst.pointers);
    return true;
}

export function convertAvcYCbCr(memory: Memory, address: number, x: number, y: number, width: number, height: number) {
    if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < 48) return;
    const sourceHeight = memory.readUInt32(address) * 16;
    const sourceWidth = memory.readUInt32(address + 4) * 16;
    if (!getAvcYCbCrSize(sourceWidth, sourceHeight) || x + width > sourceWidth || y + height > sourceHeight) return;
    const buffers = getPlanes(memory, address, sourceWidth, sourceHeight);
    if (!buffers) return;
    const {planes} = buffers;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let row = y, dst = 0; row < y + height; row++) {
        for (let pixel = x; pixel < x + width; pixel++) {
            const column = (pixel >> 4) & 1;
            const tile = pixel >> 5;
            const luma = planes[column + (row & 1) * 2];
            const chroma = planes[4 + column + ((row >> 1) & 1) * 2];
            const yy = luma[(tile * (sourceHeight >> 1) + (row >> 1)) * 16 + (pixel & 15)];
            const uv = (tile * (sourceHeight >> 2) + (row >> 2)) * 16 + (pixel & 14);
            const luminance = 298 * (yy - 16) + 128;
            const cb = chroma[uv] - 128;
            const cr = chroma[uv + 1] - 128;
            rgba[dst++] = (luminance + 409 * cr) >> 8;
            rgba[dst++] = (luminance - 100 * cb - 208 * cr) >> 8;
            rgba[dst++] = (luminance + 516 * cb) >> 8;
            dst++;
        }
    }
    return {width, height, rgba: new Uint8Array(rgba.buffer)};
}
