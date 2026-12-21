import {assert, describe, it} from './@microtest';
import {GPUBufferUsage, GPUMapMode, GPUTextureUsage} from '../src/core/gpu/webgpu/flags';
import {PresentationFilter} from '../src/core/gpu/webgpu/presentation';

describe('WebGPU presentation', () => {
    it('smooths diagonal edges and keeps stride padding and extra rows out of FXAA and FSR', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        device.pushErrorScope('validation');
        const filter = new PresentationFilter(device);
        const source = device.createTexture({size: [40, 24], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
        const data = new Uint32Array(40 * 24).fill(0xff0000ff);
        for (let y = 0; y < 16; y++) {
            for (let x = 0; x < 32; x++) data[y * 40 + x] = x < y * 1.5 + 4 ? 0xff000000 : 0xffffffff;
        }
        device.queue.writeTexture({texture: source}, data, {bytesPerRow: 160}, [40, 24]);
        const read = device.createBuffer({size: 256 * 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            for (const [fsr, fxaa] of [[false, true], [true, false], [true, true]]) {
                const width = fsr ? 64 : 32, height = fsr ? 32 : 16;
                const target = device.createTexture({size: [width, height], format: 'rgba8unorm',
                    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
                filter.configure(32, 16, {width, height, fsr, fxaa});
                const encoder = device.createCommandEncoder();
                filter.draw(encoder, source, target);
                encoder.copyTextureToBuffer({texture: target}, {buffer: read, bytesPerRow: 256}, [width, height]);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const pixels = new Uint32Array(read.getMappedRange()).slice();
                read.unmap();
                target.destroy();
                assert.equal(pixels[0], 0xff000000);
                assert.equal(pixels[64 * (height - 1) + width - 1], 0xffffffff);
                let smooth = 0;
                for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                    const pixel = pixels[y * 64 + x];
                    assert.equal(pixel & 255, (pixel >> 8) & 255);
                    if ((pixel & 255) > 0 && (pixel & 255) < 255) smooth++;
                }
                assert.ok(smooth > 0);
            }
            const error = await device.popErrorScope();
            if (error) throw new Error(error.message);
        } finally {
            read.destroy();
            source.destroy();
            filter.dispose();
            device.destroy();
        }
    });
});
