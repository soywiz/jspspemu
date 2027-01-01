import "../../emu/global"

import {ArrayBufferUtils} from "../../global/utils";
import {BitUtils, MathFloat, MathUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {GpuOpCodes} from "./gpu_opcodes";
import {Memory} from "../memory";
import {PixelConverter, PixelFormat, PixelFormatUtils} from "../pixelformat";
import {dxtBlockSize} from "./gpu_dxt";

const Op = GpuOpCodes

function bool1(p: number) { return p != 0; }
function parambool(p: number, offset: number) { return ((p >> offset) & 0x1) != 0; }
function param1(p: number, offset: number) { return (p >> offset) & 0x1; }
function param2(p: number, offset: number) { return (p >> offset) & 0x3; }
function param3(p: number, offset: number) { return (p >> offset) & 0x7; }
function param4(p: number, offset: number) { return (p >> offset) & 0xF; }
function param5(p: number, offset: number) { return (p >> offset) & 0x1F; }
function param6(p: number, offset: number) { return (p >> offset) & 0x3F; }
function param8(p: number, offset: number) { return (p >> offset) & 0xFF; }
function param10(p: number, offset: number) { return (p >> offset) & 0x3FF; }
function param16(p: number, offset: number) { return (p >> offset) & 0xFFFF; }
function param24(p: number) { return p & 0xFFFFFF; }
function float1(p: number) { return MathFloat.reinterpretIntAsFloat(p << 8); }

export const enum CullingDirection {
	CounterClockWise = 0,
	ClockWise = 1
}

export const enum SyncType {
	WaitForCompletion = 0,
	Peek = 1,
}

export const enum DisplayListStatus {
	Completed = 0, // The list has been completed (PSP_GE_LIST_COMPLETED)
	Queued = 1, // list is queued but not executed yet (PSP_GE_LIST_QUEUED)
	Drawing = 2, // The list is currently being executed (PSP_GE_LIST_DRAWING)
	Stalling = 3, // The list was stopped because it encountered stall address (PSP_GE_LIST_STALLING)
	Paused = 4, // The list is paused because of a signal or sceGeBreak (PSP_GE_LIST_PAUSED)
}

export class GpuFrameBufferState {
	constructor(private data:Uint32Array) { }
	
	get width() { return param16(this.data[GpuOpCodes.FRAMEBUFWIDTH], 0); }
	get highAddress() { return param8(this.data[GpuOpCodes.FRAMEBUFWIDTH], 16); }
	get lowAddress() { return param24(this.data[GpuOpCodes.FRAMEBUFPTR]); }
}

export const enum IndexEnum {
	Void = 0,
	Byte = 1,
	Short = 2,
	Word = 3,
}

export const enum NumericEnum {
	Void = 0,
	Byte = 1,
	Short = 2,
	Float = 3,
}

export const enum ColorEnum {
	Void = 0,
	Invalid1 = 1,
	Invalid2 = 2,
	Invalid3 = 3,
	Color5650 = 4,
	Color5551 = 5,
	Color4444 = 6,
	Color8888 = 7,
}

export class VertexInfo {
	// Calculated
	weightOffset:number = 0
	textureOffset:number = 0
	colorOffset:number = 0
	normalOffset:number = 0
	positionOffset:number = 0
	align: number = 0
	size: number = 0

	// Extra
	value: number = -1
	reversedNormal: boolean = false
	address: number = 0
	
	// Attributes
	weight: NumericEnum = NumericEnum.Void
	texture: NumericEnum = NumericEnum.Void
	color: ColorEnum = ColorEnum.Void
	normal: NumericEnum = NumericEnum.Void
	position: NumericEnum = NumericEnum.Void

	// Vertex Type
	index: IndexEnum = IndexEnum.Void
	weightCount: number = 0
	morphingVertexCount: number = 0
	transform2D: boolean = false
	weightSize:number = 0
	colorSize:number = 0
	textureSize:number = 0
	positionSize:number = 0
	normalSize:number = 0

	describe() {
	    return `vertexInfo_${this.value >>> 0}`
    }
	
	clone() {
		return new VertexInfo().copyFrom(this)
	}
	
	copyFrom(that:VertexInfo) {
		this.weightOffset = that.weightOffset
		this.textureOffset = that.textureOffset
		this.colorOffset = that.colorOffset
		this.normalOffset = that.normalOffset;
		this.positionOffset = that.positionOffset
		this.value = that.value
		this.size = that.size
		this.reversedNormal = that.reversedNormal
		this.address = that.address
		this.texture = that.texture
		this.color = that.color
		this.normal = that.normal
		this.position = that.position
		this.weight = that.weight
		this.index = that.index
		this.weightCount = that.weightCount
		this.morphingVertexCount = that.morphingVertexCount
		this.transform2D = that.transform2D
		this.weightSize = that.weightSize
		this.colorSize = that.colorSize
		this.textureSize = that.textureSize
		this.positionSize = that.positionSize
		this.normalSize = that.normalSize
		this.align = that.align
		return this
	}

	setState(state:GpuState) {
		let vstate = state.vertex;
		this.address = vstate.address;
	
		if (this.value !== vstate.value || this.reversedNormal !== vstate.reversedNormal) {
			this.reversedNormal = vstate.reversedNormal
			this.value = vstate.value
			this.texture = vstate.texture
			this.color = vstate.color
			this.normal = vstate.normal
			this.position = vstate.position
			this.weight = vstate.weight
			this.index = vstate.index
			this.weightCount = vstate.weightCount
			this.morphingVertexCount = vstate.morphingVertexCount
			this.transform2D = vstate.transform2D
		
			this.updateSizeAndPositions();	
		}

		return this
	}
	
	updateSizeAndPositions() {
		this.weightSize = VertexInfo.NumericEnumSizes[this.weight]
		this.colorSize = VertexInfo.ColorEnumSizes[this.color]
		this.textureSize = VertexInfo.NumericEnumSizes[this.texture]
		this.positionSize = VertexInfo.NumericEnumSizes[this.position]
		this.normalSize = VertexInfo.NumericEnumSizes[this.normal]

		this.size = 0;
		this.size = MathUtils.nextAligned(this.size, this.weightSize);
		this.weightOffset = this.size;
		this.size += this.realWeightCount * this.weightSize;

		this.size = MathUtils.nextAligned(this.size, this.textureSize);
		this.textureOffset = this.size;
		this.size += this.textureComponents * this.textureSize;

		this.size = MathUtils.nextAligned(this.size, this.colorSize);
		this.colorOffset = this.size;
		this.size += 1 * this.colorSize;
		
		this.size = MathUtils.nextAligned(this.size, this.normalSize);
		this.normalOffset = this.size;
		this.size += 3 * this.normalSize;
		
		this.size = MathUtils.nextAligned(this.size, this.positionSize);
		this.positionOffset = this.size;
		this.size += 3 * this.positionSize;

		this.align = Math.max(this.weightSize, this.colorSize, this.textureSize, this.positionSize, this.normalSize);
		this.size = MathUtils.nextAligned(this.size, this.align);
	}

	oneWeightOffset(n:number) {
		return this.weightOffset + this.weightSize * n; 
	}
	
	private static NumericEnumSizes = [0, 1, 2, 4];
	private static ColorEnumSizes = [0, 0, 0, 0, 2, 2, 2, 4];

	get realWeightCount() { return this.hasWeight ? (this.weightCount + 1) : 0; }
	get realMorphingVertexCount() { return this.morphingVertexCount + 1; }
	get hasTexture() { return this.texture != NumericEnum.Void; }
	get hasColor() { return this.color != ColorEnum.Void; }
	get hasNormal() { return this.normal != NumericEnum.Void; }
	get hasPosition() { return this.position != NumericEnum.Void; }
	get hasWeight() { return this.weight != NumericEnum.Void; }
	get hasIndex() { return this.index != IndexEnum.Void; }
	get positionComponents() { return 3; }
	get normalComponents() { return 3; }
	get colorComponents() { return 4; }
	get textureComponents() { return 2; }
	get hash() { return this.value | 0; }

	read(memory: Memory, count: number) {
		//console.log(`read vertices ${count}`);
        const vertices: any[] = [];
        for (let n = 0; n < count; n++) vertices.push(this.readOne(memory));
		return vertices;
	}

	private readOne(memory: Memory) {
        const address = this.address;
        const vertex: any = {};

        //console.log(vertex);
		this.address += this.size;

		return vertex;
	}
	
	toString() {
		return `VertexInfo(${JSON.stringify({
            address: this.address,
            texture: this.texture,
            color: this.color,
            normal: this.normal,
            position: this.position,
            weight: this.weight,
            index: this.index,
            realWeightCount: this.realWeightCount,
            morphingVertexCount: this.morphingVertexCount,
            transform2D: this.transform2D,
        })})`;
	}

}

export class VertexState {
	constructor(private data:Uint32Array) { }
	
	get value() { return param24(this.data[Op.VERTEXTYPE]); }
	get reversedNormal() { return bool1(this.data[Op.REVERSENORMAL]); }
	get address() { return param24(this.data[Op.VADDR]); }
	set address(value:number) { this.data[Op.VADDR] = value | (Op.VADDR << 24); }
	
	get texture() { return param2(this.data[Op.VERTEXTYPE], 0); }
	get color() { return <ColorEnum>param3(this.data[Op.VERTEXTYPE], 2); }
	get normal() { return <NumericEnum>param2(this.data[Op.VERTEXTYPE], 5); }
	get position() { return <NumericEnum>param2(this.data[Op.VERTEXTYPE], 7); }
	get weight() { return <NumericEnum>param2(this.data[Op.VERTEXTYPE], 9); }
	get index() { return <IndexEnum>param2(this.data[Op.VERTEXTYPE], 11); }
	get weightCount() { return param3(this.data[Op.VERTEXTYPE], 14); }
	get morphingVertexCount() { return param3(this.data[Op.VERTEXTYPE], 18); }
	get transform2D() { return parambool(this.data[Op.VERTEXTYPE], 23); }
}

function createMatrix4x4(data:Uint32Array, offset:number) {
    return new Float32Array(data.buffer).subarray(offset, offset + 16);
}

function createMatrix4x3(data:Uint32Array, offset:number) {
    return new Float32Array(data.buffer).subarray(offset, offset + 12);
}

export class ViewPort {
	constructor(private data:Uint32Array) { }
	
	get x() { return float1(this.data[Op.VIEWPORTX2]); }
	get y() { return float1(this.data[Op.VIEWPORTY2]); }
	get z() { return float1(this.data[Op.VIEWPORTZ2]); }

	get width() { return float1(this.data[Op.VIEWPORTX1]); }
	get height() { return float1(this.data[Op.VIEWPORTY1]); }
	get depth() { return float1(this.data[Op.VIEWPORTZ1]); }
}

export class Region {
	constructor(private data:Uint32Array) { }
	
	get x1() { return param10(this.data[Op.REGION1], 0); }
	get y1() { return param10(this.data[Op.REGION1], 10); }

	get x2() { return param10(this.data[Op.REGION2], 0); }
	get y2() { return param10(this.data[Op.REGION2], 10); }
}

export class Light {
	private static REG_TYPES = [Op.LIGHTTYPE0, Op.LIGHTTYPE1, Op.LIGHTTYPE2, Op.LIGHTTYPE3];
	private static REG_LCA = [Op.LCA0, Op.LCA1, Op.LCA2, Op.LCA3];
	private static REG_LLA = [Op.LLA0, Op.LLA1, Op.LLA2, Op.LLA3];
	private static REG_LQA = [Op.LQA0, Op.LQA1, Op.LQA2, Op.LQA3];
	private static REG_SPOTEXP = [Op.SPOTEXP0, Op.SPOTEXP1, Op.SPOTEXP2, Op.SPOTEXP3];
	private static REG_SPOTCUT = [Op.SPOTCUT0, Op.SPOTCUT1, Op.SPOTCUT2, Op.SPOTCUT3];
	
	private static LXP = [Op.LXP0, Op.LXP1, Op.LXP2, Op.LXP3];
	private static LYP = [Op.LYP0, Op.LYP1, Op.LYP2, Op.LYP3];
	private static LZP = [Op.LZP0, Op.LZP1, Op.LZP2, Op.LZP3];

	private static LXD = [Op.LXD0, Op.LXD1, Op.LXD2, Op.LXD3];
	private static LYD = [Op.LYD0, Op.LYD1, Op.LYD2, Op.LYD3];
	private static LZD = [Op.LZD0, Op.LZD1, Op.LZD2, Op.LZD3];
	
	private static ALC = [Op.ALC0, Op.ALC1, Op.ALC2, Op.ALC3];
	private static DLC = [Op.DLC0, Op.DLC1, Op.DLC2, Op.DLC3];
	private static SLC = [Op.SLC0, Op.SLC1, Op.SLC2, Op.SLC3];
	
	constructor(private data:Uint32Array, public index:number) { }
	
	get enabled() { return bool1(this.data[Op.LIGHTENABLE0 + this.index]); }
	
	get kind() { return param2(this.data[Light.REG_TYPES[this.index]], 0); }
	get type() { return <LightTypeEnum>param8(this.data[Light.REG_TYPES[this.index]], 8); }
	
	get pw() { return (this.type == LightTypeEnum.SpotLight) ? 1 : 0; }
	
	get px() { return float1(this.data[Light.LXP[this.index]]); }
	get py() { return float1(this.data[Light.LYP[this.index]]); }
	get pz() { return float1(this.data[Light.LZP[this.index]]); }

	get dx() { return float1(this.data[Light.LXD[this.index]]); }
	get dy() { return float1(this.data[Light.LYD[this.index]]); }
	get dz() { return float1(this.data[Light.LZD[this.index]]); }

	get spotExponent() { return float1(this.data[Light.REG_SPOTEXP[this.index]]); }
	get spotCutoff() { return float1(this.data[Light.REG_SPOTCUT[this.index]]); }
	get constantAttenuation() { return float1(this.data[Light.REG_LCA[this.index]]); }
	get linearAttenuation() { return float1(this.data[Light.REG_LLA[this.index]]); }
	get quadraticAttenuation() { return float1(this.data[Light.REG_LQA[this.index]]); }
	
	get ambientColor() { return new Color().setRGB(this.data[Light.ALC[this.index]]); }
	get diffuseColor() { return new Color().setRGB(this.data[Light.DLC[this.index]]); }
	get specularColor() { return new Color().setRGB(this.data[Light.SLC[this.index]]); }
}

export const enum LightTypeEnum { Directional = 0, PointLight = 1, SpotLight = 2 }
export const enum LightModelEnum { SingleColor = 0, SeparateSpecularColor = 1 }

export class Lightning {
	lights:Light[];

	constructor(private data:Uint32Array) {
		 this.lights = [
			 new Light(this.data, 0),
			 new Light(this.data, 1),
			 new Light(this.data, 2),
			 new Light(this.data, 3)
		];
	}
	
	get lightModel() { return <LightModelEnum>param8(this.data[Op.LIGHTMODE], 0); }
	
	get specularPower() { return float1(this.data[Op.MATERIALSPECULARCOEF]); }
	get ambientLightColor() { return new Color().setRGB_A(this.data[Op.AMBIENTCOLOR], this.data[Op.AMBIENTALPHA]); }
	
	get enabled() { return bool1(this.data[Op.LIGHTINGENABLE]); }

    get enabledMask() {
        const data = this.data;
        return (data[Op.LIGHTENABLE0] & 1) | ((data[Op.LIGHTENABLE1] & 1) << 1) |
            ((data[Op.LIGHTENABLE2] & 1) << 2) | ((data[Op.LIGHTENABLE3] & 1) << 3);
    }
}

export class MipmapState {
	constructor(public texture:TextureState, private data:Uint32Array, public index:number) { }
	
	get bufferWidth() { return param16(this.data[Op.TEXBUFWIDTH0 + this.index], 0); }
	get rowStride() {
		const width = this.bufferWidth;
		const format = this.texture.pixelFormat;
		// A compressed mip can use the level width when its buffer width is omitted.
		if (dxtBlockSize(format)) return width || Math.min(this.textureWidth, 512);
		if (format > PixelFormat.PALETTE_T32) return width;
		// GE rows are aligned to 16 bytes even when TBW is too small to
		// encode a complete row. Texture dimensions still come from TSIZE.
		const alignment = 128 / PixelConverter.getSizeInBits(format);
		return (width & -alignment) || alignment;
	}
	get address() { return param24(this.data[Op.TEXADDR0 + this.index]) | ((param8(this.data[Op.TEXBUFWIDTH0 + this.index], 16) << 24)) }
	get addressEnd() { return this.address + this.sizeInBytes; }
	get textureWidth() { return 1 << param4(this.data[Op.TSIZE0 + this.index], 0); } 
	get textureHeight() { return 1 << param4(this.data[Op.TSIZE0 + this.index], 8); }
	// The dimensions still scale coordinates, but the GE addresses nine bits per texel axis.
	get sampledWidth() { return Math.min(this.textureWidth, this.rowStride, 512); }
	get sampledHeight() { return Math.min(this.textureHeight, 512); }
	get size() { return this.rowStride * this.sampledHeight; }
	get sizeInBytes() {
		const format = this.texture.pixelFormat;
		const block = dxtBlockSize(format);
		if (block) return Math.ceil(this.rowStride / 4) * Math.ceil(this.sampledHeight / 4) * block;
		if (this.texture.swizzled) return PixelConverter.swizzledSize(format, this.rowStride, this.sampledHeight);
		return PixelConverter.getSizeInBytes(format, this.size);
	}
}

interface CachedPalette {
    palette: Uint8Array<ArrayBuffer>;
    loaded: Uint8Array<ArrayBuffer>;
    preserved: Uint8Array<ArrayBuffer>;
    generation: number;
}

// Each run of equally sized CLOADs shares the untouched suffix. Older
// snapshots can also be reused once their preserved bytes have been checked.
const paletteCaches = new WeakMap<ClutState, {
    last: Uint8Array;
    size: number;
    generation: number;
    entries: Map<number, CachedPalette>;
}>();

export class ClutState {
	private palette = new Uint8Array(2048);
	constructor(private data:Uint32Array) { }
	
	get cmode() { return this.data[Op.CMODE]; }

	get address() { return (this.data[Op.CLUTADDR] & 0xFFFFF0) | ((this.data[Op.CLUTADDRUPPER] << 8) & 0x0F000000); }
	get pixelFormat() { return <PixelFormat>param2(this.data[Op.CMODE], 0); }

    get shift() { return param5(this.data[Op.CMODE], 2); }
	get mask() { return param8(this.data[Op.CMODE], 8); }
	get indexOffset() {
		const mask = this.pixelFormat === PixelFormat.RGBA_8888 ? 0xFF : 0x1FF;
		return (param5(this.cmode, 16) << 4) & mask;
	}
	get snapshot() { return this.palette; }
    restore(snapshot: Uint8Array) { this.palette = snapshot.slice(); }

    loadSize(command: number) {
        const blocks = (command & 0x7F) === 0x40 ? 64 : command & 0x3F;
        return blocks * 32;
    }

    load(memory: Memory, command: number) {
        const size = this.loadSize(command);
        if (!size) return;
        const address = this.address;
        let source: Uint8Array | undefined;
        if (memory.isValidAddress(address)) {
            let bytes = Math.min(size, memory.availableAfterAddress(address));
            while (bytes > 0 && !memory.isValidAddress(address + bytes - 1)) bytes = Math.max(0, bytes - 16);
            if (bytes > 0) {
                // CLOAD sees the GE bus. A CPU cache line may still own newer RAM bytes.
                source = address >= Memory.MAIN_OFFSET
                    ? memory.readGeBytes(address, bytes)
                    : memory.readBytes(address, bytes);
            }
        }
        let cache = paletteCaches.get(this);
        if (!cache || cache.last !== this.palette) {
            // A restore supplies an independent palette and starts a new cache.
            cache = {last: this.palette, size, generation: 0, entries: new Map()};
            paletteCaches.set(this, cache);
        } else if (cache.size !== size) {
            cache.size = size;
            cache.generation++;
        }
        // Encode the address and one of the 64 non-empty load sizes.
        const key = address * 64 + (size >>> 5) - 1;
        const previous = cache.entries.get(key);
        if (previous && source?.length === size && ArrayBufferUtils.equalBytes(source, previous.loaded) &&
            (previous.generation === cache.generation || ArrayBufferUtils.equalBytes(this.palette.subarray(size), previous.preserved))) {
            previous.generation = cache.generation;
            this.palette = cache.last = previous.palette;
            return;
        }
        // Never mutate snapshots already referenced by queued draws.
        const palette = this.palette.slice();
        if (source) palette.set(source);
        if (!source || source.length < size) palette.fill(0, source?.length ?? 0, size);
        if (cache.entries.size >= 512) cache.entries.clear();
        cache.entries.set(key, {palette, loaded: palette.subarray(0, size), preserved: palette.subarray(size), generation: cache.generation});
        this.palette = cache.last = palette;
    }
}

export const enum TextureProjectionMapMode {
	GU_POSITION = 0,
	GU_UV = 1,
	GU_NORMALIZED_NORMAL = 2,
	GU_NORMAL = 3,
}

export const enum TextureMapMode {
	GU_TEXTURE_COORDS = 0,
	GU_TEXTURE_MATRIX = 1,
	GU_ENVIRONMENT_MAP = 2,
}

export const enum TextureLevelMode { Auto = 0, Const = 1, Slope = 2 }


export class TextureState {
	constructor(private data:Uint32Array) {
	}
	
	matrix = createMatrix4x3(this.data, Op.MAT_TEXTURE);

	clut = new ClutState(this.data);
	
	get hasClut() {
		return PixelFormatUtils.hasClut(this.pixelFormat);
	}

    get clutDecodeBytes() {
        const {pixelFormat, mipmapMaxLevel, clut} = this;
        const indexMask = pixelFormat === PixelFormat.PALETTE_T4 ? 15 :
            pixelFormat === PixelFormat.PALETTE_T8 ? 255 : pixelFormat === PixelFormat.PALETTE_T16 ? 65535 : 0xffffffff;
        // Select the highest palette bank any active mip can address.
        const bank = !mipmapMaxLevel || !this.mipmapSeparateClut ? 0 :
            pixelFormat === PixelFormat.PALETTE_T4 ? mipmapMaxLevel * 16 : 256;
        const lastIndex = (((indexMask >>> clut.shift) & clut.mask) | clut.indexOffset) + bank;
        return PixelConverter.getSizeInBytes(clut.pixelFormat, lastIndex + 1);
    }
	
    getDecodeKey(previous?: readonly number[]): readonly number[] {
        const count = this.mipmapMaxLevel + 1;
        const cmode = this.hasClut ? this.clut.cmode : 0;
        const separate = Number(this.hasClut && this.mipmapSeparateClut);
        // Keep the key immutable so alternating texture versions can each
        // retain their layout. Most draws only compare a few register values.
        if (previous && previous.length === 5 + count * 4 &&
            previous[0] === this.pixelFormat && previous[1] === +this.swizzled &&
            previous[2] === this.colorComponent && previous[3] === cmode && previous[4] === separate) {
            let i = 0;
            for (; i < count; i++) {
                const level = this.mipmaps[i], offset = 5 + i * 4;
                if (previous[offset] !== level.address || previous[offset + 1] !== level.rowStride ||
                    previous[offset + 2] !== level.textureWidth || previous[offset + 3] !== level.textureHeight) break;
            }
            if (i === count) return previous;
        }
        const key = [this.pixelFormat, +this.swizzled, this.colorComponent, cmode, separate];
        for (let i = 0; i < count; i++) {
            const level = this.mipmaps[i];
            key.push(level.address, level.rowStride, level.textureWidth, level.textureHeight);
        }
        return key;
    }
	
	get mipmap() { return this.mipmaps[0]; }
	
	mipmaps = [
		new MipmapState(this, this.data, 0),
		new MipmapState(this, this.data, 1),
		new MipmapState(this, this.data, 2),
		new MipmapState(this, this.data, 3),
		new MipmapState(this, this.data, 4),
		new MipmapState(this, this.data, 5),
		new MipmapState(this, this.data, 6),
		new MipmapState(this, this.data, 7)
	];

	get wrapU() { return <WrapMode>param8(this.data[Op.TWRAP], 0); }	
	get wrapV() { return <WrapMode>param8(this.data[Op.TWRAP], 8); }

	get levelMode() { return <TextureLevelMode>param2(this.data[Op.TBIAS], 0); }
	get mipmapBias() { return this.data[Op.TBIAS] << 8 >> 24; }

	get offsetU() { return float1(this.data[Op.TEXOFFSETU]); }
	get offsetV() { return float1(this.data[Op.TEXOFFSETV]); }

	get scaleU() { return float1(this.data[Op.TEXSCALEU]); }
	get scaleV() { return float1(this.data[Op.TEXSCALEV]); }

	get shadeU() { return param2(this.data[Op.TEXTURE_ENV_MAP_MATRIX], 0); }
	get shadeV() { return param2(this.data[Op.TEXTURE_ENV_MAP_MATRIX], 8); }
				
	get effect() { return <TextureEffect>param3(this.data[Op.TFUNC], 0); }
	get hasAlpha() { return this.colorComponent == TextureColorComponent.Rgba; }
	get colorComponent() { return <TextureColorComponent>param1(this.data[Op.TFUNC], 8); }
	get fragment2X() { return param1(this.data[Op.TFUNC], 16) != 0; }
	get envColor() { return new Color().setRGB(param24(this.data[Op.TEC])); }
	
	get pixelFormat() { return <PixelFormat>param4(this.data[Op.TPSM], 0); }

	get slopeLevel() { return float1(this.data[Op.TSLOPE]); }
	
	get swizzled() { return param8(this.data[Op.TMODE], 0) != 0; }
	get mipmapSeparateClut() {
		if (!(this.data[Op.TMODE] & 0x100)) return false;
		// In the GE's 1 KiB palette, T4 can bank 16 entries per level and
		// T8 can alternate 256-entry banks only with 16-bit colors.
		if (this.pixelFormat === PixelFormat.PALETTE_T4) return true;
		if (this.pixelFormat === PixelFormat.PALETTE_T8 && this.clut.pixelFormat !== PixelFormat.RGBA_8888) return true;
		// Retain the extended 2 KiB load supported for compatibility.
		return this.clut.loadSize(this.data[Op.CLOAD]) === this.clut.snapshot.byteLength;
	}
	// TMODE sets the available levels. TFLT enables their use.
	get mipmapMaxLevel() { return (this.filterMinification & 4) ? param3(this.data[Op.TMODE], 16) : 0; }
	
	get filterMinification() { return <TextureFilter>param8(this.data[Op.TFLT], 0); }
	get filterMagnification() { return <TextureFilter>param8(this.data[Op.TFLT], 8); }
	get enabled() { return bool1(this.data[Op.TEXTUREMAPENABLE]); }
	
	get textureMapMode(): TextureMapMode {
		// Like PPSSPP, apply the normal UV scale and offset for the reserved fourth mode.
		const mode = param2(this.data[Op.TMAP], 0);
		return mode === 3 ? TextureMapMode.GU_TEXTURE_COORDS : mode;
	}
	get textureProjectionMapMode() { return <TextureProjectionMapMode>param2(this.data[Op.TMAP], 8); }

	get tmode() { return this.data[Op.TMODE]; }
	
	getPixelsSize(size:number) {
		return PixelConverter.getSizeInBytes(this.pixelFormat, size);
	}
}

export class CullingState {
	constructor(private data:Uint32Array) { }
	
	get enabled() { return bool1(this.data[Op.CULLFACEENABLE]); }
	get direction() { return <CullingDirection>param24(this.data[Op.CULL]); }
}

export const enum TestFunctionEnum {
	Never = 0,
	Always = 1,
	Equal = 2,
	NotEqual = 3,
	Less = 4,
	LessOrEqual = 5,
	Greater = 6,
	GreaterOrEqual = 7,
}

export class DepthTestState {
	constructor(private data:Uint32Array) {}
	
	get enabled() { return bool1(this.data[Op.ZTESTENABLE]); }
	get func() { return param8(this.data[Op.ZTST], 0); }
	get mask() { return param16(this.data[Op.ZMSK], 0); }
	get bufferOffset() { return param24(this.data[Op.ZBUFPTR]); }
	get bufferStride() { return this.data[Op.ZBUFWIDTH] & 0x7FC; }
	
	get maxZ() { return param16(this.data[Op.MAXZ], 0); }
	get minZ() { return param16(this.data[Op.MINZ], 0); }
}

export const enum ShadingModelEnum {
	Flat = 0,
	Smooth = 1,
}

export const enum GuBlendingFactor {
	GU_SRC_COLOR                     = 0,// = 0x0300,
	GU_ONE_MINUS_SRC_COLOR           = 1,// = 0x0301,
	GU_SRC_ALPHA                     = 2,// = 0x0302,
	GU_ONE_MINUS_SRC_ALPHA           = 3,// = 0x0303,
	GU_DST_ALPHA                     = 4,// = 0x0304,
	GU_ONE_MINUS_DST_ALPHA           = 5,// = 0x0305,
	GU_DOUBLE_SRC_ALPHA              = 6,
	GU_ONE_MINUS_DOUBLE_SRC_ALPHA    = 7,
	GU_DOUBLE_DST_ALPHA              = 8,
	GU_ONE_MINUS_DOUBLE_DST_ALPHA    = 9,
	GU_FIX = 10,
}
	
export const enum GuBlendingEquation {
	Add = 0,
	Substract = 1,
	ReverseSubstract = 2,
	Min = 3,
	Max = 4,
	Abs = 5,
}

export class Color {
	public constructor(public r = 0, public g = 0, public b = 0, public a = 1) {
	}

	setRGB(rgb: number) {
		this.r = BitUtils.extractScale1f(rgb, 0, 8);
		this.g = BitUtils.extractScale1f(rgb, 8, 8);
		this.b = BitUtils.extractScale1f(rgb, 16, 8);
		this.a = 1;
		return this;
	}
	
	setRGB_A(rgb:number, a: number) {
		this.setRGB(rgb);
		this.a = BitUtils.extractScale1f(a, 0, 8);
		return this;
	}

	set(r: number, g: number, b: number, a: number = 1) {
		this.r = r;
		this.g = g;
		this.b = b;
		this.a = a;
		return this;
	}

	static add(a: Color, b: Color, dest: Color = new Color()) {
		dest.r = a.r + b.r;
		dest.g = a.g + b.g;
		dest.b = a.b + b.b;
		dest.a = a.a * b.a;
		return dest;
	}

	equals(r:number, g:number, b:number, a:number) {
		return (this.r == r) && (this.g == g) && (this.b == b) && (this.a == a);
	}
}

export class Blending {
	constructor(private data:Uint32Array) { }
	
	get fixColorSource() { return new Color().setRGB(param24(this.data[Op.SFIX])); }
	get fixColorDestination() { return new Color().setRGB(param24(this.data[Op.DFIX])); }
	
	get enabled() { return bool1(this.data[Op.ALPHABLENDENABLE]); }
	
	get functionSource() { return <GuBlendingFactor>param4(this.data[Op.ALPHA], 0); }
	get functionDestination() { return <GuBlendingFactor>param4(this.data[Op.ALPHA], 4); }
	get equation() { return <GuBlendingEquation > param4(this.data[Op.ALPHA], 8); }
	
	get colorMask() {
		return new Color().setRGB_A(
			param24(this.data[Op.PMSKC]),
			param8(this.data[Op.PMSKA], 0)
		);
	}
}

export class AlphaTest {
	constructor(private data:Uint32Array) { }

	get enabled() { return bool1(this.data[Op.ALPHATESTENABLE]); }
	
	get func() { return <TestFunctionEnum>param8(this.data[Op.ATST], 0); }
	get value() { return param8(this.data[Op.ATST], 8); }	
	get mask() { return param8(this.data[Op.ATST], 16); }
}

export class Rectangle {
	constructor(public left:number, public top:number, public right:number, public bottom:number) {
	}

	get width() { return this.right - this.left; }
	get height() { return this.bottom - this.top; }
}

// REGION2 and SCISSOR2 are inclusive. A wide scissor must not expose
// padding beyond the drawing region. Keep an unset register unbounded.
export function drawingEnd(data: Uint32Array, shift: 0 | 10) {
    const region = data[Op.REGION2];
    const scissor = data[Op.SCISSOR1] || data[Op.SCISSOR2] || (data[Op.CLIPENABLE] & 1);
    return Math.min(region ? param10(region, shift) : 1023, scissor ? param10(data[Op.SCISSOR2], shift) : 1023);
}

export const lcdHeight = 272;

// REGION2 is inclusive. A scissor may cover only a small portion of this
// target or extend a pixel past it. Keep the LCD size as the default.
export function renderHeight(data: Uint32Array) {
    const region = data[Op.REGION2];
    const x2 = param10(region, 0), y2 = param10(region, 10);
    const stride = data[Op.FRAMEBUFWIDTH] & 0x7fc;
    if (y2 < lcdHeight || y2 >= 512 || x2 >= stride) return lcdHeight;
    // A clipped projected effect only grows past the LCD viewport if the
    // region spans its width. Through-mode coordinates ignore the viewport.
    const width = Math.abs(float1(data[Op.VIEWPORTX1]) * 2);
    if (!parambool(data[Op.VERTEXTYPE], 23) && x2 + 1 < width && width <= stride &&
        Math.abs(float1(data[Op.VIEWPORTY1]) * 2) === lcdHeight) return lcdHeight;
    return y2 + 1;
}

export class ClipPlane {
	constructor(private data: Uint32Array) { }
	
	get enabled() { return bool1(this.data[Op.CLIPENABLE]); }
	get scissorEnabled() { return !!(this.data[Op.SCISSOR1] || this.data[Op.SCISSOR2] || this.enabled); }
	get scissor() { return new Rectangle(this.left, this.top, this.right, this.bottom); }
	get left() { return param10(this.data[Op.SCISSOR1], 0); }
	get top() { return param10(this.data[Op.SCISSOR1], 10); }
	get right() { return param10(this.data[Op.SCISSOR2], 0); }
	get bottom() { return param10(this.data[Op.SCISSOR2], 10); }
	get drawRight() { return drawingEnd(this.data, 0); }
	get drawBottom() { return drawingEnd(this.data, 10); }
}

export class SkinningState {
	constructor(private data:Uint32Array) { }
	
	dataf = new Float32Array(this.data.buffer);

	boneMatrices = [
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 0),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 1),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 2),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 3),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 4),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 5),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 6),
		createMatrix4x3(this.data, Op.MAT_BONES + 12 * 7)
	];
}

export const enum StencilOperationEnum {
	Keep = 0,
	Zero = 1,
	Replace = 2,
	Invert = 3,
	Increment = 4,
	Decrement = 5,
}

export class StencilState {
	constructor(private data:Uint32Array) { }
	
	get enabled() { return bool1(this.data[Op.STENCILTESTENABLE]);  }
	
	get fail() { return <StencilOperationEnum>param8(this.data[Op.SOP], 0); }
	get zfail() { return <StencilOperationEnum>param8(this.data[Op.SOP], 8); }
	get zpass() { return <StencilOperationEnum>param8(this.data[Op.SOP], 16); }

	get func() { return <TestFunctionEnum>param8(this.data[Op.STST], 0); }
	get funcRef() { return param8(this.data[Op.STST], 8); }
	get funcMask() { return param8(this.data[Op.STST], 16); }
}

export class PatchState {
	constructor(private data:Uint32Array) { }
	get divs() { return this.data[Op.PATCHDIVISION] & 0x7f; }
	get divt() { return (this.data[Op.PATCHDIVISION] >>> 8) & 0x7f; }
	get primitive() {
		const type = this.data[Op.PATCHPRIMITIVE] & 3;
		return type === 0 ? PrimitiveType.Triangles : type === 1 ? PrimitiveType.Lines : PrimitiveType.Points;
	}
}

export class Fog {
	constructor(private data:Uint32Array) { }

	get color() { return new Color().setRGB(this.data[Op.FCOL]); }
	get far() { return float1(this.data[Op.FFAR]); }
	get dist() { return float1(this.data[Op.FDIST]); }
	get enabled() { return bool1(this.data[Op.FOGENABLE]); }
}

export class LogicOp {
	constructor(private data:Uint32Array) { }
	
	get enabled() { return this.data[Op.LOGICOPENABLE]; }
}

export class LineSmoothState {
	constructor(private data:Uint32Array) {}
	get enabled() { return bool1(this.data[Op.ANTIALIASENABLE]); }
}

export class PatchCullingState {
	constructor(private data:Uint32Array) {}
	get enabled() { return bool1(this.data[Op.PATCHCULLENABLE]); }
	get faceFlag() { return bool1(this.data[Op.PATCHFACING]); }
}

export class OffsetState {
	constructor(private data:Uint32Array) {}
	get x() { return param16(this.data[Op.OFFSETX], 0) / 16; }
	get y() { return param16(this.data[Op.OFFSETY], 0) / 16; }
}

// GE contexts contain a command list followed by the matrix contents and cursors.
const contextCommandRanges = [
	[0x00, 0x02], [0x10, 0x10], [0x12, 0x28], [0x2C, 0x33], [0x36, 0x38],
	[0x42, 0x4D], [0x50, 0x51], [0x53, 0x58], [0x5B, 0xB5], [0xB8, 0xC3],
	[0xC5, 0xD0], [0xD2, 0xE9], [0xEB, 0xEC], [0xEE, 0xEE], [0xF0, 0xF6], [0xF8, 0xF9],
];

const contextMatrices = [
	{offset: Op.MAT_BONES, count: 8 * 12, cursor: Op.BONEMATRIXNUMBER, value: Op.BONEMATRIXDATA, mask: 0x7F},
	{offset: Op.MAT_WORLD, count: 12, cursor: Op.WORLDMATRIXNUMBER, value: Op.WORLDMATRIXDATA, mask: 0xF},
	{offset: Op.MAT_VIEW, count: 12, cursor: Op.VIEWMATRIXNUMBER, value: Op.VIEWMATRIXDATA, mask: 0xF},
	{offset: Op.MAT_PROJ, count: 16, cursor: Op.PROJMATRIXNUMBER, value: Op.PROJMATRIXDATA, mask: 0xF},
	{offset: Op.MAT_TEXTURE, count: 12, cursor: Op.TGENMATRIXNUMBER, value: Op.TGENMATRIXDATA, mask: 0xF},
];

export class GpuState {
	static readonly contextSize = 512 * 4;
	data = new Uint32Array(512);
	dataf = new Float32Array(this.data.buffer);
	copyFrom(that:GpuState) { return this.writeData(that.data); }
	writeData(data:Uint32Array) { this.data.set(data); return this; }
	readData():Uint32Array { return ArrayBufferUtils.cloneUint32Array(this.data); }

	getProjectionMatrixElement24(index: number) {
		// Zero denotes a slot whose CPU-visible value matches the drawing matrix.
		const readback = this.data[Op.MAT_PROJ_READBACK + index];
		return readback ? readback - 1 : this.data[Op.MAT_PROJ + index] >>> 8;
	}

	saveContext(destination: Stream) {
		const context = destination.slice();
		context.position = 5 * 4;
		context.writeUInt32(this.vertexAddress);
		context.writeUInt32(this.indexAddress);
		context.writeUInt32(this.baseOffset);
		context.position = 17 * 4;
		for (const [first, last] of contextCommandRanges) {
			for (let command = first; command <= last; command++) {
				context.writeUInt32((command << 24) | param24(this.data[command]));
			}
		}
		for (const matrix of contextMatrices) {
			context.writeUInt32(matrix.cursor << 24);
			for (let index = 0; index < matrix.count; index++) {
				const value = matrix.offset === Op.MAT_PROJ ? this.getProjectionMatrixElement24(index) :
					this.data[matrix.offset + index] >>> 8;
				context.writeUInt32((matrix.value << 24) | value);
			}
		}
		for (const matrix of contextMatrices) {
			context.writeUInt32((matrix.cursor << 24) | (this.data[matrix.cursor] & matrix.mask));
		}
		context.writeUInt32(Op.END << 24);
	}

	restoreContext(source: Stream) {
		const context = source.slice();
		context.position = 5 * 4;
		this.vertexAddress = context.readUInt32();
		this.indexAddress = context.readUInt32();
		this.baseOffset = context.readUInt32();
		context.position = 17 * 4;
		for (const [first, last] of contextCommandRanges) {
			for (let command = first; command <= last; command++) {
				this.data[command] = param24(context.readUInt32());
			}
		}
		for (const matrix of contextMatrices) {
			context.position += 4;
			for (let index = 0; index < matrix.count; index++) {
				this.data[matrix.offset + index] = context.readUInt32() << 8;
			}
		}
		for (const matrix of contextMatrices) this.data[matrix.cursor] = context.readUInt32() & matrix.mask;
		this.data.fill(0, Op.MAT_PROJ_READBACK, Op.MAT_PROJ_READBACK + 16);
	}
	
	frameBuffer = new GpuFrameBufferState(this.data);
	vertex = new VertexState(this.data);
	stencil = new StencilState(this.data);
	skinning = new SkinningState(this.data);
	
	projectionMatrix = createMatrix4x4(this.data, Op.MAT_PROJ);
	viewMatrix = createMatrix4x3(this.data, Op.MAT_VIEW);
	worldMatrix = createMatrix4x3(this.data, Op.MAT_WORLD);
	
	viewport = new ViewPort(this.data);
	region = new Region(this.data);
	offset = new OffsetState(this.data);
	fog = new Fog(this.data);
	clipPlane = new ClipPlane(this.data);
	logicOp = new LogicOp(this.data);
	lightning = new Lightning(this.data);
	alphaTest = new AlphaTest(this.data);
	blending = new Blending(this.data);
	patch = new PatchState(this.data);
	texture = new TextureState(this.data);
	lineSmoothState = new LineSmoothState(this.data);
	patchCullingState = new PatchCullingState(this.data);
	culling = new CullingState(this.data);
	dithering = new DitheringState(this.data);
	colorTest = new ColorTestState(this.data);
	depthTest = new DepthTestState(this.data);

	get clearing() { return param1(this.data[Op.CLEAR], 0) != 0; }
	get clearFlags() { return param8(this.data[Op.CLEAR], 8); }

	get isTextured() {
		const mip = this.texture.mipmap;
		return this.texture.enabled && !this.clearing && (mip.bufferWidth !== 0 || mip.address !== 0);
	}

	get baseAddress() { return ((param24(this.data[Op.BASE]) << 8) & 0xff000000); }
	baseOffset = 0;
	vertexAddress = 0;
	indexAddress = 0;
	get shadeModel() { return <ShadingModelEnum>param16(this.data[Op.SHADEMODE], 0); }
	get ambientModelColor() { return new Color().setRGB_A(this.data[Op.MATERIALAMBIENT], this.data[Op.MATERIALALPHA]); }
	get diffuseModelColor() { return new Color().setRGB(this.data[Op.MATERIALDIFFUSE]); }
	get specularModelColor() { return new Color().setRGB(this.data[Op.MATERIALSPECULAR]); }
	get emissiveModelColor() { return new Color().setRGB(this.data[Op.MATERIALEMISSIVE]); }
	get materialUpdate() { return param3(this.data[Op.MATERIALUPDATE], 0); }
	get drawPixelFormat() { return <PixelFormat>param4(this.data[Op.PSM], 0); } 

	getMorphWeight(index:number) { return float1(this.data[Op.MORPHWEIGHT0 + index]);  }
	getAddressRelativeToBase(relativeAddress: number) { return (this.baseAddress | relativeAddress); }
	getAddressRelativeToBaseOffset(relativeAddress: number) { return ((this.baseAddress | relativeAddress) + this.baseOffset) & Memory.MASK; }
}

export class ColorTestState {
	constructor(private data:Uint32Array) { }
	get enabled() { return bool1(this.data[Op.COLORTESTENABLE]); }
	get func() { return <TestFunctionEnum>param2(this.data[Op.CTST], 0); }
	get value() { return param24(this.data[Op.CREF]); }
	get mask() { return param24(this.data[Op.CMSK]); }
}

export class DitheringState {
	constructor(private data:Uint32Array) { }
	get enabled() { return bool1(this.data[Op.DITHERENABLE]); }
}

export const enum WrapMode {
	Repeat = 0,
	Clamp = 1,
}

export const enum TextureEffect {
	Modulate = 0,  // GU_TFX_MODULATE
	Decal = 1,     // GU_TFX_DECAL
	Blend = 2,     // GU_TFX_BLEND
	Replace = 3,   // GU_TFX_REPLACE
	Add = 4,	   // GU_TFX_ADD
}

export const enum TextureFilter {
	Nearest = 0,
	Linear = 1,
	NearestMipmapNearest = 4,
	LinearMipmapNearest = 5,
	NearestMipmapLinear = 6,
	LinearMipmapLinear = 7,
}

export const enum TextureColorComponent {
	Rgb = 0,    // GU_TCC_RGB
	Rgba = 1,   // GU_TCC_RGBA
}

export const enum PrimitiveType {
	Points = 0,
	Lines = 1,
	LineStrip = 2,
	Triangles = 3,
	TriangleStrip = 4,
	TriangleFan = 5,
	Sprites = 6,
	KeepPrevious = 7,
}

