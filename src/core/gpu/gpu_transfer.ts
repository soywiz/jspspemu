import {Memory} from '../memory';
import {PixelFormat} from '../pixelformat';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {GpuState, NumericEnum, TestFunctionEnum, TextureEffect, TextureMapMode, VertexInfo} from './gpu_state';
import {ProjectedSpriteBuffer} from './gpu_sprite';
import {hasIdentityWorldView} from './gpu_vertex';

function stripVertices(memory: Memory, address: number) {
    if (Memory.isVramAddress(address) || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < 20) return;
    return memory.readGeBytes(address, 20).slice();
}

const projectedStrip = new ProjectedSpriteBuffer();

// Small reduction passes immediately copied to RAM would otherwise require a
// synchronous GPU read for each strip. Evaluate just the samples kept by pack().
function reduceVramStrip(memory: Memory, state: GpuState, format: VertexInfo, scale: number) {
    const {texture, frameBuffer, depthTest, data, viewport, offset, clipPlane, projectionMatrix: p} = state;
    const mip = texture.mipmap, multiply = state.blending.enabled;
    const dst = Memory.DEFAULT_FRAME_ADDRESS + (frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
    if (!scale || !Number.isInteger(scale) || state.drawPixelFormat !== PixelFormat.RGBA_8888 ||
        frameBuffer.width !== 256 || (dst & 1023) !== 960 || texture.pixelFormat !== PixelFormat.RGBA_8888 ||
        mip.address < Memory.DEFAULT_FRAME_ADDRESS || mip.address + 512 * 512 * 4 > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE ||
        mip.rowStride !== 512 || mip.textureWidth !== 512 || mip.textureHeight !== 512 ||
        texture.filterMinification !== 1 || texture.filterMagnification !== 1 ||
        texture.textureMapMode !== TextureMapMode.GU_TEXTURE_COORDS || texture.scaleU !== 1 || texture.scaleV !== 1 ||
        texture.offsetU !== 0 || texture.offsetV !== 0 || state.fog.enabled || state.lightning.enabled ||
        (depthTest.enabled && (depthTest.func !== TestFunctionEnum.Always || !depthTest.mask ||
            depthTest.minZ !== 0 || depthTest.maxZ !== 65535)) ||
        // ADD with destination color as the source factor and fixed black as the destination factor.
        (multiply && ((data[Op.ALPHA] & 0xffffff) !== 0xa0 || (data[Op.DFIX] & 0xffffff))) ||
        p[1] !== 0 || p[3] !== 0 || p[4] !== 0 || p[7] !== 0 || p[8] !== 0 || p[9] !== 0 || p[11] !== 0 || p[15] !== 1 ||
        !hasIdentityWorldView(state)) return;

    const vertices = stripVertices(memory, state.vertexAddress);
    if (!vertices) return;
    const {x, y, width, height} = viewport;
    const corners = projectedStrip.expand(vertices, format, p,
        {x, y, width, height, offsetX: offset.x, offsetY: offset.y});
    const next = ProjectedSpriteBuffer.stride / 4;
    const screenX = (i: number) => Math.round(corners[i] * width + x - offset.x);
    const screenY = (i: number) => Math.round(corners[i + 1] * height + y - offset.y);
    const rows = screenY(next);
    if (screenX(0) !== 0 || screenY(0) !== 0 || screenX(next) !== 16 || !(rows > 0 && rows <= 128) ||
        Math.abs(corners[next + 2]) > 1 || clipPlane.left || clipPlane.top || clipPlane.drawRight < 15 ||
        clipPlane.drawBottom < rows - 1 || dst + (rows - 1) * 1024 + 64 > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;

    // Projected short UVs have 15 fractional bits. Match the four-bit GE
    // filter weights and keep both taps inside the texture without wrapping.
    const center = (Math.floor(scale / 2) + 0.5) / scale;
    const coords = (axis: number, count: number) => {
        const start = corners[axis], step = (corners[next + axis] - start) / count;
        const values = new Int32Array(count);
        for (let i = 0; i < count; i++) {
            const coord = Math.floor((start + (i + center) * step) / 4) - 8;
            if (!(coord >= 0 && coord < 511 * 16)) return;
            values[i] = coord;
        }
        return values;
    };
    const uv = ProjectedSpriteBuffer.textureOffset / 4;
    const u = coords(uv, 16), v = coords(uv + 1, rows);
    if (!u || !v) return;
    const src = memory.getPointerU8Array(mip.address, ((Math.max(v[0], v[rows - 1]) >> 4) + 2) * 2048);
    const target = memory.getPointerU8Array(dst, (rows - 1) * 1024 + 64);
    // The bottom filter tap can sample the old first destination row.
    // Finish sampling before publishing any writes, including stencil bytes.
    const output = new Uint8Array(rows * 64);
    for (let row = 0; row < rows; row++) {
        const fy = v[row] & 15;
        for (let col = 0; col < 16; col++) {
            const fx = u[col] & 15;
            const source = (v[row] >> 4) * 2048 + (u[col] >> 4) * 4;
            const out = row * 64 + col * 4, old = row * 1024 + col * 4;
            for (let c = 0; c < 3; c++) {
                const a = source + c, b = a + 2048;
                const top = (src[a] * (16 - fx) + src[a + 4] * fx) >> 4;
                const bottom = (src[b] * (16 - fx) + src[b + 4] * fx) >> 4;
                const sample = (top * (16 - fy) + bottom * fy) >> 4;
                output[out + c] = multiply ? Math.round(sample * target[old + c] / 255) : sample;
            }
            output[out + 3] = target[old + 3];
        }
    }
    for (let row = 0; row < rows; row++) {
        const start = dst + row * 1024;
        target.set(output.subarray(row * 64, row * 64 + 64), row * 1024);
        memory.markVramWrite(start, 64);
        memory.invalidateDataRange.dispatch(start, start + 64);
    }
    return vertices;
}

// Some effects use the last 64 bytes of each 1024-byte VRAM row as a
// temporary strip, switching between 16-bit and 32-bit views on every draw.
// Copy the actual columns instead of resolving an entire page at each switch.
export function copyVramStrip(memory: Memory, state: GpuState, vertex: VertexInfo, bilinearScale = 0) {
    const {data, texture, frameBuffer} = state;
    const short = (NumericEnum.Short << 7) | NumericEnum.Short;
    const type = data[Op.VERTEXTYPE] & 0xffffff;
    if ((type & 0x7fffff) !== short || !state.isTextured || texture.swizzled ||
        texture.effect !== TextureEffect.Replace || texture.fragment2X ||
        state.dithering.enabled || state.logicOp.enabled || state.stencil.enabled ||
        state.alphaTest.enabled || state.colorTest.enabled || (data[Op.PMSKC] & 0xffffff)) return;
    if (type === short) return reduceVramStrip(memory, state, vertex, bilinearScale);
    if (texture.filterMinification || texture.filterMagnification || state.blending.enabled || state.depthTest.enabled) return;

    const mip = texture.mipmap, format = state.drawPixelFormat;
    const height = 272, stripBytes = 64;
    if (!Memory.isVramAddress(mip.address) || mip.rowStride !== 512 || mip.sampledHeight < height) return;
    const indexed = texture.pixelFormat === PixelFormat.PALETTE_T16;
    const rgba = format === PixelFormat.RGBA_8888;
    const bytes = rgba ? 4 : 2, pitch = frameBuffer.width * bytes;
    const base = Memory.DEFAULT_FRAME_ADDRESS + (frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
    const scratch = pitch === 1024 && (base & 1023) === 1024 - stripBytes;
    if (indexed) {
        if (!scratch || format !== PixelFormat.RGBA_5650 || texture.clut.pixelFormat !== format) return;
    } else {
        if (texture.pixelFormat !== format || (mip.address & Memory.EDRAM_SIZE)) return;
        if (rgba) {
            if (!scratch) return;
        } else if (format !== PixelFormat.RGBA_5650 || pitch !== 2048 || (mip.address & 1023) !== 1024 - stripBytes) return;
    }

    const vertices = stripVertices(memory, state.vertexAddress);
    if (!vertices) return;
    const [u,v,x,y,,u2,v2,x2,y2] = new Uint16Array(vertices.buffer);
    const scissor = state.clipPlane;
    if (y || v || y2 !== height || v2 !== height || (scratch ? x : u) !== 0 ||
        (x2 - x) * bytes !== stripBytes || u2 - u !== (indexed ? 16 : x2 - x) ||
        x2 > frameBuffer.width || u2 > mip.sampledWidth || (data[Op.SCISSOR1] & 0xffffff) ||
        scissor.drawRight < x2 - 1 || scissor.drawBottom < y2 - 1) return;

    const source = mip.address + u * bytes, destination = base + x * bytes;
    const srcPitch = mip.rowStride * bytes, srcSize = (height - 1) * srcPitch + (u2 - u) * bytes;
    const dstSize = (height - 1) * pitch + stripBytes;
    if ((source & 31) || (destination & 3) ||
        (mip.address & (Memory.EDRAM_SIZE - 1)) + u * bytes + srcSize > Memory.EDRAM_SIZE ||
        destination + dstSize > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
    const range = memory.vramMappedRange(source, srcSize);
    if (destination < range.start + range.size && range.start < destination + dstSize) return;

    const dst = memory.getPointerU32Array(destination, dstSize);
    const src = indexed ? undefined : memory.getPointerU32Array(source, srcSize);
    const {snapshot, shift, mask, indexOffset} = texture.clut;
    const palette = new Uint16Array(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength / 2);
    for (let row = 0; row < height; row++) {
        const out = row * pitch / 4;
        if (src) {
            const start = row * srcPitch / 4;
            // In 8888, alpha belongs to stencil and survives an RGB draw.
            if (rgba) {
                for (let i = 0; i < 16; i++) dst[out + i] = (src[start + i] & 0xffffff) | (dst[out + i] & 0xff000000);
            } else dst.set(src.subarray(start, start + 16), out);
        } else {
            // Each aligned 32-byte run is contiguous even in a banked mirror.
            const indices = memory.getPointerU16Array(source + row * srcPitch, 32);
            for (let i = 0; i < 16; i++) {
                const color = palette[((indices[i] >>> shift) & mask) | indexOffset];
                dst[out + i] = color | (color << 16);
            }
        }
        const start = destination + row * pitch;
        memory.markVramWrite(start, stripBytes);
        memory.invalidateDataRange.dispatch(start, start + stripBytes);
    }
    return vertices;
}

export function transferUsesVram(strideAndAddress: number) {
    const upperAddress = (strideAndAddress << 8) & 0x0F000000;
    return upperAddress === Memory.DEFAULT_FRAME_ADDRESS;
}

function transferRegion(address: number, strideAndAddress: number, position: number, pixelSize: number) {
    const base = (address & 0xFFFFF0) | ((strideAndAddress << 8) & 0x0F000000);
    const stride = strideAndAddress & 0x7F8;
    const rowBytes = stride > 0x400 ? 0 : stride * pixelSize;
    const x = (position & 0x3FF) * pixelSize;
    const y = (position >> 10) & 0x3FF;
    const vram = transferUsesVram(strideAndAddress);
    return {start: base + y * rowBytes + x, rowBytes, vram};
}

function transferSize(data: Uint32Array, command: number) {
    const pixelSize = (command & 1) ? 4 : 2;
    const size = data[Op.TRXSIZE];
    return {pixelSize, widthBytes: ((size & 0x3FF) + 1) * pixelSize, height: ((size >> 10) & 0x3FF) + 1};
}

export function geUploadRange(memory: Memory, data: Uint32Array, command: number) {
    if (transferUsesVram(data[Op.TRXSBW])) return;
    const {pixelSize, widthBytes, height} = transferSize(data, command);
    const {start, rowBytes, vram} = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const size = (height - 1) * rowBytes + widthBytes;
    // Mirrored, wrapping or partially mapped copies need the full GE barrier.
    const base = vram ? Memory.DEFAULT_FRAME_ADDRESS : Memory.MAIN_OFFSET;
    const capacity = vram ? Memory.EDRAM_SIZE : memory.mainRamSize;
    if (start >= base && start + size <= base + capacity) return {start, size, base, capacity, vram};
}

function validRange(memory: Memory, start: number, bytes: number) {
    return memory.isValidAddress(start) && memory.isValidAddress(start + bytes - 1) &&
        memory.availableAfterAddress(start) >= bytes;
}

function copyTransferRow(memory: Memory, source: number, destination: number, length: number,
                         sourceVram: boolean, destinationVram: boolean) {
    // The GE reads four 16-byte blocks at a time. Writes to live blocks can feed a later read.
    const slotSize = 16;
    const slots = new Uint8Array(64);
    const loaded = new Uint8Array(64);
    const blocks = new Int32Array(4).fill(-1);
    const masks = new Uint16Array(4);
    const flush = (slot: number) => {
        const address = blocks[slot];
        const mask = masks[slot];
        for (let byte = 0; byte < slotSize; byte++) {
            if (mask & (1 << byte)) memory.sb(address + byte, slots[slot * slotSize + byte]);
        }
    };

    const end = source + length;
    const endBlock = (end + 15) & ~15;
    for (let group = source & ~15; group < endBlock; group += loaded.length) {
        const groupLength = Math.min(loaded.length, endBlock - group);
        for (let offset = 0; offset < groupLength; offset += slotSize) {
            const address = group + offset;
            const block = sourceVram ? memory.mapVramAddress(address) : address;
            const slot = (block >> 4) & 3;
            const bytes = blocks[slot] === block && masks[slot]
                ? slots.subarray(slot * slotSize, (slot + 1) * slotSize)
                : memory.getPointerU8Array(block, slotSize);
            loaded.set(bytes, offset);
        }
        for (let offset = 0; offset < groupLength; offset++) {
            const address = group + offset;
            const target = destination + address - source;
            const blockStart = target & ~15;
            const block = destinationVram ? memory.mapVramAddress(blockStart) : blockStart;
            const slot = (block >> 4) & 3;
            const byte = target & 15;
            if (block !== blocks[slot]) {
                flush(slot);
                blocks[slot] = block;
                masks[slot] = 0;
            }
            slots[slot * slotSize + byte] = loaded[offset];
            if (address >= source && address < end) masks[slot] |= 1 << byte;
        }
    }
    for (let slot = 0; slot < blocks.length; slot++) flush(slot);
}

function rowAddress(region: ReturnType<typeof transferRegion>, row: number) {
    const address = region.start + row * region.rowBytes;
    // The GE wraps its VRAM window, including rows that start beyond its end.
    return region.vram ? Memory.DEFAULT_FRAME_ADDRESS + (address & (Memory.VRAM_WINDOW_SIZE - 1)) : address;
}

function contiguousAddress(memory: Memory, address: number, bytes: number, vram: boolean) {
    if (vram) return memory.vramContiguousBytes(address, bytes) === bytes ? memory.mapVramAddress(address) : -1;
    return validRange(memory, address, bytes) ? address : -1;
}

export interface VramTransfer {
    src: number; srcPitch: number; dst: number; dstPitch: number; widthBytes: number; height: number;
}

export interface TransferRenderer {
    copyVram?(transfer: VramTransfer): boolean;
}

export function copyGeTransfer(memory: Memory, data: Uint32Array, command: number, renderer?: TransferRenderer) {
    const {pixelSize, widthBytes, height} = transferSize(data, command);
    const source = transferRegion(data[Op.TRXSBP], data[Op.TRXSBW], data[Op.TRXSPOS], pixelSize);
    const destination = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const bytes = widthBytes * height;

    if (renderer?.copyVram && source.vram && destination.vram) {
        const {start: src, rowBytes: srcPitch} = source, {start: dst, rowBytes: dstPitch} = destination;
        const srcEnd = src + (height - 1) * srcPitch + widthBytes, dstEnd = dst + (height - 1) * dstPitch + widthBytes;
        // Only independent rectangles in the linear eDRAM window can share
        // a snapshot. Wrapped and overlapping copies retain GE block order.
        if (!((src | dst | widthBytes) & 3) && widthBytes <= srcPitch && widthBytes <= dstPitch && (srcEnd <= dst || dstEnd <= src) &&
            Math.max(srcEnd, dstEnd) <= Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE &&
            renderer.copyVram({src, srcPitch, dst, dstPitch, widthBytes, height})) {
            for (let row = dst; row < dstEnd; row += dstPitch) {
                memory.markVramWrite(row, widthBytes);
                memory.invalidateDataRange.dispatch(row, row + widthBytes);
            }
            return bytes;
        }
    }

    if (source.rowBytes === widthBytes && destination.rowBytes === widthBytes) {
        const src = contiguousAddress(memory, rowAddress(source, 0), bytes, source.vram);
        const dst = contiguousAddress(memory, rowAddress(destination, 0), bytes, destination.vram);
        if (src >= 0 && dst >= 0 && Math.abs(src - dst) >= bytes) {
            if (destination.vram) memory.copyToVram(src, dst, bytes);
            else memory.copy(src, dst, bytes);
            memory.invalidateDataRange.dispatch(dst, dst + bytes);
            return bytes;
        }
    }

    for (let y = 0; y < height; y++) {
        const src = rowAddress(source, y);
        const dst = rowAddress(destination, y);
        if (src === dst) continue;
        const physicalSrc = contiguousAddress(memory, src, widthBytes, source.vram);
        const physicalDst = contiguousAddress(memory, dst, widthBytes, destination.vram);
        if ((!source.vram && physicalSrc < 0) || (!destination.vram && physicalDst < 0)) continue;
        if (physicalSrc >= 0 && physicalDst >= 0) {
            if (physicalSrc === physicalDst) continue;
            if (Math.abs(physicalSrc - physicalDst) < widthBytes) {
                copyTransferRow(memory, physicalSrc, physicalDst, widthBytes, false, false);
            } else if (destination.vram) {
                memory.copyToVram(physicalSrc, physicalDst, widthBytes);
            } else {
                memory.copy(physicalSrc, physicalDst, widthBytes);
            }
            memory.invalidateDataRange.dispatch(physicalDst, physicalDst + widthBytes);
        } else {
            copyTransferRow(memory, src, dst, widthBytes, source.vram, destination.vram);
            memory.invalidateDataRange.dispatch(dst, dst + widthBytes);
        }
    }
    return bytes;
}
