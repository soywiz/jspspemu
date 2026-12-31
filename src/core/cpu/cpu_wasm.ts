import type {CpuState} from './cpu_core';
import {Instruction} from './cpu_instruction';
import {Instructions} from './cpu_instructions';
import {Memory, WasmMemoryLayout} from '../memory';
import {dataCacheDirty, dataCacheLineSize, dataCacheRecentOffset, dataCacheSets, dataCacheTagsOffset} from '../cpu_data_cache';

export class CompilationTiming {
    count = 0;
    totalMs = 0;
    maxMs = 0;

    record(ms: number) {
        this.count++;
        this.totalMs += ms;
        this.maxMs = Math.max(this.maxMs, ms);
    }
}

export class CpuCompilationStats {
    javascript = new CompilationTiming();
    wasmEmission = new CompilationTiming();
    wasmCompile = new CompilationTiming();
    wasmLink = new CompilationTiming();
    wasmRuns = 0;
    wasmDirectRuns = 0;
    interpreterRuns = 0;
    wasmFailures = 0;
}

// The imported memory starts with 128 bytes of GPR scratch space. On FastMemory,
// PSP RAM follows that reserved page in the same buffer used by JavaScript.
export const enum Op {
    Block = 0x02, Loop = 0x03, If = 0x04, Else = 0x05, End = 0x0b, BranchIf = 0x0d, Return = 0x0f, Call = 0x10, Drop = 0x1a,
    CallIndirect = 0x11, ReturnCall = 0x12, Select = 0x1b, TableGet = 0x25, RefIsNull = 0xd1,
    F32Load = 0x2a, F32Store = 0x38, I64Load = 0x29, I64Store = 0x37, I64Add = 0x7c, I64Sub = 0x7d, I64Mul = 0x7e,
    F32Eq = 0x5b, F32Ne = 0x5c, F32Lt = 0x5d, F32Gt = 0x5e, F32Le = 0x5f, F32Ge = 0x60,
    F32Add = 0x92, F32Sub = 0x93, F32Mul = 0x94, F32Div = 0x95,
    F32Ceil = 0x8d, F32Floor = 0x8e, F32Nearest = 0x90, F32ConvertI32S = 0xb2, F32ConvertI64S = 0xb4, Misc = 0xfc,
    F32ReinterpretI32 = 0xbe, I32ReinterpretF32 = 0xbc, F64PromoteF32 = 0xbb, F32DemoteF64 = 0xb6,
    F64Const = 0x44, F64Eq = 0x61, F64Ne = 0x62, F64Le = 0x65, F64Ge = 0x66,
    F64Abs = 0x99, F64Neg = 0x9a, F64Ceil = 0x9b, F64Floor = 0x9c, F64Trunc = 0x9d, F64Nearest = 0x9e, F64Sqrt = 0x9f,
    F64ConvertI32S = 0xb7, F64Add = 0xa0, F64Sub = 0xa1,
    F64Mul = 0xa2, F64Div = 0xa3, F64Min = 0xa4, F64Max = 0xa5,
    I64ReinterpretF64 = 0xbd, I64Const = 0x42, I64Eqz = 0x50, I64DivS = 0x7f,
    I64Or = 0x84, I64Shl = 0x86, I64ShrS = 0x87, I64ShrU = 0x88, I32WrapI64 = 0xa7,
    Clz = 0x67, ExtendS = 0xac, ExtendU = 0xad, Extend8S = 0xc0, Extend16S = 0xc1,
    LocalGet = 0x20, LocalSet = 0x21, LocalTee = 0x22, Load = 0x28, Load8S = 0x2c, Load8U = 0x2d,
    Load16S = 0x2e, Load16U = 0x2f, Store = 0x36, Store8 = 0x3a, Store16 = 0x3b,
    Const = 0x41, Eqz = 0x45, Eq = 0x46, Ne = 0x47, LtS = 0x48, LtU = 0x49,
    GtS = 0x4a, GtU = 0x4b, LeS = 0x4c, LeU = 0x4d, GeS = 0x4e, GeU = 0x4f, Add = 0x6a, Sub = 0x6b, Mul = 0x6c,
    DivU = 0x6e, RemS = 0x6f, RemU = 0x70, And = 0x71,
    Or = 0x72, Xor = 0x73, Shl = 0x74, ShrS = 0x75, ShrU = 0x76, Rotr = 0x78,
}

export function unsignedLeb(value: number) {
    value >>>= 0;
    if (value < 0x80) return [value];
    if (value < 0x4000) return [(value & 0x7f) | 0x80, value >>> 7];
    if (value < 0x200000) return [(value & 0x7f) | 0x80, ((value >>> 7) & 0x7f) | 0x80, value >>> 14];
    const bytes: number[] = [];
    do {
        const byte = value & 0x7f;
        value >>>= 7;
        bytes.push(byte | (value ? 0x80 : 0));
    } while (value);
    return bytes;
}

export function constant(value: number) {
    value |= 0;
    if (value >= -0x40 && value < 0x40) return [Op.Const, value & 0x7f];
    const first = (value & 0x7f) | 0x80;
    const second = (value >> 7) & 0x7f;
    if (value >= -0x2000 && value < 0x2000) return [Op.Const, first, second];
    const third = (value >> 14) & 0x7f;
    if (value >= -0x100000 && value < 0x100000) return [Op.Const, first, second | 0x80, third];
    const fourth = (value >> 21) & 0x7f;
    if (value >= -0x8000000 && value < 0x8000000) return [Op.Const, first, second | 0x80, third | 0x80, fourth];
    return [Op.Const, first, second | 0x80, third | 0x80, fourth | 0x80, (value >> 28) & 0x7f];
}

const register = (index: number) => index ? [...constant(0), Op.Load, 2, index * 4] : constant(0);
const assign = (index: number, value: number[]) => index ? [...constant(0), ...value, Op.Store, 2, index * 4] : [];

export const registerBinary: Record<string, Op> = {
    add: Op.Add, addu: Op.Add, sub: Op.Sub, subu: Op.Sub, and: Op.And, or: Op.Or, xor: Op.Xor,
    slt: Op.LtS, sltu: Op.LtU,
};
export const immediateBinary: Record<string, Op> = {
    addi: Op.Add, addiu: Op.Add, andi: Op.And, ori: Op.Or, xori: Op.Xor, slti: Op.LtS, sltiu: Op.LtU,
};
export const immediateShift: Record<string, Op> = {sll: Op.Shl, sra: Op.ShrS, srl: Op.ShrU, rotr: Op.Rotr};
const loads = ['lb', 'lbu', 'lh', 'lhu', 'lw'] as const;
const stores = ['sb', 'sh', 'sw'] as const;
const directLoads = [[Op.Load8S, 1], [Op.Load8U, 1], [Op.Load16S, 2], [Op.Load16U, 2], [Op.Load, 4]];
const directStores = [[Op.Store8, 1], [Op.Store16, 2], [Op.Store, 4]];

function cachedRamAccess(writing: boolean) {
    const lineMask = ~(dataCacheLineSize - 1);
    const dirty = writing ? dataCacheDirty : 0;
    const wayMatches = (way: number) => [
        Op.LocalGet, 5, Op.Load, 2, way * 4, ...constant(lineMask | dirty), Op.And,
        Op.LocalGet, 2, ...constant(lineMask), Op.And, ...constant(dirty), Op.Or, Op.Eq,
    ];
    const useWay = (way: number) => [
        Op.LocalGet, 4, ...constant(dataCacheRecentOffset), Op.Add, ...constant(way), Op.Store8, 0, 0, ...constant(1),
    ];
    return [
        // An uncached alias must resolve the backing line even when a cached copy exists.
        Op.LocalGet, 3, ...constant(0x40000000), Op.And, Op.Eqz,
        Op.LocalGet, 3, ...constant(29), Op.ShrU, ...constant(5), Op.Ne, Op.And,
        Op.If, 0x7f,
        Op.LocalGet, 2, ...constant(6), Op.ShrU, ...constant(dataCacheSets - 1), Op.And, Op.LocalTee, 4,
        ...constant(3), Op.Shl, ...constant(dataCacheTagsOffset), Op.Add, Op.LocalSet, 5,
        ...wayMatches(0), Op.If, 0x7f, ...useWay(0),
        Op.Else, ...wayMatches(1), Op.If, 0x7f, ...useWay(1), Op.Else, ...constant(0), Op.End,
        Op.End,
        Op.Else, ...constant(0), Op.End,
    ];
}

function canAccessMemoryDirectly(address: number[], width: number, layout: WasmMemoryLayout, writing = false) {
    const mask = Memory.MASK & ~(width - 1);
    // VRAM accesses can remap an alias or synchronize with the renderer.
    return [
        ...address, Op.LocalTee, 3, ...constant(mask), Op.And, Op.LocalTee, 2, ...constant(layout.guestSize), Op.LtU,
        Op.LocalGet, 2, ...constant(Memory.DEFAULT_FRAME_ADDRESS), Op.Sub, ...constant(Memory.VRAM_WINDOW_SIZE), Op.GeU,
        Op.And,
        Op.If, 0x7f,
        Op.LocalGet, 2, ...constant(Memory.MAIN_OFFSET), Op.GeU, Op.If, 0x7f,
        ...cachedRamAccess(writing), Op.Else, ...constant(1), Op.End,
        Op.Else, ...constant(0), Op.End,
    ];
}

function guestAddress(layout: WasmMemoryLayout) {
    return [Op.LocalGet, 2, ...constant(layout.guestBase), Op.Add];
}

function encodeInstruction(name: string, instruction: Instruction, layout?: WasmMemoryLayout) {
    const {rs, rt, rd, imm16, u_imm16, pos} = instruction;
    if (name === 'nop') return [];
    if (name === 'lui') return assign(rt, constant(imm16 << 16));
    if (registerBinary[name]) return assign(rd, [...register(rs), ...register(rt), registerBinary[name]]);
    if (immediateBinary[name]) {
        const immediate = name === 'andi' || name === 'ori' || name === 'xori' ? u_imm16 : imm16;
        return assign(rt, [...register(rs), ...constant(immediate), immediateBinary[name]]);
    }
    if (immediateShift[name]) return assign(rd, [...register(rt), ...constant(pos), immediateShift[name]]);
    const address = [...register(rs), ...constant(imm16), Op.Add];
    const load = loads.findIndex(operation => operation === name);
    if (load !== -1) {
        const [opcode, width] = directLoads[load];
        const value = layout ? [
            ...canAccessMemoryDirectly(address, width, layout), Op.If, 0x7f,
            ...guestAddress(layout), opcode, 0, 0,
            Op.Else, Op.LocalGet, 3, ...constant(load), Op.Call, 0, Op.End,
        ] : [...address, ...constant(load), Op.Call, 0];
        return rt ? assign(rt, value) : [...value, Op.Drop];
    }
    const store = stores.findIndex(operation => operation === name);
    if (store !== -1) {
        const [opcode, width] = directStores[store];
        return layout ? [
            ...canAccessMemoryDirectly(address, width, layout, true), Op.If, 0x40,
            ...guestAddress(layout), ...register(rt), opcode, 0, 0,
            Op.Else, Op.LocalGet, 3, ...register(rt), ...constant(store), Op.Call, 1, Op.End,
        ] : [...address, ...register(rt), ...constant(store), Op.Call, 1];
    }
    return undefined;
}

export const branchComparisons: Record<string, Op> = {
    beq: Op.Eq, bne: Op.Ne, bgez: Op.GeS, bgtz: Op.GtS, blez: Op.LeS, bltz: Op.LtS,
};

function name(instruction: Instruction) {
    return Instructions.instance.decodeForExecution(instruction.IDATA).name;
}

export function section(id: number, bytes: number[]) { return [id, ...unsignedLeb(bytes.length), ...bytes] }
export function field(value: string) { return [value.length, ...Array.from(value, char => char.charCodeAt(0))] }

function moduleBytes(body: number[], condition: number[], delay: number[]) {
    const i32 = 0x7f;
    const code = [
        1, 5, i32, // Branch condition, physical address, original address, cache set and tag address.
        Op.Loop, 0x40,
        ...body,
        ...condition, Op.LocalSet, 1,
        ...delay,
        Op.LocalGet, 1, Op.Eqz, Op.If, 0x40, ...constant(0), Op.LocalGet, 0, Op.Sub, Op.Return, Op.End,
        Op.LocalGet, 0, ...constant(1), Op.Sub, Op.LocalTee, 0, Op.BranchIf, 0,
        Op.End,
        ...constant(0), Op.End,
    ];
    return new Uint8Array([
        0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
        ...section(1, [3, 0x60, 2, i32, i32, 1, i32, 0x60, 3, i32, i32, i32, 0, 0x60, 1, i32, 1, i32]),
        ...section(2, [3,
            ...field('env'), ...field('load'), 0, 0,
            ...field('env'), ...field('store'), 0, 1,
            ...field('env'), ...field('registers'), 2, 0, 1,
        ]),
        ...section(3, [1, 2]),
        ...section(7, [1, ...field('run'), 0, 2]),
        ...section(10, [1, ...unsignedLeb(code.length), ...code]),
    ]);
}

export class WasmLoop {
    private static readonly fallbackRegisters = new WeakMap<CpuState, {memory: WebAssembly.Memory; registerScratch: Int32Array}>();
    private module?: WebAssembly.Module;
    private runners = new WeakMap<CpuState, ((budget: number) => number) | null>();

    constructor(readonly start: number, readonly end: number, bytes: Uint8Array<ArrayBuffer>,
                private instructions: [number, string][], private stats: CpuCompilationStats) {
        const submitted = performance.now();
        void WebAssembly.compile(bytes).then(module => {
            this.module = module;
            stats.wasmCompile.record(performance.now() - submitted);
        }, () => { stats.wasmFailures++ });
    }

    matchesCode(memory: Memory) {
        return this.instructions.every(([word], index) => memory.fetchInstruction(this.start + index * 4) === word);
    }

    execute(state: CpuState) {
        const runner = this.getRunner(state);
        const instructionCount = this.instructions.length;
        // A pending timer cannot interrupt execution until interrupts are enabled again.
        const deadline = state.insideInterrupt || !state.IC ? Infinity : state.kernelClock?.cyclesUntilDeadline ?? Infinity;
        const budget = Math.max(1, Math.ceil(deadline / instructionCount));
        if (runner) {
            this.stats.wasmRuns++;
            if (state.memory.wasmLayout) this.stats.wasmDirectRuns++;
            const iterations = Math.min(262144, budget);
            while (true) {
                const remaining = runner(iterations);
                state.setPC(remaining ? this.end : this.start);
                const executed = remaining ? iterations + remaining + 1 : iterations;
                state.checkCycles(executed * instructionCount);
                if (remaining) break;
                if (!state.insideInterrupt) this.yieldLoop(state);
            }
            return;
        }

        this.stats.interpreterRuns++;
        state.setPC(this.start);
        const iterations = Math.min(budget, Math.ceil(16384 / instructionCount));
        for (let iteration = 0; iteration < iterations || state.insideInterrupt; iteration++) {
            for (const [word, method] of this.instructions) {
                state.IDATA = word;
                const execute = (state as unknown as Record<string, (this: CpuState) => void>)[method];
                execute.call(state);
            }
            if (state.PC === this.end) {
                state.checkCycles((iteration + 1) * instructionCount);
                return;
            }
        }
        state.checkCycles(iterations * instructionCount);
        this.yieldLoop(state);
    }

    private yieldLoop(state: CpuState): never {
        state.setPC(this.start);
        state.jumpCall = null;
        return state.throwEndCycles();
    }

    private getRunner(state: CpuState) {
        const {memory} = state;
        if (!this.module) return null;
        const existing = this.runners.get(state);
        if (existing !== undefined) return existing;
        const start = performance.now();
        let runner: ((budget: number) => number) | null = null;
        try {
            let layout = memory.wasmLayout ?? WasmLoop.fallbackRegisters.get(state);
            if (!layout) {
                const registers = new WebAssembly.Memory({initial: 1, maximum: 1});
                layout = {memory: registers, registerScratch: new Int32Array(registers.buffer, 0, 32)};
                WasmLoop.fallbackRegisters.set(state, layout);
            }
            const instance = new WebAssembly.Instance(this.module, {env: {
                registers: layout.memory,
                load: (address: number, operation: number) => memory[loads[operation]](address),
                store: (address: number, value: number, operation: number) => memory[stores[operation]](address, value),
            }});
            const run = instance.exports.run as (budget: number) => number;
            const scratch = layout.registerScratch;
            runner = budget => state.withWasmRegisters(scratch, () => run(budget));
        } catch {
            this.stats.wasmFailures++;
        }
        this.stats.wasmLink.record(performance.now() - start);
        this.runners.set(state, runner);
        return runner;
    }
}

export function compileWasmLoop(memory: Memory, start: number, max: number, labels: Record<number, boolean>, stats: CpuCompilationStats) {
    const emissionStart = performance.now();
    const body: number[] = [];
    const instructions: [number, string][] = [];
    const limit = Math.min(max, start + 64 * 4);
    for (let pc = start; pc < limit; pc += 4) {
        if (pc !== start && labels[pc]) return undefined;
        const instruction = Instruction.fromMemoryAndPC(memory, pc);
        const operation = name(instruction);
        instructions.push([instruction.IDATA, `int_${operation}`]);
        const comparison = branchComparisons[operation];
        if (comparison) {
            if (pc + 4 > max || labels[pc + 4] || pc + 4 + instruction.imm16 * 4 !== start) return undefined;
            const delay = Instruction.fromMemoryAndPC(memory, pc + 4);
            const delayName = name(delay);
            const delayCode = encodeInstruction(delayName, delay, memory.wasmLayout);
            if (!delayCode || !body.length) return undefined;
            const right = operation === 'beq' || operation === 'bne' ? register(instruction.rt) : constant(0);
            const bytes = moduleBytes(body, [...register(instruction.rs), ...right, comparison], delayCode);
            stats.wasmEmission.record(performance.now() - emissionStart);
            instructions.push([delay.IDATA, `int_${delayName}`]);
            return new WasmLoop(start, pc + 8, bytes, instructions, stats);
        }
        const code = encodeInstruction(operation, instruction, memory.wasmLayout);
        if (!code) return undefined;
        body.push(...code);
    }
    return undefined;
}
