import {GPUTextureUsage} from './flags';
import {GpuStats} from '../gpu_stats';
import {ArrayBufferUtils} from "../../../global/utils";
import {GpuState, PrimitiveType, TextureMapMode, TextureState} from "../gpu_state";
import {PixelConverter, PixelFormat} from "../../pixelformat";
import {OptimizedBatchTransfer} from "../gpu_vertex";
import {decodeDxt, dxtBlockSize} from "../gpu_dxt";
import {DrawParameters} from "./parameters";
import {TextureScaler, type ReconstructionRegion, type TextureReconstruction} from './texture_scaler';

const textureVersionBudget = 24 * 1024 * 1024;
const textureLifetime = 121;

function textureFingerprint(sources: readonly (Uint8Array | null)[], palette: Uint8Array) {
    let hash = Math.imul(0x811c9dc5 ^ palette.length, 0x01000193);
    // Sample large images and hash every byte of the palette used by the decode.
    for (let i = 0; i < palette.length; i++) hash = Math.imul(hash ^ palette[i], 0x01000193);
    for (const bytes of sources) {
        hash = Math.imul(hash ^ (bytes?.length ?? -1), 0x01000193);
        if (!bytes) continue;
        const step = Math.max(1, Math.floor(bytes.length / 64));
        for (let offset = 0; offset < bytes.length; offset += step) {
            hash = Math.imul(hash ^ bytes[offset], 0x01000193);
        }
    }
    return hash >>> 0;
}

class Texture {
    sources: (Uint8Array | null)[] = [];
    palette?: Uint8Array;
    decodeKey: readonly number[] = [];
    dataOffset = -1;
    paletteOffset = -1;
    mipmapRanges?: OptimizedBatchTransfer['mipmapRanges'];
    readonly mipRects = new Int32Array(8 * 4);
    resource?: GPUTexture;
    view!: GPUTextureView;
    lastUsed = -1;
    fingerprint = 0;

    constructor(private device: GPUDevice, private stats: GpuStats, private getDecodePixels: (count: number) => Uint32Array) {}

    matchesImageRanges(batch: OptimizedBatchTransfer) {
        return this.dataOffset === batch.textureLow &&
            this.sources[0]?.byteLength === batch.textureHigh - batch.textureLow &&
            (this.mipmapRanges?.length ?? 0) === (batch.mipmapRanges?.length ?? 0) &&
            !this.mipmapRanges?.some(({offset, length}, level) =>
                offset !== batch.mipmapRanges![level].offset || length !== batch.mipmapRanges![level].length);
    }

    matches(sources: readonly (Uint8Array | null)[], palette: Uint8Array) {
        return !!this.palette && ArrayBufferUtils.equalBytes(palette, this.palette) && this.matchesSources(sources);
    }

    matchesSources(sources: readonly (Uint8Array | null)[]) {
        return this.sources.length === sources.length && sources.every((source, i) => {
            const previous = this.sources[i];
            return source && previous ? ArrayBufferUtils.equalBytes(source, previous) : source === previous;
        });
    }

    updateFromState(textureState: TextureState, sources: readonly (Uint8Array | null)[], clutData: Uint8Array) {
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
        if (!resource || resource.width !== width || resource.height !== atlasHeight) {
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
        const size = mip.sizeInBytes;
        if (format === PixelFormat.RGBA_8888 && !swizzled && texture.hasAlpha && width === stride &&
            source.byteLength === size && !(source.byteOffset & 3)) {
            return ArrayBufferUtils.uint8ToUint32(source);
        }
        let data = source;
        if (swizzled) data = PixelConverter.unswizzle(format, source, stride, height);
        else if (source.length !== size) {
            data = new Uint8Array(size);
            data.set(source);
        }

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
    private readonly texturesByAddress = new Map<number, {current: Texture; keepVersions: boolean}>();
    private readonly versions = new Map<string, {texture: Texture; bytes: number}>();
    private versionBytes = 0;
    private readonly retired: (GPUTexture | GPUBuffer)[] = [];
    readonly scaler = new TextureScaler(this.device, this.retired);
    private decodePixels = new Uint32Array(0);
    private frame = 0;
    private nextTextureExpiry = Infinity;
    constructor(private device: GPUDevice, public stats: GpuStats) {}

    private readonly getDecodePixels = (count: number) => {
        if (this.decodePixels.length < count) this.decodePixels = new Uint32Array(count);
        return this.decodePixels.subarray(0, count);
    };

    startFrame() {
        this.frame++;
        if (this.frame < this.nextTextureExpiry) return;
        this.nextTextureExpiry = Infinity;
        for (const [key, {current: texture}] of this.texturesByAddress) {
            const expires = texture.lastUsed + textureLifetime;
            if (this.frame >= expires) {
                this.texturesByAddress.delete(key);
                if (texture.resource) {
                    this.scaler.invalidate(texture.resource);
                    texture.resource.destroy();
                }
            } else this.nextTextureExpiry = Math.min(this.nextTextureExpiry, expires);
        }
    }

    endFrame() {
        for (const resource of this.retired) resource.destroy();
        this.retired.length = 0;
    }

    dispose() {
        this.scaler.dispose();
        this.endFrame();
        for (const {current} of this.texturesByAddress.values()) current.resource?.destroy();
        this.texturesByAddress.clear();
        this.nextTextureExpiry = Infinity;
        for (const {texture} of this.versions.values()) texture.resource?.destroy();
        this.versions.clear();
        this.versionBytes = 0;
        this.decodePixels = new Uint32Array(0);
    }

    bindTexture(params: DrawParameters, state: GpuState, enableBilinear: boolean, buffer: ArrayBuffer, batch: OptimizedBatchTransfer,
                resident?: GPUTextureView, factor = 0, residentScale = 1, reconstruction: TextureReconstruction = 'xbrz',
                region?: ReconstructionRegion) {
        const textureState = state.texture;
        const mipmap = textureState.mipmap;

        if (mipmap.rowStride == 0) return;
        if (mipmap.textureWidth == 0) return;
        if (mipmap.textureHeight == 0) return;

        const texture = resident ? undefined : this.cachedTexture(textureState, buffer, batch);
        params.int('filterMode', Number(enableBilinear && (textureState.filterMinification & 1) !== 0),
            Number(enableBilinear && (textureState.filterMagnification & 1) !== 0), textureState.wrapU, textureState.wrapV);
        const scaled = factor && texture?.resource ? this.scaler.scale(texture.resource, texture.view, factor, this.frame, reconstruction, region) : undefined;
        if (scaled) {
            const origin = scaled.region;
            const nativeY = scaled.image.height / (factor + 1) * factor;
            params.int('mipRects', -(origin?.x ?? 0), nativeY - (origin?.y ?? 0), mipmap.sampledWidth, mipmap.sampledHeight);
        }
        else if (texture) params.setMipRects(texture.mipRects);
        else params.int('mipRects', 0, 0, mipmap.sampledWidth * residentScale, mipmap.sampledHeight * residentScale);
        // Generated UVs are normalized to TSIZE. Direct and through UVs already
        // account for narrow rows in the vertex transform. Keep the atlas bounds
        // tied to the stored pixels in both cases.
        const mode = textureState.textureMapMode;
        const generated = !state.vertex.transform2D && (mode === TextureMapMode.GU_TEXTURE_MATRIX ||
            (mode === TextureMapMode.GU_ENVIRONMENT_MAP && batch.primType !== PrimitiveType.Sprites));
        for (let level = 0; level <= textureState.mipmapMaxLevel; level++) {
            const mip = textureState.mipmaps[level];
            const width = generated ? mip.textureWidth : Math.min(mip.textureWidth, mip.rowStride);
            // A negative reconstruction factor marks the wider Anime4K kernel in the shader.
            params.float('mipScales', width * residentScale, mip.textureHeight * residentScale,
                textureState.slopeLevel, scaled ? factor * (reconstruction === 'anime4k' ? -1 : 1) : 0, level);
        }
        return scaled?.view ?? resident ?? texture!.view;
    }

    private cachedTexture(textureState: TextureState, buffer: ArrayBuffer, batch: OptimizedBatchTransfer) {
        const mipmap = textureState.mipmap;
        const hasClut = textureState.hasClut;
        // CLOAD captures palette bytes. The same decoded image can be used
        // when those bytes are loaded from a different guest address.
        const addressKey = mipmap.address * 2 + textureState.colorComponent;
        let entry = this.texturesByAddress.get(addressKey);
        if (!entry) {
            entry = {current: new Texture(this.device, this.stats, this.getDecodePixels), keepVersions: false};
            this.texturesByAddress.set(addressKey, entry);
            this.nextTextureExpiry = Math.min(this.nextTextureExpiry, this.frame + textureLifetime);
        }
        let texture = entry.current;

        const decodeKey = textureState.getDecodeKey(texture.decodeKey);
        const paletteOffset = hasClut ? batch.clutLow : -1;
        // A CLUT load snapshots the palette even when its bytes are unchanged.
        // The image and all mip levels at the same offsets are immutable until startFrame().
        const sameImage = texture.lastUsed === this.frame && texture.decodeKey === decodeKey && texture.matchesImageRanges(batch);
        if (!sameImage || texture.paletteOffset !== paletteOffset) {
            const textureData = new Uint8Array(buffer, batch.textureLow, batch.textureHigh - batch.textureLow);
            const paletteBytes = batch.clutHigh - batch.clutLow;
            const clutData = new Uint8Array(buffer, batch.clutLow,
                hasClut ? Math.min(paletteBytes, textureState.clutDecodeBytes) : paletteBytes);
            const sources = [textureData, ...(batch.mipmapRanges ?? []).map(range =>
                range.length ? new Uint8Array(buffer, range.offset, range.length) : null)];
            this.stats.textureChecks++;
            this.stats.textureBytesChecked += clutData.byteLength;
            if (!sameImage) {
                for (const source of sources) this.stats.textureBytesChecked += source?.byteLength ?? 0;
            }
            const matches = sameImage ? ArrayBufferUtils.equalBytes(texture.palette!, clutData) :
                texture.decodeKey === decodeKey && texture.matches(sources, clutData);
            if (!matches) {
                const fingerprint = textureFingerprint(sources, clutData);
                // A fixed index image can alternate palettes across GE submissions.
                entry.keepVersions ||= !!texture.resource && (texture.lastUsed === this.frame ||
                    (hasClut && texture.decodeKey === decodeKey && texture.matchesSources(sources)));
                const key = this.versionKey(addressKey, decodeKey, fingerprint);
                const version = entry.keepVersions && this.versions.get(key);
                if (version && version.texture.matches(sources, clutData)) {
                    this.versions.delete(key);
                    this.versionBytes -= version.bytes;
                    this.keepVersion(addressKey, texture);
                    texture = entry.current = version.texture;
                } else {
                    if (entry.keepVersions && texture.resource) {
                        this.keepVersion(addressKey, texture);
                        texture = entry.current = new Texture(this.device, this.stats, this.getDecodePixels);
                    }
                    if (texture.resource) this.scaler.invalidate(texture.resource);
                    const replaced = texture.updateFromState(textureState, sources, clutData);
                    if (replaced) this.retired.push(replaced);
                    // Retain only the source bytes for this texture so old draw buffers can be collected.
                    texture.sources = sources.map(source => source?.slice() ?? null);
                    texture.palette = clutData.slice();
                    texture.decodeKey = decodeKey;
                    texture.fingerprint = fingerprint;
                }
            }
            // A cache hit validates the texture for the rest of this submission too.
            texture.dataOffset = batch.textureLow;
            texture.paletteOffset = paletteOffset;
            texture.mipmapRanges = batch.mipmapRanges;
        }

        texture.lastUsed = this.frame;
        return texture;
    }

    private versionKey(address: number, decodeKey: readonly number[], fingerprint: number) {
        return `${address}:${decodeKey}:${fingerprint}`;
    }

    private keepVersion(address: number, texture: Texture) {
        const resource = texture.resource;
        if (!resource) return;
        const bytes = resource.width * resource.height * 4 + texture.palette!.byteLength +
            texture.sources.reduce((total, source) => total + (source?.byteLength ?? 0), 0);
        if (bytes > textureVersionBudget) {
            this.scaler.invalidate(resource);
            this.retired.push(resource);
            return;
        }
        const key = this.versionKey(address, texture.decodeKey, texture.fingerprint);
        const previous = this.versions.get(key);
        if (previous) this.removeVersion(key, previous);
        this.versions.set(key, {texture, bytes});
        this.versionBytes += bytes;
        for (const [oldKey, old] of this.versions) {
            if (this.versionBytes <= textureVersionBudget) break;
            this.removeVersion(oldKey, old);
        }
    }

    private removeVersion(key: string, entry: {texture: Texture; bytes: number}) {
        this.versions.delete(key);
        this.versionBytes -= entry.bytes;
        if (entry.texture.resource) {
            this.scaler.invalidate(entry.texture.resource);
            this.retired.push(entry.texture.resource);
        }
    }
}
