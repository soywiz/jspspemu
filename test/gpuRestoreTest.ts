import {assert, describe, it, Object_definePropertyTemporarilly} from './@microtest';
import {create as createMemory, Memory, TestMemory} from '../src/core/memory';
import {PixelConverter, PixelFormat} from '../src/core/pixelformat';
import {GpuOpCodes} from '../src/core/gpu/gpu_opcodes';
import {copyGeTransfer, prepareGeTransfer} from '../src/core/gpu/gpu_transfer';
import {GpuState, NumericEnum, PrimitiveType, VertexInfo} from '../src/core/gpu/gpu_state';
import {GpuStats} from '../src/core/gpu/gpu_stats';
import {getResidentTexture, OptimizedDrawBuffer, releaseResidentTexture} from '../src/core/gpu/gpu_vertex';
import {MathFloat} from '../src/global/math';
import {Commands, pipelineState} from '../src/core/gpu/webgpu/commands';
import {GPUBufferUsage, GPUMapMode, GPUTextureUsage} from '../src/core/gpu/webgpu/flags';
import {depthFormat, drawWidth, Framebuffer, transferShader} from '../src/core/gpu/webgpu/framebuffer';
import {FramebufferSnapshot, LazyFramebufferReadback, snapshotBytesPerPixel} from '../src/core/gpu/webgpu/readback';
import {TextureScaler} from '../src/core/gpu/webgpu/texture_scaler';

describe('WebGPU framebuffer restore', () => {
    it('samples RGB565 rows from overlapping RGBA8888 words and preserves CPU replacements', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(0x1000), stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0x110000;
        const width = 256, height = 32, plane = drawWidth * frame.capacity;
        const expected = Uint16Array.from({length: width * height}, (_, i) => Math.imul(i, 0x1357));
        const read = device.createBuffer({size: width * height * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        const snapshot = (format: PixelFormat, bytes: number, values: Uint32Array, first: number, end: number) => {
            const buffer = device.createBuffer({size: plane * snapshotBytesPerPixel,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const rgba = new Uint32Array(buffer.getMappedRange());
            for (let y = first; y < end; y++) rgba.set(values.subarray((y - first) * width, (y - first + 1) * width), y * drawWidth);
            buffer.unmap();
            const source = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: base, width, stride: width, rows: end, format, bytes,
                size: width * end * bytes, truncated: false}, source, first, end);
            source.release();
        };
        try {
            const format = PixelFormat.RGBA_5650;
            snapshot(format, 2, Uint32Array.from(expected, word => PixelConverter.unpackToRGBA(format, word)), 0, height);
            const overlay = Uint32Array.from({length: width * 2}, (_, i) => Math.imul(i + 1, 0xc13fa9a9));
            snapshot(PixelFormat.RGBA_8888, 4, overlay, 3, 5);
            expected.set(new Uint16Array(overlay.buffer), width * 6);

            const patches = [
                {first: width * 6 + 31, count: 2, value: 0x4137},
                {first: width * 7, count: width, value: 0x5169},
                {first: width * 9, count: 2, value: 0x6da4},
            ];
            for (const {first, count, value} of patches) {
                const start = base + first * 2, size = count * 2;
                memory.invalidateVramRanges([{start, end: start + size}]);
                const range = memory.physicalViewRange(start, size);
                new Uint16Array(range.buffer, range.start, count).fill(value);
                expected.fill(value, first, first + count);
            }

            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = base - Memory.DEFAULT_FRAME_ADDRESS;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = (5 << 8) | 8;
            state.data[GpuOpCodes.TPSM] = format;
            const texture = frame.captureTexture(state.texture)!;
            assert.ok(texture);
            try {
                const encoder = device.createCommandEncoder();
                const viewDevice = {queue: device.queue, createTexture: (desc: GPUTextureDescriptor) =>
                    device.createTexture({...desc, usage: desc.usage | GPUTextureUsage.COPY_SRC})};
                texture.upload(viewDevice as GPUDevice, encoder, stats);
                encoder.copyTextureToBuffer({texture: texture['texture']!}, {buffer: read, bytesPerRow: width * 4}, [width, height]);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const pixels = new Uint32Array(read.getMappedRange());
                assert.equal(pixels.findIndex((rgba, i) => rgba !== (PixelConverter.unpackToRGBA(format, expected[i]) >>> 0)), -1);
                read.unmap();
                const patchBytes = patches.reduce((sum, {count}) => sum + count * 4, 0);
                assert.equal(stats.webgpuUploadBytes, patchBytes, 'Only the texels supplied by the CPU should be uploaded');
            } finally {
                texture.release();
            }
        } finally {
            memory.reset();
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('only stages the color pixels needed for a narrow 4x preview upload', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 4, false, undefined, 512);
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const width = 64, stride = drawWidth, first = 2, rows = 2;
        const pitch = width * frame.ratio * 4;
        const read = device.createBuffer({size: pitch * rows * frame.ratio, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            assert.equal(frame['uploadColor'], undefined);
            assert.equal(frame['uploadStencil'], undefined);
            const colors = [0xff112233, 0xff443322];
            for (let y = 0; y < rows; y++) {
                for (let x = 0; x < width; x++) memory.sw(address + ((first + y) * stride + x) * 4, colors[y]);
            }
            frame['uploadColorRows']({address, width, stride, format: PixelFormat.RGBA_8888, bytes: 4,
                size: (first + rows) * stride * 4, rows: first + rows, truncated: false}, first, first + rows, true);
            assert.equal(frame['uploadColor']?.byteLength, read.size);
            assert.equal(frame['uploadStencil'], undefined);
            const encoder = device.createCommandEncoder();
            encoder.copyTextureToBuffer({texture: frame['scratch'].color, origin: [0, first * frame.ratio]},
                {buffer: read, bytesPerRow: pitch}, [width * frame.ratio, rows * frame.ratio]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const pixels = new Uint32Array(read.getMappedRange());
            for (let i = 0; i < pixels.length; i++) {
                assert.equal(pixels[i], colors[Math.floor(i / (width * frame.ratio ** 2))]);
            }
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('restores a pitched VRAM target with one native-size upload', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory();
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const height = 272, stride = drawWidth + 4, scale = 4;
        const pixel = (x: number, y: number) => (((x + y + 11) & 255) << 24) | ((x & 255) << 16) | ((y & 255) << 8) | 0x3c;
        const size = ((height - 1) * stride + drawWidth) * 4;
        const source = memory.readBytes(address, size);
        const ram = new Uint32Array(source.buffer, source.byteOffset, size / 4);
        ram.fill(0xfedcba98);
        for (let y = 0; y < height; y++) for (let x = 0; x < drawWidth; x++) ram[y * stride + x] = pixel(x, y);
        const state = new GpuState(), stats = new GpuStats();
        state.data[GpuOpCodes.FRAMEBUFPTR] = address - Memory.DEFAULT_FRAME_ADDRESS;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = stride;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, scale, false, {} as LazyFramebufferReadback);
        const plane = frame.width * frame.height;
        const read = device.createBuffer({size: plane * 5, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            assert.equal(stats.webgpuUploadBytes, drawWidth * height * 4);
            const {width: hostWidth, height: hostHeight} = frame;
            encoder.copyTextureToBuffer({texture: frame.color},
                {buffer: read, bytesPerRow: hostWidth * 4}, [hostWidth, hostHeight]);
            encoder.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                {buffer: read, offset: plane * 4, bytesPerRow: hostWidth}, [hostWidth, hostHeight]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const bytes = read.getMappedRange();
            const color = new Uint32Array(bytes, 0, plane), stencil = new Uint8Array(bytes, plane * 4);
            for (const y of [0, scale - 1, scale, hostHeight - 1]) {
                for (const x of [0, scale - 1, scale, hostWidth - 1]) {
                    const expected = pixel(Math.floor(x / scale), Math.floor(y / scale));
                    const index = y * hostWidth + x;
                    assert.equal(color[index], expected >>> 0);
                    assert.equal(stencil[index], expected >>> 24);
                }
            }
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('uploads native RGB565 rows for draws and the saved scanout at 4×', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(), stats = new GpuStats();
        const scale = 4, stride = drawWidth * 2, first = 8, rows = 12;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFPTR] = address - Memory.DEFAULT_FRAME_ADDRESS;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = stride;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        const scanout = device.createTexture({size: [drawWidth * scale, 272 * scale], format: 'rgba8unorm',
            usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC});
        const frame = new Framebuffer(device, {getCurrentTexture: () => scanout} as GPUCanvasContext, memory,
            stats, scale, false, {} as LazyFramebufferReadback);
        const read = device.createBuffer({size: 4 * 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const bytes = memory.readBytes(address, stride * 272 * 2);
            const ram = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
            ram.fill(0x001f);
            for (let y = first; y < first + rows; y++) {
                ram.fill(0x07e0 + y - first, y * stride, y * stride + drawWidth);
            }
            const draws = device.createCommandEncoder();
            frame.select(state, false, draws);
            frame.ensureColorRows(first * scale, rows * scale, draws);
            device.queue.submit([draws.finish()]);
            assert.equal(stats.webgpuUploadBytes, drawWidth * rows * 2);

            ram[first * stride] = 0xf800;
            assert.ok(frame.restoreDisplay({address, bufferWidth: stride, pixelFormat: PixelFormat.RGBA_5650}));
            assert.equal(stats.webgpuUploadBytes, drawWidth * rows * 2 + 480 * 272 * 2);
            const output = device.createCommandEncoder();
            const sources = [frame.color, scanout];
            for (let i = 0; i < sources.length; i++) {
                for (let row = 0; row < 2; row++) {
                    output.copyTextureToBuffer({texture: sources[i], origin: [0, (first + row) * scale]},
                        {buffer: read, offset: (i * 2 + row) * 256, bytesPerRow: 256}, [8, 1]);
                }
            }
            device.queue.submit([output.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const pixels = new Uint32Array(read.getMappedRange());
            for (let i = 0; i < sources.length; i++) for (let row = 0; row < 2; row++) {
                for (let x = 0; x < 8; x++) {
                    const expected = i === 1 && row === 0 && x < scale ? 0xf800 : 0x07e0 + row;
                    assert.equal(pixels[(i * 2 + row) * 64 + x], PixelConverter.unpackToRGBA(PixelFormat.RGBA_5650, expected) >>> 0);
                }
            }
        } finally {
            read.destroy();
            frame.dispose();
            scanout.destroy();
            device.destroy();
        }
    });

    for (const knownTransfer of [false, true]) it(`maps native RGB565 for a ${knownTransfer ? 'first' : 'predicted'} pitched GE transfer`, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory();
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const destination = Memory.MAIN_OFFSET + 0x4000;
        const pitch = drawWidth * 4;
        const first = 2, rows = 4, left = 32, width = 32, height = 3;
        let downloads = 0;
        const lazy = {capture(size: number) {
            const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return new Uint32Array(drawWidth * 272);
            }, () => buffer.destroy(), buffer);
            return {buffer, snapshot};
        }};
        const state = new GpuState(), data = state.data, scale = 2;
        data[GpuOpCodes.FRAMEBUFPTR] = address & (Memory.EDRAM_SIZE - 16);
        data[GpuOpCodes.FRAMEBUFWIDTH] = drawWidth * 2;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), scale, false,
            lazy as unknown as LazyFramebufferReadback);
        try {
            const init = device.createCommandEncoder();
            frame.select(state, false, init);
            device.queue.submit([init.finish()]);
            const colors = new Uint32Array(frame.width * rows * scale);
            for (let y = 0; y < rows * scale; y++) {
                for (let x = 0; x < frame.width; x++) {
                    colors[y * frame.width + x] = y < scale ? 0xff0000ff : (x < 100 ? 0xff00ff00 : 0xffff0000);
                }
            }
            device.queue.writeTexture({texture: frame.color, origin: [0, first * scale]}, colors,
                {bytesPerRow: frame.width * 4}, [frame.width, rows * scale]);
            const transfer = {src: address + first * pitch + left * 2, srcPitch: pitch, dst: destination,
                dstPitch: width * 2, widthBytes: width * 2, height};
            data[GpuOpCodes.TRXSBP] = address & 0x00ffffff;
            // TRXKICK can copy four bytes at a time from an RGB565 target.
            data[GpuOpCodes.TRXSBW] = 0x040000 | (pitch / 4);
            data[GpuOpCodes.TRXSPOS] = (first << 10) | (left / 2);
            data[GpuOpCodes.TRXDBP] = destination & 0x00ffffff;
            data[GpuOpCodes.TRXDBW] = 0x080000 | (width / 2);
            data[GpuOpCodes.TRXSIZE] = ((height - 1) << 10) | (width / 2 - 1);
            if (knownTransfer) {
                prepareGeTransfer(memory, data, 1, frame);
            } else {
                copyGeTransfer(memory, data, 1, frame);
                copyGeTransfer(memory, data, 1, frame);
            }
            for (let y = 0; y < rows; y++) memory.sh(address + (first + y) * pitch + drawWidth * 2, 0x6eed);
            frame.markColorRows(first * scale, rows * scale);
            const commands = device.createCommandEncoder();
            frame.stage(commands);
            device.queue.submit([commands.finish()]);
            const mapped = frame.readback();
            assert.ok(mapped instanceof Promise);
            await mapped;

            const write = frame['surface'].write!;
            assert.equal(copyGeTransfer(memory, data, 1, frame), width * height * 2);
            assert.ok(memory.hasPendingVramWrite(write.start, write.pending), 'The download should leave the source snapshot resident');
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const expected = y === 0 ? 0x001f : left + x < 50 ? 0x07e0 : 0xf800;
                    assert.equal(memory.lhu((destination + (y * width + x) * 2) | 0x40000000), expected);
                }
                assert.equal(memory.lhu(address + (first + y) * pitch + drawWidth * 2), 0x6eed);
            }
            memory.sh(destination + width * height * 2, 0xabcd);
            memory.copyToVram(destination + width * height * 2, transfer.src + 2, 2);
            assert.equal(copyGeTransfer(memory, data, 1, frame), width * height * 2);
            assert.equal(memory.lhu(destination), 0x001f);
            assert.equal(memory.lhu(destination + 2), 0xabcd);
            assert.equal(memory.lhu(destination + width * height * 2), 0xabcd);
            assert.equal(memory.lhu(address + (first + rows - 1) * pitch + (drawWidth - 1) * 2), 0xf800);
            assert.equal(downloads, 0);

            frame.markColorRows(first * scale, rows * scale);
            const outside = device.createCommandEncoder();
            const partial = {...transfer, src: address + (first + rows - 1) * pitch};
            assert.equal(frame.copyPitchedDownload(partial), false);
            assert.equal(frame.copyPitchedDownload(partial), false);
            frame.stage(outside);
            device.queue.submit([outside.finish()]);
            assert.equal(frame.readback(), true);
            memory.flushVramWrites();
            assert.equal(downloads, 1);
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('keeps four short color snapshots readable while an earlier copy is still mapping', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, createMemory(0x1000), stats, 4, false, {} as LazyFramebufferReadback);
        const width = 256, first = 2, end = 10, x = 7;
        const source = device.createBuffer({size: end * drawWidth * 4, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST});
        try {
            const probes = frame['selectColorSurface']({address: Memory.DEFAULT_FRAME_ADDRESS, width, stride: width,
                rows: end, format: PixelFormat.RGBA_8888, bytes: 4, size: width * end * 4, truncated: false}).probes!;
            const initialBufferCount = stats.webgpuBufferCount;
            const colors = [0xff112233, 0x552468ac, 0x16402010, 0xae89cdef];
            probes.remember(first);
            const copies = [...colors, 0].map(color => {
                device.queue.writeBuffer(source, (first * drawWidth + x) * 4, new Uint32Array([color]));
                const encoder = device.createCommandEncoder();
                probes.stage(encoder, source, first, end);
                device.queue.submit([encoder.finish()]);
                return probes.submitted();
            });
            await Promise.all(copies.map(copy => copy?.waitForRow(first)));
            assert.equal(stats.webgpuBufferCount - initialBufferCount, 4);
            assert.equal(copies[4], undefined);
            colors.forEach((color, index) => assert.equal(copies[index]?.read(x, first), color));
        } finally {
            source.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('maps complete color copies together without replacing concurrent reads or partial snapshots', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const size = 512 * 272 * 4;
        const read = device.createBuffer({size: size * 3, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        let downloads = 0, released = 0;
        const create = (color: number, full = true) => {
            const buffer = device.createBuffer({size: size * snapshotBytesPerPixel / 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            new Uint32Array(buffer.getMappedRange()).fill(color);
            buffer.unmap();
            return new FramebufferSnapshot(() => { downloads++; return new Uint32Array([color]); },
                () => { released++; buffer.destroy(); }, buffer, undefined, undefined, full);
        };
        const first = create(0xd4c3b2a1), second = create(0xff001122), last = create(0x00123456), partial = create(7, false);
        const group = [first, second, last, partial];
        try {
            const waiting = FramebufferSnapshot.mapColors(device, read, group, size);
            const immediate = second.readPixels();
            last.release();
            assert.equal(released, 0);
            await waiting;
            assert.equal(released, 1);
            assert.equal(first.readPixels()[size / 4 - 1], 0xd4c3b2a1);
            assert.equal(second.readPixels() === immediate, true);
            assert.equal(downloads, 1);
            assert.equal(partial.readPixels()[0], 7);
            assert.equal(downloads, 2);
            assert.equal(read.mapState, 'unmapped');
            // Closing a running player cancels its pending map. The original
            // snapshot must remain readable and release its buffer once.
            const cancelled = create(123);
            const inFlight = FramebufferSnapshot.mapColors(device, read, [cancelled], size);
            read.destroy();
            await inFlight;
            assert.equal(cancelled.readPixels()[0], 123);
            assert.equal(downloads, 3);
            cancelled.release();
            assert.equal(released, 2);
        } finally {
            first.release();
            second.release();
            partial.release();
            read.destroy();
            device.destroy();
        }
    });

    it('applies depth CLUT strips to resident stencil and preserves the final scratch copy without reading the scene', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0xcc000, scratch = base + 0x883c0;
        const plane = drawWidth * 272;
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = drawWidth;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.CMODE] = 0x105f0c;
        const clut = state.texture.clut;
        for (let i = 0; i < 512; i++) clut.snapshot[2*i+1] = i * 31 + (i >> 8);
        for (const scale of [1, 2, 3, 4]) {
            const memory = new TestMemory(base + Memory.EDRAM_SIZE);
            let downloads = 0, output: GPUBuffer | undefined;
            const packed = new Uint32Array(plane);
            const lazy = {capture(size: number) {
                const buffer = output = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
                const snapshot = new FramebufferSnapshot(() => { downloads++; return packed; }, () => buffer.destroy(), buffer);
                return {buffer, snapshot};
            }};
            const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), scale, false,
                lazy as unknown as LazyFramebufferReadback);
            const read = device.createBuffer({size: plane * 4 + frame.width * frame.height,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            try {
                const init = device.createCommandEncoder();
                frame.select(state, false, init);
                device.queue.submit([init.finish()]);
                const src = device.createBuffer({size: plane * snapshotBytesPerPixel, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
                const words = new Uint32Array(src.getMappedRange());
                for (let i = 0; i < plane; i++) {
                    words[i] = 0xef000000 | i;
                    words[plane+i] = (i * 41) & 65535;
                }
                src.unmap();
                device.queue.writeTexture({texture: frame.depth, aspect: 'stencil-only'},
                    new Uint8Array(frame.width * frame.height).fill(0xef), {bytesPerRow: frame.width}, [frame.width, frame.height]);
                frame['depthSurface'].pendingStencil = frame['surface'];
                const input = new FramebufferSnapshot(() => { throw new Error('Downloaded source'); }, () => src.destroy(), src);
                frame.markColorRows(0, frame.height);
                frame['depthStride'] = drawWidth;
                frame['depthOffset'] = offset;
                frame['endDepthRow'] = 272;
                frame['storeSnapshot'](input);
                assert.equal(frame.applyDepthMask(base, base + offset + 0x4000, scratch, clut), false);
                assert.equal(frame.applyDepthMask(base, base + offset, scratch, clut), true);
                assert.equal(downloads, 0);
                const copy = device.createCommandEncoder();
                copy.copyBufferToBuffer(output!, 0, read, 0, plane * 4);
                copy.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                    {buffer: read, offset: plane * 4, bytesPerRow: frame.width}, [frame.width,frame.height]);
                device.queue.submit([copy.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const bytes = read.getMappedRange();
                packed.set(new Uint32Array(bytes, 0, plane));
                const stencil = new Uint8Array(bytes, plane * 4);
                for (let i = 0; i < plane; i++) {
                    const x = i % drawWidth, y = Math.floor(i / drawWidth);
                    const alpha = x < 480 ? clut.snapshot[(((i * 41 >> 3) & 0x5f) | 256) * 2 + 1] : 0xef;
                    assert.equal(packed[i], ((alpha << 24) | i) >>> 0);
                    for (let v = 0; v < scale; v++) for (let u = 0; u < scale; u++) {
                        assert.equal(stencil[(y * scale + v) * frame.width + x * scale + u], alpha);
                    }
                }
                assert.equal(memory.lwu(scratch + 271 * 1024 + 60), packed[271 * drawWidth + 479]);
                assert.equal(memory.lwu(scratch), packed[464]);
                assert.equal(memory.lwu(scratch + 64), 0);
                assert.equal(memory.lwu(base + 64), packed[16]);
                assert.equal(downloads, 1);
            } finally { read.destroy(); frame.dispose(); }
        }
        device.destroy();
    });

    it('reads repeated RGBA probes from the new snapshot, including stencil and a moving second sample', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        let probes = 0, fallback = 0;
        const lazy = {capture(size: number) {
            const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const current = fallback;
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected full download'); },
                () => buffer.destroy(), buffer, undefined, () => { probes++; return current; });
            return {buffer, snapshot};
        }};
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false,
            lazy as unknown as LazyFramebufferReadback);
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = drawWidth;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        const draw = (red: number, alpha: number) => {
            fallback = ((alpha << 24) | red) >>> 0;
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            encoder.beginRenderPass({
                colorAttachments: [{view: frame.color.createView(), loadOp: 'clear', storeOp: 'store',
                    clearValue: [red / 255, 0, 0, 1]}],
                depthStencilAttachment: {...frame.pass.depthStencilAttachment!, stencilLoadOp: 'clear', stencilClearValue: alpha},
            }).end();
            frame.markColorRows(0, frame.height);
            frame.stage(encoder);
            device.queue.submit([encoder.finish()]);
            assert.equal(frame.readback(), true);
        };
        const pixel = (x: number, y: number) => Memory.DEFAULT_FRAME_ADDRESS + (y * drawWidth + x) * 4;
        try {
            const center = pixel(238, 134);
            draw(255, 0x11);
            assert.equal(memory.lwu(center), 0x110000ff);
            assert.equal(probes, 1);
            draw(42, 0xab);
            await device.queue.onSubmittedWorkDone();
            assert.equal(memory.lwu(center), 0xab00002a);
            assert.equal(probes, 1);
            assert.equal(memory.lwu(pixel(254, 168)), 0xab00002a);
            assert.equal(probes, 2);
            draw(67, 0x57);
            await device.queue.onSubmittedWorkDone();
            assert.equal(memory.lwu(pixel(255, 170)), 0x57000043);
            assert.equal(memory.lwu(center), 0x57000043);
            assert.equal(probes, 2);
            // Before the new map completes, the old bytes must never be used.
            draw(23, 0x6a);
            assert.equal(memory.lwu(center), 0x6a000017);
            assert.equal(probes, 3);
            await device.queue.onSubmittedWorkDone();
            assert.equal(memory.lwu(pixel(242, 141)), 0x6a000017);
            assert.equal(probes, 3);
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('restores complete RGBA rows up to the end of VRAM from a snapshot and a RAM tail', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false, {} as LazyFramebufferReadback);
        const pitch = drawWidth * 4, rows = 208, fromGpu = 136;
        const end = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE, start = end - rows * pitch;
        const read = device.createBuffer({size: pitch * rows * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const buffer = device.createBuffer({size: pitch * 272, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint32Array(buffer.getMappedRange());
            words[136 * drawWidth] = 0xff123456;
            words[words.length - 1] = 0xff654321;
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: start - 136 * pitch, width: drawWidth, stride: drawWidth, rows: 272,
                format: PixelFormat.RGBA_8888, bytes: 4, size: 272 * pitch, truncated: false}, snapshot, 0, 272);
            snapshot.release();
            memory.sw(start + fromGpu * pitch, 0xffabcdef);
            memory.sw(end - 4, 0xff765432);
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.FRAMEBUFPTR] = start - Memory.DEFAULT_FRAME_ADDRESS;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 0x040200;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            encoder.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow: pitch * 2}, [drawWidth * 2, rows * 2]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const pixels = new Uint32Array(read.getMappedRange());
            const split = fromGpu * drawWidth * 4;
            assert.equal(pixels[0], 0xff123456);
            assert.equal(pixels[split - 1], 0xff654321);
            assert.equal(pixels[split], 0xffabcdef);
            assert.equal(pixels[pixels.length - 1], 0xff765432);
        } finally {
            memory.reset();
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    const wideColorReads = [
        {name: 'RGB565 read in WebKit', agent: 'AppleWebKit/605.1.15', format: PixelFormat.RGBA_5650, scale: 1},
        {name: 'RGBA5551 read in Chrome', agent: 'AppleWebKit/537.36 Chrome/130.0.0.0', format: PixelFormat.RGBA_5551, scale: 4},
    ];
    for (const {name, agent, format, scale} of wideColorReads) it(`maps a wide ${name} without downloading the canvas`, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory();
        const frame = Object_definePropertyTemporarilly(navigator, 'userAgent',
            {configurable: true, value: agent},
            () => new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), scale, false));
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const first = 3, rows = 64, pitch = drawWidth * 2;
        const start = address + first * pitch, size = rows * pitch;
        const cpuWrite = start + pitch + 20;
        const pixels = Uint16Array.from({length: rows * drawWidth}, (_, i) => (i * 13 + 0x1265) & 0xffff);
        const buffer = device.createBuffer({size: frame.capacity * drawWidth * snapshotBytesPerPixel,
            usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST});
        let releases = 0;
        try {
            const nativeOffset = frame.capacity * drawWidth * 8 + first * pitch;
            device.queue.writeBuffer(buffer, nativeOffset, pixels);
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected canvas download'); },
                () => { releases++; }, buffer);
            frame['storeColor']({address, stride: drawWidth, width: drawWidth, rows: first + rows,
                format, bytes: 2}, snapshot, first, first + rows);
            snapshot.release();
            memory.invalidateVramRanges([{start: cpuWrite, end: cpuWrite + 2}]);
            memory.sh(cpuWrite, 0x1357);
            assert.equal(memory.prepareVramRead(start, 2), undefined);
            const ready = memory.prepareVramRead(start, size);
            assert.ok(ready);
            await ready;
            pixels[(cpuWrite - start) / 2] = 0x1357;
            const actual = memory.getPointerU16Array(start, size);
            assert.equal(pixels.findIndex((value, i) => value !== actual[i]), -1);
            assert.equal(releases, 1);
        } finally {
            memory.reset();
            frame.dispose();
            buffer.destroy();
            device.destroy();
        }
    });

    it('maps recurring compact RGBA transfers without downloading the source surface', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(0x1000);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 1, false, {} as LazyFramebufferReadback);
        const dst = Memory.DEFAULT_FRAME_ADDRESS + 0x80000;
        let downloads = 0, released = 0;
        const transfer = (color: number) => {
            const pixels = new Uint32Array(drawWidth * 17);
            for (let y = 0; y < 16; y++) pixels.fill(color + y, (y + 1) * drawWidth + 32, (y + 1) * drawWidth + 48);
            const buffer = device.createBuffer({size: pixels.byteLength, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            new Uint32Array(buffer.getMappedRange()).set(pixels);
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; },
                () => { released++; buffer.destroy(); }, buffer);
            frame['deferVramCopy'](snapshot, (drawWidth + 32) * 4, dst, 64, 64, 16);
            snapshot.release();
        };
        try {
            transfer(0xff001100);
            await memory.prepareVramRead(dst, 4);
            assert.equal(memory.lw(dst) >>> 0, 0xff001100);
            assert.equal(downloads, 1);
            transfer(0xdeadbe00);
            memory.invalidateVramRanges([{start: dst + 4, end: dst + 8}]);
            memory.sw(dst + 4, 0x12345678);
            assert.equal(memory.prepareVramRead(dst + 4, 4), undefined);
            const waiting = memory.prepareVramRead(dst + 1020, 4);
            assert.ok(waiting);
            await waiting;
            assert.equal(memory.lw(dst + 1020) >>> 0, 0xdeadbe0f);
            assert.equal(memory.lw(dst) >>> 0, 0xdeadbe00);
            assert.equal(memory.lw(dst + 4), 0x12345678);
            assert.equal(downloads, 1);
            transfer(0x11223000);
            // A synchronous reader can win the race with a map.
            const late = memory.prepareVramRead(dst, 4);
            assert.equal(memory.lw(dst + 64), 0x11223001);
            await late;
            assert.equal(downloads, 2);
            transfer(0x40102000);
            const cancelled = memory.prepareVramRead(dst, 4);
            frame['transferReadback']!.destroy();
            await cancelled;
            assert.equal(memory.lw(dst), 0x40102000);
            assert.equal(downloads, 3);
            assert.equal(released, 4);
        } finally {
            memory.reset();
            frame.dispose();
            device.destroy();
        }
    });

    it('rebinds a pitched TRXKICK copy with an intervening CPU upload on the GPU', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(0x1000);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 1, false, {} as LazyFramebufferReadback);
        const read = device.createBuffer({size: 512, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const buffer = device.createBuffer({size: drawWidth * 12, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const pixels = new Uint32Array(buffer.getMappedRange());
            pixels.set([0xff112233, 0xff445566], drawWidth + 3);
            pixels.set([0xff778899, 0xffaabbcc], 2 * drawWidth + 3);
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width: 64, stride: 64, rows: 3,
                format: PixelFormat.RGBA_8888, bytes: 4, size: 3 * 256, truncated: false}, snapshot, 1, 3);
            snapshot.release();
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.TRXSBW] = 0x040040;
            data[GpuOpCodes.TRXDBW] = 0x040200;
            data[GpuOpCodes.TRXSPOS] = (1 << 10) | 3;
            data[GpuOpCodes.TRXDBP] = data[GpuOpCodes.FRAMEBUFPTR] = 0x80000;
            data[GpuOpCodes.TRXSIZE] = (1 << 10) | 1;
            assert.equal(copyGeTransfer(memory, data, 1, frame), 16);
            memory.sw(Memory.MAIN_OFFSET, 0xffabcdef);
            memory.copyToVram(Memory.MAIN_OFFSET, Memory.DEFAULT_FRAME_ADDRESS + 0x80004, 4);
            data[GpuOpCodes.FRAMEBUFWIDTH] = 0x040200;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            encoder.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow: 256}, [2, 2]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const result = new Uint32Array(read.getMappedRange());
            assert.equal(result[0], 0xff112233);
            assert.equal(result[1], 0xffabcdef);
            assert.equal(result[64], 0xff778899);
            assert.equal(result[65], 0xffaabbcc);
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('retains scaled RGB on a downloaded stencil update but honors even one changed color', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const base = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false, {} as LazyFramebufferReadback);
        const plane = frame.width * frame.height;
        const read = device.createBuffer({size: plane + 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = drawWidth;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        try {
            const initial = device.createCommandEncoder();
            frame.select(state, false, initial);
            device.queue.submit([initial.finish()]);
            for (const changeRGB of [false, true]) {
                // The native snapshot contains only one of the two host samples.
                device.queue.writeTexture({texture: frame.color}, new Uint32Array([0xffff0000, 0xff00ff00]), {}, [2, 1]);
                device.queue.writeTexture({texture: frame.depth, aspect: 'stencil-only'}, new Uint8Array(plane).fill(255),
                    {bytesPerRow: frame.width}, [frame.width, frame.height]);
                const buffer = device.createBuffer({size: pitch * 272, usage: GPUBufferUsage.COPY_SRC});
                const native = new Uint32Array(drawWidth * 272).fill(0xff00ff00);
                frame.markColorRows(0, frame.height);
                frame['storeSnapshot'](new FramebufferSnapshot(() => native, () => buffer.destroy(), buffer));
                const bytes = memory.readBytes(base, pitch * 272);
                for (let y = 0; y < 272; y++) {
                    bytes[y * pitch + 3] = 0x37;
                    memory.markVramWrite(base + y * pitch, 480 * 4);
                }
                if (changeRGB) bytes[0] = 1;
                const encoder = device.createCommandEncoder();
                frame.select(state, false, encoder);
                encoder.copyTextureToBuffer({texture: frame.color}, {buffer: read}, [2, 1]);
                encoder.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                    {buffer: read, offset: 256, bytesPerRow: frame.width}, [frame.width, frame.height]);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const data = read.getMappedRange(), color = new Uint32Array(data), stencil = new Uint8Array(data, 256);
                assert.equal(stencil[0], 0x37);
                assert.equal(stencil[frame.width + 1], 0x37);
                assert.equal(stencil[960], 255);
                assert.equal(color[0] & 0xffffff, changeRGB ? 0x00ff01 : 0xff0000);
                assert.equal(color[1] & 0xffffff, changeRGB ? 0x00ff01 : 0x00ff00);
                read.unmap();
            }
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('expands native VRAM color and stencil on the GPU before applying a pitched patch', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false, {} as LazyFramebufferReadback);
        const plane = frame.width * frame.height;
        const read = device.createBuffer({size: plane * 5, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const state = new GpuState();
            state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
            memory.sw(Memory.DEFAULT_FRAME_ADDRESS + 512 * 2, 0x801f03e0);
            const initial = device.createCommandEncoder();
            frame.select(state, false, initial);
            device.queue.submit([initial.finish()]);
            assert.equal(stats.webgpuUploadBytes, 512 * 272 * 2);
            // The two host samples of one guest pixel have different colors.
            device.queue.writeTexture({texture: frame.color, origin: [6, 10]}, new Uint32Array([0xffff0000, 0xff00ff00]), {}, [2, 1]);
            device.queue.writeTexture({texture: frame.depth, aspect: 'stencil-only'}, new Uint8Array(plane).fill(255),
                {bytesPerRow: frame.width}, [frame.width, frame.height]);
            const before = stats.webgpuUploadBytes;
            for (const y of [5, 6]) memory.sw(Memory.DEFAULT_FRAME_ADDRESS + (512 * y + 4) * 2, 0x801f001f);
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            encoder.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow: frame.width * 4}, [frame.width, frame.height]);
            encoder.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                {buffer: read, offset: plane * 4, bytesPerRow: frame.width}, [frame.width, frame.height]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const data = read.getMappedRange();
            const color = new Uint32Array(data, 0, plane), stencil = new Uint8Array(data, plane * 4);
            assert.equal(color[2 * frame.width], 0x0000ff00);
            assert.equal(color[3 * frame.width + 3], 0xff0000ff);
            const start = 10 * frame.width + 8;
            assert.equal(color[start - 2], 0xffff0000);
            assert.equal(color[start - 1], 0xff00ff00);
            assert.equal(stencil[start - 1], 255);
            assert.equal(stencil[start + 4], 255);
            assert.equal(stencil[start + 4 * frame.width], 255);
            for (let row = start; row < start + 4 * frame.width; row += frame.width) {
                assert.equal(color[row], 0x000000ff);
                assert.equal(color[row + 3], 0xff0000ff);
                assert.equal(stencil[row + 1], 0);
                assert.equal(stencil[row + 2], 255);
            }
            assert.equal(stats.webgpuUploadBytes - before, 8);
            read.unmap();

            state.data[GpuOpCodes.FRAMEBUFWIDTH] = 256;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            memory.sw(Memory.DEFAULT_FRAME_ADDRESS + (256 * 271 + 255) * 4, 0x7be6d503);
            const narrow = device.createCommandEncoder();
            const previous = stats.webgpuUploadBytes;
            frame.select(state, false, narrow);
            narrow.copyTextureToBuffer({texture: frame.color}, {buffer: read, bytesPerRow: frame.width * 4}, [frame.width, frame.height]);
            narrow.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                {buffer: read, offset: plane * 4, bytesPerRow: frame.width}, [frame.width, frame.height]);
            device.queue.submit([narrow.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const restored = read.getMappedRange(), last = (frame.height - 1) * frame.width + 511;
            assert.equal(stats.webgpuUploadBytes - previous, 256 * 272 * 4);
            assert.equal(new Uint32Array(restored)[last], 0x7be6d503);
            assert.equal(new Uint8Array(restored, plane * 4)[last], 0x7b);
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('packs four colour and depth pixels per thread without changing the snapshot layout', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            const ratio = 4, rows = 8, plane = drawWidth * rows;
            const size = {width: drawWidth * ratio, height: rows * ratio};
            const inputCount = size.width * size.height;
            const source = new Uint32Array(inputCount), alpha = new Uint8Array(inputCount);
            for (let i = 0; i < inputCount; i++) {
                source[i] = Math.imul(i + 1, 0x9e3779b9);
                alpha[i] = (i * 13 + 19) & 255;
            }
            const color = device.createTexture({size, format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
            const stencil = device.createTexture({size, format: 'r8uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
            const depth = device.createTexture({size, format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT});
            device.queue.writeTexture({texture: color}, source, {bytesPerRow: size.width * 4}, size);
            device.queue.writeTexture({texture: stencil}, alpha, {bytesPerRow: size.width}, size);
            const depthView = depth.createView();
            const clear = device.createCommandEncoder();
            clear.beginRenderPass({colorAttachments: [], depthStencilAttachment: {
                view: depthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25,
            }}).end();
            device.queue.submit([clear.finish()]);

            const sizeBytes = plane * snapshotBytesPerPixel;
            const packed = device.createBuffer({size: sizeBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST});
            const read = device.createBuffer({size: sizeBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            const parameters = device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
            const module = device.createShaderModule({code: transferShader});
            const pipeline = device.createComputePipeline({layout: 'auto', compute: {module, entryPoint: 'pack'}});
            const group = device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                {binding: 0, resource: color.createView()}, {binding: 1, resource: depthView},
                {binding: 2, resource: stencil.createView()}, {binding: 3, resource: {buffer: packed}},
                {binding: 4, resource: {buffer: parameters}},
            ]});
            const sentinel = 0xbaadf00d;
            const clean = new Uint32Array(sizeBytes / 4).fill(sentinel);
            const cleanNative = new Uint16Array(clean.buffer, plane * 8);
            for (const [format, alphaFromColor] of [[PixelFormat.RGBA_8888, false], [PixelFormat.RGBA_8888, true],
                [PixelFormat.RGBA_5650, false], [PixelFormat.RGBA_5551, false], [PixelFormat.RGBA_4444, true]] as const) {
                device.queue.writeBuffer(packed, 0, clean);
                device.queue.writeBuffer(parameters, 0, Uint32Array.of(1, 3, 5, format | (alphaFromColor ? 4 : 0)));
                const encoder = device.createCommandEncoder();
                const pass = encoder.beginComputePass();
                pass.setPipeline(pipeline);
                pass.setBindGroup(0, group);
                pass.dispatchWorkgroups(2, 1);
                pass.end();
                encoder.copyBufferToBuffer(packed, 0, read, 0, sizeBytes);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const range = read.getMappedRange();
                const actual = new Uint32Array(range);
                const native = new Uint16Array(range, plane * 8);
                for (let y = 0; y < rows; y++) for (let x = 0; x < drawWidth; x++) {
                    const index = y * drawWidth + x;
                    const sample = (y * ratio + 2) * size.width + x * ratio + 2;
                    const colored = x < 64 && y >= 1 && y < 4;
                    const stencilValue = alphaFromColor ? source[sample] >>> 24 : alpha[sample];
                    const pixel = PixelConverter.packFramebufferColor(format, source[sample], 0, stencilValue);
                    const expected = colored ? PixelConverter.unpackToRGBA(format, pixel) >>> 0 : sentinel;
                    assert.equal(actual[index], expected, `colour ${format} at ${x},${y}`);
                    assert.equal(actual[plane + index], x < 64 && y < 5 ? 16384 : sentinel, `depth at ${x},${y}`);
                    const expectedNative = format !== PixelFormat.RGBA_8888 && colored ? pixel : cleanNative[index];
                    assert.equal(native[index], expectedNative, `native ${format} at ${x},${y}`);
                }
                read.unmap();
            }
        } finally {
            device.destroy();
        }
    });

    it('matches the CPU decoder for every 16-bit pixel and RGBA aliases', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        try {
            const module = device.createShaderModule({code: transferShader});
            const count = 65536, size = count * 4;
            const input = device.createBuffer({size: count * snapshotBytesPerPixel, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const mapped = input.getMappedRange();
            const words = new Uint16Array(mapped, count * 8, count);
            for (let i = 0; i < count; i++) words[i] = i;
            new Uint16Array(mapped, 0, count).set(words);
            input.unmap();
            const output = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const read = device.createBuffer({size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            for (const [decodeFormat, rgbaSource] of [[PixelFormat.RGBA_5650, 0], [PixelFormat.RGBA_5551, 0],
                [PixelFormat.RGBA_4444, 0], [PixelFormat.RGBA_5650, 1]]) {
                const pipeline = device.createComputePipeline({layout: 'auto', compute: {
                    module, entryPoint: 'decode16', constants: {decodeFormat, rgbaSource},
                }});
                const encoder = device.createCommandEncoder();
                const pass = encoder.beginComputePass();
                pass.setPipeline(pipeline);
                pass.setBindGroup(0, device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                    {binding: 3, resource: {buffer: output}}, {binding: 5, resource: {buffer: input}},
                ]}));
                const pitch = rgbaSource ? drawWidth * 2 : drawWidth;
                pass.dispatchWorkgroups(pitch / 16, count / pitch / 8);
                pass.end();
                encoder.copyBufferToBuffer(output, 0, read, 0, size);
                device.queue.submit([encoder.finish()]);
                await read.mapAsync(GPUMapMode.READ);
                const decoded = new Uint32Array(read.getMappedRange());
                assert.equal(decoded.findIndex((value, i) => value !== (PixelConverter.unpackToRGBA(decodeFormat, i) >>> 0)), -1);
                read.unmap();
            }
        } finally {
            device.destroy();
        }
    });

    it('reuses narrow 5551 and 4444 effects as textures with the correct stencil alpha', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        let packed!: GPUBuffer;
        const lazy = {capture(size: number) {
            packed = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                undefined, packed);
            return {buffer: packed, snapshot};
        }};
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false,
            lazy as unknown as LazyFramebufferReadback);
        try {
            const state = new GpuState();
            const select = (offset: number, width: number, format: PixelFormat, encoder: GPUCommandEncoder) => {
                state.data[GpuOpCodes.FRAMEBUFPTR] = offset;
                state.data[GpuOpCodes.FRAMEBUFWIDTH] = width;
                state.data[GpuOpCodes.PSM] = format;
                state.data[GpuOpCodes.SCISSOR2] = (width - 1) | ((width - 1) << 10);
                state.data[GpuOpCodes.REGION2] = 479 | (271 << 10);
                state.data[GpuOpCodes.VIEWPORTX1] = MathFloat.reinterpretFloatAsInt(width / 2) >>> 8;
                state.data[GpuOpCodes.VIEWPORTY1] = MathFloat.reinterpretFloatAsInt(-width / 2) >>> 8;
                frame.select(state, false, encoder);
            };
            const read = device.createBuffer({size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            for (const [offset, width, format, stencil] of [[0xd4000, 64, PixelFormat.RGBA_5551, 0x80],
                [0xcc000, 128, PixelFormat.RGBA_4444, 0x5a]]) {
                const encoder = device.createCommandEncoder();
                select(offset, width, format, encoder);
                assert.equal(frame.rows, width);
                encoder.beginRenderPass({
                    colorAttachments: [{view: frame.color.createView(), loadOp: 'clear', storeOp: 'store',
                        clearValue: [37 / 255, 170 / 255, 232 / 255, 1]}],
                    depthStencilAttachment: {...frame.pass.depthStencilAttachment!, stencilLoadOp: 'clear', stencilClearValue: stencil},
                }).end();
                frame.markColorRows(0, width * frame.ratio);
                frame.stage(encoder);
                encoder.copyBufferToBuffer(packed, 0, read, 0, 4);
                device.queue.submit([encoder.finish()]);
                assert.equal(frame.readback(), true);
                const size = Math.log2(width);
                state.data[GpuOpCodes.TEXADDR0] = offset;
                state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
                state.data[GpuOpCodes.TSIZE0] = size | (size << 8);
                state.data[GpuOpCodes.TPSM] = format;
                const texture = frame.captureTexture(state.texture);
                assert.ok(texture);
                const upload = device.createCommandEncoder();
                texture!.upload(device, upload, stats);
                device.queue.submit([upload.finish()]);
                texture!.release();
                await read.mapAsync(GPUMapMode.READ);
                const native = PixelConverter.packFramebufferColor(format, 0xffe8aa25, 0, stencil);
                assert.equal(new Uint32Array(read.getMappedRange())[0], PixelConverter.unpackToRGBA(format, native) >>> 0);
                read.unmap();

                // Rebind the same guest words as RGB565, then sample and
                // restore them in the original stencil format.
                const before = stats.webgpuUploadBytes;
                for (const next of [PixelFormat.RGBA_5650, format]) {
                    const convert = device.createCommandEncoder();
                    select(offset, width, next, convert);
                    frame.ensureColorRows(0, width * frame.ratio, convert);
                    frame.markColorRows(0, width * frame.ratio);
                    frame.stage(convert);
                    convert.copyBufferToBuffer(packed, 0, read, 0, 4);
                    device.queue.submit([convert.finish()]);
                    assert.equal(frame.readback(), true);
                    await read.mapAsync(GPUMapMode.READ);
                    assert.equal(new Uint32Array(read.getMappedRange())[0], PixelConverter.unpackToRGBA(next, native) >>> 0);
                    read.unmap();
                    const sample = frame.captureTexture(state.texture);
                    assert.ok(sample);
                    const sampleEncoder = device.createCommandEncoder();
                    sample!.upload(device, sampleEncoder, stats);
                    device.queue.submit([sampleEncoder.finish()]);
                    sample!.release();
                }
                assert.equal(stats.webgpuUploadBytes, before);
            }
            const rebind = device.createCommandEncoder();
            const before = stats.webgpuUploadBytes;
            select(0xd4000, 64, PixelFormat.RGBA_5551, rebind);
            select(0xcc000, 128, PixelFormat.RGBA_4444, rebind);
            assert.equal(stats.webgpuUploadBytes, before);
            state.data[GpuOpCodes.SCISSOR2] = 127 | (139 << 10);
            assert.ok(frame.changesTarget(state, false));
            device.queue.submit([rebind.finish()]);
            read.destroy();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('keeps stencil with color when a cached depth plane is reused or evicted', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const lazy = {capture(size: number) {
            const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            return {buffer, snapshot};
        }};
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false,
            lazy as unknown as LazyFramebufferReadback);
        const read = device.createBuffer({size: frame.width * frame.height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const state = new GpuState();
            state.data[GpuOpCodes.FRAMEBUFWIDTH] = state.data[GpuOpCodes.ZBUFWIDTH] = 512;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            state.data[GpuOpCodes.ZTESTENABLE] = 1;
            const draw = async (color: number, z: number, expected: number, clear?: number) => {
                state.data[GpuOpCodes.FRAMEBUFPTR] = color;
                state.data[GpuOpCodes.ZBUFPTR] = z;
                const encoder = device.createCommandEncoder();
                frame.select(state, false, encoder);
                encoder.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                    {buffer: read, bytesPerRow: frame.width}, [frame.width, frame.height]);
                if (clear !== undefined) encoder.beginRenderPass({...frame.pass, depthStencilAttachment: {
                    ...frame.pass.depthStencilAttachment!, stencilLoadOp: 'clear', stencilClearValue: clear}}).end();
                frame.markColorRows(0, frame.height);
                frame.stage(encoder);
                device.queue.submit([encoder.finish()]);
                assert.equal(frame.readback(), true);
                await read.mapAsync(GPUMapMode.READ);
                const bytes = new Uint8Array(read.getMappedRange());
                assert.equal(bytes[0], expected);
                assert.equal(bytes[bytes.length - 1], expected);
                read.unmap();
            };
            await draw(0, 0x110000, 0, 0x37);
            await draw(0x88000, 0x154000, 0, 0xf2);
            await draw(0, 0x110000, 0x37, 0x95);
            // Move only depth twice, evicting the other color's plane.
            await draw(0, 0x198000, 0x95);
            await draw(0, 0x1dc000, 0x95);
            await draw(0x88000, 0x1dc000, 0xf2, 0x18);
            await draw(0, 0x110000, 0x95);
            await draw(0x88000, 0x154000, 0x18);
        } finally {
            frame.dispose();
            read.destroy();
            device.destroy();
        }
    });

    it('preserves scene depth across a small offscreen pass and a color buffer swap', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false);
        try {
            const state = new GpuState();
            const draw = async (color: number, z: number, stride: number, clear?: number, stencil?: number) => {
                state.data[GpuOpCodes.FRAMEBUFPTR] = color;
                state.data[GpuOpCodes.FRAMEBUFWIDTH] = color === 0x154000 ? 128 : 512;
                state.data[GpuOpCodes.PSM] = color === 0x154000 ? PixelFormat.RGBA_5650 : PixelFormat.RGBA_8888;
                state.data[GpuOpCodes.ZBUFPTR] = z;
                state.data[GpuOpCodes.ZBUFWIDTH] = stride;
                state.data[GpuOpCodes.SCISSOR2] = (stride - 1) | (Math.min(271, stride - 1) << 10);
                const encoder = device.createCommandEncoder();
                frame.select(state, true, encoder);
                const attachment = frame.pass.depthStencilAttachment!;
                encoder.beginRenderPass({...frame.pass, depthStencilAttachment: {...attachment,
                    depthLoadOp: clear === undefined ? 'load' : 'clear', depthClearValue: (clear ?? 0) / 65535,
                    stencilLoadOp: stencil === undefined ? 'load' : 'clear', stencilClearValue: stencil ?? 0}}).end();
                frame.markColorRows(0, 2);
                frame.stage(encoder);
                device.queue.submit([encoder.finish()]);
                await frame.readback();
                return memory.lhu(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + z);
            };
            assert.equal(await draw(0, 0x110000, 512, 0x7531), 0x7531);
            assert.equal(await draw(0x154000, 0x15c000, 128, 0x1234), 0x1234);
            // OutRun alternates two strides at a single effect address
            // between the main scene's depth clear and its geometry.
            state.data[GpuOpCodes.ZTESTENABLE] = 1;
            state.data[GpuOpCodes.ZBUFWIDTH] = 64;
            const effect = device.createCommandEncoder();
            frame.select(state, false, effect);
            effect.beginRenderPass(frame.pass).end();
            device.queue.submit([effect.finish()]);
            state.data[GpuOpCodes.ZTESTENABLE] = 0;
            assert.equal(await draw(0x88000, 0x110000, 512, undefined, 0x87), 0x7531);
            // Read-only depth tests also need a pass boundary. Stencil must
            // stay with the color attachment when switching depth planes.
            state.data[GpuOpCodes.ZBUFPTR] = 0x15c000;
            state.data[GpuOpCodes.ZBUFWIDTH] = 128;
            assert.equal(frame.changesTarget(state, false), false);
            state.data[GpuOpCodes.ZTESTENABLE] = 1;
            assert.equal(frame.changesTarget(state, false), true);
            assert.equal(await draw(0x88000, 0x15c000, 128), 0x1234);
            assert.equal(memory.lbu(Memory.DEFAULT_FRAME_ADDRESS + 0x88000 + 3), 0x87);
            assert.equal(await draw(0x88000, 0x110000, 512), 0x7531);
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('looks up all four byte lanes of a CLUT8 texture inside a resident RGBA row', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false, {} as LazyFramebufferReadback);
        const read = device.createBuffer({size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const pixels = new Uint32Array(2 * drawWidth);
            pixels[drawWidth + 480] = 0xfe81400c;
            const buffer = device.createBuffer({size: pixels.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            new Uint32Array(buffer.getMappedRange()).set(pixels);
            buffer.unmap();
            let downloads = 0;
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width: drawWidth, stride: drawWidth, rows: 2,
                format: PixelFormat.RGBA_8888, bytes: 4, size: pixels.byteLength, truncated: false}, snapshot, 1, 2);
            snapshot.release();
            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = (drawWidth + 480) * 4;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
            state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
            state.data[GpuOpCodes.TFUNC] = 0x100;
            state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (2 << 2) | (0x1f << 8) | (4 << 16);
            state.data[GpuOpCodes.TSIZE0] = 0x0102;
            assert.equal(frame.captureTexture(state.texture), undefined);
            state.data[GpuOpCodes.TSIZE0] = 2;
            const clut = state.texture.clut;
            const palette = new Uint32Array(clut.snapshot.buffer);
            for (let i = 0; i < palette.length; i++) palette[i] = Math.imul(i, 0x1234567);
            const indices = Uint8Array.of(12, 64, 129, 254);
            const expected = PixelConverter.decode(PixelFormat.PALETTE_T8, indices, new Uint32Array(4),
                true, palette, clut.indexOffset, clut.shift, clut.mask);
            const texture = frame.captureTexture(state.texture);
            assert.ok(texture);
            palette.fill(0);
            const encoder = device.createCommandEncoder();
            texture!.upload(device, encoder, stats);
            encoder.copyTextureToBuffer({texture: texture!['texture']!}, {buffer: read}, [4, 1]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(new Uint32Array(read.getMappedRange()).join(), expected.join());
            assert.equal(downloads, 0);
            assert.equal(texture!.read().subarray(0, 4).join(), indices.join());
            texture!.release();
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('uses the native 5551 plane for CLUT8 rows and saves the original byte indices', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false, {} as LazyFramebufferReadback);
        const read = device.createBuffer({size: 512, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const format = PixelFormat.RGBA_5551, stride = 128, base = drawWidth * frame.capacity * 8;
            const pixels = Uint32Array.from({length: 3 * drawWidth}, (_, i) => Math.imul(i, 0x13579bdf));
            const buffer = device.createBuffer({size: base + pixels.length * 2, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const native = new Uint16Array(buffer.getMappedRange(), base);
            for (let i = 0; i < pixels.length; i++) {
                native[i] = PixelConverter.packFramebufferColor(format, pixels[i], 0, pixels[i] >>> 24);
            }
            buffer.unmap();
            let downloads = 0;
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width: stride, stride, rows: 3,
                format, bytes: 2, size: stride * 6, truncated: false}, snapshot, 1, 3);
            snapshot.release();
            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = 256 + 16;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040100;
            state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
            state.data[GpuOpCodes.TSIZE0] = 0x0108;
            assert.equal(frame.captureTexture(state.texture), undefined);
            state.data[GpuOpCodes.TSIZE0] = 0x0106;
            state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (0xff << 8);
            state.data[GpuOpCodes.TFUNC] = 0x100;
            const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
            for (let i = 0; i < palette.length; i++) palette[i] = Math.imul(i, 0x1234567);
            const source = frame.captureTexture(state.texture)!;
            assert.ok(source);
            const encoder = device.createCommandEncoder();
            source.upload(device, encoder, stats);
            encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: 256}, [64, 2]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(downloads, 0);
            const colors = new Uint32Array(read.getMappedRange());
            const raw = memory.readBytes(Memory.DEFAULT_FRAME_ADDRESS + 272, 320);
            const saved = source.read();
            for (let i = 0; i < colors.length; i++) {
                const index = i < 64 ? i : i + 192;
                assert.equal(colors[i], palette[raw[index]]);
                assert.equal(saved[index], raw[index]);
            }
            source.release();
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('samples a TRXKICK color copy with the original right and bottom margins on WebGPU', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(0x1000), stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        const base = Memory.DEFAULT_FRAME_ADDRESS, dst = 0xcc000, format = PixelFormat.RGBA_5551;
        const read = device.createBuffer({size: 512 * 512 * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            const buffer = device.createBuffer({size: 512 * 272 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const pixels = new Uint32Array(buffer.getMappedRange());
            for (let i = 0; i < pixels.length; i++) pixels[i] = PixelConverter.unpackToRGBA(format, i & 0xffff);
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: base, width: 512, stride: 512, rows: 272, format, bytes: 2,
                size: 512 * 272 * 2, truncated: false}, snapshot, 0, 272);
            snapshot.release();
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.TRXSBW] = data[GpuOpCodes.TRXDBW] = data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
            data[GpuOpCodes.TRXSPOS] = 12;
            data[GpuOpCodes.TRXDBP] = data[GpuOpCodes.TEXADDR0] = dst;
            data[GpuOpCodes.TRXSIZE] = (271 << 10) | 479;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = format;
            const expected = Uint16Array.from({length: 512 * 512}, (_, i) => i * 13);
            memory.writeUint8Array(base + dst, new Uint8Array(expected.buffer));
            assert.equal(copyGeTransfer(memory, data, 0, frame), 480 * 272 * 2);
            const source = frame.captureTexture(state.texture)!;
            assert.ok(source);
            const encoder = device.createCommandEncoder();
            const viewDevice = {queue: device.queue, createTexture: (desc: GPUTextureDescriptor) =>
                device.createTexture({...desc, usage: desc.usage | GPUTextureUsage.COPY_SRC})};
            source.upload(viewDevice as GPUDevice, encoder, stats);
            encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: 512 * 4}, [512, 512]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange());
            for (let i = 0; i < 272 * 512; i++) if (i % 512 < 480) expected[i] = i + 12;
            assert.equal(actual.findIndex((value, i) => value !== (PixelConverter.unpackToRGBA(format, expected[i]) >>> 0)), -1);
            assert.equal(stats.webgpuUploadBytes, (512 * 512 - 480 * 272) * 4);
            source.release();
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    it('keeps 16-bit TRXKICK strips on the GPU for palette lookup and preserves their original words', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = createMemory(0x1000), stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        const width = 32, height = 128, base = Memory.DEFAULT_FRAME_ADDRESS, dst = 0x17b000;
        const read = device.createBuffer({size: 256 * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            let downloads = 0;
            const format = PixelFormat.RGBA_5551, offset = drawWidth * frame.capacity * 8;
            const pixels = Uint32Array.from({length: drawWidth * (height + 1)}, (_, i) => Math.imul(i, 0x13579bdf));
            const buffer = device.createBuffer({size: offset + pixels.length * 2, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const native = new Uint16Array(buffer.getMappedRange(), offset);
            for (let i = 0; i < pixels.length; i++) native[i] = PixelConverter.packFramebufferColor(format, pixels[i], 0, pixels[i] >>> 24);
            const expected = Uint16Array.from({length: width * height}, (_, i) =>
                native[(1 + Math.floor(i / width)) * drawWidth + 32 + i % width]);
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, () => buffer.destroy(), buffer);
            frame['storeColor']({address: base, width: drawWidth, stride: drawWidth, rows: height + 1,
                format, bytes: 2, size: pixels.length * 2, truncated: false}, snapshot, 1, height + 1);
            snapshot.release();
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.TRXSBW] = 0x040000 | drawWidth;
            data[GpuOpCodes.TRXSPOS] = (1 << 10) | 32;
            data[GpuOpCodes.TRXDBP] = data[GpuOpCodes.TEXADDR0] = dst;
            data[GpuOpCodes.TRXDBW] = data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            data[GpuOpCodes.TRXSIZE] = ((height - 1) << 10) | (width - 1);
            data[GpuOpCodes.TSIZE0] = 0x0705;
            data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
            data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (5 << 2) | (31 << 8);
            data[GpuOpCodes.TFUNC] = 0x100;
            const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
            for (let i = 0; i < 32; i++) palette[i] = Math.imul(i, 0x1234567);
            assert.equal(copyGeTransfer(memory, data, 0, frame), expected.byteLength);
            assert.equal(downloads, 0);
            const source = frame.captureTexture(state.texture)!;
            assert.ok(source);
            const encoder = device.createCommandEncoder();
            source.upload(device, encoder, stats);
            encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: 256}, [width, height]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(downloads, 0);
            const actual = new Uint32Array(read.getMappedRange());
            assert.equal(expected.findIndex((word, i) => actual[Math.floor(i / width) * 64 + i % width] !== palette[(word >> 5) & 31]), -1);
            // Reuse the scratch strip, then patch a word. New draws must see
            // the patch while the first queued draw retains its indices.
            const second = dst + expected.byteLength;
            data[GpuOpCodes.TRXSBP] = dst;
            data[GpuOpCodes.TRXSPOS] = 0;
            data[GpuOpCodes.TRXSBW] = data[GpuOpCodes.TRXDBW];
            data[GpuOpCodes.TRXDBP] = data[GpuOpCodes.TEXADDR0] = second;
            assert.equal(copyGeTransfer(memory, data, 0, frame), expected.byteLength);
            const chained = frame.captureTexture(state.texture)!;
            assert.ok(chained);
            memory.sw(Memory.MAIN_OFFSET, 0x12345678);
            memory.copyToVram(Memory.MAIN_OFFSET, base + second + 4, 4);
            assert.equal(frame.captureTexture(state.texture), undefined);
            assert.equal(downloads, 0);
            const raw = memory.readBytes(base + dst, expected.byteLength);
            assert.equal(downloads, 1);
            const bytes = new Uint8Array(expected.buffer);
            assert.equal(raw.findIndex((byte, i) => byte !== bytes[i]), -1);
            const saved = source.read();
            assert.equal(raw.findIndex((byte, i) => byte !== saved[i]), -1);
            const copied = chained.read();
            assert.equal(raw.findIndex((byte, i) => byte !== copied[i]), -1);
            assert.equal(memory.lwu(base + second + 4), 0x12345678);
            assert.equal(memory.lwu(base + second + 8), memory.lwu(base + dst + 8));
            chained.release();
            source.release();
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    for (const {width, firstRow, label} of [
        {width: 64, firstRow: undefined, label: 'with a surviving border'},
        {width: 64, firstRow: 0, label: 'with wrapped filtering'},
        {width: 64, firstRow: 2, label: 'in a partial band'},
        {width: 16, firstRow: undefined, label: 'with a 16-texel texture on 64-texel rows'},
    ]) it('looks up CLUT16 from two packed color targets ' + label, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        const stride = 64, height = 8, address = Memory.DEFAULT_FRAME_ADDRESS;
        const read = device.createBuffer({size: stride * height * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            let downloads = 0;
            const write = (first: number, end: number, seed: number) => {
                const format = width === stride ? PixelFormat.RGBA_5551 : PixelFormat.RGBA_4444;
                const base = drawWidth * frame.capacity * 8;
                const pixels = Uint32Array.from({length: height * drawWidth}, (_, i) => Math.imul(i + seed, 0x13579bdf));
                const buffer = device.createBuffer({size: base + pixels.length * 2, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
                const native = new Uint16Array(buffer.getMappedRange(), base);
                for (let i = first * drawWidth; i < end * drawWidth; i++) {
                    native[i] = PixelConverter.packFramebufferColor(format, pixels[i], 0, pixels[i] >>> 24);
                }
                buffer.unmap();
                const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, () => buffer.destroy(), buffer);
                frame['storeColor']({address, width: stride, stride, rows: height, format, bytes: 2,
                    size: stride * height * 2, truncated: false}, snapshot, first, end);
                snapshot.release();
            };
            const state = new GpuState();
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | stride;
            state.data[GpuOpCodes.TSIZE0] = 0x0300 | Math.log2(width);
            state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
            state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (8 << 2) | (0x8f << 8) | (2 << 16);
            state.data[GpuOpCodes.TFUNC] = 0x100;
            const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
            for (let i = 0; i < palette.length; i++) palette[i] = Math.imul(i, 0x1234567);
            const end = firstRow === undefined ? height : height - 3;
            const endRow = firstRow === undefined ? undefined : end + 2;
            const uploadRows = firstRow ? end + 2 : height;
            // The final filter taps can come from guest memory. Use nonzero
            // indices so an uninitialized WebGPU row cannot pass this check.
            for (let i = end * stride; i < height * stride; i++) memory.writeInt16(address + 2 * i, i * 0x1357);
            write(0, end, 1);
            write(1, end - 1, 23);
            const source = frame.captureTexture(state.texture, endRow, false, firstRow)!;
            assert.ok(source);
            const frozen = palette.slice();
            palette.fill(0);
            const encoder = device.createCommandEncoder();
            source.upload(device, encoder, stats);
            encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: stride * 4}, [width, uploadRows]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(downloads, 0);
            const raw = memory.readBytes(address, stride * height * 2);
            assert.equal(downloads, 2);
            const expected = PixelConverter.decode(PixelFormat.PALETTE_T16, raw, new Uint32Array(stride * height), true, frozen, 32, 8, 0x8f);
            const actual = new Uint32Array(read.getMappedRange(), 0, uploadRows * stride);
            const start = (firstRow ?? 0) * stride;
            expected.fill(0, 0, start);
            assert.equal(actual.findIndex((color, i) => i % stride < width && color !== expected[i]), -1);
            const saved = source.read();
            assert.equal(saved.length, raw.length);
            assert.equal(raw.findIndex((byte, i) => i >= start * 2 && i < uploadRows * stride * 2 &&
                i % (stride * 2) < width * 2 && byte !== saved[i]), -1);
            source.release();
            write(1, height, 7);
            assert.equal(frame.captureTexture(state.texture), undefined);
            memory.reset();
        } finally {
            read.destroy();
            frame.dispose();
            device.destroy();
        }
    });

    for (const {kind, mixed, band} of [
        {kind: 'a narrow 8888 target', mixed: false, band: false},
        {kind: 'overlapping 565 and 8888 targets', mixed: true, band: false},
        {kind: 'an interior band of an 8888 target', mixed: false, band: true},
    ]) it('looks up independent queued CLUT32 palettes from ' + kind, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false, {} as LazyFramebufferReadback);
        try {
            const width = 64, firstRow = 3, endRow = firstRow + width;
            const indices = Uint32Array.from({length: width * width}, (_, i) => Math.imul(i, 0x9e3779b9));
            const buffer = device.createBuffer({size: endRow * drawWidth * 4, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const plane = new Uint32Array(buffer.getMappedRange());
            for (let i = 0; i < width; i++) plane.set(indices.subarray(i * width, (i + 1) * width), (firstRow + i) * drawWidth);
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width, stride: width, rows: endRow,
                format: PixelFormat.RGBA_8888, bytes: 4, size: width * endRow * 4, truncated: false}, snapshot, firstRow, endRow);
            snapshot.release();
            if (mixed) {
                const base = drawWidth * frame.capacity * 2;
                const native = device.createBuffer({size: (base + endRow * drawWidth / 2) * 4,
                    usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
                const words = new Uint32Array(native.getMappedRange());
                for (let y = 0; y < width; y++) {
                    for (let x = 0; x < width / 2; x++) {
                        const word = Math.imul(x + y * width, 0x2468ace1);
                        indices[y * width + x] = words[base + (firstRow + y) * drawWidth / 2 + x] = word;
                    }
                }
                native.unmap();
                const overlay = new FramebufferSnapshot(() => { throw new Error('Unexpected overlay download'); },
                    () => native.destroy(), native);
                frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width, stride: width * 2, rows: endRow,
                    format: PixelFormat.RGBA_5650, bytes: 2, size: width * endRow * 4, truncated: false}, overlay, firstRow, endRow);
                overlay.release();
            }
            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = band ? 0 : firstRow * width * 4;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = band ? 0x0706 : 0x0606;
            state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
            const encoder = device.createCommandEncoder();
            const queued = [0, 8, 16, 24].map(shift => {
                state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (shift << 2) | (0x7f << 8) | (8 << 16);
                state.data[GpuOpCodes.TFUNC] = shift === 16 ? 0 : 0x100;
                const clut = state.texture.clut;
                const palette = new Uint32Array(clut.snapshot.buffer);
                for (let i = 0; i < palette.length; i++) palette[i] = Math.imul(i + shift, 0x1234567);
                const expected = PixelConverter.decode(PixelFormat.PALETTE_T32, new Uint8Array(indices.buffer),
                    new Uint32Array(indices.length), state.texture.hasAlpha, palette, clut.indexOffset, shift, clut.mask);
                const source = (band ? frame.captureTexture(state.texture, endRow, false, firstRow) : frame.captureTexture(state.texture))!;
                if (band) {
                    const sibling = frame.captureTexture(state.texture, endRow, false, firstRow)!;
                    assert.ok(sibling === source);
                    sibling.release();
                    const shorter = frame.captureTexture(state.texture, endRow - 1, false, firstRow)!;
                    assert.ok(shorter !== source);
                    shorter.release();
                    clut.restore(clut.snapshot);
                    const updated = frame.captureTexture(state.texture, endRow, false, firstRow)!;
                    assert.ok(updated !== source);
                    updated.release();
                }
                palette.fill(0);
                source.upload(device, encoder, stats);
                const read = device.createBuffer({size: expected.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
                encoder.copyTextureToBuffer({texture: source['texture']!, origin: [0, band ? firstRow : 0]},
                    {buffer: read, bytesPerRow: width * 4}, [width, width]);
                return {source, expected, read};
            });
            device.queue.submit([encoder.finish()]);
            for (const {source, expected, read} of queued) {
                await read.mapAsync(GPUMapMode.READ);
                assert.equal(new Uint32Array(read.getMappedRange()).findIndex((pixel, i) => pixel !== expected[i]), -1);
                read.destroy();
                source.release();
            }
            memory.reset();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('samples mirrored depth as RGB565 even when the source framebuffer has been replaced', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        const rows = 272, count = rows * drawWidth, offset = 0x110000;
        const read = device.createBuffer({size: count * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        let retired = false;
        try {
            const plane = drawWidth * frame.capacity;
            const native = Uint16Array.from({length: count}, (_, i) => Math.imul(i, 0x1357));
            const storage = device.createBuffer({size: plane * snapshotBytesPerPixel,
                usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            new Uint32Array(storage.getMappedRange(), plane * 4, count).set(native);
            storage.unmap();
            let downloads = 0;
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                const pixels = new Uint32Array(2 * plane);
                pixels.set(native, plane);
                return pixels;
            }, () => storage.destroy(), storage);
            frame['depthOffset'] = offset;
            frame['depthStride'] = drawWidth;
            frame['endDepthRow'] = rows;
            frame['storeDepth'](offset, drawWidth, snapshot);
            snapshot.release();

            const state = new GpuState();
            const data = state.data;
            data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
            data[GpuOpCodes.TEXADDR0] = 0x600000 + offset;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
            data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
            const draw = new OptimizedDrawBuffer(memory);
            draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
            const vertices = Int16Array.of(0, 0, 0, 0, 0, 30, rows, 16, 128, 0);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            const batch = draw.createBatch(state, PrimitiveType.Sprites);
            const source = getResidentTexture(batch) as ReturnType<Framebuffer['captureTexture']>;
            const queued = frame.captureTexture(state.texture, rows, true)!;
            assert.ok(source);
            assert.ok(queued && queued !== source);
            assert.equal(downloads, 0);

            const encoder = device.createCommandEncoder();
            const viewDevice = {queue: device.queue, createTexture: (desc: GPUTextureDescriptor) =>
                device.createTexture({...desc, usage: desc.usage | GPUTextureUsage.COPY_SRC})};
            source!.upload(viewDevice as GPUDevice, encoder, stats);
            encoder.copyTextureToBuffer({texture: source!['texture']!}, {buffer: read, bytesPerRow: drawWidth * 4}, [drawWidth, rows]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const expected = PixelConverter.decode(PixelFormat.RGBA_5650, new Uint8Array(native.buffer), new Uint32Array(count));
            assert.equal(new Uint32Array(read.getMappedRange()).findIndex((pixel, i) => pixel !== expected[i]), -1);
            read.unmap();

            frame.dispose();
            retired = true;
            device.pushErrorScope('validation');
            const next = device.createCommandEncoder();
            queued.upload(viewDevice as GPUDevice, next, stats);
            next.copyTextureToBuffer({texture: queued['texture']!}, {buffer: read, bytesPerRow: drawWidth * 4}, [drawWidth, rows]);
            device.queue.submit([next.finish()]);
            const error = await device.popErrorScope();
            assert.equal(error?.message, undefined);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(new Uint32Array(read.getMappedRange()).findIndex((pixel, i) => pixel !== expected[i]), -1);
            queued.release();
            assert.equal(downloads, 0);
            const saved = new Uint16Array(source!.read().buffer, 0, count);
            assert.equal(saved.findIndex((value, i) => value !== native[i]), -1);
            assert.equal(downloads, 1);
            releaseResidentTexture(batch);
            memory.reset();
        } finally {
            read.destroy();
            if (!retired) frame.dispose();
            device.destroy();
        }
    });

    it('maps every mirrored depth value through the draw palette with RAM and GPU filter margins', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false, {} as LazyFramebufferReadback);
        try {
            const count = 65536, offset = 0x110000, rows = count / drawWidth;
            const plane = drawWidth * frame.capacity;
            const buffer = device.createBuffer({size: plane * snapshotBytesPerPixel, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const depths = new Uint32Array(buffer.getMappedRange(), plane * 4, count);
            for (let i = 0; i < count; i++) depths[i] = i;
            const saved = new Uint32Array(2 * plane);
            saved.set(depths, plane);
            buffer.unmap();
            let downloads = 0;
            const snapshot = new FramebufferSnapshot(() => { downloads++; return saved; }, () => buffer.destroy(), buffer);
            frame['depthStride'] = drawWidth;
            frame['depthOffset'] = offset;
            frame['endDepthRow'] = rows;
            frame['storeDepth'](offset, drawWidth, snapshot);
            snapshot.release();
            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = 0x600000 + offset;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
            state.data[GpuOpCodes.TSIZE0] = 0x0909;
            state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
            state.data[GpuOpCodes.TWRAP] = 0x101;
            const indices = new Uint16Array(count + 2 * drawWidth);
            for (let i = 0; i < count; i++) indices[i] = i;
            memory.sw(0x04600000 + offset + count * 2, 0x1234abcd);
            memory.sw(0x04600000 + offset + 511 * drawWidth * 2, 0x9876fedc);
            indices[count] = 0xabcd;
            indices[count + 1] = 0x1234;
            const encoder = device.createCommandEncoder();
            const cases = [[PixelFormat.RGBA_8888, 8, 255, 0, 1], [PixelFormat.RGBA_4444, 3, 0x5f, 16, 0],
                [PixelFormat.RGBA_5650, 0, 255, 0, 1, 1], [PixelFormat.RGBA_8888, 4, 255, 0, 1, 1, 1]];
            const queued = cases.map(([format, shift, mask, start, alpha, repeat, resident]) => {
                if (resident) {
                    // The next two depth rows alias four 256-wide color rows through mirror 3.
                    const margin = 0x04600000 + offset + count * 2;
                    const address = memory.mapVramAddress(margin) & ~1023;
                    const format = PixelFormat.RGBA_5551;
                    const colors = Uint32Array.from({length: drawWidth * 4}, (_, i) => Math.imul(i + 7, 0x1234567));
                    const packed = device.createBuffer({size: plane * snapshotBytesPerPixel,
                        usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
                    const native = new Uint16Array(packed.getMappedRange(), plane * 8);
                    for (let i = 0; i < colors.length; i++) {
                        native[i] = PixelConverter.packFramebufferColor(format, colors[i], 0, colors[i] >>> 24);
                    }
                    for (let i = 0; i < 2 * drawWidth; i++) {
                        const word = (memory.mapVramAddress(margin + i * 2) - address) / 2;
                        indices[count + i] = native[Math.floor(word / 256) * drawWidth + word % 256];
                    }
                    packed.unmap();
                    const color = new FramebufferSnapshot(() => { downloads++; return colors; }, () => packed.destroy(), packed);
                    frame['storeColor']({address, width: 256, stride: 256, rows: 4, bytes: 2, size: 2048,
                        format, truncated: false}, color, 0, 4);
                    color.release();
                }
                state.data[GpuOpCodes.TWRAP] = repeat ? 0 : 0x101;
                state.data[GpuOpCodes.CMODE] = format | (shift << 2) | (mask << 8) | (start << 16);
                state.data[GpuOpCodes.TFUNC] = alpha << 8;
                const clut = state.texture.clut;
                const bytes = clut.snapshot;
                for (let i = 0; i < bytes.length; i++) bytes[i] = i * 31 + (i >> 7);
                const palette = PixelConverter.decode(format, bytes, new Uint32Array(bytes.length / PixelConverter.getSizeInBytes(format, 1)));
                const raw = new Uint16Array(indices.length + (repeat ? drawWidth : 0));
                raw.set(indices);
                if (repeat) raw.set([0xfedc, 0x9876], indices.length);
                const expected = PixelConverter.decode(PixelFormat.PALETTE_T16, new Uint8Array(raw.buffer),
                    new Uint32Array(raw.length), !!alpha, palette, clut.indexOffset, shift, mask);
                const source = frame.captureTexture(state.texture, rows + 2)!;
                bytes.fill(0);
                source.upload(device, encoder, stats);
                const read = device.createBuffer({size: expected.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
                encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: drawWidth * 4}, [drawWidth, rows + 2]);
                if (repeat) encoder.copyTextureToBuffer({texture: source['texture']!, origin: [0, 511]},
                    {buffer: read, offset: indices.length * 4}, [drawWidth, 1]);
                return {source, expected, read, raw};
            });
            device.queue.submit([encoder.finish()]);
            assert.equal(downloads, 0);
            for (const {source, expected, read, raw} of queued) {
                await read.mapAsync(GPUMapMode.READ);
                const actual = new Uint32Array(read.getMappedRange());
                assert.equal(actual.findIndex((value, i) => value !== expected[i]), -1);
                const serialized = new Uint16Array(source.read().buffer);
                assert.equal(serialized.subarray(0, indices.length).findIndex((value, i) => value !== raw[i]), -1);
                read.unmap();
                read.destroy();
                source.release();
            }
            // Losing even one halfword invalidates the all-GPU margin.
            const changed = memory.mapVramAddress(0x04600000 + offset + count * 2 + 32);
            memory.invalidateVramRanges([{start: changed, end: changed + 2}]);
            memory.sh(changed, 0x1357);
            const partial = frame.captureTexture(state.texture, rows + 2)!;
            assert.equal(new Uint16Array(partial.read().buffer)[count + 16], 0x1357);
            partial.release();
            memory.reset();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('uploads shifted color strips and depth tails into a 96-wide texture without rounding its pitch', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const base = Memory.DEFAULT_FRAME_ADDRESS, width = 96, height = 64, format = PixelFormat.RGBA_5551;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE), stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 4, false, {} as LazyFramebufferReadback);
        try {
            const count = drawWidth * 32;
            const pixels = Uint32Array.from({length: 2 * count}, (_, i) =>
                i < count ? ((i + (i >>> 9)) % 3 ? 0xff00ff00 : 0xffff0000) : (i * 13 + 19) & 0xffff);
            const buffer = device.createBuffer({size: count * snapshotBytesPerPixel, mappedAtCreation: true,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            new Uint32Array(buffer.getMappedRange()).set(pixels);
            buffer.unmap();
            let reads = 0;
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, () => buffer.destroy(), buffer);
            frame['depthStride'] = drawWidth;
            frame['depthOffset'] = 0;
            frame['endDepthRow'] = 32;
            frame['storeDepth'](0, drawWidth, snapshot);
            for (const [offset, stride, rows] of [[0, width, 32], [0x2000, 48, 16]]) {
                frame['storeColor']({address: base + offset, width: stride, stride, rows, format,
                    bytes: 2, size: stride * rows * 2, truncated: false}, snapshot, 0, rows);
            }
            snapshot.release();
            const state = new GpuState();
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = 0x0607;
            state.data[GpuOpCodes.TPSM] = format;
            const encoder = device.createCommandEncoder();
            const source = frame.captureTexture(state.texture)!;
            // Make only the test destination readable for the pixel comparison.
            const viewDevice = {createTexture: (desc: GPUTextureDescriptor) =>
                device.createTexture({...desc, usage: desc.usage | GPUTextureUsage.COPY_SRC})};
            source.upload(viewDevice as GPUDevice, encoder, stats);
            assert.equal(reads, 0);
            const pitch = 128;
            const read = device.createBuffer({size: pitch * height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            encoder.copyTextureToBuffer({texture: source['texture']!}, {buffer: read, bytesPerRow: pitch * 4}, [width, height]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange());
            const expected = PixelConverter.decode(format, memory.readBytes(base, width * height * 2), new Uint32Array(width * height));
            assert.equal(expected.findIndex((v, i) => v !== actual[Math.floor(i / width) * pitch + i % width]), -1);
            read.destroy();
            source.release();
            memory.reset();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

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
                    // The second binding has explicit, matching effect bounds
                    // and reads a mix of the first surface and guest memory.
                    if (row) {
                        state.data[GpuOpCodes.REGION2] = state.data[GpuOpCodes.SCISSOR2] = 255 | (15 << 10);
                        state.data[GpuOpCodes.VIEWPORTX1] = MathFloat.reinterpretFloatAsInt(128) >>> 8;
                        state.data[GpuOpCodes.VIEWPORTY1] = MathFloat.reinterpretFloatAsInt(-8) >>> 8;
                    }
                    const encoder = device.createCommandEncoder();
                    frame.select(state, false, encoder);
                    assert.equal(frame.rows, row ? 16 : 272);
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

    for (const prefetch of [true, false]) it(prefetch
        ? 'prefetches translated depth in physical VRAM order and preserves CPU stores'
        : 'maps translated depth on demand and preserves CPU stores', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0x88000;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.FRAMEBUFWIDTH] = data[GpuOpCodes.ZBUFWIDTH] = drawWidth;
        data[GpuOpCodes.ZBUFPTR] = offset;
        data[GpuOpCodes.SCISSOR2] = data[GpuOpCodes.REGION2] = 511 | (271 << 10);
        const probes = [[382, 4], [177, 34]].map(([x, y]) =>
            memory.mapVramAddress(base + Memory.EDRAM_SIZE * 3 + offset + (y * drawWidth + x) * 2));
        let captured = 0, synchronousReads = 0;
        let latest: FramebufferSnapshot | undefined;
        const lazy = {capture(size: number) {
            const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            const first = captured++ === 0 && prefetch;
            latest = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => buffer.destroy(), buffer, () => {
                    if (!first) throw new Error('Unexpected synchronous depth probe');
                    synchronousReads++;
                    return 0x2000;
                });
            return {buffer, snapshot: latest};
        }};
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false,
            lazy as unknown as LazyFramebufferReadback);
        const shader = device.createShaderModule({code: `
            @vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
                return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
            }
            @fragment fn sample(@builtin(position) pos: vec4f) -> @builtin(frag_depth) f32 {
                let p = vec2u(pos.xy) / 2u;
                let word = (29u * p.x + 123u * p.y + 0x1265u) & 65535u;
                return f32(word) / 65535.0;
            }
        `});
        const pipeline = device.createRenderPipeline({layout: 'auto', vertex: {module: shader, entryPoint: 'corner'},
            fragment: {module: shader, entryPoint: 'sample', targets: []},
            depthStencil: {format: depthFormat, depthCompare: 'always', depthWriteEnabled: true}});
        const submitDepth = (draw = false) => {
            const encoder = device.createCommandEncoder();
            frame.select(state, true, encoder);
            const pass = encoder.beginRenderPass({colorAttachments: [], depthStencilAttachment: {...frame.pass.depthStencilAttachment!,
                depthLoadOp: 'clear', depthClearValue: 0.125}});
            if (draw) {
                pass.setPipeline(pipeline);
                pass.draw(3);
            }
            pass.end();
            frame.stage(encoder);
            device.queue.submit([encoder.finish()]);
            assert.equal(frame.readback(), true);
        };
        try {
            if (prefetch) {
                submitDepth();
                for (const address of probes) assert.equal(memory.lhu(address), 0x2000);
            }

            submitDepth(true);
            const ready = memory.prepareVramRead(probes[0], 2);
            assert.ok(!!ready);
            assert.equal(memory.prepareVramRead(probes[1], 2), ready);
            const cpuWrite = probes[0] + 8;
            memory.invalidateVramRanges([{start: cpuWrite, end: cpuWrite + 2}]);
            memory.sh(cpuWrite, 0x1357);
            await ready;
            const expected = new Uint16Array(drawWidth * 272);
            assert.equal(latest?.prefetchedDepth?.physicalDepth?.()?.byteLength, prefetch ? expected.byteLength : undefined);
            const physicalBase = base + offset;
            const mirror = physicalBase + Memory.EDRAM_SIZE * 3;
            for (let y = 0; y < 272; y++) for (let x = 0; x < drawWidth; x++) {
                const address = memory.mapVramAddress(mirror + 2 * (y * drawWidth + x));
                expected[(address - physicalBase) / 2] = (29 * x + 123 * y + 0x1265) & 65535;
            }
            expected[(cpuWrite - physicalBase) / 2] = 0x1357;
            const actual = memory.getPointerU16Array(physicalBase, expected.byteLength);
            assert.equal(expected.findIndex((value, index) => value !== actual[index]), -1);
            assert.equal(memory.lhu(cpuWrite), 0x1357);
            assert.equal(synchronousReads, prefetch ? 2 : 0);
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('packs restored alpha before a stencil consumer loads the depth attachment', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        memory.sh(base, 0x8123);
        memory.sh(base + 2, 0x3456);
        let packed: GPUBuffer | undefined;
        const lazy = {capture(size: number) {
            const buffer = packed = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            return {buffer, snapshot: new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => buffer.destroy(), buffer)};
        }};
        const stats = new GpuStats();
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, stats, 2, false,
            lazy as unknown as LazyFramebufferReadback);
        frame.allowDeferredStencil = true;
        const commands = new Commands(device, stats, new TextureScaler(device, []));
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 64;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_4444;
        const stencilBytes = frame.width * frame.height;
        const read = device.createBuffer({size: stencilBytes * 2 + 8,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        try {
            device.queue.writeTexture({texture: frame.depth, aspect: 'stencil-only'},
                new Uint8Array(stencilBytes).fill(0x19), {bytesPerRow: frame.width}, [frame.width, frame.height]);
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            frame.markColorRows(0, frame.ratio);
            frame.stage(encoder, true);
            encoder.copyBufferToBuffer(packed!, 0, read, 0, 8);
            encoder.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                {buffer: read, offset: 8, bytesPerRow: frame.width}, [frame.width, frame.height]);
            device.queue.submit([encoder.finish()]);
            assert.equal(frame.readback(), true);

            commands.begin(frame);
            commands.load(new Uint8Array(0), new Uint32Array(0), undefined);
            const rect = {x: 0, y: 0, width: 4, height: 2};
            const pipeline = pipelineState(state, PrimitiveType.Triangles);
            commands.draw(pipeline, rect, 0, 0, 0);
            // Stencil becomes observable while a color-only render pass is open.
            commands.draw({...pipeline, stencil: {compare: 'equal'}}, rect, 0, 0, 0x88);
            commands.submit();
            const consumer = device.createCommandEncoder();
            consumer.copyTextureToBuffer({texture: frame.depth, aspect: 'stencil-only'},
                {buffer: read, offset: 8 + stencilBytes, bytesPerRow: frame.width}, [frame.width, frame.height]);
            device.queue.submit([consumer.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const data = read.getMappedRange();
            const pixels = new Uint32Array(data, 0, 2);
            assert.equal(pixels[0], 0x88112233);
            assert.equal(pixels[1], 0x33445566);
            const before = new Uint8Array(data, 8, 4), after = new Uint8Array(data, 8 + stencilBytes, 4);
            assert.equal(before.join(), '25,25,25,25');
            assert.equal(after.join(), '136,136,51,51');
        } finally {
            read.destroy();
            commands.dispose();
            frame.dispose();
            device.destroy();
        }
    });

    for (const aliased of [false, true]) it(aliased
        ? 'discards a 16-bit stencil backup after RGB565 supersedes its VRAM'
        : 'keeps stencil on the depth plane while drawing to a disjoint RGB565 target', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const lazy = {capture(size: number) {
            const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
            return {buffer, snapshot: new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => buffer.destroy(), buffer)};
        }};
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false,
            lazy as unknown as LazyFramebufferReadback);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.FRAMEBUFWIDTH] = 128;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        const submitColor = (encoder: GPUCommandEncoder, height = 2) => {
            frame.markColorRows(0, height);
            frame.stage(encoder, true);
            device.queue.submit([encoder.finish()]);
            assert.equal(frame.readback(), true);
        };
        try {
            const restore = device.createCommandEncoder();
            frame.select(state, false, restore);
            submitColor(restore);
            assert.equal(frame['depthSurface'].pendingStencil, undefined);

            const owner = frame['surface'];
            const stencil = owner.stencil!;
            const clear = device.createCommandEncoder();
            clear.beginRenderPass({colorAttachments: [], depthStencilAttachment: {...frame.pass.depthStencilAttachment!,
                stencilLoadOp: 'clear', stencilClearValue: 0xcd}}).end();
            frame.markStencilWritten();
            submitColor(clear);
            assert.ok(frame['depthSurface'].pendingStencil);

            data[GpuOpCodes.FRAMEBUFPTR] = aliased ? 0 : 0x40000;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
            const rgb = device.createCommandEncoder();
            frame.select(state, false, rgb);
            frame.ensureColorRows(0, 4, rgb);
            submitColor(rgb, 4);
            assert.ok(frame['depthSurface'].pendingStencil);
            if (aliased) assert.ok(owner.write?.pending.overwritten?.length);

            data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
            data[GpuOpCodes.FRAMEBUFPTR] = 0x20000;
            const next = device.createCommandEncoder();
            frame.select(state, false, next);
            const read = device.createBuffer({size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            next.copyBufferToBuffer(stencil, 0, read, 0, 4);
            device.queue.submit([next.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            assert.equal(new Uint32Array(read.getMappedRange())[0], aliased ? 0 : 0xcdcdcdcd);
            read.destroy();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    it('restores the inclusive scissor edge before a second RGB565 draw expands to it', async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), 2, false, {} as LazyFramebufferReadback);
        try {
            const plane = drawWidth * frame.capacity;
            const buffer = device.createBuffer({size: plane * snapshotBytesPerPixel,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint16Array(buffer.getMappedRange(), plane * 8, plane);
            for (let i = 0; i < words.length; i++) words[i] = i * 19;
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width: 256, stride: 256, rows: 160,
                format: PixelFormat.RGBA_5551, bytes: 2, size: 256 * 160 * 2, truncated: false}, snapshot, 0, 160);
            snapshot.release();
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.FRAMEBUFPTR] = 0x8000;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 128;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
            data[GpuOpCodes.SCISSOR2] = 127 | (128 << 10);
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            frame.ensureColorRows(0, 256, encoder);
            frame.ensureColorRows(0, 258);
            const read = device.createBuffer({size: 1024, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            encoder.copyTextureToBuffer({texture: frame.color, origin: [0, 257]}, {buffer: read}, [256, 1]);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange());
            assert.equal(actual.findIndex((value, i) => value !== (PixelConverter.unpackToRGBA(
                PixelFormat.RGBA_5650, ((128 * drawWidth + (i >> 1)) * 19) & 0xffff) >>> 0)), -1);
            read.unmap();
        } finally {
            frame.dispose();
            device.destroy();
        }
    });

    for (const scale of [1, 2]) it(`restores a growing RGB565 scissor on the GPU at ${scale}×`, async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No WebGPU adapter');
        const device = await adapter.requestDevice();
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = new Framebuffer(device, {} as GPUCanvasContext, memory, new GpuStats(), scale, false, {} as LazyFramebufferReadback);
        frame.allowEarlyColorRestore = true;
        try {
            const plane = drawWidth * frame.capacity;
            const buffer = device.createBuffer({size: plane * snapshotBytesPerPixel,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint16Array(buffer.getMappedRange(), plane * 8, plane);
            for (let i = 0; i < words.length; i++) words[i] = i * 19;
            buffer.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
                () => buffer.destroy(), buffer);
            frame['storeColor']({address: Memory.DEFAULT_FRAME_ADDRESS, width: 256, stride: 256, rows: 160,
                format: PixelFormat.RGBA_5650, bytes: 2, size: 256 * 160 * 2, truncated: false}, snapshot, 0, 160);
            snapshot.release();

            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.FRAMEBUFPTR] = 0x8000;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 128;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
            data[GpuOpCodes.SCISSOR2] = 127 | (15 << 10);
            const draws = device.createCommandEncoder();
            frame.select(state, false, draws);
            frame.ensureColorRows(0, 16 * scale, draws);
            frame.ensureColorRows(0, 34 * scale);
            frame.ensureColorRows(0, 65 * scale);

            const rows = [0, 33, 64];
            const width = 128 * scale, rowBytes = width * 4;
            const read = device.createBuffer({size: rows.length * rowBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
            for (const [i, y] of rows.entries()) {
                draws.copyTextureToBuffer({texture: frame.color, origin: [0, y * scale]},
                    {buffer: read, offset: i * rowBytes, bytesPerRow: rowBytes}, [width, 1]);
            }
            device.queue.submit([draws.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange());
            for (const [i, y] of rows.entries()) {
                const source = drawWidth * (64 + (y >> 1)) + (y & 1) * 128;
                for (let x = 0; x < width; x++) {
                    const word = ((source + Math.floor(x / scale)) * 19) & 0xffff;
                    const expected = PixelConverter.unpackToRGBA(PixelFormat.RGBA_5650, word) >>> 0;
                    assert.equal(actual[i * width + x], expected);
                }
            }
            read.unmap();
            read.destroy();
        } finally {
            frame.dispose();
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
