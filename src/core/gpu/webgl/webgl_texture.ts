import "../../../emu/global"
import "./webgl_enums"
import { GpuStats } from '../gpu_stats';
import {ArrayBufferUtils, Signal1} from "../../../global/utils";
import "./webgl_enums";
import {MathUtils} from "../../../global/math";
import {GL} from "./webgl_enums";
import {GpuState, TextureFilter} from "../gpu_state";
import {PixelConverter} from "../../pixelformat";
import {WrappedWebGLProgram} from "./webgl_utils";
import {OptimizedBatchTransfer} from "../gpu_vertex";
import {decodeDxt, dxtBlockSize} from "../gpu_dxt";

export class Texture {
	private texture: WebGLTexture;
	valid = false;
	hash: string = '';
    decodeKey = '';
    paletteOffset = -1;

	recheckCount = 0;
	framesEqual = 0;

	_width?: number = undefined;
	_height?: number = undefined;
	
	private state: GpuState;

	constructor(private gl: WebGL2RenderingContext) {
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

	updateFromState(state: GpuState, textureData:Uint8Array, clutData:Uint8Array) {
		this.state.copyFrom(state);
		
		//this.updatedTextures.add(texture);

		const textureState = state.texture;
		const clutState = state.texture.clut;
		const mipmap = textureState.mipmaps[0];

        const height = mipmap.sampledHeight;
        const bufferWidth = mipmap.bufferWidth;
        const width = mipmap.sampledWidth;

        const format = textureState.pixelFormat;
        const compressed = dxtBlockSize(format) !== 0;
        const data = new Uint8Array(mipmap.sizeInBytes);
        data.set(textureData);
		//data.set(new Uint8Array(this.memory.buffer, mipmap.address, data.length));

		if (textureState.swizzled && !compressed) PixelConverter.unswizzleInline(format, data, bufferWidth, height);

        let clut: Uint32Array | null = null;
        if (textureState.hasClut) {
            const paletteFormat = clutState.pixelFormat;
            const colorBytes = PixelConverter.getSizeInBytes(paletteFormat, 1);
            clut = PixelConverter.decode(paletteFormat, clutData, new Uint32Array(clutData.length / colorBytes));
		}
		
		const rgba = compressed ? decodeDxt(format, data, bufferWidth, height, textureState.hasAlpha) :
			PixelConverter.decode(format, data, new Uint32Array(bufferWidth * height), textureState.hasAlpha, clut,
				clutState.indexOffset, clutState.shift, clutState.mask);
		if (width < bufferWidth) {
			// GE buffer width is the row stride in VRAM. It does not extend the sampled image.
			for (let row = 1; row < height; row++) rgba.copyWithin(row * width, row * bufferWidth, row * bufferWidth + width);
		}
		this.fromBytesRGBA(rgba.subarray(0, width * height), width, height);
		
		//console.log('texture updated!');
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
		});
	}

	fromCanvas(canvas: HTMLCanvasElement) {
        const gl = this.gl;

        this._width = canvas.width;
		this._height = canvas.height;
		this._create(() => {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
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
		//console.log('texture: invalidatedMemoryRange', low, high)
		for (const texture of this.texturesByAddress.values()) {
			if (texture.addressStart >= low && texture.addressEnd <= high) texture.valid = false;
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
            texture = new Texture(gl);
            this.texturesByAddress.set(addressKey, texture);
        }

        const decodeKey = textureState.getDecodeKey();
        const paletteOffset = hasClut ? batch.clutLow : -1;
        if (!texture.valid || texture.decodeKey !== decodeKey || texture.paletteOffset !== paletteOffset) {
            const textureData = new Uint8Array(buffer, batch.textureLow, batch.textureHigh - batch.textureLow);
            const clutData = new Uint8Array(buffer, batch.clutLow, batch.clutHigh - batch.clutLow);
            const hash = `${ArrayBufferUtils.hashFast(textureData)}:${hasClut ? ArrayBufferUtils.hashFast(clutData) : 0}`;
            this.stats.hashMemoryCount++;
            this.stats.hashMemorySize += mipmap.sizeInBytes;
            this.rehashSignal.dispatch(mipmap.sizeInBytes);

            if (texture.hash !== hash || texture.decodeKey !== decodeKey) {
                texture.updateFromState(state, textureData, clutData);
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
		prog.getUniform('u_geFilter').set2f(Number(enableBilinear && textureState.filterMinification === TextureFilter.Linear),
			Number(enableBilinear && textureState.filterMagnification === TextureFilter.Linear));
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
