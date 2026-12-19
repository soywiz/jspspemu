import {assert, describe, it} from './@microtest';
import {Memory, TestMemory} from '../src/core/memory';
import {GPUBufferUsage, GPUMapMode} from '../src/core/gpu/webgpu/flags';
import {drawWidth, transferShader} from '../src/core/gpu/webgpu/framebuffer';
import {snapshotBytesPerPixel} from '../src/core/gpu/webgpu/readback';

describe('WebGPU depth textures', () => {
    for (const stride of [512, 128]) it(`matches mirror 3 when sampling ${stride}-wide depth as physical RGBA bytes`, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            const module = device.createShaderModule({code: transferShader});
            const pipeline = device.createComputePipeline({layout: 'auto', compute: {module, entryPoint: 'decodeDepth'}});
            const rows = 320, count = drawWidth * rows;
            const size = stride * rows * 2;
            const input = device.createBuffer({size: count * snapshotBytesPerPixel, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const words = new Uint32Array(input.getMappedRange(), count * 4, count);
            const memory = new TestMemory(0x10000);
            const expected = new Uint16Array(stride * rows);
            const base = Memory.DEFAULT_FRAME_ADDRESS + 0x128000;
            for (let i = 0; i < expected.length; i++) {
                const physical = memory.mapVramAddress(base + Memory.EDRAM_SIZE * 3 + i * 2);
                const index = Math.floor(i / stride) * drawWidth + i % stride;
                expected[(physical - base) / 2] = words[index] = (i * 13 + 19) & 0xffff;
            }
            input.unmap();
            const output = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const read = device.createBuffer({size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                {binding: 3, resource: {buffer: output}}, {binding: 5, resource: {buffer: input}},
            ]}));
            pass.dispatchWorkgroups(stride / 16, rows / 8);
            pass.end();
            encoder.copyBufferToBuffer(output, 0, read, 0, size);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint16Array(read.getMappedRange());
            assert.equal(actual.findIndex((value, i) => value !== expected[i]), -1);
            read.unmap();
        } finally {
            device.destroy();
        }
    });
});
