import {ShaderCache} from "./webgl_shader";
import {WrappedWebGLProgram} from "./webgl_utils";

interface StencilSnapshot {
    stencil: WebGLRenderbuffer;
    width: number;
    height: number;
}

export function expandStencilBits(value: number, bits: number) {
    if (bits === 1) return value & 0x80 ? 255 : 0;
    if (bits === 4) return (value & 0xf0) | (value >>> 4);
    return value;
}

export class WebGlStencilTransfer {
    private readonly snapshots: StencilSnapshot[] = [];
    private readonly framebuffer = this.gl.createFramebuffer()!;
    private readonly color = this.gl.createTexture()!;
    private colorWidth = 0;
    private colorHeight = 0;
    private packProgram?: WrappedWebGLProgram;
    private unpackProgram?: WrappedWebGLProgram;
    private pixels = new Uint8Array(0);

    constructor(private readonly gl: WebGL2RenderingContext) {}

    capture(width: number, height: number, bits: number) {
        const snapshot = this.copyStencil(width, height);
        return (download: boolean) => {
            try {
                if (download && !this.gl.isContextLost()) {
                    this.packStencil(snapshot, bits, true);
                    return this.pixels;
                }
            } finally {
                this.snapshots.push(snapshot);
            }
            return undefined;
        };
    }

    copyToTexture(width: number, height: number, bits: number) {
        const snapshot = this.copyStencil(width, height);
        try {
            this.packStencil(snapshot, bits, false);
            return this.color;
        } finally {
            this.snapshots.push(snapshot);
        }
    }

    private copyStencil(width: number, height: number) {
        const gl = this.gl;
        const snapshot = this.snapshots.pop() ?? {stencil: gl.createRenderbuffer()!, width: 0, height: 0};
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
        if (snapshot.width !== width || snapshot.height !== height) {
            gl.bindRenderbuffer(gl.RENDERBUFFER, snapshot.stencil);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, width, height);
            gl.bindRenderbuffer(gl.RENDERBUFFER, null);
            snapshot.width = width;
            snapshot.height = height;
        }
        gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, snapshot.stencil);
        const scissor = gl.isEnabled(gl.SCISSOR_TEST);
        gl.disable(gl.SCISSOR_TEST);
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.STENCIL_BUFFER_BIT, gl.NEAREST);
        if (scissor) gl.enable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        return snapshot;
    }

    private packStencil(snapshot: StencilSnapshot, bits: number, download: boolean) {
        const gl = this.gl;
        const {width, height} = snapshot;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, snapshot.stencil);
        if (width !== this.colorWidth || height !== this.colorHeight) {
            const boundTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
            gl.bindTexture(gl.TEXTURE_2D, this.color);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.bindTexture(gl.TEXTURE_2D, boundTexture);
            this.colorWidth = width;
            this.colorHeight = height;
        }
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.color, 0);
        const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const clearColor = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
        const colorMask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
        const blendRgb = gl.getParameter(gl.BLEND_EQUATION_RGB), blendAlpha = gl.getParameter(gl.BLEND_EQUATION_ALPHA);
        const srcRgb = gl.getParameter(gl.BLEND_SRC_RGB), dstRgb = gl.getParameter(gl.BLEND_DST_RGB);
        const srcAlpha = gl.getParameter(gl.BLEND_SRC_ALPHA), dstAlpha = gl.getParameter(gl.BLEND_DST_ALPHA);
        const stencilFunc = gl.getParameter(gl.STENCIL_FUNC), stencilRef = gl.getParameter(gl.STENCIL_REF);
        const stencilValueMask = gl.getParameter(gl.STENCIL_VALUE_MASK);
        const stencilFail = gl.getParameter(gl.STENCIL_FAIL), stencilDepthFail = gl.getParameter(gl.STENCIL_PASS_DEPTH_FAIL);
        const stencilPass = gl.getParameter(gl.STENCIL_PASS_DEPTH_PASS);
        const enabled = [gl.SCISSOR_TEST, gl.CULL_FACE, gl.DEPTH_TEST, gl.DITHER, gl.BLEND, gl.STENCIL_TEST].filter(cap => gl.isEnabled(cap));
        for (const cap of enabled) gl.disable(cap);
        gl.colorMask(true, false, false, false);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.viewport(0, 0, width, height);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.enable(gl.STENCIL_TEST);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.packProgram ??= ShaderCache.shaderProgram(gl, fullscreenVertex, packStencilFragment);
        this.packProgram.use();
        for (let bit = 1 << (8 - bits); bit < 256; bit <<= 1) {
            gl.stencilFunc(gl.EQUAL, bit, bit);
            this.packProgram.getUniform('u_bit').set1f(bit / 255);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        if (download) {
            if (this.pixels.length < width * height * 4) this.pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
        }
        gl.disable(gl.BLEND);
        gl.disable(gl.STENCIL_TEST);
        for (const cap of enabled) gl.enable(cap);
        gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
        gl.clearColor(clearColor[0], clearColor[1], clearColor[2], clearColor[3]);
        gl.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
        gl.blendEquationSeparate(blendRgb, blendAlpha);
        gl.blendFuncSeparate(srcRgb, dstRgb, srcAlpha, dstAlpha);
        gl.stencilFunc(stencilFunc, stencilRef, stencilValueMask);
        gl.stencilOp(stencilFail, stencilDepthFail, stencilPass);
        gl.useProgram(program);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    restore(source: WebGLTexture, x: number, y: number, width: number, height: number, bits: number) {
        const gl = this.gl;
        const stencilMask = gl.getParameter(gl.STENCIL_WRITEMASK);
        const clearStencil = gl.getParameter(gl.STENCIL_CLEAR_VALUE);
        this.unpackProgram ??= ShaderCache.shaderProgram(gl, fullscreenVertex, unpackStencilFragment);
        this.unpackProgram.use();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, width, height);
        gl.viewport(x, y, width, height);
        gl.stencilMask(255);
        gl.clearStencil(0);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
        gl.enable(gl.STENCIL_TEST);
        gl.colorMask(false, false, false, false);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        for (let bit = 1 << (8 - bits); bit < 256; bit <<= 1) {
            const expanded = expandStencilBits(bit, bits);
            gl.stencilMask(expanded);
            gl.stencilFunc(gl.ALWAYS, expanded, 255);
            this.unpackProgram.getUniform('u_bit').set1i(bit);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        gl.stencilMask(stencilMask);
        gl.clearStencil(clearStencil);
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.STENCIL_TEST);
        gl.colorMask(true, true, true, true);
        gl.bindTexture(gl.TEXTURE_2D, null);
    }
}

const fullscreenVertex = `#version 300 es
out vec2 v_uv;
void main() {
    v_uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0);
}
`;

const packStencilFragment = `#version 300 es
precision mediump float;
uniform float u_bit;
out vec4 color;
void main() {
    color = vec4(u_bit, 0.0, 0.0, 0.0);
}
`;

const unpackStencilFragment = `#version 300 es
precision mediump float;
uniform sampler2D u_pixels;
uniform int u_bit;
in vec2 v_uv;
out vec4 color;
void main() {
    int stencil = int(round(texture(u_pixels, vec2(v_uv.x, 1.0 - v_uv.y)).a * 255.0));
    if ((stencil & u_bit) == 0) discard;
    color = vec4(0.0);
}
`;
