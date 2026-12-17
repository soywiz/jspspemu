import {GPUTextureUsage} from './flags';
import {GpuStats} from '../gpu_stats';
import {ArrayBufferUtils} from "../../../global/utils";
import {GpuState, TextureState} from "../gpu_state";
import {PixelConverter, PixelFormat} from "../../pixelformat";
import {OptimizedBatchTransfer} from "../gpu_vertex";
import {decodeDxt, dxtBlockSize} from "../gpu_dxt";
import {DrawParameters} from "./parameters";

class Texture {
    valid = false;
    sources: (Uint8Array | null)[] = [];
    palette?: Uint8Array;
    decodeKey = '';
    paletteOffset = -1;
    readonly mipRects = new Int32Array(8 * 4);
    resource?: GPUTexture;
    view!: GPUTextureView;
    lastUsed = 0;

    constructor(private device: GPUDevice, private stats: GpuStats, private getDecodePixels: (count: number) => Uint32Array) {}

    matches(sources: readonly (Uint8Array | null)[], palette: Uint8Array) {
        return this.sources.length === sources.length && !!this.palette && ArrayBufferUtils.equalBytes(palette, this.palette) &&
            sources.every((source, i) => {
                const previous = this.sources[i];
                return source && previous ? ArrayBufferUtils.equalBytes(source, previous) : source === previous;
            });
    }

    updateFromState(textureState: TextureState, sources: readonly (Uint8Array | null)[], clutData: Uint8Array, usedThisSubmission: boolean) {
        const clutState = textureState.clut;

        let clut: Uint32Array | null = null;
        if (textureState.hasClut) {
            const paletteFormat = clutState.pixelFormat;
            const colorBytes = PixelConverter.getSizeInBytes(paletteFormat, 1);
            clut = PixelConverter.decode(paletteFormat, clutData, new Uint32Array(clutData.length / colorBytes));
        }

        this.mipRects.fill(0);
        // GE mip levels can have arbitrary dimensions, so pack them as independent rectangles.
        let atlasHeight = 0, columnWidth = 0, x = 0, y = 0;
        const images: {x: number; y: number; width: number; height: number; level: number; source: Uint8Array}[] = [];
        for (let level = 0; level < sources.length; level++) {
            const source = sources[level];
            if (!source) continue;
            const {sampledWidth: width, sampledHeight: height} = textureState.mipmaps[level];
            if (y + height > 2048) {
                x += columnWidth;
                y = 0;
                columnWidth = 0;
            }
            this.mipRects.set([x, y, width, height], level * 4);
            images.push({x, y, width, height, level, source});
            y += height;
            columnWidth = Math.max(columnWidth, width);
            atlasHeight = Math.max(atlasHeight, y);
        }

        const previous = this.resource;
        let resource = previous;
        const width = x + columnWidth;
        // A queued upload follows work already submitted to WebGPU. Draws still
        // being encoded need their own texture when the palette changes.
        if (!resource || usedThisSubmission || resource.width !== width || resource.height !== atlasHeight) {
            resource = this.device.createTexture({
                size: [width, atlasHeight], format: 'rgba8unorm',
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            this.resource = resource;
            this.view = resource.createView();
        }
        // Upload each level before decoding the next into the same CPU buffer.
        for (const {x, y, width, height, level, source} of images) {
            const rgba = this.decodeLevel(textureState, level, source, clut);
            const data = ArrayBufferUtils.uint32ToUint8(rgba);
            this.device.queue.writeTexture({texture: resource, origin: [x, y]}, data, {bytesPerRow: width * 4}, [width, height]);
            this.stats.webgpuUploadBytes += data.byteLength;
        }
        return previous === resource ? undefined : previous;
    }

    private decodeLevel(texture: TextureState, level: number, source: Uint8Array, clut: Uint32Array | null) {
        const mip = texture.mipmaps[level];
        const {sampledWidth: width, sampledHeight: height, rowStride: stride} = mip;
        const format = texture.pixelFormat;
        const compressed = dxtBlockSize(format) !== 0;
        const swizzled = texture.swizzled && !compressed;
        const data = swizzled ? PixelConverter.unswizzle(format, source, stride, height) :
            new Uint8Array(mip.sizeInBytes);
        if (!swizzled) data.set(source);

        const {indexOffset, shift, mask} = texture.clut;
        const bankOffset = !texture.mipmapSeparateClut ? 0 : format === PixelFormat.PALETTE_T4 ? level * 16 : (level & 1) * 256;
        const rgba = compressed ? decodeDxt(format, data, stride, height, texture.hasAlpha) :
            PixelConverter.decode(format, data, this.getDecodePixels(stride * height), texture.hasAlpha, clut, indexOffset, shift, mask, bankOffset);
        if (width < stride) {
            for (let row = 1; row < height; row++) rgba.copyWithin(row * width, row * stride, row * stride + width);
        }
        return rgba.subarray(0, width * height);
    }

}

export class TextureHandler {
    private readonly texturesByAddress = new Map<string, Texture>();
    private readonly retired: GPUTexture[] = [];
    private decodePixels = new Uint32Array(0);
    private frame = 0;
    constructor(private device: GPUDevice, public stats: GpuStats) {}

    private readonly getDecodePixels = (count: number) => {
        if (this.decodePixels.length < count) this.decodePixels = new Uint32Array(count);
        return this.decodePixels.subarray(0, count);
    };

    startFrame() {
        this.frame++;
        for (const [key, texture] of this.texturesByAddress) {
            texture.valid = false;
            if (this.frame - texture.lastUsed > 120) {
                this.texturesByAddress.delete(key);
                texture.resource?.destroy();
            }
        }
    }

    endFrame() {
        for (const texture of this.retired) texture.destroy();
        this.retired.length = 0;
    }

    dispose() {
        this.endFrame();
        for (const texture of this.texturesByAddress.values()) texture.resource?.destroy();
        this.texturesByAddress.clear();
        this.decodePixels = new Uint32Array(0);
    }

    bindTexture(params: DrawParameters, state: GpuState, enableBilinear: boolean, buffer: ArrayBuffer, batch: OptimizedBatchTransfer,
                resident?: GPUTextureView) {
        const textureState = state.texture;
        const mipmap = textureState.mipmap;

        if (mipmap.bufferWidth == 0) return;
        if (mipmap.textureWidth == 0) return;
        if (mipmap.textureHeight == 0) return;

        const texture = resident ? undefined : this.cachedTexture(textureState, buffer, batch);
        params.int('filterMode', Number(enableBilinear && (textureState.filterMinification & 1) !== 0),
            Number(enableBilinear && (textureState.filterMagnification & 1) !== 0), textureState.wrapU, textureState.wrapV);
        params.int('mip', textureState.mipmapMaxLevel, textureState.levelMode, textureState.mipmapBias,
            (textureState.filterMinification >>> 1) & 1);
        if (texture) params.setMipRects(texture.mipRects);
        else params.int('mipRects', 0, 0, mipmap.sampledWidth, mipmap.sampledHeight);
        for (let level = 0; level <= textureState.mipmapMaxLevel; level++) {
            const mip = textureState.mipmaps[level];
            params.float('mipScales', Math.min(mip.textureWidth, mip.rowStride), mip.textureHeight,
                textureState.slopeLevel, 0, level);
        }
        return resident ?? texture!.view;
    }

    private cachedTexture(textureState: TextureState, buffer: ArrayBuffer, batch: OptimizedBatchTransfer) {
        const mipmap = textureState.mipmap;
        const hasClut = textureState.hasClut;
        const clutAddress = hasClut ? textureState.clut.address : 0;
        const addressKey = `${mipmap.address}:${clutAddress}:${textureState.colorComponent}`;
        let texture = this.texturesByAddress.get(addressKey);
        if (!texture) {
            texture = new Texture(this.device, this.stats, this.getDecodePixels);
            this.texturesByAddress.set(addressKey, texture);
        }

        const decodeKey = textureState.getDecodeKey();
        const paletteOffset = hasClut ? batch.clutLow : -1;
        if (!texture.valid || texture.decodeKey !== decodeKey || texture.paletteOffset !== paletteOffset) {
            const textureData = new Uint8Array(buffer, batch.textureLow, batch.textureHigh - batch.textureLow);
            const clutData = new Uint8Array(buffer, batch.clutLow, batch.clutHigh - batch.clutLow);
            const sources = [textureData, ...(batch.mipmapRanges ?? []).map(range =>
                range.length ? new Uint8Array(buffer, range.offset, range.length) : null)];
            this.stats.textureChecks++;
            this.stats.textureBytesChecked += clutData.byteLength;
            for (const source of sources) this.stats.textureBytesChecked += source?.byteLength ?? 0;


            if (texture.decodeKey !== decodeKey || !texture.matches(sources, clutData)) {
                const replaced = texture.updateFromState(textureState, sources, clutData, texture.lastUsed === this.frame);
                if (replaced) this.retired.push(replaced);
                // Retain only the source bytes for this texture so old draw buffers can be collected.
                texture.sources = sources.map(source => source?.slice() ?? null);
                texture.palette = clutData.slice();
                texture.decodeKey = decodeKey;
            }
            // A cache hit validates the texture for the rest of this submission too.
            texture.paletteOffset = paletteOffset;
            texture.valid = true;
        }

        texture.lastUsed = this.frame;
        return texture;
    }
}
