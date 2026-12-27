import {assert, describe, it} from './@microtest';
import {GPUBufferUsage, GPUMapMode, GPUTextureUsage} from '../src/core/gpu/webgpu/flags';
import {PresentationFilter, presentationSize} from '../src/core/gpu/webgpu/presentation';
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
                filter.configure(32, 16, {width, height, fsr, fxaa, interpolation: false, anime4k: false, xbrz: false});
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

    it('runs distinct Anime4K and xBRZ filters on the opaque LCD image without reading padding', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        device.pushErrorScope('validation');
        const filter = new PresentationFilter(device);
        const source = device.createTexture({size: [40, 24], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
        const size = presentationSize(32, 16, {height: 2160, fsr: true, fxaa: false, interpolation: false, anime4k: true});
        assert.equal(size.width, 64);
        assert.equal(size.height, 32);
        assert.equal(size.fsr, false);
        const target = device.createTexture({size: [size.width, size.height], format: 'rgba8unorm',
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST});
        const read = device.createBuffer({size: 256 * size.height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            async function draw(padding: number) {
                const pixels = new Uint32Array(40 * 24).fill(padding);
                for (let y = 0; y < 16; y++) {
                    for (let x = 0; x < 32; x++) pixels[y * 40 + x] = x < y + 8 ? 0x00101010 : 0x00b0b0b0;
                }
                device.queue.writeTexture({texture: source}, pixels, {bytesPerRow: 160}, [40, 24]);
                const encoder = device.createCommandEncoder();
                filter.draw(encoder, source, target);
                encoder.copyTextureToBuffer({texture: target}, {buffer: read, bytesPerRow: 256}, [64, 32]);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const frame = new Uint32Array(read.getMappedRange()).slice();
                read.unmap();
                return frame;
            }
            const results: Uint32Array[] = [];
            for (const xbrz of [false, true]) {
                const output = presentationSize(32, 16, {height: 2160, fsr: true, fxaa: false, interpolation: false,
                    anime4k: !xbrz, xbrz});
                assert.equal(output.width, 64);
                assert.equal(output.height, 32);
                assert.equal(output.fsr, false);
                filter.configure(32, 16, output);
                const red = await draw(0xff0000ff), blue = await draw(0xffff0000);
                assert.ok(red.every((pixel, i) => pixel === blue[i] && (pixel >>> 24) === 255));
                const luma = (pixel: number) => pixel & 255;
                assert.ok(luma(red[0]) < 40 && luma(red[63]) > 120);
                assert.ok(red.some(pixel => luma(pixel) > 40 && luma(pixel) < 120));
                results.push(red);
            }
            const error = await device.popErrorScope();
            if (error) throw new Error(error.message);
            assert.ok(results[0].some((pixel, i) => pixel !== results[1][i]));
        } finally {
            read.destroy();
            target.destroy();
            source.destroy();
            filter.dispose();
            device.destroy();
        }
    });

    it('preserves red and blue when presenting RGBA frames on a BGRA canvas', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const filter = new PresentationFilter(device);
        const source = device.createTexture({size: [32, 16], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
        const read = device.createBuffer({size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        device.pushErrorScope('validation');
        try {
            const pixels = Uint32Array.from({length: 32 * 16}, (_, i) => i % 32 < 16 ? 0xff0000ff : 0xffff0000);
            device.queue.writeTexture({texture: source}, pixels, {bytesPerRow: 128}, [32, 16]);
            for (const [fsr, fxaa, anime4k, xbrz] of [
                [false, false, false, false], [false, true, false, false], [true, true, false, false],
                [false, false, true, false], [false, false, false, true],
            ]) {
                const scale = fsr || anime4k || xbrz ? 2 : 1;
                const width = 32 * scale, height = 16 * scale;
                const canvas = device.createTexture({size: [width, height], format: 'bgra8unorm',
                    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST});
                filter.configure(32, 16, {width, height, fsr, fxaa, anime4k, xbrz, interpolation: false});
                const encoder = device.createCommandEncoder();
                filter.draw(encoder, source, canvas);
                for (const [x, offset] of [[4, 0], [24, 4]]) {
                    encoder.copyTextureToBuffer({texture: canvas, origin: [x * scale, 8 * scale]}, {buffer: read, offset}, [1, 1]);
                }
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const [red, blue] = new Uint32Array(read.getMappedRange());
                read.unmap();
                canvas.destroy();
                // Raw BGRA keeps red in byte 2 and blue in byte 0.
                assert.ok(((red >>> 16) & 255) - (red & 255) > 200);
                assert.ok((blue & 255) - ((blue >>> 16) & 255) > 200);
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
