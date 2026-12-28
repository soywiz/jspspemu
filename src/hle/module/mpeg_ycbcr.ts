import type {Memory} from '../../core/memory';
import type {AvcFrame} from '../../core/openh264';

const HEADER_SIZE = 128;

export function avcTileSizes(width: number, height: number) {
    const even = Math.ceil(width / 32) * height * 8;
    const odd = Math.floor(width / 32) * height * 8;
    return [even, odd, even, odd, even >> 1, odd >> 1, even >> 1, odd >> 1];
}

export function getAvcYCbCrSize(width: number, height: number, mode = 1) {
    if (mode === 2) return HEADER_SIZE;
    if (mode === 3 && width > 0 && width <= 480 && height > 0 && height <= 272) return width * height * 3 >> 1;
    if (mode !== 1) return 0;
    if (width <= 16 || width > 480 || height <= 0 || height > 272 || ((width | height) & 15)) return 0;
    return HEADER_SIZE + (width * height * 3 >> 1);
}

export function initAvcYCbCr(memory: Memory, address: number, width: number, height: number, mode: number) {
    const length = getAvcYCbCrSize(width, height, mode);
    if (!length || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < length) return false;
    if (mode === 3) {
        memory.memset(address, 16, width * height);
        memory.memset(address + width * height, 128, length - width * height);
        return true;
    }
    memory.memset(address, 0, HEADER_SIZE);
    const pointers = memory.getPointerStream(address + 16, 32)!;
    if (mode === 2) {
        for (let i = 0; i < 8; i++) pointers.writeUInt32(2);
        return true;
    }
    const sizes = avcTileSizes(width, height);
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
    for (const size of avcTileSizes(width, height)) {
        const pointer = descriptor.readUInt32();
        if (size && (!memory.isValidAddress(pointer) || memory.availableAfterAddress(pointer) < size)) return;
        planes.push(size ? memory.getPointerU8Array(pointer, size) : new Uint8Array(0));
        pointers.push(pointer);
    }
    return {planes, pointers};
}

export function writeAvcYCbCr(memory: Memory, address: number, frame: AvcFrame, pictures?: AvcFrame[], index = 0) {
    if (!frame.yuv) return false;
    const width = (frame.width + 15) & ~15;
    const height = (frame.height + 15) & ~15;
    if (!getAvcYCbCrSize(width, height)) return false;
    // Mode 2 references the Media Engine's output slot instead of owning eight planes.
    if (pictures && memory.isValidAddress(address) && memory.availableAfterAddress(address) >= 52 &&
        memory.readUInt32(address + 16) === 2) {
        memory.getPointerStream(address, 16)!.writeUInt32(height >> 4).writeUInt32(width >> 4).writeUInt32(0).writeUInt32(0);
        memory.writeInt32(address + 48, index);
        pictures[index] = frame;
        return true;
    }
    const buffers = getPlanes(memory, address, width, height);
    if (!buffers) return false;
    const {planes, pointers} = buffers;
    tileAvcYCbCr(frame, frame.yuv, planes, width, height);
    finishAvcYCbCr(memory, address, width, height, planes, pointers);
    return true;
}

export function tileAvcYCbCr(frame: Pick<AvcFrame, 'width' | 'height'>, yuv: NonNullable<AvcFrame['yuv']>, planes: Uint8Array[], width: number, height: number) {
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
}

function finishAvcYCbCr(memory: Memory, address: number, width: number, height: number, planes: Uint8Array[], pointers: number[]) {
    memory.getPointerStream(address, 16)!.writeUInt32(height >> 4).writeUInt32(width >> 4).writeUInt32(0).writeUInt32(0);
    for (const [index, plane] of planes.entries()) {
        if (plane.length) memory.invalidateDataRange.dispatch(pointers[index], pointers[index] + plane.length);
    }
}

function referencedPicture(memory: Memory, address: number, pictures: AvcFrame[]) {
    return memory.availableAfterAddress(address) >= 52 ? pictures[memory.readUInt32(address + 48)] : undefined;
}

export function copyAvcYCbCr(memory: Memory, destination: number, source: number, pictures: AvcFrame[]) {
    if (!memory.isValidAddress(source) || memory.availableAfterAddress(source) < 48) return false;
    if (memory.readUInt32(source + 16) === 2) {
        const picture = referencedPicture(memory, source, pictures);
        return !!picture && writeAvcYCbCr(memory, destination, picture);
    }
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

function planarPicture(memory: Memory, address: number, pictures: AvcFrame[]) {
    if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < 48) return;
    if (memory.readUInt32(address + 16) === 2) return referencedPicture(memory, address, pictures);
    const width = memory.readUInt32(address + 4) * 16;
    const height = memory.readUInt32(address) * 16;
    if (!getAvcYCbCrSize(width, height)) return;
    const buffers = getPlanes(memory, address, width, height);
    if (!buffers) return;
    return {width, height, yuv: untileAvcYCbCr(buffers.planes, width, height)};
}

export function untileAvcYCbCr(planes: readonly Uint8Array[], width: number, height: number) {
    const y = new Uint8Array(width * height);
    const cb = new Uint8Array(y.length >> 2), cr = new Uint8Array(y.length >> 2);
    // Read guest-owned mode 1 tiles, including any edits since decode.
    for (let tile = 0; tile < width; tile += 16) {
        const column = (tile >> 4) & 1;
        const offset = (tile >> 5) * (height >> 1) * 16;
        for (let row = 0; row < height; row++) {
            const plane = planes[column + (row & 1) * 2];
            const src = offset + (row >> 1) * 16;
            y.set(plane.subarray(src, src + 16), row * width + tile);
        }
        for (let row = 0; row < height >> 1; row++) {
            const plane = planes[4 + column + (row & 1) * 2];
            const src = (offset >> 1) + (row >> 1) * 16;
            const dst = (row * width + tile) >> 1;
            for (let i = 0; i < 8; i++) {
                cb[dst + i] = plane[src + i * 2];
                cr[dst + i] = plane[src + i * 2 + 1];
            }
        }
    }
    return {y, cb, cr};
}

export function exportAvcYuv420(memory: Memory, destination: number, source: number, pictures: AvcFrame[]) {
    const frame = planarPicture(memory, source, pictures);
    if (!frame?.yuv || !memory.isValidAddress(destination)) return;
    const {width, height, yuv} = frame;
    // The last 16-pixel column of a 112 mod 128 picture gets a partner.
    const stride = (width & 0x70) === 0x70 ? width + 16 : width;
    const length = stride * height * 3 >> 1;
    if ((width | height) & 1 || memory.availableAfterAddress(destination) < length) return;
    const output = memory.getPointerU8Array(destination, length);
    let offset = 0;
    for (const plane of [yuv.y, yuv.cb, yuv.cr]) {
        const shift = plane === yuv.y ? 0 : 1;
        if (stride === width) {
            output.set(plane, offset);
            offset += plane.length;
        } else {
            const row = width >> shift;
            for (let i = 0; i < plane.length; i += row) {
                output.set(plane.subarray(i, i + row), offset);
                offset += stride >> shift;
            }
        }
    }
    memory.invalidateDataRange.dispatch(destination, destination + length);
    return (stride << 16) | height;
}

export function convertAvcYCbCr(memory: Memory, address: number, x: number, y: number, width: number, height: number,
        pictures: AvcFrame[]) {
    if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < 48) return;
    if (memory.readUInt32(address + 16) === 2) {
        const frame = referencedPicture(memory, address, pictures);
        if (!frame || x + width > frame.width || y + height > frame.height) return;
        if (width === frame.width && height === frame.height) return frame;
        const rgba = new Uint8Array(width * height * 4);
        for (let row = 0; row < height; row++) {
            const start = ((row + y) * frame.width + x) * 4;
            rgba.set(frame.rgba.subarray(start, start + width * 4), row * width * 4);
        }
        return {width, height, rgba};
    }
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
