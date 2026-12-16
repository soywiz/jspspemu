import "../../../emu/global"
import "./webgl_enums"
import {
GpuState, Color, ColorEnum, NumericEnum, TextureEffect, VertexInfo, PrimitiveType,
CullingDirection, GuBlendingEquation, ShadingModelEnum, StencilOperationEnum, TestFunctionEnum, TextureLevelMode, TextureMapMode, TextureProjectionMapMode,
GuBlendingFactor
} from '../gpu_state';
import { GpuStats } from '../gpu_stats'
import { ShaderCache, VertexEffects } from './webgl_shader';
import {geColorPlane, immediateColorFogOffset, immediateVertexStride} from '../gpu_immediate';
import {GpuOpCodes as Op} from '../gpu_opcodes';
import { Texture, TextureHandler } from './webgl_texture';
import { WebGlDepthReadback } from './webgl_depth';
import { expandStencilBits, WebGlStencilTransfer } from './webgl_stencil';
import { FastFloat32Buffer, WrappedWebGLProgram, WrappedWebGLAttrib } from './webgl_utils';
import {downloadFileAsync} from "../../../global/async";
import {Stream} from "../../../global/stream";
import {PromiseFast, Signal0, Signal1} from "../../../global/utils";
import {ClearBufferSet, GL} from "./webgl_enums";
import {mat4, MAT4_3_IDX} from "../../../global/math";
import {shader_frag, shader_vert} from "./webgl_shaders";
import {BatchesTransfer, DisplayFrameState, OptimizedBatchTransfer, readVertexComponent, readVertexNormal, SpriteExpander, writeTriangleIndices} from "../gpu_vertex";
import {MorphVertexBuffer} from "../gpu_morph";
import {ProjectedSpriteBuffer, SpriteTexturePlaneBuffer, spriteTexturePlaneStride} from "../gpu_sprite";
import {clipPrimitives, projectLines, projectTriangles} from '../gpu_clipping';
import {rasterizeThroughLines, rasterizeThroughTriangles, TriangleFog} from '../gpu_patch_raster';
import {addViewportCenter, geMatrixDot, geReciprocal, geTexturePlane, geTriangleSetup, multiplyGeMatrices, truncateFloat24} from "../gpu_math";
import {Memory} from "../../memory";
import type {DisplayFrameBuffer} from "../../display";
import {PixelConverter, PixelFormat} from "../../pixelformat";

interface ColorTarget {
    address: number;
    width: number;
    rows: number;
    stride: number;
    bytesPerPixel: number;
    size: number;
    format: PixelFormat;
}

const displayWidth = 480;
const drawWidth = 512;
const rasterPixelLimit = drawWidth * 272 * 2;

interface RasterizedPrimitiveBatch {
    pixels: Uint8Array;
    indices: Uint32Array;
    primitive: PrimitiveType.Points;
    lineEnds?: number[];
    includesFog?: boolean;
}

let globalDriver: WebGlPspDrawDriver|null = null;
export class WebGlPspDrawDriver {
    readonly onDraw = new Signal0();
    private gl!: WebGL2RenderingContext;
    private memory!: Memory;
    // @ts-ignore
	private cache: ShaderCache
    // @ts-ignore
	private textureHandler: TextureHandler
	private glAntialiasing: boolean = false

	constructor(private canvas: HTMLCanvasElement, public stats: GpuStats) {
		globalDriver = this;
		this.setFramebufferSize(canvas.width, canvas.height);
		this.createCanvas(false);
		mat4.ortho(this.transformMatrix2d, 0, drawWidth, 272, 0, 0, -0xFFFF);
	}
	
	set antialiasing(value:boolean) {
		if (this.glAntialiasing == value) return;
		this.glAntialiasing = value;
		this.createCanvas(value);
	}
	
	get antialiasing() {
		return this.glAntialiasing;
	}

	private createCanvas(glAntialiasing:boolean) {
		this.glAntialiasing = glAntialiasing;
        const webglOptions = {
            alpha: false,
            depth: true,
            stencil: true,
            antialias: glAntialiasing,
            //premultipliedAlpha: false,
            preserveDrawingBuffer: false,
            //preserveDrawingBuffer: false,
            //preferLowPowerToHighPerformance: false,
            //failIfMajorPerformanceCaveat: false,
        };

        this.deleteBuffer(this.convertedDataBuffer);
        this.deleteBuffer(this.spriteTexturePlaneBuffer);
        this.gl = this.canvas.getContext('webgl2', webglOptions) as WebGL2RenderingContext;

		if (this.cache) this.cache.invalidateWithGl(this.gl);
		if (this.textureHandler) this.textureHandler.invalidateWithGl(this.gl);
		this.convertedDataBuffer = null;
		this.spriteTexturePlaneBuffer = null;
		this.depthReadback = undefined;
		this.framebufferColor = null;
		this.stencilTransfer = undefined;
		this.activeStencil = false;
		this.gl.clear(this.gl.COLOR_BUFFER_BIT);
	}

	private createBuffer() {
		const buffer = this.gl.createBuffer();
		if (buffer) this.stats.webglBufferCount++;
		return buffer;
	}

	private deleteBuffer(buffer: WebGLBuffer | null | undefined) {
		if (!buffer) return;
		this.gl.deleteBuffer(buffer);
		this.stats.webglBufferCount--;
	}

	private uploadBuffer(target: number, data: ArrayBufferView, usage: number) {
		this.gl.bufferData(target, data, usage);
		this.stats.webglUploadBytes += data.byteLength;
	}

	invalidatedMemoryAll() {
		this.textureHandler.invalidatedMemoryAll();
	}

	invalidatedMemoryRange(low: number, high: number) {
		this.textureHandler.invalidatedMemoryRange(low, high);
	}

	register(memory: Memory) {
		this.memory = memory;
		this.carriedNormal.set([0, 0, 1]);
		this.carriedTexcoord.fill(0);
        this.cache = new ShaderCache(this.gl, shader_vert, shader_frag);
        this.textureHandler = new TextureHandler(this.gl, this.stats);
	}

	unregister() {
	    this.rehashSignal.clear()
    }

	private clearing: boolean = false
	private clearingFlags: ClearBufferSet = ClearBufferSet.None

	setClearMode(clearing: boolean, flags: number) {
		this.clearing = clearing;
		this.clearingFlags = <ClearBufferSet>flags;
		//console.log(`clearing: ${clearing}; ${flags}`);
	}

	projectionMatrix = mat4.create();
	viewMatrix = mat4.create();
	worldMatrix = mat4.create();
	private worldViewMatrix = mat4.create();
	transformMatrix = mat4.create();
	transformMatrix2d = mat4.create();

	setMatrices(projectionMatrix: Float32Array, viewMatrix: Float32Array, worldMatrix: Float32Array) {
		if (projectionMatrix.every((value, index) => value === this.projectionMatrix[index]) &&
			viewMatrix.every((value, index) => value === this.viewMatrix[MAT4_3_IDX[index]]) &&
			worldMatrix.every((value, index) => value === this.worldMatrix[MAT4_3_IDX[index]])) return;
		mat4.from4x4(this.projectionMatrix, projectionMatrix);
		mat4.from4x3(this.viewMatrix, viewMatrix);
		mat4.from4x3(this.worldMatrix, worldMatrix);

		multiplyGeMatrices(this.worldViewMatrix, this.viewMatrix, this.worldMatrix);
		multiplyGeMatrices(this.transformMatrix, this.projectionMatrix, this.worldViewMatrix);
	}

	private enableDisable(type: number, enable: boolean) {
		if (enable) this.gl.enable(type); else this.gl.disable(type);
		return enable;
	}

	private equationTranslate: number[] = [GL.FUNC_ADD, GL.FUNC_SUBTRACT, GL.FUNC_REVERSE_SUBTRACT, GL.FUNC_ADD, GL.FUNC_ADD, GL.FUNC_ADD]; // Add, Subtract, ReverseSubtract, Min, Max, Abs
	private opsConvertTable: number[] = [GL.KEEP, GL.ZERO, GL.REPLACE, GL.INVERT, GL.INCR, GL.DECR];
	private testConvertTable: number[] = [GL.NEVER, GL.ALWAYS, GL.EQUAL, GL.NOTEQUAL, GL.LESS, GL.LEQUAL, GL.GREATER, GL.GEQUAL];
	private updateScissor() {
		const gl = this.gl;
		const state = this.state;
		if (this.enableDisable(gl.SCISSOR_TEST, !!(state.data[Op.SCISSOR1] || state.data[Op.SCISSOR2]) || state.clipPlane.enabled)) {
			const rect = state.clipPlane.scissor;
			const ratio = this.getScaleRatio();
			// GE scissor bounds include the last pixel and count rows from the top.
			gl.scissor(rect.left * ratio, this.canvas.height - (rect.bottom + 1) * ratio,
				Math.max(0, rect.width + 1) * ratio, Math.max(0, rect.height + 1) * ratio);
		}
	}

    private updateNormalState(program: WrappedWebGLProgram, vertexInfo: VertexInfo, primitiveType: PrimitiveType,
	                          framebufferFeedback: boolean) {
        const state = this.state;
        const gl = this.gl;
		gl.colorMask(true, true, true, true);

        if (this.enableDisable(gl.CULL_FACE, state.culling.enabled && (primitiveType != PrimitiveType.Sprites))) {
			gl.cullFace((state.culling.direction == CullingDirection.ClockWise) ? gl.FRONT : gl.BACK);
		}

        const blending = state.blending;
        if (this.enableDisable(gl.BLEND, blending.enabled && !framebufferFeedback)) {
            const getBlendFix = (color: Color) => {
                if (color.equals(0, 0, 0, 1)) return gl.ZERO;
                if (color.equals(1, 1, 1, 1)) return gl.ONE;
                return gl.CONSTANT_COLOR;
            };

            let sfactor = gl.SRC_COLOR + blending.functionSource;
            let dfactor = gl.SRC_COLOR + blending.functionDestination;

            if (blending.functionSource == GuBlendingFactor.GU_FIX) {
				sfactor = getBlendFix(blending.fixColorSource);
			}

			if (blending.functionDestination == GuBlendingFactor.GU_FIX) {
				if ((sfactor == gl.CONSTANT_COLOR) && ((Color.add(blending.fixColorSource, blending.fixColorDestination).equals(1, 1, 1, 1)))) {
					dfactor = gl.ONE_MINUS_CONSTANT_COLOR;
				} else {
					dfactor = getBlendFix(blending.fixColorDestination);
				}
			}


			gl.blendEquation(this.equationTranslate[blending.equation]);
			gl.blendFunc(sfactor, dfactor);
			switch (blending.equation) {
				case GuBlendingEquation.Abs:
				case GuBlendingEquation.Max:
				case GuBlendingEquation.Min:
				case GuBlendingEquation.Add: gl.blendEquation(gl.FUNC_ADD); break;
				case GuBlendingEquation.Substract: gl.blendEquation(gl.FUNC_SUBTRACT); break;
				case GuBlendingEquation.ReverseSubstract: gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT); break;
			}

            const blendColor = blending.fixColorDestination;
            gl.blendColor(blendColor.r, blendColor.g, blendColor.b, blendColor.a);
		}

        const stencil = state.stencil;
        if (this.enableDisable(gl.STENCIL_TEST, stencil.enabled)) {
			const bits = PixelConverter.framebufferStencilBits(state.drawPixelFormat);
			gl.stencilMask(bits === 0 ? 0 : ~expandStencilBits(state.data[Op.PMSKA] & 255, bits) & 255);
			// For unconditional replacement the stored stencil uses the expanded framebuffer value.
			const reference = stencil.func === TestFunctionEnum.Always ? expandStencilBits(stencil.funcRef, bits) : stencil.funcRef;
			gl.stencilFunc(this.testConvertTable[stencil.func], reference, stencil.funcMask);
			gl.stencilOp(this.opsConvertTable[stencil.fail], this.opsConvertTable[stencil.zfail], this.opsConvertTable[stencil.zpass]);
		}

		gl.depthMask(state.depthTest.mask == 0);
		if (this.enableDisable(gl.DEPTH_TEST, state.depthTest.enabled)) {
			gl.depthFunc(this.testConvertTable[state.depthTest.func]);
		}

        const alphaTest = state.alphaTest;
        if (alphaTest.enabled) {
			program.getUniform('alphaTestFunc').set1i(alphaTest.func);
			program.getUniform('alphaTestReference').set1i(alphaTest.value);
			program.getUniform('alphaTestMask').set1i(alphaTest.mask);
		} else {
			//console.warn("alphaTest.enabled = false");
		}
	}

	private updateClearStateEnd(program: WrappedWebGLProgram, vertexInfo: VertexInfo, primitiveType: PrimitiveType) {
        const gl = this.gl;
        gl.colorMask(true, true, true, true);
	}

	private updateClearStateStart(program: WrappedWebGLProgram, vertexInfo: VertexInfo, primitiveType: PrimitiveType) {
        const state = this.state;
        const gl = this.gl;
        let ccolorMask = false, calphaMask = false;
        const clearingFlags = this.clearingFlags;
        //gl.disable(gl.TEXTURE_2D);
		gl.disable(gl.BLEND);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.STENCIL_TEST);
		gl.disable(gl.CULL_FACE);
		gl.depthMask(false);

		if (clearingFlags & ClearBufferSet.ColorBuffer) {
			ccolorMask = true;
		}

		//calphaMask = false;
		const stencilBits = PixelConverter.framebufferStencilBits(state.drawPixelFormat);
		if ((clearingFlags & ClearBufferSet.StencilBuffer) && stencilBits) {
			calphaMask = true;
			gl.enable(gl.STENCIL_TEST);
			gl.stencilMask(~expandStencilBits(state.data[Op.PMSKA] & 255, stencilBits) & 255);
			gl.stencilFunc(gl.ALWAYS, 0x00, 0xFF);
			gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
		}

		if (clearingFlags & ClearBufferSet.DepthBuffer) {
			gl.enable(gl.DEPTH_TEST);
			gl.depthFunc(gl.ALWAYS);
			gl.depthMask(true);
			//debugger;
		}

		gl.colorMask(ccolorMask, ccolorMask, ccolorMask, calphaMask);
	}

    private updateViewport(program: WrappedWebGLProgram, vertexInfo: VertexInfo, primitiveType: PrimitiveType) {
        const viewport = this.state.viewport;
        const ratio = this.getScaleRatio();
        if (vertexInfo.transform2D || primitiveType === PrimitiveType.Sprites) {
            this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
            if (!vertexInfo.transform2D) {
                // A projected sprite can extend beyond the GE viewport. Clip it at the framebuffer instead.
                const scaleX = 2 * ratio / this.canvas.width, scaleY = 2 * ratio / this.canvas.height;
                program.getUniform('u_spriteViewport').set4f(viewport.width * scaleX, -viewport.height * scaleY,
                    (viewport.x - this.state.offset.x) * scaleX - 1, 1 - (viewport.y - this.state.offset.y) * scaleY);
            }
            return;
        }
        const width = Math.abs(viewport.width * 2);
        const height = Math.abs(viewport.height * 2);
        if (vertexInfo.hasWeight || !width || !height) {
            const x = viewport.x - this.state.offset.x - width / 2;
            const top = viewport.y - this.state.offset.y - height / 2;
            this.gl.viewport(x * ratio, this.canvas.height - (top + height) * ratio, width * ratio, height * ratio);
            program.getUniform('u_geFramebufferViewport').set4f(1, 1, 0, 0);
            return;
        }
        // GE primitives can extend beyond the viewport and still cover pixels in the framebuffer.
        this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        const scaleX = ratio / this.canvas.width, scaleY = ratio / this.canvas.height;
        program.getUniform('u_geFramebufferViewport').set4f(width * scaleX, height * scaleY,
            (viewport.x - this.state.offset.x) * 2 * scaleX - 1, 1 - (viewport.y - this.state.offset.y) * 2 * scaleY);
    }

	private updateState(program: WrappedWebGLProgram, vertexInfo: VertexInfo, primitiveType: PrimitiveType, framebufferFeedback: boolean) {
		program.getUniform('u_enableColors').set1i(this.enableColors ? 1 : 0);
		program.getUniform('u_enableTextures').set1i(this.enableTextures ? 1 : 0);
		program.getUniform('u_enableSkinning').set1i(this.enableSkinning ? 1 : 0);
		program.getUniform('u_enableBilinear').set1i(this.enableBilinear ? 1 : 0);
		if (this.state.isTextured) {
			const texture = this.state.texture;
			program.getUniform('u_textureFunction').set1i(texture.effect);
			program.getUniform('u_textureAlpha').set1i(texture.hasAlpha ? 1 : 0);
			program.getUniform('u_textureColorScale').set1i(texture.fragment2X ? 2 : 1);
			if (texture.effect === TextureEffect.Blend) {
				const color = texture.envColor;
				program.getUniform('u_textureEnvColor').set3f(color.r, color.g, color.b);
			}
		}
		
		if (this.state.clearing) {
			this.updateClearStateStart(program, vertexInfo, primitiveType);
		} else {
			this.updateNormalState(program, vertexInfo, primitiveType, framebufferFeedback);
		}
		this.updateScissor();
		this.updateViewport(program, vertexInfo, primitiveType);
		if (!vertexInfo.transform2D) {
			const viewport = this.state.viewport;
			program.getUniform('u_viewportSign').set2f(viewport.width < 0 ? -1 : 1, viewport.height > 0 ? -1 : 1);
			program.getUniform('u_geDepthClamp').set1i(vertexInfo.hasWeight ? -1 : Number(this.state.clipPlane.enabled));
		}
	}

	getScaleRatio() {
		return this.canvas.width / drawWidth;
	}

	private beforeDraw(state: GpuState) {
		this.state.copyFrom(state);
		this.setClearMode(state.clearing, state.clearFlags);
		this.setMatrices(state.projectionMatrix, state.viewMatrix, state.worldMatrix);
		//this.display.setEnabledDisplay(false);
	}
	
	private setAttribute(databuffer:WebGLBuffer, attribPosition:WrappedWebGLAttrib, componentCount:number, componentType:number, vertexSize:number, offset:number) {
		if (attribPosition.location < 0) return;
        const gl = this.gl;

        gl.bindBuffer(gl.ARRAY_BUFFER, databuffer);
		gl.enableVertexAttribArray(attribPosition.location);
		// vertexAttribPointer(this.texCoordLocation2, 2, gl.FLOAT, false, 0, 0);
		gl.vertexAttribPointer(attribPosition.location, componentCount, componentType, false, vertexSize, offset);
		//console.log(`${enabled}, ${name}, ${componentCount}, ${componentType}, ${vertexSize}, ${offset}`);
	}
	
	private optimizedDataBuffer:WebGLBuffer|null = null;
	private optimizedIndexBuffer:WebGLBuffer|null = null;
	private convertedDataBuffer:WebGLBuffer|null = null;
	private projectedSprites = new ProjectedSpriteBuffer();
	private spriteTexturePlanes = new SpriteTexturePlaneBuffer();
	private spriteTexturePlaneBuffer: WebGLBuffer | null = null;
	private readonly carriedNormal = new Float32Array([0, 0, 1]);
	private readonly carriedTexcoord = new Float32Array(2);
	private morphVertices = new MorphVertexBuffer();
	
	get rehashSignal() { return this.textureHandler.rehashSignal }
	enableColors: boolean = true;
	enableTextures: boolean = true;
	enableSkinning: boolean = true;
	enableBilinear: boolean = true;
	
	private visibleWidth = displayWidth;
	protected state = new GpuState();
	
	setFramebufferSize(width:number, height:number) {
		this.visibleWidth = width;
		this.canvas.width = Math.round(width * drawWidth / displayWidth);
		this.canvas.setAttribute('height', `${height}`);
	}

	getFramebufferSize() {
		return {width: this.visibleWidth, height: this.canvas.height};
	}
	
	public drawRatio: number = 1.0;
	private lastTransfer: BatchesTransfer|null = null;
	private readonly lastTransferNormal = new Float32Array(3);
	private readonly lastTransferTexcoord = new Float32Array(2);
	private readonly readbackBuffers: WebGLBuffer[] = [];
	private readbackPixels = new Uint32Array(0);
	private uploadFramebuffer: WebGLFramebuffer | null = null;
	private uploadTexture: WebGLTexture | null = null;
	private uploadPixels = new Uint32Array(0);
	private activeColorTarget?: ColorTarget;
	private colorTargetDirty = false;
	private activeStencil = false;
	private stencilTransfer?: WebGlStencilTransfer;
    private depthReadback?: WebGlDepthReadback;
    private depthWriteOffset = 0;
    private depthWriteStride = 0;

    drawsToDisplay(frame: DisplayFrameBuffer) {
        const target = this.activeColorTarget;
        return frame.address !== 0 && (!target || (
            target.address === (frame.address & Memory.MASK) &&
            target.stride === frame.bufferWidth && target.format === frame.pixelFormat));
    }

    readFramebuffer() {
        const target = this.activeColorTarget;
        if (target) this.uploadCpuFramebuffer(target, false, false, this.activeStencil);
        const gl = this.gl;
        const width = this.visibleWidth, height = gl.drawingBufferHeight;
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
    }

    captureFrame(): DisplayFrameState {
        return {
            transfer: this.lastTransfer,
            normal: this.carriedNormal.slice(),
            texcoord: this.carriedTexcoord.slice(),
            transferNormal: this.lastTransferNormal.slice(),
            transferTexcoord: this.lastTransferTexcoord.slice(),
        };
    }

    restoreFrame(frame: DisplayFrameState) {
        this.invalidatedMemoryAll();
        this.lastTransfer = frame.transfer;
        this.lastTransferNormal.set(frame.transferNormal);
        this.lastTransferTexcoord.set(frame.transferTexcoord);
        this.carriedNormal.set(frame.normal);
        this.carriedTexcoord.set(frame.texcoord);
        this.redrawLastTransfer();
    }
	
	redrawLastTransfer(): void {
		if (!this.lastTransfer) return;
		const currentNormal = this.carriedNormal.slice();
		const currentTexcoord = this.carriedTexcoord.slice();
		this.carriedNormal.set(this.lastTransferNormal);
		this.carriedTexcoord.set(this.lastTransferTexcoord);
		try {
			this.drawBatchesTransfer(this.lastTransfer, false);
		} finally {
			this.carriedNormal.set(currentNormal);
			this.carriedTexcoord.set(currentTexcoord);
		}
	}
	
	drawBatchesTransfer(transfer: BatchesTransfer, syncVram = true) {
		this.stats.webglUploadBytes = 0;
		this.lastTransfer = transfer;
		this.lastTransferNormal.set(this.carriedNormal);
		this.lastTransferTexcoord.set(this.carriedTexcoord);
        const buffer = transfer.buffer;
        const verticesData = new Uint8Array(buffer, transfer.data.data, transfer.data.datasize);
        const indicesData = new Uint32Array(buffer, transfer.data.indices, transfer.data.indicesCount);
        let gl = this.gl;
		this.optimizedDataBuffer ??= this.createBuffer();
		this.optimizedIndexBuffer ??= this.createBuffer();
		let databuffer = this.optimizedDataBuffer;
		let indexbuffer = this.optimizedIndexBuffer;
		gl.bindBuffer(gl.ARRAY_BUFFER, databuffer);
		this.uploadBuffer(gl.ARRAY_BUFFER, verticesData, gl.DYNAMIC_DRAW);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexbuffer);
		this.uploadBuffer(gl.ELEMENT_ARRAY_BUFFER, indicesData, gl.DYNAMIC_DRAW);
		
		this.textureHandler.startFrame();
		const batches = transfer.batches.slice(0, this.drawRatio * transfer.batches.length);
		for (let batch of batches) {
			this.drawOptimized(buffer, batch, verticesData, indicesData, syncVram);
		}
		this.textureHandler.endFrame();
		if (syncVram && batches.length) {
            this.stageColorReadback();
            this.stageDepthReadback();
        }
		this.onDraw.dispatch();
	}

    private stageDepthReadback() {
        if (!this.depthWriteStride) return;
        this.depthReadback ??= new WebGlDepthReadback(this.gl, drawWidth);
        this.depthReadback.stage(this.memory, this.depthWriteOffset, this.depthWriteStride);
        this.depthWriteStride = 0;
    }

    private trackDepthWrite() {
        const depth = this.state.depthTest;
        const offset = depth.bufferOffset & (Memory.EDRAM_SIZE - 16);
        const stride = depth.bufferStride;
        if (offset === this.depthWriteOffset && stride === this.depthWriteStride) return;
        this.stageDepthReadback();
        this.depthWriteOffset = offset;
        this.depthWriteStride = stride;
    }

    private colorTarget(): ColorTarget | undefined {
        const format = this.state.drawPixelFormat;
        if (format < PixelFormat.RGBA_5650 || format > PixelFormat.RGBA_8888) return;
        const bytesPerPixel = PixelConverter.getSizeInBytes(format, 1);
        const stride = this.state.frameBuffer.width & 0x7FC;
        const offset = this.state.frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16);
        const width = Math.min(drawWidth, stride);
        const rows = Math.min(272, Math.floor((Memory.EDRAM_SIZE - offset) / (stride * bytesPerPixel)));
        if (!width || !rows) return;
        return {address: Memory.DEFAULT_FRAME_ADDRESS + offset, width, rows, stride, format, bytesPerPixel,
            size: (stride * (rows - 1) + width) * bytesPerPixel};
    }

    private selectColorTarget(readStencil: boolean) {
        const target = this.colorTarget();
        const previous = this.activeColorTarget;
        const changed = target?.address !== previous?.address || target?.format !== previous?.format || target?.stride !== previous?.stride;
        if (changed) {
            this.stageColorReadback();
            this.activeColorTarget = target;
            this.activeStencil = false;
        }
        if (!target) return;
        const stencil = PixelConverter.framebufferStencilBits(target.format) !== 0 && (readStencil || (this.state.clearing
            ? (this.clearingFlags & ClearBufferSet.StencilBuffer) !== 0 : this.state.stencil.enabled));
        this.uploadCpuFramebuffer(target, changed, stencil && !this.activeStencil, stencil || this.activeStencil);
        this.activeStencil ||= stencil;
        this.colorTargetDirty = true;
    }

    private framebufferColor: WebGLTexture | null = null;
    private framebufferColorWidth = 0;
    private framebufferColorHeight = 0;
    private feedbackIndexBuffer: WebGLBuffer | null = null;

    private bindFramebufferColor() {
        const gl = this.gl;
        const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
        gl.activeTexture(gl.TEXTURE3);
        if (!this.framebufferColor || this.framebufferColorWidth !== width || this.framebufferColorHeight !== height) {
            gl.deleteTexture(this.framebufferColor);
            this.framebufferColor = gl.createTexture();
            this.framebufferColorWidth = width;
            this.framebufferColorHeight = height;
            gl.bindTexture(gl.TEXTURE_2D, this.framebufferColor);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB8, width, height);
        } else {
            gl.bindTexture(gl.TEXTURE_2D, this.framebufferColor);
        }
    }

    private drawWrappedColorRows(program: WrappedWebGLProgram, target: ColorTarget,
                                 draw: (x: number, y: number, width: number, height: number) => void) {
        const gl = this.gl;
        const {width, height} = this.canvas;
        const ratio = this.getScaleRatio();
        const scissor = this.state.clipPlane.scissor;
        const hasScissor = gl.isEnabled(gl.SCISSOR_TEST);
        const left = hasScissor ? Math.max(0, scissor.left) : 0;
        const right = hasScissor ? Math.min(drawWidth, scissor.right + 1) : drawWidth;
        const top = hasScissor ? Math.max(0, scissor.top) : 0;
        const bottom = hasScissor ? Math.min(target.rows, scissor.bottom + 1) : target.rows;
        const shift = program.getUniform('u_gePixelOffset');
        gl.enable(gl.SCISSOR_TEST);
        for (let row = Math.floor(left / target.stride); row * target.stride < right; row++) {
            const start = row * target.stride;
            const x0 = Math.round(Math.max(0, left - start) * ratio);
            const x1 = Math.round(Math.min(target.stride, right - start) * ratio);
            const y0 = Math.max(0, Math.round(height - Math.min(target.rows, bottom + row) * ratio));
            const y1 = Math.min(height, Math.round(height - (top + row) * ratio));
            if (x1 <= x0 || y1 <= y0) continue;
            // A pixel past the color pitch is stored at the start of the following row.
            gl.viewport(Math.round(-start * ratio), Math.round(-row * ratio), width, height);
            gl.scissor(x0, y0, x1 - x0, y1 - y0);
            shift.set2f(start, -row);
            draw(x0, y0, x1 - x0, y1 - y0);
        }
        shift.set2f(0, 0);
        gl.viewport(0, 0, width, height);
        this.updateScissor();
    }

    private drawIndexedPrimitives(type: PrimitiveType, indices: Uint32Array, firstIndex: number, endIndex: number,
                                  draw: (mode: number, count: number, offset: number) => void) {
        const gl = this.gl;
        const triangleStrip = type === PrimitiveType.TriangleStrip;
        const triangleFan = type === PrimitiveType.TriangleFan;
        const connectedTriangles = triangleStrip || triangleFan;
        let mode = convertPrimitiveType[type];
        let first = firstIndex, end = endIndex;
        if (connectedTriangles) {
            const triangles = new Uint32Array(Math.max(0, end - first - 2) * 3);
            for (let triangle = 0; triangle * 3 < triangles.length; triangle++) {
                writeTriangleIndices(triangles, triangle * 3, indices, type, first, triangle);
            }
            this.feedbackIndexBuffer ??= this.createBuffer();
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.feedbackIndexBuffer);
            this.uploadBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles, gl.STREAM_DRAW);
            mode = gl.TRIANGLES;
            first = 0;
            end = triangles.length;
        }
        const count = type === PrimitiveType.Sprites ? 6 : mode === gl.TRIANGLES ? 3 : mode === gl.POINTS ? 1 : 2;
        const step = type === PrimitiveType.LineStrip ? 1 : count;
        for (let start = first; start + count <= end; start += step) {
            draw(mode, count, start * Uint32Array.BYTES_PER_ELEMENT);
        }
    }

    private unconditionalStencilStep(): number {
        const {stencil, depthTest, clearing} = this.state;
        if (clearing || !stencil.enabled || stencil.func !== TestFunctionEnum.Always) return 0;
        if (depthTest.enabled && stencil.zfail !== stencil.zpass) return 0;
        if (stencil.zpass === StencilOperationEnum.Increment) return 1;
        if (stencil.zpass === StencilOperationEnum.Decrement) return -1;
        return 0;
    }

    private drawStencilNibbleStep(step: number, draw: () => void) {
        const gl = this.gl;
        const {depthTest} = this.state;
        const writeMask = (~this.state.data[Op.PMSKA] >>> 4) & 15;
        gl.stencilFunc(gl.ALWAYS, 0, 255);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        draw();
        if (!writeMask) return;

        // RGBA4444 stores a nibble. Keep its low copy for comparisons while updating the high copy.
        gl.colorMask(false, false, false, false);
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
        for (let old = 0; old < 16; old++) {
            const next = Math.max(0, Math.min(15, old + step));
            const changed = (old ^ next) & writeMask;
            if (!changed) continue;
            gl.stencilFunc(gl.EQUAL, old, 15);
            gl.stencilMask(changed << 4);
            draw();
        }
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        for (let bit = 1; bit < 16; bit <<= 1) {
            if (!(writeMask & bit)) continue;
            gl.stencilMask(bit);
            gl.stencilFunc(gl.EQUAL, 0, bit << 4);
            draw();
            gl.stencilFunc(gl.EQUAL, (bit << 4) | bit, bit << 4);
            draw();
        }
        gl.stencilMask(expandStencilBits(writeMask << 4, 4));
        gl.colorMask(true, true, true, true);
        gl.depthMask(depthTest.mask === 0);
        if (depthTest.enabled) gl.enable(gl.DEPTH_TEST);
    }

    private clearStencilAlpha(input: Uint8Array, vertex: VertexInfo, stride: number, bits: number) {
        if (!vertex.hasColor) return expandStencilBits(Math.round(this.state.ambientModelColor.a * 255), bits);
        const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const format = vertex.color - ColorEnum.Color5650;
        let stencil: number | undefined;
        for (let offset = vertex.colorOffset; offset + vertex.colorSize <= input.length; offset += stride) {
            const rgba = vertex.color === ColorEnum.Color8888 ? data.getUint32(offset, true) :
                PixelConverter.unpackToRGBA(format, data.getUint16(offset, true));
            const value = expandStencilBits(rgba >>> 24, bits);
            if (stencil !== undefined && stencil !== value) return undefined;
            stencil = value;
        }
        return stencil;
    }

    private trianglePosition(view: DataView, vertex: VertexInfo, index: number) {
        const base = index * vertex.size;
        if (base + vertex.size > view.byteLength) return;
        const matrix = this.transformMatrix;
        const {viewport, offset} = this.state;
        const position = base + vertex.positionOffset;
        const positionType = vertex.position;
        const scale = vertex.transform2D ? 1 : positionType === NumericEnum.Byte ? 128 : positionType === NumericEnum.Short ? 32768 : 1;
        const x = readVertexComponent(view, position, positionType) / scale;
        const y = readVertexComponent(view, position + vertex.positionSize, positionType) / scale;
        if (vertex.transform2D) return {x: Math.trunc(x * 16) / 16, y: Math.trunc(y * 16) / 16, reciprocalW: 1};
        const z = truncateFloat24(readVertexComponent(view, position + vertex.positionSize * 2, positionType) / scale);
        const tx = truncateFloat24(x), ty = truncateFloat24(y);
        const w = geMatrixDot(matrix, 3, tx, ty, z, 1);
        if (!(w > 0) || !Number.isFinite(w)) return;
        const reciprocalW = geReciprocal(w);
        const ndcX = truncateFloat24(geMatrixDot(matrix, 0, tx, ty, z, 1) * reciprocalW);
        const ndcY = truncateFloat24(geMatrixDot(matrix, 1, tx, ty, z, 1) * reciprocalW);
        const screenX = addViewportCenter(truncateFloat24(ndcX * viewport.width), viewport.x);
        const screenY = addViewportCenter(truncateFloat24(ndcY * viewport.height), viewport.y);
        return {x: Math.floor(screenX * 16) / 16 - offset.x, y: Math.floor(screenY * 16) / 16 - offset.y, reciprocalW};
    }

    private triangleColorPlane(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array) {
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const points: {x: number; y: number; color: number}[] = [];
        for (const index of indices) {
            const point = this.trianglePosition(view, vertex, index);
            if (!point) return;
            const colorOffset = index * vertex.size + vertex.colorOffset;
            const color = vertex.color === ColorEnum.Color8888 ? view.getUint32(colorOffset, true) :
                PixelConverter.unpackToRGBA(vertex.color - ColorEnum.Color5650, view.getUint16(colorOffset, true));
            points.push({...point, color});
        }
        if (points.every(point => point.color === points[0].color)) return;
        return geColorPlane(points);
    }

    private rasterPixels = new Uint8Array(0);
    private rasterPixelIndices?: Uint32Array;
    private readonly clippedVertexFormat = new VertexInfo();

    private pointIndices(count: number) {
        this.rasterPixelIndices ??= Uint32Array.from({length: rasterPixelLimit}, (_, index) => index);
        return this.rasterPixelIndices.subarray(0, count);
    }

    private pixelBuffer(format: VertexInfo) {
        const size = rasterPixelLimit * format.size;
        if (this.rasterPixels.length < size) this.rasterPixels = new Uint8Array(size);
        return this.rasterPixels;
    }

    private rasterizeLineBatch(input: Uint8Array, format: VertexInfo, indices: Uint32Array, type: PrimitiveType): RasterizedPrimitiveBatch | undefined {
        const step = type === PrimitiveType.LineStrip ? 1 : 2;
        const lines = new Uint32Array(Math.max(0, Math.floor((indices.length + step - 2) / step)) * 2);
        for (let index = 0, dest = 0; index + 1 < indices.length; index += step) {
            const a = indices[index], b = indices[index + 1];
            if ((Math.max(a, b) + 1) * format.size > input.length) return;
            lines[dest++] = a;
            lines[dest++] = b;
        }
        const smooth = this.state.shadeModel !== ShadingModelEnum.Flat;
        const antialias = (this.state.data[Op.ANTIALIASENABLE] & 1) !== 0;
        const lineEnds: number[] = [];
        const pixels = rasterizeThroughLines(input, lines, format, smooth, this.pixelBuffer(format), antialias, lineEnds);
        if (pixels) return {pixels, indices: this.pointIndices(pixels.length / format.size), primitive: PrimitiveType.Points, lineEnds};
    }

    private rasterizeTriangleBatch(input: Uint8Array, format: VertexInfo, indices: Uint32Array, type: PrimitiveType,
                                   depth: boolean, force = false, fog?: TriangleFog): RasterizedPrimitiveBatch | undefined {
        const smooth = this.state.shadeModel !== ShadingModelEnum.Flat;
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const count = type === PrimitiveType.Triangles ? Math.floor(indices.length / 3) : Math.max(0, indices.length - 2);
        if (!count && !force) return;
        const triangles = new Uint32Array(count * 3);
        let varied = force || fog !== undefined;
        for (let triangle = 0; triangle < count; triangle++) {
            const start = triangle * 3;
            writeTriangleIndices(triangles, start, indices, type, 0, triangle);
            const a = triangles[start] * format.size, b = triangles[start + 1] * format.size, c = triangles[start + 2] * format.size;
            if (Math.max(a, b, c) + format.size > input.length) return;
            if (varied) continue;
            const varies = (offset: number) => {
                const first = view.getUint32(a + offset, true);
                return first !== view.getUint32(b + offset, true) || first !== view.getUint32(c + offset, true);
            };
            varied = (depth && varies(format.positionOffset + 8)) || (smooth && varies(format.colorOffset));
        }
        if (!varied) return;
        const pixels = rasterizeThroughTriangles(input, triangles, format, smooth, this.pixelBuffer(format), fog);
        if (!pixels) return;
        return {pixels, indices: this.pointIndices(pixels.length / format.size), primitive: PrimitiveType.Points, includesFog: fog !== undefined};
    }

    private triangleTexturePlanes(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array, primitive: PrimitiveType,
                                  projection: boolean) {
        const connected = primitive === PrimitiveType.TriangleFan || primitive === PrimitiveType.TriangleStrip;
        const count = connected ? indices.length - 2 : Math.floor(indices.length / 3);
        // Keep larger meshes batched in WebGL rather than submitting a draw per triangle.
        if (count < 1 || count > (projection ? 2 : 16)) return;
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const texture = this.state.texture;
        const matrix = new Float32Array(16);
        if (projection) mat4.from4x3(matrix, texture.matrix);
        const mip = texture.mipmap;
        const rowWidth = Math.min(mip.textureWidth, mip.bufferWidth);
        if (!rowWidth) return;
        const ratio = mip.textureWidth / rowWidth;
        const divisor = vertex.texture === NumericEnum.Byte ? 128 : vertex.texture === NumericEnum.Short && !vertex.transform2D ? 32768 : 1;
        const normal = new Float32Array(3);
        const triangleIndices = new Uint32Array(3);
        const planes = [];
        for (let triangle = 0; triangle < count; triangle++) {
            writeTriangleIndices(triangleIndices, 0, indices, primitive, 0, triangle);
            const points = [];
            for (const index of triangleIndices) {
                const point = this.trianglePosition(view, vertex, index);
                if (!point) return;
                const base = index * vertex.size;
                let coordinates: number[];
                if (projection) {
                    readVertexNormal(normal, view, base, vertex);
                    const [x, y, z] = normal;
                    const scale = (vertex.reversedNormal ? -1 : 1) / (Math.hypot(x, y, z) || 1);
                    coordinates = [0, 1, 2].map(row => geMatrixDot(matrix, row, x * scale, y * scale, z * scale, 1));
                } else {
                    const u = readVertexComponent(view, base + vertex.textureOffset, vertex.texture, true) / divisor;
                    const v = readVertexComponent(view, base + vertex.textureOffset + vertex.textureSize, vertex.texture, true) / divisor;
                    coordinates = vertex.transform2D ? [u, v, 1] :
                        [addViewportCenter(truncateFloat24(u * texture.scaleU), texture.offsetU) * ratio,
                            addViewportCenter(truncateFloat24(v * texture.scaleV), texture.offsetV), 1];
                }
                const stq = coordinates.map(value => truncateFloat24(truncateFloat24(value) * point.reciprocalW));
                points.push({...point, stq});
            }
            const setup = geTriangleSetup(points);
            if (!setup) return;
            const components = [];
            for (let axis = 0; axis < 3; axis++) {
                const plane = geTexturePlane(setup, points.map(point => point.stq[axis]));
                if (!plane) return;
                // Through-mode vertices carry texel coordinates. Normalize only after setting up the plane.
                if (vertex.transform2D && axis < 2) plane.scale /= axis ? mip.textureHeight : rowWidth;
                components.push(plane);
            }
            if (projection) {
                planes.push({components});
                continue;
            }
            const coverage = setup.coverage();
            if (coverage.some(edge => Math.abs(edge.base) + 512 * 16 * Math.abs(edge.x) + 272 * 16 * Math.abs(edge.y) >= 0x80000000)) return;
            const {viewport, offset} = this.state;
            const x = vertex.transform2D ? points.map(point => point.x * 2 / drawWidth - 1) :
                points.map(point => (point.x + offset.x - viewport.x) / Math.abs(viewport.width));
            const y = vertex.transform2D ? points.map(point => 1 - point.y * 2 / 272) :
                points.map(point => (viewport.y - point.y - offset.y) / Math.abs(viewport.height));
            const [a, b, c] = points;
            const twiceArea = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
            const longestEdge = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - a.x, c.y - a.y),
                Math.hypot(c.x - b.x, c.y - b.y));
            // Expand each edge by at least one GE subpixel when possible. The fragment shader
            // applies the GE edge equations, so WebGL can submit pixels on either side of a shared edge.
            const expansion = Math.min(1, 3 / 16 * longestEdge / twiceArea);
            const canvasScale = this.getScaleRatio();
            const centerX = (a.x + b.x + c.x) / 3 * canvasScale;
            const centerY = this.canvas.height - (a.y + b.y + c.y) / 3 * canvasScale;
            planes.push({components, raster: {coverage, rightEdge: setup.rightEdge, ids: triangleIndices.slice(), x, y,
                expansion, centerX, centerY}});
        }
        return planes;
    }

    private uploadCpuFramebuffer(target: ColorTarget, restore: boolean, restoreStencil: boolean, keepStencil: boolean) {
        const dirty = this.memory.takeCpuVramWrites(target.address, target.size);
        if (!dirty && !restore && !restoreStencil) return;
        const gl = this.gl;
        const {address, stride, width, format, bytesPerPixel} = target;
        const rowBytes = stride * bytesPerPixel;
        const full = restore || restoreStencil;
        const firstRow = full ? 0 : Math.floor((dirty!.start - address) / rowBytes);
        const lastRow = full ? target.rows - 1 : Math.floor((dirty!.end - 1 - address) / rowBytes);
        const pixelCount = (lastRow - firstRow) * stride + width;
        const source = this.memory.getPointerU8Array(address + firstRow * rowBytes, pixelCount * bytesPerPixel);
        let pixels = source;
        if (bytesPerPixel === 2) {
            if (this.uploadPixels.length < pixelCount) this.uploadPixels = new Uint32Array(pixelCount);
            const decoded = PixelConverter.decode(format, source, this.uploadPixels.subarray(0, pixelCount));
            pixels = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        }
        this.uploadFramebuffer ??= gl.createFramebuffer();
        this.uploadTexture ??= gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.uploadTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, lastRow - firstRow + 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        this.stats.webglUploadBytes += width * (lastRow - firstRow + 1) * 4;
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        gl.bindTexture(gl.TEXTURE_2D, null);

        const top = Math.round((272 - firstRow) * gl.drawingBufferHeight / 272);
        const bottom = Math.round((271 - lastRow) * gl.drawingBufferHeight / 272);
        const hostWidth = Math.round(width * gl.drawingBufferWidth / drawWidth);
        if (dirty || restore) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.uploadFramebuffer);
            gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.uploadTexture, 0);
            gl.disable(gl.SCISSOR_TEST);
            gl.blitFramebuffer(0, 0, width, lastRow - firstRow + 1, 0, top, hostWidth, bottom, gl.COLOR_BUFFER_BIT, gl.NEAREST);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        }
        if (keepStencil && this.uploadTexture) {
            this.stencilTransfer ??= new WebGlStencilTransfer(gl);
            this.stencilTransfer.restore(this.uploadTexture, 0, bottom, hostWidth, top - bottom,
                PixelConverter.framebufferStencilBits(format));
        }
    }

    private stageColorReadback() {
        const target = this.activeColorTarget;
        if (!this.colorTargetDirty) return;
        this.colorTargetDirty = false;
        const gl = this.gl;
        const hostWidth = gl.drawingBufferWidth;
        const hostHeight = gl.drawingBufferHeight;
        if (!target || !hostWidth || !hostHeight) return;
        const {address, size, stride, width, rows, bytesPerPixel, format} = target;

        const buffer = this.readbackBuffers.pop() ?? this.createBuffer();
        if (!buffer) return;
        const hostPixels = hostWidth * hostHeight;
        // Stage the color copy on the GPU. Only a guest VRAM access downloads it to JavaScript.
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, hostPixels * 4, gl.STREAM_READ);
        gl.readPixels(0, 0, hostWidth, hostHeight, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const readStencil = this.activeStencil && this.stencilTransfer?.capture(hostWidth, hostHeight,
            PixelConverter.framebufferStencilBits(format));

        this.memory.deferVramWrite(address, size, stride * bytesPerPixel, destination => {
            try {
                const stencil = readStencil ? readStencil(!!destination) : undefined;
                if (!destination || gl.isContextLost()) return;
                if (this.readbackPixels.length < hostPixels) this.readbackPixels = new Uint32Array(hostPixels);
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
                gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.readbackPixels, 0, hostPixels);
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

                const pixels = bytesPerPixel === 4
                    ? new Uint32Array(destination.buffer, destination.byteOffset, destination.length / 4)
                    : new Uint16Array(destination.buffer, destination.byteOffset, destination.length / 2);
                for (let y = 0; y < rows; y++) {
                    const source = (hostHeight - 1 - Math.floor((y + 0.5) * hostHeight / 272)) * hostWidth;
                    for (let x = 0; x < width; x++) {
                        const host = source + Math.floor((x + 0.5) * hostWidth / drawWidth);
                        const index = y * stride + x;
                        pixels[index] = PixelConverter.packFramebufferColor(format, this.readbackPixels[host], pixels[index], stencil?.[host * 4]);
                    }
                }
            } finally {
                this.readbackBuffers.push(buffer);
            }
        });
    }

	private vs = new VertexInfo();	
	private drawOptimized(data: ArrayBuffer, batch: OptimizedBatchTransfer, verticesData: Uint8Array, indices: Uint32Array,
	                      syncFramebuffer: boolean): void {
		this.state.writeData(new Uint32Array(data, batch.stateOffset, 512));
		this.beforeDraw(this.state);
        const state = this.state;
        let gl = this.gl;
		
		
		this.optimizedDataBuffer ??= this.createBuffer();
		this.optimizedIndexBuffer ??= this.createBuffer();
		let databuffer = this.optimizedDataBuffer!
		let indexbuffer = this.optimizedIndexBuffer;
		let vs = this.vs.setState(state);
		const primType = batch.primType;
		const isSprite = primType === PrimitiveType.Sprites;
		const throughSprite = isSprite && vs.transform2D;
		const projectedSprite = isSprite && !vs.transform2D;
		const lighting = !vs.transform2D && state.lightning.enabled;
		const depth = state.clearing ? (this.clearingFlags & ClearBufferSet.DepthBuffer) !== 0 : state.depthTest.enabled;
		const fog = state.fog.enabled && !state.clearing && (batch.immediate || !vs.transform2D);
		const spriteSource = depth || fog;
		const textured = state.isTextured;
		const colorMask = state.data[Op.PMSKC] & 0xffffff;
		const logicOp = state.logicOp.enabled ? state.data[Op.LOP] & 15 : 3;
		const blend = state.blending;
		const framebufferStencilBits = PixelConverter.framebufferStencilBits(state.drawPixelFormat);
		const linePrimitive = primType === PrimitiveType.Lines || primType === PrimitiveType.LineStrip;
		const alphaBlend = blend.equation === GuBlendingEquation.Add && blend.functionSource === GuBlendingFactor.GU_SRC_ALPHA &&
			blend.functionDestination === GuBlendingFactor.GU_ONE_MINUS_SRC_ALPHA;
		const alphaTriangles = primType >= PrimitiveType.Triangles && primType <= PrimitiveType.TriangleFan &&
			batch.indexCount <= 48 && alphaBlend;
		const alphaLines = linePrimitive && !textured && !fog && !lighting && vs.position === NumericEnum.Float &&
			vs.color === ColorEnum.Color8888 && alphaBlend;
		const blendFramebuffer = !state.clearing && blend.enabled &&
			(isSprite || state.dithering.enabled || state.drawPixelFormat === PixelFormat.RGBA_5650 || alphaTriangles || alphaLines);
		const usesDestAlpha = (factor: GuBlendingFactor) => factor === GuBlendingFactor.GU_DST_ALPHA ||
			factor === GuBlendingFactor.GU_ONE_MINUS_DST_ALPHA || factor === GuBlendingFactor.GU_DOUBLE_DST_ALPHA ||
			factor === GuBlendingFactor.GU_ONE_MINUS_DOUBLE_DST_ALPHA;
		const blendReadsStencil = blendFramebuffer && framebufferStencilBits > 0 && blend.equation <= GuBlendingEquation.ReverseSubstract &&
			(usesDestAlpha(blend.functionSource) || usesDestAlpha(blend.functionDestination));
		const feedback = blendFramebuffer || (!state.clearing && !state.blending.enabled && (colorMask !== 0 || logicOp !== 3));
		if (syncFramebuffer) this.selectColorTarget(blendReadsStencil);
		const textureProjection = textured && !vs.transform2D && state.texture.textureMapMode === TextureMapMode.GU_TEXTURE_MATRIX;
		const morph = vs.realMorphingVertexCount > 1;
		let input = verticesData.subarray(batch.dataLow, batch.dataHigh);
		if (morph) {
			input = this.morphVertices.blend(input, vs, state);
			vs = this.morphVertices.format;
		}
		const bones = this.enableSkinning ? state.skinning.boneMatrices : undefined;
		if (!batch.immediate && (vs.hasNormal || vs.hasTexture) && input.length >= vs.size) {
			const last = isSprite ? input.length / vs.size - (projectedSprite || morph ? 1 : 3) : indices[batch.indexHigh - 1];
			if (last * vs.size < input.length && last >= 0) {
				const vertices = new DataView(input.buffer, input.byteOffset, input.byteLength);
				if (vs.hasNormal) readVertexNormal(this.carriedNormal, vertices, last * vs.size, vs, bones);
				if (vs.hasTexture) {
					const start = last * vs.size + vs.textureOffset;
					const scale = vs.texture === NumericEnum.Byte ? 128 : vs.texture === NumericEnum.Short && !vs.transform2D ? 32768 : 1;
					for (let axis = 0; axis < 2; axis++) {
						this.carriedTexcoord[axis] = readVertexComponent(vertices, start + axis * vs.textureSize, vs.texture, true) / scale;
					}
				}
			}
		}
		if (!vs.hasPosition) return;
		const drawIndices = indices.subarray(batch.indexLow, batch.indexHigh);
		const rasterizable = vs.position === NumericEnum.Float && vs.color === ColorEnum.Color8888 &&
			!batch.immediate && !vs.hasWeight && !textured && !state.clearing && !state.stencil.enabled && !lighting;
		const rasterizableFog = fog && this.enableColors && Number.isFinite(state.fog.far) && Number.isFinite(state.fog.dist);
		const rasterizableTriangles = rasterizable && (!fog || rasterizableFog) && !feedback &&
			primType >= PrimitiveType.Triangles && primType <= PrimitiveType.TriangleFan;
		const largeViewport = Math.abs(state.viewport.width) > drawWidth / 2 || Math.abs(state.viewport.height) > 272 / 2;
		const filtered = clipPrimitives(state, this.transformMatrix, vs, input, primType, drawIndices, rasterizableTriangles);
		let rasterized: RasterizedPrimitiveBatch | undefined;
		if (rasterizable && !fog && linePrimitive) {
			const visible = filtered?.indices ?? drawIndices, type = filtered?.primitive ?? primType;
			if (vs.transform2D) {
				rasterized = this.rasterizeLineBatch(input, vs, visible, type);
			} else {
				const projected = projectLines(state, this.transformMatrix, vs, input, type, visible);
				if (projected) {
					rasterized = this.rasterizeLineBatch(projected, vs, this.pointIndices(projected.length / vs.size), PrimitiveType.Lines);
				}
			}
		} else if (rasterizableTriangles && vs.transform2D && !state.culling.enabled) {
			rasterized = this.rasterizeTriangleBatch(input, vs, drawIndices, primType, depth);
		} else if (rasterizableTriangles && !vs.transform2D &&
			(filtered?.crossesNear || (drawIndices.length <= 12 && (fog || depth || largeViewport)))) {
			// Keep larger meshes on the GPU. Small batches can use the GE's fixed-point fog and depth planes.
			const projected = projectTriangles(state, this.transformMatrix, vs, input, filtered?.primitive ?? primType,
				filtered?.indices ?? drawIndices, rasterizableFog ? this.worldViewMatrix : undefined);
			if (projected) {
				const triangleFog = projected.fog ? {factors: projected.fog, color: state.data[Op.FCOL]} : undefined;
				rasterized = this.rasterizeTriangleBatch(projected.vertices, vs, this.pointIndices(projected.vertices.length / vs.size),
					PrimitiveType.Triangles, depth, filtered?.crossesNear || largeViewport, triangleFog);
			}
		}
		if (rasterized) {
			input = rasterized.pixels;
			if (!vs.transform2D) {
				vs = this.clippedVertexFormat.copyFrom(vs);
				vs.transform2D = true;
				vs.value |= 1 << 23;
			}
		}
		const clipped = rasterized ?? filtered;
		if (clipped && !clipped.indices.length) return;
		if (syncFramebuffer && depth && (state.clearing || state.depthTest.mask === 0)) this.trackDepthWrite();
		if (projectedSprite || morph || rasterized) {
			let vertices: ArrayBufferView = input;
			if (projectedSprite) {
				const viewport = state.viewport;
				const spriteViewport = {x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height,
					offsetX: state.offset.x, offsetY: state.offset.y};
				vertices = this.projectedSprites.expand(input, vs, this.transformMatrix, spriteViewport, bones,
					lighting ? this.carriedNormal : undefined, textureProjection ? {
						state: state.texture, carriedNormal: this.carriedNormal, carriedTexcoord: this.carriedTexcoord,
					} : undefined, spriteSource);
			} else if (isSprite) {
				const sprites = new Uint8Array(input.byteLength * 2);
				SpriteExpander.forVertexInfo(vs)(input, sprites, input.byteLength / (2 * vs.size));
				vertices = sprites;
			}
			this.convertedDataBuffer ??= this.createBuffer();
			databuffer = this.convertedDataBuffer!;
			gl.bindBuffer(gl.ARRAY_BUFFER, databuffer);
			this.uploadBuffer(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
		}
		const baseOffset = projectedSprite || morph || rasterized ? 0 : batch.dataLow;
		const stride = batch.immediate ? immediateVertexStride : !projectedSprite ? vs.size : lighting ? ProjectedSpriteBuffer.litStride :
			spriteSource ? ProjectedSpriteBuffer.withSourceStride : ProjectedSpriteBuffer.stride;
		const positionOffset = projectedSprite ? ProjectedSpriteBuffer.positionOffset : vs.positionOffset;
		const textureOffset = projectedSprite ? ProjectedSpriteBuffer.textureOffset : vs.textureOffset;
		const colorOffset = projectedSprite ? ProjectedSpriteBuffer.colorOffset : vs.colorOffset;
		const firstIndex = clipped ? 0 : batch.indexLow;
		const endIndex = clipped ? clipped.indices.length : batch.indexHigh;
		const drawPrimitive = clipped?.primitive ?? primType;
		const indexStart = firstIndex * Uint32Array.BYTES_PER_ELEMENT;
		
		let effects = textured ? VertexEffects.Texturing : VertexEffects.None;
		if (batch.immediate) effects |= VertexEffects.Immediate;
		if (fog && !rasterized?.includesFog) effects |= VertexEffects.Fog;
		if (state.dithering.enabled) effects |= VertexEffects.Dithering;
		if (feedback) effects |= VertexEffects.FramebufferFeedback;
        if (textured && state.texture.mipmapMaxLevel) effects |= VertexEffects.Mipmaps;
        if (depth) effects |= VertexEffects.Depth;
        if (textureProjection) effects |= VertexEffects.TextureProjection;
        if (throughSprite) effects |= VertexEffects.ThroughSprite;
        if (drawPrimitive === PrimitiveType.Points) effects |= VertexEffects.Points;
        if (drawPrimitive === PrimitiveType.Lines || drawPrimitive === PrimitiveType.LineStrip) effects |= VertexEffects.Lines;
        if (drawPrimitive >= PrimitiveType.Triangles && drawPrimitive <= PrimitiveType.TriangleFan) effects |= VertexEffects.Triangles;
        if ((effects & (VertexEffects.Lines | VertexEffects.Triangles)) && state.shadeModel === ShadingModelEnum.Flat) {
            effects |= VertexEffects.FlatShading;
        }
		const plane = batch.immediate ? batch.immediateColorPlane :
			batch.indexCount === 3 && (effects & VertexEffects.Triangles) && !(effects & VertexEffects.FlatShading) &&
			vs.hasColor && !vs.hasWeight && !lighting && !(vs.transform2D && vs.position === NumericEnum.Byte)
				? this.triangleColorPlane(input, vs, drawIndices) : undefined;
		if (plane) effects |= VertexEffects.ColorPlane;
		const normalProjection = textureProjection && vs.hasNormal &&
			state.texture.textureProjectionMapMode === TextureProjectionMapMode.GU_NORMALIZED_NORMAL;
		const directTexture = textured && (vs.transform2D || state.texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS) && vs.hasTexture &&
			(!(effects & VertexEffects.Mipmaps) || state.texture.levelMode === TextureLevelMode.Auto);
		const texturePlanes = !vs.hasWeight && !batch.immediate && !(vs.transform2D && vs.position === NumericEnum.Byte) &&
			(effects & VertexEffects.Triangles) && (normalProjection || directTexture)
			? this.triangleTexturePlanes(input, vs, clipped?.indices ?? drawIndices, drawPrimitive, normalProjection) : undefined;
		const spriteMip = state.texture.mipmap;
		const spriteTexturePlane = throughSprite && textured && vs.hasTexture && !morph && !batch.immediate &&
			vs.position !== NumericEnum.Byte && spriteMip.bufferWidth > 0;
		if (texturePlanes || spriteTexturePlane) effects |= VertexEffects.TexturePlane;
        if (lighting) effects |= VertexEffects.Lighting;
		if (!projectedSprite && !vs.transform2D && !state.clearing) {
			if (textured && state.texture.textureMapMode === TextureMapMode.GU_ENVIRONMENT_MAP) {
				effects |= VertexEffects.EnvironmentMap;
			}
		}
        const program = this.cache.getProgram(vs, state, true, projectedSprite, effects);
        program.use();
		program.getUniform('u_framebufferFormat').set1i(state.clearing || !state.blending.enabled || blendFramebuffer
			? state.drawPixelFormat : PixelFormat.RGBA_8888);
		if (feedback) {
			const rgb = (name: string, value: number) => program.getUniform(name).set3i(value & 255, (value >>> 8) & 255, (value >>> 16) & 255);
			program.getUniform('u_framebufferColor').set1i(3);
			program.getUniform('u_framebufferStencil').set1i(blendReadsStencil ? 2 : 3);
			program.getUniform('u_blendReadsStencil').set1i(Number(blendReadsStencil));
			program.getUniform('u_blendMode').set3i(blend.functionSource, blend.functionDestination, blendFramebuffer ? blend.equation : -1);
			program.getUniform('u_logicOp').set1i(logicOp);
			rgb('u_blendFixSource', state.data[Op.SFIX]);
			rgb('u_blendFixDestination', state.data[Op.DFIX]);
			rgb('u_colorWriteMask', colorMask);
		}
		if (effects & (VertexEffects.ColorPlane | VertexEffects.TexturePlane | VertexEffects.Dithering)) {
			program.getUniform('u_gePixelCoordinates').set2f(this.getScaleRatio(), this.canvas.height);
		}
		if (effects & VertexEffects.Dithering) {
			const data = state.data;
			program.getUniform('u_geDitherMatrix').set4i(data[Op.DTH0], data[Op.DTH1], data[Op.DTH2], data[Op.DTH3]);
		}
		if (plane) {
			program.getUniform('u_geColorBase').set4i(...plane.base);
			program.getUniform('u_geColorDx').set4i(...plane.dx);
			program.getUniform('u_geColorDy').set4i(...plane.dy);
		}
		program.getUniform('time').set1f(performance.now() / 1000.0);
		program.getUniform('u_modelViewProjMatrix').setMat4(vs.transform2D ? this.transformMatrix2d : this.transformMatrix);
		if (depth) {
			program.getUniform('u_geDepthViewport').set2f(state.viewport.depth, state.viewport.z);
			program.getUniform('u_geDepthLimit').set2f(state.clearing ? 0 : state.depthTest.minZ,
				state.clearing ? 65535 : state.depthTest.maxZ);
		}
        if (effects & (VertexEffects.Lighting | VertexEffects.Fog | VertexEffects.EnvironmentMap | VertexEffects.TextureProjection)) {
            this.updateVertexEffects(program, vs, effects);
			if (!projectedSprite && !vs.hasNormal) {
				const normal = this.carriedNormal;
				program.getUniform('u_carriedNormal').set3f(normal[0], normal[1], normal[2]);
			}
        }
        if (effects & VertexEffects.Points) {
            const width = vs.transform2D ? drawWidth : Math.abs(state.viewport.width * 2);
            const height = vs.transform2D ? 272 : Math.abs(state.viewport.height * 2);
            program.getUniform('u_pointViewport').set3f(width, height, this.getScaleRatio());
        }
        if (effects & (VertexEffects.Lines | VertexEffects.Triangles | VertexEffects.ThroughSprite)) {
            const ratio = this.getScaleRatio();
            const viewportWidth = vs.transform2D ? this.canvas.width : Math.abs(state.viewport.width * 2) * ratio;
            const viewportHeight = vs.transform2D ? this.canvas.height : Math.abs(state.viewport.height * 2) * ratio;
            const line = (effects & VertexEffects.Lines) !== 0;
            const exactEdges = texturePlanes && !textureProjection;
            const step = exactEdges || (!vs.transform2D && !line && vs.position === NumericEnum.Float) ? 0 : 1 / 16;
            const x = throughSprite ? 0 : line ? step : -step;
            const y = line ? 0 : step * (throughSprite ? ratio : 1);
            program.getUniform('u_rasterEdgeBias').set4f(viewportWidth > 0 ? 2 * x / viewportWidth : 0,
                viewportHeight > 0 ? 2 * y / viewportHeight : 0, x, y);
        }
        if (!vs.transform2D && (effects & (VertexEffects.Triangles | VertexEffects.Points))) {
            const viewport = state.viewport;
            program.getUniform('u_geVertexViewport').set4f(viewport.width, viewport.height, viewport.x, viewport.y);
        }
		if (vs.hasPosition) {
			const type = projectedSprite ? GL.FLOAT : convertVertexNumericEnum[vs.position];
			this.setAttribute(databuffer, program.vPosition, vs.positionComponents, type, stride, positionOffset + baseOffset);
		}
		if (batch.immediate) {
			this.setAttribute(databuffer, program.getAttrib('vImmediateColorFog'), 4, GL.UNSIGNED_BYTE, stride,
				immediateColorFogOffset + baseOffset);
		}
		const hasTextureAttribute = textured && (vs.hasTexture || (projectedSprite && textureProjection));
		if (hasTextureAttribute) {
			const type = projectedSprite ? GL.FLOAT : convertVertexNumericUnsignedEnum[vs.texture];
			const components = projectedSprite && textureProjection ? 3 : vs.textureComponents;
			this.setAttribute(databuffer, program.vTexcoord, components, type, stride, textureOffset + baseOffset);
		} else if (textured && program.vTexcoord.location >= 0) {
			gl.vertexAttrib4f(program.vTexcoord.location, this.carriedTexcoord[0], this.carriedTexcoord[1], 0, 1);
		}
		if (spriteTexturePlane) {
			const planes = this.spriteTexturePlanes.build(input, vs, Math.min(spriteMip.textureWidth, spriteMip.bufferWidth), spriteMip.textureHeight);
			this.spriteTexturePlaneBuffer ??= this.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteTexturePlaneBuffer);
			this.uploadBuffer(gl.ARRAY_BUFFER, planes, gl.STREAM_DRAW);
			const coefficients = program.getAttrib('vSpriteTexturePlane');
			coefficients.enable();
			gl.vertexAttribIPointer(coefficients.location, 4, gl.INT, spriteTexturePlaneStride, 0);
			this.setAttribute(this.spriteTexturePlaneBuffer, program.getAttrib('vSpriteTextureScale'), 3, gl.FLOAT, spriteTexturePlaneStride, 16);
		}

		if (vs.hasColor) {
			if (vs.color == ColorEnum.Color8888) {
				this.setAttribute(databuffer, program.vColor, 4, GL.UNSIGNED_BYTE, stride, colorOffset + baseOffset);
			} else {
				this.setAttribute(databuffer, program.vColor, 1, GL.UNSIGNED_SHORT, stride, colorOffset + baseOffset);
			}
		}

		if (projectedSprite && (lighting || spriteSource)) {
			this.setAttribute(databuffer, program.getAttrib('vSpriteSourcePosition'), 3, GL.FLOAT, stride, ProjectedSpriteBuffer.sourcePositionOffset);
		}
		if (projectedSprite && lighting) {
			this.setAttribute(databuffer, program.vNormal, 3, GL.FLOAT, stride, ProjectedSpriteBuffer.lightNormalOffset);
		} else if (!projectedSprite && vs.hasNormal) {
			this.setAttribute(databuffer, program.vNormal, vs.normalComponents, convertVertexNumericEnum[vs.normal], stride, vs.normalOffset + baseOffset);
		}
		
		if (!projectedSprite && vs.realWeightCount > 0) {
			this.setAttribute(databuffer, program.vertexWeight1, Math.min(4, vs.realWeightCount), convertVertexNumericEnum[vs.weight], vs.size, vs.oneWeightOffset(0) + baseOffset);
			if (vs.realWeightCount > 4) {
				this.setAttribute(databuffer, program.vertexWeight2, Math.min(4, vs.realWeightCount - 4), convertVertexNumericEnum[vs.weight], vs.size, vs.oneWeightOffset(4) + baseOffset);
			}
			for (let n = 0; n < vs.realWeightCount; n++) {
				program.getUniform("matrixBone" + n).setMat4x3(this.state.skinning.boneMatrices[n]);
			}
		}

		if (!vs.hasColor) {
            const ac = this.state.ambientModelColor;
            //console.log(ac.r, ac.g, ac.b, ac.a);
			program.getUniform('uniformColor').set4f(ac.r, ac.g, ac.b, ac.a);
		}
		//console.log(vs.hasPosition, vs.hasColor, vs.hasTexture, vs.hasNormal, vs.hasWeight, vs.position, vs.color, vs.texture);
		
		this.updateState(program, vs, batch.primType, feedback);
		//this.setProgramParameters(gl, program, vs);

		// vertex: VertexState({"address":5833460,"texture":2,"color":7,"normal":0,"position":3,"weight":0,"index":0,"realWeightCount":0,"morphingVertexCount":0,"transform2D":true})
		// jspspemu.js:14054 [0, 1, 2, 3, 4, 5, 6, 7, 6, 7]
		this.prepareTexture(program, textured, data, batch);
		
		if (textureProjection && !projectedSprite) {
			program.getUniform('u_textureProjectionMode').set1i(state.texture.textureProjectionMapMode);
			program.getUniform('u_texMatrix').setMat4x3(state.texture.matrix);
		} else if (textured && !textureProjection) {
			this.calcTexMatrix(vs);
			program.getUniform('u_texMatrix').setMat4(this.texMat);
		}

		if (clipped) {
			this.feedbackIndexBuffer ??= this.createBuffer();
			indexbuffer = this.feedbackIndexBuffer!;
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexbuffer);
			this.uploadBuffer(gl.ELEMENT_ARRAY_BUFFER, clipped.indices, gl.STREAM_DRAW);
		} else {
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexbuffer);
		}
		const stencilStep = framebufferStencilBits < 8 && framebufferStencilBits > 0 ? this.unconditionalStencilStep() : 0;
		if (stencilStep && framebufferStencilBits === 1) {
			// Adding or subtracting one saturates a one-bit stencil to a constant.
			gl.stencilFunc(gl.ALWAYS, stencilStep > 0 ? 255 : 0, 255);
			gl.stencilOp(gl.KEEP, gl.REPLACE, gl.REPLACE);
		}
		const stencilNibbleStep = framebufferStencilBits === 4 ? stencilStep : 0;
		const colorTarget = syncFramebuffer && throughSprite && !depth && !state.clearing ? this.activeColorTarget : undefined;
		const wrappedRows = colorTarget && colorTarget.stride < drawWidth &&
			(!gl.isEnabled(gl.SCISSOR_TEST) || state.clipPlane.scissor.right >= colorTarget.stride);
		if (feedback || stencilNibbleStep || texturePlanes || wrappedRows) {
			if (feedback) this.bindFramebufferColor();
			const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
			const [left, bottom, scissorWidth, scissorHeight] = feedback && gl.isEnabled(gl.SCISSOR_TEST)
				? gl.getParameter(gl.SCISSOR_BOX) as Int32Array : [0, 0, width, height];
			const x = Math.max(0, left), y = Math.max(0, bottom);
			const copyWidth = Math.max(0, Math.min(width, left + scissorWidth) - x);
			const copyHeight = Math.max(0, Math.min(height, bottom + scissorHeight) - y);
			let stencilTextureReady = false;
			let primitiveIndex = 0;
			const draw = (mode: number, count: number, offset: number, x: number, y: number, copyWidth: number, copyHeight: number) => {
				if (blendReadsStencil && (!stencilTextureReady || state.stencil.enabled)) {
					this.stencilTransfer ??= new WebGlStencilTransfer(gl);
					const stencilTexture = this.stencilTransfer.copyToTexture(width, height, framebufferStencilBits);
					gl.activeTexture(gl.TEXTURE2);
					gl.bindTexture(gl.TEXTURE_2D, stencilTexture);
					gl.activeTexture(gl.TEXTURE3);
					stencilTextureReady = true;
				}
				// A primitive reads the colors written by the previous primitive in the same GE draw.
				if (feedback && copyWidth && copyHeight) gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, x, y, copyWidth, copyHeight);
				if (stencilNibbleStep) this.drawStencilNibbleStep(stencilNibbleStep, () => gl.drawElements(mode, count, gl.UNSIGNED_INT, offset));
				else gl.drawElements(mode, count, gl.UNSIGNED_INT, offset);
			};
			const drawPart = (mode: number, count: number, offset: number) => {
				if (texturePlanes) {
					const texturePlane = texturePlanes[primitiveIndex++];
					const [s, t, q] = texturePlane.components;
					program.getUniform('u_geTextureBase').set3i(s.base | 0, t.base | 0, q.base | 0);
					program.getUniform('u_geTextureDx').set3i(s.dx | 0, t.dx | 0, q.dx | 0);
					program.getUniform('u_geTextureDy').set3i(s.dy | 0, t.dy | 0, q.dy | 0);
					program.getUniform('u_geTextureScale').set3f(s.scale, t.scale, q.scale);
					if (texturePlane.raster) {
						const {coverage: [a, b, c], ids, x, y, centerX, centerY, expansion, rightEdge} = texturePlane.raster;
						program.getUniform('u_geTextureVertexIds').set3i(ids[0], ids[1], ids[2]);
						program.getUniform('u_geTextureVertexX').set3f(x[0], x[1], x[2]);
						program.getUniform('u_geTextureVertexY').set3f(y[0], y[1], y[2]);
						program.getUniform('u_geRasterExpansion').set3f(centerX, centerY, expansion);
						program.getUniform('u_geTextureEdgeBase').set3i(a.base, b.base, c.base);
						program.getUniform('u_geTextureEdgeX').set3i(a.x, b.x, c.x);
						program.getUniform('u_geTextureEdgeY').set3i(a.y, b.y, c.y);
						program.getUniform('u_geTextureSpanDirection').set1i(rightEdge ? -1 : 1);
					}
				}
				if (wrappedRows) this.drawWrappedColorRows(program, colorTarget,
					(left, bottom, width, height) => draw(mode, count, offset, left, bottom, width, height));
				else draw(mode, count, offset, x, y, copyWidth, copyHeight);
			};
			if (rasterized?.lineEnds) {
				let start = 0;
				for (const end of rasterized.lineEnds) {
					drawPart(gl.POINTS, end - start, start * Uint32Array.BYTES_PER_ELEMENT);
					start = end;
				}
			} else {
				this.drawIndexedPrimitives(drawPrimitive, clipped?.indices ?? indices, firstIndex, endIndex, drawPart);
			}
			if (feedback) gl.activeTexture(gl.TEXTURE0);
		} else {
			const mode = convertPrimitiveType[drawPrimitive];
			const stencilBits = state.clearing && (this.clearingFlags & ClearBufferSet.StencilBuffer)
				? framebufferStencilBits : 0;
			const clearAlpha = stencilBits ? this.clearStencilAlpha(input, vs, batch.immediate ? immediateVertexStride : vs.size, stencilBits) : 0;
			if (stencilBits && clearAlpha !== undefined) gl.stencilFunc(gl.ALWAYS, clearAlpha, 255);
			gl.drawElements(mode, endIndex - firstIndex, gl.UNSIGNED_INT, indexStart);
			if (clearAlpha === undefined) {
				const bitUniform = program.getUniform('u_clearStencilBit');
				gl.colorMask(false, false, false, false);
				gl.depthMask(false);
				for (let bit = 1 << (8 - stencilBits); bit < 256; bit <<= 1) {
					if (state.data[Op.PMSKA] & bit) continue;
					const expanded = expandStencilBits(bit, stencilBits);
					gl.stencilMask(expanded);
					gl.stencilFunc(gl.ALWAYS, expanded, 255);
					bitUniform.set1i(bit);
					gl.drawElements(mode, endIndex - firstIndex, gl.UNSIGNED_INT, indexStart);
				}
				bitUniform.set1i(0);
			}
		}
		
		if (vs.hasPosition) program.vPosition.disable();
		if (vs.hasColor) program.vColor.disable();
		if (batch.immediate) program.getAttrib('vImmediateColorFog').disable();
		if (hasTextureAttribute) program.vTexcoord.disable();
		if (spriteTexturePlane) {
			program.getAttrib('vSpriteTexturePlane').disable();
			program.getAttrib('vSpriteTextureScale').disable();
		}
		if (projectedSprite && (lighting || depth)) program.getAttrib('vSpriteSourcePosition').disable();
		if (projectedSprite ? lighting : vs.hasNormal) program.vNormal.disable();
		
		if (!projectedSprite && vs.realWeightCount > 0) {
			program.vertexWeight1.disable();
			if (vs.realWeightCount > 4) {
				program.vertexWeight2.disable();
			}
		}
	}

	private testCount = 20;
	private positionData = new FastFloat32Buffer();
	private colorData = new FastFloat32Buffer();
	private textureData = new FastFloat32Buffer();
	private normalData = new FastFloat32Buffer();
	private vertexWeightData1 = new FastFloat32Buffer();
	private vertexWeightData2 = new FastFloat32Buffer();

	private lastBaseAddress = 0;

	tempVec = new Float32Array([0, 0, 0])
	texMat = mat4.create();

	private updateVertexEffects(program: WrappedWebGLProgram, vertex: VertexInfo, effects: VertexEffects) {
		const state = this.state;
		const color = (name: string, value: Color, alpha = value.a) =>
			program.getUniform(name).set4f(value.r, value.g, value.b, alpha);
		program.getUniform('u_worldMatrix').setMat4(this.worldMatrix);
		program.getUniform('u_viewMatrix').setMat4(this.viewMatrix);
		if (effects & VertexEffects.Fog) {
			color('u_fogColor', state.fog.color);
			program.getUniform('u_fog').set2f(state.fog.far, state.fog.dist);
		}
		if (effects & VertexEffects.Lighting) {
			color('u_globalAmbient', state.lightning.ambientLightColor);
			color('u_materialAmbient', state.ambientModelColor);
			color('u_materialDiffuse', state.diffuseModelColor);
			color('u_materialSpecular', state.specularModelColor);
			color('u_materialEmissive', state.emissiveModelColor);
			program.getUniform('u_specularPower').set1f(state.lightning.specularPower);
			program.getUniform('u_materialUpdate').set1i(vertex.hasColor ? state.materialUpdate : 0);
			program.getUniform('u_separateSpecular').set1i(state.lightning.lightModel);
		}
		if (effects & VertexEffects.EnvironmentMap) {
			program.getUniform('u_shadeU').set1i(state.texture.shadeU);
			program.getUniform('u_shadeV').set1i(state.texture.shadeV);
		}
		if (effects & (VertexEffects.Lighting | VertexEffects.EnvironmentMap | VertexEffects.TextureProjection)) {
			program.getUniform('u_reverseNormal').set1i(vertex.reversedNormal ? 1 : 0);
		}
		if (effects & (VertexEffects.Lighting | VertexEffects.EnvironmentMap)) {
			for (const light of state.lightning.lights) {
				const name = `u_lights[${light.index}]`;
				program.getUniform(name + '.position').set4f(light.px, light.py, light.pz, light.type);
				program.getUniform(name + '.spotDirection').set4f(light.dx, light.dy, light.dz, light.spotCutoff);
				program.getUniform(name + '.attenuation').set4f(light.constantAttenuation, light.linearAttenuation, light.quadraticAttenuation, light.spotExponent);
				color(name + '.ambient', light.ambientColor, light.enabled ? 1 : 0);
				color(name + '.diffuse', light.diffuseColor, light.kind);
				color(name + '.specular', light.specularColor);
			}
		}
	}

	private prepareTexture(program: WrappedWebGLProgram, textured: boolean, buffer:ArrayBuffer, batch: OptimizedBatchTransfer) {
		if (textured && this.enableTextures) {
			this.textureHandler.bindTexture(program, this.state, this.enableBilinear, buffer, batch);
		} else {
			this.textureHandler.unbindTexture(program, this.state);
		}
	}

	private calcTexMatrix(vertexInfo: VertexInfo) {
        const texture = this.state.texture;
        const mipmap = texture.mipmaps[0];
        mat4.identity(this.texMat);
        const t = this.tempVec;
        if (vertexInfo.transform2D) {
			t[0] = 1.0 / Math.min(mipmap.textureWidth, mipmap.bufferWidth);
			t[1] = 1.0 / mipmap.textureHeight;
			t[2] = 1.0;
			mat4.scale(this.texMat, this.texMat, t);
		} else {
			switch (texture.textureMapMode) {
				case TextureMapMode.GU_TEXTURE_COORDS: {
					// GE normalized U uses the declared width. WebGL only receives the columns in the row buffer.
					const uRatio = mipmap.textureWidth / Math.min(mipmap.textureWidth, mipmap.bufferWidth);
					t[0] = texture.offsetU * uRatio; t[1] = texture.offsetV; t[2] = 0.0; mat4.translate(this.texMat, this.texMat, t);
					t[0] = texture.scaleU * uRatio; t[1] = texture.scaleV; t[2] = 1.0; mat4.scale(this.texMat, this.texMat, t);

					//switch (vertexState.textureSize) {
					//	case 1: t[0] = 0x80; t[1] = 0x80; t[2] = 1.0; mat4.scale(this.texMat, this.texMat, t); break;
					//	case 2: t[0] = 0x8000; t[1] = 0x8000; t[2] = 1.0; mat4.scale(this.texMat, this.texMat, t); break;
					//}
					break;
				}
				default:
					break;
			}
		}
	}

	private setProgramParameters(gl: WebGL2RenderingContext, program: WrappedWebGLProgram, vertexInfo: VertexInfo) {
		program.getUniform('u_modelViewProjMatrix').setMat4(vertexInfo.transform2D ? this.transformMatrix2d : this.transformMatrix);

		program.getAttrib("vPosition").setFloats(3, this.positionData.slice());
		if (vertexInfo.hasTexture) {
			program.getAttrib("vTexcoord").setFloats(3, this.textureData.slice());
		}

		if (vertexInfo.hasNormal) {
			program.getAttrib("vNormal").setFloats(3, this.normalData.slice());
		}

		if (vertexInfo.realWeightCount > 0) {
			//debugger;
			program.getAttrib('vertexWeight1').setFloats(4, this.vertexWeightData1.slice());
			if (vertexInfo.realWeightCount > 4) {
				program.getAttrib('vertexWeight2').setFloats(4, this.vertexWeightData2.slice());
			}
			for (let n = 0; n < vertexInfo.realWeightCount; n++) {
				program.getUniform("matrixBone" + n).setMat4x3(this.state.skinning.boneMatrices[n]);
				//program.getUniform("matrixBone" + n).setMat4x3(this.state.skinning.linear, 12 * n);
			}
		}

		if (vertexInfo.hasColor) {
			program.getAttrib("vColor").setFloats(4, this.colorData.slice());
		} else {
            const ac = this.state.ambientModelColor;
            //console.log(ac.r, ac.g, ac.b, ac.a);
			program.getUniform('uniformColor').set4f(ac.r, ac.g, ac.b, ac.a);
		}

		if (vertexInfo.hasTexture) {
			this.calcTexMatrix(vertexInfo);
			program.getUniform('u_texMatrix').setMat4(this.texMat);
		}
	}

	private unsetProgramParameters(gl: WebGL2RenderingContext, program: WrappedWebGLProgram, vertexInfo: VertexInfo) {
		program.getAttrib("vPosition").disable();
		if (vertexInfo.hasTexture) program.getAttrib("vTexcoord").disable();
		if (vertexInfo.hasNormal) program.getAttrib("vNormal").disable();
		if (vertexInfo.hasColor) program.getAttrib("vColor").disable();
		if (vertexInfo.realWeightCount >= 1) program.getAttrib('vertexWeight1').disable();
		if (vertexInfo.realWeightCount >= 4) program.getAttrib('vertexWeight2').disable();
	}
}

const convertPrimitiveType = new Int32Array([GL.POINTS, GL.LINES, GL.LINE_STRIP, GL.TRIANGLES, GL.TRIANGLE_STRIP, GL.TRIANGLE_FAN, GL.TRIANGLES /*sprites*/]);
const convertVertexNumericEnum = new Int32Array([0, GL.BYTE, GL.SHORT, GL.FLOAT]);
const convertVertexNumericUnsignedEnum = new Int32Array([0, GL.UNSIGNED_BYTE, GL.UNSIGNED_SHORT, GL.FLOAT]);
