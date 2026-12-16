import "../../../emu/global"
import "./webgl_enums"
import { GpuStats } from '../gpu_stats';
import {ArrayBufferUtils, Signal1} from "../../../global/utils";
import "./webgl_enums";
import {MathUtils} from "../../../global/math";
import {GL} from "./webgl_enums";
import {GpuState, TextureState} from "../gpu_state";
import {PixelConverter, PixelFormat} from "../../pixelformat";
import {WrappedWebGLProgram} from "./webgl_utils";
import {OptimizedBatchTransfer} from "../gpu_vertex";
import {decodeDxt, dxtBlockSize} from "../gpu_dxt";

export class Texture {
	private texture: WebGLTexture;
	valid = false;
	hash: string = '';
    decodeKey = '';
    paletteOffset = -1;
    readonly mipRects = new Int32Array(8 * 4);

	recheckCount = 0;
	framesEqual = 0;

	_width?: number = undefined;
	_height?: number = undefined;
	
	private state: GpuState;

	constructor(private gl: WebGL2RenderingContext, private stats: GpuStats) {
		this.texture = gl.createTexture()!
		this.state = new GpuState();
	}
	
	get textureState() { return this.state.texture; }
	get mipmap() { return this.textureState.mipmaps[0]; }

	get width() { return this._width || this.mipmap.textureWidth; }
	get height() { return this._height || this.mipmap.textureHeight; }
	get swizzled() { return this.textureState.swizzled; }
	get addressStart() { return this.mipmap.address; }
	get addressEnd() { return this.mipmap.addressEnd; }
	get pixelFormat() { return this.textureState.pixelFormat; }

	updateFromState(state: GpuState, sources: readonly (Uint8Array | null)[], clutData: Uint8Array) {
		this.state.copyFrom(state);
		const textureState = state.texture;
		const clutState = state.texture.clut;

        let clut: Uint32Array | null = null;
        if (textureState.hasClut) {
            const paletteFormat = clutState.pixelFormat;
            const colorBytes = PixelConverter.getSizeInBytes(paletteFormat, 1);
            clut = PixelConverter.decode(paletteFormat, clutData, new Uint32Array(clutData.length / colorBytes));
		}

		const base = textureState.mipmap;
		this.mipRects.fill(0);
		if (sources.length === 1) {
			const rgba = this.decodeLevel(textureState, 0, sources[0]!, clut);
			this.fromBytesRGBA(rgba, base.sampledWidth, base.sampledHeight);
			return;
		}

		// GE mip levels can have arbitrary dimensions, so pack them as independent rectangles.
		let atlasHeight = 0, columnWidth = 0, x = 0, y = 0;
		const images: {x: number; y: number; width: number; height: number; data: Uint8Array}[] = [];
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
			const rgba = this.decodeLevel(textureState, level, source, clut);
			images.push({x, y, width, height, data: ArrayBufferUtils.uint32ToUint8(rgba)});
			y += height;
			columnWidth = Math.max(columnWidth, width);
			atlasHeight = Math.max(atlasHeight, y);
		}

		const gl = this.gl;
		this._width = x + columnWidth;
		this._height = atlasHeight;
		this._create(() => {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, x + columnWidth, atlasHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
			for (const image of images) {
				gl.texSubImage2D(gl.TEXTURE_2D, 0, image.x, image.y, image.width, image.height, gl.RGBA, gl.UNSIGNED_BYTE, image.data);
				this.stats.webglUploadBytes += image.data.byteLength;
			}
		});
	}

	private decodeLevel(texture: TextureState, level: number, source: Uint8Array, clut: Uint32Array | null) {
		const mip = texture.mipmaps[level];
		const {sampledWidth: width, sampledHeight: height, rowStride: stride} = mip;
		const format = texture.pixelFormat;
		const compressed = dxtBlockSize(format) !== 0;
		const data = new Uint8Array(mip.sizeInBytes);
		data.set(source);
		if (texture.swizzled && !compressed) PixelConverter.unswizzleInline(format, data, stride, height);

		const {indexOffset, shift, mask} = texture.clut;
		const bankOffset = !texture.mipmapSeparateClut ? 0 : format === PixelFormat.PALETTE_T4 ? level * 16 : (level & 1) * 256;
		const rgba = compressed ? decodeDxt(format, data, stride, height, texture.hasAlpha) :
			PixelConverter.decode(format, data, new Uint32Array(stride * height), texture.hasAlpha, clut, indexOffset, shift, mask, bankOffset);
		if (width < stride) {
			for (let row = 1; row < height; row++) rgba.copyWithin(row * width, row * stride, row * stride + width);
		}
		return rgba.subarray(0, width * height);
	}

	private _create(callbackTex2D: () => void) {
        const gl = this.gl;

        gl.bindTexture(gl.TEXTURE_2D, this.texture);
		callbackTex2D();
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.bindTexture(gl.TEXTURE_2D, null);
	}

	fromBytesRGBA(data: Uint32Array, width: number, height: number) {
        const gl = this.gl;
        this._width = width;
		this._height = height;
		this._create(() => {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, ArrayBufferUtils.uint32ToUint8(data));
			this.stats.webglUploadBytes += width * height * 4;
		});
	}

	fromCanvas(canvas: HTMLCanvasElement) {
        const gl = this.gl;

        this._width = canvas.width;
		this._height = canvas.height;
		this._create(() => {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
			this.stats.webglUploadBytes += canvas.width * canvas.height * 4;
			//gl.generateMipmap(gl.TEXTURE_2D);
		});
	}

	bind(textureUnit: number, min: number, mag: number, wraps: number, wrapt: number) {
        const gl = this.gl;

        gl.activeTexture(gl.TEXTURE0 + textureUnit);
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
		if (!MathUtils.isPowerOfTwo(this.width) || !MathUtils.isPowerOfTwo(this.height)) {
			wraps = wrapt = gl.CLAMP_TO_EDGE;
		}
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wraps);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapt);
	}

	static createCanvas() {
	    /*
		const canvas:HTMLCanvasElement = document.createElement('canvas');
		canvas.style.border = '1px solid white';
		canvas.width = w2;
		canvas.height = h;
		const ctx = <CanvasRenderingContext2D>canvas.getContext('2d');
		const imageData = ctx.createImageData(w2, h);
		const u8 = imageData.data;

		ctx.clearRect(0, 0, w, h);
		for (let n = 0; n < w2 * h * 4; n++) u8[n] = data2[n];
		ctx.putImageData(imageData, 0, 0);

		console.error(`generated texture!${texture.toString()}`);
		const div = document.createElement('div');
		const textdiv = document.createElement('div');
        textdiv.innerText = `${texture.toString()}w=${w},w2=${w2},${h}`;
		div.appendChild(canvas);
		div.appendChild(textdiv);
		
		document.body.appendChild(div);
	    */
    }

	toString() {
		return `Texture(address = ${this.addressStart}, hash = ${this.hash}, pixelFormat = ${this.pixelFormat}, swizzled = ${this.swizzled}`;
	}
}

export class TextureHandler {
	constructor(private gl: WebGL2RenderingContext, public stats: GpuStats) {
		this.invalidateWithGl(gl);
	}

	private texturesByAddress = new Map<string, Texture>();
	
	rehashSignal = new Signal1<number>();
	
	invalidateWithGl(gl: WebGL2RenderingContext) {
		this.gl = gl;
		
		this.texturesByAddress.clear();
	}

	invalidatedMemoryAll() {
		for (const texture of this.texturesByAddress.values()) texture.valid = false;
	}

	invalidatedMemoryRange(low: number, high: number) {
		for (const texture of this.texturesByAddress.values()) {
			const state = texture.textureState;
			for (let level = 0; level <= state.mipmapMaxLevel; level++) {
				const mip = state.mipmaps[level];
				if (mip.address < high && mip.addressEnd > low) texture.valid = false;
			}
		}
	}
	
	startFrame() {
	}
	
	endFrame() {
	}

	bindTexture(prog: WrappedWebGLProgram, state: GpuState, enableBilinear:boolean, buffer:ArrayBuffer, batch: OptimizedBatchTransfer) {
        const gl = this.gl;

        const textureState = state.texture;
        const mipmap = textureState.mipmap;

        if (mipmap.bufferWidth == 0) return;
		if (mipmap.textureWidth == 0) return;
		if (mipmap.textureHeight == 0) return;

        const hasClut = textureState.hasClut;
        const clutAddress = hasClut ? textureState.clut.address : 0;
        const addressKey = `${mipmap.address}:${clutAddress}:${textureState.colorComponent}`;
        let texture = this.texturesByAddress.get(addressKey);
        if (!texture) {
            texture = new Texture(gl, this.stats);
            this.texturesByAddress.set(addressKey, texture);
        }

        const decodeKey = textureState.getDecodeKey();
        const paletteOffset = hasClut ? batch.clutLow : -1;
        if (!texture.valid || texture.decodeKey !== decodeKey || texture.paletteOffset !== paletteOffset) {
            const textureData = new Uint8Array(buffer, batch.textureLow, batch.textureHigh - batch.textureLow);
            const clutData = new Uint8Array(buffer, batch.clutLow, batch.clutHigh - batch.clutLow);
			const sources = [textureData, ...(batch.mipmapRanges ?? []).map(range =>
				range.length ? new Uint8Array(buffer, range.offset, range.length) : null)];
			const hash = `${sources.map(source => source ? ArrayBufferUtils.hashFast(source) : '').join('/')}:${hasClut ? ArrayBufferUtils.hashFast(clutData) : 0}`;
            this.stats.hashMemoryCount++;
			const size = sources.reduce((bytes, source) => bytes + (source?.byteLength ?? 0), 0);
            this.stats.hashMemorySize += size;
            this.rehashSignal.dispatch(size);

            if (texture.hash !== hash || texture.decodeKey !== decodeKey) {
                texture.updateFromState(state, sources, clutData);
                texture.hash = hash;
                texture.decodeKey = decodeKey;
            }
            // A cache hit validates the texture for the rest of this submission too.
            texture.paletteOffset = paletteOffset;
            texture.valid = true;
        }

		texture.bind(
			0,
			gl.NEAREST,
			gl.NEAREST,
			convertWrapMode[state.texture.wrapU],
			convertWrapMode[state.texture.wrapV]
		);
		//texture.bind(0, gl.NEAREST, gl.NEAREST, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE);

		prog.getUniform('textureSize').set2f(texture.width, texture.height);
		prog.getUniform('u_textureCoordinateScale').set2f(Math.min(mipmap.textureWidth, mipmap.bufferWidth), mipmap.textureHeight);
		prog.getUniform('pixelSize').set2f(1.0 / texture.width, 1.0 / texture.height);
		prog.getUniform('u_geFilter').set2f(Number(enableBilinear && (textureState.filterMinification & 1) !== 0),
			Number(enableBilinear && (textureState.filterMagnification & 1) !== 0));
		if (textureState.mipmapMaxLevel) {
			prog.getUniform('u_mipmapMaxLevel').set1i(textureState.mipmapMaxLevel);
			prog.getUniform('u_mipmapMode').set1i(textureState.levelMode);
			prog.getUniform('u_mipmapBias').set1i(textureState.mipmapBias);
			prog.getUniform('u_mipmapLinear').set1i((textureState.filterMinification >>> 1) & 1);
			prog.getUniform('u_mipmapSlope').set1f(textureState.slopeLevel);
			for (let level = 0; level <= textureState.mipmapMaxLevel; level++) {
				const mip = textureState.mipmaps[level], rect = level * 4;
				prog.getUniform(`u_mipmapRect[${level}]`).set4i(texture.mipRects[rect], texture.mipRects[rect + 1],
					texture.mipRects[rect + 2], texture.mipRects[rect + 3]);
				prog.getUniform(`u_mipmapScale[${level}]`).set2f(Math.min(mip.textureWidth, mip.rowStride), mip.textureHeight);
			}
		}
		prog.getUniform('u_geWrap').set2f(textureState.wrapU, textureState.wrapV);
		prog.getUniform('uSampler').set1i(0);
	}
	
	unbindTexture(program: WrappedWebGLProgram, state: GpuState) {
        const gl = this.gl;
        //gl.activeTexture(gl.TEXTURE1);
		//gl.bindTexture(gl.TEXTURE_2D, null);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, null);
	}
}

const convertWrapMode = [GL.REPEAT, GL.CLAMP_TO_EDGE];

//const convertTextureFilter = [GL.NEAREST, GL.LINEAR, GL.NEAREST, GL.LINEAR];
//const convertTextureMimapFilter = [GL.NEAREST, GL.LINEAR, GL.NEAREST, GL.LINEAR, GL.NEAREST, GL.LINEAR, GL.NEAREST, GL.LINEAR];
/*
export const enum TextureFilter {
	Nearest = 0,
	Linear = 1,
	NearestMipmapNearest = 4,
	LinearMipmapNearest = 5,
	NearestMipmapLinear = 6,
	LinearMipmapLinear = 7,
}
*/
