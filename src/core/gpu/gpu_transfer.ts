import {Memory} from '../memory';
import {PixelFormat} from '../pixelformat';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {GpuState, NumericEnum, TestFunctionEnum, TextureEffect, TextureMapMode, VertexInfo} from './gpu_state';
import {ProjectedSpriteBuffer} from './gpu_sprite';
import {hasIdentityWorldView} from './gpu_vertex';

function stripVertices(memory: Memory, address: number, size = 20) {
    if (Memory.isVramAddress(address) || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < size) return;
    return memory.readGeBytes(address, size).slice();
}

const projectedStrip = new ProjectedSpriteBuffer();

// Two-to-one reductions read four texels for the host sample retained by pack().
// Keep the two separate GE truncations, even when both axes use the same weight.
function bilinearByte(src: Uint8Array, i: number, pitch: number, fx: number, fy: number) {
    const top = (src[i] * (16 - fx) + src[i + 4] * fx) >> 4;
    const bottom = (src[i + pitch] * (16 - fx) + src[i + pitch + 4] * fx) >> 4;
    return (top * (16 - fy) + bottom * fy) >> 4;
}

export function isTileReduction(state: GpuState) {
    return state.frameBuffer.width === 256 && (state.frameBuffer.lowAddress & 1023) === 960 &&
        state.drawPixelFormat === PixelFormat.RGBA_8888 && state.isTextured && state.blending.enabled &&
        (state.data[Op.ALPHA] & 0xffffff) === 0xa2 && state.texture.filterMinification === 1;
}

// Combine small RAM tiles in submission order, or reduce a disjoint square
// of the resulting VRAM image. Each draw uses source alpha and fixed 0 or 1.
function reduceSpriteTiles(memory: Memory, state: GpuState, format: VertexInfo, scale: number, count: number) {
    const {texture, frameBuffer, depthTest, data, clipPlane, viewport, offset, projectionMatrix: p} = state;
    const mip = texture.mipmap, through = format.transform2D;
    const add = data[Op.DFIX] & 0xffffff;
    if (!Number.isInteger(scale) || scale < 1 || count < 2 || count > 32 || (count & 1) ||
        texture.pixelFormat !== PixelFormat.RGBA_8888 || texture.hasAlpha || texture.filterMagnification !== 1 ||
        texture.textureMapMode !== TextureMapMode.GU_TEXTURE_COORDS || state.fog.enabled || state.lightning.enabled ||
        (add && add !== 0xffffff) || (depthTest.enabled && (depthTest.func !== TestFunctionEnum.Always ||
            !depthTest.mask || depthTest.minZ !== 0 || depthTest.maxZ !== 65535))) return;
    const base = Memory.DEFAULT_FRAME_ADDRESS + (frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
    const pitch = mip.rowStride * 4;
    const vertices = stripVertices(memory, state.vertexAddress, count * 10);
    if (!vertices) return;
    const starts: number[] = [];
    let size = 16, y = 0;
    if (through) {
        if (count !== 2 || texture.effect !== TextureEffect.Modulate || mip.address !== base ||
            pitch !== 1024 || mip.textureWidth !== 16 || mip.textureHeight !== 16) return;
        const [u,v,x,top,,u2,v2,right,bottom] = new Uint16Array(vertices.buffer);
        size = 8;
        if (x || u || v || top < 16 || right !== size || bottom !== top + size || u2 !== 16 || v2 !== 16) return;
        y = top;
        starts.push(0);
    } else {
        if (texture.effect !== TextureEffect.Replace || texture.scaleU !== 1 || texture.scaleV !== 1 ||
            texture.offsetU || texture.offsetV || mip.textureWidth !== 128 || mip.textureHeight !== 128 || pitch !== 512 ||
            mip.address < Memory.MAIN_OFFSET || mip.address + 128 * pitch > Memory.MAIN_OFFSET + memory.mainRamSize ||
            !hasIdentityWorldView(state) || p[3] || p[7] || p[11] || p[15] !== 1) return;
        const {x, y, width, height} = viewport;
        const corners = projectedStrip.expand(vertices, format, p, {x,y,width,height,offsetX: offset.x,offsetY: offset.y});
        const stride = ProjectedSpriteBuffer.stride / 4;
        for (let i = 0; i < corners.length; i += stride * 4) {
            const j = i + stride;
            const u = corners[i + 3] / 256, v = corners[i + 4] / 256;
            if (Math.round(corners[i] * width + x - offset.x) !== 0 || Math.round(corners[i + 1] * height + y - offset.y) !== 0 ||
                Math.round(corners[j] * width + x - offset.x) !== size || Math.round(corners[j + 1] * height + y - offset.y) !== size ||
                !(Math.abs(corners[j + 2]) <= 1) || !Number.isInteger(u) || !Number.isInteger(v) ||
                u < 0 || u > 96 || v < 0 || v > 96 || corners[j + 3] / 256 !== u + 32 || corners[j + 4] / 256 !== v + 32) return;
            starts.push(v * pitch + u * 4);
        }
    }
    const dst = base + y * 1024;
    const bytes = (size - 1) * 1024 + size * 4;
    if (clipPlane.left || clipPlane.top > y || clipPlane.drawRight < size - 1 || clipPlane.drawBottom < y + size - 1 ||
        dst + bytes > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
    const src = memory.readBytes(mip.address, (mip.textureHeight - 1) * pitch + mip.textureWidth * 4);
    const target = memory.getPointerU8Array(dst, bytes);
    const weight = Math.floor((Math.floor(scale / 2) + 0.5) * 32 / scale) - 8;
    const rgb = through ? data[Op.MATERIALAMBIENT] : 0xffffff, alpha = data[Op.MATERIALALPHA] & 255;
    for (const start of starts) {
        for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
            const input = start + row * pitch * 2 + col * 8, out = row * 1024 + col * 4;
            for (let c = 0; c < 3; c++) {
                const sample = bilinearByte(src, input + c, pitch, weight, weight);
                const color = (sample * (((rgb >>> (8 * c)) & 255) + 1)) >> 8;
                target[out + c] = Math.min(255, Math.round(color * alpha / 255) + (add ? target[out + c] : 0));
            }
        }
    }
    for (let row = 0; row < size; row++) {
        const start = dst + row * 1024;
        memory.markVramWrite(start, size * 4);
        memory.invalidateDataRange.dispatch(start, start + size * 4);
    }
    return vertices;
}

// Schedule the likely read at a barrier. Execution below also validates
// the projection and the actual vertex and sample coordinates.
export function isProjectedStripReduction(state: GpuState) {
    const {texture, frameBuffer} = state;
    const mip = texture.mipmap;
    return (state.data[Op.VERTEXTYPE] & 0xffffff) === short &&
        state.drawPixelFormat === PixelFormat.RGBA_8888 && state.isTextured &&
        frameBuffer.width === 256 && (frameBuffer.lowAddress & 1008) === 960 &&
        texture.pixelFormat === PixelFormat.RGBA_8888 && mip.rowStride === 512 &&
        mip.textureWidth === 512 && mip.textureHeight === 512 && mip.address >= Memory.DEFAULT_FRAME_ADDRESS &&
        mip.address + 512 * 512 * 4 <= Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE && texture.filterMinification === 1 &&
        texture.filterMagnification === 1 && texture.effect === TextureEffect.Replace;
}

// Small reduction passes immediately copied to RAM would otherwise require a
// synchronous GPU read for each strip. Evaluate just the samples kept by pack().
function reduceVramStrip(memory: Memory, state: GpuState, format: VertexInfo, scale: number) {
    const {texture, frameBuffer, depthTest, data, viewport, offset, clipPlane, projectionMatrix: p} = state;
    const mip = texture.mipmap, multiply = state.blending.enabled;
    const dst = Memory.DEFAULT_FRAME_ADDRESS + (frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
    if (!scale || !Number.isInteger(scale) || !isProjectedStripReduction(state) ||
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
                const sample = bilinearByte(src, source + c, 2048, fx, fy);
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
const short = (NumericEnum.Short << 7) | NumericEnum.Short;
function supportsStrip(state: GpuState) {
    const {data, texture} = state;
    return state.isTextured && !texture.swizzled && !texture.fragment2X &&
        !state.dithering.enabled && !state.logicOp.enabled && !state.stencil.enabled &&
        !state.alphaTest.enabled && !state.colorTest.enabled && !(data[Op.PMSKC] & 0xffffff);
}

export function copyVramStrip(memory: Memory, state: GpuState, vertex: VertexInfo, bilinearScale = 0, count = 2) {
    const {data, texture} = state;
    const type = data[Op.VERTEXTYPE] & 0xffffff;
    if ((type & 0x7fffff) !== short || !supportsStrip(state)) return;
    if (bilinearScale && isTileReduction(state)) return reduceSpriteTiles(memory, state, vertex, bilinearScale, count);
    if (count !== 2 || texture.effect !== TextureEffect.Replace) return;
    if (type === short) return reduceVramStrip(memory, state, vertex, bilinearScale);
    const strip = planStrip(memory, state);
    if (strip) return executeStrip(memory, strip, texture.clut);
}

function planStrip(memory: Memory, state: GpuState) {
    const {data, texture, frameBuffer} = state;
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
    return {vertices, indexed, rgba, source, destination, srcPitch, pitch, srcSize, dstSize, range};
}

type Strip = NonNullable<ReturnType<typeof planStrip>>;
type StripClut = GpuState['texture']['clut'];

function executeStrip(memory: Memory, strip: Strip, clut: StripClut) {
    const {vertices, indexed, rgba, source, destination, srcPitch, pitch, srcSize, dstSize, range} = strip;
    const height = 272, stripBytes = 64;
    const dst = memory.getPointerU32Array(destination, dstSize);
    const src = indexed ? undefined : memory.getPointerU32Array(source, srcSize);
    // Reuse a single physical view for a resolved depth bank. If the bank
    // contains pending pixels, resolve just the sampled runs as before.
    const bank = indexed && memory.readableVramEnd(range.start) >= range.start + range.size
        ? memory.getPointerU16Array(range.start, range.size) : undefined;
    const {snapshot, shift, mask, indexOffset} = clut;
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
            const address = source + row * srcPitch;
            const indices = bank ?? memory.getPointerU16Array(address, 32);
            const first = bank ? (memory.mapVramAddress(address) - range.start) >>> 1 : 0;
            for (let i = 0; i < 16; i++) {
                const color = palette[((indices[first + i] >>> shift) & mask) | indexOffset];
                dst[out + i] = color | (color << 16);
            }
        }
        const start = destination + row * pitch;
        memory.markVramWrite(start, stripBytes);
        memory.invalidateDataRange.dispatch(start, start + stripBytes);
    }
    return vertices;
}

// Register writes and jumps over inline vertices cannot observe intermediate
// scratch values. All other commands (in particular CLOAD) end the run.
export function continuesDepthStrips(op: Op) {
    switch (op) {
        case Op.PRIM: case Op.BASE: case Op.JUMP: case Op.VADDR: case Op.VERTEXTYPE:
        case Op.TFLUSH: case Op.PSM: case Op.FRAMEBUFPTR: case Op.FRAMEBUFWIDTH:
        case Op.TMODE: case Op.TPSM: case Op.TEXBUFWIDTH0: case Op.TEXADDR0: case Op.TSIZE0:
        case Op.NOP: return true;
        default: return false;
    }
}

// A T16 depth lookup fills a scratch strip. An 8888 copy replaces RGB
// while retaining stencil, then a 565 copy restores both halves of each
// 32-bit word. Only the last scratch strip survives a complete pass.
export class DepthStrips {
    private readonly strips: Strip[] = [];

    add(memory: Memory, state: GpuState) {
        if ((state.data[Op.VERTEXTYPE] & 0xffffff) !== (0x800000 | short) ||
            state.texture.effect !== TextureEffect.Replace || !supportsStrip(state)) return;
        const strip = planStrip(memory, state);
        if (!strip) return;
        const n = this.strips.length;
        const scratch = n ? this.strips[0].destination : strip.destination;
        const scene = n > 1 ? this.strips[1].source : strip.source;
        if (n % 3 === 0) {
            if (!strip.indexed || strip.destination !== scratch || (n && (strip.source !== this.strips[0].source +
                ((n / 3) % 16) * 64 + (n >= 48 ? 32 : 0)))) return;
        } else if (n % 3 === 1) {
            if (!strip.rgba || strip.destination !== scratch || strip.source !== scene + ((n - 1) / 3) * 64) return;
        } else if (strip.rgba || strip.indexed || strip.source !== scratch ||
            strip.destination !== this.strips[n - 1].source) return;
        this.strips.push(strip);
        return strip.vertices;
    }

    get complete() { return this.strips.length === 90; }

    flush(memory: Memory, state: GpuState, renderer?: TransferRenderer) {
        const clut = state.texture.clut;
        if (this.complete && this.merge(memory, clut, renderer)) return;
        for (const strip of this.strips) executeStrip(memory, strip, clut);
    }

    private merge(memory: Memory, clut: StripClut, renderer?: TransferRenderer) {
        const {destination: scratch, source: depth, range, dstSize} = this.strips[0];
        const scene = this.strips[1].source, size = 271 * 2048 + 480 * 4;
        if ((depth & 0x3fff) || memory.vramTranslation !== 1024 ||
            (depth & (3 * Memory.EDRAM_SIZE)) !== Memory.EDRAM_SIZE ||
            (scene < range.start + range.size && range.start < scene + size)) return false;
        if (renderer?.applyDepthMask?.(scene, range.start, scratch, clut)) {
            // The scene remains current in its render target. Only scratch
            // may have replaced pixels belonging to another surface.
            for (let y = 0; y < 272; y++) {
                const a = scene + y * 2048, b = scratch + y * 1024;
                memory.invalidateDataRange.dispatch(a, a + 1920);
                memory.markVramWrite(b, 64);
                memory.invalidateDataRange.dispatch(b, b + 64);
            }
            return true;
        }

        // Resolve just the first sampled run before taking a physical view.
        // A separate dirty range in a gap must not be pulled in by the merge.
        const temp = memory.getPointerU32Array(scratch, dstSize);
        if (memory.readableVramEnd(range.start) < range.start + range.size) {
            memory.getPointerU16Array(depth, 32);
            if (memory.readableVramEnd(range.start) < range.start + range.size) return false;
        }
        const bank = memory.getPointerU16Array(range.start, range.size);
        const color = memory.getPointerU32Array(scene, size);
        const {snapshot, shift, mask, indexOffset} = clut;
        const palette = new Uint16Array(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength / 2);
        for (let y = 0; y < 272; y++) {
            const row = y * 512;
            for (let i = 0; i < 30; i++) {
                const first = (memory.mapVramAddress(this.strips[i * 3].source + y * 1024) - range.start) >>> 1;
                for (let x = 0; x < 16; x++) {
                    const pixel = row + i * 16 + x;
                    const alpha = palette[((bank[first + x] >>> shift) & mask) | indexOffset] >>> 8;
                    color[pixel] = (color[pixel] & 0xffffff) | (alpha << 24);
                }
            }
            temp.set(color.subarray(row + 464, row + 480), y * 256);
            const a = scene + y * 2048, b = scratch + y * 1024;
            memory.markVramWrite(a, 1920);
            memory.invalidateDataRange.dispatch(a, a + 1920);
            memory.markVramWrite(b, 64);
            memory.invalidateDataRange.dispatch(b, b + 64);
        }
        return true;
    }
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
    preparePitchedDownload?(transfer: VramTransfer): void;
    copyPitchedDownload?(transfer: VramTransfer): boolean;
    applyDepthMask?(scene: number, depth: number, scratch: number, clut: StripClut): boolean;
}

function pitchedDownload(memory: Memory, source: ReturnType<typeof transferRegion>, destination: ReturnType<typeof transferRegion>,
                         widthBytes: number, height: number): VramTransfer | undefined {
    if (!source.vram || destination.vram || height <= 1 || source.rowBytes <= widthBytes || destination.rowBytes !== widthBytes) return;
    const {start: src, rowBytes: srcPitch} = source, {start: dst} = destination;
    const span = (height - 1) * srcPitch + widthBytes;
    if (src + span > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE ||
        dst < Memory.MAIN_OFFSET || dst + widthBytes * height > Memory.MAIN_OFFSET + memory.mainRamSize) return;
    return {src, srcPitch, dst, dstPitch: widthBytes, widthBytes, height};
}

export function prepareGeTransfer(memory: Memory, data: Uint32Array, command: number, renderer?: TransferRenderer) {
    if (!renderer?.preparePitchedDownload || !transferUsesVram(data[Op.TRXSBW]) || transferUsesVram(data[Op.TRXDBW])) return;
    const {pixelSize, widthBytes, height} = transferSize(data, command);
    const source = transferRegion(data[Op.TRXSBP], data[Op.TRXSBW], data[Op.TRXSPOS], pixelSize);
    const destination = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const transfer = pitchedDownload(memory, source, destination, widthBytes, height);
    if (transfer) renderer.preparePitchedDownload(transfer);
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

    const download = pitchedDownload(memory, source, destination, widthBytes, height);
    if (download) {
        const {src, srcPitch, dst} = download;
        if (!renderer?.copyPitchedDownload?.(download)) {
            // Resolve only the source columns read by the transfer.
            const span = (height - 1) * srcPitch + widthBytes;
            const pixels = memory.readDisplay(src, span, srcPitch, widthBytes);
            const output = memory.getPointerU8Array(dst, bytes);
            for (let row = 0; row < height; row++) {
                const offset = row * srcPitch;
                output.set(pixels.subarray(offset, offset + widthBytes), row * widthBytes);
            }
        }
        memory.invalidateDataRange.dispatch(dst, dst + bytes);
        return bytes;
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
