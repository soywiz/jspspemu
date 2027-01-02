import '../src/emu/global';
import {assert, describe, it, Object_definePropertyTemporarilly} from './@microtest';
import {createSharedMemory, Memory} from '../src/core/memory';
import {GpuOpCodes as Op} from '../src/core/gpu/gpu_opcodes';
import {ColorEnum, GpuState, NumericEnum, PrimitiveType, StencilOperationEnum, TestFunctionEnum, VertexInfo} from '../src/core/gpu/gpu_state';
import {GpuStats} from '../src/core/gpu/gpu_stats';
import {batchState, maxTexturePlaneTriangles, OptimizedDrawBuffer, OptimizedDrawBufferTransfer, releaseResidentTexture} from '../src/core/gpu/gpu_vertex';
import {Framebuffer, ResidentFramebufferTexture} from '../src/core/gpu/webgpu/framebuffer';
import {FramebufferSnapshot, type LazyFramebufferReadback} from '../src/core/gpu/webgpu/readback';
import {Clear} from '../src/core/gpu/webgpu/commands';
import {primitiveIndices, WebGpuPspDrawDriver} from '../src/core/gpu/webgpu/driver';
import {primitiveIndexFeature} from '../src/core/gpu/webgpu/shaders';
import {GPUBufferUsage, GPUMapMode} from '../src/core/gpu/webgpu/flags';
import {PixelFormat} from '../src/core/pixelformat';
import {MathFloat} from '../src/global/math';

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
async function pixels(driver: WebGpuPspDrawDriver, height = 96) {
    const device = driver['device'];
    const width = 192;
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
    it('preserves projected depth across the near plane', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | (ColorEnum.Color5551 << 2);
        data[Op.CLIPENABLE] = data[Op.ZTESTENABLE] = 1;
        data[Op.ZBUFPTR] = 0xcc000;
        data[Op.ZBUFWIDTH] = 512;
        data[Op.MAXZ] = 65535;
        data[Op.VIEWPORTX1] = float24(24);
        data[Op.VIEWPORTY1] = float24(-12);
        data[Op.VIEWPORTZ1] = float24(-32767.5);
        data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(2048);
        data[Op.VIEWPORTZ2] = float24(32767.5);
        data[Op.OFFSETX] = (2048 - 24) * 16;
        data[Op.OFFSETY] = (2048 - 12) * 16;
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-1,0]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);

        const format = new VertexInfo().setState(state);
        const triangle = (color: number, positions: number[][]) => {
            const bytes = new Uint8Array(positions.length * format.size);
            const view = new DataView(bytes.buffer);
            for (const [i, position] of positions.entries()) {
                const base = i * format.size;
                view.setUint16(base + format.colorOffset, color, true);
                for (const [axis, value] of position.entries()) {
                    view.setFloat32(base + format.positionOffset + axis * 4, value, true);
                }
            }
            buffer.addVertices(bytes, positions.length, bytes.length);
            return buffer.createBatch(state, PrimitiveType.Triangles);
        };
        data[Op.ZTST] = TestFunctionEnum.Always;
        const background = triangle(0x83e0, [[-1,-1,-1], [1,-1,-1], [0,1,-1]]);
        data[Op.ZTST] = TestFunctionEnum.GreaterOrEqual;
        // The near plane intersects the red triangle at w=0.5. At screen
        // center its reversed depth must be greater than the green plane's.
        const foreground = triangle(0x801f, [[-1,-1,-2], [1,-1,-2], [0,0.5,0]]);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, foreground]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
        try {
            await driver.drawBatchesTransfer(transfer);
            const read = await pixels(driver);
            assert.equal(read(96, 48), 0x0000ff);
            assert.equal(read(96, 30), 0x00ff00);
        } finally {
            driver.dispose();
        }
    });

    it('matches projected rectangle colors and coverage against scaled GE points', async () => {
        const render = async (optimized: boolean) => {
            const {state, memory, buffer} = atlas();
            const data = state.data;
            const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
            data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | (ColorEnum.Color8888 << 2);
            data[Op.SHADEMODE] = 1;
            data[Op.TEXTUREMAPENABLE] = 0;
            data[Op.FOGENABLE] = data[Op.ALPHABLENDENABLE] = 1;
            data[Op.ALPHA] = 0x32;
            data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(24);
            data[Op.VIEWPORTY1] = data[Op.VIEWPORTY2] = float24(12);
            data[Op.VIEWPORTZ1] = data[Op.VIEWPORTZ2] = float24(32767);
            data[Op.FCOL] = 0x705918;
            data[Op.FFAR] = float24(0.75);
            data[Op.FDIST] = float24(1);
            state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
            state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
            state.viewMatrix.set(state.worldMatrix);

            const format = new VertexInfo().setState(state);
            const bytes = new Uint8Array(4 * format.size), view = new DataView(bytes.buffer);
            for (const [i, [x, y]] of [[-0.8, -0.75], [0.8, -0.75], [0.8, 0.75], [-0.8, 0.75]].entries()) {
                const base = i * format.size, pos = base + format.positionOffset;
                view.setUint32(base + format.colorOffset, 0x952be5cf, true);
                view.setFloat32(pos, x, true);
                view.setFloat32(pos + 4, y, true);
                view.setFloat32(pos + 8, 0, true);
            }
            buffer.addVertices(bytes, 4, bytes.length);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.TriangleFan)]);
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
            try {
                driver.preciseBlending = false;
                const rasterize = driver['rasterizeTriangleBatch'].bind(driver);
                let primitive: PrimitiveType | undefined;
                driver['rasterizeTriangleBatch'] = (...args) => {
                    const result = optimized ? rasterize(...args) :
                        Object_definePropertyTemporarilly(driver['frame'], 'ratio', {value: 1}, () => rasterize(...args));
                    primitive = result?.primitive;
                    return result;
                };
                await driver.drawBatchesTransfer(transfer);
                assert.equal(primitive, optimized ? PrimitiveType.Triangles : PrimitiveType.Points);
                return await pixels(driver);
            } finally {
                driver.dispose();
            }
        };
        const points = await render(false), quad = await render(true);
        assert.notEqual(points(96, 48), points(0, 0));
        for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(quad(x, y), points(x, y));
    });

    it('matches the dynamic WebKit shader for lit and fogged meshes with and without dithering at 4x', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = NumericEnum.Float | (NumericEnum.Float << 5) | (NumericEnum.Float << 7);
        data[Op.SHADEMODE] = 1;
        data[Op.PSM] = PixelFormat.RGBA_5551;
        data[Op.ZBUFPTR] = 0xcc000;
        data[Op.ZBUFWIDTH] = 512;
        data[Op.MAXZ] = 65535;
        data[Op.ZTESTENABLE] = data[Op.LIGHTINGENABLE] = data[Op.FOGENABLE] = 1;
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(24);
        data[Op.VIEWPORTY1] = data[Op.VIEWPORTY2] = float24(12);
        data[Op.VIEWPORTZ1] = data[Op.VIEWPORTZ2] = float24(32767);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        data[Op.TFUNC] = 0;
        data[Op.AMBIENTCOLOR] = data[Op.MATERIALAMBIENT] = 0xffffff;
        data[Op.MATERIALALPHA] = data[Op.AMBIENTALPHA] = 255;
        data[Op.FCOL] = 0x746597;
        data[Op.FFAR] = float24(0.75);
        data[Op.FDIST] = float24(1);
        data[Op.DTH0] = data[Op.DTH2] = 0x3d3d;
        data[Op.DTH1] = data[Op.DTH3] = 0xf1f1;
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const transfer = (strip: boolean) => {
            data[Op.CLIPENABLE] = Number(strip);
            const count = maxTexturePlaneTriangles * 3 + 6;
            const vertices = new Float32Array(count * 8);
            const order = strip ? [0, 1, 2, 3] : [0, 1, 2, 2, 1, 3];
            for (let i = 0; i < count; i++) {
                const corner = order[Math.min(i, order.length - 1)], x = corner & 1, y = corner >> 1;
                vertices.set([x, y, 0, 0, 1, x * 2 - 1, y * 2 - 1, x / 4], i * 8);
            }
            buffer.addVertices(new Uint8Array(vertices.buffer), count, vertices.byteLength);
            return OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
                buffer.createBatch(state, strip ? PrimitiveType.TriangleStrip : PrimitiveType.Triangles),
            ]);
        };
        const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false).finally(() => {
            if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
            else Reflect.deleteProperty(navigator, 'userAgent');
        });
        try {
            driver.preciseBlending = false;
            driver.textureScaling = 'off';
            const commands = driver['commands'];
            const device = driver['device'];
            const compile = device.createRenderPipelineAsync.bind(device);
            const pending: Promise<GPURenderPipeline>[] = [];
            device.createRenderPipelineAsync = descriptor => {
                const request = compile(descriptor);
                pending.push(request);
                return request;
            };
            const pipeline = commands['pipeline'].bind(commands);
            let selected: GPURenderPipeline | undefined;
            commands['pipeline'] = state => selected = pipeline(state);
            const variants = [[false, true], [true, true], [false, false], [true, false]];
            for (const [index, [strip, dither]] of variants.entries()) {
                await driver.reset();
                data[Op.DITHERENABLE] = Number(dither);
                const mesh = transfer(strip);
                await driver.drawBatchesTransfer(mesh);
                const control = await pixels(driver);
                const colors = new Set<number>();
                for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) colors.add(control(x, y));
                assert.ok(colors.size > 10, 'The fixture must exercise texture and fog');
                for (let draw = 1; draw < 40; draw++) await driver.drawBatchesTransfer(mesh);
                assert.equal(pending.length, index + 1);
                const optimized = await pending[index];
                await driver.reset();
                await driver.drawBatchesTransfer(mesh);
                assert.equal(selected, optimized);
                const actual = await pixels(driver);
                for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) {
                    assert.equal(actual(x, y), control(x, y));
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('preserves blends at and around an occluding depth when using a depth snapshot', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.ZBUFPTR] = 0xcc000;
        data[Op.ZBUFWIDTH] = 512;
        data[Op.ZTESTENABLE] = 1;
        data[Op.PMSKA] = 255;
        data[Op.ALPHA] = 0x32;
        const quad = (left: number, right: number, depth: number, textured: boolean) => {
            data[Op.TEXTUREMAPENABLE] = Number(textured);
            const vertices = new Float32Array(30);
            for (const [index, [x, y]] of [[left, 0], [right, 0], [left, 24], [left, 24], [right, 0], [right, 24]].entries()) {
                vertices.set([x === left ? 2 : 12, 4, x, y, depth], index * 5);
            }
            const bytes = new Uint8Array(vertices.buffer);
            buffer.addVertices(bytes, 6, bytes.length);
            return buffer.createBatch(state, PrimitiveType.Triangles);
        };
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let x = 0; x < 16; x++) memory.sw((address + (4 * 16 + x) * 4) | 0x40000000, 0x80000000 | x * 16 | (255 - x * 16) << 8);
        data[Op.ZTST] = TestFunctionEnum.Always;
        const base = quad(0, 48, 0x3000, false);
        data[Op.ALPHABLENDENABLE] = data[Op.ZMSK] = 1;
        data[Op.ZTST] = TestFunctionEnum.LessOrEqual;
        const blends = [0x2fff, 0x3000, 0x3001].map((depth, index) => quad(index * 12, (index + 1) * 12, depth, true));
        data[Op.ALPHABLENDENABLE] = data[Op.ZMSK] = 0;
        data[Op.ZTST] = TestFunctionEnum.Always;
        const farther = quad(36, 48, 0x3200, false);
        data[Op.ALPHABLENDENABLE] = data[Op.ZMSK] = 1;
        data[Op.ZTST] = TestFunctionEnum.LessOrEqual;
        const afterWrite = quad(36, 48, 0x3100, true);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [base, ...blends, farther, afterWrite]);

        const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false).finally(() => {
            if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
            else Reflect.deleteProperty(navigator, 'userAgent');
        });
        try {
            const commands = driver['commands'], device = driver['device'];
            const compile = device.createRenderPipelineAsync.bind(device);
            let scheduled: Promise<GPURenderPipeline> | undefined;
            device.createRenderPipelineAsync = descriptor => scheduled = compile(descriptor);
            const copy = commands.copyDepthStencil.bind(commands);
            let copies = 0;
            commands.copyDepthStencil = (...args) => { if (!commands['depthCopied']) copies++; copy(...args); };
            await driver.drawBatchesTransfer(transfer);
            assert.equal(copies, 0);
            assert.ok(scheduled, 'The fixture must request a depth-tested blend pipeline');
            await scheduled;
            const control = await pixels(driver);
            assert.notEqual(control(24, 40), control(120, 40), 'A blend in front of the occluder must be visible');
            assert.equal(control(24, 40), control(72, 40), 'Equal depth must pass the native test');
            assert.equal(control(24, 40), control(168, 40), 'A depth write must expose a formerly occluded fragment');

            await driver.reset();
            await driver.drawBatchesTransfer(transfer);
            const optimized = await pixels(driver);
            assert.equal(copies, 2, 'Read-only blends share the copy until the next depth write');
            for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) {
                assert.equal(optimized(x, y), control(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('draws packed byte morph targets with the same lighting, textures and coverage as decoded targets', async () => {
        const render = async (target: number, packed: boolean) => {
            const {state, memory, buffer} = atlas();
            const data = state.data;
            const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
            data[Op.VERTEXTYPE] = NumericEnum.Byte | (ColorEnum.Color5650 << 2) | (NumericEnum.Byte << 5) |
                (NumericEnum.Byte << 7) | (1 << 18);
            data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(24);
            data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
            data[Op.TFUNC] = 0;
            data[Op.LIGHTINGENABLE] = data[Op.LIGHTENABLE0] = 1;
            data[Op.MATERIALUPDATE] = 3;
            data[Op.MATERIALALPHA] = data[Op.AMBIENTALPHA] = 255;
            data[Op.AMBIENTCOLOR] = 0x777777;
            data[Op.LZP0] = float24(1);
            data[Op.DLC0] = 0x999999;
            const firstWeight = [1, 0, 0.25][target];
            data[Op.MORPHWEIGHT0] = float24(firstWeight);
            data[Op.MORPHWEIGHT0 + 1] = float24(1 - firstWeight);
            state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
            state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
            state.viewMatrix.set(state.worldMatrix);
            const format = new VertexInfo().setState(state);
            const bytes = new Uint8Array(3 * format.size * 2);
            const view = new DataView(bytes.buffer);
            for (const [vertex, [x, y]] of [[-90,-70],[100,-56],[-70,111]].entries()) {
                for (let targetIndex = 0; targetIndex < 2; targetIndex++) {
                    const start = (vertex * 2 + targetIndex) * format.size;
                    view.setUint8(start + format.textureOffset, [0,74,164][vertex] + 8 * targetIndex);
                    view.setUint8(start + format.textureOffset + 1, [14,205,127][vertex] + 7 * targetIndex);
                    view.setUint16(start + format.colorOffset, [0xffff,0xaffb,0x77ae][vertex] - (targetIndex ? 0x4084 : 0), true);
                    view.setInt8(start + format.normalOffset + 1, targetIndex ? 90 : -17);
                    view.setInt8(start + format.normalOffset + 2, targetIndex ? 65 : 121);
                    view.setInt8(start + format.positionOffset, x + targetIndex * 12);
                    view.setInt8(start + format.positionOffset + 1, y - targetIndex * 10);
                }
            }
            buffer.addVertices(bytes, 3, bytes.byteLength);
            const batch = buffer.createBatch(state, PrimitiveType.Triangles);
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
            try {
                if (!packed) driver['morphVertices'].selectPackedTarget = () => false;
                const sizes: number[] = [];
                const load = driver['commands'].load.bind(driver['commands']);
                driver['commands'].load = (vertices, ...args) => { sizes.push(vertices.byteLength); return load(vertices, ...args); };
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                const color = await pixels(driver, 192);
                const colors = Uint32Array.from({length: 192 * 192}, (_, index) => color(index % 192, Math.floor(index / 192)));
                return {colors, sizes, sourceBytes: bytes.byteLength};
            } finally {
                driver.dispose();
            }
        };
        let first = new Uint32Array(0);
        for (const target of [0, 1, 2]) {
            const decoded = await render(target, false);
            const packed = await render(target, true);
            assert.ok(decoded.colors.some(color=>color !== 0), 'Fixture must produce pixels');
            const distinct = new Set(decoded.colors);
            assert.ok(distinct.size > 10, 'Fixture must use both texture and interpolated vertex color');
            if (!target) first = decoded.colors;
            else assert.ok(decoded.colors.some((pixel,index)=>pixel !== first[index]), 'Targets must differ');
            const mismatches = decoded.colors.reduce((count,color,index)=>count+Number(color !== packed.colors[index]),0);
            assert.equal(mismatches, 0, `Mismatched pixels for morph target ${target}`);
            assert.equal(packed.sizes.join(), target === 2 ? decoded.sizes.join() : String(packed.sourceBytes));
        }
    });

    it('keeps clear depth through a clipped draw and invalidates it for an encoded draw', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, offset = 0xcc000;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.ZBUFPTR] = offset;
        data[Op.ZBUFWIDTH] = 512;
        data[Op.ZTESTENABLE] = 1;
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        const format = new VertexInfo().setState(state);
        const sprite = (top: number, bottom: number, depth: number, clear = false) => {
            data[Op.CLEAR] = clear ? (4 << 8) | 1 : 0;
            const vertices = Int16Array.of(0, top, depth, 480, bottom, depth);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, format);
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
        try {
            driver.enableLazyReadback = true;
            const draw = async (batches: ReturnType<typeof sprite>[]) => {
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches));
                buffer.reset();
            };
            const depth = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + offset + 2 * (8 * 512 + 8);
            await draw([sprite(0, 272, 0x3456, true), sprite(300, 320, 0x789a)]);
            assert.equal(driver['frame'].depthClear?.value, 0x3456);
            assert.equal(memory.lhu(depth), 0x3456);
            await draw([sprite(0, 16, 0x789a)]);
            assert.equal(driver['frame'].depthClear, undefined);
            assert.equal(memory.lhu(depth), 0x789a);
        } finally {
            driver.dispose();
        }
    });

    it('draws buffered texture planes with the same pixels as separate triangles', async () => {
        const values = Float32Array.of(1,1, 4,4,0, 13,1, 40,4,0, 1,13, 4,20,0, 8,8, 40,20,0);
        const render = async (grouped: boolean, dynamicEffects = false) => {
            const {state, memory, buffer} = atlas();
            const bytes = new Uint8Array(values.buffer), stride = 20;
            const append = (indices: number[], primitive: PrimitiveType) => {
                const vertices = new Uint8Array(indices.length * stride);
                for (const [slot, index] of indices.entries()) vertices.set(bytes.subarray(index * stride, (index + 1) * stride), slot * stride);
                buffer.addVertices(vertices, indices.length, vertices.length);
                return buffer.createBatch(state, primitive);
            };
            const batches = grouped ? [append([0,1,2,3], PrimitiveType.TriangleStrip)] :
                [append([0,1,2], PrimitiveType.Triangles), append([2,1,3], PrimitiveType.Triangles)];
            const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
            if (dynamicEffects) Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory).finally(() => {
                if (!dynamicEffects) return;
                if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
                else Reflect.deleteProperty(navigator, 'userAgent');
            });
            try {
                const commands = driver['commands'], draw = commands.draw;
                assert.equal(commands.dynamicEffects, dynamicEffects);
                const draws: number[] = [];
                commands.draw = function (...args) {
                    if (dynamicEffects) assert.equal(args[0].shader, undefined);
                    draws.push(args[3]);
                    return draw.apply(this, args);
                };
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches, grouped ? 'ge-worker' : false);
                buffer.reset();
                buffer.addVerticesData(new Uint8Array(4 * stride).fill(0xa5), 4 * stride);
                await driver.drawBatchesTransfer(transfer);
                return {draws, pixel: await pixels(driver)};
            } finally {
                driver.dispose();
            }
        };
        const adapter = await navigator.gpu.requestAdapter();
        const separate = await render(false), grouped = await render(true), dynamic = await render(true, true);
        assert.equal(separate.draws.join(), '3,3');
        assert.equal(grouped.draws.join(), adapter?.features.has(primitiveIndexFeature) ? '6' : '3,3');
        assert.equal(dynamic.draws.join(), grouped.draws.join());
        assert.notEqual(separate.pixel(30, 30), separate.pixel(155, 18));
        for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) {
            const expected = separate.pixel(x, y);
            assert.equal(grouped.pixel(x, y), expected);
            assert.equal(dynamic.pixel(x, y), expected);
        }
    });

    it('matches pretransformed triangles for unsigned and non-unit bone weights', async () => {
        const mesh = async (kind: NumericEnum, weights: [number, number]) => {
            const {state, memory, buffer} = atlas();
            const data = state.data;
            data[Op.TEXTUREMAPENABLE] = 0;
            data[Op.MATERIALAMBIENT] = 0x00ff00;
            data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | (kind << 9) | (kind ? 1 << 14 : 0);
            const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
            data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
            const affine = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
            state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
            state.worldMatrix.set(affine);
            state.viewMatrix.set(affine);
            state.skinning.boneMatrices[0].set(affine);
            state.skinning.boneMatrices[1].set(affine);
            state.skinning.boneMatrices[1][9] = 1/4;
            const format = new VertexInfo().setState(state);
            const bytes = new Uint8Array(3 * format.size);
            const view = new DataView(bytes.buffer);
            for (const [i, [x, y]] of [[0,0], [1/4,0], [0,1/4]].entries()) {
                const start = i * format.size;
                for (const [j, weight] of weights.entries()) {
                    if (kind === NumericEnum.Byte) view.setUint8(start + j, weight);
                    if (kind === NumericEnum.Short) view.setUint16(start + j * 2, weight, true);
                    if (kind === NumericEnum.Float) view.setFloat32(start + j * 4, weight, true);
                }
                const p = start + format.positionOffset;
                view.setFloat32(p, kind ? x : x * (255/128) + 153/512, true);
                view.setFloat32(p + 4, kind ? y : y * (255/128), true);
            }
            buffer.addVertices(bytes, 3, bytes.byteLength);
            const batch = buffer.createBatch(state, PrimitiveType.Triangles);
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory);
            try {
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                return await pixels(driver, 96);
            } finally {
                driver.dispose();
            }
        };
        const reference = await mesh(NumericEnum.Void, [0,0]);
        assert.equal(reference(90, 72), 0x00ff00);
        for (const [kind, weights] of [
            [NumericEnum.Byte, [102,153]], [NumericEnum.Short, [26112,39168]], [NumericEnum.Float, [102/128,153/128]],
        ] as [NumericEnum, [number, number]][]) {
            const skinned = await mesh(kind, weights);
            let mismatches = 0;
            for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) {
                if (skinned(x,y) !== reference(x,y)) mismatches++;
            }
            assert.equal(mismatches, 0);
        }
    });

    it('keeps a through point with a screen-sized scissor out of the next live surface', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS;
        const scene = address + 0x4c000;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        data[Op.FRAMEBUFPTR] = scene & 0xffffff;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            const frame = driver['frame'];
            data[Op.MATERIALAMBIENT] = 0xff00;
            const sprite = Int16Array.of(0,0,0, 480,272,0);
            buffer.addSpriteVertices(new Uint8Array(sprite.buffer), 2, new VertexInfo().setState(state));
            const background = buffer.createBatch(state, PrimitiveType.Sprites);
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background]));
            const original = frame['surface'];
            buffer.reset();
            data[Op.FRAMEBUFPTR] = 0;
            data[Op.SCISSOR1] = 480;
            data[Op.SCISSOR2] = data[Op.REGION2] = 991 | (271 << 10);
            data[Op.MATERIALAMBIENT] = 0xff;
            const point = Int16Array.of(480,7,0);
            buffer.addVertices(new Uint8Array(point.buffer), 1, point.byteLength);
            const probe = buffer.createBatch(state, PrimitiveType.Points);
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [probe]));
            assert.equal(frame['surface'].write!.firstRow, 7);
            assert.equal(frame['surface'].write!.endRow, 8);
            assert.equal(memory.lwu(address + (7 * 512 + 480) * 4) & 0xffffff, 0xff);
            // The mapped readback path may have resolved the native bytes.
            // The point must still leave the original scaled scanout valid.
            assert.ok(original.scanoutValid);
            assert.equal(memory.lwu(scene) & 0xffffff, 0xff00);
        } finally {
            driver.dispose();
        }
    });

    it('keeps through strips with a full LCD scissor out of adjacent VRAM', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS;
        const next = address + 64 * 64 * 2;
        memory.sh(next, 0x1234);
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.PSM] = PixelFormat.RGBA_5551;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7);
        data[Op.MATERIALAMBIENT] = 0xff;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            // Degenerate triangles separate the strips. Only the last vertices reach row 63.
            const strip = Float32Array.of(0,0,0, 32,0,0, 0,32,0, 32,32,0, 32,32,0,
                32,0,0, 32,0,0, 64,0,0, 32,64,0, 64,64,0);
            buffer.addVertices(new Uint8Array(strip.buffer), 10, strip.byteLength);
            const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
            const write = driver['frame']['surface'].write!;
            assert.equal(write.endRow, 64);
            assert.equal(memory.lhu(next), 0x1234);
            assert.ok(memory.hasPendingVramWrite(address, write.pending));
            assert.equal(memory.lhu(next - 2) & 0x7fff, 0x1f);
        } finally {
            driver.dispose();
        }
    });

    it('clips a wide scissor at both inclusive drawing region ends before a full page download', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS;
        const pixel = (x: number, y: number) => address + (y * 512 + x) * 2;
        memory.sw(pixel(480, 231), 0xff242b36);
        memory.sh(pixel(479, 232), 0x1234);
        data[Op.PSM] = PixelFormat.RGBA_5551;
        data[Op.SCISSOR1] = 448;
        data[Op.SCISSOR2] = 511 | (271 << 10);
        data[Op.REGION2] = 479 | (231 << 10);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.MATERIALAMBIENT] = 0xff;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7);
        const strip = Float32Array.of(432,216,0, 496,216,0, 432,256,0, 496,256,0);
        buffer.addVertices(new Uint8Array(strip.buffer), 4, strip.byteLength);
        const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
            memory.flushVramWrites();
            assert.equal(memory.lhu(pixel(447, 231)), 0);
            assert.equal(memory.lhu(pixel(479, 231)) & 0x7fff, 0x1f);
            assert.equal(memory.lwu(pixel(480, 231)), 0xff242b36);
            assert.equal(memory.lhu(pixel(479, 232)), 0x1234);
        } finally {
            driver.dispose();
        }
    });

    it('keeps palettes in LCD row padding independent until a draw reaches column 480', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS;
        const palette = address + 104 * 1024 + 960;
        memory.sh(palette, 0x1234);
        data[Op.PSM] = PixelFormat.RGBA_5551;
        data[Op.SCISSOR2] = data[Op.REGION2] = 511 | (271 << 10);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.MATERIALAMBIENT] = 0xff;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            const draw = async (right: number) => {
                buffer.reset();
                data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
                const sprite = Int16Array.of(0,0,0, 480,272,0);
                buffer.addSpriteVertices(new Uint8Array(sprite.buffer), 2, new VertexInfo().setState(state));
                const background = buffer.createBatch(state, PrimitiveType.Sprites);
                data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7);
                const strip = Float32Array.of(448,100,0, right,100,0, 448,120,0, right,120,0);
                buffer.addVertices(new Uint8Array(strip.buffer), 4, strip.byteLength);
                const overlay = buffer.createBatch(state, PrimitiveType.TriangleStrip);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, overlay]));
                return driver['frame']['surface'].write!;
            };
            // A game can DMA the page to main RAM and scan out from there.
            const offscreen = await draw(480);
            assert.equal(memory.lhu(palette), 0x1234);
            assert.ok(memory.hasPendingVramWrite(address, offscreen.pending));
            driver.presentDisplay({address, pixelFormat: PixelFormat.RGBA_5551, bufferWidth: 512});
            const first = await draw(480);
            assert.equal(first.target.width, 512);
            assert.equal(memory.lhu(palette), 0x1234);
            assert.ok(memory.hasPendingVramWrite(address, first.pending));
            assert.equal(memory.lhu(palette - 2) & 0x7fff, 0x1f);
            await draw(481);
            // A narrower follow-up must retain the previous change outside the LCD.
            const last = await draw(480);
            // The HUD reaches the padding at rows 100..119 only. A CLUT
            // further down the same page still belongs to the CPU.
            memory.readBytes(address + 231 * 1024 + 960, 64);
            assert.ok(memory.hasPendingVramWrite(address, last.pending));
            assert.equal(memory.lhu(palette) & 0x7fff, 0x1f);
            assert.ok(!memory.hasPendingVramWrite(address, last.pending));
        } finally {
            driver.dispose();
        }
    });

    it('keeps both 480-pixel display pages in a single 1024-pixel RGB565 row', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0xd4000;
        data[Op.FRAMEBUFPTR] = base & 0xffffff;
        data[Op.FRAMEBUFWIDTH] = 0x040400;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.SCISSOR2] = data[Op.REGION2] = 0xfffff;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        const page = (left: number, color: number) => {
            data[Op.MATERIALAMBIENT] = color;
            data[Op.MATERIALALPHA] = 255;
            const vertices = [];
            for (let x = left; x < left + 480; x += 32) vertices.push(x, 0, 0, x + 32, 272, 0);
            buffer.addSpriteVertices(new Uint8Array(Int16Array.from(vertices).buffer), 30, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [page(0, 0xff), page(480, 0xff00)]);
        for (const scale of [1, 2]) {
            memory.reset();
            memory.sh(base + 960 * 2, 0x1234);
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480 * scale, 272 * scale), new GpuStats(), memory, false);
            try {
                await driver.drawBatchesTransfer(transfer);
                for (const y of [0, 135, 271]) {
                    const row = base + y * 2048;
                    for (const x of [0, 31, 32, 479]) {
                        assert.equal(memory.lhu(row + x * 2), 0x001f);
                        assert.equal(memory.lhu(row + (480 + x) * 2), 0x07e0);
                    }
                }
                assert.equal(memory.lhu(base + 960 * 2), 0x1234);
                for (const address of [base, base + 960, base]) {
                    assert.ok(driver.presentDisplay({address, pixelFormat: PixelFormat.RGBA_5650, bufferWidth: 1024}));
                }
                assert.ok(driver['frame'].restoreDisplay({address: base + 960, pixelFormat: PixelFormat.RGBA_5650, bufferWidth: 1024}));
            } finally {
                driver.dispose();
            }
        }
    });

    it('renders a sprite strip in the last columns of a wide RGB565 target without touching either neighbour', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0x20000;
        data[Op.FRAMEBUFPTR] = base & 0xffffff;
        data[Op.FRAMEBUFWIDTH] = 0x040400;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.SCISSOR2] = data[Op.REGION2] = 1023 | (63 << 10);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        data[Op.MATERIALAMBIENT] = 0xff00;
        data[Op.MATERIALALPHA] = 255;
        const vertices = Int16Array.of(960, 0, 0, 1024, 64, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        for (const scale of [1, 4]) {
            memory.reset();
            memory.getPointerU16Array(base, 65 * 2048).fill(0xcafe);
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480 * scale, 272 * scale), new GpuStats(), memory, false);
            try {
                await driver.drawBatchesTransfer(transfer);
                for (const y of [0, 31, 63]) {
                    const row = base + y * 2048;
                    assert.equal(memory.lhu(row + 960 * 2), 0x07e0);
                    assert.equal(memory.lhu(row + 1023 * 2), 0x07e0);
                    assert.equal(memory.lhu(row + 959 * 2), 0xcafe);
                    assert.equal(memory.lhu(row + 2048), 0xcafe);
                }
                assert.equal(memory.lhu(base + 64 * 2048 + 960 * 2), 0xcafe);
            } finally {
                driver.dispose();
            }
        }
    });

    it('keeps the full PSP pixel width of untextured 16-bit dialogue borders', async () => {
        const {state, memory, buffer} = atlas();
        state.data[Op.TEXTUREMAPENABLE] = 0;
        state.data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        state.data[Op.MATERIALAMBIENT] = 0x0080ff;
        state.data[Op.MATERIALALPHA] = 255;
        const vertices = Int16Array.of(3, 5, -1, 21, 5, -1, 22, 6, -1, 22, 18, -1);
        buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Lines)]);
        for (const scale of [1, 2, 3, 4]) {
            // A previous 1× resolve would fill the missing samples on resize.
            memory.reset();
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480 * scale, 272 * scale), new GpuStats(), memory);
            try {
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let i = 0; i < scale; i++) {
                    assert.equal(color(10 * scale, 5 * scale + i), 0x0080ff);
                    assert.equal(color(22 * scale + i, 12 * scale), 0x0080ff);
                }
                assert.equal(color(10 * scale, 5 * scale - 1), 0);
                assert.equal(color(23 * scale, 12 * scale), 0);
            } finally {
                driver.dispose();
            }
        }
    });

    it('centers scaled 3D lines on both axes with face culling enabled', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = NumericEnum.Float << 7;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.MATERIALAMBIENT] = 0x0080ff;
        data[Op.MATERIALALPHA] = 255;
        data[Op.CULLFACEENABLE] = 1;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(32);
        data[Op.VIEWPORTY1] = float24(-16);
        data[Op.VIEWPORTY2] = float24(16);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        // (16,8) to (32,8) to (32,16), then a repeated endpoint.
        const vertices = Float32Array.of(-0.5,0.5,0, 0,0.5,0, 0,0,0, 0,0,0);
        buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        const batch = buffer.createBatch(state, PrimitiveType.LineStrip);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            for (let i = -3; i <= 2; i++) {
                const expected = i >= -2 && i < 2 ? 0x0080ff : 0;
                assert.equal(color(24 * 4, 8 * 4 + i), expected);
                assert.equal(color(32 * 4 + i, 12 * 4), expected);
            }
            assert.equal(color(30 * 4, 12 * 4), 0);
        } finally {
            driver.dispose();
        }
    });

    it('compares masked source RGB before writing color or stencil', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const sprite = (x: number, func: TestFunctionEnum) => {
            data[Op.CTST] = func;
            const vertices = Float32Array.of(0, 0, x, 0, 0, 16, 16, x + 16, 16, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        data[Op.COLORTESTENABLE] = 1;
        data[Op.CMSK] = 0xff00;
        data[Op.CREF] = 0xffff80;
        const batches = [sprite(0, TestFunctionEnum.Equal), sprite(16, TestFunctionEnum.NotEqual),
            sprite(32, TestFunctionEnum.Never), sprite(48, TestFunctionEnum.Always)];
        // Mark only red texels in stencil, then draw where the stencil stayed zero.
        data[Op.STENCILTESTENABLE] = 1;
        data[Op.STST] = 0xffff01;
        data[Op.SOP] = 0x020202;
        data[Op.PMSKC] = 0xffffff;
        batches.push(sprite(64, TestFunctionEnum.NotEqual));
        data[Op.COLORTESTENABLE] = 0;
        data[Op.STST] = 0xff0002;
        data[Op.PMSKC] = 0;
        batches.push(sprite(64, TestFunctionEnum.Never));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            const expected = [[0, 0xff00], [0xff, 0], [0, 0], [0xff, 0xff00], [0, 0xff00]];
            expected.forEach(([border, center], i) => {
                assert.equal(color(i * 16 + 1, 4), border);
                assert.equal(color(i * 16 + 4, 4), center);
            });
        } finally {
            driver.dispose();
        }
    });

    it('keeps collapsed HUD strips hidden at higher scales without losing one-pixel bars', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
        data[Op.VIEWPORTY1] = float24(-32);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        data[Op.ALPHABLENDENABLE] = 1;
        data[Op.ALPHA] = 0x32;
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const strip = (center: number, horizontal: boolean, straightEdge = false) => {
            const vertices = new Float32Array(20);
            for (let i = 0; i < 4; i++) {
                const halfWidth = i % 2 && !straightEdge ? 7 / 16 : 0.5;
                const x = center + (i < 2 ? halfWidth : -halfWidth);
                const y = i % 2 ? 4.1875 : 21.8125;
                const [u, v] = horizontal ? [y, x] : [x, y];
                vertices.set([0.25, 0.25, (u - 32) / 32, (32 - v) / 32, 0], i * 5);
            }
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        // The middle pair covers native samples only on the inclusive left or top edge.
        const batches = [strip(24, false), strip(24, true), strip(27, false, true), strip(27, true, true),
            strip(28.5, false), strip(28.5, true)];
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            for (const scale of [1, 2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver, 32 * scale);
                const edge = Math.floor(26.5 * scale);
                assert.equal(color(edge, 12 * scale), 0x00ff00);
                assert.equal(color(12 * scale, edge), 0x00ff00);
                assert.equal(color(28 * scale, 12 * scale), 0x00ff00);
                assert.equal(color(12 * scale, 28 * scale), 0x00ff00);
                assert.equal(color(24 * scale, 12 * scale), 0);
                assert.equal(color(12 * scale, 24 * scale), 0);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps projected glyph rows aligned after growing the render target beyond the LCD', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = float24(8);
        data[Op.VIEWPORTX2] = float24(30);
        data[Op.VIEWPORTY2] = float24(209);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        data[Op.TFLT] = 0;
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const vertices = Float32Array.of(2/16, 2/16, 0, 0, 0, 10/16, 10/16, 1, 1, 0);
        const sprite = (rows: number) => {
            data[Op.REGION2] = 479 | ((rows - 1) << 10);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [sprite(274), sprite(272)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const scale of [1, 2]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver, 217 * scale);
                for (let y = 209 * scale; y < 217 * scale; y++) assert.equal(color(33 * scale, y), 0x00ff00);
            }
        } finally {
            driver.dispose();
        }
    });

    for (const mode of ['bias', 'mixed', 'webkit'] as const) it(mode === 'webkit'
        ? 'preserves fog and mip bias in the specialized WebKit strip shader'
        : mode === 'mixed' ? 'keeps automatic and constant mip selection distinct within one draw'
            : 'samples two mip levels in one draw when adjacent strips have opposite level biases', async () => {
        const mixedMode = mode === 'mixed';
        const specialized = mode === 'webkit';
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.CLIPENABLE] = data[Op.ZTESTENABLE] = 1;
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(32);
        data[Op.VIEWPORTY1] = data[Op.VIEWPORTY2] = float24(16);
        if (specialized) {
            data[Op.SHADEMODE] = 1;
            data[Op.FOGENABLE] = 1;
            data[Op.FCOL] = 0x20185a;
            data[Op.FFAR] = float24(0.75);
            data[Op.FDIST] = float24(1);
        }
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        data[Op.TMODE] = 1 << 16;
        data[Op.TFLT] = 0x107;
        data[Op.TEXADDR1] = 0x600;
        data[Op.TEXBUFWIDTH1] = 0x080008;
        data[Op.TSIZE1] = 0x0303;
        for (let i = 0; i < 64; i++) memory.sw((Memory.MAIN_OFFSET + 0x600 + i * 4) | 0x40000000, 0xffff0000);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const strip = (left: number) => {
            const vertices = Float32Array.of(0,0,left,-1,0, 1,0,left+1,-1,0, 0,1,left,1,0, 1,1,left+1,1,0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        };
        const batch = () => OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.TriangleStrip)]);
        let withoutBias: ReturnType<typeof batch> | undefined;
        if (specialized) {
            strip(-1);
            withoutBias = batch();
        }
        strip(-1);
        buffer.endMipBiasRun(mixedMode ? 16 : -64);
        buffer.joinTriangleStrip();
        strip(0);
        // With identical bias, only the automatic strip uses the small UV derivative.
        data[Op.TBIAS] = mixedMode ? (16 << 16) | 1 : 64 << 16;
        const transfer = batch();
        const stats = new GpuStats();
        const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        if (specialized) Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
        const driver = await WebGpuPspDrawDriver.create(specialized ? new OffscreenCanvas(1920, 1088) : new OffscreenCanvas(960, 544),
            stats, memory, false).finally(() => {
            if (!specialized) return;
            if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
            else Reflect.deleteProperty(navigator, 'userAgent');
        });
        try {
            driver.preciseBlending = false;
            const commands = driver['commands'], draw = commands.draw.bind(commands);
            if (withoutBias) {
                const device = driver['device'];
                const requests: Promise<GPURenderPipeline>[] = [];
                const compile = device.createRenderPipelineAsync.bind(device);
                const popErrorScope = device.popErrorScope.bind(device);
                const validations: Promise<GPUError | null>[] = [];
                device.createRenderPipelineAsync = descriptor => {
                    const pipeline = compile(descriptor);
                    requests.push(pipeline);
                    return pipeline;
                };
                device.popErrorScope = () => {
                    const validation = popErrorScope();
                    validations.push(validation);
                    return validation;
                };
                const pipeline = commands['pipeline'].bind(commands);
                let selected: GPURenderPipeline | undefined;
                commands['pipeline'] = state => selected = pipeline(state);
                await driver.drawBatchesTransfer(withoutBias);
                const plain = await pixels(driver);
                await driver.reset();
                await driver.drawBatchesTransfer(transfer);
                const control = await pixels(driver);
                assert.notEqual(control(48, 32), control(176, 32));
                assert.equal(requests.length, 0);
                stats.presentedFrames = 30;
                for (let i = 0; i < 40; i++) await driver.drawBatchesTransfer(transfer);
                assert.equal(requests.length, 1);
                const [compiled, error] = await Promise.all([requests[0], validations[0]]);
                assert.equal(error, null);
                for (const [source, expected] of [[transfer, control], [withoutBias, plain]] as const) {
                    await driver.reset();
                    // A reset preserves VRAM, including pixels outside the next strip.
                    memory.memset(Memory.DEFAULT_FRAME_ADDRESS, 0, 512 * 272 * 4);
                    await driver.drawBatchesTransfer(source);
                    assert.equal(selected, compiled);
                    const actual = await pixels(driver);
                    for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) {
                        assert.equal(actual(x, y), expected(x, y), `unexpected color at (${x}, ${y})`);
                    }
                }
                assert.equal(requests.length, 1);
                return;
            }
            let draws = 0;
            commands.draw = (...args) => { draws++; draw(...args); };
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            assert.equal(color(24, 32), 0x00ff00);
            assert.equal(color(88, 32), 0xff0000);
            assert.equal(draws, 1);
        } finally {
            driver.dispose();
        }
    });

    for (const mode of ['direct UVs', 'projected UVs', 'mipmaps'] as const) it('matches the full shader on a 4x filtered mesh with ' + mode, async () => {
        const scene = atlas();
        const {state, memory, buffer} = scene;
        const data = state.data;
        data[Op.SHADEMODE] = 1;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.CLIPENABLE] = 1;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(24);
        data[Op.VIEWPORTY1] = data[Op.VIEWPORTY2] = float24(12);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        if (mode === 'projected UVs') {
            data[Op.TMAP] = 1;
            state.texture.matrix.set([0.5,0,0, 0,0.5,0, 0,0,0, 0.5,0.5,1]);
        }
        if (mode === 'mipmaps') {
            data[Op.TMODE] = 1 << 16;
            data[Op.TBIAS] = (16 << 16) | 1;
            data[Op.TFLT] = 0x107;
            data[Op.TEXADDR1] = 0x600;
            data[Op.TEXBUFWIDTH1] = 0x080008;
            data[Op.TSIZE1] = 0x0303;
            for (let i = 0; i < 64; i++) memory.sw((Memory.MAIN_OFFSET + 0x600 + i * 4) | 0x40000000, 0xffff0000);
        }
        const count = maxTexturePlaneTriangles + 3;
        const vertices = new Float32Array(count * 5);
        for (let i = 0; i < count; i++) {
            const corner = Math.min(i, 3), x = corner & 1, y = corner >> 1;
            vertices.set([x, y, x * 2 - 1, y * 2 - 1, 0], i * 5);
        }
        buffer.addVertices(new Uint8Array(vertices.buffer), count, vertices.byteLength);
        await compareShader(scene, 'mesh', mode === 'mipmaps');
    });

    it('matches the full shader on a 4x stretched through sprite with xBRZ edges', async () => {
        const scene = atlas();
        const vertices = Float32Array.of(0,0,0,0,0, 16,16,48,24,0);
        scene.buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(scene.state));
        await compareShader(scene, 'sprite');
    });

    it('matches the dynamic shader for specialized WebKit through sprites at 4x', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] |= ColorEnum.Color8888 << 2;
        data[Op.FRAMEBUFWIDTH] = 0x040100;
        data[Op.CLIPENABLE] = 1;
        data[Op.MAXZ] = 65535;
        data[Op.ALPHA] = 0x32;
        data[Op.TFUNC] = 0x100;
        const sprite = (textured: boolean, left: number, right: number, color: number) => {
            data[Op.TEXTUREMAPENABLE] = data[Op.ALPHABLENDENABLE] = +textured;
            const format = new VertexInfo().setState(state);
            const bytes = new Uint8Array(2 * format.size);
            const view = new DataView(bytes.buffer);
            for (const [index, [x, y, u, v]] of [[left, 0, 1, 1], [right, 24, 13, 13]].entries()) {
                const base = index * format.size;
                view.setFloat32(base + format.textureOffset, u, true);
                view.setFloat32(base + format.textureOffset + 4, v, true);
                view.setUint32(base + format.colorOffset, color, true);
                view.setFloat32(base + format.positionOffset, x, true);
                view.setFloat32(base + format.positionOffset + 4, y, true);
            }
            buffer.addSpriteVertices(bytes, 2, format);
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            sprite(false, 0, 48, 0xff45231f), sprite(true, 4, 45, 0x80ffffff),
        ]);
        const stats = new GpuStats();
        const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), stats, memory, false).finally(() => {
            if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
            else Reflect.deleteProperty(navigator, 'userAgent');
        });
        try {
            driver.preciseBlending = false;
            driver.textureScaling = 'off';
            const device = driver['device'];
            const compile = device.createRenderPipelineAsync.bind(device);
            const requests: Promise<GPURenderPipeline>[] = [];
            device.createRenderPipelineAsync = descriptor => {
                const pipeline = compile(descriptor);
                requests.push(pipeline);
                return pipeline;
            };
            const popErrorScope = device.popErrorScope.bind(device);
            const validations: Promise<GPUError | null>[] = [];
            device.popErrorScope = () => {
                const validation = popErrorScope();
                validations.push(validation);
                return validation;
            };
            const waitForPipeline = async (index: number) => {
                const [compiled, error] = await Promise.all([requests[index], validations[index]]);
                assert.equal(error, null);
                await Promise.resolve();
                return compiled;
            };
            const commands = driver['commands'];
            const pipeline = commands['pipeline'].bind(commands);
            const selected = new Set<GPURenderPipeline>();
            commands['pipeline'] = state => {
                const result = pipeline(state);
                selected.add(result);
                return result;
            };
            await driver.drawBatchesTransfer(transfer);
            const control = await pixels(driver);
            assert.notEqual(control(8, 24), control(115, 24));
            stats.presentedFrames = 30;
            for (let draw = 0; draw < 40; draw++) await driver.drawBatchesTransfer(transfer);
            assert.equal(requests.length, 1);
            const solid = await waitForPipeline(0);
            await driver.drawBatchesTransfer(transfer);
            assert.equal(requests.length, 2);
            const textured = await waitForPipeline(1);
            await driver.reset();
            selected.clear();
            await driver.drawBatchesTransfer(transfer);
            assert.ok(selected.has(solid) && selected.has(textured));
            const specialized = await pixels(driver);
            for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(specialized(x, y), control(x, y));
        } finally {
            driver.dispose();
        }
    });

    it('matches separate additive sprite draws for clamped horizontal and vertical taps', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | (ColorEnum.Color8888 << 2) | NumericEnum.Short;
        data[Op.FRAMEBUFWIDTH] = 0x040100;
        data[Op.TEXADDR0] = address & 0xffffff;
        data[Op.TEXBUFWIDTH0] = 0x040200;
        data[Op.TSIZE0] = 0x0409;
        data[Op.TFUNC] = 0x100;
        data[Op.TWRAP] = 0x101;
        data[Op.ALPHABLENDENABLE] = 1;
        data[Op.ALPHA] = 0xaa;
        data[Op.SFIX] = data[Op.DFIX] = 0xffffff;
        data[Op.CLIPENABLE] = 1;
        data[Op.MAXZ] = 65535;
        const stats = new GpuStats();
        const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        Object.defineProperty(navigator, 'userAgent', {configurable: true, value: 'AppleWebKit/605.1.15'});
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), stats, memory, false).finally(() => {
            if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
            else Reflect.deleteProperty(navigator, 'userAgent');
        });
        let snapshot: FramebufferSnapshot | undefined;
        try {
            driver.preciseBlending = false;
            const device = driver['device'];
            const packed = device.createBuffer({size: 512 * 16 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint32Array(packed.getMappedRange());
            for (let y = 0; y < 16; y++) for (let x = 0; x < 512; x++) {
                words[y * 512 + x] = 0x80000000 | ((x * 37 + y * 17) & 255) |
                    (((y * 51 + x * 7) & 255) << 8) | (((x * 23 + y * 27) & 255) << 16);
            }
            packed.unmap();
            snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            buffer.setRenderer({fastTextureScale: 4, captureTexture: () => new ResidentFramebufferTexture([
                {snapshot: snapshot!, offset: 0, first: 0, end: 16, x: 0, width: 512},
            ], 512, 16, 512, PixelFormat.RGBA_8888, memory, address)});
            const format = new VertexInfo().setState(state);
            const transfer = (horizontal: boolean) => {
                const bytes = new Uint8Array(32 * 4 * 2 * format.size);
                const view = new DataView(bytes.buffer);
                for (let group = 0; group < 32; group++) for (let tap = 0; tap < 4; tap++) {
                    const x = group % 8 * 6 - 1 + (horizontal ? 3 - tap : 0);
                    const y = Math.floor(group / 8) * 5 - 1 + (horizontal ? 0 : tap);
                    const start = (group * 4 + tap) * 2 * format.size;
                    for (let corner = 0; corner < 2; corner++) {
                        const base = start + corner * format.size;
                        view.setInt16(base + format.positionOffset, x + corner * 6, true);
                        view.setInt16(base + format.positionOffset + 2, y + corner * 5, true);
                        view.setUint16(base + format.textureOffset, 1 + corner * 8, true);
                        view.setUint16(base + format.textureOffset + 2, 2 + corner * 6, true);
                        view.setUint32(base + format.colorOffset, 0xee805030 + tap * 0x10100a, true);
                    }
                }
                buffer.addSpriteVertices(bytes, 32 * 4 * 2, format);
                const batch = buffer.createBatch(state, PrimitiveType.Sprites);
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
                releaseResidentTexture(batch);
                return transfer;
            };
            const commands = driver['commands'];
            const draw = commands.draw.bind(commands);
            let optimized = 0;
            commands.draw = (...args) => {
                if (args[9]) optimized++;
                draw(...args);
            };
            const compile = device.createRenderPipelineAsync.bind(device);
            const pop = device.popErrorScope.bind(device);
            const pipelines: Promise<GPURenderPipeline>[] = [];
            const scopes: Promise<GPUError | null>[] = [];
            device.createRenderPipelineAsync = descriptor => {
                const result = compile(descriptor);
                if (descriptor.vertex.module.label === 'PSP GE additive sprites') pipelines.push(result);
                return result;
            };
            device.popErrorScope = () => {
                const result = pop();
                if (pipelines.length > scopes.length) scopes.push(result);
                return result;
            };
            for (const [index, horizontal] of [false, true].entries()) {
                stats.presentedFrames = 0;
                await driver.reset();
                memory.memset(Memory.DEFAULT_FRAME_ADDRESS, 15, 256 * 272 * 4);
                await driver.drawBatchesTransfer(transfer(horizontal));
                const control = await pixels(driver);
                assert.notEqual(control(8, 24), control(115, 24));

                stats.presentedFrames = 30;
                await driver.reset();
                memory.memset(Memory.DEFAULT_FRAME_ADDRESS, 15, 256 * 272 * 4);
                await driver.drawBatchesTransfer(transfer(horizontal));
                assert.equal(pipelines.length, 1);
                const [, error] = await Promise.all([pipelines[0], scopes[0]]);
                assert.equal(error, null);
                await Promise.resolve();
                await driver.reset();
                memory.memset(Memory.DEFAULT_FRAME_ADDRESS, 15, 256 * 272 * 4);
                await driver.drawBatchesTransfer(transfer(horizontal));
                assert.ok(optimized > index);
                const result = await pixels(driver);
                for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(result(x, y), control(x, y));
            }
        } finally {
            driver.dispose();
            snapshot?.release();
        }
    });

    async function compareShader({state, memory, buffer}: ReturnType<typeof atlas>, variant: 'mesh' | 'sprite', mipmapped = false) {
        const prim = variant === 'mesh' ? PrimitiveType.TriangleStrip : PrimitiveType.Sprites;
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, prim)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            driver.textureScaling = 'xbrz';
            driver.setFramebufferSize(1920, 1088);
            const commands = driver['commands'];
            const draw = commands.draw.bind(commands);
            const device = driver['device'];
            const createPipeline = device.createRenderPipelineAsync.bind(device);
            const pending: Promise<GPURenderPipeline>[] = [];
            device.createRenderPipelineAsync = descriptor => {
                const request = createPipeline(descriptor);
                pending.push(request);
                return request;
            };
            const selected: GPURenderPipeline[] = [];
            const pipeline = commands['pipeline'].bind(commands);
            commands['pipeline'] = state => {
                const current = pipeline(state);
                selected.push(current);
                return current;
            };
            let specialize = true, draws = 0;
            commands.draw = (pipeline, ...args) => {
                assert.equal(pipeline.shader, variant);
                draws++;
                draw({...pipeline, shader: specialize ? pipeline.shader : undefined}, ...args);
            };
            await driver.drawBatchesTransfer(transfer);
            const fast = await pixels(driver);
            assert.equal(fast(48, 24), mipmapped ? 0xff0000 : 0x00ff00);
            assert.equal(fast(160, 24), mipmapped ? 0xff0000 : 0x0000ff);
            if (variant === 'mesh') {
                assert.equal(pending.length, 1);
                const specialized = await pending[0];
                await driver.drawBatchesTransfer(transfer);
                assert.equal(selected[1], specialized);
                const linear = await pixels(driver);
                for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(linear(x, y), fast(x, y));
            }
            specialize = false;
            await driver.drawBatchesTransfer(transfer);
            const full = await pixels(driver);
            assert.equal(draws, variant === 'mesh' ? 3 : 2);
            for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(fast(x, y), full(x, y));
        } finally {
            driver.dispose();
        }
    }

    it('draws adjacent 3D strips with their own UV scales and offsets in one fast draw', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.CLIPENABLE] = 1;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(32);
        data[Op.VIEWPORTY1] = data[Op.VIEWPORTY2] = float24(16);
        data[Op.TEXSCALEV] = float24(1);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const strip = (left: number, count: number, u: number, scale: number, offset: number) => {
            data[Op.TEXSCALEU] = float24(scale);
            data[Op.TEXOFFSETU] = float24(offset);
            const vertices = new Float32Array(count * 5);
            for (let i = 0; i < count; i++) {
                const corner = Math.min(i, 3);
                vertices.set([u, 0.25, left + (corner & 1) * 0.5, (corner >> 1) - 0.75, 0], i * 5);
            }
            buffer.addVertices(new Uint8Array(vertices.buffer), count, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const n = maxTexturePlaneTriangles + 3;
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            strip(-1, n, 0.25, 1, 0), strip(-0.25, n + 1, 0.25, 3, 0), strip(0.5, n, 0.5, 1, -0.25),
        ]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const draw = commands.draw.bind(commands);
            let draws = 0;
            commands.draw = (...args) => { draws++; draw(...args); };
            const check = async (precise: boolean, expectedDraws: number) => {
                draws = 0;
                driver.preciseBlending = precise;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(6, 8), 0x00ff00);
                assert.equal(color(30, 8), 0x0000ff);
                assert.equal(color(54, 8), 0x00ff00);
                assert.equal(driver['carriedTexcoord'].join(), '0.5,0.25');
                assert.equal(draws, expectedDraws);
            };
            await check(false, 1);
            await check(true, 3);
            // Mode 3 with unrelated bits set must also use each strip's scale and offset.
            for (const batch of transfer.batches) batchState(transfer.buffer, batch)[Op.TMAP] = 0x961c33;
            await check(false, 1);
            await check(true, 3);
        } finally {
            driver.dispose();
        }
    });

    it('shares masked sprite feedback across adjacent strips but not a return to the first strip', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = 0x80011c; // Through, RGBA8888, signed short positions.
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TEXTUREMAPENABLE] = 0;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            const widths: number[] = [];
            commands.feedback = (rect, stencil) => { widths.push(rect.width); feedback(rect, stencil); };
            const draw = async (precise: boolean, overlap: boolean) => {
                driver.preciseBlending = precise;
                widths.length = 0;
                buffer.reset();
                const sprites = (mask: number, spans: number[][]) => {
                    data[Op.PMSKC] = mask;
                    const vertices = new Int16Array(spans.flatMap(([x, end, color]) =>
                        [color,0xff00,x,2,0,0, color,0xff00,end,22,0,0]));
                    buffer.addSpriteVertices(new Uint8Array(vertices.buffer), spans.length * 2, new VertexInfo().setState(state));
                    return buffer.createBatch(state, PrimitiveType.Sprites);
                };
                const batches = [sprites(0, [[0,80,0xff00]]), sprites(0xffe307,
                    [[0,16,0xff], [16,32,0x80], [32,48,0x40], overlap ? [4,12,0x20] : [48,64,0x20]])];
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches));
                assert.equal(widths.length, precise || overlap ? 4 : 1);
                if (!precise && !overlap) assert.equal(widths[0], 64 * driver['frame'].ratio);
                return pixels(driver);
            };
            for (const overlap of [false, true]) {
                const reference = await draw(true, overlap);
                const fast = await draw(false, overlap);
                assert.ok(reference(2, 8) !== reference(40, 8));
                for (let y = 0; y < 48; y++) for (let x = 0; x < 160; x++) assert.equal(fast(x, y), reference(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('shares feedback until a through strip folds over earlier triangles', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = 0x80011c; // Through, RGBA8888, signed short positions.
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.DITHERENABLE] = 1;
        data[Op.DTH0] = 0xf321;
        data[Op.ALPHA] = 0x6a; // Multiply the destination by twice the source alpha.
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            const draw = async (precise: boolean, fold: boolean) => {
                driver.preciseBlending = precise;
                copies = 0;
                buffer.reset();
                const strip = (blend: boolean) => {
                    data[Op.ALPHABLENDENABLE] = Number(blend);
                    const xy = [[2,2], [2,22], [22,2], [22,22], [42,2], [42,22]];
                    if (blend && fold) xy.push([2,2]);
                    const vertices = new Int16Array(xy.flatMap(([x,y]) => [0xffff,0x40ff,x,y,0,0]));
                    buffer.addVertices(new Uint8Array(vertices.buffer), xy.length, vertices.byteLength);
                    return buffer.createBatch(state, PrimitiveType.TriangleStrip);
                };
                const batches = [strip(false), strip(true)];
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches));
                assert.equal(copies, (precise ? 4 : 1) + Number(fold));
                return pixels(driver);
            };
            for (const fold of [false, true]) {
                const reference = await draw(true, fold);
                const fast = await draw(false, fold);
                assert.ok(reference(10, 10) > 0 && reference(10, 10) < 0xffffff);
                if (fold) assert.ok(reference(30, 8) < reference(6, 17));
                for (let y = 0; y < 48; y++) for (let x = 0; x < 88; x++) assert.equal(fast(x, y), reference(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('reuses RGB565 feedback for overlapping triangles that preserve the low framebuffer bits', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = 0x80011c; // Through, RGBA8888, signed short positions.
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.SCISSOR2] = data[Op.REGION2] = 63 | (63 << 10);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            const draw = async (grouped: boolean) => {
                driver.preciseBlending = false;
                copies = 0;
                buffer.reset();
                data[Op.PMSKC] = 0;
                const background = Int16Array.of(0x55aa, 0xff48, 0, 0, 0, 0, 0x55aa, 0xff48, 64, 64, 0, 0);
                buffer.addSpriteVertices(new Uint8Array(background.buffer), 2, new VertexInfo().setState(state));
                const base = buffer.createBatch(state, PrimitiveType.Sprites);
                data[Op.PMSKC] = 0x0fffff;
                const points = [[4,4], [4,22], [22,4], [22,22], [42,4], [42,22], [4,4]];
                const vertices = points.map(([x,y], i) => [0xffff, 0xff00 | i * 0x20, x, y, 0, 0]);
                const batches = [base];
                const add = (indices: Uint32Array, primitive: PrimitiveType) => {
                    const input = new Int16Array(Array.from(indices).flatMap(index => vertices[index]));
                    buffer.addVertices(new Uint8Array(input.buffer), indices.length, input.byteLength);
                    batches.push(buffer.createBatch(state, primitive));
                };
                const indices = Uint32Array.from(points, (_, i) => i);
                if (grouped) add(indices, PrimitiveType.TriangleStrip);
                else {
                    const triangles = primitiveIndices(PrimitiveType.TriangleStrip, indices, false);
                    for (let i = 0; i < triangles.length; i += 3) add(triangles.subarray(i, i + 3), PrimitiveType.Triangles);
                }
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches));
                assert.equal(copies, grouped ? 1 : 5);
                return pixels(driver);
            };
            for (const scale of [1, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                const reference = await draw(false), fast = await draw(true);
                assert.ok(reference(10 * scale, 10 * scale) !== reference(30 * scale, 10 * scale));
                for (let y = 0; y < 24 * scale; y++) for (let x = 0; x < 44 * scale; x++) {
                    assert.equal(fast(x, y), reference(x, y));
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('reuses masked RGB565 feedback between batches until the mask, pixels or bounds change', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const mask = 0x0fffff, otherMask = 0xf0ffff;
        data[Op.VERTEXTYPE] = 0x80011c; // Through, RGBA8888, signed short positions.
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.REGION2] = 63 | (63 << 10);
        const quad = (protection: number, x: number, right: number, scissor: number, rgb: number) => {
            data[Op.PMSKC] = protection;
            data[Op.SCISSOR2] = scissor | (63 << 10);
            const vertices = new Int16Array([[x,0], [x,40], [right,0], [right,40]].flatMap(([px,py]) =>
                [rgb & 0xffff, 0xff00 | (rgb >>> 16), px,py,0,0]));
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            quad(0, 0, 64, 63, 0x1955aa),
            quad(mask, 2, 36, 63, 0xff1234),
            quad(mask, 3, 37, 63, 0x781234),
            quad(0, 6, 40, 63, 0xf54ac0),
            quad(mask, 3, 44, 63, 0x481234),
            quad(otherMask, 2, 43, 19, 0x061234),
            quad(otherMask, 2, 44, 63, 0x241234),
        ]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            const commands = driver['commands'];
            const begin = commands.begin.bind(commands), feedback = commands.feedback.bind(commands);
            let copies = 0;
            let reuse = false;
            commands.begin = (frame, collectColorWrites) => {
                begin(frame, collectColorWrites);
                const encoder = commands['encoder'], copy = encoder.copyTextureToTexture.bind(encoder);
                encoder.copyTextureToTexture = (source, destination, size) => {
                    if (destination.texture === frame.previousColor) copies++;
                    copy(source, destination, size);
                };
            };
            commands.feedback = (rect, stencil, preservedMask) => feedback(rect, stencil, reuse ? preservedMask : 0);
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver, 160);
            assert.equal(copies, 5);
            reuse = true;
            copies = 0;
            await driver.drawBatchesTransfer(transfer);
            const actual = await pixels(driver, 160);
            assert.equal(copies, 4);
            assert.ok(reference(40, 40) !== reference(8, 40));
            for (let y = 0; y < 160; y++) for (let x = 0; x < 176; x++) assert.equal(actual(x, y), reference(x, y));
        } finally {
            driver.dispose();
        }
    });

    it('shares masked RGB565 feedback across overlapping projected texture planes', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.MAIN_OFFSET + 0x100;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.SCISSOR2] = data[Op.REGION2] = 63 | (63 << 10);
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TFLT] = 0;
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            const blue = (x * 13 + y * 11) & 255;
            memory.sw((address + 4 * (y * 16 + x)) | 0x40000000, 0xff007832 | (blue << 16));
        }
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        data[Op.MATERIALAMBIENT] = 0x187865;
        const background = Int16Array.of(0,0,0, 64,64,0);
        buffer.addSpriteVertices(new Uint8Array(background.buffer), 2, new VertexInfo().setState(state));
        const base = buffer.createBatch(state, PrimitiveType.Sprites);
        data[Op.TEXTUREMAPENABLE] = 1;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.PMSKC] = 0x0fffff;
        const layers = [-.4, 40].map(lastX => {
            const vertices = [
                [0,0,-.75,-.75,0], [1,0,.25,-.75,0], [0,1,-.75,.25,0], [1,1,.25,.25,0],
                [.9,.95,lastX,-.35,0],
            ];
            const add = (indices: Uint32Array, primitive: PrimitiveType) => {
                const input = new Float32Array(Array.from(indices).flatMap(index => vertices[index]));
                buffer.addVertices(new Uint8Array(input.buffer), indices.length, input.byteLength);
                return buffer.createBatch(state, primitive);
            };
            const indices = Uint32Array.of(0,1,2,3,4);
            const grouped = add(indices, PrimitiveType.TriangleStrip);
            const elements = primitiveIndices(PrimitiveType.TriangleStrip, indices, false);
            const individual = [base];
            for (let i = 0; i < elements.length; i += 3) {
                individual.push(add(elements.subarray(i, i + 3), PrimitiveType.Triangles));
            }
            return {grouped, individual, unbounded: lastX > 1};
        });
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            const copies: Array<{width: number; height: number}> = [];
            commands.feedback = (rect, stencil) => { copies.push(rect); feedback(rect, stencil); };
            for (const scale of [1, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                for (const {grouped, individual, unbounded} of layers) {
                    copies.length = 0;
                    await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, individual));
                    const reference = await pixels(driver, 192);
                    assert.equal(copies.length, 3);
                    copies.length = 0;
                    await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [base, grouped]));
                    const actual = await pixels(driver, 192);
                    assert.equal(copies.length, 1);
                    assert.equal(copies[0].width === 64 * scale, unbounded || scale === 1);
                    const colors = new Set<number>();
                    for (let y = 0; y < 48 * scale; y++) for (let x = 0; x < 48 * scale; x++) {
                        colors.add(reference(x, y));
                        assert.equal(actual(x, y), reference(x, y));
                    }
                    assert.ok(colors.size > 2);
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('skips destination-only logic without losing independent depth and stencil writes', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.LOP] = 5;
        data[Op.STENCILTESTENABLE] = data[Op.ZTESTENABLE] = 1;
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.SOP] = 0x020000;
        data[Op.STST] = 0xff0001;
        const sprite = (x: number, end: number, z: number, height = 8, green = true) => {
            const uv = green ? 4 : 0;
            const vertices = Int16Array.of(uv, uv, x, 0, z, uv + 2, uv + 2, end, height, z);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const batches = [sprite(0, 16, 64, 8, false)];
        data[Op.LOGICOPENABLE] = data[Op.ZMSK] = 1;
        data[Op.STENCILTESTENABLE] = 0;
        batches.push(sprite(0, 16, 99));
        data[Op.ZMSK] = 0;
        batches.push(sprite(4, 8, 99));
        data[Op.ZMSK] = data[Op.STENCILTESTENABLE] = 1;
        data[Op.STST] = 0xff2001;
        batches.push(sprite(8, 12, 99));
        // Probe the new Z and stencil independently, leaving the bottom half untouched.
        data[Op.LOGICOPENABLE] = data[Op.STENCILTESTENABLE] = 0;
        data[Op.ZTST] = TestFunctionEnum.Equal;
        batches.push(sprite(0, 8, 99, 4));
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.STENCILTESTENABLE] = 1;
        data[Op.STST] = 0xff2002;
        data[Op.SOP] = 0;
        batches.push(sprite(8, 16, 99, 4));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (const x of [1, 5, 9, 13]) {
                    assert.equal(color(x, 1), x === 5 || x === 9 ? 0x00ff00 : 0xff);
                    assert.equal(color(x, 6), 0xff);
                }
                assert.equal(copies, 0);
            }
        } finally {
            driver.dispose();
        }
    });

    it('skips framebuffer copies for a fixed overwrite while preserving RGB565 dithering', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TFLT] = 0;
        data[Op.ALPHABLENDENABLE] = data[Op.DITHERENABLE] = 1;
        data[Op.DTH0] = 0xf321;
        data[Op.ALPHA] = 0xaa;
        data[Op.SFIX] = 0xffffff;
        data[Op.DFIX] = 0;
        for (let i = 0; i < 256; i++) memory.sw(Memory.MAIN_OFFSET + 0x100 + i * 4, 0xff000000 | i * 0x010101);
        const vertices = Int16Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => {
                copies++;
                feedback(rect, stencil);
            };
            const draw = async (expectedCopies: number) => {
                copies = 0;
                buffer.reset();
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
                const batch = buffer.createBatch(state, PrimitiveType.Sprites);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                assert.equal(copies, expectedCopies);
            };
            driver.preciseBlending = true;
            await draw(1);
            const reference = await pixels(driver);
            driver.preciseBlending = false;
            await draw(0);
            const fast = await pixels(driver);
            for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) assert.equal(fast(x, y), reference(x, y));
            for (const [op, value] of [[Op.SFIX, 0xfffffe], [Op.DFIX, 1], [Op.ALPHA, 0x2aa],
                [Op.ALPHA, 0xa2], [Op.PMSKC, 0x80], [Op.LOGICOPENABLE, 1]]) {
                const old = data[op];
                data[op] = value;
                await draw(1);
                data[op] = old;
            }
        } finally {
            driver.dispose();
        }
    });

    for (const replace of [true, false]) it(replace
        ? 'reads the stencil left by the preceding fragment in an additive destination-alpha batch'
        : 'blends overlapping sprites with the same destination alpha when stencil writes are disabled', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.SOP] = 0x020000;
        data[Op.ALPHA] = replace ? 0xa4 : 0x54;
        data[Op.DFIX] = 0xffffff;
        const layer = (reference: number, blend: boolean, vertices: Int16Array) => {
            data[Op.STENCILTESTENABLE] = Number(!blend || replace);
            data[Op.STST] = 0xff0001 | (reference << 8);
            data[Op.ALPHABLENDENABLE] = Number(blend);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), vertices.length / 5, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        // Red with stencil 64, then two green rectangles replacing it with 4 or retaining 64.
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            layer(64, false, Int16Array.of(0, 0, 0, 0, 0, 2, 2, 12, 8, 0)),
            layer(4, true, Int16Array.of(2, 2, 0, 0, 0, 10, 10, 8, 8, 0, 2, 2, 4, 0, 0, 10, 10, 12, 8, 0)),
        ]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                copies = 0;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(1, 1), replace ? 0x0040ff : 0x0040bf);
                assert.equal(color(5, 1), replace ? 0x0044ff : 0x00708f);
                assert.equal(color(9, 1), replace ? 0x0040ff : 0x0040bf);
                assert.equal(copies, precise ? 2 : 0);
            }
        } finally {
            driver.dispose();
        }
    });

    for (const destination of [0, 0xffffff]) it(`reuses read-only destination stencil with a ${destination ? 'unit' : 'zero'} destination factor`, async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.SOP] = 0x020000;
        data[Op.ALPHA] = 0xa4;
        data[Op.DFIX] = destination;
        const layer = (reference: number, blend: boolean, vertices: Int16Array) => {
            data[Op.STENCILTESTENABLE] = Number(!blend);
            data[Op.STST] = 0xff0001 | (reference << 8);
            data[Op.ALPHABLENDENABLE] = Number(blend);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), vertices.length / 5, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            layer(64, false, Int16Array.of(0, 0, 0, 0, 0, 2, 2, 8, 8, 0)),
            layer(128, false, Int16Array.of(0, 0, 8, 0, 0, 2, 2, 12, 8, 0)),
            layer(0, true, Int16Array.of(2, 2, 0, 0, 0, 10, 10, 10, 8, 0, 2, 2, 4, 0, 0, 10, 10, 12, 8, 0)),
        ]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands), copyStencil = commands.copyDepthStencil.bind(commands);
            let colorCopies = 0, stencilCopies = 0;
            commands.feedback = (rect, stencil) => { colorCopies++; feedback(rect, stencil); };
            commands.copyDepthStencil = needed => { stencilCopies++; copyStencil(needed); };
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver);
            assert.equal(reference(1, 1), destination ? 0x0040ff : 0x004000);
            assert.equal(reference(5, 1), destination ? 0x0080ff : 0x004000);
            assert.equal(reference(9, 1), destination ? 0x00ffff : 0x008000);
            assert.equal(reference(11, 1), destination ? 0x0080ff : 0x008000);
            assert.equal(colorCopies, 2);

            driver.preciseBlending = false;
            colorCopies = stencilCopies = 0;
            await driver.drawBatchesTransfer(transfer);
            assert.equal(colorCopies, 0);
            assert.equal(stencilCopies, 1);
            const actual = await pixels(driver);
            for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) assert.equal(actual(x, y), reference(x, y));
        } finally {
            driver.dispose();
        }
    });

    for (const inverse of [false, true]) it(`clears stencil on occluded additive fragments with inverse alpha ${inverse}`, async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.ALPHA] = inverse ? 0xa5 : 0xa4;
        data[Op.DFIX] = 0xffffff;
        data[Op.STENCILTESTENABLE] = data[Op.ZTESTENABLE] = 1;
        const layer = (blend: boolean, vertices: Int16Array) => {
            data[Op.SOP] = blend ? 0x010101 : 0x020000;
            data[Op.STST] = 0xff4001;
            data[Op.ZTST] = blend ? TestFunctionEnum.GreaterOrEqual : TestFunctionEnum.Always;
            data[Op.ZMSK] = data[Op.ALPHABLENDENABLE] = Number(blend);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), vertices.length / 5, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        // The first green sprite is behind the red surface. It still clears
        // stencil before the second sprite passes at exactly the stored Z.
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [
            layer(false, Int16Array.of(0, 0, 0, 0, 64, 2, 2, 12, 8, 64)),
            layer(true, Int16Array.of(2, 2, 0, 0, 63, 10, 10, 8, 8, 63, 2, 2, 4, 0, 64, 10, 10, 12, 8, 64)),
            layer(true, Int16Array.of(2, 2, 2, 0, 65, 10, 10, 4, 8, 65)),
            // A depth write between groups invalidates the first snapshot.
            layer(false, Int16Array.of(0, 0, 12, 0, 99, 2, 2, 16, 8, 99)),
            layer(true, Int16Array.of(2, 2, 12, 0, 65, 10, 10, 16, 8, 65)),
        ]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            const frame = driver['frame'];
            const seed = frame.copyStencilToAlpha.bind(frame);
            let copies = 0, seeds = 0;
            frame.copyStencilToAlpha = (encoder, rect) => { seeds++; seed(encoder, rect); };
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                copies = seeds = 0;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(1, 1), 0x0000ff);
                assert.equal(color(3, 1), inverse ? 0x00ffff : 0x0000ff);
                assert.equal(color(5, 1), inverse ? 0x00ffff : 0x0000ff);
                assert.equal(color(9, 1), inverse ? 0x00bfff : 0x0040ff);
                assert.equal(color(13, 1), 0x0000ff);
                assert.equal(copies, precise ? 4 : 0);
                assert.equal(seeds, precise ? 0 : 2);
            }
        } finally {
            driver.dispose();
        }
    });

    it('blends independent fixed colors within one byte of the GE for every destination value', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.ALPHA] = 0xaa;
        data[Op.SFIX] = 0x10d083;
        data[Op.DFIX] = 0xe03041;
        for (let i = 0; i < 256; i++) memory.sw((address + i * 4) | 0x40000000, 0xff000000 | i * 0x010101);
        const layer = (blend: boolean) => {
            data[Op.ALPHABLENDENABLE] = Number(blend);
            const vertices = Int16Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [layer(false), layer(true)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let i = 0; i < 256; i++) {
                    const actual = color(i % 16, i >> 4);
                    for (const shift of [0, 8, 16]) {
                        const term = (factor: number) => ((2 * i + 1) * (2 * ((factor >> shift) & 255) + 1)) >> 10;
                        const expected = Math.min(255, term(data[Op.SFIX]) + term(data[Op.DFIX]));
                        assert.ok(Math.abs(((actual >> shift) & 255) - expected) <= (precise ? 0 : 1));
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('compares expanded four-bit channels when drawing dithered RGBA4444 maximum layers', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x400;
        data[Op.DTH0] = 0x1111;
        for (let i = 0; i < 256; i++) {
            memory.sw((address + i * 4) | 0x40000000, i < 128 ? 0xff259272 : 0xff8f47b1);
        }
        const layer = (v: number) => {
            data[Op.ALPHABLENDENABLE] = data[Op.DITHERENABLE] = Number(v !== 0);
            const vertices = Int16Array.of(0, v, 0, 0, 0, 16, v + 8, 16, 8, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [layer(0), layer(8)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(3, 0), 0x9999bb);
                assert.equal(color(3, 1), 0x8899bb);
            }
        } finally {
            driver.dispose();
        }
    });

    it('replaces RGBA4444 with opaque lit source-over fragments without reading the destination', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        const affine = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
        state.worldMatrix.set(affine);
        state.viewMatrix.set(affine);
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x32;
        // Dithering with a zero matrix keeps translucent layers on the feedback path.
        data[Op.DITHERENABLE] = 1;
        data[Op.MATERIALUPDATE] = 7; // With no vertex color the material stays in use.
        data[Op.MATERIALALPHA] = data[Op.AMBIENTALPHA] = 255;
        data[Op.AMBIENTCOLOR] = data[Op.MATERIALAMBIENT] = 0xffffff;
        data[Op.TFUNC] = 0;
        for (let i = 0; i < 256; i++) memory.sw(Memory.MAIN_OFFSET + 0x100 + i * 4, 0x80006955);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            const layer = () => {
                const vertices = Float32Array.of(0,0, -.5,-.5,0, 1,0, .5,-.5,0, 0,1, -.5,.5,0);
                buffer.addVertices(new Uint8Array(vertices.buffer), 3, vertices.byteLength);
                return buffer.createBatch(state, PrimitiveType.Triangles);
            };
            for (const [ambientAlpha, useTextureAlpha] of [[255, false], [128, false], [255, true]] as const) {
                buffer.reset();
                data[Op.TEXTUREMAPENABLE] = data[Op.LIGHTINGENABLE] = data[Op.ALPHABLENDENABLE] = 0;
                data[Op.MATERIALAMBIENT] = 0xff0000;
                const background = layer();
                data[Op.AMBIENTALPHA] = ambientAlpha;
                data[Op.TEXTUREMAPENABLE] = data[Op.LIGHTINGENABLE] = data[Op.ALPHABLENDENABLE] = 1;
                data[Op.MATERIALAMBIENT] = 0xffffff;
                data[Op.TFUNC] = useTextureAlpha ? 0x100 : 0;
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, layer()]);
                driver.preciseBlending = true;
                await driver.drawBatchesTransfer(transfer);
                const reference = await pixels(driver);
                assert.equal(reference(20, 32), ambientAlpha === 255 && !useTextureAlpha ? 0x006655 : 0x773322);
                driver.preciseBlending = false;
                copies = 0;
                await driver.drawBatchesTransfer(transfer);
                assert.equal(copies, ambientAlpha === 255 && !useTextureAlpha ? 0 : 1);
                const actual = await pixels(driver);
                assert.equal(actual(20, 32), reference(20, 32));
            }
        } finally {
            driver.dispose();
        }
    });

    it('copies the destination only around projected translucent triangles at 4x', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        const affine = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
        state.worldMatrix.set(affine);
        state.viewMatrix.set(affine);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = NumericEnum.Float << 7;
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x32;
        data[Op.DITHERENABLE] = 1;
        const layer = (input: number[]) => {
            const vertices = Float32Array.from(input);
            buffer.addVertices(new Uint8Array(vertices.buffer), 3, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.Triangles);
        };
        data[Op.MATERIALAMBIENT] = 0xff0000;
        const background = layer([-1,-1,0, 1,-1,0, -1,1,0]);
        data[Op.MATERIALAMBIENT] = 0x00ff00;
        data[Op.MATERIALALPHA] = 128;
        data[Op.ALPHABLENDENABLE] = 1;
        const overlay = layer([-.5,-.5,0, .5,-.5,0, -.5,.5,0]);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, overlay]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            const copies: Array<{width: number; height: number}> = [];
            commands.feedback = (rect, stencil) => { copies.push(rect); feedback(rect, stencil); };
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver, 192);
            assert.equal(reference(80, 128), 0x778800);
            driver.preciseBlending = false;
            copies.length = 0;
            await driver.drawBatchesTransfer(transfer);
            assert.equal(copies.length, 1);
            assert.ok(copies[0].width <= 144 && copies[0].height <= 144);
            const actual = await pixels(driver, 192);
            for (let y = 0; y < 192; y++) for (let x = 0; x < 192; x++) {
                assert.equal(actual(x, y), reference(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('limits masked RGB565 blend copies to the through triangles that sample them', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = 0x80011c; // Through, RGBA8888, signed short positions.
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.TEXTUREMAPENABLE] = 0;
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let i = 0; i < 256; i++) memory.sw((address + i * 4) | 0x40000000, 0x80a02010);
        const vertices = (positions: number[][], color: number) => new Int16Array(positions.flatMap(([x,y]) =>
            [color & 0xffff, color >>> 16, x, y, 0, 0]));
        const background = vertices([[0,0], [64,64]], 0xff0855aa);
        buffer.addSpriteVertices(new Uint8Array(background.buffer), 2, new VertexInfo().setState(state));
        const base = buffer.createBatch(state, PrimitiveType.Sprites);
        data[Op.PMSKC] = 0x0fffff;
        data[Op.ALPHABLENDENABLE] = 1;
        data[Op.ALPHA] = 0xa2;
        data[Op.DFIX] = 0xffffff;
        const positions = [[14,8], [14,22], [28,8], [28,22], [36,8], [36,22], [14,8]];
        const triangleIndices = primitiveIndices(PrimitiveType.TriangleStrip, Uint32Array.of(0,1,2,3,4,5,6), false);
        const layer = (strip: Int16Array, words: number) => {
            buffer.addVertices(new Uint8Array(strip.buffer), positions.length, strip.byteLength);
            const grouped = buffer.createBatch(state, PrimitiveType.TriangleStrip);
            const triangles = [];
            for (let i = 0; i < triangleIndices.length; i += 3) {
                const vertices = new Int16Array(3 * words);
                for (let j = 0; j < 3; j++) {
                    const start = triangleIndices[i + j] * words;
                    vertices.set(strip.subarray(start, start + words), j * words);
                }
                buffer.addVertices(new Uint8Array(vertices.buffer), 3, vertices.byteLength);
                triangles.push(buffer.createBatch(state, PrimitiveType.Triangles));
            }
            return {grouped, triangles};
        };
        const overlay = layer(vertices(positions, 0x80a0ffff), 6);
        data[Op.VERTEXTYPE] |= NumericEnum.Short;
        data[Op.TEXTUREMAPENABLE] = 1;
        const textured = new Int16Array(positions.flatMap(([x,y]) => [x % 8 + 2, y % 8 + 2, 0xffff, 0x80ff, x,y,0,0]));
        const texturedOverlay = layer(textured, 8);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            driver.preciseBlending = false;
            let fullCopy = true;
            const copies: Array<{width: number; height: number}> = [];
            commands.feedback = (rect, stencil) => {
                copies.push(rect);
                feedback(fullCopy ? {x: 0, y: 0, width: 1920, height: 1088} : rect, stencil);
            };
            for (const {grouped, triangles} of [overlay, texturedOverlay]) {
                fullCopy = true;
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [base, ...triangles]));
                const reference = await pixels(driver);
                assert.ok(reference(64, 46) !== reference(20, 46));
                copies.length = 0;
                fullCopy = false;
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [base, grouped]));
                assert.equal(copies.length, 2);
                assert.ok(copies.every(rect => rect.width <= 90 && rect.height <= 58));
                const actual = await pixels(driver);
                for (let y = 0; y < 96; y++) for (let x = 0; x < 152; x++) assert.equal(actual(x, y), reference(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('shares projected feedback across a common edge and refreshes it for overlapping triangles', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTY1] = data[Op.VIEWPORTX2] = data[Op.VIEWPORTY2] = float24(32);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        const affine = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
        state.worldMatrix.set(affine);
        state.viewMatrix.set(affine);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.VERTEXTYPE] = NumericEnum.Float << 7;
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x32;
        data[Op.DITHERENABLE] = 1;
        const strip = (input: number[]) => {
            const vertices = Float32Array.from(input);
            buffer.addVertices(new Uint8Array(vertices.buffer), vertices.length / 3, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        data[Op.MATERIALAMBIENT] = 0xff0000;
        const background = strip([-1,-1,0, 1,-1,0, -1,1,0, 1,1,0]);
        data[Op.MATERIALAMBIENT] = 0x00ff00;
        data[Op.MATERIALALPHA] = 128;
        data[Op.ALPHABLENDENABLE] = 1;
        // The first pair shares a diagonal. The last triangle folds back over
        // the second one and must blend against its newly written pixels.
        const overlay = strip([-.5,-.5,0, .25,-.5,0, -.5,.25,0, .25,.25,0, -.25,-.25,0]);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, overlay]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver, 192);
            assert.equal(copies, 3);
            driver.preciseBlending = false;
            copies = 0;
            await driver.drawBatchesTransfer(transfer);
            assert.equal(copies, 2);
            const actual = await pixels(driver, 192);
            for (let y = 0; y < 192; y++) for (let x = 0; x < 192; x++) {
                assert.equal(actual(x, y), reference(x, y));
            }
        } finally {
            driver.dispose();
        }
    });

    it('adds dithered source alpha in 4444 and adds or subtracts it in 565 without copies in fast mode', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        data[Op.DFIX] = 0xffffff;
        data[Op.DTH0] = 0x3030;
        for (let alpha = 0; alpha < 256; alpha++) {
            memory.sw((Memory.MAIN_OFFSET + 0x100 + alpha * 4) | 0x40000000, (alpha << 24) | 0x716951);
        }
        const layer = (blend: boolean) => {
            data[Op.ALPHABLENDENABLE] = data[Op.DITHERENABLE] = Number(blend);
            const vertices = Int16Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const [format, sign] of [[PixelFormat.RGBA_5650, 1], [PixelFormat.RGBA_5650, -1], [PixelFormat.RGBA_4444, 1]]) {
                buffer.reset();
                data[Op.PSM] = format;
                const rgba4444 = format === PixelFormat.RGBA_4444;
                const channels = rgba4444 ? [[0, 4], [8, 4], [16, 4]] : [[0, 5], [8, 6], [16, 5]];
                data[Op.ALPHA] = sign > 0 ? 0xa2 : 0x2a2;
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [layer(false), layer(true)]);
                for (const precise of [true, false]) {
                    driver.preciseBlending = precise;
                    copies = 0;
                    await driver.drawBatchesTransfer(transfer);
                    assert.equal(copies, precise ? 1 : 0);
                    const color = await pixels(driver);
                    for (let alpha = 0; alpha < 256; alpha++) {
                        const pixel = color(alpha % 16, alpha >> 4);
                        const dither = (alpha & 0x31) === 1 ? 3 : 0;
                        for (const [shift, bits] of channels) {
                            const expand = (v: number) => (v & (255 << (8 - bits))) | (v >> bits);
                            const src = (0x716951 >> shift) & 255, dst = expand(src);
                            const term = ((2 * src + 1) * (2 * alpha + 1)) >> 10;
                            const expected = precise ? expand(Math.max(0, dst + sign * term + dither)) :
                                rgba4444 ? dst + expand(term + dither) :
                                dst + sign * (src + dither) * alpha / 255;
                            assert.ok(Math.abs(((pixel >> shift) & 255) - expected) <= (precise || rgba4444 ? 0 : 1));
                        }
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });

    function alphaRamp() {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TFLT] = 0;
        for (let a = 0; a < 256; a++) memory.sw((address + a * 4) | 0x40000000, (a << 24) | 0x914721);
        const layer = (blend: boolean) => {
            data[Op.ALPHABLENDENABLE] = Number(blend);
            const vertices = Int16Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        return {memory, buffer, data, layer};
    }

    it('blends translucent RGBA4444 layers directly in fast mode', async () => {
        const {memory, buffer, data, layer} = alphaRamp();
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x32;
        const background = layer(false);
        const address = Memory.MAIN_OFFSET + 0x500;
        data[Op.TEXADDR0] = address & 0xffffff;
        for (let alpha = 0; alpha < 256; alpha++) {
            memory.sw((address + alpha * 4) | 0x40000000, (alpha << 24) | 0x0066cc);
        }
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, layer(true)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            assert.equal(copies, 1);
            const reference = await pixels(driver);
            driver.preciseBlending = false;
            copies = 0;
            await driver.drawBatchesTransfer(transfer);
            assert.equal(copies, 0);
            const fast = await pixels(driver);
            for (let alpha = 0; alpha < 256; alpha++) {
                const x = (alpha % 16) * 4 + 2, y = (alpha >> 4) * 4 + 2;
                for (const shift of [0, 8, 16]) {
                    const actual = (fast(x, y) >>> shift) & 255;
                    const precise = (reference(x, y) >>> shift) & 255;
                    const source = (0x0066cc >>> shift) & 255, destination = (0x994422 >>> shift) & 255;
                    const expected = (source * alpha + destination * (255 - alpha)) / 255;
                    assert.ok(Math.abs(actual - expected) <= 1);
                    assert.ok(Math.abs(precise - actual) <= 17);
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps RGBA4444 stencil tests and updates with fast source-over', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.PSM] = PixelFormat.RGBA_4444;
        data[Op.ALPHA] = 0x32;
        data[Op.TFLT] = 0;
        const layer = (width: number, address: number, color: number) => {
            data[Op.TEXADDR0] = address & 0xffffff;
            for (let i = 0; i < 256; i++) memory.sw((address + i * 4) | 0x40000000, color);
            const vertices = Int16Array.of(0, 0, 0, 0, 0, width, 16, width, 16, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return buffer.createBatch(state, PrimitiveType.Sprites);
        };
        const background = layer(16, Memory.MAIN_OFFSET + 0x100, 0xffff0000);
        data[Op.STENCILTESTENABLE] = 1;
        data[Op.STST] = (15 << 16) | (0x10 << 8) | TestFunctionEnum.Always;
        data[Op.SOP] = StencilOperationEnum.Replace << 16;
        data[Op.PMSKC] = 0xffffff;
        const stencil = layer(8, Memory.MAIN_OFFSET + 0x500, 0xffffffff);
        data[Op.PMSKC] = 0;
        data[Op.STST] = (15 << 16) | (1 << 8) | TestFunctionEnum.Equal;
        data[Op.SOP] = StencilOperationEnum.Zero << 16;
        data[Op.ALPHABLENDENABLE] = 1;
        const overlay = layer(16, Memory.MAIN_OFFSET + 0x900, 0x800000ff);
        // A second draw testing for 1 must fail after the blend clears the stencil.
        data[Op.SOP] = 0;
        data[Op.ALPHABLENDENABLE] = 0;
        const probe = layer(16, Memory.MAIN_OFFSET + 0xd00, 0xff00ff00);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, stencil, overlay, probe]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const commands = driver['commands'], feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                copies = 0;
                await driver.drawBatchesTransfer(transfer);
                assert.equal(copies, precise ? 1 : 0);
                const color = await pixels(driver);
                assert.equal(color(16, 16), precise ? 0x770088 : 0x7f0080);
                assert.equal(color(48, 16), 0xff0000);
            }
        } finally {
            driver.dispose();
        }
    });

    it('scales the live destination above and below unity without per-primitive copies in fast mode', async () => {
        const {memory, buffer, data, layer} = alphaRamp();
        data[Op.ALPHA] = 0x26a; // dst * (2 * src.a) - src * black
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const count of [1, 2]) {
                buffer.reset();
                const layers = [layer(false), ...Array.from({length: count}, () => layer(true))];
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, layers);
                for (const precise of [true, false]) {
                    driver.preciseBlending = precise;
                    copies = 0;
                    await driver.drawBatchesTransfer(transfer);
                    assert.equal(copies, precise ? count : 0);
                    const color = await pixels(driver);
                    for (let a = 0; a < 256; a++) {
                        const rgb = color(a % 16, a >> 4);
                        for (const shift of [0, 8, 16]) {
                            let expected = (0x914721 >>> shift) & 255;
                            for (let i = 0; i < count; i++) expected = Math.min(255, ((2 * expected + 1) * (4 * a + 1)) >> 10);
                            const tolerance = precise || a === 128 ? 0 : count === 1 ? 1 : 3;
                            assert.ok(Math.abs(((rgb >>> shift) & 255) - expected) <= tolerance);
                        }
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('matches integer GE addition at every doubled source alpha on overlapping draws', async () => {
        const {memory, buffer, data, layer} = alphaRamp();
        data[Op.ALPHA] = 0xa6;
        data[Op.DFIX] = 0xffffff;
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [layer(false), layer(true), layer(true)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let alpha = 0; alpha < 256; alpha++) {
                    const channel = (value: number) => Math.min(255, value + 2 * (((2 * value + 1) * (4 * alpha + 1)) >> 10));
                    const expected = channel(0x21) | (channel(0x47) << 8) | (channel(0x91) << 16);
                    assert.equal(color(alpha % 16, alpha >> 4), expected);
                }
            }
            buffer.reset();
            data[Op.PSM] = PixelFormat.RGBA_5551;
            const base = layer(false);
            data[Op.DITHERENABLE] = 1;
            data[Op.DTH0] = 0x1111;
            const reflection = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [base, layer(true)]);
            const commands = driver['commands'];
            const feedback = commands.feedback.bind(commands);
            let copies = 0;
            commands.feedback = (rect, stencil) => { copies++; feedback(rect, stencil); };
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                copies = 0;
                await driver.drawBatchesTransfer(reflection);
                assert.equal(copies, precise ? 1 : 0);
                const color = await pixels(driver);
                const rgb5 = (v: number) => (v & 0xf8) | (v >> 5);
                for (let alpha = 0; alpha < 256; alpha++) {
                    const channel = (value: number) => {
                        const term = ((2 * value + 1) * (4 * alpha + 1)) >> 10;
                        const sum = Math.min(255, rgb5(value) + term + ((alpha & 0x30) === 0 ? 1 : 0));
                        return precise ? rgb5(sum) : sum;
                    };
                    const expected = channel(0x21) | (channel(0x47) << 8) | (channel(0x91) << 16);
                    assert.equal(color(alpha % 16, alpha >> 4), expected);
                }
            }
            buffer.reset();
            data[Op.ALPHA] = 0x76;
            data[Op.DITHERENABLE] = 0;
            const background = layer(false);
            data[Op.DITHERENABLE] = 1;
            const overlay = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [background, layer(true)]);
            for (const precise of [true, false]) {
                driver.preciseBlending = precise;
                copies = 0;
                await driver.drawBatchesTransfer(overlay);
                assert.equal(copies, precise ? 1 : 0);
                const color = await pixels(driver);
                for (let alpha = 0; alpha < 256; alpha++) {
                    const pixel = color(alpha % 16, alpha >> 4);
                    for (const shift of [0, 8, 16]) {
                        const rgb5 = (v: number) => (v & 0xf8) | (v >> 5);
                        const src = (0x914721 >> shift) & 255, dst = rgb5(src);
                        const term = ((2 * src + 1) * (4 * alpha + 1)) >> 10;
                        const inverse = 255 - 2 * alpha;
                        const dither = (alpha & 0x30) === 0 ? 1 : 0;
                        const rhs = precise ? Math.sign(inverse) * (((2 * dst + 1) * (2 * Math.abs(inverse) + 1)) >> 10) :
                            dst * Math.max(0, inverse) / 255;
                        const sum = Math.min(255, term + rhs + dither);
                        assert.ok(Math.abs(((pixel >> shift) & 255) - (precise ? rgb5(sum) : sum)) <= (precise ? 0 : 1));
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('groups sprites up to the color pitch and preserves row order when a sprite wraps', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.TFLT] = 0;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory);
        try {
            const commands = driver['commands'];
            const draw = commands.draw.bind(commands);
            let draws = 0;
            commands.draw = (...args) => { draws++; draw(...args); };
            const render = async (right: number) => {
                buffer.reset();
                draws = 0;
                const vertices = Int16Array.of(
                    2, 2,  0, 0, 0, 10, 10,    8,  8, 0,
                    0, 0, 60, 0, 0,  2,  2, right, 2, 0,
                    2, 2,  2, 1, 0, 10, 10,   10,  9, 0);
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 6, new VertexInfo().setState(state));
                const batch = buffer.createBatch(state, PrimitiveType.Sprites);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                return pixels(driver);
            };
            driver.setFramebufferSize(960, 544);
            driver.preciseBlending = true;
            const reference = await render(64);
            assert.equal(draws, 3);
            driver.preciseBlending = false;
            const fast = await render(64);
            assert.equal(draws, 1);
            for (let y = 0; y < 18; y++) for (let x = 0; x < 128; x++) assert.equal(fast(x, y), reference(x, y));
            const wrapped = await render(68);
            assert.equal(draws, 4);
            assert.equal(wrapped(0, 0), 0x00ff00);
            assert.equal(wrapped(0, 2), 0x0000ff);
            assert.equal(wrapped(4, 2), 0x00ff00);
            data[Op.PMSKC] = 0x80;
            await render(64);
            assert.equal(draws, 3);
        } finally {
            driver.dispose();
        }
    });

    it('keeps wrapped 1:1 mask bits intact on narrow targets without disabling filtering for stretched sprites', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.FRAMEBUFWIDTH] = 0x040040;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.PMSKC] = 0x0fffff;
        data[Op.TFLT] = 0x107;
        data[Op.SCISSOR2] = 63 | (63 << 10);
        for (let i = 0; i < 256; i++) memory.sw(address + 4 * i, i & 1 ? 0xffff0000 : 0xff000000);
        const vertices = Int16Array.of(15, 0, 0, 0, 0, 31, 16, 16, 16, 0, 15, 0, 16, 0, 0, 31, 16, 48, 16, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const scale of [1, 2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let x = 0; x < 16 * scale; x++) {
                    assert.equal(color(x, scale) & 0xf00000, Math.floor(x / scale) & 1 ? 0 : 0xf00000);
                }
                const interpolated = color(18 * scale - 1, scale) & 0xf00000;
                assert.ok(interpolated > 0 && interpolated < 0xf00000);
            }
        } finally {
            driver.dispose();
        }
    });

    it('uses the 16-byte row pitch of a narrow CLUT4 texture', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TPSM] = PixelFormat.PALETTE_T4;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (15 << 8);
        data[Op.TFLT] = 0;
        new Uint32Array(state.texture.clut.snapshot.buffer).set([0, 0xff0000ff, 0xff00ff00, 0xffff0000]);
        const texels = new Uint8Array(16 * 16).fill(0x33);
        for (let row = 0; row < 16; row++) texels.fill(row & 1 ? 0x22 : 0x11, row * 16, row * 16 + 8);
        memory.writeUint8Array(address, texels);
        const vertices = Int16Array.of(0,0,0,0,0, 16,16,16,16,0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const batch = buffer.createBatch(state, PrimitiveType.Sprites);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
            const color = await pixels(driver);
            for (let y = 0; y < 16; y++) assert.equal(color(3, y), y & 1 ? 0x00ff00 : 0x0000ff);
        } finally {
            driver.dispose();
        }
    });

    it('bounds each joined through strip to its own palette tile while preserving repeat UVs', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.TPSM] = PixelFormat.PALETTE_T8;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
        palette.set([0xff0000ff, 0xff00ff00]);
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sb(address + y * 16 + x, x >= 2 && x < 10 && y >= 2 && y < 10 ? 1 : 0);
        }
        const strip = (left: number, u: number, end: number) => {
            buffer.joinTriangleStrip();
            const vertices = Float32Array.of(
                u, 10, left, 10, 0, u, 2, left, 2, 0,
                end, 10, left + 12, 10, 0, end, 2, left + 12, 2, 0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        };
        strip(0, 2, 10);
        strip(12, 10, 2);
        strip(24, 2, 10);
        strip(36, 18, 26);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.TriangleStrip)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.setFramebufferSize(960, 544);
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            assert.ok(((await pixels(driver))(8, 19) & 255) > 0);
            driver.preciseBlending = false;
            for (const scale of [2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let y = 2 * scale; y < 10 * scale; y++) for (let x = 0; x < 36 * scale; x++) {
                    assert.equal(color(x, y), 0x00ff00);
                }
                assert.equal(color(41 * scale, 6 * scale), 0x00ff00);
                assert.ok((color(41 * scale, 2 * scale) & 255) > 0);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps projected palette sprites inside their native sampling range at higher render scales', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.MAIN_OFFSET + 0x100;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[Op.VERTEXTYPE] = (NumericEnum.Float << 7) | NumericEnum.Float;
        data[Op.TPSM] = PixelFormat.PALETTE_T8;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        data[Op.ALPHABLENDENABLE] = 1;
        data[Op.ALPHA] = 0x32;
        data[Op.VIEWPORTX1] = data[Op.VIEWPORTX2] = float24(32);
        data[Op.VIEWPORTY1] = float24(-16);
        data[Op.VIEWPORTY2] = float24(16);
        data[Op.TEXSCALEU] = data[Op.TEXSCALEV] = float24(1);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        new Uint32Array(state.texture.clut.snapshot.buffer).set([0xff0000ff, 0xff00ff00]);
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sb(address + y * 16 + x, x >= 2 && x < 10 && y >= 2 && y < 10 ? 1 : 0);
        }
        const spriteTransfer = (depths = [0, 0, 0], clear = false) => {
            buffer.reset();
            const batches = [];
            if (clear) {
                const vertexType = data[Op.VERTEXTYPE];
                data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7);
                data[Op.CLEAR] = ((Clear.Color | Clear.Depth) << 8) | 1;
                const vertices = Float32Array.of(0, 0, 32767, 48, 24, 32767);
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
                batches.push(buffer.createBatch(state, PrimitiveType.Sprites));
                data[Op.CLEAR] = 0;
                data[Op.VERTEXTYPE] = vertexType;
            }
            const format = new VertexInfo().setState(state);
            for (const [index, [left, u, endU]] of [[4, 2, 10], [16, 10, 2], [28, 18, 26]].entries()) {
                const vertices = Float32Array.of(
                    u / 16, 2 / 16, left / 32 - 1, 1 - 4 / 16, depths[index],
                    endU / 16, 10 / 16, (left + 8) / 32 - 1, 1 - 12 / 16, depths[index]);
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, format);
            }
            batches.push(buffer.createBatch(state, PrimitiveType.Sprites));
            return OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        };
        const transfer = spriteTransfer();
        for (const scale of [1, 2, 4]) {
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480 * scale, 272 * scale), new GpuStats(), memory, false);
            try {
                driver.textureScaling = 'off';
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (const left of [4, 16]) {
                    for (let y = 4 * scale; y < 12 * scale; y++) for (let x = left * scale; x < (left + 8) * scale; x++) {
                        assert.equal(color(x, y), 0x00ff00, `Scale ${scale} at ${x},${y} was ${color(x, y).toString(16)}`);
                    }
                }
                assert.equal(color(32 * scale, 8 * scale), 0x00ff00);
                if (scale > 1) assert.ok((color(28 * scale, 8 * scale) & 255) > 0);
            } finally {
                driver.dispose();
            }
        }

        data[Op.CLIPENABLE] = data[Op.FOGENABLE] = data[Op.ZTESTENABLE] = data[Op.ZMSK] = 1;
        data[Op.ZTST] = TestFunctionEnum.Always;
        data[Op.ZBUFPTR] = 0xcc000;
        data[Op.ZBUFWIDTH] = 512;
        data[Op.MAXZ] = 65535;
        data[Op.VIEWPORTZ1] = data[Op.VIEWPORTZ2] = float24(32767);
        data[Op.FCOL] = 0x746597;
        data[Op.FFAR] = float24(0.75);
        data[Op.FDIST] = float24(1);
        const fogged = spriteTransfer();
        const browsers = [['AppleWebKit/605.1.15', 30], ['AppleWebKit/537.36 Chrome/130.0.0.0', 60]] as const;
        for (const [agent, warmup] of browsers) {
            const stats = new GpuStats();
            const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
            Object.defineProperty(navigator, 'userAgent', {configurable: true, value: agent});
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), stats, memory, false).finally(() => {
                if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
                else Reflect.deleteProperty(navigator, 'userAgent');
            });
            try {
                driver.textureScaling = 'off';
                const device = driver['device'];
                const compile = device.createRenderPipelineAsync.bind(device);
                const pending: Promise<GPURenderPipeline>[] = [];
                device.createRenderPipelineAsync = descriptor => {
                    const request = compile(descriptor);
                    pending.push(request);
                    return request;
                };
                const commands = driver['commands'];
                const pipeline = commands['pipeline'].bind(commands);
                let selected: GPURenderPipeline | undefined;
                commands['pipeline'] = state => selected = pipeline(state);
                await driver.drawBatchesTransfer(fogged);
                const control = await pixels(driver);
                assert.notEqual(control(24, 24), control(0, 0));
                assert.equal(pending.length, 0);
                stats.presentedFrames = warmup;
                for (let draw = 0; draw < 40; draw++) await driver.drawBatchesTransfer(fogged);
                assert.equal(pending.length, 1);
                const specialized = await pending[0];
                await driver.reset();
                await driver.drawBatchesTransfer(fogged);
                assert.equal(selected, specialized);
                const actual = await pixels(driver);
                for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(actual(x, y), control(x, y));
                if (!commands.dynamicEffects) {
                    data[Op.ZTST] = TestFunctionEnum.GreaterOrEqual;
                    const occluded = spriteTransfer([-0.5, 0, 0.5], true);
                    const occlusionPipeline = commands['occlusionPipeline'].bind(commands);
                    commands['occlusionPipeline'] = () => undefined;
                    await driver.drawBatchesTransfer(occluded);
                    const before = await pixels(driver);
                    assert.equal(before(32, 32), before(4, 4), 'The first sprite must fail the depth test');
                    assert.notEqual(before(80, 32), before(4, 4), 'Equal depth must pass');
                    assert.notEqual(before(128, 32), before(4, 4), 'A closer sprite must pass');
                    let active: GPURenderPipeline | undefined;
                    commands['occlusionPipeline'] = (...args) => {
                        const selected = occlusionPipeline(...args);
                        if (selected) active = selected;
                        return selected;
                    };
                    await driver.drawBatchesTransfer(occluded);
                    const request = pending[1];
                    assert.ok(request, 'Expected a separate occlusion pipeline');
                    const depthPipeline = await request;
                    assert.ok(depthPipeline?.label.includes('occlusion-tested blend'));
                    await driver.drawBatchesTransfer(occluded);
                    assert.equal(active, depthPipeline);
                    const after = await pixels(driver);
                    for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) assert.equal(after(x, y), before(x, y));
                }
            } finally {
                driver.dispose();
            }
        }
    });

    it('reconstructs adjacent and mirrored palette tiles without sampling their atlas neighbours', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TPSM] = PixelFormat.PALETTE_T8;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        data[Op.TWRAP] = 0x101;
        data[Op.TFLT] = 0x107;
        const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
        palette.set([0xff0000ff, 0xff00ff00, 0xffff0000]);
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            const inside = x >= 2 && x < 10 && y >= 2 && y < 10;
            memory.sb(address + y * 16 + x, inside ? 1 + ((x + y) & 1) : 0);
        }
        const tile = (a: number, b: number) => {
            const vertices = Int16Array.of(
                2, 2, a, 2, 0, 10, 2, b, 2, 0,
                2, 10, a, 10, 0, 10, 10, b, 10, 0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [tile(2, 10), tile(18, 10), tile(20, 36)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.preciseBlending = true;
            driver.setFramebufferSize(960, 544);
            await driver.drawBatchesTransfer(transfer);
            const precise = await pixels(driver);
            assert.ok((precise(20, 9) & 255) > 0);
            driver.preciseBlending = false;
            for (const scale of [1, 2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let y = 2 * scale; y < 10 * scale; y++) for (let x = 2 * scale; x < 18 * scale; x++) {
                    const u = Math.floor(x / scale), v = Math.floor(y / scale);
                    const index = 1 + (((u < 10 ? u : 19 - u) + v) & 1);
                    assert.equal(color(x, y), palette[index] & 0xffffff);
                }
                // A stretched strip still interpolates between different palette entries.
                const mixed = color(24 * scale, 5 * scale);
                assert.ok((mixed & 0xff00) > 0 && (mixed & 0xff0000) > 0);
            }
            driver.textureScaling = 'bicubic';
            driver.setFramebufferSize(960, 544);
            await driver.drawBatchesTransfer(transfer);
            const smooth = await pixels(driver);
            // Catmull-Rom on a checkerboard at (0.25, 0.25) mixes 26.37% blue.
            assert.equal(smooth(9, 9), (67 << 16) | (188 << 8));
            for (let y = 4; y < 20; y++) for (let x = 4; x < 20; x++) {
                assert.equal(smooth(x, y) & 255, 0);
                assert.equal(smooth(x, y), smooth(39 - x, y));
            }
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver);
            assert.equal(reference(20, 9), precise(20, 9));
            assert.equal(reference(9, 9), precise(9, 9));
        } finally {
            driver.dispose();
        }
    });

    it('keeps pixel-mapped palette grids on native texel centers', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TPSM] = PixelFormat.PALETTE_T8;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        data[Op.TWRAP] = 0x101;
        data[Op.TFLT] = 0x107;
        const palette = new Uint32Array(state.texture.clut.snapshot.buffer);
        palette.set([0xff00ff00, 0xffff00ff]);
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) {
            for (let x = 0; x < 16; x++) memory.sb(address + y * 16 + x, y === 8 ? 1 : 0);
        }
        const grid = (left: number, xScale: number) => {
            const vertices = [
                [0, 0], [0, 8], [8, 0], [8, 8], [16, 0], [16, 8],
                [16, 8, 0], [0, 8], [0, 8], [0, 8], [0, 16], [8, 8], [8, 16], [16, 8], [16, 16],
            ];
            const bytes = new Uint8Array(Int16Array.from(vertices.flatMap(([x, y, u = x]) =>
                [u, y, left + x * xScale, y, 0])).buffer);
            buffer.addVertices(bytes, vertices.length, bytes.length);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const batches = [grid(0, 1), grid(20, 2)];
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const scale of [1, 2, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let y = 6 * scale; y < 11 * scale; y++) {
                    for (let x = 0; x < 16 * scale; x++) {
                        assert.equal(color(x, y), palette[Number(Math.floor(y / scale) === 8)] & 0xffffff);
                    }
                }
                if (scale > 1) {
                    const mixed = color(22 * scale, 8 * scale);
                    assert.ok(mixed !== (palette[0] & 0xffffff) && mixed !== (palette[1] & 0xffffff));
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps a scrolling palette strip inside its source rows without disabling repeat', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TPSM] = PixelFormat.PALETTE_T8;
        data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        data[Op.TWRAP] = 0;
        new Uint32Array(state.texture.clut.snapshot.buffer).set([0xff0000ff, 0xff00ff00, 0xffff0000]);
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sb(address + y * 16 + x, y >= 2 && y < 10 ? 1 + (x & 1) : 0);
        }
        const strip = (y: number, v: number) => {
            const vertices = Int16Array.of(
                0, v + 8, 0, y + 8, 0, 0, v, 0, y, 0,
                16, v + 8, 16, y + 8, 0, 16, v, 16, y, 0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [strip(-4, 2), strip(4, 2), strip(12, 14)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.setFramebufferSize(1920, 1088);
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            assert.ok(((await pixels(driver))(13, 15) & 255) > 0);
            driver.preciseBlending = false;
            for (const scale of [1, 2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (const y of [4 * scale - 1, 4 * scale]) {
                    const sample = color(3 * scale, y);
                    assert.equal(sample & 255, 0);
                    if (scale > 1) assert.ok((sample & 0xff00) > 0 && (sample & 0xff0000) > 0);
                }
                // The third quad deliberately crosses the texture boundary.
                assert.equal(color(3 * scale, 13 * scale), 255);
                assert.equal(color(3 * scale, 17 * scale) & 255, 0);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps bilinear samples inside direct-color panel corners and one-texel borders', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7) | NumericEnum.Short;
        data[Op.TWRAP] = 0x101;
        const address = Memory.MAIN_OFFSET + 0x100;
        // An alternating pattern exposes nearest filtering inside the tile.
        for (let y = 2; y < 10; y++) for (let x = 3; x < 10; x += 2) {
            memory.sw((address + (y * 16 + x) * 4) | 0x40000000, 0xffff0000);
        }
        const quad = (left: number, right: number, top: number, bottom: number, u0 = 2, u1 = 10, v0 = 2, v1 = 10) => {
            const vertices = new DataView(new ArrayBuffer(4 * 16));
            const points = [[left, bottom, u0, v1], [left, top, u0, v0], [right, bottom, u1, v1], [right, top, u1, v0]];
            points.forEach(([x, y, u, v], i) => {
                vertices.setUint16(i * 16, u, true);
                vertices.setUint16(i * 16 + 2, v, true);
                vertices.setFloat32(i * 16 + 4, x, true);
                vertices.setFloat32(i * 16 + 8, y, true);
            });
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        };
        const finish = () => buffer.createBatch(state, PrimitiveType.TriangleStrip);
        quad(2, 6, 2, 10, 2, 6);
        buffer.joinTriangleStrip();
        quad(6, 10, 2, 10, 6, 10);
        const batches = [finish()];
        quad(18.000015, 10, 2, 10);
        batches.push(finish());
        quad(20, 36, 2, 10);
        batches.push(finish());
        data[Op.TSIZE0] = 4;
        data[Op.TEXADDR0] += 2 * 16 * 4;
        quad(2, 10, 10, 18, 2, 10, 0, 1);
        batches.push(finish());
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.setFramebufferSize(1920, 1088);
            driver.preciseBlending = true;
            await driver.drawBatchesTransfer(transfer);
            const reference = await pixels(driver);
            assert.ok((reference(39, 19) & 255) > 0);
            driver.preciseBlending = false;
            for (const scale of [1, 2, 3, 4]) {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (let y = 2 * scale; y < 18 * scale; y++) {
                    for (let x = 2 * scale; x < (y < 10 * scale ? 18 : 10) * scale; x++) {
                        assert.equal(color(x, y) & 255, 0, `unexpected red at (${x}, ${y}), scale ${scale}`);
                    }
                }
                if (scale > 1) {
                    // The connector at x=6 is inside one image.
                    const inside = color(6 * scale, 5 * scale);
                    assert.ok((inside & 0xff00) > 0 && (inside & 0xff0000) > 0);
                }
                // A genuinely stretched source region still interpolates at its edges.
                assert.ok((color(20 * scale, 5 * scale) & 255) > 0);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps the first bilinear tap inside a 28-texel direct-color row', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.MAIN_OFFSET + 0x100;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7) | NumericEnum.Short;
        data[Op.TWRAP] = 0x101;
        data[Op.TEXBUFWIDTH0] = 0x08001c;
        data[Op.TSIZE0] = 0x0405;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 28; x++) {
            const green = x >= 15 && x < 23 && y >= 2 && y < 10;
            memory.sw((address + (y * 28 + x) * 4) | 0x40000000, green ? 0xff00ff00 : 0xff0000ff);
        }
        const vertices = new DataView(new ArrayBuffer(4 * 16));
        const corners = [[2, 10, 15, 10], [2, 2, 15, 2], [10, 10, 23, 10], [10, 2, 23, 2]];
        for (const [index, [x, y, u, v]] of corners.entries()) {
            const offset = index * 16;
            vertices.setUint16(offset, u, true);
            vertices.setUint16(offset + 2, v, true);
            vertices.setFloat32(offset + 4, x, true);
            vertices.setFloat32(offset + 8, y, true);
        }
        buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
        const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.setFramebufferSize(1920, 1088);
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            for (let y = 8; y < 40; y++) for (let x = 8; x < 40; x++) {
                assert.equal(color(x, y) & 0x00ffffff, 0x0000ff00, `unexpected color at (${x}, ${y})`);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps wrapped VRAM slices separate when scaling a through-mode strip', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x110000;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TEXBUFWIDTH0] = 0x040020;
        data[Op.TSIZE0] = 0x0403;
        // The two sides of the join are green. The opposite ends of both slices are red.
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sw(address + (y * 32 + x) * 4, x >= 4 && x < 12 ? 0xff00ff00 : 0xff0000ff);
        }
        const strip = (x: number, u: number, periods = 1) => {
            data[Op.TEXADDR0] = (address + u * 4) & 0xffffff;
            const end = u + 8 * periods;
            const vertices = Int16Array.of(
                u, 0, x, 0, 0,  end, 0, x + 7, 0, 0,
                u, 8, x, 8, 0,  end, 8, x + 7, 8, 0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return buffer.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [strip(0, 0), strip(7, 8), strip(14, 0, 2)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const [scale, precise] of [[1, false], [2, true], [2, false], [3, false], [4, false]] as const) {
                driver.preciseBlending = precise;
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                for (const x of [7 * scale - 1, 7 * scale]) {
                    if (precise) assert.ok((color(x, 4 * scale) & 255) > 0);
                    else assert.equal(color(x, 4 * scale), 0x00ff00);
                }
                // A draw spanning two periods still wraps to red after its midpoint.
                assert.equal(color(18 * scale, 4 * scale), 0x0000ff);
            }
        } finally {
            driver.dispose();
        }
    });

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

    it('wraps negative U across a bilinear seam while clamping negative V', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = (Memory.MAIN_OFFSET + 0x100) | 0x40000000;
        data[Op.TWRAP] = 0x100;
        memory.sw(address, 0xff00ff00);
        memory.sw(address + 15 * 4, 0xff0000ff);
        for (let x = 0; x < 16; x++) memory.sw(address + (15 * 16 + x) * 4, 0xffff0000);
        const u = -16.25, v = -0.75;
        const vertices = Float32Array.of(u,v,0,0,0, u,v,16,0,0, u,v,0,8,0, u,v,16,8,0);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const [filter, expected] of [[0, 0x0000ff], [0x101, 0x003fbf]]) {
                buffer.reset();
                data[Op.TFLT] = filter;
                buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
                const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                const color = await pixels(driver);
                assert.equal(color(4, 4), expected);
                assert.equal(color(12, 4), expected);
            }
        } finally {
            driver.dispose();
        }
    });

    it('truncates the horizontal bilinear blend before filtering vertically in every RGBA channel', async () => {
        const {state, memory, buffer} = atlas();
        const address = (Memory.MAIN_OFFSET + 0x100) | 0x40000000;
        const texels = [0x05fe1368, 0xfd064bf1, 0x81dca213, 0x3936e7d4];
        for (let index = 0; index < texels.length; index++) {
            memory.sw(address + ((index >> 1) * 16 + (index & 1)) * 4, texels[index]);
        }
        state.data[Op.ALPHATESTENABLE] = 1;
        const blend = (a: number, b: number, weight: number) => (a * (16 - weight) + b * weight) >> 4;
        const expected = new Uint32Array(16 * 16);
        const batches = [];
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            let rgba = 0;
            for (let shift = 0; shift < 32; shift += 8) {
                const channel = texels.map(value => (value >>> shift) & 255);
                rgba |= blend(blend(channel[0], channel[1], x), blend(channel[2], channel[3], x), y) << shift;
            }
            expected[y * 16 + x] = rgba & 0xffffff;
            state.data[Op.ATST] = 0xff0000 | ((rgba >>> 24) << 8) | TestFunctionEnum.Equal;
            // Sample inside each four-bit weight interval to avoid rasterization ties.
            const u = 0.5 + (x + 0.25) / 16, v = 0.5 + (y + 0.25) / 16;
            const left = x * 4, top = y * 4;
            const vertices = Float32Array.of(u,v,left,top,0, u,v,left+4,top,0,
                u,v,left,top+4,0, u,v,left+4,top+4,0);
            buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            batches.push(buffer.createBatch(state, PrimitiveType.TriangleStrip));
        }
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches));
            const color = await pixels(driver);
            for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
                assert.equal(color(x * 4 + 2, y * 4 + 2), expected[y * 16 + x], `Bilinear weights ${x}, ${y}`);
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps four-bit bilinear weights at both seams of a non-power-of-two texture region', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = (Memory.MAIN_OFFSET + 0x100) | 0x40000000;
        const left = 2, top = 3, width = 3, height = 5;
        const setTexel = (x: number, y: number, value: number) => memory.sw(address + (y * 16 + x) * 4, value);
        setTexel(left, top, 0xffffffff);
        setTexel(left + width - 1, top, 0xffff0000);
        setTexel(left, top + height - 1, 0xff00ff00);
        setTexel(left + width - 1, top + height - 1, 0xff0000ff);
        const u = -width - 0.25, v = -height - 0.25;
        const vertices = Float32Array.of(u,v,0,0,0, u,v,16,0,0, u,v,0,8,0, u,v,16,8,0);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            // Resident framebuffer regions can have arbitrary dimensions within the texture.
            const params = driver['commands'].params;
            const setRects = params.setMipRects.bind(params);
            params.setMipRects = rects => {
                const regions = rects.slice();
                regions.set([left, top, width, height]);
                setRects(regions);
            };
            for (const [mode, expected] of [[0, 0x3f3f9f], [1, 0x3fff3f], [0x100, 0xff3f3f], [0x101, 0xffffff]]) {
                buffer.reset();
                data[Op.TWRAP] = mode;
                buffer.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
                const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                const color = await pixels(driver);
                assert.equal(color(4, 4), expected);
            }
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

    for (const [label, grid, pageX, clipped, filtered] of [
        ['a single row of RGB5551 slices', false, 0],
        ['a modulated RGB565 grid with trailing texture rows', true, 0],
        ['the second RGB565 page of a wide framebuffer', false, 480],
        ['a wide RGB565 page with the last column clipped', false, 480, true],
        ['a filtered opaque RGB5551 grid with stencil replacement', true, 0, false, true],
    ] as const) it('keeps subpixels until invalidation in a tiled LCD copy using ' + label, async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS + 0xcc000;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            const frame = driver['frame'], device = driver['device'];
            data[Op.FRAMEBUFPTR] = address & 0xffffff;
            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            device.queue.submit([encoder.finish()]);
            const packed = device.createBuffer({size: 512 * 272 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            new Uint32Array(packed.getMappedRange()).fill(0xff00ff00);
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => new Uint32Array(512 * 272).fill(0xff00ff00),
                () => packed.destroy(), packed);
            // Two subpixels at 2×, only the second color survives the native resolve.
            device.queue.writeTexture({texture: frame.color}, Uint32Array.of(0xff0000ff, 0xff00ff00), {}, [2, 1]);
            frame.markColorRows(0, frame.height);
            frame['storeSnapshot'](snapshot);
            data[Op.FRAMEBUFPTR] = 0;
            data[Op.VERTEXTYPE] = 0x800102;
            data[Op.TEXADDR0] = address & 0xffffff;
            data[Op.TEXBUFWIDTH0] = 0x040200;
            data[Op.TSIZE0] = 0x0909;
            data[Op.TWRAP] = grid ? 0 : 0x101;
            data[Op.TFLT] = 0;
            data[Op.TFUNC] = grid ? 0x100 : 1;
            data[Op.MATERIALAMBIENT] = 0xffffff;
            data[Op.MATERIALALPHA] = 255;
            data[Op.PSM] = grid ? PixelFormat.RGBA_5650 : PixelFormat.RGBA_5551;
            if (filtered) {
                data[Op.PSM] = PixelFormat.RGBA_5551;
                data[Op.TFUNC] = 0;
                data[Op.TFLT] = data[Op.TWRAP] = 0x101;
                data[Op.ALPHABLENDENABLE] = data[Op.STENCILTESTENABLE] = 1;
                data[Op.ALPHA] = 0x32;
                data[Op.STST] = 0xffff01;
                data[Op.SOP] = 0x020000;
            }
            if (grid) {
                // A 512×512 texture extends into a second page below the visible image.
                const extra = new FramebufferSnapshot(() => new Uint32Array(512 * 128), () => {}, packed);
                frame['storeColor']({address: address + 512 * 272 * 4, stride: 512, width: 512, rows: 128,
                    format: PixelFormat.RGBA_8888, bytes: 4}, extra, 0, 128);
                extra.release();
            }
            buffer.setRenderer({fastTextureScale: 2, captureTexture: frame.captureTexture.bind(frame)});
            const vertices = grid ? Int16Array.of(
                0,0,0,0,0, 240,136,240,136,0, 240,0,240,0,0, 480,136,480,136,0,
                0,136,0,136,0, 240,272,240,272,0, 240,136,240,136,0, 480,272,480,272,0
            ) : Int16Array.of(0,0,0,0,0, 120,272,120,272,0, 120,0,120,0,0, 480,272,480,272,0);
            if (pageX) {
                data[Op.FRAMEBUFWIDTH] = 0x040400;
                data[Op.SCISSOR2] = data[Op.REGION2] = 0xfffff;
                if (clipped) data[Op.SCISSOR2] = (pageX + 478) | (271 << 10);
                memory.sh(Memory.DEFAULT_FRAME_ADDRESS + (pageX + 479) * 2, 0x001f);
                data[Op.PSM] = PixelFormat.RGBA_5650;
                data[Op.TFUNC] = 3;
                for (let x = 2; x < vertices.length; x += 5) vertices[x] += pageX;
            }
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), vertices.length / 5, new VertexInfo().setState(state));
            const batch = buffer.createBatch(state, PrimitiveType.Sprites);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            let restores = 0;
            const readDisplay = memory.readDisplay.bind(memory);
            memory.readDisplay = (...args) => { restores++; return readDisplay(...args); };
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            assert.equal(color(0, 0), 0x0000ff);
            assert.equal(color(1, 0), 0x00ff00);
            if (filtered) assert.equal(memory.lhu(Memory.DEFAULT_FRAME_ADDRESS) & 0x8000, 0x8000);
            if (pageX) {
                assert.equal(restores, clipped ? 1 : 0);
                assert.equal(memory.lhu(Memory.DEFAULT_FRAME_ADDRESS + (pageX + 479) * 2), clipped ? 0x001f : 0);
            }
            // A later CPU write invalidates the live view. Replay the queued native data.
            memory.sw(address, 0xffffffff);
            await driver.drawBatchesTransfer(transfer);
            assert.equal((await pixels(driver))(0, 0), 0x00ff00);
        } finally {
            driver.dispose();
        }
    });

    it('samples the first and last texels of a shortened repeat strip at 4x', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS + 0x154000;
        data[Op.VERTEXTYPE] = 0x800102;
        data[Op.TEXADDR0] = address & 0xffffff;
        data[Op.TEXBUFWIDTH0] = 0x040200;
        data[Op.TSIZE0] = 0x0909;
        data[Op.TFLT] = data[Op.TWRAP] = 0;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            const frame = driver['frame'];
            const packed = driver['device'].createBuffer({size: 512 * 272 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint32Array(packed.getMappedRange());
            for (let i = 0; i < words.length; i++) words[i] = 0xff000001 + i;
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            frame['storeColor']({address, stride: 512, width: 512, rows: 272, format: PixelFormat.RGBA_8888, bytes: 4},
                snapshot, 0, 272);
            snapshot.release();
            buffer.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
            const vertices = new Uint16Array(90);
            for (let x = 0; x <= 512; x += 64) {
                vertices.set([x,0,x,0,65270, x,272,x,272,65270], x / 64 * 10);
            }
            buffer.addVertices(new Uint8Array(vertices.buffer), 18, vertices.byteLength);
            const batch = buffer.createBatch(state, PrimitiveType.TriangleStrip);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver, 1088);
            for (let y = 0; y < 1088; y++) {
                for (const x of [0, 3, 4, 191]) assert.equal(color(x, y), 1 + (y >> 2) * 512 + (x >> 2));
            }
        } finally {
            driver.dispose();
        }
    });

    it('keeps the filtered edges of a scaled LCD copy inside the visible source rows', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const source = Memory.DEFAULT_FRAME_ADDRESS + 0xc0000;
        data[Op.VERTEXTYPE] = 0x800102;
        data[Op.TEXADDR0] = source & 0xffffff;
        data[Op.TEXBUFWIDTH0] = 0x040200;
        data[Op.TSIZE0] = 0x0909;
        data[Op.TWRAP] = 0;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
        try {
            driver.preciseBlending = false;
            const packed = driver['device'].createBuffer({size: 512 * 512 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const texels = new Uint32Array(packed.getMappedRange());
            texels.fill(0xff00ff00, 0, 512 * 136);
            texels.fill(0xffff0000, 512 * 136, 512 * 272);
            texels.fill(0xff0000ff, 512 * 272);
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            buffer.setRenderer({fastTextureScale: 4, captureTexture: () =>
                new ResidentFramebufferTexture([{snapshot, offset: 0, first: 0, end: 512, x: 0, width: 512}],
                    512, 512, 512, PixelFormat.RGBA_8888, memory, source)});
            const vertices: number[] = [];
            for (let x = 0; x < 480; x += 32) vertices.push(x, 0, x, 0, 0, x + 32, 272, x + 32, 272, 0);
            const tiles = Int16Array.from(vertices);
            buffer.addSpriteVertices(new Uint8Array(tiles.buffer), tiles.length / 5, new VertexInfo().setState(state));
            const batch = buffer.createBatch(state, PrimitiveType.Sprites);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            snapshot.release();
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver, 1088);
            // The interior still uses both bilinear taps at the color boundary.
            assert.equal(color(40, 543), 0x4faf00);
            assert.equal(color(40, 0), 0x00ff00);
            assert.equal(color(40, 1087), 0xff0000);
        } finally {
            driver.dispose();
        }
    });

    it('keeps 1:1 texel centers when a wrapping sprite texture stays on the GPU', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x14c000;
        data[Op.VERTEXTYPE] = 0x800102;
        data[Op.TEXADDR0] = address & 0xffffff;
        data[Op.TEXBUFWIDTH0] = 0x040200;
        data[Op.TSIZE0] = 0x0909;
        data[Op.TWRAP] = 0x101;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            driver.setFramebufferSize(960, 544);
            const packed = driver['device'].createBuffer({size: 512 * 274 * 4, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const words = new Uint32Array(packed.getMappedRange());
            for (let i = 0; i < words.length; i++) words[i] = i & 1 ? 0xff00ff00 : 0xff0000ff;
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            buffer.setRenderer({fastTextureScale: 2, captureTexture: (_, end) => {
                assert.equal(end, 274);
                return new ResidentFramebufferTexture([{snapshot, offset: 0, first: 0, end: end!, x: 0, width: 512}],
                    512, 512, 512, PixelFormat.RGBA_8888, memory, address, undefined, end);
            }});
            const vertices = Int16Array.of(0, 0, 0, 0, 0, 480, 272, 480, 272, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            const batch = buffer.createBatch(state, PrimitiveType.Sprites);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            snapshot.release();
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            for (let x = 0; x < 128; x++) assert.equal(color(x, 2), x & 2 ? 0x00ff00 : 0x0000ff);
        } finally {
            driver.dispose();
        }
    });

    it('keeps a wrapping byte-indexed framebuffer band resident for nearest sprites', async () => {
        const {state, memory, buffer} = atlas();
        const data = state.data, address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const device = driver['device'];
            // The seeded GPU snapshot replaces the canvas readback pool in Deno.
            const filter = driver['frame'].filter;
            driver['frame'].dispose();
            const frame = driver['frame'] = new Framebuffer(device, driver['context'], memory, driver.stats,
                4, false, {} as LazyFramebufferReadback);
            frame.filter = filter;
            const plane = 512 * 272;
            const packed = device.createBuffer({size: plane * 10, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            new Uint32Array(packed.getMappedRange()).fill(0x02010201, plane * 2);
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            frame['storeColor']({address, stride: 512, width: 512, rows: 272, format: PixelFormat.RGBA_5551,
                bytes: 2, size: plane * 2, truncated: false}, snapshot, 0, 272);
            snapshot.release();
            buffer.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
            data[Op.TEXADDR0] = (address + 480) & 0xffffff;
            data[Op.TEXBUFWIDTH0] = 0x040400;
            data[Op.TSIZE0] = 0x0909;
            data[Op.TPSM] = PixelFormat.PALETTE_T8;
            data[Op.TFLT] = 0;
            data[Op.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
            new Uint32Array(state.texture.clut.snapshot.buffer).set([0, 0xff0000ff, 0xff00ff00]);
            const vertices = Float32Array.of(0, 0, 0, 0, 0, 32, 272, 16, 272, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            const batch = buffer.createBatch(state, PrimitiveType.Sprites);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver, 1088);
            for (const y of [0, 1, 1086, 1087]) {
                for (let x = 0; x < 64; x++) assert.equal(color(x, y), x & 2 ? 0x00ff00 : 0x0000ff);
            }
        } finally {
            driver.dispose();
        }
    });

    it('reuses framebuffer layouts while restoring words changed through an aliased format', async () => {
        const {state, memory, buffer} = atlas();
        const {data} = state, width = 64;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        data[Op.TEXTUREMAPENABLE] = 0;
        data[Op.FRAMEBUFPTR] = address & 0xffffff;
        data[Op.FRAMEBUFWIDTH] = 0x040000 | width;
        data[Op.SCISSOR2] = data[Op.REGION2] = 63 | (63 << 10);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const frame = driver['frame'];
            const draw = async (format: PixelFormat, left: number, right: number, rgb: number) => {
                buffer.reset();
                data[Op.PSM] = format;
                data[Op.MATERIALAMBIENT] = rgb;
                const vertices = Int16Array.of(left, 0, 0, right, 16, 0);
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
                const batch = buffer.createBatch(state, PrimitiveType.Sprites);
                await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]));
                return frame.color;
            };
            const rgb565 = await draw(PixelFormat.RGBA_5650, 0, 32, 0x0000ff);
            assert.equal((await pixels(driver))(8, 8), 0x0000ff);
            // Blue's raw nibble (0x0f00) becomes red plus green in RGB565.
            const rgba4444 = await draw(PixelFormat.RGBA_4444, 0, 8, 0xff0000);
            assert.ok(rgb565 !== rgba4444);
            const rebound = await draw(PixelFormat.RGBA_5650, 8, 16, 0x00ff00);
            const color = await pixels(driver);
            assert.equal(color(8, 8), 0x08e300);
            assert.equal(color(40, 8), 0x00ff00);
            assert.equal(color(80, 8), 0x0000ff);
            assert.equal(rebound, rgb565);
        } finally {
            driver.dispose();
        }
    });

    it('samples the surviving rows of a differently formatted framebuffer on the GPU', async () => {
        const {state, memory, buffer} = atlas();
        const {data} = state, width = 64, height = 8, pitch = width * 2;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        memory.getPointerU16Array(address, pitch * height).fill(0xf00f);
        const patch = Memory.MAIN_OFFSET + 0x400;
        memory.getPointerU16Array(patch, pitch).fill(0xf0f0);
        data[Op.TPSM] = PixelFormat.RGBA_4444;
        data[Op.TEXADDR0] = address & 0xffffff;
        data[Op.TEXBUFWIDTH0] = 0x040000 | width;
        data[Op.TSIZE0] = 0x0306;
        data[Op.TFLT] = 0;
        data[Op.TWRAP] = 0x0101;
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
        try {
            const device = driver['device'];
            driver['frame'].dispose();
            const frame = driver['frame'] = new Framebuffer(device, driver['context'], memory, driver.stats,
                4, false, {} as LazyFramebufferReadback);
            const plane = 512 * frame.capacity;
            const packed = device.createBuffer({size: plane * 10, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
            const native = new Uint16Array(packed.getMappedRange(), plane * 8);
            for (let row = 2; row < 6; row++) native.fill(0xff00, row * 512, row * 512 + width);
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            frame['storeColor']({address, width, stride: width, rows: height, format: PixelFormat.RGBA_5650, bytes: 2,
                size: height * pitch, truncated: false}, snapshot, 2, 6);
            snapshot.release();
            memory.copyToVram(patch, address + 4 * pitch, pitch);

            driver.enableLazyReadback = true;
            buffer.setRenderer(driver);
            const vertices = Float32Array.of(0, 0, 0, 0, 0, width, height, width, height, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            const batch = buffer.createBatch(state, PrimitiveType.Sprites);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], true);
            releaseResidentTexture(batch);
            // This fixture supplies the source snapshot directly, so the destination uses normal mapped readback.
            driver.enableLazyReadback = false;
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver, height * 4);
            const expected = [0x0000ff, 0x0000ff, 0xff0000, 0xff0000, 0x00ff00, 0xff0000, 0x0000ff, 0x0000ff];
            for (let y = 0; y < height; y++) assert.equal(color(16, 4 * y + 2), expected[y]);
        } finally {
            driver.dispose();
        }
    });

    it('matches RAM when a filtered 5650 sprite samples across two shifted 5551 targets', async () => {
        const render = async (resident: boolean) => {
            const {state, memory, buffer} = atlas();
            const data = state.data, width = 512, pitch = width * 2;
            const address = Memory.DEFAULT_FRAME_ADDRESS + 0xcc000;
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory, false);
            try {
                const device = driver['device'];
                if (resident) {
                    driver['frame'].dispose();
                    const frame = driver['frame'] = new Framebuffer(device, driver['context'], memory, driver.stats,
                        4, false, {} as LazyFramebufferReadback);
                    const plane = width * frame.capacity;
                    const store = (address: number, rows: number, format: PixelFormat, rgba: number, native: number) => {
                        const packed = device.createBuffer({size: plane * 10, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
                            mappedAtCreation: true});
                        const mapped = packed.getMappedRange();
                        new Uint32Array(mapped, 0, plane).fill(rgba, 0, width * rows);
                        new Uint16Array(mapped, plane * 8).fill(native, 0, width * rows);
                        packed.unmap();
                        const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                            () => packed.destroy(), packed);
                        frame['storeColor']({address, width, stride: width, rows, format, bytes: 2, size: rows * pitch,
                            truncated: false}, snapshot, 0, rows);
                        snapshot.release();
                    };
                    store(address, 32, PixelFormat.RGBA_5650, 0xff0000ff, 0x001f);
                    store(address + 32 * pitch, 4, PixelFormat.RGBA_5551, 0xff00ff00, 0x83e0);
                    store(address + 32 * pitch + pitch / 2, 4, PixelFormat.RGBA_5551, 0xffff0000, 0xfc00);
                    buffer.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
                } else {
                    const texture = memory.getPointerU16Array(address, pitch * 37);
                    texture.fill(0x001f, 0, width * 32);
                    texture.fill(0x83e0, width * 32, width * 32 + width / 2);
                    texture.fill(0xfc00, width * 32 + width / 2, width * 36 + width / 2);
                }
                data[Op.VERTEXTYPE] = 0x800102;
                data[Op.TPSM] = PixelFormat.RGBA_5650;
                data[Op.TEXADDR0] = address & 0xffffff;
                data[Op.TEXBUFWIDTH0] = 0x040000 | width;
                data[Op.TSIZE0] = 0x0909;
                data[Op.TWRAP] = data[Op.TFLT] = 0x101;
                const vertices = Int16Array.of(248,30,0,0,0, 264,34,16,8,0);
                buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
                const batch = buffer.createBatch(state, PrimitiveType.Sprites);
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch], resident);
                releaseResidentTexture(batch);
                await driver.drawBatchesTransfer(transfer);
                return await pixels(driver, 32);
            } finally {
                driver.dispose();
            }
        };
        const ram = await render(false), gpu = await render(true);
        assert.notEqual(ram(16, 15), ram(48, 15));
        for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) assert.equal(gpu(x, y), ram(x, y));
    });

    it('keeps depth snapshots resident when a shifted target overlaps the same eDRAM banks', async () => {
        const {memory} = atlas();
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0x88000;
        const depthBase = base + Memory.EDRAM_SIZE * 3;
        const stride = 512;
        memory.setEdramTranslation(1024);
        try {
            const frame = driver['frame'];
            const expected = new Uint16Array(stride * 80);
            let readbacks = 0;
            const store = (shift: number, rows: number, pattern: number) => {
                const pixels = new Uint32Array(2 * stride * frame.capacity);
                const depth = pixels.subarray(pixels.length / 2);
                for (let i = 0; i < stride * rows; i++) {
                    const value = (i ^ pattern) & 0xffff;
                    depth[i] = value;
                    const physical = memory.mapVramAddress(depthBase + shift + i * 2);
                    expected[(physical - base) / 2] = value;
                }
                const buffer = driver['device'].createBuffer({size: 4, usage: GPUBufferUsage.STORAGE});
                const snapshot = new FramebufferSnapshot(() => { readbacks++; return pixels; }, () => buffer.destroy(), buffer);
                frame['depthOffset'] = base - Memory.DEFAULT_FRAME_ADDRESS + shift;
                frame['depthStride'] = stride;
                frame['endDepthRow'] = rows;
                frame['endDepthColumn'] = shift ? 32 : 480;
                frame['storeDepth'](frame['depthOffset'], stride, snapshot);
                snapshot.release();
            };

            store(0, 80, 0x1234);
            store(0x3c0, 64, 0x5678);
            assert.equal(readbacks, 0);
            memory.flushVramWrites();
            assert.equal(readbacks, 2);
            const actual = memory.getPointerU16Array(base, expected.byteLength);
            for (let i = 0; i < expected.length; i++) assert.equal(actual[i], expected[i]);
        } finally {
            driver.dispose();
        }
    });

    it('prefetches a small native framebuffer after a CPU halfword read', async () => {
        const {state, memory} = atlas();
        const {data} = state, width = 64, firstRow = 5, height = 8, pitch = width * 2;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        const readAddress = address + firstRow * pitch;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.FRAMEBUFPTR] = address & 0xffffff;
        data[Op.FRAMEBUFWIDTH] = 0x040000 | width;
        data[Op.SCISSOR2] = data[Op.REGION2] = 63 | (15 << 10);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const device = driver['device'];
            let downloads = 0;
            const lazyReadback = {
                capture(size: number) {
                    const buffer = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
                    const snapshot = new FramebufferSnapshot(() => {
                        downloads++;
                        return new Uint32Array(512 * 272).fill(0xff0000ff);
                    }, () => buffer.destroy(), buffer);
                    return {buffer, snapshot};
                },
            } as LazyFramebufferReadback;
            driver['frame'].dispose();
            const frame = driver['frame'] = new Framebuffer(device, driver['context'], memory, driver.stats, 1, false, lazyReadback);
            const draw = (rgba: Uint32Array) => {
                const encoder = device.createCommandEncoder();
                frame.select(state, false, encoder);
                device.queue.writeTexture({texture: frame.color, origin: [0, firstRow]}, rgba,
                    {bytesPerRow: width * 4}, [width, height]);
                frame.markColorRows(firstRow, height, width);
                frame.stage(encoder);
                device.queue.submit([encoder.finish()]);
                assert.equal(frame.readback(), true);
            };

            draw(new Uint32Array(width * height).fill(0xff0000ff));
            assert.equal(memory.prepareVramRead(readAddress, 2), undefined);
            assert.equal(memory.lhu(readAddress), 0x001f);

            const colors = new Uint32Array(width * height).fill(0xff00ff00);
            colors.fill(0xffff0000, width * (height - 1));
            draw(colors);
            const ready = memory.prepareVramRead(readAddress, 2);
            assert.ok(ready);
            await ready;
            assert.equal(memory.lhu(readAddress), 0x07e0);
            assert.equal(memory.lhu(readAddress + (height - 1) * pitch + (width - 1) * 2), 0xf800);
            assert.equal(downloads, 1);
        } finally {
            driver.dispose();
        }
    });

    it('maps repeated RGBA halfword reads and keeps guest pitch padding intact', async () => {
        const {memory} = atlas();
        const stats = new GpuStats();
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), stats, memory);
        try {
            const frame = driver['frame'], device = driver['device'];
            const width = 160, stride = 192, first = 5, count = 100;
            const end = first + count;
            const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
            const start = address + first * stride * 4;
            const target = {address, width, stride, rows: end, size: stride * end * 4,
                format: PixelFormat.RGBA_8888, bytes: 4, truncated: false};
            const padding = start + width * 4;
            memory.sw(padding, 0x12345678);
            const pixel = (frameNumber: number, x: number, y: number) =>
                ((frameNumber + 16) << 24) | (y << 16) | (x << 8) | (x ^ y);
            for (let frameNumber = 0; frameNumber < 6; frameNumber++) {
                stats.presentedFrames = frameNumber;
                const source = device.createBuffer({size: 512 * frame.capacity * 10,
                    usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
                const words = new Uint32Array(source.getMappedRange());
                for (let y = first; y < end; y++) {
                    for (let x = 0; x < width; x++) words[y * 512 + x] = pixel(frameNumber, x, y);
                }
                source.unmap();
                const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                    () => source.destroy(), source);
                const encoder = device.createCommandEncoder();
                const staged = frameNumber > 0 ? frame['stageRgbaColor'](encoder, source, target, first, end) : undefined;
                assert.equal(!!staged, frameNumber === 5);
                device.queue.submit([encoder.finish()]);
                frame['storeColor'](target, snapshot, first, end, undefined, staged);
                snapshot.release();
                assert.equal(memory.prepareVramRead(padding, 2), undefined);
                const read = memory.prepareVramRead(start + 2, 2);
                assert.ok(read);
                await read;

                assert.equal(memory.lhu(start + 2), pixel(frameNumber, 0, first) >>> 16);
                assert.equal(memory.lhu(start + (count - 1) * stride * 4 + (width - 1) * 4),
                    pixel(frameNumber, width - 1, end - 1) & 0xffff);
                assert.equal(memory.lw(padding), 0x12345678);
            }
        } finally {
            driver.dispose();
        }
    });

    it('restores RGB565 rows above a pending draw from a resident snapshot', async () => {
        const {state, memory} = atlas();
        const {data} = state, width = 64, rows = 272, scale = 4;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x100000;
        data[Op.PSM] = PixelFormat.RGBA_5650;
        data[Op.FRAMEBUFPTR] = address & 0xffffff;
        data[Op.FRAMEBUFWIDTH] = 0x040000 | width;
        data[Op.SCISSOR1] = 8 << 10;
        data[Op.SCISSOR2] = 63 | (15 << 10);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(1920, 1088), new GpuStats(), memory);
        try {
            const device = driver['device'];
            driver['frame'].dispose();
            const frame = driver['frame'] = new Framebuffer(device, driver['context'], memory, driver.stats,
                scale, false, {} as LazyFramebufferReadback);
            frame.allowEarlyColorRestore = true;
            const plane = 512 * rows;
            const packed = device.createBuffer({size: plane * 10, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true});
            const rgb565 = new Uint16Array(packed.getMappedRange(), plane * 8);
            for (let y = 0; y < rows; y++) {
                rgb565.fill(y < 8 ? 0x001f : y < 16 ? 0x07e0 : 0xf800, y * 512, y * 512 + width);
            }
            packed.unmap();
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer readback'); },
                () => packed.destroy(), packed);
            frame['storeColor']({address, stride: width, width, rows, format: PixelFormat.RGBA_5650,
                bytes: 2, size: width * rows * 2, truncated: false}, snapshot, 0, rows);
            snapshot.release();

            const encoder = device.createCommandEncoder();
            frame.select(state, false, encoder);
            assert.equal(frame['validColorRows']?.first, 8);
            assert.equal(frame['validColorRows']?.end, 16);
            // The first restore is still queued in the caller's encoder.
            frame.ensureColorRows(4 * scale, 4 * scale);
            frame.ensureColorRows(16 * scale, 8 * scale);
            device.queue.submit([encoder.finish()]);
            const color = await pixels(driver);
            for (let y = 0; y < 24 * scale; y++) {
                assert.equal(color(32, y), y < 8 * scale ? 0x0000ff : y < 16 * scale ? 0x00ff00 : 0xff0000);
            }
        } finally {
            driver.dispose();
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
            for (const [scale, bicubic] of [[2, false], [3, false], [4, false], [2, true], [4, true]] as const) {
                driver.textureScaling = bicubic ? 'bicubic' : 'off';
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

    it('reconstructs diagonal subpixels with xBRZ and keeps native and precise sampling intact', async () => {
        const {state, memory, buffer} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sw(address + (y * 16 + x) * 4, x + y <= 14 ? 0xffffffff : 0xff000000);
        }
        const vertices = Float32Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.textureScaling = 'xbrz';
            const render = async (scale: number) => {
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                return pixels(driver);
            };
            const native = await render(1);
            assert.equal(native(7, 7), 0xffffff);
            assert.equal(native(8, 7), 0);
            driver.antialiasing = true;
            assert.equal((await render(1))(15, 15), 0xffffff);
            driver.antialiasing = false;
            const twice = await render(2);
            assert.equal(twice(14, 14), 0xffffff);
            assert.equal(twice(15, 15), 0x808080);
            const four = await render(4);
            assert.equal(four(30, 30), 0xffffff);
            assert.equal(four(30, 31), 0x808080);
            assert.equal(four(31, 30), 0x808080);
            assert.equal(four(31, 31), 0);
            driver.enableBilinear = false;
            assert.equal((await render(4))(31, 31), 0xffffff);
            driver.enableBilinear = true;
            driver.textureScaling = 'off';
            assert.equal((await render(4))(31, 31), 0xffffff);
            driver.preciseBlending = true;
            const baseline = (await render(2))(15, 15);
            driver.textureScaling = 'xbrz';
            assert.equal((await render(2))(15, 15), baseline);
        } finally {
            driver.dispose();
        }
    });

    it('matches full xBRZ for clamped sprite regions as cached atlas coverage expands', async () => {
        const {state, memory} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        const data = state.data;
        data[Op.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[Op.TWRAP] = 0x101;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sw(address + (y * 16 + x) * 4, ((x + y) % 4) < 2 ? 0xffc0c0c0 : 0x000030ff);
        }
        const sprite = (u: number, v: number) => {
            const buffer = new OptimizedDrawBuffer(memory);
            const vertices = Uint16Array.of(u, v, 4, 4, 0, u + 6, v + 6, 12, 12, 0);
            buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            return OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        };
        const draws = [sprite(0, 0), sprite(10, 10), sprite(0, 0)];
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            driver.textureScaling = 'xbrz';
            const scaler = driver['textures'].scaler;
            const scaleTexture = scaler.scale.bind(scaler);
            for (const factor of [2, 4]) {
                driver.setFramebufferSize(480 * factor, 272 * factor);
                const render = async (bounded: boolean) => {
                    const regions = [];
                    const images: GPUTexture[] = [];
                    scaler.scale = (source, view, scale, frame, mode, region) => {
                        regions.push(region);
                        const scaled = scaleTexture(source, view, scale, frame, mode, bounded ? region : undefined);
                        if (scaled) images.push(scaled.image);
                        return scaled;
                    };
                    const result: number[][] = [];
                    for (const draw of draws) {
                        await driver.drawBatchesTransfer(draw);
                        const pixel = await pixels(driver);
                        result.push(Array.from({length: (8 * factor) ** 2}, (_, i) =>
                            pixel(4 * factor + i % (8 * factor), 4 * factor + Math.floor(i / (8 * factor)))));
                    }
                    assert.equal(JSON.stringify(regions), JSON.stringify([
                        {x: 0, y: 0, endX: 8, endY: 8}, {x: 8, y: 8, endX: 16, endY: 16}, {x: 0, y: 0, endX: 8, endY: 8},
                    ]));
                    if (bounded) {
                        assert.equal(images[0].width, 8 * factor);
                        assert.equal(images[0].height, 8 * (factor + 1));
                        assert.equal(images[1].width, 16 * factor);
                        assert.equal(images[2], images[1]);
                    } else {
                        assert.equal(images[0].width, 16 * factor);
                    }
                    return result;
                };
                const bounded = await render(true);
                const full = await render(false);
                assert.ok(new Set(full[0]).size > 2);
                assert.equal(JSON.stringify(bounded), JSON.stringify(full));
            }
        } finally {
            driver.dispose();
        }
    });

    it('reconstructs Anime4K textures above native resolution and replaces cached xBRZ images', async () => {
        const {state, memory, buffer} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sw(address + (y * 16 + x) * 4, x + y <= 14 ? 0xffc0c0c0 : 0xff202020);
        }
        const vertices = Float32Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            const render = async (mode: typeof driver.textureScaling, scale: number) => {
                driver.textureScaling = mode;
                driver.setFramebufferSize(480 * scale, 272 * scale);
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                return Array.from({length: (16 * scale) ** 2}, (_, i) => color(i % (16 * scale), Math.floor(i / (16 * scale))));
            };
            const native = await render('off', 1);
            assert.ok((await render('anime4k', 1)).every((pixel, i) => pixel === native[i]));
            const unfiltered = await render('off', 2);
            const anime = await render('anime4k', 2);
            const xbrz = await render('xbrz', 2);
            assert.ok(anime.some((pixel, i) => pixel !== unfiltered[i]));
            assert.ok(anime.some((pixel, i) => pixel !== xbrz[i]));
            assert.ok((await render('anime4k', 2)).every((pixel, i) => pixel === anime[i]));
            driver.preciseBlending = true;
            const precise = await render('off', 2);
            assert.ok((await render('anime4k', 2)).every((pixel, i) => pixel === precise[i]));
        } finally {
            driver.dispose();
        }
    });

    it('does not pull adjacent atlas colors into reconstructed corners at 2x, 3x or 4x', async () => {
        const {state, memory, buffer} = atlas();
        const vertices = Float32Array.of(2, 2, 2, 2, 0, 10, 10, 10, 10, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(480, 272), new GpuStats(), memory);
        try {
            for (const mode of ['xbrz', 'anime4k'] as const) {
                driver.textureScaling = mode;
                for (const scale of [2, 3, 4]) {
                    driver.setFramebufferSize(480 * scale, 272 * scale);
                    await driver.drawBatchesTransfer(transfer);
                    const color = await pixels(driver);
                    for (let y = 2*scale; y < 10*scale; y++) for (let x = 2*scale; x < 10*scale; x++) {
                        assert.equal(color(x, y), 0x00ff00);
                    }
                }
            }
        } finally {
            driver.dispose();
        }
    });

    it('retains the RGB of zero-alpha texels selected by the PSP alpha test', async () => {
        const {state, memory, buffer} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        // A 5551-style font can use the alpha bit as a selector, not opacity.
        for (let i = 0; i < 256; i++) memory.sw(address + i * 4, 0x0080ff40);
        state.data[Op.ALPHATESTENABLE] = 1;
        state.data[Op.ATST] = 0xff0000 | TestFunctionEnum.Equal;
        const vertices = Float32Array.of(2, 2, 2, 2, 0, 10, 10, 10, 10, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory);
        try {
            for (const mode of ['xbrz', 'bicubic', 'anime4k'] as const) {
                driver.textureScaling = mode;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(12, 12), 0x80ff40);
                assert.equal(color(4, 4), 0x80ff40);
            }
        } finally {
            driver.dispose();
        }
    });

    it('preserves nearest sprite cutouts under alpha testing when reconstructing diagonal edges', async () => {
        const {state, memory, buffer} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        state.data[Op.TFLT] = 0;
        state.data[Op.ALPHATESTENABLE] = 1;
        state.data[Op.ATST] = 0xff0000 | TestFunctionEnum.Greater;
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            memory.sw(address + (y * 16 + x) * 4, x + y <= 14 ? 0x00000000 : 0xffffffff);
        }
        const vertices = Float32Array.of(0, 0, 0, 0, 0, 16, 16, 16, 16, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        for (const mode of ['xbrz', 'bicubic', 'anime4k'] as const) {
            memory.reset();
            const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory);
            try {
                driver.textureScaling = mode;
                await driver.drawBatchesTransfer(transfer);
                const color = await pixels(driver);
                assert.equal(color(15, 15), 0);
                assert.equal(color(16, 15), 0xffffff);
            } finally {
                driver.dispose();
            }
        }
    });

    it('does not tint magnified sprites with the RGB of transparent texels', async () => {
        const {state, memory, buffer} = atlas();
        const address = Memory.MAIN_OFFSET + 0x100;
        // The transparent half has a red matte. Visible samples must stay green.
        for (let y = 2; y < 10; y++) for (let x = 6; x < 10; x++) {
            memory.sw(address + (y * 16 + x) * 4, 0x000000ff);
        }
        const vertices = Float32Array.of(2, 2, 2, 2, 0, 10, 10, 10, 10, 0);
        buffer.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [buffer.createBatch(state, PrimitiveType.Sprites)]);
        const driver = await WebGpuPspDrawDriver.create(new OffscreenCanvas(960, 544), new GpuStats(), memory);
        try {
            driver.preciseBlending = false;
            driver.textureScaling = 'bicubic';
            await driver.drawBatchesTransfer(transfer);
            const color = await pixels(driver);
            assert.equal(color(11, 8), 0x00ff00);
            assert.equal(color(12, 8), 0x00ff00);
            driver.enableBilinear = false;
            await driver.drawBatchesTransfer(transfer);
            assert.equal((await pixels(driver))(12, 8), 0x0000ff);
        } finally {
            driver.dispose();
        }
    });
});
