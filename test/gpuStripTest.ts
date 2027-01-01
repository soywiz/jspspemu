import {assert, describe, it} from './@microtest';
import {geReciprocalTable} from '../src/core/gpu/gpu_math';
import {GPUBufferUsage, GPUMapMode} from '../src/core/gpu/webgpu/flags';
import {DrawParameters} from '../src/core/gpu/webgpu/parameters';
import {Effect, geShader} from '../src/core/gpu/webgpu/shaders';
import {packTriangleList} from '../src/core/gpu/webgpu/strips';

describe('WebGPU triangle strips', () => {
    it('preserves winding, provoking vertices and GE visibility while pulling strip indices', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            // Call the vertex shader's index function directly, including rejected triangles.
            const module = device.createShaderModule({code: geShader(false) + `
                @group(0) @binding(3) var<storage, read_write> ids: array<u32>;
                @compute @workgroup_size(1) fn check(@builtin(global_invocation_id) id: vec3u) {
                    ids[id.x] = stripVertex(id.x);
                }`});
            const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
            if (errors.length) throw new Error(errors.map(e => e.message).join('\n'));
            const pipeline = device.createComputePipeline({layout: 'auto', compute: {module, entryPoint: 'check'}});
            const params = new DrawParameters();
            params.int('formats', 3);
            params.matrix('mvp', Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1));
            params.float('viewport', 240, -136, 2048, 2048);
            const positions = Float32Array.of(
                0,0,0, 0,1,0, 1,0,0, 1,1,0, 0,0,-2, 100,0,0, 0,0,2, 0,1,2, 1,0,2, 0,0,-1);
            // An odd triangle, two connectors, a near crossing, a guard band failure,
            // three far vertices and an endpoint exactly on the near plane.
            const indices = [0,1,2,3,3,0,4,5,6,7,8,9];
            const list = Uint32Array.of(0,1,2, 2,1,3, 3,0,4, 4,0,5, 4,5,6, 6,5,7, 6,7,8, 8,7,9);
            const packed = packTriangleList(list, new Uint32Array(list.length), positions.length / 3)!;
            const source = (data: Uint32Array | Int32Array, usage: number) => {
                const buffer = device.createBuffer({size: data.byteLength, usage, mappedAtCreation: true});
                new Uint32Array(buffer.getMappedRange()).set(data);
                buffer.unmap();
                return buffer;
            };
            const segments = source(new Int32Array(geReciprocalTable.flat()), GPUBufferUsage.STORAGE);
            for (const strip of [indices, packed]) {
                const words = new Uint32Array(positions.length + strip.length);
                words.set(new Uint32Array(positions.buffer));
                words.set(strip, positions.length);
                const input = source(words, GPUBufferUsage.STORAGE);
                const size = (strip.length - 2) * 3 * 4;
                const output = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
                const read = device.createBuffer({size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
                for (const flat of [false, true]) {
                    params.int('geometry', 0, 12, positions.length, flat ? Effect.Flat : 0);
                    const uniform = source(params.words, GPUBufferUsage.UNIFORM);
                    const entries = [uniform, input, segments, output].map((buffer, binding) => ({binding, resource: {buffer}}));
                    const encoder = device.createCommandEncoder();
                    const pass = encoder.beginComputePass();
                    pass.setPipeline(pipeline);
                    pass.setBindGroup(0, device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries}));
                    pass.dispatchWorkgroups(size / 4);
                    pass.end();
                    encoder.copyBufferToBuffer(output, 0, read, 0, size);
                    device.queue.submit([encoder.finish()]);
                    await read.mapAsync(GPUMapMode.READ);
                    const ids = new Int32Array(read.getMappedRange()).slice();
                    read.unmap();
                    const rejected = [-1,-1,-1];
                    const expected = flat ? [2,0,1, 3,2,1, ...rejected, ...rejected, 4,3,0] :
                        [0,1,2, 2,1,3, ...rejected, ...rejected, 3,0,4];
                    expected.push(...rejected, ...rejected, ...rejected, ...rejected, ...(flat ? [9,8,7] : [8,7,9]));
                    if (strip === indices) assert.equal(ids.join(), expected.join());
                    else assert.equal(ids.filter(id => id >= 0).join(), expected.filter(id => id >= 0).join());
                }
            }
        } finally {
            device.destroy();
        }
    });
});
