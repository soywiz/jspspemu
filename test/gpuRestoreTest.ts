import {assert, describe, it} from './@microtest';
import {Memory, TestMemory} from '../src/core/memory';
import {PixelFormat} from '../src/core/pixelformat';
import {GpuOpCodes} from '../src/core/gpu/gpu_opcodes';
import {GpuState} from '../src/core/gpu/gpu_state';
import {GpuStats} from '../src/core/gpu/gpu_stats';
import {GPUBufferUsage, GPUMapMode} from '../src/core/gpu/webgpu/flags';
import {Framebuffer} from '../src/core/gpu/webgpu/framebuffer';
import {FramebufferSnapshot, LazyFramebufferReadback} from '../src/core/gpu/webgpu/readback';

describe('WebGPU framebuffer restore', () => {
    it('rebinds a translated depth bank as narrow RGBA rows without a download at 1x and 2x', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            for (const scale of [1, 2]) {
                const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
                const lazy = {capture(size: number) {
                    const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
                    const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                        () => buffer.destroy(), buffer);
                    return {buffer, snapshot};
                }};
                const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), scale, false,
                    lazy as unknown as LazyFramebufferReadback);
                const state = new GpuState();
                const offset = 0x110000;
                state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
                const depth = () => {
                    state.data[GpuOpCodes.FRAMEBUFPTR] = 0;
                    state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
                    state.data[GpuOpCodes.ZBUFPTR] = offset;
                    state.data[GpuOpCodes.ZBUFWIDTH] = 512;
                    state.data[GpuOpCodes.SCISSOR2] = 511 | (15 << 10);
                    const encoder = device.createCommandEncoder();
                    frame.select(state, true, encoder);
                    encoder.beginRenderPass({...frame.pass, depthStencilAttachment: {...frame.pass.depthStencilAttachment!,
                        depthLoadOp: 'clear', depthClearValue: 0x7531 / 65535}}).end();
                    frame.stage(encoder);
                    device.queue.submit([encoder.finish()]);
                    assert.equal(frame.readback(), true);
                };
                depth();
                const width = 256 * scale, height = 16 * scale;
                const bytesPerRow = width * 4;
                const read = device.createBuffer({size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
                for (const row of [0, 1]) {
                    state.data[GpuOpCodes.FRAMEBUFPTR] = offset + row * 1024;
                    state.data[GpuOpCodes.FRAMEBUFWIDTH] = 256;
                    const encoder = device.createCommandEncoder();
                    frame.select(state, false, encoder);
                    encoder.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow}, [width, height]);
                    if (!row) {
                        frame.markColorRows(0, height);
                        frame.stage(encoder);
                    }
                    device.queue.submit([encoder.finish()]);
                    if (!row) assert.equal(frame.readback(), true);
                    await read.mapAsync(GPUMapMode.READ);
                    const pixels = new Uint32Array(read.getMappedRange());
                    const end = (16 - row) * scale * width;
                    assert.equal(pixels.findIndex((value, i) => value !== (i < end ? 0x75317531 : 0)), -1);
                    read.unmap();
                }
                // Replacing the complete bank with depth also needs no CPU copy.
                depth();
                read.destroy();
                frame.dispose();
            }
        } finally {
            device.destroy();
        }
    });

    it('combines CPU words and narrow RGB565 rows at 2x without downloading the old surface', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
            const lazy = {capture(size: number) {
                const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
                const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); }, undefined, buffer);
                return {buffer, snapshot};
            }};
            const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false,
                lazy as unknown as LazyFramebufferReadback);
            const state = new GpuState();
            state.data[GpuOpCodes.FRAMEBUFWIDTH] = 64;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
            const width = 128, height = 16, bytesPerRow = width * 4;
            const pixels = new Uint32Array(width * height);
            for (let i = 0; i < pixels.length; i++) {
                pixels[i] = ((i >> 1) ^ (i >> 8)) & 1 ? 0xff0000ff : 0xff00ff00;
            }
            const draw = device.createCommandEncoder();
            frame.select(state, false, draw);
            device.queue.writeTexture({texture: frame.color}, pixels, {bytesPerRow}, [width, height]);
            frame.markColorRows(0, height);
            frame.stage(draw);
            device.queue.submit([draw.finish()]);
            assert.equal(frame.readback(), true);

            const base = Memory.DEFAULT_FRAME_ADDRESS;
            // The CPU replaced two full rows, the first six pixels of the
            // next row and one word inside a later row with zeroes.
            memory.invalidateVramRanges([{start: base, end: base + 268}, {start: base + 520, end: base + 524}]);
            const restore = device.createCommandEncoder();
            frame.select(state, false, restore);
            frame.ensureColorRows(0, height, restore);
            const read = device.createBuffer({size: pixels.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            restore.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow}, [width, height]);
            device.queue.submit([restore.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange());
            assert.equal(actual.findIndex((value, i) => {
                const address = (Math.floor(i / width / 2) * 64 + Math.floor(i % width / 2)) * 2;
                return value !== (address < 268 || (address >= 520 && address < 524) ? 0xff000000 : pixels[i]);
            }), -1);
            read.unmap();
            frame.dispose();
        } finally {
            device.destroy();
        }
    });
});
