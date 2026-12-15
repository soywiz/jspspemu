import {Memory} from "../../memory";
import {ShaderCache} from "./webgl_shader";
import {WrappedWebGLProgram} from "./webgl_utils";

interface DepthSnapshot {
    texture: WebGLTexture;
    width: number;
    height: number;
}

export class WebGlDepthReadback {
    private readonly snapshots: DepthSnapshot[] = [];
    private readonly depthFramebuffer: WebGLFramebuffer;
    private readonly depthAttachment: number;
    private readonly depthFormat: number;
    private readonly depthType: number;
    private packProgram?: WrappedWebGLProgram;
    private packFramebuffer?: WebGLFramebuffer;
    private packPixels = new Uint8Array(0);

    constructor(private readonly gl: WebGL2RenderingContext, private readonly guestWidth: number) {
        this.depthFramebuffer = gl.createFramebuffer()!;
        const depthBits = gl.getParameter(gl.DEPTH_BITS);
        const stencil = gl.getParameter(gl.STENCIL_BITS) > 0;
        this.depthAttachment = stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
        this.depthFormat = stencil ? gl.DEPTH24_STENCIL8 : depthBits === 16 ? gl.DEPTH_COMPONENT16 : gl.DEPTH_COMPONENT24;
        this.depthType = stencil ? gl.UNSIGNED_INT_24_8 : depthBits === 16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    }

    stage(memory: Memory, offset: number, stride: number) {
        const gl = this.gl;
        const width = Math.min(this.guestWidth, stride);
        const rows = Math.min(272, Math.floor((Memory.EDRAM_SIZE - offset) / (stride * 2)));
        const hostWidth = gl.drawingBufferWidth, hostHeight = gl.drawingBufferHeight;
        if (!width || !rows || !hostWidth || !hostHeight) return;

        const snapshot = this.snapshots.pop() ?? {texture: gl.createTexture()!, width: 0, height: 0};
        const scissor = gl.isEnabled(gl.SCISSOR_TEST);
        if (snapshot.width !== hostWidth || snapshot.height !== hostHeight) {
            const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
            gl.bindTexture(gl.TEXTURE_2D, snapshot.texture);
            const format = this.depthAttachment === gl.DEPTH_STENCIL_ATTACHMENT ? gl.DEPTH_STENCIL : gl.DEPTH_COMPONENT;
            gl.texImage2D(gl.TEXTURE_2D, 0, this.depthFormat, hostWidth, hostHeight, 0, format, this.depthType, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.bindTexture(gl.TEXTURE_2D, previous);
            snapshot.width = hostWidth;
            snapshot.height = hostHeight;
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.depthFramebuffer);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, this.depthAttachment, gl.TEXTURE_2D, snapshot.texture, 0);
        gl.disable(gl.SCISSOR_TEST);
        gl.blitFramebuffer(0, 0, hostWidth, hostHeight, 0, 0, hostWidth, hostHeight, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        if (scissor) gl.enable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);

        // The GE stores depth as 16-bit words through the deswizzled eDRAM mirror.
        const address = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + offset;
        const rowBytes = stride * 2;
        const range = memory.vramMappedRange(address, (rows - 1) * rowBytes + width * 2);
        memory.deferVramWrite(range.start, range.size, rowBytes, destination => {
            try {
                if (!destination || gl.isContextLost()) return;
                const pixels = this.download(snapshot.texture, width, rows);
                for (let y = 0; y < rows; y++) {
                    for (let x = 0; x < width;) {
                        const virtualAddress = address + y * rowBytes + x * 2;
                        const run = memory.vramContiguousBytes(virtualAddress, (width - x) * 2) / 2;
                        let physical = memory.mapVramAddress(virtualAddress) - range.start;
                        let pixel = (y * width + x) * 4;
                        for (let n = 0; n < run; n++, physical += 2, pixel += 4) {
                            destination[physical] = pixels[pixel];
                            destination[physical + 1] = pixels[pixel + 1];
                        }
                        x += run;
                    }
                }
            } finally {
                this.snapshots.push(snapshot);
            }
        }, address);
    }

    private download(texture: WebGLTexture, width: number, rows: number) {
        const gl = this.gl;
        const drawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
        const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const mask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
        const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
        const disable = [gl.SCISSOR_TEST, gl.CULL_FACE, gl.BLEND, gl.DITHER].filter(cap => gl.isEnabled(cap));
        gl.activeTexture(gl.TEXTURE0);
        const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
        if (!this.packFramebuffer) {
            this.packFramebuffer = gl.createFramebuffer()!;
            const packTexture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, packTexture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.guestWidth, 272);
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.packFramebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, packTexture, 0);
        } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.packFramebuffer);
        }
        this.packProgram ??= ShaderCache.shaderProgram(gl, packDepthVertex, packDepthFragment);
        this.packProgram.use();
        this.packProgram.getUniform('u_guestWidth').set1f(this.guestWidth);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        for (const cap of disable) gl.disable(cap);
        gl.colorMask(true, true, true, true);
        gl.viewport(0, 0, width, rows);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        if (this.packPixels.length < width * rows * 4) this.packPixels = new Uint8Array(width * rows * 4);
        gl.readPixels(0, 0, width, rows, gl.RGBA, gl.UNSIGNED_BYTE, this.packPixels);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFramebuffer);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
        gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
        gl.colorMask(mask[0], mask[1], mask[2], mask[3]);
        for (const cap of disable) gl.enable(cap);
        gl.useProgram(program);
        gl.bindTexture(gl.TEXTURE_2D, previousTexture);
        gl.activeTexture(activeTexture);
        return this.packPixels;
    }
}

const packDepthVertex = `#version 300 es
void main() {
    vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

const packDepthFragment = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_depth;
uniform highp float u_guestWidth;
out vec4 color;
void main() {
    vec2 guest = vec2(gl_FragCoord.x, 272.0 - gl_FragCoord.y);
    ivec2 pixel = ivec2(guest * vec2(textureSize(u_depth, 0)) / vec2(u_guestWidth, 272.0));
    uint depth = uint(round(texelFetch(u_depth, pixel, 0).r * 65535.0));
    color = vec4(float(depth & 255u), float(depth >> 8u), 0.0, 255.0) / 255.0;
}
`;
