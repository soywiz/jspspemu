import "../../../emu/global"
import "./webgl_enums"
import {NumberDictionary} from "../../../global/utils";
import {WrappedWebGLProgram} from "./webgl_utils";
import {GpuState, VertexInfo} from "../gpu_state";
import {PixelFormatUtils} from "../../pixelformat";

export const enum VertexEffects {
	None = 0,
	Lighting = 1,
	Fog = 2,
	EnvironmentMap = 4,
	Texturing = 8,
    Points = 16,
    Triangles = 32,
    Lines = 64,
	TextureProjection = 128,
	ThroughSprite = 256,
	Mipmaps = 512,
	Depth = 1024,
	FlatShading = 2048,
	Immediate = 4096,
	Dithering = 8192,
	FramebufferFeedback = 16384,
	ColorPlane = 32768,
	TexturePlane = 65536,
}

export class ShaderCache {
	private programs: NumberDictionary<WrappedWebGLProgram> = {};

	constructor(private gl: WebGL2RenderingContext, private shaderVertString: string, private shaderFragString: string) {
	}
	
	invalidateWithGl(gl: WebGL2RenderingContext) {
		this.programs = {};
		this.gl = gl;
	}

	getProgram(vertex: VertexInfo, state: GpuState, optimized:boolean, projectedSprite = false, effects = VertexEffects.None) {
        let hash = vertex.hash;
        hash += Math.pow(2, 32) * (state.alphaTest.enabled ? 1 : 0);
		hash += Math.pow(2, 33) * (state.clearing ? 1 : 0);
		hash += Math.pow(2, 34) * (optimized ? 1 : 0);
		hash += Math.pow(2, 35) * (projectedSprite ? 1 : 0);
		hash += Math.pow(2, 36) * effects;
		if (this.programs[hash]) return this.programs[hash];
		return this.programs[hash] = this.createProgram(vertex, state, optimized, projectedSprite, effects);
	}

	createProgram(vertex: VertexInfo, state: GpuState, optimized:boolean, projectedSprite: boolean, effects: VertexEffects) {
        const defines: string[] = [];
        if (optimized) defines.push('OPTIMIZED 1');
		if (projectedSprite) defines.push('PROJECTED_SPRITE 1');
		if (effects & VertexEffects.Lighting) defines.push('LIGHTING 1');
		if (effects & VertexEffects.Fog) defines.push('FOG 1');
		if (effects & VertexEffects.EnvironmentMap) defines.push('ENVIRONMENT_MAP 1');
		if (effects & VertexEffects.TextureProjection) defines.push('TEXTURE_PROJECTION 1');
        if (effects & VertexEffects.Points) defines.push('POINT_PRIMITIVE 1');
        if (effects & VertexEffects.Triangles) defines.push('TRIANGLE_PRIMITIVE 1');
        if (effects & VertexEffects.Lines) defines.push('LINE_PRIMITIVE 1');
		if (effects & VertexEffects.ThroughSprite) defines.push('THROUGH_SPRITE 1');
		if (effects & VertexEffects.Mipmaps) defines.push('MIPMAPS 1');
		if (effects & VertexEffects.Depth) defines.push('GE_DEPTH 1');
		if (effects & VertexEffects.FlatShading) defines.push('FLAT_SHADING 1');
		if (effects & VertexEffects.Immediate) defines.push('IMMEDIATE 1');
		if (effects & VertexEffects.Dithering) defines.push('DITHERING 1');
		if (effects & VertexEffects.FramebufferFeedback) defines.push('FRAMEBUFFER_FEEDBACK 1');
		if (effects & VertexEffects.ColorPlane) defines.push('COLOR_PLANE 1');
		if (effects & VertexEffects.TexturePlane) defines.push((effects & VertexEffects.ThroughSprite) ? 'SPRITE_TEXTURE_PLANE 1' : 'TEXTURE_PLANE 1');
		if (vertex.transform2D) defines.push('TRANSFORM_2D 1');
        defines.push(`VERTEX_POSITION ${vertex.position}`);
		if (vertex.hasColor) defines.push(`VERTEX_COLOR ${vertex.color}`);
		if (effects & VertexEffects.Texturing) {
			defines.push(`VERTEX_TEXTURE ${vertex.texture}`);
			if (PixelFormatUtils.hasClut(state.texture.pixelFormat)) {
				defines.push('TEXTURE_CLUT 1');
			}
		}
		if (vertex.hasNormal) defines.push(`VERTEX_NORMAL ${vertex.normal}`);
		if (vertex.hasWeight) defines.push(`VERTEX_WEIGHT ${vertex.weight}`);

		if (!state.clearing) {
			if (state.alphaTest.enabled) defines.push('ALPHATEST 1');
		}

		defines.push(`VERTEX_SKINNING ${projectedSprite ? 0 : vertex.realWeightCount}`);

        const prefix = '#version 300 es\n' + defines.map(item => `#define ${item}\n`).join('');

        return ShaderCache.shaderProgram(
			this.gl,
			prefix + this.shaderVertString,
			prefix + this.shaderFragString
			);
	}

	static shaderProgram(gl: WebGL2RenderingContext, vs: string, fs: string) {
		const prog = gl.createProgram()!
        const addshader = (type:string, source:string) => {
            const s = gl.createShader((type == 'vertex') ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)!;
			gl.shaderSource(s, source);
			gl.compileShader(s);
			if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw (new Error("Could not compile " + type + " shader:\n\n" + gl.getShaderInfoLog(s) + "\n\n" + source));
			gl.attachShader(prog, s);
		};
		addshader('vertex', vs);
		addshader('fragment', fs);
		gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw (new Error("Could not link the shader program!"));
		return new WrappedWebGLProgram(gl, prog, vs, fs);
	}
}
