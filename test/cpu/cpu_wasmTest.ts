import {CpuConfig, CpuSpecialAddresses, CpuState, NativeFunction, SyscallManager, VCondition, VFPU_CTRL} from '../../src/core/cpu/cpu_core';
import {supportsWasmSimd, supportsWasmTailCalls, WasmRegionCompiler, type CompiledWasmModule, type WasmCompileRegion,
    type WasmCompilerSettings, type WasmModuleBytes} from '../../src/core/cpu/cpu_wasm_blocks';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Instructions} from '../../src/core/cpu/cpu_instructions';
import {Instruction} from '../../src/core/cpu/cpu_instruction';
import {interpretCpuInstruction} from '../../src/core/cpu/cpu_interpreter';
import {getVectorRegs, VectorSize, vfpuMathBits, VfpuMathOperation, VfpuPackOperation, vfpuTrigBits,
    VfpuTrigOperation} from '../../src/core/cpu/cpu_vfpu';
import {constant, field, Op, section, unsignedLeb} from '../../src/core/cpu/cpu_wasm';
import {connectWasmCompiler, wasmCompilerBuild, type WasmCompilerRequest} from '../../src/emu/wasm_compiler_client';
import {captureRecentWasmResumeProfile, captureSavedWasmResumeProfile, captureWasmFollowup, captureWasmResumeProfile, clearWasmResumeProfile,
    packWasmResumeProfile, portableWasmResumeGamePrefix, readPortableWasmResumeProfile, readWasmFollowupProfile,
    readWasmResumeProfile, replaceWasmResumeProfile,
    unpackWasmResumeProfile} from '../../src/emu/wasm_resume_profiles';
import {allocateWorkerRam, createSharedMemory, Memory, TestMemory, workerVramPages} from '../../src/core/memory';
import {InterruptManager} from '../../src/core/interrupt';
import {PspDisplay} from '../../src/core/display';
import {CpuBreakException, ProgramExitException} from '../../src/global/utils';
import {MathFloat} from '../../src/global/math';
import {KernelClock} from '../../src/hle/manager/kernelclock';
import {assert, describe, it, Object_definePropertyTemporarilly} from '../@microtest';

describe('Wasm integer encoding', () => {
    it('keeps canonical LEB128 bytes at each change in width', () => {
        for (const [value, bytes] of [
            [0, [0x00]], [0x7f, [0x7f]], [0x80, [0x80, 0x01]],
            [0x3fff, [0xff, 0x7f]], [0x4000, [0x80, 0x80, 0x01]],
            [0x1fffff, [0xff, 0xff, 0x7f]], [0x200000, [0x80, 0x80, 0x80, 0x01]],
            [0x0fffffff, [0xff, 0xff, 0xff, 0x7f]], [0x10000000, [0x80, 0x80, 0x80, 0x80, 0x01]],
            [0xffffffff, [0xff, 0xff, 0xff, 0xff, 0x0f]],
        ] as const) {
            assert.equal(unsignedLeb(value).join(), bytes.join());
        }
        for (const [value, bytes] of [
            [-0x80000000, [0x80, 0x80, 0x80, 0x80, 0x78]],
            [-0x8000001, [0xff, 0xff, 0xff, 0xbf, 0x7f]], [-0x8000000, [0x80, 0x80, 0x80, 0x40]],
            [-0x100001, [0xff, 0xff, 0xbf, 0x7f]], [-0x100000, [0x80, 0x80, 0x40]],
            [-0x2001, [0xff, 0xbf, 0x7f]], [-0x2000, [0x80, 0x40]],
            [-0x41, [0xbf, 0x7f]], [-0x40, [0x40]], [-1, [0x7f]],
            [0, [0x00]], [0x3f, [0x3f]], [0x40, [0xc0, 0x00]],
            [0x1fff, [0xff, 0x3f]], [0x2000, [0x80, 0xc0, 0x00]],
            [0xfffff, [0xff, 0xff, 0x3f]], [0x100000, [0x80, 0x80, 0xc0, 0x00]],
            [0x7ffffff, [0xff, 0xff, 0xff, 0x3f]], [0x8000000, [0x80, 0x80, 0x80, 0xc0, 0x00]],
            [0x7fffffff, [0xff, 0xff, 0xff, 0xff, 0x07]],
        ] as const) {
            assert.equal(constant(value).join(), [Op.Const, ...bytes].join());
        }
    });
});

describe('shared worker CPU blocks', () => {
    const entry = Memory.MAIN_OFFSET + 0x4000;
    function setup(words: number[]) {
        const {memory} = createSharedMemory(allocateWorkerRam(true));
        memory.setDataCacheEnabled(false);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig());
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.config.vfpuPrecision = 'fast';
        state.fcr31 = 0;
        state.RA = entry + 0x800;
        words.forEach((word, i) => memory.sw(entry + i * 4, word));
        state.setPC(entry);
        return {state, memory, clock};
    }

    it('compiles representative interpreter instructions at entry points and in delay slots', async () => {
        const {state} = setup([0x03e00008, 0]);
        const instructions = Instructions.instance;
        const encodings: {name: string; word: number; hasDelayedBranch: boolean}[] = [];
        for (const type of instructions.instructions) {
            if (!(`int_${type.name}` in state)) continue;
            const freeBits = ~type.vm.mask;
            const words = new Set<number>();
            // Vary registers and immediates, including the two VFPU size bits
            // when the instruction encoding leaves them available to operands.
            for (const operands of [0, -1, 0x126b1935, 0x0557ae5a]) for (const size of [0, 0x80, 0x8000, 0x8080]) {
                if ((size & freeBits) !== size) continue;
                const word = (type.vm.value & ~(freeBits & 0x8080)) | (operands & freeBits & ~0x8080) | size;
                if (instructions.decodeForExecution(word) === type) words.add(word);
            }
            assert.ok(words.size, `No representative encoding for ${type.name}`);
            for (const word of words) encodings.push({name: type.name, word, hasDelayedBranch: type.hasDelayedBranch});
        }
        state.config.backend = 'wasm';
        let settings!: WasmCompilerSettings;
        state.config.compileWasmRegions = async value => { settings = value; return []; };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const modes = [
            {name: 'shared', settings},
            {name: 'shared without SIMD', settings: {...settings, simd: false}},
            {name: 'observed memory bus', settings: {...settings, shared: false, observesFetches: true,
                link: false, simd: false, scratch: 0, vramPagesOffset: 0, pages: 1}},
        ];
        for (const delaySlot of [false, true]) {
            const samples = delaySlot ? encodings.filter(encoding => !encoding.hasDelayedBranch) : encodings;
            const regions = samples.map(({word}, i) => {
                const start = entry + (i + 1) * 32;
                const words = delaySlot ? Int32Array.of(0x03e00008, word) : Int32Array.of(word, 0x24420001, 0x03e00008, 0);
                return {start, words, entries: [start]};
            });
            const placement = delaySlot ? 'delay slot' : 'entry point';
            for (const mode of modes) {
                const modules = await new WasmRegionCompiler(mode.settings).compile(regions);
                const compiled = new Set(modules.flatMap(module => module.entries));
                for (const [i, {name, word}] of samples.entries()) {
                    const instruction = `${name} 0x${(word >>> 0).toString(16)}`;
                    assert.ok(compiled.has(regions[i].start), `Missing ${mode.name} Wasm entry for ${instruction} at ${placement}`);
                }
            }
        }
    });

    it('decodes an immutable compiler request without mapping its typed instruction words', async () => {
        const {state} = setup([0x03e00008, 0]);
        state.config.backend = 'wasm';
        let settings!: WasmCompilerSettings;
        state.config.compileWasmRegions = async value => { settings = value; return []; };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const words = Int32Array.of(0xacc20000, 0x03e00008, 0); // sw v0, 0(a2); jr ra; nop
        const backward = Int32Array.of(0xacc20000, 0x1480fffe, 0); // sw; bne a0, zero, entry; nop
        const region = {start: entry, words, entries: [entry]};
        const loopingRegion = {...region, words: backward};
        const originalSettings = {...settings, compactWordStores: false};
        const compactCompiler = new WasmRegionCompiler({...settings, compactWordStores: true});
        const compile = async (compiler: WasmRegionCompiler, regions: WasmCompileRegion[]) => {
            const binaries: WasmModuleBytes[] = [];
            await compiler.compile(regions, binary => binaries.push(binary));
            assert.equal(binaries.length, 1);
            assert.equal(binaries[0].entries.join(), String(entry));
            return binaries[0].bytes;
        };
        const originalCompiler = new WasmRegionCompiler(originalSettings);
        const uncompacted = await compile(originalCompiler, [region]);
        const uncompactLoop = await compile(originalCompiler, [loopingRegion]);
        const arrayFrom = Array.from;
        const [compacted, compactLoop] = await Object_definePropertyTemporarilly(Array, 'from', {configurable: true, value: (...args: unknown[]) => {
            assert.ok(args[0] !== words && args[0] !== backward, 'Copied guest words with Array.from');
            return Reflect.apply(arrayFrom, Array, args);
        }}, () => Promise.all([compile(compactCompiler, [region]), compile(compactCompiler, [loopingRegion])]));
        // A backward edge keeps the inline store, while a return-only
        // region uses the smaller call through the memory bus guard.
        assert.ok(compacted.length < uncompacted.length);
        assert.equal(compactLoop.join(), uncompactLoop.join());
        assert.equal((await compile(compactCompiler, [region])).join(), compacted.join());
    });

    it('stops emitting a cancelled Wasm request and compiles the replacement', async () => {
        const {state} = setup([0x03e00008, 0]);
        state.config.backend = 'wasm';
        let settings!: WasmCompilerSettings;
        state.config.compileWasmRegions = async value => { settings = value; return []; };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const compiler = new WasmRegionCompiler(settings);
        const cancelled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
        // Distinct PCs with the same table slot force each region into its own module.
        const regions = Array.from({length: 4}, (_, index) => {
            const start = entry + index * 0x400000;
            return {start, entries: [start], words: Int32Array.of(0x03e00008, 0)};
        });
        const emitted: number[] = [];
        const obsolete = await compiler.compile(regions, ({entries}) => {
            emitted.push(...entries);
            if (emitted.length === 2) Atomics.store(cancelled, 0, 1);
        }, cancelled);
        assert.equal(emitted.join(), regions.slice(0, 2).map(region => region.start).join());
        assert.equal(obsolete.length, 0);

        const replacement = await compiler.compile(regions.slice(3));
        assert.equal(replacement.length, 1);
        assert.equal(replacement[0].entries[0], regions[3].start);
    });

    it('reuses integer bodies on V8 and checks the full instruction on a collision', async () => {
        const increment = 0x2442021c, collision = 0x24420804; // addiu v0, v0, imm
        const words = [increment, increment, collision, increment, 0x03e00008, increment];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        let immediateReads = 0;
        let settings!: WasmCompilerSettings;
        const immediate = Object.getOwnPropertyDescriptor(Instruction.prototype, 'imm16')!.get!;
        const descriptor = {configurable: true, get(this: Instruction) {
            if (this.IDATA === increment) immediateReads++;
            return immediate.call(this);
        }};
        const binaries: Uint8Array[] = [];
        state.config.compileWasmRegions = (config, regions) => {
            settings = config;
            return Object_definePropertyTemporarilly(Instruction.prototype, 'imm16', descriptor,
                () => new WasmRegionCompiler(config).compile(regions, ({bytes}) => binaries.push(bytes)));
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.equal(immediateReads, 2);
        assert.ok(blocks.execute(state, 6));
        assert.equal(state.V0, 4 * 0x21c + 0x804);
        assert.equal(state.PC, state.RA);

        const region = {start: entry, words: Int32Array.from(words), entries: [entry]};
        for (const [userAgent, reads] of [
            ['Mozilla/5.0 AppleWebKit/537.36 HeadlessChrome/159.0.0.0 Safari/537.36', 2],
            ['Mozilla/5.0 AppleWebKit/620.1 Safari/620.1', 4],
        ] as const) {
            const compiler = Object_definePropertyTemporarilly(globalThis, 'process', {configurable: true, value: undefined},
                () => Object_definePropertyTemporarilly(globalThis, 'navigator', {configurable: true, value: {userAgent}},
                    () => new WasmRegionCompiler(settings)));
            immediateReads = 0;
            const equivalent: Uint8Array[] = [];
            await Object_definePropertyTemporarilly(Instruction.prototype, 'imm16', descriptor,
                () => compiler.compile([region], ({bytes}) => equivalent.push(bytes)));
            assert.equal(immediateReads, reads);
            assert.equal(equivalent[0].join(), binaries[0].join());
        }
    });

    it('links dense region requests in modules of up to 256 entries', async () => {
        const {state, memory} = setup([]);
        const regions = Array.from({length: 24}, (_, regionIndex) => {
            const start = entry + regionIndex * 0x100;
            const entries = Array.from({length: 12}, (_, index) => start + index * 8);
            const words = Int32Array.from(entries.flatMap((_, index) => [
                0x03e00008, 0x24020000 | (regionIndex * entries.length + index), // jr ra; addiu v0, zero, value
            ]));
            words.forEach((word, index) => memory.sw(start + index * 4, word));
            return {start, words, entries};
        });
        state.config.backend = 'wasm';
        let compiled!: Promise<CompiledWasmModule[]>;
        state.config.compileWasmRegions = (settings, regions) => {
            compiled = new WasmRegionCompiler(settings).compile(regions);
            return compiled;
        };
        const activate = state.icache.prepareWasmResume([regions], new AbortController().signal)!;
        const modules = await compiled;
        assert.equal(modules.map(module => module.entries.length).join(), '256,32');
        activate();

        const blocks = state.icache.blocks!;
        state.RA = entry + 0x2000;
        for (const [result, pc] of regions.flatMap(region => region.entries).entries()) {
            state.setPC(pc);
            assert.ok(blocks.execute(state, 2));
            assert.equal(state.V0, result);
            assert.equal(state.PC, state.RA);
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('shares a straight-line suffix between Wasm entries without skipping guest cycles', async () => {
        const increment = 0x24420001; // addiu v0, v0, 1
        const join = entry + 10 * 4;
        const words = [0x10800009, increment, // beq a0, zero, join and its delay slot
            ...Array<number>(16).fill(increment), 0x03e00008, increment];
        const {state, clock} = setup(words);
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        state.setGPR(4, 1);
        assert.ok(blocks.execute(state, 10));
        assert.equal(state.PC, join);
        assert.equal(state.V0, 9);
        assert.equal(clock.microseconds, 10 / 222);
        assert.ok(blocks.execute(state, 10));
        assert.equal(state.PC, state.RA);
        assert.equal(state.V0, 18);

        state.setPC(entry);
        state.setGPR(4, 0);
        state.V0 = 0;
        assert.ok(blocks.execute(state, 12));
        assert.equal(state.PC, state.RA);
        assert.equal(state.V0, 10);
        assert.equal(clock.microseconds, 32 / 222);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('coalesces Wasm instruction fetches on a line and refetches after CACHE', async () => {
        const increment = 0x24420001; // addiu v0, v0, 1
        const words = [...Array<number>(8).fill(increment), 0xbc880000, // cache 8, 0(a0)
            ...Array<number>(8).fill(increment), 0x03e00008, increment]; // jr ra and its delay slot
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
        const tags = memory.instructionCacheTags!;
        tags.observe();
        state.icache.syncFetchObservation();
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const fetches: number[] = [];
        const observeFetch = state.observeInstructionFetch.bind(state);
        state.observeInstructionFetch = address => { fetches.push(address); observeFetch(address); };
        state.setGPR(4, entry + 128);
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, entry + 36);
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.V0, 17);
        assert.equal(state.PC, state.RA);
        assert.equal(fetches.join(), [entry, entry + 36, entry + 64, entry + 72].join());
        assert.ok(tags.hasLine(entry));
        assert.ok(tags.hasLine(entry + 64));
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('refetches rewritten instructions when CACHE invalidates an executing Wasm block', async () => {
        const {state, memory} = setup([]);
        const cache = 0xbc880000; // cache 8, 0(a0)
        const indexInvalidate = 0xbc840000; // cache 4, 0(a0)
        const stop = 0x03e00008; // jr ra
        const branch = entry + 64;
        const indexed = entry + 128;
        const cases = [
            {pc: entry, words: [cache, 0x24020001, stop, 0], modified: entry + 4},
            // beq zero, zero, +1; the target is linked in the same Wasm module.
            {pc: branch, words: [0x10000001, cache, 0x24020001, stop, 0], modified: branch + 8},
            {pc: indexed, words: [indexInvalidate, 0x24020001, stop, 0], modified: indexed + 4},
        ];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        const blocks = state.icache.prepareWasmBlocks()!;
        for (const {pc, words} of cases) {
            words.forEach((word, i) => memory.sw(pc + i * 4, word));
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();
        memory.instructionCacheTags!.fill(indexed);

        const observed: number[] = [];
        for (const {pc, modified} of cases) {
            state.V0 = 0;
            state.setGPR(4, modified);
            memory.sw(modified, 0x24020008); // addiu v0, zero, 8
            state.setPC(pc);
            CpuExecutor.executeAtPC(state);
            observed.push(state.V0);
        }
        assert.equal(observed.join(), '8,8,8');
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('compiles guest code in RAM aliases and invalidates each view of rewritten code', async () => {
        const callee = entry + 0x300;
        const {state, memory} = setup([0x0c000000 | (callee >>> 2), 0, 0x01000008, 0]); // jal callee; nop; jr t0; nop
        memory.sw(callee, 0x24020007); // addiu v0, zero, 7
        memory.sw(callee + 4, 0x01000008); // jr t0
        memory.sw(callee + 8, 0);
        state.setGPR(8, CpuSpecialAddresses.EXIT_INTERRUPT);
        const resumeCompiles: Promise<CompiledWasmModule[]>[] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions, options) => {
            const result = new WasmRegionCompiler(settings).compile(regions);
            if (options?.optional) resumeCompiles.push(result);
            return result;
        };
        const tags = memory.instructionCacheTags!;
        tags.observe();
        const cache = state.icache;
        cache.syncFetchObservation();
        const blocks = cache.prepareWasmBlocks()!;
        const aliases = [0, 0x40000000, 0x80000000, 0xc0000000];
        for (const alias of aliases) {
            state.setPC(entry + alias);
            CpuExecutor.executeAtPC(state);
            assert.equal(state.V0, 7);
        }
        await blocks.flush();
        for (const alias of aliases) {
            state.setPC(entry + alias);
            assert.ok(blocks.execute(state, 2), `Missing compiled alias 0x${alias.toString(16)}`);
            assert.equal(state.PC >>> 0, callee + alias);
            assert.equal(state.RA >>> 0, entry + alias + 8);
            assert.ok(blocks.execute(state, 3));
            assert.equal(state.V0, 7);
        }
        assert.ok(tags.hasLine(entry + 0x80000000));
        assert.ok(!tags.hasLine(entry + 0xc0000000));

        const regions = aliases.map(alias => cache.getWasmResumeRegion(callee + alias, blocks)!);
        const packed = packWasmResumeProfile([regions])!;
        const profile = unpackWasmResumeProfile(packed, 0, packed.byteLength)!;
        assert.equal(profile[0].map(({start}) => start).join(), aliases.map(alias => callee + alias).join());
        cache.invalidateAll();
        const activate = cache.prepareWasmResume(profile, new AbortController().signal)!;
        await Promise.all(resumeCompiles);
        activate();
        for (const alias of aliases) {
            state.setPC(callee + alias);
            assert.ok(blocks.execute(state, 3), `Missing restored alias 0x${alias.toString(16)}`);
            assert.equal(state.V0, 7);
        }

        memory.sw(callee, 0x24020009);
        cache.invalidateLine(callee);
        for (const alias of aliases) {
            state.setPC(callee + alias);
            assert.ok(!blocks.execute(state, 3));
            CpuExecutor.executeAtPC(state);
            assert.equal(state.V0, 9);
        }
        await blocks.flush();
        cache.invalidateRange(callee + 0xc0000000, callee + 0xc0000004);
        for (const alias of aliases) assert.ok(!blocks.hasPendingOrCompiledEntry(callee + alias));
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('packs four adjacent integer and FPU loads into SIMD memory operations', async () => {
        if (!supportsWasmSimd()) return;
        const integerLoads = Array.from({length: 4}, (_, lane) => 0x8d680000 | (lane << 16) | (lane * 4));
        const floatLoads = Array.from({length: 4}, (_, lane) => 0xc5800000 | (lane << 16) | ((lane * 4 - 16) & 0xffff));
        const words = [...integerLoads, ...floatLoads, 0x03e00008, 0];
        const {state, memory, clock} = setup(words);
        const data = entry + 0x1000;
        const integer = Int32Array.of(0x80000000, 0x10203040, 0x0080ff33, 0xa30201ff);
        const float = Int32Array.of(0xff800000, 0x7f800123, 0x80000000, 0x00000001);
        integer.forEach((value, lane) => memory.sw(data + lane * 4, value));
        float.forEach((value, lane) => memory.sw(data + 32 + lane * 4, value));
        // The last integer load replaces its own base register. The word
        // loads still round the address down in the uncached alias.
        state.setGPR(11, (data | 0x40000000) + 3);
        state.setGPR(12, data + 48);

        let simdBytes = 0, scalarBytes = 0;
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = async (settings, regions) => {
            await new WasmRegionCompiler({...settings, simd: false}).compile(regions, ({bytes}) => scalarBytes += bytes.length);
            return new WasmRegionCompiler(settings).compile(regions, ({bytes}) => simdBytes += bytes.length);
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(simdBytes > 0 && simdBytes < scalarBytes);
        assert.equal(blocks.execute(state, words.length - 1), false);
        assert.ok(blocks.execute(state, words.length));
        assert.equal(integer.map((_, lane) => state.getGPR(8 + lane)).join(), integer.join());
        assert.equal(state.fpr_i.slice(0, 4).join(), float.join());
        assert.equal(state.PC, state.RA);
        assert.equal(clock.microseconds, words.length / 222);
    });

    it('packs adjacent integer and FPU stores in either direction while preserving bus order', async () => {
        if (!supportsWasmSimd()) return;
        const integer = Int32Array.of(0x80000000, 0x10203040, 0x0080ff33, 0xa30201ff);
        const float = Int32Array.of(0xff800000, 0x7f800123, 0x80000000, 0x00000001);
        const device = 0x10000000;
        for (const lanes of [[0, 1, 2, 3], [3, 2, 1, 0]]) {
            const integerStores = lanes.map(lane => 0xac880000 | (lane << 16) | (lane * 4));
            const floatStores = lanes.map(lane => 0xe4800010 | (lane << 16) | (lane * 4));
            const zeroStores = lanes.map(lane => 0xac800020 | (lane << 16) | (lane * 4));
            const words = [...integerStores, ...floatStores, ...zeroStores, 0x03e00008, 0];
            const {state, memory, clock} = setup(words);
            const data = entry + 0x1000;
            integer.forEach((value, lane) => state.setGPR(8 + lane, value));
            float.forEach((value, lane) => state.fpr_i[lane] = value);
            state.setGPR(2, 0x1234);
            state.setGPR(3, 0xabcd);
            const expected = [...integer, ...float, 0, 0, 0x1234, 0xabcd];

            let simdBytes = 0, scalarBytes = 0;
            state.config.backend = 'wasm';
            state.config.compileWasmRegions = async (settings, regions) => {
                await new WasmRegionCompiler({...settings, simd: false}).compile(regions, ({bytes}) => scalarBytes += bytes.length);
                return new WasmRegionCompiler(settings).compile(regions, ({bytes}) => simdBytes += bytes.length);
            };
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            assert.ok(simdBytes > 0 && simdBytes < scalarBytes);
            assert.equal(blocks.execute(state, words.length - 1), false);

            for (const address of [data | 0x40000000, Memory.SCRATCHPAD_OFFSET + 16]) {
                state.setPC(entry);
                state.setGPR(4, address + 3);
                assert.ok(blocks.execute(state, words.length));
                assert.equal(expected.map((_, lane) => memory.lw(address + lane * 4) | 0).join(), expected.join());
                assert.equal(state.PC, state.RA);
            }
            const writes: [number, number][] = [];
            memory.wordMmio = {readWord: () => undefined, writeWord: (address, value) => {
                writes.push([address, value | 0]);
                return true;
            }};
            state.setPC(entry);
            state.setGPR(4, device);
            assert.ok(blocks.execute(state, words.length));
            const guestOrder = [0, 4, 8].flatMap(base => lanes.map(lane => base + lane));
            assert.equal(writes.join(), guestOrder.map(lane => [device + lane * 4, expected[lane]]).join());
            assert.equal(clock.microseconds, words.length * 3 / 222);
            assert.equal(state.config.compilation.javascript.count, 0);
        }
    });

    it('keeps scalar RAM calculations in Wasm locals and publishes the register bits on exit', async () => {
        const load = (ft: number, rs: number, offset: number) => 0xc4000000 | rs << 21 | ft << 16 | offset;
        const store = (ft: number, rs: number, offset: number) => 0xe4000000 | rs << 21 | ft << 16 | offset;
        const scalar = (op: number, fd: number, fs: number, ft: number) => 0x46000000 | ft << 16 | fs << 11 | fd << 6 | op;
        const words = [load(0, 4, 0), load(1, 5, 0), scalar(2, 2, 0, 1), store(2, 4, 4),
            load(3, 5, 4), scalar(0, 2, 2, 3), load(4, 4, 4), scalar(1, 5, 4, 2), store(5, 5, 8),
            0x44061000, // mfc1 a2, f2
            0x03e00008, 0];
        const {state, memory, clock} = setup(words);
        const data = entry + 0x1000, other = data + 32;
        state.config.backend = 'wasm';
        let declaredScalarLocals = false;
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler({...settings, simd: false})
            .compile(regions, ({bytes}) => {
                // A function that uses the fast path declares two address
                // locals, the integer FPU bit locals and the usual F64 locals.
                const locals = [3, 2, 0x7f, 32, 0x7f, 2, 0x7c];
                declaredScalarLocals ||= bytes.some((_, index) => locals.every((byte, i) => byte === bytes[index + i]));
            });
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(declaredScalarLocals);
        assert.equal(blocks.execute(state, words.length - 1), false);

        const reset = (address: number, fcr31: number) => {
            state.setPC(entry);
            state.fcr31 = fcr31;
            state.setGPR(4, data | 0x40000000);
            state.setGPR(5, address);
            state.fpr_i.fill(0x7f812345);
            memory.sw(data, 0x3f800001);
            memory.sw(data + 4, 0x80000000);
            memory.sw(address, 0x3f800001);
            memory.sw(address + 4, 0x00800000);
            memory.sw(address + 8, 0xdeadbeef);
        };
        const values = (address: number) => [state.fcr31, state.PC, state.getGPR(6),
            memory.lw(data + 4), memory.lw(address + 8), ...state.fpr_i].join();
        // The FPU mode and the scratchpad source independently require the
        // ordinary instruction path. The alias uses the fast RAM path.
        for (const [address, fcr31] of [[other, 0], [other, 0x01810041], [Memory.SCRATCHPAD_OFFSET + 16, 0]]) {
            reset(address, fcr31);
            for (const _ of words) interpretCpuInstruction(state);
            // Fast scalar Wasm leaves the exception flags unchanged.
            if (fcr31 === 0) state.fcr31 = 0;
            const expected = values(address);
            reset(address, fcr31);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(values(address), expected);
        }
        assert.equal(clock.microseconds, words.length * 3 / 222);
    });

    it('updates scalar FPU exception bits in Wasm for normal results and exact zeros', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const opcodes = [0, 1, 2, 3];
        const inputs = [
            [[0x3f800000, 0x00800000], [0x40000000, 0x40000000], [0x80000000, 0x80000000]],
            [[0x3f800000, 0x00800000], [0x40000000, 0x3f800000], [0x3f800000, 0x3f800000]],
            [[0x3f800001, 0x3f800001], [0x40000000, 0x40000000], [0x80000000, 0x3f800000]],
            [[0x3f800000, 0x40400000], [0x40000000, 0x40000000], [0x3f800000, 0xff800000]],
        ];
        for (const op of opcodes) {
            const pc = entry + op * 16;
            memory.sw(pc, 0x46031080 | op); // add/sub/mul/div.s f2, f2, f3
            memory.sw(pc + 4, 0x03e00008);
            memory.sw(pc + 8, 0);
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();
        let hostCalls = 0;
        const fpu = state.fpuAdd, multiply = state.fpuMul, divide = state.fpuDiv;
        state.fpuAdd = function (...args) { hostCalls++; return fpu.apply(this, args); };
        state.fpuMul = function (...args) { hostCalls++; return multiply.apply(this, args); };
        state.fpuDiv = function (...args) { hostCalls++; return divide.apply(this, args); };
        for (const op of opcodes) for (const operand of inputs[op]) for (const enabled of [0, 0x80]) {
            const pc = entry + op * 16;
            const reset = () => {
                state.setPC(pc);
                state.fcr31 = 0x01810040 | enabled; // FS, CC, a prior cause and sticky flag.
                state.fpr_i[2] = operand[0];
                state.fpr_i[3] = operand[1];
            };
            reset();
            interpretCpuInstruction(state);
            const expected = [state.fpr_i[2], state.fcr31];
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, 3));
            assert.equal([state.fpr_i[2], state.fcr31].join(), expected.join());
            assert.equal(hostCalls, 0);
        }
    });

    it('synchronizes scalar FPU exceptions across native operations and host fallbacks', async () => {
        const {state} = setup([
            0x46031100, // add.s f4, f2, f3 (inexact)
            0x46001143, // div.s f5, f2, f0 (division by zero)
            0x460011a4, // cvt.w.s f6, f2 (exact)
            0x03e00008, // jr ra
            0x460211c0, // add.s f7, f2, f2 (exact)
        ]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const reset = () => {
            state.setPC(entry);
            state.fcr31 = 0x01810040;
            state.fpr[0] = 0;
            state.fpr[2] = 1;
            state.fpr_i[3] = 0x00800000;
        };
        const result = () => [state.fcr31, state.PC, ...state.fpr_i.slice(4, 8)].join();
        reset();
        for (let i = 0; i < 5; i++) interpretCpuInstruction(state);
        const expected = result();
        reset();
        assert.ok(blocks.execute(state, 5));
        assert.equal(result(), expected);
    });

    it('synchronizes scalar FPU control transfers inside Wasm and across a linked delay slot', async () => {
        const words = [
            0x46021032, // c.eq.s f2, f2
            0x4446f800, // cfc1 a2, fcr31
            0x46001103, // div.s f4, f2, f0
            0x4447f800, // cfc1 a3, fcr31
            0x44c4f800, // ctc1 a0, fcr31
            0x46031140, // add.s f5, f2, f3
            0x4442f800, // cfc1 v0, fcr31
            0x08000000 | ((entry + 36) >>> 2), // j to the next block
            0x44c5f800, // ctc1 a1, fcr31
            0x46001183, // div.s f6, f2, f0
            0x4443f800, // cfc1 v1, fcr31
            0x03e00008, // jr ra
            0x4448f800, // cfc1 t0, fcr31
        ];
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        const reset = () => {
            state.setPC(entry);
            state.fcr31 = 0x01000000;
            state.fpr[0] = 0;
            state.fpr[2] = 1;
            state.fpr_i[3] = 0x33800000; // Half an ULP at 1.
            state.setGPR(4, 0x00800002); // Round upward and set the condition bit.
            state.setGPR(5, 0x01000000); // Round to nearest with flush to zero.
        };
        const result = () => [state.fcr31, state.PC, state.V0, state.getGPR(3), state.getGPR(6),
            state.getGPR(7), state.getGPR(8), ...state.fpr_i.slice(4, 7)].join();
        for (const dataCache of [false, true]) {
            memory.setDataCacheEnabled(dataCache);
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            reset();
            for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
            assert.equal(state.fpr_i[5], 0x3f800001);
            const expected = result();
            reset();
            assert.ok(blocks.execute(state, words.length));
            assert.equal(result(), expected);
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('compiles each fixed scalar rounding instruction independently of FCR31 rounding mode', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        for (let mode = 0; mode < 4; mode++) {
            const pc = entry + mode * 16;
            memory.sw(pc, 0x4600108c | mode); // round/trunc/ceil/floor.w.s f2, f2
            memory.sw(pc + 4, 0x03e00008);
            memory.sw(pc + 8, 0);
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();
        let hostCalls = 0;
        const convert = state.fpuFloatToInt;
        state.fpuFloatToInt = function (...args) { hostCalls++; return convert.apply(this, args); };
        const inputs = [2.5, 3.5, -2.5, -3.5, 0, -0, 2 ** -149, -(2 ** -149), Infinity, -Infinity, NaN,
            0x7fffff80, 0x80000000, -0x80000000, -0x80000100];
        for (let mode = 0; mode < 4; mode++) {
            const pc = entry + mode * 16;
            for (const control of [0, 0x010008c0, 0x00802043]) for (const input of inputs) {
                const reset = () => {
                    state.setPC(pc);
                    state.fpr[2] = input;
                    state.fcr31 = control;
                };
                reset();
                interpretCpuInstruction(state);
                const expected = [state.fpr_i[2], state.fcr31].join();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, 3));
                assert.equal([state.fpr_i[2], state.fcr31].join(), expected);
                assert.equal(state.PC, state.RA);
                assert.equal(hostCalls, 0);
            }
        }
    });

    it('converts scalar integers and floats with live FCR31 modes across a delay slot', async () => {
        const words = [
            0x44c4f800, // ctc1 a0, fcr31
            0x468010a0, // cvt.s.w f2, f2
            0x4446f800, // cfc1 a2, fcr31
            0x03e00008, // jr ra
            0x460010e4, // cvt.w.s f3, f2
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        let hostCalls = 0;
        const toFloat = state.fpuIntToFloat, toInt = state.fpuFloatToInt;
        state.fpuIntToFloat = function (...args) { hostCalls++; return toFloat.apply(this, args); };
        state.fpuFloatToInt = function (...args) { hostCalls++; return toInt.apply(this, args); };
        const result = () => [state.fpr_i[2], state.fpr_i[3], state.fcr31, state.getGPR(6), state.PC].join();
        for (const flags of [0, 0x01000040, 0x008008c0]) for (const mode of [0, 1, 2, 3]) {
            for (const input of [0, -1, 0x01000001, -0x01000001, 0x7fffffff, -0x80000000]) {
                const reset = () => {
                    state.setPC(entry);
                    state.fpr_i[2] = input;
                    state.setGPR(4, flags | mode);
                };
                reset();
                for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
                const expected = result();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, words.length));
                assert.equal(result(), expected);
                assert.equal(hostCalls, mode ? 2 : 0);
            }
        }
    });

    for (const shared of [true, false]) it(`selects the Wasm compiler after switching a live ${shared ? 'shared' : 'local'} CPU`, async () => {
        const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0x10000);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig());
        Object.defineProperty(state, 'kernelClock', {value: new KernelClock(() => {})});
        state.config.vfpuPrecision = 'fast';
        memory.setDataCacheEnabled(false);
        memory.sw(entry + 4, 0x03e00008);
        state.setPC(entry);
        const syscall = state.syscallManager.register(Object.assign(new NativeFunction(), {
            call: () => { state.V0++; },
        }));
        memory.sw(entry, (syscall << 6) | 12);
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        let requested = 0;
        state.config.compileWasmRegions = (settings, regions) => {
            requested += regions.length;
            return new WasmRegionCompiler(settings).compile(regions);
        };

        CpuExecutor.executeAtPC(state);
        const hybrid = state.icache.blocks;
        assert.equal(!!hybrid, shared);
        assert.ok(!hybrid?.usesCompilerWorker);
        assert.equal(state.V0, 1);
        const javascriptCompilations = state.config.compilation.javascript.count;

        state.config.backend = 'wasm';
        state.setPC(entry);
        CpuExecutor.executeAtPC(state);
        const wasm = state.icache.blocks!;
        assert.notEqual(wasm, hybrid);
        assert.ok(wasm?.usesCompilerWorker);
        assert.equal(wasm.usesMemoryBus, !shared);
        assert.equal(state.V0, 2);
        await wasm.flush();
        assert.ok(requested > 0);
        state.setPC(entry);
        assert.ok(wasm.execute(state, 16));
        assert.equal(state.V0, 3);
        assert.equal(state.config.compilation.javascript.count, javascriptCompilations);

        state.config.backend = 'javascript';
        state.setPC(entry);
        if (shared) CpuExecutor.executeAtPC(state);
        else CpuExecutor.executeAtPCAsync(state);
        assert.notEqual(state.icache.blocks, wasm);
        assert.equal(state.V0, 4);
        assert.ok(!state.icache.blocks?.usesCompilerWorker);
    });

    it('dispatches Wasm and unsupported instructions without generating JavaScript regions', async () => {
        const {state, memory} = setup([
            0x3c02f000, // lui v0, 0xf000
            0x7002003d, // mfdr reaches the interpreter's unimplemented-instruction handler
            0x00401817, // clo v1, v0
            0x03e00008, // jr ra
            0x24630001, // addiu v1, v1, 1
        ]);
        state.config.backend = 'wasm';
        let unsupportedCalls = 0;
        state.int_unknown = function (name) {
            assert.equal(name, 'int_mfdr');
            unsupportedCalls++;
            this.advance_pc();
        };
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        state.nPC = entry + 0x400; // A prior JavaScript dispatch saved only PC.
        const run = (expected = 5) => {
            const before = unsupportedCalls;
            CpuExecutor.executeAtPC(state);
            assert.equal(state.getGPR(3), expected);
            assert.equal(unsupportedCalls, before + 1);
            assert.equal(state.config.compilation.javascript.count, 0);
        };
        run();
        await state.icache.blocks!.flush();
        state.setPC(entry);
        state.setGPR(3, 0);
        assert.ok(state.icache.blocks!.execute(state, 1));
        assert.equal(state.PC, entry + 4);
        assert.equal(state.nPC, entry + 8);
        run();

        memory.sw(entry, 0x3c02ffe0); // lui v0, 0xffe0
        state.icache.invalidateLine(entry);
        state.setPC(entry);
        assert.equal(state.icache.blocks!.execute(state, 1), false);
        run(12);
    });

    it('reaches the host debugger from Wasm with the guest PC and delay slot target', async () => {
        const {state, clock, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const dbreak = 0x7000003f;
        const likely = entry + 32, indirect = entry + 64, cop1Likely = entry + 96;
        const loadValue = 0x2402002a; // addiu v0, zero, 42
        const branchLikely = 0x50800002; // beql a0, zero, +2
        const jumpRegister = 0x03e00008; // jr ra
        const floatLikely = 0x45030002; // bc1tl +2
        for (const [pc, first] of [[entry, loadValue], [likely, branchLikely], [indirect, jumpRegister], [cop1Likely, floatLikely]]) {
            memory.sw(pc, first);
            memory.sw(pc + 4, dbreak);
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();

        const points: number[][] = [];
        const debug = state.int_dbreak;
        let started = 0;
        state.int_dbreak = function () {
            points.push([this.PC, this.nPC, this.IDATA, this.V0, Math.round((clock.microseconds - started) * 222)]);
            debug.call(this);
        };
        const scenarios = [[entry, 0, 2], [likely, 0, 2], [likely, 1, 1], [indirect, 0, 2], [cop1Likely, 0, 2], [cop1Likely, 1, 1]];
        for (const [pc, a0, cycles] of scenarios) {
            const reset = () => {
                state.setPC(pc);
                state.RA = entry + 128;
                state.V0 = 0;
                state.setGPR(4, a0);
                state.fcr31_cc = a0 === 0;
                points.length = 0;
                started = clock.microseconds;
            };
            const result = () => JSON.stringify([state.PC, state.nPC, state.V0, points,
                Math.round((clock.microseconds - started) * 222)]);
            reset();
            for (let i = 0; i < cycles; i++) {
                interpretCpuInstruction(state);
                clock.advance(1);
            }
            const expected = result();
            reset();
            assert.ok(blocks.execute(state, 2));
            assert.equal(result(), expected);
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    for (const shared of [true, false]) {
        it(`keeps COP0 and interrupt register transfers inside ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const interruptManager = new InterruptManager();
            const config = new CpuConfig();
            config.backend = 'wasm';
            const state = new CpuState(memory, new SyscallManager({interruptManager}), config);
            const words = [
                0x70020024, // mfic v0
                0x70040026, // mtic a0
                0x70030024, // mfic v1
                0x40856000, // mtc0 a1, $12
                0x40086000, // mfc0 t0, $12
                0x40c56000, // ctc0 a1, $12
                0x40806000, // mtc0 zero, $12
                0x40096000, // mfc0 t1, $12
                0x404a6000, // cfc0 t2, $12
                0x7ca54058, // special3_nop
                0x70000024, // mfic zero
                0x03e00008, // jr ra
                0x70060026, // mtic a2 in the delay slot
            ];
            state.RA = entry + 0x800;
            state.setPC(entry);
            state.setGPR(4, 2);
            state.setGPR(5, 0x89abcdef);
            state.setGPR(6, 3);
            words.forEach((word, i) => memory.sw(entry + i * 4, word));
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            assert.equal(blocks.execute(state, words.length), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(0), 0);
            assert.equal(state.getGPR(2), 1);
            assert.equal(state.getGPR(3), 0);
            assert.equal(state.getGPR(8) >>> 0, 0x89abcdef);
            assert.equal(state.getGPR(9), 0);
            assert.equal(state.getGPR(10) >>> 0, 0x89abcdef);
            assert.equal(interruptManager.enabled, true);
            const instructions = Instructions.instance.instructionTypeListByName;
            assert.ok(instructions.mfic.match(words[0]));
            assert.ok(instructions.mtic.match(words[1]));
        });

        it(`samples COP0 counters at the guest instruction in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            const state = new CpuState(memory, new SyscallManager({}), config);
            let clock = new KernelClock(() => {});
            Object.defineProperty(state, 'kernelClock', {get: () => clock});
            const words = [
                0x10000001, // beq zero, zero, read_count
                0x24080001, // addiu t0, zero, 1 in the linked branch's delay slot
                0x40024800, // mfc0 v0, Count
                0x40864800, // mtc0 a2, Count
                0x04830001, // bgezl a0, next
                0x40875800, // mtc0 a3, Compare in the taken delay slot
                0x40035800, // mfc0 v1, Compare
                0x03e00008, // jr ra
                0x40094800, // mfc0 t1, Count in the return delay slot
            ];
            words.forEach((word, i) => memory.sw(entry + i * 4, word));
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();

            const reset = (condition: number) => {
                clock = new KernelClock(() => {});
                clock.writeCpuCount(0x1000);
                clock.writeCpuCompare(0x70000000);
                state.setPC(entry);
                state.RA = entry + 0x800;
                state.setGPR(4, condition);
                state.setGPR(6, 0xfffffff0);
                state.setGPR(7, 0x76543210);
                for (const register of [2, 3, 8, 9]) state.setGPR(register, 0);
            };
            const result = () => [
                state.getGPR(2), state.getGPR(3), state.getGPR(8), state.getGPR(9),
                state.PC, state.nPC, clock.readCpuCount(), clock.readCpuCompare(), clock.microseconds,
            ].join();
            for (const condition of [-1, 0]) {
                reset(condition);
                for (let i = 0; i < words.length && state.PC !== state.RA; i++) {
                    interpretCpuInstruction(state);
                    state.checkCycles(1);
                }
                assert.equal(state.PC, state.RA);
                const expected = result();
                assert.equal(state.getGPR(2), 0x1001);
                assert.equal(state.getGPR(3), condition < 0 ? 0x70000000 : 0x76543210);

                reset(condition);
                assert.equal(blocks.execute(state, 1), false);
                assert.equal(state.PC, entry);
                for (let i = 0; i < words.length && state.PC !== state.RA; i++) {
                    assert.equal(blocks.execute(state, words.length), true);
                }
                assert.equal(result(), expected);
            }
            reset(0);
            state.executionDeadline = Number.MAX_VALUE;
            let fired = false;
            clock.schedule(words.length / 222, () => { fired = true; });
            const yielded = await assert.catchExceptionAsync(() => blocks.execute(state, clock));
            assert.ok(CpuBreakException.is(yielded));
            assert.equal(state.PC, state.RA);
            assert.equal(clock.cyclesUntilDeadline, 0);
            assert.equal(fired, false);
            assert.equal(clock.runDue(), true);
            assert.equal(fired, true);
            assert.equal(config.compilation.javascript.count, 0);
        });
    }

    it('returns from COP0 exceptions inside Wasm and respects an annulled delay slot', async () => {
        const eret = 0x42000018;
        const {state, memory} = setup([
            0x24020007, // addiu v0, zero, 7
            eret,
            0x24020009, // unreachable after ERET
        ]);
        const branch = entry + 0x100;
        memory.sw(branch, 0x50800003); // beql a0, zero, target
        memory.sw(branch + 4, eret);
        const epc = entry + 0x8020, errorEpc = entry + 0x8050;
        state.writeCop0(14, epc);
        state.writeCop0(30, errorEpc);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(branch, blocks);
        await blocks.flush();
        const address = entry + 0x400;
        for (const status of [0, 2, 4, 6]) {
            for (const [start, condition] of [[entry, 0], [branch, 0], [branch, 1]]) {
                state.setPC(start);
                state.setGPR(2, 0);
                state.setGPR(4, condition);
                state.writeCop0(12, 0x80000000 | status);
                memory.sw(address, 11);
                state.loadLinked(address, 8);
                state.setGPR(8, 77);
                assert.equal(blocks.execute(state, 1), false);
                assert.equal(state.PC, start);
                assert.equal(blocks.execute(state, 2), true);
                const annulled = start === branch && condition !== 0;
                const target = annulled ? start + 8 : status & 4 ? errorEpc : epc;
                assert.equal(state.PC, target);
                assert.equal(state.nPC, target + 4);
                assert.equal(state.getGPR(2), start === entry ? 7 : 0);
                const expectedStatus = annulled ? status : status & ~(status & 4 ? 4 : 2);
                assert.equal(state.readCop0(12), (0x80000000 | expectedStatus) >>> 0);
                state.storeConditional(address, 8);
                assert.equal(memory.lw(address), annulled ? 77 : 11);
            }
        }
    });

    it('keeps scalar sync inside a Wasm region and counts it in a branch delay slot', async () => {
        const words = [
            0x24020007, // addiu v0, zero, 7
            0x0000000f, // sync
            0x24420005, // addiu v0, v0, 5
            0x03e00008, // jr ra
            0x0000000f, // sync
        ];
        const {state, clock} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.equal(blocks.execute(state, 4), false);
        assert.equal(state.PC, entry);
        assert.equal(clock.microseconds, 0);
        assert.equal(blocks.execute(state, 5), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.V0, 12);
        assert.equal(Math.round(clock.microseconds * 222), 5);
    });

    it('keeps the original PC and cycle count when a compiled reserved word has no handler', async () => {
        const reserved = 0x0000003f;
        const {state, clock} = setup([0x10000003, reserved, reserved]); // beq zero, zero, entry + 16
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(entry + 8, blocks);
        await blocks.flush();

        for (const [start, fault, next, delayed] of [
            [entry, entry + 4, entry + 16, true],
            [entry + 8, entry + 8, entry + 12, false],
        ] as const) {
            state.setPC(start);
            const before = clock.microseconds;
            const error = await assert.catchExceptionAsync(() => blocks.execute(state));
            assert.ok(ProgramExitException.is(error));
            assert.equal(state.PC, fault);
            assert.equal(state.nPC, next);
            assert.equal(state.IDATA, reserved);
            assert.equal(state.inBranchDelaySlot, delayed);
            assert.equal(Math.round((clock.microseconds - before) * 222), Number(delayed));
        }
    });

    it('recompiles the survivors of an in-flight Wasm module after code is replaced', async () => {
        const {state, memory} = setup([0x2402002a, 0x03e00008, 0]);
        const survivor = entry + 0x400;
        memory.sw(survivor, 0x2402000c);
        memory.sw(survivor + 4, 0x03e00008);
        memory.sw(survivor + 8, 0);
        state.config.backend = 'wasm';
        let resume!: () => void;
        const inFlight = new Promise<void>(resolve => { resume = resolve; });
        const batches: number[][] = [];
        state.config.compileWasmRegions = async (settings, regions) => {
            batches.push(regions.flatMap(region => region.entries));
            const first = batches.length === 1;
            const modules = await new WasmRegionCompiler(settings).compile(regions);
            if (first) await inFlight;
            return modules;
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        assert.equal(blocks.hasCompilerWork, false);
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(survivor, blocks);
        assert.equal(blocks.hasCompilerWork, true);
        const original = blocks.flush();
        assert.equal(blocks.hasCompilerWork, true);
        assert.equal(batches[0].join(), [entry, survivor].join());
        assert.equal(blocks.execute(state, 16), false);

        memory.sw(entry, 0x24020007);
        state.icache.invalidateLine(entry);
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        resume();
        await original;
        assert.equal(blocks.hasCompilerWork, false);

        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 7);
        state.setPC(survivor);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 12);
        assert.equal(batches.map(batch => batch.join()).join(';'), `${entry},${survivor};${entry};${survivor}`);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('installs Wasm locally when the compiler worker fails', async () => {
        const {state} = setup([0x2402002a, 0x03e00008, 0]);
        state.config.backend = 'wasm';
        let requests = 0;
        state.config.compileWasmRegions = async () => {
            requests++;
            throw new Error('compiler worker closed');
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.equal(requests, 1);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('cancels Wasm compilation when instruction-cache line invalidation removes its last entry', async () => {
        const {state, memory} = setup([0x2402002a, 0x03e00008, 0]);
        const other = entry + 0x100;
        memory.sw(other, 0x2402002b);
        memory.sw(other + 4, 0x03e00008);
        state.config.backend = 'wasm';
        let signal!: AbortSignal, release!: () => void;
        let first = true;
        state.config.compileWasmRegions = async (settings, regions, options) => {
            if (first) {
                first = false;
                signal = options!.signal!;
                await new Promise<void>(resolve => { release = resolve; });
            }
            return new WasmRegionCompiler(settings).compile(regions);
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(other, blocks);
        const original = blocks.flush();
        try {
            state.icache.invalidateLine(entry);
            assert.equal(signal.aborted, false);
            assert.ok(blocks.hasPendingOrCompiledEntry(other));
            state.icache.invalidateLine(other);
            assert.equal(signal.aborted, true);
        } finally {
            release();
            await original;
        }

        assert.equal(blocks.execute(state, 16), false);
        memory.sw(entry, 0x24020007);
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 7);
        assert.equal(state.config.compilation.wasmFailures, 0);
    });

    it('keeps installed Wasm code after a local compilation failure', async () => {
        const {state, memory} = setup([0x2402002a, 0x03e00008, 0]);
        const next = entry + 0x400;
        memory.sw(next, 0x2402000c);
        memory.sw(next + 4, 0x03e00008);
        memory.sw(next + 8, 0);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);

        state.icache.prepareWasmRegion(next, blocks);
        const failed = Object_definePropertyTemporarilly(WebAssembly, 'compile', {
            value: () => Promise.reject(new WebAssembly.CompileError('test compilation failure')),
        }, () => blocks.flush());
        await failed;
        state.setPC(entry);
        state.V0 = 0;
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        state.setPC(next);
        assert.equal(blocks.execute(state, 16), false);
        assert.equal(blocks.hasPendingOrCompiledEntry(next), false);
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        CpuExecutor.executeAtPC(state);
        assert.equal(state.V0, 12);
        assert.equal(state.config.compilation.wasmFailures, 1);
        assert.equal(state.config.compilation.javascript.count, 0);

        state.icache.invalidateLine(entry);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 16), false);
    });

    it('reuses an enclosing region while its internal entry is queued in the Wasm worker', async () => {
        const {state, memory} = setup([
            0x14800001, // bne a0, zero, entry + 8
            0,
            0x2402002a, // addiu v0, zero, 42
            0x03e00008, // jr ra
            0,
        ]);
        const interior = entry + 8;
        const requests: WasmCompileRegion[][] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = async (_settings, regions) => {
            requests.push(regions);
            return [];
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        const end = state.icache.prepareWasmRegion(entry, blocks);
        assert.ok(blocks.hasPendingOrCompiledEntry(interior));
        assert.equal(state.icache.prepareWasmRegion(interior, blocks), end);
        assert.equal(state.icache.isCompiled(interior), false);
        await blocks.flush();
        assert.equal(requests[0].length, 1);
        assert.equal(blocks.hasPendingOrCompiledEntry(interior), false);

        memory.sw(interior, 0x24020007);
        state.icache.invalidateLine(interior);
        state.icache.prepareWasmRegion(interior, blocks);
        await blocks.flush();
        assert.equal(requests[1][0].start, interior);
        assert.equal(requests[1][0].words[0], 0x24020007);
    });

    it('sends an overdue Wasm batch when execution keeps visiting one of its queued regions', async () => {
        const {state, memory} = setup([
            0x14800001, // bne a0, zero, entry + 8
            0,
            0x2402002a, // addiu v0, zero, 42
            0x03e00008, // jr ra
            0,
        ]);
        const interior = entry + 8, unrelated = entry + 0x100;
        memory.sw(unrelated, 0x03e00008);
        memory.sw(unrelated + 4, 0);
        const requests: WasmCompileRegion[][] = [];
        const jobs: Promise<CompiledWasmModule[]>[] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => {
            requests.push(regions);
            const job = new WasmRegionCompiler(settings).compile(regions);
            jobs.push(job);
            return job;
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        const revisit = (pc: number) => {
            for (let i = 0; i < 32; i++) state.icache.prepareWasmRegion(pc, blocks);
        };
        let now = 0;
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => now}, () => {
                state.icache.prepareWasmRegion(entry, blocks);
                revisit(interior);
                assert.equal(requests.length, 0);

                now = 5;
                revisit(entry);
                assert.equal(requests.length, 1);
                assert.equal(requests[0].map(region => region.start).join(), String(entry));

                state.icache.prepareWasmRegion(unrelated, blocks);
                now = 10;
                revisit(interior);
                assert.equal(requests.length, 1);
            });
            await Promise.all(jobs);
            assert.ok(blocks.execute(state, 16));
            assert.equal(state.V0, 42);
            assert.equal(state.config.compilation.javascript.count, 0);
        } finally {
            await blocks.flush();
        }
    });

    function createProfileDisplay(memory: Memory) {
        const clock = new KernelClock(() => {});
        const display = new PspDisplay(memory, new InterruptManager(), null!, null!, clock);
        display.register();
        return {
            display,
            vblank(frame: number) {
                const microseconds = Math.ceil(frame * PspDisplay.VERTICAL_SECONDS * 1_000_000);
                clock.advanceMicroseconds(microseconds - clock.microseconds);
                assert.ok(clock.runDue());
                assert.equal(display.vblankCount, frame);
            },
        };
    }

    it('keeps new Wasm resume batches even when they cover fewer words than the existing profile', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = async () => [];
        const blocks = state.icache.prepareWasmBlocks()!;
        const {display, vblank} = createProfileDisplay(memory);
        const key = 'accumulated-resume-batches';
        const batch = (base: number, words: number[]) => Array.from({length: 24}, (_, index) => {
            const start = base + index * 32;
            return {start, words: Int32Array.from(words), entries: [start]};
        });
        const first = batch(entry, [1, 2, 3, 4]);
        const initial = [first, batch(entry + 0x400, [1, 2, 3, 4]), batch(entry + 0x800, [1, 2, 3, 4])];
        const extra = batch(entry + 0xc00, [1]);
        const rewritten = batch(entry, [1, 2, 3, 5]);
        const record = (batches: WasmCompileRegion[][]) => {
            captureWasmResumeProfile(key, state.icache, display, new AbortController().signal);
            for (const regions of batches) assert.ok(blocks.onDemandRegions!(regions));
            vblank(display.vblankCount + 3);
            return readWasmResumeProfile(key);
        };
        try {
            assert.equal((await record(initial))!.length, 3);
            const extended = (await record([first, extra, rewritten]))!;
            assert.equal(extended.length, 5);
            assert.equal(extended[0][0].words[3], 4);
            assert.equal(extended[3][0].start, extra[0].start);
            assert.equal(extended[4][0].words[3], 5);
            assert.equal((await record([first, extra, rewritten]))!.length, 5);
        } finally {
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('preserves later Wasm resume batches and prefetches them in bounded groups', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const requests: number[] = [];
        state.config.compileWasmRegions = async (_settings, regions, options) => {
            if (options?.optional) requests.push(regions[0].start);
            return [];
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        const {display, vblank} = createProfileDisplay(memory);
        const key = 'followup-resume-batches';
        const first = entry, next = first + 0x400;
        const region = (start: number) => ({start, words: Int32Array.of(0x2402002a), entries: [start]});
        const capture = new AbortController(), replay = new AbortController();
        try {
            captureWasmFollowup(key, state.icache, display, capture.signal);
            vblank(31);
            assert.equal(blocks.onDemandRegions, undefined);
            vblank(32);
            for (let index = 0; index < 128; index++) {
                const pc = first + index * 8;
                assert.ok(blocks.onDemandRegions!([region(pc), region(pc + 4)]));
            }
            assert.equal(blocks.onDemandRegions!([region(next)]), false);
            vblank(96);
            for (let index = 0; index < 8; index++) {
                assert.ok(blocks.onDemandRegions!(Array.from({length: 24}, (_, lane) => region(next + (index * 24 + lane) * 4))));
            }
            vblank(240);
            assert.equal(blocks.onDemandRegions, undefined);
            assert.equal((await readWasmFollowupProfile(key, 32))?.length, 128);
            assert.equal((await readWasmFollowupProfile(key, 96))?.length, 8);

            captureWasmFollowup(key, state.icache, display, replay.signal);
            await readWasmFollowupProfile(key, 96);
            vblank(247);
            assert.equal(requests.length, 0);
            vblank(248);
            assert.equal(requests.length, 8);
            for (let frame = 249; frame <= 311; frame++) vblank(frame);
            assert.equal(requests.length, 128);
            vblank(312);
            assert.equal(requests.slice(128).join(), Array.from({length: 8}, (_, index) => next + index * 96).join());
            replay.abort();
            vblank(313);
            assert.equal(blocks.onDemandRegions, undefined);

            await replaceWasmResumeProfile(key);
            assert.equal(await readWasmFollowupProfile(key, 32), undefined);
            assert.equal(await readWasmFollowupProfile(key, 96), undefined);
        } finally {
            capture.abort();
            replay.abort();
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('captures the early executable boot interval and offers it on a later launch', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const submitted: number[] = [];
        state.config.compileWasmRegions = async (_settings, regions, options) => {
            if (options?.optional) submitted.push(regions[0].start);
            return [];
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        const {display, vblank} = createProfileDisplay(memory);
        const key = 'boot:early-executable';
        const first = new AbortController(), reopened = new AbortController();
        try {
            captureWasmFollowup(key, state.icache, display, first.signal);
            vblank(7);
            assert.equal(blocks.onDemandRegions, undefined);
            vblank(8);
            assert.ok(blocks.onDemandRegions);
            const starts = Array.from({length: 8}, (_, index) => entry + index * 96);
            for (const base of starts) {
                assert.ok(blocks.onDemandRegions!(Array.from({length: 24}, (_, index) => {
                    const start = base + index * 4;
                    return {start, words: Int32Array.of(0x2402002a), entries: [start]};
                })));
            }
            vblank(32);
            assert.equal((await readWasmFollowupProfile(key, 8))?.length, 8);
            first.abort();
            captureWasmFollowup(key, state.icache, display, reopened.signal);
            await readWasmFollowupProfile(key, 8);
            vblank(33);
            assert.equal(submitted.join(), starts.join());
            reopened.abort();
            vblank(41);
            assert.equal(blocks.onDemandRegions, undefined);
            await clearWasmResumeProfile(key);
            assert.equal(await readWasmFollowupProfile(key, 8), undefined);
        } finally {
            first.abort();
            reopened.abort();
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('warms a first portable restore from a recent profile for the same executable', async () => {
        const game = 'portable-profile-test';
        const otherGame = game + '-other';
        const key = portableWasmResumeGamePrefix(game) + '512:1';
        const previous = portableWasmResumeGamePrefix(game) + '512:2';
        const newer = portableWasmResumeGamePrefix(game) + '512:3';
        const other = portableWasmResumeGamePrefix(otherGame) + '512:1';
        const profile = (pc: number) => [[{start: pc, words: Int32Array.of(0x03e00008, 0), entries: [pc]}]];
        try {
            await replaceWasmResumeProfile(previous, profile(entry));
            await replaceWasmResumeProfile(newer, profile(entry + 4));
            await replaceWasmResumeProfile(other, profile(entry + 8));
            const related = await readPortableWasmResumeProfile(key, game);
            assert.equal(related?.exact, false);
            assert.equal(related?.batches[0][0].start, entry + 4);
            assert.equal(await readWasmResumeProfile(key), undefined);

            await clearWasmResumeProfile(newer);
            assert.equal((await readPortableWasmResumeProfile(key, game))?.batches[0][0].start, entry);
            await replaceWasmResumeProfile(key, profile(entry + 12));
            const exact = await readPortableWasmResumeProfile(key, game);
            assert.equal(exact?.exact, true);
            assert.equal(exact?.batches[0][0].start, entry + 12);
            assert.equal(await readPortableWasmResumeProfile(portableWasmResumeGamePrefix('missing') + '512:1', 'missing'), undefined);
        } finally {
            for (const saved of [key, previous, newer, other]) await clearWasmResumeProfile(saved);
        }
    });

    it('retains the borrowed Wasm batches when learning the portable restore profile', async () => {
        const {state, memory} = setup([]);
        const {display, vblank} = createProfileDisplay(memory);
        const game = 'borrowed-portable-profile';
        const key = portableWasmResumeGamePrefix(game) + '512:1';
        const region = (start: number) => ({start, words: Int32Array.of(0x03e00008, 0), entries: [start]});
        const borrowed = [[region(entry)], [region(entry + 8)]];
        const demand = Array.from({length: 3}, (_, batch) => Array.from({length: 24}, (_, index) =>
            region(entry + 0x100 + (batch * 24 + index) * 8)));
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = async () => [];
        const blocks = state.icache.prepareWasmBlocks()!;
        const warmup = new AbortController();
        try {
            captureWasmResumeProfile(key, state.icache, display, warmup.signal, borrowed);
            for (const batch of demand) assert.ok(blocks.onDemandRegions!(batch));
            vblank(3);
            const exact = await readPortableWasmResumeProfile(key, game);
            assert.equal(exact?.exact, true);
            assert.equal(JSON.stringify(exact?.batches), JSON.stringify([...demand, ...borrowed]));
        } finally {
            warmup.abort();
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('seeds a new save profile from the compiled code that runs after saving', async () => {
        const words = [0x24020007, 0x03e00008, 0];
        const {state, memory} = setup(words);
        const unused = entry + 0x100;
        words.forEach((word, i) => memory.sw(unused + i * 4, word));
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(unused, blocks);
        await blocks.flush();
        const {display, vblank} = createProfileDisplay(memory);
        const key = 'saved-wasm-profile';
        const signal = new AbortController().signal;
        try {
            const capture = captureSavedWasmResumeProfile(state.icache, display, signal)!;
            assert.ok(blocks.execute(state, 16));
            const stored = replaceWasmResumeProfile(key, capture, signal);
            assert.equal(await readWasmResumeProfile(key), undefined);
            vblank(12);
            await stored;
            assert.equal(JSON.stringify(await readWasmResumeProfile(key)),
                JSON.stringify([[{start: entry, words: Int32Array.from(words), entries: [entry]}]]));
            assert.equal(blocks.resumeRegionCapture, undefined);

            const cancelled = new AbortController();
            const discarded = captureSavedWasmResumeProfile(state.icache, display, cancelled.signal)!;
            state.setPC(unused);
            assert.ok(blocks.execute(state, 16));
            cancelled.abort();
            assert.equal((await discarded).length, 0);
            assert.equal(blocks.resumeRegionCapture, undefined);
        } finally {
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('can seed a paused save profile from preceding Wasm execution without another VBlank', async () => {
        const words = [0x24020007, 0x03e00008, 0];
        const {state, memory} = setup(words);
        const unused = entry + 0x100;
        words.forEach((word, i) => memory.sw(unused + i * 4, word));
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(unused, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 16));

        const {display, vblank} = createProfileDisplay(memory);
        const key = 'recent-wasm-profile';
        const abort = new AbortController();
        try {
            const recent = captureRecentWasmResumeProfile(state.icache);
            await replaceWasmResumeProfile(key, recent, abort.signal);
            const expected = (pc: number) => [{start: pc, words: Int32Array.from(words), entries: [pc]}];
            assert.equal(JSON.stringify(await readWasmResumeProfile(key)), JSON.stringify([expected(entry)]));
            assert.equal(blocks.resumeRegionCapture, undefined);

            const afterSave = captureSavedWasmResumeProfile(state.icache, display, abort.signal);
            await replaceWasmResumeProfile(key, recent, abort.signal, afterSave);
            assert.equal(JSON.stringify(await readWasmResumeProfile(key)), JSON.stringify([expected(entry)]));
            state.setPC(unused);
            assert.ok(blocks.execute(state, 16));
            vblank(12);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(JSON.stringify(await readWasmResumeProfile(key)), JSON.stringify([expected(unused), expected(entry)]));

            blocks.clearRecentDispatches();
            assert.equal((await captureRecentWasmResumeProfile(state.icache))?.length, 0);
        } finally {
            abort.abort();
            display.unregister();
            await clearWasmResumeProfile(key);
        }
    });

    it('installs precompiled resume regions only after checking the restored code', async () => {
        const {state, memory} = setup([0x24020007, 0x03e00008, 0]);
        const stale = entry + 0x100, cancelled = entry + 0x200;
        const hint = (pc: number) => ({start: pc, words: Int32Array.of(0x2402002a, 0x03e00008, 0), entries: [pc]});
        const compiles: Promise<unknown>[] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions, options) => {
            const result = new WasmRegionCompiler(settings).compile(regions);
            if (options?.optional) compiles.push(result);
            return result;
        };
        const signal = new AbortController().signal;
        const apply = state.icache.prepareWasmResume([[hint(entry)], [hint(stale)]], signal)!;
        await Promise.all(compiles);

        const blocks = state.icache.blocks!;
        assert.equal(blocks.execute(state, 16), false);
        memory.sw(entry, 0x2402002a);
        hint(stale).words.forEach((value, i) => memory.sw(stale + i * 4, i === 1 ? 0x03e00808 : value));
        apply();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        state.setPC(stale);
        assert.equal(blocks.execute(state, 16), false);

        const abort = new AbortController();
        hint(cancelled).words.forEach((value, i) => memory.sw(cancelled + i * 4, value));
        const applyCancelled = state.icache.prepareWasmResume([[hint(cancelled)]], abort.signal)!;
        await Promise.all(compiles);
        abort.abort();
        applyCancelled();
        state.setPC(cancelled);
        assert.equal(blocks.execute(state, 16), false);

        state.setPC(entry);
        memory.sw(entry, 0x24020007);
        state.icache.invalidateLine(entry);
        assert.equal(blocks.execute(state, 16), false);
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 7);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('can link a resume region from the compiler’s emitted bytes', async () => {
        const words = Int32Array.of(0x2402002a, 0x03e00008, 0);
        const {state} = setup([...words]);
        const region = {start: entry, words, entries: [entry]};
        let compile!: Promise<CompiledWasmModule[]>;
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => compile = (async () => {
            const binaries: WasmModuleBytes[] = [];
            await new WasmRegionCompiler(settings).compile(regions, binary => binaries.push(binary));
            assert.equal(binaries.length, 1);
            assert.equal(binaries[0].entries.join(), String(entry));
            return Promise.all(binaries.map(async ({entries, bytes}) => ({entries, module: await WebAssembly.compile(bytes)})));
        })();
        const apply = state.icache.prepareWasmResume([[region]], new AbortController().signal)!;
        await compile;
        const blocks = state.icache.blocks!;
        assert.equal(blocks.execute(state, 16), false);
        apply();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('limits queued Wasm resume batches while demand compilation continues', async () => {
        const words = [0x2402002a, 0x03e00008, 0];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const requests: {start: number; complete: () => void}[] = [];
        let onNextBatch!: () => void;
        const nextBatch = new Promise<void>(resolve => { onNextBatch = resolve; });
        state.config.compileWasmRegions = (settings, regions, options) => {
            if (!options?.optional) return new WasmRegionCompiler(settings).compile(regions);
            return new Promise(resolve => {
                requests.push({start: regions[0].start, complete: () => resolve([])});
                if (requests.length === 25) onNextBatch();
            });
        };
        const controller = new AbortController();
        const batches = Array.from({length: 27}, (_, index) => {
            const start = entry + 0x100 + index * 16;
            return [{start, words: Int32Array.from(words), entries: [start]}];
        });
        state.icache.prepareWasmResume(batches, controller.signal)!();
        assert.equal(requests.length, 24);

        const blocks = state.icache.blocks!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        assert.equal(requests.length, 24);

        requests[0].complete();
        await nextBatch;
        assert.equal(requests.length, 25);
        assert.equal(requests[24].start, batches[24][0].start);
        controller.abort();
        for (const request of requests) request.complete();
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(requests.length, 25);
        assert.ok(blocks.usesCompilerWorker);
    });

    it('shares cancellation with queued resume requests without cancelling demand compilation', async () => {
        const words = [0x2402002a, 0x03e00008, 0];
        const {state} = setup(words);
        const requests: WasmCompilerRequest[] = [];
        const worker = {
            onmessage: (_event: MessageEvent) => {},
            postMessage: (request: WasmCompilerRequest) => requests.push(request),
            terminate: () => { throw new Error('Cancelling warmup should keep the worker available'); },
        };
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = connectWasmCompiler(worker as unknown as Worker);
        const resume = new AbortController();
        const hint = (pc: number) => ({start: pc, words: Int32Array.from(words), entries: [pc]});
        state.icache.prepareWasmResume([[hint(entry)], [hint(entry + 0x100)]], resume.signal);
        const blocks = state.icache.blocks!;
        state.icache.prepareWasmRegion(entry, blocks);
        const demand = blocks.flush();
        assert.equal(requests.length, 3);
        const cancelled = requests[0].cancelled!;
        assert.ok(cancelled);
        assert.equal(requests[1].cancelled, cancelled);
        const demandCancelled = requests[2].cancelled!;
        assert.ok(demandCancelled && demandCancelled !== cancelled);
        assert.ok(requests[0].lookupResume);
        assert.ok(!requests[2].lookupResume);
        assert.equal(Atomics.load(cancelled, 0), 0);

        resume.abort();
        assert.equal(Atomics.load(cancelled, 0), 1);
        assert.equal(Atomics.load(demandCancelled, 0), 0);
        for (const {id} of requests) worker.onmessage({data: {id, build: wasmCompilerBuild, modules: []}} as MessageEvent);
        await demand;
        assert.equal(blocks.usesCompilerWorker, true);
    });

    it('cancels demand compilation for a discarded instruction cache and keeps the new cache on Wasm', async () => {
        const words = [0x2402002a, 0x03e00008, 0];
        const {state, memory} = setup(words);
        const requests: WasmCompilerRequest[] = [];
        const worker = {
            onmessage: (_event: MessageEvent) => {},
            postMessage: (request: WasmCompilerRequest) => requests.push(request),
            terminate: () => { throw new Error('An obsolete request should not terminate the compiler'); },
        };
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = connectWasmCompiler(worker as unknown as Worker);
        const blocks = state.icache.prepareWasmBlocks()!;
        const later = entry + 0x100;
        words.forEach((word, index) => memory.sw(later + index * 4, word));

        state.icache.prepareWasmRegion(entry, blocks);
        const oldFirst = blocks.flush();
        state.icache.prepareWasmRegion(later, blocks);
        const oldSecond = blocks.flush();
        assert.equal(requests.length, 2);
        const stale = requests[0].cancelled!;
        const other = requests[1].cancelled!;
        assert.ok(stale && other && stale !== other);
        assert.equal(Atomics.load(stale, 0), 0);

        memory.sw(entry, 0x2402000c);
        state.icache.invalidateChangedCode();
        assert.equal(Atomics.load(stale, 0), 1);
        assert.equal(Atomics.load(other, 0), 0);
        state.icache.invalidateAll();
        assert.equal(Atomics.load(other, 0), 1);

        state.icache.prepareWasmRegion(entry, blocks);
        const current = blocks.flush();
        const replacement = requests[2];
        assert.ok(replacement.cancelled && replacement.cancelled !== stale);
        assert.equal(Atomics.load(replacement.cancelled!, 0), 0);
        assert.ok(!replacement.lookupResume);

        worker.onmessage({data: {id: requests[0].id, error: 'Obsolete demand compilation failed'}} as MessageEvent);
        worker.onmessage({data: {id: requests[1].id, build: wasmCompilerBuild, modules: []}} as MessageEvent);
        await Promise.all([oldFirst, oldSecond]);
        assert.ok(blocks.usesCompilerWorker);
        assert.equal(blocks.execute(state, 16), false);

        const modules = await new WasmRegionCompiler(replacement.settings).compile(replacement.regions);
        worker.onmessage({data: {id: replacement.id, build: wasmCompilerBuild, modules}} as MessageEvent);
        await current;
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 12);
        assert.equal(blocks.hasCompilerWork, false);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('marks captured demand batches for artifact storage without making them optional', async () => {
        const words = [0x2402002a, 0x03e00008, 0];
        const {state, memory} = setup(words);
        const requests: WasmCompilerRequest[] = [];
        let terminated = false;
        const worker = {
            onmessage: (_event: MessageEvent) => {},
            postMessage: (request: WasmCompilerRequest) => requests.push(request),
            terminate: () => { terminated = true; },
        };
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = connectWasmCompiler(worker as unknown as Worker);
        const blocks = state.icache.prepareWasmBlocks()!;
        blocks.onDemandRegions = () => true;
        state.icache.prepareWasmRegion(entry, blocks);
        const captured = blocks.flush();
        const capturedRequest = requests[0];
        assert.equal(capturedRequest.cacheForResume, true);
        assert.ok(!capturedRequest.lookupResume);
        worker.onmessage({data: {id: capturedRequest.id, build: wasmCompilerBuild, modules: []}} as MessageEvent);
        await captured;

        const next = entry + 0x100;
        words.forEach((word, index) => memory.sw(next + index * 4, word));
        blocks.onDemandRegions = () => false;
        state.icache.prepareWasmRegion(next, blocks);
        const uncaptured = blocks.flush();
        assert.ok(!requests[1].cacheForResume);
        worker.onmessage({data: {id: requests[1].id, build: wasmCompilerBuild, modules: []}} as MessageEvent);
        await uncaptured;

        blocks.onDemandRegions = () => true;
        state.icache.invalidateLine(entry);
        state.icache.prepareWasmRegion(entry, blocks);
        const failure = blocks.flush();
        worker.onmessage({data: {id: requests[2].id, error: 'Demand compilation failed'}} as MessageEvent);
        await failure;
        assert.ok(terminated);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
    });

    it('folds a cached prefix and move across resume batches and validates the appended word', async () => {
        const {state, memory} = setup([]);
        const prefix = 0xdc0003e4, move = 0xd0000088; // vpfxs, vmov.p
        const stale = entry + 0x100;
        const compiles: Promise<unknown>[] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions, options) => {
            const result = new WasmRegionCompiler(settings).compile(regions);
            if (options?.optional) compiles.push(result);
            return result;
        };
        const hint = (start: number, ...words: number[]) => ({start, words: Int32Array.of(...words), entries: [start]});
        const apply = state.icache.prepareWasmResume([
            [hint(entry, prefix)], [hint(stale, prefix)],
            [hint(entry + 4, move)], [hint(stale + 4, move)],
        ], new AbortController().signal)!;
        await Promise.all(compiles);

        memory.sw(entry, prefix);
        memory.sw(entry + 4, move);
        memory.sw(stale, prefix);
        memory.sw(stale + 4, 0);
        apply();
        const blocks = state.icache.blocks!;
        assert.ok(blocks.hasPendingOrCompiledEntry(entry + 4));
        assert.equal(blocks.hasPendingOrCompiledEntry(stale), false);
        const writePrefix = state.setVpfxs.bind(state);
        let hostCalls = 0;
        state.setVpfxs = value => { hostCalls++; writePrefix(value); };
        state.vfpr[0] = -2;
        state.vfpr[32] = -3;
        assert.ok(blocks.execute(state, 2));
        assert.equal(state.PC, entry + 8);
        assert.equal(state.vfpr[8], 2);
        assert.equal(state.vfpr[40], 3);
        assert.equal(hostCalls, 0);
    });

    it('reuses a saved no-op after a scalar compare only when the restored word matches', async () => {
        const {state, memory} = setup([]);
        const compare = 0x4602083c; // c.lt.s f1, f2
        const stale = entry + 0x100;
        const compiles: Promise<unknown>[] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = (settings, regions) => {
            const result = new WasmRegionCompiler(settings).compile(regions);
            compiles.push(result);
            return result;
        };
        const hint = (start: number, entry: number, ...words: number[]) => ({start, words: Int32Array.of(...words), entries: [entry]});
        // The zero is inside an overlapping region, with no separate entry of its own.
        const apply = state.icache.prepareWasmResume([
            [hint(entry, entry, compare)], [hint(stale, stale, compare)],
            [hint(entry, entry + 8, compare, 0, 0x03e00008, 0)],
            [hint(stale, stale + 8, compare, 0, 0x03e00008, 0)],
        ], new AbortController().signal)!;
        await Promise.all(compiles);

        memory.sw(entry, compare);
        memory.sw(entry + 8, 0x03e00008);
        memory.sw(stale, compare);
        memory.sw(stale + 4, 0x45030002); // Actual next instruction is bc1tl.
        memory.sw(stale + 8, 0x03e00008);
        apply();
        const blocks = state.icache.blocks!;
        state.fpr[1] = 1;
        state.fpr[2] = 2;
        assert.ok(blocks.execute(state, 2));
        assert.equal(state.PC, entry + 8);
        assert.equal(state.fcr31_cc, true);
        assert.ok(state.canRunWasmBlocks);
        assert.equal(blocks.hasPendingOrCompiledEntry(stale), false);
    });

    it('cancels the demand batch after the resumed entry is installed', async () => {
        const words = [0x2402002a, 0x03e00008, 0];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        let compileWarmup!: () => void, compileDemand!: () => void;
        const warmupQueued = new Promise<void>(resolve => { compileWarmup = resolve; });
        const demandQueued = new Promise<void>(resolve => { compileDemand = resolve; });
        let warmup!: Promise<unknown>;
        let demandSignal!: AbortSignal;
        state.config.compileWasmRegions = (settings, regions, options) => {
            const result = (options?.optional ? warmupQueued : demandQueued).then(() => new WasmRegionCompiler(settings).compile(regions));
            if (options?.optional) warmup = result;
            else demandSignal = options!.signal!;
            return result;
        };
        const apply = state.icache.prepareWasmResume([[{start: entry, words: Int32Array.from(words), entries: [entry]}]],
            new AbortController().signal)!;
        apply();
        const blocks = state.icache.blocks!;
        state.icache.prepareWasmRegion(entry, blocks);
        const demand = blocks.flush();
        assert.ok(blocks.hasCompilerWork);
        assert.equal(blocks.execute(state, 16), false);
        compileWarmup();
        await warmup;
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        try {
            assert.equal(demandSignal.aborted, true);
        } finally {
            compileDemand();
            await demand;
        }
        assert.equal(blocks.hasCompilerWork, false);
        state.setPC(entry);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
    });

    it('recompiles incompatible worker modules locally after other entries have linked', async () => {
        const {state, memory} = setup([0x2402002a, 0x03e00008, 0]);
        const retry = entry + 0x400, inFlightPc = entry + 0x500, later = entry + 0x600;
        for (const pc of [retry, inFlightPc, later]) {
            memory.sw(pc, 0x2402000c);
            memory.sw(pc + 4, 0x03e00008);
            memory.sw(pc + 8, 0);
        }
        state.config.backend = 'wasm';
        const incompatible = new WebAssembly.Module(Uint8Array.from([
            0, 97, 115, 109, 1, 0, 0, 0,
            ...section(1, [1, 0x60, 0, 0]),
            ...section(2, [1, ...field('env'), ...field('missingHelper'), 0, 0]),
        ]));
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        let requests = 0;
        state.config.compileWasmRegions = async (settings, regions) => {
            requests++;
            const compiler = new WasmRegionCompiler(settings);
            if (regions[0].start === inFlightPc) {
                const words = regions[0].words.slice();
                words[0] = 0x2402000d; // A linkable reply with a different result.
                await pending;
                return compiler.compile([{...regions[0], words}]);
            }
            const compatible = await compiler.compile(regions.slice(0, 1));
            return [...compatible, {module: incompatible, entries: regions[1].entries}];
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(inFlightPc, blocks);
        const inFlight = blocks.flush();
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(retry, blocks);
        await blocks.flush();
        release();
        await inFlight;
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 42);
        state.setPC(retry);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 12);
        state.setPC(inFlightPc);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 12);

        state.icache.prepareWasmRegion(later, blocks);
        await blocks.flush();
        state.setPC(later);
        assert.ok(blocks.execute(state, 16));
        assert.equal(state.V0, 12);
        assert.equal(requests, 2);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('rejects replies from another compiler build and disables that worker', async () => {
        const settings = {scratch: 0, ramSize: 0, vramPagesOffset: 0, simd: false, pages: 0, link: false, shared: true};
        for (const reply of [{build: 'different build'}, {}]) {
            const requests: WasmCompilerRequest[] = [];
            let terminated = false;
            const worker = {
                onmessage: (_: {data: unknown}) => {},
                postMessage: (request: WasmCompilerRequest) => requests.push(request),
                terminate: () => { terminated = true; },
            };
            const compile = connectWasmCompiler(worker as unknown as Worker);
            const requestError = () => compile(settings, []).then(() => undefined, error => error);
            const pending = Promise.all([requestError(), requestError()]);
            worker.onmessage({data: {id: requests[0].id, modules: [], ...reply}});
            if (!terminated) worker.onmessage({data: {id: requests[1].id, modules: [], ...reply}});
            for (const error of await pending) {
                assert.ok(error?.message.includes('Wasm compiler'));
            }
            assert.ok(terminated);
            assert.ok((await assert.catchExceptionAsync(() => compile(settings, []))).message.includes('Wasm compiler'));
            assert.equal(requests.length, 2);
        }
    });

    it('keeps the worker available when an optional resume profile cannot compile', async () => {
        const settings = {scratch: 0, ramSize: 0, vramPagesOffset: 0, simd: false, pages: 0, link: false, shared: true};
        const requests: WasmCompilerRequest[] = [];
        let terminated = false;
        const worker = {
            onmessage: (_: {data: unknown}) => {},
            postMessage: (request: WasmCompilerRequest) => requests.push(request),
            terminate: () => { terminated = true; },
        };
        const compile = connectWasmCompiler(worker as unknown as Worker);
        const warmup = assert.catchExceptionAsync(() => compile(settings, [], {optional: true}));
        const demand = compile(settings, []);
        worker.onmessage({data: {id: requests[0].id, error: 'invalid resume region'}});
        worker.onmessage({data: {id: requests[1].id, build: wasmCompilerBuild, modules: []}});
        assert.equal((await warmup).message, 'invalid resume region');
        assert.equal((await demand).length, 0);
        assert.equal(terminated, false);
    });

    it('prepares concrete JAL targets after the demand batch without recursively compiling their calls', async () => {
        const callee = entry + 0x300;
        const leaf = entry + 0x400;
        const jumpAndLink = (target: number) => 0x0c000000 | ((target >>> 2) & 0x03ffffff);
        const {state, memory} = setup([jumpAndLink(callee), 0, 0x03e00008, 0]);
        memory.sw(callee, jumpAndLink(leaf));
        memory.sw(callee + 4, 0x2402002a); // addiu v0, zero, 42
        memory.sw(callee + 8, 0x03e00008);
        memory.sw(callee + 12, 0);
        memory.sw(leaf, 0x03e00008);
        memory.sw(leaf + 4, 0);
        const batches: number[][] = [];
        state.config.backend = 'wasm';
        state.config.compileWasmRegions = async (settings, regions) => {
            batches.push(regions.map(region => region.start));
            return new WasmRegionCompiler(settings).compile(regions);
        };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);

        await blocks.flush();
        assert.equal(batches.map(batch => batch.join()).join(';'), String(entry));
        await blocks.flush();
        assert.equal(batches.map(batch => batch.join()).join(';'), `${entry};${callee}`);

        state.setPC(callee);
        assert.ok(blocks.execute(state, 2));
        assert.equal(state.PC, leaf);
        assert.equal(state.V0, 42);
        assert.equal(blocks.execute(state, 16), false);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('can execute Wasm-mode callbacks when no Wasm allocation is available', () => {
        const memory = new TestMemory(entry + 0x100);
        memory.enableWasmMemory = () => {};
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, new SyscallManager({}), config);
        memory.sw(entry, 0x03e00008); // jr ra
        memory.sw(entry + 4, 0x2402000c); // addiu v0, zero, 12
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        state.setPC(entry);

        const FailedWasmMemory = class {
            constructor() { throw new RangeError('Wasm memory allocation failed'); }
        };
        Object_definePropertyTemporarilly(WebAssembly, 'Memory', {value: FailedWasmMemory}, () => CpuExecutor.executeAtPC(state));
        assert.equal(state.V0, 12);
        state.setPC(entry);
        state.V0 = 0;
        CpuExecutor.executeAtPCAsync(state);
        assert.equal(state.V0, 12);
        assert.equal(state.icache.blocks, undefined);
        assert.equal(config.compilation.javascript.count, 0);
    });

    it('executes headless Wasm blocks with an unshared allocation and the PSP data cache', async () => {
        const memory = new TestMemory(entry + 0xc000); // The guest allocation ends on a Wasm page boundary.
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, new SyscallManager({}), config);
        memory.setDataCacheEnabled(true);
        const words = [
            0x8c820000, // lw v0, 0(a0)
            0x24420005, // addiu v0, v0, 5
            0x03e00008, // jr ra
            0xac820004, // sw v0, 4(a0)
        ];
        words.forEach((word, i) => memory.sw((entry + i * 4) | 0x40000000, word));
        const input = entry + 0x100;
        const uncached = input | 0x40000000;
        memory.sw(uncached, 7);
        memory.sw(input, 10);
        state.setGPR(4, input);
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        state.setPC(entry);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.V0, 15);
        const blocks = state.icache.blocks;
        if (!blocks) throw new Error('The headless dispatcher did not create a Wasm block cache');
        assert.ok(blocks.usesMemoryBus);
        await blocks.flush();

        memory.sw(input, 20);
        state.setPC(entry);
        assert.ok(blocks.execute(state));
        assert.equal(state.PC, state.RA);
        assert.equal(state.V0, 25);
        assert.equal(memory.lw(input + 4), 25);
        assert.equal(memory.lw(uncached), 7);
        assert.equal(memory.lw(uncached + 4), 0);
        assert.equal(config.vfpuPrecision, 'accurate');
        assert.equal(config.compilation.javascript.count, 0);
    });

    it('compiles accurate CPU code for a worker with plain shared guest memory', async () => {
        const {memory, buffer} = createSharedMemory(allocateWorkerRam(false));
        const graphics = createSharedMemory(buffer).memory;
        const config = new CpuConfig();
        config.backend = 'wasm';
        let batches = 0;
        config.compileWasmRegions = (settings, regions) => {
            batches++;
            return new WasmRegionCompiler(settings).compile(regions);
        };
        const state = new CpuState(memory, new SyscallManager({}), config);
        memory.setDataCacheEnabled(true);
        const words = [0x8c820000, 0x24420005, 0x03e00008, 0xac820004]; // load, add 5, return and store
        words.forEach((word, i) => memory.sw((entry + i * 4) | 0x40000000, word));
        const input = entry + 0x100;
        const uncached = input | 0x40000000;
        memory.sw(uncached, 7);
        memory.sw(input, 20);
        state.setGPR(4, input);
        state.RA = entry + 0x800;
        state.setPC(entry);

        const blocks = state.icache.prepareWasmBlocks();
        if (!blocks) throw new Error('Wasm did not allocate worker register memory');
        assert.ok(blocks.usesMemoryBus);
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.equal(batches, 1);
        assert.ok(blocks.execute(state, 4));
        assert.equal(state.PC, state.RA);
        assert.equal(memory.lw(input + 4), 25);
        assert.equal(graphics.lw(uncached + 4), 0);
        assert.equal(config.compilation.javascript.count, 0);
    });

    it('keeps worker CPU blocks available when switching precision or enabling the PSP data cache', async () => {
        const {state, memory} = setup([0x03e00008, 0x2402000c]); // return 12
        state.config.backend = 'wasm';
        for (const [precision, dataCache, bus] of [
            ['fast', false, false], ['accurate', false, true], ['fast', false, false],
            ['fast', true, true], ['fast', false, false],
        ] as const) {
            state.config.vfpuPrecision = precision;
            memory.setDataCacheEnabled(dataCache);
            state.setPC(entry);
            state.V0 = 0;
            const blocks = state.icache.prepareWasmBlocks()!;
            assert.equal(blocks.usesMemoryBus, bus);
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            assert.ok(blocks.execute(state, 2));
            assert.equal(state.PC, state.RA);
            assert.equal(state.V0, 12);
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('keeps load-linked and store-conditional in Wasm across a delay slot and cache modes', async () => {
        const {state, memory} = setup([
            0xc0820000, // ll v0, 0(a0)
            0x24420005, // addiu v0, v0, 5
            0x03e00008, // jr ra
            0xe0820004, // sc v0, 4(a0)
        ]);
        state.config.backend = 'wasm';
        const input = entry + 0x100;
        memory.sw(input, 17);
        state.setGPR(4, input);
        for (const dataCache of [false, true]) {
            memory.setDataCacheEnabled(dataCache);
            memory.sw((input + 4) | 0x40000000, 0);
            state.setPC(entry);
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            assert.ok(blocks.execute(state, 4));
            assert.equal(state.PC, state.RA);
            assert.equal(memory.lw(input + 4), 22);
            assert.equal(memory.lw((input + 4) | 0x40000000), dataCache ? 0 : 22);
            assert.equal(state.V0, 1);
        }

        const store = entry + 0x200;
        memory.sw(store | 0x40000000, 0xe0820008); // sc v0, 8(a0)
        memory.sw((store + 4) | 0x40000000, 0x03e00008);
        memory.sw((store + 8) | 0x40000000, 0);
        state.clearLoadLink();
        state.V0 = 34;
        state.setPC(store);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(store, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, 3));
        assert.equal(state.V0, 0);
        assert.equal(memory.lw(input + 8), 0);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('can yield before an interpreted syscall delay slot and resume at that slot', async () => {
        const {state, memory, clock} = setup([0x03e00008, 0]); // jr ra / syscall
        state.config.backend = 'wasm';
        const target = CpuSpecialAddresses.EXIT_INTERRUPT;
        const returns: number[] = [];
        const syscall = state.syscallManager.register(Object.assign(new NativeFunction(), {
            call: () => { returns.push(state.PC); },
        }));
        memory.sw(entry + 4, (syscall << 6) | 12);
        state.RA = target | 3;
        clock.schedule(1 / 222, () => {});

        const result = await assert.catchExceptionAsync(() => CpuExecutor.executeAtPC(state, Number.MAX_VALUE));
        assert.ok(CpuBreakException.is(result));
        assert.equal(state.PC, entry + 4);
        assert.equal(state.nPC, target);
        assert.equal(returns.length, 0);
        assert.ok(clock.runDue());

        CpuExecutor.executeAtPC(state);
        assert.equal(returns.join(), String(target));
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('dispatches native syscall exits with the correct return PC and guest clock', async () => {
        for (const delayed of [false, true]) for (const withCounter of [false, true]) {
            const prefix = withCounter ? [0x24090001, 0x400a4800] : []; // addiu t1, zero, 1 / mfc0 t2, Count
            const words = [...prefix, ...(delayed ? [0x03e00008, 0] : [0])];
            const {state, memory, clock} = setup(words);
            state.config.backend = 'wasm';
            const target = delayed ? CpuSpecialAddresses.EXIT_INTERRUPT : entry + words.length * 4;
            state.RA = target | 3; // JR must discard the two low bits.
            const calls: [number, number, number][] = [];
            const syscall = state.syscallManager.register(Object.assign(new NativeFunction(), {
                call: () => { calls.push([state.PC, state.nPC, state.getGPR(4)]); state.V0 = 42; },
            }));
            memory.sw(entry + (words.length - 1) * 4, (syscall << 6) | 12);
            const cache = state.icache;
            const blocks = cache.prepareWasmBlocks()!;
            cache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            state.setGPR(4, 17);
            if (delayed) {
                const cancel = clock.schedule(1 / 222, () => {});
                assert.equal(blocks.execute(state, clock), false);
                assert.equal(state.PC, entry);
                assert.equal(calls.length, 0);
                cancel();
            }
            assert.ok(blocks.execute(state, clock));
            assert.equal(calls.length, 1);
            assert.equal(calls[0].join(), [target, target + 4, 17].join());
            assert.equal(state.V0, 42);
            assert.equal(Math.round(clock.microseconds * 222), words.length + 1);
            assert.equal(state.config.compilation.javascript.count, 0);
        }
    });

    it('resumes after a compiled syscall yields from its delay slot', async () => {
        const {state, memory, clock} = setup([0x03e00008, 0]); // jr ra / syscall
        state.config.backend = 'wasm';
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        let calls = 0;
        const syscall = state.syscallManager.register(Object.assign(new NativeFunction(), {
            call: () => { calls++; state.throwEndCycles(true); },
        }));
        memory.sw(entry + 4, (syscall << 6) | 12);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const result = await assert.catchExceptionAsync(() => blocks.execute(state, clock));
        assert.ok(CpuBreakException.is(result));
        assert.equal(result.resumeCurrentThread, true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.nPC, state.RA + 4);
        assert.equal(Math.round(clock.microseconds * 222), 2);
        CpuExecutor.executeAtPC(state);
        assert.equal(calls, 1);
    });

    it('dispatches syscalls in conditional, likely, and linking branch delay slots', async () => {
        const {state, memory, clock} = setup([]);
        const calls: number[][] = [];
        state.config.backend = 'wasm';
        const syscall = state.syscallManager.register(Object.assign(new NativeFunction(), {
            call: () => { calls.push([state.PC, state.nPC, state.RA]); state.V0 = 42; },
        }));
        const cases = [
            {name: 'beq', word: 0x10200003, conditions: [0, 1], likely: false, link: false},
            {name: 'beql', word: 0x50200003, conditions: [0, 1], likely: true, link: false},
            {name: 'jal', word: 0x0c000000, conditions: [0], likely: false, link: true},
        ];
        const blocks = state.icache.prepareWasmBlocks()!;
        for (const [index, test] of cases.entries()) {
            const start = entry + index * 0x80;
            const target = start + 16;
            memory.sw(start, test.link ? test.word | ((target >>> 2) & 0x03ffffff) : test.word);
            memory.sw(start + 4, (syscall << 6) | 12);
            state.icache.prepareWasmRegion(start, blocks);
        }
        await blocks.flush();
        const returnAddress = entry + 0x800;
        for (const [index, test] of cases.entries()) for (const condition of test.conditions) {
            const start = entry + index * 0x80;
            const target = start + (condition ? 8 : 16);
            const annulled = test.likely && condition !== 0;
            const expectedRa = test.link ? start + 8 : returnAddress;
            const before = clock.microseconds;
            state.setPC(start);
            state.V0 = 0;
            state.RA = returnAddress;
            state.setGPR(1, condition);
            calls.length = 0;
            assert.equal(blocks.execute(state, 2), true, test.name);
            assert.equal(state.PC, target);
            assert.equal(state.nPC, target + 4);
            assert.equal(calls.join(), annulled ? '' : [target, target + 4, expectedRa].join());
            assert.equal(state.V0, annulled ? 0 : 42);
            assert.equal(Math.round((clock.microseconds - before) * 222), annulled ? 2 : 3);
        }
    });

    it('uses shared Wasm blocks in the browser Wasm backend without compiling legacy loops', async () => {
        const {state} = setup([
            0x24420001, // addiu r2, r2, 1
            0x2484ffff, // addiu r4, r4, -1
            0x1480fffd, // bne r4, r0, entry
            0,          // nop
            0x03e00008, // jr ra
            0,          // nop
        ]);
        state.config.backend = 'wasm';
        state.setGPR(4, 4);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        assert.ok(blocks);
        assert.equal(state.config.compilation.wasmEmission.count, 0);
        await blocks.flush();

        state.setPC(entry);
        state.setGPR(2, 0);
        state.setGPR(4, 4);
        assert.ok(blocks.execute(state, 40));
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(2), 4);
        assert.equal(state.getGPR(4), 0);
    });

    it('chains more Wasm work per dispatch while stopping at an earlier guest timer', async () => {
        const {state, clock} = setup([
            0x1000ffff, // beq zero, zero, entry
            0x24420001, // addiu v0, v0, 1
        ]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        assert.equal(blocks.execute(state, clock), true);
        assert.equal(state.PC, entry);
        assert.equal(Math.round(clock.microseconds * 222), 32768);
        assert.equal(state.V0, 16384);

        const before = clock.microseconds;
        const timerCycles = 12342;
        let fired = false;
        clock.schedule(timerCycles / 222, () => { fired = true; });
        state.executionDeadline = Number.MAX_VALUE;
        const yielded = await assert.catchExceptionAsync(() => blocks.execute(state, clock));
        assert.ok(CpuBreakException.is(yielded));
        assert.equal(state.PC, entry);
        assert.equal(state.V0, 16384 + timerCycles / 2);
        assert.equal(Math.round((clock.microseconds - before) * 222), timerCycles);
        assert.equal(fired, false);
        assert.equal(clock.runDue(), true);
        assert.equal(fired, true);
    });

    it('reads the scheduler budget only when a Wasm entry can run', async () => {
        const {state, clock} = setup([0x03e00008, 0x24420001]); // jr ra / addiu r2, r2, 1
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        clock.setCpuFrequency(333);
        const cancel = clock.schedule(1 / 222, () => {});
        assert.equal(clock.boundedCyclesUntilDeadline(2048), 2);
        cancel();

        const limitUntilDeadline = clock.boundedCyclesUntilDeadline.bind(clock);
        let polls = 0;
        const boundedCycles = (limit: number) => {
            polls++;
            return limitUntilDeadline(limit);
        };
        Object_definePropertyTemporarilly(clock, 'boundedCyclesUntilDeadline', {
            configurable: true, value: boundedCycles,
        }, () => {
            assert.equal(blocks.execute(state, clock), false);
            assert.equal(polls, 0);
            state.setPC(entry);
            clock.schedule(0, () => {});
            assert.equal(blocks.execute(state, clock), false);
            assert.equal(state.PC, entry);
            assert.equal(polls, 1);
            assert.ok(clock.runDue());
            assert.ok(blocks.execute(state, clock));
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(2), 2);
            assert.equal(polls, 2);
        });
    });

    it('checks a linked Wasm boundary when its final cycle makes a timer due', async () => {
        const {state, clock} = setup([0x03e00008, 0x24420001]); // jr ra / addiu r2, r2, 1
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.executionDeadline = Number.MAX_SAFE_INTEGER;

        const boundary = state.checkCycleBoundary.bind(state);
        const checks: boolean[] = [];
        state.checkCycleBoundary = timerDue => {
            checks.push(timerDue);
            boundary(timerDue);
        };
        state.setPC(entry);
        assert.ok(blocks.execute(state, clock));
        assert.equal(checks.length, 0);

        let fired = false;
        clock.schedule(2 / 222, () => { fired = true; });
        state.setPC(entry);
        const error = await assert.catchExceptionAsync(() => blocks.execute(state, clock));
        assert.ok(CpuBreakException.is(error));
        assert.equal(error.resumeCurrentThread, false);
        assert.equal(checks.join(), 'true');
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(2), 3);
        assert.equal(fired, false);
        assert.ok(clock.runDue());
        assert.equal(fired, true);
    });

    it('executes a branch in the delay slot of an unconditional jump in Wasm', async () => {
        const outerTarget = entry + 0x400, innerTarget = entry + 0x500;
        const ordinaryJump = 0x08000000 | (outerTarget >>> 2);
        const registerJump = 0x01000008; // jr t0
        const linkRegisterJump = 0x01004009; // jalr t0, t0
        const cases = [
            [ordinaryJump | 0x04000000, 0x0c000000 | (innerTarget >>> 2)], // jal then jal
            [linkRegisterJump, linkRegisterJump],
            [registerJump, 0x07f00000], // bltzal ra, target
            [ordinaryJump, 0x50800000], // beql a0, zero, target
            [registerJump, 0x45000000], // bc1f target
            [ordinaryJump, 0x49010000], // bvt 0, target
        ];
        for (const precision of ['fast', 'accurate'] as const) {
            const {state, memory, clock} = setup([]);
            state.config.backend = 'wasm';
            state.config.vfpuPrecision = precision;
            const blocks = state.icache.prepareWasmBlocks()!;
            assert.equal(blocks.usesMemoryBus, precision === 'accurate');
            for (const [index, [outer, inner]] of cases.entries()) {
                const pc = entry + index * 16;
                memory.sw(pc, outer);
                memory.sw(pc + 4, index < 2 ? inner : inner | ((innerTarget - (pc + 8)) / 4));
                state.icache.prepareWasmRegion(pc, blocks);
            }
            await blocks.flush();
            for (let index = 0; index < cases.length; index++) for (const flag of [0, 1]) {
                const pc = entry + index * 16;
                const reset = () => {
                    state.setPC(pc);
                    state.RA = flag ? -4 : entry + 0x800;
                    state.setGPR(4, flag);
                    state.setGPR(8, outerTarget | 3);
                    state.fcr31 = flag << 23;
                    state.vfprc[VFPU_CTRL.CC] = flag;
                };
                const result = () => [state.PC, state.nPC, state.RA, state.getGPR(8), state.inBranchDelaySlot].join();
                reset();
                interpretCpuInstruction(state);
                interpretCpuInstruction(state);
                assert.equal(state.inBranchDelaySlot, false);
                const expected = result();
                reset();
                const start = clock.microseconds;
                assert.equal(blocks.execute(state, 1), false);
                assert.ok(blocks.execute(state, 2));
                assert.equal(result(), expected);
                assert.equal(Math.round((clock.microseconds - start) * 222), 2);
            }
            assert.equal(state.config.compilation.javascript.count, 0);
        }
    });

    it('executes nested transfers after conditional branches in Wasm', async () => {
        const outerTarget = entry + 0x1000, innerTarget = entry + 0x1100;
        const outerOpcodes = [
            0x10800000, // beq a0, zero
            0x50800000, // beql a0, zero
            0x04900000, // bltzal a0
            0x04930000, // bgezall a0
            0x45000000, // bc1f
            0x49030000, // bvtl 0
        ];
        const innerOpcodes = [
            0x08000000 | (innerTarget >>> 2), // j
            0x0c000000 | (innerTarget >>> 2), // jal
            0x01000008, // jr t0
            0x01004009, // jalr t0, t0
            0x10a00000, // beq a1, zero
            0x50a00000, // beql a1, zero
            0x07f00000, // bltzal ra
            0x45010000, // bc1t
            0x49000000, // bvf 0
        ];
        for (const precision of ['fast', 'accurate'] as const) {
            const {state, memory, clock} = setup([]);
            state.config.backend = 'wasm';
            state.config.vfpuPrecision = precision;
            const blocks = state.icache.prepareWasmBlocks()!;
            const cases: number[] = [];
            for (const outer of outerOpcodes) for (const [index, inner] of innerOpcodes.entries()) {
                const pc = entry + cases.length * 16;
                memory.sw(pc, outer | ((outerTarget - pc - 4) / 4));
                memory.sw(pc + 4, index < 4 ? inner : inner | ((innerTarget - pc - 8) / 4));
                // A jump survives an annulled branch-likely slot.
                if (cases.length & 1) memory.sw(pc + 8, 0x08000000 | ((innerTarget + 16) >>> 2));
                state.icache.prepareWasmRegion(pc, blocks);
                cases.push(pc);
            }
            await blocks.flush();
            for (const pc of cases) for (const outerFlag of [0, 1, -1]) for (const innerFlag of [0, 1]) {
                const reset = () => {
                    state.setPC(pc);
                    state.RA = innerFlag ? -4 : innerTarget;
                    state.setGPR(4, outerFlag);
                    state.setGPR(5, innerFlag);
                    state.setGPR(8, innerTarget | 3);
                    state.fcr31 = (outerFlag & 1) << 23;
                    state.vfprc[VFPU_CTRL.CC] = outerFlag & 1;
                };
                const result = () => [state.PC, state.nPC, state.RA, state.getGPR(8), state.inBranchDelaySlot].join();
                reset();
                const before = clock.microseconds;
                interpretCpuInstruction(state);
                let executed = 1;
                if (state.PC === pc + 4) {
                    interpretCpuInstruction(state);
                    executed++;
                }
                const cycles = executed + Math.round((clock.microseconds - before) * 222);
                const expected = result();
                reset();
                assert.equal(blocks.execute(state, 1), false);
                const start = clock.microseconds;
                assert.ok(blocks.execute(state, 3));
                assert.equal(result(), expected, `PC ${pc.toString(16)}, flags ${outerFlag},${innerFlag}`);
                assert.equal(Math.round((clock.microseconds - start) * 222), cycles);
            }
            assert.equal(state.config.compilation.javascript.count, 0);
        }
    });

    it('links integer and scalar blocks, charging branches with their slots and respecting the clock budget', async () => {
        const {state, memory, clock} = setup([
            0x24010003, // li r1, 3
            0x46020840, // add.s f1, f1, f2
            0x2421ffff, // addiu r1, r1, -1
            0x1c20fffd, // bgtz r1, entry+4
            0x24630001, // addiu r3, r3, 1
            0x03e00008, // jr ra
            0xe4810000, // swc1 f1, 0(r4)
        ]);
        state.fpr[2] = 1.25;
        state.setGPR(4, entry + 256);
        state.getFunction(entry).execute(state);
        const expected = memory.lw(entry + 256);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.setPC(entry);
        state.setGPR(3, 0);
        state.fpr[1] = 0;
        memory.sw(entry + 256, 0);
        assert.equal(blocks.execute(state, 4), false);
        const start = clock.microseconds;
        assert.equal(blocks.execute(state, 5), true);
        assert.equal(state.PC, entry + 4);
        assert.equal(state.getGPR(3), 1);
        assert.equal(blocks.execute(state, 100), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(3), 3);
        assert.equal(state.fpr[1], 3.75);
        assert.equal(memory.lw(entry + 256), expected);
        assert.equal(Math.round((clock.microseconds - start) * 222), 15);
        state.setPC(entry);
        state.config.vfpuPrecision = 'accurate';
        assert.equal(blocks.execute(state, 100), false);
        state.config.vfpuPrecision = 'fast';
        memory.setDataCacheEnabled(true);
        assert.equal(blocks.execute(state, 100), false);
        memory.setDataCacheEnabled(false);
        state.icache.invalidateRange(entry + 16, entry + 20);
        assert.equal(blocks.execute(state, 100), false);
    });

    it('shares register views across worker blocks and JS, restoring them on nested execution and errors', async () => {
        const {state, clock} = setup([
            0x24420001, // addiu v0, v0, 1
            0x44820000, // mtc1 v0, f0
            0x03e00008, // jr ra
            0x48e20000, // mtv v0, S000
        ]);
        state.getFunction(entry).execute(state);
        await state.icache.blocks!.flush();
        const child = state.clone();
        Object.defineProperty(child, 'kernelClock', {value: clock});
        child.RA += 4;
        const original = [state.gpr_f, state.fpr, state.fpr_i, state.vfpr, state.vfpr_i];
        const nested = new Error('nested exit'), done = new Error('end of slice');
        child.getFunction(child.RA).run = () => { throw nested; };
        let returns = 0;
        state.getFunction(state.RA).run = () => {
            assert.equal(state.vfpr.buffer, state.gpr_f.buffer);
            assert.equal(state.fpr.buffer, state.gpr_f.buffer);
            assert.equal(state.fpr_i[0], state.V0);
            assert.equal(state.vfpr_i[0], state.V0);
            if (++returns === 2) throw done;
            child.setPC(entry);
            child.V0 = 12;
            try { CpuExecutor.executeAtPC(child); } catch (error) { assert.equal(error, nested); }
            assert.equal(child.V0, 13);
            assert.equal(state.V0, 2);
            state.gpr_f[2] = 1;
            state.setPC(entry);
        };
        state.setPC(entry);
        const error = await assert.catchExceptionAsync(() => CpuExecutor.executeAtPC(state));
        assert.equal(error, done);
        assert.equal(returns, 2);
        assert.equal(state.V0, 0x3f800001);
        assert.equal(state.fpr_i[0], state.V0);
        assert.equal(state.vfpr_i[0], state.V0);
        [state.gpr_f, state.fpr, state.fpr_i, state.vfpr, state.vfpr_i].forEach((view, i) => assert.equal(view, original[i]));
    });

    it('keeps unordered scalar comparisons linked through a nop and a likely branch', async () => {
        for (const condition of [0x3f, 0x3d, 0x37, 0x35]) {
            const {state} = setup([
                0x46020800 | condition, // c.ngt.s, c.nge.s, c.ule.s or c.ult.s f1, f2
                0,
                0x45020001, // bc1fl +1
                0x24030001, // li r3, 1 (only when false)
                0x03e00008, 0,
            ]);
            state.getFunction(entry).execute(state);
            const blocks = state.icache.blocks!;
            await blocks.flush();
            for (const [s, t] of [[NaN, 1], [1, NaN], [0, -0], [1, 2], [Infinity, 2]]) {
                state.setPC(entry);
                state.fpr[1] = s;
                state.fpr[2] = t;
                state.setGPR(3, 0);
                const expected = condition & 2 ? !(s > t) : !(s >= t);
                state.fcr31_cc = !expected;
                assert.ok(blocks.execute(state, 4));
                assert.equal(state.PC, entry + 16);
                assert.equal(state.fcr31_cc, expected);
                assert.equal(state.getGPR(3), expected ? 0 : 1);
            }
        }
    });

    it('executes a scalar comparison before an integer branch in Wasm', async () => {
        const {state} = setup([
            0x4602083c, // c.lt.s f1, f2
            0x14800002, // bne a0, zero, entry + 16
            0x24420001, // addiu v0, v0, 1
            0x24420002, // addiu v0, v0, 2
            0x45010002, // bc1t entry + 28
            0x24420004, // addiu v0, v0, 4
            0x24420008, // addiu v0, v0, 8
            0x03e00008, 0,
        ]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        for (const taken of [false, true]) {
            for (const left of [1, 3, NaN]) {
                state.setPC(entry);
                state.fpr[1] = left;
                state.fpr[2] = 2;
                state.fcr31 = left < 2 ? 0 : 0x800000;
                state.setGPR(4, Number(taken));
                state.V0 = 0;
                assert.ok(blocks.execute(state, 3));
                assert.equal(state.PC, taken ? entry + 16 : entry + 12);
                assert.equal(state.fcr31_cc, left < 2);
                assert.equal(state.V0, 1);
                assert.ok(blocks.execute(state));
                assert.equal(state.PC, state.RA);
                assert.equal(state.V0, 5 + (taken ? 0 : 2) + (left < 2 ? 0 : 8));
            }
        }
    });

    it('keeps all scalar compare conditions and the immediately following COP1 branch in Wasm', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        for (let condition = 0; condition < 16; condition++) {
            const pc = entry + condition * 32;
            const branch = 0x45000002 | ((condition & 3) << 16); // bc1f, bc1t, bc1fl or bc1tl
            [0x46020830 | condition, branch, 0x4446f800, 0, 0, 0x03e00008, 0].forEach((word, i) => memory.sw(pc + i * 4, word));
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();
        const values = [[NaN, 1], [1, NaN], [0, -0], [1, 2], [4, -2]];
        for (let condition = 0; condition < 16; condition++) for (const [left, right] of values) {
            const pc = entry + condition * 32;
            const conditionBit = Number.isNaN(left) || Number.isNaN(right) ? !!(condition & 1) :
                !!((condition & 2) && left === right || (condition & 4) && left < right);
            for (const oldBit of [false, true]) {
                const taken = oldBit === !!(condition & 1);
                state.setPC(pc);
                state.fcr31 = 0x1042 | (Number(oldBit) << 23);
                state.fpr[1] = left;
                state.fpr[2] = right;
                state.setGPR(6, -1);
                assert.ok(blocks.execute(state, 3));
                assert.equal(state.PC, pc + (taken ? 16 : 12));
                assert.equal(state.fcr31, 0x1042 | (Number(conditionBit) << 23));
                assert.equal(state.getGPR(6), taken || !(condition & 2) ? state.fcr31 : -1);
            }
        }
    });

    it('keeps a compare and its trailing no-op in Wasm across the region limit', async () => {
        const words = new Array<number>(128).fill(0x24630001); // addiu v1, v1, 1
        words[0] = 0x1480003f; // bne a0, zero, entry + 64 * 4
        words[1] = 0;
        words[127] = 0x4602083c; // c.lt.s f1, f2
        words.push(0, 0x45030002, 0x24420001, 0, 0x03e00008, 0); // nop; bc1tl; addiu v0, v0, 1
        for (const worker of [false, true]) {
            const {state, memory, clock} = setup(words);
            state.config.backend = 'wasm';
            if (worker) state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
            const cache = state.icache;
            const blocks = cache.prepareWasmBlocks()!;
            const interior = entry + 64 * 4, hazardSlot = entry + 128 * 4, branch = hazardSlot + 4;
            assert.equal(cache.prepareWasmRegion(entry, blocks), branch);
            cache.prepareWasmRegion(branch, blocks);
            await blocks.flush();
            for (const condition of [false, true]) {
                state.setPC(interior);
                state.fcr31 = Number(!condition) << 23;
                state.fpr[1] = condition ? 1 : 3;
                state.fpr[2] = 2;
                state.V0 = 0;
                const before = clock.microseconds;
                assert.ok(blocks.execute(state, 65));
                assert.equal(state.PC, branch);
                assert.equal(state.fcr31_cc, condition);
                assert.equal(Math.round((clock.microseconds - before) * 222), 65);
                assert.ok(blocks.execute(state, 2));
                assert.equal(state.PC, branch + (condition ? 12 : 8));
                assert.equal(state.V0, Number(condition));
            }

            // The extra word is in the next I-cache line. Rewriting it into
            // an immediate COP1 branch must invalidate the preceding region.
            memory.sw(hazardSlot, 0x45030002); // bc1tl
            cache.invalidateLine(hazardSlot);
            state.setPC(interior);
            assert.equal(blocks.execute(state, 65), false);
            assert.equal(cache.prepareWasmRegion(entry, blocks), hazardSlot);
            await blocks.flush();
            state.fcr31 = 0;
            state.fpr[1] = 1;
            assert.ok(blocks.execute(state, 65));
            assert.equal(state.PC, hazardSlot);
            interpretCpuInstruction(state);
            assert.equal(state.PC, hazardSlot + 8); // The immediate branch still reads the old condition bit.
        }
    });

    it('retires a scalar compare in a delay slot before a linked COP1 branch', async () => {
        const {state} = setup([
            0x03e00008, // jr ra
            0x46020831, // c.un.s f1, f2
            0x45010002, // bc1t entry + 20
            0, 0, 0,
        ]);
        state.config.backend = 'wasm';
        state.RA = entry + 8;
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        state.icache.prepareWasmRegion(entry + 8, blocks);
        await blocks.flush();
        for (const oldBit of [false, true]) {
            state.setPC(entry);
            state.fcr31 = Number(oldBit) << 23;
            state.fpr[1] = oldBit ? 1 : NaN;
            state.fpr[2] = 2;
            assert.ok(blocks.execute(state, 20));
            assert.equal(state.PC, entry + 8);
            assert.equal(state.fcr31_cc, !oldBit);
            assert.equal(blocks.execute(state, 20), false);
            interpretCpuInstruction(state);
            interpretCpuInstruction(state);
            assert.equal(state.PC, oldBit ? entry + 20 : entry + 16);
        }
    });

    it('keeps blocks linked across directed rounding and matches the live scalar result and flags', async () => {
        const {state} = setup([
            0x24010001, // li r1, 1
            0x46020900, // add.s f4, f1, f2
            0x46020941, // sub.s f5, f1, f2
            0x46031982, // mul.s f6, f3, f3
            0x03e00008, // jr ra
            0x460309c3, // div.s f7, f1, f3 in the delay slot
        ]);
        state.fpr[1] = 1;
        state.fpr[2] = 3 * 2 ** -25;
        state.fpr[3] = 3.1;
        const reset = (mode: number) => {
            state.setPC(entry);
            state.fcr31 = mode;
            state.setGPR(1, 0);
            state.fpr.fill(0, 4, 8);
        };
        const result = () => [state.PC, state.fcr31, state.getGPR(1), ...state.fpr_i.slice(4, 8)].join();
        const code = state.getFunction(entry);
        code.execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const mode of [1, 2, 3, 0, 0x01000001, 0x81, 0xe00, 0]) {
            reset(mode);
            code.execute(state);
            const expected = result();
            reset(mode);
            assert.equal(blocks.execute(state, 6), true);
            assert.equal(result(), expected);
        }
    });

    it('keeps scalar flush and exception flags in linked blocks with nearest rounding', async () => {
        const {state} = setup([
            0x46020902, // mul.s f4, f1, f2
            0x03e00008, // jr ra
            0x46031143, // div.s f5, f2, f3 in the delay slot
        ]);
        state.fpr[1] = -(2 ** -126);
        state.fpr[2] = 0.5;
        state.fpr[3] = 0;
        const code = state.getFunction(entry);
        code.execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const control of [0x01000000, 0xe00, 0x01000e00, 0]) {
            state.setPC(entry);
            state.fcr31 = control;
            code.execute(state);
            const expected = state.fcr31;
            state.setPC(entry);
            state.fcr31 = control;
            state.fpr.fill(1, 4, 6);
            assert.ok(blocks.execute(state, 3));
            assert.equal(state.PC, state.RA);
            assert.equal(state.fpr_i[4] >>> 0, control & 0x01000000 ? 0x80000000 : 0x80400000);
            assert.equal(state.fpr[5], Infinity);
            assert.equal(state.fcr31, expected);
        }
    });

    it('links local branches across a dispatch slot collision and invalidates the whole region', async () => {
        if (!supportsWasmTailCalls()) return;
        const {state, memory} = setup([
            0x10200002, // beq r1, r0, entry+12
            0x24420001, // addiu r2, r2, 1
            0x24420002, // addiu r2, r2, 2
            0x03e00008, // jr ra
            0x24420004, // addiu r2, r2, 4
        ]);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const alias = entry + 12 + 0x400000;
        memory.sw(alias, 0x03e00008);
        memory.sw(alias + 4, 0x24020063);
        state.setPC(alias);
        state.getFunction(alias).execute(state);
        await blocks.flush();
        state.setGPR(2, 0);
        state.setPC(entry);
        assert.ok(blocks.execute(state, 4));
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(2), 5);
        state.icache.invalidateRange(entry + 16, entry + 20);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 4), false);
        state.setPC(alias);
        assert.ok(blocks.execute(state, 2));
        assert.equal(state.getGPR(2), 99);
    });

    it('recovers displaced worker blocks without reviving stale instructions after invalidation', async () => {
        const {state, memory} = setup([0x03e00008, 0x24020001]); // jr ra / li r2, 1
        const other = entry + 0x400000;
        memory.sw(other, 0x03e00008);
        memory.sw(other + 4, 0x24020002);
        for (const pc of [entry, other]) {
            state.setPC(pc);
            state.getFunction(pc).execute(state);
            await state.icache.blocks!.flush();
        }
        const {entryTags} = state.icache.blocks as unknown as {entryTags: Uint16Array};
        assert.equal(entryTags?.byteLength, 2 * 1024 * 1024);
        for (const badPc of [other + 1, (other | 0x80000000) >>> 0]) {
            state.setPC(badPc);
            assert.equal(state.icache.blocks!.execute(state, 2), false);
        }
        const run = (pc: number, result: number) => {
            state.setPC(pc);
            state.setGPR(2, 0);
            assert.ok(state.icache.blocks!.execute(state, 2));
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(2), result);
        };
        run(entry, 1);
        run(other, 2);
        state.icache.invalidateLine(entry + 4);
        state.setPC(entry);
        assert.equal(state.icache.blocks!.execute(state, 2), false);
        run(other, 2);

        memory.sw(entry + 4, 0x24020003);
        state.setPC(entry);
        state.getFunction(entry).execute(state);
        await state.icache.blocks!.flush();
        run(entry, 3);
        state.icache.invalidateRange(entry, entry + 8);
        run(other, 2);
    });

    it('checks full PCs, annuls untaken likely slots and keeps aliased RAM coherent', async () => {
        const {state, memory} = setup([
            0x50200002, // beql r1, r0, entry+12
            0x24840004, // addiu r4, r4, 4
            0x2402002a, // li r2, 42
            0x03e00008, // jr ra
            0xac820000, // sw r2, 0(r4)
        ]);
        state.setGPR(4, entry + 256);
        state.setGPR(1, 1);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const alias = (entry + 256) | 0x40000000;
        state.setGPR(4, alias);
        memory.sw(alias, 0);
        state.setPC(entry + 0x400000);
        assert.equal(blocks.execute(state, 20), false);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 20), true);
        assert.equal(state.getGPR(4), alias);
        assert.equal(memory.lw(entry + 256), 42);
        state.setPC(entry);
        state.setGPR(1, 0);
        state.setGPR(2, 123);
        assert.equal(blocks.execute(state, 20), true);
        assert.equal(state.getGPR(4), alias + 4);
        assert.equal(memory.lw(entry + 260), 123);
    });

    it('links past an annulled BREAK and delivers a taken BREAK from Wasm', async () => {
        for (const prefix of [[], [0x24630001]]) { // addiu v1, v1, 1
            const {state, clock} = setup([
                ...prefix,
                0x50200002, // beql r1, zero, branch+12
                0x0000000d, // break
                0x2402002a, // addiu v0, zero, 42
                0x03e00008, // jr ra
                0,          // nop
            ]);
            state.config.backend = 'wasm';
            const branch = entry + prefix.length * 4;
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();

            state.setGPR(1, 1);
            const budget = prefix.length + 5;
            const first = clock.microseconds;
            assert.ok(blocks.execute(state, budget));
            assert.equal(state.PC, state.RA);
            assert.equal(state.V0, 42);
            assert.equal(Math.round((clock.microseconds - first) * 222), budget);

            state.setPC(entry);
            state.setGPR(1, 0);
            state.setGPR(3, 0);
            const beforeBreak = clock.microseconds;
            const error = await assert.catchExceptionAsync(() => blocks.execute(state, budget));
            assert.ok(CpuBreakException.is(error));
            assert.equal(state.PC, branch + 12);
            assert.equal(state.nPC, branch + 16);
            assert.equal(state.getGPR(3), prefix.length);
            assert.equal(Math.round((clock.microseconds - beforeBreak) * 222), prefix.length + 1);
            assert.equal(state.config.compilation.javascript.count, 0);
        }
    });

    it('delivers the exact BREAK PC after publishing registers in ordinary and taken delay-slot code', async () => {
        const {state, memory, clock} = setup([]);
        const cases = [
            [0x2402002a, 0x0000000d],             // addiu, break
            [0x2402002a, 0x10000003, 0x0000000d], // addiu, beq, break
        ];
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const entries = cases.map((words, index) => {
            const start = entry + index * 0x80;
            words.forEach((word, i) => memory.sw(start + i * 4, word));
            state.icache.prepareWasmRegion(start, blocks);
            return start;
        });
        await blocks.flush();
        const handler = entry + 0x800;
        for (const [index, start] of entries.entries()) {
            const before = clock.microseconds;
            const budget = cases[index].length;
            const report: number[] = [];
            state.break = (pc, delayed) => {
                report.push(pc, Number(delayed), state.PC, state.V0, Math.round((clock.microseconds - before) * 222));
                state.setPC(handler);
            };
            state.V0 = 0;
            state.setPC(start);
            assert.equal(blocks.execute(state, budget), true);
            assert.equal(state.PC, handler);
            const resume = index ? start + 20 : start + 8;
            assert.equal(report.join(), [start + (budget - 1) * 4, index, resume, 42, budget - 1].join());
            assert.equal(Math.round((clock.microseconds - before) * 222), budget);
        }
    });

    it('uses the coherent physical RAM backing while keeping MMIO aliases on the bus', async () => {
        const {state, memory} = setup([
            0x8c820000, // lw v0, 0(a0)
            0x03e00008, // jr ra
            0xac820004, // sw v0, 4(a0)
        ]);
        const base = entry + 256;
        const load = memory.lw.bind(memory), store = memory.sw.bind(memory);
        store(base, 0x12345678);
        state.setGPR(4, base);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const bus: number[] = [];
        memory.lw = address => { bus.push(address); return load(address); };
        memory.sw = (address, value) => { bus.push(address); store(address, value); };
        for (const mask of [0, 0x40000000, 0x80000000]) {
            state.setPC(entry);
            state.setGPR(4, base | mask);
            store(base + 4, 0);
            assert.ok(blocks.execute(state, 3));
            assert.equal(state.getGPR(2), 0x12345678);
            assert.equal(load(base + 4), 0x12345678);
        }
        assert.equal(bus.length, 0);

        const mmio = base | 0x10000000;
        const writes: [number, number][] = [];
        memory.wordMmio = {
            readWord: address => address === mmio ? 123 : undefined,
            writeWord: (address, value) => { writes.push([address, value]); return true; },
        };
        state.setPC(entry);
        state.setGPR(4, mmio | 0x40000000);
        assert.ok(blocks.execute(state, 3));
        assert.equal(state.getGPR(2), 123);
        assert.equal(writes.join(), `${mmio + 4},123`);
        assert.equal(load(base + 4), 0x12345678);
    });

    it('shares the Wasm guard for isolated integer and float word stores', async () => {
        const words: number[] = [];
        for (let offset = 0; offset < 64; offset += 4) words.push(0xac820000 | offset, 0xe4a10000 | offset);
        words.push(0x03e00008, 0);
        const {state, memory, clock} = setup(words);
        state.config.backend = 'wasm';
        let size = 0;
        state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions,
            ({bytes}) => { size += bytes.length; });
        const blocks = Object_definePropertyTemporarilly(globalThis, 'navigator',
            {configurable: true, value: {userAgent: 'Mozilla/5.0 AppleWebKit/605.1.15'}},
            () => state.icache.prepareWasmBlocks()!);
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const data = entry + 0x1000, integer = 0x83745678 | 0, floatBits = 0x7f800123;
        state.setGPR(4, (data | 0x40000000) + 3);
        state.setGPR(5, ((data + 64) | 0x80000000) + 1);
        state.V0 = integer;
        state.fpr_i[1] = floatBits;
        const bus: number[] = [];
        const store = memory.sw.bind(memory);
        memory.sw = (address, value) => { bus.push(address); store(address, value); };
        const before = clock.microseconds;

        assert.ok(blocks.execute(state, words.length));
        assert.equal(Math.round((clock.microseconds - before) * 222), words.length);
        assert.equal(state.PC, state.RA);
        assert.equal(bus.length, 0);
        for (let offset = 0; offset < 64; offset += 4) {
            assert.equal(memory.lw(data + offset), integer);
            assert.equal(memory.lw(data + 64 + offset), floatBits);
        }
        assert.ok(size < 1200, 'Shared stores exceeded their module size budget: ' + size);

        const mmio = data | 0x10000000;
        const writes: [number, number][] = [];
        memory.wordMmio = {
            readWord: () => undefined,
            writeWord: (address, value) => { writes.push([address, value]); return true; },
        };
        state.setPC(entry);
        const integerBus = (mmio | 0x40000000) + 3, floatBus = ((mmio + 64) | 0x80000000) + 1;
        state.setGPR(4, integerBus);
        state.setGPR(5, floatBus);
        assert.ok(blocks.execute(state, words.length));
        const expectedBus: number[] = [];
        const expectedWrites: [number, number][] = [];
        for (let offset = 0; offset < 64; offset += 4) {
            expectedBus.push(integerBus + offset, (floatBus + offset) | 0);
            expectedWrites.push([mmio + offset, integer], [mmio + 64 + offset, floatBits]);
        }
        assert.equal(bus.join(), expectedBus.join());
        assert.equal(JSON.stringify(writes), JSON.stringify(expectedWrites));
        assert.equal(memory.lw(data), integer);
        assert.equal(memory.lw(data + 64), floatBits);
    });

    it('elides data-cache allocation and fill only with coherent RAM', async () => {
        const words = [
            0xbc980000, // cache 0x18, 0(a0)
            0xbc9e0008, // cache 0x1e, 8(a0)
            0x2402002a, // addiu v0, zero, 42
            0x03e00008, // jr ra
            0xbc880010, // cache 0x08, 16(a0)
        ];
        const {state, clock} = setup(words);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const calls: [number, number][] = [];
        state.cache = (address, operation, offset) => { calls.push([address + offset, operation]); };
        state.setGPR(4, entry + 256);
        const start = clock.microseconds;
        assert.ok(blocks.execute(state, 5));
        assert.equal(Math.round((clock.microseconds - start) * 222), 5);
        assert.equal(state.V0, 42);
        assert.equal(state.PC, state.RA);
        assert.equal(calls.join(), String([entry + 272, 8]));

        const accurate = setup(words);
        accurate.memory.setDataCacheEnabled(true);
        accurate.state.config.backend = 'wasm';
        accurate.state.config.vfpuPrecision = 'accurate';
        const cached = accurate.state.icache.prepareWasmBlocks()!;
        accurate.state.icache.prepareWasmRegion(entry, cached);
        await cached.flush();
        accurate.state.setGPR(4, entry + 256);
        assert.equal(accurate.memory.probeDataCache(entry + 264), false);
        assert.ok(cached.execute(accurate.state, 5));
        assert.equal(accurate.memory.probeDataCache(entry + 264), true);
    });

    it('keeps scratchpad accesses in Wasm without intercepting the MMIO alias', async () => {
        const {state, memory} = setup([
            0x8c820000, // lw v0, 0(a0)
            0xac820004, // sw v0, 4(a0)
            0x8c830004, // lw v1, 4(a0)
            0x84880001, // lh t0, 1(a0)
            0x90890002, // lbu t1, 2(a0)
            0xa4890009, // sh t1, 9(a0)
            0xa088000b, // sb t0, 11(a0)
            0x03e00008, // jr ra
            0x948a0009, // lhu t2, 9(a0)
        ]);
        const base = 0x00013ff4;
        const read = memory.lw.bind(memory), write = memory.sw.bind(memory);
        const bus: number[] = [];
        memory.lw = address => { bus.push(address); return read(address); };
        memory.sw = (address, value) => { bus.push(address); write(address, value); };
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        for (const mask of [0, 0x40000000, 0x80000000]) {
            write(base, 0x1234fedc);
            write(base + 4, 0);
            write(base + 8, 0);
            state.setPC(entry);
            state.setGPR(4, (base | mask) >>> 0);
            assert.ok(blocks.execute(state, 9));
            assert.equal(state.getGPR(3), 0x1234fedc);
            assert.equal(state.getGPR(8), -292);
            assert.equal(state.getGPR(9), 0x34);
            assert.equal(state.getGPR(10), 0x34);
            assert.equal(read(base + 8) >>> 0, 0xdc000034);
        }
        assert.equal(bus.length, 0);
        const mmio = base | 0x10000000;
        const writes: [number, number][] = [];
        memory.wordMmio = {
            readWord: address => address === mmio ? 123 : address === mmio + 4 ? 456 : undefined,
            writeWord: (address, value) => { writes.push([address, value]); return true; },
        };
        state.setPC(entry);
        state.setGPR(4, mmio | 0x40000000);
        assert.ok(blocks.execute(state, 9));
        assert.equal(state.getGPR(2), 123);
        assert.equal(state.getGPR(3), 456);
        assert.equal(writes.join(), String([mmio + 4, 123]));
    });

    it('guards a run of word accesses together and preserves order on the bus', async () => {
        const {state, memory, clock} = setup([
            0x8c86fffc, // lw r6, -4(r4)
            0xe4800000, // swc1 f0, 0(r4)
            0x8c840004, // lw r4, 4(r4)
            0xac860000, // sw r6, 0(r4), using the new base
            0x03e00008, // jr ra
            0,          // nop
        ]);
        const base = entry + 0x100, destination = entry + 0x200;
        const value = 0x12345678, floatBits = 0xffc00012 | 0;
        const read = memory.lw.bind(memory), write = memory.sw.bind(memory);
        write(base - 4, value);
        write(base + 4, destination);
        state.fpr_i[0] = floatBits;
        state.setGPR(4, base);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();

        const accesses: [string, number][] = [];
        const edge = Memory.MAIN_OFFSET + memory.mainRamSize;
        const straddlingBase = (edge - 4) | 0x40000002;
        memory.lw = address => {
            accesses.push(['read', address]);
            return address === straddlingBase + 4 ? destination : read(address);
        };
        memory.sw = (address, value) => {
            accesses.push(['write', address]);
            write(address, value);
        };
        write(edge - 8, value);
        for (const address of [base | 0x40000002, straddlingBase]) {
            state.setPC(entry);
            state.setGPR(4, address);
            write(address, 0);
            write(destination, 0);
            const start = clock.microseconds;
            assert.ok(blocks.execute(state, 6));
            assert.equal(state.PC, state.RA);
            assert.equal(Math.round((clock.microseconds - start) * 222), 6);
            assert.equal(state.getGPR(4), destination);
            assert.equal(read(address), floatBits);
            assert.equal(read(destination), value);
            assert.equal(JSON.stringify(accesses), JSON.stringify(address === straddlingBase ? [
                ['read', address - 4], ['write', address], ['read', address + 4],
            ] : []));
        }
    });

    it('publishes compiled VRAM stores before the bus handles a GE-owned page', async () => {
        const {state, memory} = setup([
            0xac820000, // sw r2, 0(r4)
            0xac830004, // sw r3, 4(r4)
            0,
            0x8ce60000, // lw r6, 0(r7)
            0xe4800008, // swc1 f0, 8(r4)
            0x03e00008, // jr ra
            0xac85000c, // sw r5, 12(r4)
        ]);
        state.setGPR(4, entry + 0x100);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const pages = workerVramPages(memory)!;
        const stores: number[] = [];
        const store = memory.sw.bind(memory);
        memory.sw = (address, value) => {
            stores.push(address);
            store(address, value);
        };
        const owned: number[] = [];
        memory.setVramAccessHandler((address, size, writing) => {
            assert.ok(writing);
            assert.equal(size, 4);
            owned.push(address);
        }, pages);
        const device = 0x10000000;
        state.setGPR(7, device);
        memory.wordMmio = {
            readWord: address => {
                assert.equal(address, device);
                assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start, end: start + 8}]));
                Atomics.store(pages, 1, 1);
                return 42;
            },
            writeWord: () => false,
        };
        const alias = start | 0x40000000;
        state.setGPR(4, alias);
        state.setGPR(2, 123);
        state.setGPR(3, 456);
        state.fpr_i[0] = 0xffc00012;
        state.setGPR(5, 789);
        state.setPC(entry);
        assert.ok(blocks.execute(state, 7));
        assert.equal(stores.join(), [alias + 8, alias + 12].join());
        assert.equal(owned.join(), [start + 8, start + 12].join());
        assert.equal(state.getGPR(6), 42);
        assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start: start + 8, end: start + 16}]));
        memory.setVramAccessHandler();
        assert.equal([0, 4, 8, 12].map(offset => memory.lw(start + offset) >>> 0).join(), [123, 456, 0xffc00012, 789].join());

        stores.length = 0;
        state.setPC(entry);
        assert.ok(blocks.execute(state, 7));
        assert.equal(stores.join(), [alias, alias + 4, alias + 8, alias + 12].join());
    });

    it('batches sparse VRAM stores and publishes exact ranges before moving to another group', async () => {
        const {state, memory} = setup([
            0xac820000, // sw r2, 0(r4)
            0xac830008, // sw r3, 8(r4)
            0xac82000c, // sw r2, 12(r4)
            0xac83007c, // sw r3, 124(r4)
            0xac820080, // sw r2, 128(r4)
            0x03e00008, // jr ra
            0xac830088, // sw r3, 136(r4)
        ]);
        state.setGPR(4, entry + 0x100);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = start | 0x40000000;
        const store = memory.sw.bind(memory);
        store(start + 4, 321);
        memory.takeCpuVramWriteRanges();
        memory.setVramAccessHandler(() => { throw new Error('The GE does not own this page'); }, workerVramPages(memory));
        const busWrites: number[] = [];
        memory.sw = (address, value) => {
            busWrites.push(address);
            assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([
                {start, end: start + 4},
                {start: start + 8, end: start + 16},
                {start: start + 124, end: start + 128},
            ]));
            store(address, value);
        };
        state.setGPR(4, alias);
        state.setGPR(2, 123);
        state.setGPR(3, 456);
        state.setPC(entry);
        assert.ok(blocks.execute(state, 7));
        assert.equal(state.PC, state.RA);
        assert.equal(busWrites.join(), String(alias + 128));
        assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([
            {start: start + 128, end: start + 132},
            {start: start + 136, end: start + 140},
        ]));
        assert.equal([0, 4, 8, 12, 124, 128, 132, 136].map(offset => memory.lw(start + offset)).join(),
            [123, 321, 456, 123, 456, 123, 0, 456].join());
    });

    it('keeps clean VRAM word loads in Wasm and observes live GE ownership', async () => {
        const words = [
            0xac820000, // sw v0, 0(a0)
            0x8c880000, // lw t0, 0(a0)
            0xc4810004, // lwc1 f1, 4(a0)
            0x8c890008, // lw t1, 8(a0)
            0x8caa0000, // lw t2, 0(a1)
            0x03e00008, // jr ra
            0x8c8b0000, // lw t3, 0(a0)
        ];
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = (start | 0x40000000) + 1;
        const pages = workerVramPages(memory)!;
        const load = memory.lw.bind(memory), owned: number[] = [], bus: number[] = [];
        memory.sw(start + 4, 0xffc00012);
        memory.sw(start + 8, 456);
        memory.takeCpuVramWriteRanges();
        const backing = memory.physicalViewRange(start, 4);
        memory.setVramAccessHandler((address, size, writing) => {
            assert.equal(writing, false);
            assert.equal(size, 4);
            owned.push(address);
            new DataView(backing.buffer, backing.start, 4).setUint32(0, 789, true);
        }, pages);
        memory.lw = address => { bus.push(address); return load(address); };
        const device = 0x10000000;
        memory.wordMmio = {
            readWord: address => {
                assert.equal(address, device);
                assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start, end: start + 4}]));
                Atomics.store(pages, 1, 1);
                return 42;
            },
            writeWord: () => false,
        };
        state.setPC(entry);
        state.setGPR(2, 123);
        state.setGPR(4, alias);
        state.setGPR(5, device);
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.PC, state.RA);
        assert.equal(bus.join(), [device, alias].join());
        assert.equal(owned.join(), String(start));
        assert.equal([8, 9, 10, 11].map(register => state.getGPR(register)).join(), [123, 456, 42, 789].join());
        assert.equal(state.fpr_i[1] >>> 0, 0xffc00012);
    });

    it('keeps clean narrow VRAM loads in Wasm and falls back for mirrors and owned pages', async () => {
        const words = [
            0x80880000, // lb t0, 0(a0)
            0x94890000, // lhu t1, 0(a0)
            0x908a0001, // lbu t2, 1(a0)
            0x848b0002, // lh t3, 2(a0)
            0x80cc0000, // lb t4, 0(a2)
            0x8cad0000, // lw t5, 0(a1)
            0x03e00008, // jr ra
            0x948e0000, // lhu t6, 0(a0)
        ];
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = (start | 0x40000000) + 1;
        const mirror = start + Memory.EDRAM_SIZE;
        const device = 0x10000000;
        const pages = workerVramPages(memory)!;
        memory.sw(start, 0x80fe9103);
        const mirroredByte = memory.lb(mirror);
        const backing = memory.physicalViewRange(start, 4);
        const owned: number[] = [];
        memory.setVramAccessHandler((address, size, writing) => {
            assert.equal(writing, false);
            assert.equal(size, 2);
            owned.push(address);
            new DataView(backing.buffer, backing.start, 4).setUint32(0, 0x1234fedc, true);
        }, pages);
        const bus: number[] = [];
        for (const method of ['lb', 'lbu', 'lh', 'lhu'] as const) {
            const read = memory[method].bind(memory);
            memory[method] = address => { bus.push(address); return read(address); };
        }
        memory.wordMmio = {
            readWord: address => {
                assert.equal(address, device);
                Atomics.store(pages, 1, 1);
                return 42;
            },
            writeWord: () => false,
        };
        state.setGPR(4, alias);
        state.setGPR(5, device);
        state.setGPR(6, mirror);
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal([8, 9, 10, 11, 12, 13, 14].map(register => state.getGPR(register)).join(),
            [-111, 0x9103, 0xfe, 0x80fe - 0x10000, mirroredByte, 42, 0xfedc].join());
        assert.equal(owned.join(), String(start));
        assert.equal(bus.join(), [mirror, alias].join());
    });

    it('keeps grouped VRAM stores direct until the GE takes ownership', async () => {
        const {state, memory} = setup([
            0xac820000, // sw r2, 0(r4)
            0xe4800004, // swc1 f0, 4(r4)
            0xac830008, // sw r3, 8(r4)
            0x8cc5000c, // lw r5, 12(r6), through the mirrored VRAM bank
            0xac850010, // sw r5, 16(r4)
            0x03e00008, // jr ra
            0,          // nop
        ]);
        state.setGPR(4, entry + 0x100);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = start | 0x40000000;
        const pages = workerVramPages(memory)!;
        const store = memory.sw.bind(memory), load = memory.lw.bind(memory);
        const busWrites: number[] = [];
        store(start + 12, 42);
        const owned: number[] = [];
        memory.setVramAccessHandler((address, size, writing) => {
            assert.equal(size, 4);
            assert.ok(writing);
            owned.push(address);
        }, pages);
        const mirror = alias + 2 * Memory.EDRAM_SIZE;
        memory.lw = address => {
            assert.equal(address, mirror + 12);
            assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start, end: start + 12}]));
            const value = load(address);
            Atomics.store(pages, 1, 1);
            return value;
        };
        memory.sw = (address, value) => {
            busWrites.push(address);
            store(address, value);
        };
        memory.takeCpuVramWriteRanges();
        state.setPC(entry);
        state.setGPR(4, alias);
        state.setGPR(6, mirror);
        state.setGPR(2, 123);
        state.setGPR(3, 456);
        state.fpr_i[0] = 0xffc00012;
        assert.ok(blocks.execute(state, 7));
        assert.equal(busWrites.join(), String(alias + 16));
        assert.equal(owned.join(), String(start + 16));
        assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start: start + 16, end: start + 20}]));
        memory.setVramAccessHandler();
        assert.equal([0, 4, 8, 12, 16].map(offset => load(start + offset) >>> 0).join(), [123, 0xffc00012, 456, 42, 42].join());
    });

    it('coalesces exact VRAM halfword stores across the dirty mask boundaries', async () => {
        const words = [
            0xac820000, // sw v0, 0(a0)
            0xa4830006, // sh v1, 6(a0)
            0xa486003e, // sh a2, 62(a0)
            0xa4870040, // sh a3, 64(a0)
            0xa486007e, // sh a2, 126(a0)
            0xa4870080, // sh a3, 128(a0)
            0x8ca80000, // lw t0, 0(a1)
            0x03e00008, // jr ra
            0xa483000a, // sh v1, 10(a0)
        ];
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = start | 0x40000000;
        const device = 0x10000000;
        const pages = workerVramPages(memory)!;
        const store = memory.sh.bind(memory), slowStores: number[] = [], owned: number[] = [];
        store(start + 4, 0x4321);
        memory.takeCpuVramWriteRanges();
        memory.sh = (address, value) => { slowStores.push(address); store(address, value); };
        memory.setVramAccessHandler((address, size, writing) => {
            assert.equal(writing, true);
            assert.equal(size, 2);
            owned.push(address);
        }, pages);
        memory.wordMmio = {
            readWord: address => {
                assert.equal(address, device);
                assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([
                    {start, end: start + 4}, {start: start + 6, end: start + 8},
                    {start: start + 62, end: start + 66}, {start: start + 126, end: start + 130},
                ]));
                Atomics.store(pages, 1, 1);
                return 42;
            },
            writeWord: () => false,
        };
        state.setPC(entry);
        state.setGPR(2, 0x12345678);
        state.setGPR(3, 0xabcd7777);
        state.setGPR(4, alias);
        state.setGPR(5, device);
        state.setGPR(6, 0x5678);
        state.setGPR(7, 0x9876);
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(slowStores.join(), [alias + 128, alias + 10].join());
        assert.equal(owned.join(), String(start + 10));
        assert.equal(state.getGPR(8), 42);
        assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start: start + 10, end: start + 12}]));
        memory.setVramAccessHandler();
        assert.equal([4, 6, 10, 62, 64, 126, 128].map(offset => memory.lhu(start + offset)).join(),
            [0x4321, 0x7777, 0x7777, 0x5678, 0x9876, 0x5678, 0x9876].join());
    });

    it('coalesces exact VRAM byte stores alongside wider stores in Wasm', async () => {
        const words = [
            0xa082001f, // sb v0, 31(a0)
            0xa0830020, // sb v1, 32(a0)
            0xa486003e, // sh a2, 62(a0)
            0xac820040, // sw v0, 64(a0)
            0xa083007f, // sb v1, 127(a0)
            0xa0820080, // sb v0, 128(a0)
            0x8ca80000, // lw t0, 0(a1)
            0x03e00008, // jr ra
            0xa0830001, // sb v1, 1(a0)
        ];
        const {state, memory} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();

        const start = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_PAGE_SIZE;
        const alias = start | 0x40000000;
        const device = 0x10000000;
        const pages = workerVramPages(memory)!;
        const store = memory.sb.bind(memory), slowStores: number[] = [], owned: number[] = [];
        store(start + 30, 0x9a);
        store(start + 33, 0x9b);
        memory.takeCpuVramWriteRanges();
        memory.sb = (address, value) => { slowStores.push(address); store(address, value); };
        memory.setVramAccessHandler((address, size, writing) => {
            assert.equal(writing, true);
            assert.equal(size, 1);
            owned.push(address);
        }, pages);
        memory.wordMmio = {
            readWord: address => {
                assert.equal(address, device);
                assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([
                    {start: start + 31, end: start + 33}, {start: start + 62, end: start + 68},
                    {start: start + 127, end: start + 129},
                ]));
                Atomics.store(pages, 1, 1);
                return 42;
            },
            writeWord: () => false,
        };
        state.setPC(entry);
        state.setGPR(2, 0x12345678);
        state.setGPR(3, 0xabcdef03);
        state.setGPR(4, alias);
        state.setGPR(5, device);
        state.setGPR(6, 0x7654);
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(slowStores.join(), [alias + 128, alias + 1].join());
        assert.equal(owned.join(), String(start + 1));
        assert.equal(state.getGPR(8), 42);
        assert.equal(JSON.stringify(memory.takeCpuVramWriteRanges()), JSON.stringify([{start: start + 1, end: start + 2}]));
        memory.setVramAccessHandler();
        assert.equal([1, 30, 31, 32, 33, 127, 128].map(offset => memory.lbu(start + offset)).join(),
            [3, 0x9a, 0x78, 3, 0x9b, 3, 0x78].join());
        assert.equal(memory.lhu(start + 62), 0x7654);
        assert.equal(memory.lw(start + 64), 0x12345678);
    });

    for (const [mnemonic, opcode, first, last] of [
        ['lh', 0x84000000, -32767, -4], ['lhu', 0x94000000, 32769, 65532],
    ] as const) {
        it(`groups consecutive ${mnemonic} reads without skipping bus accesses or changing their order`, async () => {
            const words = [
                opcode | 0x00850000, // load r5, 0(r4)
                opcode | 0x00800002, // load r0, 2(r4)
                opcode | 0x00840004, // load r4, 4(r4)
                0x00803821,          // addu r7, r4, r0
                0x03e00008,          // jr ra
                0,                   // nop
            ];
            const {state, memory, clock} = setup(words);
            const ram = entry + 256;
            const vram = Memory.DEFAULT_FRAME_ADDRESS + 16;
            for (const address of [ram, vram]) {
                memory.sh(address, 0x8001);
                memory.sh(address + 2, 0x7654);
                memory.sh(address + 4, 0xfffc);
            }
            state.setGPR(4, ram);
            state.getFunction(entry).execute(state);
            const blocks = state.icache.blocks!;
            const env = blocks['imports'].env as {transfer: (op: number, registers: number, address: number) => void};
            const transfer = env.transfer;
            let transfers = 0;
            env.transfer = (op, registers, address) => {
                transfers++;
                transfer(op, registers, address);
            };
            await blocks.flush();

            const addresses: number[] = [];
            const read = memory[mnemonic].bind(memory);
            memory[mnemonic] = address => { addresses.push(address); return read(address); };
            for (const address of [ram, vram]) {
                const alias = address | 0x40000001;
                state.setPC(entry);
                state.setGPR(4, alias);
                const start = clock.microseconds;
                assert.ok(blocks.execute(state, words.length));
                assert.equal(state.PC, state.RA);
                assert.equal(Math.round((clock.microseconds - start) * 222), words.length);
                assert.equal(state.getGPR(0), 0);
                assert.equal(state.getGPR(5), first);
                assert.equal(state.getGPR(7), last);
                assert.equal(addresses.join(), address === vram ? [alias, alias + 2, alias + 4].join() : '');
                assert.equal(transfers, address === vram ? 1 : 0);
            }
        });
    }

    it('merges both sides of unaligned words and preserves the branch target in a load delay slot', async () => {
        const {state, memory} = setup([
            0x98850000, // lwr r5, 0(r4)
            0x88860000, // lwl r6, 0(r4)
            0x98870000, // lwr r7, 0(r4)
            0x03e00008, // jr ra
            0x88870003, // lwl r7, 3(r4)
        ]);
        const base = entry + 256, seed = 0x87654321;
        memory.sw(base, 0x89abcdef);
        memory.sw(base + 4, 0xfedcba98);
        state.setGPR(4, base);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const alias of [0, 0x40000000]) for (let offset = 0; offset < 4; offset++) {
            const address = (base + offset) | alias;
            state.setPC(entry);
            state.setGPR(4, address);
            for (let i = 5; i <= 7; i++) state.setGPR(i, seed);
            assert.equal(blocks.execute(state, 5), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(5), memory.lwr(address, seed));
            assert.equal(state.getGPR(6), memory.lwl(address, seed));
            assert.equal(state.getGPR(7), memory.lwl(address + 3, memory.lwr(address, seed)));
        }
    });

    it('merges unaligned stores in RAM and VRAM, including a return delay slot', async () => {
        const {state, memory} = setup([
            0xa8850003, // swl r5, 3(r4)
            0x03e00008, // jr ra
            0xb8850000, // swr r5, 0(r4)
        ]);
        state.setGPR(4, entry + 256);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const base of [entry + 256, Memory.DEFAULT_FRAME_ADDRESS]) for (let offset = 0; offset < 4; offset++) {
            const expected = new Uint8Array(8).fill(0x55);
            expected.set([0x98, 0xba, 0xdc, 0xfe], offset);
            memory.sw(base, 0x55555555);
            memory.sw(base + 4, 0x55555555);
            state.setPC(entry);
            state.setGPR(4, (base + offset) | 0x40000000);
            state.setGPR(5, 0xfedcba98);
            assert.ok(blocks.execute(state, 3));
            assert.equal(state.PC, state.RA);
            assert.equal(expected.join(), expected.map((_, i) => memory.lbu(base + i)).join());
        }
    });

    it('executes all multiply-accumulate forms and HI/LO moves in native Wasm', async () => {
        for (const [opcode, unsigned, subtract] of [
            [0x1c, false, false], [0x1d, true, false], [0x2e, false, true], [0x2f, true, true],
        ] as const) {
            const {state} = setup([
                0x00800011, // mthi r4
                0x00a00013, // mtlo r5
                0x03e00008, // jr ra
                0x00c70000 | opcode, // madd/maddu/msub/msubu r6, r7
            ]);
            state.config.backend = 'wasm';
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            for (const [hi, lo, left, right] of [
                [0, 0, -1, 2],
                [0x7fffffff, -1, 1, 1],
                [-1, -1, -1, -1],
                [0, 0, 0x80000000, -1],
            ]) {
                state.setPC(entry);
                state.setGPR(4, hi);
                state.setGPR(5, lo);
                state.setGPR(6, left);
                state.setGPR(7, right);
                const operand = (value: number) => BigInt(unsigned ? value >>> 0 : value | 0);
                const accumulator = (BigInt(hi >>> 0) << BigInt(32)) | BigInt(lo >>> 0);
                const product = operand(left) * operand(right);
                const bits = accumulator + (subtract ? -product : product);
                assert.ok(blocks.execute(state, 4));
                assert.equal(state.PC, state.RA);
                assert.equal(state.LO, Number(BigInt.asIntN(32, bits)));
                assert.equal(state.HI, Number(BigInt.asIntN(32, bits >> BigInt(32))));
            }
        }
    });

    it('keeps signed and unsigned integer division linked without trapping on PSP edge cases', async () => {
        const {state} = setup([
            0x0085001a, // div r4, r5
            0x00004012, // mflo r8
            0x00004810, // mfhi r9
            0x0085001b, // divu r4, r5
            0x00005012, // mflo r10
            0x03e00008, // jr ra
            0x00005810, // mfhi r11
        ]);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const [left, right] of [[11, -3], [-11, 3], [0x80000000, -1], [0, 0], [65535, 0], [65536, 0], [-1, 0]]) {
            state.div(left, right);
            const expected = [state.LO, state.HI];
            state.divu(left, right);
            expected.push(state.LO, state.HI);
            state.setPC(entry);
            state.setGPR(4, left);
            state.setGPR(5, right);
            assert.ok(blocks.execute(state, 7));
            assert.equal(state.PC, state.RA);
            assert.equal([8, 9, 10, 11].map(reg => state.getGPR(reg)).join(), expected.join());
        }
    });

    it('keeps signed extrema, rotates and in-place bit reversal linked through a return', async () => {
        const {state} = setup([
            0x0085382c, // max r7, r4, r5
            0x0085402d, // min r8, r4, r5
            0x00244a02, // rotr r9, r4, 8
            0x00c43046, // rotrv r6, r4, r6
            0x03e00008, // jr ra
            0x7c042520, // bitrev r4, r4
        ]);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const shift of [0, 4, 36, -28]) {
            state.setPC(entry);
            state.setGPR(4, 0x89abcdef);
            state.setGPR(5, 0x76543210);
            state.setGPR(6, shift);
            assert.equal(blocks.execute(state, 6), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(7), 0x76543210);
            assert.equal(state.getGPR(8) >>> 0, 0x89abcdef);
            assert.equal(state.getGPR(9) >>> 0, 0xef89abcd);
            assert.equal(state.getGPR(6) >>> 0, shift ? 0xf89abcde : 0x89abcdef);
            assert.equal(state.getGPR(4) >>> 0, 0xf7b3d591);
        }
    });

    it('lowers leading-one counts and both byte swaps through a return delay slot', async () => {
        const words = [
            0x00803817, // clo r7, r4
            0x7c0430a0, // wsbh r6, r4
            0x00800017, // clo r0, r4
            0x7c0400a0, // wsbh r0, r4
            0x03e00008, // jr ra
            0x7c0420e0, // wsbw r4, r4
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        for (const value of [0, -1, -2, 0x80000000, 0x11223344, 0x89abcdef]) {
            const reset = () => {
                state.setPC(entry);
                state.setGPR(4, value);
                state.setGPR(6, -1);
                state.setGPR(7, -1);
            };
            const result = () => [0, 4, 6, 7].map(reg => state.getGPR(reg)).join();
            reset();
            for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
            const expected = result();

            reset();
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.PC, state.RA);
            assert.equal(result(), expected);
        }
    });

    it('compares the old link register and exposes the new link to conditional delay slots', async () => {
        for (const rt of [16, 17, 18, 19]) { // bltzal, bgezal, bltzall, bgezall
            const nonnegative = (rt & 1) !== 0, likely = (rt & 2) !== 0;
            const {state} = setup([
                0x07e00003 | (rt << 16), // branch on ra to entry+16
                0x03e02821, // move r5, ra
                0x00c00008, 0, // jr r6 / nop
                0x00c00008, 0,
            ]);
            state.setGPR(6, state.RA);
            state.RA = nonnegative ? -1 : 1;
            state.getFunction(entry).execute(state);
            const blocks = state.icache.blocks!;
            await blocks.flush();
            for (const value of [-1, 0, 1]) {
                state.setPC(entry);
                state.RA = value;
                state.setGPR(5, -1);
                const taken = (value >= 0) === nonnegative;
                assert.equal(blocks.execute(state, 2), true);
                assert.equal(state.PC, entry + (taken ? 16 : 8));
                assert.equal(state.RA, entry + 8);
                assert.equal(state.getGPR(5), taken || !likely ? entry + 8 : -1);
            }
        }
    });

    it('extracts and inserts bit fields up to the full 32-bit register width', async () => {
        const {state} = setup([
            0x7c852a00, // ext r5, r4, 8, 6
            0x7c86fd04, // ins r6, r4, 20, 12
            0x7c87f800, // ext r7, r4, 0, 32
            0x03e00008, // jr ra
            0x7c88f804, // ins r8, r4, 0, 32
        ]);
        state.setGPR(4, 0x89abcdef);
        const run = (execute: () => void) => {
            state.setPC(entry);
            state.setGPR(6, 0x76543210);
            state.setGPR(7, 0);
            state.setGPR(8, 0);
            execute();
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(5), 0x0d);
            assert.equal(state.getGPR(6) >>> 0, 0xdef43210);
            assert.equal(state.getGPR(7) >>> 0, 0x89abcdef);
            assert.equal(state.getGPR(8) >>> 0, 0x89abcdef);
        };
        run(() => state.getFunction(entry).execute(state));
        const blocks = state.icache.blocks!;
        await blocks.flush();
        run(() => assert.equal(blocks.execute(state, 5), true));
    });

    it('computes nearest scalar square roots inside Wasm with the FCR31 result flags', async () => {
        const {state} = setup([0x03e00008, 0x46000844]); // jr ra; sqrt.s f1, f1
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const sqrt = state.fpuSqrt.bind(state);
        let hostCalls = 0;
        state.fpuSqrt = arg => { hostCalls++; return sqrt(arg); };
        const cases = [0, 0x80000000, 1, 0x00800000, 0x40000000, 0x40800000,
            0x7f7fffff, 0x7f800000, 0xbf800000, 0x7f812345, 0xffc12345];
        for (const bits of cases) for (const fcr31 of [0, 0x0001f004, 0x01000080, 1, 2, 3]) {
            const reset = () => {
                state.setPC(entry);
                state.fcr31 = fcr31;
                state.fpr_i[1] = bits;
            };
            reset();
            interpretCpuInstruction(state);
            interpretCpuInstruction(state);
            const result = state.fpr_i[1], control = state.fcr31;
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, 2));
            assert.equal(state.PC, state.RA);
            assert.equal(state.fpr_i[1], result, `sqrt result for ${bits.toString(16)} with FCR31 ${fcr31.toString(16)}`);
            assert.equal(state.fcr31, control, `sqrt flags for ${bits.toString(16)} with FCR31 ${fcr31.toString(16)}`);
            const input = MathFloat.reinterpretIntAsFloat(bits);
            assert.equal(hostCalls, Number((fcr31 & 3) !== 0 || !(input >= 0)));
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('keeps vector transfers and scalar conversions linked without losing FCR31 flags', async () => {
        const {state, memory} = setup([
            0xd8810000, // lv.q C010, 0(r4)
            0xf8810011, // sv.q R001, 16(r4)
            0x48e50000, // mtv r5, S000
            0x48660000, // mfv r6, S000
            0x4600088d, // trunc.w.s f2, f1
            0x468010e0, // cvt.s.w f3, f2
            0x03e00008, // jr ra
            0x46001904, // sqrt.s f4, f3
        ]);
        state.setGPR(4, entry + 256);
        state.setGPR(5, 0x12345678);
        state.fpr[1] = 3.75;
        const snapshot = () => [state.PC, state.fcr31, state.getGPR(6), state.fpr_i[2], state.fpr_i[3], state.fpr_i[4],
            ...state.vfpr_i, ...memory.getPointerU8Array(entry + 272, 16)].join();
        for (let i = 0; i < 4; i++) memory.sw(entry + 256 + i * 4, i + 1);
        state.getFunction(entry).execute(state);
        const expected = snapshot();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.setPC(entry);
        state.setGPR(6, 0);
        state.fcr31 = 0;
        state.fpr.fill(0, 2);
        state.vfpr.fill(NaN);
        memory.getPointerU8Array(entry + 272, 16).fill(0);
        assert.equal(blocks.execute(state, 8), true);
        assert.equal(snapshot(), expected);
    });

    it('transfers raw VFPU lanes directly in aligned RAM and keeps unaligned addresses and VRAM on the bus', async () => {
        const words = [
            0xd880fff1, // lv.q R000, -16(r4)
            0xf8800001, // sv.q R000, 0(r4)
            0xc89f000f, // lv.s S733, 12(r4)
            0x4866007f, // mfv r6, S733
            0x48e5007f, // mtv r5, S733
            0x03e00008, // jr ra
            0xe89f0013, // sv.s S733, 16(r4)
        ];
        const {state, memory} = setup(words);
        const ram = entry + 256;
        const bits = state.vfpr_i, floats = state.vfpr;
        state.setGPR(4, ram);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const load = memory.loadQuad.bind(memory);
        const reads: number[] = [];
        Object_definePropertyTemporarilly(memory, 'loadQuad', {
            configurable: true, value: (...args: Parameters<typeof load>) => {
                reads.push(args[0]);
                load(...args);
            },
        }, () => {
            for (const address of [ram, ram + 4, ram | 0x40000000, Memory.DEFAULT_FRAME_ADDRESS + 16]) {
                state.setPC(entry);
                state.setGPR(4, address);
                state.setGPR(5, 0x80000000);
                state.setVpfxd(0xf00);
                bits.fill(-1);
                const input = [address, -7, 42, 0x7f800123];
                input.forEach((value, i) => memory.sw(address - 16 + 4 * i, value));
                assert.ok(blocks.execute(state, words.length));
                assert.equal(state.vfpr_i, bits);
                assert.equal(state.vfpr, floats);
                assert.equal(bits.slice(0, 4).join(), input.join());
                input.forEach((value, i) => assert.equal(memory.lw(address + 4 * i), value));
                assert.equal(state.getGPR(6), input[3]);
                assert.equal(bits[127], -0x80000000);
                assert.equal(memory.lw(address + 16), -0x80000000);
                assert.equal(state.vfprc[VFPU_CTRL.DPREFIX], 0xf00);
            }
        });
        assert.equal(reads.join(), [ram - 12, Memory.DEFAULT_FRAME_ADDRESS].join());

        // A failed VRAM store must not leave the thread using the worker's scratch registers.
        const failure = new Error('VRAM write failed');
        state.setPC(entry);
        bits.fill(0);
        const error = await assert.catchExceptionAsync(() => Object_definePropertyTemporarilly(memory, 'storeQuad', {
            configurable: true, value: () => { throw failure; },
        }, () => blocks.execute(state, words.length)));
        assert.equal(error, failure);
        assert.equal(state.vfpr_i, bits);
        assert.equal(state.vfpr, floats);
        assert.equal(bits[3], 0x7f800123);
    });

    it('keeps VFPU random state and transcendental operations inside linked Wasm blocks', async () => {
        const words = [
            0xd0200300, // vrnds.s S030
            0xde000100, // vpfxd [m, 0, 0, 0]
            0xd02180a0, // vrndi.q R000
            0xd0220061, // vrndf1.s
            0xd0146105, // vexp2.s
            0xd0150506, // vlog2.s
            0xd0170407, // vasin.s
            0x03e00008, // jr ra
            0xd0238081, // vrndf2.q in the return delay slot
        ];
        const {state, memory, clock} = setup(words);
        state.config.backend = 'wasm';
        state.vfpr_i[3] = 0x93827160;
        state.vfpr[4] = -0.5;
        state.setVpfxs(0x100e4);
        const reference = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        reference.copyRegistersFrom(state);
        reference.setPC(entry);
        for (const word of words) interpretCpuInstruction(reference);

        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        assert.ok(blocks.execute(state, clock));
        assert.equal(state.PC, state.RA);
        assert.equal(Math.round(clock.microseconds * 222), words.length);
        assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
        assert.equal(state.vfprc.join(), reference.vfprc.join());
        assert.equal(state.hasVfpuPrefix, false);
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    for (const shared of [true, false]) {
        it(`runs unprefixed random instructions natively with ${shared ? 'shared' : 'headless'} memory`, async () => {
            const words = [
                0xd02180a0, // vrndi.q R000
                0x48660088, // mfvc r6, RCX0
                0x4867008b, // mfvc r7, RCX3
                0xd0200300, // vrnds.s S030
                0xd0220061, // vrndf1.s
                0x03e00008, // jr ra
                0xd0238081, // vrndf2.q in the return delay slot
            ];
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            const state = new CpuState(memory, new SyscallManager({}), config);
            memory.setDataCacheEnabled(false);
            words.forEach((word, index) => memory.sw(entry + index * 4, word));
            state.setPC(entry);
            state.RA = entry + 0x800;
            const control = state.vfprc;
            // Set arbitrary carry nibbles and RCX halves before the first draw.
            const wordsByRegister = [0xfffff, 0x71234, 0xfffed, 0xfabcd, 0x9feef, 0xaf00f, 0xfaaaa, 0xf8000];
            wordsByRegister.forEach((value, index) => state.writeVfpuControl(VFPU_CTRL.RCX0 + index, value));
            const reference = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
            reference.copyRegistersFrom(state);
            for (const word of words) interpretCpuInstruction(reference);

            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            const unexpected = () => { throw new Error('Unprefixed RNG transferred to JavaScript'); };
            Object.defineProperty(state, 'seedVfpuRandom', {value: unexpected});
            Object.defineProperty(state, 'generateVfpuRandom', {value: unexpected});
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.PC, state.RA);
            assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
            assert.equal(state.getGPR(6), reference.getGPR(6));
            assert.equal(state.getGPR(7), reference.getGPR(7));
            assert.equal(state.vfprc, control);
            assert.equal(control.join(), reference.vfprc.join());
        });
    }

    for (const shared of [true, false]) {
        it(`executes native VDIV with exact results and last-lane prefixes in ${shared ? 'shared' : 'headless'} memory`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const reference = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
            const blocks = state.icache.prepareWasmBlocks()!;
            const prefixes = [
                [],
                [0xdc001002, 0xdd0100e4, 0xde000001], // S constant 2, T negation and D saturation apply to the final lane.
                [0xdc0000e5, 0xde000200], // Invalid S selector and an ignored non-X mask.
                [0xde000100], // D masks the final lane, even for a vector.
            ];
            let pc = entry;
            for (const size of [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
                const source = 4, target = 0x20;
                const op = 0x63800000 | target | (source << 8) | (target << 16) |
                    (((size - 1) & 1) << 7) | (((size - 1) & 2) << 14);
                for (const prefix of prefixes) {
                    // The destination aliases the divisor. Also exercise VDIV in a JR delay slot.
                    const words = prefix.length ? [...prefix, op, 0x03e00008, 0] : [0x03e00008, op];
                    words.forEach((word, i) => memory.sw(pc + i * 4, word));
                    state.icache.prepareWasmRegion(pc, blocks);
                    await blocks.flush();
                    state.setPC(pc);
                    state.eatPrefixes();
                    const dividend = [0x80000000, 0x7f800000, 0x00ffffff, 0x80000001];
                    const divisor = [0, 0xff800000, 0x40000000, 0x3f800000];
                    getVectorRegs(source, size).forEach((reg, lane) => state.vfpr_i[reg] = dividend[lane]);
                    getVectorRegs(target, size).forEach((reg, lane) => state.vfpr_i[reg] = divisor[lane]);
                    reference.copyRegistersFrom(state);
                    for (const word of words) interpretCpuInstruction(reference);
                    Object_definePropertyTemporarilly(state, 'vfpuDivide', {
                        configurable: true, value: () => { throw new Error('VDIV called the host helper'); },
                    }, () => assert.ok(blocks.execute(state, words.length)));
                    assert.equal(state.PC, state.RA);
                    assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
                    assert.equal(state.vfprc.join(), reference.vfprc.join());
                    assert.equal(state.hasVfpuPrefix, false);
                    pc += 0x20;
                }
            }
        });
    }

    for (const shared of [true, false]) {
        it(`compiles VFPU base-2 exponentials, logarithm and negative reciprocal in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            if (shared) config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const source = getVectorRegs(4, VectorSize.Quad);
            const destination = getVectorRegs(0x24, VectorSize.Quad);
            const operations = [
                [0xd01484a4, VfpuMathOperation.Exp2],
                [0xd01c84a4, VfpuMathOperation.ReciprocalExp2],
                [0xd01584a4, VfpuMathOperation.Log2],
                [0xd01884a4, VfpuMathOperation.NegativeReciprocal],
            ] as const;
            const blocks = state.icache.prepareWasmBlocks()!;
            const addresses = operations.map(([word], index) => {
                const pc = entry + index * 16;
                memory.sw(pc, 0x03e00008);
                memory.sw(pc + 4, word);
                state.icache.prepareWasmRegion(pc, blocks);
                return pc;
            });
            const inPlaceLogarithms = [0xd0150404, 0xd0150484, 0xd0158404].map((word, index) => {
                const pc = entry + 0x80 + index * 16;
                memory.sw(pc, word);
                memory.sw(pc + 4, 0x03e00008);
                memory.sw(pc + 8, 0);
                state.icache.prepareWasmRegion(pc, blocks);
                return {pc, lanes: getVectorRegs(4, VectorSize.Single + index)};
            });
            await blocks.flush();
            const bits = MathFloat.reinterpretFloatAsInt;
            const inputs = [
                [0, 0x80000000, 0x007fffff, 0x80800000],
                [0x7f800000, 0xff800000, 0x7fc00000, 0xff800001],
                [bits(128), bits(128) - 1, bits(-126), bits(-126) - 1],
                [bits(-128), bits(-128) - 1, bits(126), bits(126) - 1],
            ];
            for (let segment = 0; segment < 128; segment++) {
                const offset = segment * 65536;
                inputs.push([offset, offset + 1, offset + 32768, offset + 65535]
                    .map((value, lane) => bits(value / 0x800000 * (lane & 1 ? -1 : 1))));
            }
            for (let exponent = 0; exponent < 255; exponent++) {
                inputs.push([0, 0x7fffff, 0x805abc12, 0x80324fed].map(fraction => (exponent << 23) | fraction));
            }
            // Exercise the logarithm's fractional rounding across segment
            // boundaries and at exponents on either side of one.
            for (const exponent of [1, 126, 127, 128, 129, 131, 135, 159, 191, 254]) {
                for (let segment = 0; segment < 128; segment++) {
                    inputs.push([0, 63, 32768, 65535].map(remainder => (exponent << 23) | (segment << 16) | remainder));
                }
            }
            Object_definePropertyTemporarilly(state, 'vfpuUnaryMath', {
                configurable: true, value: () => { throw new Error('Unprefixed VFPU math called the host helper'); },
            }, () => {
                for (const [index, [, operation]] of operations.entries()) for (const input of inputs) {
                    state.setPC(addresses[index]);
                    source.forEach((reg, lane) => state.vfpr_i[reg] = input[lane]);
                    assert.ok(blocks.execute(state, 2));
                    assert.equal(state.PC, state.RA);
                    assert.equal(destination.map(reg => state.vfpr_i[reg]).join(),
                        input.map(value => vfpuMathBits(value, operation)).join());
                }
                for (const {pc, lanes} of inPlaceLogarithms) {
                    state.setPC(pc);
                    state.vfpr_i.fill(bits(9));
                    const input = [0x3f7fffff, 0x3f800000, 0x7f7fffff];
                    lanes.forEach((lane, index) => state.vfpr_i[lane] = input[index]);
                    const expected = state.vfpr_i.slice();
                    lanes.forEach(lane => expected[lane] = vfpuMathBits(expected[lane], VfpuMathOperation.Log2));
                    assert.ok(blocks.execute(state, 3));
                    assert.equal(state.PC, state.RA);
                    assert.equal(state.vfpr_i.join(), expected.join());
                }
            });

            const reference = new CpuState(memory, new SyscallManager({}), config);
            for (const pc of addresses) {
                state.setPC(pc);
                state.vfpr.fill(0.5);
                state.setVpfxs(0x100e4);
                state.setVpfxd(1 << 8);
                reference.copyRegistersFrom(state);
                reference.RA = state.RA;
                interpretCpuInstruction(reference);
                interpretCpuInstruction(reference);
                assert.ok(blocks.execute(state, 2));
                assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
                assert.equal(state.vfprc.join(), reference.vfprc.join());
                assert.equal(state.hasVfpuPrefix, false);
            }
        });

        it(`matches reciprocal and square root tables in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const source = getVectorRegs(4, VectorSize.Quad);
            const operations = [
                {word: 0xd0108488, kind: VfpuMathOperation.Reciprocal, target: getVectorRegs(8, VectorSize.Quad)},
                {word: 0xd011848c, kind: VfpuMathOperation.ReciprocalSqrt, target: getVectorRegs(12, VectorSize.Quad)},
                {word: 0xd0168484, kind: VfpuMathOperation.Sqrt, target: source},
            ];
            const words = [operations[0].word, operations[1].word, 0x03e00008, operations[2].word];
            words.forEach((word, i) => memory.sw(entry + i * 4, word));
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            const inputs = [
                [0, 0x80000000, 0x007fffff, 0x80800000],
                [0x7f800000, 0xff800000, 0x7fc00000, 0xff800001],
                [0x00800000, 0x7e800000, 0x7e800001, 0xfe800001],
            ];
            for (let segment = 0; segment < 128; segment++) {
                const fraction = segment << 16;
                inputs.push([0x3f800000 | fraction, 0x3f80ffff | fraction,
                    0x40001234 | fraction, 0xbf80c321 | fraction]);
            }
            Object_definePropertyTemporarilly(state, 'vfpuUnaryMath', {
                configurable: true, value: () => { throw new Error('Unprefixed math called the host helper'); },
            }, () => {
                for (const input of inputs) {
                    state.setPC(entry);
                    source.forEach((reg, i) => state.vfpr_i[reg] = input[i]);
                    assert.ok(blocks.execute(state, words.length));
                    assert.equal(state.PC, state.RA);
                    for (const {kind, target} of operations) {
                        assert.equal(target.map(reg => state.vfpr_i[reg]).join(),
                            input.map(bits => vfpuMathBits(bits, kind)).join());
                    }
                }
            });
        });
    }

    for (const shared of [true, false]) {
        it(`matches sine, cosine and arcsine tables in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            if (shared) config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const source = getVectorRegs(4, VectorSize.Quad);
            const operations = [
                {word: 0xd0128488, kind: VfpuMathOperation.Sine, target: getVectorRegs(8, VectorSize.Quad)},
                {word: 0xd013848c, kind: VfpuMathOperation.Cosine, target: getVectorRegs(12, VectorSize.Quad)},
                {word: 0xd0178490, kind: VfpuMathOperation.ArcSine, target: getVectorRegs(16, VectorSize.Quad)},
                {word: 0xd01a8484, kind: VfpuMathOperation.NegativeSine, target: source},
            ];
            const words = [...operations.slice(0, -1).map(operation => operation.word), 0x03e00008, operations[3].word];
            words.forEach((word, i) => memory.sw(entry + i * 4, word));
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            const bits = MathFloat.reinterpretFloatAsInt;
            const inputs = [
                [0, 0x80000000, 0x007fffff, 0x80800000],
                [0x7f800000, 0xff800000, 0x7fc00000, 0xff800001],
                [bits(1), bits(-1), bits(2), bits(-2)],
                [bits(3), bits(-3), bits(4), bits(-4)],
            ];
            for (let segment = 0; segment < 128; segment++) {
                const start = segment * 65536;
                inputs.push([start, start + 1, start + 0x927c, start + 0xffff]
                    .map((index, lane) => bits((1 - index / 0x800000) * (lane & 1 ? -1 : 1))));
            }
            for (let exponent = 0; exponent < 255; exponent++) {
                inputs.push([0, 0x7fffff, 0x805abc12, 0x80324fed].map(fraction => (exponent << 23) | fraction));
            }
            Object_definePropertyTemporarilly(state, 'vfpuUnaryMath', {
                configurable: true, value: () => { throw new Error('Unprefixed trig called the host helper'); },
            }, () => {
                for (const input of inputs) {
                    state.setPC(entry);
                    source.forEach((reg, i) => state.vfpr_i[reg] = input[i]);
                    assert.ok(blocks.execute(state, words.length));
                    assert.equal(state.PC, state.RA);
                    for (const {kind, target} of operations) {
                        assert.equal(target.map(reg => state.vfpr_i[reg]).join(),
                            input.map(word => vfpuMathBits(word, kind)).join());
                    }
                }
            });

            state.setPC(entry);
            state.vfpr.fill(0.5);
            state.setVpfxs((1 << 16) | 0xe4);
            state.setVpfxd(1 << 8);
            const reference = new CpuState(memory, new SyscallManager({}), config);
            reference.copyRegistersFrom(state);
            for (const word of words) interpretCpuInstruction(reference);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
            assert.equal(state.vfprc.join(), reference.vfprc.join());
        });

        it(`keeps unprefixed VROT inside ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = 'fast';
            if (shared) config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler(settings).compile(regions);
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x2000;
            const blocks = state.icache.prepareWasmBlocks()!;
            const cases: {pc: number; source: number; rotate: number}[] = [];
            for (const size of [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
                for (let immediate = 0; immediate < 32; immediate++) {
                    const destination = immediate & 1 ? 32 : 0;
                    const lanes = getVectorRegs(destination, size);
                    for (const source of [4, lanes[(immediate >>> 1) % size]]) {
                        const pc = entry + cases.length * 16;
                        const sizeBits = ((size - 1) & 1) << 7 | ((size - 1) & 2) << 14;
                        const rotate = 0xf3a00000 | immediate << 16 | source << 8 | sizeBits | destination;
                        memory.sw(pc, 0x03e00008);
                        memory.sw(pc + 4, rotate);
                        cases.push({pc, source, rotate});
                        state.icache.prepareWasmRegion(pc, blocks);
                        if (cases.length % 16 === 0) await blocks.flush();
                    }
                }
            }
            await blocks.flush();
            const rotate = state.vfpuRotate.bind(state);
            let hostCalls = 0;
            state.vfpuRotate = (...args) => { hostCalls++; rotate(...args); };
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
            for (const {pc, source, rotate} of cases) {
                for (const bits of [0x3f1234ab, 0x80000000, 0x007fffff, 0x7f800123, 0xff800000]) {
                    for (const prefixed of [false, true]) {
                        const reset = () => {
                            state.setPC(pc);
                            state.eatPrefixes();
                            state.vfpr_i.fill(0x3f800000);
                            state.vfpr_i[source] = bits;
                            if (prefixed) {
                                state.setVpfxs(0x000010e5);
                                state.setVpfxd(0x00000201);
                            }
                        };
                        reset();
                        interpretCpuInstruction(state);
                        interpretCpuInstruction(state);
                        const expected = snapshot();
                        reset();
                        hostCalls = 0;
                        const name = `VROT ${(rotate >>> 0).toString(16)} from ${bits.toString(16)}`;
                        assert.ok(blocks.execute(state, 2), name);
                        assert.equal(snapshot(), expected);
                        assert.equal(hostCalls, Number(prefixed));
                    }
                }
            }
        });
    }

    for (const simd of supportsWasmSimd() ? [false, true] : [false]) {
        it(`compiles VFPU butterflies with overlapping lanes using ${simd ? 'SIMD' : 'scalar Wasm'}`, async () => {
            const words = [
                0xd0420080, // vbfy1.p C000, C000
                0xd04280a0, // vbfy1.q R000, C000
                0xd0438080, // vbfy2.q C000, C000
                0xd0428000, // nonspecified vbfy1.t
                0xd0430000, // nonspecified vbfy2.s
            ];
            const {state, memory} = setup([]);
            state.config.backend = 'wasm';
            state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler({...settings, simd}).compile(regions);
            const blocks = state.icache.prepareWasmBlocks()!;
            const addresses = words.map((word, i) => {
                const pc = entry + i * 16;
                memory.sw(pc, 0x03e00008);
                memory.sw(pc + 4, word);
                state.icache.prepareWasmRegion(pc, blocks);
                return pc;
            });
            await blocks.flush();
            const butterfly = state.vfpuButterfly.bind(state);
            let hostCalls = 0;
            state.vfpuButterfly = (...args) => { hostCalls++; butterfly(...args); };
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
            const inputs = [
                [0x40000000, 0x40400000, 0x40800000, 0x41000000],
                [0x80000000, 0, 0x80000001, 0x007fffff],
                [0x00800000, 0x00800001, 0x80800000, 0x80800001],
                [0x7f800123, 0xff800000, 0x7f800000, 0xffc00000],
            ];
            for (const [index, pc] of addresses.entries()) {
                for (const input of inputs) for (const prefixed of [false, true]) {
                    const reset = () => {
                        state.setPC(pc);
                        state.eatPrefixes();
                        state.vfpr_i.fill(0x3f800000);
                        input.forEach((bits, lane) => state.vfpr_i[lane * 32] = bits);
                        if (prefixed) {
                            state.setVpfxs(0x0000041b);
                            state.setVpfxt(0x000100e4);
                            state.setVpfxd(0x00000201);
                        }
                    };
                    reset();
                    interpretCpuInstruction(state);
                    interpretCpuInstruction(state);
                    const expected = snapshot();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, 2));
                    assert.equal(snapshot(), expected);
                    assert.equal(hostCalls, Number(prefixed || index >= 3));
                }
            }
        });
    }

    for (const simd of supportsWasmSimd() ? [false, true] : [false]) {
        it(`compiles VFPU signum with prefixes and overlapping lanes using ${simd ? 'SIMD' : 'scalar Wasm'}`, async () => {
            const sequences = [
                [0x03e00008, 0xd04a80a0], // vsgn.q R000, C000 in the return delay slot
                [0xdc06001b, 0xdd0405e4, 0xde000209, 0xd04a8080, 0x03e00008, 0], // swizzle, +/-3 and D masks
                [0xdc000023, 0xdd0003e4, 0xd04a0080, 0x03e00008, 0], // vsgn.p with an invalid source lane
                [0xd04a8001, 0x03e00008, 0], // vsgn.t with inherited prefixes
                [0xd04a0060, 0x03e00008, 0], // vsgn.s with a distinct output lane
            ];
            const {state, memory} = setup([]);
            state.config.backend = 'wasm';
            state.config.compileWasmRegions = (settings, regions) => new WasmRegionCompiler({...settings, simd}).compile(regions);
            const blocks = state.icache.prepareWasmBlocks()!;
            const addresses = sequences.map((words, index) => {
                const pc = entry + index * 32;
                words.forEach((word, i) => memory.sw(pc + i * 4, word));
                state.icache.prepareWasmRegion(pc, blocks);
                return pc;
            });
            await blocks.flush();
            let hostCalls = 0;
            const signum = state.vfpuSignum.bind(state);
            state.vfpuSignum = (...args) => { hostCalls++; signum(...args); };
            const inputs = [
                [0x80000000, 0x00000000, 0x80000001, 0x007fffff],
                [0x7f800123, 0xff800123, 0x7f800000, 0xff800000],
                [0x40400000, 0xc0400000, 0x403fffff, 0xc0400001],
                [0x40400000, 0x40400000, 0xc0400001, 0x40400000],
                [0x00800000, 0x80800000, 0x3f800000, 0xbf800000],
            ];
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch, state.hasVfpuPrefix].join();
            for (const [index, pc] of addresses.entries()) for (const input of inputs) {
                const reset = () => {
                    state.setPC(pc);
                    state.eatPrefixes();
                    state.vfpr_i.fill(0x3f123456);
                    state.vfpuSourceLatch.fill(-7);
                    input.forEach((bits, lane) => state.vfpr_i[32 * lane] = bits);
                    if (index === 3) {
                        state.setVpfxs(0x000400e4);
                        state.setVpfxt(0x000102e4);
                        state.setVpfxd(0x00000101);
                    }
                };
                const budget = sequences[index].length;
                reset();
                for (let i = 0; i < budget; i++) interpretCpuInstruction(state);
                const expected = snapshot();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, budget));
                assert.equal(snapshot(), expected);
                assert.equal(hostCalls, Number(index === 3));
            }
        });
    }

    for (const shared of [true, false]) {
        it(`executes VFPU determinants and cross products in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const forms = [
                [0x66848020, 'vfpuHalfCross', false], // vcrs.t R000, C000, C100
                [0xf2840000, 'vfpuCross', false], // vcrsp.s S000, S000, S100
                [0xf2840080, 'vfpuCross', true], // vcrsp.p C000, C000, C100
                [0x67040000, 'vfpuDeterminant', false], // vdet.s
                [0x67040080, 'vfpuDeterminant', false], // vdet.p
                [0x67048000, 'vfpuDeterminant', false], // vdet.t
                [0x67048080, 'vfpuDeterminant', false], // vdet.q
            ] as const;
            const cases = forms.flatMap(([opcode, helper, pair]) => [false, true].map(prefixed => ({
                opcode, helper, pair, prefixed, words: prefixed
                    ? [0xdc02101b, 0xdd0009e4, 0xde000207, 0x03e00008, opcode]
                    : [0x03e00008, opcode],
            })));
            cases.forEach(({words}, i) => {
                const pc = entry + i * 32;
                words.forEach((word, lane) => memory.sw(pc + lane * 4, word));
                state.icache.prepareWasmRegion(pc, blocks);
            });
            await blocks.flush();
            let hostCalls = 0;
            for (const helper of ['vfpuHalfCross', 'vfpuCross', 'vfpuDeterminant'] as const) {
                const run = state[helper].bind(state);
                state[helper] = (destination: number, source: number, target: number, size: VectorSize = VectorSize.Triple) => {
                    hostCalls++;
                    run(destination, source, target, size);
                };
            }
            const inputs = [
                [[0x3f800000, 0x40400000, 0x40e00000, 0x41100000], [0x41300000, 0x40a00000, 0x41500000, 0x41880000]],
                [[0x00000000, 0x80000000, 0x80000001, 0x007fffff], [0x7f7fffff, 0xff7fffff, 0x7f800123, 0xff800000]],
                [[0x7f800123, 0x7f800000, 0xff800000, 0x00800000], [0xff800000, 0, 0x7f800000, 0x80000000]],
            ];
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch, state.hasVfpuPrefix].join();
            for (const [index, {opcode, words, helper, pair, prefixed}] of cases.entries()) {
                const pc = entry + index * 32;
                for (const [sample, [left, right]] of inputs.entries()) for (const inherited of [false, true]) {
                    const reset = () => {
                        state.setPC(pc);
                        state.eatPrefixes();
                        state.vfpr_i.fill(0x3f123456);
                        state.vfpuSourceLatch.fill(-7);
                        left.forEach((bits, lane) => state.vfpr_i[32 * lane] = bits);
                        right.forEach((bits, lane) => state.vfpr_i[32 * lane + 4] = bits);
                        if (inherited) state.setVpfxs(0x100e4);
                    };
                    reset();
                    for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
                    const expected = snapshot();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, words.length));
                    assert.equal(snapshot(), expected);
                    if (helper === 'vfpuHalfCross') assert.equal(hostCalls, Number(inherited));
                    if (helper === 'vfpuCross' && !pair) assert.equal(hostCalls, Number(inherited || prefixed));
                    if (pair && sample === 0) assert.equal(hostCalls, Number(inherited || !shared));
                    if (helper === 'vfpuDeterminant' && sample === 0 && !prefixed && (opcode & 0x8080)) {
                        assert.equal(hostCalls, Number(inherited || !shared));
                    }
                }
            }
        });
    }

    for (const shared of [true, false]) {
        it(`compiles VFPU exponent-field operations with prefixes in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const opcodes = [
                0xd0360000, 0xd03680a0, // vsbz.s and vsbz.q
                0xd0370020, 0xd0370080, // vlgb.s and vlgb.p
                0x61040000, 0x61048020, // vsbn.s and vsbn.t
                0xd3000000, 0xd37f80a0, 0xd3fe0020, 0xd3ff0080, // vwbn with boundary immediates
            ];
            const cases = opcodes.flatMap(word => [false, true].map(prefixed => ({
                prefixed, words: prefixed
                    ? [0xdc02101b, 0xdd0009ee, 0xde000207, 0x03e00008, word]
                    : [0x03e00008, word],
            })));
            cases.forEach(({words}, i) => {
                const pc = entry + i * 32;
                words.forEach((word, lane) => memory.sw(pc + lane * 4, word));
                state.icache.prepareWasmRegion(pc, blocks);
            });
            await blocks.flush();
            let hostCalls = 0;
            const compute = state.vfpuExponent.bind(state);
            state.vfpuExponent = (...args) => { hostCalls++; compute(...args); };
            const inputs = [
                [[0xc07abcde, 0x40454321, 0x41000000, 0xbf800000], [0xffffff81, 0x00000080, 0, 127]],
                [[0x80000000, 0x00000000, 0x80000001, 0x007fffff], [0x7fffffff, 0x80000001, 0xff000003, 5]],
                [[0xff800000, 0x7f800000, 0xff812345, 0x7fc12345], [31, 33, 63, 64]],
                [[0x7f412345, 0x00ffffff, 0x80800000, 0x00800001], [256, 255, -256, -31]],
            ];
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch, state.hasVfpuPrefix].join();
            for (const [index, {words}] of cases.entries()) {
                const pc = entry + index * 32;
                for (const [left, right] of inputs) for (const inherited of [false, true]) {
                    const reset = () => {
                        state.setPC(pc);
                        state.eatPrefixes();
                        state.vfpr_i.fill(0x3f123456);
                        state.vfpuSourceLatch.fill(-7);
                        left.forEach((bits, lane) => state.vfpr_i[32 * lane] = bits);
                        right.forEach((bits, lane) => state.vfpr_i[32 * lane + 4] = bits);
                        if (inherited) state.setVpfxt(0x000100e4);
                    };
                    reset();
                    for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
                    const expected = snapshot();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, words.length));
                    assert.equal(snapshot(), expected);
                    assert.equal(hostCalls, Number(inherited));
                }
            }
        });
    }

    for (const shared of [true, false]) {
        it(`compiles VFPU saturated complement in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const opcodes = [0xd0450000, 0xd04500a0, 0xd0458021, 0xd0458080];
            const cases = opcodes.flatMap(word => [false, true].map(prefixed => prefixed
                ? [0xdc02101b, 0xdd0409e4, 0xde000455, 0x03e00008, word]
                : [0x03e00008, word]));
            cases.forEach((words, index) => {
                const pc = entry + index * 32;
                words.forEach((word, lane) => memory.sw(pc + lane * 4, word));
                state.icache.prepareWasmRegion(pc, blocks);
            });
            await blocks.flush();
            let hostCalls = 0;
            const complement = state.vfpuSaturatedComplement.bind(state);
            state.vfpuSaturatedComplement = (...args) => { hostCalls++; complement(...args); };
            const inputs = [
                [0xbe800000, 0x3e800000, 0x3f800000, 0x40000000],
                [0x3f7fffff, 0x3f800001, 0x00800000, 0x807fffff],
                [0xff800000, 0x7f800000, 0x80000000, 0x00000000],
                [0x7f800123, 0xffc12345, 0x80000001, 0x007fffff],
            ];
            const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch, state.hasVfpuPrefix].join();
            for (const [index, words] of cases.entries()) for (const input of inputs) for (const inherited of [false, true]) {
                const pc = entry + index * 32;
                const reset = () => {
                    state.setPC(pc);
                    state.eatPrefixes();
                    state.vfpr_i.fill(0x3f123456);
                    state.vfpuSourceLatch.fill(-7);
                    input.forEach((bits, lane) => state.vfpr_i[32 * lane] = bits);
                    if (inherited) state.setVpfxt(0x000102e4);
                };
                reset();
                for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
                const expected = snapshot();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, words.length));
                assert.equal(snapshot(), expected);
                assert.equal(hostCalls, Number(inherited));
            }
        });
    }

    it('keeps vector immediates, trig and overlapping arithmetic linked and consumes destination prefixes', async () => {
        const words = [
            0xdf803800, // vfim.s S000, 0.5 (masked)
            0xdf813c00, // vfim.s S010, 1
            0xd0120002, // vsin.s S020, S000
            0xd0130103, // vcos.s S030, S010
            0xd0078084, // vone.q C100
            0xd0068085, // vzero.q C110
            0x65028484, // vscl.q C100, C100, S020
            0x60058485, // vadd.q C110, C100, C110
            0x64058586, // vmul.q C120, C110, C110
            0x60848607, // vsub.t C130, C120, C100
            0x64858488, // vdot.q S200, C100, C110
            0x6d06848c, // vmin.q C300, C100, C120
            0x6d85868d, // vmax.q C310, C120, C110
            0xd0008c8e, // vmov.q C320, C300
            0xf004a490, // vmmul.q M400, E100, M100
            0xd0118814, // vrsq.t C500, C200
            0xd0168815, // vsqrt.t C510, C200
            0xd0108816, // vrcp.t C520, C200
            0x63848497, // vdiv.q C530, C100, C100
            0x03e00008, // jr ra
            0xd0128484, // vsin.q C100, C100
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(0.25);
            state.setVpfxd(1 << 8);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        assert.equal(state.vfpr[0], 0.25);
        assert.equal(state.vfpr[1], 1);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
    });

    it('links quad matrix products and triple transforms with aliased registers', async () => {
        const words = [
            0xf004a484, // vmmul.q M100, E100, M100
            0xf1088808, // vtfm3.t C200, M200, C200
            0x03e00008, // jr ra
            0xf18c8c8c, // vtfm4.q C300, M300, C300
        ];
        const {state} = setup(words);
        const reset = (masked: boolean, exceptional: boolean) => {
            state.setPC(entry);
            state.eatPrefixes();
            for (let lane = 0; lane < state.vfpr.length; lane++) state.vfpr[lane] = (lane % 19 - 8) / 4;
            state.vfpr_i[4] = 0x80000001;
            if (masked) state.setVpfxd(1 << 8);
            if (exceptional) {
                state.vfpr[100] = Infinity;
                state.vfpr[72] = NaN;
            }
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
        const code = state.getFunction(entry);
        reset(false, false);
        code.execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const [masked, exceptional] of [[false, false], [true, false], [false, true]]) {
            reset(masked, exceptional);
            code.execute(state);
            const expected = snapshot();
            reset(masked, exceptional);
            const multiply = state.vfpuMatrixMultiply.bind(state), transform = state.vfpuTransformVector.bind(state);
            const calls: string[] = [];
            Object_definePropertyTemporarilly(state, 'vfpuMatrixMultiply', {
                configurable: true, value: (...args: Parameters<typeof multiply>) => {
                    calls.push('multiply');
                    multiply(...args);
                },
            }, () => Object_definePropertyTemporarilly(state, 'vfpuTransformVector', {
                configurable: true, value: (...args: Parameters<typeof transform>) => {
                    calls.push('transform ' + args[3]);
                    transform(...args);
                },
            }, () => assert.ok(blocks.execute(state, words.length))));
            assert.equal(snapshot(), expected);
            assert.equal(calls.join(), exceptional ? 'multiply,transform 3' : masked ? 'multiply' : '');
        }
    });

    it('lowers smaller matrix products and ordinary and homogeneous transforms in Wasm', async () => {
        const words = [
            0xf0042404, // vmmul.s stays on the compatibility path.
            0xf0042484, // vmmul.p with aliased operands.
            0xf004a404, // vmmul.t with the same operands.
            0xf0840484, // vtfm2.p C100, M100, C100.
            0xf0840404, // vhtfm2.p with implicit y.
            0xf1080888, // vhtfm3.t with implicit z.
            0xf1848004, // vhtfm4.q with implicit w.
        ];
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const addresses = words.map((word, index) => {
            const pc = entry + index * 16;
            memory.sw(pc, 0x03e00008);
            memory.sw(pc + 4, word);
            state.icache.prepareWasmRegion(pc, blocks);
            return pc;
        });
        await blocks.flush();
        let hostCalls = 0;
        const multiply = state.vfpuMatrixMultiply.bind(state), transform = state.vfpuTransformVector.bind(state);
        state.vfpuMatrixMultiply = (...args) => { hostCalls++; multiply(...args); };
        state.vfpuTransformVector = (...args) => { hostCalls++; transform(...args); };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
        for (const [index, pc] of addresses.entries()) {
            for (const mode of ['ordinary', 'exceptional', 'prefixed']) {
                const reset = () => {
                    state.setPC(pc);
                    state.eatPrefixes();
                    for (let lane = 0; lane < state.vfpr.length; lane++) {
                        state.vfpr[lane] = mode === 'exceptional' ? Infinity : (lane % 19 - 8) / 4;
                    }
                    if (mode === 'prefixed') {
                        state.setVpfxs(0x000001e4);
                        state.setVpfxt(0x000100e4);
                        state.setVpfxd(1 << 8);
                    }
                };
                reset();
                interpretCpuInstruction(state);
                interpretCpuInstruction(state);
                const expected = snapshot();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, 2));
                assert.equal(snapshot(), expected, `${index} ${mode}`);
                assert.equal(hostCalls, index === 0 || mode !== 'ordinary' ? 1 : 0, `${index} ${mode}`);
            }
        }
    });

    it('inlines moves after prefix consumption and preserves overlapping lanes and the unpack latch', async () => {
        const words = [
            0xd0008884, // vmov.q C100, C200 with a mask inherited at block entry
            0xd0068085, // vzero.q C110
            0xde000100, // vpfxd [M, , , ]
            0xd0078085, // vone.q C110, first lane masked
            0xd000a081, // vmov.q C010, R000 (first write aliases the second input)
            0x03e00008, // jr ra
            0xd0078086, // vone.q C120
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(2);
            state.vfpr_i.set([0x80000007, 0x80000000, 0x7f800123, 0x01000000]);
            state.vfpr[8] = 3;
            state.setVpfxd(1 << 8);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        let moves = 0, fills = 0;
        const move = state.vfpuMove.bind(state), fill = state.initVfpuVector.bind(state);
        state.vfpuMove = (...args) => { moves++; move(...args); };
        state.initVfpuVector = (...args) => { fills++; fill(...args); };
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
        assert.equal(state.vfpr[4], 2);
        assert.equal(state.vfpr[5], 0);
        assert.equal(state.vfpr[37], 1);
        assert.equal(state.vfpr_i[33] >>> 0, 0x80000000);
        assert.equal(state.vfpr_i[65], 0x7f800123);
        state.vfpr_i[0] = 0;
        state.setVpfxs(3);
        state.vfpuPackedConvert(12, 0, VectorSize.Single, VfpuPackOperation.SignedShortToInt);
        assert.equal(state.vfpr_i[12], 7 << 16);
        assert.equal(state.vfpr_i[44] >>> 0, 0x80000000);
        assert.equal(moves, 1);
        assert.equal(fills, 0);
    });

    it('sorts VFPU pairs in linked blocks with overlapping lanes, signed zeroes and masks', async () => {
        const words = [
            0xd0408081, 0xd0418181, // vsrt1.q C010, C000 then vsrt2.q in place
            0xd0488082, 0xd0498283, // vsrt3.q C020, C000 then vsrt4.q C030, C020
            0xde000100, 0xd0418084, // mask the first output of vsrt2.q C100, C000
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(9);
            state.vfpr[0] = 4;
            state.vfpr[32] = -0;
            state.vfpr[64] = 0;
            state.vfpr[96] = -1;
        };
        reset();
        state.config.vfpuPrecision = 'accurate';
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        assert.equal(state.vfpr[4], 9);
        assert.equal(state.vfpr[100], 4);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        state.config.vfpuPrecision = 'fast';
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
    });

    it('links VFAD reductions to scaled upward and downward rounding without a block exit', async () => {
        const words = [
            0xd046a084, // vfad.q S100, R000
            0xd2610405, // vf2id.s S110, S100, 1
            0xd2410406, // vf2iu.s S120, S100, 1
            0x03e00008, // jr ra
            0x00000000,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(0);
            state.vfpr.set([1, 2, -4, -0.25]);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        assert.equal(state.vfpr[4], -1.25);
        assert.equal(state.vfpr_i[5], -3);
        assert.equal(state.vfpr_i[6], -2);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
    });

    it('lowers VFAD and VAVG reductions with known prefixes into Wasm', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const samples = [
            {code: [0xd0468080], bits: [0x40000000, 0x3f800000, 0xbf800000, 0xbf000000], expected: 0x3fc00000},
            {code: [0xd0478000], bits: [0x3f800000, 0x40800000, 0x40e00000, 0], expected: 0x40800000},
            // Read W, Z, Y, X, use weight one third for lane X, and negate the last weight.
            {code: [0xdc00001b, 0xdd080100, 0xd0468080], bits: [0x3f800000, 0x40000000, 0x40400000, 0x40800000],
                expected: 0x40aaaaab},
            // The padded fourth lane can take a constant even for a triple.
            {code: [0xdc0080a4, 0xdd040100, 0xd0478000], bits: [0x3f800000, 0x40000000, 0x40800000, 0],
                expected: 0x3eaaaaab},
            {code: [0xde000001, 0xd0468080], bits: [0x3f800000, 0x40000000, 0x40800000, 0], expected: 0x3f800000},
            {code: [0xde000100, 0xd0468080], bits: [0x40000000, 0x40000000, 0, 0], expected: 0x40000000},
            {code: [0xd0468080], bits: [0x7f800123, 0xff800000, 0, 0], expected: 0x7f800001, helper: true},
            {code: [0xd0478080], bits: [0x3f800000, 0xbf800000, 0x80000007, 0], expected: 0, helper: true},
            {code: [0xd0468080], bits: [0x3f800000, 0x40000000, 0x3f800000, 0x40000000], expected: 0xc0c00000,
                helper: true, inherited: true},
        ];
        const blocks = state.icache.prepareWasmBlocks()!;
        samples.forEach(({code}, i) => {
            const pc = entry + i * 32;
            [...code, 0x03e00008, 0].forEach((word, j) => memory.sw(pc + j * 4, word));
            state.icache.prepareWasmRegion(pc, blocks);
        });
        await blocks.flush();
        const sum = state.vfpuSum.bind(state);
        let hostCalls = 0;
        state.vfpuSum = (...args) => { hostCalls++; sum(...args); };
        samples.forEach(({code, bits, expected, helper, inherited}, i) => {
            const reset = () => {
                state.setPC(entry + i * 32);
                state.eatPrefixes();
                bits.forEach((value, lane) => state.vfpr_i[lane * 32] = value);
                if (inherited) state.setVpfxt(0xf0000);
            };
            const result = () => [state.PC, +state.hasVfpuPrefix, ...state.vfpr_i, ...state.vfprc].join();
            reset();
            for (let j = 0; j < code.length + 2; j++) interpretCpuInstruction(state);
            assert.equal(state.vfpr_i[0] >>> 0, expected >>> 0, `interpreter case ${i}`);
            const compared = result();
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, code.length + 2));
            assert.equal(result(), compared, `Wasm case ${i}`);
            assert.equal(hostCalls, +!!helper, `helper calls in case ${i}`);
        });
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('links packed vertex conversions across in-place expansion and masked writes', async () => {
        const words = [
            0xd0390000, // vc2i.s C000, S000
            0xd0380408, // vuc2i.s C200, S100
            0xd03a048c, // vus2i.p C300, C100
            0xd03f8090, // vi2s.q C400, C000
            0xd03e8c94, // vi2us.q C500, C300
            0xde000200, // vpfxd mask y
            0xd0329c98, // vf2h.q C600, C700
            0x03e00008, // jr ra
            0x00000000,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr_i[0] = 0xff7f0180;
            state.vfpr_i[4] = 0x00ff00fe;
            state.vfpr_i[36] = 0x80007fff;
            state.vfpr[60] = -2;
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i[0], -0x80000000);
        assert.equal(state.vfpr_i[96], -0x01000000);
        assert.equal(state.vfpr_i[24] >>> 0, 0xc0003c00);
        assert.equal(state.vfpr[56], 1);
        assert.equal(state.vfpr_i.join(), expected);
    });

    for (const shared of [true, false]) {
        it(`expands packed VFPU halfwords in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const cases = [false, true].flatMap(signed => [0, 0x80, 0x8000, 0x8080].map((width, index) => ({
                opcode: (signed ? 0xd03b0000 : 0xd03a0000) | width, size: index + 1,
            })));
            cases.forEach(({opcode}, index) => {
                const pc = entry + index * 16;
                memory.sw(pc, opcode); // vus2i or vs2i with aliased source and destination
                memory.sw(pc + 4, 0x03e00008);
                memory.sw(pc + 8, 0);
                state.icache.prepareWasmRegion(pc, blocks);
            });
            await blocks.flush();
            const convert = state.vfpuPackedConvert.bind(state);
            let hostCalls = 0;
            state.vfpuPackedConvert = (...args) => { hostCalls++; convert(...args); };
            const words = [0xffff8001, 0x80007fff, 0x7f801234, 0xfa2b9c15];
            const result = () => [state.PC, +state.hasVfpuPrefix, ...state.vfpr_i, ...state.vfpuSourceLatch].join();
            cases.forEach(({size}, index) => {
                for (const prefixed of [false, true]) {
                    const reset = () => {
                        state.setPC(entry + index * 16);
                        state.eatPrefixes();
                        state.vfpr_i.fill(0x13572468);
                        state.vfpuSourceLatch.fill(-1);
                        getVectorRegs(0, size).forEach((reg, lane) => state.vfpr_i[reg] = words[lane]);
                        if (prefixed) state.setVpfxs(0x300e4);
                    };
                    reset();
                    for (let step = 0; step < 3; step++) interpretCpuInstruction(state);
                    const expected = result();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, 3));
                    assert.equal(result(), expected, `case ${index}, prefix ${prefixed}`);
                    assert.equal(hostCalls, Number(prefixed), `host calls in case ${index}`);
                }
            });
            assert.equal(config.compilation.javascript.count, 0);
        });
    }

    for (const shared of [true, false]) {
        it(`executes partial VFPU quad transfers in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const ops = [
                [0xd480fff9, 'lvl_q'], [0xd480fffb, 'lvr_q'],
                [0xf480fff9, 'svl_q'], [0xf480fffb, 'svr_q'],
            ] as const; // Partial quad transfers of R000 at -8(a0).
            const lanes = getVectorRegs(0x20, VectorSize.Quad);
            const words = [0x80000000, 0x7f812345, 0x3f800000, 0xffffffff];
            const quad = entry + 0x200;
            const bases = shared ? [quad, quad | 0x40000000, Memory.DEFAULT_FRAME_ADDRESS] : [quad];
            let busCalls = 0;
            for (const [i, [opcode, method]] of ops.entries()) {
                const pc = entry + i * 16;
                memory.sw(pc, 0x03e00008); // jr ra
                memory.sw(pc + 4, opcode);
                state.icache.prepareWasmRegion(pc, blocks);
                const transfer = state[method].bind(state);
                state[method] = (address, register) => { busCalls++; transfer(address, register); };
            }
            await blocks.flush();
            for (let op = 0; op < ops.length; op++) for (const base of bases) for (const offset of [0, 4, 8, 12, 6]) {
                const pc = entry + op * 16;
                const reset = () => {
                    words.forEach((value, i) => memory.sw(base + i * 4, value));
                    lanes.forEach((register, i) => state.vfpr_i[register] = words[3 - i] ^ 0x22222222);
                    state.vfpuSourceLatch.fill(-7);
                    state.setVpfxs(0x1b);
                    state.setVpfxd(0x201);
                    state.setGPR(4, base + offset + 8);
                    state.setPC(pc);
                };
                const snapshot = () => [state.PC, ...lanes.map(lane => state.vfpr_i[lane]),
                    ...words.map((_, i) => memory.lw(base + i * 4)), ...state.vfprc, ...state.vfpuSourceLatch].join();
                reset();
                interpretCpuInstruction(state);
                interpretCpuInstruction(state);
                const expected = snapshot();
                reset();
                busCalls = 0;
                assert.ok(blocks.execute(state, 2));
                assert.equal(snapshot(), expected);
                assert.equal(busCalls, shared && base !== Memory.DEFAULT_FRAME_ADDRESS && !(offset & 3) ? 0 : 1);
                assert.equal(state.hasVfpuPrefix, true);
            }
        });

        it(`packs signed and unsigned VFPU halfwords in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const source = 0x20, destination = 2;
            const inputs = [0x8000ffff, 0x7fffffff, 0x1234ffff, 0xffff1234];
            const widths = [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad];
            let pc = entry;
            for (const base of [0xd03e0000, 0xd03f0000]) for (const size of widths) {
                const op = base | (source << 8) | destination | (((size - 1) & 1) << 7) | (((size - 1) & 2) << 14);
                memory.sw(pc, 0x03e00008); // jr ra
                memory.sw(pc + 4, op);
                state.icache.prepareWasmRegion(pc, blocks);
                pc += 16;
            }
            await blocks.flush();
            const pack = state.vfpuPackedConvert;
            let hostCalls = 0;
            state.vfpuPackedConvert = function (...args) { hostCalls++; return pack.apply(this, args); };
            const snapshot = () => [...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch, state.PC].join();
            pc = entry;
            for (const size of [...widths, ...widths]) {
                for (const inherited of [false, true]) {
                    const reset = () => {
                        state.setPC(pc);
                        state.eatPrefixes();
                        state.vfpr_i.fill(0x12345678);
                        state.vfpuSourceLatch.fill(-7);
                        getVectorRegs(source, size).forEach((reg, lane) => state.vfpr_i[reg] = inputs[lane]);
                        if (inherited) {
                            state.setVpfxs(0x1b);
                            state.setVpfxd(0x201);
                        }
                    };
                    reset();
                    interpretCpuInstruction(state);
                    interpretCpuInstruction(state);
                    const expected = snapshot();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, 2));
                    assert.equal(snapshot(), expected);
                    assert.equal(state.hasVfpuPrefix, false);
                    assert.equal(hostCalls, Number(inherited));
                }
                pc += 16;
            }
        });
    }

    it('inlines packed byte conversions and keeps the source available to an invalid swizzle', async () => {
        const words = [
            0xd0390000, // vc2i.s C000, S000
            0xd03d8080, // vi2c.q S000, C000
            0xdc0000e5, // vpfxs selects y from the following scalar
            0xd039040c, // vc2i.s C300, S100
            0xd0380408, // vuc2i.s C200, S100
            0x03e00008, // jr ra
            0xd03c8888, // vi2uc.q S200, C200
        ];
        const {state} = setup(words);
        const reset = (inheritedPrefix: boolean) => {
            state.setPC(entry);
            state.vfpr_i.fill(0);
            state.vfpr_i[0] = 0xff7f0180;
            state.vfpr_i[4] = 0x00ff807f;
            state.vfpuSourceLatch.set([0x807f0102, 1, 2, 3]);
            state.eatPrefixes();
            if (inheritedPrefix) state.setVpfxs(0xe5);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfpuSourceLatch, state.hasVfpuPrefix].join();
        for (const inheritedPrefix of [false, true]) {
            reset(inheritedPrefix);
            state.getFunction(entry).execute(state);
            const expected = snapshot();
            const source = inheritedPrefix ? 0x807f0102 : 0xff7f0180;
            assert.equal(state.vfpr_i[0] >>> 0, source);
            assert.equal(state.vfpr_i[8] >>> 0, 0x00ff807f);
            assert.equal(state.vfpr_i[12] >>> 0, (source << 24) >>> 0);
            const blocks = state.icache.blocks!;
            await blocks.flush();
            reset(inheritedPrefix);
            const calls: VfpuPackOperation[] = [];
            const convert = state.vfpuPackedConvert.bind(state);
            Object_definePropertyTemporarilly(state, 'vfpuPackedConvert', {
                configurable: true, value: (...args: Parameters<typeof convert>) => {
                    calls.push(args[3]);
                    convert(...args);
                },
            }, () => assert.ok(blocks.execute(state, words.length)));
            assert.equal(snapshot(), expected);
            const helper = VfpuPackOperation.SignedByteToInt;
            assert.equal(calls.join(), inheritedPrefix ? [helper, helper].join() : String(helper));
        }
    });

    for (const [operation, opcode, source, target, size] of [
        ['cross product', 0xf2848000, 0, 4, VectorSize.Triple],
        ['quaternion product', 0xf2858484, 4, 5, VectorSize.Quad],
    ] as const) {
        it(`executes overlapping ${operation} in Wasm and preserves exceptional VFPU results`, async () => {
            const words = [0x03e00008, opcode]; // The vector instruction is in the return delay slot.
            const {state} = setup(words);
            const helper = size === VectorSize.Triple ? 'vfpuCross' : 'vfpuQuaternionMultiply';
            const original = Object.getPrototypeOf(state)[helper];
            const reset = (input: string) => {
                state.setPC(entry);
                state.eatPrefixes();
                state.vfpr_i.fill(0);
                getVectorRegs(source, size).forEach((reg, i) => { state.vfpr[reg] = [2, 3, 7, 5][i]; });
                getVectorRegs(target, size).forEach((reg, i) => { state.vfpr[reg] = [11, 13, 17, 19][i]; });
                if (input === 'prefixed') {
                    state.setVpfxs(0x1b);
                    state.setVpfxd(0x101);
                } else if (input === 'denormal') {
                    state.vfpr_i[getVectorRegs(source, size)[0]] = 0x80000002;
                } else if (input === 'nonfinite') {
                    state.vfpr_i[getVectorRegs(source, size)[0]] = 0x7f800000;
                } else if (input === 'cancellation') {
                    getVectorRegs(source, size).forEach((reg, i) => { state.vfpr[reg] = i === 3 ? -1 : 1; });
                    getVectorRegs(target, size).forEach(reg => { state.vfpr[reg] = 1; });
                } else if (input === 'underflow') {
                    for (const reg of [...getVectorRegs(source, size), ...getVectorRegs(target, size)]) {
                        state.vfpr[reg] *= 2 ** -80;
                    }
                } else if (input === 'zeroTerms') {
                    // This cross product's Z component is -0 - +0 after the
                    // native input flush. The PSP's empty sum stores +0.
                    state.vfpr[getVectorRegs(source, size)[0]] = -2;
                    const [x, y] = getVectorRegs(target, size);
                    state.vfpr_i[x] = 0;
                    state.vfpr_i[y] = 0x80000002;
                } else if (input === 'zero') {
                    state.vfpr_i.fill(0);
                }
            };
            const snapshot = () => [state.PC, state.nPC, ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
            state.config.backend = 'wasm';
            const blocks = state.icache.prepareWasmBlocks()!;
            state.icache.prepareWasmRegion(entry, blocks);
            await blocks.flush();
            const inputs = ['normal', 'denormal', 'prefixed', 'nonfinite', 'cancellation', 'underflow', 'zero'];
            if (size === VectorSize.Triple) inputs.push('zeroTerms');
            for (const input of inputs) {
                reset(input);
                for (const _ of words) interpretCpuInstruction(state);
                const expected = snapshot();
                reset(input);
                let calls = 0;
                Object_definePropertyTemporarilly(state, helper, {
                    configurable: true, value: (...args: number[]) => { calls++; original.apply(state, args); },
                }, () => assert.ok(blocks.execute(state, words.length)));
                assert.equal(snapshot(), expected);
                const nativeZero = size === VectorSize.Triple && (input === 'zero' || input === 'zeroTerms');
                assert.equal(calls, input === 'normal' || input === 'denormal' || nativeZero ? 0 : 1);
            }
        });
    }

    it('links prefixed vertex conversion, constants and an overlapping quaternion product', async () => {
        const words = [
            0xdc00001b, // vpfxs [w, z, y, x]
            0xde000200, // vpfxd mask y
            0xd2228080, // vf2iz.q C000, C000, 2
            0xde000401, // vpfxd clamp x to [0, 1], mask z
            0xd0698084, // vcst.q C100, PI
            0xd0028485, // vneg.q C110, C100
            0xf2858484, // vqmul.q C100, C100, C110
            0x03e00008, // jr ra
            0x460008a4, // cvt.w.s f2, f1
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.fcr31 = 0;
            state.fpr[1] = 3.75;
            state.fpr[2] = 0;
            state.vfpr.fill(0.5);
            state.vfpr[0] = NaN;
            state.vfpr[96] = -1.375;
        };
        const snapshot = () => [state.PC, state.fcr31, state.fpr_i[2], ...state.vfpr_i, ...state.vfprc].join();
        reset();
        state.getFunction(entry).execute(state);
        assert.equal(state.vfpr_i[0], -5);
        assert.equal(state.vfpr[32], 0.5);
        assert.equal(state.vfpr_i[96], 0x7fffffff);
        assert.equal(state.vfpr[5], -1);
        assert.equal(state.vfpr[69], -0.5);
        assert.equal(state.fpr_i[2], 4);
        const expected = snapshot();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(snapshot(), expected);
    });

    it('folds adjacent lane selectors into arithmetic and moves without bypassing masks or invalid lanes', async () => {
        const words = [
            0xdd0000ff, // vpfxt [w,w,w,w]
            0x60048084, // vadd.q C100, C000, C100
            0xdd000000, // vpfxt [x,x,x,x]
            0x64048085, // vmul.q C110, C000, C100
            0xdd0000ff, // w is invalid for a pair
            0x60840086, // vsub.p C120, C000, C100
            0xdc00001b, // vpfxs [w,z,y,x]
            0xd0008080, // vmov.q C000, C000
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(0);
            for (let i = 0; i < 4; i++) {
                state.vfpr[i * 32] = 1 + i;
                state.vfpr[i * 32 + 4] = 5 + i;
            }
            if (masked) state.setVpfxd(1 << 8);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const setS = state.setVpfxs.bind(state), setT = state.setVpfxt.bind(state);
        const writes: string[] = [];
        state.setVpfxs = value => { writes.push('s'); setS(value); };
        state.setVpfxt = value => { writes.push('t'); setT(value); };
        for (const masked of [false, true]) {
            reset(masked);
            assert.equal(blocks.execute(state, words.length - 1), false);
            assert.equal(state.PC, entry);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr[4], masked ? 5 : 9);
            assert.equal(state.vfpr[101], masked ? 20 : 36);
            assert.equal(state.vfpr[0], 4);
            assert.equal(state.vfpr[96], 1);
        }
        assert.equal(writes.join(), 't');
        // An invalid unpack selector recovers the first word of the reversed move.
        state.vfpr[0] = 0;
        setS(3);
        state.vfpuPackedConvert(12, 0, VectorSize.Single, VfpuPackOperation.SignedShortToInt);
        assert.equal(state.vfpr[44], 4);
    });

    it('folds paired zero and lane prefixes into dots and adds with the full instruction budget', async () => {
        const words = [
            0xdc0020e0, 0xdd0020e0, // [x,0,z,w] on both inputs
            0x64848008, // vdot.t S200, C000, C100
            0xdc00b020, 0xdd00c004, // [0,0,z,0] + [x,y,0,0]
            0x60048084, // vadd.q C100, C000, C100
            0xdc0020e0, 0xdd0020e0,
            0x64848009, // cancellation needs both original prefixes
            0xdc00001b, 0xdd0000e4,
            0x60048080, // vadd.q C000, C000[w,z,y,x], C100
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(0);
            state.vfpr[0] = 2;
            state.vfpr[32] = NaN;
            state.vfpr[64] = 3;
            state.vfpr[96] = 1;
            state.vfpr[4] = -4.5;
            state.vfpr[36] = -0;
            state.vfpr[68] = 5;
            state.vfpr[8] = 42;
            if (masked) state.setVpfxd(1 << 8);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const setS = state.setVpfxs.bind(state), setT = state.setVpfxt.bind(state);
        const writes: string[] = [];
        state.setVpfxs = value => { writes.push('s'); setS(value); };
        state.setVpfxt = value => { writes.push('t'); setT(value); };
        for (const masked of [false, true]) {
            reset(masked);
            assert.equal(blocks.execute(state, words.length - 1), false);
            assert.equal(state.PC, entry);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr[8], masked ? 42 : 6);
            assert.equal(state.vfpr[9], 0);
            assert.equal(state.vfpr[96], 2);
        }
        assert.equal(writes.join(), 's,t,s,t,s,t');
    });

    it('folds arithmetic constants and extra dot lanes and retries a non-finite dot', async () => {
        const words = [
            0xdc0010e4, 0xdd0000e4, // [0,y,z,w] and [x,y,z,w]
            0x64048088, // vmul.q C200, C000, C100
            0xdc000024, 0xdd000024, // [x,y,z,x] selects an extra dot term
            0x64848009, // vdot.t S210, C000, C100
            0xdc0010e5, 0xdd0000e4, // first lane is constant 1
            0x6084808a, // vsub.q C220, C000, C100
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (input: number) => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = 3;
            state.vfpr[4] = input;
        };
        const inputs = [-Infinity, 2];
        const expected = inputs.map(value => {
            reset(value);
            state.getFunction(entry).execute(state);
            return state.vfpr_i.join();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const setS = state.setVpfxs.bind(state), writes: number[] = [];
        state.setVpfxs = value => { writes.push(value & 0xfffff); setS(value); };
        for (const [i, value] of inputs.entries()) {
            reset(value);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.vfpr_i.join(), expected[i]);
        }
        assert.equal(writes.join(), [0x24].join());
    });

    it('folds three arithmetic prefixes, scalar broadcast, aliasing and invalid selectors', async () => {
        const words = [
            0xdd0010e5, 0x60048088, // vadd.q C200 with a literal and a possible inherited D mask
            0xde000200, 0xdd0010e5, 0xdc0101e4,
            0x64048080, // vmul.q C000 with |x| negated and y masked
            0xdd0010e4, 0x6522800b, // vscl.t C230 with S021 and a constant in the first lane
            0xdc0000ff, 0x6084800c, // vsub.t C300 with invalid S selectors
            0xde000001, 0x6004808d, // vadd.q C310 with D saturation
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(-3);
            state.vfpr[0] = 2;
            state.vfpr[32] = 7;
            state.vfpr[64] = -Infinity;
            state.vfpr[68] = -0;
            state.vfpr[34] = 4;
            if (masked) state.setVpfxd(1 << 8);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const add = state.vfpuAddSubtract.bind(state), mul = state.vfpuMultiply.bind(state);
        const calls: number[] = [];
        state.vfpuAddSubtract = (...args) => { calls.push(args[0]); add(...args); };
        state.vfpuMultiply = (...args) => { calls.push(args[0]); mul(...args); };
        for (const masked of [false, true]) {
            calls.length = 0;
            reset(masked);
            assert.equal(blocks.execute(state, words.length - 1), false);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr[8], masked ? -3 : 3);
            assert.equal(state.vfpr[32], 7);
            assert.equal(state.vfpr_i[64], 0x7f800001);
            assert.equal(state.vfpr[11], -2);
            assert.equal(state.vfpr[43], 28);
            assert.equal(state.vfpr[12], 0);
            assert.equal(state.vfpr[13], 0);
            assert.equal(calls.join(), masked ? '8' : '');
        }
    });

    it('saturates a prefixed vector scale in Wasm after VRSQ consumes inherited prefixes', async () => {
        const words = [
            0xd0110000, // vrsq.s S000, S000
            0xde000837, // clamp x/z to [-1, 1] and y to [0, 1], mask w
            0x650c8d8c, // vscl.q C300, C310, S300 overwrites its own scale
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (input: number[]) => {
            state.setPC(entry);
            state.vfpr.fill(9);
            state.vfpr[12] = 1;
            [13, 45, 77, 109].forEach((reg, lane) => state.vfpr_i[reg] = input[lane]);
            state.setVpfxs(0xe4);
            state.setVpfxd(1 << 8);
        };
        const cases = [
            {input: [0x40000000, 0xc0000000, 0x80000000, 0x3f000000], result: [1, 0, -0, 9]},
            {input: [0xff800000, 0x7f800000, 0xffc00001, 0], result: [-1, 1, NaN, 9]},
            {input: [0x80000000, 0x80000000, 0x3e800000, 0x40800000], result: [-0, 0, 0.25, 9]},
        ];
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = cases.map(({input}) => {
            reset(input);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const scale = state.vfpuMultiply.bind(state);
        let scales = 0;
        state.vfpuMultiply = (...args) => { scales++; scale(...args); };
        for (const [index, {input, result}] of cases.entries()) {
            reset(input);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[index]);
            [12, 44, 76, 108].forEach((reg, lane) => assert.ok(Object.is(state.vfpr[reg], result[lane])));
            assert.equal(state.hasVfpuPrefix, false);
        }
        assert.equal(scales, 0);
    });

    it('inlines scaled vector conversions with PSP NaNs, rounding, saturation and overlapping lanes', async () => {
        const words = [
            0xd2008088, // vf2in.q C200, C000, 0
            0xd23f8489, // vf2iz.q C210, C100, 31
            0xd240808a, // vf2iu.q C220, C000, 0
            0xd260808b, // vf2id.q C230, C000, 0
            0xd29f848c, // vi2f.q C300, C100, 31
            0xde000100, // mask the first destination lane
            0xd220808d, // vf2iz.q C310, C000, 0
            0xd241060e, // vf2iu.s S320, S120, 1
            0x03e00008, // jr ra
            0xd281a081, // vi2f.q C010, R000, 1 overwrites its second input
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = 2.5;
            state.vfpr[32] = -1.5;
            state.vfpr[64] = -2.5;
            state.vfpr_i[96] = 0xff800123;
            state.vfpr_i[1] = -45;
            state.vfpr[4] = Infinity;
            state.vfpr[36] = -Infinity;
            state.vfpr[68] = 3;
            state.vfpr[100] = -0.5;
            state.vfpr_i[6] = 1;
            state.vfpr_i[13] = 77;
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        const convert = state.vfpuScaledConvert.bind(state), destinations: number[] = [];
        state.vfpuScaledConvert = (...args) => { destinations.push(args[0]); convert(...args); };
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
        const column = (reg: number) => [0, 32, 64, 96].map(row => state.vfpr_i[reg + row]).join();
        assert.equal(column(8), '2,-2,-2,2147483647');
        assert.equal(column(9), '2147483647,-2147483648,2147483647,-1073741824');
        assert.equal(column(10), '3,-1,-2,2147483647');
        assert.equal(column(11), '2,-2,-3,2147483647');
        assert.equal(state.vfpr_i[13], 77);
        assert.equal(state.vfpr_i[14], 0);
        assert.equal(state.vfpr[33], -22.5);
        assert.equal(destinations.join(), '');
    });

    for (const shared of [true, false]) {
        it(`folds VFPU conversion prefixes in ${shared ? 'shared' : 'headless'} Wasm`, async () => {
            const memory = shared ? createSharedMemory(allocateWorkerRam(true)).memory : new TestMemory(entry + 0xc000);
            memory.setDataCacheEnabled(false);
            const config = new CpuConfig();
            config.backend = 'wasm';
            config.vfpuPrecision = shared ? 'fast' : 'accurate';
            const state = new CpuState(memory, new SyscallManager({}), config);
            state.RA = entry + 0x800;
            const blocks = state.icache.prepareWasmBlocks()!;
            const programs = [
                [0xdc02101b, 0xde000455, 0xd2018080], // vf2in.q in place, with a constant, mask and saturation bits
                [0xdc0000ff, 0xd2200088],             // vf2iz.p with swizzles outside the input width
                [0xdc00809f, 0xd2468080],             // vf2iu.q with shuffled and constant operands
                [0xdc0004e4, 0xde000855, 0xd2628000], // vf2id.t with absolute value and destination controls
                [0xdc0000f9, 0xde000105, 0xd2808088], // vi2f.q with a swizzle and saturation in an unmasked lane
            ];
            for (const [index, words] of programs.entries()) {
                const pc = entry + index * 32;
                [...words, 0x03e00008, 0].forEach((word, i) => memory.sw(pc + i * 4, word));
                state.icache.prepareWasmRegion(pc, blocks);
            }
            await blocks.flush();
            const convert = state.vfpuScaledConvert;
            let hostCalls = 0;
            state.vfpuScaledConvert = function (...args) { hostCalls++; return convert.apply(this, args); };
            const snapshot = () => [...state.vfpr_i, ...state.vfprc, +state.hasVfpuPrefix, state.PC].join();
            for (const [index, words] of programs.entries()) for (const inherited of [false, true]) {
                const reset = () => {
                    state.setPC(entry + index * 32);
                    state.eatPrefixes();
                    state.vfpr_i.fill(0x44420000);
                    state.vfpr[0] = -2.25;
                    state.vfpr[32] = 2.5;
                    state.vfpr_i[64] = 0x7f800123;
                    state.vfpr_i[96] = index % 2 ? 0x80000001 : 0xff800000;
                    if (inherited) {
                        state.setVpfxt(0);
                        state.setVpfxd(0x200);
                    }
                };
                reset();
                for (let i = 0; i < words.length + 2; i++) interpretCpuInstruction(state);
                const expected = snapshot();
                reset();
                hostCalls = 0;
                assert.ok(blocks.execute(state, words.length + 2));
                assert.equal(snapshot(), expected);
                assert.equal(hostCalls, Number(inherited));
            }
        });
    }

    it('keeps a VFPU prefix with an already compiled consumer and invalidates both on modification', async () => {
        const {state, memory, clock} = setup([]);
        const pc = entry + 0x3c, consumer = pc + 4;
        const words = [0xdc0003e4, 0xd0000088, 0x03e00008, 0]; // vpfxs, vmov.p, jr ra, nop
        words.forEach((word, i) => memory.sw(pc + i * 4, word));
        state.config.backend = 'wasm';
        const cache = state.icache, blocks = cache.prepareWasmBlocks()!;
        cache.prepareWasmRegion(consumer, blocks);
        await blocks.flush();
        assert.ok(blocks.hasPendingOrCompiledEntry(consumer));

        assert.equal(cache.prepareWasmRegion(pc, blocks), consumer + 4);
        await blocks.flush();
        state.setPC(pc);
        state.vfpr[0] = -2;
        state.vfpr[32] = -3;
        let hostCalls = 0;
        const setSource = state.setVpfxs.bind(state);
        state.setVpfxs = value => { hostCalls++; setSource(value); };
        const before = clock.microseconds;
        assert.ok(blocks.execute(state, 2));
        assert.equal(state.PC, consumer + 4);
        assert.equal(state.vfpr[8], 2);
        assert.equal(state.vfpr[40], 3);
        assert.equal(state.hasVfpuPrefix, false);
        assert.equal(Math.round((clock.microseconds - before) * 222), 2);
        assert.equal(hostCalls, 0);

        memory.sw(consumer, 0);
        cache.invalidateLine(consumer);
        assert.equal(blocks.hasPendingOrCompiledEntry(pc), false);
        assert.equal(blocks.hasPendingOrCompiledEntry(consumer), false);
    });

    it('folds a prefix into an always-executed branch slot and preserves it when a likely slot is annulled', async () => {
        const {state, memory, clock} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const prefix = 0xdd0003e4; // Absolute values in T.x and T.y.
        const dot = 0x64840088; // vdot.p S200, C000, C100
        const nops = Array<number>(63).fill(0);
        const branches = [0x08000000 | ((entry + 0x800) >>> 2), 0x10800002, 0x50800002]; // J, BEQ, BEQL
        for (const [index, branch] of branches.entries()) {
            const pc = entry + index * 0x200;
            [...nops, prefix, branch, dot].forEach((word, i) => memory.sw(pc + i * 4, word));
            state.icache.prepareWasmRegion(pc, blocks);
            if (index === 2) state.icache.prepareWasmRegion(pc + 64 * 4, blocks);
        }
        await blocks.flush();
        const setTarget = state.setVpfxt.bind(state), hostDot = state.vfpuDot.bind(state);
        let hostCalls = 0;
        state.setVpfxt = value => { hostCalls++; setTarget(value); };
        state.vfpuDot = (...args) => { hostCalls++; hostDot(...args); };
        const result = () => [state.PC, state.vfpr_i[8], ...state.vfprc, +state.hasVfpuPrefix].join();
        for (let index = 0; index < branches.length; index++) for (const test of [0, 1]) for (const inherited of [false, true]) {
            const pc = entry + index * 0x200;
            const annulled = index === 2 && test !== 0;
            const reset = () => {
                state.setPC(pc);
                state.eatPrefixes();
                state.setGPR(4, test);
                state.vfpr[0] = 2;
                state.vfpr[32] = 3;
                state.vfpr[4] = -4;
                state.vfpr[36] = -5;
                state.vfpr[8] = 77;
                if (inherited) state.setVpfxs(0xf055);
            };
            reset();
            for (let i = 0; i < 66 - Number(annulled); i++) interpretCpuInstruction(state);
            const expected = result();
            assert.equal(state.vfpr[8], annulled ? 77 : inherited ? 9 : 23);
            reset();
            hostCalls = 0;
            const before = clock.microseconds;
            if (index === 2) {
                assert.ok(blocks.execute(state, 64));
                assert.ok(blocks.execute(state, 2));
            } else {
                assert.equal(blocks.execute(state, 65), false);
                assert.equal(state.PC, pc);
                assert.equal(clock.microseconds, before);
                assert.ok(blocks.execute(state, 66));
            }
            assert.equal(result(), expected);
            assert.equal(Math.round((clock.microseconds - before) * 222), 66);
            assert.equal(hostCalls, index === 2 ? (annulled ? 1 : 2) : inherited ? 2 : 0);
        }
    });

    it('checks inherited VFPU prefixes at entry and across links including branch delay slots', async () => {
        const words = [
            0x66048088, // vhdp.q S200, C000, C100
            0x10200001, // beq r1, r0, entry+12
            0xde000100, // vpfxd [M, , , ] in the delay slot
            0x60048089, // vadd.q C210, C000, C100
            0x10200001, // beq r1, r0, entry+24
            0,
            0x03e00008, // jr ra
            0xd000808a, // vmov.q C220, C000
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.setGPR(1, 0);
            state.vfpr.fill(2);
            state.vfpr[8] = state.vfpr[9] = state.vfpr[10] = 77;
        };
        reset();
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const add = state.vfpuAddSubtract.bind(state), dot = state.vfpuDot.bind(state), move = state.vfpuMove.bind(state);
        const destinations: number[] = [];
        state.vfpuAddSubtract = (...args) => { destinations.push(args[0]); add(...args); };
        state.vfpuDot = (...args) => { destinations.push(args[0]); dot(...args); };
        state.vfpuMove = (...args) => { destinations.push(args[0]); move(...args); };
        for (const masked of [false, true, false]) {
            reset();
            if (masked) state.setVpfxd(1 << 8);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.PC, state.RA);
            assert.equal(state.vfpr[8], masked ? 77 : 14);
            assert.equal(state.vfpr[9], 77);
            assert.equal(state.vfpr[41], 4);
            assert.equal(state.vfpr[10], 2);
        }
        assert.equal(destinations.join(), '9,8,9,9');
    });

    it('emits VFPU identity vectors and folds constant prefixes while preserving inherited state', async () => {
        const words = [
            0xd0030011, // vidt.s with a one outside the written width
            0xd0030085, // vidt.p
            0xd003800a, // vidt.t
            0xdc0f0fe4, // vpfxs extends and negates the forced constants
            0xdd00001b, // vpfxt is consumed as well
            0xde00042d, // vpfxd masks lane 2 and sets different saturation modes
            0xd00380af, // vidt.q with a transposed destination
            0xdc0001e4, // vpfxs substitutes 1/3 for the first one
            0xd0078090, // vone.q
            0xdc0100e4, // vpfxs negates the first zero
            0xd0068094, // vzero.q
            0x03e00008, // jr ra
            0xd0038099, // vidt.q in the delay slot
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const init = state.initVfpuVector;
        const setSource = state.setVpfxs;
        let initCalls = 0, prefixCalls = 0;
        state.initVfpuVector = function (...args) { initCalls++; init.apply(this, args); };
        state.setVpfxs = function (...args) { prefixCalls++; setSource.apply(this, args); };
        const snapshot = () => [...state.vfpr_i, ...state.vfprc, +state.hasVfpuPrefix, state.PC].join();
        for (const inherited of [false, true]) {
            const reset = () => {
                state.setPC(entry);
                state.eatPrefixes();
                state.vfpr_i.fill(0x12345678);
                if (inherited) {
                    state.setVpfxs(0x10fe4);
                    state.setVpfxt(0);
                    state.setVpfxd(0x100);
                }
            };
            reset();
            for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
            const expected = snapshot();
            reset();
            initCalls = prefixCalls = 0;
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected);
            assert.equal(initCalls, Number(inherited));
            assert.equal(prefixCalls, 0);
        }
    });

    it('initializes VFPU matrices in worker blocks, consuming inherited prefixes and executing the delay slot', async () => {
        const words = [
            0xf3838080, // vmidt.q M000
            0xf3878004, // vmone.t M100
            0x03e00008, // jr ra
            0xf38600a8, // vmzero.p on a transposed matrix
        ];
        const {state} = setup(words);
        const reset = (prefixed: boolean) => {
            state.setPC(entry);
            state.vfpr_i.fill(0x12345678);
            if (prefixed) {
                state.setVpfxs(0x000010e4);
                state.setVpfxd(1 << 8);
            }
        };
        const expected = [false, true].map(prefixed => {
            reset(prefixed);
            state.getFunction(entry).execute(state);
            return state.vfpr_i.join();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const initialize = state.initVfpuMatrix.bind(state);
        let helperCalls = 0;
        state.initVfpuMatrix = (...args) => { helperCalls++; initialize(...args); };
        for (const prefixed of [false, true, false]) {
            reset(prefixed);
            assert.equal(blocks.execute(state, words.length), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.vfpr_i.join(), expected[+prefixed]);
            assert.equal(state.hasVfpuPrefix, false);
        }
        assert.equal(helperCalls, 1);
    });

    it('compiles matrix scaling with plain and known source prefixes while respecting inherited masks', async () => {
        const words = [
            0xf22080a0, // vmscl.q transposes over its source and scalar
            0xdc0000e1, // vpfxs swaps the first two lanes of the last row
            0xdd0000ff, // vpfxt selectors are overridden by the scalar instruction
            0xf2208080, // vmscl.q uses the known source prefix
            0x03e00008, // jr ra
            0xf22080a0, // vmscl.q in the delay slot
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            for (let lane = 0; lane < state.vfpr.length; lane++) state.vfpr[lane] = (lane + 1) / 11;
            state.vfpr[32] = 0.5;
            state.vfpr_i[64] = 0x80000001;
            state.vfpr_i[65] = 0xffc00042;
            state.vfpr[96] = Infinity;
            if (masked) state.setVpfxd(1 << 8);
        };
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return state.vfpr_i.join();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const scale = state.vfpuMatrixScale.bind(state);
        let helperCalls = 0;
        state.vfpuMatrixScale = (...args) => { helperCalls++; scale(...args); };
        for (const masked of [false, true, false]) {
            reset(masked);
            assert.equal(blocks.execute(state, words.length), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.vfpr_i.join(), expected[+masked]);
            assert.equal(state.hasVfpuPrefix, false);
        }
        assert.equal(helperCalls, 1);
    });

    it('keeps a contiguous VFPU prefix and arithmetic operation at the worker block limit', async () => {
        const words = [
            ...new Array<number>(63).fill(0),
            0xdc0000e1, // vpfxs [y,x,z,w] in the last nominal slot
            0x60048088, // vadd.q C200, C000, C100
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.setPC(entry);
        state.vfpr[0] = 10;
        state.vfpr[32] = 20;
        state.vfpr[4] = 1;
        assert.equal(blocks.execute(state, 64), false);
        assert.equal(state.PC, entry);
        assert.equal(blocks.execute(state, 65), true);
        assert.equal(state.PC, entry + 65 * 4);
        assert.equal(state.vfpr[8], 21);
        assert.equal(state.hasVfpuPrefix, false);
    });

    it('emits raw sign operations with a known source and destination prefix', async () => {
        const words = [
            0xd0028080, // vneg.q C000, C000
            0xdc0070a3, // Select constants in xyz and read z for w.
            0xde000200, // Preserve y in the destination.
            0xd0018080, // vabs.q C000, C000
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const runSign = state.vfpuSign.bind(state);
        let calls = 0;
        state.vfpuSign = (...args) => { calls++; runSign(...args); };
        for (const inheritedPrefix of [false, true]) {
            state.setPC(entry);
            state.vfpr_i[0] = 0x7f800123;
            state.vfpr_i[32] = 0;
            state.vfpr_i[64] = 0xff800321;
            state.vfpr_i[96] = 0x3f800000;
            if (inheritedPrefix) state.setVpfxs(0xe1);
            assert.equal(blocks.execute(state, words.length), true);
            assert.equal(state.PC, state.RA);
            assert.equal(calls, Number(inheritedPrefix));
            assert.equal(state.vfpr[0], Math.fround(1 / 6));
            assert.equal(state.vfpr_i[32] >>> 0, inheritedPrefix ? 0xff800123 : 0x80000000);
            assert.equal(state.vfpr_i[64], 0x3e800000);
            assert.equal(state.vfpr_i[96], 0x7f800321);
            assert.equal(state.hasVfpuPrefix, false);
        }
    });

    it('executes VFPU immediates, matrix copies, saturation and complement in Wasm', async () => {
        const words = [
            0xdf0c8000, // viim.s S300, -32768
            0xdf8cfc00, // vfim.s S300, -Inf
            0xf38080a0, // vmmov.q M000 transposed in place
            0xf380809c, // vmmov.q M700, M000
            0xf380a0bc, // vmmov.q E700, E000
            0xd0048080, // vsat0.q C000, C000
            0xd0058080, // vsat1.q C000, C000
            0xd0448080, // vocp.q C000, C000
        ];
        const {state, memory} = setup(words.flatMap(word => [word, 0x03e00008, 0]));
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        for (let i = 0; i < words.length; i++) state.icache.prepareWasmRegion(entry + i * 12, blocks);
        await blocks.flush();

        const input = getVectorRegs(0, VectorSize.Quad);
        const cases = [
            [0xc0000000, 0x40000000, 0x80000000, 0xffc00123],
            [0x80000001, 0x3f800000, 0x7f800000, 0xff800000],
        ];
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        for (let i = 0; i < words.length; i++) {
            const pc = entry + i * 12;
            assert.equal(memory.lw(pc) >>> 0, words[i]);
            for (const prefixed of [false, true]) {
                for (const values of cases) {
                    const reset = () => {
                        state.setPC(pc);
                        state.vfpr_i.forEach((_, n) => { state.vfpr_i[n] = 0x3f000000 + n; });
                        values.forEach((value, lane) => { state.vfpr_i[input[lane]] = value; });
                        if (prefixed) {
                            state.setVpfxs(0xe1);
                            state.setVpfxt(0x000008e4);
                            state.setVpfxd(0x101);
                        }
                    };
                    reset();
                    for (let step = 0; step < 3; step++) interpretCpuInstruction(state);
                    const expected = snapshot();
                    reset();
                    assert.ok(blocks.execute(state, 3));
                    assert.equal(state.PC, state.RA);
                    assert.equal(snapshot(), expected);
                    assert.equal(state.hasVfpuPrefix, false);
                }
            }
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('inlines VFPU constants and conditional moves using the latest comparison lanes', async () => {
        const words = [
            0xd0698084, // vcst.q C100, PI
            0x6c049182, // vcmp.q LT, C410, C100
            0xd2a69194, // vcmovt.q C500, C410, 6
            0xde000200, // Preserve y in the final conditional move
            0x03e00008,
            0xd2ae9198, // vcmovf.q C600, C410, 6
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(9);
            state.vfpr[17] = 2;
            state.vfpr[49] = 4;
            state.vfpr_i[81] = 0xff800123;
            state.vfpr[113] = -0;
            if (masked) state.setVpfxd(1 << 9);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const constant = state.vfpuConstant.bind(state), move = state.vcmovtf.bind(state);
        const calls: string[] = [];
        state.vfpuConstant = (...args) => { calls.push('constant'); constant(...args); };
        state.vcmovtf = (...args) => { calls.push(args[1] ? 'true' : 'false'); move(...args); };
        for (const masked of [false, true]) {
            calls.length = 0;
            reset(masked);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr[20], 2);
            assert.equal(state.vfpr[52], masked ? 4 : 9);
            assert.equal(state.vfpr_i[116] >>> 0, 0x80000000);
            assert.equal(state.vfpr[56], 9);
            assert.equal(state.vfpr_i[88] >>> 0, 0xff800123);
            assert.equal(calls.join(), masked ? 'constant' : '');
        }
    });

    it('folds adjacent prefixes into roots, arcsine and conditional moves', async () => {
        const words = [
            0xdc0100e4, 0xde000001, // Negate the final input and saturate the final result.
            0xd0178490,             // vasin.q
            0xdc0001e4,             // Take the absolute value of the final input.
            0xd0168488,             // vsqrt.q
            0xdc0000e7, 0xdd00001b, 0xde000203,
            0x03e00008,             // jr ra with a conditional move in the delay slot.
            0xd2a69194,             // vcmovt.q
        ];
        const {state, memory} = setup(words);
        const reference = new CpuState(memory, new SyscallManager({}), state.config);
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        state.vfpr.fill(0.75);
        const source = getVectorRegs(4, VectorSize.Quad);
        for (const [lane, word] of [0xbf400000, 0x80000000, 0x7f800123, 0xbf000000].entries()) state.vfpr_i[source[lane]] = word;
        state.vfprc[VFPU_CTRL.CC] = 0b0101;
        state.setPC(entry);
        reference.copyRegistersFrom(state);
        reference.setPC(entry);
        for (const word of words) interpretCpuInstruction(reference);
        state.vfpuUnaryMath = () => { throw new Error('Prefixed unary math called the host helper'); };
        state.vcmovtf = () => { throw new Error('Prefixed conditional move called the host helper'); };
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, reference.PC);
        assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
        assert.equal(state.vfprc.join(), reference.vfprc.join());
        assert.equal(state.hasVfpuPrefix, false);
    });

    it('lowers VFPU min/max with raw NaN bits, signed ties, aliases and destination masks', async () => {
        const words = [
            0x6d040004, // vmin.s S100, S000, S100 with a possible inherited mask
            0x6d04a081, // vmin.q C010, R000, C100 with overlapping inputs
            0xdd00f055, 0xde000200, // Literal ones and a mask for lane y
            0x6d848088, // vmax.q C200, C000, C100
            0xdc0000ff, 0x6d04800c, // vmin.t C300 with invalid S selectors
            0x03e00008, 0x6d840310, // vmax.s S400, S030, S100 in the delay slot
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(9);
            state.vfpr_i.set([1, 0x7f800123, 0xff800321, 0x80800000]);
            state.vfpr_i[4] = 0x80000000;
            state.vfpr_i[36] = 0x7f800000;
            state.vfpr_i[68] = 0xff800000;
            state.vfpr_i[100] = 0x007fffff;
            if (masked) state.setVpfxd(1 << 8);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const minMax = state.vfpuMinMax.bind(state);
        const calls: number[] = [];
        state.vfpuMinMax = (...args) => { calls.push(args[0]); minMax(...args); };
        for (const masked of [false, true]) {
            calls.length = 0;
            reset(masked);
            assert.equal(blocks.execute(state, words.length - 1), false);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr_i[4] >>> 0, 0x80000000);
            assert.equal(state.vfpr_i[33], 0x7f800000);
            assert.equal(state.vfpr_i[65] >>> 0, 0xff800321);
            assert.equal(state.vfpr[8], 1);
            assert.equal(state.vfpr[40], 9);
            assert.equal(state.vfpr[12], 0);
            assert.equal(state.vfpr_i[16] >>> 0, 0x80000000);
            assert.equal(calls.join(), masked ? '4' : '');
        }
    });

    it('uses SIMD for VFPU arithmetic while preserving PSP underflow, NaN and overlapping operands', async () => {
        if (!supportsWasmSimd()) return;
        const words = [
            0x64048088, // vmul.q C200, C000, C100
            0x60848089, // vsub.q C210, C000, C100
            0x6008a180, // vadd.q C000, R010, C200 (overlapping source)
            0xd0008084, // vmov.q C100, C000
            0x03e00008, // jr ra
            0x6504828a, // vscl.q C220, C020, S100
        ];
        const {state, memory} = setup(words);
        const reference = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        reference.RA = state.RA;
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        const emitted = blocks['owners'].get(entry);
        assert.ok(typeof emitted === 'object' && 'body' in emitted && Array.isArray(emitted.body) && emitted.body.some((byte, i, code) =>
            byte === 0xfd && code[i + 1] === 0xe6 && code[i + 2] === 1)); // f32x4.mul
        await blocks.flush();

        const source = getVectorRegs(0, VectorSize.Quad), target = getVectorRegs(4, VectorSize.Quad);
        const cases = [
            [0x00800000, 0x80800000, 0x00000001, 0x80000001, 0x3f7fffff, 0x3f7fffff, 0x7f800000, 0x80000000],
            [0x7f800000, 0xff800000, 0x7f800001, 0xff800001, 0x80000000, 0, 0xbf800000, 0x3f800000],
            [0x00800000, 0x80800000, 0x7f7fffff, 0xff7fffff, 0x00800001, 0x80800001, 0x40000000, 0x40000000],
        ];
        for (const [index, bits] of cases.entries()) {
            for (const cpu of [state, reference]) {
                cpu.setPC(entry);
                cpu.vfpr.fill(1);
                for (let lane = 0; lane < 4; lane++) {
                    cpu.vfpr_i[source[lane]] = bits[lane];
                    cpu.vfpr_i[target[lane]] = bits[lane + 4];
                }
                if (index === 2) cpu.setVpfxd(1 << 8);
            }
            for (let step = 0; step < words.length; step++) interpretCpuInstruction(reference);
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.PC, reference.PC);
            assert.equal(state.vfpr_i.join(), reference.vfpr_i.join());
            assert.equal(state.vfpuSourceLatch.join(), reference.vfpuSourceLatch.join());
        }
    });

    it('inlines unprefixed vector arithmetic with aliased inputs, signed flushes and PSP NaNs', async () => {
        const words = [
            0x60048098, // vadd.q C600, C000, C100 with an inherited mask
            0x60048088, // vadd.q C200, C000, C100
            0x60848089, // vsub.q C210, C000, C100
            0x6404808a, // vmul.q C220, C000, C100
            0x6406050b, // vmul.s just below minimum normal, rounds up without flush
            0x600ea081, // vadd.q C010, R000, C320 overwrites the second source lane
            0xde000100, // vpfxd [M, , , ]
            0x6404808f, // vmul.q with a masked destination
            0x03e00008, // jr ra
            0x650c8d8c, // vscl.q C300, C310, S300 overwrites its own scale
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr_i[0] = 0x80000001;
            state.vfpr[1] = 3;
            state.vfpr[4] = -0;
            state.vfpr_i[5] = 0x00800000;
            state.vfpr_i[6] = 0x3f7fffff;
            state.vfpr[32] = Infinity;
            state.vfpr[36] = -Infinity;
            state.vfpr[64] = -Infinity;
            state.vfpr[68] = 0;
            state.vfpr_i[96] = 0x00800000;
            state.vfpr_i[100] = 0x00800001;
            state.vfpr[12] = 2;
            state.vfpr[13] = 3;
            state.setVpfxd(1 << 8);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        const add = state.vfpuAddSubtract.bind(state), mul = state.vfpuMultiply.bind(state);
        const destinations: number[] = [];
        state.vfpuAddSubtract = (...args) => { destinations.push(args[0]); add(...args); };
        state.vfpuMultiply = (...args) => { destinations.push(args[0]); mul(...args); };
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
        assert.equal(state.vfpr_i[8] >>> 0, 0x80000000);
        assert.equal(state.vfpr_i[40], 0x7f800001);
        assert.equal(state.vfpr_i[74] >>> 0, 0xff800001);
        assert.equal(state.vfpr_i[105] >>> 0, 0x80000000);
        assert.equal(state.vfpr_i[11], 0);
        assert.equal(state.vfpr[33], 4);
        assert.equal(state.vfpr[12], 6);
        assert.equal(state.vfpr[44], 2);
        assert.equal(destinations.join(), '24');
    });

    it('stores exact positive zero for dots with no products after the VFPU input flush', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const programs = [
            [0x64848088], // vdot.q S200, C000, C100
            [0xdc0010e4, 0x64848008], // vdot.t with a forced zero in the first source lane
            [0x66048088], // vhdp.q S200, C000, C100
        ];
        for (const [index, words] of programs.entries()) {
            const pc = entry + index * 32;
            [...words, 0x03e00008, 0].forEach((word, i) => memory.sw(pc + i * 4, word));
            state.icache.prepareWasmRegion(pc, blocks);
        }
        await blocks.flush();
        const dot = state.vfpuDot;
        let hostCalls = 0;
        state.vfpuDot = function (...args) { hostCalls++; dot.apply(this, args); };
        for (const [index, words] of programs.entries()) for (const nonfinite of [false, true]) {
            const reset = () => {
                state.setPC(entry + index * 32);
                state.eatPrefixes();
                state.vfpr_i.fill(0);
                state.vfpr_i[0] = index === 1 ? 0x40000000 : 0x80000000;
                state.vfpr[32] = -2;
                state.vfpr_i[64] = 0x80000001;
                state.vfpr[4] = nonfinite ? Infinity : -4;
                state.vfpr[68] = -8;
                state.vfpr_i[100] = 0x80000000;
                state.vfpr[8] = 42;
            };
            reset();
            for (const _ of words) interpretCpuInstruction(state);
            const expected = state.vfpr_i[8];
            assert.equal(expected, nonfinite ? 0x7f800001 : 0);
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, words.length + 2));
            assert.equal(state.vfpr_i[8], expected);
            assert.equal(state.hasVfpuPrefix, false);
            assert.equal(hostCalls, Number(nonfinite));
        }
    });

    it('inlines normal fast dots and delegates prefixes, cancellation, tiny and non-finite results', async () => {
        const words = [
            0x64848008, // vdot.t S200, C000, C100 with an inherited mask
            0x64848009, // vdot.t with cancellation in the first three lanes
            0x6604808a, // vhdp.q ignores NaN in the last source lane
            0x6485818b, // vdot.q, subnormal input multiplied by a large value
            0x6484028c, // vdot.p, exact zero
            0x6486038d, // vdot.p, subnormal result
            0x6484808e, // vdot.q, NaN
            0xde000100, // vpfxd [M, , , ]
            0x6604808f, // vhdp.q with a masked destination
            0x03e00008, // jr ra
            0x64848000, // vdot.t, overwrite the first source in the delay slot
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr.set([2 ** 24, 2 ** -127, 1, 2 ** -126, 1, 2 ** 127, 0.5]);
            state.vfpr[34] = -1;
            state.vfpr[35] = 0;
            state.vfpr[37] = 4;
            state.vfpr[64] = -(2 ** 24);
            state.vfpr[65] = state.vfpr[97] = 0;
            state.vfpr_i[96] = 0x7f800123;
            state.vfpr[8] = state.vfpr[15] = 42;
            state.setVpfxd(1 << 8);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        const dot = state.vfpuDot.bind(state), destinations: number[] = [];
        state.vfpuDot = (...args) => { destinations.push(args[0]); dot(...args); };
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(state.vfpr_i.join(), expected);
        assert.equal(state.vfpr[0], 1);
        assert.equal(state.vfpr[8], 42);
        assert.equal(state.vfpr[9], 1);
        assert.equal(state.vfpr[10], 2);
        assert.equal(state.vfpr[11], 4);
        assert.equal(state.vfpr[15], 42);
        assert.equal(destinations.join(), '8,12,13,14,15');
    });

    it('keeps linked blocks running after a prefixed rotation with overlapping registers', async () => {
        const words = [
            0xf3a48080, // vrot.q C000, S000, [c, s, 0, 0]
            0x64848088, // vdot.q S200, C000, C100
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = 0.75;
            state.setVpfxs(0x000010e5);
            state.setVpfxd(1 << 9);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        reset();
        state.getFunction(entry).execute(state);
        const expected = snapshot();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(snapshot(), expected);
    });

    it('folds signed source modifiers and extra constant lanes into VFPU dot products', async () => {
        const words = [
            0xdc0001e4, // absolute x
            0xdd0180e4, // negate x and provide a fourth constant even in triple mode
            0x64848008, // vdot.t S200, C000, C100
            0xdc0080e4, // supply a fourth S constant too
            0xdd0080e4, // supply a fourth T constant
            0x64848009, // vdot.t S210, C000, C100
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (masked: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = -4;
            state.vfpr[32] = 2;
            state.vfpr[4] = -3;
            state.vfpr[68] = -2;
            if (masked) state.setVpfxd(1 << 8);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const expected = [false, true].map(masked => {
            reset(masked);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const dot = state.vfpuDot.bind(state), calls: number[] = [];
        state.vfpuDot = (...args) => { calls.push(args[0]); dot(...args); };
        for (const masked of [false, true]) {
            reset(masked);
            calls.length = 0;
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+masked]);
            assert.equal(state.vfpr[8], masked ? 1 : 12);
            assert.equal(state.vfpr[9], 12.25);
            assert.equal(calls.join(), masked ? '8' : '');
        }
    });

    it('keeps full quad transforms in Wasm with aliased registers and a return delay slot', async () => {
        const words = [
            0xf1848080, // vtfm4.q with a destination overlapping the matrix
            0xf1848008, // vhtfm4.t with an implicit homogeneous coordinate
            0x03e00008, // jr ra
            0xf184a084, // vtfm4.q using the transposed matrix and overwriting its input vector
        ];
        const {state} = setup(words);
        const reset = (input: string) => {
            state.setPC(entry);
            state.vfpr.fill(0);
            state.vfpr[0] = 2;
            state.vfpr[33] = -3;
            state.vfpr[66] = 4;
            state.vfpr[99] = -0;
            state.vfpr[4] = 0.5;
            state.vfpr[36] = 2;
            state.vfpr[68] = -1;
            state.vfpr[100] = 1;
            state.vfpr_i[2] = 0x80000001;
            if (input === 'masked') state.setVpfxd(1 << 8);
            if (input === 'tiny') state.vfpr[0] = 2 ** -126;
            if (input === 'nan') state.vfpr_i[0] = 0x7f800123;
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        const cases = ['normal', 'masked', 'tiny', 'nan'];
        const expected = cases.map(input => {
            reset(input);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const transform = state.vfpuTransformVector.bind(state);
        const calls: number[] = [];
        state.vfpuTransformVector = (...args) => { calls.push(args[0]); transform(...args); };
        for (const [index, input] of cases.entries()) {
            reset(input);
            calls.length = 0;
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[index], input);
            assert.equal(state.hasVfpuPrefix, false);
            assert.equal(calls.includes(0), input !== 'normal', input);
            if (input === 'normal') assert.equal(calls.length, 0);
        }
    });

    it('groups independent VHDP.Q rows while preserving scalar order, prefixes and budget', async () => {
        const rows = (vd: number, vs: number) => [0, 1, 2, 3].map(row =>
            0x66008080 | ((4 + row) << 16) | (vs << 8) | (vd + 32 * row));
        const words = [
            ...rows(8, 32), // C200 = M100 * [R000.xyz, 1]
            0xde000100,     // mask only the first scalar result of the next group
            ...rows(12, 32),
            ...rows(16, 16), // each write changes the next input
            ...rows(20, 24), // cancellation in the last row
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr.set([1, 2, 3, NaN]);
            for (let row = 0; row < 4; row++) state.vfpr[4 + row] = row + 1;
            state.vfpr[24] = -0.75;
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        reset();
        state.getFunction(entry).execute(state);
        const expected = snapshot();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length - 1), false);
        assert.equal(state.PC, entry);
        const scalar = state.vfpuDot.bind(state);
        const destinations: number[] = [];
        const group = state.vfpuHomogeneousDots.bind(state);
        const groups: number[] = [];
        state.vfpuHomogeneousDots = (...args) => { groups.push(args[0]); group(...args); };
        Object_definePropertyTemporarilly(state, 'vfpuDot', {
            configurable: true, value: (...args: Parameters<typeof scalar>) => {
                destinations.push(args[0]);
                scalar(...args);
            },
        }, () => assert.ok(blocks.execute(state, words.length)));
        assert.equal(snapshot(), expected);
        assert.equal(state.vfpr[12], 1);
        assert.equal(state.vfpr[44], 8);
        // Aliased rows execute as four ordered inline dots, never a fused transform.
        assert.equal([16, 48, 80, 112].map(i => state.vfpr[i]).join(), '4,11,25,53');
        assert.equal(state.vfpr[116], 0);
        assert.equal(groups.join(), '12,20');
        assert.equal(destinations.join(), '12,44,76,108,20,52,84,116');
    });

    it('links vertex color conversions and conditional moves through a packed delay slot', async () => {
        const words = [
            0xd2008088, // vf2in.q C200, C000, 0
            0xd03d888c, // vi2c.q S300, C200
            0xd03c88ac, // vi2uc.q S301, C200
            0xd0038091, // vidt.q C410
            0xd2a69194, // vcmovt.q C500, C410, 6
            0xd2ae9198, // vcmovf.q C600, C410, 6
            0xd05a8490, // vt5551.q C400, C100
            0xd05b849c, // vt5650.q C700, C100
            0xdc00001b, // vpfxs [w,z,y,x]
            0xde000200, // vpfxd masks the second output
            0x03e00008, // jr ra
            0xd0598484, // vt4444.q C100, C100
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(3);
            state.writeVfpuControl(VFPU_CTRL.CC, 5);
            [2 ** 24, -(2 ** 25), 2 ** 30, NaN].forEach((value, i) => state.vfpr[32 * i] = value);
            [0xffff00ff, 0x801100ff, 0x7f5500ff, 0x00aa00ff].forEach((value, i) => state.vfpr_i[4 + 32 * i] = value);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc].join();
        reset();
        state.getFunction(entry).execute(state);
        const expected = snapshot();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.ok(blocks.execute(state, words.length));
        assert.equal(state.PC, state.RA);
        assert.equal(snapshot(), expected);
        assert.equal(state.vfpr_i[12], 0x7f40fe01);
        assert.equal(state.vfpr_i[44] >>> 0, 0xff800002);
        assert.equal(state.vfpr[20], 0);
        assert.equal(state.vfpr[52], 3);
        assert.equal(state.vfpr[24], 3);
        assert.equal(state.vfpr[56], 1);
        assert.equal(state.vfpr_i[16] >>> 0, 0x881ffc1f);
        assert.equal(state.vfpr_i[60] >>> 0, 0xa81f501f);
        assert.equal(state.vfpr_i[4], 0x750f0a0f);
        assert.equal(state.vfpr_i[36] >>> 0, 0x801100ff);
    });

    it('keeps in-place packed coordinates and geometry linked through a vector branch', async () => {
        const words = [
            0xbc800000, // cache 0, 0(r4)
            0xd03b0080, // vs2i.p C000, C000
            0xd2908080, // vi2f.q C000, C000, 16
            0x66048008, // vhdp.t S200, C000, C100
            0xf104880c, // vtfm3.t C300, M200, C100
            0xf2848c10, // vcrsp.t C400, C300, C100
            0x6c048002, // vcmp.t LT, C000, C100
            0x49030002, // bvtl CC[0], done
            0x24060001, // li r6, 1
            0x24070002, // li r7, 2
            0x03e00008, // done: jr ra
            0x00000000,
        ];
        const {state} = setup(words);
        const reset = (input: number) => {
            state.setPC(entry);
            state.setGPR(6, 0);
            state.setGPR(7, 0);
            state.vfpr.fill(1);
            state.vfpr_i[0] = input;
            state.vfpr_i[32] = 0x7fff8000;
        };
        const snapshot = () => [state.PC, state.getGPR(6), state.getGPR(7), ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch].join();
        const inputs = [-1, 0x80000002];
        const expected = inputs.map(value => {
            reset(value);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const unpack = state.vfpuPackedConvert.bind(state);
        let helperCalls = 0;
        state.vfpuPackedConvert = (...args) => { helperCalls++; unpack(...args); };
        inputs.forEach((value, i) => {
            reset(value);
            assert.equal(blocks.execute(state, words.length), true);
            assert.equal(state.PC, state.RA);
            assert.equal(state.getGPR(6), 1 - i);
            assert.equal(state.getGPR(7), 2 * i);
            assert.equal(state.vfpr[64], -32768);
            assert.equal(state.vfpr[96], 32767);
            assert.equal(snapshot(), expected[i]);
        });
        assert.equal(helperCalls, 0);
    });

    it('folds source modifiers and destination masks into VFPU moves and integer conversions', async () => {
        const words = [
            0xdc02101b, // reverse lanes, use a constant in x and negate y
            0xde000200, // mask y without skipping its source latch
            0xd0008080, // vmov.q C000, C000
            0xdc0000f9, // swizzle y, z, w, w
            0xde000800, // keep w in the destination
            0xd2908088, // vi2f.q C200, C000, 16
            0xdc010003, // invalid signed swizzle yields -0 and keeps the previous latch
            0xd0000009, // vmov.s S210, S000
            0xdc0000ff, // reuse the first two latched source words
            0xd03b008c, // vs2i.p C300, C000
            0xde000001, // saturate to [0, 1]
            0xd000000a, // vmov.s S220, S000
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = (inherited: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr_i[0] = 0x3f800000;
            state.vfpr_i[32] = 0x80000007;
            state.vfpr_i[64] = 0x7f800123;
            state.vfpr_i[96] = 0x01000000;
            state.vfpuSourceLatch.fill(-7);
            if (inherited) state.setVpfxt(0x0000f055);
        };
        const snapshot = () => [state.PC, ...state.vfpr_i, ...state.vfprc, ...state.vfpuSourceLatch].join();
        const expected = [false, true].map(inherited => {
            reset(inherited);
            state.getFunction(entry).execute(state);
            return snapshot();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        const calls: number[] = [];
        const move = state.vfpuMove.bind(state), convert = state.vfpuScaledConvert.bind(state);
        state.vfpuMove = (...args) => { calls.push(args[0]); move(...args); };
        state.vfpuScaledConvert = (...args) => { calls.push(args[0]); convert(...args); };
        for (const inherited of [false, true]) {
            reset(inherited);
            calls.length = 0;
            assert.ok(blocks.execute(state, words.length));
            assert.equal(snapshot(), expected[+inherited]);
            assert.equal(state.vfpr_i[9] >>> 0, 0x80000000);
            assert.equal(state.vfpr[104], 1);
            assert.equal(calls.join(), inherited ? '0,10' : '10');
        }
    });

    it('forwards vector comparisons to branches but delays control register reads for one instruction', async () => {
        const words = [
            0x6c048002, // vcmp.t LT, C000, C100
            0x48660083, // mfvc r6, CC
            0x48670083, // mfvc r7, CC
            0x6c048004, // vcmp.t TR, C000, C100
            0xffff0000, // vnop
            0x48680083, // mfvc r8, CC
            0x6f848008, // vslt.t C200, C000, C100
            0xd047880c, // vavg.t S300, C200
            0x03e00008, // jr ra
            0x00000000,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = 0;
            state.vfprc[3] = 0;
            for (let i = 6; i <= 8; i++) state.setGPR(i, -1);
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        const compare = state.vfpuCompareRegisters.bind(state);
        let comparisons = 0;
        Object_definePropertyTemporarilly(state, 'vfpuCompareRegisters', {
            configurable: true, value: (...args: Parameters<CpuState['vfpuCompareRegisters']>) => {
                comparisons++;
                compare(...args);
            },
        }, () => assert.equal(blocks.execute(state, words.length), true));
        assert.equal(comparisons, 0);
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(6), 0);
        assert.equal(state.getGPR(7), 0x11);
        assert.equal(state.getGPR(8), 0x37);
        assert.equal(state.vfpr_i.join(), expected);
    });

    it('keeps VFPU comparisons that write vectors inside Wasm', async () => {
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const samples = [0x6f800000, 0x6f000000, 0x6e800000]; // VSLT, VSGE, VSCMP.
        const prefixes = [0xdc00004e, 0xdd0210e4, 0xde000401];
        const left = [0x7f800123, 0x80000007, 0xbf800000, 0xff800000];
        const right = [0x7f800000, 0, 0x3f800000, 0xff800001];
        const cases = samples.flatMap(op => [false, true].flatMap(inline => [1, 2, 3, 4].map(size => {
            const sizeBits = ((size - 1) & 1) << 7 | ((size - 1) & 2) << 14;
            // Write over S with a transposed destination to exercise overlapping lanes.
            const words = [...(inline ? prefixes : []), op | sizeBits | 0x40020, 0x03e00008, 0];
            return {size: size as VectorSize, inline, words};
        })));
        cases.forEach(({words}, i) => words.forEach((word, j) => memory.sw(entry + i * 32 + j * 4, word)));
        const compare = state.vfpuSetCompare.bind(state);
        let hostCalls = 0;
        state.vfpuSetCompare = (...args) => { hostCalls++; compare(...args); };
        for (const accurate of [false, true]) {
            memory.setDataCacheEnabled(accurate);
            const blocks = state.icache.prepareWasmBlocks()!;
            cases.forEach((_, i) => state.icache.prepareWasmRegion(entry + i * 32, blocks));
            await blocks.flush();
            cases.forEach(({size, inline, words}, i) => {
                for (const inherited of inline ? [false] : [false, true]) {
                    const reset = () => {
                        state.setPC(entry + i * 32);
                        state.eatPrefixes();
                        state.vfpr.fill(9);
                        getVectorRegs(0, size).forEach((reg, lane) => state.vfpr_i[reg] = left[lane]);
                        getVectorRegs(4, size).forEach((reg, lane) => state.vfpr_i[reg] = right[lane]);
                        if (inherited) state.setVpfxt(0xf000);
                    };
                    const result = () => [state.PC, +state.hasVfpuPrefix, ...state.vfpr_i, ...state.vfprc].join();
                    reset();
                    for (let j = 0; j < words.length; j++) interpretCpuInstruction(state);
                    const expected = result();
                    reset();
                    hostCalls = 0;
                    assert.ok(blocks.execute(state, words.length));
                    assert.equal(result(), expected, `case ${i} in bus mode ${accurate}`);
                    assert.equal(hostCalls, inherited ? 1 : 0);
                }
            });
        }
        assert.equal(state.config.compilation.javascript.count, 0);
    });

    it('sets VFPU condition bits for constant and classification comparisons in Wasm', async () => {
        const conditions = [
            VCondition.FL, VCondition.TR, VCondition.EZ, VCondition.EN, VCondition.EI,
            VCondition.ES, VCondition.NZ, VCondition.NN, VCondition.NI, VCondition.NS,
        ];
        const {state, memory} = setup([]);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        const probes = [
            [0x80000000, 0x807fffff, 0x00000001, 0x00000000],
            [0xff800000, 0x7f800001, 0x00800000, 0xffc00012],
            [0x7f800000, 0x807fffff, 0x80800000, 0xff7fffff],
        ];
        const cases: {pc: number; size: VectorSize}[] = [];
        for (const size of [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
            const width = ((size - 1) & 1) << 7 | ((size - 1) & 2) << 14;
            for (const condition of conditions) {
                const pc = entry + cases.length * 32;
                cases.push({pc, size});
                memory.sw(pc, 0x6c040000 | width | condition); // vcmp C000, C100
                memory.sw(pc + 4, 0x48660083); // mfvc r6, CC, before the comparison is visible
                memory.sw(pc + 8, 0x48670083); // mfvc r7, CC
                memory.sw(pc + 12, 0x03e00008);
                memory.sw(pc + 16, 0);
                state.icache.prepareWasmRegion(pc, blocks);
            }
        }
        await blocks.flush();
        const fallback = state.vfpuCompareRegisters;
        let hostCalls = 0;
        state.vfpuCompareRegisters = function (...args) { hostCalls++; fallback.apply(this, args); };
        for (const {pc, size} of cases) for (const values of probes) for (const prefixed of [false, true]) {
            const reset = () => {
                state.setPC(pc);
                state.writeVfpuControl(VFPU_CTRL.CC, 0x2a);
                getVectorRegs(0, size).forEach((reg, lane) => state.vfpr_i[reg] = values[lane]);
                if (prefixed) state.setVpfxs(0x1000); // Replace the first source component with +0.
            };
            const result = () => [state.PC, state.getGPR(6), state.getGPR(7), state.vfprc[VFPU_CTRL.CC], state.hasVfpuPrefix].join();
            reset();
            for (let i = 0; i < 5; i++) interpretCpuInstruction(state);
            const expected = result();
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, 5));
            assert.equal(result(), expected);
            assert.equal(hostCalls, Number(prefixed));
        }
    });

    it('folds adjacent VCMP prefixes while preserving inherited operands and the CC read hazard', async () => {
        const words = [
            0xdd0000ff, // vpfxt [w, w, w, w]
            0x6c048087, // vcmp.q GT, C000, C100
            0x48660083, // mfvc r6, CC, before GT is visible
            0x48670083, // mfvc r7, CC
            0xdc010003, // swizzle a missing lane and negate it
            0xde000800, // VCMP consumes D without applying its destination mask
            0x6c040008, // vcmp.s EZ, S000, S100
            0x48680083, // mfvc r8, CC, before EZ is visible
            0x48690083, // mfvc r9, CC
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const compare = state.vfpuCompareRegisters.bind(state);
        let hostCalls = 0;
        state.vfpuCompareRegisters = (...args) => { hostCalls++; compare(...args); };
        for (const inherited of [false, true]) {
            const reset = () => {
                state.setPC(entry);
                state.writeVfpuControl(VFPU_CTRL.CC, 0x2a);
                [1, 5, 3, 7].forEach((value, lane) => state.vfpr[getVectorRegs(0, VectorSize.Quad)[lane]] = value);
                [20, 20, 20, 2].forEach((value, lane) => state.vfpr[getVectorRegs(4, VectorSize.Quad)[lane]] = value);
                if (inherited) state.setVpfxs(0x0000f000); // Use +0 in every source lane.
            };
            const result = () => [state.PC, ...[6, 7, 8, 9].map(reg => state.getGPR(reg)),
                ...state.vfprc.slice(0, 4), state.hasVfpuPrefix].join();
            reset();
            for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
            const expected = result();
            reset();
            hostCalls = 0;
            assert.ok(blocks.execute(state, words.length));
            assert.equal(result(), expected);
            assert.equal(hostCalls, Number(inherited));
        }
    });

    it('moves VFPU control values inside Wasm while preserving compare and prefix order', async () => {
        const words = [
            0x6c048087, // vcmp.q GT, C000, C100
            0xd050830a, // vmfvc S202, CC
            0xd0510183, // vmtvc CC, S010
            0x48660083, // mfvc r6, CC
            0xd0510188, // vmtvc RCX0, S010
            0xd050880b, // vmfvc S203, RCX0
            0x48e40080, // mtvc r4, SPREFIX
            0xd0008088, // vmov.q C200, C000
            0xd050ff0c, // vmfvc from an unimplemented control index
            0x03e00008, // jr ra
            0xd0510381, // vmtvc TPREFIX, S030
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        state.icache.prepareWasmRegion(entry, blocks);
        await blocks.flush();
        const reset = () => {
            state.setPC(entry);
            state.resetThreadRegisters();
            state.setGPR(4, 0x1b); // [w, z, y, x]
            state.writeVfpuControl(VFPU_CTRL.CC, 0x2a);
            state.vfpr.fill(0);
            getVectorRegs(0, VectorSize.Quad).forEach((reg, lane) => state.vfpr[reg] = lane + 1);
            state.vfpr_i[1] = -23;
            state.vfpr_i[3] = -1;
        };
        const result = () => [state.PC, state.getGPR(6), ...state.vfpr_i, ...state.vfprc, state.hasVfpuPrefix].join();
        reset();
        for (let i = 0; i < words.length; i++) interpretCpuInstruction(state);
        assert.equal(state.vfpr_i[10], 0x3f);
        assert.equal(state.vfpr_i[11], 0x3f8fffe9);
        assert.equal(state.getGPR(6), 0x29);
        assert.equal(getVectorRegs(8, VectorSize.Quad).map(reg => state.vfpr[reg]).join(), '4,3,2,1');
        assert.equal(state.vfprc[VFPU_CTRL.TPREFIX], 0xfffff);
        const expected = result();
        reset();
        assert.ok(blocks.execute(state, words.length));
        assert.equal(result(), expected);
    });

    it('retires integer CC writes in Wasm before the delayed condition reaches branches', async () => {
        const words = [
            0x6c000001, // vcmp.s EQ, S000, S000
            0x48e40083, // mtvc r4, CC
            0x49010002, // bvt 0, entry+20
            0, 0, 0,
            0x03e00008, // jr ra
            0x48e40083, // mtvc r4, CC, in the delay slot
            0x49010002, // bvt 0, entry+44
            0, 0, 0,
        ];
        const {state} = setup(words);
        state.config.backend = 'wasm';
        const blocks = state.icache.prepareWasmBlocks()!;
        for (const pc of [entry, entry + 8, entry + 24, entry + 32]) state.icache.prepareWasmRegion(pc, blocks);
        await blocks.flush();
        for (const [start, branch] of [[entry, entry + 8], [entry + 24, entry + 32]]) {
            for (const [before, after] of [[0, 0x3f], [0x3f, 0]]) {
                state.setPC(start);
                state.RA = branch;
                state.vfpr[0] = 1;
                state.setGPR(4, after);
                state.writeVfpuControl(VFPU_CTRL.CC, before);
                assert.ok(blocks.execute(state, 20));
                assert.equal(state.PC, branch);
                assert.equal(state.readVfpuControl(VFPU_CTRL.CC, branch), after);
                assert.equal(state.getVfrCc(0, branch), !!before);
                assert.equal(blocks.execute(state, 20), false);
                interpretCpuInstruction(state);
                interpretCpuInstruction(state);
                assert.equal(state.PC, branch + (before ? 12 : 8));
            }
        }
    });

    it('publishes the last VFPU comparison when it executes in a return delay slot', async () => {
        const words = [
            0x6c048003, // vcmp.t LE, C000, C100
            0x03e00008, // jr ra
            0x6c048005, // vcmp.t NE, C000, C100
        ];
        const {state} = setup(words);
        state.RA = entry + 12;
        const reset = (prefixed: boolean) => {
            state.setPC(entry);
            state.vfpr.fill(1);
            state.vfpr[0] = 0;
            state.vfpr[32] = 2;
            state.vfpr_i[64] = 0x7f800001;
            state.writeVfpuControl(VFPU_CTRL.CC, 0x28);
            if (prefixed) state.setVpfxs(0xe1);
        };
        const condition = () => [
            state.readVfpuControl(VFPU_CTRL.CC, state.RA),
            state.readVfpuControl(VFPU_CTRL.CC, state.RA + 4),
            state.getVfrCc(1, state.RA),
            state.hasVfpuPrefix,
        ].join();
        const expected = [false, true].map(prefixed => {
            reset(prefixed);
            state.getFunction(entry).execute(state);
            return condition();
        });
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const [index, prefixed] of [false, true].entries()) {
            reset(prefixed);
            const compare = state.vfpuCompareRegisters.bind(state);
            let comparisons = 0;
            Object_definePropertyTemporarilly(state, 'vfpuCompareRegisters', {
                configurable: true, value: (...args: Parameters<CpuState['vfpuCompareRegisters']>) => {
                    comparisons++;
                    compare(...args);
                },
            }, () => assert.equal(blocks.execute(state, words.length), true));
            assert.equal(comparisons, Number(prefixed));
            assert.equal(state.PC, state.RA);
            assert.equal(condition(), expected[index]);
        }
    });

    it('passes a linked comparison to a conditional vector move with a destination prefix', async () => {
        const words = [
            0x6c048083, // vcmp.q LE, C000, C100
            0xde000400, // vpfxd [, , M, ]
            0xd2a68088, // vcmovt.q C200, C000, 6
            0x03e00008, 0,
        ];
        const {state} = setup(words);
        const reset = () => {
            state.setPC(entry);
            state.writeVfpuControl(VFPU_CTRL.CC, 0);
            for (let lane = 0; lane < 4; lane++) {
                state.vfpr[lane * 32] = lane & 1 ? 2 : 0;
                state.vfpr[lane * 32 + 4] = 1;
                state.vfpr[lane * 32 + 8] = 7;
            }
        };
        reset();
        state.getFunction(entry).execute(state);
        const expected = state.vfpr_i.join();
        const blocks = state.icache.blocks!;
        await blocks.flush();
        reset();
        assert.equal(blocks.execute(state, words.length), true);
        assert.equal(state.vfpr[8], 0);
        assert.equal(state.vfpr[72], 7);
        assert.equal(state.hasVfpuPrefix, false);
        assert.equal(state.vfpr_i.join(), expected);
    });

    it('keeps VFPU sync and flush in worker blocks and charges the CC read delay', async () => {
        const words = [
            0x6c048004, // vcmp.t TR, C000, C100
            0xffff0320, // vsync
            0x48660083, // mfvc r6, CC
            0x6c048000, // vcmp.t FL, C000, C100
            0xffff040d, // vflush
            0x48670083, // mfvc r7, CC
            0xdc00001b, // vpfxs [w,z,y,x]
            0xffff0320, // vsync
            0xffff040d, // vflush
            0x48680080, // mfvc r8, SPREFIX
            0x03e00008, // jr ra
            0x00000000,
        ];
        const {state, clock} = setup(words);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.setPC(entry);
        state.vfprc[3] = 0;
        state.setGPR(6, -1);
        state.setGPR(7, -1);
        state.setGPR(8, -1);
        state.setVpfxs(0xe4);
        const start = clock.microseconds;
        assert.equal(blocks.execute(state, words.length - 1), false);
        const read = state.readVfpuControl.bind(state);
        const controls: number[] = [];
        Object_definePropertyTemporarilly(state, 'readVfpuControl', {
            configurable: true, value: (index: number, pc: number) => {
                controls.push(index);
                return read(index, pc);
            },
        }, () => assert.ok(blocks.execute(state, words.length)));
        assert.equal(controls.join(), String(VFPU_CTRL.SPREFIX));
        assert.equal(state.PC, state.RA);
        assert.equal(state.getGPR(6), 0x37);
        assert.equal(state.getGPR(7), 0);
        assert.equal(state.getGPR(8), 0x1b);
        assert.equal(Math.round((clock.microseconds - start) * 222), words.length);
    });

    it('assembles large worker modules with multi-byte function sizes and indices', async () => {
        const {state, memory} = setup([]);
        const words = [...Array(24).fill(0x24420001), 0x03e00008, 0x24420001];
        state.RA = entry + 0x4000;
        const address = (index: number) => entry + index * words.length * 4;
        for (let i = 0; i < 127; i++) {
            const start = address(i);
            words.forEach((word, j) => memory.sw(start + j * 4, word));
            state.setPC(start);
            state.getFunction(start).execute(state);
        }
        const blocks = state.icache.blocks!;
        await blocks.flush();
        for (const index of [0, 124, 125, 126]) {
            state.setGPR(2, index);
            state.setPC(address(index));
            assert.ok(blocks.execute(state, words.length));
            assert.equal(state.getGPR(2), index + 25);
            assert.equal(state.PC, state.RA);
        }
    });

    it('unlinks rewritten code on a guest instruction cache hit without evicting the caller', async () => {
        const {state, memory} = setup([0xbc880010, 0x03e00008, 0]); // cache 8, 16(r4)
        const target = entry + 128;
        memory.sw(target, 0x03e00008);
        memory.sw(target + 4, 0x24010001);
        state.setGPR(4, target);
        state.getFunction(entry).execute(state);
        state.setPC(target);
        const callee = state.getFunction(target);
        callee.execute(state);
        const blocks = state.icache.blocks!;
        await blocks.flush();
        state.setPC(target);
        assert.equal(blocks.execute(state, 8), true);
        memory.sw(target + 4, 0x24010002);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 8), true);
        state.setPC(target);
        assert.equal(blocks.execute(state, 8), false);
        callee.execute(state);
        assert.equal(state.getGPR(1), 2);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 8), true);
    });

    it('keeps unrelated links when an in-flight block is replaced at the same PC', async () => {
        const {state, memory} = setup([0x03e00008, 0x24010001]);
        const neighbour = entry + 64;
        memory.sw(neighbour, 0x03e00008);
        memory.sw(neighbour + 4, 0x24020003);
        state.getFunction(entry).execute(state);
        state.setPC(neighbour);
        state.getFunction(neighbour).execute(state);
        const blocks = state.icache.blocks!;
        const compiling = blocks.flush();
        memory.sw(entry + 4, 0x24010002);
        state.cache(entry, 8, 0);
        state.setPC(entry);
        state.getFunction(entry).execute(state);
        const replacement = blocks.flush();
        await Promise.all([compiling, replacement]);
        state.setGPR(1, 0);
        state.setGPR(2, 0);
        state.setPC(entry);
        assert.equal(blocks.execute(state, 8), true);
        assert.equal(state.getGPR(1), 2);
        state.setPC(neighbour);
        assert.equal(blocks.execute(state, 8), true);
        assert.equal(state.getGPR(2), 3);
    });

    it('discards stale asynchronous links and revalidates code after restore', async () => {
        const {state, memory} = setup([0x03e00008, 0x24010001]);
        state.getFunction(entry).execute(state);
        const blocks = state.icache.blocks!;
        const compiling = blocks.flush();
        state.icache.invalidateAll();
        await compiling;
        state.setPC(entry);
        assert.equal(blocks.execute(state, 8), false);
        state.getFunction(entry).execute(state);
        await blocks.flush();
        state.setPC(entry);
        state.icache.invalidateChangedCode();
        assert.equal(blocks.execute(state, 8), true);
        memory.sw(entry + 4, 0x24010002);
        state.icache.invalidateChangedCode();
        state.setPC(entry);
        assert.equal(blocks.execute(state, 8), false);
        state.getFunction(entry).execute(state);
        assert.equal(state.getGPR(1), 2);
    });
});

describe('Wasm CPU loops', () => {
    it('matches the JS dynarec before and after asynchronous compilation', async () => {
        const memory = new TestMemory(1024);
        const entry = 0x100;
        const program = [
            0x24010005, // addiu r1, r0, 5
            0x24630001, // loop: addiu r3, r3, 1
            0xa0610000, // sb r1, 0(r3)
            0x1c20fffd, // bgtz r1, loop
            0x2421ffff, // delay slot: addiu r1, r1, -1
            0x03e00008, // jr ra
            0,
        ];
        program.forEach((word, index) => memory.sw(entry + index * 4, word));

        function execute(state: CpuState) {
            state.setPC(entry);
            state.setGPR(3, 0x200);
            state.RA = 0x300;
            memory.getPointerU8Array(0x201, 6).fill(0xff);
            state.getFunction(entry).execute(state);
            return [state.PC, state.getGPR(1), state.getGPR(3), ...memory.getPointerU8Array(0x201, 6)];
        }

        const syscalls = new SyscallManager({});
        const expected = execute(new CpuState(memory, syscalls, new CpuConfig()));
        assert.equal(JSON.stringify(expected), JSON.stringify([0x300, -1, 0x206, 5, 4, 3, 2, 1, 0]));
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, syscalls, config);
        assert.equal(JSON.stringify(execute(state)), JSON.stringify(expected));
        assert.equal(config.compilation.interpreterRuns, 1);

        for (let attempt = 0; attempt < 100 && !config.compilation.wasmCompile.count; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(config.compilation.wasmCompile.count, 1);
        const sharedMemory = memory.wasmLayout!;
        assert.equal(sharedMemory.memory.buffer, memory.getPointerU8Array(entry, 4).buffer);
        let hostStores = 0;
        const storeByte = memory.sb.bind(memory);
        memory.sb = (address, value) => { hostStores++; storeByte(address, value); };
        assert.equal(JSON.stringify(execute(state)), JSON.stringify(expected));
        assert.equal(config.compilation.wasmRuns, 1);
        assert.equal(config.compilation.wasmDirectRuns, 1);
        assert.equal(hostStores, 0);
    });

    it('synchronizes mirrored VRAM reads from a compiled Wasm loop', async () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x20;
        const mirror = address + 2 * Memory.EDRAM_SIZE;
        const memory = new TestMemory(mirror + 0x100);
        const entry = 0x100;
        const program = [
            0x24010001, // addiu r1, r0, 1
            0x8c640000, // loop: lw r4, 0(r3)
            0x24630004, // addiu r3, r3, 4
            0x1c20fffd, // bgtz r1, loop
            0x2421ffff, // delay slot: addiu r1, r1, -1
            0x03e00008, // jr ra
            0,
        ];
        program.forEach((word, index) => memory.sw(entry + index * 4, word));
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, new SyscallManager({}), config);
        function execute() {
            state.setPC(entry);
            state.setGPR(3, mirror | 0x40000000);
            state.RA = 0x300;
            state.getFunction(entry).execute(state);
            return state.getGPR(4);
        }

        assert.equal(execute(), 0);
        for (let attempt = 0; attempt < 100 && !config.compilation.wasmCompile.count; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        memory.deferVramWrite(address, 8, 8, destination => destination?.fill(0x5A));
        assert.equal(execute(), 0x5A5A5A5A);
        assert.equal(config.compilation.wasmDirectRuns, 1);
    });
});
