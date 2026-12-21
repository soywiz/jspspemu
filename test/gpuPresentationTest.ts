import {assert, describe, it} from './@microtest';
import {GPUBufferUsage, GPUMapMode, GPUTextureUsage} from '../src/core/gpu/webgpu/flags';
import {PresentationFilter} from '../src/core/gpu/webgpu/presentation';
import {FrameInterpolator} from '../src/core/gpu/webgpu/interpolation';

describe('WebGPU presentation', () => {
    it('places a moving ramp halfway between real frames and rejects cuts and stale timers', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        device.pushErrorScope('validation');
        const flow = new FrameInterpolator(device, 480, 272);
        const source = device.createTexture({size: [512, 272], format: 'rgba8unorm',
            usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST});
        const data = new Uint32Array(512 * 272);
        const read = device.createBuffer({size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        let late = 0;
        const push = (n: number) => {
            for (let x = 0; x < 512; x++) {
                const value = Math.max(0, Math.min(255, (x - 96 - 4 * n) * 5));
                data[x] = 0xff000000 | value * 0x010101;
            }
            for (let y = 1; y < 272; y++) data.copyWithin(y * 512, 0, 512);
            data.fill(n === 2 ? 0xffffffff : 0xff000000, 0, 32 * 512);
            device.queue.writeTexture({texture: source}, data, {bytesPerRow: 2048}, [480, 272]);
            const encoder = device.createCommandEncoder();
            const shown = flow.push(encoder, source, n * 33, () => { late++; });
            if (n === 2) {
                encoder.copyTextureToBuffer({texture: shown, origin: [120, 100]}, {buffer: read}, [1, 1]);
                encoder.copyTextureToBuffer({texture: shown, origin: [120, 10]}, {buffer: read, offset: 4}, [1, 1]);
            }
            device.queue.submit([encoder.finish()]);
        };
        try {
            push(0);
            push(1);
            push(2);
            flow.reset();
            const error = await device.popErrorScope();
            if (error) throw new Error(error.message);
            await read.mapAsync(GPUMapMode.READ);
            const pixels = new Uint32Array(read.getMappedRange());
            assert.ok(Math.abs((pixels[0] & 255) - 90) <= 1, 'Expected midpoint between 100 and 80');
            assert.equal(pixels[1], 0xffffffff);
            read.unmap();
            await new Promise(resolve => setTimeout(resolve, 30));
            assert.equal(late, 0);
        } finally {
            flow.dispose();
            read.destroy();
            source.destroy();
            device.destroy();
        }
    });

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
                filter.configure(32, 16, {width, height, fsr, fxaa, interpolation: false});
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
