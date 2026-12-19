import '../src/emu/global';
import {assert, describe, it} from './@microtest';
import {createSharedMemory, Memory} from '../src/core/memory';
import {GpuOpCodes as Op} from '../src/core/gpu/gpu_opcodes';
import {GpuState, NumericEnum, PrimitiveType, VertexInfo} from '../src/core/gpu/gpu_state';
import {GpuStats} from '../src/core/gpu/gpu_stats';
import {maxTexturePlaneTriangles, OptimizedDrawBuffer, OptimizedDrawBufferTransfer} from '../src/core/gpu/gpu_vertex';
import {WebGpuPspDrawDriver} from '../src/core/gpu/webgpu/driver';
import {GPUBufferUsage, GPUMapMode} from '../src/core/gpu/webgpu/flags';
import {PixelFormat} from '../src/core/pixelformat';

function atlas() {
    const {memory} = createSharedMemory(undefined, 0x2000);
    const state = new GpuState();
    const data = state.data;
    const address = Memory.MAIN_OFFSET + 0x100;
    data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7) | NumericEnum.Float;
    data[Op.FRAMEBUFWIDTH] = 0x040200;
    data[Op.PSM] = data[Op.TPSM] = PixelFormat.RGBA_8888;
    data[Op.SCISSOR2] = data[Op.REGION2] = 479 | (271 << 10);
    data[Op.TEXTUREMAPENABLE] = 1;
    data[Op.TEXADDR0] = address & 0xffffff;
    data[Op.TEXBUFWIDTH0] = 0x080010;
    data[Op.TSIZE0] = 0x0404;
    data[Op.TFUNC] = 3 | 256;
    data[Op.TFLT] = 0x101;
    // Solid green tile surrounded by red, including the texels just outside its UV rectangle.
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const green = x >= 2 && x < 10 && y >= 2 && y < 10;
        memory.sw((address + (y * 16 + x) * 4) | 0x40000000, green ? 0xff00ff00 : 0xff0000ff);
    }
    return {state, memory, buffer: new OptimizedDrawBuffer(memory)};
}

// Inspect the host texture before the native-size VRAM resolve discards the edge samples.
async function pixels(driver: WebGpuPspDrawDriver) {
    const device = driver['device'];
    const width = 192, height = 96;
    const read = device.createBuffer({size: width * height * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
    try {
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({texture: driver['frame'].color}, {buffer: read, bytesPerRow: width * 4}, [width, height]);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const values = new Uint32Array(read.getMappedRange()).slice();
        read.unmap();
        return (x: number, y: number) => values[y * width + x] & 0xffffff;
    } finally {
        read.destroy();
    }
}

describe('WebGPU scaled edges', () => {
    it('samples the addressed texel at an exact integer UV on both halves of a strip', async () => {
        const {state, memory, buffer} = atlas();
        state.data[Op.TFLT] = 0;
        // At W=1, even a small reciprocal error moves UV (2, 2) onto the red border.
        const vertices = Float32Array.of(
            2, 2, 0, 0, 0,  2, 2, 16, 0, 0,
            2, 2, 0, 8, 0,  2, 2, 16, 8, 0);
        buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            assert.equal(color(1, 1), 0x00ff00);
            assert.equal(color(14, 6), 0x00ff00);
        } finally {
            driver.dispose();
        }
    });

    it('covers a diagonal shared by a batched mesh and an individual texture plane', async () => {
        const {state, memory, buffer} = atlas();
        // Put the shared edge one GE subpixel past the pixel centers. Split
        // the square across the two triangle paths used by the renderer.
        const triangle = (xy: number[][], count: number) => {
            const vertices = xy.flatMap(([x,y]) => [6, 6, x + 1 / 16, y, 0]);
            const data = Float32Array.from(Array.from({length: count}, () => vertices).flat());
            buffer.addVertices(new Uint8Array(data.buffer), count * 3, data.byteLength);
            return buffer.createBatch(state, PrimitiveType.Triangles);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            triangle([[2,2],[2,18],[18,2]], maxTexturePlaneTriangles + 1),
            triangle([[2,18],[18,18],[18,2]], 1),
        ]);
        for (const scale of [1, 2, 3, 4]) {
            memory.reset();
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480 * scale, 272 * scale), new GpuStats(), memory);
            try {
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                let holes = 0;
                let extra = 0;
                for (let y = 0; y < 20 * scale; y++) for (let x = 0; x < 20 * scale; x++) {
                    if (x >= 2 * scale && y >= 2 * scale && x < 18 * scale && y < 18 * scale) {
                        if (color(x, y) !== 0x00ff00) holes++;
                    } else if (color(x, y) !== 0) extra++;
                }
                assert.equal(holes, 0);
                assert.equal(extra, 0);
            } finally {
                driver.dispose();
            }
        }
    });

    it('keeps neighbouring texels out of aligned, half-pixel and stretched sprites', async () => {
        const {state, memory, buffer} = atlas();
        const sprite = (x: number, size: number, offset = 0) => [
            2 + offset, 2 + offset, x + offset, 2 + offset, 0,
            10 + offset, 10 + offset, x + size + offset, 2 + size + offset, 0,
        ];
        const vertices = Float32Array.of(...sprite(2, 8), ...sprite(14, 8, 0.5), ...sprite(26, 16),
            1.75, 2, 44, 2, 0, 9.75, 10, 52, 10, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 8, new VertexInfo().setState(state));
        const batch = buffer.createBatch(state, PrimitiveType.Sprites);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.preciseBlending = true;
            driver.setFramebufferSize(960, 544);
            await driver.drawBatchesTransfer(transfer);
            const precise = await pixels(driver);
            assert.ok((precise(4, 4) & 255) > 0);
            driver.preciseBlending = false;
            for (const scale of [2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                // A fractional UV offset must retain the intended interpolation.
                const fractional = color(44 * scale, 4 * scale);
                assert.ok((fractional & 255) > 0 && (fractional & 0xff00) > 0);
                for (const [left, size] of [[2, 8], [14, 8], [26, 16]]) {
                    for (let y = -1; y <= size * scale; y++) for (let x = -1; x <= size * scale; x++) {
                        const inside = x >= 0 && y >= 0 && x < size * scale && y < size * scale;
                        assert.equal(color(left * scale + x, 2 * scale + y), inside ? 0x00ff00 : 0);
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });
});
