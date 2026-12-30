import {encode} from 'jpeg-js';
import type {Memory} from '../../core/memory';
import {PixelConverter, PixelFormat} from '../../core/pixelformat';
import {crc32} from '../../format/zlib';
import type {Stream} from '../../global/stream';
import type {FileManager} from '../manager/file';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {VfsError} from '../vfs/errors';
import {FileOpenFlags} from '../vfs/vfs';

const screenshotRoot = 'ms0:/PSP/SCREENSHOT';

function validName(name: string) {
    return !!name && name !== '.' && name !== '..' && !/[\\/:]/.test(name);
}

export function screenshotTitleId(params: Stream) {
    return params.sliceFrom(0x5c).readStringz(12);
}

export function readScreenshot(memory: Memory, params: Stream) {
    const request = params.sliceFrom(0x38);
    const imageFormat = request.readUInt32(), quality = request.readUInt32();
    const framebuffer = request.readUInt32(), stride = request.readUInt32();
    const pixelFormat = request.readUInt32() as PixelFormat;
    const x = request.readUInt32(), y = request.readUInt32();
    const width = request.readUInt32(), height = request.readUInt32();
    const directory = screenshotTitleId(params);
    request.position = 0x30;
    const name = request.readString(192).split('\0', 1)[0];
    const rule = request.readUInt32();
    if (imageFormat !== 1 && imageFormat !== 2) return Errors.ERROR_SCREENSHOT_INVALID_IMAGE_TYPE;
    if (pixelFormat > PixelFormat.RGBA_8888) return Errors.ERROR_SCREENSHOT_INVALID_PIXEL_FORMAT;
    if (!width || !height || width > 480 || height > 272 || x + width > stride) return Errors.ERROR_SCREENSHOT_INVALID_EXTENT;
    if (!validName(directory)) return Errors.ERROR_SCREENSHOT_INVALID_TITLE_ID;
    if (!validName(name) || rule > 1) return Errors.ERROR_SCREENSHOT_INVALID_FILE_NAME;
    const bytes = PixelConverter.getSizeInBytes(pixelFormat, 1);
    const offset = (y * stride + x) * bytes;
    const pitch = stride * bytes, rowSize = width * bytes;
    const length = (height - 1) * pitch + rowSize;
    if (!memory.isValidAddress(framebuffer) || offset + length > memory.availableAfterAddress(framebuffer) || framebuffer % bytes) {
        return Errors.ERROR_SCREENSHOT_INVALID_FRAMEBUFFER;
    }
    const source = memory.readDisplay(framebuffer + offset, length, pitch, rowSize);
    const pixels = new Uint32Array(width * height);
    for (let row = 0; row < height; row++) {
        PixelConverter.decode(pixelFormat, source.subarray(row * pitch, row * pitch + rowSize),
            pixels.subarray(row * width, (row + 1) * width), false);
    }
    return {imageFormat, quality, directory, name, autonumber: rule === 1, width, height, pixels: new Uint8Array(pixels.buffer)};
}

function pngChunk(type: string, data: Uint8Array) {
    const chunk = new Uint8Array(12 + data.length);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, data.length);
    chunk.set(new TextEncoder().encode(type), 4);
    chunk.set(data, 8);
    view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
    return chunk;
}

async function encodePng(width: number, height: number, pixels: Uint8Array) {
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 6], 8);
    const pitch = width * 4;
    const rows = new Uint8Array((pitch + 1) * height);
    for (let row = 0; row < height; row++) rows.set(pixels.subarray(row * pitch, (row + 1) * pitch), row * (pitch + 1) + 1);
    const compressed = await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    return new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), pngChunk('IHDR', header),
        pngChunk('IDAT', new Uint8Array(compressed)), pngChunk('IEND', new Uint8Array(0))]).arrayBuffer();
}

async function encodeJpeg(width: number, height: number, pixels: Uint8Array, quality: number) {
    // The CommonJS build of jpeg-js requires Buffer, which browser workers lack.
    if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d');
        if (context) {
            const image = context.createImageData(width, height);
            image.data.set(pixels);
            context.putImageData(image, 0, 0);
            const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: quality / 100});
            if (blob.type === 'image/jpeg') return blob.arrayBuffer();
        }
    }
    return Uint8Array.from(encode({width, height, data: pixels}, quality).data).buffer;
}

function exists(error: unknown) {
    return error instanceof VfsError && error.code === Errors.ERROR_ERRNO_FILE_ALREADY_EXISTS;
}

function storageError(error: unknown, fallback: Errors) {
    if (error instanceof VfsError) {
        if (error.code === Errors.ERROR_ERRNO_READ_ONLY) return Errors.ERROR_SCREENSHOT_MEMORY_STICK_PROTECTED;
        if (error.code === Errors.ERROR_ERRNO_DEVICE_NO_FREE_SPACE) return Errors.ERROR_SCREENSHOT_MEMORY_STICK_NO_SPACE;
        if (error.code === Errors.ERROR_ERRNO_DEVICE_NOT_FOUND) return Errors.ERROR_SCREENSHOT_NO_MEMORY_STICK;
    }
    return fallback;
}

export async function listScreenshots(files: FileManager, directory: string, imageFormat?: number) {
    if (!validName(directory)) return Errors.ERROR_SCREENSHOT_INVALID_TITLE_ID;
    try {
        const listing = await files.openDirectoryAsync(`${screenshotRoot}/${directory}`);
        const extension = imageFormat === 1 ? /\.png$/i : imageFormat === 2 ? /\.jpe?g$/i : /\.(?:png|jpe?g)$/i;
        return listing.childs.flatMap(file => file.name && validName(file.name) && !file.isDirectory && extension.test(file.name)
            ? [{name: file.name, size: file.size, modified: file.timeLastModification.getTime()}] : [])
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
        if (error instanceof VfsError && error.code === Errors.ERROR_ERRNO_FILE_NOT_FOUND) return [];
        return storageError(error, Errors.ERROR_SCREENSHOT_OPEN_SAVE_DIR);
    }
}

export async function readScreenshotPreview(files: FileManager, directory: string, name: string) {
    const file = await files.openAsync(`${screenshotRoot}/${directory}/${name}`, FileOpenFlags.Read, 0);
    try {
        // A 480 x 272 screenshot fits easily within this bound, even as uncompressed RGBA.
        return file.entry.size <= 2 * 1024 * 1024 ? await file.entry.readAllAsync() : undefined;
    } finally {
        file.close();
    }
}

async function writeImage(files: FileManager, path: string, flags: FileOpenFlags, bytes: ArrayBuffer) {
    const file = await files.openAsync(path, flags, 0);
    try {
        const written = await file.entry.writeAllAsync(bytes);
        return written === bytes.byteLength ? 0 : Errors.ERROR_SCREENSHOT_INCOMPLETE_WRITE;
    } catch (error) {
        return storageError(error, Errors.ERROR_SCREENSHOT_WRITE_IMAGE);
    } finally {
        file.close();
    }
}

export async function writeScreenshot(files: FileManager, frame: Exclude<ReturnType<typeof readScreenshot>, number>, chosenName?: string) {
    const {imageFormat, quality, directory, name, autonumber, width, height, pixels} = frame;
    const suffix = imageFormat === 1 ? 'png' : 'jpeg';
    const bytes = imageFormat === 1 ? await encodePng(width, height, pixels) :
        await encodeJpeg(width, height, pixels, Math.min(quality || 80, 100));
    const folder = `${screenshotRoot}/${directory}`;
    if (chosenName) {
        if (!validName(chosenName)) return Errors.ERROR_SCREENSHOT_INVALID_FILE_NAME;
        return writeImage(files, `${folder}/${chosenName}`, FileOpenFlags.Write, bytes)
            .catch(error => storageError(error, Errors.ERROR_SCREENSHOT_OPEN_FILE));
    }
    for (const path of ['ms0:/PSP', screenshotRoot, folder]) {
        try { await files.mkdirAsync(path); }
        catch (error) {
            if (!exists(error)) return storageError(error, path === folder ? Errors.ERROR_SCREENSHOT_MKDIR_SAVE_DIR : Errors.ERROR_SCREENSHOT_MKDIR_ROOT);
        }
    }
    const flags = FileOpenFlags.Create | FileOpenFlags.Write | (autonumber || chosenName === '' ? FileOpenFlags.Excl : 0);
    const listing = autonumber ? await files.openDirectoryAsync(folder).catch(() => undefined) : undefined;
    if (autonumber && !listing) return Errors.ERROR_SCREENSHOT_OPEN_SAVE_DIR;
    const taken = new Set(listing?.childs.map(file => file.name?.toLowerCase()));
    for (let index = 1; index <= (autonumber ? 9999 : 1); index++) {
        const serial = autonumber ? `_${String(index).padStart(4, '0')}` : '';
        const filename = `${name}${serial}.${suffix}`;
        if (taken.has(filename.toLowerCase())) continue;
        const path = `${folder}/${filename}`;
        const result = await writeImage(files, path, flags, bytes).catch((error: unknown) => {
            return autonumber && exists(error) ? undefined : storageError(error, Errors.ERROR_SCREENSHOT_OPEN_FILE);
        });
        if (result !== undefined) return result;
    }
    return Errors.ERROR_SCREENSHOT_NUMBERED_SAVE_FAILED;
}
