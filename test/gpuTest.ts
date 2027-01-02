

import {assert, before, after, it, describe, Object_definePropertyTemporarilly} from "./@microtest";
import {ProjectedSpriteBuffer, SpriteTexturePlaneBuffer} from "../src/core/gpu/gpu_sprite";
import {ColorEnum, DisplayListStatus, SyncType, GpuState, IndexEnum, NumericEnum, PrimitiveType, renderHeight, TextureEffect, TextureMapMode, VertexInfo} from "../src/core/gpu/gpu_state";
import {getResidentTexture, isDisjointScreenGrid, OptimizedBatchTransfer, OptimizedDrawBuffer, OptimizedDrawBufferTransfer, releaseResidentTexture, SpriteExpander} from "../src/core/gpu/gpu_vertex";
import {MorphVertexBuffer} from "../src/core/gpu/gpu_morph";
import {rasterizeThroughTriangles, SmallDepthBuffer} from "../src/core/gpu/gpu_patch_raster";
import {PatchBuffer} from "../src/core/gpu/gpu_bezier";
import {GpuBoundingBox} from "../src/core/gpu/gpu_bounds";
import {GpuOpCodes} from "../src/core/gpu/gpu_opcodes";
import {mat4, MathFloat} from "../src/global/math";
import {create as createMemory, createSharedMemory, Memory, TestMemory} from "../src/core/memory";
import {GpuStats} from "../src/core/gpu/gpu_stats";
import {DataCacheOperation} from "../src/core/cpu_data_cache";
import {TextureHandler} from "../src/core/gpu/webgpu/texture";
import {presentationSize} from "../src/core/gpu/webgpu/presentation";
import {FrameCadence} from "../src/core/gpu/webgpu/interpolation";
import {DrawParameters} from "../src/core/gpu/webgpu/parameters";
import {Effect} from "../src/core/gpu/webgpu/shaders";
import {ShaderProfiler} from "../src/core/gpu/webgpu/shader_profiler";
import {Commands, nativeColorBlend, pipelineState, PipelineState, stencilReference} from "../src/core/gpu/webgpu/commands";
import {drawWidth, Framebuffer, groupScreenTiles, ResidentFramebufferTexture} from "../src/core/gpu/webgpu/framebuffer";
import {FramebufferReadbackRows, FramebufferSnapshot, LazyFramebufferReadback, snapshotBytesPerPixel} from "../src/core/gpu/webgpu/readback";
import {classifyPatchBounds, ClipVolume, clipPrimitives, GeClipCache, patchOutsideClipVolume} from "../src/core/gpu/gpu_clipping";
import {addFloat24ViewportCenter, addViewportCenter, geInterpolationScale, geMatrixDot, gePositionTransform, GeTriangleSetup, geTexturePlane, geTriangleSetup, multiplyGeMatrices} from "../src/core/gpu/gpu_math";
import {clipProjectedSpriteRows, clipThroughSpriteRows, clipWrappedSprite, throughVertexBounds, throughDepthClear, primitiveIndices, scaledQuadSampling, WebGpuPspDrawDriver} from "../src/core/gpu/webgpu/driver";
import {joinUvStrips, packTriangleList} from "../src/core/gpu/webgpu/strips";
import {PspGpu, PspGpuCallback} from "../src/core/gpu/gpu_core";
import {copyGeTransfer, copyVramStrip} from "../src/core/gpu/gpu_transfer";
import {DummyPspDisplay, PspDisplay} from "../src/core/display";
import {InterruptManager, PspInterrupts} from "../src/core/interrupt";
import {Stream} from "../src/global/stream";
import {ArrayBufferUtils, Microtask, UidCollection} from "../src/global/utils";
import {PixelConverter, PixelFormat} from "../src/core/pixelformat";
import {GeResult, GeWorkerMemory, vramPageSize} from "../src/emu/gpu_worker_protocol";
import {GeListProcessor} from "../src/emu/ge_list_processor";
import {GeListClient} from "../src/emu/ge_list_client";
import {EmulatorContext} from "../src/emu/context";
import {sceDisplay} from "../src/hle/module/sceDisplay";
import {sceGe_user} from "../src/hle/module/sceGe_user";
import {SceKernelErrors} from "../src/hle/SceKernelErrors";
import {gePageSize, GeListMailbox, type GeListReply, type GeListRequest, type GeRendererMessage} from "../src/emu/ge_list_protocol";
import {readFileSync} from "fs";
import {decodeState, encodeState, StateBindings} from "../src/emu/persistent_state";
import {syscallFixture} from "./hle/syscallFixture";

export function ref() { } // Workaround to allow typescript to include this module

describe('gpu', () => {
    for (const interpreted of [false, true]) {
        for (const remote of [false, true]) {
            const engine = interpreted ? 'interpreter' : 'JavaScript JIT';
            it(`updates the active GE list through sceMeAudio on the ${remote ? 'worker' : 'local'} GE and ${engine}`, () => {
                const {memory, buffer} = createSharedMemory();
                const {memory: workerMemory} = createSharedMemory(buffer);
                const context = new EmulatorContext();
                context.memory = memory;
                const gpu = context.gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
                const mailbox = GeListMailbox.create();
                const processor = remote ? new GeListProcessor(workerMemory, new GpuStats(), mailbox, data => {
                    if (data.kind === 'error') throw new Error(data.message);
                }, async () => {}, () => {}) : undefined;
                const client = processor ? new GeListClient({onmessage: null, onmessageerror: null,
                    postMessage: (request: GeListRequest) => processor.handle(request), close: () => {}},
                    mailbox, gpu, memory, error => { throw error; }) : undefined;
                context.setGeBackend(client);
                const {call} = syscallFixture(interpreted, context);
                try {
                    const start = Memory.MAIN_OFFSET + 0x100, next = start + 0x40;
                    for (const address of [start, next]) {
                        memory.sw(address | 0x40000000, GpuOpCodes.FINISH << 24);
                        memory.sw((address + 4) | 0x40000000, GpuOpCodes.END << 24);
                    }
                    const first = context.ge.listEnqueue(start, start, -1, null);
                    const second = context.ge.listEnqueue(next, next, -1, null);
                    assert.equal(context.ge.listSync(first, SyncType.Peek), DisplayListStatus.Stalling);
                    call('sceMeAudio', 0xE7F06E2B, 0);
                    assert.equal(context.ge.listSync(first, SyncType.Peek), DisplayListStatus.Completed);
                    assert.equal(context.ge.listSync(second, SyncType.Peek), DisplayListStatus.Stalling);
                    call('sceMeAudio', 0xE7F06E2B, 0);
                    assert.equal(context.ge.listSync(second, SyncType.Peek), DisplayListStatus.Completed);
                } finally {
                    client?.close();
                    processor?.close();
                }
            });
        }
    }

    it('keeps primitives together across matrix cursor writes and splits them when matrix data changes', () => {
        const op = GpuOpCodes, float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        const matrices = [
            [op.BONEMATRIXNUMBER, op.BONEMATRIXDATA, op.MAT_BONES],
            [op.WORLDMATRIXNUMBER, op.WORLDMATRIXDATA, op.MAT_WORLD],
            [op.VIEWMATRIXNUMBER, op.VIEWMATRIXDATA, op.MAT_VIEW],
            [op.PROJMATRIXNUMBER, op.PROJMATRIXDATA, op.MAT_PROJ],
            [op.TGENMATRIXNUMBER, op.TGENMATRIXDATA, op.MAT_TEXTURE],
        ];
        for (const [cursor, value, offset] of matrices) {
            const memory = new TestMemory(0x20000), start = 0x10000, vertex = 0x11000;
            const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            const emit = (opcode: GpuOpCodes, data = 0) => (opcode << 24) | data;
            const triangle = emit(op.PRIM, PrimitiveType.Triangles << 16 | 3);
            const commands = Uint32Array.of(
                emit(op.VERTEXTYPE, NumericEnum.Float << 7), emit(op.VADDR, vertex),
                emit(cursor), emit(value, float24(1)), triangle,
                emit(cursor), emit(value, float24(1)), triangle,
                emit(cursor), emit(value, float24(2)), triangle,
                emit(cursor, 5), emit(value), triangle,
                emit(op.FINISH), emit(op.END),
            );
            memory.writeUint8Array(start, new Uint8Array(commands.buffer));
            const draws: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                for (const batch of batches) {
                    const indices = buffer.getIndices().subarray(batch.indexLow, batch.indexHigh);
                    draws.push(`${batch.stateData[offset] >>> 8}/${indices.join()}`);
                }
                gpu.sync();
            });
            gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            Microtask.execute();
            gpu.unregister();
            assert.equal(draws.join(';'), `${float24(1)}/0,1,2,3,4,5;${float24(2)}/0,1,2,3,4,5`);
            assert.equal(gpu.state.data[cursor], 6);
        }
    });

    it('keeps projection overflow out of draws while wrapping CPU-visible reads', () => {
        const memory = new TestMemory(0x20000), start = 0x10000;
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const context = new EmulatorContext();
        context.gpu = gpu;
        const ge = new sceGe_user(context);
        const op = GpuOpCodes, emit = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const one = 0x3f8000, two = 0x400000, three = 0x404000;
        const commands = [
            emit(op.PROJMATRIXNUMBER), emit(op.PROJMATRIXDATA, one),
            emit(op.PROJMATRIXNUMBER, 15), emit(op.PROJMATRIXDATA, two),
            emit(op.PROJMATRIXDATA, 0), emit(op.PROJMATRIXDATA, three),
            emit(op.FINISH), emit(op.END),
        ];
        commands.forEach((value, index) => memory.sw(start + index * 4, value));
        try {
            gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            Microtask.execute();
            assert.equal(gpu.state.projectionMatrix[0], 1);
            assert.equal(gpu.state.projectionMatrix[1], 0);
            assert.equal(gpu.state.projectionMatrix[15], 2);
            assert.equal(ge.sceGeGetCmd(op.PROJMATRIXNUMBER), emit(op.PROJMATRIXNUMBER, 2));

            const readback = Stream.fromSize(16 * 4);
            assert.equal(ge.sceGeGetMtx(10, readback), 0);
            assert.equal(readback.sliceWithLength(0, 4).readUInt32(), 0);
            assert.equal(readback.sliceWithLength(4, 4).readUInt32(), three);

            const saved = Stream.fromSize(GpuState.contextSize);
            gpu.state.saveContext(saved);
            const restored = new GpuState().writeData(gpu.state.readData());
            restored.restoreContext(saved);
            assert.equal(restored.projectionMatrix[0], 0);
            assert.equal(restored.projectionMatrix[1], 3);
            assert.equal(restored.projectionMatrix[15], 2);
        } finally {
            gpu.unregister();
        }
    });

    it('packs adjacent GE contexts without aliasing earlier draws or reordered transfers', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        const source = Array.from({length: 100}, (_, i) => {
            state.data[0] = i;
            state.data[511] = 1000 + i;
            const batch = draw.createBatch(state, PrimitiveType.Triangles);
            batch.textureData = Uint8Array.of(i);
            return batch;
        });
        assert.ok(new Set(source.map(b => b.stateData.buffer)).size < 10);
        const order = [6, 7, 9, 8, 8, ...source.map((_, i) => i)];
        const {buffer, batches} = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, order.map(i => source[i]));
        draw.reset();
        state.data.fill(0);
        draw.createBatch(state, PrimitiveType.Triangles);
        source[8].stateData.fill(0);
        for (const [j, batch] of batches.entries()) {
            const words = new Uint32Array(buffer, batch.stateOffset, 512);
            assert.equal(words[0], order[j]);
            assert.equal(words[511], 1000 + order[j]);
            assert.equal(new Uint8Array(buffer)[batch.textureLow], order[j]);
            if (j) assert.equal(batch.stateOffset, batches[j - 1].stateOffset + GpuState.contextSize);
        }
    });

    it('keeps local GE register snapshots until replay and packs them only for export', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        const source = Array.from({length: 40}, (_, i) => {
            state.data[511] = i + 1;
            return draw.createBatch(state, PrimitiveType.Triangles);
        });
        const local = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, source, true);
        assert.equal(local.buffer.byteLength, 0);
        draw.reset();
        state.data.fill(0);
        draw.createBatch(state, PrimitiveType.Triangles);
        const saved = OptimizedDrawBufferTransfer.serialize(local);
        assert.equal(saved.buffer.byteLength, source.length * GpuState.contextSize);
        assert.equal(OptimizedDrawBufferTransfer.serialize(saved), saved);
        for (const [i, batch] of saved.batches.entries()) {
            source[i].stateData.fill(0);
            assert.equal(new Uint32Array(saved.buffer, batch.stateOffset, 512)[511], i + 1);
        }
    });

    it('recycles GE worker register pages after the last transfer releases them', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        draw.reuseContextPages();
        const capture = (firstWord: number) => Array.from({length: 6}, (_, i) => {
            state.data[0] = firstWord + i;
            state.data[511] = firstWord + i + 1000;
            return draw.createBatch(state, PrimitiveType.Triangles);
        });
        const submit = (batches: ReturnType<typeof capture>) =>
            OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, batches, 'ge-worker');
        const original = capture(10);
        const first = submit(original), retained = submit(original);
        draw.reset();
        const second = submit(capture(20));
        OptimizedDrawBufferTransfer.release(first);
        draw.reset();
        const third = capture(30);
        assert.ok(third[0].stateData.buffer !== original[0].stateData.buffer);
        assert.ok(third[4].stateData.buffer !== original[4].stateData.buffer);
        assert.equal(retained.batches[0].localState![0], 10);
        assert.equal(retained.batches[4].localState![511], 1014);
        const saved = OptimizedDrawBufferTransfer.serialize(retained);

        draw.reset();
        OptimizedDrawBufferTransfer.release(retained);
        const recycled = capture(40);
        assert.ok(recycled[0].stateData.buffer === original[0].stateData.buffer);
        assert.ok(recycled[4].stateData.buffer === original[4].stateData.buffer);
        assert.equal(second.batches[4].localState![511], 1024);
        assert.equal(new Uint32Array(saved.buffer, saved.batches[0].stateOffset, 512)[0], 10);
        assert.equal(new Uint32Array(saved.buffer, saved.batches[4].stateOffset, 512)[511], 1014);
        OptimizedDrawBufferTransfer.release(second);
    });

    it('reuses GE worker geometry after replay releases it and keeps exported bytes independent', () => {
        const draw = new OptimizedDrawBuffer(), state = new GpuState();
        const submit = (value: number) => {
            draw.addVertices(Uint8Array.of(value, value + 1, value + 2), 3, 3);
            draw.indices[0] = 2;
            const batch = draw.createBatch(state, PrimitiveType.Triangles);
            batch.textureData = Uint8Array.of(value + 3);
            return OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [batch], 'ge-worker');
        };
        const first = submit(11);
        assert.equal(first.buffer.byteLength, 16);
        const firstGeometry = OptimizedDrawBufferTransfer.geometry(first)!;
        const originalStorage = firstGeometry.vertices.buffer;
        assert.equal(originalStorage, draw.getData().buffer);
        draw.reset();
        const second = submit(21);
        const secondGeometry = OptimizedDrawBufferTransfer.geometry(second)!;
        assert.ok(secondGeometry.vertices.buffer !== originalStorage);
        assert.equal(firstGeometry.vertices.subarray(0, 3).join(), '11,12,13');

        const saved = OptimizedDrawBufferTransfer.serialize(first);
        OptimizedDrawBufferTransfer.release(first);
        draw.reset();
        const third = submit(31);
        assert.equal(OptimizedDrawBufferTransfer.geometry(third)!.vertices.buffer, originalStorage);
        assert.equal(secondGeometry.vertices.subarray(0, 3).join(), '21,22,23');
        assert.equal(new Uint8Array(saved.buffer, saved.data.data, 3).join(), '11,12,13');
        assert.equal(new Uint32Array(saved.buffer, saved.data.indices, saved.data.indicesCount).join(), '2,1,2');
        assert.equal(new Uint8Array(saved.buffer)[saved.batches[0].textureLow], 14);
        assert.equal(OptimizedDrawBufferTransfer.serialize(saved), saved);
        OptimizedDrawBufferTransfer.release(second);
        OptimizedDrawBufferTransfer.release(third);
    });

    it('keeps restored context slices intact when a stalled draw resumes', () => {
        const state = new GpuState();
        const create = () => {
            const draw = new OptimizedDrawBuffer();
            const root = {draw, batches: [] as ReturnType<typeof draw.createBatch>[]};
            return {root, bindings: new StateBindings(root, {})};
        };
        const original = create(), restored = create();
        for (const word of [71, 72]) {
            state.data[0] = word;
            original.root.batches.push(original.root.draw.createBatch(state, PrimitiveType.Triangles));
        }
        const bytes = encodeState(original.root, original.bindings, 'contexts', 0, false);
        decodeState(bytes, restored.bindings, 'contexts').restore();
        const {draw, batches} = restored.root;
        state.data[0] = 73;
        batches.push(draw.createBatch(state, PrimitiveType.Triangles));
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, batches);
        const words = new Uint32Array(transfer.buffer);
        assert.equal(transfer.batches.map(batch => words[batch.stateOffset / 4]).join(), '71,72,73');
    });

    it('packs connected triangle lists without changing winding or provoking vertices', () => {
        const list = Uint32Array.of(0,1,2, 2,1,3, 2,3,4, 6,7,8, 8,7,9, 8,9,10, 10,9,11,
            10,11,12, 12,11,13, 14,14,15, 16,17,18, 18,17,19, 18,19,20, 20,19,21);
        const scratch = new Uint32Array(list.length);
        const packed = packTriangleList(list, scratch, 22)!;
        assert.ok(packed.length <= list.length * 3 / 4);
        assert.equal(packed.buffer, scratch.buffer);
        assert.equal(primitiveIndices(PrimitiveType.TriangleStrip, packed, false).join(),
            [...list.slice(0, 27), ...list.slice(30)].join());
        assert.equal(primitiveIndices(PrimitiveType.TriangleStrip, packed, true).join(),
            primitiveIndices(PrimitiveType.Triangles, list, true).join());
        assert.equal(packTriangleList(list, scratch, 21), undefined);
        assert.equal(packTriangleList(list, scratch.subarray(0, 18), 22), undefined);
        assert.equal(packTriangleList(list.subarray(1), scratch, 22), undefined);
        assert.equal(packTriangleList(Uint32Array.from({length: 60}, (_, i) => i), new Uint32Array(60), 60), undefined);
    });

    it('grows the GE vertex buffer for a full through-mode sprite batch', () => {
        const memory = new TestMemory(0x200000), list = 0x10000, source = 0x20000;
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const op = GpuOpCodes, command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const vertexType = NumericEnum.Float | (NumericEnum.Float << 7) | (1 << 23);
        const count = 54_000, components = 5;
        const vertices = new Float32Array(count * components);
        vertices.set([0, 0, 10, 20, 0, 3, 3, 30, 40, 0]);
        vertices.set([1, 2, 20, 30, 3, 8, 9, 70, 80, 4], vertices.length - 2 * components);
        memory.writeUint8Array(source, new Uint8Array(vertices.buffer));
        const commands = Uint32Array.of(command(op.VERTEXTYPE, vertexType), command(op.VADDR, source),
            command(op.PRIM, (PrimitiveType.Sprites << 16) | count), command(op.FINISH), command(op.END));
        memory.writeUint8Array(list, new Uint8Array(commands.buffer));

        let draws = 0;
        gpu.onDrawBatches.add((buffer, batches) => {
            draws += batches.length;
            const data = buffer.getData();
            const expanded = new Float32Array(data.buffer, data.byteOffset, data.byteLength / Float32Array.BYTES_PER_ELEMENT);
            assert.equal(expanded.length, vertices.length * 2);
            assert.equal(expanded.subarray(0, 2 * components).join(), '0,0,10,20,0,3,3,30,40,0');
            assert.equal(expanded.subarray(-4 * components).join(), '1,2,20,30,3,8,9,70,80,4,8,2,70,30,3,1,9,20,80,4');
            assert.equal(buffer.getIndices().subarray(-6).join(), '107999,107996,107998,107999,107998,107997');
            gpu.sync();
        });
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            assert.equal(draws, 1);
        } finally { gpu.unregister(); }
    });

    it('expands vertices from an unaligned sprite source view without reading adjacent bytes', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float | (NumericEnum.Float << 7) | (1 << 23);
        const vertex = new VertexInfo().setState(state);
        const expander = SpriteExpander.forVertexInfo(vertex);
        const endpoints = new Uint8Array(Float32Array.of(1, 2, 20, 30, 3, 8, 9, 70, 80, 4).buffer);
        const backing = new Uint8Array(endpoints.length + 7);
        backing.fill(0x5a);
        backing.set(endpoints, 2);
        const output = new Uint8Array(vertex.size * 4);
        expander(backing.subarray(2, 2 + endpoints.length), output, 1);
        assert.equal(new Float32Array(output.buffer).join(), '1,2,20,30,3,8,9,70,80,4,8,2,70,30,3,1,9,20,80,4');

        const truncated = backing.subarray(2, 2 + endpoints.length - 1);
        const padded = new Uint8Array(endpoints.length);
        padded.set(truncated);
        const expected = new Uint8Array(output.length);
        expander(padded, expected, 1);
        expander(truncated, output, 1);
        assert.equal(output.join(), expected.join());

        backing.fill(0x5a);
        backing.set(endpoints.subarray(0, truncated.length));
        expander(backing.subarray(0, truncated.length), output, 1);
        assert.equal(output.join(), expected.join());
    });

    it('zeros a truncated vertex range when reusing the draw buffer', () => {
        const draw = new OptimizedDrawBuffer();
        draw.addVerticesData(new Uint8Array(12).fill(0x5a), 12);
        draw.reset();
        draw.addVerticesData(Uint8Array.of(1, 2, 3, 4, 5), 8);
        draw.addVerticesData(Uint8Array.of(6, 7, 8, 9, 10), 4);
        assert.equal(draw.getData().join(), '1,2,3,4,5,0,0,0,6,7,8,9');
    });

    it('restarts UV strips on even triangles and stops at state, texture or palette changes', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        const image = new Uint8Array(64), palette = new Uint8Array(32);
        const strip = (count: number) => {
            const data = new Uint8Array(count * 20);
            draw.addVertices(data, count, data.length);
            const batch = draw.createBatch(state, PrimitiveType.TriangleStrip);
            batch.textureData = image;
            batch.clutData = palette;
            return batch;
        };
        const a = strip(19), b = strip(20), c = strip(21);
        const join = (local = false) => {
            const {buffer, batches, data} = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [a,b,c], local);
            return joinUvStrips(buffer, new Uint32Array(buffer, data.indices, data.indicesCount), batches, 0, 20);
        };
        const result = join()!;
        assert.equal(result.skipped, 2);
        assert.equal(join(true)?.skipped, 2);
        const second = (1 << 24) + b.dataLow, third = (2 << 24) + c.dataLow;
        assert.equal(result.joined.slice(18, 24).join(), [360,360,second,second,second,second + 20].join());
        assert.equal(result.joined.slice(41, 46).join(), [second + 380,second + 380,third,third,third + 20].join());
        c.textureData = image.slice();
        assert.equal(join()?.skipped, 1);
        b.clutData = palette.slice();
        assert.equal(join(), undefined);
        b.clutData = palette;
        for (const op of [GpuOpCodes.SCISSOR2, GpuOpCodes.CULLFACEENABLE, GpuOpCodes.MAT_WORLD, GpuOpCodes.ZTST]) {
            b.stateData[op] ^= 1;
            assert.equal(join(), undefined);
            assert.equal(join(true), undefined);
            b.stateData[op] ^= 1;
        }
        b.mipmapData = [image];
        assert.equal(join(), undefined);
    });

    it('groups independent screen tiles in target order without changing the last draw or debugger order', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        const tile = (address: number) => {
            state.data[GpuOpCodes.FRAMEBUFPTR] = address;
            state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
            const batch = draw.createBatch(state, PrimitiveType.TriangleStrip);
            batch.textureData = image;
            batch.screenTile = true;
            return batch;
        };
        const image = new Uint8Array(64);
        const pitch = 512 * 2, next = 272 * pitch;
        const a = tile(0), b = tile(next), c = tile(0), d = tile(next);
        const order = (local = false) => {
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [a,b,c,d], local);
            const grouped = groupScreenTiles(transfer, new GpuState());
            const original = transfer.batches;
            return grouped.map(item => original.indexOf(item)).join();
        };
        assert.equal(order(), '0,2,1,3');
        assert.equal(order(true), '0,2,1,3');
        const trailing = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [a,b,c,d,tile(0)]);
        assert.equal(groupScreenTiles(trailing, new GpuState()).map(batch => trailing.batches.indexOf(batch)).join(), '0,2,1,3,4');
        c.stateData[GpuOpCodes.ZTESTENABLE] = 1;
        assert.equal(order(), '0,1,2,3');
        c.stateData[GpuOpCodes.ZTESTENABLE] = 0;
        b.stateData[GpuOpCodes.FRAMEBUFPTR] = next - pitch;
        assert.equal(order(), '0,1,2,3');
        b.stateData[GpuOpCodes.FRAMEBUFPTR] = next;
        d.stateData[GpuOpCodes.FRAMEBUFPTR] = 0;
        assert.equal(order(), '0,1,2,3');
        d.stateData[GpuOpCodes.FRAMEBUFPTR] = next;
        c.textureData = image.slice();
        assert.equal(order(), '0,1,2,3');
        c.textureData = image;
        const resident = {retain() {}, release() {}, read: () => image.slice()};
        draw.setRenderer({captureTexture: () => resident});
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 8;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        const residentTile = tile(next);
        residentTile.textureData = null;
        const mixed = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [a,residentTile,c,d], true);
        assert.equal(groupScreenTiles(mixed, new GpuState()).map(batch => mixed.batches.indexOf(batch)).join(), '0,2,1,3');
        mixed.batches.forEach(releaseResidentTexture);
        releaseResidentTexture(residentTile);
        c.screenTile = false;
        assert.equal(order(), '0,1,2,3');
    });

    it('shares framebuffer feedback only across non-overlapping projected strip cells', () => {
        const state = new GpuState();
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,1, 0,0,0,0]);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const positions = new Float32Array([
            -1,1,1, 0,1,1, -1,0,1, 0,0,1, -1,-1,1, 0,-1,1,
            0,1,1, 1,1,1, 0,-1,1, 1,-1,1,
        ]);
        const strip = new Uint32Array([0,1,2,3,4,5, 5,6, 6,7,8,9]);
        const check = () => isDisjointScreenGrid(state, format, new Uint8Array(positions.buffer), strip);
        assert.ok(check());
        strip[6] = 4;
        assert.ok(!check()); // An actual triangle between columns.
        strip[6] = 5;
        positions[18] = positions[24] = -0.5;
        assert.ok(!check()); // Second column overlaps the first.
        positions[18] = positions[24] = 0;
        positions[13] = positions[16] = 0.5;
        assert.ok(!check()); // A strip folds back over a previous row.
        positions[13] = positions[16] = -1;
        positions[8] = 0.5;
        assert.ok(!check());
        positions[8] = 1;
        assert.ok(check());
        state.projectionMatrix[3] = 1;
        assert.ok(!check());
    });

    it('shares feedback across alternating orthographic rows only when the strip cannot fold over', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const matrix = Float32Array.of(-0.2,0,0,0, 0,0.25,0,0, 0,0,-0.002,0, 0,0,-0.96,1);
        const points = Float32Array.of(
            -5,4,-5, -5,0,-5, 0,4,-5, 0,0,-5, 5,4,-5, 5,0,-5,
            5,0,-5,
            5,0,-5, 5,-4,-5, 0,0,-5, 0,-4,-5, -5,0,-5, -5,-4,-5,
        );
        const strip = Uint32Array.from({length: 13}, (_, i) => i);
        const check = () => isDisjointScreenGrid(state, format, new Uint8Array(points.buffer), strip, matrix);
        assert.ok(check());
        for (const [index, value] of [[6 * 3, 4], [8 * 3 + 1, 1], [10 * 3 + 2, -4], [12 * 3, 2]]) {
            const old = points[index];
            points[index] = value;
            assert.ok(!check());
            points[index] = old;
        }
        points[11 * 3] = points[12 * 3] = 2; // The row turns back onto its first cell.
        assert.ok(!check());
        points[11 * 3] = points[12 * 3] = -5;
        for (const i of [1, 3, 4, 7]) {
            matrix[i] = 0.1;
            assert.ok(!check());
            matrix[i] = 0;
        }
        strip[12] = 13;
        assert.ok(!check());
    });

    it('groups only independent in-place CLUT32 channel draws on a sprite row', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const run = (sprites: number[][], scale = 4) => {
            const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastTextureScale: scale, captureTexture: () => undefined});
            const data = gpu.state.data;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
            data[GpuOpCodes.VERTEXTYPE] = 0x800102;
            data[GpuOpCodes.SCISSOR2] = 479 | (271 << 10);
            data[GpuOpCodes.PMSKA] = 255;
            data[GpuOpCodes.TFUNC] = 0x103;
            let pc = 0x10000, vertex = 0x11000;
            const emit = (op: GpuOpCodes, value = 0) => { memory.sw(pc, op << 24 | value); pc += 4; };
            const submissions: number[] = [];
            gpu.onDrawBatches.add((_, batches) => { submissions.push(batches.length); gpu.sync(); });
            for (const [x, shift, u = x, filter = 0, write = shift] of sprites) {
                const points = Uint16Array.of(u,64,x,64,0, u+32,128,x+32,128,0);
                memory.writeUint8Array(vertex, new Uint8Array(points.buffer));
                emit(GpuOpCodes.VADDR, vertex);
                emit(GpuOpCodes.TFLT, filter);
                emit(GpuOpCodes.CMODE, 0xff03 | shift << 2);
                emit(GpuOpCodes.PMSKC, 0xffffff ^ (255 << write));
                emit(GpuOpCodes.PRIM, PrimitiveType.Sprites << 16 | 2);
                vertex += points.byteLength;
            }
            emit(GpuOpCodes.FINISH);
            emit(GpuOpCodes.END);
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            gpu.unregister();
            return submissions.join();
        };
        assert.equal(run([[0,0],[0,8],[0,16],[32,0],[32,8]]), '5');
        assert.equal(run([[0,0],[0,8],[0,0]]), '2,1');
        assert.equal(run([[0,0],[16,0]]), '1,1');
        assert.equal(run([[0,0],[32,0,0]]), '1,1');
        assert.equal(run([[0,0],[32,0,32,1]]), '1,1');
        assert.equal(run([[0,0,0,0,8],[0,8]]), '1,1');
        assert.equal(run([[0,0],[0,8]], 0), '1,1');
    });

    it('keeps bounded reduction writes separate from a distant wrapped texture row', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const run = (x: number) => {
            const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
            const op = GpuOpCodes, data = gpu.state.data;
            data[op.FRAMEBUFPTR] = 408 * 2048;
            data[op.FRAMEBUFWIDTH] = 256;
            data[op.PSM] = PixelFormat.RGBA_8888;
            data[op.TEXTUREMAPENABLE] = 1;
            data[op.TEXBUFWIDTH0] = 0x040000 | 512;
            data[op.TSIZE0] = 0x0909;
            data[op.TPSM] = PixelFormat.RGBA_8888;
            data[op.TFLT] = 0x101;
            data[op.VERTEXTYPE] = 0x800102;
            data[op.SCISSOR2] = 479 | (271 << 10);
            const vertices = Uint16Array.of(0,204,x,102,0, 32,272,x+16,136,0, 0,0,0,0,0, 32,68,16,34,0);
            memory.writeUint8Array(0x11000, new Uint8Array(vertices.buffer));
            const draw = op.PRIM << 24 | PrimitiveType.Sprites << 16 | 2;
            memory.writeUint8Array(0x10000, new Uint8Array(Uint32Array.of(
                op.VADDR << 24 | 0x11000, draw, draw, op.FINISH << 24, op.END << 24).buffer));
            const submissions: number[] = [];
            gpu.onDrawBatches.add((_, batches) => { submissions.push(batches.length); gpu.sync(); });
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            gpu.unregister();
            return submissions.join();
        };
        assert.equal(run(64), '2');
        assert.equal(run(248), '1,1');
    });

    it('keeps clamped and repeating RGB565 blur sprites in one batch transfer until a filter can reach an adjacent target', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const run = (lastV: number, scale = 4, wrapV = 1, targetRow = 136) => {
            const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            const rows: (number | undefined)[] = [];
            gpu.drawBuffer.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows.push(end); return undefined; }});
            const op = GpuOpCodes, data = gpu.state.data;
            data[op.FRAMEBUFPTR] = targetRow * 256 * 2;
            data[op.FRAMEBUFWIDTH] = 256;
            data[op.PSM] = PixelFormat.RGBA_5650;
            data[op.TEXTUREMAPENABLE] = 1;
            data[op.TEXBUFWIDTH0] = 0x040000 | 256;
            data[op.TSIZE0] = 0x0808;
            data[op.TPSM] = PixelFormat.RGBA_5650;
            data[op.TWRAP] = 1 | (wrapV << 8);
            data[op.TFLT] = 0x101;
            data[op.VERTEXTYPE] = 0x800102;
            data[op.SCISSOR2] = 255 | (271 << 10);
            const vertices = Uint16Array.of(0,lastV-27,-1,106,0, 120,lastV,119,133,0,
                120,lastV-27,119,109,0, 240,lastV,239,136,0);
            memory.writeUint8Array(0x11000, new Uint8Array(vertices.buffer));
            const draw = op.PRIM << 24 | PrimitiveType.Sprites << 16 | 2;
            memory.writeUint8Array(0x10000, new Uint8Array(Uint32Array.of(
                op.VADDR << 24 | 0x11000, draw, op.TFLUSH << 24, draw, op.FINISH << 24, op.END << 24).buffer));
            const pitch = 256 * 2, next = base + 256 * pitch;
            const sample = 0x44332211;
            let nextReads = 0;
            const nextWrite = targetRow === 256 ? memory.deferVramWrite(next, pitch, pitch, () => { nextReads++; }) : undefined;
            if (nextWrite) memory.sw(next - pitch, sample);
            const submissions: number[] = [];
            gpu.onDrawBatches.add((_, batches) => {
                submissions.push(batches.length);
                if (nextWrite) for (const batch of batches) {
                    const texture = batch.textureData!;
                    assert.equal(texture.length, 256 * pitch);
                    assert.equal(new DataView(texture.buffer, texture.byteOffset).getUint32(255 * pitch, true), sample);
                }
                gpu.sync();
            });
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            if (nextWrite) {
                assert.equal(nextReads, 0);
                assert.ok(memory.hasPendingVramWrite(next, nextWrite));
                memory.readVramRange(next, pitch);
            }
            gpu.unregister();
            return [submissions.join(), rows.map(row => row ?? '-').join()].join('/');
        };
        for (const scale of [1, 2, 3, 4]) {
            assert.equal(run(135, scale), '2/136,136', `clamp at ${scale}×`);
            assert.equal(run(136, scale), '1,1/137,137', `clamp reaches the adjacent target at ${scale}×`);
            assert.equal(run(135, scale, 0), '2/136,136', `repeat at ${scale}×`);
            assert.equal(run(136, scale, 0), '1,1/137,137', `repeat reaches the adjacent target at ${scale}×`);
            assert.equal(run(27, scale, 0), '1,1/28,28', `wrapped row overlaps the adjacent target at ${scale}×`);
            assert.equal(run(27, scale, 0, 256), '2/28,28', `wrapped row fits before the adjacent target at ${scale}×`);
        }
        assert.equal(run(135, 0), '1,1/-,-');
    });

    it('does not resolve a neighbouring buffer for screen tiles unless a filter or transform can reach it', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = 512 * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const run = (scale: number, sprite: boolean, bottom = 272, linear = sprite, shift = 0, targetRow = 272, top = 102) => {
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastTextureScale: scale, captureTexture: () => undefined});
            const target = new GpuState();
            target.data[GpuOpCodes.FRAMEBUFPTR] = targetRow * pitch;
            target.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            target.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            gpu.queueBatch(gpu.drawBuffer.createBatch(target, PrimitiveType.Triangles));
            let barriers = 0;
            gpu.onDrawBatches.add(() => { barriers++; gpu.sync(); });
            const state = gpu.state, data = state.data;
            const float = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
            state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
            state.viewMatrix.set(state.worldMatrix);
            state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,1, 0,0,0,0]);
            data[GpuOpCodes.VIEWPORTY1] = float(-136);
            data[GpuOpCodes.VIEWPORTY2] = float(136);
            data[GpuOpCodes.TEXSCALEV] = float(1);
            data[GpuOpCodes.TEXOFFSETV] = float(shift);
            data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = sprite ? PixelFormat.RGBA_8888 : PixelFormat.PALETTE_T32;
            data[GpuOpCodes.TFLT] = linear ? 0x101 : 0;
            data[GpuOpCodes.VERTEXTYPE] = sprite ? 0x800102 : 0x183;
            const input = sprite ? new Uint16Array([0,top*2,0,top,0, 32,bottom,16,136,0]) :
                new Float32Array([0,204/512,-1,-0.5,1, 1/16,204/512,-0.875,-0.5,1,
                    0,bottom/512,-1,-1,1, 1/16,bottom/512,-0.875,-1,1]);
            memory.writeUint8Array(0x10100, new Uint8Array(input.buffer));
            const prim = sprite ? PrimitiveType.Sprites : PrimitiveType.TriangleStrip;
            const count = sprite ? 2 : 4;
            memory.sw(0x10000, (GpuOpCodes.VADDR << 24) | 0x10100);
            memory.sw(0x10004, (GpuOpCodes.PRIM << 24) | (prim << 16) | count);
            memory.sw(0x10008, GpuOpCodes.END << 24);
            let reads = 0;
            const neighbour = address + targetRow * pitch;
            const pending = memory.deferVramWrite(neighbour, pitch, pitch, () => { reads++; });
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            assert.equal(state.vertexAddress, 0x10100 + input.byteLength);
            assert.equal(barriers, reads);
            const result = reads;
            if (memory.hasPendingVramWrite(neighbour, pending)) memory.readBytes(neighbour, 1);
            gpu.unregister();
            return result;
        };
        assert.equal(run(2, false), 0);
        assert.equal(run(4, false), 0);
        assert.equal(run(4, false, 273), 1);
        assert.equal(run(4, false, 272, true), 1);
        assert.equal(run(4, false, 272, false, 1/512), 1);
        assert.equal(run(4, true), 1);
        assert.equal(run(4, true, 272, true, 0, 274, 102), 0);
        assert.equal(run(4, true, 272, true, 0, 273, 102), 1);
        assert.equal(run(4, true, 272, true, 0, 511, 102), 0);
        assert.equal(run(4, true, 272, true, 0, 511, 0), 1);
        assert.equal(run(2, true), 0);
        assert.equal(run(2, false, 273), 1);
        assert.equal(run(2, false, 272, true), 1);
        assert.equal(run(2, false, 272, false, 1/512), 1);
        assert.equal(run(2, false, 272, false, 0, 271), 1);
        assert.equal(run(2, true, 273), 1);
        assert.equal(run(3, true), 1);
        assert.equal(run(0, false), 1);
    });

    it('keeps unsampled atlas padding from reading through the VRAM mirror and rechecks every sprite', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x1eb000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 384;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T4;
        data[GpuOpCodes.TMODE] = 1;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        const glyphs = (v: number, scale = 2) => {
            draw.setRenderer({fastTextureScale: scale, captureTexture: () => undefined});
            draw.reset();
            const vertices = new Uint16Array([204,40,226,227,0, 216,52,238,239,0, 120,v,165,227,0, 132,v+12,177,239,0]);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
            return draw.createBatch(state, PrimitiveType.Sprites).textureData!;
        };
        let downloads = 0;
        memory.deferVramWrite(Memory.DEFAULT_FRAME_ADDRESS, 0x4000, 1024, target => {
            if (target) { downloads++; target.fill(0x75); }
        });
        assert.equal(glyphs(256).length, 448 * 192);
        assert.equal(downloads, 0);
        const high = glyphs(450);
        assert.equal(high.length, 512 * 192);
        assert.equal(high[448 * 192], 0x75);
        assert.equal(downloads, 1);
        assert.equal(glyphs(256, 0).length, 512 * 192);
        assert.equal(glyphs(436).length, 512 * 192);
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(glyphs(256).length, 512 * 192);
    });

    it('keeps offset CLUT16 sprite copies on the GPU without reading adjacent depth rows', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const state = new GpuState(), data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x44000, pitch = 512 * 2;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [null, null, {}], capacity: 272,
        });
        let reads = 0;
        const snapshot = new FramebufferSnapshot(() => { reads++; return new Uint32Array(drawWidth * 272); },
            undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: drawWidth, width: drawWidth, rows: 272, format: PixelFormat.RGBA_5551, bytes: 2},
            snapshot, 0, 272);
        snapshot.release();
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x44000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        const copy = (bottom = 272, scale = 4) => {
            draw.setRenderer({fastTextureScale: scale, captureTexture: frame.captureTexture.bind(frame)});
            draw.reset();
            const vertices = Uint16Array.of(0,0,1,-1,0, 32,68,33,67,0, 0,204,-1,205,0, 32,bottom,31,bottom+1,0);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
            return draw.createBatch(state, PrimitiveType.Sprites);
        };
        memory.deferVramWrite(address + 272 * pitch, pitch, pitch, target => { if (target) { reads++; target.fill(0x67); } });
        for (const scale of [1, 2, 4]) {
            const batch = copy(272, scale);
            const source = getResidentTexture(batch) as ResidentFramebufferTexture;
            assert.ok(source);
            assert.equal(source['capturedRows'], 272);
            releaseResidentTexture(batch);
        }
        assert.equal(reads, 0);
        const extra = copy(273);
        assert.equal(reads, 1);
        assert.equal(getResidentTexture(extra)!.read()[272 * pitch], 0x67);
        releaseResidentTexture(extra);
        assert.equal(copy(272, 0).textureData!.length, 512 * pitch);
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(copy().textureData!.length, 512 * pitch);
        data[GpuOpCodes.TFLT] = 0;
        data[GpuOpCodes.TMODE] = 1;
        assert.equal(copy().textureData!.length, 512 * pitch);
    });

    it('bounds a single orthographic glow pass after GE sprite alignment in Fast mode', () => {
        const state = new GpuState(), data = state.data;
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        state.projectionMatrix.set([1/240,0,0,0, 0,-1/136,0,0, 0,0,-2,0, -1,1,-1,1]);
        data[GpuOpCodes.VIEWPORTX1] = data[GpuOpCodes.VIEWPORTX2] = float24(240);
        data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        data[GpuOpCodes.VIEWPORTY2] = float24(136);
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x1c1700;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 256;
        data[GpuOpCodes.TEXSCALEV] = float24(1);
        data[GpuOpCodes.TSIZE0] = 0x0908;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x183;
        const draw = new OptimizedDrawBuffer(new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE));
        const copy = (bottom: number, v: number, scale = 2, right = 480) => {
            let rows: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows = end; return undefined; }});
            draw.reset();
            const vertices = new Float32Array([0,0,0,0,0, 15/256,v/512,right,bottom,0]);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            draw.createBatch(state, PrimitiveType.Sprites);
            return rows;
        };
        assert.equal(copy(272, 4.25), 7);
        // The last 2x sample is a full texel inside the 272-row source.
        // At higher scales the last center approaches the filter boundary.
        assert.equal(copy(68, 272, 2, 120), 272);
        assert.equal(copy(68, 272, 3, 120), 272);
        assert.ok(copy(68, 272, 8, 120)! > 272);
        // The aligned end moves out to five pixels, so a fourfold reduction
        // needs additional source rows beyond the original V endpoint.
        const rows = copy(4.75, 19);
        assert.ok(rows !== undefined && rows >= 21 && rows <= 24);
        assert.equal(copy(272, 4.25, 0), undefined);
        assert.equal(copy(272, 4.25, 2, -480), undefined);
        assert.equal(copy(272, NaN), undefined);
        state.projectionMatrix[11] = 1;
        assert.equal(copy(272, 4.25), undefined);
        state.projectionMatrix[11] = 0;
        data[GpuOpCodes.TEXOFFSETV] = float24(0.5);
        assert.equal(copy(272, 4.25), undefined);
    });

    it('bounds normalized orthographic strip copies before they reach the eDRAM mirror', () => {
        const state = new GpuState(), data = state.data;
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.worldMatrix.set([4,0,0, 0,-4,0, 0,0,0, -1,1,1]);
        state.viewMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.projectionMatrix.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        data[GpuOpCodes.VIEWPORTX1] = float24(128);
        data[GpuOpCodes.VIEWPORTY1] = float24(-64);
        data[GpuOpCodes.VIEWPORTX2] = data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        data[GpuOpCodes.OFFSETX] = 1920 * 16;
        data[GpuOpCodes.OFFSETY] = 1984 * 16;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x154000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.TEXSCALEU] = float24(1.875);
        data[GpuOpCodes.TEXSCALEV] = float24(2);
        data[GpuOpCodes.VERTEXTYPE] = 0x102;
        const draw = new OptimizedDrawBuffer(new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE));
        const vertices = new Uint16Array(50);
        for (let i = 0; i < 5; i++) {
            const x = i * 4096;
            vertices.set([x,0,x,0,32767, x,8704,x,16384,32767], i * 10);
        }
        const rows = (scale = 4) => {
            let result: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { result = end; return undefined; }});
            draw.reset();
            draw.addVertices(new Uint8Array(vertices.buffer), 10, vertices.byteLength);
            draw.createBatch(state, PrimitiveType.TriangleStrip);
            return result;
        };
        assert.equal(rows(), 274);
        assert.equal(rows(0), undefined);
        data[GpuOpCodes.TEXSCALEV] = float24(1);
        assert.equal(rows(), 138);
        data[GpuOpCodes.TEXSCALEV] = float24(2);
        vertices[26] = 12000;
        assert.equal(rows(), undefined);
        vertices[26] = 8704;
        vertices[48] = 14000;
        assert.equal(rows(), undefined);
        vertices[48] = 16384;
        state.projectionMatrix[11] = 1;
        assert.equal(rows(), undefined);
        state.projectionMatrix[11] = 0;
        state.worldMatrix[1] = 0.125;
        assert.equal(rows(), undefined);
        state.worldMatrix[1] = 0;
        data[GpuOpCodes.TEXOFFSETV] = float24(0.5);
        assert.equal(rows(), undefined);
        data[GpuOpCodes.TEXOFFSETV] = 0;
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(rows(), undefined);
    });

    it('bounds every sprite in a reduced framebuffer copy before capturing neighbouring VRAM', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x107;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const draw = new OptimizedDrawBuffer(memory);
        const copy = (scale: number, x = 64, bottom = 64, v = 272) => {
            let rows: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows = end; return undefined; }});
            draw.reset();
            const vertices = new Uint16Array([0,0,0,0,0, 120,272,32,64,0, 120,0,32,0,0, 240,v,x,bottom,0]);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
            draw.createBatch(state, PrimitiveType.Sprites);
            return rows;
        };
        assert.equal(copy(2), 272);
        assert.equal(copy(4), 272);
        assert.equal(copy(0), undefined);
        assert.equal(copy(8), undefined); // A bilinear tap can touch row 272.
        assert.equal(copy(2, 16), undefined); // Reversed X rotates the second sprite.
        assert.equal(copy(2, 63), undefined);
        assert.equal(copy(2, 64, 63), undefined);
        assert.equal(copy(2, 64, 256), undefined);
        assert.equal(copy(2, 64, 64, 280), 280);
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(copy(2), undefined);
    });

    it('includes the bilinear filter margin for full-height one-to-one sprite copies', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x14c000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const draw = new OptimizedDrawBuffer(memory);
        const copy = (scale: number, x = 480, v = 272, start = 0) => {
            let rows: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows = end; return undefined; }});
            draw.reset();
            const vertices = new Uint16Array([0,start,0,0,0, 480,v,x,272,0]);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            draw.createBatch(state, PrimitiveType.Sprites);
            return rows;
        };
        assert.equal(copy(2), 274);
        assert.equal(copy(4), 274);
        assert.equal(copy(0), undefined);
        assert.equal(copy(2, 0), undefined);
        assert.equal(copy(2, 480, 273), undefined);
        assert.equal(copy(2, 480, 272, 1), undefined);
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(copy(2), undefined);
        data[GpuOpCodes.TEXADDR0] = 0x4c000;
        assert.equal(copy(2), 274);
        data[GpuOpCodes.TFLT] = 0;
        assert.equal(copy(2), 272);
        assert.equal(copy(4), 272);
        assert.equal(copy(2, 480, 272, 1), undefined);
        assert.equal(copy(2, 480, 271), undefined);
        assert.equal(copy(0), undefined);
    });

    it('keeps inset clamped quads within the resident framebuffer rows', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const state = new GpuState(), data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x14c000;
        const width = 512, height = 257;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = address & 0x00ffffff;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x107;
        data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Short | (NumericEnum.Float << 7) | (1 << 23);
        const format = new VertexInfo().setState(state), draw = new OptimizedDrawBuffer(memory);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(),
        }) as Framebuffer;
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return new Uint32Array(width * height); },
            undefined, {} as GPUBuffer);
        frame['storeColor']({
            address, stride: width, width, rows: height, format: PixelFormat.RGBA_8888,
            bytes: 4, size: width * height * 4, truncated: false,
        }, snapshot, 0, height);
        snapshot.release();
        let rows: number | undefined;
        draw.setRenderer({fastTextureScale: 4, captureTexture: (texture, end) => {
            rows = end;
            return frame.captureTexture(texture, end);
        }});
        const quad = (rightV: number) => {
            draw.reset();
            const points = [
                [8, 16, 11.5, 0], [312, rightV, 401.25, 0], [312, 240, 401.25, 272],
                [8, 16, 11.5, 0], [312, 240, 401.25, 272], [8, 240, 11.5, 272],
            ];
            const vertices = new DataView(new ArrayBuffer(points.length * format.size));
            points.forEach(([u, v, x, y], i) => {
                const offset = i * format.size;
                vertices.setUint16(offset + format.textureOffset, u, true);
                vertices.setUint16(offset + format.textureOffset + 2, v, true);
                vertices.setFloat32(offset + format.positionOffset, x, true);
                vertices.setFloat32(offset + format.positionOffset + 4, y, true);
            });
            draw.addVertices(new Uint8Array(vertices.buffer), points.length, vertices.byteLength);
            return draw.createBatch(state, PrimitiveType.Triangles);
        };
        const batch = quad(16);
        assert.equal(rows, 242);
        assert.ok(getResidentTexture(batch));
        assert.equal(downloads, 0);
        releaseResidentTexture(batch);

        assert.equal(getResidentTexture(quad(17)), undefined);
        assert.equal(rows, undefined);
        data[GpuOpCodes.TWRAP] = 1;
        assert.equal(getResidentTexture(quad(16)), undefined);
        assert.equal(rows, undefined);
    });

    it('bounds clamped sprite tiles and isolated point samples in tall VRAM textures', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x170000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer();
        const rows = (values: number[], point = false, scale = 2) => {
            let end: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, row) => {
                end = row;
                return {retain() {}, release() {}, read: () => new Uint8Array(0)};
            }});
            draw.reset();
            const vertices = new Uint8Array(new Uint16Array(values).buffer);
            if (point) draw.addVertices(vertices, values.length / 5, vertices.length);
            else draw.addSpriteVertices(vertices, values.length / 5, new VertexInfo().setState(state));
            draw.createBatch(state, point ? PrimitiveType.Points : PrimitiveType.Sprites);
            return end;
        };
        const tiles = [0,0,0,0,0, 17,56,32,96,0, 0,113,0,192,0, 17,169,32,288,0];
        assert.equal(rows(tiles), 171);
        const probe = [0,0,480,0,0];
        const reduce = [0,0,256,16,0, 64,136,288,84,0, 256,16,384,16,0, 320,84,416,50,0];
        const expand = [256,16,0,0,0, 264,84,32,272,0];
        assert.equal(rows(probe, true), 2);
        assert.equal(rows(reduce, false, 4), 138);
        assert.equal(rows(expand, false, 4), 86);
        assert.equal(rows([...reduce, 0,16,0,4,0, 64,180,32,20,0]), undefined);
        assert.equal(rows(tiles, false, 0), undefined);
        assert.equal(rows([...tiles, 0,169,32,288,0, 17,113,64,384,0]), undefined);
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(rows(probe, true), undefined);
        assert.equal(rows(reduce), undefined);
        assert.equal(rows(expand), undefined);
        assert.equal(rows(tiles), undefined);
        data[GpuOpCodes.TEXADDR0] = 0x4c000;
        const point = [222,121,480,0,0];
        assert.equal(rows(point, true), 123);
        assert.equal(rows(point, true, 0), undefined);
        assert.equal(rows([222,512,480,0,0], true), undefined);
        assert.equal(rows([...point, ...point], true), undefined);
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0;
        assert.equal(rows([0,0,480,0,0, 32,272,512,272,0, 32,0,512,0,0, 64,272,544,272,0]), 272);
        const reduced = [0,0,0,0,0, 32,272,17,152,0, 32,0,17,0,0, 64,272,34,152,0];
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(rows(reduced, false, 4), 274);
        data[GpuOpCodes.TWRAP] = 0;
        const flipped = [0,272,0,0,0, 32,0,4,64,0, 32,272,4,0,0, 64,0,9,64,0];
        assert.equal(rows(flipped, false, 4), 274);
        assert.equal(rows(flipped, false, 0), undefined);
        assert.equal(rows([...flipped, 64,512,9,0,0, 96,0,13,64,0]), undefined);
    });

    it('bounds clamped blur sprites with fractional XY and short UV without trimming unsupported draws', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x170000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800182;
        const draw = new OptimizedDrawBuffer();
        const rows = (y: number, scale = 4) => {
            let end: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, row) => {
                end = row;
                return {retain() {}, release() {}, read: () => new Uint8Array(0)};
            }});
            draw.reset();
            const vertices = new DataView(new ArrayBuffer(32));
            vertices.setUint16(0, 384, true);
            vertices.setUint16(2, 16, true);
            vertices.setFloat32(4, 254.5, true);
            vertices.setFloat32(8, 14.5, true);
            vertices.setUint16(16, 444, true);
            vertices.setUint16(18, 50, true);
            vertices.setFloat32(20, 381.5, true);
            vertices.setFloat32(24, y, true);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 2, new VertexInfo().setState(state));
            draw.createBatch(state, PrimitiveType.Sprites);
            return end;
        };
        assert.equal(rows(85.5), 52);
        assert.equal(rows(85.5, 0), undefined);
        assert.equal(rows(NaN), undefined);
        assert.equal(rows(14.55), undefined);
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(rows(85.5), undefined);
    });

    it('keeps a through quad of two triangles inside its framebuffer despite a wrapping texture extent', () => {
        const state = new GpuState(), data = state.data;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x14c000;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x80119e;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const draw = new OptimizedDrawBuffer(memory);
        const copy = (scale: number, bottom = 272, lastV = 224) => {
            let rows: number | undefined;
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows = end; return undefined; }});
            draw.reset();
            const vertices = new DataView(new ArrayBuffer(4 * 20));
            const corners = [[55, 0, 0, 0], [425, 0, 304, 0], [425, 272, 304, 224], [55, bottom, 0, lastV]];
            corners.forEach(([x, y, u, v], i) => {
                vertices.setUint16(i * 20, u, true);
                vertices.setUint16(i * 20 + 2, v, true);
                vertices.setFloat32(i * 20 + 8, x, true);
                vertices.setFloat32(i * 20 + 12, y, true);
            });
            draw.addVerticesData(new Uint8Array(vertices.buffer), vertices.byteLength);
            draw.addTriangleFanIndices(4);
            draw.createBatch(state, PrimitiveType.Triangles);
            return rows;
        };
        assert.equal(copy(2), 226); // Includes two rows for interpolation and filtering.
        assert.equal(copy(0), undefined);
        assert.equal(copy(2, 271), undefined);
        assert.equal(copy(2, 272, 240), undefined);
        assert.equal(copy(2, NaN), undefined);
        data[GpuOpCodes.VERTEXTYPE] &= ~(1 << 23);
        assert.equal(copy(2), undefined);
    });

    it('reads texture and mipmap bytes from the GE instance memory', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const gpu = new PspGpu(ge, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        cpu.sw((Memory.MAIN_OFFSET + 0x100) | 0x40000000, 0x77665544);
        cpu.sw((Memory.MAIN_OFFSET + 0x200) | 0x40000000, 0x44335566);
        const state = gpu.state.data;
        state[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state[GpuOpCodes.TEXADDR0] = 0x100;
        state[GpuOpCodes.TEXADDR1] = 0x200;
        state[GpuOpCodes.TEXBUFWIDTH0] = 0x080004;
        state[GpuOpCodes.TEXBUFWIDTH1] = 0x080004;
        state[GpuOpCodes.TSIZE0] = 0x0202;
        state[GpuOpCodes.TSIZE1] = 0x0101;
        state[GpuOpCodes.TMODE] = 1 << 16;
        state[GpuOpCodes.TFLT] = 4;
        state[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const batch = gpu.drawBuffer.createBatch(gpu.state, PrimitiveType.Triangles);
        assert.equal(batch.textureData?.[0], 0x44);
        assert.equal(batch.mipmapData?.[0]?.[0], 0x66);
    });

    it('waits for the matching VRAM transfer before acknowledging a CPU read and resuming a draw', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const worker = new GeListProcessor(memory, new GpuStats(), mailbox, () => {}, async () => {}, () => {});
        const start = Memory.DEFAULT_FRAME_ADDRESS + 0x1000;
        const vram = {translation: memory.vramTranslation, writes: []};
        let release!: () => void;
        const ready = new Promise<void>(resolve => { release = resolve; });
        let mapped = false, consumed = false;
        const pending = memory.deferVramWrite(start, 64, 64, dst => {
            if (dst) { consumed = true; dst.fill(mapped ? 25 : 0); }
        });
        pending.prepareRead = () => ready;
        try {
            worker.gpu.queueBatch(worker.gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles));
            worker.gpu.finishRenderTargetWrites();
            const read = worker.handle({kind: 'command', sequence: 1, vram,
                command: {kind: 'accessVram', start: start + 8, size: 4, writing: false}});
            await Promise.resolve();
            await Promise.resolve();
            assert.ok(!consumed);
            assert.ok(worker.gpu.renderPending);
            mapped = true;
            release();
            await read;
            assert.ok(consumed);
            assert.equal(memory.lbu(start + 8), 25);
            assert.equal(mailbox.wait(1), 0);
            await Promise.resolve();
            assert.ok(!worker.gpu.renderPending);
        } finally {
            release();
            worker.close();
        }
    });

    it('keeps submitted GE instructions when the CPU reuses their RAM, but reads stalled lists live', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const worker = new GeListProcessor(ge, new GpuStats(), mailbox, () => {}, async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: cpu.vramTranslation, writes: []};
        let seq = 0;
        const run = (fastTextureScale: number, stalled: boolean) => {
            worker.gpu.drawBuffer.setRenderer({fastTextureScale, captureTexture: () => undefined});
            cpu.sw(start, GpuOpCodes.TMAP << 24);
            cpu.sw(start + 4, GpuOpCodes.FINISH << 24);
            cpu.sw(start + 8, GpuOpCodes.END << 24);
            cpu.maintainDataCacheLine(DataCacheOperation.Writeback, start);
            worker.handle({kind: 'command', sequence: ++seq, command: {kind: 'enqueue', start, stall: stalled ? start : 0,
                callback: 0, head: false, sdk: 0, bytes: 0}, vram});
            const id = mailbox.wait(seq);
            // A vertex X coordinate in the following frame looks like a TMAP command.
            cpu.sw(start, 0xc0960a40);
            cpu.maintainDataCacheLine(DataCacheOperation.Writeback, start);
            if (stalled) {
                worker.handle({kind: 'command', sequence: ++seq, command: {kind: 'stall', id, address: 0}, vram});
                assert.equal(mailbox.wait(seq), 0);
            }
            worker.handle({kind: 'command', sequence: ++seq, command: {kind: 'listStatus', id, mode: SyncType.Peek, waitError: 0}, vram});
            assert.equal(mailbox.wait(seq), DisplayListStatus.Completed);
            return worker.gpu.state.data[GpuOpCodes.TMAP];
        };
        try {
            assert.equal(run(4, false), 0);
            assert.equal(run(4, true), 0x960a40);
            assert.equal(run(0, false), 0x960a40);
        } finally {
            worker.close();
        }
    });

    it('lets a GE transfer replace a later instruction in a submitted RAM list', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const worker = new GeListProcessor(memory, new GpuStats(), mailbox, () => {}, async () => {}, () => {});
        worker.gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const op = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const words = [
            op(GpuOpCodes.TRXSBP, 0x200), op(GpuOpCodes.TRXSBW, 0x80008),
            op(GpuOpCodes.TRXDBP, 0x120), op(GpuOpCodes.TRXDBW, 0x80008),
            op(GpuOpCodes.TRXSPOS), op(GpuOpCodes.TRXDPOS), op(GpuOpCodes.TRXSIZE), op(GpuOpCodes.TRXKICK, 1),
            op(GpuOpCodes.TMAP), op(GpuOpCodes.FINISH), op(GpuOpCodes.END),
        ];
        words.forEach((word, i) => memory.sw(start + 4 * i, word));
        memory.sw(Memory.MAIN_OFFSET + 0x200, op(GpuOpCodes.TMAP, 2));
        memory.maintainDataCache(DataCacheOperation.Writeback);
        try {
            worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: 0,
                callback: 0, head: false, sdk: 0, bytes: 0}, vram});
            const id = mailbox.wait(1);
            worker.handle({kind: 'command', sequence: 2, command: {kind: 'listStatus', id, mode: SyncType.Peek, waitError: 0}, vram});
            assert.equal(mailbox.wait(2), DisplayListStatus.Completed);
            assert.equal(worker.gpu.state.data[GpuOpCodes.TMAP], 2);
        } finally {
            worker.close();
        }
    });

    it('waits for the guest interrupt and sees its patches to submitted instructions', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const replies: GeListReply[] = [];
        const worker = new GeListProcessor(ge, new GpuStats(), mailbox, data => replies.push(data), async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: cpu.vramTranslation, writes: []};
        const write = (address: number, opcode: GpuOpCodes, value = 0) => cpu.sw(address, (opcode << 24) | value);
        worker.gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        write(start, GpuOpCodes.SIGNAL, (1 << 16) | 0x37);
        write(start + 4, GpuOpCodes.END);
        write(start + 8, GpuOpCodes.TEXTUREMAPENABLE, 0);
        write(start + 12, GpuOpCodes.FINISH);
        write(start + 16, GpuOpCodes.END);
        cpu.maintainDataCacheLine(DataCacheOperation.Writeback, start);
        try {
            worker.handle({kind: 'callback', callback: {id: 1, signalFunction: start, signalArgument: 12, finishFunction: 0, finishArgument: 0}});
            worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: 0, callback: 1, head: false, sdk: 0, bytes: 0}, vram});
            const id = mailbox.wait(1);
            assert.ok(id >= 0);
            // The enqueue syscall can return before the worker starts decoding.
            assert.equal(replies.length, 0);
            worker.handle({kind: 'wait', sequence: 2, wait: {kind: 'listSync', id, mode: SyncType.WaitForCompletion, waitError: 0}, vram});
            const event = replies.shift();
            if (event?.kind !== 'interrupt') throw new Error('Expected the PSP signal callback.');
            assert.equal(mailbox.takeInterrupt(event.sequence)?.token, 0x37);
            assert.equal(worker.gpu.state.data[GpuOpCodes.TEXTUREMAPENABLE], 0);
            assert.equal(replies.length, 0);
            worker.handle({kind: 'interruptDone', sequence: event.sequence + 1, vram});
            assert.equal(replies.length, 0);
            write(start + 8, GpuOpCodes.TEXTUREMAPENABLE, 1);
            cpu.maintainDataCacheLine(DataCacheOperation.Writeback, start);
            worker.handle({kind: 'interruptDone', sequence: event.sequence, vram});
            worker.handle({kind: 'command', sequence: 3, command: {kind: 'listStatus', id, mode: SyncType.Peek, waitError: 0}, vram});
            assert.equal(mailbox.wait(3), DisplayListStatus.Completed);
            worker.handle({kind: 'command', sequence: 4, command: {kind: 'registers'}, vram});
            mailbox.wait(4);
            assert.equal(new DataView(mailbox.data.buffer, mailbox.data.byteOffset).getUint32(GpuOpCodes.TEXTUREMAPENABLE * 4, true), 1);
            assert.equal(replies[0]?.kind, 'waitDone');
        } finally {
            worker.close();
        }
    });

    it('restores GE registers, palette and idle list slots across workers', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const original = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const mailbox = GeListMailbox.create();
        const replies: GeListReply[] = [];
        const worker = new GeListProcessor(memory, new GpuStats(), mailbox, data => replies.push(data), async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        const id = original.listEnqueue(start, 0, 0, null);
        original.state.vertexAddress = start + 64;
        original.state.texture.clut.snapshot[64] = 0x75;
        const state = original.captureIdleState();
        if (!state) throw new Error('Expected an idle GE.');
        try {
            worker.handle({kind: 'restore', sequence: 1, state});
            assert.equal(replies[0]?.kind, 'restored');
            worker.handle({kind: 'command', sequence: 2, command: {kind: 'listStatus', id, mode: SyncType.Peek, waitError: 0}, vram});
            assert.equal(mailbox.wait(2), DisplayListStatus.Completed);
            worker.handle({kind: 'snapshot', sequence: 3});
            const reply = replies[1];
            assert.ok(reply?.kind === 'snapshot' && reply.state?.vertexAddress === start + 64);
            assert.equal(worker.gpu.state.texture.clut.snapshot[64], 0x75);
            worker.handle({kind: 'command', sequence: 4, command: {kind: 'enqueue', start, stall: start, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            assert.equal(mailbox.wait(4), id + 1);
            worker.handle({kind: 'snapshot', sequence: 5});
            assert.ok(replies[2]?.kind === 'snapshot' && !replies[2].state);
        } finally {
            worker.close();
        }
    });

    it('drains queued FINISH callbacks for one snapshot without a guest draw sync', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const replies: GeListReply[] = [];
        const worker = new GeListProcessor(memory, new GpuStats(), mailbox, data => replies.push(data), async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        try {
            worker.handle({kind: 'callback', callback: {id: 0, signalFunction: 0, signalArgument: 0, finishFunction: start, finishArgument: 0}});
            for (let i = 0; i < 2; i++) {
                const address = start + i * 8;
                memory.sw(address | 0x40000000, (GpuOpCodes.FINISH << 24) | (i + 1));
                memory.sw((address + 4) | 0x40000000, GpuOpCodes.END << 24);
                worker.handle({kind: 'command', sequence: i + 1, command: {kind: 'enqueue', start: address,
                    stall: 0, callback: 0, head: false, sdk: 0, bytes: 0}, vram});
                assert.ok(mailbox.wait(i + 1) >= 0);
            }
            worker.gpu.advanceLists();
            worker.handle({kind: 'snapshot', sequence: 3});
            for (let i = 0; i < 2; i++) {
                assert.equal(replies.length, i + 1);
                const interrupt = replies[i];
                if (interrupt.kind !== 'interrupt') throw new Error('Expected FINISH before snapshot');
                assert.equal(mailbox.takeInterrupt(interrupt.sequence)?.token, i + 1);
                worker.handle({kind: 'interruptDone', sequence: interrupt.sequence, vram});
                Microtask.execute();
            }
            const snapshot = replies[2];
            if (snapshot?.kind !== 'snapshot' || !snapshot.state) throw new Error('Expected an idle GE snapshot');
            assert.equal(snapshot.sequence, 3);
            assert.equal(snapshot.state.lists.filter(list => list.completed).length, 2);
        } finally {
            worker.close();
        }
    });

    it('acknowledges each shared stall in order and rejects stale updates after END', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const cpu = GeListMailbox.create();
        const ge = new GeListMailbox(cpu.buffer);
        const worker = new GeListProcessor(memory, new GpuStats(), ge, () => {}, async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const updates: boolean[] = [];
        const results: number[] = [];
        const publish = ge.publish.bind(ge);
        ge.publish = (sequence, result, failed) => {
            publish(sequence, result, failed);
            results.push(cpu.wait(sequence));
            if (sequence === 2) {
                updates.push(cpu.tryStall(4, start));
                updates.push(cpu.tryStall(3, (start + 12) | 0x40000000));
                updates.push(cpu.tryStall(3, start));
            }
            if (sequence === 3) updates.push(cpu.tryStall(4, 0));
        };
        try {
            memory.sw(start | 0x40000000, GpuOpCodes.NOP << 24);
            memory.sw((start + 4) | 0x40000000, GpuOpCodes.FINISH << 24);
            memory.sw((start + 8) | 0x40000000, GpuOpCodes.END << 24);
            worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: start, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            // Exercise a single burst even if the host pauses past the worker's 1 ms deadline.
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => 0}, () => {
                worker.handle({kind: 'command', sequence: 2, command: {kind: 'stall', id: results[0], address: start + 4}, vram});
            });
            assert.equal(updates.join(), 'false,true,false,true');
            assert.equal(results.length, 4);
            assert.equal(results[1], 0);
            assert.equal(results[2], 0);
            assert.ok(results[3] < 0);
            assert.equal(cpu.tryStall(5, start), false);
        } finally {
            worker.close();
        }
    });

    it('advances a decoding GE list through forward shared stalls and closes the window at END', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const cpu = GeListMailbox.create(), ge = new GeListMailbox(cpu.buffer);
        const worker = new GeListProcessor(memory, new GpuStats(), ge, () => {}, async () => {}, () => {}, true);
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const updates: boolean[] = [];
        const publish = ge.publish.bind(ge);
        ge.publish = (sequence, result, failed) => {
            publish(sequence, result, failed);
            if (sequence !== 2) return;
            updates.push(cpu.tryAdvanceDecodingStall(0));
            updates.push(cpu.tryAdvanceDecodingStall(start));
            updates.push(cpu.tryAdvanceDecodingStall((start + 8) | 0x40000000));
        };
        const endDecodingStall = ge.endDecodingStall.bind(ge);
        ge.endDecodingStall = (expected) => {
            if (expected === (start + 8) >>> 2) updates.push(cpu.tryAdvanceDecodingStall(start + 20));
            return endDecodingStall(expected);
        };
        try {
            memory.sw(start | 0x40000000, GpuOpCodes.NOP << 24);
            memory.sw((start + 4) | 0x40000000, GpuOpCodes.NOP << 24);
            memory.sw((start + 8) | 0x40000000, (GpuOpCodes.TMAP << 24) | 1);
            memory.sw((start + 12) | 0x40000000, GpuOpCodes.FINISH << 24);
            memory.sw((start + 16) | 0x40000000, GpuOpCodes.END << 24);
            worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: start, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            const id = cpu.wait(1);
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => 0}, () => {
                worker.handle({kind: 'command', sequence: 2, command: {kind: 'stall', id, address: start + 4}, vram});
            });
            assert.equal(cpu.wait(2), 0);
            assert.equal(updates.join(), 'false,false,true,true');
            assert.equal(worker.gpu.state.data[GpuOpCodes.TMAP], 1);
            assert.equal(cpu.tryAdvanceDecodingStall(start + 24), false);
            worker.handle({kind: 'command', sequence: 3, command: {kind: 'stall', id, address: 0}, vram});
            assert.equal(cpu.wait(3), SceKernelErrors.ERROR_ALREADY | 0);
        } finally {
            worker.close();
        }
    });

    for (const webKit of [false, true]) for (const ordered of [false, true]) it(
        (ordered ? 'drains shared draw stalls before an ordered request' :
            'accepts shared draw stalls until the texture barrier resolves') + (webKit ? ' after WebKit GE decoding' : ''),
        async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const cpu = GeListMailbox.create(), ge = new GeListMailbox(cpu.buffer);
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const updates: boolean[] = [];
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0x1000;
        const worker = new GeListProcessor(memory, new GpuStats(), ge, () => {}, async () => {
            assert.ok(!cpu.tryAdvanceDecodingStall(start + 24));
            updates.push(cpu.tryAdvanceStall(start + 12, [{start: base, end: base + 2}]));
            updates.push(cpu.tryAdvanceStall(start + 8, [{start: base + 2, end: base + 4}]));
            updates.push(cpu.tryAdvanceStall(0));
            updates.push(cpu.tryAdvanceStall((start + 16) | 0x40000000, [{start: base + 4, end: base + 8}]));
        }, () => {}, webKit);
        const target = new GpuState();
        target.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        const draw = () => worker.gpu.queueBatch(worker.gpu.drawBuffer.createBatch(target, PrimitiveType.Triangles));
        const publish = ge.publish.bind(ge);
        ge.publish = (sequence, result, failed) => {
            publish(sequence, result, failed);
            if (sequence === 2) updates.push(webKit ?
                cpu.tryAdvanceDecodingStall(start + 8) : cpu.tryStall(3, start + 8));
        };
        try {
            const ops = [GpuOpCodes.CLOAD, GpuOpCodes.NOP, GpuOpCodes.NOP, GpuOpCodes.TEXTUREMAPENABLE,
                GpuOpCodes.FINISH, GpuOpCodes.END];
            ops.forEach((op, index) => memory.sw((start + index * 4) | 0x40000000, (op << 24) | 1));
            worker.gpu.state.data[GpuOpCodes.CLUTADDRUPPER] = 0x040000;
            worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: start, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            const id = cpu.wait(1);
            draw();
            const stall = (sequence: number, address: number) => worker.handle({kind: 'command', sequence,
                command: {kind: 'stall', id, address}, vram});
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => 0}, () => stall(2, start + 4));
            assert.equal(updates.join(), 'true,true,false,false,true');
            if (!webKit) assert.equal(cpu.wait(3), 0);
            // The draw callback has returned, but its promise still holds command fetch.
            assert.ok(cpu.tryAdvanceStall(start + 20, [{start: base + 12, end: base + 16}]));
            assert.ok(!memory.hasCpuVramWrites(base, 16));
            if (ordered) {
                // A backward update must take effect after the last shared write.
                await stall(4, start + 16);
                assert.equal(cpu.wait(4), 0);
                assert.equal(worker.gpu.currentList?.stall4, (start + 16) >>> 2);
                assert.ok(!cpu.tryAdvanceStall(start + 20));
                assert.ok(memory.cpuVramWritesCover(base + 12, 4));
            }
            await Promise.resolve();
            await Promise.resolve();
            assert.ok(memory.cpuVramWritesCover(base, 2));
            assert.ok(!memory.hasCpuVramWrites(base + 2, 2));
            assert.ok(memory.cpuVramWritesCover(base + 4, 4));
            assert.ok(!memory.hasCpuVramWrites(base + 8, 4));
            assert.ok(memory.cpuVramWritesCover(base + 12, 4));
            assert.ok(!cpu.tryAdvanceStall(start + 24));
            assert.equal(worker.gpu.currentList?.stall4, (start + (ordered ? 16 : 20)) >>> 2);
            assert.equal(worker.gpu.state.data[GpuOpCodes.TEXTUREMAPENABLE] & 1, 1);
            draw();
            stall(6, start + 24);
            assert.equal(updates.slice(5).join(), 'false,false,false,false');
        } finally {
            worker.close();
        }
    });

    it('publishes small VRAM ranges with forward stalls only while the same list is drawing', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create(), ge = new GeListMailbox(mailbox.buffer);
        const local = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const posted: number[] = [];
        const sent: number[] = [];
        const port = {onmessage: null, onmessageerror: null, postMessage(request: GeListRequest) {
            if (request.kind !== 'command') return;
            posted.push(request.sequence);
            sent.push(request.vram.writes.length);
            ge.publish(request.sequence, 0);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, memory, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        const writes: {start: number; end: number}[] = [];
        const takeWrites = memory.takeCpuVramWriteRanges.bind(memory);
        let writeBatches = 0;
        memory.takeCpuVramWriteRanges = () => {
            writeBatches++;
            return takeWrites();
        };
        try {
            assert.equal(client.updateStallAddr(1, start), 0);
            ge.offerStall(2);
            assert.ok(ge.beginDrawingStall(2, start));
            assert.equal(client.updateStallAddr(1, start + 4), 0);
            assert.equal(client.updateStallAddr(1, start + 8), 0);
            assert.equal(writeBatches, 1);
            memory.sw(Memory.DEFAULT_FRAME_ADDRESS, 42);
            assert.equal(client.updateStallAddr(1, start + 12), 0);
            assert.equal(writeBatches, 2);
            assert.equal(ge.endDrawingStall(writes), start + 12);
            assert.equal(writes.length, 1);
            assert.equal(writes[0].start, Memory.DEFAULT_FRAME_ADDRESS);
            assert.equal(writes[0].end, Memory.DEFAULT_FRAME_ADDRESS + 4);
            ge.offerStall(5);
            assert.ok(ge.beginDrawingStall(5, start + 12));
            assert.equal(client.updateStallAddr(2, start + 16), 0);
            assert.equal(ge.endDrawingStall(writes), start + 12);
            assert.equal(writes.length, 1);
            assert.equal(client.updateStallAddr(2, start + 20), 0);
            assert.equal(posted.join(), '1,5,6');
            ge.offerStall(7);
            assert.ok(ge.beginDrawingStall(7, start));
            for (let i = 0; i < 16; i++) memory.sw(Memory.DEFAULT_FRAME_ADDRESS + i * 8, i);
            assert.equal(client.updateStallAddr(2, start + 24), 0);
            assert.equal(sent.join(), '0,0,0,16');
            assert.equal(ge.endDrawingStall(writes), start);
            assert.equal(writes.length, 1);
            ge.offerStall(8);
            assert.ok(mailbox.tryStall(8, 0));
            assert.ok(!ge.beginDrawingStall(8, start));
            assert.equal(ge.takeStall(), 0);

            Object_definePropertyTemporarilly(client, 'webKit', {value: true}, () => {
                const beforeDecode = writeBatches;
                ge.beginDecodingStall(start + 24);
                assert.equal(client.updateStallAddr(2, start + 28), 0);
                assert.equal(ge.endDecodingStall(), start + 28);
                assert.equal(writeBatches, beforeDecode);
            });
        } finally {
            client.close();
        }
    });

    it('keeps already published writes intact on stall overflow, close and a new draw', () => {
        const cpu = GeListMailbox.create(), ge = new GeListMailbox(cpu.buffer);
        const start = Memory.MAIN_OFFSET;
        const ranges = Array.from({length: 16}, (_, i) => {
            const start = Memory.DEFAULT_FRAME_ADDRESS + 8 * i;
            return {start, end: start + 2};
        });
        const writes: typeof ranges = [];
        ge.offerStall(1);
        assert.ok(ge.beginDrawingStall(1, start));
        assert.ok(cpu.tryAdvanceStall(start + 4, ranges.slice(0, 7)));
        assert.ok(!cpu.tryAdvanceStall(start + 8, ranges.slice(7)));
        assert.ok(cpu.tryAdvanceStall(start + 8, ranges.slice(7, 15)));
        assert.ok(cpu.tryAdvanceStall(Memory.MASK - 3));
        cpu.data.fill(0xff);
        assert.equal(ge.endDrawingStall(writes), Memory.MASK - 3);
        assert.equal(JSON.stringify(writes), JSON.stringify(ranges.slice(0, 15)));
        assert.ok(!cpu.tryAdvanceStall(start + 12, ranges));
        ge.offerStall(2);
        assert.ok(ge.beginDrawingStall(2, start));
        assert.equal(ge.endDrawingStall(writes), start);
        assert.equal(writes.length, 15);
    });

    it('keeps stall updates on the port across VRAM writes, list changes and intervening messages', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const posted: number[] = [];
        const port = {onmessage: null, onmessageerror: null, postMessage(request: GeListRequest) {
            if (request.kind !== 'command') return;
            posted.push(request.vram.writes.length);
            mailbox.publish(request.sequence, 0);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, memory, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        const submit = (sequence: number, id: number) => {
            mailbox.offerStall(sequence);
            assert.equal(client.updateStallAddr(id, start), 0);
            assert.ok(mailbox.takeStall() < 0);
        };
        try {
            submit(1, 1);
            submit(2, 2);
            client.unsetCallback(1);
            submit(3, 2);
            memory.sw(Memory.DEFAULT_FRAME_ADDRESS, 42);
            submit(4, 2);
            memory.setEdramTranslation(0);
            submit(5, 2);
            assert.equal(posted.join(), '0,0,0,1,0');
        } finally {
            client.close();
        }
    });

    it('uses the lowest available GE callback slot and publishes only valid IDs to the worker', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const published: number[] = [];
        const port = {onmessage: null, onmessageerror: null, postMessage(request: GeListRequest) {
            if (request.kind === 'callback') published.push(request.callback.id);
            if (request.kind === 'uncallback') published.push(request.id);
        }, close() {}};
        const client = new GeListClient(port, GeListMailbox.create(), gpu, memory, error => { throw error; });
        const register = () => client.setCallback(new PspGpuCallback(null, 0x08800100, 0, 0, 0));
        try {
            for (let id = 0; id < 16; id++) assert.equal(register(), id);
            assert.equal(register(), SceKernelErrors.ERROR_OUT_OF_MEMORY);
            assert.equal(client.unsetCallback(-1), SceKernelErrors.ERROR_INVALID_ID);
            assert.equal(client.unsetCallback(16), SceKernelErrors.ERROR_INVALID_ID);
            assert.equal(published.length, 16);
            assert.equal(client.unsetCallback(0), 0);
            assert.equal(client.unsetCallback(5), 0);
            assert.equal(register(), 0);
            assert.equal(register(), 5);
            assert.equal(published.slice(16).join(), '0,5,0,5');
        } finally {
            client.close();
        }
    });

    it('keeps restored GE callback IDs when filling slot zero in an older save state', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const saved = new UidCollection<PspGpuCallback>(1);
        const id = saved.allocate(new PspGpuCallback(null, 0x08800100, 0, 0, 0));
        gpu.callbacks = saved;
        assert.equal(gpu.setCallback(new PspGpuCallback(null, 0x08800200, 0, 0, 0)), 0);
        assert.equal(gpu.makeInterrupt(0, 0xdead, 0, false).address, 0x08800200);
        assert.equal(gpu.makeInterrupt(id, 0xdead, 0, false).address, 0x08800100);
    });

    it('loads the old GE callback collection into a new launch and keeps its IDs on the next save', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const saved = new UidCollection<PspGpuCallback>(1);
        const old = {gpu: {callbacks: saved}};
        const bindings = new StateBindings(old, {});
        const id = saved.allocate(new PspGpuCallback(null, 0x08800100, 0, 0, 0));
        saved.remove(saved.allocate(new PspGpuCallback(null, 0x08800300, 0, 0, 0)));
        const bytes = encodeState(old, bindings, 'callbacks', 0, false);
        const root = {gpu: {callbacks: gpu.callbacks}};
        const current = new StateBindings(root, {});
        const state = decodeState(bytes, current, 'callbacks');
        assert.ok(!gpu.callbacks.has(id));
        state.restore();
        assert.equal(root.gpu.callbacks, gpu.callbacks);
        assert.equal(gpu.makeInterrupt(id, 0xdead, 0, false).address, 0x08800100);
        assert.equal(gpu.setCallback(new PspGpuCallback(null, 0x08800200, 0, 0, 0)), 0);
        const next = encodeState(root, current, 'callbacks', 0, false);
        gpu.unsetCallback(id);
        gpu.unsetCallback(0);
        decodeState(next, current, 'callbacks').restore();
        assert.equal(gpu.makeInterrupt(0, 0xdead, 0, false).address, 0x08800200);
        assert.equal(gpu.makeInterrupt(id, 0xdead, 0, false).address, 0x08800100);
    });

    it('releases the guest scheduler when a remote draw reaches a SIGNAL pause', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const replies: GeListReply[] = [];
        const lists = new GeListProcessor(memory, new GpuStats(), mailbox, data => replies.push(data), async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const run = start | 0x40000000;
        const vram = {translation: memory.vramTranslation, writes: []};
        const op = (code: GpuOpCodes, param = 0) => (code << 24) | param;
        [op(GpuOpCodes.SIGNAL, 3 << 16), op(GpuOpCodes.END), op(GpuOpCodes.FINISH), op(GpuOpCodes.END),
            op(GpuOpCodes.FINISH), op(GpuOpCodes.END)].forEach((value, i) => memory.sw(run + i * 4, value));
        try {
            lists.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: 0, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            assert.ok(mailbox.wait(1) >= 0);
            lists.handle({kind: 'wait', sequence: 2, wait: {kind: 'drawSync', mode: SyncType.WaitForCompletion}, vram});
            assert.equal(replies[0]?.kind, 'waitNeedsGuest');
            lists.handle({kind: 'command', sequence: 3, command: {kind: 'continue', sdk: 0}, vram});
            assert.equal(mailbox.wait(3), 0);
            assert.equal(replies[1]?.kind, 'waitDone');
        } finally {
            lists.close();
        }
    });

    it('releases all remote draw and list waiters on the same FINISH', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const completed: number[] = [];
        const lists = new GeListProcessor(memory, new GpuStats(), mailbox, data => {
            if (data.kind === 'waitDone' && data.result === 0) completed.push(data.sequence);
        }, async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const mode = SyncType.WaitForCompletion;
        memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            lists.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: start, callback: 0,
                head: false, sdk: 0, bytes: 0}, vram});
            const id = mailbox.wait(1);
            assert.ok(id >= 0);
            for (const sequence of [2, 4]) {
                lists.handle({kind: 'wait', sequence, wait: {kind: 'drawSync', mode}, vram});
                lists.handle({kind: 'wait', sequence: sequence + 1, wait: {kind: 'listSync', id, mode, waitError: 0}, vram});
            }
            assert.equal(completed.length, 0);
            lists.handle({kind: 'command', sequence: 6, command: {kind: 'stall', id, address: 0}, vram});
            assert.equal(mailbox.wait(6), 0);
            lists.gpu.advanceLists();
            assert.equal(completed.join(), '2,4,3,5');
        } finally {
            lists.close();
        }
    });

    it('signals a snapshot retry before a waiting guest can submit the next draw', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        let sequence = 0;
        const port = {
            onmessage: null as MessagePort['onmessage'], onmessageerror: null,
            postMessage(request: GeListRequest) { if (request.kind === 'wait') sequence = request.sequence; },
            close() {},
        };
        const client = new GeListClient(port, GeListMailbox.create(), gpu, memory, error => { throw error; });
        try {
            assert.equal(client.waitForSnapshotSync(), undefined);
            const order: string[] = [];
            const draw = client.drawSync(SyncType.WaitForCompletion);
            const guest = Promise.resolve(draw).then(() => order.push('guest'));
            const sync = client.waitForSnapshotSync()!.then(() => order.push('snapshot'));
            port.onmessage!.call(port as unknown as MessagePort, new MessageEvent('message',
                {data: {kind: 'waitDone', sequence, result: 0}}));
            await Promise.all([sync, guest]);
            assert.equal(order.join(), 'snapshot,guest');
            assert.equal(client.waitForSnapshotSync(), undefined);
        } finally {
            client.close();
        }
    });

    it('only yields a remote draw to guest threads if the list still needs a stall update', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const port = {
            onmessage: null as MessagePort['onmessage'],
            onmessageerror: null,
            postMessage: (request: GeListRequest) => processor.handle(request),
            close: () => {},
        };
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data}));
        }, async () => {}, () => {});
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        cpu.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        cpu.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            for (const stalled of [false, true]) {
                const id = client.listEnqueue(start, start, -1, null, false, 0x02000000);
                assert.ok(id >= 0);
                if (!stalled) assert.equal(client.updateStallAddr(id, start + 8), 0);
                const draw = client.drawSync(SyncType.WaitForCompletion);
                assert.ok(client.isHostOnlySync(draw));
                if (typeof draw === 'number') throw new Error('Expected the worker reply');
                let needsGuest = false;
                client.whenHostWaitNeedsGuest(draw)!.thenFast(() => { needsGuest = true; });
                Microtask.execute();
                assert.equal(needsGuest, stalled);
                if (stalled) assert.equal(client.updateStallAddr(id, start + 8), 0);
                assert.equal(await draw, 0);
            }
        } finally {
            client.close();
            processor.close();
        }
    });

    it('lets the PSP scheduler run while a frame submitted by a vblank handler draws remotely', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const interrupts = new InterruptManager();
        const gpu = new PspGpu(memory, new DummyPspDisplay(), interrupts, new GpuStats());
        let sequence = 0;
        const port = {
            onmessage: null as MessagePort['onmessage'], onmessageerror: null,
            postMessage(request: GeListRequest) {
                if (request.kind === 'command') mailbox.publish(request.sequence, 0);
                if (request.kind === 'wait') sequence = request.sequence;
            },
            close() {},
        };
        const client = new GeListClient(port, mailbox, gpu, memory, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        const submit = (stall = 0) => client.listEnqueue(start, stall, -1, null);
        const vblank = interrupts.get(PspInterrupts.PSP_VBLANK_INT).get(0);
        vblank.enabled = true;
        vblank.onEnter = () => submit();
        const sync = async (hostOnly: boolean) => {
            const result = client.drawSync(SyncType.WaitForCompletion);
            assert.equal(client.isHostOnlySync(result), hostOnly);
            if (typeof result === 'number') throw new Error('Expected the worker reply');
            assert.ok(!result.settled);
            port.onmessage!.call(port as unknown as MessagePort, new MessageEvent('message',
                {data: {kind: 'waitDone', sequence, result: 0}}));
            assert.equal(await result, 0);
        };
        try {
            interrupts.enqueue(vblank);
            assert.equal(client.drawSync(SyncType.Peek), 0);
            await sync(false);
            await sync(true);
            // A regular submission immediately after vblank still belongs to the calling thread.
            submit();
            await sync(true);
            interrupts.enqueue(vblank);
            submit();
            await sync(true);
            vblank.onEnter = () => submit(start);
            interrupts.enqueue(vblank);
            assert.equal(client.updateStallAddr(0, 0), 0);
            await sync(true);
        } finally {
            client.close();
        }
    });

    it('keeps scanout on the last completed frame if vblank overtakes a remote draw sync', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const shown: number[] = [];
        const replies: GeListReply[] = [];
        const processor = new GeListProcessor(memory, new GpuStats(), mailbox, data => replies.push(data),
            async () => {}, frame => shown.push(frame.address));
        const vram = {translation: memory.vramTranslation, writes: []};
        const frame = new DummyPspDisplay().getFrameBuffer(false);
        const start = Memory.MAIN_OFFSET + 0x100;
        memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            processor.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: 0, callback: -1,
                head: false, sdk: 0, bytes: 0}, vram});
            assert.ok(mailbox.wait(1) >= 0);
            const gpu = processor.gpu;
            gpu.queueBatch(gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles));
            processor.handle({kind: 'wait', sequence: 2, wait: {kind: 'drawSync', mode: SyncType.WaitForCompletion}, vram});
            assert.ok(gpu.renderPending);
            processor.handle({kind: 'vblank', frame, vram});
            assert.equal(shown.length, 0);
            await Promise.resolve();
            await Promise.resolve();
            Microtask.execute();
            assert.equal(replies[0]?.kind, 'waitDone');
            processor.handle({kind: 'vblank', frame, vram});
            assert.equal(shown.join(), String(frame.address));
        } finally {
            processor.close();
        }
    });

    it('keeps WebKit mailbox commands behind earlier GE port requests', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const mailbox = GeListMailbox.create(), worker = new GeListMailbox(mailbox.buffer);
        const messages: GeRendererMessage[] = [];
        const port = {onmessage: null, onmessageerror: null, postMessage(request: GeRendererMessage) {
            messages.push(request);
            if (request.kind === 'command') worker.publish(request.sequence, 9);
        }, close() {}};
        const client = Object_definePropertyTemporarilly(globalThis, 'navigator',
            {configurable: true, value: {userAgent: 'AppleWebKit/605.1.15 Safari/605.1.15'}},
            () => new GeListClient(port, mailbox, gpu, memory, error => { throw error; }));
        const address = 0x88800100;
        const sdk = 0xf0000010;
        try {
            // The port carries the command until the renderer starts its atomic listener.
            assert.equal(client.listEnqueue(address, address + 4, -1, null, true, sdk), 9);
            assert.equal(messages[0]?.portOrder, 1);
            Object_definePropertyTemporarilly(Atomics, 'waitAsync', {configurable: true,
                value: () => ({async: true, value: new Promise(() => {})})}, () => {
                void worker.listenForRendererWakeups(() => {});
            });
            client.vblank(display.getFrameBuffer(false));
            assert.equal(messages[1]?.portOrder, 2);

            const vramAddress = Memory.DEFAULT_FRAME_ADDRESS;
            memory.sw(vramAddress, 7);
            mailbox.wait = (sequence: number) => {
                assert.equal(messages.length, 2);
                assert.equal(worker.takeCommand(1), undefined);
                const request = worker.takeCommand(2);
                if (!request) throw new Error('Expected the shared GE command after vblank');
                assert.equal(request.sequence, sequence);
                assert.equal(request.vram.translation, memory.vramTranslation);
                assert.equal(worker.takeCommand(2), undefined);
                if (sequence === 2) {
                    const {command} = request;
                    if (command.kind !== 'enqueue') throw new Error('Expected an enqueue');
                    assert.equal(command.start, address);
                    assert.equal(command.stall, address + 4);
                    assert.equal(command.callback, -1);
                    assert.equal(command.head, true);
                    assert.equal(command.sdk, sdk);
                    assert.equal(command.bytes, 0);
                    assert.equal(JSON.stringify(request.vram.writes), JSON.stringify([{start: vramAddress, end: vramAddress + 4}]));
                    return 9;
                }
                const {command} = request;
                if (command.kind !== 'stall') throw new Error('Expected a stall update');
                assert.equal(command.id, 9);
                assert.equal(command.address, (address + 8) | 0);
                assert.equal(request.vram.writes.length, 0);
                return 0;
            };
            assert.equal(client.listEnqueue(address, address + 4, -1, null, true, sdk), 9);
            assert.equal(client.updateStallAddr(9, (address + 8) | 0), 0);
            const writes = Array.from({length: 17}, (_, index) => {
                const start = vramAddress + index * 64;
                return {start, end: start + 4};
            });
            assert.equal(mailbox.trySendCommand({kind: 'command', sequence: 4, command: {kind: 'stall', id: 9, address: 0},
                vram: {translation: 0, writes}}, 2), false);
        } finally {
            client.close();
        }
    });

    it('parks WebKit earlier while waiting for an accepted shared stall', () => {
        for (const [userAgent, spinReads] of [['AppleWebKit/605.1.15 Safari/605.1.15', 1024], ['Chrome/142.0', 4096]] as const) {
            const {memory} = createSharedMemory(undefined, 0x1000);
            const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            const mailbox = GeListMailbox.create(), worker = new GeListMailbox(mailbox.buffer);
            const start = Memory.MAIN_OFFSET;
            let requests = 0;
            const port = {onmessage: null, onmessageerror: null, postMessage(request: GeListRequest) {
                assert.equal(request.kind, 'command');
                requests++;
                worker.offerStall(2);
                worker.publish(1, 0);
            }, close() {}};
            const client = Object_definePropertyTemporarilly(globalThis, 'navigator', {configurable: true, value: {userAgent}},
                () => new GeListClient(port, mailbox, gpu, memory, error => { throw error; }));
            try {
                assert.equal(client.updateStallAddr(0, start), 0);
                const load = Atomics.load;
                let polls = 0, waits = 0;
                Object_definePropertyTemporarilly(Atomics, 'load', {value: (words: Int32Array, index: number) => {
                    if (words === mailbox['words'] && index === 0 && !waits) polls++;
                    return load(words, index);
                }}, () => Object_definePropertyTemporarilly(Atomics, 'wait', {value: () => {
                    waits++;
                    assert.equal(worker.takeStall(), start + 4);
                    worker.publish(2, 0);
                    return 'ok';
                }}, () => assert.equal(client.updateStallAddr(0, start + 4), 0)));
                assert.equal(polls, spinReads + 1);
                assert.equal(waits, 1);
                assert.equal(requests, 1);
            } finally {
                client.close();
            }
        }
    });

    it('wakes an idle WebKit GE through shared memory without reposting commands', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const frame = display.getFrameBuffer(false);
        for (const [userAgent, expected] of [['AppleWebKit/605.1.15 Safari/605.1.15', 2], ['Chrome/142.0', 0]] as const) {
            const mailbox = GeListMailbox.create();
            const requests: GeListRequest[] = [];
            const port = {onmessage: null, onmessageerror: null, postMessage(request: GeListRequest) {
                requests.push(request);
            }, close() {}};
            const client = Object_definePropertyTemporarilly(globalThis, 'navigator', {configurable: true, value: {userAgent}},
                () => new GeListClient(port, mailbox, gpu, memory, error => { throw error; }));
            let now = 0, wakeups = 0;
            try {
                Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => now}, () => {
                    Object_definePropertyTemporarilly(Atomics, 'notify', {value: () => ++wakeups}, () => {
                        for (now of [0, 16, 2000, 2016, 4000]) client.vblank(frame);
                    });
                });
                assert.equal(wakeups, expected);
                assert.equal(requests.map(request => request.kind).join(), 'vblank,vblank,vblank,vblank,vblank');
            } finally {
                client.close();
            }
        }
    });

    for (const kind of ['draw', 'list'] as const) for (const webKit of [true, false]) it(
        `keeps ${kind} peeks ordered on ${webKit ? 'WebKit' : 'Chromium'}`, async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const requests: GeListRequest[] = [];
        const port = {
            onmessage: null as MessagePort['onmessage'],
            onmessageerror: null,
            postMessage(request: GeListRequest) {
                requests.push(request);
                if (request.kind === 'command') mailbox.publish(request.sequence, DisplayListStatus.Stalling);
            },
            close() {},
        };
        const userAgent = webKit ? 'AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15' : 'Chrome/142.0';
        const client = Object_definePropertyTemporarilly(globalThis, 'navigator', {value: {userAgent}},
            () => new GeListClient(port, mailbox, local, memory, error => { throw error; }));
        const id = 19;
        const peek = (canYield?: boolean) => kind === 'draw'
            ? client.drawSync(SyncType.Peek, canYield) : client.listSync(id, SyncType.Peek, 0, canYield);
        try {
            if (webKit) {
                const status = Object_definePropertyTemporarilly(Atomics, 'wait', {
                    value: () => { throw new Error('Blocking GE wait'); },
                }, () => peek(true));
                assert.ok(client.isHostOnlySync(status));
                const request = requests[0];
                if (request.kind !== 'wait') throw new Error('Expected an ordered GE wait request');
                assert.equal(request.wait.kind, kind === 'draw' ? 'drawSync' : 'listSync');
                assert.equal(request.wait.mode, SyncType.Peek);
                if (request.wait.kind === 'listSync') assert.equal(request.wait.id, id);
                port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {
                    data: {kind: 'waitDone', sequence: request.sequence, result: DisplayListStatus.Drawing},
                }));
                assert.equal(await status, DisplayListStatus.Drawing);
            } else {
                assert.equal(peek(true), DisplayListStatus.Stalling);
                assert.equal(requests[0].kind, 'command');
            }
            assert.equal(peek(false), DisplayListStatus.Stalling);
            assert.equal(requests[1].kind, 'command');
            assert.equal(peek(), DisplayListStatus.Stalling);
            assert.equal(requests[2].kind, 'command');
        } finally {
            client.close();
        }
    });

    it('handles a GE completion callback while the CPU is waiting for the host', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const port = {
            onmessage: null as ((this: MessagePort, event: MessageEvent) => void) | null,
            onmessageerror: null,
            postMessage: (request: GeListRequest) => processor.handle(request),
            close: () => {},
        };
        let interrupts = 0;
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'interrupt') interrupts++;
            port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data}));
        }, async () => {}, () => {});
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        cpu.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        cpu.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            client.setCallback(new PspGpuCallback(null, 0, 0, start, 0));
            // Some callers submit the first slot directly instead of saving the return value.
            assert.ok(client.listEnqueue(start, 0, 0, null) >= 0);
            const completion = client.drawSync(SyncType.WaitForCompletion);
            assert.ok(client.isHostOnlySync(completion));
            assert.equal(await completion, 0);
            assert.equal(interrupts, 1);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('presents completed immediate flips before vblank but never presents a stalled list early', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const context = new EmulatorContext();
        const display = new DummyPspDisplay();
        context.display = display;
        const local = new PspGpu(cpu, display, new InterruptManager(), new GpuStats());
        const shown: number[] = [];
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
        }, async () => {}, frame => shown.push(frame.address));
        const port = {onmessage: null, onmessageerror: null, postMessage: (request: GeListRequest) => processor.handle(request), close: () => {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        context.setGeBackend(client);
        const module = new sceDisplay(context);
        const flip = (address: number, sync: 0 | 1) =>
            module.sceDisplaySetFrameBuf(address, display.bufferWidth, display.pixelFormat, sync, null!);
        const a = display.address, b = a + 0x88000;
        try {
            assert.equal(flip(b, 1), 0);
            assert.equal(shown.length, 0);
            assert.equal(flip(b, 0), 0);
            assert.equal(flip(b, 0), 0);
            assert.equal(flip(a, 0), 0);
            assert.equal(shown.join(), [b, a].join());
            const start = Memory.MAIN_OFFSET + 0x100;
            assert.ok(client.listEnqueue(start, start, 0, null) >= 0);
            assert.equal(flip(b, 0), 0);
            assert.equal(shown.length, 2);
            client.vblank(display.getFrameBuffer(false));
            assert.equal(shown[2], b);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('waits asynchronously for the GE to publish VRAM before saving', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const requests: GeListRequest[] = [];
        const port = {
            onmessage: null as MessagePort['onmessage'], onmessageerror: null,
            postMessage(request: GeListRequest) {
                assert.equal(request.kind, 'flushVram');
                requests.push(request);
            },
            close() {},
        };
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox,
            data => port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data})),
            async () => {}, () => {});
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        let readbacks = 0;
        ge.deferVramWrite(base, gePageSize, 64, target => { target?.fill(0xc0); readbacks++; });
        mailbox.pendingVram[0] = 1;
        try {
            const flushed = client.flushVram();
            assert.equal(requests.length, 1);
            assert.equal(readbacks, 0);
            await processor.handle(requests[0]);
            await flushed;
            assert.equal(readbacks, 1);
            assert.equal(mailbox.pendingVram[0], 0);
            assert.equal(cpu.lbu(base), 0xc0);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('downloads only the resident VRAM range actually read by the CPU worker', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
        }, async () => {}, () => {});
        const port = {onmessage: null, onmessageerror: null, postMessage: (request: GeListRequest) => processor.handle(request), close: () => {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const base = Memory.DEFAULT_FRAME_ADDRESS, second = base + gePageSize;
        const readbacks: number[] = [];
        ge.deferVramWrite(base, gePageSize, 64, target => { target?.fill(0xc0); readbacks.push(base); });
        ge.deferVramWrite(second, gePageSize, 64, target => { target?.fill(0xd0); readbacks.push(second); });
        const pages = new Uint8Array(mailbox.pendingVram.length);
        ge.pendingVramPages(pages, gePageSize);
        mailbox.pendingVram.set(pages);
        try {
            assert.equal(cpu.lbu(second + gePageSize), 0);
            assert.equal(readbacks.length, 0);
            assert.equal(cpu.lbu(base), 0xc0);
            assert.equal(readbacks.join(), String(base));
            assert.equal(mailbox.pendingVram[1], 1);
            assert.equal(cpu.lbu(second), 0xd0);
            assert.equal(readbacks.join(), [base, second].join());
        } finally {
            client.close();
            processor.close();
        }
    });

    it('services shared FINISH interrupts between CPU slices exactly once before port delivery', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const replies: GeListReply[] = [];
        const processor = new GeListProcessor(ge, new GpuStats(), new GeListMailbox(mailbox.buffer),
            data => replies.push(data), async () => {}, () => {});
        const completed: number[] = [];
        const port = {onmessage: null as MessagePort['onmessage'], onmessageerror: null, postMessage(request: GeListRequest) {
            if (request.kind === 'interruptDone') completed.push(request.sequence);
            processor.handle(request);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const start = Memory.MAIN_OFFSET + 0x100;
        const deliver = (index: number) => port.onmessage?.call(port as unknown as MessagePort,
            new MessageEvent('message', {data: replies[index]}));
        try {
            cpu.sw(start | 0x40000000, GpuOpCodes.FINISH << 24 | 0x37);
            cpu.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
            const callback = client.setCallback(new PspGpuCallback(null, 0, 0, start, 0));
            const submit = () => {
                assert.ok(client.listEnqueue(start, 0, callback, null) >= 0);
                assert.equal(client.drawSync(SyncType.Peek), DisplayListStatus.Completed);
            };
            submit();
            const flags = local.interrupts.suspend();
            local.interrupts.execute(null);
            assert.equal(completed.length, 0);
            local.interrupts.resume(flags);
            local.interrupts.execute(null);
            assert.equal(completed.join(), '1');
            submit();
            deliver(0);
            assert.equal(completed.join(), '1');
            deliver(1);
            local.interrupts.execute(null);
            assert.equal(completed.join(), '1,2');
            assert.equal(processor.gpu.isIdle, true);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('allows list reuse before worker FINISH delivery but keeps active callbacks and queued duplicates busy', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const processor = new GeListProcessor(memory, new GpuStats(), mailbox, () => {}, async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        const submit = () => processor.gpu.listEnqueue(start, start, 0, null, false, 0x06000000);
        const busy = SceKernelErrors.ERROR_BUSY;
        try {
            processor.handle({kind: 'callback', callback: {id: 0, signalFunction: 0, signalArgument: 0,
                finishFunction: start + 64, finishArgument: 0}});
            memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24 | 1);
            memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
            const first = submit();
            assert.equal(submit(), busy);
            assert.equal(processor.gpu.updateStallAddr(first, start + 8), 0);
            const second = submit();
            assert.ok(second !== busy && second !== first, 'FINISH is still waiting in the CPU mailbox');
            assert.equal(submit(), busy);
            const interrupt = mailbox.takeInterrupt()!;
            assert.equal(interrupt.token, 1);
            processor.handle({kind: 'interruptDone', sequence: interrupt.sequence, vram});
            memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24 | 2);
            assert.equal(processor.gpu.updateStallAddr(second, start + 8), 0);
            const next = mailbox.takeInterrupt()!;
            assert.equal(next.token, 2);
            assert.equal(submit(), busy);
            processor.handle({kind: 'interruptDone', sequence: next.sequence, vram});
            assert.ok(processor.gpu.isIdle);
        } finally {
            processor.close();
        }
    });

    it('allows the next frame to queue a consumed command buffer during host rendering', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const processor = new GeListProcessor(memory, new GpuStats(), GeListMailbox.create(),
            () => {}, async () => {}, () => {});
        const start = Memory.MAIN_OFFSET + 0x100;
        const gpu = processor.gpu;
        const submit = () => gpu.listEnqueue(start, start, -1, null, false, 0x06000000);
        try {
            memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
            memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
            const first = submit();
            gpu.queueBatch(gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles));
            assert.equal(gpu.updateStallAddr(first, start + 8), 0);
            assert.ok(gpu.renderPending);
            const second = submit();
            assert.ok(second !== SceKernelErrors.ERROR_BUSY && second !== first, 'host rendering held the FINISH buffer');
            assert.equal(submit(), SceKernelErrors.ERROR_BUSY);
            await Promise.resolve();
            await Promise.resolve();
            Microtask.execute();
            assert.equal(gpu.currentList?.id, second);
            assert.equal(gpu.updateStallAddr(second, start + 8), 0);
            assert.ok(gpu.isIdle);
        } finally {
            processor.close();
        }
    });

    it('acknowledges a WebKit enqueue before processing its ready list', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const start = Memory.MAIN_OFFSET + 0x100;
        const vram = {translation: memory.vramTranslation, writes: []};
        let acknowledged = -1;
        const worker = new GeListProcessor(memory, new GpuStats(), mailbox, data => {
            if (data.kind === 'interrupt') acknowledged = mailbox.wait(1);
        }, async () => {}, () => {}, true);
        memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            await worker.handle({kind: 'callback', callback: {id: 0, signalFunction: 0, signalArgument: 0,
                finishFunction: start, finishArgument: 0}});
            await worker.handle({kind: 'command', sequence: 1, command: {kind: 'enqueue', start, stall: 0,
                callback: 0, head: false, sdk: 0, bytes: 0}, vram});
            assert.equal(acknowledged, mailbox.wait(1));
        } finally {
            worker.close();
        }
    });

    it('admits only ordered tail enqueues with unchanged VRAM at a draw boundary', () => {
        const cpu = GeListMailbox.create(), worker = new GeListMailbox(cpu.buffer);
        Object_definePropertyTemporarilly(Atomics, 'waitAsync', {configurable: true,
            value: () => ({async: true, value: new Promise(() => {})})}, () => {
            void worker.listenForRendererWakeups(() => {});
        });
        const start = Memory.MAIN_OFFSET;
        const translation = 0;
        const enqueue = {kind: 'enqueue', start, stall: 0, callback: -1, head: false, sdk: 0, bytes: 0} as const;
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const cases = [
            {command: enqueue, vram: {translation, writes: []}, eligible: true},
            {command: {...enqueue, head: true}, vram: {translation, writes: []}, eligible: false},
            {command: enqueue, vram: {translation: 0x400, writes: []}, eligible: false},
            {command: enqueue, vram: {translation, writes: [{start: address, end: address + 4}]}, eligible: false},
            {command: {kind: 'stall', id: 0, address: start + 4} as const, vram: {translation, writes: []}, eligible: false},
        ];
        cases.forEach(({command, vram, eligible}, index) => {
            const sequence = index + 1;
            assert.ok(cpu.trySendCommand({kind: 'command', command, sequence, vram}, 2));
            assert.equal(worker.takeCommand(1, translation), undefined);
            const early = worker.takeCommand(2, translation);
            assert.equal(!!early, eligible);
            const request = early ?? worker.takeCommand(2);
            assert.equal(JSON.stringify(request), JSON.stringify({kind: 'command', command, sequence, vram}));
            assert.equal(worker.takeCommand(2), undefined);
        });
    });

    it('admits the next WebKit list after publishing the completed draw to shared VRAM', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const cpu = GeListMailbox.create(), worker = new GeListMailbox(cpu.buffer);
        Object_definePropertyTemporarilly(Atomics, 'waitAsync', {configurable: true,
            value: () => ({async: true, value: new Promise(() => {})})}, () => {
            void worker.listenForRendererWakeups(() => {});
        });
        const start = Memory.MAIN_OFFSET + 0x100;
        const target = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const vram = {translation: memory.vramTranslation, writes: []};
        let completeDraw!: () => void;
        const rendered = new Promise<void>(resolve => { completeDraw = resolve; });
        let admitted = false;
        const results: number[] = [];
        const publish = worker.publish.bind(worker);
        worker.publish = (sequence, result, failed) => {
            if (sequence === 2) results.push(result);
            publish(sequence, result, failed);
        };
        const processor = new GeListProcessor(memory, new GpuStats(), worker, () => {}, () => rendered, () => {}, true,
            translation => {
                assert.equal(Atomics.load(cpu.pendingVram, 1), 1);
                admitted = true;
                return worker.takeCommand(1, translation);
            });
        const gpu = processor.gpu;
        memory.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
        memory.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
        try {
            const first = gpu.listEnqueue(start, start, -1, null, false, 0x06000000);
            gpu.queueBatch(gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles));
            assert.equal(gpu.updateStallAddr(first, start + 8), 0);
            assert.ok(gpu.renderPending);
            cpu.enqueuePending = true;
            assert.ok(cpu.trySendCommand({kind: 'command', sequence: 2, command: {kind: 'enqueue', start, stall: start,
                callback: -1, head: false, sdk: 0x06000000, bytes: 0}, vram}, 1));
            await Promise.resolve();
            assert.equal(admitted, false);
            assert.equal(results.length, 0);
            memory.deferVramWrite(target, 64, 64, () => {});
            completeDraw();
            await rendered;
            await Promise.resolve();
            assert.ok(admitted);
            assert.equal(results.length, 1);
            assert.ok(results[0] >= 0 && results[0] !== first);
            assert.equal(worker.takeCommand(1), undefined);
        } finally {
            cpu.enqueuePending = false;
            completeDraw();
            processor.close();
        }
    });

    it('lets a blocked list enqueue reach the GE between render barriers', () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create(), worker = new GeListMailbox(mailbox.buffer);
        const local = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const processor = new GeListProcessor(memory, new GpuStats(), worker, () => {}, async () => {}, () => {});
        let resumed = 0;
        const port = {onmessage: null as MessagePort['onmessage'], onmessageerror: null, postMessage(request: GeListRequest) {
            if (request.kind !== 'command') return;
            Microtask.queue(() => { resumed++; });
            processor['resumeAfterDraw']();
            assert.equal(resumed, 0);
            worker.publish(request.sequence, 7);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, memory, error => { throw error; });
        try {
            assert.equal(client.listEnqueue(Memory.MAIN_OFFSET, 0, 0, null), 7);
            processor['resumeAfterDraw']();
            assert.equal(resumed, 1);
            port.postMessage = () => { throw new Error('closed port'); };
            let message = '';
            try { client.listEnqueue(Memory.MAIN_OFFSET, 0, 0, null); }
            catch (error) { message = (error as Error).message; }
            assert.equal(message, 'closed port');
            assert.equal(worker.enqueuePending, false);
        } finally {
            Microtask.execute();
            processor.close();
            client.close();
        }
    });

    it('resumes GE work after a render barrier before a queued CPU store can force a readback', async () => {
        const {memory} = createSharedMemory(undefined, 0x1000);
        const mailbox = GeListMailbox.create();
        const base = Memory.DEFAULT_FRAME_ADDRESS, list = Memory.MAIN_OFFSET + 0x100;
        const op = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        [op(GpuOpCodes.BASE, 0x80000), op(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7), op(GpuOpCodes.VADDR, 0x300),
            op(GpuOpCodes.FRAMEBUFWIDTH, 0x40008), op(GpuOpCodes.PSM, PixelFormat.RGBA_8888),
            op(GpuOpCodes.PRIM, PrimitiveType.Triangles << 16 | 3),
            op(GpuOpCodes.TRXSBP, 0x200), op(GpuOpCodes.TRXSBW, 0x80008), op(GpuOpCodes.TRXDBW, 0x40008),
            op(GpuOpCodes.TRXKICK, 1), op(GpuOpCodes.FINISH), op(GpuOpCodes.END)]
            .forEach((word, i) => memory.sw((list | 0x40000000) + 4 * i, word));
        memory.sw((Memory.MAIN_OFFSET | 0x40000000) + 0x200, 0x12345678);
        let downloads = 0;
        const processor = new GeListProcessor(memory, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
        }, async () => {
            memory.deferVramWrite(base + gePageSize, 64, 64, target => { if (target) downloads++; });
        }, () => {});
        try {
            processor.gpu.listEnqueue(list, 0, 0, null);
            assert.ok(processor.gpu.renderPending);
            // Drain the draw promise and its completion, without a port turn.
            await Promise.resolve();
            await Promise.resolve();
            processor.handle({kind: 'command', sequence: 1, vram: {translation: memory.vramTranslation, writes: []},
                command: {kind: 'accessVram', start: base + gePageSize, size: 4, writing: true}});
            assert.equal(mailbox.wait(1), 1);
            assert.equal(memory.lwu(base), 0x12345678);
            assert.equal(downloads, 0);
        } finally {
            processor.close();
        }
    });

    it('reads the visible movie rows once across workers and keeps GE padding resident', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
        }, async () => {}, () => {});
        let commands = 0, downloads = 0;
        const port = {onmessage: null as MessagePort['onmessage'], onmessageerror: null, postMessage(request: GeListRequest) {
            commands++;
            processor.handle(request);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const start = Memory.DEFAULT_FRAME_ADDRESS;
        const image = {width: 2, height: 3, data: new Uint8ClampedArray(24)};
        const canvas = {width: 2, height: 3, getContext: () => ({
            createImageData: () => image, putImageData() {},
        })} as unknown as OffscreenCanvas;
        const display = new PspDisplay(cpu, new InterruptManager(), canvas, null!);
        display.bufferWidth = 4;
        const red = () => image.data.filter((_, i) => i % 4 === 0).join();
        try {
            ge.deferVramWrite(start, 48, 16, bytes => {
                if (bytes) { bytes.fill(0x7b); downloads++; }
            });
            mailbox.pendingVram[0] = 1;
            for (let y = 0; y < 3; y++) {
                cpu.sw(start + y * 16, 11 + y);
                cpu.sw(start + y * 16 + 4, 21 + y);
            }
            const before = commands;
            display.update();
            assert.equal(commands - before, 1);
            assert.equal(downloads, 0);
            assert.equal(red(), '11,21,12,22,13,23');
            // Shift into the first formerly hidden pixel of each row.
            display.address += 4;
            display.update();
            assert.equal(downloads, 1);
            assert.equal(red(), '21,123,22,123,23,123');
        } finally {
            client.close();
            processor.close();
        }
    });

    it('transfers large VRAM write batches and keeps gaps between CPU writes on the GE', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
            if (data.kind === 'vramFlushed') port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data}));
        }, async () => {}, () => {});
        const packets: {writes: unknown; transfers: number}[] = [];
        const port = {
            onmessage: null as MessagePort['onmessage'], onmessageerror: null,
            postMessage(request: GeListRequest, options?: Transferable[] | StructuredSerializeOptions) {
                const transfer = Array.isArray(options) ? options : options?.transfer ?? [];
                const clone = structuredClone(request, {transfer});
                if (clone.kind === 'flushVram') packets.push({writes: clone.vram.writes, transfers: transfer.length});
                processor.handle(clone);
            },
            close() {},
        };
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        try {
            for (let index = 0; index < 40; index++) cpu.sb(base + index * 4, index + 1);
            ge.deferVramWrite(base, 160, 160, bytes => bytes?.fill(0x5a));
            await client.flushVram();
            assert.equal(packets[0].transfers, 1);
            const writes = packets[0].writes;
            if (!(writes instanceof Uint32Array)) throw new Error('Expected packed VRAM ranges');
            assert.equal(writes.length, 80);
            for (let index = 0; index < 40; index++) {
                assert.equal(writes[index * 2], base + index * 4);
                assert.equal(writes[index * 2 + 1], base + index * 4 + 1);
                assert.equal(ge.lbu(base + index * 4), index + 1);
                assert.equal(ge.lbu(base + index * 4 + 1), 0x5a);
            }

            cpu.sb(base + 1, 0x11);
            await client.flushVram();
            assert.equal(packets[1].transfers, 0);
            const smallBatch = packets[1].writes;
            if (!Array.isArray(smallBatch)) throw new Error('Expected a plain VRAM range array');
            assert.equal(smallBatch.length, 1);
            assert.equal(smallBatch[0].start, base + 1);
            assert.equal(smallBatch[0].end, base + 2);
            assert.equal(ge.lbu(base + 1), 0x11);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('converts CPU-written rows in place with one GE check per row and keeps the padding on the GPU', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
            if (data.kind === 'vramFlushed') port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data}));
        }, async () => {}, () => {});
        let commands = 0, downloads = 0;
        const port = {onmessage: null as MessagePort['onmessage'], onmessageerror: null, postMessage(request: GeListRequest) {
            commands++;
            processor.handle(request);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const produce = () => {
            ge.deferVramWrite(base, 96, 32, bytes => {
                if (bytes) { bytes.fill(0x7b); downloads++; }
            });
            mailbox.pendingVram[0] = 1;
        };
        try {
            produce();
            for (let y = 0; y < 3; y++) {
                for (let x = 0; x < 6; x++) cpu.sw(base + 32 * y + x * 4, 10 * y + x);
            }
            client.drawSync(SyncType.Peek); // Publish the CPU writes before the conversion.
            const before = commands;
            for (let y = 0; y < 3; y++) {
                for (let x = 0; x < 6; x++) {
                    const pixel = cpu.lwu(base + 32 * y + x * 4);
                    assert.equal(pixel, 10 * y + x);
                    cpu.sh(base + 16 * y + x * 2, pixel + 100);
                }
            }
            assert.equal(commands - before, 3);
            assert.equal(downloads, 0);
            assert.equal(cpu.lwu(base + 88), 0x7b7b7b7b);
            assert.equal(downloads, 1);
            assert.equal(cpu.lhu(base + 42), 125);
            await client.flushVram();
            produce();
            assert.equal(cpu.lwu(base + 64), 0x7b7b7b7b);
            assert.equal(downloads, 2);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('replaces resident bytes without downloading old pixels once drawing has finished', async () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const mailbox = GeListMailbox.create();
        const local = new PspGpu(cpu, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        let finish: GeListReply | undefined;
        const processor = new GeListProcessor(ge, new GpuStats(), mailbox, data => {
            if (data.kind === 'error') throw new Error(data.message);
            if (data.kind === 'interrupt') finish = data;
            if (data.kind === 'vramFlushed') port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data}));
        }, async () => {}, () => {});
        let commands = 0, downloads = 0, releases = 0;
        const port = {onmessage: null as MessagePort['onmessage'], onmessageerror: null, postMessage(request: GeListRequest) {
            commands++;
            processor.handle(request);
        }, close() {}};
        const client = new GeListClient(port, mailbox, local, cpu, error => { throw error; });
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const produce = () => {
            ge.deferVramWrite(base, 64, 64, target => {
                if (target) { downloads++; target.fill(0xc0); }
                releases++;
            });
            mailbox.pendingVram[0] = 1;
        };
        try {
            produce();
            for (let i = 0; i < 16; i++) cpu.sw(base + i * 4, i);
            assert.equal(commands, 1);
            assert.equal(downloads, 0);
            await client.flushVram();
            assert.equal(releases, 1);
            assert.equal(downloads, 0);
            assert.equal(ge.lwu(base + 60), 15);

            produce();
            cpu.sh(base + 2, 0x1234);
            const afterStore = commands;
            assert.equal(cpu.lhu(base + 2), 0x1234);
            assert.equal(commands, afterStore);
            assert.equal(downloads, 0);
            assert.equal(cpu.lwu(base), 0x1234c0c0);
            assert.equal(downloads, 1);

            // FINISH is visible to the guest before it returns from the callback.
            const start = Memory.MAIN_OFFSET + 0x100;
            cpu.sw(start | 0x40000000, GpuOpCodes.FINISH << 24);
            cpu.sw((start + 4) | 0x40000000, GpuOpCodes.END << 24);
            const callback = client.setCallback(new PspGpuCallback(null, 0, 0, start, 0));
            assert.ok(client.listEnqueue(start, 0, callback, null) >= 0);
            assert.equal(client.drawSync(SyncType.Peek), DisplayListStatus.Completed);
            assert.equal(processor.gpu.isIdle, false);
            produce();
            cpu.sw(base, 0x12345678);
            assert.equal(downloads, 1);

            // The queued list cannot start until FINISH returns. Publish all
            // bytes written in the callback before allowing it to resume.
            assert.ok(client.listEnqueue(start + 8, start + 8, 0, null) >= 0);
            cpu.sb(base + 4, 0x42);
            assert.equal(downloads, 1);
            assert.ok(finish);
            port.onmessage?.call(port as unknown as MessagePort, new MessageEvent('message', {data: finish}));
            assert.equal(ge.lwu(base), 0x12345678);
            assert.equal(ge.lbu(base + 4), 0x42);
            assert.equal(downloads, 1);
            cpu.sb(base + 5, 0x22);
            assert.equal(downloads, 2);
            assert.equal(ge.lwu(base + 4), 0xc0c02242);
        } finally {
            client.close();
            processor.close();
        }
    });

    it('keeps distinct WebGPU triangle pipelines for each cull, blend, write mask and depth state', () => {
        const pipelines = new Map<number | string, GPURenderPipeline>();
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipelines, device: {createRenderPipeline: () => ({})},
        });
        const alpha: GPUBlendComponent = {operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha'};
        const state: PipelineState = {
            topology: 'triangle-list', cullMode: 'none', writeMask: 7, depthWriteEnabled: false,
            depthCompare: 'always', stencilReadMask: 255, stencilWriteMask: 0,
        };
        const pipeline = () => commands['pipeline'](state);
        const distinct = new Set<GPURenderPipeline>();
        for (const cull of ['none', 'front', 'back'] as const) for (const blend of [undefined, alpha]) {
            for (const depth of ['never', 'always', 'greater-equal'] as const) for (const write of [true, false]) {
                for (const mask of [0, 7, 15]) {
                    Object.assign(state, {cullMode: cull, blend, depthCompare: depth, depthWriteEnabled: write, writeMask: mask});
                    const first = pipeline();
                    assert.equal(first, pipeline());
                    distinct.add(first);
                }
            }
        }
        assert.equal(distinct.size, 108);
        assert.ok([...pipelines.keys()].every(key => typeof key === 'number'));
        state.blend = {...alpha, dstFactor: 'one'};
        distinct.add(pipeline());
        state.blend = alpha;
        state.stencil = {passOp: 'replace'};
        distinct.add(pipeline());
        state.stencilWriteMask = 0xff;
        distinct.add(pipeline());
        state.stencil = undefined;
        state.topology = 'line-list';
        distinct.add(pipeline());
        assert.equal(distinct.size, 112);
    });

    it('caches additive and stencil pipelines with exact numeric keys', () => {
        const pipelines = new Map<number | string, GPURenderPipeline>();
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipelines, device: {createRenderPipeline: () => ({})},
        });
        const state: PipelineState = {
            topology: 'triangle-list', shader: 'litUntexturedStrip', cullMode: 'front', writeMask: 15,
            depthWriteEnabled: true, depthCompare: 'greater-equal', stencilReadMask: 255, stencilWriteMask: 255,
            stencil: {compare: 'greater-equal', failOp: 'decrement-wrap', depthFailOp: 'decrement-wrap', passOp: 'decrement-wrap'},
            blend: {operation: 'add', srcFactor: 'one-minus-constant', dstFactor: 'one-minus-constant'},
        };
        const pipeline = (changes?: Partial<PipelineState>) => commands['pipeline']({...state, ...changes});
        const base = pipeline();
        assert.equal(base, pipeline({stencil: {...state.stencil}, blend: {...state.blend}}));
        const variants: Partial<PipelineState>[] = [
            {topology: 'line-list'}, {shader: 'mesh'}, {cullMode: 'back'}, {writeMask: 14}, {depthWriteEnabled: false},
            {depthCompare: 'greater'}, {stencilReadMask: 254}, {stencilWriteMask: 254},
            {stencil: {...state.stencil, compare: 'greater'}}, {stencil: {...state.stencil, failOp: 'replace'}},
            {stencil: {...state.stencil, depthFailOp: 'replace'}}, {stencil: {...state.stencil, passOp: 'replace'}},
            {blend: {...state.blend, srcFactor: 'one'}}, {blend: {...state.blend, dstFactor: 'one'}},
            {stencil: undefined}, {blend: undefined},
        ];
        assert.equal(new Set([base, ...variants.map(pipeline)]).size, variants.length + 1);
        assert.ok([...pipelines.keys()].every(key => typeof key === 'number' && Number.isSafeInteger(key)));

        assert.equal(pipeline({stencil: {passOp: 'replace'}}),
            pipeline({stencil: {compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'replace'}}));
        assert.notEqual(base, pipeline({blend: {...state.blend, operation: 'reverse-subtract'}}));
        assert.notEqual(base, pipeline({stencilReadMask: 511}));
    });

    it('reuses the unblended WebGPU pipeline when blending only replaces the color', () => {
        const pipelines = new Map<number | string, GPURenderPipeline>();
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipelines, device: {createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor},
        });
        const replacement: GPUBlendComponent = {operation: 'add', srcFactor: 'one', dstFactor: 'zero'};
        const base: PipelineState = {
            topology: 'triangle-list', cullMode: 'back', writeMask: 15, depthWriteEnabled: true,
            depthCompare: 'greater', stencilReadMask: 255, stencilWriteMask: 255, stencil: {passOp: 'replace'},
        };
        for (const expandLines of [false, true]) {
            const state = {...base, expandLines};
            const replace = commands['pipeline']({...state, blend: replacement});
            const descriptor = replace as unknown as GPURenderPipelineDescriptor;
            assert.equal(Array.from(descriptor.fragment!.targets)[0]!.blend, undefined);
            assert.equal(replace, commands['pipeline']({...state, blend: {}}));
            assert.equal(replace, commands['pipeline'](state));
            assert.notEqual(replace, commands['pipeline']({...state, blend: {...replacement, dstFactor: 'one'}}));
            assert.notEqual(replace, commands['pipeline']({...state, blend: {...replacement, operation: 'reverse-subtract'}}));
            assert.notEqual(replace, commands['pipeline']({...state, stencilWriteMask: 0}));
        }
        assert.ok([...pipelines.keys()].some(key => typeof key === 'number'));
        assert.ok([...pipelines.keys()].some(key => typeof key === 'string'));
    });

    it('draws mesh and sprite families with the same general pipeline until Chrome has a specialization', async () => {
        const stats = new GpuStats();
        const requests: {descriptor: GPURenderPipelineDescriptor; resolve: (pipeline: GPURenderPipeline) => void;
            reject: (error: Error) => void}[] = [];
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            params: new DrawParameters(), stats, pipelines: new Map(), deferredBaseRequests: new Set(), deferBaseFamilies: true,
            device: {
                createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor,
                createRenderPipelineAsync: (descriptor: GPURenderPipelineDescriptor) =>
                    new Promise<GPURenderPipeline>((resolve, reject) => requests.push({descriptor, resolve, reject})),
            },
        });
        const state = new GpuState();
        const mesh = pipelineState(state, PrimitiveType.TriangleStrip, undefined, Effect.Triangle | Effect.Textured);
        const sprite = pipelineState(state, PrimitiveType.Sprites, undefined,
            Effect.Through | Effect.Sprite | Effect.Textured | Effect.SpritePlane);
        const draw = (value: PipelineState) => commands['pipeline'](value);
        const general = draw(mesh);
        const descriptor = general as unknown as GPURenderPipelineDescriptor;
        assert.equal(descriptor.fragment!.constants, undefined);
        assert.equal(draw(sprite), general);
        assert.notEqual(draw({...mesh, writeMask: 0}), general);
        stats.presentedFrames = 7;
        assert.equal(draw(mesh), general);
        assert.equal(requests.length, 0);

        stats.presentedFrames++;
        assert.equal(draw(mesh), general);
        assert.equal(draw(sprite), general);
        assert.equal(requests.length, 1);
        const compiled = requests[0].descriptor;
        assert.equal(compiled.fragment!.constants!.requiredEffects, Effect.Triangle | Effect.Textured);
        assert.equal(compiled.depthStencil?.depthCompare, descriptor.depthStencil?.depthCompare);
        requests[0].resolve(compiled as unknown as GPURenderPipeline);
        await Promise.resolve();
        await Promise.resolve();

        assert.equal(draw(mesh), compiled);
        assert.equal(draw(sprite), general);
        assert.equal(requests.length, 2);
        requests[1].reject(new Error('Pipeline creation failed'));
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(draw(sprite), general);
        assert.equal(requests.length, 2);
    });

    it('draws with the existing mesh pipeline while linear variants compile', async () => {
        const params = new DrawParameters();
        const requests: {descriptor: GPURenderPipelineDescriptor; resolve: (pipeline: GPURenderPipeline) => void;
            reject: (reason: Error) => void}[] = [];
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            params, pipelines: new Map(), linearMeshPipelines: [new Map(), new Map()],
            device: {
                createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor,
                createRenderPipelineAsync: (descriptor: GPURenderPipelineDescriptor) =>
                    new Promise<GPURenderPipeline>((resolve, reject) => requests.push({descriptor, resolve, reject})),
            },
        });
        const state = pipelineState(new GpuState(), PrimitiveType.TriangleStrip, undefined, Effect.Triangle | Effect.Textured);
        const pipeline = () => commands['pipeline'](state);
        const original = pipeline();
        params.int('filterMode', 1, 1);
        params.float('bias', 0, 0, 0, 1 / 16);
        assert.equal(pipeline(), original);
        assert.equal(requests.length, 0);

        params.float('bias', 0, 0, 0, 0);
        assert.equal(pipeline(), original);
        assert.equal(requests.length, 1);
        const withoutMipmaps = requests[0].descriptor;
        assert.equal(withoutMipmaps.fragment!.constants!.linearMeshSampling, 1);
        params.int('mip', 2);
        assert.equal(pipeline(), original);
        assert.equal(requests.length, 1);
        requests[0].resolve(withoutMipmaps as unknown as GPURenderPipeline);
        await Promise.resolve();
        await Promise.resolve();

        assert.equal(pipeline(), original);
        assert.equal(requests.length, 2);
        assert.equal(requests[1].descriptor.fragment!.constants!.linearMeshSampling, 2);
        requests[1].reject(new Error('Pipeline creation failed'));
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(pipeline(), original);
        assert.equal(requests.length, 2);
        params.int('mip', 0);
        assert.equal(pipeline(), withoutMipmaps);
    });

    it('specializes projected palette sprites on Chrome after the scene has warmed up', async () => {
        const stats = new GpuStats();
        const params = new DrawParameters();
        const frame = {ratio: 2};
        const module = {label: 'PSP GE'};
        const requested: GPURenderPipelineDescriptor[] = [];
        let complete!: (pipeline: GPURenderPipeline) => void;
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            frame, stats, params, module, pipelines: new Map(), specializedPipelines: new Map(), dynamicEffects: false,
            device: {
                createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor,
                createRenderPipelineAsync: (descriptor: GPURenderPipelineDescriptor) => {
                    requested.push(descriptor);
                    return new Promise<GPURenderPipeline>(resolve => { complete = resolve; });
                },
                pushErrorScope() {}, popErrorScope: async () => null,
            },
        });
        const state = pipelineState(new GpuState(), PrimitiveType.Sprites);
        const atlas = Effect.Projected | Effect.Sprite | Effect.Fog | Effect.Textured |
            Effect.Depth | Effect.ClampDepth | Effect.AtlasQuads;
        const draw = (effects = atlas) => {
            params.int('geometry', 0, 0, 0, effects);
            return commands['pipeline'](state);
        };
        stats.presentedFrames = 60;
        const fallback = draw();
        for (let i = 0; i < 40; i++) assert.equal(draw(), fallback);
        frame.ratio = 4;
        stats.presentedFrames = 59;
        for (let i = 0; i < 40; i++) assert.equal(draw(), fallback);
        assert.equal(requested.length, 0);

        stats.presentedFrames++;
        commands['compilingLinearMesh'] = true;
        for (let i = 0; i < 40; i++) assert.equal(draw(), fallback);
        assert.equal(requested.length, 0);
        commands['compilingLinearMesh'] = false;
        for (let i = 0; i < 40; i++) assert.equal(draw(), fallback);
        assert.equal(requested.length, 1);
        assert.equal(requested[0].fragment!.constants!.requiredEffects, atlas);
        assert.equal(requested[0].fragment!.constants!.effectMask, 0);
        assert.equal(requested[0].vertex.module, module);
        assert.equal(requested[0].fragment!.module, module);
        assert.equal(requested[0].depthStencil?.depthCompare, state.depthCompare);
        const pipeline = requested[0] as unknown as GPURenderPipeline;
        complete(pipeline);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(draw(), pipeline);
        assert.equal(draw(atlas | Effect.Feedback), fallback);
        assert.equal(draw(atlas & ~Effect.AtlasQuads), fallback);
        assert.equal(requested.length, 1);
    });

    it('specializes frequent WebKit lit meshes and through sprites asynchronously at 4x', async () => {
        const params = new DrawParameters();
        const requests: {descriptor: GPURenderPipelineDescriptor; resolve: (pipeline: GPURenderPipeline) => void;
            reject: (reason: Error) => void}[] = [];
        const module = {}, litModule = {}, repeatModule = {};
        const frame = {ratio: 2};
        const stats = new GpuStats();
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            params, frame, stats, module, dynamicEffects: true, pipelines: new Map(), specializedPipelines: new Map(),
            device: {
                createShaderModule: (descriptor: GPUShaderModuleDescriptor) =>
                    descriptor.label === 'PSP GE lit xBRZ repeat' ? repeatModule : litModule,
                createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor,
                createRenderPipelineAsync: (descriptor: GPURenderPipelineDescriptor) =>
                    new Promise<GPURenderPipeline>((resolve, reject) => requests.push({descriptor, resolve, reject})),
                pushErrorScope() {}, popErrorScope: async () => null,
            },
        });
        const state = pipelineState(new GpuState(), PrimitiveType.TriangleStrip);
        const plain = Effect.Triangle | Effect.Textured | Effect.Lighting | Effect.Fog | Effect.Dither | Effect.Depth;
        const strip = plain | Effect.CullStrip | Effect.ClampDepth;
        const draw = (effects: number, renderState = state) => {
            params.int('geometry', 0, 0, 0, effects);
            return commands['pipeline'](renderState);
        };
        const original = draw(plain);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(plain), original);
        assert.equal(requests.length, 0);
        frame.ratio = 4;
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(plain), original);
        assert.equal(requests.length, 1);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(strip), original);
        assert.equal(requests.length, 1);
        const plainPipeline = requests[0].descriptor;
        assert.equal(plainPipeline.vertex.module, litModule);
        assert.equal(plainPipeline.fragment!.module, litModule);
        assert.equal(plainPipeline.fragment!.constants!.requiredEffects, plain);
        assert.equal(plainPipeline.fragment!.constants!.effectMask, 0);
        requests[0].resolve(plainPipeline as unknown as GPURenderPipeline);
        await new Promise(resolve => setTimeout(resolve, 0));

        assert.equal(draw(plain), plainPipeline);
        assert.equal(draw(plain | Effect.Projection), original);
        assert.notEqual(draw(plain, {...state, depthCompare: 'greater-equal'}), plainPipeline);
        assert.equal(draw(strip), original);
        assert.equal(requests.length, 2);
        assert.equal(requests[1].descriptor.fragment!.constants!.requiredEffects, strip);
        requests[1].reject(new Error('Pipeline creation failed'));
        await new Promise(resolve => setTimeout(resolve, 0));
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(strip), original);
        assert.equal(requests.length, 2);

        const textured = plain & ~Effect.Dither;
        const texturedStrip = strip & ~Effect.Dither;
        for (const [index, effects] of [textured, texturedStrip].entries()) {
            for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(effects), original);
            assert.equal(requests.length, index + 3);
            const descriptor = requests[index + 2].descriptor;
            assert.equal(descriptor.fragment!.constants!.requiredEffects, effects);
            assert.equal(descriptor.fragment!.constants!.effectMask, 0);
            requests[index + 2].resolve(descriptor as unknown as GPURenderPipeline);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(draw(effects), descriptor);
        }

        const magnified = textured | Effect.Magnify;
        const magnifiedClamped = magnified | Effect.ClampDepth;
        const magnifiedStrip = magnifiedClamped | Effect.CullStrip;
        const untexturedStrip = texturedStrip & ~Effect.Textured;
        const afterWarmup = [magnifiedStrip, magnifiedClamped, untexturedStrip, magnified];
        stats.presentedFrames = 29;
        for (const effects of afterWarmup) {
            for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(effects), original);
        }
        assert.equal(requests.length, 4);

        stats.presentedFrames++;
        for (const [index, effects] of afterWarmup.entries()) {
            for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(effects), original);
            assert.equal(requests.length, index + 5);
            const descriptor = requests[index + 4].descriptor;
            assert.equal(descriptor.fragment!.constants!.requiredEffects, effects);
            assert.equal(descriptor.fragment!.constants!.effectMask, 0);
            requests[index + 4].resolve(descriptor as unknown as GPURenderPipeline);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(draw(effects), descriptor);
            assert.equal(draw(effects | Effect.Projection), original);
        }

        const generalStrip = draw(magnifiedStrip);
        params.int('filterMode', 1, 1);
        params.int('mipRects', 0, 512, 256, 128);
        params.float('mipScales', 256, 128, 0, 4);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(magnifiedStrip), original);
        assert.equal(requests.length, 9);
        const repeatingSampler = requests[8].descriptor;
        assert.equal(repeatingSampler.vertex.module, litModule);
        assert.equal(repeatingSampler.fragment!.module, repeatModule);
        assert.equal(repeatingSampler.fragment!.constants!.requiredEffects, magnifiedStrip);
        requests[8].resolve(repeatingSampler as unknown as GPURenderPipeline);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(draw(magnifiedStrip), repeatingSampler);

        params.int('filterMode', 1, 1, 0, 1);
        assert.equal(draw(magnifiedStrip), generalStrip);
        params.int('filterMode', 1, 0);
        assert.equal(draw(magnifiedStrip), generalStrip);
        params.int('filterMode', 1, 1);
        params.int('mip', 1);
        assert.equal(draw(magnifiedStrip), generalStrip);
        params.int('mip', 0);
        params.int('mipRects', 0, 512, 256, 127);
        assert.equal(draw(magnifiedStrip), generalStrip);
        params.int('mipRects', 0, 512, 256, 128);
        params.float('mipScales', 256, 128, 0, 2);
        assert.equal(draw(magnifiedStrip), generalStrip);
        assert.equal(requests.length, 9);

        const solidSprite = Effect.Through | Effect.Sprite | Effect.ClampDepth;
        const linearSprite = solidSprite | Effect.Textured | Effect.SpritePlane;
        stats.presentedFrames = 29;
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(solidSprite), original);
        assert.equal(requests.length, 9);

        stats.presentedFrames++;
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(solidSprite), original);
        assert.equal(requests.length, 10);
        const solid = requests[9].descriptor;
        assert.equal(solid.fragment!.constants!.requiredEffects, solidSprite);
        assert.equal(solid.fragment!.constants!.effectMask, 0);
        requests[9].resolve(solid as unknown as GPURenderPipeline);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(draw(solidSprite), solid);
        assert.equal(draw(solidSprite | Effect.Depth), original);

        params.int('mip', 1);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(linearSprite), original);
        assert.equal(requests.length, 10);
        params.int('mip', 0);
        params.int('filterMode', 1, 0);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(linearSprite), original);
        assert.equal(requests.length, 10);
        params.int('filterMode', 1, 1);
        params.float('bias', 0, 0, 0.125, 0);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(linearSprite), original);
        assert.equal(requests.length, 10);
        params.float('bias', 0, 0, 0, 0);
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(linearSprite), original);
        assert.equal(requests.length, 11);
        const linear = requests[10].descriptor;
        for (const stage of [linear.vertex, linear.fragment!]) {
            assert.equal(stage.constants!.linearMeshSampling, 1);
            assert.equal(stage.constants!.requiredEffects, linearSprite);
            assert.equal(stage.constants!.effectMask, 0);
        }
        requests[10].resolve(linear as unknown as GPURenderPipeline);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(draw(linearSprite), linear);
        assert.equal(draw(linearSprite | Effect.Magnify), original);
        params.int('filterMode', 0, 0);
        assert.equal(draw(linearSprite), original);

        const projectedAtlas = Effect.Projected | Effect.Sprite | Effect.Fog | Effect.Textured |
            Effect.Depth | Effect.ClampDepth | Effect.AtlasQuads;
        stats.presentedFrames = 29;
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(projectedAtlas), original);
        assert.equal(requests.length, 11);
        stats.presentedFrames++;
        for (let drawCount = 0; drawCount < 40; drawCount++) assert.equal(draw(projectedAtlas), original);
        assert.equal(requests.length, 12);
        const {descriptor: atlas, resolve} = requests[11];
        for (const stage of [atlas.vertex, atlas.fragment!]) {
            assert.equal(stage.constants!.requiredEffects, projectedAtlas);
            assert.equal(stage.constants!.effectMask, 0);
        }
        resolve(atlas as unknown as GPURenderPipeline);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(draw(projectedAtlas), atlas);
        assert.equal(draw(projectedAtlas | Effect.Feedback), original);
        assert.equal(draw(projectedAtlas & ~Effect.AtlasQuads), original);
    });

    it('specializes textured meshes and through sprites without sharing pipelines with unsupported GE effects', () => {
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipelines: new Map(), device: {createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor},
        });
        const state = new GpuState();
        const mesh = Effect.Triangle | Effect.Textured | Effect.Depth | Effect.CullStrip | Effect.Magnify;
        const alpha: GPUBlendComponent = {operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha'};
        for (const blend of [alpha, {...alpha, dstFactor: 'one'} as GPUBlendComponent]) {
            const pipeline = (effects: number) => commands['pipeline'](
                pipelineState(state, PrimitiveType.TriangleStrip, blend, effects)) as unknown as GPURenderPipelineDescriptor;
            const full = pipeline(0);
            const fast = pipeline(mesh);
            assert.notEqual(fast, full);
            assert.equal(pipeline(mesh | Effect.Lighting | Effect.Fog | Effect.Dither), fast);
            const mask = fast.fragment!.constants!.effectMask;
            assert.equal(mask & mesh, mesh);
            assert.equal(mask & Effect.Dither, Effect.Dither);
            assert.equal(mask, fast.vertex.constants!.effectMask);
            assert.equal(fast.vertex.constants!.requiredEffects, Effect.Triangle | Effect.Textured);
            assert.equal(fast.fragment!.constants!.requiredEffects, fast.vertex.constants!.requiredEffects);
            assert.equal(pipeline(mesh | Effect.Projection), fast);
            for (const bit of [Effect.TexturePlane, Effect.Through, Effect.Feedback, Effect.StripUV]) {
                assert.equal(mask & bit, 0);
                assert.equal(pipeline(mesh | bit), full);
            }
            const litDithered = Effect.Triangle | Effect.Textured | Effect.Lighting | Effect.Fog | Effect.Dither | Effect.Depth;
            const litStrip = litDithered | Effect.CullStrip | Effect.ClampDepth;
            const litMagnified = litDithered | Effect.Magnify;
            const strip = pipeline(litStrip), magnified = pipeline(litMagnified);
            assert.notEqual(strip, fast);
            assert.notEqual(magnified, fast);
            assert.notEqual(strip, magnified);
            assert.equal(pipeline(litStrip), strip);
            assert.equal(pipeline(litMagnified | Effect.Projection), fast);
            for (const [descriptor, effects] of [[strip, litStrip], [magnified, litMagnified]] as const) {
                assert.equal(descriptor.vertex.constants!.effectMask, 0);
                assert.equal(descriptor.fragment!.constants!.effectMask, 0);
                assert.equal(descriptor.vertex.constants!.requiredEffects, effects);
                assert.equal(descriptor.fragment!.constants!.requiredEffects, effects);
            }
            const sprite = Effect.Sprite | Effect.Through | Effect.Textured | Effect.SpritePlane;
            const pass = pipeline(sprite);
            assert.notEqual(pass, full);
            assert.notEqual(pass, fast);
            assert.equal(pipeline(sprite | Effect.ScaledSprite | Effect.ClampDepth | Effect.Magnify), pass);
            assert.equal(pass.vertex.constants!.requiredEffects, sprite);
            assert.equal(pass.fragment!.constants!.requiredEffects, sprite);
            for (const bit of [Effect.Sprite, Effect.Through, Effect.Textured, Effect.SpritePlane,
                Effect.Feedback, Effect.MaskedSprite, Effect.Projected, Effect.Dither]) {
                assert.equal(pipeline(sprite ^ bit), full);
            }
        }
    });

    it('specializes untextured lit meshes with fog while preserving their depth and culling effects', () => {
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipelines: new Map(), device: {createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => descriptor},
        });
        const state = new GpuState();
        const mesh = Effect.Triangle | Effect.Lighting | Effect.Fog | Effect.Depth | Effect.ClampDepth;
        const strip = mesh | Effect.CullStrip;
        const pipeline = (effects: number) => commands['pipeline'](
            pipelineState(state, PrimitiveType.TriangleStrip, undefined, effects)) as unknown as GPURenderPipelineDescriptor;
        const plain = pipeline(mesh), culled = pipeline(strip);
        assert.notEqual(plain, culled);
        for (const [descriptor, effects] of [[plain, mesh], [culled, strip]] as const) {
            assert.equal(descriptor.vertex.constants!.effectMask, 0);
            assert.equal(descriptor.fragment!.constants!.effectMask, 0);
            assert.equal(descriptor.vertex.constants!.requiredEffects, effects);
            assert.equal(descriptor.fragment!.constants!.requiredEffects, effects);
            assert.equal(pipeline(effects), descriptor);
        }
        assert.equal(pipeline(mesh | Effect.Feedback), pipeline(0));
        assert.equal(pipeline(mesh & ~Effect.ClampDepth), pipeline(0));
        assert.notEqual(pipeline(mesh | Effect.Textured), plain);
    });

    it('uploads each geometry range once across uniform wraps and starts over on a new list', () => {
        const writes: string[] = [];
        const geometry = {}, stats = new GpuStats(), params = new DrawParameters();
        params.int('weights', 1);
        const stride = (params.words.byteLength + 255) & ~255;
        const pass = {
            end() {}, setIndexBuffer() {}, setPipeline() {}, setScissorRect() {},
            setStencilReference() {}, setBindGroup() {}, drawIndexed() {},
        };
        const device = {
            queue: {
                submit() {},
                writeBuffer(target: object, dest: number, data: Uint8Array, src: number, length: number) {
                    if (target === geometry) writes.push([dest, src, length, data[src]].join());
                },
            },
            createCommandEncoder: () => ({beginRenderPass: () => pass, finish() {}}),
        };
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            device, geometry, params, stats, bytes: new Uint8Array(64), scaler: {finish() {}},
            uniformBindingOffset: new Uint32Array(1),
            uniforms: {size: stride}, uniformData: new Uint32Array(stride / 4), pipeline: () => ({}),
        });
        const frame = {} as Framebuffer;
        const draw = () => commands.draw({topology: 'triangle-list'} as PipelineState,
            {x: 0, y: 0, width: 480, height: 272}, 0, 3, 0);
        commands.begin(frame);
        commands['append'](new Uint8Array([10, 11, 12]));
        draw();
        draw(); // Splits the encoder, keeping the geometry and its offsets.
        commands['append'](new Uint8Array([20, 21, 22, 23, 24]));
        draw();
        commands.submit();
        commands.begin(frame);
        commands['append'](new Uint8Array([30]));
        draw();
        commands.submit();
        assert.equal(writes.join(';'), '0,0,4,10;4,4,8,20;0,0,4,30');
        assert.equal(stats.webgpuUploadBytes, 16 + 4 * stride);
    });

    it('appends vertex bytes and index words using their existing views', () => {
        const bytes = new Uint8Array(24), geometryWords = new Uint32Array(bytes.buffer);
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {bytes, geometryWords, byteOffset: 0});
        const vertices = Uint8Array.of(9, 1, 2, 3, 9).subarray(1, 4);
        const indices = Uint32Array.of(9, 0x87654321, 0xfedcba98, 9).subarray(1, 3);
        const planes = Int32Array.of(-2, 0x01234567);
        const writes: ArrayLike<number>[] = [];
        const setBytes = bytes.set.bind(bytes), setWords = geometryWords.set.bind(geometryWords);
        bytes.set = (source, offset) => { writes.push(source); setBytes(source, offset); };
        geometryWords.set = (source, offset) => { writes.push(source); setWords(source, offset); };
        assert.equal(commands['append'](vertices), 0);
        assert.equal(commands['append'](indices), 4);
        assert.equal(commands['append'](planes), 12);
        assert.ok(writes[0] === vertices);
        assert.ok(writes[1] === indices);
        assert.equal(bytes.subarray(0, 4).join(), '1,2,3,0');
        assert.equal(geometryWords.subarray(1, 3).join(), indices.join());
        assert.equal(new Int32Array(bytes.buffer, 12, 2).join(), planes.join());
    });

    it('uploads large geometry and uniforms together before filters and draws', () => {
        const geometry = {}, uniforms = {}, stats = new GpuStats();
        const geometryBytes = 4 * 1024 * 1024, priorBytes = 4, uniformBytes = 256;
        const geometryData = new Uint8Array(priorBytes + geometryBytes);
        geometryData[0] = 0xff;
        geometryData[priorBytes] = 0x12;
        geometryData[geometryData.length - 1] = 0x34;
        const uniformData = new Uint32Array(uniformBytes / 4);
        uniformData[0] = 0x56789abc;
        const stagingData = new ArrayBuffer(geometryBytes + uniformBytes);
        const calls: string[] = [];
        let failMapping = false;
        const staging = {
            getMappedRange() {
                if (failMapping) throw new RangeError();
                return stagingData;
            },
            unmap() { calls.push('unmap'); },
            destroy() { calls.push('destroy'); },
        };
        const device = {
            limits: {maxBufferSize: stagingData.byteLength},
            createBuffer({size, mappedAtCreation}: GPUBufferDescriptor) {
                assert.equal(size, stagingData.byteLength);
                assert.ok(mappedAtCreation);
                return staging;
            },
            createCommandEncoder() {
                return {
                    copyBufferToBuffer(source: unknown, from: number, destination: unknown, to: number, size: number) {
                        assert.equal(source, staging);
                        assert.ok(destination === geometry || destination === uniforms);
                        calls.push([destination === geometry ? 'geometry' : 'uniforms', from, to, size].join());
                    },
                    finish() { return 'copy'; },
                };
            },
            queue: {
                writeBuffer(target: unknown) { calls.push(target === geometry ? 'write geometry' : 'write uniforms'); },
                submit(buffers: string[]) { calls.push(buffers.join()); },
            },
        };
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            device, geometry, uniforms, stats, uniformData, bytes: geometryData,
            encoder: {finish: () => 'draw'}, scaler: {finish: () => 'filter'},
            byteOffset: geometryData.byteLength, uploadedBytes: priorBytes, uniformOffset: uniformBytes,
        });
        commands.submit();
        const staged = new Uint8Array(stagingData);
        assert.equal(staged[0], 0x12);
        assert.equal(staged[geometryBytes - 1], 0x34);
        assert.equal(new Uint32Array(stagingData)[geometryBytes / 4], uniformData[0]);
        assert.equal(calls.join(';'),
            `unmap;geometry,0,4,${geometryBytes};uniforms,${geometryBytes},0,256;copy,filter,draw;destroy`);
        assert.equal(stats.webgpuUploadBytes, geometryBytes + uniformBytes);
        calls.length = 0;
        commands.submit();
        assert.equal(calls.join(';'), 'write uniforms;filter,draw');

        calls.length = 0;
        commands['uploadedBytes'] = priorBytes;
        failMapping = true;
        commands.submit();
        assert.equal(calls.join(';'), 'destroy;write geometry;write uniforms;filter,draw');

        calls.length = 0;
        commands['uploadedBytes'] = priorBytes;
        failMapping = false;
        Object.defineProperty(commands, 'webKit', {value: true});
        commands.submit();
        assert.equal(calls.join(';'), 'write geometry;write uniforms;filter,draw');
    });

    it('reuses staging buffers only after remapping and releases failed or pending mappings', async () => {
        const size = 320 * 1024;
        const allocations: Array<{id: number; mapped: boolean; destroys: number}> = [];
        const mappings: Array<{resolve: () => void; reject: () => void}> = [];
        const uploads: string[] = [];
        const device = {
            limits: {maxBufferSize: 8 * 1024 * 1024},
            createBuffer({size: capacity, mappedAtCreation}: GPUBufferDescriptor) {
                const bytes = new ArrayBuffer(capacity);
                const buffer = {
                    id: allocations.length, size: capacity, mapped: !!mappedAtCreation, destroys: 0,
                    getMappedRange() { assert.ok(buffer.mapped); return bytes; },
                    unmap() { buffer.mapped = false; },
                    mapAsync() {
                        assert.ok(!buffer.mapped);
                        return new Promise<void>((resolve, reject) => mappings.push({
                            resolve: () => { buffer.mapped = true; resolve(); }, reject: () => reject(new Error('Remap failed')),
                        }));
                    },
                    destroy() { buffer.destroys++; },
                    firstByte() { return new Uint8Array(bytes)[0]; },
                };
                allocations.push(buffer);
                return buffer;
            },
            createCommandEncoder() {
                return {
                    copyBufferToBuffer(source: {id: number; mapped: boolean; firstByte(): number}) {
                        assert.ok(!source.mapped);
                        uploads.push([source.id, source.firstByte()].join());
                    },
                    finish() {},
                };
            },
            queue: {submit() {}},
        };
        const stats = new GpuStats();
        stats.webgpuBufferCount = 3;
        const disposable = {destroy() {}};
        const frame = {} as Framebuffer;
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            device, geometry: disposable, uniforms: disposable, constants: disposable, placeholder: disposable,
            stats, bytes: new Uint8Array(size), scaler: {finish() {}},
        });
        const data = new Uint8Array(size);
        const submit = (value: number) => {
            commands.begin(frame);
            data[0] = value;
            commands['append'](data);
            commands.submit();
        };
        submit(1);
        submit(2);
        assert.equal(allocations.length, 2);
        assert.equal(mappings.length, 2);
        assert.equal(stats.webgpuBufferCount, 5);
        mappings[0].resolve();
        mappings[1].reject();
        await Promise.resolve();
        assert.equal(allocations[1].destroys, 1);
        assert.equal(stats.webgpuBufferCount, 4);
        submit(3);
        assert.equal(uploads.join(';'), '0,1;1,2;0,3');
        assert.equal(allocations.length, 2);
        commands.dispose();
        mappings[2].reject();
        await Promise.resolve();
        assert.equal(allocations.map(buffer => buffer.destroys).join(), '1,1');
        assert.equal(stats.webgpuBufferCount, 0);
    });

    it('packs unlit, environment-mapped and skinned uniforms while reusing pass bindings', () => {
        const calls: string[] = [];
        const offsets: number[] = [];
        const uniformBindingOffset = new Uint32Array(1);
        const pass = {
            end: () => calls.push('end'),
            setIndexBuffer: () => calls.push('indices'),
            setPipeline: () => calls.push('pipeline'),
            setScissorRect: () => calls.push('scissor'),
            setStencilReference: () => calls.push('stencil'),
            setBlendConstant: () => calls.push('blend'),
            setBindGroup: (index: number, _group: unknown, dynamic?: Uint32Array, start?: number, length?: number) => {
                calls.push(index === 0 ? 'uniforms' : 'image');
                if (index === 0) {
                    assert.ok(dynamic === uniformBindingOffset, 'Reuses the typed uniform offset view');
                    assert.equal(start, 0);
                    assert.equal(length, 1);
                    offsets.push(dynamic![0]);
                }
            },
            drawIndexed: () => calls.push('draw'),
        };
        const pipeline = {};
        const commands: Commands = Object.assign(Object.create(Commands.prototype), {
            pipeline: () => pipeline, geometry: {}, group: {}, image: {},
            encoder: {beginRenderPass: () => pass}, frame: {pass: {}},
            params: new DrawParameters(), indexStart: 0, uniformOffset: 0, uniformBindingOffset,
            uniforms: {size: 65536}, uniformData: new Uint32Array(65536 / 4),
        });
        const state: PipelineState = {
            topology: 'triangle-list', cullMode: 'none', writeMask: 7, depthWriteEnabled: false,
            depthCompare: 'always', stencilReadMask: 255, stencilWriteMask: 0,
        };
        const rect = {x: 0, y: 0, width: 480, height: 272};
        commands.draw(state, rect, 0, 3, 42, 0x112233);
        commands.params.int('geometry', 0, 0, 0, Effect.Environment);
        commands.draw(state, {...rect}, 3, 3, 42, 0x112233);
        commands.params.int('weights', 1);
        commands.draw(state, {...rect, x: 1}, 6, 3, 43, 0x112233);
        commands['endPass']();
        commands.draw(state, {...rect, x: 1}, 9, 3, 43, 0x112233);
        assert.equal(calls.join(','),
            'indices,pipeline,scissor,stencil,blend,uniforms,image,draw,uniforms,draw,' +
            'scissor,stencil,uniforms,draw,end,indices,pipeline,scissor,stencil,blend,uniforms,image,draw');
        const full = commands.params.words.byteLength;
        const align = (bytes: number) => (bytes + 255) & ~255;
        const base = align(full - 8 * 64 - 4 * 96);
        const lit = align(full - 8 * 64 - 3 * 96);
        assert.equal(offsets.join(), [0, base, base + lit, base + lit + align(full)].join());
    });

    it('prepares only enabled lights and disabled lights selected for environment mapping', () => {
        const state = new GpuState(), data = state.data, op = GpuOpCodes;
        const uploaded = new Map<number, number[]>();
        const params = new DrawParameters();
        const write = params.float.bind(params);
        params.float = (field, x, y = 0, z = 0, w = 0, index = 0) => {
            if (field === 'lights') uploaded.set(index, [x, y, z, w]);
            write(field, x, y, z, w, index);
        };
        const driver: WebGpuPspDrawDriver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            state, commands: {params}, worldMatrix: mat4.create(), viewMatrix: mat4.create(),
            carriedNormal: new Float32Array(3),
        });
        const format = new VertexInfo();
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[op.LXP0] = float24(3);
        data[op.LXP2] = float24(5);
        data[op.LIGHTTYPE2] = 0x101;
        data[op.LIGHTENABLE0] = 1;
        const full = params.words.byteLength;
        const packed = (effects: number) => {
            params.int('geometry', 0, 0, 0, effects);
            return params.packedWords(Effect.Lighting, Effect.Environment).byteLength;
        };
        driver['vertexEffects'](format, Effect.Lighting);
        assert.equal(uploaded.size, 6);
        assert.equal(uploaded.get(0)?.[0], 3);
        assert.equal(uploaded.has(12), false);
        assert.equal(packed(Effect.Lighting), full - 8 * 64 - 3 * 96);

        uploaded.clear();
        data[op.LIGHTENABLE0] = 0;
        driver['vertexEffects'](format, Effect.Lighting);
        assert.equal(uploaded.size, 0);
        assert.equal(packed(Effect.Lighting), full - 8 * 64 - 4 * 96);

        data[op.TEXTURE_ENV_MAP_MATRIX] = 2 | (2 << 8);
        driver['vertexEffects'](format, Effect.Lighting | Effect.Environment);
        assert.equal(uploaded.size, 6);
        assert.equal(uploaded.has(0), false);
        assert.equal(uploaded.get(12)?.join(), '5,0,0,1');
        assert.equal(uploaded.get(16)?.[3], 1);
        assert.equal(packed(Effect.Lighting | Effect.Environment), full - 8 * 64 - 96);
    });

    it('reuses unchanged bounding transforms while testing the current vertices', () => {
        const bounds = new GpuBoundingBox(), state = new GpuState(), data = state.data;
        const op = GpuOpCodes, float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        data[op.OFFSETX] = 1808 * 16;
        data[op.OFFSETY] = 1912 * 16;
        data[op.SCISSOR2] = data[op.REGION2] = 479 | (271 << 10);
        data[op.VIEWPORTX2] = data[op.VIEWPORTY2] = float24(2048);
        data[op.VIEWPORTX1] = float24(240);
        data[op.VIEWPORTY1] = float24(136);
        data[op.VERTEXTYPE] = NumericEnum.Float << 7;
        state.projectionMatrix.set(mat4.create());
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        const format = new VertexInfo().setState(state);
        const vertices = new Float32Array(24);
        const view = new DataView(vertices.buffer);
        const visible = () => bounds.isVisible(state, format, view, 8);
        let products = 0;
        const multiply = mat4.multiply;
        Object_definePropertyTemporarilly(mat4, 'multiply', {value: (...args: Parameters<typeof multiply>) => {
            products++;
            return multiply(...args);
        }}, () => {
            assert.ok(visible());
            for (let i = 0; i < vertices.length; i += 3) vertices[i] = 2;
            assert.ok(!visible());
            assert.equal(products, 2);
            state.worldMatrix[9] = -2;
            assert.ok(visible());
            assert.equal(products, 3);
            state.viewMatrix[9] = 2;
            assert.ok(!visible());
            assert.equal(products, 5);
            state.projectionMatrix[0] = 1/4;
            assert.ok(visible());
            assert.equal(products, 7);
        });
    });

    it('restores a stalled display list after testing its bounding box', () => {
        const createGpu = () => {
            const memory = createMemory(0x1000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.register();
            const bindings = new StateBindings(gpu, {display});
            return {memory, gpu, bindings};
        };
        const original = createGpu();
        const restored = createGpu();
        try {
            const {memory, gpu, bindings} = original;
            const list = Memory.MAIN_OFFSET + 0x100;
            const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
            const commands = [
                command(GpuOpCodes.BASE, 0x80000),
                command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
                command(GpuOpCodes.VADDR, 0x200),
                command(GpuOpCodes.BOUNDINGBOX, 8),
                command(GpuOpCodes.BJUMP, 0x118),
                command(GpuOpCodes.TEXTUREMAPENABLE, 1),
                command(GpuOpCodes.FINISH),
                command(GpuOpCodes.END),
            ];
            commands.forEach((value, i) => memory.sw((list | 0x40000000) + i * 4, value));
            const id = gpu.listEnqueue(list, list + 16, 0, Stream.INVALID);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Stalling);
            assert.equal(gpu.state.data[GpuOpCodes.TEXTUREMAPENABLE], 0);

            const bytes = encodeState(gpu, bindings, 'bbox', 0, false);
            decodeState(bytes, restored.bindings, 'bbox').restore();
            assert.equal(restored.gpu.updateStallAddr(id, 0), 0);
            assert.equal(restored.gpu.state.data[GpuOpCodes.TEXTUREMAPENABLE], 1);
        } finally {
            original.gpu.unregister();
            restored.gpu.unregister();
        }
    });

    it('uses translated VRAM vertices and indices to test bounding boxes', () => {
        for (const indexed of [false, true]) {
            for (const visible of [false, true]) {
                const {memory} = createSharedMemory(undefined, 0x2000);
                const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
                const op = GpuOpCodes, list = Memory.MAIN_OFFSET + 0x100;
                const mirror = Memory.DEFAULT_FRAME_ADDRESS + 3 * Memory.EDRAM_SIZE;
                const vertices = mirror + 24, indices = mirror + 0x11e;
                const positions = new Float32Array(indexed ? 27 : 24);
                for (let i = indexed ? 3 : 0; i < positions.length; i += 3) positions[i] = visible ? 0 : 2;
                memory.writeUint8Array(vertices, new Uint8Array(positions.buffer));
                if (indexed) memory.writeUint8Array(indices, new Uint8Array(Uint16Array.of(1, 2, 3, 4, 5, 6, 7, 8).buffer));
                const {state} = gpu;
                state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
                state.viewMatrix.set(state.worldMatrix);
                state.projectionMatrix.set(mat4.create());
                const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
                const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
                const program = [
                    command(op.BASE, 0x40000), command(op.VADDR, vertices & 0xffffff), command(op.IADDR, indices & 0xffffff),
                    command(op.VERTEXTYPE, (NumericEnum.Float << 7) | (indexed ? IndexEnum.Short << 11 : 0)),
                    command(op.VIEWPORTX1, float24(240)), command(op.VIEWPORTY1, float24(136)),
                    command(op.VIEWPORTX2, float24(2048)), command(op.VIEWPORTY2, float24(2048)),
                    command(op.OFFSETX, (2048 - 240) * 16), command(op.OFFSETY, (2048 - 136) * 16),
                    command(op.REGION2, 479 | (271 << 10)), command(op.SCISSOR2, 479 | (271 << 10)),
                    command(op.BOUNDINGBOX, 8), command(op.BASE, 0x80000),
                ];
                const end = list + (program.length + 2) * 4;
                program.push(command(op.BJUMP, end & 0xffffff), command(op.TEXTUREMAPENABLE, 1), command(op.END));
                program.forEach((value, i) => memory.sw((list + i * 4) | 0x40000000, value));
                gpu.register();
                try {
                    gpu.listEnqueue(list, 0, 0, Stream.INVALID);
                    Microtask.execute();
                    assert.equal(!!state.data[op.TEXTUREMAPENABLE], visible);
                } finally {
                    gpu.unregister();
                }
            }
        }
    });

    it('publishes the worker fence and merges VRAM without overwriting newer CPU stores', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const shared = GeWorkerMemory.create();
        const worker = new GeWorkerMemory(shared.buffer);
        const guest = memory.getPointerU8Array(address, Memory.EDRAM_SIZE);
        guest.fill(0x10, 0, vramPageSize * 2);
        shared.input.set(guest);

        worker.changed[0] = worker.changed[1] = 1;
        worker.output.fill(0x20, 0, vramPageSize * 2);
        memory.sb(address + 1, 0x10); // An explicit store of the original byte still wins.
        memory.sb(address + 3, 0x30);
        guest[4] = 0x40; // Some host modules write into a direct VRAM view.
        assert.equal(Atomics.load(shared.status, GeResult.Sequence), 0);
        worker.publish(1);
        assert.equal(Atomics.load(shared.status, GeResult.Sequence), 1);
        shared.applyOutput(memory);
        assert.equal(guest.subarray(0, 6).join(), '32,16,32,48,64,32');
        assert.equal(guest[vramPageSize], 0x20);
        assert.equal(guest[vramPageSize * 2], 0);
        assert.equal(memory.takeCpuVramWriteRanges().length, 0);
    });
    it('keeps the first swizzled RGBA texel when the texture is only one row tall', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TMODE] = 1;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        data[GpuOpCodes.TSIZE0] = 0;
        const mip = state.texture.mipmap;
        assert.equal(mip.sizeInBytes, 16);
        const source = new Uint8Array(mip.sizeInBytes);
        source.fill(255, 0, 4);
        const decoded = PixelConverter.unswizzle(state.texture.pixelFormat, source, mip.rowStride, mip.textureHeight);
        assert.equal(decoded.join(), source.join());
    });

    it('aligns native texture pitches to complete 16-byte rows independently of TSIZE', () => {
        const state = new GpuState(), data = state.data;
        const mip = state.texture.mipmap;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TSIZE0] = 0x0504;
        assert.equal(state.isTextured, false);
        for (const [format, minimum] of [
            [PixelFormat.RGBA_5650, 8], [PixelFormat.RGBA_5551, 8], [PixelFormat.RGBA_4444, 8],
            [PixelFormat.RGBA_8888, 4], [PixelFormat.PALETTE_T4, 32], [PixelFormat.PALETTE_T8, 16],
            [PixelFormat.PALETTE_T16, 8], [PixelFormat.PALETTE_T32, 4],
        ]) {
            data[GpuOpCodes.TPSM] = format;
            for (const [width, stride] of [[0, minimum], [minimum - 1, minimum], [3 * minimum - 1, 2 * minimum]]) {
                data[GpuOpCodes.TEXBUFWIDTH0] = 0x080000 | width;
                assert.equal(state.isTextured, true);
                assert.equal(mip.rowStride, stride);
                assert.equal(mip.sampledWidth, Math.min(16, stride));
                assert.equal(mip.sizeInBytes, 32 * 16 * stride / minimum);
                data[GpuOpCodes.TEXBUFWIDTH0] |= 0x800;
                assert.equal(mip.rowStride, (width & -minimum) + 0x800);
            }
        }
    });

    it('includes the last partial swizzle tile in the capture without reading unused trailing rows', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TMODE] = 1;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T4;
        data[GpuOpCodes.TEXBUFWIDTH0] = 64;
        data[GpuOpCodes.TSIZE0] = 6 | (2 << 8);
        const mip = state.texture.mipmap;
        assert.equal(mip.sizeInBytes, 128 + 4 * 16);
        const source = Uint8Array.from({length: mip.sizeInBytes}, (_, i) => i + 1);
        const decoded = PixelConverter.unswizzle(state.texture.pixelFormat, source, mip.rowStride, mip.textureHeight);
        assert.equal(decoded.length, 128);
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 32; x++) {
                assert.equal(decoded[y * 32 + x], (x < 16 ? 0 : 128) + y * 16 + (x & 15) + 1);
            }
        }
        data[GpuOpCodes.TMODE] = 0;
        assert.equal(mip.sizeInBytes, 128);
    });

    it('steps by full tiles even when the visible rows end inside a tile', () => {
        const format = PixelFormat.PALETTE_T8;
        const size = PixelConverter.swizzledSize(format, 4, 10);
        assert.equal(size, 128 + 16 + 4);
        const source = Uint8Array.from({length: size - 1}, (_, i) => i + 1);
        const pixels = PixelConverter.unswizzle(format, source, 4, 10);
        assert.equal(pixels.length, 40);
        assert.equal(pixels.subarray(-8).join(), '129,130,131,132,145,146,147,0');
    });

    it('unswizzles complete tiles and preserves partial source bytes', () => {
        const width = 64, height = 16, rowBytes = width / 2;
        const data = Uint8Array.from({length: rowBytes * height}, (_, i) => (i * 13 + (i >>> 7)) & 255);
        const unaligned = new Uint8Array(data.length + 1);
        unaligned.set(data, 1);
        for (const source of [data, unaligned.subarray(1), data.subarray(0, -3)]) {
            const pixels = PixelConverter.unswizzle(PixelFormat.PALETTE_T4, source, width, height);
            assert.equal(pixels.length, rowBytes * height);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < rowBytes; x++) {
                    const tile = (y >> 3) * (rowBytes >> 4) + (x >> 4);
                    assert.equal(pixels[y * rowBytes + x], source[tile * 128 + (y & 7) * 16 + (x & 15)] ?? 0);
                }
            }
        }
    });

    it('decodes both nibbles of a paletted texel byte through the CLUT', () => {
        const palette = Uint32Array.from({length: 32}, (_, i) => 0x00112200 | i);
        const pixels = PixelConverter.decode(PixelFormat.PALETTE_T4, Uint8Array.of(0xE2, 0x75), new Uint32Array(3),
            false, palette, 8, 1, 3, 16);
        assert.equal(pixels.join(','), [0xFF112219, 0xFF11221b, 0xFF11221a].join(','));
    });

    it('decodes aligned 32-bit CLUT indices without per-texel DataView reads', () => {
        const palette = Uint32Array.from({length: 28}, (_, i) => 0x45112200 | i);
        const aligned = new Uint8Array(20).subarray(4);
        const unaligned = new Uint8Array(17).subarray(1);
        const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
        [0x13000100, 0xF3000900, 0x7F000C00, 0x81000200].forEach((value, i) => view.setUint32(i * 4, value, true));
        unaligned.set(aligned);

        const read = DataView.prototype.getUint32;
        let alignedReads = 0;
        Object_definePropertyTemporarilly(DataView.prototype, 'getUint32', {configurable: true, value: function (
            this: DataView, offset: number, littleEndian?: boolean,
        ) {
            if (this.buffer === aligned.buffer) alignedReads++;
            return read.call(this, offset, littleEndian);
        }}, () => {
            for (const source of [aligned, unaligned]) {
                const decode = (alpha: boolean) => PixelConverter.decode(PixelFormat.PALETTE_T32, source,
                    new Uint32Array(4), alpha, palette, 8, 8, 7, 16).join(',');
                assert.equal(decode(true), [0x45112219, 0x45112219, 0, 0x4511221A].join(','));
                assert.equal(decode(false), [0xFF112219, 0xFF112219, 0xFF000000, 0xFF11221A].join(','));
            }
        });
        const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
        assert.equal(alignedReads, littleEndian ? 0 : 8);
    });

    it('generates midpoints for a steady 30 FPS stream and drops history on a stall or restore', () => {
        const cadence = new FrameCadence();
        assert.equal([0, 33, 65, 99].map(t => cadence.next(t)).join(), '0,0,16,17');
        assert.equal([240, 256, 273, 290, 323].map(t => cadence.next(t)).join(), '0,0,0,0,0');
        assert.equal(cadence.next(357), 17);
        cadence.reset();
        assert.equal(cadence.next(390), 0);
    });

    it('upscales only above Full HD and only when the visible screen exceeds the render size', () => {
        const settings = {height: 2160, fsr: true, fxaa: false, interpolation: false};
        const uhd = presentationSize(1920, 1088, settings);
        assert.equal(uhd.width, 3812);
        assert.equal(uhd.height, 2160);
        assert.equal(uhd.fsr, true);
        assert.equal(presentationSize(480, 272, {...settings, height: 4320}).height, 2160);
        assert.equal(presentationSize(1920, 1088, {...settings, height: 1084}).fsr, false);
        assert.equal(presentationSize(1920, 1088).width, 1920);
        assert.equal(presentationSize(1920, 1088, {...settings, fsr: false}).fsr, false);
        const hd = presentationSize(960, 544, {...settings, height: 1080, fxaa: true});
        assert.equal(hd.fsr, false);
        assert.equal(hd.fxaa, true);
        assert.equal(hd.width, 960);
    });

    it('refreshes a frozen scanout after a filter change without consuming a guest frame', () => {
        const source = {scanoutDirty: true, scanoutValid: true, color: {}};
        let draws = 0;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            presented: source, context: {getCurrentTexture: () => ({})},
            filter: {draw() { draws++; }},
            device: {createCommandEncoder: () => ({finish() {}}), queue: {submit() {}}},
        });
        frame.refreshDisplay();
        assert.equal(draws, 1);
        assert.equal(source.scanoutDirty, true);
        source.scanoutValid = false;
        frame.refreshDisplay();
        assert.equal(draws, 1);
    });

    it('keeps canvas and render target dimensions together until a pending draw finishes', async () => {
        const canvas = {width: 2048, height: 1088};
        const events: string[] = [];
        let finish!: () => void;
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            canvas, canvasFormat: 'rgba8unorm', visibleWidth: 1920, lastTransferNormal: new Float32Array(3), lastTransferTexcoord: new Float32Array(2),
            carriedNormal: new Float32Array(3), carriedTexcoord: new Float32Array(2),
            render: () => new Promise<void>(resolve => { finish = resolve; }),
            resize() { events.push('resize ' + canvas.width); },
            redrawLastTransfer() { events.push('redraw ' + canvas.width); },
        });
        const drawing = driver.drawBatchesTransfer({batches: []});
        driver.setFramebufferSize(480, 272);
        driver.setFramebufferSize(960, 544);
        driver.redrawRequested = true;
        assert.equal(driver.getFramebufferSize().width, 960);
        assert.equal(driver.getFramebufferSize().height, 544);
        assert.equal(canvas.width, 2048);
        assert.equal(canvas.height, 1088);
        assert.equal(events.length, 0);
        finish();
        await drawing;
        assert.equal(canvas.height, 544);
        assert.equal(events.join(), 'resize 1024,redraw 1024');
    });

    it('fences groups of deferred draws and waits before letting more groups accumulate', async () => {
        const fences: (() => void)[] = [];
        let deferred = true;
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            frame: {readback: () => deferred ? true : Promise.resolve(false)},
            device: {queue: {onSubmittedWorkDone: () => new Promise<void>(resolve => fences.push(resolve))}},
            unfencedSubmissions: 0, unfencedUploadBytes: 0,
        }) as {finishSubmission(uploadBytes: number): Promise<void> | undefined};

        assert.equal(driver.finishSubmission(0), undefined);
        assert.equal(fences.length, 0);
        for (let i = 1; i < 8; i++) await driver.finishSubmission(0);
        assert.equal(fences.length, 1);

        for (let i = 0; i < 7; i++) await driver.finishSubmission(0);
        let done = false;
        const throttled = Promise.resolve(driver.finishSubmission(0)).then(() => { done = true; });
        await Promise.resolve();
        assert.equal(fences.length, 2);
        assert.equal(done, false);
        fences[0]();
        await throttled;

        deferred = false;
        await driver.finishSubmission(0);
        deferred = true;
        await driver.finishSubmission(8 * 1024 * 1024);
        assert.equal(fences.length, 3);
    });

    it('profiles a waited queue fence separately from a mapped framebuffer readback', async () => {
        const device = {
            features: new Set<string>(),
            queue: {onSubmittedWorkDone: async () => {}},
        } as unknown as GPUDevice;
        const profiler = new ShaderProfiler(device);
        let readback: true | Promise<false> = true;
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            frame: {readback: () => readback}, device, shaderProfiler: profiler,
            unfencedSubmissions: 0, unfencedUploadBytes: 0,
        }) as {finishSubmission(uploadBytes: number): Promise<void> | undefined};

        profiler.start();
        assert.equal(driver.finishSubmission(8 * 1024 * 1024), undefined);
        await driver.finishSubmission(8 * 1024 * 1024);
        readback = Promise.resolve(false);
        await driver.finishSubmission(0);
        const {hostOperations} = await profiler.stop();
        assert.equal(hostOperations['GE queue wait'].count, 1);
        assert.equal(hostOperations['framebuffer map wait'].count, 1);
    });

    it('does not attribute a GPU wait from a stopped capture to its replacement', async () => {
        const device = {features: new Set<string>(), queue: {}} as unknown as GPUDevice;
        const profiler = new ShaderProfiler(device);
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        assert.equal(profiler.measureWait('GE queue wait', pending), pending);
        profiler.start();
        const measured = profiler.measureWait('GE queue wait', pending);
        await profiler.stop();
        profiler.start();
        finish();
        await measured;
        assert.equal((await profiler.stop()).hostOperations['GE queue wait'], undefined);
    });

    it('lets small resident passes share a fence until presentation, 32 submits or 8 MiB', async () => {
        let fences = 0;
        const stats = new GpuStats();
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            frame: {readback: () => true}, stats, enableLazyReadback: true, presentOnSubmit: false,
            device: {queue: {onSubmittedWorkDone: async () => { fences++; }}},
            unfencedSubmissions: 0, unfencedUploadBytes: 0, lastFenceFrame: 0,
        }) as {finishSubmission(uploadBytes: number): Promise<void> | undefined};
        for (let i = 0; i < 24; i++) await driver.finishSubmission(128);
        assert.equal(fences, 0);
        stats.presentedFrames++;
        await driver.finishSubmission(128);
        assert.equal(fences, 1);
        for (let i = 0; i < 31; i++) await driver.finishSubmission(128);
        assert.equal(fences, 1);
        await driver.finishSubmission(128);
        assert.equal(fences, 2);
        await driver.finishSubmission(8 * 1024 * 1024);
        assert.equal(fences, 3);
    });

    it('checks packed GE matrices without per-element callbacks and updates changed transforms', () => {
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            projectionMatrix: mat4.create(), viewMatrix: mat4.create(), worldMatrix: mat4.create(),
            worldViewMatrix: mat4.create(), transformMatrix: mat4.create(),
            state: {viewport: {x: 0, y: 0, width: 1, height: 1}, offset: {x: 0, y: 0}},
            projectedPositionResult: new Float32Array(4),
        }) as {
            setMatrices(projection: Float32Array, view: Float32Array, world: Float32Array): void;
            trianglePosition(view: DataView, vertex: VertexInfo, index: number): {x: number};
        };
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const vertex = new VertexInfo().setState(state);
        const position = new DataView(new Float32Array(3).buffer);
        const projection = mat4.create();
        const view = Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);
        const world = view.slice();
        let comparisons = 0;
        for (const matrix of [projection, view, world]) {
            const every = matrix.every;
            matrix.every = function (callback, thisArg) {
                comparisons++;
                return every.call(this, callback, thisArg);
            };
        }

        driver.setMatrices(projection, view, world);
        assert.equal(driver.trianglePosition(position, vertex, 0).x, 0);
        world[9] = 3;
        driver.setMatrices(projection, view, world);
        assert.equal(driver.trianglePosition(position, vertex, 0).x, 3);
        view[9] = 4;
        driver.setMatrices(projection, view, world);
        assert.equal(driver.trianglePosition(position, vertex, 0).x, 7);
        projection[0] = 2;
        driver.setMatrices(projection, view, world);
        assert.equal(driver.trianglePosition(position, vertex, 0).x, 14);
        assert.equal(comparisons, 0);
    });

    it('bounds xBRZ sampling to the palette tile of a through-mode fan', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        data[GpuOpCodes.TEXBUFWIDTH0] = 64;
        data[GpuOpCodes.TSIZE0] = 0x0606;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        data[GpuOpCodes.TWRAP] = 0x0101;
        const format = new VertexInfo().setState(state);
        const vertices = new Int16Array([
            18, 12, 100, 40, 0,
            18, 28, 100, 56, 0,
            26, 28, 108, 56, 0,
            26, 12, 108, 40, 0,
        ]);
        const bytes = new Uint8Array(vertices.buffer);
        const sample = (indices: number[], primitive = PrimitiveType.TriangleFan) =>
            scaledQuadSampling(bytes, format, Uint32Array.from(indices), state.texture, primitive);
        const expected = JSON.stringify({pixelMapped: true, x: 18, y: 12, endX: 26, endY: 28});
        assert.equal(JSON.stringify(sample([0, 1, 2, 3])), expected);
        assert.equal(JSON.stringify(sample([0, 3, 2, 1])), expected);
        assert.equal(JSON.stringify(sample([0, 3, 1, 2], PrimitiveType.TriangleStrip)), expected);
        assert.equal(sample([0, 1, 3, 2]), undefined);
        assert.equal(sample([0, 1, 2, 4]), undefined);
        assert.equal(sample([0, 1, 1, 0]), undefined);

        vertices[0] = vertices[5] = 26;
        vertices[10] = vertices[15] = 18;
        assert.equal(JSON.stringify(sample([0, 1, 2, 3])), expected);
        vertices[11] = 27;
        assert.equal(sample([0, 1, 2, 3]), undefined);
        vertices[11] = 28;
        data[GpuOpCodes.TWRAP] = 0;
        assert.equal(sample([0, 1, 2, 3]), undefined);
    });

    it('keeps normalized integer rasterizer reciprocals bit exact', () => {
        const reference = (divisor: number) => {
            const exponent = Math.floor(Math.log2(divisor));
            const fraction = Math.floor(divisor * 2 ** (16 - exponent)) - 65536;
            const segment = fraction >>> 8;
            const significand = 1 + segment / 256;
            const intercept = segment ? 16 * Math.floor(524288 / significand) : 8388735;
            const slope = segment ? Math.floor(256 / (significand * significand)) : 257;
            return ((2 * intercept - slope * (fraction & 255)) >> 8) * 2 ** (-exponent - 2);
        };
        for (let divisor = 65536; divisor < 131072; divisor++) {
            assert.equal(geInterpolationScale(divisor), reference(divisor));
        }
        for (const divisor of [0.125, 1, 3.5, 37, 32767, 65535, 131073, 0x7fffffff, 0x80000000, 0xffffffff, 2 ** 32, 2 ** 40]) {
            assert.equal(geInterpolationScale(divisor), reference(divisor));
        }
        let logarithms = 0;
        const log2 = Math.log2;
        Object_definePropertyTemporarilly(Math, 'log2', {configurable: true, value: (value: number) => {
            logarithms++;
            return log2(value);
        }}, () => {
            geInterpolationScale(0xffffffff);
            geInterpolationScale(17);
            assert.equal(logarithms, 0);
            geInterpolationScale(3.5);
            assert.equal(logarithms, 1);
        });
    });

    it('uses the normal GE float exponent without changing viewport or texture-plane precision', () => {
        const setup = geTriangleSetup([{x: 2, y: 1}, {x: 9, y: 5}, {x: 1, y: 15}])!;
        const normal = (exponent: number, mantissa: number) => MathFloat.reinterpretIntAsFloat((exponent << 23) | mantissa);
        for (let exponent = 1; exponent < 255; exponent++) {
            for (const mantissa of [0, 0x100, 0x3a7200, 0x7fff00]) {
                const magnitude = normal(exponent, mantissa);
                const offset = normal(Math.max(1, exponent - 1), 0x7fff00);
                for (const value of [magnitude, -magnitude]) {
                    assert.equal(addFloat24ViewportCenter(value, offset), addViewportCenter(value, offset));
                    const expected = setup.texturePlane(value, offset, -offset);
                    assert.equal(JSON.stringify(setup.texturePlane(value, offset, -offset, true)), JSON.stringify(expected));
                }
            }
        }
        for (const value of [0, -0, normal(0, 0x100), -normal(0, 0x7fff00), Infinity, -Infinity, NaN]) {
            assert.ok(Object.is(addFloat24ViewportCenter(value, 0), addViewportCenter(value, 0)));
            assert.ok(Object.is(addFloat24ViewportCenter(value, normal(0, 0x100)), addViewportCenter(value, normal(0, 0x100))));
            assert.equal(JSON.stringify(setup.texturePlane(value, 0, 0, true)), JSON.stringify(setup.texturePlane(value, 0, 0)));
        }
        let logarithms = 0;
        const log2 = Math.log2;
        Object_definePropertyTemporarilly(Math, 'log2', {configurable: true, value: (value: number) => {
            logarithms++;
            return log2(value);
        }}, () => {
            addFloat24ViewportCenter(2.75, 4.5);
            setup.texturePlane(2.75, -4.5, 0.125, true);
            assert.equal(logarithms, 0);
            setup.texturePlane(2.75, -4.5, 0.125);
            addFloat24ViewportCenter(normal(0, 0x100), normal(0, 0x200));
            assert.equal(logarithms, 2);
        });
    });

    it('stores one texture plane per expanded through sprite', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7) | NumericEnum.Short;
        const format = new VertexInfo().setState(state);
        const sprites = new Uint8Array(12 * format.size);
        const view = new DataView(sprites.buffer);
        const corners = [
            [0, 0, 1, 2], [8, 8, 9, 10], [8, 0, 9, 2], [0, 8, 1, 10],
            [20, 16, 2, 3], [36, 8, 18, 11], [36, 16, 2, 11], [20, 8, 18, 3],
            [48, 0, 0, 0], [48, 8, 16, 8], [48, 0, 16, 0], [48, 8, 0, 8],
        ];
        for (const [index, [x, y, u, v]] of corners.entries()) {
            const start = index * format.size;
            view.setInt16(start + format.positionOffset, x, true);
            view.setInt16(start + format.positionOffset + 2, y, true);
            view.setUint16(start + format.textureOffset, u, true);
            view.setUint16(start + format.textureOffset + 2, v, true);
        }
        const buffer = new SpriteTexturePlaneBuffer();
        const words = buffer.build(sprites, format, 32, 32);
        assert.equal(words.length, 21);
        const scales = new Float32Array(words.buffer, words.byteOffset, words.length);
        assert.ok(scales[4] > 0 && scales[5] > 0);
        assert.ok(scales[11] > 0 && scales[12] > 0);
        assert.equal(scales[6], 0);
        assert.equal(scales[13], 1);
        assert.equal(scales[18], 0);
        const upright = Array.from(words.subarray(0, 7)), rotated = Array.from(words.subarray(7, 14));
        const rebuild = (index: number) => buffer.build(
            sprites.subarray(index * 4 * format.size, (index + 1) * 4 * format.size), format, 32, 32);
        assert.equal(Array.from(rebuild(1)).join(), rotated.join());
        const degenerate = rebuild(2);
        assert.equal(new Float32Array(degenerate.buffer, degenerate.byteOffset, degenerate.length)[4], 0);
        assert.equal(Array.from(rebuild(0)).join(), upright.join());
    });

    it('sets up texture planes without sorting triangle vertices', () => {
        const samples = [
            {points: [[5, 2], [1, 4], [2, 11]], rightEdge: true, base: 647591168, dx: -6361264, dy: -3285488},
            {points: [[6, 3], [4, 9], [1, 3]], rightEdge: false, base: -352318208, dx: 2097120, dy: 3844720},
            {points: [[5, 1], [5, 9], [2, 2]], rightEdge: true, base: -346723328, dx: 4281620, dy: 2359260},
        ];
        let sorts = 0;
        const sort = Array.prototype.sort;
        Object_definePropertyTemporarilly(Array.prototype, 'sort', {configurable: true, value: function (
            this: unknown[], compare?: (a: unknown, b: unknown) => number,
        ) {
            sorts++;
            return sort.call(this, compare);
        }}, () => {
            for (const {points, rightEdge, base, dx, dy} of samples) {
                const setup = geTriangleSetup(points.map(([x, y]) => ({x, y})))!;
                assert.equal(setup.rightEdge, rightEdge);
                const plane = geTexturePlane(setup, [0.25, 2.5, -1])!;
                assert.equal(plane.base, base);
                assert.equal(plane.dx, dx);
                assert.equal(plane.dy, dy);
                assert.equal(plane.scale, 1 / 8192);
            }
        });
        assert.equal(sorts, 0);
    });

    it('reuses shared strip and list vertices per batch and only expands triangles for exact coverage', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float | (NumericEnum.Float << 7) | (1 << 23);
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 64;
        state.data[GpuOpCodes.TSIZE0] = 0x0606;
        const vertex = new VertexInfo().setState(state);
        const input = Float32Array.of(0, 0, 20, 20, 0, 8, 0, 60, 20, 0, 0, 8, 20, 60, 0, 8, 8, 60, 60, 0);
        const bytes = new Uint8Array(input.buffer);
        const indices = Uint32Array.of(0, 1, 2, 3);
        const frame = {ratio: 4, capacity: 272};
        const textureTriangleSetup = new GeTriangleSetup();
        const setTriangle = textureTriangleSetup.set;
        const setupInputs = new Set<Parameters<GeTriangleSetup['set']>[0]>();
        const samples = new Set<object>();
        let triangleSetups = 0;
        textureTriangleSetup.set = function (vertices) {
            triangleSetups++;
            setupInputs.add(vertices);
            for (const sample of vertices) samples.add(sample);
            return setTriangle.call(this, vertices);
        };
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            state, frame, getScaleRatio: () => frame.ratio, preciseBlending: false,
            texturePlaneIndices: new Uint32Array(3), texturePlaneNormal: new Float32Array(3), texturePlaneVertices: new Map(),
            texturePlanePoints: [],
            texturePlaneSource: {x: 0, y: 0, reciprocalW: 0},
            texturePlaneSamples: Array.from({length: 6}, () => ({x: 0, y: 0, s: 0, t: 0, q: 0})),
            textureTriangleSetup,
        }) as {
            preciseBlending: boolean;
            triangleTexturePlanes(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array, primitive: PrimitiveType,
                                  projection: boolean): {components: unknown; raster?: {expansion?: unknown}}[] | undefined;
            trianglePosition(view: DataView, vertex: VertexInfo, index: number): unknown;
        };
        const position = driver.trianglePosition;
        let transforms = 0;
        driver.trianglePosition = function (...args) {
            transforms++;
            return position.call(this, ...args);
        };
        const planes = (type: PrimitiveType, elements: Uint32Array) => driver.triangleTexturePlanes(bytes, vertex, elements, type, false);
        const first = planes(PrimitiveType.TriangleStrip, indices);
        assert.equal(first?.length, 2);
        assert.equal(transforms, 4);
        assert.equal(triangleSetups, 2);
        assert.ok(first!.every(plane => plane.raster && plane.raster.expansion === undefined));
        const firstPlanes = JSON.stringify(first);
        const triangles = primitiveIndices(PrimitiveType.TriangleStrip, indices, false);
        transforms = 0;
        assert.equal(JSON.stringify(first), JSON.stringify(planes(PrimitiveType.Triangles, triangles)));
        assert.equal(transforms, 4);

        input[5] = 4;
        transforms = 0;
        const updated = planes(PrimitiveType.TriangleStrip, indices);
        assert.equal(transforms, 4);
        assert.equal(triangleSetups, 6);
        assert.equal(JSON.stringify(first), firstPlanes);
        assert.notEqual(JSON.stringify(updated), JSON.stringify(first));
        assert.equal(JSON.stringify(updated), JSON.stringify(planes(PrimitiveType.Triangles, triangles)));

        for (const [ratio, precise] of [[1, false], [4, true]] as const) {
            frame.ratio = ratio;
            driver.preciseBlending = precise;
            const exact = planes(PrimitiveType.TriangleStrip, indices)!;
            assert.ok(exact.every(plane => plane.raster?.expansion));
            assert.equal(JSON.stringify(exact.map(plane => plane.components)), JSON.stringify(updated!.map(plane => plane.components)));
        }
        assert.equal(setupInputs.size, 1);
        assert.equal(samples.size, 4, 'Only the four scratch vertex samples should be reused across both batches');
    });

    it('reads position transform exponents from the matrix words', () => {
        const matrix = new Float32Array(20).subarray(4);
        matrix.set([3, -7, 0.125, -0, -8192.25, NaN, 0, 1e-40,
            1.33333, -0.5, 0, -1, 2024.25, 0.00125, Infinity, 0]);
        const result = new Float32Array(4);
        for (const scale of [3, 65536]) {
            matrix[0] = scale;
            let conversions = 0;
            const bits = MathFloat.reinterpretFloatAsInt;
            const transform = Object_definePropertyTemporarilly(MathFloat, 'reinterpretFloatAsInt', {
                configurable: true, value: (value: number) => {
                    conversions++;
                    return bits.call(MathFloat, value);
                },
            }, () => gePositionTransform(matrix));
            assert.equal(conversions, 0);
            for (const [x, y, z] of [[1, -0.125, 3], [0, -0, 0], [1e-40, 32767 / 32768, 0], [Infinity, NaN, 0]]) {
                transform(result, x, y, z);
                for (let row = 0; row < 4; row++) assert.ok(Object.is(result[row], geMatrixDot(matrix, row, x, y, z, 1)));
            }
        }
    });

    it('reuses matrix exponent conversions while preserving GE rounding and exceptional products', () => {
        const identity = mat4.create();
        const dense = Float32Array.of(3, -7, 0.125, -1, -8192.25, 1, 3, 0.00125,
            1.33333, -0.5, 1, -1, 2024.25, -0.25, 1, 3);
        const ordinary = Float32Array.of(-1, 0, 0.3, -0, 1.001, -0.99999, 2.6, 9.1,
            0.5, -0.75, -237.07, 0, 3, 2, 1, 1);
        const exceptional = new Float32Array(20).subarray(4);
        exceptional.set(ordinary);
        exceptional.set([Infinity, NaN, 1e-40, -1e-40], 4);
        const out = new Float32Array(16);
        for (const [left, right, conversions] of [
            [identity, ordinary, 0], [dense, dense, 16], [identity, exceptional], [dense, exceptional],
        ] as const) {
            const expected = Float32Array.from(out, (_, index) => {
                const column = index & ~3;
                return geMatrixDot(left, index & 3, right[column], right[column + 1], right[column + 2], right[column + 3]);
            });
            let calls = 0;
            const bits = MathFloat.reinterpretFloatAsInt;
            Object_definePropertyTemporarilly(MathFloat, 'reinterpretFloatAsInt', {
                configurable: true, value: (value: number) => {
                    calls++;
                    return bits.call(MathFloat, value);
                },
            }, () => multiplyGeMatrices(out, left, right));
            out.forEach((value, index) => assert.ok(Object.is(value, expected[index])));
            if (conversions !== undefined) assert.equal(calls, conversions);
        }

        const leftInPlace = identity.slice();
        const expected = identity.slice();
        for (let column = 0; column < 16; column += 4) {
            const x = ordinary[column], y = ordinary[column + 1], z = ordinary[column + 2], w = ordinary[column + 3];
            for (let row = 0; row < 4; row++) expected[column + row] = geMatrixDot(expected, row, x, y, z, w);
        }
        multiplyGeMatrices(leftInPlace, leftInPlace, ordinary);
        leftInPlace.forEach((value, index) => assert.ok(Object.is(value, expected[index])));
    });

    it('keeps mesh clipping across interleaved GE transfers and discards their histories on clear', () => {
        const cache = new GeClipCache();
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const vertices = new Uint8Array(Float32Array.of(2, 0, 0, 2, 0.5, 0, 2.5, 0, 0).buffer);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const draw = (count: number, slot: number, input = vertices) => {
            cache.begin(count);
            return cache.clip(slot, state, matrix, format, input.slice(), PrimitiveType.Triangles, Uint32Array.of(0, 1, 2), false);
        };
        const scene = draw(120, 45);
        const overlay = draw(5, 1);
        const reflected = vertices.slice();
        new Float32Array(reflected.buffer)[0] += 0.25;
        const reflection = draw(58, 45, reflected);
        assert.ok(scene && overlay && reflection);
        cache.begin(1);
        cache.forget(0);
        assert.equal(draw(121, 45), scene);
        assert.equal(draw(60, 45, reflected), reflection);
        const changed = vertices.slice();
        new Float32Array(changed.buffer)[1] = 0.25;
        const updated = draw(120, 45, changed);
        assert.ok(updated !== scene);
        const latest = draw(5, 1);
        cache.clear();
        assert.ok(draw(120, 45, changed) !== updated);
        assert.ok(draw(5, 1) !== latest);
        assert.ok(draw(58, 45, reflected) !== reflection);
    });

    it('invalidates cached clipping when a recycled GE geometry view changes in place', () => {
        const state = new GpuState();
        const reg = state.data;
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        reg[GpuOpCodes.VIEWPORTX1] = float24(240);
        reg[GpuOpCodes.VIEWPORTY1] = float24(-136);
        reg[GpuOpCodes.VIEWPORTZ1] = reg[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        reg[GpuOpCodes.VIEWPORTX2] = reg[GpuOpCodes.VIEWPORTY2] = float24(2048);
        reg[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state), matrix = mat4.create();
        const vertices = Float32Array.of(2, 0, 0, 2, 0.5, 0, 2.5, 0, 0);
        const input = new Uint8Array(vertices.buffer), indices = Uint32Array.of(0, 1, 2);
        const cache = new GeClipCache();
        const clip = () => {
            cache.begin(1, true);
            return cache.clip(0, state, matrix, format, input, PrimitiveType.Triangles, indices, false);
        };
        const outside = clip();
        assert.equal(outside?.indices.length, 0);
        assert.equal(clip(), outside);
        vertices.set([0, 0, 0, 0, 0.5, 0, 0.5, 0, 0]);
        assert.equal(clip(), undefined);
        vertices.set([2, 0, 0, 2, 0.5, 0, 2.5, 0, 0]);
        assert.equal(clip()?.indices.length, 0);
    });

    it('compares clipped vertices within a borrowed GE transfer without per-draw word views', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const geometry = new Uint8Array(96).subarray(8, 80);
        const input = geometry.subarray(8, 45);
        const vertices = new Float32Array(input.buffer, input.byteOffset, 9);
        vertices.set([2, 0, 0, 2, 0.5, 0, 2.5, 0, 0]);
        const indices = Uint32Array.of(0, 1, 2), matrix = mat4.create();
        const cache = new GeClipCache();
        const clip = (bytes = input) => {
            cache.begin(1, true, geometry);
            return cache.clip(0, state, matrix, format, bytes, PrimitiveType.Triangles, indices, false);
        };
        let fallbackChecks = 0;
        const equal = ArrayBufferUtils.equalBytes;
        Object_definePropertyTemporarilly(ArrayBufferUtils, 'equalBytes', {
            configurable: true, value: (a: Uint8Array, b: Uint8Array) => {
                fallbackChecks++;
                return equal(a, b);
            },
        }, () => {
            const first = clip();
            assert.equal(first?.indices.length, 0);
            assert.equal(clip(), first);
            assert.equal(clip(), first);
            assert.equal(fallbackChecks, 1);
            input[36] = 81;
            const afterTailChange = clip();
            assert.notEqual(afterTailChange, first);
            assert.equal(afterTailChange?.indices.length, 0);
            assert.equal(clip(), afterTailChange);
            vertices.set([0, 0, 0, 0, 0.5, 0, 0.5, 0, 0]);
            assert.equal(clip(), undefined);
            assert.equal(fallbackChecks, 2);

            const unaligned = new Uint8Array(38).subarray(1);
            unaligned.set(input);
            assert.equal(clip(unaligned), undefined);
            assert.equal(fallbackChecks, 3);
        });
    });

    it('reuses an independent copy of mesh data as the clipping transform changes', () => {
        const state = new GpuState();
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VIEWPORTZ1] = state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state), matrix = mat4.create();
        const vertices = Float32Array.of(2, 0, 0, 2, 0.5, 0, 2.5, 0, 0);
        const input = new Uint8Array(vertices.buffer), indices = Uint32Array.of(0, 1, 2);
        const cache = new GeClipCache();
        let copies = 0, indexCopies = 0;
        input.slice = function (...args) {
            copies++;
            return Uint8Array.prototype.slice.apply(this, args);
        };
        indices.slice = function (...args) {
            indexCopies++;
            return Uint32Array.prototype.slice.apply(this, args);
        };
        const clip = (copyInput = true) => {
            cache.begin(1, copyInput);
            return cache.clip(0, state, matrix, format, input, PrimitiveType.Triangles, indices, false);
        };
        assert.equal(clip()?.indices.length, 0);
        matrix[12] = -2;
        assert.equal(clip(), undefined);
        matrix[12] = 0;
        assert.equal(clip()?.indices.length, 0);
        assert.equal(copies, 1);
        assert.equal(indexCopies, 1);
        assert.equal(clip(false)?.indices.length, 0);
        assert.equal(clip()?.indices.length, 0);
        assert.equal(copies, 2);
        assert.equal(indexCopies, 2);
        const previous = clip();
        indices[1] = 0;
        assert.notEqual(clip(), previous);
        assert.equal(indexCopies, 3);
        vertices[0] = 0;
        assert.equal(clip(), undefined);
        assert.equal(copies, 3);
    });

    it('reuses clipped primitives only while their source data and transform still match', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTZ1] = float24(32767);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const vertex = new Uint8Array(Float32Array.of(2, 0, 0, 2, 0.5, 0, 2.5, 0, 0).buffer);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const indices = Uint32Array.of(0, 1, 2);
        const cache = new GeClipCache();
        const clip = (input: Uint8Array) => cache.clip(0, state, matrix, format, input, PrimitiveType.Triangles, indices, false);

        const result = clip(vertex);
        assert.equal(result?.indices.length, 0);
        assert.equal(clip(vertex.slice()), result);
        matrix[12] = -2;
        assert.equal(clip(vertex), undefined);
        const changed = vertex.slice();
        new Float32Array(changed.buffer)[0] = 100;
        assert.equal(clip(changed)?.indices.length, 0);

        // Moving the projection makes the cache test bounding boxes instead of reusing the old result.
        const mesh = new Uint8Array(new Float32Array(40 * 3).buffer);
        new Float32Array(mesh.buffer).set([0, 0, 0, 0, 0.5, 0, 0.5, 0, 0, 100, 0, 0], 32 * 3);
        const triangles = Uint32Array.of(0, 1, 2, 32, 33, 34, 33, 34, 35);
        const meshClip = () => cache.clip(0, state, matrix, format, mesh, PrimitiveType.Triangles, triangles, false);
        for (const translation of [0, -0.25, 4, 0]) {
            matrix[12] = translation;
            const expected = clipPrimitives(state, matrix, format, mesh, PrimitiveType.Triangles, triangles);
            assert.equal(meshClip()?.indices.join(','), expected?.indices.join(','));
        }
    });

    it('skips vertex reads for a cached triangle mesh outside one clip plane', () => {
        const state = new GpuState();
        const float24 = (n: number) => MathFloat.reinterpretFloatAsInt(n) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VIEWPORTZ1] = state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state), matrix = mat4.create();
        const positions = new Float32Array(60 * 3);
        for (let i = 0; i < 60; i++) {
            positions[i * 3] = 2 + i / 128;
            positions[i * 3 + 1] = (i % 3) / 4;
        }
        const input = new Uint8Array(positions.buffer);
        const indices = Uint32Array.from({length: 60}, (_, i) => i);
        const primitive = PrimitiveType.TriangleStrip;
        const cache = new GeClipCache();
        const clip = () => {
            cache.begin(1, true, input);
            return cache.clip(0, state, matrix, format, input, primitive, indices, false);
        };
        matrix[12] = -2;
        assert.equal(clip(), undefined);
        matrix[12] = -2.25;
        assert.equal(clip(), undefined);

        matrix[12] = 0;
        const read = DataView.prototype.getFloat32;
        let reads = 0;
        const clipped = Object_definePropertyTemporarilly(DataView.prototype, 'getFloat32', {
            configurable: true, value: function (this: DataView, offset: number, littleEndian?: boolean) {
                reads++;
                return read.call(this, offset, littleEndian);
            },
        }, clip);
        assert.equal(clipped?.primitive, PrimitiveType.Triangles);
        assert.equal(clipped?.indices.length, 0);
        assert.equal(reads, 0);

        indices[0] = 100;
        const invalid = clipPrimitives(state, matrix, format, input, primitive, indices);
        assert.equal(clip()?.indices.join(), invalid?.indices.join());
        indices[0] = 0;
        positions[0] = 0;
        const crossing = clipPrimitives(state, matrix, format, input, primitive, indices);
        assert.ok(crossing?.indices.length);
        assert.equal(clip()?.indices.join(), crossing?.indices.join());
    });

    it('clips sparse indexed lines without transforming unused vertices', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTZ1] = state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7 | NumericEnum.Short << 11;
        const format = new VertexInfo().setState(state);
        const positions = new Float32Array(4096 * 3);
        positions.set([0, 0, 0, 0.5, 0, 0], 0);
        positions.set([2, 0, 0, 2, 0.5, 0], 4094 * 3);
        const input = new Uint8Array(positions.buffer);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        // The middle line crosses the right plane. Only the last line is fully outside it.
        const indices = Uint32Array.of(0, 1, 0, 4094, 4094, 4095);
        const read = DataView.prototype.getFloat32;
        let reads = 0;
        Object_definePropertyTemporarilly(DataView.prototype, 'getFloat32', {configurable: true, value: function (
            this: DataView, offset: number, littleEndian?: boolean,
        ) {
            if (this.buffer === input.buffer) reads++;
            return read.call(this, offset, littleEndian);
        }}, () => {
            const clipped = clipPrimitives(state, matrix, format, input, PrimitiveType.Lines, indices);
            assert.equal(clipped?.indices.join(','), '0,1,0,4094');
        });
        assert.equal(reads, 12);
    });

    it('clips cached meshes at the same boundaries and allocates no flags for an interior mesh', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTZ1] = state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const positions = new Float32Array(64 * 3);
        const input = new Uint8Array(positions.buffer);
        for (let i = 0; i < 64; i++) {
            positions.set([i & 1 ? -0.5 : 0.5, i & 2 ? -0.25 : 0.25, i & 4 ? -0.125 : 0.125], i * 3);
        }
        const bounds = Float32Array.of(-0.5, -0.25, -0.125, 0.5, 0.25, 0.125, -0.5, -0.25, -0.125, 0.5, 0.25, 0.125);
        // A nonconstant w makes the limiting corner different for different clip planes.
        const matrix = Float32Array.of(0.5, 0, 0, -0.25, 0.5, 1, 0, 0.25, 0, 0, 1, 0, 0, 0, 0, 1);
        const indices = Uint32Array.of(0, 1, 2, 32, 33, 34);
        const clip = (boxes?: Float32Array) => clipPrimitives(state, matrix, format, input, PrimitiveType.Triangles, indices, false, boxes);

        let allocations = 0;
        const bytes = new Proxy(Uint8Array, {construct(target, args, newTarget) {
            if (args[0] === 64) allocations++;
            return Reflect.construct(target, args, newTarget);
        }});
        Object_definePropertyTemporarilly(globalThis, 'Uint8Array', {configurable: true, value: bytes}, () => {
            assert.equal(clip(bounds), undefined);
        });
        assert.equal(allocations, 0);

        positions[32 * 3] = 100;
        bounds[9] = 100;
        assert.equal(clip(bounds)?.indices.join(','), '0,1,2');
        assert.equal(clip(bounds)?.indices.join(','), clip()?.indices.join(','));
    });

    it('filters a triangle strip in one pass and keeps the clipped indices across draws', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.CLIPENABLE] = 1;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state), matrix = mat4.create();
        const mesh = Float32Array.of(0,0,0, 0,0.5,0, 1.5,0,0, 1.5,0.25,0, 1.5,0.5,0, 0,0,0, 0,-0.5,0);
        const input = new Uint8Array(mesh.buffer);
        let indexReads = 0;
        const indices = new Proxy(Uint32Array.of(0,1,2,3,4,5,6), {
            get(target, property) {
                if (typeof property === 'string' && /^\d+$/.test(property)) indexReads++;
                return Reflect.get(target, property, target);
            },
        });
        const clip = () => clipPrimitives(state, matrix, format, input, PrimitiveType.TriangleStrip, indices);
        const first = clip();
        const expected = '0,1,2,2,1,3,4,3,5,4,5,6';
        assert.equal(first?.primitive, PrimitiveType.Triangles);
        assert.equal(first?.indices.join(), expected);
        assert.equal(indexReads, 5 * 3 + 4 * 3);

        mesh[0] = mesh[3] = 1.5;
        assert.equal(clip()?.indices.join(), '4,3,5,4,5,6');
        assert.equal(first?.indices.join(), expected);
    });

    it('classifies clamped triangles well outside clip planes without setting up a precise transform', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.CLIPENABLE] = 1;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const mesh = Float32Array.of(1.5,0,0, 1.5,0.5,0, 1.5,-0.5,0, 0,0,0, 0,0,-2);
        const indices = Uint32Array.of(0,1,2, 1,2,3, 0,3,4);
        const clip = () => clipPrimitives(state, matrix, format, new Uint8Array(mesh.buffer),
            PrimitiveType.Triangles, indices, true);
        let transforms = 0;
        const exponents = new Proxy(Float64Array, {construct(target, args, newTarget) {
            if (args[0] === 16) transforms++;
            return Reflect.construct(target, args, newTarget);
        }});
        Object_definePropertyTemporarilly(globalThis, 'Float64Array', {configurable: true, value: exponents}, () => {
            const result = clip();
            assert.equal(result?.indices.join(), '1,2,3,0,3,4');
            assert.equal(result?.crossesNear, true);
            assert.equal(transforms, 0);
            // Moving the mesh and camera together should not inflate the
            // rounding margin by the product of both translations.
            for (let i = 0; i < mesh.length; i += 3) mesh[i] += 512;
            matrix[12] = -512;
            assert.equal(clip()?.indices.join(), '1,2,3,0,3,4');
            assert.equal(transforms, 0);
            const box = Float32Array.of(513.5,-0.5,0, 513.5,0.5,0);
            assert.ok(patchOutsideClipVolume(matrix, box));
            box[0] = 513;
            assert.ok(!patchOutsideClipVolume(matrix, box));
            for (let i = 0; i < mesh.length; i += 3) mesh[i] -= 512;
            matrix[12] = 0;
            mesh[0] = 1;
            assert.equal(clip()?.indices, indices);
            assert.ok(transforms > 0);
            mesh[0] = 100;
            assert.equal(clip()?.indices.join(), '1,2,3');
        });
    });

    it('keeps the side-plane flags of vertices behind the near plane', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.CLIPENABLE] = 1;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,1, 0,0,-0.5,1);
        const vertices = Float32Array.of(2.5,0,-2, -2.5,0,-2, 1.5,0.25,0, 1.5,-0.25,0, 0,0.25,-2);
        const input = new Uint8Array(vertices.buffer);
        // The first triangle has a common right-plane flag. The last lies behind the near plane.
        const indices = Uint32Array.of(0,2,3, 1,2,3, 0,1,4);
        const clip = () => clipPrimitives(state, matrix, format, input, PrimitiveType.Triangles, indices, true);
        let transforms = 0;
        const exponents = new Proxy(Float64Array, {construct(target, args, newTarget) {
            if (args[0] === 16) transforms++;
            return Reflect.construct(target, args, newTarget);
        }});
        Object_definePropertyTemporarilly(globalThis, 'Float64Array', {configurable: true, value: exponents}, () => {
            const result = clip();
            assert.equal(result?.indices.join(), '1,2,3');
            assert.equal(result?.crossesNear, true);
            assert.equal(transforms, 0);

            // W is negative and this X touches one of its side planes.
            vertices[0] = 1;
            assert.equal(clip()?.indices.join(), '1,2,3');
            assert.equal(transforms, 1);
        });
    });

    it('classifies depth-clamped sprites inside the guard band without a precise transform', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.CLIPENABLE] = 1;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTZ1] = state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state), matrix = mat4.create();
        // The first sprite lies outside the right plane. The second crosses it.
        const endpoints = Float32Array.of(1.5, 0, 0, 2, 0.5, 0, 1.5, 0, 0, 0, 0.5, 0);
        const indices = Uint32Array.of(3, 0, 2, 3, 2, 1, 7, 4, 6, 7, 6, 5);
        const input = new Uint8Array(endpoints.buffer);
        const clip = () => clipPrimitives(state, matrix, format, input, PrimitiveType.Sprites, indices);
        let transforms = 0;
        const exponents = new Proxy(Float64Array, {construct(target, args, newTarget) {
            if (args[0] === 16) transforms++;
            return Reflect.construct(target, args, newTarget);
        }});
        Object_definePropertyTemporarilly(globalThis, 'Float64Array', {configurable: true, value: exponents}, () => {
            assert.equal(clip()?.indices.join(), '7,4,6,7,6,5');
            assert.equal(transforms, 0);

            endpoints[6] = 1;
            assert.equal(clip()?.indices.join(), '7,4,6,7,6,5');
            assert.equal(transforms, 1);

            // A sprite endpoint past the near plane still counts for screen range.
            endpoints[6] = 100;
            endpoints[8] = -2;
            assert.equal(clip()?.indices.length, 0);
            assert.equal(transforms, 2);

            state.data[GpuOpCodes.CLIPENABLE] = 0;
            endpoints[6] = 1.5;
            endpoints[8] = 0;
            assert.equal(clip()?.indices.join(), '7,4,6,7,6,5');
            assert.equal(transforms, 3);
        });
    });

    it('classifies side planes without depth clamping but still rejects vertices outside the depth or screen range', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.VIEWPORTX2] = state.data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        state.data[GpuOpCodes.VIEWPORTZ1] = float24(-32767.5);
        state.data[GpuOpCodes.VIEWPORTZ2] = float24(32767.5);
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        const format = new VertexInfo().setState(state);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const mesh = Float32Array.of(1.5,0,0, 1.5,0.5,0, 1.5,-0.5,0, 0,0,0);
        const indices = Uint32Array.of(0,1,2, 1,2,3);
        const clip = () => clipPrimitives(state, matrix, format, new Uint8Array(mesh.buffer), PrimitiveType.Triangles, indices);
        let transforms = 0;
        const exponents = new Proxy(Float64Array, {construct(target, args, newTarget) {
            if (args[0] === 16) transforms++;
            return Reflect.construct(target, args, newTarget);
        }});
        Object_definePropertyTemporarilly(globalThis, 'Float64Array', {configurable: true, value: exponents}, () => {
            assert.equal(clip()?.indices.join(), '1,2,3');
            assert.equal(transforms, 0);
            mesh[5] = 1;
            assert.equal(clip()?.indices.join(), '1,2,3');
            assert.ok(transforms > 0);
            for (const z of [-1.25, 1.25]) {
                mesh[5] = z;
                assert.equal(clip()?.indices.length, 0);
            }
            mesh[5] = 0;
            mesh[3] = 10;
            assert.equal(clip()?.indices.length, 0);
        });
    });

    it('counts new display frames once even when the host checks the same buffer again', () => {
        const stats = new GpuStats();
        const target = {address: Memory.DEFAULT_FRAME_ADDRESS, stride: 512, size: 512 * 272 * 4, format: PixelFormat.RGBA_8888};
        const surface = {target, color: {}, scanoutValid: true, scanoutDirty: true};
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            target, stats, memory: new TestMemory(1024), surface,
            surfaces: new Map([[target.address, surface]]), displayAddresses: [],
            context: {getCurrentTexture: () => ({})},
            device: {
                createCommandEncoder: () => ({copyTextureToTexture() {}, finish() {}}),
                queue: {submit() {}},
            },
        });
        const display = {address: target.address, bufferWidth: target.stride, pixelFormat: target.format};

        assert.equal(frame.presentDisplay({...display, address: display.address + 0x88000}), false);
        assert.equal(stats.presentedFrames, 0);
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(stats.presentedFrames, 1);
    });

    it('profiles display submissions and synchronous framebuffer reads separately', async () => {
        const stats = new GpuStats();
        const target = {address: Memory.DEFAULT_FRAME_ADDRESS, stride: 512, size: 512 * 272 * 4, format: PixelFormat.RGBA_8888};
        const surface = {target, color: {}, scanoutValid: true, scanoutDirty: true};
        const context = {getCurrentTexture: () => ({createView() {}})};
        const device = {
            features: new Set<string>(), queue: {submit() {}, writeBuffer() {}},
            createCommandEncoder: () => ({copyTextureToTexture() {}, finish() {}, beginRenderPass: () => ({
                setPipeline() {}, setBindGroup() {}, setViewport() {}, draw() {}, end() {},
            })}),
        };
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            target, stats, memory: new TestMemory(1024), surface, context, device,
            surfaces: new Map([[target.address, surface]]), displayAddresses: [],
        });
        const pixel = Uint8ClampedArray.of(12, 34, 56, 255);
        const readback: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            device, context, buffers: new Map(),
            output: {drawImage() {}, getImageData: () => ({data: pixel})},
        });
        const driver: WebGpuPspDrawDriver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {device, frame, lazyReadback: readback});
        const display = {address: target.address, bufferWidth: target.stride, pixelFormat: target.format};
        const readPixel = () => readback['readRegion']({} as GPUBuffer, 0, 0, 1, 1);

        assert.ok(driver.presentDisplay(display));
        assert.equal(readPixel(), pixel);
        driver.startShaderProfile();
        assert.ok(driver.presentDisplay(display)); // An unchanged scanout needs no submission.
        surface.scanoutDirty = true;
        assert.ok(driver.presentDisplay(display));
        assert.equal(readPixel(), pixel);
        const profile = await driver.stopShaderProfile();
        assert.equal(profile.gpuTimestamps, false);
        assert.equal(profile.hostOperations['canvas presentation submission']?.count, 1);
        assert.equal(profile.hostOperations['synchronous framebuffer readback']?.count, 1);

        surface.scanoutDirty = true;
        assert.ok(driver.presentDisplay(display));
        assert.equal(readPixel(), pixel);
        driver.startShaderProfile();
        assert.equal(Object.keys((await driver.stopShaderProfile()).hostOperations).length, 0);
    });

    it('keeps the LCD image when a second buffer starts at row 272 of a taller target', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = 512 * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const target = {address, stride: 512, width: 512, rows: 320, bytes: 4, size: pitch * 320, format: PixelFormat.RGBA_8888};
        const surface = {target, scanoutValid: true, scanoutDirty: true};
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map([[address, surface]]), displayAddresses: [], presented: surface,
        });
        const display = {address, bufferWidth: 512, pixelFormat: target.format};
        const next = address + 272 * pitch;
        frame.invalidateScanout(next, next + target.size, {target: {...target, address: next}});
        assert.equal(surface.scanoutValid, true);
        assert.equal(surface.scanoutDirty, true);
        surface.scanoutDirty = false;
        memory.sw(next, 1);
        assert.equal(frame.presentDisplay(display), true);
        assert.ok(memory.hasCpuVramWrites(next, 4));
        memory.sw(next - pitch, 2);
        assert.equal(frame.presentDisplay(display), false);
        frame.invalidateScanout(next - pitch, next);
        assert.equal(surface.scanoutValid, false);
    });

    it('keeps the scaled LCD across pitched writes to its padding but rejects a spill into visible pixels', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x88000, pitch = 1024;
        const target = {address, stride: 512, width: 512, rows: 272, bytes: 2, size: pitch * 272, format: PixelFormat.RGBA_5551};
        const surface = {target, scanoutValid: true, scanoutDirty: true};
        const frame = Object.assign(Object.create(Framebuffer.prototype), {surfaces: new Map([[address, surface]])});
        const start = address + 960, end = start + pitch * 271 + 64;
        const scratch = {target: {address: start, width: 256, stride: 256, bytes: 4}};
        frame.invalidateScanout(start, end, undefined, pitch, 64);
        assert.ok(surface.scanoutValid && surface.scanoutDirty);
        frame.invalidateScanout(start, end, scratch, pitch, 64);
        assert.ok(surface.scanoutValid && surface.scanoutDirty);
        const memory = new TestMemory(address + target.size);
        Object.assign(frame, {memory, displayAddresses: [], presented: surface});
        surface.scanoutDirty = false;
        const display = {address, bufferWidth: 512, pixelFormat: target.format};
        for (let row = start; row < end; row += pitch) memory.markVramWrite(row, 64);
        assert.ok(frame.presentDisplay(display));
        assert.ok(memory.hasCpuVramWrites(address, target.size));
        memory.markVramWrite(start + 64, 1);
        assert.ok(!frame.presentDisplay(display));
        for (const [left, stride, bytes] of [[start - 2, pitch, 64], [start, pitch, 68], [start, 512, 64], [start, pitch, 0]]) {
            surface.scanoutValid = surface.scanoutDirty = true;
            frame.invalidateScanout(left, end, undefined, stride, bytes);
            assert.ok(!surface.scanoutValid && !surface.scanoutDirty);
        }
    });

    it('keeps depth testing for through-mode draws outside the configured Z range', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.MINZ] = 10000;
        state.data[GpuOpCodes.MAXZ] = 50000;
        state.data[GpuOpCodes.ZTESTENABLE] = 1;
        state.data[GpuOpCodes.ZTST] = 7;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        const identity = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const ranges: number[][] = [];
        const draws: PipelineState[] = [];
        let feedback = 0;
        const params = new DrawParameters();
        const setFloat = params.float.bind(params);
        params.float = (field, x, y, z, w, index) => {
            if (field === 'depth') ranges.push([z!, w!]);
            setFloat(field, x, y, z, w, index);
        };
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            state, vs: new VertexInfo(), clipCache: new GeClipCache(),
            frame: {ratio: 1, height: 272, rows: 272, capacity: 272},
            setMatrices() {}, transformMatrix: identity, transformMatrix2d: identity,
            commands: {params, load: () => ({start: 0, plane: 0}), feedback: () => feedback++,
                draw: (pipeline: PipelineState) => draws.push(pipeline)},
        }) as {drawOptimized(data: ArrayBuffer, batches: OptimizedBatchTransfer[], vertices: Uint8Array,
            indices: Uint32Array, slot: number): void};
        const buffer = new OptimizedDrawBuffer();
        const vertex = new Uint8Array(12);
        for (const through of [true, false]) {
            state.data[GpuOpCodes.PMSKC] = through ? 0xff0000 : 0xffffff;
            state.data[GpuOpCodes.VERTEXTYPE] = (NumericEnum.Float << 7) | (Number(through) << 23);
            buffer.reset();
            buffer.addVertices(vertex, 1, vertex.length);
            const batch = buffer.createBatch(state, PrimitiveType.Points);
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, [batch]);
            driver.drawOptimized(transfer.buffer, transfer.batches, buffer.getData(), Uint32Array.of(0), 0);
        }
        assert.equal(JSON.stringify(ranges), '[[0,65535],[10000,50000]]');
        assert.equal(draws.length, 2);
        assert.ok(draws.every(draw => draw.depthCompare === 'greater-equal' && draw.depthWriteEnabled));
        assert.equal(feedback, 0);
        assert.equal(draws.map(draw => draw.writeMask).join(), '3,0');
    });

    it('keeps an LCD viewport when a narrower projected region extends below the screen', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        state.data[GpuOpCodes.VIEWPORTX1] = float24(240);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.REGION2] = state.data[GpuOpCodes.SCISSOR2] = 262 | (299 << 10);
        assert.equal(renderHeight(state.data), 272);
        state.data[GpuOpCodes.REGION2] = 330 | (328 << 10);
        assert.equal(renderHeight(state.data), 272);
        // Through-mode sprites ignore the viewport. Full-width offscreen
        // targets and explicitly tall viewports also need the extra rows.
        state.data[GpuOpCodes.VERTEXTYPE] = 1 << 23;
        assert.equal(renderHeight(state.data), 329);
        state.data[GpuOpCodes.VERTEXTYPE] = 0;
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-165);
        assert.equal(renderHeight(state.data), 329);
        state.data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        state.data[GpuOpCodes.REGION2] = 511 | (319 << 10);
        assert.equal(renderHeight(state.data), 320);
    });

    it('restores the saved scanout without replaying offscreen passes into the display', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x88000;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        memory.sw(address, 0x11223344);
        memory.sw(address + 512 * 4, 0x55667788);
        const preview = {};
        let copied = false, uploads = 0, redraws = 0;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, ratio: 2, width: 1024, height: 544, scratch: {color: preview},
            context: {getCurrentTexture: () => ({})},
            device: {
                createCommandEncoder: () => ({
                    copyTextureToTexture(source: {texture: GPUTexture}) { copied = source.texture === preview; },
                    finish() {},
                }),
                queue: {submit() {}, writeTexture(dst: {texture: GPUTexture}, pixels: Uint32Array, layout: GPUTexelCopyBufferLayout) {
                    uploads++;
                    assert.equal(dst.texture, preview);
                    const rowStride = layout.bytesPerRow! / Uint32Array.BYTES_PER_ELEMENT;
                    assert.equal(pixels[rowStride + 1], 0x11223344);
                    assert.equal(pixels[rowStride * 2], 0x55667788);
                }},
            }, stats: new GpuStats(),
        });
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            frame, lastTransferNormal: new Float32Array(3), lastTransferTexcoord: new Float32Array(2),
            carriedNormal: new Float32Array(3), carriedTexcoord: new Float32Array(2),
            redrawLastTransfer() { redraws++; },
        });
        const state = {transfer: null, normal: new Float32Array(3), texcoord: new Float32Array(2),
            transferNormal: new Float32Array(3), transferTexcoord: new Float32Array(2)};
        const scanout = {address, bufferWidth: 512, pixelFormat: PixelFormat.RGBA_8888};
        driver.restoreFrame({...state, scanout});
        assert.ok(copied);
        assert.equal(uploads, 1);
        assert.equal(redraws, 0);
        driver.restoreFrame({...state, scanout: {...scanout, address: 0}});
        driver.restoreFrame(state);
        assert.equal(redraws, 2);
    });

    it('reuses resident color and stencil across swaps until the guest touches VRAM', async () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        let uploads = 0, stencilRestores = 0, stencilSaves = 0, stagingCopies = 0, downloads = 0;
        const presented: GPUTexture[] = [];
        let copySize: number[] = [];
        let lastCopy: number[] = [];
        const snapshots: FramebufferReadbackRows[] = [];
        const packRows: number[] = [];
        const packColumns: number[] = [];
        const packUniformWrites: number[][] = [];
        const encoder = {
            beginRenderPass: () => ({end() {}}),
            beginComputePass: () => ({setPipeline() {}, setBindGroup() {},
                dispatchWorkgroups(x: number, y: number) { packColumns.push(x); packRows.push(y); }, end() {}}),
            copyBufferToBuffer(_source: GPUBuffer, sourceOffset: number, _destination: GPUBuffer, destinationOffset: number, size: number) {
                stagingCopies++;
                lastCopy = [sourceOffset, destinationOffset, size];
            }, copyTextureToBuffer() { stencilSaves++; }, finish() {},
            copyBufferToTexture() { stencilRestores++; },
            copyTextureToTexture(source: GPUTexelCopyTextureInfo, _dst: unknown, size: number[]) {
                presented.push(source.texture);
                copySize = size;
            },
        } as unknown as GPUCommandEncoder;
        const device = {
            createTexture: () => ({createView: () => ({}), destroy() {}}),
            createBuffer: ({size}: GPUBufferDescriptor) => ({size, mapAsync: async () => {},
                getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {}}),
            createShaderModule: () => ({}), createBindGroup: () => ({}),
            createComputePipeline: () => ({getBindGroupLayout: () => ({})}),
            createCommandEncoder: () => encoder,
            queue: {submit() {}, writeBuffer(buffer: GPUBuffer, _offset: number, data: Uint32Array) {
                if (buffer.size === 16 && data.length === 4) packUniformWrites.push(Array.from(data));
            }, writeTexture() { uploads++; }},
        } as unknown as GPUDevice;
        const lazyReadback = {capture(size: number, rows: FramebufferReadbackRows) {
            snapshots.push(rows);
            const buffer = {size} as GPUBuffer;
            return {buffer, snapshot: new FramebufferSnapshot(() => {
                downloads++;
                return new Uint32Array(size / 4).fill(0xffffffff);
            }, undefined, buffer)};
        }};
        const canvas = {getCurrentTexture: () => ({})} as GPUCanvasContext;
        const stats = new GpuStats();
        const frame = new Framebuffer(device, canvas, memory, stats, 2, false,
            lazyReadback as unknown as LazyFramebufferReadback);
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        const select = (offset: number) => {
            state.data[GpuOpCodes.FRAMEBUFPTR] = offset;
            frame.select(state, false, encoder);
        };

        select(0);
        const front = frame.color;
        frame.markColorRows(0, frame.height);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(stagingCopies, 0);

        const previousUniformWrites = packUniformWrites.length;
        const previousPacks = packRows.length;
        assert.ok(previousUniformWrites > 0);
        frame.markColorRows(0, frame.height);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(packUniformWrites.length, previousUniformWrites);
        assert.equal(packRows.length, previousPacks + 1);

        select(0x88000);
        assert.ok(front !== frame.color);
        const back = frame.color;
        const display = {address: Memory.DEFAULT_FRAME_ADDRESS, bufferWidth: 512, pixelFormat: PixelFormat.RGBA_8888};
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(presented.length, 1);
        assert.equal(presented[0], front);
        assert.equal(frame.color, back);
        assert.equal(downloads, 0);
        frame.allowLazyReadback = false;
        frame.markColorRows(0, frame.height);
        frame.stage(encoder);
        assert.equal(await frame.readback(), false);
        assert.equal(packUniformWrites.length, previousUniformWrites + 1);
        assert.equal(packUniformWrites[packUniformWrites.length - 1][2], 272);
        const backDisplay = {...display, address: display.address + 0x88000};
        assert.equal(frame.presentDisplay(backDisplay), true);
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(presented.length, 3);
        assert.equal(presented[1], back);
        assert.equal(presented[2], front);
        assert.equal(stagingCopies, 1);
        select(0);
        assert.equal(frame.color, front);
        // Two native RGBA uploads seeded the front and back surfaces. The
        // third stencil copy rebinds the resident front without another upload.
        assert.equal(stats.webgpuUploadBytes, 2 * 512 * 272 * 4);
        assert.equal(uploads, 0);
        assert.equal(stencilRestores, 3);

        memory.sw(Memory.DEFAULT_FRAME_ADDRESS + 0x88000, 0xfedcba98);
        assert.equal(frame.presentDisplay(backDisplay), false);
        select(0x88000);
        // Lazy readback is off, so this reload uses both scaled textures.
        assert.equal(uploads, 2);
        assert.equal(stencilRestores, 3);

        const base = Memory.DEFAULT_FRAME_ADDRESS;
        assert.equal(memory.lwu(base), 0xffffffff);
        frame.allowLazyReadback = true;
        // Reading the front surface on the CPU does not change its scaled
        // pixels. Reselect it and restore the stencil without uploading VRAM.
        const bytesBefore = stats.webgpuUploadBytes;
        select(0);
        assert.equal(stats.webgpuUploadBytes, bytesBefore);
        assert.equal(stencilRestores, 4);
        // A mutable memory view can change a byte without marking a dirty span.
        select(0x88000);
        const last = base + 512 * 272 * 4 - 1;
        memory.getPointerU8Array(last, 1)[0] = 17;
        const beforeEdit = stats.webgpuUploadBytes;
        select(0);
        assert.equal(stats.webgpuUploadBytes - beforeEdit, 512 * 272 * 4);
        frame.markColorRows(4, 8);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(JSON.stringify(snapshots[snapshots.length - 1]),
            JSON.stringify({firstColorRow: 2, colorRows: 4, depthRows: 0, stencil: true, columns: 512}));
        assert.equal(packRows[packRows.length - 1], 1);
        const before = downloads;
        // The coverage is in host pixels at 2× and only rows 2 through 5 are modified.
        assert.equal(memory.lwu(base + 512 * 4 * 64), 0xffffffff);
        assert.equal(downloads, before);
        assert.equal(memory.lwu(base + 512 * 4 * 2), 0xffffffff);
        assert.equal(downloads, before + 1);

        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        select(0x140000);
        const before565 = uploads;
        frame.ensureColorRows(4, 8);
        frame.markColorRows(4, 8);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(uploads, before565 + 1);
        select(0x150000);
        frame.ensureColorRows(0, 8);
        frame.markColorRows(0, 8);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);

        // Rebinding the first target only needs the rows it already has on the GPU.
        const beforeRebind = downloads;
        select(0x140000);
        frame.ensureColorRows(4, 8);
        assert.equal(uploads, before565 + 2);
        assert.equal(downloads, beforeRebind);
        frame.ensureColorRows(2, 12);
        frame.markColorRows(2, 12);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(JSON.stringify(snapshots[snapshots.length - 1]),
            JSON.stringify({firstColorRow: 1, colorRows: 6, depthRows: 0, stencil: false, columns: 512}));
        assert.equal(uploads, before565 + 4);
        assert.equal(downloads, beforeRebind);
        assert.equal(memory.lhu(base + 0x140000 + 2 * 512 * 2), 0xffff);
        assert.equal(downloads, beforeRebind + 1);

        memory.sh(base + 0x140000 + 3 * 512 * 2, 0x0400);
        select(0x140000);
        frame.ensureColorRows(6, 2);
        assert.equal(uploads, before565 + 5);
        const beforeStage = packRows.length;
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(packRows.length, beforeStage);

        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 64;
        select(0x10000);
        const firstEffectTarget = frame.color;
        for (let offset = 0x20000; offset <= 0x70000; offset += 0x10000) select(offset);
        select(0x10000);
        assert.equal(frame.color, firstEffectTarget);
        assert.equal(frame.presentDisplay(display), true);
        assert.equal(frame.color, firstEffectTarget);

        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        select(0x90000);
        frame.markColorRows(0, frame.height);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        const beforeAlias = downloads;
        const aliasedDisplay = {...display, address: display.address + 0x90000};
        assert.equal(frame.presentDisplay(aliasedDisplay), true);
        select(0x90400);
        assert.equal(lastCopy.join(), [0x400, 0, 512 * 272 * 4 - 0x400].join());
        frame.markColorRows(0, frame.height);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        assert.equal(frame.presentDisplay(aliasedDisplay), false);
        assert.equal(downloads, beforeAlias);

        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.SCISSOR2] = 511 | (63 << 10);
        const beforeCopies = stagingCopies;
        select(0x90800);
        assert.ok(stagingCopies > beforeCopies);
        assert.equal(downloads, beforeAlias);

        assert.equal(memory.lwu(base + 0x90400), 0xffffffff);
        assert.equal(frame.presentDisplay({...display, address: base + 0x90400}), true);

        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        select(0xf0000);
        frame.markColorRows(0, 65 * frame.ratio);
        frame.stage(encoder);
        assert.equal(frame.readback(), true);
        const beforeReinterpret = downloads;
        const beforeReinterpretCopies = stagingCopies;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 1024;
        state.data[GpuOpCodes.SCISSOR1] = 2 << 10;
        state.data[GpuOpCodes.SCISSOR2] = 511 | (60 << 10);
        select(0xf0000);
        frame.ensureColorRows(2 * frame.ratio, 59 * frame.ratio);
        assert.equal(stagingCopies - beforeReinterpretCopies, 59);
        assert.equal(lastCopy.join(), [60 * 512 * 4, 58 * 512 * 2, 512 * 2].join());
        assert.equal(downloads, beforeReinterpret);

        // A wide scissor can cover most of VRAM even when the first sprite
        // needs only a small portion of the previous target.
        state.data[GpuOpCodes.SCISSOR1] = 0;
        state.data[GpuOpCodes.SCISSOR2] = 511 | (252 << 10);
        select(0xf0800);
        const beforeSprite = stagingCopies;
        frame.ensureColorRows(0, 33 * frame.ratio, encoder);
        assert.equal(stagingCopies - beforeSprite, 33);
        assert.equal(lastCopy.join(), [33 * 512 * 4, 32 * 512 * 2, 512 * 2].join());
        assert.equal(downloads, beforeReinterpret);
        frame.ensureColorRows(0, 33 * frame.ratio, encoder);
        assert.equal(stagingCopies - beforeSprite, 33);
        frame.dispose();

        // The scene and its small effect each keep a separate depth plane.
        // A second scene color shares the first plane and must evict its stencil.
        const paired = new Framebuffer(device, canvas, new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE),
            new GpuStats(), 2, false, lazyReadback as unknown as LazyFramebufferReadback);
        const drawPair = (offset: number, z: number) => {
            const size = offset === 0x154000 ? 64 : 512;
            state.data[GpuOpCodes.FRAMEBUFPTR] = offset;
            state.data[GpuOpCodes.FRAMEBUFWIDTH] = size;
            state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            state.data[GpuOpCodes.REGION2] = state.data[GpuOpCodes.SCISSOR2] = (size - 1) | (Math.min(271, size - 1) << 10);
            state.data[GpuOpCodes.VIEWPORTX1] = MathFloat.reinterpretFloatAsInt(size / 2) >>> 8;
            state.data[GpuOpCodes.VIEWPORTY1] = MathFloat.reinterpretFloatAsInt(-Math.min(272, size) / 2) >>> 8;
            state.data[GpuOpCodes.ZBUFPTR] = z;
            state.data[GpuOpCodes.ZBUFWIDTH] = z === 0x110000 ? 512 : 64;
            paired.select(state, true, encoder);
            assert.equal(paired.rows, Math.min(272, size));
            paired.markColorRows(0, paired.height);
            paired.stage(encoder);
            assert.equal(paired.readback(), true);
        };
        drawPair(0, 0x110000);
        drawPair(0x154000, 0x158000);
        stencilRestores = stencilSaves = 0;
        drawPair(0, 0x110000);
        drawPair(0x154000, 0x158000);
        assert.equal(stencilRestores, 0);
        assert.equal(stencilSaves, 0);
        drawPair(0x88000, 0x110000);
        assert.equal(stencilSaves, 1);
        drawPair(0, 0x110000);
        assert.equal(stencilSaves, 2);
        assert.equal(stencilRestores, 2);
        // Move the effect to a third depth plane, then reuse the original.
        drawPair(0x154000, 0x15c000);
        assert.equal(stencilSaves, 3);
        assert.equal(stencilRestores, 3);
        drawPair(0, 0x110000);
        drawPair(0x154000, 0x158000);
        assert.equal(stencilSaves, 4);
        assert.equal(stencilRestores, 4);
        paired.dispose();

        // A 512x320 render target is sampled into a separate 480x272 display.
        const tall = new Framebuffer(device, canvas, memory, new GpuStats(), 2, false,
            lazyReadback as unknown as LazyFramebufferReadback, 320);
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0x88000;
        state.data[GpuOpCodes.REGION2] = 511 | (319 << 10);
        state.data[GpuOpCodes.SCISSOR2] = 512 | (320 << 10);
        state.data[GpuOpCodes.ZBUFPTR] = 0x128000;
        state.data[GpuOpCodes.ZBUFWIDTH] = 512;
        tall.select(state, true, encoder);
        assert.equal(tall.rows, 320);
        tall.markColorRows(0, tall.height);
        tall.stage(encoder);
        assert.equal(tall.readback(), true);
        assert.equal(snapshots[snapshots.length - 1].colorRows, 320);
        assert.equal(snapshots[snapshots.length - 1].depthRows, 320);
        assert.equal(packRows[packRows.length - 1], 40);
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0x178000;
        state.data[GpuOpCodes.REGION2] = 479 | (271 << 10);
        state.data[GpuOpCodes.SCISSOR2] = 480 | (272 << 10);
        tall.select(state, false, encoder);
        assert.equal(tall.rows, 272);
        tall.markColorRows(0, tall.height);
        tall.stage(encoder);
        assert.equal(tall.readback(), true);
        assert.equal(snapshots[snapshots.length - 1].colorRows, 272);
        assert.ok(tall.presentDisplay({...display, address: display.address + 0x178000}));
        assert.equal(copySize.join(), '1024,544');

        // A GE list follows the 128x128 depth target in VRAM. A shorter
        // scissor later in the same submission must retain the first draw.
        const skyList = base + 0x1680c0;
        const maxZ = (GpuOpCodes.MAXZ << 24) | 946;
        memory.sw(skyList, maxZ);
        state.data[GpuOpCodes.ZBUFPTR] = 0x15c000;
        state.data[GpuOpCodes.ZBUFWIDTH] = 128;
        state.data[GpuOpCodes.SCISSOR2] = 127 | (127 << 10);
        tall.select(state, true, encoder);
        state.data[GpuOpCodes.SCISSOR2] = 127 | (63 << 10);
        tall.select(state, true, encoder);
        tall.stage(encoder);
        assert.equal(tall.readback(), true);
        assert.equal(snapshots[snapshots.length - 1].depthRows, 128);
        assert.equal(snapshots[snapshots.length - 1].columns, 128);
        assert.equal(packColumns[packColumns.length - 1], 4);
        const beforeList = downloads;
        memory.lwu(base + 0x164000);
        assert.equal(memory.readGeWord(skyList >>> 2) >>> 0, maxZ >>> 0);
        assert.equal(downloads, beforeList);

        state.data[GpuOpCodes.SCISSOR2] = 0;
        tall.select(state, true, encoder);
        tall.stage(encoder);
        assert.equal(tall.readback(), true);
        assert.equal(snapshots[snapshots.length - 1].depthRows, 272);

        // A 64x64 offscreen pass may retain the LCD viewport and tighten
        // its scissor for individual draws. Its tail is unrelated VRAM.
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0x154000;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 64;
        state.data[GpuOpCodes.ZBUFPTR] = 0x158000;
        state.data[GpuOpCodes.ZBUFWIDTH] = 64;
        state.data[GpuOpCodes.REGION2] = state.data[GpuOpCodes.SCISSOR2] = 63 | (63 << 10);
        tall.select(state, true, encoder);
        assert.equal(tall.rows, 64);
        state.data[GpuOpCodes.SCISSOR2] = 15 | (15 << 10);
        assert.ok(!tall.changesTarget(state, true));
        tall.markColorRows(0, 64 * tall.ratio);
        tall.stage(encoder);
        assert.equal(tall.readback(), true);
        assert.equal(snapshots[snapshots.length - 1].columns, 64);
        assert.equal(packColumns[packColumns.length - 1], 2);
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0;
        tall.select(state, false, encoder);
        const beforeReturn = downloads;
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0x154000;
        tall.select(state, true, encoder);
        assert.equal(downloads, beforeReturn);
        state.data[GpuOpCodes.SCISSOR2] = 63 | (75 << 10);
        tall.select(state, true, encoder);
        assert.equal(tall.rows, 272);

        // Two consecutive 128x64 RGBA targets share the same depth bank.
        // Rebinding the first must not pull the second or its own pixels into RAM.
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 128;
        state.data[GpuOpCodes.REGION2] = state.data[GpuOpCodes.SCISSOR2] = 127 | (63 << 10);
        state.data[GpuOpCodes.VIEWPORTX1] = MathFloat.reinterpretFloatAsInt(64) >>> 8;
        state.data[GpuOpCodes.VIEWPORTY1] = MathFloat.reinterpretFloatAsInt(-32) >>> 8;
        for (const offset of [0x88000, 0x90000]) {
            state.data[GpuOpCodes.FRAMEBUFPTR] = offset;
            tall.select(state, false, encoder);
            assert.equal(tall.rows, 64);
            tall.markColorRows(0, 64 * tall.ratio);
            tall.stage(encoder);
            assert.equal(tall.readback(), true);
        }
        const beforeEffects = downloads;
        state.data[GpuOpCodes.FRAMEBUFPTR] = 0x88000;
        state.data[GpuOpCodes.SCISSOR2] = 95 | (31 << 10);
        tall.select(state, false, encoder);
        assert.equal(tall.rows, 64);
        assert.equal(downloads, beforeEffects);
        state.data[GpuOpCodes.SCISSOR2] = 127 | (64 << 10);
        tall.select(state, false, encoder);
        assert.equal(tall.rows, 272);
        tall.dispose();
    });

    it('keeps complete texture rows resident when an adjacent target overwrites the first rows', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 256, pitch = width * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
        });
        let downloads = 0;
        const store = (start: number, rows: number, value: number) => {
            const pixels = new Uint32Array(512 * rows);
            for (let y = 0; y < rows; y++) pixels.fill(value + y, y * 512, y * 512 + width);
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address: start, stride: width, width, rows, format: PixelFormat.RGBA_8888, bytes: 4}, snapshot, 0, rows);
            snapshot.release();
        };
        store(address + 4 * pitch, 4, 20);
        store(address, 5, 10);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0308;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const texture = frame.captureTexture(state.texture)!;
        assert.equal(downloads, 0);
        const saved = new Uint32Array(texture.read().buffer);
        assert.ok(saved.every((pixel, i) => {
            const row = Math.floor(i / width);
            return pixel === (row < 5 ? 10 + row : 20 + row - 4);
        }));
        texture.release();
        // A partial overwrite must never be treated as a complete GPU row.
        memory.deferVramWrite(address + 6 * pitch, 4, 4, bytes => {
            if (bytes) new DataView(bytes.buffer, bytes.byteOffset).setUint32(0, 99, true);
        }, address + 6 * pitch, {writtenRowBytes: 4, replaceOverlaps: true});
        const changed = frame.captureTexture(state.texture)!;
        const result = new Uint32Array(changed.read().buffer);
        assert.equal(result[6 * width], 99);
        assert.equal(result[6 * width + 1], 22);
        assert.equal(result[7 * width], 23);
        changed.release();
    });

    for (const [width, format] of [
        [512, PixelFormat.RGBA_8888], [256, PixelFormat.RGBA_8888], [512, PixelFormat.RGBA_5551],
    ]) it(`keeps depth inside a ${width}-wide ${PixelFormat[format]} texture resident until a guest read`, () => {
        const bytes = PixelConverter.getSizeInBytes(format, 1);
        const height = bytes === 2 ? 272 : 320;
        const address = Memory.DEFAULT_FRAME_ADDRESS + 512 * 272 * bytes;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const depth = address + width * height * bytes;
        const depthStride = width === 512 ? 512 : 128;
        const pixels = new Uint32Array(512 * height * 2);
        pixels[0] = 0xff123456;
        for (let i = 0; i < 512 * height; i++) pixels[512 * height + i] = (i * 13 + 19) & 0xffff;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, capacity: height, depthStride, depthOffset: depth - Memory.DEFAULT_FRAME_ADDRESS, endDepthRow: height,
            target: {rows: height}, surfaces: new Map(), colorWrites: new Map(), depthWrites: new Map(),
            decodeDepth: [{}, {}, {}, {}], residentTextures: new WeakMap(),
        });
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        const target = {address, stride: width, width, rows: height, format, bytes};
        frame.storeColor(target, snapshot, 0, height);
        frame.storeDepth(frame.depthOffset, depthStride, snapshot);
        snapshot.release();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = width === 512 ? 0x0909 : 0x0908;
        state.data[GpuOpCodes.TPSM] = format;
        const depthBytes = depthStride * height * 2;
        memory.sw(depth + depthBytes, 0x1234);
        const texture = frame.captureTexture(state.texture)!;
        assert.equal(downloads, 0);
        const saved = texture.read();
        const start = width * height * bytes;
        const view = new DataView(saved.buffer);
        if (bytes === 4) assert.equal(view.getUint32(0, true), pixels[0]);
        else assert.equal(view.getUint16(0, true), PixelConverter.packFramebufferColor(format, pixels[0], 0, 0xff));
        if (start + depthBytes < saved.length) assert.equal(view.getUint32(start + depthBytes, true), 0x1234);
        const physical = memory.readBytes(depth, Math.min(depthBytes, saved.length - start)).slice();
        assert.ok(physical.every((value, i) => value === saved[start + i]));
        assert.equal(downloads, 1);
        memory.sw(depth, 0x11223344);
        const changed = frame.captureTexture(state.texture)!;
        assert.equal(new DataView(changed.read().buffer).getUint32(start, true), 0x11223344);
        texture.release();
        changed.release();
    });

    it('keeps narrow texture rows resident across offset framebuffer writes, including the final short row', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const address = base + 256 * 4, format = PixelFormat.RGBA_8888;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), depthWrites: new Map(), restoreRGBA: {}, residentTextures: new WeakMap(),
        });
        let reads = 0;
        const store = (address: number, rows: number, tag: number) => {
            const pixels = Uint32Array.from({length: drawWidth * rows}, (_, i) => tag + i);
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address, width: drawWidth, stride: drawWidth, bytes: 4, format}, snapshot, 0, rows);
            snapshot.release();
        };
        store(base, 8, 10000);
        store(address, 3, 20000);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        state.data[GpuOpCodes.TSIZE0] = 0x0307; // 128 visible pixels in each of eight 512-pixel rows.
        state.data[GpuOpCodes.TPSM] = format;
        const original = frame.captureTexture(state.texture)!;
        const copies: number[][] = [];
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}})};
        const encoder = {copyBufferToTexture(source: {offset: number}, dest: {origin: number[]}, size: number[]) {
            copies.push([source.offset, ...dest.origin, ...size]);
        }};
        original.upload(device, encoder, new GpuStats());
        assert.equal(copies.length, 2);
        assert.equal(copies[0].join(), [0, 0, 0, 128, 3].join());
        assert.equal(copies[1].join(), [3 * pitch + 256 * 4, 0, 3, 128, 5].join());
        assert.equal(reads, 0);
        const split = address + 5 * pitch + 127 * 4;
        memory.deferVramWrite(split, 4, 4, dst => dst?.fill(0xce), split, {replaceOverlaps: true, writtenRowBytes: 4});
        const changed = frame.captureTexture(state.texture)!;
        assert.equal(reads, 1);
        const before = new Uint32Array(original.read().buffer), after = new Uint32Array(changed.read().buffer);
        for (let y = 0; y < 8; y++) for (const x of [0, 127]) {
            const i = y * drawWidth + x;
            assert.equal(before[i], (y < 3 ? 20000 : 10000 + 256) + i);
            assert.equal(after[i], y === 5 && x === 127 ? 0xcececece : before[i]);
        }
        original.release();
        changed.release();
    });

    it('keeps the tail of a narrow texture in a wider framebuffer without sampling row padding', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x110000;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
        });
        let downloads = 0;
        const store = (width: number, rows: number) => {
            const pixels = Uint32Array.from({length: drawWidth * rows}, (_, i) => width * 100000 + i);
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {pixels} as any);
            frame.storeColor({address, stride: width, width, rows, format: PixelFormat.RGBA_8888, bytes: 4}, snapshot, 0, rows);
            snapshot.release();
        };
        store(256, 136);
        store(64, 34);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 64;
        state.data[GpuOpCodes.TSIZE0] = 0x0606;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const texture = frame.captureTexture(state.texture)!;
        assert.equal(downloads, 0);
        const gpu = new Uint32Array(64 * 64);
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}})};
        const encoder = {copyBufferToTexture(src: {offset: number, bytesPerRow: number, buffer: {pixels: Uint32Array}},
                                            dst: {origin: number[]}, [width, height]: number[]) {
            assert.equal(src.bytesPerRow % 256, 0);
            for (let y = 0; y < height; y++) {
                const offset = (src.offset + y * src.bytesPerRow) / 4;
                gpu.set(src.buffer.pixels.subarray(offset, offset + width), (dst.origin[1] + y) * 64 + dst.origin[0]);
            }
        }};
        texture.upload(device, encoder, new GpuStats());
        assert.equal(downloads, 0);
        const saved = new Uint32Array(texture.read().buffer);
        assert.ok(saved.every((pixel, i) => {
            const width = i < 34 * 64 ? 64 : 256;
            return pixel === gpu[i] && pixel === width * 100000 + Math.floor(i / width) * drawWidth + i % width;
        }));
        texture.release();
    });

    it('reinterprets the tail of a narrow 565 texture from wider 5551 rows', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), decode16: [{}],
        });
        let downloads = 0;
        for (const [offset, width, rows, format] of [[0, 64, 64, PixelFormat.RGBA_5650],
            [8192, 256, 48, PixelFormat.RGBA_5551]]) {
            const pixels = Uint32Array.from({length: drawWidth * rows}, (_, i) =>
                PixelConverter.unpackToRGBA(format, i * 19 & 0xffff));
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address: base + offset, stride: width, width, rows, format, bytes: 2}, snapshot, 0, rows);
            snapshot.release();
        }
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 64;
        state.data[GpuOpCodes.TSIZE0] = 0x0806;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const texture = frame.captureTexture(state.texture)!;
        assert.equal(downloads, 0);
        const raw: Uint8Array = texture.read();
        assert.equal(downloads, 2);
        const ram = memory.readBytes(base, raw.length);
        assert.equal(raw.findIndex((byte, i) => byte !== ram[i]), -1);
        texture.release();
    });

    it('keeps a color suffix and a translated depth prefix resident in the same texture row', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, address = base + 0x170000;
        const rows = 272, pitch = 512 * 4, format = PixelFormat.RGBA_8888;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        memory.setEdramTranslation(0x1000);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0x1c0000, endDepthRow: 160, endDepthColumn: 256,
            depthWrites: new Map(), colorWrites: new Map(), decodeDepth: [], capacity: rows, restoreRGBA: {},
        });
        const pixels = Uint32Array.from({length: 512 * rows * 2}, (_, i) =>
            i < 512 * rows ? (0xff000000 | i) : (i * 13 + 19) & 0xffff);
        let reads = 0;
        const scene = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: 512, width: 512, rows, format, bytes: 4}, scene, 0, rows);
        frame.storeDepth(0x1c0000, 512, scene);
        scene.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXADDR0] = 0x170000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = format;
        data[GpuOpCodes.TWRAP] = 0x101;
        const captured = frame.captureTexture(state.texture, 171)!;
        assert.equal(reads, 0);
        const bytes: Uint8Array = captured.read().subarray(0, pitch * 171);
        const expected = memory.readBytes(address, bytes.length);
        assert.equal(bytes.findIndex((v, i) => v !== expected[i]), -1);
        captured.release();
    });

    it('keeps intact depth rows behind a color effect and merges a split row through RAM', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, rows = 272, width = 256, pitch = width * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0, endDepthRow: rows,
            depthWrites: new Map(), colorWrites: new Map(), decodeDepth: [], capacity: rows, restoreRGBA: {},
        });
        const pixels = Uint32Array.from({length: 512 * rows * 2}, (_, i) => (i * 13 + 19) & 0xffff);
        let reads = 0;
        const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeDepth(0, 512, snapshot);
        const format = PixelFormat.RGBA_8888;
        frame.storeColor({address, stride: width, width, rows, format, bytes: 4}, snapshot, 0, 137);
        snapshot.release();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0808;
        state.data[GpuOpCodes.TPSM] = format;
        const original = frame.captureTexture(state.texture)!;
        assert.equal(reads, 0);
        const split = 174 * pitch + 20;
        memory.deferVramWrite(address + split, 4, 4, dst => dst?.fill(0xce), address + split,
            {replaceOverlaps: true, writtenRowBytes: 4});
        const changed = frame.captureTexture(state.texture)!;
        assert.equal(reads, 1);
        const first: Uint8Array = original.read(), second: Uint8Array = changed.read();
        const actual = memory.readBytes(address, width * pitch);
        assert.equal(second.findIndex((value, i) => value !== actual[i]), -1);
        assert.equal(new DataView(second.buffer).getUint32(split, true), 0xcececece);
        assert.notEqual(new DataView(first.buffer).getUint32(split, true), 0xcececece);
        assert.ok(first.every((v, i) => (i >= split && i < split + 4) || v === second[i]));
        original.release();
        changed.release();
    });

    it('keeps a depth bank under nested 5551 passes when the texture pitch cuts across both surfaces', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, rows = 272, format = PixelFormat.RGBA_5551;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0, endDepthRow: rows,
            depthWrites: new Map(), colorWrites: new Map(), decodeDepth: [], capacity: rows, restoreRGBA: {},
        });
        let reads = 0;
        const make = (seed: number) => new FramebufferSnapshot(() => {
            reads++;
            return Uint32Array.from({length: 512 * rows * 2}, (_, i) =>
                i < 512 * rows ? Math.imul(i + seed, 0x13579bdf) : (i * 13 + seed) & 0xffff);
        }, undefined, {} as GPUBuffer);
        const depth = make(19);
        frame.storeDepth(0, 512, depth);
        depth.release();
        const draw = (offset: number, width: number, count: number) => {
            const image = make(count);
            frame.storeColor({address: address + offset, stride: width, width, rows, format, bytes: 2}, image, 0, count);
            image.release();
        };
        const capture = (offset: number, width: number, size: number) => {
            const state = new GpuState();
            state.data[GpuOpCodes.TEXADDR0] = offset;
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = size;
            state.data[GpuOpCodes.TPSM] = format;
            return frame.captureTexture(state.texture)!;
        };
        draw(0, 192, 96);
        const scene = capture(0, 192, 0x0708);
        assert.equal(reads, 0);
        draw(0xa000, 96, 48);
        const blur = capture(0xa000, 96, 0x0607);
        assert.equal(reads, 0);
        // The small target starts at column 128 of row 106. Preserve the
        // depth prefix, the two full source rows per line and the split ends.
        const combined = capture(0, 192, 0x0708);
        assert.equal(reads, 0);
        const original: Uint8Array = scene.read(), narrow: Uint8Array = blur.read(), mixed: Uint8Array = combined.read();
        const actual = memory.readBytes(address, 0xd000);
        assert.equal(mixed.findIndex((v, i) => v !== actual[i]), -1);
        assert.equal(narrow.findIndex((v, i) => v !== actual[i + 0xa000]), -1);
        assert.ok(original.every((v, i) => i >= 0xa000 || v === mixed[i]));
        assert.ok(original.some((v, i) => i >= 0xa000 && v !== mixed[i]));
        for (const texture of [scene, blur, combined]) texture.release();
    });

    it('replaces translated depth without reading older surfaces or discarding gaps between banks', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0, depthWrites: new Map(), decodeDepth: [],
        });
        for (const [translation, rows, offset, stride = 512, right = stride] of [
            [0x1000, 272, 0], [0x1000, 308, 0], [0x1000, 252, 0x9000], [0x800, 276, 0], [0x200, 277, 0],
            [0x1000, 271, 0, 512, 480], [0x800, 253, 0x800, 512, 256], [0x400, 7, 0x400, 128, 32],
            [0x400, 63, 0, 64], [0x400, 1, 0x2400, 64], [0x1000, 257, 0x1000, 128], [0x800, 5, 0, 16],
        ]) {
            memory.setEdramTranslation(translation);
            frame.depthStride = stride;
            frame.endDepthRow = rows;
            frame.endDepthColumn = right;
            frame.depthOffset = offset;
            const size = 0x50000;
            const expected = new Uint16Array(size / 2).fill(0xcafe);
            let reads = 0, releases = 0;
            memory.deferVramWrite(base, size, 1024, destination => {
                if (!destination) return;
                reads++;
                new Uint16Array(destination.buffer, destination.byteOffset, size / 2).fill(0xcafe);
            });
            for (const value of [0, 13]) {
                const pixels = new Uint32Array(512 * rows * 2);
                for (let i = 0; i < stride * rows; i++) {
                    if (i % stride >= right) continue;
                    const physical = memory.mapVramAddress(base + Memory.EDRAM_SIZE * 3 + offset + i * 2);
                    const sample = Math.floor(i / stride) * 512 + i % stride;
                    expected[(physical - base) / 2] = pixels[512 * rows + sample] = (i * value + 19) & 0xffff;
                }
                const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, () => releases++, {} as GPUBuffer);
                frame.storeDepth(offset, stride, snapshot);
                snapshot.release();
            }
            assert.equal(reads, 0);
            assert.equal(releases, 1);
            const data = memory.readBytes(base, size);
            const actual = new Uint16Array(data.buffer, data.byteOffset, size / 2);
            assert.equal(actual.findIndex((v, i) => v !== expected[i]), -1);
            assert.equal(reads, 2);
            assert.equal(releases, 2);
        }
    });

    it('leaves a packed color strip in the unused columns of translated depth', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, rows = 272;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0, endDepthRow: rows, endDepthColumn: 480,
            depthWrites: new Map(), colorWrites: new Map(), residentTextures: new WeakMap(), decodeDepth: [], capacity: rows,
        });
        const address = base + 0x20780;
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040400;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        data[GpuOpCodes.TSIZE0] = 0x0606;
        for (const translation of [0x1000, 0x800]) {
            memory.setEdramTranslation(translation);
            const color = new Uint32Array(512 * rows * 2).fill(0xff00ff00);
            const depth = new Uint32Array(512 * rows * 2).fill(0xffff);
            let reads = 0;
            const strip = new FramebufferSnapshot(() => { reads++; return color; }, undefined, {} as GPUBuffer);
            frame.storeColor({address, stride: 1024, width: 64, rows: 64, format: PixelFormat.RGBA_5650, bytes: 2}, strip, 0, 64);
            strip.release();
            const scene = new FramebufferSnapshot(() => { reads++; return depth; }, undefined, {} as GPUBuffer);
            frame.storeDepth(0, 512, scene);
            scene.release();
            const captured = frame.captureTexture(state.texture);
            assert.ok(captured);
            assert.equal(reads, 0);
            const result = captured!.read();
            assert.equal(new DataView(result.buffer, result.byteOffset).getUint16(0, true), 0x07e0);
            captured!.release();
            memory.flushVramWrites();
            for (let y = 0; y < 64; y++) {
                assert.equal(memory.lhu(address + y * 2048 - 2), 0xffff);
                assert.equal(memory.lhu(address + y * 2048), 0x07e0);
                assert.equal(memory.lhu(address + y * 2048 + 126), 0x07e0);
                // The row after the texture starts in the gap between translated banks.
                assert.equal(memory.lhu(address + y * 2048 + 128), y === 63 ? 0 : 0xffff);
            }
        }
    });

    it('samples a narrow RGB565 window and a split tail from 4096-byte translated depth', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, rows = 272;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        memory.setEdramTranslation(0x1000);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: 512, depthOffset: 0, endDepthRow: rows,
            depthWrites: new Map(), colorWrites: new Map(), decodeDepth: [], capacity: rows,
        });
        const pixels = Uint32Array.from({length: 512 * rows * 2}, (_, i) => (i * 13 + 19) & 0xffff);
        let reads = 0;
        const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeDepth(0, 512, snapshot);
        snapshot.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040400;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const capture = (offset: number, size: number) => {
            data[GpuOpCodes.TEXADDR0] = offset;
            data[GpuOpCodes.TSIZE0] = size;
            return frame.captureTexture(state.texture);
        };
        const window = capture(0x20780, 0x0606), tail = capture(0x48000, 0x0306);
        assert.ok(window && tail);
        assert.equal(capture(0x40000, 0x0306), undefined);
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040060; // Expanded pitch is not a multiple of WebGPU's 256 bytes.
        assert.equal(capture(0x20780, 0x0607), undefined);
        assert.equal(reads, 0);
        memory.setEdramTranslation(0x400);
        for (const [offset, height, image] of [[0x20780, 64, window], [0x48000, 8, tail]] as const) {
            const saved = image!.read();
            for (let y = 0; y < height; y++) {
                const row = memory.readBytes(base + offset + y * 2048, 128);
                assert.ok(row.every((value, i) => value === saved[y * 2048 + i]));
            }
            image!.release();
        }
        assert.equal(reads, 1);
    });

    it('keeps original CLUT32 indices for saved batches and rejects partial color views', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 64, pitch = width * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [{}],
        });
        const pixels = Uint32Array.from({length: drawWidth * 66}, (_, i) => Math.imul(i, 0x13579bdf));
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: width, width, rows: 66, format: PixelFormat.RGBA_8888, bytes: 4}, snapshot, 2, 66);
        snapshot.release();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0606;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
        for (const offset of [0, pitch, 2 * pitch + 4, 3 * pitch]) {
            state.data[GpuOpCodes.TEXADDR0] = offset;
            assert.equal(frame.captureTexture(state.texture), undefined);
        }
        state.data[GpuOpCodes.TEXADDR0] = 2 * pitch;
        const source = frame.captureTexture(state.texture);
        assert.ok(source);
        assert.equal(downloads, 0);
        memory.sw(address + 2 * pitch, 123);
        assert.equal(frame.captureTexture(state.texture), undefined);
        const saved = new Uint32Array(source.read().buffer);
        assert.equal(saved.findIndex((v, i) => v !== pixels[(2 + Math.floor(i / width)) * drawWidth + i % width]), -1);
        assert.equal(downloads, 1);
        source.release();
    });

    it('keeps upright nearest through strips on the GPU without reading a wrapped eDRAM page', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x154000;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
        });
        const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => i + 1);
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: drawWidth, width: drawWidth, rows: 272, format: PixelFormat.RGBA_8888, bytes: 4},
            snapshot, 0, 272);
        snapshot.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const vertices = new Uint16Array(90);
        for (let x = 0; x <= 512; x += 64) {
            vertices.set([x,0,x,0,65270, x,272,x,272,65270], x / 64 * 10);
        }
        const draw = new OptimizedDrawBuffer(memory);
        const strip = (scale = 4) => {
            draw.setRenderer({fastTextureScale: scale, captureTexture: frame.captureTexture.bind(frame)});
            draw.reset();
            draw.addVertices(new Uint8Array(vertices.buffer), 18, vertices.byteLength);
            return draw.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const batch = strip();
        assert.equal(downloads, 0);
        const source = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(source);
        assert.equal(source['capturedRows'], 272);
        assert.equal(source['wrapLast'], false);
        const saved = new Uint32Array(source.read().buffer);
        assert.equal(saved.length, 512 * 512);
        assert.equal(pixels.findIndex((value, i) => value !== saved[i]), -1);
        assert.equal(downloads, 1);
        releaseResidentTexture(batch);
        assert.equal(getResidentTexture(strip(0)), undefined);
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(getResidentTexture(strip()), undefined);
        data[GpuOpCodes.TFLT] = 0;
        vertices[46] = 273;
        assert.equal(getResidentTexture(strip()), undefined);
        vertices[46] = 272;
        vertices[43] = 1;
        assert.equal(getResidentTexture(strip()), undefined);
    });

    it('keeps the filtered edge of a 5650 sprite resident across shifted 5551 targets', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0xcc000, pitch = drawWidth * 2;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {}, decode16: [{}],
        });
        let downloads = 0;
        const store = (address: number, rows: number, format: PixelFormat, rgba: number) => {
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return new Uint32Array(drawWidth * rows).fill(rgba);
            }, undefined, {} as GPUBuffer);
            frame.storeColor({address, stride: drawWidth, width: drawWidth, rows, format, bytes: 2}, snapshot, 0, rows);
            snapshot.release();
        };
        store(address, 272, PixelFormat.RGBA_5650, 0xff0000ff);
        store(address + 272 * pitch, 128, PixelFormat.RGBA_5551, 0xff00ff00);
        store(address + 272 * pitch + pitch / 2, 128, PixelFormat.RGBA_5551, 0xffff0000);

        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
        const vertices = Int16Array.of(0,0,0,0,0, 64,272,32,128,0, 64,0,32,0,0, 128,272,64,128,0);
        draw.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
        const batch = draw.createBatch(state, PrimitiveType.Sprites);
        const source = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(source);
        assert.equal(downloads, 0);
        assert.equal(source['capturedRows'], 274);
        const read = new Uint16Array(source.read().buffer);
        assert.equal(read[271 * drawWidth], 0x001f);
        assert.equal(read[272 * drawWidth], 0x83e0);
        assert.equal(read[272 * drawWidth + drawWidth / 2], 0xfc00);
        assert.equal(read[273 * drawWidth], 0xfc00);
        assert.equal(read[274 * drawWidth], 0);
        releaseResidentTexture(batch);
    });

    it('caps the captured height of offset 5551 sprites in a 256-row texture', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        data[GpuOpCodes.TSIZE0] = 0x0808;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const capture = () => {
            const draw = new OptimizedDrawBuffer(memory);
            let rows: number | undefined;
            draw.setRenderer({fastTextureScale: 4, captureTexture: (_, end) => { rows = end; return undefined; }});
            const vertices = Int16Array.of(0,0,-1,-2,0, 32,128,31,126,0, 0,0,1,2,0, 32,128,33,130,0);
            draw.addSpriteVertices(new Uint8Array(vertices.buffer), 4, new VertexInfo().setState(state));
            draw.createBatch(state, PrimitiveType.Sprites);
            return rows;
        };
        assert.equal(capture(), 130);
        data[GpuOpCodes.TWRAP] = 1;
        assert.equal(capture(), undefined);
    });

    it('bounds filtered CLUT16 sprite bands including the wrapped top tap and the lower margin', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0xcc000;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [null, null, {}], capacity: 272,
        });
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return new Uint32Array(drawWidth * 272); },
            undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: drawWidth, width: drawWidth, rows: 272, format: PixelFormat.RGBA_5551, bytes: 2},
            snapshot, 0, 272);
        snapshot.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0xcc000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const band = (top: number, bottom: number, scale = 4) => {
            const draw = new OptimizedDrawBuffer(memory);
            draw.setRenderer({fastTextureScale: scale, captureTexture: frame.captureTexture.bind(frame)});
            const sprites = Uint16Array.of(0,top,0,top || 1,0, 32,bottom,32,bottom,0,
                32,top,32,top || 1,0, 64,bottom,64,bottom,0);
            draw.addSpriteVertices(new Uint8Array(sprites.buffer), 4, new VertexInfo().setState(state));
            return draw.createBatch(state, PrimitiveType.Sprites);
        };
        for (const top of [0, 34, 238]) {
            const batch = band(top, top + 34);
            const source = getResidentTexture(batch) as ResidentFramebufferTexture;
            assert.ok(source);
            assert.equal(source['snapshots'][0].first, Math.max(0, top - 2));
            assert.equal(source['capturedRows'], top + 36);
            assert.equal(source['wrapLast'], top === 0);
            assert.equal(source['memoryRows'].length, top === 34 ? 0 : 1);
            releaseResidentTexture(batch);
        }
        assert.equal(downloads, 0);
        assert.equal(frame.captureTexture(state.texture), undefined);
        assert.equal(frame.captureTexture(state.texture, 36), undefined);
        assert.equal(getResidentTexture(band(0, 34, 0)), undefined);
        assert.equal(downloads, 1);
    });

    it('bounds clamped nearest copies to the visible triangle grid and all offset sprite rows', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const draw = new OptimizedDrawBuffer(memory);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        data[GpuOpCodes.SCISSOR2] = 479 | (271 << 10);
        let rows: number | undefined;
        const run = (vertices: Uint16Array, sprites = false, scale = 4) => {
            draw.reset();
            draw.setRenderer({fastTextureScale: scale, captureTexture: (_, end) => { rows = end; return undefined; }});
            const bytes = new Uint8Array(vertices.buffer);
            if (sprites) draw.addSpriteVertices(bytes, vertices.length / 5, new VertexInfo().setState(state));
            else draw.addVertices(bytes, vertices.length / 5, bytes.length);
            return draw.createBatch(state, sprites ? PrimitiveType.Sprites : PrimitiveType.Triangles).textureData!.length;
        };
        const tile = (y: number) => [0,y,0,y,0, 64,y,64,y,0, 0,y+32,0,y+32,0,
            64,y,64,y,0, 0,y+32,0,y+32,0, 64,y+32,64,y+32,0];
        const grid = new Uint16Array([...tile(0), ...tile(256)]);
        assert.equal(run(grid), 272 * 2048);
        assert.equal(rows, 272);
        data[GpuOpCodes.SCISSOR2] = 0;
        assert.equal(run(grid), 288 * 2048);
        assert.equal(run(grid, false, 0), 512 * 2048);
        grid[grid.length - 4]++;
        assert.equal(run(grid), 512 * 2048);
        assert.equal(rows, undefined);
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TSIZE0] = 0x0809;
        const sprites = Uint16Array.of(0,0,0,-2,0, 60,34,60,32,0, 0,33,0,34,0, 60,34,60,35,0);
        assert.equal(run(sprites, true), 34 * 2048);
        assert.equal(rows, 34);
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(run(sprites, true), 256 * 2048);
        data[GpuOpCodes.TFLT] = 0;
        sprites[16] = 35;
        assert.equal(run(sprites, true), 256 * 2048);

        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const copy = Uint16Array.of(0,0,0,0,0, 64,272,64,272,0, 64,0,64,0,0, 128,272,128,272,0);
        run(copy, true);
        assert.equal(rows, 272);
        data[GpuOpCodes.TFLT] = 0x101;
        run(copy, true);
        assert.equal(rows, 274);
        data[GpuOpCodes.TFLT] = 0;
        copy[6] = 273;
        run(copy, true);
        assert.equal(rows, undefined);
    });

    it('keeps nearest CLUT32 sprite copies on the GPU when only the sampled rows are resident', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x44000;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [{}],
        });
        const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => Math.imul(i, 0x13579bdf));
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: drawWidth, width: drawWidth, rows: 272, format: PixelFormat.RGBA_8888, bytes: 4},
            snapshot, 0, 272);
        snapshot.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x44000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer({fastTextureScale: 2, captureTexture: frame.captureTexture.bind(frame)});
        const sprites = Uint16Array.of(352,0,480,0,0, 384,272,512,272,0);
        draw.addSpriteVertices(new Uint8Array(sprites.buffer), 2, new VertexInfo().setState(state));
        const batch = draw.createBatch(state, PrimitiveType.Sprites);
        const source = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(source);
        assert.equal(downloads, 0);
        assert.equal(frame.captureTexture(state.texture, 273), undefined);
        assert.equal(frame.captureTexture(state.texture), undefined);
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(frame.captureTexture(state.texture, 272), undefined);
        const saved = new Uint32Array(source.read().buffer);
        assert.equal(saved.length, drawWidth * 512);
        assert.equal(saved[pixels.length - 1], pixels[pixels.length - 1]);
        releaseResidentTexture(batch);
    });

    it('keeps nearest CLUT32 bands inside a partial framebuffer without reading earlier rows', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [{}],
        });
        const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => Math.imul(i, 0x13579bdf));
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeColor({address, stride: drawWidth, width: drawWidth, rows: 272, format: PixelFormat.RGBA_8888, bytes: 4},
            snapshot, 63, 129);
        snapshot.release();
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
        const sprites = Uint16Array.of(32,64,32,64,0, 64,128,64,128,0, 64,64,64,64,0, 96,128,96,128,0);
        draw.addSpriteVertices(new Uint8Array(sprites.buffer), 4, new VertexInfo().setState(state));
        const batch = draw.createBatch(state, PrimitiveType.Sprites);
        const source = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(source);
        assert.equal(downloads, 0);
        assert.equal(frame.captureTexture(state.texture, 128, false, 62), undefined);
        assert.equal(frame.captureTexture(state.texture, 130, false, 64), undefined);
        // The last 64-row tile extends beyond the inclusive scissor. Its
        // texture coordinates start 32 rows below the destination.
        data[GpuOpCodes.SCISSOR2] = 479 | (96 << 10);
        const tail = Uint16Array.of(32,112,32,80,0, 64,176,64,144,0);
        draw.addSpriteVertices(new Uint8Array(tail.buffer), 2, new VertexInfo().setState(state));
        const clipped = draw.createBatch(state, PrimitiveType.Sprites);
        assert.ok(getResidentTexture(clipped));
        assert.equal(downloads, 0);
        releaseResidentTexture(clipped);
        data[GpuOpCodes.TFLT] = 0x101;
        assert.equal(frame.captureTexture(state.texture, 128, false, 64), undefined);
        const saved = new Uint32Array(source.read().buffer);
        assert.equal(saved[64 * drawWidth + 32], pixels[64 * drawWidth + 32]);
        assert.equal(saved[128 * drawWidth - 1], pixels[128 * drawWidth - 1]);
        releaseResidentTexture(batch);
    });

    it('retains the original CLUT32 words when a 16-bit pass covers the start of every row', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 64;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [{}], capacity: width,
        });
        let reads = 0;
        for (const bytes of [4, 2]) {
            const pixels = Uint32Array.from({length: drawWidth * width}, (_, i) => Math.imul(i + bytes, 0x13579bdf));
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address, stride: width * 4 / bytes, width, rows: width, bytes,
                format: bytes === 4 ? PixelFormat.RGBA_8888 : PixelFormat.RGBA_5650}, snapshot, 0, width);
            snapshot.release();
        }
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0606;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T32;
        const source = frame.captureTexture(state.texture);
        assert.ok(source);
        assert.equal(reads, 0);
        const expected = memory.readBytes(address, width * width * 4);
        assert.equal(reads, 2);
        assert.equal(frame.captureTexture(state.texture), undefined);
        const saved = source.read();
        assert.equal(expected.findIndex((byte, i) => byte !== saved[i]), -1);
        source.release();
    });

    it('keeps mirrored CLUT16 depth linear for saved batches and rejects stale or swizzled views', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const height = 272, offset = 0x110000, address = 0x04600000 + offset;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, capacity: height, depthStride: 512, depthOffset: offset, endDepthRow: height,
            target: {rows: height}, surfaces: new Map(), depthWrites: new Map(), colorWrites: new Map(), decodeDepth: [], clutPipelines: [{}],
        });
        const pixels = new Uint32Array(512 * height * 2);
        for (let i = 0; i < 512 * height; i++) pixels[512 * height + i] = (i * 13 + 19) & 0xffff;
        let downloads = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, {} as GPUBuffer);
        frame.storeDepth(offset, 512, snapshot);
        snapshot.release();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 512;
        state.data[GpuOpCodes.TSIZE0] = 0x0909;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T16;
        state.data[GpuOpCodes.TWRAP] = 0x101;
        state.data[GpuOpCodes.TMODE] = 1;
        assert.equal(frame.captureTexture(state.texture, 274), undefined);
        state.data[GpuOpCodes.TMODE] = 0;
        state.data[GpuOpCodes.TEXADDR0] = offset;
        assert.equal(frame.captureTexture(state.texture, 274), undefined);
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        memory.sw(address + height * 1024, 0x12345678);
        memory.sw(address + 511 * 1024, 0x87654321);
        // A bilinear reduction can tap both row 272 and row -1 (511).
        state.data[GpuOpCodes.TWRAP] = 0;
        state.data[GpuOpCodes.TFLT] = 0x101;
        state.data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
        const sprites = Uint16Array.of(0,0,0,0,0, 120,272,32,128,0, 120,0,32,0,0, 240,272,64,128,0);
        draw.addSpriteVertices(new Uint8Array(sprites.buffer), 4, new VertexInfo().setState(state));
        const batch = draw.createBatch(state, PrimitiveType.Sprites);
        const wrapped = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(wrapped);
        assert.equal(wrapped['capturedRows'], 274);
        state.data[GpuOpCodes.TWRAP] = 0x101;
        const source = frame.captureTexture(state.texture, 274);
        assert.ok(source);
        assert.equal(downloads, 0);
        const saved = new Uint16Array(source.read().buffer);
        assert.equal(downloads, 1);
        assert.equal(saved.subarray(0, 512 * height).findIndex((z, i) => z !== pixels[512 * height + i]), -1);
        assert.equal(saved[512 * height], 0x5678);
        const reduced = new Uint16Array(wrapped.read().buffer);
        assert.equal(reduced.subarray(0, 512 * 274).findIndex((z, i) => z !== saved[i]), -1);
        assert.equal(reduced[512 * 511], 0x4321);
        releaseResidentTexture(batch);
        memory.sw(address, 0x01020304);
        assert.equal(frame.captureTexture(state.texture, 274), undefined);
        source.release();
    });

    it('downloads shared color and depth on the first guest read and skips superseded snapshots', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        let downloads = 0, recycled = 0;
        const writeSnapshot = (color: number, depth: number) => {
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return Uint32Array.of(color, depth);
            }, () => { recycled++; });
            memory.deferVramWrite(address, 4, 4, snapshot.retain((bytes, pixels) => {
                new DataView(bytes.buffer, bytes.byteOffset).setUint32(0, pixels[0], true);
            }));
            memory.deferVramWrite(address + 64, 4, 4, snapshot.retain((bytes, pixels) => {
                new DataView(bytes.buffer, bytes.byteOffset).setUint32(0, pixels[1], true);
            }));
            snapshot.release();
        };

        writeSnapshot(0x12345678, 0x5678);
        writeSnapshot(0xfedcba98, 0x5432);
        assert.equal(downloads, 0);
        assert.equal(recycled, 1);
        assert.equal(memory.lwu(address + 64), 0x5432);
        assert.equal(downloads, 1);
        assert.equal(recycled, 1);
        assert.equal(memory.lwu(address), 0xfedcba98);
        assert.equal(downloads, 1);
        assert.equal(recycled, 2);
    });

    it('retains the copied rectangle and freezes its untouched padding when TRXKICK feeds a texture', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, dst = base + 0xcc000;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        for (const format of [PixelFormat.RGBA_5551, PixelFormat.RGBA_8888]) {
            const bytes = PixelConverter.getSizeInBytes(format, 1), pitch = 512 * bytes;
            const frame = Object.assign(Object.create(Framebuffer.prototype), {
                memory, colorWrites: new Map(), restoreRGBA: {}, capacity: 272,
            });
            let reads = 0;
            const pixels = Uint32Array.from({length: 512 * 272}, (_, i) => Math.imul(i, 0x13579bdf));
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address: base, width: 512, stride: 512, rows: 272, format, bytes}, snapshot, 0, 272);
            snapshot.release();
            const expected = new Uint8Array(512 * pitch).fill(0x33);
            memory.writeUint8Array(dst, expected);
            assert.ok(frame.copyVram({src: base, srcPitch: pitch, dst, dstPitch: pitch, widthBytes: 480 * bytes, height: 272}));
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.TEXADDR0] = dst - base;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = PixelFormat.RGBA_4444;
            assert.equal(frame.captureTexture(state.texture), undefined);
            data[GpuOpCodes.TPSM] = format;
            const source = frame.captureTexture(state.texture) as ResidentFramebufferTexture;
            assert.ok(source);
            assert.equal(reads, 0);
            // Change the right margin, bottom margin and one copied word after capture.
            memory.sw(dst + 2 * pitch + 480 * bytes, 0x87654321);
            memory.sw(dst + 272 * pitch, 0x12345678);
            memory.copyToVram(dst + 272 * pitch, dst + 4, 4);
            assert.equal(frame.captureTexture(state.texture), undefined);
            assert.equal(reads, 0);
            const words = bytes === 2 ? new Uint16Array(expected.buffer) : new Uint32Array(expected.buffer);
            for (let i = 0; i < 512 * 272; i++) {
                if (i % 512 < 480) words[i] = PixelConverter.packFramebufferColor(format, pixels[i], 0, pixels[i] >>> 24);
            }
            const saved = source.read();
            assert.equal(saved.findIndex((byte, i) => byte !== expected[i]), -1);
            assert.equal(memory.lwu(dst + 4), 0x12345678);
            assert.equal(reads, 1);
            source.release();
            memory.reset();
        }
    });

    it('replaces VRAM bytes during TRXKICK without downloading untouched framebuffer pixels early', () => {
        const memory = createMemory(0x1000);
        const ram = Memory.MAIN_OFFSET, vram = Memory.DEFAULT_FRAME_ADDRESS;
        const ge = new GpuState().data;
        ge[GpuOpCodes.TRXSBW] = 0x80008;
        ge[GpuOpCodes.TRXDBW] = 0x40008;
        ge[GpuOpCodes.TRXSIZE] = 7;
        memory.memset(ram, 0x52, 16);
        let downloads = 0, discarded = 0;
        const defer = () => memory.deferVramWrite(vram, 32, 32, destination => {
            if (destination) {
                downloads++;
                destination.fill(0x37);
            } else {
                discarded++;
            }
        });
        const upload = (x: number) => {
            ge[GpuOpCodes.TRXDPOS] = x;
            assert.equal(copyGeTransfer(memory, ge, 0), 16);
        };
        defer();
        upload(4);
        assert.equal(memory.lwu(vram + 8), 0x52525252);
        memory.sw(vram + 12, 0x12345678);
        assert.equal(downloads, 0);
        assert.equal(memory.lwu(vram), 0x37373737);
        assert.equal(memory.lwu(vram + 12), 0x12345678);
        assert.equal(memory.lwu(vram + 24), 0x37373737);
        assert.equal(downloads, 1);

        defer();
        upload(8);
        upload(0);
        assert.equal(discarded, 1);
        assert.equal(memory.lwu(vram + 28), 0x52525252);
        assert.equal(downloads, 1);
    });

    it('reads the TRXKICK source while leaving the old VRAM destination lazy', () => {
        const memory = createMemory(0x1000), base = Memory.DEFAULT_FRAME_ADDRESS;
        const ge = new GpuState().data;
        ge[GpuOpCodes.TRXSBW] = ge[GpuOpCodes.TRXDBW] = 0x40010;
        ge[GpuOpCodes.TRXDBP] = 0x400;
        for (const width of [14, 16]) {
            let reads = 0, discarded = 0;
            ge[GpuOpCodes.TRXSIZE] = (1 << 10) | (width - 1);
            memory.deferVramWrite(base, 128, 64, bytes => bytes!.fill(0x12));
            memory.deferVramWrite(base + 0x400, 128, 64, bytes => {
                if (!bytes) { discarded++; return; }
                reads++;
                bytes.fill(0x34);
            });
            assert.equal(copyGeTransfer(memory, ge, 1), width * 8);
            assert.equal(memory.lwu(base + 0x440), 0x12121212);
            assert.equal(reads, 0);
            assert.equal(discarded, width === 16 ? 1 : 0);
            assert.equal(memory.lwu(base + 0x47c), width === 16 ? 0x12121212 : 0x34343434);
            assert.equal(memory.lwu(base + 0x400), 0x12121212);
        }
    });

    it('resolves a pitched TRXKICK into packed RAM without reading padding', () => {
        const memory = createMemory(0x1000);
        const ram = Memory.MAIN_OFFSET, vram = Memory.DEFAULT_FRAME_ADDRESS;
        const pitch = 64, width = 16, height = 3;
        const ge = new GpuState().data;
        ge[GpuOpCodes.TRXSBW] = 0x40020;
        ge[GpuOpCodes.TRXDBW] = 0x80008;
        ge[GpuOpCodes.TRXDBP] = width;
        ge[GpuOpCodes.TRXSIZE] = ((height - 1) << 10) | (width / 2 - 1);
        memory.memset(ram, 0x7f, (height + 2) * width);

        const span = (height - 1) * pitch + width;
        memory.deferVramWrite(vram, span, pitch, destination => {
            for (let row = 0; row < height; row++) {
                destination!.fill(row + 1, row * pitch, row * pitch + width);
            }
        }, vram, {writtenRowBytes: width});
        let paddingReads = 0;
        memory.deferVramWrite(vram + width, width, width, destination => {
            if (destination) {
                paddingReads++;
                destination.fill(0x8c);
            }
        });
        const reads: number[][] = [], invalidations: number[][] = [];
        memory.setVramAccessHandler((start, length, writing, rows) => {
            if (!writing) reads.push([start, length, rows?.pitch ?? 0, rows?.visible ?? 0]);
        });
        memory.invalidateDataRange.add((start, end) => invalidations.push([start, end]));

        assert.equal(copyGeTransfer(memory, ge, 0), width * height);
        for (let row = 0; row < height; row++) assert.equal(memory.lbu(ram + (row + 1) * width), row + 1);
        assert.equal(memory.lbu(ram + width - 1), 0x7f);
        assert.equal(memory.lbu(ram + (height + 1) * width), 0x7f);
        assert.equal(paddingReads, 0);
        assert.equal(JSON.stringify(reads), JSON.stringify([[vram, span, pitch, width]]));
        assert.equal(JSON.stringify(invalidations), JSON.stringify([[ram + width, ram + (height + 1) * width]]));
        assert.equal(memory.lbu(vram + width), 0x8c);
        assert.equal(paddingReads, 1);
    });

    it('keeps a strided VRAM round trip independent of later framebuffer draws', () => {
        const memory = createMemory(0x1000), base = Memory.DEFAULT_FRAME_ADDRESS;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {}, clutPipelines: [{}, {}],
        });
        const target = {address: base, width: 512, stride: 512, format: PixelFormat.RGBA_8888, bytes: 4};
        const temp = 0x170000, row = drawWidth * 4, start = base + row + 12;
        const ge = new GpuState().data;
        let downloads = 0, released = 0;
        const draw = (value: number) => {
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return Uint32Array.from({length: drawWidth * 4}, (_, i) => value + i);
            }, () => released++, {} as GPUBuffer);
            frame.storeColor(target, snapshot, 0, 4);
            snapshot.release();
        };
        const transfer = (save: boolean) => {
            ge[GpuOpCodes.TRXSBP] = save ? 0 : temp;
            ge[GpuOpCodes.TRXDBP] = save ? temp : 0;
            ge[GpuOpCodes.TRXSBW] = 0x40000 | (save ? 512 : 64);
            ge[GpuOpCodes.TRXDBW] = 0x40000 | (save ? 64 : 512);
            ge[GpuOpCodes.TRXSPOS] = save ? 1027 : 0;
            ge[GpuOpCodes.TRXDPOS] = save ? 0 : 1027;
            ge[GpuOpCodes.TRXSIZE] = 1024 | 13;
            assert.equal(copyGeTransfer(memory, ge, 1, frame), 112);
        };
        draw(0x1000);
        transfer(true);
        draw(0x2000);
        transfer(false);
        assert.equal(downloads, 0);
        assert.equal(released, 0);
        const view = new GpuState();
        view.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        view.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        view.data[GpuOpCodes.TSIZE0] = 2;
        view.data[GpuOpCodes.TEXADDR0] = row + 16;
        assert.equal(frame.captureTexture(view.texture), undefined);
        view.data[GpuOpCodes.TEXADDR0] = row + 1920;
        const intact = frame.captureTexture(view.texture);
        assert.ok(intact);
        intact.release();
        assert.equal(memory.lwu(base + temp + 56), 0);
        assert.equal(downloads, 0);
        assert.equal(memory.lwu(start + row + 52), 0x1000 + 2 * drawWidth + 16);
        assert.equal(memory.lwu(start - 4), 0x2000 + drawWidth + 2);
        assert.equal(memory.lwu(start), 0x1000 + drawWidth + 3);
        assert.equal(memory.lwu(base + temp + 256), 0x1000 + 2 * drawWidth + 3);
        assert.equal(downloads, 2);
        assert.equal(released, 2);
    });

    it('reuses hazard checks for GE words in VRAM and sees new writes inside a previously clear run', () => {
        const memory = createMemory(0x1000);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const list = base + 512;
        const first = 0x0c000000;
        memory.sw(list, first);
        const pending = memory.deferVramWrite(base, 2048, 1024, () => {}, base, {writtenRowBytes: 512});
        let checks = 0;
        Object_definePropertyTemporarilly(pending, 'writtenRowBytes', {configurable: true, get: () => {
            checks++;
            return 512;
        }}, () => {
            for (let offset = 0; offset < 512; offset += 4) {
                assert.equal(memory.readGeWord((list + offset) >>> 2), offset === 0 ? first : 0);
            }
        });
        assert.ok(checks < 16);
        assert.ok(memory.hasPendingVramWrite(base, pending));

        const last = list + 508;
        let accesses = 0;
        memory.setVramAccessHandler(() => accesses++);
        assert.equal(memory.readGeWord(last >>> 2), 0);
        assert.equal(accesses, 1);
        memory.setVramAccessHandler();
        assert.equal(memory.readGeWord(last >>> 2), 0);
        memory.deferVramWrite(last, 4, 4, data => data?.fill(0x42));
        assert.equal(memory.readGeWord(last >>> 2), 0x42424242);
        assert.ok(memory.hasPendingVramWrite(base, pending));
    });

    it('can fetch GE commands stored in the padding of a resident render target', () => {
        const memory = createMemory(0x1000);
        const vram = Memory.DEFAULT_FRAME_ADDRESS;
        const stride = 16, written = 8;
        const command = 0x0c000000;
        memory.sw(vram + written, command);
        let downloads = 0;
        const pending = memory.deferVramWrite(vram, stride + written, stride, destination => {
            if (!destination) return;
            downloads++;
            destination.fill(0x42, 0, written);
            destination.fill(0x42, stride, stride + written);
        }, vram, {writtenRowBytes: written});

        assert.equal(memory.readGeWord((vram + written) >>> 2), command);
        assert.equal(memory.readBytes(vram + written, stride - written).length, stride - written);
        assert.ok(memory.hasPendingVramWrite(vram, pending));
        assert.equal(downloads, 0);
        assert.equal(memory.readBytes(vram + stride - 1, 2).join(), '0,66');
        assert.equal(downloads, 1);
        assert.equal(memory.readGeWord((vram + written) >>> 2), command);
    });

    it('keeps unsuperseded bytes of overlapping linear GPU writes until they are read', () => {
        const memory = createMemory(0x1000);
        const vram = Memory.DEFAULT_FRAME_ADDRESS;
        let olderReads = 0, newerReads = 0;
        const older = memory.deferVramWrite(vram, 32, 8, bytes => {
            if (bytes) {
                olderReads++;
                bytes.fill(0x1);
            }
        }, vram, {writtenRowBytes: 8, replaceOverlaps: true});
        memory.deferVramWrite(vram, 16, 8, bytes => {
            if (bytes) {
                newerReads++;
                bytes.fill(0x2);
            }
        }, vram, {writtenRowBytes: 8, replaceOverlaps: true});
        assert.equal(memory.pendingVramRanges(older)[0].start, vram + 16);
        assert.equal(memory.lwu(vram), 0x02020202);
        assert.equal(newerReads, 1);
        assert.equal(olderReads, 0);
        assert.equal(memory.lwu(vram + 16), 0x01010101);
        assert.equal(memory.lwu(vram), 0x02020202);
        assert.equal(olderReads, 1);
    });

    it('preserves older framebuffer bytes in the padding of a later strided draw', () => {
        const memory = createMemory(0x1000);
        const vram = Memory.DEFAULT_FRAME_ADDRESS;
        let olderReads = 0, newerReads = 0;
        const older = memory.deferVramWrite(vram, 16, 8, bytes => {
            if (bytes) {
                olderReads++;
                bytes.fill(0x1);
            }
        }, vram, {writtenRowBytes: 8, replaceOverlaps: true});
        memory.deferVramWrite(vram, 12, 8, bytes => {
            if (bytes) {
                newerReads++;
                bytes.fill(0x2, 0, 4);
                bytes.fill(0x2, 8, 12);
            }
        }, vram, {writtenRowBytes: 4, replaceOverlaps: true});
        assert.equal(memory.pendingVramRanges(older).map(range => range.start - vram).join(), '4,12');
        assert.equal(memory.lwu(vram + 4), 0x01010101);
        assert.equal(olderReads, 1);
        assert.equal(newerReads, 0);
        assert.equal(memory.lwu(vram + 8), 0x02020202);
        assert.equal(memory.lwu(vram + 12), 0x01010101);
        assert.equal(newerReads, 1);
    });

    it('samples a resident framebuffer subregion and preserves its version for save states', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const pixels = new Uint32Array(drawWidth * 4);
        const offset = drawWidth + 4;
        pixels[offset] = 0xff234567;
        pixels[offset + drawWidth] = 0x87654321;
        const gpuBuffer = {} as GPUBuffer;
        let downloads = 0, recycled = 0, copies = 0;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, () => { recycled++; }, gpuBuffer);
        const target = {address, width: drawWidth, stride: drawWidth, rows: 4, size: pixels.byteLength, format: PixelFormat.RGBA_8888, bytes: 4};
        const write = memory.deferVramWrite(address, target.size, drawWidth * 4,
            snapshot.retain((bytes, source) => bytes.set(new Uint8Array(source.buffer))));
        const color = {target, start: address, pending: write, snapshot, firstRow: 0, endRow: 4};
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map([[write, color]]), residentTextures: new WeakMap(),
        });
        snapshot.release();
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}})} as unknown as GPUDevice;
        const encoder = {copyBufferToTexture(source: {buffer: GPUBuffer; offset: number; bytesPerRow: number}, _destination: unknown, size: number[]) {
            copies++;
            assert.equal(source.buffer, gpuBuffer);
            assert.equal(source.offset, offset * 4);
            assert.equal(source.bytesPerRow, drawWidth * 4);
            assert.equal(size.join(), '4,2');
        }} as unknown as GPUCommandEncoder;
        const state = new GpuState();
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state.data[GpuOpCodes.TEXADDR0] = offset * 4;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        state.data[GpuOpCodes.TSIZE0] = 0x0102;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const drawBuffer = new OptimizedDrawBuffer();
        drawBuffer.setRenderer(frame);
        const batch = drawBuffer.createBatch(state, PrimitiveType.Triangles);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBuffer, [batch], true);
        const batchTransfer = transfer.batches[0];
        const resident = frame.captureTexture(state.texture)!;
        assert.equal(getResidentTexture(batchTransfer), resident);
        assert.equal(batchTransfer.textureLow, batchTransfer.textureHigh);
        resident.upload(device, encoder, new GpuStats());
        resident.release();
        releaseResidentTexture(batch);
        assert.equal(downloads, 0);
        assert.equal(copies, 1);

        state.data[GpuOpCodes.TSIZE0] = 0x0302;
        const taller = frame.captureTexture(state.texture);
        assert.ok(taller);
        taller?.release();
        assert.equal(downloads, 0);
        state.data[GpuOpCodes.TSIZE0] = 0x0102;
        state.data[GpuOpCodes.TMODE] = 1;
        assert.equal(frame.captureTexture(state.texture), undefined);
        state.data[GpuOpCodes.TMODE] = 0;

        const pixelAddress = address + offset * 4;
        assert.equal(memory.lwu(pixelAddress), 0xff234567);
        memory.sw(pixelAddress, 0xffffffff);
        assert.equal(frame.captureTexture(state.texture), undefined);
        assert.equal(downloads, 1);
        assert.equal(recycled, 0);
        const saved = OptimizedDrawBufferTransfer.serialize(transfer);
        const savedBatch = saved.batches[0];
        assert.equal(getResidentTexture(savedBatch), undefined);
        const savedPixels = new Uint32Array(saved.buffer, savedBatch.textureLow, drawWidth * 2);
        assert.equal(savedPixels[0], 0xff234567);
        assert.equal(savedPixels[drawWidth], 0x87654321);
        assert.equal(downloads, 1);
        releaseResidentTexture(batchTransfer);
        assert.equal(recycled, 1);
    });

    it('limits framebuffer reads for float through sprites, strips and tiled triangles', () => {
        const memory = createMemory(0x1000), state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float | (NumericEnum.Float << 7) | (1 << 23);
        const format = new VertexInfo().setState(state), draw = new OptimizedDrawBuffer(memory);
        let rows: number | undefined;
        draw.setRenderer({fastTextureScale: 2, captureTexture: (_, end) => { rows = end; return undefined; }});
        const sprite = (v: number) => {
            draw.reset();
            const pts = Float32Array.of(219.5, v, 480, 104, 0, 232.5, 56.5, 496, 120, 0);
            draw.addSpriteVertices(new Uint8Array(pts.buffer), 2, format);
            draw.createBatch(state, PrimitiveType.Sprites);
            return rows;
        };
        assert.equal(sprite(43.5), 59);
        assert.equal(sprite(-2), undefined);
        assert.equal(sprite(NaN), undefined);
        const strip = (bottom: number) => {
            draw.reset();
            for (let x = 0; x < 64; x += 32) {
                const v = x === 0 ? 272 : bottom;
                const pts = Float32Array.of(0, 0, x, 0, 0, 240, 0, x + 32, 0, 0,
                    0, v, x, 64, 0, 240, v, x + 32, 64, 0);
                draw.joinTriangleStrip();
                draw.addVertices(new Uint8Array(pts.buffer), 4, pts.byteLength);
            }
            draw.createBatch(state, PrimitiveType.TriangleStrip);
            return rows;
        };
        assert.equal(strip(272), 274);
        assert.equal(strip(271), undefined);
        assert.equal(strip(300), undefined);
        const tiles = (lastV: number) => {
            draw.reset();
            for (let x = 0; x < 240; x += 60) {
                const right = x + 60, v = right === 240 ? lastV : 272;
                const vertices = Float32Array.of(x * 2, 0, x, 0, 0, x * 2, v, x, 136, 0, right * 2, 0, right, 0, 0,
                    right * 2, 0, right, 0, 0, x * 2, v, x, 136, 0, right * 2, v, right, 136, 0);
                draw.addVertices(new Uint8Array(vertices.buffer), 6, vertices.byteLength);
            }
            draw.createBatch(state, PrimitiveType.Triangles);
            return rows;
        };
        assert.equal(tiles(272), 274);
        assert.equal(tiles(271), undefined);
        assert.equal(tiles(300), undefined);
        // A 1024-row TSIZE still addresses 512 rows. Through V is in texels.
        data[GpuOpCodes.TSIZE0] = 0x0a09;
        assert.equal(strip(272), 274);
        assert.equal(sprite(43.5), 59);
        data[GpuOpCodes.TWRAP] = 0x100;
        assert.equal(strip(272), 274);
        draw.setRenderer({captureTexture: (_, end) => { rows = end; return undefined; }});
        assert.equal(strip(272), undefined);
        assert.equal(sprite(43.5), undefined);
        assert.equal(tiles(272), undefined);
    });

    it('captures only the framebuffer rows a clamped through-mode strip can sample', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const snapshot = new FramebufferSnapshot(() => new Uint32Array(drawWidth * 272), undefined, {} as GPUBuffer);
        const pending = memory.deferVramWrite(address, pitch * 272, pitch, snapshot.retain(() => {}));
        snapshot.release();
        const target = {address, width: drawWidth, stride: drawWidth, rows: 272, size: pitch * 272,
            format: PixelFormat.RGBA_8888, bytes: 4};
        const color = {target, start: address, pending, snapshot, firstRow: 0, endRow: 272};
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map([[pending, color]]), residentTextures: new WeakMap(),
        });
        let trailingReads = 0;
        const trailingAddress = address + 384 * pitch;
        memory.deferVramWrite(trailingAddress, pitch, pitch, () => { trailingReads++; });
        const state = new GpuState();
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        state.data[GpuOpCodes.TSIZE0] = 0x0909;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.TWRAP] = 0x100;
        state.data[GpuOpCodes.VERTEXTYPE] = 2 | (2 << 7) | (1 << 23);
        const format = new VertexInfo().setState(state);
        const input = new Uint8Array(format.size * 4);
        const view = new DataView(input.buffer);
        for (const [index, [x, y]] of [[0, 0], [480, 0], [0, 272], [480, 272]].entries()) {
            const base = index * format.size;
            view.setUint16(base + format.textureOffset + 2, y, true);
            view.setInt16(base + format.positionOffset, x, true);
            view.setInt16(base + format.positionOffset + 2, y, true);
        }
        const draw = new OptimizedDrawBuffer();
        draw.setRenderer(frame);
        const strip = () => {
            for (let quad = 0; quad < 4; quad++) {
                draw.joinTriangleStrip();
                draw.addVertices(input, 4, input.length);
            }
            return draw.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const clamp = strip();
        assert.ok(getResidentTexture(clamp));
        assert.equal(trailingReads, 0);
        releaseResidentTexture(clamp);

        state.data[GpuOpCodes.TWRAP] = 0;
        const repeat = strip();
        assert.ok(getResidentTexture(repeat));
        assert.equal(trailingReads, 1);
        releaseResidentTexture(repeat);
    });

    it('keeps the sampled rows and wrapped filter tap of a packed framebuffer strip', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0x154000, width = 480, pitch = width * 4;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
        });
        const address = base + offset;
        let snapshotReads = 0, unrelatedReads = 0;
        const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => 0xff000000 + i);
        const snapshot = new FramebufferSnapshot(() => { snapshotReads++; return pixels; }, undefined, {} as GPUBuffer);
        frame['storeColor']({address, width, stride: width, rows: 272, size: pitch * 272,
            format: PixelFormat.RGBA_8888, bytes: 4, truncated: false}, snapshot, 0, 272);
        snapshot.release();
        const edge = 0xff5684d3, wrapped = 0xff9a1735;
        memory.sw(address + 272 * pitch, edge);
        memory.sw(memory.mapVramAddress(address + 511 * pitch), wrapped);
        memory.deferVramWrite(address + 300 * pitch, pitch, pitch, () => { unrelatedReads++; });
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = offset;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.TWRAP] = 1;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        const vertices = new Uint16Array([
            0,0,0,0,0, 0,272,0,136,0,
            128,0,64,0,0, 128,272,64,136,0,
            256,0,128,0,0, 256,272,128,136,0,
            384,0,192,0,0, 384,272,192,136,0,
            480,0,240,0,0, 480,272,240,136,0,
        ]);
        const strip = () => {
            draw.reset();
            draw.addVertices(new Uint8Array(vertices.buffer), 10, vertices.byteLength);
            return draw.createBatch(state, PrimitiveType.TriangleStrip);
        };
        draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
        const batch = strip();
        const resident = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(resident);
        assert.equal(resident['capturedRows'], 274);
        assert.equal(resident['wrapLast'], true);
        assert.equal(snapshotReads, 0);
        assert.equal(unrelatedReads, 0);
        const captured = new Uint32Array(resident.read().buffer);
        assert.equal(captured[271 * width + 479], pixels[271 * drawWidth + 479]);
        assert.equal(captured[272 * width], edge);
        assert.equal(captured[511 * width], wrapped);
        assert.equal(unrelatedReads, 0);
        releaseResidentTexture(batch);

        data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFLT] = 0x107; // Mipmap filtering with only level zero.
        const clamped = strip();
        const clampedTexture = getResidentTexture(clamped) as ResidentFramebufferTexture;
        assert.ok(clampedTexture);
        assert.equal(clampedTexture['capturedRows'], 274);
        assert.equal(clampedTexture['wrapLast'], false);
        releaseResidentTexture(clamped);
        assert.equal(unrelatedReads, 0);

        let rows: number | undefined;
        draw.setRenderer({fastTextureScale: 4, captureTexture: (_, end) => { rows = end; return undefined; }});
        vertices[3] = 1; // An intermediate Y can change the GE's V gradient.
        strip();
        assert.equal(rows, undefined);
        vertices[3] = 0;
        vertices[1] = 1; // A mismatched top edge is outside the column rule.
        strip();
        assert.equal(rows, undefined);
        vertices[1] = 0;
        draw.setRenderer({fastTextureScale: 0, captureTexture: (_, end) => { rows = end; return undefined; }});
        strip();
        assert.equal(rows, undefined);
    });

    it('keeps the filtered taps of an interior 2:1 sprite inside the resident texture', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0xcc000, pitch = drawWidth * 4;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
        });
        const snapshot = new FramebufferSnapshot(() => new Uint32Array(drawWidth * 272), undefined, {} as GPUBuffer);
        frame['storeColor']({address, width: drawWidth, stride: drawWidth, rows: 272, size: pitch * 272,
            format: PixelFormat.RGBA_8888, bytes: 4, truncated: false}, snapshot, 0, 272);
        snapshot.release();
        let unrelatedReads = 0;
        memory.deferVramWrite(address + 400 * pitch, pitch, pitch, () => { unrelatedReads++; });
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0xcc000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TFLT] = 0x101;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer({fastTextureScale: 4, captureTexture: frame.captureTexture.bind(frame)});
        const sprite = Uint16Array.of(32,204,16,102,0, 64,272,32,136,0);
        draw.addSpriteVertices(new Uint8Array(sprite.buffer), 2, new VertexInfo().setState(state));
        const batch = draw.createBatch(state, PrimitiveType.Sprites);
        const resident = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(resident);
        assert.equal(resident['capturedRows'], 274);
        assert.equal(resident['wrapLast'], true);
        assert.equal(unrelatedReads, 0);
        releaseResidentTexture(batch);
    });

    it('keeps wrapped sprite copies resident across a packed display page and RAM padding', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        for (const x of [0, 480]) {
            const memory = new TestMemory(address + Memory.EDRAM_SIZE);
            const frame = Object.assign(Object.create(Framebuffer.prototype), {
                memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
            });
            let reads = 0;
            const last = address + 511 * pitch;
            memory.writeUint8Array(last, new Uint8Array(pitch).fill(0x5a));
            const store = (start: number, width: number, bytes: number) => {
                const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => Math.imul(i, 0xab3579df));
                const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
                frame.storeColor({address: start, width, stride: pitch / bytes, rows: 272, bytes,
                    format: bytes === 4 ? PixelFormat.RGBA_8888 : PixelFormat.RGBA_5650}, snapshot, 0, 272);
                snapshot.release();
            };
            store(address, drawWidth, 4);
            store(address + 272 * pitch + x * 2, 480, 2);
            const state = new GpuState(), data = state.data;
            data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
            data[GpuOpCodes.TSIZE0] = 0x0909;
            data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
            data[GpuOpCodes.VERTEXTYPE] = 0x800102;
            const draw = new OptimizedDrawBuffer(memory);
            draw.setRenderer({fastTextureScale: 2, captureTexture: frame.captureTexture.bind(frame)});
            const sprites = new Uint16Array([0,0,x,0,0, 32,272,x+32,272,0, 32,0,x+32,0,0, 64,272,x+64,272,0]);
            draw.addSpriteVertices(new Uint8Array(sprites.buffer), 4, new VertexInfo().setState(state));
            const batch = draw.createBatch(state, PrimitiveType.Sprites);
            const resident = getResidentTexture(batch) as ResidentFramebufferTexture;
            assert.ok(resident);
            const uploaded = new Uint8Array(drawWidth);
            const device = {
                createTexture: () => ({createView: () => ({}), destroy() {}}),
                queue: {writeTexture({origin}: {origin: number[]}, bytes: Uint8Array) {
                    assert.equal(origin[1], 511);
                    assert.ok(bytes.every(value => value === 0x5a));
                    uploaded.fill(1, origin[0], origin[0] + bytes.length / 4);
                }},
            } as unknown as GPUDevice;
            const encoder = {copyBufferToTexture({offset}: {offset: number}, {origin}: {origin: number[]}, size: number[]) {
                if (origin[1] !== 511) return;
                assert.equal(origin[0], x / 2);
                assert.equal(size.join(), '240,1');
                assert.equal(offset, drawWidth * (272 * 8 + 239 * 2));
                uploaded.fill(2, origin[0], origin[0] + size[0]);
            }} as unknown as GPUCommandEncoder;
            resident.upload(device, encoder, new GpuStats());
            assert.ok(uploaded.every((v, i) => v === (i >= x / 2 && i < x / 2 + 240 ? 2 : 1)));
            assert.equal(reads, 0);
            const saved = resident.read();
            const expected = memory.readBytes(last, pitch);
            assert.equal(expected.findIndex((byte, i) => byte !== saved[511 * pitch + i]), -1);
            assert.equal(reads, 2);
            releaseResidentTexture(batch);
        }
    });

    it('retains both filter rows from a strided RGB565 page and snapshots just the surrounding RAM', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x4c000, pitch = drawWidth * 4;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
        });
        const next = address + 272 * pitch;
        memory.writeBytes(next, new Uint8Array(2 * pitch).fill(0x33).buffer);
        let reads = 0;
        const store = (start: number, width: number, bytes: number, format: PixelFormat) => {
            const pixels = Uint32Array.from({length: drawWidth * 272}, (_, i) => Math.imul(i + 1, 0x13579bdf));
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address: start, width, stride: pitch / bytes, rows: 272, bytes, format}, snapshot, 0, 272);
            snapshot.release();
        };
        store(address, drawWidth, 4, PixelFormat.RGBA_8888);
        store(next + 960, 480, 2, PixelFormat.RGBA_5650);
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.TEXADDR0] = 0x4c000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040200;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.TWRAP] = 0x101;
        const texture = frame.captureTexture(state.texture, 274) as ResidentFramebufferTexture;
        assert.equal(reads, 0);
        const copies: string[] = [], uploads: string[] = [];
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}}), queue: {
            writeTexture({origin}: {origin: number[]}, _: unknown, _layout: unknown, size: number[]) {
                uploads.push([...origin, ...size].join());
            },
        }} as unknown as GPUDevice;
        const encoder = {copyBufferToTexture({offset}: {offset: number}, {origin}: {origin: number[]}, size: number[]) {
            if (origin[1] >= 272) copies.push([offset - 272 * drawWidth * 8, ...origin, ...size].join());
        }} as unknown as GPUCommandEncoder;
        texture.upload(device, encoder, new GpuStats());
        assert.equal(reads, 0);
        assert.equal(copies.join('/'), '0,240,272,240,1/1024,240,273,240,1');
        assert.equal(uploads.join('/'), '0,272,240,1/480,272,32,1/0,273,240,1/480,273,32,1');
        memory.sw(next, 0);
        const expected = memory.readBytes(next, pitch * 2).slice();
        expected.fill(0x33, 0, 4);
        const tail = texture.read().subarray(272 * pitch);
        assert.equal(expected.findIndex((byte, i) => byte !== tail[i]), -1);
        texture.release();
    });

    it('assembles a wrapped filter row from two narrower rows of the next render target', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
        });
        const format = PixelFormat.RGBA_8888, half = drawWidth / 2;
        let reads = 0;
        const store = (start: number, width: number, rows: number) => {
            const pixels = Uint32Array.from({length: drawWidth * rows}, (_, i) => i + 1);
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame.storeColor({address: start, width, stride: width, rows, bytes: 4, format}, snapshot, 0, rows);
            snapshot.release();
        };
        store(address, drawWidth, 272);
        store(address + 400 * pitch, half, 256);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        state.data[GpuOpCodes.TSIZE0] = 0x0909;
        state.data[GpuOpCodes.TPSM] = format;
        const resident = frame.captureTexture(state.texture, 272) as ResidentFramebufferTexture;
        assert.ok(resident);
        assert.equal(reads, 0);
        const copies: string[] = [];
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}})} as unknown as GPUDevice;
        const encoder = {copyBufferToTexture({offset}: {offset: number}, {origin}: {origin: number[]}, size: number[]) {
            if (origin[1] === 511) copies.push([origin[0], offset / pitch, ...size].join());
        }} as unknown as GPUCommandEncoder;
        resident.upload(device, encoder, new GpuStats());
        assert.equal(copies.join('/'), '0,222,256,1/256,223,256,1');
        const data = resident.read();
        const expected = memory.readBytes(address + 511 * pitch, pitch);
        assert.equal(expected.findIndex((byte, i) => byte !== data[511 * pitch + i]), -1);
        resident.release();
    });

    it('keeps the surviving wrapped RGB565 filter row resident after an overlapping draw', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x154000, width = 256, pitch = width * 2;
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), capacity: 272, restoreRGBA: {},
        });
        const format = PixelFormat.RGBA_5650;
        let reads = 0;
        const store = (start: number, stride: number, rows: number, rgba: number) => {
            const pixels = new Uint32Array(drawWidth * rows).fill(rgba);
            const snapshot = new FramebufferSnapshot(() => { reads++; return pixels; }, undefined, {} as GPUBuffer);
            frame['storeColor']({address: start, width: stride, stride, rows, bytes: 2, format, size: stride * rows * 2,
                truncated: false}, snapshot, 0, rows);
            snapshot.release();
        };
        store(address, width, 272, 0xff0000ff);
        store(address + 136 * pitch, width, 27, 0xff00ff00);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0808;
        state.data[GpuOpCodes.TPSM] = format;
        const original = frame.captureTexture(state.texture, 28)!;
        assert.ok(original);
        assert.equal(reads, 0);
        store(address + 255 * pitch, width / 2, 1, 0xffff0000);
        const split = frame.captureTexture(state.texture, 28)!;
        assert.ok(split);
        assert.equal(reads, 0);
        const before = new Uint16Array(original.read().buffer).subarray(255 * width);
        const after = new Uint16Array(split.read().buffer).subarray(255 * width);
        assert.ok(before.every(pixel => pixel === 0x001f));
        assert.ok(after.every((pixel, x) => pixel === (x < width / 2 ? 0xf800 : 0x001f)));
        original.release();
        split.release();
    });

    it('keeps wrapped through slices and their mirrored last filter row on the GPU', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const address = base + Memory.EDRAM_SIZE - 480 * pitch;
        const format = PixelFormat.RGBA_8888;
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(),
        });
        let downloads = 0;
        const target = (start: number, rows: number) => {
            const pixels = Uint32Array.from({length: drawWidth * rows}, (_, i) => start + i * 4);
            const buffer = {} as GPUBuffer;
            const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, buffer);
            const pending = memory.deferVramWrite(start, pixels.byteLength, pitch,
                snapshot.retain((bytes, source) => bytes.set(new Uint8Array(source.buffer))));
            snapshot.release();
            const target = {address: start, width: drawWidth, stride: drawWidth, rows, size: pixels.byteLength, format, bytes: 4, truncated: false};
            frame['colorWrites'].set(pending, {target, start, pending, snapshot, firstRow: 0, endRow: rows});
            return buffer;
        };
        const body = target(address, 240), tail = target(base, 64);
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.VERTEXTYPE] = 2 | (2 << 7) | (1 << 23);
        data[GpuOpCodes.TEXADDR0] = (address + 256) & 0xffffff;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | drawWidth;
        data[GpuOpCodes.TSIZE0] = 0x0906;
        data[GpuOpCodes.TPSM] = format;
        data[GpuOpCodes.TFLT] = 0x101;
        const draw = new OptimizedDrawBuffer(memory);
        draw.setRenderer(frame);
        const quad = (v: number) => {
            const vertices = Int16Array.of(64, 0, 60, 0, 0, 128, 0, 120, 0, 0,
                64, 240, 60, 272, 0, 128, v, 120, 272, 0);
            draw.addVertices(new Uint8Array(vertices.buffer), 4, vertices.byteLength);
            return draw.createBatch(state, PrimitiveType.TriangleStrip);
        };
        const batch = quad(240);
        const resident = getResidentTexture(batch) as ResidentFramebufferTexture;
        assert.ok(resident);
        const last = address + 256 + 511 * pitch;
        let copied = 0;
        const device = {
            createTexture({size}: {size: number[]}) {
                assert.equal(size.join(), '64,512');
                return {createView: () => ({}), destroy() {}};
            },
            queue: {writeTexture() {}},
        } as unknown as GPUDevice;
        const encoder = {copyBufferToTexture(source: {buffer: GPUBuffer; offset: number},
                                             destination: {origin: number[]}, size: number[]) {
            const [x, y] = destination.origin;
            if (source.buffer === body) {
                assert.equal(source.offset, 256);
                assert.equal(size.join(), '64,240');
            } else {
                assert.equal(source.buffer, tail);
                assert.equal(y, 511);
                for (let i = 0; i < size[0]; i++) {
                    assert.equal(base + source.offset + i * 4, memory.mapVramAddress(last + (x + i) * 4));
                    copied++;
                }
            }
        }} as unknown as GPUCommandEncoder;
        resident.upload(device, encoder, new GpuStats());
        assert.equal(copied, 64);
        assert.equal(downloads, 0);
        batch.materializeTexture();
        const saved = new Uint32Array(batch.textureData!.buffer);
        assert.equal(saved[0], address + 256);
        for (let x = 0; x < 64; x++) assert.equal(saved[511 * drawWidth + x], memory.mapVramAddress(last + x * 4));
        assert.equal(downloads, 2);

        // Full-width post-processing passes can cross the same mirror.
        data[GpuOpCodes.TEXADDR0] = address & 0xffffff;
        data[GpuOpCodes.TSIZE0] = 0x0909;
        const full = quad(240);
        assert.ok(getResidentTexture(full));
        full.materializeTexture();
        const wide = new Uint32Array(full.textureData!.buffer);
        for (let x = 0; x < drawWidth; x++) {
            assert.equal(wide[511 * drawWidth + x], memory.mapVramAddress(address + 511 * pitch + x * 4));
        }

        // A CPU edit of the mirrored row must be visible to subsequent captures.
        data[GpuOpCodes.TEXADDR0] = (address + 256) & 0xffffff;
        data[GpuOpCodes.TSIZE0] = 0x0906;
        memory.sw(last, 0x12345678);
        const changed = quad(240);
        assert.ok(getResidentTexture(changed));
        changed.materializeTexture();
        assert.equal(new Uint32Array(changed.textureData!.buffer)[511 * drawWidth], 0x12345678);
        assert.equal(getResidentTexture(quad(511)), undefined);
    });

    it('combines GPU RGB565 rows with surrounding VRAM without downloading the render target', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, stride = drawWidth, pitch = stride * 2;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        memory.sh(address, 0xf800);
        memory.sh(address + 3 * pitch, 0x001f);
        const pixels = new Uint32Array(drawWidth * 4);
        pixels[drawWidth] = 0xff00ff00;
        pixels[drawWidth * 2] = 0xffffffff;
        let downloads = 0;
        const buffer = {} as GPUBuffer;
        const snapshot = new FramebufferSnapshot(() => { downloads++; return pixels; }, undefined, buffer);
        const start = address + pitch;
        const pending = memory.deferVramWrite(start, pitch * 2, pitch, snapshot.retain(() => {}));
        snapshot.release();
        const target = {address, width: drawWidth, stride, rows: 4, size: pitch * 4, format: PixelFormat.RGBA_5650, bytes: 2};
        const color = {target, start, pending, snapshot, firstRow: 1, endRow: 3};
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map([[pending, color]]), residentTextures: new WeakMap(),
        });
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | stride;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const resident = frame.captureTexture(state.texture)!;
        assert.ok(resident);
        const uploaded: number[] = [];
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}}), queue: {
            writeTexture(destination: {origin: number[]}, colors: Uint32Array) { uploaded.push(destination.origin[1], colors[0]); },
        }} as unknown as GPUDevice;
        const encoder = {copyBufferToTexture(source: {buffer: GPUBuffer; offset: number}, destination: {origin: number[]}, size: number[]) {
            assert.equal(source.buffer, buffer);
            assert.equal(source.offset, drawWidth * 4);
            assert.equal(destination.origin.join(), '0,1');
            assert.equal(size.join(), '4,2');
        }} as unknown as GPUCommandEncoder;
        const stats = new GpuStats();
        resident.upload(device, encoder, stats);
        assert.equal(uploaded.join(), [0, 0xffff0000, 3, 0xff0000ff].join());
        assert.equal(stats.webgpuUploadBytes, 32);
        assert.equal(downloads, 0);
        memory.sh(address, 0x0000);
        const saved = new Uint16Array(resident.read().buffer);
        assert.equal([saved[0], saved[stride], saved[stride * 2], saved[stride * 3]].join(), [0xf800, 0x07e0, 0xffff, 0x001f].join());
        assert.equal(downloads, 1);
        resident.release();
    });

    it('keeps separate views of the same words and saves their original 16-bit values', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), residentTextures: new WeakMap(), decode16: [{}, {}, {}],
        });
        const colors = Uint32Array.of(0xff0000ff, 0xff00ff00, 0xffff0000, 0xffffffff);
        const snapshot = new FramebufferSnapshot(() => colors, undefined, {} as GPUBuffer);
        frame.storeColor({address, width: 4, stride: 8, bytes: 2, format: PixelFormat.RGBA_5650}, snapshot, 0, 1);
        snapshot.release();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | 8;
        state.data[GpuOpCodes.TSIZE0] = 2;
        const views = [PixelFormat.RGBA_5650, PixelFormat.RGBA_5551, PixelFormat.RGBA_4444].map(format => {
            state.data[GpuOpCodes.TPSM] = format;
            return frame.captureTexture(state.texture)!;
        });
        assert.equal(new Set(views).size, 3);
        for (const view of views) {
            assert.equal(new Uint16Array(view.read().buffer).subarray(0, 4).join(), [0x1f, 0x7e0, 0xf800, 0xffff].join());
            view.release();
        }
        memory.sh(address, 0);
        assert.equal(frame.captureTexture(state.texture), undefined);
    });

    it('retains the stencil bits when serializing resident 16-bit textures', () => {
        const memory = new TestMemory(16);
        const colors = Uint32Array.of(0x80225577, 0x50225577);
        for (const format of [PixelFormat.RGBA_5551, PixelFormat.RGBA_4444]) {
            const snapshot = new FramebufferSnapshot(() => colors);
            const texture = new ResidentFramebufferTexture([{snapshot, offset: 0, first: 0, end: 1, x: 0, width: 2}],
                2, 1, 2, format, memory, 0);
            snapshot.release();
            const saved = new Uint16Array(texture.read().buffer);
            for (let x = 0; x < colors.length; x++) {
                assert.equal(saved[x], PixelConverter.packFramebufferColor(format, colors[x], 0, colors[x] >>> 24));
            }
            texture.release();
        }
    });

    it('packs narrow 16-bit and RGBA rows into wide RGBA textures without a download', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 256, capacity = 64;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, capacity, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
        });
        let downloads = 0;
        const store = (start: number, stride: number, format: PixelFormat, rows: number) => {
            const bytes = format === PixelFormat.RGBA_8888 ? 4 : 2;
            const data = new Uint32Array(drawWidth * capacity);
            for (let y = 0; y < rows; y++) {
                for (let x = 0; x < stride; x++) data[y * drawWidth + x] = (y << 3) | ((x & 1) << 23) | (y << 29) | (x << 31);
            }
            const snapshot = new FramebufferSnapshot(() => { downloads++; return data; }, undefined, {label: String(bytes)} as GPUBuffer);
            frame.storeColor({address: start, width: stride, stride, bytes, format}, snapshot, 0, rows);
            snapshot.release();
        };
        store(address, width, PixelFormat.RGBA_8888, 2);
        store(address + width * 8, 128, PixelFormat.RGBA_5650, 8);
        store(address + width * 16, 128, PixelFormat.RGBA_8888, 4);
        store(address + width * 24, 128, PixelFormat.RGBA_5551, 4);
        store(address + width * 28, 64, PixelFormat.RGBA_4444, 8);
        store(address + width * 32, 32, PixelFormat.RGBA_5551, 64);
        store(address + width * 48, width, PixelFormat.RGBA_8888, 4);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
        state.data[GpuOpCodes.TSIZE0] = 0x0408;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const texture = frame.captureTexture(state.texture)!;
        assert.equal(downloads, 0);
        const copies: string[] = [];
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}})} as unknown as GPUDevice;
        const encoder = {copyBufferToTexture(source: GPUTexelCopyBufferInfo, destination: {origin: number[]}, size: number[]) {
            copies.push([source.buffer.label, source.offset, source.bytesPerRow, ...destination.origin, ...size].join());
        }} as unknown as GPUCommandEncoder;
        texture.upload(device, encoder, new GpuStats());
        assert.equal(copies.length, 36);
        for (let i = 0; i < 4; i++) {
            assert.equal(copies[i + 1], [2, drawWidth * capacity * 8 + i * 1024, 4096, i * 64, 2, 64, 2].join());
        }
        assert.equal(copies[6], [4, 2048, 4096, 128, 4, 128, 2].join());
        assert.equal(copies[10], [2, drawWidth * capacity * 8 + 3072, 4096, 192, 6, 64, 1].join());
        assert.equal(copies[18], [2, drawWidth * capacity * 8 + 7168, 8192, 224, 7, 32, 1].join());
        assert.equal(copies[34], [2, drawWidth * capacity * 8 + 15360, 16384, 240, 8, 16, 4].join());
        assert.equal(downloads, 0);
        const pixels = new Uint32Array(texture.read().buffer);
        const expected = new Uint32Array(memory.readBytes(address, width * 16 * 4).slice().buffer);
        assert.ok(expected.every((word, i) => word === pixels[i]));
        assert.equal(pixels[3 * width + 255], 0x80070007);
        assert.equal(pixels[6 * width], 0xc0000000);
        texture.release();
    });

    it('joins complete rows from different packed snapshots but resolves a split row with a hole', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 512, pitch = width * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        for (const gap of [false, true]) {
            const frame = Object.assign(Object.create(Framebuffer.prototype), {
                memory, capacity: 16, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
            });
            let downloads = 0;
            const store = (label: string, start: number, first: number, end: number, color: number) => {
                const bytes = start === address ? 4 : 2, stride = bytes === 4 ? width : width / 2;
                const format = bytes === 4 ? PixelFormat.RGBA_8888 : PixelFormat.RGBA_5551;
                const snapshot = new FramebufferSnapshot(() => {
                    downloads++;
                    return new Uint32Array(drawWidth * end).fill(color);
                }, undefined, {label} as GPUBuffer);
                frame.storeColor({address: start, width: stride, stride, bytes, format}, snapshot, first, end);
                snapshot.release();
            };
            store('wide', address, 0, 2, 0xff00ff00);
            store('border', address + 2 * pitch, 0, gap ? 7 : 8, 0x00ff0000);
            store('inner', address + 2 * pitch, 1, 7, 0xff000000);
            const state = new GpuState();
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = 0x0209;
            state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
            const texture = frame.captureTexture(state.texture)!;
            assert.equal(downloads, gap ? 1 : 0);
            const saved = new Uint32Array(texture.read().buffer);
            const expected = new Uint32Array(memory.readBytes(address, 4 * pitch).slice().buffer);
            assert.ok(expected.every((word, i) => saved[i] === word));
            assert.equal(saved[2 * width], 0x7c007c00);
            assert.equal(saved[3 * width + 383], 0x80008000);
            texture.release();
            memory.reset();
        }
    });

    it('retains the newest overlapping 16-bit strips in a wide texture and its saved bytes', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 512, pitch = width * 2;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        for (const format of [PixelFormat.RGBA_5551, PixelFormat.RGBA_4444, PixelFormat.RGBA_5650]) {
            const frame = Object.assign(Object.create(Framebuffer.prototype), {
                memory, capacity: 16, colorWrites: new Map(), residentTextures: new WeakMap(), restoreRGBA: {},
            });
            let downloads = 0;
            const store = (label: string, start: number, stride: number, rows: number, color: number) => {
                const snapshot = new FramebufferSnapshot(() => {
                    downloads++;
                    return Uint32Array.from({length: drawWidth * rows}, (_, i) => color | ((i >>> 9) << 4));
                }, undefined, {label} as GPUBuffer);
                frame.storeColor({address: start, width: stride, stride, bytes: 2, format}, snapshot, 0, rows);
                snapshot.release();
            };
            store('wide', address, width, 2, 0xff00ff00);
            store('old', address + 4 * pitch, 128, 16, 0x00ff0000);
            store('new', address + 2 * pitch, 128, 16, 0xff000000);
            assert.equal(downloads, 0);
            const state = new GpuState();
            state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | width;
            state.data[GpuOpCodes.TSIZE0] = 0x0309;
            state.data[GpuOpCodes.TPSM] = format;
            const texture = frame.captureTexture(state.texture)!;
            assert.equal(downloads, 0);
            const copies: string[] = [];
            const encoder = {copyBufferToTexture(source: GPUTexelCopyBufferInfo, destination: {origin: number[]}, size: number[]) {
                copies.push([source.buffer.label, source.offset, source.bytesPerRow, ...destination.origin, ...size].join());
            }} as unknown as GPUCommandEncoder;
            const device = {createTexture: () => ({createView: () => ({}), destroy() {}})} as unknown as GPUDevice;
            texture.upload(device, encoder, new GpuStats());
            assert.equal(copies.length, 9);
            for (let i = 0; i < 4; i++) {
                assert.equal(copies[1 + i], ['new', i * 2048, 8192, i * 128, 2, 128, 4].join());
                assert.equal(copies[5 + i], ['old', (8 + i) * 2048, 8192, i * 128, 6, 128, 2].join());
            }
            assert.equal(downloads, 0);
            const saved = new Uint16Array(texture.read().buffer);
            const expected = new Uint16Array(memory.readBytes(address, 8 * pitch).slice().buffer);
            assert.ok(expected.every((word, i) => saved[i] === word));
            assert.equal(saved[4 * width], PixelConverter.packFramebufferColor(format, 0xff000080, 0, 255));
            assert.equal(saved[6 * width], PixelConverter.packFramebufferColor(format, 0x00ff0080, 0, 0));
            texture.release();
        }
    });

    it('decodes the surviving RGBA words around a padded RGB565 strip once on the GPU', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const colorWrites = new Map();
        let downloads = 0, dispatches = 0;
        const add = (format: PixelFormat, first: number, end: number, word: number) => {
            const bytes = format === PixelFormat.RGBA_8888 ? 4 : 2;
            const target = {address, width: drawWidth, stride: pitch / bytes, format, bytes};
            const start = address + first * pitch;
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return new Uint32Array(drawWidth * end).fill(word);
            }, undefined, {label: String(bytes)} as GPUBuffer);
            const pending = memory.deferVramWrite(start, (end - first - 1) * pitch + drawWidth * bytes, pitch,
                snapshot.retain(() => {}), start, {writtenRowBytes: drawWidth * bytes, replaceOverlaps: true});
            colorWrites.set(pending, {target, start, pending, snapshot, firstRow: first, endRow: end});
            snapshot.release();
        };
        add(PixelFormat.RGBA_8888, 0, 4, 0xf800001f);
        add(PixelFormat.RGBA_5650, 1, 3, 0xff00ff00);
        const device = {
            createBuffer: () => ({label: 'decoded'}), createBindGroup: () => ({}),
            createTexture: () => ({createView: () => ({}), destroy() {}}),
            queue: {writeTexture() { throw new Error('Unexpected texture upload'); }},
        } as unknown as GPUDevice;
        const stats = new GpuStats();
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites, device, stats, decode565: {getBindGroupLayout() {}},
        });
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | (pitch / 2);
        state.data[GpuOpCodes.TSIZE0] = 0x0209;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const resident = frame.captureTexture(state.texture)!;
        assert.ok(resident);
        assert.equal(downloads, 0);
        const copies: string[] = [];
        const encoder = {
            beginComputePass: () => ({setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatches++; }, end() {}}),
            copyBufferToTexture(source: GPUTexelCopyBufferInfo, destination: {origin: number[]}, size: number[]) {
                copies.push([source.buffer.label, source.offset, source.bytesPerRow, ...destination.origin, ...size].join());
            },
        } as unknown as GPUCommandEncoder;
        resident.upload(device, encoder, stats);
        assert.equal(copies.join(';'), 'decoded,0,4096,0,0,512,1;2,2048,2048,0,1,512,2;decoded,12288,4096,0,3,512,1');
        assert.equal(dispatches, 1);
        assert.equal(downloads, 0);
        const saved = new Uint16Array(resident.read().buffer);
        assert.equal([saved[0], saved[1], saved[1024], saved[3073]].join(), [0x001f, 0xf800, 0x07e0, 0xf800].join());
        resident.release();

        // A later partial write to a gap must win over the older packed words.
        const last = address + 3 * pitch;
        memory.deferVramWrite(last, 2, pitch, data => { if (data) data.set([0x34, 0x12]); }, last,
            {writtenRowBytes: 2, replaceOverlaps: true});
        const mixed = frame.captureTexture(state.texture)!;
        assert.equal(new Uint16Array(mixed.read().buffer)[3072], 0x1234);
        mixed.release();
    });

    it('reads a color byte or word from a partially replaced snapshot and preserves both changes on a later download', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, pitch = drawWidth * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {},
        });
        const buffer = {size: drawWidth * 8 * snapshotBytesPerPixel} as GPUBuffer;
        const reads: string[] = [];
        const rowData = new Uint32Array(4);
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [buffer], rowData, canvas: {width: drawWidth, height: 16},
            readRegion(_buffer: GPUBuffer, x: number, y: number, w: number, h: number) {
                reads.push([x, y, w, h, ...rowData].join());
                if (w === 1 && h === 2) return Uint8ClampedArray.of(1, 2, 3, 255, 0xab, 0, 0, 255);
                if (w === 1) return y ? Uint8ClampedArray.of(0xab, 0, 0, 255) : Uint8ClampedArray.of(1, 2, 3, 255);
                return new Uint8ClampedArray(w * h * 4).fill(42);
            },
        });
        for (const [channel, expected] of [[0, 1], [1, 2], [2, 3], [3, 0xab], [0, 0xab030201]]) {
            const {snapshot} = pool.capture(buffer.size, {firstColorRow: 2, colorRows: 6, depthRows: 0,
                stencil: true, columns: drawWidth})!;
            frame.storeColor({address, width: drawWidth, stride: drawWidth, rows: 8, bytes: 4,
                format: PixelFormat.RGBA_8888}, snapshot, 2, 8);
            snapshot.release();
            const newer = address + 6 * pitch;
            memory.deferVramWrite(newer, 4, pitch, data => data?.fill(77), newer,
                {writtenRowBytes: 4, replaceOverlaps: true});
            const probe = address + 3 * pitch + 480 * 4 + channel;
            const word = expected > 255;
            memory.readVramRange(probe, word ? 4 : 1);
            assert.equal(word ? memory.lwu(probe) : memory.lbu(probe), expected);
            const alpha = Number(channel === 3);
            assert.equal(reads.join(), [480, alpha, 1, word ? 2 : 1, 3, 1, 0, word ? 1 : alpha].join());
            memory.sb(probe, 99);
            assert.equal(memory.lbu(newer), 77);
            assert.equal(memory.lbu(probe + 8), 42);
            assert.equal(memory.lbu(probe), 99);
            if (word) assert.equal(memory.lwu(probe), 0xab030263);
            assert.equal(memory.lbu(newer), 77);
            assert.equal(reads.length, 2);
            reads.length = 0;
        }
    });

    it('serves adjacent byte reads from a mapped color row without replacing newer CPU data', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, width = 64, pitch = width * 4;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const rows: number[] = [], waiting: number[] = [];
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {
            memory, colorWrites: new Map(), restoreRGBA: {},
            surface: {probes: {
                submitted: () => ({
                    read: (x: number, y: number) => x === 4 && y === 4 ? 0xab030201 : undefined,
                    waitForRow: (row: number) => { waiting.push(row); return Promise.resolve(); },
                }),
                remember: (row: number) => rows.push(row),
            }},
        });
        const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected framebuffer download'); },
            undefined, {} as GPUBuffer);
        frame['storeColor']({address, width, stride: width, rows: 8, size: pitch * 8,
            format: PixelFormat.RGBA_8888, bytes: 4, truncated: false}, snapshot, 0, 8);
        snapshot.release();
        const pixel = address + 4 * pitch + 4 * 4;
        assert.ok(memory.prepareVramRead(pixel, 1));
        assert.ok(memory.prepareVramRead(pixel, 4));
        assert.equal(memory.prepareVramRead(pixel, 8), undefined);
        assert.equal(waiting.join(), '4,4');
        assert.equal(memory.lbu(pixel), 1);
        memory.sb(pixel, 99);
        assert.equal(memory.lbu(pixel + 1), 2);
        assert.equal(memory.lbu(pixel + 2), 3);
        assert.equal(memory.lbu(pixel + 3), 0xab);
        assert.equal(memory.lwu(pixel), 0xab030263);
        assert.equal(rows.join(), '4,4,4,4');
        assert.equal(frame['recentColorProbe']?.address, address);
    });

    it('answers depth probes inside a clear sprite only, retaining the original bounds after a swap', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0xcc000, rows = 272;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        memory.setEdramTranslation(1024);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: drawWidth, depthOffset: offset, endDepthRow: rows,
            depthWrites: new Map(), decodeDepth: [], capacity: rows, depthSurface: {offset, stride: drawWidth},
        });
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        const format = new VertexInfo().setState(state);
        const vertices = Int16Array.of(0,0,-1, 480,272,-1, 480,0,-1, 0,272,-1);
        const indices = Uint32Array.of(3,0,2,3,2,1);
        const scissor = {x: 0, y: 8, width: 2048, height: 1080};
        const clear = () => throughDepthClear(scissor, vertices, format, indices, 4);
        let probes = 0;
        const ready = Promise.resolve();
        const read = (x: number, y: number) => {
            const snapshot = new FramebufferSnapshot(() => { throw new Error('Unexpected full depth read'); },
                undefined, {} as GPUBuffer, () => { probes++; return 0x1234; });
            snapshot.prefetchedDepth = {read: () => undefined, waitForRow: () => ready, pixels: () => undefined};
            frame.depthClear = clear();
            frame.storeDepth(offset, drawWidth, snapshot);
            snapshot.release();
            frame.depthClear = undefined;
            const address = memory.mapVramAddress(base + Memory.EDRAM_SIZE * 3 + offset + 2 * (y * drawWidth + x));
            const cleared = x < 480 && y >= 2 && y < 272;
            assert.equal(memory.prepareVramRead(address, 2), cleared ? undefined : ready);
            memory.readVramRange(address, 2);
            return memory.lhu(address);
        };
        assert.equal(read(0, 2), 0xffff);
        assert.equal(read(479, 271), 0xffff);
        assert.equal(probes, 0);
        assert.equal(read(0, 1), 0x1234);
        assert.equal(read(480, 271), 0x1234);
        assert.equal(probes, 2);
        vertices[2] = 15;
        assert.equal(clear(), undefined);
        vertices[2] = -1;
        indices[1] = 1;
        assert.equal(clear(), undefined);
    });

    it('rasterizes native depth with the scissor, flat alpha and greater-or-equal depth test', () => {
        const bounds = {left: 0, top: 0, right: 4, bottom: 4};
        const depth = new SmallDepthBuffer(bounds, 11);
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (NumericEnum.Float << 7) | (ColorEnum.Color8888 << 2);
        const format = new VertexInfo().setState(state);
        const vertices = new Uint8Array(format.size * 3);
        const view = new DataView(vertices.buffer);
        const draw = (z: number, alpha: number) => {
            const corners = [[0, 0], [4, 0], [0, 4]];
            for (let i = 0; i < corners.length; i++) {
                const base = i * format.size;
                const position = base + format.positionOffset;
                view.setFloat32(position, corners[i][0], true);
                view.setFloat32(position + 4, corners[i][1], true);
                view.setFloat32(position + 8, z, true);
                view.setUint8(base + format.colorOffset + 3, alpha);
            }
            assert.ok(depth.draw(vertices, format, {...bounds, left: 1}));
        };
        draw(1024, 255);
        draw(512, 255);
        draw(2048, 0);
        assert.equal(depth.pixels[0], 11);
        assert.equal(depth.pixels[1], 1024);
        assert.equal(depth.pixels[5], 1024);
        assert.equal(depth.pixels[15], 11);
    });

    it('publishes the rasterized depth rectangle without resolving or replacing its translated neighbors', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0xc8000;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const depth = new SmallDepthBuffer({left: 0, top: 0, right: 63, bottom: 63}, 0x1234);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, depthOffset: offset, depthStride: 64, invalidateScanout: () => {},
        });
        const address = base + Memory.EDRAM_SIZE * 3 + offset;
        const sample = memory.mapVramAddress(address);
        const last = memory.mapVramAddress(address + (62 * 64 + 62) * 2);
        const neighbor = last + 2;
        let fallback = 0;
        memory.deferVramWrite(last, 4, 4, bytes => {
            if (bytes) {
                fallback++;
                bytes.fill(0x55);
            }
        });
        frame.storeSmallDepth(depth);
        assert.equal(memory.lhu(sample), 0x1234);
        assert.equal(memory.lhu(last), 0x1234);
        assert.equal(fallback, 0);
        assert.equal(memory.lhu(neighbor), 0x5555);
        assert.equal(fallback, 1);
        assert.equal(memory.lhu(last), 0x1234);

        depth.pixels.fill(0x7654);
        frame.storeSmallDepth(depth);
        // CPU and GE share the bytes. A store posted during the draw must win
        // before the worker publishes the raster result.
        const view = memory.physicalViewRange(sample, 2);
        new DataView(view.buffer, view.start, 2).setUint16(0, 0x2468, true);
        memory.invalidateVramRanges([{start: sample, end: sample + 2}]);
        memory.publishRasterizedVramWrites();
        assert.equal(memory.lhu(sample), 0x2468);
        assert.equal(memory.lhu(last), 0x7654);
        assert.equal(memory.lhu(neighbor), 0x5555);
    });

    it('shares a depth probe across nearby samples and preserves CPU writes on a distant read', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0xcc000, rows = 272;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: drawWidth, depthOffset: offset, endDepthRow: rows,
            depthWrites: new Map(), decodeDepth: [], capacity: rows, depthSurface: {offset, stride: drawWidth},
        });
        const width = drawWidth, pixels = new Uint32Array(width * rows * 2);
        const buffer = {size: width * rows * snapshotBytesPerPixel} as GPUBuffer;
        const reads: string[] = [];
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [buffer], buffers: new Map(), rowData: new Uint32Array(4),
            canvas: {width, height: rows * 2}, context: {getCurrentTexture: () => ({createView() {}})},
            device: {
                queue: {writeBuffer() {}, submit() {}},
                createCommandEncoder: () => ({finish() {}, beginRenderPass: () => ({
                    setPipeline() {}, setBindGroup() {}, draw() {}, end() {},
                    setViewport(...args: number[]) { reads.push(args.slice(0, 4).join()); },
                })}),
            },
            output: {drawImage() {}, getImageData(_x: number, _y: number, w: number, h: number) {
                if (w < width) {
                    const [left, top] = reads[0].split(',').map(Number);
                    const tile = Uint32Array.from({length: w * h}, (_, i) =>
                        0xff000000 | (((top + Math.floor(i / w)) * 256 + left + i % w) << 8));
                    return {data: new Uint8ClampedArray(tile.buffer)};
                }
                pixels.fill(0xffabcd00);
                return {data: new Uint8ClampedArray(pixels.buffer)};
            }},
        });
        const mirror = base + Memory.EDRAM_SIZE * 3 + offset;
        for (const [translation, x, y] of [[1024, 0, 0], [512, 157, 35], [1024, 511, 271], [1024, 249, 99]]) {
            memory.setEdramTranslation(translation);
            const {snapshot} = pool.capture(buffer.size, {firstColorRow: 0, colorRows: rows, depthRows: rows,
                stencil: true, columns: width})!;
            frame.storeDepth(offset, width, snapshot);
            snapshot.release();
            const address = memory.mapVramAddress(mirror + 2 * (y * width + x));
            memory.readVramRange(address, 2);
            assert.equal(memory.lhu(address), (y * 256 + x) & 0xffff);
            memory.sh(address, 0xbeef);
            const nx = x < 4 ? x + 4 : x - 4, ny = y + 7 < rows ? y + 7 : y - 7;
            const nearby = memory.mapVramAddress(mirror + 2 * (ny * width + nx));
            memory.readVramRange(nearby, 2);
            assert.equal(memory.lhu(nearby), (ny * 256 + nx) & 0xffff);
            assert.equal(reads.length, 1);
            const [left, top, w, h] = reads[0].split(',').map(Number);
            assert.ok(left >= 0 && top >= 0 && left + w <= width && top + h <= rows && w * h <= 1024);
            memory.sh(nearby, 0xcafe);
            const distant = memory.mapVramAddress(mirror + 2 * (y * width + (x ^ 256)));
            assert.equal(memory.lhu(distant), 0xabcd);
            assert.equal(memory.lhu(address), 0xbeef);
            assert.equal(memory.lhu(nearby), 0xcafe);
            assert.equal(reads.pop(), [0,0,width,rows * 2].join());
            assert.equal(reads.length, 1);
            reads.length = 0;
        }
    });

    it('resolves consecutive depth reads from a small effect with a single canvas read', () => {
        const base = Memory.DEFAULT_FRAME_ADDRESS, offset = 0x158000, width = 64;
        const memory = new TestMemory(base + Memory.EDRAM_SIZE);
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, surfaces: new Map(), depthStride: width, depthOffset: offset, endDepthRow: width,
            depthWrites: new Map(), decodeDepth: [], capacity: 272, depthSurface: {offset, stride: width},
        });
        const buffer = {size: drawWidth * 272 * snapshotBytesPerPixel} as GPUBuffer;
        const reads: string[] = [];
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [buffer], buffers: new Map(), rowData: new Uint32Array(4), canvas: {width: drawWidth, height: 544},
            readRegion(_buffer: GPUBuffer, x: number, y: number, w: number, h: number) {
                reads.push([x,y,w,h].join());
                const words = new Uint32Array(w * h);
                for (let i = 0; i < words.length; i++) words[i] = 0xff000000 | ((i % (width * width)) + 1) << 8;
                return new Uint8ClampedArray(words.buffer);
            },
        });
        const {snapshot} = pool.capture(buffer.size, {firstColorRow: 0, colorRows: width, depthRows: width,
            stencil: true, columns: width})!;
        frame.storeDepth(offset, width, snapshot);
        snapshot.release();
        assert.equal(reads.length, 0);
        const mirror = base + Memory.EDRAM_SIZE * 3 + offset;
        for (const i of [0, 1, 16, 63, 64, 4095]) {
            const address = memory.mapVramAddress(mirror + i * 2);
            memory.readVramRange(address, 2);
            assert.equal(memory.lhu(address), i + 1);
        }
        assert.equal(reads.join(), '0,0,64,128');
    });

    it('refreshes a canvas that returns an earlier image during consecutive framebuffer reads', () => {
        const height = 544, columns = 256;
        const rowsBuffer = {};
        for (const staleDrawingBuffer of [false, true]) {
            let colors = new Uint32Array(0), depths = new Uint32Array(0);
            let resets = 0, presented = false;
            let captured = new Uint8ClampedArray(0);
            const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
                available: [], buffers: new Map(), rows: rowsBuffer, rowData: new Uint32Array(4),
                canvas: {
                    get width() { return drawWidth; },
                    set width(_value: number) { resets++; presented = false; },
                    height,
                },
                allocate() { return {}; },
                context: {getCurrentTexture: () => ({createView() {}})},
                device: {
                    queue: {
                        writeBuffer(buffer: object, offset: number, words: Uint32Array) {
                            if (buffer === rowsBuffer) return;
                            if (offset === drawWidth * 4) colors = words.slice();
                            else depths = words.slice();
                        },
                        submit() {},
                    },
                    createCommandEncoder: () => ({finish() {}, beginRenderPass: () => ({
                        setPipeline() {}, setBindGroup() {}, setViewport() {}, draw() {}, end() {},
                    })}),
                },
                output: {
                    drawImage() {
                        if (staleDrawingBuffer && presented) return;
                        const words = new Uint32Array(columns * 2);
                        for (let x = 0; x < columns; x++) {
                            words[x] = colors[x] | 0xff000000;
                            words[columns + x] = (colors[x] >>> 24) | (depths[x] << 8) | 0xff000000;
                        }
                        captured = new Uint8ClampedArray(words.buffer);
                        presented = true;
                    },
                    getImageData() { return {data: captured}; },
                },
            });
            assert.ok(pool['verifyBytes']());
            assert.equal(resets, staleDrawingBuffer ? 2 : 0);
        }
    });

    it('uses the canvas allocation for full-pitch color and matching depth rows only', () => {
        const buffer = {size: drawWidth * 272 * snapshotBytesPerPixel} as GPUBuffer;
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [buffer], rowData: new Uint32Array(4), canvas: {width: drawWidth, height: 544},
            readRegion: () => new Uint8ClampedArray(words.buffer, words.byteOffset, words.byteLength),
        });
        const count = drawWidth * 2;
        let words = new Uint32Array(new ArrayBuffer(count * 4 + 8), 4, count).fill(0xff174389);
        const rows = {firstColorRow: 0, colorRows: 2, depthRows: 0, stencil: false, columns: drawWidth};
        const read = () => {
            const {snapshot} = pool.capture(buffer.size, rows)!;
            const result = snapshot.readPixels();
            snapshot.release();
            return result;
        };
        const colors = read();
        assert.ok(colors.buffer === words.buffer);
        assert.equal(colors.byteOffset, 4);
        assert.equal(colors[count - 1], 0xff174389);
        words = new Uint32Array(2 * count).fill(0xff123456);
        words.fill(0xffabcd78, count);
        rows.stencil = true;
        rows.depthRows = 2;
        const both = read();
        assert.ok(both.buffer === words.buffer);
        assert.equal(both[count - 1], 0x78123456);
        assert.equal(both[count], 0xabcd);
        assert.equal(both[count * 2 - 1], 0xabcd);
        rows.firstColorRow = 1;
        words.fill(0xffabcd78, count);
        const offset = read();
        assert.ok(offset.buffer !== words.buffer);
        assert.equal(offset[0], 0);
        assert.equal(offset[drawWidth], 0x78123456);
        assert.equal(offset[3 * drawWidth], 0xabcd);
    });

    it('reads narrow effects at their real width and restores color, stencil and mirrored depth at the GE pitch', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const width = 64, height = 272, offset = 0x158000;
        const buffer = {size: drawWidth * height * snapshotBytesPerPixel} as GPUBuffer;
        let viewport = '', read = '';
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [buffer], buffers: new Map(), rowData: new Uint32Array(4),
            canvas: {width: drawWidth, height: height * 2}, context: {getCurrentTexture: () => ({createView() {}})},
            device: {
                queue: {writeBuffer() {}, submit() {}},
                createCommandEncoder: () => ({finish() {}, beginRenderPass: () => ({
                    setPipeline() {}, setBindGroup() {}, draw() {}, end() {},
                    setViewport(_x: number, _y: number, w: number, h: number) { viewport = [w,h].join(); },
                })}),
            },
            output: {drawImage() {}, getImageData(_x: number, _y: number, w: number, h: number) {
                read = [w,h].join();
                const words = new Uint32Array(w * h);
                words[2 * w - 1] = 0xff123456;
                words[4 * w - 1] = 0xffabcd55;
                words[5 * w - 1] = 0xffcdef00;
                return {data: new Uint8ClampedArray(words.buffer)};
            }},
        });
        const {snapshot} = pool.capture(buffer.size, {firstColorRow: 2, colorRows: 2, depthRows: 3, stencil: true, columns: width})!;
        const frame = Object.assign(Object.create(Framebuffer.prototype), {
            memory, capacity: height, depthStride: width, depthOffset: offset, endDepthRow: 3, surfaces: new Map(),
        });
        frame.storeDepth(offset, width, snapshot);
        assert.equal(read, '');
        assert.equal(memory.lhu(0x04600000 + offset + (3 * width - 1) * 2), 0xcdef);
        assert.equal(viewport, '64,5');
        assert.equal(read, viewport);
        const pixels = snapshot.readPixels();
        assert.equal(pixels[3 * drawWidth + width - 1], 0x55123456);
        assert.equal(pixels[3 * drawWidth + width], 0);
        assert.equal(pixels[pixels.length / 2 + drawWidth + width - 1], 0xabcd);
        assert.equal(pixels.length, 2 * drawWidth * 4);
        snapshot.release();
    });

    it('recycles overlapping effect snapshots within the buffer count and byte limits', () => {
        const buffers = new Map<GPUBuffer, GPUBindGroup>();
        let destroyed = 0;
        const pool: LazyFramebufferReadback = Object.assign(Object.create(LazyFramebufferReadback.prototype), {
            available: [], buffers, stats: new GpuStats(), allocate(size: number) {
                const buffer = {size, destroy() { destroyed++; }} as GPUBuffer;
                buffers.set(buffer, {} as GPUBindGroup);
                return buffer;
            },
        });
        const rows = {firstColorRow: 2, colorRows: 59, depthRows: 0, stencil: false, columns: drawWidth};
        const page = drawWidth * 272 * snapshotBytesPerPixel;
        const full = drawWidth * 512 * snapshotBytesPerPixel;
        // A series of shrinking TRXKICK patches can retain an earlier
        // framebuffer per row while the next post-processing pass starts.
        const effects = Array.from({length: 24}, () => pool.capture(page, rows));
        assert.ok(effects.every(Boolean));
        assert.equal(pool.capture(page, rows), undefined);
        const last = effects.pop()!;
        last.snapshot.release();
        const next = pool.capture(page, rows)!;
        assert.equal(next.buffer, last.buffer);
        next.snapshot.release();
        const larger = pool.capture(full, rows)!;
        assert.equal(larger.buffer.size, full);
        assert.equal(destroyed, 1);
        assert.equal(buffers.size, 24);
        assert.ok(!buffers.has(last.buffer));
        effects.forEach(effect => effect!.snapshot.release());
        // Mixing capacities must still respect the original worst-case
        // allocation of 16 full-height buffers, even below the count limit.
        const tall = [larger];
        for (let i = 1; i < 16; i++) tall.push(pool.capture(full, rows)!);
        assert.ok(tall.every(Boolean));
        assert.equal(pool.capture(full, rows), undefined);
        assert.equal(buffers.size, 16);
        tall.pop()!.snapshot.release();
        const short = pool.capture(page, rows)!;
        // Two 272-row replacements would exceed the last 512-row slot.
        assert.equal(pool.capture(page, rows), undefined);
        assert.equal(buffers.size, 16);
        short.snapshot.release();
        tall.forEach(effect => effect.snapshot.release());
    });

    it('assembles overlapping RGB565 strips on the GPU and saves the newest pixels', () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS, stride = 1024, pitch = stride * 2;
        const memory = new TestMemory(address + Memory.EDRAM_SIZE);
        const colorWrites = new Map();
        let downloads = 0, releases = 0;
        const strip = (x: number, rgba: number) => {
            const base = address + x * 2, start = base + pitch;
            const target = {address: base, width: drawWidth, stride, format: PixelFormat.RGBA_5650, bytes: 2};
            const snapshot = new FramebufferSnapshot(() => {
                downloads++;
                return new Uint32Array(drawWidth * 3).fill(rgba);
            }, () => { releases++; }, {label: String(x)} as GPUBuffer);
            const pending = memory.deferVramWrite(start, pitch + drawWidth * 2, pitch, snapshot.retain(() => {}), start,
                {writtenRowBytes: drawWidth * 2, replaceOverlaps: true});
            colorWrites.set(pending, {target, start, pending, snapshot, firstRow: 1, endRow: 3});
            snapshot.release();
        };
        memory.sh(address, 0x1234);
        memory.sh(address + 3 * pitch, 0x5678);
        strip(0, 0xff0000ff);
        strip(64, 0xff00ff00);
        strip(128, 0xffff0000);
        const frame: Framebuffer = Object.assign(Object.create(Framebuffer.prototype), {memory, colorWrites});
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x040000 | stride;
        state.data[GpuOpCodes.TSIZE0] = 0x0209;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_5650;
        const resident = frame.captureTexture(state.texture);
        assert.ok(resident);
        const copies: string[] = [];
        const encoder = {copyBufferToTexture(source: {buffer: GPUBuffer; offset: number}, destination: {origin: number[]}, size: number[]) {
            copies.push([source.buffer.label, source.offset, ...destination.origin, ...size].join());
        }} as unknown as GPUCommandEncoder;
        const device = {createTexture: () => ({createView: () => ({}), destroy() {}}),
            queue: {writeTexture() {}}} as unknown as GPUDevice;
        resident!.upload(device, encoder, new GpuStats());
        assert.equal(copies.sort().join(';'), ['0,2048,0,1,64,2', '128,2048,128,1,384,2', '64,2048,64,1,64,2'].join(';'));
        assert.equal(downloads, 0);
        memory.invalidateVramRanges([{start: address + pitch, end: address + 3 * pitch}]);
        assert.equal(releases, 0);
        const saved = new Uint16Array(resident!.read().buffer);
        assert.equal(saved[0], 0x1234);
        assert.equal(saved[stride * 3], 0x5678);
        for (const row of [stride, stride * 2]) {
            assert.equal(saved[row + 63], 0x001f);
            assert.equal(saved[row + 64], 0x07e0);
            assert.equal(saved[row + 127], 0x07e0);
            assert.equal(saved[row + 128], 0xf800);
            assert.equal(saved[row + 511], 0xf800);
        }
        resident!.release();
        assert.equal(releases, 3);
    });

    it('keeps the NeHe lesson 10 floor and ceiling in tiles with continuous texture coordinates', () => {
        const [header, ...lines] = readFileSync('data/samples/Data/world.txt', 'utf8').split(/\r?\n/)
            .map(line => line.trim()).filter(line => line && !line.startsWith('//'));
        const vertices = lines.map(line => line.split(/\s+/).map(Number));
        assert.equal(vertices.length, Number(header.split(/\s+/)[1]) * 3);

        const area = [0, 0];
        for (let i = 0; i < vertices.length; i += 3) {
            const triangle = vertices.slice(i, i + 3);
            const [a, b, c] = triangle;
            const height = a[1];
            if (!triangle.every(vertex => vertex[1] === height)) continue;
            // A corner outside the GE's screen range can discard an entire triangle.
            const x = triangle.map(vertex => vertex[0]);
            const z = triangle.map(vertex => vertex[2]);
            assert.ok(Math.max(...x) - Math.min(...x) <= 3);
            assert.ok(Math.max(...z) - Math.min(...z) <= 3);
            for (const [x, , z, u, v] of triangle) {
                assert.equal(u, x + 3);
                assert.equal(v, 3 - z);
            }
            area[height] += Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / 2;
        }
        assert.equal(area.join(','), '36,36');
    });

    it('uses the uncached bus data for inline clear vertices across cache lines', () => {
        const memory = createMemory(0x1000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const start = 0x08000100;
        const vertices = 0x0800023c;
        const uncached = vertices | 0x40000000;
        const commands = [
            (GpuOpCodes.BASE << 24) | 0x80000,
            (GpuOpCodes.VERTEXTYPE << 24) | (1 << 23) | (NumericEnum.Short << 7) | (ColorEnum.Color8888 << 2),
            (GpuOpCodes.VADDR << 24) | (vertices & 0xffffff),
            (GpuOpCodes.CLEAR << 24) | 0x501,
            (GpuOpCodes.PRIM << 24) | (PrimitiveType.Sprites << 16) | 2,
            GpuOpCodes.END << 24,
        ];
        commands.forEach((value, i) => memory.sw((start | 0x40000000) + i * 4, value));
        memory.lw(vertices);
        memory.lw(vertices + 4);
        memory.sw(uncached, 0x123456);
        memory.sw(uncached + 12, 0x123456);
        memory.sh(uncached + 16, 480);
        memory.sh(uncached + 18, 272);
        assert.equal(memory.lhu(vertices + 16), 0);

        const corners: string[] = [];
        gpu.onDrawBatches.add((buffer, [batch]) => {
            const data = buffer.getData();
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            for (let vertex = 0; vertex < 4; vertex++) {
                const offset = batch.dataLow + vertex * 12;
                assert.equal(view.getUint32(offset, true), 0x123456);
                corners.push([view.getInt16(offset + 4, true), view.getInt16(offset + 6, true)].join(','));
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(corners.join(' '), '0,0 480,272 480,0 0,272');
        } finally {
            gpu.unregister();
        }
    });

    it('keeps a short FINISH list pending for host readback without a guest wait', () => {
        const memory = new TestMemory(1024);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const start = 0x100;
        const vertices = 0x200;
        const commands = [
            (GpuOpCodes.VERTEXTYPE << 24) | (NumericEnum.Float << 7),
            (GpuOpCodes.VADDR << 24) | vertices,
            (GpuOpCodes.SCISSOR2 << 24) | (3 << 10) | 3,
            (GpuOpCodes.PRIM << 24) | (PrimitiveType.Triangles << 16) | 3,
            GpuOpCodes.FINISH << 24,
            GpuOpCodes.END << 24,
        ];
        commands.forEach((value, index) => memory.sw(start + index * 4, value));
        let submitted = false;
        gpu.onDrawBatches.add(() => { submitted = true; });
        gpu.register();
        try {
            const id = gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            assert.ok(submitted);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Drawing);
            assert.ok(gpu.isHostOnlySync(gpu.drawSync(SyncType.WaitForCompletion)));

            gpu.sync();
            Microtask.execute();
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Completed);
            assert.equal(gpu.drawSync(SyncType.WaitForCompletion), 0);
        } finally {
            gpu.unregister();
        }
    });

    it('lets a GE list peek observe shared completion before a worker event is delivered', () => {
        const memory = new TestMemory(0x10000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const shared = GeWorkerMemory.create();
        const start = 0x100;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        [command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7), command(GpuOpCodes.VADDR, 0x200),
            command(GpuOpCodes.PRIM, PrimitiveType.Triangles << 16 | 3), command(GpuOpCodes.FINISH),
            command(GpuOpCodes.END)].forEach((value, i) => memory.sw(start + i * 4, value));
        gpu.onDrawBatches.add(() => {});
        gpu.setRenderPoller(() => {
            if (Atomics.load(shared.status, GeResult.Sequence) === 1) gpu.sync();
        });
        gpu.register();
        try {
            const id = gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Drawing);
            shared.publish(1);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Completed);
            Microtask.execute();
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Completed);
        } finally {
            gpu.unregister();
        }
    });

    it('checks command fetch hazards when a RAM list jumps into VRAM', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const ram = Memory.MAIN_OFFSET + 0x100, vram = Memory.DEFAULT_FRAME_ADDRESS + 0x100;
        const checks: number[] = [];
        const write = (address: number, value: number) => memory.sw(address | 0x40000000, value);
        let barriers = 0;
        gpu.readsRenderTarget = address => {
            checks.push(address);
            return address === vram;
        };
        gpu.renderBarrier = () => {
            barriers++;
            write(vram, (GpuOpCodes.BASE << 24) | 0x080000);
            return false;
        };
        write(ram, (GpuOpCodes.BASE << 24) | 0x040000);
        write(ram + 4, (GpuOpCodes.JUMP << 24) | (vram & 0xffffff));
        write(vram, GpuOpCodes.NOP << 24);
        write(vram + 4, GpuOpCodes.END << 24);
        try {
            const list = gpu.listEnqueue(ram, 0, 0, null);
            assert.equal(gpu.listSync(list, SyncType.Peek), DisplayListStatus.Completed);
            assert.equal(gpu.state.data[GpuOpCodes.BASE], 0x080000);
            assert.equal(barriers, 1);
            assert.equal(checks.join(','), [vram, vram + 4].join(','));
        } finally {
            gpu.unregister();
        }
    });

    it('keeps draws together when a VRAM list follows a short translated depth target', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const base = Memory.DEFAULT_FRAME_ADDRESS, listAddress = base + 0x1680c0;
        const op = GpuOpCodes, command = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const draw = command(op.PRIM, (PrimitiveType.Triangles << 16) | 3);
        const commands = [
            command(op.BASE, 0x80000),
            command(op.VERTEXTYPE, (NumericEnum.Short << 7) | (1 << 23)),
            command(op.VADDR, 0x200),
            command(op.FRAMEBUFPTR, 0x154000), command(op.FRAMEBUFWIDTH, 128),
            command(op.ZBUFPTR, 0x15c000), command(op.ZBUFWIDTH, 128),
            command(op.ZTESTENABLE, 1),
            command(op.REGION2, (127 << 10) | 127), command(op.SCISSOR2, (127 << 10) | 127),
            draw, command(op.SCISSOR1, 1), draw,
            command(op.FINISH), command(op.END),
        ];
        commands.forEach((value, i) => memory.sw(listAddress + i * 4, value));
        const submissions: number[] = [];
        gpu.onDrawBatches.add((_vertices, batches) => {
            submissions.push(batches.length);
            gpu.sync();
        });
        try {
            const list = gpu.listEnqueue(listAddress, 0, 0, null);
            Microtask.execute();
            assert.equal(gpu.listSync(list, SyncType.Peek), DisplayListStatus.Completed);
            assert.equal(submissions.join(','), '2');
        } finally {
            gpu.unregister();
        }
    });

    it('keeps depth hazards inside the inclusive region and scissor in translated VRAM', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const data = new GpuState().data, op = GpuOpCodes;
        const depth = Memory.DEFAULT_FRAME_ADDRESS + 0x15c000;
        const mirror = depth + Memory.EDRAM_SIZE * 3;
        const rowBytes = 128 * 2;
        data[op.ZBUFPTR] = 0x15c000;
        data[op.ZBUFWIDTH] = 128;
        data[op.ZTESTENABLE] = 1;
        data[op.REGION2] = (383 << 10) | 127;
        data[op.SCISSOR2] = (127 << 10) | 127;
        try {
            gpu.trackRenderTargets(data, PrimitiveType.Triangles);
            const lastWord = memory.mapVramAddress(mirror + 128 * rowBytes - 2);
            assert.equal(gpu.readsRenderTarget(lastWord, 2), true);
            assert.equal(gpu.readsRenderTarget(depth + 0xc000, 4), false);

            data[op.SCISSOR2] = (399 << 10) | 127;
            gpu.trackRenderTargets(data, PrimitiveType.Triangles);
            const tallWord = memory.mapVramAddress(mirror + 384 * rowBytes - 2);
            assert.equal(gpu.readsRenderTarget(tallWord, 2), true);
            assert.equal(gpu.readsRenderTarget(depth + 384 * rowBytes + 0x4000, 4), false);
        } finally {
            gpu.unregister();
        }
    });

    it('submits pending color writes before fetching a GE command below the LCD', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const ram = Memory.MAIN_OFFSET + 0x100;
        const vram = Memory.DEFAULT_FRAME_ADDRESS + 0x88000;
        const commandAddress = vram + 300 * 512 * 4;
        const op = GpuOpCodes, command = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const extent = (319 << 10) | 511;
        const commands = [
            command(op.BASE, 0x080000), command(op.VERTEXTYPE, (NumericEnum.Short << 7) | (1 << 23)),
            command(op.VADDR, 0x200), command(op.FRAMEBUFPTR, vram & 0xffffff), command(op.FRAMEBUFWIDTH, 512),
            command(op.PSM, PixelFormat.RGBA_8888), command(op.REGION2, extent), command(op.SCISSOR2, extent),
            command(op.PRIM, (PrimitiveType.Triangles << 16) | 3), command(op.TFLUSH),
            command(op.BASE, 0x040000), command(op.JUMP, commandAddress & 0xffffff),
        ];
        const write = (address: number, value: number) => memory.sw(address | 0x40000000, value);
        commands.forEach((value, i) => write(ram + i * 4, value));
        [0, 299, 0, 6, 299, 0, 0, 307, 0].forEach((value, i) => memory.sh((ram + 0x100 + i * 2) | 0x40000000, value));
        write(commandAddress, command(op.NOP));
        write(commandAddress + 4, command(op.END));
        gpu.onDrawBatches.add(() => {
            write(commandAddress, command(op.BASE, 0x080000));
            gpu.sync();
        });
        try {
            const list = gpu.listEnqueue(ram, 0, 0, null);
            Microtask.execute();
            assert.equal(gpu.listSync(list, SyncType.Peek), DisplayListStatus.Completed);
            assert.equal(gpu.state.data[op.BASE], 0x080000);
        } finally {
            gpu.unregister();
        }
    });

    it('updates tall color ranges when the viewport or through mode changes', () => {
        const gpu = new PspGpu(createMemory(0x1000), new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const {data} = new GpuState(), op = GpuOpCodes;
        const base = Memory.DEFAULT_FRAME_ADDRESS + 0x88000;
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        const target = () => gpu.trackRenderTargets(data, PrimitiveType.Triangles);
        const bottomWord = base + (319 * 512 + 399) * 2;
        data[op.FRAMEBUFPTR] = base;
        data[op.FRAMEBUFWIDTH] = 512;
        data[op.PSM] = PixelFormat.RGBA_5650;
        data[op.REGION2] = data[op.SCISSOR2] = (319 << 10) | 399;
        data[op.VIEWPORTX1] = float24(240);
        data[op.VIEWPORTY1] = float24(-136);
        try {
            target();
            assert.equal(gpu.readsRenderTarget(bottomWord, 2), false);

            data[op.VIEWPORTX1] = float24(200);
            target();
            assert.equal(gpu.readsRenderTarget(bottomWord, 2), true);
            assert.equal(gpu.readsRenderTarget(bottomWord + 2, 2), false);
            assert.equal(gpu.readsRenderTarget(base + 320 * 512 * 2, 2), false);

            gpu.unregister();
            data[op.VIEWPORTX1] = float24(240);
            target();
            assert.equal(gpu.readsRenderTarget(bottomWord, 2), false);
            data[op.VERTEXTYPE] = 1 << 23;
            target();
            assert.equal(gpu.readsRenderTarget(bottomWord, 2), true);
        } finally {
            gpu.unregister();
        }
    });

    it('applies a GE buffer copy after earlier draws to the destination', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const list = 0x08000100;
        const source = 0x08000200;
        const frame = Memory.DEFAULT_FRAME_ADDRESS;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const commands = [
            command(GpuOpCodes.BASE, 0x80000),
            command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
            command(GpuOpCodes.VADDR, 0x300),
            command(GpuOpCodes.FRAMEBUFWIDTH, 0x40008),
            command(GpuOpCodes.PSM, PixelFormat.RGBA_8888),
            command(GpuOpCodes.PRIM, (PrimitiveType.Triangles << 16) | 3),
            command(GpuOpCodes.TRXSBP, source & 0xffffff),
            command(GpuOpCodes.TRXSBW, 0x80008),
            command(GpuOpCodes.TRXDBW, 0x40008),
            command(GpuOpCodes.TRXKICK, 1),
            command(GpuOpCodes.FINISH),
            command(GpuOpCodes.END),
        ];
        commands.forEach((value, i) => memory.sw((list | 0x40000000) + i * 4, value));
        memory.sw(source | 0x40000000, 0x12345678);
        let destinationAtSubmission: number | undefined;
        gpu.onDrawBatches.add(() => { destinationAtSubmission = memory.lwu(frame); });
        gpu.register();
        try {
            const id = gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            assert.equal(destinationAtSubmission, 0);
            assert.ok(gpu.renderPending);

            memory.sw(frame, 0xfedcba98); // The earlier rendering reaches VRAM before the copy.
            gpu.sync();
            Microtask.execute();
            assert.equal(memory.lwu(frame), 0x12345678);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Completed);
        } finally {
            gpu.unregister();
        }
    });

    it('prepares a pitched download before submitting the GE list barrier', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const list = Memory.MAIN_OFFSET + 0x100;
        const destination = Memory.MAIN_OFFSET + 0x240;
        const source = Memory.DEFAULT_FRAME_ADDRESS + 0x10000;
        const op = GpuOpCodes, command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const commands = [
            command(op.BASE, 0x080000), command(op.VERTEXTYPE, NumericEnum.Float << 7), command(op.VADDR, 0x300),
            command(op.FRAMEBUFPTR, source & 0xffffff), command(op.FRAMEBUFWIDTH, 32), command(op.PSM, PixelFormat.RGBA_5650),
            command(op.PRIM, PrimitiveType.Triangles << 16 | 3), command(op.TRXSBP, source & 0xffffff),
            command(op.TRXSBW, 0x040000 | 16), command(op.TRXDBP, destination & 0xffffff), command(op.TRXDBW, 0x080000 | 8),
            command(op.TRXSIZE, (1 << 10) | 7), command(op.TRXKICK, 1), command(op.FINISH), command(op.END),
        ];
        commands.forEach((value, i) => memory.sw((list | 0x40000000) + i * 4, value));
        const order: string[] = [];
        gpu.drawBuffer.setRenderer({
            captureTexture: () => undefined,
            preparePitchedDownload(transfer) {
                assert.equal(transfer.src, source);
                assert.equal(transfer.srcPitch, 64);
                assert.equal(transfer.dst, destination);
                assert.equal(transfer.dstPitch, 32);
                assert.equal(transfer.height, 2);
                order.push('prepare');
            },
            copyPitchedDownload() {
                order.push('copy');
                return false;
            },
        });
        gpu.onDrawBatches.add(() => { order.push('submit'); });
        gpu.register();
        try {
            const id = gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            assert.equal(order.join(), 'prepare,submit');
            assert.ok(gpu.renderPending);
            memory.sw(source, 0xaabbccdd);
            memory.sw(source + 64, 0x12345678);
            gpu.sync();
            Microtask.execute();
            assert.equal(order.join(), 'prepare,submit,copy');
            assert.equal(memory.lwu(destination), 0xaabbccdd);
            assert.equal(memory.lwu(destination + 32), 0x12345678);
            assert.equal(gpu.listSync(id, SyncType.Peek), DisplayListStatus.Completed);
        } finally {
            gpu.unregister();
        }
    });

    it('checks unchanged texture ranges once per strip batch and waits for a new overlapping level', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const op = GpuOpCodes, cmd = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const strip = cmd(op.PRIM, PrimitiveType.TriangleStrip << 16 | 3);
        const commands = [
            cmd(op.VERTEXTYPE, (NumericEnum.Short << 7) | NumericEnum.Short),
            cmd(op.VADDR, 0x10100), cmd(op.TEXTUREMAPENABLE, 1), cmd(op.FRAMEBUFWIDTH, 512),
            cmd(op.TMODE, 1 << 16), cmd(op.TFLT, 0x107), cmd(op.TEXADDR0, 0x100000), cmd(op.TEXBUFWIDTH0, 0x40010),
            cmd(op.TEXADDR1, 0x101000), cmd(op.TEXBUFWIDTH1, 0x40008),
            strip, cmd(op.NOP), strip, cmd(op.NOP), strip, cmd(op.NOP), strip,
            cmd(op.TEXADDR1, 0), strip, cmd(op.END),
        ];
        commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
        const check = gpu.textureReadsRenderTarget.bind(gpu);
        let misses = 0, waits = 0;
        gpu.textureReadsRenderTarget = (...args) => {
            const overlap = check(...args);
            if (!overlap && args[0].texture.mipmaps[1].address === 0x04101000) misses++;
            return overlap;
        };
        gpu.onDrawBatches.add(() => { waits++; gpu.sync(); });
        try {
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            assert.equal(waits, 1);
            assert.equal(misses, 1);
        } finally {
            gpu.unregister();
        }
    });

    it('rejects disjoint mip reads without scanning targets and expands the bounds for new writes', () => {
        const gpu = new PspGpu(createMemory(0x1000), new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const data = new GpuState().data, base = Memory.DEFAULT_FRAME_ADDRESS;
        const op = GpuOpCodes, targets = gpu['colorTargets'];
        const add = (offset: number) => {
            data[op.FRAMEBUFPTR] = base + offset;
            data[op.FRAMEBUFWIDTH] = 512;
            data[op.PSM] = PixelFormat.RGBA_5551;
            data[op.SCISSOR2] = (271 << 10) | 479;
            gpu.trackRenderTargets(data, PrimitiveType.TriangleStrip);
        };
        let scans = 0;
        const iterator = targets[Symbol.iterator].bind(targets);
        Object_definePropertyTemporarilly(targets, Symbol.iterator, {configurable: true, value: () => {
            scans++;
            return iterator();
        }}, () => {
            add(0x44000);
            assert.equal(gpu.readsRenderTarget(base, 0x44000), false);
            assert.equal(gpu.readsRenderTarget(base + 0x88000, 0x10000), false);
            assert.equal(scans, 0);
            assert.equal(gpu.readsRenderTarget(base + 0x43fff, 2), true);
            add(0);
            add(0xcc000);
            assert.equal(gpu.readsRenderTarget(base, 4), true);
            assert.equal(gpu.readsRenderTarget(base + 0xcc000, 4), true);
            assert.equal(gpu.readsRenderTarget(base + 0x88000, 0x10000), false);
            gpu.unregister();
            add(0x44000);
            scans = 0;
            assert.equal(gpu.readsRenderTarget(base, 4), false);
            assert.equal(gpu.readsRenderTarget(base + 0xcc000, 4), false);
            assert.equal(scans, 0);
        });
    });

    it('reuses unchanged render target ranges until their inputs or the batch change', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const data = new GpuState().data, op = GpuOpCodes, base = Memory.DEFAULT_FRAME_ADDRESS;
        const target = () => gpu.trackRenderTargets(data, PrimitiveType.TriangleStrip);
        data[op.FRAMEBUFPTR] = base;
        data[op.FRAMEBUFWIDTH] = 512;
        data[op.PSM] = PixelFormat.RGBA_5551;
        data[op.ZBUFPTR] = base + 0x90000;
        data[op.ZBUFWIDTH] = 512;
        data[op.ZTESTENABLE] = 1;
        data[op.SCISSOR2] = (271 << 10) | 479;
        let depthRanges = 0;
        const map = memory.vramMappedRange.bind(memory);
        Object_definePropertyTemporarilly(memory, 'vramMappedRange', {configurable: true, value: (address: number, size: number) => {
            if (address >= base + 3 * Memory.EDRAM_SIZE) depthRanges++;
            return map(address, size);
        }}, () => {
            target();
            data[op.MATERIALAMBIENT] = 0xff0000;
            target();
            assert.equal(depthRanges, 1);
            assert.equal(gpu.readsRenderTarget(base + 480 * 2, 2), false);

            data[op.SCISSOR2] = (271 << 10) | 511;
            target();
            assert.equal(gpu.readsRenderTarget(base + 480 * 2, 2), true);
            assert.equal(depthRanges, 2);

            memory.setEdramTranslation(0x800);
            target();
            assert.equal(depthRanges, 3);

            gpu.trackRenderTargets(data, PrimitiveType.TriangleStrip, {right: 511, bottom: 1});
            target();
            assert.equal(depthRanges, 5);

            gpu.unregister();
            assert.equal(gpu.readsRenderTarget(base, 2), false);
            target();
            assert.equal(gpu.readsRenderTarget(base, 2), true);
            assert.equal(depthRanges, 6);
        });
    });

    it('reads palettes from scissored row padding without flushing queued draws', () => {
        for (const bytes of [2, 4]) {
            const gpu = new PspGpu(createMemory(0x1000), new DummyPspDisplay(), new InterruptManager(), new GpuStats());
            const state = new GpuState(), data = state.data;
            const base = Memory.DEFAULT_FRAME_ADDRESS + 0x800;
            const palette = base + (17 * 512 + 480) * bytes;
            data[GpuOpCodes.FRAMEBUFPTR] = base;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            data[GpuOpCodes.PSM] = bytes === 2 ? PixelFormat.RGBA_5551 : PixelFormat.RGBA_8888;
            data[GpuOpCodes.SCISSOR1] = 4 << 10;
            data[GpuOpCodes.SCISSOR2] = (271 << 10) | 479;
            gpu.queueBatch(gpu.drawBuffer.createBatch(state, PrimitiveType.Triangles));
            assert.equal(gpu.readsRenderTarget(palette, 32 * bytes), false);
            assert.equal(gpu.readsRenderTarget(palette | 0x40000000, 32 * bytes), false);
            assert.equal(gpu.readsRenderTarget(palette - 1, 2), true);
            assert.equal(gpu.readsRenderTarget(palette, 32 * bytes + 1), true);
            data[GpuOpCodes.TRXSBW] = 0x80008;
            data[GpuOpCodes.TRXDBW] = 0x40008;
            data[GpuOpCodes.TRXDBP] = palette;
            data[GpuOpCodes.TRXSIZE] = 7;
            assert.equal(gpu.transferNeedsBarrier(data, 1), true);
            data[GpuOpCodes.SCISSOR2] = (18 << 10) | 487;
            data[GpuOpCodes.REGION2] = (271 << 10) | 479;
            gpu.trackRenderTargets(data, PrimitiveType.Sprites);
            assert.equal(gpu.readsRenderTarget(palette, 8 * bytes), false);
            data[GpuOpCodes.REGION2] = (271 << 10) | 511;
            gpu.trackRenderTargets(data, PrimitiveType.Sprites);
            assert.equal(gpu.readsRenderTarget(palette, 8 * bytes), true);
            assert.equal(gpu.readsRenderTarget(palette + 8 * bytes, 24 * bytes), false);
            data[GpuOpCodes.SCISSOR2] = (271 << 10) | 479;
            gpu.trackRenderTargets(data, PrimitiveType.Triangles);
            assert.equal(gpu.readsRenderTarget(palette, 8 * bytes), true);
            // A second pitch with the same starting byte invalidates the shortcut.
            data[GpuOpCodes.SCISSOR1] = 2 << 10;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 1024;
            data[GpuOpCodes.SCISSOR2] = (271 << 10) | 479;
            gpu.trackRenderTargets(data, PrimitiveType.Triangles);
            assert.equal(gpu.readsRenderTarget(palette + 8 * bytes, 24 * bytes), true);
        }
    });

    it('samples a linear texture in framebuffer row padding without flushing queued draws', () => {
        const gpu = new PspGpu(createMemory(0x1000), new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const state = new GpuState(), data = state.data, op = GpuOpCodes;
        const base = Memory.DEFAULT_FRAME_ADDRESS, padding = 480 * 2;
        data[op.FRAMEBUFWIDTH] = 512;
        data[op.PSM] = PixelFormat.RGBA_5551;
        data[op.SCISSOR2] = (271 << 10) | 479;
        data[op.TEXTUREMAPENABLE] = 1;
        data[op.TSIZE0] = (6 << 8) | 5;
        data[op.TPSM] = PixelFormat.RGBA_5551;
        data[op.TEXBUFWIDTH0] = (base >>> 8) | 512;
        data[op.TEXADDR0] = 64 * 1024 + padding;
        gpu.trackRenderTargets(data, PrimitiveType.TriangleStrip);
        assert.equal(gpu.textureReadsRenderTarget(state), false);

        data[op.TEXADDR0] += 16;
        assert.equal(gpu.textureReadsRenderTarget(state), true);
        data[op.TEXADDR0] -= 16;
        data[op.TEXBUFWIDTH0] = (base >>> 8) | 496;
        assert.equal(gpu.textureReadsRenderTarget(state), true);
        data[op.TEXBUFWIDTH0] = (base >>> 8) | 512;
        data[op.TMODE] = 1;
        assert.equal(gpu.textureReadsRenderTarget(state), true);
        data[op.TMODE] = 0;
        data[op.TEXADDR0] += Memory.EDRAM_SIZE;
        assert.equal(gpu.textureReadsRenderTarget(state), true);
        data[op.TEXADDR0] -= Memory.EDRAM_SIZE;
        data[op.SCISSOR2] = (271 << 10) | 480;
        gpu.trackRenderTargets(data, PrimitiveType.TriangleStrip);
        assert.equal(gpu.textureReadsRenderTarget(state), true);
    });

    it('skips RAM-only batches across uploads and snapshots newly queued VRAM mipmaps', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const state = new GpuState();
        state.data[GpuOpCodes.TRXSBW] = 0x80008;
        state.data[GpuOpCodes.TRXDBW] = 0x40008;
        state.data[GpuOpCodes.TRXDBP] = 0x800;
        state.data[GpuOpCodes.TRXSIZE] = 7;
        const ram = gpu.drawBuffer.createBatch(state, PrimitiveType.TriangleStrip);
        ram.textureData = memory.getPointerU8Array(Memory.MAIN_OFFSET, 32);
        gpu.queueBatch(ram);
        const destination = Memory.DEFAULT_FRAME_ADDRESS + 0x800;
        let scans = 0;
        Object_definePropertyTemporarilly(ram, 'snapshotUploadedTexture', {configurable: true, value: () => scans++}, () => {
            assert.equal(gpu.transferNeedsBarrier(state.data, 1), false);
            const batch = gpu.drawBuffer.createBatch(state, PrimitiveType.TriangleStrip);
            batch.textureData = ram.textureData;
            batch.mipmapData = [null, memory.getPointerU8Array(destination - 16, 32)];
            gpu.queueBatch(batch);
            memory.sw(destination, 42);
            assert.equal(gpu.transferNeedsBarrier(state.data, 1), false);
            memory.sw(destination, 77);
            assert.equal(batch.mipmapData[1]![16], 42);
            assert.equal(batch.textureData, ram.textureData);
            assert.equal(scans, 0);
        });
    });

    it('preserves each queued glyph when TRXKICK reuses a RAM texture between draws', () => {
        const memory = createMemory(0x2000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const state = new GpuState(), data = state.data;
        const src = Memory.MAIN_OFFSET + 0x100, dst = Memory.MAIN_OFFSET + 0x800;
        data[GpuOpCodes.TRXSBP] = src;
        data[GpuOpCodes.TRXSBW] = data[GpuOpCodes.TRXDBW] = 0x80010;
        data[GpuOpCodes.TRXDBP] = dst;
        data[GpuOpCodes.TRXDPOS] = (1 << 10) | 2;
        data[GpuOpCodes.TRXSIZE] = (1 << 10) | 3;
        const glyph = () => {
            const batch = gpu.drawBuffer.createBatch(state, PrimitiveType.Sprites);
            batch.textureData = memory.readBytes(dst, 1024);
            gpu.queueBatch(batch);
            return batch;
        };
        const upload = (value: number) => {
            memory.memset(src, value, 64);
            assert.equal(gpu.transferNeedsBarrier(data, 0), false);
            copyGeTransfer(memory, data, 0);
        };
        upload(1);
        const first = glyph(), repeated = glyph();
        const unrelated = memory.readBytes(src, 16);
        repeated.mipmapData = [unrelated, memory.readBytes(dst + 68, 8)];
        upload(2);
        const second = glyph();
        upload(3);
        const last = glyph();
        assert.equal(first.textureData![36], 1);
        assert.equal(first.textureData, repeated.textureData);
        assert.equal(repeated.mipmapData[0], unrelated);
        assert.equal(repeated.mipmapData[1]![0], 1);
        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(gpu.drawBuffer, [first, repeated, second, last]);
        const bytes = new Uint8Array(transfer.buffer);
        assert.equal(transfer.batches.map(batch => bytes[batch.textureLow + 68]).join(), '1,1,2,3');
        assert.equal(memory.lbu(dst + 68), 3);
    });

    it('runs a GE upload past disjoint draws while preserving their texture bytes', () => {
        const memory = createMemory(0x1000);
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        const list = Memory.MAIN_OFFSET + 0x100;
        const source = Memory.MAIN_OFFSET + 0x200;
        const destination = Memory.DEFAULT_FRAME_ADDRESS + 0x800;
        const state = new GpuState();
        state.data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.SCISSOR2] = (1 << 10) | 31;
        memory.sw(destination, 0x01020304);
        const batch = gpu.drawBuffer.createBatch(state, PrimitiveType.TriangleStrip);
        batch.textureData = memory.getPointerU8Array(destination, 32);
        gpu.queueBatch(batch);

        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        [command(GpuOpCodes.TRXSBP, source & 0xffffff), command(GpuOpCodes.TRXSBW, 0x80008),
            command(GpuOpCodes.TRXDBP, destination & 0xffffff), command(GpuOpCodes.TRXDBW, 0x40008),
            command(GpuOpCodes.TRXSIZE, 7), command(GpuOpCodes.TRXKICK, 1),
            command(GpuOpCodes.FINISH), command(GpuOpCodes.END)]
            .forEach((value, i) => memory.sw((list | 0x40000000) + i * 4, value));
        memory.sw(source | 0x40000000, 0x12345678);
        let destinationAtSubmission: number | undefined;
        gpu.onDrawBatches.add((_buffer, batches) => {
            destinationAtSubmission = memory.lwu(destination);
            assert.equal(batches[0].textureData?.subarray(0, 4).join(), '4,3,2,1');
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            assert.equal(destinationAtSubmission, 0x12345678);
        } finally {
            gpu.unregister();
        }
    });

    it('executes GE commands on both sides of the display list chunk boundary', () => {
        const memory = new TestMemory(0x20000);
        const stats = new GpuStats();
        const gpu = new PspGpu(memory, new DummyPspDisplay(), new InterruptManager(), stats);
        const start = 0x100;
        const boundary = start + 29999 * 4;
        memory.sw(boundary, (GpuOpCodes.BONEMATRIXDATA << 24) | (MathFloat.reinterpretFloatAsInt(2) >>> 8));
        memory.sw(boundary + 4, (GpuOpCodes.BONEMATRIXDATA << 24) | (MathFloat.reinterpretFloatAsInt(3) >>> 8));
        memory.sw(boundary + 8, GpuOpCodes.END << 24);

        gpu.register();
        try {
            gpu.listEnqueue(start, 0, 0, Stream.INVALID);
            assert.equal(gpu.state.skinning.boneMatrices[0][0], 2);
            assert.equal(gpu.state.skinning.boneMatrices[0][1], 3);
            assert.equal(stats.totalCommands, 30002);
        } finally {
            gpu.unregister();
        }
    });

    it('restarts triangle-strip winding at every independent GE draw in a batch', () => {
        const memory = new TestMemory(0x11000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const list = 0x10000;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const draw = (count: number) => command(GpuOpCodes.PRIM, (PrimitiveType.TriangleStrip << 16) | count);
        const commands = [
            command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
            command(GpuOpCodes.VADDR, 0x10100),
            command(GpuOpCodes.CULLFACEENABLE, 1),
            draw(3), draw(4), draw(3),
            command(GpuOpCodes.END),
        ];
        commands.forEach((value, index) => memory.sw(list + index * 4, value));
        const winding: string[] = [];
        gpu.onDrawBatches.add((buffer, batches) => {
            for (const batch of batches) {
                const indices = buffer.getIndices().subarray(batch.indexLow, batch.indexHigh);
                const triangles = primitiveIndices(batch.primType, indices, false);
                for (let i = 0; i < triangles.length; i += 3) {
                    const [a, b, c] = triangles.subarray(i, i + 3);
                    if (a !== b && b !== c && a !== c) winding.push([a, b, c].join(','));
                }
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(winding.join(';'), '0,1,2;3,4,5;5,4,6;7,8,9');
        } finally {
            gpu.unregister();
        }
    });

    it('filters a projected reduction strip before replacing any aliased input texels', () => {
        const {memory} = createSharedMemory(undefined, 0x2000);
        const state = new GpuState(), data = state.data;
        const base = Memory.DEFAULT_FRAME_ADDRESS, scratch = base + 0x883c0;
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        state.projectionMatrix.set([2,0,0,0, 0,-2,0,0, 0,0,2,0, -1,1,-1,1]);
        data[GpuOpCodes.VIEWPORTX1] = float24(240);
        data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        data[GpuOpCodes.VIEWPORTX2] = data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        data[GpuOpCodes.OFFSETX] = 1808 * 16;
        data[GpuOpCodes.OFFSETY] = 1912 * 16;
        data[GpuOpCodes.VERTEXTYPE] = 0x102;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x40200;
        data[GpuOpCodes.TEXSCALEU] = data[GpuOpCodes.TEXSCALEV] = float24(1);
        data[GpuOpCodes.TSIZE0] = 0x909;
        data[GpuOpCodes.TFLT] = data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFUNC] = TextureEffect.Replace;
        data[GpuOpCodes.FRAMEBUFPTR] = 0x883c0;
        data[GpuOpCodes.FRAMEBUFWIDTH] = 256;
        data[GpuOpCodes.PSM] = data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.SCISSOR2] = 479 | (271 << 10);
        data[GpuOpCodes.ZTESTENABLE] = data[GpuOpCodes.ZTST] = data[GpuOpCodes.ZMSK] = 1;
        data[GpuOpCodes.MAXZ] = 65535;
        state.vertexAddress = Memory.MAIN_OFFSET + 0x400;
        memory.getPointerU16Array(state.vertexAddress | 0x40000000, 20).set([
            15392,32,0,0,16384, 19232,17440,1092,15419,16384,
        ]);
        // The 4× resolve takes host sample (2,2). Both first-pixel filter
        // weights truncate to 5/16. The last row taps the old first row.
        const tap = base + (512 + 242) * 4;
        memory.sw(tap, 0xff);
        memory.sw(tap + 4, 0xff00);
        memory.sw(tap + 2048, 0xff0000);
        memory.sw(scratch, 0x6a000000);
        memory.sw(scratch + 8, 0xff);
        memory.sw(scratch + 12, 0xff);
        memory.sw(scratch + 64, 0x12345678);
        const draw = (scale = 4) => copyVramStrip(memory, state, new VertexInfo().setState(state), scale);
        assert.equal(draw()?.length, 20);
        assert.equal(memory.lwu(scratch), 0x6a363678);
        assert.equal(memory.lwu(scratch + 127 * 1024), 47);
        assert.equal(memory.lwu(scratch + 64), 0x12345678);
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa0;
        assert.equal(draw()?.length, 20);
        assert.equal(memory.lwu(scratch), 0x6a0b0b38);
        assert.equal(draw(0), undefined);
        for (const [mode, value] of [[GpuOpCodes.ZMSK, 0], [GpuOpCodes.ZTST, 2], [GpuOpCodes.DFIX, 1],
            [GpuOpCodes.TFLT, 0], [GpuOpCodes.SCISSOR2, 14 | (271 << 10)], [GpuOpCodes.TEXOFFSETV, float24(1)]]) {
            const old = data[mode];
            data[mode] = value;
            assert.equal(draw(), undefined);
            data[mode] = old;
        }
    });

    it('reduces overlapping exposure sprites in order and preserves stencil through the final transfer', () => {
        const {memory} = createSharedMemory(undefined, 0x20000);
        const state = new GpuState(), data = state.data;
        const scratch = Memory.DEFAULT_FRAME_ADDRESS + 0x883c0, image = Memory.MAIN_OFFSET + 0x10000;
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        state.worldMatrix.set([1,0,0, 0,1,0, 0,0,1, 0,0,0]);
        state.viewMatrix.set(state.worldMatrix);
        state.projectionMatrix.set([2,0,0,0, 0,-2,0,0, 0,0,2,0, -1,1,-1,1]);
        data[GpuOpCodes.VIEWPORTX1] = float24(240);
        data[GpuOpCodes.VIEWPORTY1] = float24(-136);
        data[GpuOpCodes.VIEWPORTX2] = data[GpuOpCodes.VIEWPORTY2] = float24(2048);
        data[GpuOpCodes.OFFSETX] = 1808 * 16;
        data[GpuOpCodes.OFFSETY] = 1912 * 16;
        data[GpuOpCodes.VERTEXTYPE] = 0x102;
        data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        data[GpuOpCodes.TEXADDR0] = 0x10000;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x80080;
        data[GpuOpCodes.TEXSCALEU] = data[GpuOpCodes.TEXSCALEV] = float24(1);
        data[GpuOpCodes.TSIZE0] = 0x707;
        data[GpuOpCodes.TFLT] = data[GpuOpCodes.TWRAP] = 0x101;
        data[GpuOpCodes.TFUNC] = TextureEffect.Replace;
        data[GpuOpCodes.FRAMEBUFPTR] = 0x883c0;
        data[GpuOpCodes.FRAMEBUFWIDTH] = 256;
        data[GpuOpCodes.PSM] = data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.SCISSOR2] = 479 | (271 << 10);
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa2;
        data[GpuOpCodes.MATERIALALPHA] = 16;
        state.vertexAddress = Memory.MAIN_OFFSET + 0x400;
        const vertices = memory.getPointerU16Array(state.vertexAddress | 0x40000000, 40);
        vertices.set([0,0,0,0,16384, 8192,8192,1092,1927,16384,
            24576,24576,0,0,16384, 32768,32768,1092,1927,16384]);
        const draw = (count = 2, scale = 4) => copyVramStrip(memory, state, new VertexInfo().setState(state), scale, count);
        memory.sw(scratch, 0x6aabcdef);
        memory.sw(image + 516, 0xffffff);
        memory.sw(image + 65532, 0xff);
        // The last tap contributes 143 after two truncations at 12/16.
        // Blending with alpha 16 rounds that to 9 per channel.
        assert.equal(draw()?.length, 20);
        assert.equal(memory.lwu(scratch), 0x6a090909);
        data[GpuOpCodes.DFIX] = 0xffffff;
        vertices[18] = 2400;
        assert.equal(draw(4), undefined);
        assert.equal(memory.lwu(scratch), 0x6a090909);
        vertices[18] = 1927;
        assert.equal(draw(4)?.length, 40);
        assert.equal(memory.lwu(scratch), 0x6a121212);
        assert.equal(memory.lwu(scratch + 15 * 1024 + 60), 9);

        data[GpuOpCodes.DFIX] = 0;
        data[GpuOpCodes.VERTEXTYPE] = 0x800102;
        data[GpuOpCodes.TEXADDR0] = 0x883c0;
        data[GpuOpCodes.TEXBUFWIDTH0] = 0x40100;
        data[GpuOpCodes.TSIZE0] = 0x404;
        data[GpuOpCodes.TFUNC] = TextureEffect.Modulate;
        data[GpuOpCodes.MATERIALALPHA] = 128;
        data[GpuOpCodes.MATERIALAMBIENT] = 0x407fff;
        vertices.set([0,0,0,32,0, 16,16,8,40,0]);
        const end = scratch + 32 * 1024;
        memory.sw(scratch, 0);
        memory.sw(scratch + 1028, 0xffffff);
        memory.sw(end, 0x34223344);
        memory.sw(end + 32, 123);
        assert.equal(draw()?.length, 20);
        assert.equal(memory.lwu(end), 0x34122448);
        assert.equal(memory.lwu(end + 32), 123);
        assert.equal(draw(2, 0), undefined);
        assert.equal(draw(4), undefined);
        vertices[3] = 8;
        assert.equal(draw(), undefined);
        vertices[3] = 32;
        data[GpuOpCodes.TFUNC] |= 256;
        assert.equal(draw(), undefined);
    });

    it('combines consecutive depth masks while preserving every RGB word, scratch padding and list stalls', () => {
        const {memory} = createSharedMemory(undefined, 0x10000);
        const base = Memory.DEFAULT_FRAME_ADDRESS, ram = Memory.MAIN_OFFSET, uncached = ram | 0x40000000;
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const op = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const prim = op(GpuOpCodes.PRIM, (PrimitiveType.Sprites << 16) | 2);
        const scratch = 0x883c0, depth = 0x2cc000;
        const commands = [
            op(GpuOpCodes.BASE, 0x80000), op(GpuOpCodes.VERTEXTYPE, 0x800102), op(GpuOpCodes.VADDR, 0x4000),
            op(GpuOpCodes.TEXTUREMAPENABLE, 1), op(GpuOpCodes.TFUNC, TextureEffect.Replace | 256),
            op(GpuOpCodes.SCISSOR2, 479 | (271 << 10)), op(GpuOpCodes.TSIZE0, 0x909),
            op(GpuOpCodes.TEXBUFWIDTH0, 0x40200), op(GpuOpCodes.CLUTADDR, 0x5000),
            op(GpuOpCodes.CLUTADDRUPPER, 0x80000), op(GpuOpCodes.CMODE, 0xff04), op(GpuOpCodes.CLOAD, 16),
        ];
        const vertices: number[] = [];
        let stall = 0;
        for (let i = 0; i < 30; i++) {
            const u = (i % 16) * 32 + (i >= 16 ? 16 : 0), x = (i % 8) * 32;
            commands.push(op(GpuOpCodes.FRAMEBUFPTR, scratch), op(GpuOpCodes.FRAMEBUFWIDTH, 512),
                op(GpuOpCodes.PSM, PixelFormat.RGBA_5650), op(GpuOpCodes.TEXADDR0, depth),
                op(GpuOpCodes.TPSM, PixelFormat.PALETTE_T16), prim);
            if (i === 1) stall = commands.length;
            commands.push(op(GpuOpCodes.TFLUSH), op(GpuOpCodes.FRAMEBUFWIDTH, 256), op(GpuOpCodes.PSM, PixelFormat.RGBA_8888),
                op(GpuOpCodes.TEXADDR0, 0), op(GpuOpCodes.TPSM, PixelFormat.RGBA_8888), prim,
                op(GpuOpCodes.FRAMEBUFPTR, (i >> 3) * 512), op(GpuOpCodes.FRAMEBUFWIDTH, 1024),
                op(GpuOpCodes.PSM, PixelFormat.RGBA_5650), op(GpuOpCodes.TEXADDR0, scratch),
                op(GpuOpCodes.TPSM, PixelFormat.RGBA_5650), prim);
            vertices.push(u,0,0,0,0, u+16,272,32,272,0, i*16,0,0,0,0, (i+1)*16,272,16,272,0, 0,0,x,0,0, 32,272,x+32,272,0);
        }
        commands.push(op(GpuOpCodes.END));
        memory.getPointerU32Array(uncached, commands.length * 4).set(commands);
        memory.getPointerU16Array(uncached + 0x4000, vertices.length * 2).set(vertices);
        for (let i = 0; i < 256; i++) memory.sh(uncached + 0x5000 + i * 2, i * 257);
        const scene = memory.getPointerU32Array(base, 272 * 2048);
        for (let y = 0; y < 272; y++) for (let x = 0; x < 480; x++) {
            const run = (x & 240) * 4 + ((x & 256) >> 3);
            memory.sh(base + depth + y * 1024 + run + (x & 15) * 2, (y + x) * 2 + 1);
        }
        let invalidations = 0;
        memory.invalidateDataRange.add(() => invalidations++);
        gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        gpu.register();
        try {
            for (const pause of [false, true]) {
                for (let i = 0; i < scene.length; i++) scene[i] = 0xab000000 | i;
                memory.sw(base + scratch - 4, 123);
                invalidations = 0;
                const id = gpu.listEnqueue(ram, pause ? ram + stall * 4 : 0, 0, Stream.INVALID);
                gpu.advanceLists();
                if (pause) {
                    assert.equal(scene[0], 0);
                    assert.equal(scene[16], 0xab000010);
                    assert.equal(memory.lwu(base + scratch), 0x10101010);
                    gpu.updateStallAddr(id, 0);
                }
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(memory.lwu(base + scratch - 4), 123);
                assert.equal(gpu.state.vertexAddress, ram + 0x4000 + vertices.length * 2);
                for (let y = 0; y < 272; y++) {
                    for (let x = 0; x < 512; x++) {
                        const i = y * 512 + x;
                        assert.equal(scene[i], (((x < 480 ? y + x : 0xab) << 24) | i) >>> 0);
                        if (x >= 464 && x < 480) assert.equal(memory.lwu(base + scratch + y * 1024 + (x - 464) * 4), scene[i]);
                    }
                }
                if (!pause) assert.equal(invalidations, 272 * 2);
            }
        } finally { gpu.unregister(); }
    });

    it('copies narrow VRAM sprite strips with indexed depth, protected alpha and changing pixel widths', () => {
        const {memory} = createSharedMemory(undefined, 0x2000);
        const base = Memory.DEFAULT_FRAME_ADDRESS, ram = Memory.MAIN_OFFSET;
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const op = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const prim = op(GpuOpCodes.PRIM, (PrimitiveType.Sprites << 16) | 2);
        const scratch = 0x883c0;
        const commands = [
            op(GpuOpCodes.BASE, 0x80000), op(GpuOpCodes.VERTEXTYPE, 0x800102), op(GpuOpCodes.VADDR, 0x400),
            op(GpuOpCodes.TEXTUREMAPENABLE, 1), op(GpuOpCodes.TFUNC, TextureEffect.Replace | 256),
            op(GpuOpCodes.SCISSOR2, 479 | (271 << 10)), op(GpuOpCodes.TSIZE0, 0x909),
            op(GpuOpCodes.TEXBUFWIDTH0, 0x40200), op(GpuOpCodes.CLUTADDR, 0x800),
            op(GpuOpCodes.CLUTADDRUPPER, 0x80000), op(GpuOpCodes.CMODE, 0xff04), op(GpuOpCodes.CLOAD, 16),
            op(GpuOpCodes.FRAMEBUFPTR, scratch), op(GpuOpCodes.FRAMEBUFWIDTH, 512),
            op(GpuOpCodes.TEXADDR0, 0x2cc000), op(GpuOpCodes.TPSM, PixelFormat.PALETTE_T16), prim,
            op(GpuOpCodes.FRAMEBUFWIDTH, 256), op(GpuOpCodes.PSM, PixelFormat.RGBA_8888),
            op(GpuOpCodes.TEXADDR0, 0), op(GpuOpCodes.TPSM, PixelFormat.RGBA_8888), prim,
            op(GpuOpCodes.FRAMEBUFPTR, 0), op(GpuOpCodes.FRAMEBUFWIDTH, 1024), op(GpuOpCodes.PSM, PixelFormat.RGBA_5650),
            op(GpuOpCodes.TEXADDR0, scratch), op(GpuOpCodes.TPSM, PixelFormat.RGBA_5650), prim,
            op(GpuOpCodes.END),
        ];
        const uncached = ram | 0x40000000;
        commands.forEach((v, i) => memory.sw(uncached + 0x100 + i * 4, v));
        memory.getPointerU16Array(uncached + 0x400, 60).set([
            32,0,0,0,0, 48,272,32,272,0,
            16,0,0,0,0, 32,272,16,272,0,
            0,0,32,0,0, 32,272,64,272,0,
        ]);
        memory.sh(uncached + 0x800 + 6, 0x7b42);
        memory.sh(base + 0x2cc000 + 64, 7);
        memory.sh(base + 0x2cc000 + 64 + 271 * 1024 + 30, 6);
        memory.sw(base + 64, 0x12345678);
        memory.sw(base + 124 + 271 * 2048, 0x01020304);
        memory.sw(base + 128, 0x12341234);
        memory.sw(base + scratch - 4, 0x12344321);
        let depthViews = 0;
        memory.setVramAccessHandler(address => {
            if (address >= base + 0xcc000 && address < base + 0x110000) depthViews++;
        });
        let draws = 0;
        gpu.onDrawBatches.add((_, batches) => { draws += batches.length; gpu.sync(); });
        gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        gpu.register();
        try {
            gpu.listEnqueue(ram + 0x100, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(draws, 0);
            assert.equal(memory.lw(base + scratch), 0x7b345678);
            assert.equal(memory.lw(base + 64), 0x7b345678);
            assert.equal(memory.lw(base + 124 + 271 * 2048), 0x7b020304);
            assert.equal(memory.lw(base + 128), 0x12341234);
            assert.equal(memory.lw(base + scratch - 4), 0x12344321);
            assert.equal(gpu.state.vertexAddress, ram + 0x400 + 60);
            assert.equal(depthViews, 1);
            // A separate dirty word inside the bank but outside all sampled
            // runs must stay lazy. The final row still uses its translated bank.
            const gap = memory.mapVramAddress(base + 0x2cc000 + 64) + 32;
            let resolved = false;
            const pending = memory.deferVramWrite(gap, 4, 4, () => { resolved = true; });
            gpu.listEnqueue(ram + 0x100, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(resolved, false);
            assert.equal(memory.hasPendingVramWrite(gap, pending), true);
            assert.equal(memory.lw(base + 124 + 271 * 2048), 0x7b020304);
            // Replay just the final sprite with an incompatible scissor, a
            // partial write mask, linear filtering, or the precise renderer.
            const last = commands.length - 2;
            memory.sw(uncached + 0x100 + (last - 1) * 4, op(GpuOpCodes.VADDR, 0x428));
            for (const [mode, value, scale] of [
                [GpuOpCodes.SCISSOR2, 62 | (271 << 10), 4], [GpuOpCodes.PMSKC, 1, 4],
                [GpuOpCodes.TFLT, 0x101, 4], [GpuOpCodes.TFLT, 0, 0],
            ]) {
                gpu.drawBuffer.setRenderer({fastTextureScale: scale, captureTexture: () => undefined});
                const old = gpu.state.data[mode];
                gpu.state.data[mode] = value;
                draws = 0;
                gpu.listEnqueue(ram + 0x100 + (last - 1) * 4, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(draws, 1);
                gpu.state.data[mode] = old;
            }
        } finally {
            gpu.unregister();
        }
    });

    it('omits framebuffer AA overlays in fast mode but consumes their vertices, indices and strip endpoint', () => {
        const run = (fastTextureScale: number, vram = true, blend = true) => {
            const memory = new TestMemory(0x11000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            let captures = 0;
            gpu.drawBuffer.setRenderer({fastTextureScale, captureTexture: () => {
                captures++;
                return {read: () => new Uint8Array(64), retain() {}, release() {}};
            }});
            const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
            const draw = (type: PrimitiveType, count: number) => command(GpuOpCodes.PRIM, (type << 16) | count);
            const format = NumericEnum.Float << 7;
            const commands = [
                command(GpuOpCodes.VERTEXTYPE, format), command(GpuOpCodes.VADDR, 0x10100),
                command(GpuOpCodes.TEXTUREMAPENABLE, 1), command(GpuOpCodes.TEXBUFWIDTH0, vram ? 0x040004 : 0x080004),
                command(GpuOpCodes.TSIZE0, 0x0202), command(GpuOpCodes.TFUNC, TextureEffect.Replace),
                command(GpuOpCodes.ALPHABLENDENABLE, Number(blend)), command(GpuOpCodes.ANTIALIASENABLE, 1),
                draw(PrimitiveType.Triangles, 3), draw(PrimitiveType.LineStrip, 3),
                command(GpuOpCodes.ANTIALIASENABLE, 0), draw(PrimitiveType.KeepPrevious, 1),
                command(GpuOpCodes.ANTIALIASENABLE, 1), command(GpuOpCodes.IADDR, 0x10200),
                command(GpuOpCodes.VERTEXTYPE, format | (1 << 11)), draw(PrimitiveType.Lines, 2),
                command(GpuOpCodes.TFUNC, TextureEffect.Modulate), draw(PrimitiveType.Lines, 2),
                command(GpuOpCodes.END),
            ];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            for (let i = 0; i < 10; i++) memory.sw(0x10100 + i * 12, i);
            memory.sw(0x10200, 0x02010100);
            const draws: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                const vertices = new DataView(buffer.getData().buffer);
                for (const batch of batches) {
                    const indices = buffer.getIndices().subarray(batch.indexLow, batch.indexHigh);
                    draws.push(Array.from(indices, i => vertices.getUint32(batch.dataLow + i * 12, true)).join());
                }
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(captures, draws.length);
                return draws.join(';');
            } finally {
                gpu.unregister();
            }
        };
        const all = '0,1,2;3,4,5;5,6;7,8;8,9';
        assert.equal(run(0), all);
        assert.equal(run(2, false), all);
        assert.equal(run(2, true, false), all);
        assert.equal(run(2), '0,1,2;5,6;8,9');
    });

    it('packs sparse indexed strips without changing repeated indices or the next guest primitive', () => {
        const memory = new TestMemory(0x14000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        gpu.drawBuffer.data = new Uint8Array(16);
        gpu.drawBuffer.indices = new Uint32Array(2);
        const op = (code: GpuOpCodes, value = 0) => (code << 24) | value;
        const vertices = 0x11000, elements = 0x10200;
        const commands = [
            op(GpuOpCodes.VERTEXTYPE, (NumericEnum.Float << 7) | (2 << 11)),
            op(GpuOpCodes.VADDR, vertices), op(GpuOpCodes.IADDR, elements),
            op(GpuOpCodes.PRIM, PrimitiveType.TriangleStrip << 16 | 5),
            op(GpuOpCodes.PRIM, PrimitiveType.KeepPrevious << 16 | 1),
            op(GpuOpCodes.PRIM, PrimitiveType.Triangles << 16 | 3), op(GpuOpCodes.END),
        ];
        commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
        [500, 7, 502, 7, 505, 506, 1, 0, 2].forEach((value, i) => {
            memory.sh(elements + i * 2, value);
            memory.sw(vertices + value * 12 + 8, value + 1);
        });
        const draws: string[] = [];
        gpu.onDrawBatches.add((buffer, batches) => {
            const view = new DataView(buffer.getData().buffer);
            for (const batch of batches) {
                const indices = buffer.getIndices().subarray(batch.indexLow, batch.indexHigh);
                const values = Array.from(indices, i => view.getUint32(batch.dataLow + i * 12 + 8, true));
                draws.push([batch.dataHigh - batch.dataLow, indices.join(), values.join()].join('/'));
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(draws[0], '48/0,1,2,1,3/501,8,503,8,506');
            assert.equal(draws[1], '36/0,0,1,2/8,8,506,507');
            assert.equal(draws[2], '36/1,0,2/2,1,3');
        } finally {
            gpu.unregister();
        }
    });

    it('packs longer sparse indexed draws and resets the remap between batches', () => {
        const buffer = new OptimizedDrawBuffer();
        const old = new OptimizedDrawBuffer();
        // The original short remap was anchored by the save-state codec.
        Object.defineProperty(old, 'sparseIndices', {value: new Uint16Array(16)});
        const checkpoint = encodeState(old, new StateBindings(old, {}), 'sparse-indices', 0, false);
        decodeState(checkpoint, new StateBindings(buffer, {}), 'sparse-indices').restore();

        const vertices = new Uint8Array(65536 * 2);
        const words = new DataView(vertices.buffer);
        const indices = Uint16Array.from({length: 128}, (_, i) => 65535 - (i % 64) * 1021);
        for (const index of indices) words.setUint16(index * 2, index, true);
        const state = new GpuState();
        buffer.addIndexedVertices(vertices, 2, indices);
        const first = buffer.createBatch(state, PrimitiveType.Lines);
        const reversed = indices.slice().reverse();
        buffer.addIndexedVertices(vertices, 2, reversed);
        const second = buffer.createBatch(state, PrimitiveType.Lines);
        const packed = new DataView(buffer.getData().buffer);
        for (const [batch, original] of [[first, indices], [second, reversed]] as const) {
            assert.equal(batch.dataHigh - batch.dataLow, 64 * 2);
            const remapped = buffer.getIndices().subarray(batch.indexLow, batch.indexHigh);
            assert.equal(remapped.length, original.length);
            assert.equal(remapped.findIndex((index, i) => index !== i % 64 ||
                packed.getUint16(batch.dataLow + index * 2, true) !== original[i]), -1);
        }
    });

    it('rebases sparse indices after a dense mesh and restarts the strip winding', () => {
        const buffer = new OptimizedDrawBuffer();
        const vertices = Uint8Array.from({length: 256}, (_, i) => i);
        buffer.addIndexedMesh(vertices.subarray(0, 3), 1, Uint8Array.of(1, 0, 2), PrimitiveType.Triangles);
        buffer.addIndexedMesh(vertices, 1, Uint8Array.of(127, 99, 255, 127), PrimitiveType.TriangleStrip);
        buffer.addIndexedMesh(vertices, 1, Uint16Array.of(199, 255, 208), PrimitiveType.Triangles);
        assert.equal(buffer.getData().join(), '0,1,2,127,99,255,199,255,208');
        assert.equal(buffer.getIndices().join(), '1,0,2,3,4,5,5,4,3,6,7,8');
    });

    it('batches indexed skinned meshes across address changes and preserves winding and continuation', () => {
        const run = (fastMeshBatching: boolean, indexSize: number, through = false) => {
            const memory = new TestMemory(0x11000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastMeshBatching, captureTexture: () => undefined});
            gpu.drawBuffer.indices = new Uint32Array(4);
            const command = (op: GpuOpCodes, value = 0) => (op << 24) | value;
            const draw = (type: PrimitiveType, count: number) => command(GpuOpCodes.PRIM, (type << 16) | count);
            const format = (NumericEnum.Float << 7) | (NumericEnum.Float << 9) | (indexSize << 11);
            const commands = [
                command(GpuOpCodes.VERTEXTYPE, format | (through ? 1 << 23 : 0)),
                command(GpuOpCodes.CLIPENABLE, 1),
                command(GpuOpCodes.VADDR, 0x10100), command(GpuOpCodes.IADDR, 0x10400),
                draw(PrimitiveType.TriangleStrip, 4), draw(PrimitiveType.TriangleStrip, 3),
                command(GpuOpCodes.VADDR, 0x10200), command(GpuOpCodes.IADDR, 0x10500),
                draw(PrimitiveType.Triangles, 3), draw(PrimitiveType.TriangleStrip, 5),
                draw(PrimitiveType.KeepPrevious, 1),
                draw(PrimitiveType.Triangles, 3), command(GpuOpCodes.CULLFACEENABLE, 1),
                draw(PrimitiveType.Triangles, 3), draw(PrimitiveType.Triangles, 2),
                draw(PrimitiveType.KeepPrevious, 1), command(GpuOpCodes.END),
            ];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            const vertices = memory.getPointerDataView(0x10100, 32 * 16);
            for (let i = 0; i < 32; i++) vertices.setFloat32(i * 16 + 4, i, true);
            const write = (address: number, indices: number[]) => {
                const bytes = 1 << (indexSize - 1);
                indices.forEach((v, i) => {
                    if (bytes === 1) memory.sb(address + i, v);
                    else if (bytes === 2) memory.sh(address + i * 2, v);
                    else memory.sw(address + i * 4, 0x11110000 | v);
                });
            };
            write(0x10400, [8, 10, 9, 7, 5, 6, 4]);
            write(0x10500, [1, 0, 2, 4, 3, 5, 7, 6, 8, 3, 1, 2, 4, 2, 3, 1, 0, 4]);
            const draws: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                const view = new DataView(buffer.getData().buffer);
                for (const batch of batches) {
                    const indices = primitiveIndices(batch.primType, buffer.getIndices().subarray(batch.indexLow, batch.indexHigh), false);
                    draws.push(Array.from(indices.subarray(0, indices.length - indices.length % 3),
                        index => view.getFloat32(batch.dataLow + index * 16 + 4, true)).join());
                }
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                return draws;
            } finally {
                gpu.unregister();
            }
        };
        for (const size of [1, 2, 3]) {
            const separate = run(false, size);
            const joined = run(true, size);
            assert.equal(separate.length, 9);
            assert.equal(joined.length, 6);
            assert.equal(joined[0], '8,10,9,9,10,7,5,6,4,17,16,18,20,19,21,21,19,23,21,23,22');
            assert.equal(joined.slice(1).join(';'), '22,23,24;19,17,18;20,18,19;;17,16,20');
            assert.equal(joined.filter(Boolean).join(), separate.filter(Boolean).join());
            assert.equal(run(true, size, true).join(';'), separate.join(';'));
        }
    });

    it('submits pending indexed triangles before a later PRIM samples their target', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const run = (textureOffset: number, format = 0x155f, bilinear = true, depth = true) => {
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastMeshBatching: true, enableBilinear: bilinear, captureTexture: () => undefined});
            const data = gpu.state.data;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
            data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
            data[GpuOpCodes.TEXADDR0] = textureOffset;
            data[GpuOpCodes.TEXBUFWIDTH0] = 0x040010;
            data[GpuOpCodes.TSIZE0] = 0x0404;
            data[GpuOpCodes.VERTEXTYPE] = format;
            data[GpuOpCodes.CLIPENABLE] = 1;
            data[GpuOpCodes.ZTESTENABLE] = Number(depth);
            data[GpuOpCodes.TFLT] = 0x101;
            const draw = (GpuOpCodes.PRIM << 24) | (PrimitiveType.TriangleStrip << 16) | 4;
            const commands = [(GpuOpCodes.VADDR << 24) | 0x10100, (GpuOpCodes.IADDR << 24) | 0x10200,
                draw, draw, GpuOpCodes.END << 24];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            for (let i = 0; i < 8; i++) memory.sh(0x10200 + i * 2, i);
            const draws: string[] = [];
            gpu.onDrawBatches.add((_, batches) => {
                draws.push(batches.map(batch => batch.indexCount).join(','));
                gpu.sync();
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(gpu.state.indexAddress, 0x10210);
                return draws.join(';');
            } finally {
                gpu.unregister();
            }
        };
        assert.equal(run(0x100000), '12');
        assert.equal(run(0), '6;6');
        assert.equal(run(0x100000, 0x1133), '12');
        assert.equal(run(0x100000, 0x1133, false), '4,4');
        assert.equal(run(0x100000, 0x1133, true, false), '4,4');
        assert.equal(run(0x100000, 0x111a), '12');
        assert.equal(run(0, 0x111a), '6;6');
        assert.equal(run(0x100000, 0x111a, false), '4,4');
        assert.equal(run(0x100000, 0x111a, true, false), '4,4');
        assert.equal(run(0x100000, 0x1102), '4,4');
    });

    it('batches cull changes on mipmapped strips while preserving front faces and the last GE direction', () => {
        const run = (fastMeshBatching: boolean, cull = 1, mipmaps = 1, first = 0) => {
            const memory = new TestMemory(0x11000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastMeshBatching, enableBilinear: true, captureTexture: () => undefined});
            const op = GpuOpCodes;
            const cmd = (code: GpuOpCodes, value = 0) => (code << 24) | value;
            const strip = (count: number) => cmd(op.PRIM, (PrimitiveType.TriangleStrip << 16) | count);
            const commands = [
                cmd(op.VERTEXTYPE, (NumericEnum.Float << 7) | NumericEnum.Float),
                cmd(op.CLIPENABLE, 1), cmd(op.ZTESTENABLE, 1), cmd(op.CULLFACEENABLE, cull),
                cmd(op.TEXTUREMAPENABLE, 1), cmd(op.TEXADDR0, 0x10400), cmd(op.TEXBUFWIDTH0, 4),
                cmd(op.TSIZE0, 0x0202), cmd(op.TPSM, PixelFormat.RGBA_8888), cmd(op.TFLT, 0x107),
                cmd(op.TMODE, mipmaps << 16), cmd(op.TEXADDR1, 0x10500), cmd(op.TEXBUFWIDTH1, 2), cmd(op.TSIZE1, 0x0101),
                cmd(op.VADDR, 0x10100), cmd(op.CULL, first), strip(3),
                cmd(op.CULL, first ^ 1), strip(4), strip(3),
                cmd(op.CULL, first), strip(4), cmd(op.CULL, first ^ 1), strip(3),
                cmd(op.PRIM, (PrimitiveType.KeepPrevious << 16) | 1), cmd(op.END),
            ];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            const source = memory.getPointerDataView(0x10100, 18 * 20);
            for (let i = 0; i < 18; i++) source.setFloat32(i * 20 + 8, i, true);
            let draws = 0;
            const faces: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                const view = new DataView(buffer.getData().buffer);
                for (const batch of batches) {
                    draws++;
                    const indices = primitiveIndices(batch.primType, buffer.getIndices().subarray(batch.indexLow, batch.indexHigh), false);
                    for (let i = 0; i < indices.length; i += 3) {
                        const [a, b, c] = Array.from(indices.subarray(i, i + 3),
                            index => view.getFloat32(batch.dataLow + index * 20 + 8, true));
                        if (a === b || b === c || a === c) continue;
                        faces.push((cull && batch.stateData[op.CULL] ? [b, a, c] : [a, b, c]).join());
                    }
                }
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(gpu.state.culling.direction, first ^ 1);
                assert.equal(gpu.state.vertexAddress, 0x10100 + 18 * 20);
                return {draws, faces: faces.join(';')};
            } finally {
                gpu.unregister();
            }
        };
        for (const cull of [0, 1]) for (const first of [0, 1]) {
            const separate = run(false, cull, 1, first);
            const joined = run(true, cull, 1, first);
            assert.equal(separate.draws, 5);
            assert.equal(joined.faces, separate.faces);
            assert.equal(joined.draws, 2);
        }
        assert.equal(run(true, 1, 0).draws, 5);
    });

    it('preserves automatic and constant mip levels in adjacent strips and splits on slope mode', () => {
        const run = (fastMeshBatching: boolean, bilinear = true) => {
            const memory = new TestMemory(0x11000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastMeshBatching, enableBilinear: bilinear, captureTexture: () => undefined});
            const op = GpuOpCodes;
            const cmd = (code: GpuOpCodes, value = 0) => (code << 24) | value;
            const strip = (count: number) => cmd(op.PRIM, (PrimitiveType.TriangleStrip << 16) | count);
            const commands = [
                cmd(op.VERTEXTYPE, (NumericEnum.Short << 7) | NumericEnum.Short),
                cmd(op.CLIPENABLE, 1), cmd(op.ZTESTENABLE, 1), cmd(op.TEXTUREMAPENABLE, 1),
                cmd(op.TEXADDR0, 0x10400), cmd(op.TEXBUFWIDTH0, 4), cmd(op.TSIZE0, 0x0202),
                cmd(op.TMODE, 1 << 16), cmd(op.TEXADDR1, 0x10500), cmd(op.TEXBUFWIDTH1, 2),
                cmd(op.TSIZE1, 0x0101), cmd(op.TFLT, 0x107), cmd(op.VADDR, 0x10100),
                cmd(op.TBIAS, 0xf90000), strip(3), cmd(op.TBIAS, 0xf00000), cmd(op.TBIAS, 0x120000),
                strip(4), cmd(op.TBIAS), strip(3), cmd(op.TBIAS, 0x100001), strip(4),
                cmd(op.TBIAS, 0x800000), strip(3), cmd(op.TBIAS, 2), strip(4), cmd(op.END),
            ];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            const draws: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches);
                for (const batch of transfer.batches) {
                    const count = (batch.dataHigh - batch.dataLow) / 10; // Two UV and three position shorts.
                    draws.push(batch.mipBiasOffset === undefined ? 'uniform' :
                        new Int32Array(transfer.buffer, batch.mipBiasOffset, count).join());
                }
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                assert.equal(gpu.state.data[op.TBIAS], 2);
                return draws.join(';');
            } finally {
                gpu.unregister();
            }
        };
        assert.equal(run(false), 'uniform;uniform;uniform;uniform;uniform;uniform');
        assert.equal(run(true, false), run(false));
        // Low two bits are the mode, remaining bits carry the signed bias.
        assert.equal(run(true), '-28,-28,-28,72,72,72,72,0,0,0,65,65,65,65,-512,-512,-512;uniform');
    });

    it('converts saved strip biases using the original batch level mode', () => {
        const state = new GpuState(), draw = new OptimizedDrawBuffer();
        state.data[GpuOpCodes.TBIAS] = 1;
        const batch = draw.createBatch(state, PrimitiveType.TriangleStrip);
        batch.mipBiases = Int32Array.of(-128, 0, 127);
        state.data[GpuOpCodes.TBIAS] = 0;
        const {buffer, batches} = OptimizedDrawBufferTransfer.buildBatchesTransfer(draw, [batch]);
        assert.equal(new Int32Array(buffer, batches[0].mipBiasOffset, 3).join(), '-511,1,509');
        assert.equal(batch.mipBiases.join(), '-128,0,127');
    });

    it('retains the extra strip index at the exact end of the index buffer', () => {
        const draw = new OptimizedDrawBuffer();
        draw.indices = new Uint32Array(2);
        draw.addVerticesIndices(2);
        draw.repeatNextIndex();
        draw.addVerticesIndices(3);
        assert.equal(draw.getIndices().join(), '0,1,2,2,3,4');
    });

    it('joins complete mesh triangles to long strips without changing GE winding or continuation', () => {
        const run = (fastMeshBatching: boolean, stripCount = 19, triangleCount = 6, through = false) => {
            const memory = new TestMemory(0x11000);
            const display = new DummyPspDisplay();
            const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
            gpu.drawBuffer.setRenderer({fastMeshBatching, captureTexture: () => undefined});
            // Force a resize while adding the first strip connector.
            gpu.drawBuffer.indices = new Uint32Array(20);
            const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
            const draw = (type: PrimitiveType, count: number) => command(GpuOpCodes.PRIM, (type << 16) | count);
            const commands = [
                command(GpuOpCodes.VERTEXTYPE, (NumericEnum.Float << 7) | NumericEnum.Float | (through ? 1 << 23 : 0)),
                command(GpuOpCodes.CLIPENABLE, 1),
                command(GpuOpCodes.TEXTUREMAPENABLE, 1),
                command(GpuOpCodes.TEXADDR0, 0x10400),
                command(GpuOpCodes.TEXBUFWIDTH0, 4),
                command(GpuOpCodes.TSIZE0, 0x0202),
                command(GpuOpCodes.TPSM, PixelFormat.RGBA_8888),
                command(GpuOpCodes.VADDR, 0x10100),
                draw(PrimitiveType.TriangleStrip, stripCount),
                draw(PrimitiveType.Triangles, triangleCount),
                draw(PrimitiveType.TriangleStrip, 4),
                draw(PrimitiveType.Triangles, 3),
                draw(PrimitiveType.KeepPrevious, 3),
                command(GpuOpCodes.END),
            ];
            commands.forEach((value, i) => memory.sw(0x10000 + i * 4, value));
            const source = memory.getPointerDataView(0x10100, 36 * 20);
            for (let i = 0; i < 36; i++) source.setFloat32(i * 20 + 8, i, true);
            const types: PrimitiveType[] = [];
            const triangles: string[] = [];
            gpu.onDrawBatches.add((buffer, batches) => {
                const view = new DataView(buffer.getData().buffer);
                for (const batch of batches) {
                    types.push(batch.primType);
                    const indices = primitiveIndices(batch.primType, buffer.getIndices().subarray(batch.indexLow, batch.indexHigh), false);
                    for (let i = 0; i + 2 < indices.length; i += 3) {
                        const [a, b, c] = Array.from(indices.subarray(i, i + 3),
                            index => view.getFloat32(batch.dataLow + index * 20 + 8, true));
                        if (a !== b && b !== c && a !== c) triangles.push([a, b, c].join(','));
                    }
                }
            });
            gpu.register();
            try {
                gpu.listEnqueue(0x10000, 0, 0, Stream.INVALID);
                Microtask.execute();
                display.vblank.dispatch(1);
                return {types, triangles};
            } finally {
                gpu.unregister();
            }
        };
        const separate = run(false);
        const joined = run(true);
        assert.equal(separate.types.length, 5);
        assert.equal(joined.types.join(), [PrimitiveType.TriangleStrip, PrimitiveType.Triangles].join());
        assert.equal(joined.triangles.join(';'), separate.triangles.join(';'));
        assert.equal(joined.triangles.slice(-6).join(';'), '19,20,21;22,23,24;25,26,27;27,26,28;29,30,31;32,33,34');
        assert.equal(run(true, 18).types.length, 5);
        assert.equal(run(true, 19, 5).types.length, 5);
        assert.equal(run(true, 19, 6, true).types.length, 5);
    });

    it('copies just the contiguous tail of the last strip when preparing a continuation', () => {
        const memory = new TestMemory(1024);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const op = GpuOpCodes, strip = (op.PRIM << 24) | (PrimitiveType.TriangleStrip << 16);
        const commands = [(op.VERTEXTYPE << 24) | (NumericEnum.Float << 7), (op.VADDR << 24) | 0x200,
            strip | 5, strip | 4, (op.PRIM << 24) | (PrimitiveType.KeepPrevious << 16) | 1, op.END << 24];
        commands.forEach((value, i) => memory.sw(0x100 + i * 4, value));
        for (let i = 0; i < 10; i++) memory.sb(0x200 + i * 12, i);
        const read = memory.readGeBytes.bind(memory);
        const views: number[] = [];
        memory.readGeBytes = (address, size) => {
            const vertices = read(address, size);
            if (address === 0x200) {
                const slice = vertices.subarray.bind(vertices);
                vertices.subarray = (start, end) => {
                    const view = slice(start, end);
                    views.push(view.byteLength);
                    return view;
                };
            }
            return vertices;
        };
        let tail = '';
        gpu.onDrawBatches.add((buffer, batches) => {
            const start = batches[batches.length - 1].dataLow;
            tail = [0, 12, 24].map(offset => buffer.getData()[start + offset]).join();
        });
        gpu.register();
        try {
            gpu.listEnqueue(0x100, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(tail, '7,8,9');
            assert.equal(views.join(), '24');
        } finally {
            gpu.unregister();
        }
    });

    it('fetches GE vertices across a translated VRAM mirror boundary', () => {
        const {memory} = createSharedMemory(undefined, 0x2000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const op = GpuOpCodes, list = Memory.MAIN_OFFSET + 0x100;
        const vertices = Memory.DEFAULT_FRAME_ADDRESS + 3 * Memory.EDRAM_SIZE + 24;
        const positions = Float32Array.of(20, 20, 1, 60, 30, 2, 35, 75, 3);
        memory.writeUint8Array(vertices, new Uint8Array(positions.buffer));
        const commands = [
            (op.BASE << 24) | ((vertices >>> 24) << 16),
            (op.VADDR << 24) | (vertices & 0xffffff),
            (op.VERTEXTYPE << 24) | (NumericEnum.Float << 7),
            (op.PRIM << 24) | (PrimitiveType.Triangles << 16) | 3,
            op.END << 24,
        ];
        commands.forEach((value, i) => memory.sw((list + i * 4) | 0x40000000, value));
        let captured = '';
        gpu.onDrawBatches.add((buffer, [batch]) => {
            const data = buffer.getData();
            captured = new Float32Array(data.buffer, data.byteOffset + batch.dataLow, positions.length).join();
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(captured, positions.join());
        } finally {
            gpu.unregister();
        }
    });

    it('uses the fetched vertex count when starting an unindexed strip batch', () => {
        const memory = new TestMemory(1024);
        const display = new DummyPspDisplay();
        const stats = new GpuStats();
        const gpu = new PspGpu(memory, display, new InterruptManager(), stats);
        const op = GpuOpCodes, list = 0x100, vertices = 0x200;
        const first = list + 8;
        const strip = (op.PRIM << 24) | (PrimitiveType.TriangleStrip << 16);
        const commands = [(op.VERTEXTYPE << 24) | (NumericEnum.Float << 7), (op.VADDR << 24) | vertices,
            strip | 5, strip | 4, op.END << 24];
        commands.forEach((value, i) => memory.sw(list + i * 4, value));
        const read = memory.readGeWord.bind(memory);
        let reads = 0;
        memory.readGeWord = address4 => {
            const word = read(address4);
            // The CPU changes the submitted word after the GE has fetched it.
            if (address4 === (first >>> 2) && ++reads === 1) memory.sw(first, strip | 1);
            return word;
        };
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            assert.equal(stats.vertexCount, 9);
            assert.equal(gpu.state.vertexAddress, vertices + 9 * 12);
            assert.equal(reads, 1);
        } finally {
            gpu.unregister();
        }
    });

    it('keeps a line strip separate from consecutive fans and carries only the last fan into a continuation', () => {
        const memory = new TestMemory(1024);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const list = 0x100;
        const vertices = 0x200;
        const source = memory.getPointerDataView(vertices, 13 * 12);
        for (let vertex = 0; vertex < 13; vertex++) source.setFloat32(vertex * 12, vertex, true);
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const fan = command(GpuOpCodes.PRIM, (PrimitiveType.TriangleFan << 16) | 4);
        const commands = [
            command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
            command(GpuOpCodes.VADDR, vertices),
            command(GpuOpCodes.PRIM, (PrimitiveType.LineStrip << 16) | 3),
            fan,
            fan,
            command(GpuOpCodes.PRIM, (PrimitiveType.KeepPrevious << 16) | 2),
            command(GpuOpCodes.END),
        ];
        commands.forEach((value, index) => memory.sw(list + index * 4, value));

        const draws: {type: PrimitiveType; positions: number[]}[] = [];
        gpu.onDrawBatches.add((buffer, batches) => {
            const data = buffer.getData();
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const indices = buffer.getIndices();
            for (const batch of batches) {
                const positions = Array.from(indices.subarray(batch.indexLow, batch.indexHigh),
                    index => view.getFloat32(batch.dataLow + index * 12, true));
                draws.push({type: batch.primType, positions});
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(draws.length, 3);
            assert.equal(draws[0].type, PrimitiveType.LineStrip);
            assert.equal(draws[0].positions.join(','), '0,1,2');
            assert.equal(draws[1].type, PrimitiveType.Triangles);
            assert.equal(draws[1].positions.join(','), '3,4,5,3,5,6,7,8,9,7,9,10');
            assert.equal(draws[2].type, PrimitiveType.TriangleFan);
            assert.equal(draws[2].positions.join(','), '7,10,11,12');
        } finally {
            gpu.unregister();
        }
    });

    it('batches textured GE line strips as independent pairs without joining their endpoints', () => {
        const memory = new TestMemory(0x4000), display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        const list = 0x100, vertices = 0x600, stride = 12;
        for (let vertex = 0; vertex < 160; vertex++) {
            memory.getPointerDataView(vertices + vertex * stride, 4).setFloat32(0, vertex, true);
        }
        const op = GpuOpCodes;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const strip = (count: number) => command(op.PRIM, (PrimitiveType.LineStrip << 16) | count);
        const commands = [
            command(op.VERTEXTYPE, NumericEnum.Float << 7), command(op.PSM, PixelFormat.RGBA_8888),
            command(op.TEXTUREMAPENABLE, 1), command(op.TEXADDR0, 0x3000), command(op.TEXBUFWIDTH0, 4),
            command(op.VADDR, vertices), strip(3), strip(2),
            command(op.VADDR, vertices + 7 * stride), strip(2),
            command(op.PRIM, (PrimitiveType.KeepPrevious << 16) | 2),
            command(op.PRIM, (PrimitiveType.Lines << 16) | 3), strip(2),
            // A framebuffer-dependent blend must keep its original boundaries.
            command(op.ALPHABLENDENABLE, 1), strip(2),
            // The batch budget also applies to the command decoder's lookahead.
            command(op.ALPHABLENDENABLE, 0), strip(120), strip(21), command(op.END),
        ];
        commands.forEach((value, i) => memory.sw(list + i * 4, value));

        const draws: {type: PrimitiveType; positions: number[]}[] = [];
        gpu.onDrawBatches.add((buffer, batches) => {
            const data = buffer.getData(), indices = buffer.getIndices();
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            for (const batch of batches) {
                const positions = Array.from(indices.subarray(batch.indexLow, batch.indexHigh),
                    index => view.getFloat32(batch.dataLow + index * stride, true));
                draws.push({type: batch.primType, positions});
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(draws.map(draw => draw.type).join(), [PrimitiveType.Lines, PrimitiveType.LineStrip,
                PrimitiveType.Lines, PrimitiveType.Lines, PrimitiveType.LineStrip, PrimitiveType.Lines, PrimitiveType.Lines].join());
            assert.equal(draws.slice(0, 5).map(draw => draw.positions.join()).join(';'),
                '0,1,1,2,3,4,7,8;8,9,10;11,12,13;14,15;16,17');
            assert.equal(draws[5].positions.length, 238);
            assert.equal(draws[5].positions[237], 137);
            assert.equal(draws[6].positions.length, 40);
            assert.equal(draws[6].positions[0], 138);
        } finally {
            gpu.unregister();
        }
    });

    it('batches disjoint VRAM line vertices and keeps framebuffer reads outside that batch', () => {
        const {memory} = createSharedMemory(undefined, 0x4000), display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: () => undefined});
        const list = Memory.MAIN_OFFSET + 0x100;
        const original = Memory.DEFAULT_FRAME_ADDRESS + 0xc0000;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const strip = command(GpuOpCodes.PRIM, (PrimitiveType.LineStrip << 16) | 2);
        const op = GpuOpCodes;
        const commands = [
            command(op.VERTEXTYPE, NumericEnum.Float << 7), command(op.PSM, PixelFormat.RGBA_8888),
            command(op.FRAMEBUFPTR, 0), command(op.FRAMEBUFWIDTH, 512), command(op.SCISSOR2, (271 << 10) | 479),
            command(op.TEXTUREMAPENABLE, 1), command(op.TEXADDR0, 0x3000), command(op.TEXBUFWIDTH0, 0x080004),
            command(op.BASE, 0x040000), command(op.VADDR, original & 0xffffff), strip, strip,
            command(op.VADDR, 0), strip, command(op.END),
        ];
        commands.forEach((value, i) => memory.sw((list + i * 4) | 0x40000000, value));
        const draws: string[] = [];
        gpu.onDrawBatches.add((_, batches) => {
            for (const batch of batches) draws.push(`${batch.primType}/${batch.indexCount}`);
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(draws.join(), `${PrimitiveType.Lines}/4,${PrimitiveType.LineStrip}/2`);
        } finally {
            gpu.unregister();
        }
    });

    it('keeps queued primitives on the matrix they were submitted with', () => {
        const memory = new TestMemory(1024);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const list = 0x100;
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const draw = command(GpuOpCodes.PRIM, (PrimitiveType.Triangles << 16) | 3);
        const matrixValue = (value: number) => command(GpuOpCodes.PROJMATRIXDATA, MathFloat.reinterpretFloatAsInt(value) >>> 8);
        const commands = [
            command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
            command(GpuOpCodes.VADDR, 0x200),
            matrixValue(1),
            draw,
            matrixValue(0),
            draw,
            matrixValue(-1),
            draw,
            command(GpuOpCodes.END),
        ];
        commands.forEach((value, index) => memory.sw(list + index * 4, value));

        const snapshots: string[] = [];
        gpu.onDrawBatches.add((_buffer, batches) => {
            for (const batch of batches) {
                const state = new GpuState().writeData(batch.stateData);
                snapshots.push([batch.indexCount, ...state.projectionMatrix.subarray(0, 3)].join(','));
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(snapshots.join(';'), '6,1,0,0;3,1,0,-1');
        } finally {
            gpu.unregister();
        }
    });

    it('reuses projected patches only for matching control points, topology and normal generation', () => {
        const patches = new PatchBuffer(), state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        state.data[GpuOpCodes.PATCHDIVISION] = 0x0404;
        state.data[GpuOpCodes.LIGHTINGENABLE] = 1;
        const format = new VertexInfo().setState(state);
        const xyz = Float32Array.from({length: 16 * 3}, (_, i) => i % 3 === 0 ? (i / 3) & 3 : i % 3 === 1 ? i / 12 | 0 : 0);
        const indices = Uint8Array.from({length: 16}, (_, i) => i);
        const draw = (spline?: {uEdges: number, vEdges: number}) =>
            patches.tessellate(state, format, new Uint8Array(xyz.buffer), 4, 4, indices, spline);
        const original = draw();
        state.data[GpuOpCodes.TEXADDR0] = 0x1234;
        assert.ok(draw() === original);
        state.data[GpuOpCodes.PATCHFACING] = 1;
        const flipped = draw();
        assert.ok(!ArrayBufferUtils.equalBytes(original.vertices, flipped.vertices));
        state.data[GpuOpCodes.LIGHTINGENABLE] = 0;
        const unlit = draw();
        assert.ok(unlit.vertexType !== original.vertexType);
        state.data[GpuOpCodes.PATCHDIVISION] = 0x0405;
        assert.equal(draw().elements.length, 4 * 5 * 6);
        state.data[GpuOpCodes.PATCHPRIMITIVE] = 1;
        assert.equal(draw().primitive, PrimitiveType.Lines);
        const curve = draw({uEdges: 0, vEdges: 0});
        assert.ok(draw({uEdges: 0, vEdges: 0}) === curve);
        assert.ok(!ArrayBufferUtils.equalBytes(draw({uEdges: 3, vEdges: 3}).vertices, curve.vertices));

        Object_definePropertyTemporarilly(ArrayBufferUtils, 'hashWordCount', {configurable: true, value: () => 0}, () => {
            const first = draw();
            indices[0] = 2;
            const indexed = draw();
            assert.ok(!ArrayBufferUtils.equalBytes(indexed.vertices, first.vertices));
            xyz[6] += 4;
            assert.ok(!ArrayBufferUtils.equalBytes(draw().vertices, indexed.vertices));
        });
    });

    it('reuses patch control storage without hashing its unused tail or overwriting cached controls', () => {
        const patches = new PatchBuffer(), state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        state.data[GpuOpCodes.PATCHDIVISION] = 0x0202;
        const format = new VertexInfo().setState(state);
        const vertices = new Float32Array(7 * 4 * 3);
        const input = new Uint8Array(vertices.buffer);
        const hashed: Uint32Array[] = [];
        const hash = ArrayBufferUtils.hashWordCount;
        Object_definePropertyTemporarilly(ArrayBufferUtils, 'hashWordCount', {configurable: true, value: (words: Uint32Array) => {
            hashed.push(words);
            return hash(words);
        }}, () => {
            const first = patches.tessellate(state, format, input, 4, 4);
            vertices[0] = 42;
            const changed = patches.tessellate(state, format, input, 4, 4);
            assert.ok(changed !== first);
            const larger = patches.tessellate(state, format, input, 7, 4);
            assert.ok(larger !== changed);
            vertices[0] = 0;
            vertices[16 * 3] = 99;
            assert.ok(patches.tessellate(state, format, input, 4, 4) === first);
        });
        assert.equal(hashed.map(words => words.length).join(), '144,144,252,144');
        assert.ok(hashed[0] === hashed[1]);
        assert.ok(hashed[2].buffer === hashed[3].buffer);
    });

    it('preserves GE patch rounding while reusing the float32 control exponents', () => {
        const patches = new PatchBuffer(), state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        state.data[GpuOpCodes.PATCHDIVISION] = 0x0202;
        const format = new VertexInfo().setState(state);
        const controls = new Float32Array(16 * 3);
        const xs = [0.125, -8, 1024, -0.5];
        for (let row = 0; row < 4; row++) {
            for (let column = 0; column < 4; column++) {
                controls.set([xs[column], row * 8, 2 ** (column - 130)], (row * 4 + column) * 3);
            }
        }
        const scale = MathFloat.scalb;
        const reinterpret = MathFloat.reinterpretFloatAsInt;
        let calculations = 0, reinterpretations = 0;
        const mesh = Object_definePropertyTemporarilly(MathFloat, 'scalb', {configurable: true, value: (value: number, power: number) => {
            calculations++;
            return scale(value, power);
        }}, () => Object_definePropertyTemporarilly(MathFloat, 'reinterpretFloatAsInt', {configurable: true, value: (value: number) => {
            reinterpretations++;
            return reinterpret(value);
        }}, () => patches.tessellate(state, format, new Uint8Array(controls.buffer), 4, 4)));
        state.data[GpuOpCodes.VERTEXTYPE] = mesh.vertexType;
        const tessellated = new VertexInfo().setState(state);
        const vertices = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
        const center = 4 * tessellated.size + tessellated.positionOffset;
        assert.equal(vertices.getFloat32(center, true), 380.953125);
        assert.equal(vertices.getFloat32(center + 4, true), 12);
        assert.equal(vertices.getFloat32(center + 8, true), 0);
        const corner = 8 * tessellated.size;
        assert.equal(vertices.getFloat32(corner + tessellated.positionOffset, true), -0.5);
        assert.equal(vertices.getFloat32(corner + tessellated.textureOffset, true), 1);
        assert.equal(vertices.getFloat32(corner + tessellated.textureOffset + 4, true), 1);
        assert.equal(calculations, 0);
        assert.ok(reinterpretations < 180);
    });

    it('discards projected patches only when a whole mesh lies beyond a common GE clip plane', () => {
        const patches = new PatchBuffer(), state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        state.data[GpuOpCodes.PATCHDIVISION] = 0x1010;
        const xyz = Float32Array.from({length: 48}, (_, i) =>
            i % 3 === 0 ? ((i / 3) & 3) - 1 : i % 3 === 1 ? (i / 12 | 0) - 2 : 0);
        const draw = () => patches.tessellate(state, new VertexInfo().setState(state), new Uint8Array(xyz.buffer), 4, 4);
        const mesh = draw();
        assert.equal(mesh.bounds?.join(','), '-1,-2,0,2,1,0');
        const format = new VertexInfo();
        state.data[GpuOpCodes.VERTEXTYPE] = mesh.vertexType;
        format.setState(state);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        for (let axis = 0; axis < 3; axis++) {
            for (const sign of [-1, 1]) {
                matrix[12 + axis] = sign * 4;
                assert.ok(patchOutsideClipVolume(matrix, mesh.bounds!));
                const exact = clipPrimitives(state, matrix, format, mesh.vertices, mesh.primitive, new Uint32Array(mesh.elements));
                assert.equal(exact?.indices.length, 0);
            }
            matrix[12 + axis] = 0;
        }
        matrix[0] = -1;
        matrix[12] = 3;
        assert.ok(!patchOutsideClipVolume(matrix, mesh.bounds!));
        matrix[12] += 0.00001;
        assert.ok(!patchOutsideClipVolume(matrix, mesh.bounds!));
        matrix[12] = 4;
        assert.ok(patchOutsideClipVolume(matrix, mesh.bounds!));
        matrix[3] = 2;
        assert.ok(!patchOutsideClipVolume(matrix, mesh.bounds!));
        matrix[3] = NaN;
        assert.ok(!patchOutsideClipVolume(matrix, mesh.bounds!));
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7 | 1 << 23;
        assert.equal(draw().bounds, undefined);
    });

    it('skips projected patch clipping only inside the frustum and a safe GE viewport', () => {
        const state = new GpuState();
        const float24 = (value: number) => MathFloat.reinterpretFloatAsInt(value) >>> 8;
        const registers = state.data;
        registers[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7;
        registers[GpuOpCodes.PATCHDIVISION] = 0x0202;
        registers[GpuOpCodes.VIEWPORTX1] = float24(240);
        registers[GpuOpCodes.VIEWPORTY1] = float24(-136);
        registers[GpuOpCodes.VIEWPORTX2] = float24(2048);
        registers[GpuOpCodes.VIEWPORTY2] = float24(2048);
        registers[GpuOpCodes.VIEWPORTZ1] = registers[GpuOpCodes.VIEWPORTZ2] = float24(32767);
        const controls = Float32Array.from({length: 48}, (_, i) =>
            i % 3 === 0 ? (((i / 3) & 3) - 1) / 4 : i % 3 === 1 ? ((i / 12 | 0) - 2) / 4 : 0);
        const format = new VertexInfo().setState(state);
        const patch = new PatchBuffer().tessellate(state, format, new Uint8Array(controls.buffer), 4, 4);
        registers[GpuOpCodes.VERTEXTYPE] = patch.vertexType;
        format.setState(state);
        const matrix = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
        const classify = () => classifyPatchBounds(state, matrix, patch.bounds!);
        const clip = () => clipPrimitives(state, matrix, format, patch.vertices, patch.primitive,
            new Uint32Array(patch.elements), true);

        assert.equal(classify(), ClipVolume.Inside);
        assert.equal(clip(), undefined);
        matrix[12] = 0.5;
        assert.equal(classify(), ClipVolume.Intersecting); // A vertex touches the right plane.
        matrix[12] = 2;
        assert.equal(classify(), ClipVolume.Outside);
        assert.equal(clip()?.indices.length, 0);
        matrix[12] = 0;
        registers[GpuOpCodes.VIEWPORTX2] = float24(16);
        assert.equal(classify(), ClipVolume.Intersecting);
        assert.ok(clip()!.indices.length < patch.elements.length);
        registers[GpuOpCodes.VIEWPORTX2] = float24(2048);
        registers[GpuOpCodes.VIEWPORTZ2] = float24(0);
        assert.equal(classify(), ClipVolume.Intersecting);
        registers[GpuOpCodes.CLIPENABLE] = 1;
        assert.equal(classify(), ClipVolume.Inside);
        matrix[15] = NaN;
        assert.equal(classify(), ClipVolume.Intersecting);
    });

    it('keeps a full frame of mixed-density projected patches across GE lists', () => {
        const patches = new PatchBuffer(), state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = NumericEnum.Float << 7 | ColorEnum.Color8888 << 2 | NumericEnum.Float;
        const format = new VertexInfo().setState(state);
        const input = new Uint8Array(16 * format.size);
        const view = new DataView(input.buffer);
        const draw = (i: number) => {
            state.data[GpuOpCodes.PATCHDIVISION] = i < 400 ? 0x1010 : 0x0404;
            view.setFloat32(format.positionOffset, i + 1, true);
            return patches.tessellate(state, format, input, 4, 4);
        };
        const frame = Array.from({length: 750}, (_, i) => draw(i));
        for (let i = 0; i < frame.length; i++) assert.ok(draw(i) === frame[i]);
    });

    it('bounds a through patch texture using the tessellated vertex format', () => {
        const memory = new TestMemory(Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const list = 0x10000, vertices = 0x10100;
        const source = memory.getPointerDataView(vertices, 160);
        const controls = new Int16Array(source.buffer, source.byteOffset, source.byteLength / 2);
        for (const [row, y] of [0, 45, 91, 136].entries()) {
            for (let column = 0; column < 4; column++) {
                controls.set([column * 160, y * 2, column * 80, y, 0], (row * 4 + column) * 5);
            }
        }
        const op = GpuOpCodes, vertexType = NumericEnum.Short | (NumericEnum.Short << 7) | (1 << 23);
        const commands = [
            [op.VERTEXTYPE, vertexType], [op.VADDR, vertices], [op.PATCHDIVISION, 0x0104],
            [op.TEXTUREMAPENABLE, 1], [op.TEXBUFWIDTH0, 0x040200], [op.TSIZE0, 0x0909],
            [op.TPSM, PixelFormat.RGBA_8888], [op.TWRAP, 0x0101], [op.TFLT, 0x0101],
            [op.BEZIER, 0x0404], [op.END, 0],
        ];
        commands.forEach(([opcode, value], i) => memory.sw(list + i * 4, (opcode << 24) | value));
        const reads: (number | undefined)[] = [];
        gpu.drawBuffer.setRenderer({fastTextureScale: 4, captureTexture: (_, end) => { reads.push(end); return undefined; }});
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(reads.length, 1);
            assert.equal(reads[0], 274);
            assert.equal(gpu.state.data[op.VERTEXTYPE], vertexType);
        } finally {
            gpu.unregister();
        }
    });

    it('draws consecutive Bézier patches with generated UVs and advances VADDR', () => {
        const memory = new TestMemory(0x11000);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const list = 0x10000;
        const vertices = 0x10100;
        const source = memory.getPointerDataView(vertices, 32 * 12);
        for (let patch = 0; patch < 2; patch++) {
            for (let point = 0; point < 16; point++) {
                const offset = (patch * 16 + point) * 12;
                source.setFloat32(offset, patch * 100 + (point % 4) * 4, true);
                source.setFloat32(offset + 4, Math.floor(point / 4) * 4, true);
            }
        }
        const command = (opcode: GpuOpCodes, value = 0) => (opcode << 24) | value;
        const commands = [
            command(GpuOpCodes.VERTEXTYPE, NumericEnum.Float << 7),
            command(GpuOpCodes.VADDR, vertices),
            command(GpuOpCodes.PATCHDIVISION, 0x0202),
            command(GpuOpCodes.BEZIER, 0x0404),
            command(GpuOpCodes.BEZIER, 0x0404),
            command(GpuOpCodes.END),
        ];
        commands.forEach((value, index) => memory.sw(list + index * 4, value));

        const centers: number[] = [];
        gpu.onDrawBatches.add((buffer, batches) => {
            for (const local of [false, true]) {
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches, local);
                assert.equal(transfer.batches.map(batch => batch.patchBounds?.join(',')).join(';'), '0,0,0,12,12,0;100,0,0,112,12,0');
            }
            const data = new DataView(buffer.getData().buffer);
            for (const batch of batches) {
                const state = new GpuState();
                state.writeData(batch.stateData);
                const format = new VertexInfo().setState(state);
                const middle = batch.dataLow + 4 * format.size;
                assert.equal(batch.primType, PrimitiveType.Triangles);
                assert.equal(batch.indexCount, 24);
                assert.equal(format.texture, NumericEnum.Float);
                assert.equal(data.getFloat32(middle + format.textureOffset, true), 0.5);
                assert.equal(data.getFloat32(middle + format.textureOffset + 4, true), 0.5);
                assert.equal(data.getFloat32(middle + format.positionOffset + 4, true), 6);
                centers.push(data.getFloat32(middle + format.positionOffset, true));
            }
        });
        gpu.register();
        try {
            gpu.listEnqueue(list, 0, 0, Stream.INVALID);
            Microtask.execute();
            display.vblank.dispatch(1);
            assert.equal(centers.join(','), '6,106');
        } finally {
            gpu.unregister();
        }
    });

    it('keeps queued geometry together until a stalled display list completes', () => {
        const memory = new TestMemory(1024);
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(memory, display, new InterruptManager(), new GpuStats());
        const start = 0x100;
        memory.sw(start, GpuOpCodes.END << 24);

        const drawBuffer = new OptimizedDrawBuffer();
        const frame = drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles);
        const batchCounts: number[] = [];
        gpu.onDrawBatches.add((_buffer, batches) => batchCounts.push(batches.length));
        gpu.register();
        try {
            const list = gpu.listEnqueue(start, start, 0, Stream.INVALID);
            gpu.queueBatch(frame);
            display.vblank.dispatch(1);
            assert.equal(batchCounts.length, 0);

            gpu.queueBatch(frame);
            gpu.updateStallAddr(list, start + 4);
            Microtask.execute();
            display.vblank.dispatch(2);
            assert.equal(batchCounts.join(','), '2');
        } finally {
            gpu.unregister();
        }
    });

    it('keeps draw sync pending until WebGPU finishes a vblank submission', async () => {
        const display = new DummyPspDisplay();
        const gpu = new PspGpu(new TestMemory(1024), display, new InterruptManager(), new GpuStats());
        const frame = gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Triangles);
        let submissions = 0;
        gpu.onDrawBatches.add(() => submissions++);
        gpu.register();
        try {
            gpu.queueBatch(frame);
            display.vblank.dispatch(1);
            assert.equal(gpu.drawSync(SyncType.Peek), DisplayListStatus.Drawing);
            const done = gpu.finishDrawSync();
            assert.ok(typeof done !== 'number');
            assert.equal(submissions, 1);
            gpu.sync();
            Microtask.execute();
            assert.equal(await done, 0);
            assert.equal(gpu.drawSync(SyncType.Peek), DisplayListStatus.Completed);
        } finally {
            gpu.unregister();
        }
    });

    it('flushes completed GE commands on a draw status poll without a vblank', () => {
        const gpu = new PspGpu(new TestMemory(1024), new DummyPspDisplay(), new InterruptManager(), new GpuStats());
        gpu.queueBatch(gpu.drawBuffer.createBatch(new GpuState(), PrimitiveType.Sprites));
        assert.equal(gpu.drawSync(SyncType.Peek), DisplayListStatus.Drawing);
        assert.ok(gpu.renderPending);
        gpu.sync();
        assert.equal(gpu.drawSync(SyncType.Peek), DisplayListStatus.Completed);
    });

    it('maps GE color blend factors to the opposite WebGPU input', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 1 << 4;
        const blend = nativeColorBlend(state, false)?.component;
        assert.equal(blend?.srcFactor, 'dst');
        assert.equal(blend?.dstFactor, 'one-minus-src');
    });

    it('blends RGBA8888 draws with a fixed color directly in performance mode', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0xa2; // Source alpha plus fixed destination.
        state.data[GpuOpCodes.DFIX] = 0xffffff;
        const blend = () => nativeColorBlend(state, false);

        assert.equal(blend()?.component.srcFactor, 'src-alpha');
        assert.equal(blend()?.component.dstFactor, 'one');
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.DFIX] = 0;
        assert.equal(blend()?.component.dstFactor, 'zero');
        state.data[GpuOpCodes.DFIX] = 0x80ff00;
        assert.equal(blend()?.component.dstFactor, 'constant');
        assert.equal(blend()?.constant, 0x80ff00);
    });

    it('uses the inverse doubled source alpha as a native destination factor in fast RGBA5551', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0x76;
        const blend = nativeColorBlend(state, false);
        assert.ok(blend?.doubleAlphaAdd);
        assert.equal(blend?.component.srcFactor, 'one');
        assert.equal(blend?.component.dstFactor, 'one-minus-src-alpha');
        assert.equal(pipelineState(state, PrimitiveType.TriangleStrip, blend?.component).writeMask, 7);
        assert.equal(nativeColorBlend(state, true), undefined);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        for (const [opcode, value] of [
            [GpuOpCodes.ALPHA, 0x176], [GpuOpCodes.ALPHA, 0x66], [GpuOpCodes.PMSKC, 0x80],
            [GpuOpCodes.LOGICOPENABLE, 1], [GpuOpCodes.PSM, PixelFormat.RGBA_5650],
        ]) {
            const previous = data[opcode];
            data[opcode] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[opcode] = previous;
        }
    });

    it('scales live RGBA8888 by doubled source alpha only when the source term is zero', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.STENCILTESTENABLE] = 1;
        data[GpuOpCodes.SFIX] = 0xe0000000;
        for (const mode of [0x6a, 0x26a]) {
            data[GpuOpCodes.ALPHA] = mode;
            const blend = nativeColorBlend(state, false);
            assert.equal(blend?.component.operation, 'add');
            assert.equal(blend?.component.srcFactor, 'dst');
            assert.equal(blend?.component.dstFactor, 'src-alpha');
            assert.equal(pipelineState(state, PrimitiveType.TriangleStrip, blend?.component).writeMask, 7);
            assert.equal(nativeColorBlend(state, true), undefined);
        }
        for (const [op, value] of [
            [GpuOpCodes.ALPHA, 0x16a], [GpuOpCodes.SFIX, 1], [GpuOpCodes.DITHERENABLE, 1],
            [GpuOpCodes.PSM, PixelFormat.RGBA_5551], [GpuOpCodes.PMSKC, 0x80], [GpuOpCodes.LOGICOPENABLE, 1],
        ]) {
            const previous = data[op];
            data[op] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[op] = previous;
        }
    });

    it('precomputes twice-source-alpha addition with a fixed white destination', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa6;
        data[GpuOpCodes.DFIX] = 0xffffff;
        const blend = () => nativeColorBlend(state, false);
        assert.equal(blend()?.component.srcFactor, 'one');
        assert.equal(blend()?.component.dstFactor, 'one');
        assert.equal(blend()?.component.operation, 'add');
        assert.ok(blend()?.doubleAlphaAdd);
        assert.equal(nativeColorBlend(state, true), undefined);
        for (const [opcode, value] of [
            [GpuOpCodes.ALPHA, 0x1a6], [GpuOpCodes.ALPHA, 0x2a6], [GpuOpCodes.ALPHA, 0xa7],
            [GpuOpCodes.ALPHA, 0x36], [GpuOpCodes.DFIX, 0xfffffe], [GpuOpCodes.PMSKC, 0x80],
            [GpuOpCodes.DITHERENABLE, 1], [GpuOpCodes.PSM, PixelFormat.RGBA_5650],
        ]) {
            const previous = data[opcode];
            data[opcode] = value;
            assert.equal(blend(), undefined);
            data[opcode] = previous;
        }
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.DITHERENABLE] = 1;
        assert.ok(blend()?.doubleAlphaAdd);
        assert.equal(nativeColorBlend(state, true), undefined);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        data[GpuOpCodes.DFIX] = 0xfffeff;
        assert.equal(blend(), undefined);
    });

    it('blends doubled source alpha without copying a zero-weight RGBA8888 destination', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa6; // Doubled source alpha, fixed destination.
        data[GpuOpCodes.DFIX] = 0;

        const blend = nativeColorBlend(state, false);
        assert.ok(blend?.doubleAlphaAdd);
        assert.equal(blend?.component.operation, 'add');
        assert.equal(blend?.component.srcFactor, 'one');
        assert.equal(blend?.component.dstFactor, 'zero');
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.DFIX] = 1;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('blends whole writable RGB channels without copying the destination in fast RGBA8888 mode', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0xa2;
        state.data[GpuOpCodes.DFIX] = 0xffffff;
        const blend = () => nativeColorBlend(state, false)?.component;
        const mask = () => pipelineState(state, PrimitiveType.TriangleStrip, blend()).writeMask;
        for (let writable = 0; writable < 8; writable++) {
            state.data[GpuOpCodes.PMSKC] = (writable & 1 ? 0 : 0xff) |
                (writable & 2 ? 0 : 0xff00) | (writable & 4 ? 0 : 0xff0000);
            assert.equal(blend()?.dstFactor, 'one');
            assert.equal(mask(), writable);
        }
        state.data[GpuOpCodes.ALPHA] = 0x32;
        state.data[GpuOpCodes.PMSKC] = 0xff0000;
        assert.equal(blend()?.dstFactor, 'one-minus-src-alpha');
        assert.equal(mask(), 3);
        assert.equal(nativeColorBlend(state, true), undefined);
        for (const partial of [0xff0080, 0x0100, 0x7fffff]) {
            state.data[GpuOpCodes.PMSKC] = partial;
            assert.equal(blend(), undefined);
            assert.equal(mask(), 7);
        }
        state.data[GpuOpCodes.PMSKC] = 0xff0000;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        assert.equal(blend(), undefined);
    });

    it('uses one WebGPU constant and computes an independent fixed source for fast RGBA addition', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0xaa; // Two fixed factors.
        state.data[GpuOpCodes.SFIX] = 0x2266bb;
        const blend = () => nativeColorBlend(state, false);

        state.data[GpuOpCodes.DFIX] = 0x2266bb;
        assert.equal(blend()?.component.srcFactor, 'constant');
        assert.equal(blend()?.component.dstFactor, 'constant');
        assert.equal(blend()?.constant, 0x2266bb);
        state.data[GpuOpCodes.DFIX] = 0xdd9944;
        assert.equal(blend()?.component.dstFactor, 'one-minus-constant');
        assert.equal(blend()?.constant, 0x2266bb);
        state.data[GpuOpCodes.DFIX] = 0x334577;
        assert.equal(blend()?.component.srcFactor, 'one');
        assert.equal(blend()?.component.dstFactor, 'constant');
        assert.equal(blend()?.constant, 0x334577);
        assert.equal(blend()?.fixedSource, 0x2266bb);
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.ALPHA] = 0x1aa;
        assert.equal(blend(), undefined);
        state.data[GpuOpCodes.ALPHA] = 0xaa;
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        assert.equal(blend(), undefined);
    });

    it('combines independently weighted colors in fast dithered RGBA5551 mode', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xaa;
        data[GpuOpCodes.SFIX] = 0x404040;
        data[GpuOpCodes.DFIX] = 0xc0c0c0;

        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.operation, 'add');
        assert.equal(fast?.component.srcFactor, 'one');
        assert.equal(fast?.component.dstFactor, 'constant');
        assert.equal(fast?.fixedSource, 0x404040);
        assert.equal(fast?.constant, 0xc0c0c0);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('saturates conditional stencil updates to the full 5551 alpha bit', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.STENCILTESTENABLE] = data[GpuOpCodes.ZTESTENABLE] = 1;
        data[GpuOpCodes.STST] = 0xffff07;
        data[GpuOpCodes.SOP] = 0x040000; // Increment only on a depth pass.
        const pipeline = () => pipelineState(state, PrimitiveType.Triangles);
        assert.equal(pipeline().stencil?.passOp, 'replace');
        assert.equal(stencilReference(state), 255);
        assert.equal(pipeline().stencil?.depthFailOp, 'keep');
        assert.equal(pipeline().stencil?.failOp, 'keep');
        data[GpuOpCodes.SOP] = 0x020405; // Replace, increment, decrement.
        data[GpuOpCodes.STST] = 0xff4002;
        assert.equal(pipeline().stencil?.passOp, 'zero');
        assert.equal(pipeline().stencil?.depthFailOp, 'replace');
        assert.equal(pipeline().stencil?.failOp, 'zero');
        data[GpuOpCodes.PMSKA] = 0x80;
        assert.equal(pipeline().stencilWriteMask, 0);
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        assert.equal(pipeline().stencil?.depthFailOp, 'increment-clamp');
        assert.equal(pipeline().stencil?.failOp, 'decrement-clamp');
    });

    it('reuses the base pipeline when the stencil comparison and writes have no effect', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        const pipeline = () => pipelineState(state, PrimitiveType.Triangles);
        const base = pipeline();
        const expectBaseStencil = () => {
            const result = pipeline();
            assert.equal(result.stencil, base.stencil);
            assert.equal(result.stencilReadMask, base.stencilReadMask);
            assert.equal(result.stencilWriteMask, base.stencilWriteMask);
        };
        data[GpuOpCodes.STENCILTESTENABLE] = 1;
        data[GpuOpCodes.STST] = 0x3c0001; // Always, with a guest read mask.
        data[GpuOpCodes.SOP] = 0x000001; // Zero on stencil fail only.
        expectBaseStencil();

        data[GpuOpCodes.SOP] = 0x010000; // Zero on pass is observable.
        assert.equal(pipeline().stencil?.passOp, 'zero');
        assert.equal(pipeline().stencilReadMask, 255);
        assert.equal(pipeline().stencilWriteMask, 255);

        data[GpuOpCodes.PMSKA] = 255;
        expectBaseStencil();

        data[GpuOpCodes.STST] = 0x3c4002; // The masked equality test still rejects pixels.
        assert.equal(pipeline().stencil?.compare, 'equal');
        assert.equal(pipeline().stencil?.passOp, undefined);
        assert.equal(pipeline().stencilReadMask, 0x3c);
        assert.equal(pipeline().stencilWriteMask, 0);

        data[GpuOpCodes.PMSKA] = 0;
        data[GpuOpCodes.STST] = 0x3c0000; // Never, with a pass operation that cannot run.
        assert.equal(pipeline().stencil?.compare, 'never');
        assert.equal(pipeline().stencil?.passOp, undefined);
        assert.equal(pipeline().stencilReadMask, 255);
        assert.equal(pipeline().stencilWriteMask, 0);
    });

    it('compares both possible 5551 stencil values against the masked PSP reference', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        data[GpuOpCodes.STENCILTESTENABLE] = 1;
        data[GpuOpCodes.SOP] = 0x040202;
        for (const mask of [0, 0x0f, 0x80, 0xff]) for (const ref of [0, 1, 0x7f, 0x80, 0xff]) {
            for (let func = 0; func < 8; func++) {
                data[GpuOpCodes.STST] = (mask << 16) | (ref << 8) | func;
                const pipeline = pipelineState(state, PrimitiveType.Triangles);
                for (const stored of [0, 255]) {
                    const a = ref & mask, b = stored & mask;
                    const expected = [false, true, a === b, a !== b, a < b, a <= b, a > b, a >= b][func];
                    const equal = ((stencilReference(state) ^ stored) & pipeline.stencilReadMask) === 0;
                    const compare = pipeline.stencil!.compare!;
                    const pass = compare === 'always' || (compare === 'equal' && equal) || (compare === 'not-equal' && !equal);
                    assert.equal(pass, expected);
                }
            }
        }
    });

    it('preserves the mirrored stencil across overlapping triangles blended by destination alpha', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0x54;
        const blend = nativeColorBlend(state, false)?.component;
        assert.equal(blend?.srcFactor, 'dst-alpha');
        assert.equal(blend?.dstFactor, 'one-minus-dst-alpha');
        const pipeline = pipelineState(state, PrimitiveType.TriangleStrip, blend);
        assert.equal(pipeline.writeMask, 7);
        assert.equal(pipeline.stencilWriteMask, 0);
        assert.equal(nativeColorBlend(state, true), undefined);
        for (const [op, value] of [[GpuOpCodes.STENCILTESTENABLE, 1], [GpuOpCodes.ALPHA, 0x154],
            [GpuOpCodes.PMSKC, 1], [GpuOpCodes.DITHERENABLE, 1], [GpuOpCodes.PSM, PixelFormat.RGBA_5551]]) {
            const old = data[op];
            data[op] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[op] = old;
        }
    });

    it('only uses additive native destination alpha when every passing fragment replaces the whole stencil', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.STENCILTESTENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa4;
        data[GpuOpCodes.DFIX] = 0xffffff;
        data[GpuOpCodes.STST] = 0xff0401;
        data[GpuOpCodes.SOP] = 0x020000;
        const blend = nativeColorBlend(state, false)?.component;
        assert.equal(blend?.srcFactor, 'dst-alpha');
        assert.equal(blend?.dstFactor, 'one');
        assert.equal(pipelineState(state, PrimitiveType.TriangleStrip, blend).writeMask, 15);
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.STENCILTESTENABLE] = 0;
        const readOnly = nativeColorBlend(state, false);
        assert.ok(readOnly?.stencilBlend);
        assert.equal(readOnly?.component.srcFactor, 'one');
        assert.equal(readOnly?.component.dstFactor, 'one');
        assert.equal(pipelineState(state, PrimitiveType.TriangleStrip, readOnly?.component).writeMask, 7);
        data[GpuOpCodes.STENCILTESTENABLE] = 1;
        for (const [op, value] of [[GpuOpCodes.SOP, 0],
            [GpuOpCodes.SOP, 0x020100], [GpuOpCodes.SOP, 0x020001], [GpuOpCodes.PMSKA, 1],
            [GpuOpCodes.PMSKC, 0xff], [GpuOpCodes.DFIX, 0xfffffe], [GpuOpCodes.ALPHA, 0x1a4],
            [GpuOpCodes.DITHERENABLE, 1], [GpuOpCodes.PSM, PixelFormat.RGBA_5551]]) {
            const old = data[op];
            data[op] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[op] = old;
        }
    });

    it('uses native additive lighting when both depth outcomes clear the stencil and depth is read-only', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.STENCILTESTENABLE] = data[GpuOpCodes.ZTESTENABLE] = 1;
        data[GpuOpCodes.DFIX] = 0xffffff;
        data[GpuOpCodes.STST] = 0xff8001;
        data[GpuOpCodes.SOP] = 0x010101;
        data[GpuOpCodes.ZTST] = 7;
        data[GpuOpCodes.ZMSK] = 1;
        for (const inverse of [false, true]) {
            data[GpuOpCodes.ALPHA] = inverse ? 0xa5 : 0xa4;
            const blend = nativeColorBlend(state, false)?.component;
            assert.equal(blend?.srcFactor, inverse ? 'one-minus-dst-alpha' : 'dst-alpha');
            assert.equal(blend?.dstFactor, 'one');
            assert.equal(pipelineState(state, PrimitiveType.TriangleStrip, blend).writeMask, 15);
            assert.equal(nativeColorBlend(state, true), undefined);
            for (const [op, value] of [[GpuOpCodes.ZMSK, 0], [GpuOpCodes.ZTST, 3], [GpuOpCodes.ZTESTENABLE, 0],
                [GpuOpCodes.SOP, 0x010001], [GpuOpCodes.SOP, 0x020101], [GpuOpCodes.STST, 2],
                [GpuOpCodes.PMSKA, 1], [GpuOpCodes.PMSKC, 0xff], [GpuOpCodes.DFIX, 0xfffffe]]) {
                const old = data[op];
                data[op] = value;
                assert.equal(nativeColorBlend(state, false), undefined);
                data[op] = old;
            }
        }
    });

    it('keeps framebuffer feedback for blend operations that need GE color or stencil data', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0x32;
        const checkFeedback = (opcode: GpuOpCodes, value: number) => {
            const previous = state.data[opcode];
            state.data[opcode] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            state.data[opcode] = previous;
        };

        assert.equal(nativeColorBlend(state, false)?.component.dstFactor, 'one-minus-src-alpha');
        checkFeedback(GpuOpCodes.ALPHA, 0x42); // Destination alpha comes from PSP stencil.
        checkFeedback(GpuOpCodes.ALPHA, 0x532); // Absolute difference.
        state.data[GpuOpCodes.DITHERENABLE] = 1;
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.DITHERENABLE] = 0;
        checkFeedback(GpuOpCodes.PMSKC, 0x80);
    });

    it('uses native RGB565 blending by default when the draw allows it', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0x32;
        assert.equal(nativeColorBlend(state, false)?.component.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, false, false), undefined);
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.DITHERENABLE] = 1;
        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.srcFactor, 'src-alpha');
        assert.equal(fast?.component.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, false, false), undefined);
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.ALPHA] = 0x132;
        assert.equal(nativeColorBlend(state, false), undefined);
        state.data[GpuOpCodes.ALPHA] = 0x42;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('avoids per-primitive copies for dithered RGBA8888 source-over in fast mode', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.DTH0] = 0x1d0c;
        data[GpuOpCodes.ALPHA] = 0x32;
        const fast = nativeColorBlend(state, false, false);
        assert.equal(fast?.component.operation, 'add');
        assert.equal(fast?.component.srcFactor, 'src-alpha');
        assert.equal(fast?.component.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
        data[GpuOpCodes.PMSKC] = 0;
        data[GpuOpCodes.ALPHA] = 0x132;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses the native blend unit for dithered RGBA8888 with a unit source and source-alpha destination', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.DTH0] = 0x1d0c;
        data[GpuOpCodes.ALPHA] = 0x2a;
        data[GpuOpCodes.SFIX] = 0xffffff;
        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.operation, 'add');
        assert.equal(fast?.component.srcFactor, 'one');
        assert.equal(fast?.component.dstFactor, 'src-alpha');
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.SFIX] = 0xfffffe;
        assert.equal(nativeColorBlend(state, false), undefined);
        data[GpuOpCodes.SFIX] = 0xffffff;
        data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses native additive color factors for dithered RGBA8888 without a stencil test in fast mode', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_8888;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.DTH0] = 0x1d0c;
        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.operation, 'add');
        assert.equal(fast?.component.srcFactor, 'dst');
        assert.equal(fast?.component.dstFactor, 'src');
        assert.equal(nativeColorBlend(state, true), undefined);
        data[GpuOpCodes.STENCILTESTENABLE] = 1;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses native premultiplied source-over on dithered RGB565 only in fast mode', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.DITHERENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0x3a;
        state.data[GpuOpCodes.SFIX] = 0xffffff;
        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.operation, 'add');
        assert.equal(fast?.component.srcFactor, 'one');
        assert.equal(fast?.component.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, true), undefined);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        state.data[GpuOpCodes.SFIX] = 0xfffffe;
        assert.equal(nativeColorBlend(state, false), undefined);
        state.data[GpuOpCodes.SFIX] = 0xffffff;
        state.data[GpuOpCodes.ALPHA] = 0x13a;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses native additive and reverse-subtractive alpha on dithered RGB565 only for a white destination factor', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.DITHERENABLE] = 1;
        for (const mode of [0xa2, 0x2a2]) {
            data[GpuOpCodes.ALPHA] = mode;
            data[GpuOpCodes.DFIX] = 0xffffff;
            const blend = nativeColorBlend(state, false)?.component;
            assert.equal(blend?.operation, mode === 0xa2 ? 'add' : 'reverse-subtract');
            assert.equal(blend?.srcFactor, 'src-alpha');
            assert.equal(blend?.dstFactor, 'one');
            assert.equal(nativeColorBlend(state, true), undefined);
            assert.equal(nativeColorBlend(state, false, false), undefined);
            data[GpuOpCodes.PMSKC] = 0x80;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[GpuOpCodes.PMSKC] = 0;
            data[GpuOpCodes.DFIX] = 0xfffffe;
            assert.equal(nativeColorBlend(state, false), undefined);
        }
        data[GpuOpCodes.DFIX] = 0xffffff;
        data[GpuOpCodes.ALPHA] = 0x1a2;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses the fixed source color for fast additive blending on dithered RGB565', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5650;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.DITHERENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0xaa;
        state.data[GpuOpCodes.SFIX] = 0xafafaf;
        state.data[GpuOpCodes.DFIX] = 0xffffff;
        const fast = nativeColorBlend(state, false);
        assert.equal(fast?.component.srcFactor, 'constant');
        assert.equal(fast?.component.dstFactor, 'one');
        assert.equal(fast?.constant, 0xafafaf);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        assert.equal(nativeColorBlend(state, true), undefined);
        state.data[GpuOpCodes.DFIX] = 0x808080;
        assert.equal(nativeColorBlend(state, false), undefined);
        state.data[GpuOpCodes.DFIX] = 0xffffff;
        state.data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses native source-over for unmasked RGBA4444 in fast mode', () => {
        const state = new GpuState(), data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_4444;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0x32;
        const blend = nativeColorBlend(state, false)?.component;
        assert.equal(blend?.operation, 'add');
        assert.equal(blend?.srcFactor, 'src-alpha');
        assert.equal(blend?.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, true), undefined);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        for (const [opcode, value] of [
            [GpuOpCodes.DITHERENABLE, 1], [GpuOpCodes.LOGICOPENABLE, 1],
            [GpuOpCodes.PMSKC, 255], [GpuOpCodes.ALPHA, 0x132], [GpuOpCodes.ALPHA, 0x3a],
        ]) {
            const previous = data[opcode];
            data[opcode] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[opcode] = previous;
        }
        data[GpuOpCodes.STENCILTESTENABLE] = 1;
        assert.equal(nativeColorBlend(state, false)?.component.srcFactor, 'src-alpha');
    });

    it('adds alpha-weighted RGBA4444 layers directly only with a unit destination in fast mode', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_4444;
        data[GpuOpCodes.ALPHABLENDENABLE] = data[GpuOpCodes.DITHERENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0xa2;
        data[GpuOpCodes.DFIX] = 0xffffff;
        const blend = nativeColorBlend(state, false);
        assert.equal(blend?.component.operation, 'add');
        assert.equal(blend?.component.srcFactor, 'one');
        assert.equal(blend?.component.dstFactor, 'one');
        assert.equal(nativeColorBlend(state, true), undefined);
        assert.equal(nativeColorBlend(state, false, false), undefined);
        for (const [op, value] of [
            [GpuOpCodes.ALPHA, 0x2a2], [GpuOpCodes.ALPHA, 0x32], [GpuOpCodes.DFIX, 0xfffeff],
            [GpuOpCodes.PMSKC, 0xf], [GpuOpCodes.LOGICOPENABLE, 1],
        ]) {
            const previous = data[op];
            data[op] = value;
            assert.equal(nativeColorBlend(state, false), undefined);
            data[op] = previous;
        }
    });

    it('uses native maximum for RGBA4444 effects only in fast 16-bit mode', () => {
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.PSM] = PixelFormat.RGBA_4444;
        data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        data[GpuOpCodes.ALPHA] = 0x400;
        for (const dither of [1, 0]) {
            data[GpuOpCodes.DITHERENABLE] = dither;
            const fast = nativeColorBlend(state, false)?.component;
            assert.equal(fast?.operation, 'max');
            assert.equal(fast?.srcFactor, 'one');
            assert.equal(fast?.dstFactor, 'one');
            assert.equal(nativeColorBlend(state, false, false), undefined);
            assert.equal(nativeColorBlend(state, true), undefined);
        }
        data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
        data[GpuOpCodes.PMSKC] = 0;
        data[GpuOpCodes.ALPHA] = 0x300;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('uses native blending for dithered RGBA5551 draws in fast mode', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.PSM] = PixelFormat.RGBA_5551;
        state.data[GpuOpCodes.ALPHABLENDENABLE] = 1;
        state.data[GpuOpCodes.DITHERENABLE] = 1;
        state.data[GpuOpCodes.ALPHA] = 0x32;
        const standard = nativeColorBlend(state, false)?.component;
        assert.equal(standard?.operation, 'add');
        assert.equal(standard?.srcFactor, 'src-alpha');
        assert.equal(standard?.dstFactor, 'one-minus-src-alpha');
        assert.equal(nativeColorBlend(state, false, false), undefined);
        assert.equal(nativeColorBlend(state, true), undefined);

        state.data[GpuOpCodes.ALPHA] = 0x2a;
        state.data[GpuOpCodes.SFIX] = 0xffffff;
        const additive = nativeColorBlend(state, false)?.component;
        assert.equal(additive?.operation, 'add');
        assert.equal(additive?.srcFactor, 'one');
        assert.equal(additive?.dstFactor, 'src-alpha');
        state.data[GpuOpCodes.PMSKC] = 0x80;
        assert.equal(nativeColorBlend(state, false), undefined);
        state.data[GpuOpCodes.PMSKC] = 0;
        state.data[GpuOpCodes.ALPHA] = 0x42;
        assert.equal(nativeColorBlend(state, false), undefined);
    });

    it('limits the dirty rows of a projected rectangle even with a full-screen scissor', () => {
        const scissor = {x: 0, y: 0, width: 960, height: 544};
        const stride = ProjectedSpriteBuffer.litStride;
        const vertices = new Float32Array(stride);
        const clip = () => clipProjectedSpriteRows(scissor, vertices, stride, -136, 136, 2);
        const span = (first: number, last: number) => {
            vertices[1] = vertices[1 + stride / 2] = first;
            vertices[1 + stride / 4] = vertices[1 + 3 * stride / 4] = last;
        };
        span(1, 0.5);
        assert.equal(clip().y, 0);
        assert.equal(clip().height, 137);
        span(0, 0.5);
        assert.equal(clip().y, 135);
        assert.equal(clip().height, 138);
        span(-2, -3);
        assert.equal(clip().height, 0);
        span(1, NaN);
        assert.equal(clip(), scissor);
        assert.equal(clipProjectedSpriteRows(scissor, vertices, stride / 2, -136, 136, 2), scissor);
    });

    it('bounds the written columns of all projected sprites in a narrow target', () => {
        const stride = ProjectedSpriteBuffer.stride;
        const vertices = new Float32Array(stride * 2);
        const rect = {x: 0, y: 0, width: 1920, height: 1088};
        const clip = () => clipProjectedSpriteRows(rect, vertices, stride, -136, 136, 4, 240, 240);
        for (const i of [0, stride]) {
            vertices[i] = -1;
            vertices[i + stride / 4] = 16 / 240 - 1;
            vertices[i + 1] = 1;
            vertices[i + stride / 4 + 1] = 1 - 16 / 136;
        }
        assert.equal(clip().width, 64);
        assert.equal(clip().height, 65);
        vertices[stride] = 17 / 240 - 1;
        assert.equal(clip().width, 68);
        vertices[stride] = NaN;
        assert.equal(clip(), rect);
    });

    it('limits a sprite with a full-screen scissor to the rows it can touch', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Float << 7);
        const format = new VertexInfo().setState(state);
        const vertices = Float32Array.of(0, 32, 0, 32, 0, 0, 0, 0, 0, 32, 32, 0);
        const indices = Uint32Array.of(3, 0, 2, 3, 2, 1);
        const scissor = {x: 0, y: 0, width: 960, height: 544};
        const rect = clipThroughSpriteRows(scissor, vertices, format, indices, 2);

        assert.equal(rect.y, 0);
        assert.equal(rect.height, 65);
        vertices[7] = NaN;
        assert.equal(clipThroughSpriteRows(scissor, vertices, format, indices, 2), scissor);
    });

    it('excludes untouched rows and columns when sprites wrap at the framebuffer pitch', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (1 << 23) | (NumericEnum.Short << 7);
        const format = new VertexInfo().setState(state);
        const vertices = Int16Array.of(58, 64, 0, 58, 0, 0, 64, 0, 0, 64, 64, 0,
            62, 44, 0, 62, 0, 0, 70, 0, 0, 70, 44, 0);
        const indices = Uint32Array.of(0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7);
        const view = new DataView(vertices.buffer);
        const rect = {x: 0, y: 0, width: 128, height: 130};
        const next = {x: 0, y: 2, width: 2, height: 130};
        const bounds = throughVertexBounds(view, format, indices, 0, 2);
        assert.equal(clipWrappedSprite(rect, bounds, 0, 0)?.height, 128);
        assert.equal(clipWrappedSprite(next, bounds, 128, 2), undefined);
        const crossing = throughVertexBounds(view, format, indices, 6, 2);
        const wrapped = clipWrappedSprite(next, crossing, 128, 2);
        assert.equal(wrapped?.y, 2);
        assert.equal(wrapped?.height, 88);
        assert.equal(wrapped?.width, 2);
        indices[11] = 100;
        assert.equal(clipWrappedSprite(next, throughVertexBounds(view, format, indices, 6, 2), 128, 2), next);
    });

    it('preserves GE winding and last-vertex flat shading in WebGPU lists', () => {
        const input = Uint32Array.of(7, 0, 3, 65535);
        assert.equal(primitiveIndices(PrimitiveType.TriangleFan, input, false).join(), '7,0,3,7,3,65535');
        assert.equal(primitiveIndices(PrimitiveType.TriangleStrip, input, true).join(), '3,7,0,65535,3,0');
        assert.equal(primitiveIndices(PrimitiveType.LineStrip, input, true).join(), '0,7,3,0,65535,3');
        assert.equal(input.join(), '7,0,3,65535');
    });

    it('omits strip connectors from WebGPU draws without resetting triangle parity', () => {
        const indices = Uint32Array.of(0, 1, 2, 2, 3, 3, 3, 4, 5, 6);
        assert.equal(primitiveIndices(PrimitiveType.TriangleStrip, indices, false).join(), '0,1,2,3,4,5,5,4,6');
        assert.equal(primitiveIndices(PrimitiveType.TriangleStrip, indices, true).join(), '2,0,1,5,3,4,6,5,4');
    });

    it('reuses index storage for converted strips and lines that fit in it', () => {
        const indices = Uint32Array.of(0, 1, 2, 2, 3, 3, 3, 4, 5, 6);
        const scratch = new Uint32Array(24);
        const triangles = primitiveIndices(PrimitiveType.TriangleStrip, indices, true, scratch);
        assert.equal(triangles.buffer, scratch.buffer);
        assert.equal(triangles.join(), '2,0,1,5,3,4,6,5,4');

        const line = primitiveIndices(PrimitiveType.LineStrip, Uint32Array.of(5, 8, 3), true, scratch);
        assert.equal(line.buffer, scratch.buffer);
        assert.equal(line.join(), '8,5,3,8');

        const small = Uint32Array.of(99);
        const large = primitiveIndices(PrimitiveType.TriangleStrip, indices, false, small);
        assert.ok(large.buffer !== small.buffer);
        assert.equal(large.join(), '0,1,2,3,4,5,5,4,6');
        assert.equal(small[0], 99);
        assert.equal(primitiveIndices(PrimitiveType.Triangles, indices, false, scratch), indices);
    });

    it('draws a scaled flat rectangle with the same pixel coverage and fog as GE rasterization', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = (NumericEnum.Float << 7) | (ColorEnum.Color8888 << 2) | (1 << 23);
        state.data[GpuOpCodes.SHADEMODE] = 1;
        const format = new VertexInfo().setState(state), {size, positionOffset, colorOffset} = format;
        const points = [[-0.5, 1.5], [8.5, 1.5], [8.5, 11.5], [-0.5, 11.5]];
        const vertices = new Uint8Array(points.length * size);
        const view = new DataView(vertices.buffer);
        for (const [i, [x, y]] of points.entries()) {
            const start = i * size + positionOffset;
            view.setFloat32(start, x, true);
            view.setFloat32(start + 4, y, true);
            view.setFloat32(start + 8, 32768, true);
            view.setUint32(i * size + colorOffset, 0x84205af1, true);
        }
        const driver: WebGpuPspDrawDriver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            state, frame: {ratio: 4}, rasterPixels: new Uint8Array(0),
        });
        const fog = {color: 0x4ea618, factors: Uint8Array.of(184, 184, 184, 184)};
        const render = (indices: Uint32Array, depth = false) =>
            driver['rasterizeTriangleBatch'](vertices, format, indices, PrimitiveType.Triangles, depth, true, fog)!;
        for (const indices of [Uint32Array.of(0, 1, 2, 0, 2, 3), Uint32Array.of(0, 1, 3, 1, 2, 3)]) {
            const result = render(indices);
            assert.equal(result.primitive, PrimitiveType.Triangles);
            assert.equal(result.indices.length, 6);
            assert.equal(result.includesFog, true);
            const reference = rasterizeThroughTriangles(vertices, indices, format, true, new Uint8Array(128 * size), fog)!;
            const source = new DataView(reference.buffer, reference.byteOffset, reference.byteLength);
            const target = new DataView(result.pixels.buffer);
            const xy = (offset: number) => [target.getFloat32(offset + positionOffset, true),
                target.getFloat32(offset + positionOffset + 4, true)];
            assert.equal(xy(0).join(), '0,1');
            assert.equal(xy(2 * size).join(), '8,11');
            assert.equal(reference.length / size, 80);
            const color = source.getUint32(colorOffset, true);
            const covered = new Set<number>();
            for (let offset = 0; offset < reference.byteLength; offset += size) {
                const x = source.getFloat32(offset + positionOffset, true);
                const y = source.getFloat32(offset + positionOffset + 4, true);
                assert.ok(x >= 0 && x < 8 && y >= 1 && y < 11);
                covered.add(y * 8 + x);
                assert.equal(source.getUint32(offset + colorOffset, true), color);
            }
            assert.equal(covered.size, 80);
            for (let i = 0; i < 6; i++) assert.equal(target.getUint32(i * size + colorOffset, true), color);
        }

        const indices = Uint32Array.of(0, 1, 2, 0, 2, 3);
        assert.equal(render(indices, true).primitive, PrimitiveType.Points);
        assert.equal(render(Uint32Array.of(0, 1, 2, 0, 1, 2)).primitive, PrimitiveType.Points);
        assert.equal(render(Uint32Array.of(0, 1, 2, 0, 1, 3)).primitive, PrimitiveType.Points);
        fog.factors[2] = 185;
        assert.equal(render(indices).primitive, PrimitiveType.Points);
        fog.factors[2] = 184;
        view.setUint32(colorOffset, 0x92402000, true);
        assert.equal(render(indices).primitive, PrimitiveType.Points);
    });

    it('grows the sequential raster indices from the size of the first batch', () => {
        const driver: WebGpuPspDrawDriver = Object.create(WebGpuPspDrawDriver.prototype);
        const first = driver['pointIndices'](6);
        assert.equal(first.join(), '0,1,2,3,4,5');
        assert.ok(first.buffer.byteLength <= 64 * Uint32Array.BYTES_PER_ELEMENT);

        const larger = driver['pointIndices'](300);
        assert.equal(larger.length, 300);
        assert.ok(larger.every((index, i) => index === i));
        assert.equal(first.join(), '0,1,2,3,4,5');
        assert.equal(driver['pointIndices'](3).buffer, larger.buffer);
    });

    it('decodes the two TMAP mode bits and treats mode 3 as direct UVs', () => {
        const state = new GpuState();
        const modes = [TextureMapMode.GU_TEXTURE_COORDS, TextureMapMode.GU_TEXTURE_MATRIX,
            TextureMapMode.GU_ENVIRONMENT_MAP, TextureMapMode.GU_TEXTURE_COORDS];
        for (const flags of [0, 0x3fc, 0x961c30, 0x5a90c0]) {
            modes.forEach((mode, bits) => {
                state.data[GpuOpCodes.TMAP] = flags | bits;
                assert.equal(state.texture.textureMapMode, mode);
                assert.equal(state.texture.textureProjectionMapMode, (flags >>> 8) & 3);
                assert.equal(state.data[GpuOpCodes.TMAP], flags | bits);
            });
        }
    });

    it('scales generated coordinates by the declared texture size while keeping narrow rows bounded', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 196;
        state.data[GpuOpCodes.TSIZE0] = 0x0808;
        state.data[GpuOpCodes.TEXBUFWIDTH1] = 100;
        state.data[GpuOpCodes.TSIZE1] = 0x0707;
        state.data[GpuOpCodes.TMODE] = 1 << 16;
        state.data[GpuOpCodes.TFLT] = 5;
        state.data[GpuOpCodes.TPSM] = PixelFormat.COMPRESSED_DXT5;
        const params = new DrawParameters();
        const textures = new TextureHandler({} as GPUDevice, new GpuStats());
        const widths: number[] = [];
        let sampled = 0;
        params.float = (field, x) => { if (field === 'mipScales') widths.push(x); };
        params.int = (field, x, y, z) => { if (field === 'mipRects') sampled = z!; };
        const bind = (mode: TextureMapMode, through = false) => {
            state.data[GpuOpCodes.TMAP] = mode;
            state.data[GpuOpCodes.VERTEXTYPE] = Number(through) << 23;
            widths.length = 0;
            textures.bindTexture(params, state, true, new ArrayBuffer(0),
                {primType: PrimitiveType.TriangleStrip} as OptimizedBatchTransfer, {} as GPUTextureView);
            assert.equal(sampled, 196);
            return widths.join();
        };
        assert.equal(bind(TextureMapMode.GU_TEXTURE_MATRIX), '256,128');
        assert.equal(bind(TextureMapMode.GU_ENVIRONMENT_MAP), '256,128');
        assert.equal(bind(TextureMapMode.GU_TEXTURE_COORDS), '196,100');
        assert.equal(bind(TextureMapMode.GU_TEXTURE_MATRIX, true), '196,100');
    });

    it('validates unchanged textures only once per submission', () => {
        let uploads = 0;
        const uploadBuffers = new Set<ArrayBufferLike>();
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({})};
            },
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) {
                uploads++;
                uploadBuffers.add(pixels.buffer);
            }},
        } as unknown as GPUDevice;
        const params = new DrawParameters();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = 3;
        const batch = {textureLow: 16, textureHigh: 80, clutLow: 0, clutHigh: 0} as OptimizedBatchTransfer;
        const buffer = new ArrayBuffer(80);
        const stats = new GpuStats();
        const textures = new TextureHandler(device, stats);
        const bind = () => textures.bindTexture(params, state, true, buffer, batch);

        const initialView = bind();
        textures.startFrame();
        bind();
        bind();
        assert.equal(stats.textureChecks, 2);
        assert.equal(uploads, 1);

        // These words collide with the hash of the previous zero-filled texture.
        new Uint32Array(buffer, 16, 2).set([1, 0xffffffff]);
        textures.startFrame();
        assert.equal(bind(), initialView);
        assert.equal(stats.textureChecks, 3);
        assert.equal(uploads, 2);
        assert.equal(uploadBuffers.size, 1);
    });

    it('reuses a numeric texture layout until an active mip or palette decode setting changes', () => {
        const {data, texture} = new GpuState(), op = GpuOpCodes;
        data[op.TEXBUFWIDTH0] = 0x080010;
        data[op.TEXBUFWIDTH1] = 0x080008;
        data[op.TSIZE0] = 0x0404;
        data[op.TSIZE1] = 0x0303;
        data[op.TPSM] = PixelFormat.PALETTE_T8;
        data[op.TMODE] = 0x10100;
        data[op.TFLT] = 0x107;
        data[op.CMODE] = 0xff00 | PixelFormat.RGBA_8888;
        const key = texture.getDecodeKey();
        assert.ok(Array.isArray(key));
        data[op.TEXADDR2] = 0x20100;
        data[op.TWRAP] = 0x101;
        data[op.TFLT] = 0x104;
        data[op.TEXBUFWIDTH1] ^= 8;
        assert.ok(texture.getDecodeKey(key) === key);
        for (const [reg, bit] of [[op.TEXADDR1, 16], [op.TEXBUFWIDTH1, 0x10000], [op.TEXBUFWIDTH1, 32],
            [op.TSIZE1, 1], [op.TSIZE1, 0x100], [op.TMODE, 1], [op.TFLT, 4], [op.TFUNC, 0x100],
            [op.TPSM, 1], [op.CMODE, 4], [op.CLOAD, 0x40]]) {
            data[reg] ^= bit;
            const changed = texture.getDecodeKey(key);
            assert.notEqual(changed.join(), key.join());
            assert.ok(texture.getDecodeKey(changed) === changed);
            data[reg] ^= bit;
            assert.ok(texture.getDecodeKey(key) === key);
        }
    });

    it('shares a normal T8 palette across mip levels and distinguishes extended loads in the texture cache', () => {
        const uploads: number[] = [];
        const device = {
            createTexture: () => ({width: 4, height: 6, createView: () => ({})}),
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) {
                uploads.push(new DataView(pixels.buffer, pixels.byteOffset).getUint32(0, true));
            }},
        } as unknown as GPUDevice;
        const textures = new TextureHandler(device, new GpuStats());
        const state = new GpuState();
        const data = state.data;
        data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        data[GpuOpCodes.TEXBUFWIDTH1] = 2;
        data[GpuOpCodes.TSIZE0] = 0x0202;
        data[GpuOpCodes.TSIZE1] = 0x0101;
        data[GpuOpCodes.TMODE] = 0x10100;
        data[GpuOpCodes.TFLT] = 0x107;
        data[GpuOpCodes.TFUNC] = 0x100;
        data[GpuOpCodes.CMODE] = 0xff00 | PixelFormat.RGBA_8888;
        const level1 = 16 * 4, paletteOffset = level1 + 16 * 2;
        const buffer = new ArrayBuffer(paletteOffset + 2048);
        const palette = new Uint32Array(buffer, paletteOffset);
        palette[0] = 0xffffffff;
        palette[16] = 0xff00ff00;
        palette[256] = 0x10000000;
        const bind = (format: PixelFormat, blocks: number) => {
            data[GpuOpCodes.TPSM] = format;
            data[GpuOpCodes.CLOAD] = blocks;
            textures.startFrame();
            textures.bindTexture(new DrawParameters(), state, true, buffer, {
                textureLow: 0, textureHigh: state.texture.mipmap.sizeInBytes,
                mipmapRanges: [{offset: level1, length: state.texture.mipmaps[1].sizeInBytes}],
                clutLow: paletteOffset, clutHigh: buffer.byteLength,
            } as OptimizedBatchTransfer);
            textures.endFrame();
        };
        // A shorter reload preserves bytes beyond its end. These must not leak into level 1.
        bind(PixelFormat.PALETTE_T8, 0x20);
        assert.equal(uploads.join(), [palette[0], palette[0]].join());
        bind(PixelFormat.PALETTE_T8, 0x40);
        assert.equal(uploads.slice(2).join(), [palette[0], palette[256]].join());
        bind(PixelFormat.PALETTE_T4, 4);
        assert.equal(uploads.slice(4).join(), [palette[0], palette[16]].join());
        // A 16-bit palette already fits two T8 banks in a standard 1 KiB load.
        data[GpuOpCodes.CMODE] = 0xff00 | PixelFormat.RGBA_4444;
        palette[128] = 0xf0f0;
        bind(PixelFormat.PALETTE_T8, 0x20);
        assert.equal(uploads.slice(6).join(), [0xffffffff, 0xff00ff00].join());
    });

    function scaledTextureDevice() {
        let dispatches = 0, destroyed = 0;
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({}), destroy() { destroyed++; }};
            },
            createShaderModule() {},
            createComputePipeline: () => ({getBindGroupLayout() {}}),
            createCommandEncoder: () => ({
                beginComputePass: () => ({setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatches++; }, end() {}}),
                finish() { return {}; },
            }),
            createBindGroup() {},
            queue: {writeTexture() {}},
        } as unknown as GPUDevice;
        return {device, get dispatches() { return dispatches; }, get destroyed() { return destroyed; }};
    }

    it('sweeps decoded textures only when an unused entry can expire', () => {
        const gpu = scaledTextureDevice();
        const textures = new TextureHandler(gpu.device, new GpuStats());
        const entries = textures['texturesByAddress'];
        const iterate = entries[Symbol.iterator];
        let sweeps = 0;
        entries[Symbol.iterator] = function () {
            sweeps++;
            return iterate.call(this);
        };
        const params = new DrawParameters(), state = new GpuState(), buffer = new ArrayBuffer(64);
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const batch = {textureLow: 0, textureHigh: 64, clutLow: 0, clutHigh: 0} as OptimizedBatchTransfer;
        const bind = (address: number) => {
            state.data[GpuOpCodes.TEXADDR0] = address;
            return textures.bindTexture(params, state, true, buffer, batch);
        };

        textures.startFrame();
        const idle = bind(16), active = bind(32);
        for (let frame = 2; frame <= 121; frame++) {
            textures.startFrame();
            if (frame === 61) assert.equal(bind(32), active);
        }
        assert.equal(sweeps, 0);
        assert.equal(gpu.destroyed, 0);

        textures.startFrame();
        assert.equal(sweeps, 1);
        assert.equal(gpu.destroyed, 1);
        assert.equal(bind(32), active);
        assert.notEqual(bind(16), idle);

        for (let frame = 123; frame <= 243; frame++) textures.startFrame();
        assert.equal(gpu.destroyed, 3);
        assert.equal(entries.size, 0);
        textures.dispose();
    });

    it('retains nine full 4× xBRZ pages across submissions and evicts only inactive images', () => {
        const gpu = scaledTextureDevice();
        const textures = new TextureHandler(gpu.device, new GpuStats());
        const pages = Array.from({length: 10}, () => ({width: 512, height: 512} as GPUTexture));
        const scale = (page: number, frame: number) => textures.scaler.scale(pages[page], {} as GPUTextureView, 4, frame, 'xbrz');
        // Each page holds a 2048² image and its native texels, 20 MiB in total.
        const views = pages.map((_, i) => scale(i, 1));
        assert.ok(views.slice(0, 9).every(view => view !== undefined));
        assert.equal(views[9], undefined);
        assert.ok(textures.scaler.finish());
        for (let i = 0; i < 9; i++) assert.equal(scale(i, 2), views[i]);
        assert.equal(textures.scaler.finish(), undefined);
        assert.equal(gpu.dispatches, 9);
        assert.equal(scale(0, 3), views[0]);
        assert.ok(scale(9, 3));
        assert.equal(scale(0, 3), views[0]);
        assert.equal(gpu.destroyed, 0);
        assert.ok(textures.scaler.finish());
        textures.endFrame();
        assert.equal(gpu.destroyed, 1);
        textures.dispose();
        assert.equal(gpu.destroyed, 10);
    });

    it('reuses scaled palette variants and retires a resized image after submission', () => {
        const gpu = scaledTextureDevice();
        const params = new DrawParameters();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        const pixels = new Uint8Array(16 + 1024);
        const textures = new TextureHandler(gpu.device, new GpuStats());
        const bind = (factor: number) => textures.bindTexture(params, state, true, pixels.buffer, {
            textureLow: 0, textureHigh: 16, clutLow: 16, clutHigh: pixels.length,
        } as OptimizedBatchTransfer, undefined, factor);
        textures.startFrame();
        const first = bind(2);
        assert.ok(textures.scaler.finish());
        textures.endFrame();
        textures.startFrame();
        assert.equal(bind(2), first);
        assert.equal(textures.scaler.finish(), undefined);
        pixels[16] = 255;
        textures.startFrame();
        const updated = bind(2);
        assert.notEqual(updated, first);
        assert.notEqual(bind(4), updated);
        assert.equal(gpu.dispatches, 3);
        assert.equal(gpu.destroyed, 0);
        assert.ok(textures.scaler.finish());
        textures.endFrame();
        assert.equal(gpu.destroyed, 1);
        textures.startFrame();
        pixels[16] = 0;
        assert.equal(bind(2), first);
        assert.equal(textures.scaler.finish(), undefined);
        assert.equal(gpu.dispatches, 3);
        textures.dispose();
        assert.equal(gpu.destroyed, 5);
    });

    it('revalidates cached textures across a display restore and clears them for a fresh game', async () => {
        const gpu = scaledTextureDevice();
        const textures = new TextureHandler(gpu.device, new GpuStats());
        const driver = Object.assign(Object.create(WebGpuPspDrawDriver.prototype), {
            textures, lastTransfer: {} as object | null, clipCache: new GeClipCache(),
            setLastTransfer(transfer: object | null) { this.lastTransfer = transfer; }, resize() {},
            carriedNormal: new Float32Array(3), carriedTexcoord: new Float32Array(2),
        });
        const params = new DrawParameters(), state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        const pixels = new Uint8Array(16 + 1024);
        const bind = () => {
            textures.startFrame();
            const result = textures.bindTexture(params, state, true, pixels.buffer, {
                textureLow: 0, textureHigh: 16, clutLow: 16, clutHigh: pixels.length,
            } as OptimizedBatchTransfer, undefined, 2);
            textures.scaler.finish();
            textures.endFrame();
            driver.lastTransfer = {};
            return result;
        };
        try {
            const before = bind();
            await driver.reset(true);
            assert.equal(bind(), before);
            assert.equal(gpu.dispatches, 1);
            pixels[16] = 255;
            const changed = bind();
            assert.notEqual(changed, before);
            await driver.reset(true);
            await driver.reset();
            assert.notEqual(bind(), changed);
            assert.equal(gpu.dispatches, 3);
        } finally {
            textures.dispose();
        }
    });

    it('reuses earlier versions of a texture address after an upload changes it', () => {
        const uploaded: number[] = [];
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({}), destroy() {}};
            },
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) { uploaded.push(pixels[0]); }},
        } as unknown as GPUDevice;
        const params = new DrawParameters();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 4;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        const pixels = new Uint8Array(128);
        pixels.fill(1, 0, 64);
        pixels.fill(2, 64);
        const textures = new TextureHandler(device, new GpuStats());
        const bind = (offset: number) => textures.bindTexture(params, state, true, pixels.buffer, {
            textureLow: offset, textureHigh: offset + 64, clutLow: 0, clutHigh: 0,
        } as OptimizedBatchTransfer);
        textures.startFrame();
        const first = bind(0);
        const second = bind(64);
        assert.ok(first !== second);
        assert.equal(bind(0), first);
        textures.endFrame();
        textures.startFrame();
        assert.equal(bind(64), second);
        assert.equal(bind(0), first);
        assert.equal(uploaded.join(), '1,2');
        textures.dispose();
    });

    it('reuses a decoded texture when the same palette is loaded from another address', () => {
        const uploaded: number[] = [];
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({}), destroy() {}};
            },
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) { uploaded.push(pixels[0]); }},
        } as unknown as GPUDevice;
        const params = new DrawParameters();
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 16;
        state.data[GpuOpCodes.TSIZE0] = 0x0204;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        const imageBytes = 64, paletteBytes = 1024;
        const pixels = new Uint8Array(imageBytes + 3 * paletteBytes);
        pixels.fill(1, 0, imageBytes);
        pixels[imageBytes + 4] = pixels[imageBytes + paletteBytes + 4] = 31;
        pixels[imageBytes + 2 * paletteBytes + 4] = 127;
        const textures = new TextureHandler(device, new GpuStats());
        const bind = (palette: number) => {
            state.data[GpuOpCodes.CLUTADDR] = (palette + 1) * 0x1000;
            const clutLow = imageBytes + palette * paletteBytes;
            return textures.bindTexture(params, state, true, pixels.buffer, {
                textureLow: 0, textureHigh: imageBytes, clutLow, clutHigh: clutLow + paletteBytes,
            } as OptimizedBatchTransfer);
        };
        try {
            textures.startFrame();
            const first = bind(0);
            assert.equal(bind(1), first);
            const changed = bind(2);
            assert.notEqual(changed, first);
            assert.equal(bind(0), first);
            textures.endFrame();
            textures.startFrame();
            assert.equal(bind(2), changed);
            assert.equal(bind(1), first);
            assert.equal(uploaded.join(), '31,127');
        } finally {
            textures.dispose();
        }
    });

    it('reuses indexed textures after changes beyond the last reachable palette entry', () => {
        const uploads: number[] = [];
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({}), destroy() {}};
            },
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) { uploads.push(pixels[0]); }},
        } as unknown as GPUDevice;
        const state = new GpuState(), data = state.data, op = GpuOpCodes;
        data[op.TEXBUFWIDTH0] = 4;
        data[op.TEXBUFWIDTH1] = 2;
        data[op.TSIZE0] = 0x0202;
        data[op.TSIZE1] = 0x0101;
        data[op.TPSM] = PixelFormat.PALETTE_T4;
        data[op.TMODE] = 0x10100;
        data[op.TFLT] = 5;
        data[op.TFUNC] = 0x100;
        data[op.CMODE] = PixelFormat.RGBA_8888 | (1 << 2) | (5 << 8) | (1 << 16);
        const level0Length = 8, level1Length = 2, paletteOffset = 12;
        const bytes = new Uint8Array(paletteOffset + 2048);
        bytes.fill(0xff, 0, level0Length + level1Length);
        const palette = new Uint32Array(bytes.buffer, paletteOffset);
        // (15 >>> 1) & 5 selects entry 5. The starting offset and the
        // next mip's CLUT bank each add 16 in this layout.
        palette[21] = 0xff00001f;
        palette[37] = 0xff00003f;
        const textures = new TextureHandler(device, new GpuStats());
        const params = new DrawParameters();
        const bind = () => {
            textures.startFrame();
            textures.bindTexture(params, state, true, bytes.buffer, {
                textureLow: 0, textureHigh: level0Length,
                mipmapRanges: [{offset: level0Length, length: level1Length}],
                clutLow: paletteOffset, clutHigh: bytes.byteLength,
            } as OptimizedBatchTransfer);
            textures.endFrame();
        };
        try {
            bind();
            assert.equal(uploads.join(), '31,63');
            palette[38] = 0xff0000ff;
            bind();
            assert.equal(uploads.join(), '31,63');
            palette[37] = 0xff00007f;
            bind();
            assert.equal(uploads.join(), '31,63,31,127');
        } finally {
            textures.dispose();
        }
    });

    it('reuses alternating CLUT4 textures when one palette entry changes across submissions', () => {
        const uploaded: number[] = [];
        const device = {
            createTexture: ({size}: GPUTextureDescriptor) => {
                const [width, height] = size as number[];
                return {width, height, createView: () => ({}), destroy() {}};
            },
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) { uploaded.push(pixels[0]); }},
        } as unknown as GPUDevice;
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 16;
        state.data[GpuOpCodes.TSIZE0] = 0x0204;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T4;
        state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (255 << 8);
        const imageBytes = 32, paletteBytes = 2048;
        const pixels = new Uint8Array(imageBytes + 3 * paletteBytes);
        pixels.fill(0x11, 0, imageBytes);
        for (let i = 0; i < 3; i++) pixels[imageBytes + i * paletteBytes + 4] = i + 1;
        const textures = new TextureHandler(device, new GpuStats());
        const params = new DrawParameters();
        const bind = (palette: number) => {
            const clutLow = imageBytes + palette * paletteBytes;
            return textures.bindTexture(params, state, true, pixels.buffer, {
                textureLow: 0, textureHigh: imageBytes, clutLow, clutHigh: clutLow + paletteBytes,
            } as OptimizedBatchTransfer);
        };
        try {
            textures.startFrame();
            const first = bind(0);
            textures.endFrame();
            textures.startFrame();
            const second = bind(1), third = bind(2);
            assert.notEqual(first, second);
            assert.notEqual(second, third);
            assert.equal(bind(0), first);
            assert.equal(bind(1), second);
            assert.equal(bind(2), third);
            textures.endFrame();
            textures.startFrame();
            assert.equal(bind(1), second);
            assert.equal(bind(0), first);
            assert.equal(bind(2), third);
            assert.equal(uploaded.join(), '1,2,3');

            textures.endFrame();
            textures.startFrame();
            pixels[0] = 0x22;
            assert.notEqual(bind(2), third);
            assert.equal(uploaded.join(), '1,2,3,0');
        } finally {
            textures.dispose();
        }
    });

    it('captures textures only when the GE enables texture mapping', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x080004; // RAM address and a four-texel stride.
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TPSM] = 3; // RGBA8888
        const drawBuffer = new OptimizedDrawBuffer();
        const batch = () => drawBuffer.createBatch(state, PrimitiveType.Triangles);

        assert.equal(batch().textureData, null);
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        assert.equal(batch().textureData?.byteLength, 64);
        state.data[GpuOpCodes.CLEAR] = 1;
        assert.equal(batch().textureData, null);

        state.data[GpuOpCodes.CLEAR] = 0;
        state.data[GpuOpCodes.TMAP] = TextureMapMode.GU_ENVIRONMENT_MAP;
        assert.equal(batch().textureData?.byteLength, 64);
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0;
        assert.equal(batch().textureData, null);
    });

    it('captures additional mip levels only when the minification filter enables them', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x080004;
        state.data[GpuOpCodes.TSIZE0] = 0x0202;
        state.data[GpuOpCodes.TEXADDR1] = 0x40;
        state.data[GpuOpCodes.TEXBUFWIDTH1] = 0x080004;
        state.data[GpuOpCodes.TSIZE1] = 0x0101;
        state.data[GpuOpCodes.TPSM] = PixelFormat.RGBA_8888;
        state.data[GpuOpCodes.TMODE] = 1 << 16;
        const buffer = new OptimizedDrawBuffer();
        const capture = () => buffer.createBatch(state, PrimitiveType.Triangles);

        assert.equal(capture().mipmapData, undefined);
        state.data[GpuOpCodes.TFLT] = 5; // Linear minification with mipmaps.
        assert.ok(capture().mipmapData?.[0]?.byteLength);
        state.data[GpuOpCodes.TFLT] = 1; // Linear minification using level zero.
        assert.equal(capture().mipmapData, undefined);
    });

    it('shares unchanged GE palettes across addresses only while the preserved tail matches', () => {
        const address = 0x10000;
        const memory = new TestMemory(address + 128);
        const state = new GpuState(), clut = state.texture.clut;
        const load = (offset: number, blocks: number) => {
            state.data[GpuOpCodes.CLUTADDR] = address + offset;
            clut.load(memory, blocks);
            return clut.snapshot;
        };
        memory.sw(address, 1);
        memory.sw(address + 64, 2);
        memory.sw(address + 96, 3);
        const first = load(0, 1);
        const other = load(64, 1);
        assert.equal(load(0, 1) === first, true);
        assert.equal(load(64, 1) === other, true);
        load(64, 2);
        const changed = load(0, 1);
        assert.equal(changed[0], 1);
        assert.equal(changed[32], 3);
        assert.equal(first[32], 0);
        assert.equal(load(64, 0) === changed, true);
        memory.sw(address, 4);
        assert.equal(load(0, 1)[0], 4);
        assert.equal(changed[0], 1);
        clut.restore(first);
        assert.equal(load(0, 1)[32], 0);
        assert.equal(first[0], 1);
    });

    it('reuses compatible CLUT snapshots across different load sizes', () => {
        const address = 0x10000;
        const memory = new TestMemory(address + 4096);
        const state = new GpuState(), clut = state.texture.clut;
        const load = (offset: number, blocks: number) => {
            state.data[GpuOpCodes.CLUTADDR] = address + offset;
            clut.load(memory, blocks);
            return clut.snapshot;
        };
        const initial = new Uint8Array(2048);
        initial[1536] = 9;
        clut.restore(initial);
        memory.sw(address, 1);
        memory.sw(address + 1024, 2);
        const small = load(0, 2), large = load(1024, 32);
        assert.ok(load(0, 2) === small);
        assert.ok(load(1024, 32) === large);

        // A larger load can alter the tail of a previously cached short snapshot.
        memory.sw(address + 1024 + 128, 3);
        load(1024, 32);
        const changed = load(0, 2);
        assert.equal(changed[128], 3);
        assert.equal(changed[1536], 9);
        assert.equal(small[128], 0);

        memory.sw(address + 2048 + 1536, 4);
        load(2048, 64);
        const extended = load(0, 2);
        assert.equal(extended[1536], 4);
        assert.equal(changed[1536], 9);
        clut.restore(initial);
        const restored = load(0, 2);
        assert.equal(restored[1536], 9);
        assert.ok(restored !== extended);
    });

    it('loads GE palettes from the bus before and after each CPU cache line is written back', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x1000);
        const {memory: ge} = createSharedMemory(buffer, 0x1000);
        const address = Memory.MAIN_OFFSET + 48;
        const state = new GpuState(), clut = state.texture.clut;
        state.data[GpuOpCodes.CLUTADDR] = address;
        state.data[GpuOpCodes.CLUTADDRUPPER] = 0x080000;
        const load = () => {
            clut.load(ge, 1);
            return clut.snapshot;
        };
        const color = (palette: Uint8Array, byte = 0) =>
            new DataView(palette.buffer, palette.byteOffset).getUint32(byte, true);

        cpu.sw(address | 0x40000000, 0xff102030);
        cpu.sw((address + 16) | 0x40000000, 0xff405060);
        const before = load();
        cpu.sw(address, 0xffa0b0c0);
        cpu.sw(address + 16, 0xffd0e0f0);
        assert.ok(load() === before);
        assert.equal(color(before), 0xff102030);
        assert.equal(color(before, 16), 0xff405060);

        cpu.maintainDataCacheLine(DataCacheOperation.Writeback, address);
        const first = load();
        assert.equal(color(first), 0xffa0b0c0);
        assert.equal(color(first, 16), 0xff405060);
        cpu.maintainDataCacheLine(DataCacheOperation.Writeback, address + 16);
        const second = load();
        assert.equal(color(second), 0xffa0b0c0);
        assert.equal(color(second, 16), 0xffd0e0f0);
        assert.equal(color(first, 16), 0xff405060);
    });

    it('uses the palette loaded for each draw in the same submission', () => {
        const address = 0x10000;
        const memory = new TestMemory(address + 64);
        const state = new GpuState();
        state.data[GpuOpCodes.TEXBUFWIDTH0] = 0x080001;
        state.data[GpuOpCodes.TPSM] = PixelFormat.PALETTE_T8;
        state.data[GpuOpCodes.TEXTUREMAPENABLE] = 1;
        state.data[GpuOpCodes.CLUTADDR] = address;
        state.data[GpuOpCodes.CMODE] = PixelFormat.RGBA_8888 | (0xFF << 8);

        const drawBuffer = new OptimizedDrawBuffer();
        memory.sw(address, 0xFF112233);
        state.texture.clut.load(memory, 1);
        const first = drawBuffer.createBatch(state, PrimitiveType.Points);
        state.texture.clut.load(memory, 1);
        const repeated = drawBuffer.createBatch(state, PrimitiveType.Points);
        memory.sw(address, 0xFF445566);
        state.texture.clut.load(memory, 1);
        const second = drawBuffer.createBatch(state, PrimitiveType.Points);
        memory.sw(address, 0xFF778899);
        state.texture.clut.load(memory, 0);
        const third = drawBuffer.createBatch(state, PrimitiveType.Points);

        const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBuffer, [first, repeated, second, third]);
        new Uint8Array(transfer.buffer)[transfer.batches[0].textureLow] = 0;
        const uploaded: number[] = [];
        const device = {
            createTexture: () => ({createView: () => ({})}),
            queue: {writeTexture(_destination: unknown, pixels: Uint8Array) {
                uploaded.push(new DataView(pixels.buffer, pixels.byteOffset).getUint32(0, true));
            }},
        } as unknown as GPUDevice;
        const params = new DrawParameters();
        const textures = new TextureHandler(device, new GpuStats());
        const checks: number[] = [];
        const views = transfer.batches.map(batch => {
            const before = textures.stats.textureBytesChecked;
            const view = textures.bindTexture(params, state, true, transfer.buffer, batch);
            checks.push(textures.stats.textureBytesChecked - before);
            return view;
        });
        assert.equal(views[0], views[1]);
        assert.ok(views[1] !== views[2]);
        assert.equal(views[2], views[3]);
        assert.equal(transfer.batches[0].clutLow, transfer.batches[1].clutLow);
        assert.equal(checks[1], 0);
        assert.equal(checks[3], 0);
        assert.equal(uploaded.join(','), [0xFF112233, 0xFF445566].join(','));
        // The same offsets in another transfer can contain different indices.
        textures.startFrame();
        new Uint8Array(transfer.buffer)[transfer.batches[3].textureLow] = 1;
        textures.bindTexture(params, state, true, transfer.buffer, transfer.batches[3]);
        assert.equal(uploaded[2], 0xFF000000);
    });

    it('transfers vertex 65535 of a full sprite batch as a 32-bit index', () => {
        const drawBuffer = new OptimizedDrawBuffer();
        drawBuffer.addVerticesIndicesSprite(32768);
        const {buffer, data} = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBuffer, []);
        const indices = new Uint32Array(buffer, data.indices, data.indicesCount);
        assert.equal(indices.length, 98304);
        assert.equal(indices.subarray(-6).join(','), '65535,65532,65534,65535,65534,65533');
    });

    it('expands four-byte sprite vertices aligned to two bytes', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = 0x800000 | NumericEnum.Short;
        const format = new VertexInfo().setState(state);
        const endpoints = new Uint16Array(new ArrayBuffer(10), 2);
        endpoints.set([2, 4, 10, 12]);

        const drawBuffer = new OptimizedDrawBuffer();
        drawBuffer.addVerticesDataSprite(new Uint8Array(endpoints.buffer, 2), 8, 2, format);
        const output = drawBuffer.getData();
        const corners = new Uint16Array(output.buffer, output.byteOffset, output.byteLength / 2);
        assert.equal(corners.join(','), '2,4,10,12,10,4,2,12');
    });

    it('gathers indexed sprite endpoints in draw order and ignores an incomplete pair', () => {
        const state = new GpuState();
        state.data[GpuOpCodes.VERTEXTYPE] = 0x800000 | (NumericEnum.Short << 7);
        const format = new VertexInfo().setState(state);
        const positions = new Int16Array([1, 2, 0, 40, 50, 0, 7, 8, 0]);

        const drawBuffer = new OptimizedDrawBuffer();
        drawBuffer.addIndexedSprites(new Uint8Array(positions.buffer), new Uint16Array([2, 0, 1]), format);
        const output = drawBuffer.getData();
        const corners = new Int16Array(output.buffer, output.byteOffset, output.byteLength / 2);
        assert.equal(corners.join(','), '7,8,0,1,2,0,1,8,0,7,2,0');
        assert.equal(drawBuffer.getIndices().join(','), '3,0,2,3,2,1');
    });

    it('blends morph positions and colors before skinning with the first target’s bone weights', () => {
        const source = new VertexInfo();
        source.weight = NumericEnum.Byte;
        source.position = NumericEnum.Short;
        source.color = ColorEnum.Color5650;
        source.morphingVertexCount = 1;
        source.updateSizeAndPositions();

        const input = new DataView(new ArrayBuffer(source.size * 2));
        input.setUint8(source.weightOffset, 128);
        input.setUint8(source.size + source.weightOffset, 1);
        input.setUint16(source.colorOffset, 31, true);
        input.setUint16(source.size + source.colorOffset, 31 << 11, true);
        input.setInt16(source.positionOffset, -16384, true);
        input.setInt16(source.size + source.positionOffset, 16384, true);

        const state = new GpuState();
        state.data[GpuOpCodes.MORPHWEIGHT0] = MathFloat.reinterpretFloatAsInt(0.25) >>> 8;
        state.data[GpuOpCodes.MORPHWEIGHT0 + 1] = MathFloat.reinterpretFloatAsInt(0.75) >>> 8;
        const vertices = new MorphVertexBuffer();
        const blended = vertices.blend(new Uint8Array(input.buffer), source, state);
        const output = new DataView(blended.buffer, blended.byteOffset, blended.byteLength);
        assert.equal(output.getUint8(vertices.format.weightOffset), 128);
        assert.equal(output.getFloat32(vertices.format.positionOffset, true), 0.25);
        assert.equal(output.getUint32(vertices.format.colorOffset, true), 0xffbf003f);
    });

    it('decodes both selected byte morph targets and retains mixed-weight interpolation', () => {
        const source = new VertexInfo();
        source.texture = source.normal = source.position = NumericEnum.Byte;
        source.color = ColorEnum.Color5650;
        source.morphingVertexCount = 1;
        source.updateSizeAndPositions();

        const stride = source.size * 2;
        const bytes = new Uint8Array(stride * 2 + 1).subarray(1);
        const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let vertex = 0; vertex < 2; vertex++) {
            for (let target = 0; target < 2; target++) {
                const start = vertex * stride + target * source.size;
                const color = target === 0 ? 31 << 11 : 31;
                input.setUint16(start + source.colorOffset, color, true);
                for (let axis = 0; axis < 2; axis++) {
                    input.setUint8(start + source.textureOffset + axis, 255 - vertex * 16 - target * 48 - axis);
                }
                for (let axis = 0; axis < 3; axis++) {
                    input.setInt8(start + source.normalOffset + axis, -128 + vertex * 32 + target * 40 + axis);
                    input.setInt8(start + source.positionOffset + axis, 127 - vertex * 80 - target * 88 - axis);
                }
            }
        }

        const state = new GpuState(), vertices = new MorphVertexBuffer();
        for (const [first, second, color] of [[1, 0, 0xffff0000], [0, 1, 0xff0000ff], [0.25, 0.75, 0xff3f00bf]]) {
            state.data[GpuOpCodes.MORPHWEIGHT0] = MathFloat.reinterpretFloatAsInt(first) >>> 8;
            state.data[GpuOpCodes.MORPHWEIGHT0 + 1] = MathFloat.reinterpretFloatAsInt(second) >>> 8;
            const result = vertices.blend(bytes, source, state);
            const output = new DataView(result.buffer, result.byteOffset, result.byteLength);
            const format = vertices.format;
            for (let vertex = 0; vertex < 2; vertex++) {
                const start = vertex * stride, out = vertex * format.size;
                assert.equal(output.getUint32(out + format.colorOffset, true), color);
                for (let axis = 0; axis < 2; axis++) {
                    const inputOffset = start + source.textureOffset + axis;
                    const expected = first * input.getUint8(inputOffset) + second * input.getUint8(inputOffset + source.size);
                    assert.equal(output.getFloat32(out + format.textureOffset + axis * 4, true), expected / 128);
                }
                for (const [attribute, decoded] of [[source.normalOffset, format.normalOffset], [source.positionOffset, format.positionOffset]]) {
                    for (let axis = 0; axis < 3; axis++) {
                        const inputOffset = start + attribute + axis;
                        const expected = first * input.getInt8(inputOffset) + second * input.getInt8(inputOffset + source.size);
                        assert.equal(output.getFloat32(out + decoded + axis * 4, true), expected / 128);
                    }
                }
            }
        }
    });

    describe('projected sprites', () => {
        const format = new VertexInfo();
        format.texture = NumericEnum.Float;
        format.color = ColorEnum.Color8888;
        format.position = NumericEnum.Float;
        format.updateSizeAndPositions();

        const projection = new Float32Array([
            1, 1, 0, 0,
            -1, 1, 0, 0,
            0, 0, 0.5, 1,
            0, 0, 0, 1,
        ]);
        const viewport = {x: 2048, y: 2048, width: 240, height: -136, offsetX: 1808, offsetY: 1912};

        it('builds screen-aligned corners with the depth and color of the second endpoint', () => {
            const input = new Float32Array([
                0, 0, 0, -0.5, -0.5, 0,
                1, 1, 0, 0.75, 0.25, 1,
            ]);
            const color = 0xff336699;
            new Uint32Array(input.buffer)[8] = color;
            const sprites = new ProjectedSpriteBuffer();
            const vertices = sprites.expand(new Uint8Array(input.buffer), format, projection, viewport);
            const colors = new Uint32Array(vertices.buffer);
            const expected = [
                [0, -1, 0.25, 0, 0],
                [0.25, 0.5, 0.25, 1, 1],
                [0.25, -1, 0.25, 0, 1],
                [0, 0.5, 0.25, 1, 0],
            ];
            const stride = ProjectedSpriteBuffer.stride / 4;
            assert.equal(vertices.length, 4 * stride);
            for (let n = 0; n < expected.length; n++) {
                assert.equal(vertices.subarray(n * stride, n * stride + 5).join(','), expected[n].join(','));
                assert.equal(colors[n * stride + ProjectedSpriteBuffer.colorOffset / 4], color);
            }

            sprites.expand(new Uint8Array(input.buffer), format, projection, {...viewport, height: 136});
            assert.equal(vertices.subarray(2 * stride + 3, 2 * stride + 5).join(','), '1,0');
            assert.equal(vertices.subarray(3 * stride + 3, 3 * stride + 5).join(','), '0,1');
        });

        it('projects unsigned skinning weights without renormalizing them', () => {
            const weighted = new VertexInfo();
            weighted.position = NumericEnum.Float;
            weighted.weight = NumericEnum.Byte;
            weighted.weightCount = 1;
            weighted.updateSizeAndPositions();
            const input = new Uint8Array(2 * weighted.size);
            const view = new DataView(input.buffer);
            for (let i = 0; i < 2; i++) {
                const start = i * weighted.size;
                input.set([102,153], start);
                view.setFloat32(start + weighted.positionOffset, i/4, true);
                view.setFloat32(start + weighted.positionOffset + 4, i/4, true);
            }
            const bone0 = Float32Array.of(1,0,0, 0,1,0, 0,0,1, 0,0,0);
            const bone1 = bone0.slice();
            bone1[9] = 1/4;
            const skinned = new ProjectedSpriteBuffer().expand(input, weighted, projection, viewport, [bone0, bone1]);
            const plain = new VertexInfo();
            plain.position = NumericEnum.Float;
            plain.updateSizeAndPositions();
            const baked = new Uint8Array(Float32Array.of(153/512,0,0, (255+153)/512,255/512,0).buffer);
            const expected = new ProjectedSpriteBuffer().expand(baked, plain, projection, viewport);
            assert.equal(skinned.join(), expected.join());
        });

        it('discards the whole rectangle when either endpoint is behind the camera', () => {
            const input = new Float32Array([
                0, 0, 0, -0.5, -0.5, 0,
                1, 1, 0, 0.75, 0.25, 1,
            ]);
            const sprites = new ProjectedSpriteBuffer();
            const bytes = new Uint8Array(input.buffer);
            sprites.expand(bytes, format, projection, viewport);
            input[5] = -2;
            const vertices = sprites.expand(bytes, format, projection, viewport);
            assert.ok(vertices.every(value => value === 0));
        });
    });

    describe('vertex reading', () => {
		it('should work', () => {
		    /*
            const vertexInfo = new VertexInfo()
            vertexInfo.size = 10
		
			vertexInfo.texture = NumericEnum.Void
			vertexInfo.color = ColorEnum.Void
			vertexInfo.normal = NumericEnum.Void
			vertexInfo.position = NumericEnum.Short
			vertexInfo.weight = NumericEnum.Void
			vertexInfo.index = IndexEnum.Void
			vertexInfo.weightCount = 1
			vertexInfo.morphingVertexCount = 1
			vertexInfo.transform2D = true
            vertexInfo.updateSizeAndPositions()

            const vertexReader = VertexReaderFactory.get(vertexInfo);

            const vi2 = new ArrayBuffer(128);
            const vi8 = new Uint8Array(vi2);
            const vertexInput = new DataView(vi2);
            vertexInput.setInt16(0, 100, true);
            vertexInput.setInt16(2, 200, true);
            vertexInput.setInt16(4, 0, true);

            vertexInput.setInt16(10, 200, true);
            vertexInput.setInt16(12, 300, true);
            vertexInput.setInt16(14, 400, true);

            const vertex1 = new Vertex();
            const vertex2 = new Vertex();

            //console.log(vertexReader.readCode);

            vertexReader.readCount([vertex1, vertex2], 0, vi8, 0, null, null, 2, vertexInfo.hasIndex);

            assert.equal(vertex1.px, 100);
            assert.equal(vertex1.py, 200);
            assert.equal(vertex1.pz, 0);

            assert.equal(vertex2.px, 200);
            assert.equal(vertex2.py, 300);
            assert.equal(vertex2.pz, 400);
		     */
        });
    });
});
