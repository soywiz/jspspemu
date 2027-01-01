import "../../emu/global"

import {
    addressToHex,
    CpuBreakException, fields, InterruptBreakException,
    logger,
    NumberDictionary, ProgramExitException,
    sprintf,
    StringDictionary
} from "../../global/utils";
import {BitUtils, MathFloat, MathUtils} from "../../global/math";
import {compareNumbers} from "../../global/array";
import {Integer64} from "../../global/int64";
import {AllegrexCacheTag} from '../cpu_cache_tag';
import {Memory, workerWasmMemory} from "../memory";
import {WasmBlockCache, type CompileWasmRegions, type WasmCompileRegion} from "./cpu_wasm_blocks";
import {DataCacheOperation} from '../cpu_data_cache';
import {ANodeStm, ANodeStmLabel, MipsAstBuilder} from "./cpu_ast";
import {Instructions, reservedInstruction} from "./cpu_instructions";
import {BranchFlagStm, InstructionAst} from "./cpu_codegen";
import {Cop0ClockRegister, DecodedInstruction, Instruction, isScalarFpuCompare} from "./cpu_instruction";
import {getMatrixRegs, getVectorRegs, VectorSize, VfpuConstants, vfpuArithmeticBits, VfpuCompareOperation, vfpuDotBits, vfpuDotBitsFast, VfpuExponentOperation, vfpuFlushDenormal,
    vfpuHalfToFloatBits, vfpuIdentityMask, vfpuMathBits, VfpuMathOperation, vfpuMinMaxKey, vfpuPackBytes, VfpuPackOperation, vfpuPackVector, vfpuPrefixConstant,
    VfpuPrecision, vfpuAverageWeights, vfpuTrigBits, VfpuTrigOperation, isVfpuPrefixInstruction} from "./cpu_vfpu";
import {compileWasmLoop, CpuCompilationStats, WasmLoop} from "./cpu_wasm";
import {MipsDisassembler} from "./cpu_assembler";
import {AnsiEscapeCodes} from "../../util/AnsiEscapeCodes";
import {Float32, Int32, Int64, IType, Ptr, StringzVariable, UInt32} from "../../global/struct";
import {Stream} from "../../global/stream";
import type {Thread} from "../../hle/manager/thread";
import {KernelClock} from "../../hle/manager/kernelclock";

//const DEBUG_FUNCGEN = true;
const DEBUG_FUNCGEN = false;

const DEBUG_NATIVEFUNC = false;
const HOST_CLOCK_CHECK_CYCLES = 2048;
//const DEBUG_NATIVEFUNC = true;

export class BaseCustomType implements IType<number> {
    read(stream: Stream): any { return stream.readUInt32LE(); }
    write(stream: Stream, value: any): void { stream.writeUInt32LE(value); }
    get length() { return 4; }
}

export class MemoryType extends BaseCustomType { }
export class ThreadType extends BaseCustomType { }
export class BoolType extends BaseCustomType { }
export class VoidType extends BaseCustomType { }
export class BytesType extends BaseCustomType { }
export class CpuStateType extends BaseCustomType { }
export class FixedBytesType extends BaseCustomType {
    constructor(public size: number) {
        super();
    }
}

export const MemoryTypeType = new MemoryType()
export const ThreadTypeType = new ThreadType()
export const CpuStateTypeType = new CpuStateType()
export const BoolTypeType = new BoolType()
export const VoidTypeType = new VoidType()
export const BytesTypeType = new BytesType()


export const enum CpuSpecialAddresses {
	EXIT_THREAD = 0x01337000,
    EXIT_INTERRUPT = 0x01337004,
    EXIT_CALLBACK = 0x01337008,
    EXIT_EXTENDED_STACK = 0x0133700c,
}

export const enum DelaySlot {
    None,
    Branch,
    Jump,
    FallthroughBranch,
    Annulled,
}

export const enum FpuException {
    Inexact = 1,
    Underflow = 2,
    Overflow = 4,
    DivideByZero = 8,
    Invalid = 16,
}

const FPU_MIN_NORMAL = 2 ** -126;
const FPU_MAX_FINITE = (2 - 2 ** -23) * 2 ** 127;

export interface ICpuExecutable {
	execute(state: CpuState): void;
}

export interface IInstructionCache {
	getFunction(pc: number): ICpuExecutable;
}

class VfpuPrefixBase {
	enabled = false;
	constructor(private vfrc: Int32Array, private index: number, private defaultValue: number) { }
    useControlRegisters(registers: Int32Array) { this.vfrc = registers; }
	_info: number = 0;
	_readInfo() { this._info = this.getInfo(); }
	eat() {
        this.enabled = false;
        this.vfrc[this.index] = this.defaultValue;
    }
	getInfo() { return this.vfrc[this.index]; }
	setInfo(info: number) {
		this.vfrc[this.index] = info;
		this.enabled = true;
	}
}

export interface IEmulatorContext {
    interruptManager?: {enabled: boolean; interruptSequence?: number};
    memory?: Memory;
    reportUnlinkedImport?(name: string): void;
}

export class NativeFunction {
	name: string = '';
	nid: number = 0;
	firmwareVersion: number = 0;
    declare preferGuestExport?: boolean;
    declare unimplemented?: boolean;
    declare observesInstructionCache?: boolean;
    // @ts-ignore
    call: (context: IEmulatorContext, state: CpuState, native?: NativeFunction) => void;
    // @ts-ignore
	nativeCall: Function;
}

export class SyscallManager {
    private calls: NumberDictionary<NativeFunction> = {};
    private lastId: number = 1;

	constructor(public context: IEmulatorContext) {
    }

    register(nativeFunction: NativeFunction) {
        return this.registerWithId(this.lastId++, nativeFunction);
    }

    registerWithId(id: number, nativeFunction: NativeFunction) {
        if (nativeFunction.observesInstructionCache) this.context.memory?.instructionCacheTags?.observe();
        this.calls[id] = nativeFunction;
        return id;
    }

    unregister(id: number) { delete this.calls[id]; }

	getName(id: number) {
        const c = this.calls[id];
        if (c) return c.name;
		return `syscall_${id}`;
	}
	
	getNativeFunction(id:number) {
		return this.calls[id];
	}

	call(state: CpuState, id: number) {
        const nativeFunction: NativeFunction = this.calls[id];
        if (!nativeFunction) throw `Can't call syscall ${this.getName(id)}: ${addressToHex(id)}"`;
		if (DEBUG_NATIVEFUNC) {
			console.log(`calling syscall ${addressToHex(id)}, ${id}, ${nativeFunction.name} with cpustate:${state.id}`);
		}

        nativeFunction.call(this.context, state, nativeFunction);
    }
}



class VfpuPrefixRead extends VfpuPrefixBase {
    hasInvalidSwizzle(lane: number, size: number, clear = 0, force = 0) {
        const info = ((this.enabled ? this.getInfo() : 0xe4) & ~clear) | force;
        return ((info >>> (lane * 2)) & 3) >= size && !(info & (1 << (12 + lane)));
    }

    transformValues(input: Int32Array | number[], output: Int32Array | number[], floatBits = false,
                    clear = 0, force = 0, length = input.length) {
        if (!this.enabled && !clear && !force) {
            for (let lane = 0; lane < length; lane++) output[lane] = input[lane];
            return;
        }
        // Snapshot the lanes since the output may be the input array itself.
        this.transformLanes(input[0] ?? 0, input[1] ?? 0, input[2] ?? 0, input[3] ?? 0, output,
            ((this.enabled ? this.getInfo() : 0xe4) & ~clear) | force, floatBits, length);
    }

    readRegisterBits(input: Int32Array, registers: readonly number[], output: number[], clear: number, force: number) {
        const size = registers.length;
        const x = input[registers[0]], y = size >= 2 ? input[registers[1]] : 0;
        const z = size >= 3 ? input[registers[2]] : 0, w = size >= 4 ? input[registers[3]] : 0;
        const info = ((this.enabled ? this.getInfo() : 0xe4) & ~clear) | force;
        if (info === 0xe4) {
            output[0] = x; output[1] = y; output[2] = z; output[3] = w;
        } else {
            this.transformLanes(x, y, z, w, output, info, true, 4);
        }
    }

    private transformLanes(x: number, y: number, z: number, w: number, output: Int32Array | number[],
                           info: number, floatBits: boolean, length: number) {
        for (let lane = 0; lane < length; lane++) {
            const index = (info >>> (2 * lane)) & 3;
            const absolute = (info >>> (8 + lane)) & 1;
            const constant = (info >>> (12 + lane)) & 1;
            const negate = (info >>> (16 + lane)) & 1;
            let value: number;
            if (constant) {
                value = vfpuPrefixConstant(index, absolute);
                if (floatBits) value = MathFloat.reinterpretFloatAsInt(value);
            } else {
                value = index === 0 ? x : index === 1 ? y : index === 2 ? z : w;
                if (absolute) value = floatBits ? value & 0x7fffffff : Math.abs(value);
            }
            if (negate) value = floatBits ? value ^ 0x80000000 : MathFloat.neg(value);
            output[lane] = value;
        }
    }
}

class VfpuPrefixWrite extends VfpuPrefixBase {
	//getDestinationSaturation(i: number) { return (this._info >> (0 + i * 2)) & 3; }
	//getDestinationMask(i: number) { return (this._info >> (8 + i * 1)) & 1; }

    storeTransformedValues(vfpr: Float32Array | Int32Array, indices: readonly number[], values: number[],
                           floatBits = false, applySaturation = true, start = 0) {
        this._readInfo();
        if (!this.enabled) {
            for (let i = start; i < indices.length; i++) vfpr[indices[i]] = values[i - start];
            return;
        }
        for (let i = start; i < indices.length; i++) {
            this.storeLane(vfpr, indices[i], values[i - start], i - start, floatBits, applySaturation);
        }
    }

    storeFirstLane(vfpr: Float32Array | Int32Array, register: number, value: number, floatBits = false) {
        this._readInfo();
        if (this.enabled) this.storeLane(vfpr, register, value, 0, floatBits, true);
        else vfpr[register] = value;
    }

    private storeLane(vfpr: Float32Array | Int32Array, register: number, value: number, lane: number,
                      floatBits: boolean, applySaturation: boolean) {
        if (this._info & (1 << (8 + lane))) return;
        const saturation = (this._info >>> (lane * 2)) & 3;
        if (applySaturation && (saturation === 1 || saturation === 3)) {
            const floatValue = floatBits ? MathFloat.reinterpretIntAsFloat(value) : value;
            if (!floatBits || !Number.isNaN(floatValue)) {
                const clamped = saturation === 1 ? MathFloat.sat0(floatValue) : MathFloat.sat1(floatValue);
                value = floatBits ? MathFloat.reinterpretFloatAsInt(clamped) : clamped;
            }
        }
        vfpr[register] = value;
    }
}

export const enum VFPU_CTRL {
	SPREFIX, TPREFIX, DPREFIX, CC, INF4, RSV5, RSV6, REV,
	RCX0, RCX1, RCX2, RCX3, RCX4, RCX5, RCX6, RCX7, MAX,
}

export const enum VCondition {
	FL, EQ, LT, LE, TR, NE, GE, GT,
	EZ, EN, EI, ES, NZ, NN, NI, NS
}

export type CpuBackend = 'interpreter' | 'javascript' | 'wasm';

export class CpuConfig {
    backend: CpuBackend;
    emulateDataCache = true;
    compilation = new CpuCompilationStats();
    compileWasmRegions?: CompileWasmRegions;
    private dotProduct = vfpuDotBits;

    constructor(interpreted = false) { this.backend = interpreted ? 'interpreter' : 'javascript' }
    get interpreted() { return this.backend === 'interpreter' }
    set interpreted(value: boolean) { this.backend = value ? 'interpreter' : 'javascript' }
    get vfpuDotProduct() { return this.dotProduct; }
    get vfpuPrecision(): VfpuPrecision { return this.dotProduct === vfpuDotBitsFast ? 'fast' : 'accurate'; }
    set vfpuPrecision(precision: VfpuPrecision) { this.dotProduct = precision === 'fast' ? vfpuDotBitsFast : vfpuDotBits; }
}

const uninitializedThreadRegister = 0xdeadbeef | 0;
const uninitializedFloatRegister = 0x7f800001;
const minNormalFloat = 2 ** -126;
const vfpuRounding = [Math.rint, Math.trunc, Math.ceil, Math.floor];

function dotOperand(value: number) {
    return Math.abs(value) < minNormalFloat ? 0 : value;
}

function quadDot(values: Float32Array, registers: readonly number[], offset: number, x: number, y: number, z: number, w: number) {
    return dotOperand(values[registers[offset]]) * x + dotOperand(values[registers[offset + 1]]) * y +
        dotOperand(values[registers[offset + 2]]) * z + dotOperand(values[registers[offset + 3]]) * w;
}

function isFastDotResult(value: number) {
    return Number.isFinite(value) && (value === 0 || Math.abs(value) >= minNormalFloat);
}

function compareVfpuLane(cond: VCondition, s: number, t: number) {
    switch (cond) {
        case VCondition.EQ: return s === t;
        case VCondition.LT: return s < t;
        case VCondition.LE: return s <= t;
        case VCondition.TR: return true;
        case VCondition.NE: return s !== t;
        case VCondition.GE: return s >= t;
        case VCondition.GT: return s > t;
        case VCondition.EZ: return s === 0;
        case VCondition.EN: return MathFloat.isnan(s);
        case VCondition.EI: return MathFloat.isinf(s);
        case VCondition.ES: return MathFloat.isnanorinf(s);
        case VCondition.NZ: return s !== 0;
        case VCondition.NN: return !MathFloat.isnan(s);
        case VCondition.NI: return !MathFloat.isinf(s);
        case VCondition.NS: return !MathFloat.isnanorinf(s);
        default: return false;
    }
}

function arithmeticOperand(value: number) {
    // Arithmetic retains the sign when flushing a subnormal to zero.
    return Math.abs(value) < minNormalFloat ? value * 0 : value;
}

const initialVfpuControl = [
    0xe4, 0xe4, 0, 0x3f, 0, 0, 0, 0x7772ceab,
    0x3f800001, 0x3f800002, 0x3f800004, 0x3f800008, 0x3f800000, 0x3f800000, 0x3f800000, 0x3f800000,
];

// noinspection JSUnusedGlobalSymbols
export class CpuState extends Instruction {
    // These exceptions only unwind guest execution back to the scheduler.
    private static readonly interruptReturn = Object.freeze(new InterruptBreakException());
    private static readonly yieldThread = Object.freeze(new CpuBreakException());
    private static readonly resumeThread = Object.freeze(new CpuBreakException(true));

	static lastId:number = 0;
	id = CpuState.lastId++;

	get interpreted() { return this.config.interpreted }

    constructor(public memory: Memory, public syscallManager: SyscallManager, public config: CpuConfig) {
        super(0, 0)
        if (config?.backend === 'wasm' && typeof WebAssembly !== 'undefined') {
            memory.enableWasmMemory();
        }
        const registerBuffer = new ArrayBuffer(32 * 4);
        this.gpr_f = new Float32Array(registerBuffer, 0, 32);
        this.gpr = new Int32Array(registerBuffer, 0, 32);
		this.icache = new InstructionCache(memory, syscallManager, config);
		this.fcr0 = 0x00003351;
		this.fcr31 = 0x00000e00;
        this.vfpr.fill(NaN)
	}

	clone() {
        const that = new CpuState(this.memory, this.syscallManager, this.config);
        that.icache = this.icache;
		that.copyRegistersFrom(this);
		return that;
	}

	throwInterruptBreakException(): never {
	    throw CpuState.interruptReturn;
    }

    throwCpuBreakException(): never {
        return this.thread!.exit(this.V0, 'thread returned');
    }

    throwEndCycles(resumeCurrentThread = false): never {
        throw resumeCurrentThread ? CpuState.resumeThread : CpuState.yieldThread;
    }

    returnFromCallback(): never {
        this.thread!.returnFromCallback(this.V0);
        this.throwEndCycles();
    }

    icache: InstructionCache;

	insideInterrupt: boolean = false;
    gpr_f: Float32Array;

    jumpCall: InvalidatableCpuFunction | null = null

	temp = new Array(16);

	fpr_Buffer = new ArrayBuffer(32 * 4);
	fpr: Float32Array = new Float32Array(this.fpr_Buffer);
	fpr_i: Int32Array = new Int32Array(this.fpr_Buffer);
	//fpr: Float32Array = new Float32Array(32);

	vfpr_Buffer = new ArrayBuffer(128 * 4);
	vfpr: Float32Array = new Float32Array(this.vfpr_Buffer);
	vfpr_i: Int32Array = new Int32Array(this.vfpr_Buffer);
	vfprc: Int32Array = new Int32Array(initialVfpuControl);
    vfpuSourceLatch: Int32Array = new Int32Array(4);
    private vfpuBranchPreviousCc = 0;
    private vfpuBranchWritePc = -1;
    private vfpuReadPreviousCc = 0;
    private vfpuReadHazardPc = -1;

    resetThreadRegisters() {
        // The kernel supplies GP, SP, FP, and RA separately when it starts the thread.
        this.gpr.fill(uninitializedThreadRegister, 1, 28);
        this.fpr_i.fill(uninitializedFloatRegister);
        this.vfpr_i.fill(uninitializedFloatRegister);
        this.vfprc.set(initialVfpuControl);
        this.vfpuBranchWritePc = this.vfpuReadHazardPc = -1;
        this.vfpuSourceLatch.fill(0);
        this.vpfxs.enabled = this.vpfxt.enabled = this.vpfxd.enabled = false;
        this.HI = this.LO = uninitializedThreadRegister;
        this.fcr31 = 0x00000e00;
        this.clearLoadLink();
    }
    seedVfpuRandom(source: number) {
        const seed = this.applyVfpuScalarPrefix(this.vfpr_i[getVectorRegs(source, VectorSize.Single)[0]], this.vpfxs);
        for (let i = 0; i < 8; i++) {
            const half = (seed >>> (i < 4 ? 0 : 16)) & 0xffff;
            const nibble = (seed >>> (i * 4)) & 15;
            this.vfprc[VFPU_CTRL.RCX0 + i] = 0x3f800000 | (nibble << 16) | half;
        }
        this.eatPrefixes();
    }

    generateVfpuRandom(destination: number, size: VectorSize, exponent: number) {
        // Unpack RCX once per instruction. Guest writes can replace any halfword
        // or carry nibble between instructions, so keep no state across calls.
        const rc = this.vfprc, base = VFPU_CTRL.RCX0;
        let linear = (rc[base] & 0xffff) | (rc[base + 4] << 16);
        let xor = (rc[base + 1] & 0xffff) | (rc[base + 5] << 16);
        let previous = ((rc[base + 2] & 0xffff) | (rc[base + 6] << 16)) >>> 0;
        let current = ((rc[base + 3] & 0xffff) | (rc[base + 7] << 16)) >>> 0;
        let carry = 0;
        for (let i = 0; i < 8; i++) carry |= ((rc[base + i] >>> 16) & 15) << (i * 4);
        carry >>>= 0;

        const registers = getVectorRegs(destination, size);
        let last = 0;
        for (let i = size - 1; i >= 0; i--) {
            linear = (Math.imul(linear, 69069) + 1) | 0;
            xor ^= xor << 13;
            xor ^= xor >>> 17;
            xor ^= xor << 5;
            const next = (2 * current + previous + carry) >>> 0;
            carry = Math.floor((previous + (current >>> 1) + carry) / 0x100000000);
            previous = current;
            current = next;

            const random = (linear + xor + next) | 0;
            const value = exponent ? exponent | (random & 0x7fffff) : random;
            // The first draw goes to the last lane. Only that lane uses D.x.
            if (i === size - 1) last = value;
            else this.vfpr_i[registers[i]] = value;
        }

        // After a draw the carry is at most two, entirely in RCX0.
        rc[base] = 0x3f800000 | (carry << 16) | (linear & 0xffff);
        rc[base + 1] = 0x3f800000 | (xor & 0xffff);
        rc[base + 2] = 0x3f800000 | (previous & 0xffff);
        rc[base + 3] = 0x3f800000 | (current & 0xffff);
        rc[base + 4] = 0x3f800000 | (linear >>> 16);
        rc[base + 5] = 0x3f800000 | (xor >>> 16);
        rc[base + 6] = 0x3f800000 | (previous >>> 16);
        rc[base + 7] = 0x3f800000 | (current >>> 16);
        this.vfpuWriteImmediate(registers[size - 1], last);
    }

    int_vrnds() { this.seedVfpuRandom(this.VS); this.advance_pc(); }
    int_vrndi() { this.generateVfpuRandom(this.VD, this.ONE_TWO, 0); this.advance_pc(); }
    int_vrndf1() { this.generateVfpuRandom(this.VD, this.ONE_TWO, 0x3f800000); this.advance_pc(); }
    int_vrndf2() { this.generateVfpuRandom(this.VD, this.ONE_TWO, 0x40000000); this.advance_pc(); }

	getVfrCc(index: number, pc: number) {
		return (this.readVfpuBranchCc(pc) & (1 << index)) !== 0;
	}

    private isVfpuBranchHazard(pc: number) {
        const distance = pc - this.vfpuBranchWritePc;
        return this.vfpuBranchWritePc !== -1 && distance > 0 && distance <= 12;
    }

    private readVfpuBranchCc(pc: number) {
        return this.isVfpuBranchHazard(pc) ? this.vfpuBranchPreviousCc : this.vfprc[VFPU_CTRL.CC];
    }

    vcmovtf(register: number, whenTrue: boolean, destination: number, source: number, size: VectorSize) {
        const values = CpuState.vfpuScratchLeft, previous = CpuState.vfpuScratchRight;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        this.readVfpuScratch(previous, destination, size, this.vpfxt);
        const compare = Number(whenTrue);
        const cc = this.vfprc[VFPU_CTRL.CC];
        for (let lane = 0; lane < size; lane++) {
            if (((cc >> (register === 6 ? lane : register)) & 1) !== compare) values[lane] = previous[lane];
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true);
        this.eatPrefixes();
    }

    int_vcmovt() { this.vcmovtf(this.VCMOV_CC, true, this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }
    int_vcmovf() { this.vcmovtf(this.VCMOV_CC, false, this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }

    storeFloats(address: number, values: number[]) {
        for (let n = 0; n < values.length; n++) {
            this.memory.writeFloat32(address + n * 4, values[n]);
        }
    }

	private vpfxs = new VfpuPrefixRead(this.vfprc, VFPU_CTRL.SPREFIX, 0xe4);
	private vpfxt = new VfpuPrefixRead(this.vfprc, VFPU_CTRL.TPREFIX, 0xe4);
	private vpfxd = new VfpuPrefixWrite(this.vfprc, VFPU_CTRL.DPREFIX, 0);

	setVpfxt(value: number) { this.vpfxt.setInfo(value & 0x000fffff); }
	setVpfxs(value: number) { this.vpfxs.setInfo(value & 0x000fffff); }
	setVpfxd(value: number) { this.vpfxd.setInfo(value & 0x00000fff); }

    readVfpuControl(index: number, cpuPc?: number) {
        if (index === VFPU_CTRL.CC && cpuPc === this.vfpuReadHazardPc) return this.vfpuReadPreviousCc;
        return this.vfprc[index] ?? 0;
    }

    writeVfpuControl(index: number, value: number, cpuPc?: number) {
        switch (index) {
            case VFPU_CTRL.SPREFIX: this.setVpfxs(value); break;
            case VFPU_CTRL.TPREFIX: this.setVpfxt(value); break;
            case VFPU_CTRL.DPREFIX: this.setVpfxd(value); break;
            case VFPU_CTRL.CC:
                // mtvc bypasses mfvc but takes several instructions to reach the VFPU branch unit.
                if (cpuPc !== undefined) {
                    this.vfpuBranchPreviousCc = this.isVfpuBranchHazard(cpuPc) ? this.vfpuBranchPreviousCc
                        : this.readVfpuControl(index, cpuPc);
                }
                this.vfpuBranchWritePc = cpuPc ?? -1;
                this.vfpuReadHazardPc = -1;
                this.vfprc[index] = value & 0x3f;
                break;
            case VFPU_CTRL.INF4: this.vfprc[index] = value; break;
            default:
                if (index >= VFPU_CTRL.RCX0 && index < VFPU_CTRL.MAX) this.vfprc[index] = 0x3f800000 | (value & 0x000fffff);
        }
    }

    initVfpuVector(destination: number, size: VectorSize, constants: number) {
        if (this.fastVfpuWithoutPrefixes) {
            // VZERO, VONE and VIDT only select zero or one in each two-bit field.
            const regs = getVectorRegs(destination, size);
            for (let lane = 0; lane < size; lane++) this.vfpr[regs[lane]] = (constants >>> (lane * 2)) & 1;
            return;
        }
        const values = CpuState.vfpuScratchLeft.fill(0);
        this.vpfxs.transformValues(values, values, true, 0xff, 0xf000 | constants);
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true);
        this.eatPrefixes();
    }

	vector_vs = [0, 0, 0, 0];
	vector_vt = [0, 0, 0, 0];
	vector_vd = [0, 0, 0, 0];

	get vfpumatrix0() { return this.getVfpumatrix(0); }
	get vfpumatrix1() { return this.getVfpumatrix(1); }
	get vfpumatrix2() { return this.getVfpumatrix(2); }
	get vfpumatrix3() { return this.getVfpumatrix(3); }
	get vfpumatrix4() { return this.getVfpumatrix(4); }
	get vfpumatrix5() { return this.getVfpumatrix(5); }
	get vfpumatrix6() { return this.getVfpumatrix(6); }
	get vfpumatrix7() { return this.getVfpumatrix(7); }

	eatPrefixes() {
		this.vpfxd.eat();
		this.vpfxt.eat();
		this.vpfxs.eat();
	}

	getVfpumatrix(index: number) {
        const values: number[] = [];
        for (let r = 0; r < 4; r++) {
			for (let c = 0; c < 4; c++) {
				values.push(this.vfpr[r * 32 + index * 4 + c]);
			}
		}
		return values;
	}

	loadVdRegs(regs: number[]) {
		for (let n = 0; n < regs.length; n++) {
			this.vector_vd[n] = this.vfpr[regs[n]];
		}
	}

	storeVdRegsWithPrefix(regs: number[]) {
		this.vpfxd.storeTransformedValues(this.vfpr, regs, this.vector_vd);
		this.vpfxd.eat();
		this.storeVdRegs(regs);
	}

	storeVdRegsWithPrefix1(regs: number[]) {
		this.vpfxd.storeTransformedValues(this.vfpr, regs, this.vector_vd);
		this.vpfxd.eat();
		this.storeVdRegs(regs);
	}

	storeVdRegs(regs: number[]) {
		for (let n = 0; n < regs.length; n++) this.vfpr[regs[n]] = this.vector_vd[n];
	}

	loadVs_prefixed(values: number[]) {
		this.vpfxs.transformValues(values, this.vector_vs);
		this.vpfxs.eat();
	}

	loadVt_prefixed(values: number[]) {
		this.vpfxt.transformValues(values, this.vector_vt);
		this.vpfxt.eat();
	}

	storeVd_prefixed(indices: readonly number[], values: number[]) {
		this.vpfxd.storeTransformedValues(this.vfpr, indices, values);
		this.vpfxd.eat();
	}

	storeVd_prefixed_i(indices: number[], values: number[]) {
		this.vpfxd.storeTransformedValues(this.vfpr_i, indices, values);
		this.vpfxd.eat();
	}

	_vt4444_step(i0: number, i1: number) {
        let o = 0;
        o |= ((i0 >> 4) & 15) << 0;
		o |= ((i0 >> 12) & 15) << 4;
		o |= ((i0 >> 20) & 15) << 8;
		o |= ((i0 >> 28) & 15) << 12;
		o |= ((i1 >> 4) & 15) << 16;
		o |= ((i1 >> 12) & 15) << 20;
		o |= ((i1 >> 20) & 15) << 24;
		o |= ((i1 >> 28) & 15) << 28;
		return o;
	}

	_vt5551_step(i0: number, i1: number) {
        let o = 0;
        o |= ((i0 >> 3) & 31) << 0;
		o |= ((i0 >> 11) & 31) << 5;
		o |= ((i0 >> 19) & 31) << 10;
		o |= ((i0 >> 31) & 1) << 15;
		o |= ((i1 >> 3) & 31) << 16;
		o |= ((i1 >> 11) & 31) << 21;
		o |= ((i1 >> 19) & 31) << 26;
		o |= ((i1 >> 31) & 1) << 31;
		return o;
	}

	_vt5650_step(i0: number, i1: number) {
        let o = 0;
        o |= ((i0 >> 3) & 31) << 0;
		o |= ((i0 >> 10) & 63) << 5;
		o |= ((i0 >> 19) & 31) << 11;
		o |= ((i1 >> 3) & 31) << 16;
		o |= ((i1 >> 10) & 63) << 21;
		o |= ((i1 >> 19) & 31) << 27;
		return o;
	}

	svl_q(address: number, register: number) {
        const r = getVectorRegs(register, VectorSize.Quad);
        const k = (3 - ((address >>> 2) & 3));
        address &= ~0xF;
		for (let n = k; n < 4; n++, address += 4) this.memory.sw(address, this.vfpr_i[r[n]]);
	}

	svr_q(address: number, register: number) {
        const r = getVectorRegs(register, VectorSize.Quad);
        const k = (4 - ((address >>> 2) & 3));
        for (let n = 0; n < k; n++, address += 4) this.memory.sw(address, this.vfpr_i[r[n]]);
	}

	lvl_q(address: number, register: number) {
        const r = getVectorRegs(register, VectorSize.Quad);
        const k = (3 - ((address >>> 2) & 3));
        address &= ~0xF;
		for (let n = k; n < 4; n++, address += 4) this.vfpr_i[r[n]] = this.memory.lw(address);
	}

	lvr_q(address: number, register: number) {
        const r = getVectorRegs(register, VectorSize.Quad);
        const k = (4 - ((address >>> 2) & 3));
        for (let n = 0; n < k; n++, address += 4) this.vfpr_i[r[n]] = this.memory.lw(address);
	}

	vfpuStore(indices: number[], values: number[]) { for (let n = 0; n < indices.length; n++) this.vfpr[indices[n]] = values[n]; }
	vfpuStore_i(indices: readonly number[], values: number[]) { for (let n = 0; n < indices.length; n++) this.vfpr_i[indices[n]] = values[n]; }

	vfpuSetMatrix(m: number, values: number[]) {
		// @TODO
		this.vfpr[0] = 0;
		throw new Error("Not implemented vfpuSetMatrix!");
	}
	
    vcmp(cond: VCondition, vsValues: number[], vtValues: number[], pc: number) {
        this.loadVs_prefixed(vsValues);
        this.loadVt_prefixed(vtValues);
        this.compareVfpuLanes(cond, vsValues.length, pc);
    }

    vfpuCompareRegisters(cond: VCondition, source: number, target: number, size: VectorSize, pc: number) {
        const input = this.vfpr;
        const fast = this.fastVfpuWithoutPrefixes;
        if (size === VectorSize.Single && fast) {
            const s = dotOperand(input[source & 127]), t = dotOperand(input[target & 127]);
            this.writeVfpuCondition(Number(compareVfpuLane(cond, s, t)), 1, pc);
            return;
        }
        const vs = getVectorRegs(source, size), vt = getVectorRegs(target, size);
        if (fast) {
            let cc = 0;
            for (let lane = 0; lane < size; lane++) {
                const s = dotOperand(input[vs[lane]]), t = dotOperand(input[vt[lane]]);
                cc |= Number(compareVfpuLane(cond, s, t)) << lane;
            }
            this.writeVfpuCondition(cc, (1 << size) - 1, pc);
            this.eatPrefixes();
            return;
        }
        if (this.vpfxs.enabled) this.readVfpuCompareOperand(vs, this.vpfxs, this.vector_vs, size);
        else for (let lane = 0; lane < size; lane++) this.vector_vs[lane] = input[vs[lane]];
        if (this.vpfxt.enabled) this.readVfpuCompareOperand(vt, this.vpfxt, this.vector_vt, size);
        else for (let lane = 0; lane < size; lane++) this.vector_vt[lane] = input[vt[lane]];
        this.compareVfpuLanes(cond, size, pc);
    }

    private readVfpuCompareOperand(registers: readonly number[], prefix: VfpuPrefixRead, output: number[], size: VectorSize) {
        const values = CpuState.vfpuScratchInput;
        for (let lane = 0; lane < size; lane++) values[lane] = this.vfpr[registers[lane]];
        for (let lane = size; lane < 4; lane++) values[lane] = 0;
        prefix.transformValues(values, output, false, 0, 0, size);
    }
    private compareVfpuLanes(cond: VCondition, vectorSize: number, pc: number) {
        let cc = 0;
        for (let i = 0; i < vectorSize; i++) {
            cc |= Number(compareVfpuLane(cond, dotOperand(this.vector_vs[i]), dotOperand(this.vector_vt[i]))) << i;
        }
        this.writeVfpuCondition(cc, (1 << vectorSize) - 1, pc);
        this.eatPrefixes();
    }

    private writeVfpuCondition(cc: number, lanes: number, pc: number) {
        const previous = this.vfprc[VFPU_CTRL.CC];
        this.setVfpuComparison((previous & ~(lanes | 0x30)) | cc | (cc ? 0x10 : 0) | (cc === lanes ? 0x20 : 0), previous, pc);
    }

    setVfpuComparison(condition: number, previous: number, pc: number) {
        // vcmp forwards its result to branches immediately. A following mfvc reads the pre-compare value.
        this.vfpuReadPreviousCc = previous;
        this.vfpuReadHazardPc = pc + 4;
        this.vfpuBranchWritePc = -1;
        this.vfprc[VFPU_CTRL.CC] = condition;
    }

    nPC: number = 4;
	PC: number = 0;
    private standaloneInterruptsEnabled = true;
    get IC() {
        return Number(this.syscallManager?.context.interruptManager?.enabled ?? this.standaloneInterruptsEnabled);
    }
    set IC(value: number) {
        const interruptsEnabled = (value & 1) !== 0;
        const interruptManager = this.syscallManager?.context.interruptManager;
        if (interruptManager) interruptManager.enabled = interruptsEnabled;
        else this.standaloneInterruptsEnabled = interruptsEnabled;
    }
	LO: number = 0;
	HI: number = 0;
    private loadLinkSequence = -1;
    private readonly cop0 = new Uint32Array(32);
    private cop0Control?: Uint32Array;

    private get interruptSequence() { return this.syscallManager?.context.interruptManager?.interruptSequence ?? 0; }

    clearLoadLink() { this.loadLinkSequence = -1; }

    loadLinked(address: number, register: number) {
        if (register !== 0) this.setGPR(register, this.memory.lw(address));
        this.loadLinkSequence = this.interruptSequence;
    }

    storeConditional(address: number, register: number) {
        // Allegrex checks the LL bit without comparing addresses or clearing it on a store.
        const linked = this.loadLinkSequence === this.interruptSequence;
        if (linked) this.memory.sw(address, this.getGPR(register));
        this.setGPR(register, Number(linked));
    }

    readCop0(register: number) {
        if (register === Cop0ClockRegister.Count) return (this.kernelClock?.readCpuCount() ?? this.cop0[register]) | 0;
        if (register === Cop0ClockRegister.Compare) return (this.kernelClock?.readCpuCompare() ?? this.cop0[register]) | 0;
        return this.cop0[register];
    }
    writeCop0(register: number, value: number) {
        if (register === Cop0ClockRegister.Count) this.kernelClock?.writeCpuCount(value);
        if (register === Cop0ClockRegister.Compare) this.kernelClock?.writeCpuCompare(value);
        this.cop0[register] = value;
    }
    readCop0Control(register: number) { return this.cop0Control?.[register] ?? 0; }
    writeCop0Control(register: number, value: number) {
        (this.cop0Control ??= new Uint32Array(32))[register] = value;
    }

    returnFromException() {
        const status = this.cop0[12];
        const errorLevel = status & 4;
        this.cop0[12] = status & ~(errorLevel ? 4 : 2);
        this.clearLoadLink();
        this.jumpCall = null;
        this.setPC(this.cop0[errorLevel ? 30 : 14]);
    }

	thread: Thread | null = null;
	get kernelClock() { return this.thread?.manager.clock; }

	setPC(pc: number) {
	    this.PC = pc
        this.nPC = pc + 4
        this.delaySlot = DelaySlot.None;
        this.fpuCompareNextPC = -1;
        this.vfpuBranchWritePc = this.vfpuReadHazardPc = -1;
    }

    get RD(): number { return this.getGPR(this.rd) }
    set RD(value: number) { this.setGPR(this.rd, value) }
    get RS(): number { return this.getGPR(this.rs) }
    set RS(value: number) { this.setGPR(this.rs, value) }
    get RT(): number { return this.getGPR(this.rt) }
    set RT(value: number) { this.setGPR(this.rt, value) }

    get FD(): number { return this.fpr[this.fd] }
    set FD(value: number) { this.fpr[this.fd] = value }
    get FS(): number { return this.fpr[this.fs] }
    set FS(value: number) { this.fpr[this.fs] = value }
    get FT(): number { return this.fpr[this.ft] }
    set FT(value: number) { this.fpr[this.ft] = value }

    get FD_I(): number { return this.fpr_i[this.fd] }
    set FD_I(value: number) { this.fpr_i[this.fd] = value }
    get FS_I(): number { return this.fpr_i[this.fs] }
    set FS_I(value: number) { this.fpr_i[this.fs] = value }
    get FT_I(): number { return this.fpr_i[this.ft] }
    set FT_I(value: number) { this.fpr_i[this.ft] = value }

    get RS_IMM16() { return this.RS + this.imm16 }

    advance_pc(offset: number = 4) {
	    this.jump_pc(this.nPC + offset)
    }

    dump_asm(address: number, count: number) {
        const disassembler = new MipsDisassembler()
        for (let n = 0; n < count; n++) {
            console.error(disassembler.disassembleMemoryWithAddress(this.memory, address + n * 4))
        }
    }

    jump_pc(address: number) {
	    //const oldPC = this.PC
        this.PC = this.nPC
        this.nPC = address
        this.delaySlot = DelaySlot.None;
        if (this.fpuCompareNextPC !== -1 && this.fpuCompareNextPC !== this.PC) this.fpuCompareNextPC = -1;
        //if (address % 4 != 0) {
        //    try {
        //        const NLINES = 4
        //        this.dump_asm(oldPC - NLINES * 4, NLINES)
        //    } catch (e) {
        //        console.error(e)
        //    }
        //    throw new Error(sprintf(`ERROR[oldPc=0x%08X]. Jumping to invalid new address: 0x%08X`, oldPC, address))
        //}
    }

    private static readonly preservedRegisterScopes = new WeakSet<CpuState>();

    get canPauseForHost() {
        // Inline handlers restore the caller's registers before dispatch can resume.
        return !this.insideInterrupt && this.executionDeadline !== Infinity && !CpuState.preservedRegisterScopes.has(this);
    }

    preserveRegisters<T>(callback: () => T): T {
        const temp = this.clone()
        const scopes = CpuState.preservedRegisterScopes;
        const nested = scopes.has(this);
        scopes.add(this);
		try {
            return callback();
        } finally {
            if (!nested) scopes.delete(this);
            this.copyRegistersFrom(temp);
        }
	}

	copyRegistersFrom(other: CpuState) {
        this.nPC = other.nPC;
		this.PC = other.PC;
        this.delaySlot = other.delaySlot;
		this.standaloneInterruptsEnabled = other.standaloneInterruptsEnabled;
		this.LO = other.LO;
		this.HI = other.HI;
		this.insideInterrupt = other.insideInterrupt;
		this.gpr.set(other.gpr)
        this.cop0.set(other.cop0);
        if (other.cop0Control) (this.cop0Control ??= new Uint32Array(32)).set(other.cop0Control);
        else this.cop0Control = undefined;
        this.fpr_i.set(other.fpr_i)
        this.fcr31 = other.fcr31
        this.vfpr.set(other.vfpr)
        this.vfprc.set(other.vfprc)
        this.vfpuSourceLatch.set(other.vfpuSourceLatch);
        this.vfpuBranchWritePc = this.vfpuReadHazardPc = -1;
        this.vpfxs.enabled = other.vpfxs.enabled;
        this.vpfxt.enabled = other.vpfxt.enabled;
        this.vpfxd.enabled = other.vpfxd.enabled;
		//for (let n = 0; n < 32; n++) this.setGPR(n, other.getGPR(n));
        //for (let n = 0; n < 32; n++) this.fpr[n] = other.fpr[n];
		//for (let n = 0; n < 128; n++) this.vfpr[n] = other.vfpr[n];
		//for (let n = 0; n < 8; n++) this.vfprc[n] = other.vfprc[n];
	}

	private gpr: Int32Array;

    // Both code generators use these views synchronously. Keep the thread's
    // original arrays for callbacks, snapshots and the next scheduler slice.
    withWorkerRegisters<T>(views: {
        gpr: Int32Array, gpr_f: Float32Array, fpr_i: Int32Array, fpr: Float32Array,
        vfpr_i: Int32Array, vfpr: Float32Array, vfprc: Int32Array, vfpuSourceLatch: Int32Array,
    }, run: () => T): T {
        const {gpr, gpr_f, fpr_i, fpr, vfpr_i, vfpr, vfprc, vfpuSourceLatch} = this;
        views.gpr.set(gpr);
        views.fpr_i.set(fpr_i);
        views.vfpr_i.set(vfpr_i);
        views.vfprc.set(vfprc);
        views.vfpuSourceLatch.set(vfpuSourceLatch);
        this.gpr = views.gpr;
        this.gpr_f = views.gpr_f;
        this.fpr_i = views.fpr_i;
        this.fpr = views.fpr;
        this.vfpr_i = views.vfpr_i;
        this.vfpr = views.vfpr;
        this.useVfpuControlRegisters(views.vfprc);
        this.vfpuSourceLatch = views.vfpuSourceLatch;
        try {
            return run();
        } finally {
            gpr.set(this.gpr);
            fpr_i.set(this.fpr_i);
            vfpr_i.set(this.vfpr_i);
            vfprc.set(this.vfprc);
            vfpuSourceLatch.set(this.vfpuSourceLatch);
            this.gpr = gpr;
            this.gpr_f = gpr_f;
            this.fpr_i = fpr_i;
            this.fpr = fpr;
            this.vfpr_i = vfpr_i;
            this.vfpr = vfpr;
            this.useVfpuControlRegisters(vfprc);
            this.vfpuSourceLatch = vfpuSourceLatch;
        }
    }

    private useVfpuControlRegisters(registers: Int32Array) {
        this.vfprc = registers;
        this.vpfxs.useControlRegisters(registers);
        this.vpfxt.useControlRegisters(registers);
        this.vpfxd.useControlRegisters(registers);
    }

    withWasmRegisters(scratch: Int32Array, run: () => number) {
        scratch.set(this.gpr);
        try {
            return run();
        } finally {
            this.gpr.set(scratch);
        }
    }

	setGPR(n: number, value: number) {
		if (n != 0) this.gpr[n] = value;
		//if (n == 31) {
        //    //this.dump_asm(this.PC - 4, 2)
		//    //console.warn(sprintf("SET RA=0x%08X", value))
        //    //if (value == 0x0FFFFFFF || value == 0) throw new Error("RA=???")
        //}
    }

	getGPR(n: number) {
		return this.gpr[n];
	}

	static GPR_access(base: string | null, n: number) {
		if (base == null) return `gpr[${n}]`;
		return base + `.gpr[${n}]`;
	}

	static GPR_require_castToInt() {
		return false;
	}

	/*
	gpr1 = 0;
	gpr2 = 0;
	gpr3 = 0;
	gpr4 = 0;
	gpr5 = 0;
	gpr6 = 0;
	gpr7 = 0;
	gpr8 = 0;
	gpr9 = 0;
	gpr10 = 0;
	gpr11 = 0;
	gpr12 = 0;
	gpr13 = 0;
	gpr14 = 0;
	gpr15 = 0;
	gpr16 = 0;
	gpr17 = 0;
	gpr18 = 0;
	gpr19 = 0;
	gpr20 = 0;
	gpr21 = 0;
	gpr22 = 0;
	gpr23 = 0;
	gpr24 = 0;
	gpr25 = 0;
	gpr26 = 0;
	gpr27 = 0;
	gpr28 = 0;
	gpr29 = 0;
	gpr30 = 0;
	gpr31 = 0;

	setGPR(n: number, value: number) {
		switch (n) {
			case 0: return;
			case 1: this.gpr1 = value; return;
			case 2: this.gpr2 = value; return;
			case 3: this.gpr3 = value; return;
			case 4: this.gpr4 = value; return;
			case 5: this.gpr5 = value; return;
			case 6: this.gpr6 = value; return;
			case 7: this.gpr7 = value; return;
			case 8: this.gpr8 = value; return;
			case 9: this.gpr9 = value; return;
			case 10: this.gpr10 = value; return;
			case 11: this.gpr11 = value; return;
			case 12: this.gpr12 = value; return;
			case 13: this.gpr13 = value; return;
			case 14: this.gpr14 = value; return;
			case 15: this.gpr15 = value; return;
			case 16: this.gpr16 = value; return;
			case 17: this.gpr17 = value; return;
			case 18: this.gpr18 = value; return;
			case 19: this.gpr19 = value; return;
			case 20: this.gpr20 = value; return;
			case 21: this.gpr21 = value; return;
			case 22: this.gpr22 = value; return;
			case 23: this.gpr23 = value; return;
			case 24: this.gpr24 = value; return;
			case 25: this.gpr25 = value; return;
			case 26: this.gpr26 = value; return;
			case 27: this.gpr27 = value; return;
			case 28: this.gpr28 = value; return;
			case 29: this.gpr29 = value; return;
			case 30: this.gpr30 = value; return;
			case 31: this.gpr31 = value; return;
		}
		return;
	}

	getGPR(n: number) {
		switch (n) {
			case 0: return 0;
			case 1: return this.gpr1;
			case 2: return this.gpr2;
			case 3: return this.gpr3;
			case 4: return this.gpr4;
			case 5: return this.gpr5;
			case 6: return this.gpr6;
			case 7: return this.gpr7;
			case 8: return this.gpr8;
			case 9: return this.gpr9;
			case 10: return this.gpr10;
			case 11: return this.gpr11;
			case 12: return this.gpr12;
			case 13: return this.gpr13;
			case 14: return this.gpr14;
			case 15: return this.gpr15;
			case 16: return this.gpr16;
			case 17: return this.gpr17;
			case 18: return this.gpr18;
			case 19: return this.gpr19;
			case 20: return this.gpr20;
			case 21: return this.gpr21;
			case 22: return this.gpr22;
			case 23: return this.gpr23;
			case 24: return this.gpr24;
			case 25: return this.gpr25;
			case 26: return this.gpr26;
			case 27: return this.gpr27;
			case 28: return this.gpr28;
			case 29: return this.gpr29;
			case 30: return this.gpr30;
			case 31: return this.gpr31;
		}
		return 0;
	}

	static GPR_access(base: string, n: number) {
		//if (base == null) return `gpr[${n}]`;
		//return base + `.gpr[${n}]`;
		if (base == null) return `gpr${n}`;
		return `${base}.gpr${n}`;
	}

	static GPR_require_castToInt() {
		return true;
	}
	*/

	get V0(): number { return this.getGPR(2); } set V0(value: number) { this.setGPR(2, value); }
	get V1(): number { return this.getGPR(3); } set V1(value: number) { this.setGPR(3, value); }
	get K0(): number { return this.getGPR(26); } set K0(value: number) { this.setGPR(26, value); }
	get GP(): number { return this.getGPR(28); } set GP(value: number) { this.setGPR(28, value); }
	get SP(): number { return this.getGPR(29); } set SP(value: number) { this.setGPR(29, value); }
	get FP(): number { return this.getGPR(30); } set FP(value: number) { this.setGPR(30, value); }
	get RA(): number { return this.getGPR(31); } set RA(value: number) { this.setGPR(31, value); }
	getRA(): number { return this.getGPR(31); } setRA(value: number) { this.setGPR(31, value); }

	private callstack: number[] = [];

	callstackPush(PC: number) {
		//this.callstack.push(PC);
	}

	callstackPop() {
		//this.callstack.pop();
	}

	printCallstack(symbolLookup: any = null) {
		this.getCallstack().forEach((PC) => {
            let line = addressToHex(PC);
            if (symbolLookup) {
				line += ` : ${symbolLookup.getSymbolAt(PC)}`;
			}
			console.log(line);
		});
	}

	getCallstack() {
		return this.callstack.slice(0);
	}

	fcr31_rm: number = 0;
	fcr31Exceptions = 0;
	fcr31_cc: boolean = false;
	fcr31_fs: boolean = false;
    private fpuCompareNextPC = -1;
    private fpuConditionBeforeCompare = false;
	fcr0 = 0x00003351;

	_trace_state() {
		console.info(this);
		throw ('_trace_state');
	}

	get fcr31() {
		return this.fcr31_rm | this.fcr31Exceptions | (+this.fcr31_cc << 23) | (+this.fcr31_fs << 24);
	}

	set fcr31(value: number) {
		this.fcr31_rm = value & 3;
		this.fcr31Exceptions = value & 0x0001fffc;
		this.fcr31_cc = (value & 0x00800000) !== 0;
		this.fcr31_fs = (value & 0x01000000) !== 0;
        this.fpuCompareNextPC = -1;
	}

	get fcr0_rev() { return BitUtils.extract(this.fcr0, 0, 8); }
	get fcr0_imp() { return BitUtils.extract(this.fcr0, 8, 24); }

	_cfc1_impl(d: number, t: number) {
		switch (d) {
			case 0: this.setGPR(t, this.fcr0); break;
			case 31: this.setGPR(t, this.fcr31); break;
			default: this.setGPR(t, 0); break;
		}
	}

	_ctc1_impl(d: number, t: number) {
		switch (d) {
			case 31: this.fcr31 = t; break;
		}
	}

    compareFpu(s: number, t: number, condition: number, pc: number) {
        // The FCR31 read sees the new bit immediately, but the next COP1 branch sees the old bit.
        this.fpuConditionBeforeCompare = this.fcr31_cc;
        this.fpuCompareNextPC = pc + 4;
        this.fcr31_cc = Number.isNaN(s) || Number.isNaN(t) ? (condition & 1) !== 0 :
            ((condition & 2) !== 0 && s === t) || ((condition & 4) !== 0 && s < t);
    }

    readFpuBranchCondition(pc: number) {
        const condition = this.fpuCompareNextPC === pc ? this.fpuConditionBeforeCompare : this.fcr31_cc;
        this.fpuCompareNextPC = -1;
        return condition;
    }

    get fastScalar() {
        // Fast relies on the float32 register store for rounding and skips exception flags.
        return this.fcr31_rm === 0 && this.config.vfpuPrecision === 'fast' &&
            !this.fcr31_fs && (this.fcr31Exceptions & 0xf80) === 0;
    }

    get canRunWasmBlocks() {
        return ((this.config.vfpuPrecision === 'fast' && this.memory.coherentRam) || this.icache.blocks?.usesMemoryBus === true) &&
            !this.inBranchDelaySlot &&
            (this.fpuCompareNextPC & this.vfpuReadHazardPc & this.vfpuBranchWritePc) === -1;
    }

    syncSequentialPC() {
        // Generated JavaScript stores PC alone at block boundaries. Older
        // states can therefore have a stale next PC outside a delay slot.
        if (this.delaySlot === DelaySlot.None) this.nPC = this.PC + 4;
    }

    private setFpuExceptions(exceptions: number) {
        const previous = this.fcr31Exceptions;
        const enables = (previous >>> 7) & 31;
        this.fcr31Exceptions = (previous & 0xfff) | (exceptions << 12) | ((exceptions & ~enables) << 2);
    }

    fpuFloatToInt(value: number, mode = this.fcr31_rm) {
        let rounded: number;
        switch (mode) {
            case 0: rounded = Math.rint(value); break;
            case 1: rounded = Math.trunc(value); break;
            case 2: rounded = Math.ceil(value); break;
            default: rounded = Math.floor(value); break;
        }
        if (Number.isNaN(rounded) || rounded > 0x7fffffff) {
            this.setFpuExceptions(FpuException.Invalid);
            return 0x7fffffff;
        }
        if (rounded < -0x80000000) {
            this.setFpuExceptions(FpuException.Invalid);
            return -0x80000000;
        }
        this.setFpuExceptions(rounded === value ? 0 : FpuException.Inexact);
        return rounded;
    }

    private finishFpuFloat(value: number, rounded: number, error: number, flush = true) {
        const magnitude = Math.abs(value);
        const mode = this.fcr31_rm;
        if (mode === 0 && magnitude >= FPU_MIN_NORMAL && magnitude <= FPU_MAX_FINITE) {
            this.setFpuExceptions(error !== 0 ? FpuException.Inexact : 0);
            return rounded;
        }
        if (!Number.isFinite(value)) {
            this.setFpuExceptions(0);
            return value;
        }

        if ((error > 0 && (mode === 2 || (mode === 1 && value < 0))) ||
            (error < 0 && (mode === 3 || (mode === 1 && value > 0)))) {
            const bits = MathFloat.reinterpretFloatAsInt(rounded);
            const next = rounded === 0 ? (error > 0 ? 1 : 0x80000001) :
                bits + ((rounded > 0) === (error > 0) ? 1 : -1);
            rounded = MathFloat.reinterpretIntAsFloat(next);
        }

        let exceptions = error !== 0 ? FpuException.Inexact : 0;
        if (magnitude > FPU_MAX_FINITE) exceptions |= FpuException.Overflow | FpuException.Inexact;
        if (magnitude < FPU_MIN_NORMAL && (value !== 0 || error !== 0)) {
            if (flush && this.fcr31_fs && rounded !== 0) {
                rounded = rounded < 0 ? -0 : 0;
                exceptions |= FpuException.Inexact;
            }
            if (exceptions & FpuException.Inexact) exceptions |= FpuException.Underflow;
        }
        this.setFpuExceptions(exceptions);
        return rounded;
    }

    private invalidFpuResult(left: number, right = 0) {
        this.setFpuExceptions(FpuException.Invalid);
        const operand = Number.isNaN(left) ? left : right;
        if (!Number.isNaN(operand)) return Number.NaN;
        return MathFloat.reinterpretIntAsFloat(MathFloat.reinterpretFloatAsInt(operand) | 0x00400000);
    }

    fpuIntToFloat(value: number) {
        const rounded = Math.fround(value);
        return this.finishFpuFloat(value, rounded, value - rounded);
    }

    fpuAdd(left: number, right: number, subtract = false) {
        const rhs = subtract ? -right : right;
        let sum = left + rhs;
        if (Number.isNaN(sum)) return this.invalidFpuResult(left, right);
        if (sum === 0 && this.fcr31_rm === 3 && (left !== 0 || Object.is(left, -0) || Object.is(rhs, -0))) {
            sum = -0;
        }
        const rounded = Math.fround(sum);
        const magnitude = Math.abs(sum);
        if (this.fcr31_rm === 0 && magnitude >= FPU_MIN_NORMAL && magnitude <= FPU_MAX_FINITE && sum !== rounded) {
            // A sum that already differs from its nearest float32 was necessarily inexact.
            this.setFpuExceptions(FpuException.Inexact);
            return rounded;
        }
        // TwoSum recovers low bits lost when the input exponents are far apart.
        const rightHigh = sum - left;
        const low = (left - (sum - rightHigh)) + (rhs - rightHigh);
        return this.finishFpuFloat(sum, rounded, (sum - rounded) + low, left !== 0 && rhs !== 0);
    }

    fpuMul(left: number, right: number) {
        const product = left * right;
        if (Number.isNaN(product)) return this.invalidFpuResult(left, right);
        const rounded = Math.fround(product);
        return this.finishFpuFloat(product, rounded, product - rounded);
    }

    fpuDiv(left: number, right: number) {
        const quotient = left / right;
        if (Number.isNaN(quotient)) return this.invalidFpuResult(left, right);
        if (right === 0 && left !== 0 && Number.isFinite(left)) {
            this.setFpuExceptions(FpuException.DivideByZero);
            return quotient;
        }
        const rounded = Math.fround(quotient);
        if (!Number.isFinite(right)) return this.finishFpuFloat(quotient, rounded, 0);
        // The product of two finite float32 values fits exactly in a float64.
        return this.finishFpuFloat(quotient, rounded, (left - rounded * right) * Math.sign(right));
    }

    fpuSqrt(value: number) {
        const root = Math.sqrt(value);
        if (Number.isNaN(root)) return this.invalidFpuResult(value);
        const rounded = Math.fround(root);
        return this.finishFpuFloat(root, rounded, value - rounded * rounded, false);
    }

	cache(rs: number, type: number, offset: number) {
		const address = (rs + offset) | 0;
		const tags = this.memory.instructionCacheTags;
		switch (type) {
			case 0x04: {
				const line = tags?.invalidateIndex(address);
				if (line) this.icache.invalidateLine(line);
				break;
			}
			case 0x06: tags?.unlockIndex(address); break;
			case 0x08: tags?.invalidateLine(address); this.icache.invalidateLine(address); break;
			case 0x0a: case 0x0b:
				if (this.memory.isValidAddress(address)) tags?.fill(address, type === 0x0b);
				break;
			case 0x19: this.memory.maintainDataCacheLine(DataCacheOperation.Invalidate, address); break;
			case 0x1a: this.memory.maintainDataCacheLine(DataCacheOperation.Writeback, address); break;
			case 0x1b: this.memory.maintainDataCacheLine(DataCacheOperation.WritebackInvalidate, address); break;
			case 0x1e: this.memory.fillDataCacheLine(address); break;
		}
	}

    observeInstructionFetch(address: number) {
        if (!Memory.isUncachedAddress(address) && this.memory.isValidAddress(address)) {
            this.memory.instructionCacheTags?.fill(address);
        }
    }

    readCacheTags(address: number, instruction: boolean, user: boolean) {
        const tags = this.memory.instructionCacheTags;
        if (instruction) tags?.observe();
        const low = instruction ? tags?.readTag(address, 0) ?? 0 : this.memory.readDataCacheTag(address, 0);
        const high = instruction ? tags?.readTag(address, 1) ?? 0 : this.memory.readDataCacheTag(address, 1);
        return Integer64.fromBits(user && (low & AllegrexCacheTag.KernelAddress) ? 0 : low,
            user && (high & AllegrexCacheTag.KernelAddress) ? 0 : high);
    }

    fetchCpuInstruction(address: number) {
        if (this.memory.instructionCacheTags?.observed) this.observeInstructionFetch(address);
        return this.memory.fetchInstruction(address);
    }

    private syscallContinuation?: () => void;

    continueAfterSyscall(continuation: () => void): never {
        this.syscallContinuation = continuation;
        this.jumpCall = null;
        return this.throwEndCycles(true);
    }

    static createSyscallStub(register: number, syscallId: number, fetchPc?: number): ICpuFunction {
        return state => {
            state.checkCompiledCycles(state.kernelClock, 0,
                !state.insideInterrupt && state.executionDeadline !== Infinity, 0);
            if (fetchPc !== undefined) {
                state.observeInstructionFetch(fetchPc);
                state.observeInstructionFetch(fetchPc + 4);
            }
            state.PC = (register ? state.gpr[register] : 0) & ~3;
            state.jumpCall = null;
            state.syscall(syscallId);
        };
    }

    completeWasmSyscall(word: number, clock: KernelClock | undefined, cycles: number, countHostCycles: boolean) {
        // The block fit before the next timer, including the delay slot.
        // Charge the syscall instruction after HLE returns, as in the interpreter.
        clock?.advance(cycles - 1);
        if (countHostCycles) this.cycles += cycles - 1;
        this.IDATA = word;
        this.syscall(this.vsyscall);
        this.checkCompiledCycles(clock, 1, countHostCycles, 0);
    }

    advanceWasmCpuCycles(cycles: number) {
        // The dispatcher polls the scheduler after charging the rest of the batch.
        this.kernelClock?.advance(cycles);
        if (!this.insideInterrupt && this.executionDeadline !== Infinity) this.cycles += cycles;
    }

    completeWasmBreak(pc: number, delayed: boolean, clock: KernelClock | undefined, cycles: number, countHostCycles: boolean) {
        // A BREAK without a guest handler can yield before its own cycle is
        // charged. Previous instructions, including its branch, have run.
        clock?.advance(cycles - 1);
        if (countHostCycles) this.cycles += cycles - 1;
        this.break(pc, delayed);
        this.checkCompiledCycles(clock, 1, countHostCycles, 0);
    }

    completeWasmReservedInstruction(pc: number, word: number, delayed: boolean, clock: KernelClock | undefined,
                                    cycles: number, countHostCycles: boolean) {
        const next = this.PC;
        this.PC = pc;
        this.nPC = pc + 4;
        if (delayed) this.continueWasmDelaySlot(next, DelaySlot.Branch);
        this.IDATA = word;
        clock?.advance(cycles - 1);
        if (countHostCycles) this.cycles += cycles - 1;
        this.int_reserved();
        this.checkCompiledCycles(clock, 1, countHostCycles, 0);
    }

    completeWasmDebugBreak(pc: number, clock: KernelClock | undefined, cycles: number, countHostCycles: boolean) {
        // The debugger sees the DBREAK itself before advancing to the resume PC.
        this.nPC = this.PC;
        this.PC = pc;
        clock?.advance(cycles - 1);
        if (countHostCycles) this.cycles += cycles - 1;
        this.int_dbreak();
        this.checkCompiledCycles(clock, 1, countHostCycles, 0);
    }

	syscall(id: number) {
        this.clearLoadLink();
		this.kernelClock?.advance(1);
        try {
            this.syscallManager.call(this, id);
        } finally {
            // PSP syscall return clobbers AT, A0-A3, T0-T9 and the multiply/divide registers.
            const gpr = this.gpr;
            gpr[1] = gpr[4] = gpr[5] = gpr[6] = gpr[7] = uninitializedThreadRegister;
            gpr[8] = gpr[9] = gpr[10] = gpr[11] = uninitializedThreadRegister;
            gpr[12] = gpr[13] = gpr[14] = gpr[15] = gpr[24] = gpr[25] = uninitializedThreadRegister;
            this.HI = this.LO = uninitializedThreadRegister;
            const continuation = this.syscallContinuation;
            this.syscallContinuation = undefined;
            continuation?.();
        }
		this.icache.syncFetchObservation();
		this.checkCyclesSyscall(id);
	}

	min(a: number, b: number) { return ((a | 0) < (b | 0)) ? a : b; }
	max(a: number, b: number) { return ((a | 0) > (b | 0)) ? a : b; }

	slt(a: number, b: number) { return ((a | 0) < (b | 0)) ? 1 : 0; }
	sltu(a: number, b: number) { return ((a >>> 0) < (b >>> 0)) ? 1 : 0; }

	div(rs: number, rt: number) {
		rs |= 0; // signed
		rt |= 0; // signed
		this.LO = rt !== 0 ? (rs / rt) | 0 : (rs < 0 ? 1 : -1);
		this.HI = rt !== 0 ? (rs % rt) | 0 : rs;
	}

	divu(rs: number, rt: number) {
		rs >>>= 0; // unsigned
		rt >>>= 0; // unsigned
		this.LO = rt !== 0 ? (rs / rt) | 0 : (rs <= 0xffff ? 0xffff : -1);
		this.HI = rt !== 0 ? (rs % rt) | 0 : rs | 0;
	}

	private static _mult_temp = new Int32Array(2);

	mult(rs: number, rt: number) {
		Math.imul32_64(rs, rt, CpuState._mult_temp);
		this.LO = CpuState._mult_temp[0];
		this.HI = CpuState._mult_temp[1];
	}

	madd(rs: number, rt: number) {
        const a64 = Integer64.fromInt(rs);
        const b64 = Integer64.fromInt(rt);
        const result = Integer64.fromBits(this.LO, this.HI).add(a64.multiply(b64));
        this.HI = result.high;
		this.LO = result.low;
	}

	msub(rs: number, rt: number) {
        const a64 = Integer64.fromInt(rs);
        const b64 = Integer64.fromInt(rt);
        const result = Integer64.fromBits(this.LO, this.HI).sub(a64.multiply(b64));
        this.HI = result.high;
		this.LO = result.low;
	}

	multu(rs: number, rt: number) {
        const info = Math.umul32_64(rs, rt, CpuState._mult_temp);
        this.LO = info[0];
		this.HI = info[1];
	}

	maddu(rs: number, rt: number) {
        const a64 = Integer64.fromUnsignedInt(rs);
        const b64 = Integer64.fromUnsignedInt(rt);
        const result = Integer64.fromBits(this.LO, this.HI).add(a64.multiply(b64));
        this.HI = result.high;
		this.LO = result.low;
	}

	msubu(rs: number, rt: number) {
        const a64 = Integer64.fromUnsignedInt(rs);
        const b64 = Integer64.fromUnsignedInt(rt);
        const result = Integer64.fromBits(this.LO, this.HI).sub(a64.multiply(b64));
        this.HI = result.high;
		this.LO = result.low;
	}

	getFunction(pc: number): InvalidatableCpuFunction {
		return this.icache.getFunction(pc, 0);
	}

	//executeAtPC() {
	//	this.startThreadStep();
    //    while (true) {
    //        if (this.PC == CpuSpecialAddresses.EXIT_INTERRUPT) break;
    //        this.getFunction(this.PC).execute(this);
    //    }
	//}
	//executeAtPCAsync() {
	//	this.startThreadStep();
	//	try {
	//		this.getFunction(this.PC).execute(this);
	//	} catch (e) {
	//		if (!CpuBreakException.is(e)) throw e;
	//	}
	//}

	break(pc: number, inDelaySlot = false) {
        if (!this.dispatchException(9, pc, inDelaySlot)) this.throwEndCycles();
    }

    reservedInstruction(pc: number, word: number, inDelaySlot: boolean) {
        if (!this.dispatchException(10, pc, inDelaySlot)) {
            throw new ProgramExitException(sprintf('Reserved instruction 0x%08X at 0x%08X', word, pc));
        }
    }

    private dispatchException(causeCode: number, pc: number, inDelaySlot: boolean) {
        this.clearLoadLink();
        const handler = this.thread?.manager.exceptionHandlerFor(causeCode);
        if (!handler) return false;

        const status = this.cop0[12] | 2;
        let cause = (this.cop0[13] & ~0x7c) | (causeCode << 2);
        if (!(this.cop0[12] & 2)) {
            cause = (cause & 0x7fffffff) | (inDelaySlot ? 0x80000000 : 0);
            this.cop0[14] = inDelaySlot ? pc - 4 : pc;
        }
        this.cop0[12] = status;
        this.cop0[13] = cause;
        // The ExceptionMan dispatcher saves these before reusing v0 and v1.
        this.writeCop0Control(0, this.cop0[14]);
        this.writeCop0Control(2, status);
        this.writeCop0Control(3, cause);
        this.writeCop0Control(4, this.V0);
        this.writeCop0Control(5, this.V1);
        this.V0 = handler;
        this.jumpCall = null;
        this.setPC(handler);
        return true;
    }
	
	private cycles: number = 0;
	executionDeadline = Infinity;
	private cycles2: number = 0;
	private syscallCount: number = 0;
	private lastSyscallCalled: string = '';
	startThreadStep() {
		//this.time = performance.now();
		this.cycles = 0;
		this.cycles2 = 0;
		this.syscallCount = 0;
		this.lastSyscallCalled = '';
	}
	
	checkCycles(cycles: number) {
		const timerDue = this.kernelClock?.advance(cycles) ?? false;
		const countHostCycles = !this.insideInterrupt && this.executionDeadline !== Infinity;
		if (countHostCycles) this.cycles += Math.max(cycles, 1);
		if ((countHostCycles && (timerDue || this.cycles >= HOST_CLOCK_CHECK_CYCLES)) ||
			(this.fpuCompareNextPC & this.vfpuReadHazardPc & this.vfpuBranchWritePc) !== -1) {
			this.checkCycleBoundary(timerDue);
		}
	}

    // Keep this small enough for the host to inline in hot blocks. A zero
    // cycle label must still poll timers and count toward the host deadline.
    checkCompiledCycles(clock: KernelClock | undefined, cycles: number, countHostCycles: boolean, afterCheck: number) {
        const timerDue = clock?.advance(cycles) ?? false;
        if (countHostCycles) this.cycles += cycles || 1;
        // All three inactive PCs are -1. Any active PC clears at least one bit.
        if ((countHostCycles && (this.cycles >= HOST_CLOCK_CHECK_CYCLES || timerDue)) ||
            (this.fpuCompareNextPC & this.vfpuReadHazardPc & this.vfpuBranchWritePc) !== -1) {
            this.checkCycleBoundary(timerDue);
        }
        // A yield above resumes at the branch. Charge it and its delay slot
        // together only when the guest is actually about to execute them.
        if (afterCheck) clock?.advance(afterCheck);
    }

	checkCycleBoundary(timerDue: boolean) {
		if (this.fpuCompareNextPC !== -1 && this.fpuCompareNextPC !== this.PC) this.fpuCompareNextPC = -1;
		if (this.vfpuReadHazardPc !== -1 && this.vfpuReadHazardPc !== this.PC) this.vfpuReadHazardPc = -1;
		if (this.vfpuBranchWritePc !== -1 && !this.isVfpuBranchHazard(this.PC)) this.vfpuBranchWritePc = -1;
		if (this.insideInterrupt || this.executionDeadline === Infinity) return;
		if (timerDue && this.IC) {
			this.jumpCall = null;
			this.throwEndCycles();
		}
		if (this.cycles < HOST_CLOCK_CHECK_CYCLES) return;
		this.cycles = 0;
		if (performance.now() < this.executionDeadline) return;
		this.jumpCall = null;
		this.throwEndCycles(true);
	}
	
	checkCyclesSyscall(id: number) {
		/*
		this.syscallCount++;
		this.lastSyscallCalled = this.syscallManager.getName(id);
		this.cycles2 += 1;
		*/
		/*
		if (this.cycles2 >= 1000) {
			this.cycles2 = 0;
			if (!this.insideInterrupt) state.throwEndCycles();
		}
		*/
	}

    // https://phoenix.goucher.edu/~kelliher/f2009/cs220/mipsir.html

    // UNKNOWN
    int_unknown(name: string) {
	    this.advance_pc();
	    const message = `${AnsiEscapeCodes.RED}Unimplemented instruction '${name}'${AnsiEscapeCodes.RESET}`
        console.error(message)
        throw new ProgramExitException(message)
	}

    // CPU
    int_lui() { this.RT = this.imm16 << 16; this.advance_pc() }
    int_add() { this.RD = this.RS + this.RT; this.advance_pc() }
    int_addu() { this.RD = this.RS + this.RT; this.advance_pc() }
    int_addi() { this.RT = this.RS + this.imm16; this.advance_pc() }
    int_addiu() { this.RT = this.RS + this.imm16; this.advance_pc() }
    int_sub() { this.RD = this.RS - this.RT; this.advance_pc() }
    int_subu() { this.RD = this.RS - this.RT; this.advance_pc() }
    int_sll() { this.RD = this.RT << this.pos; this.advance_pc() }
    int_sra() { this.RD = this.RT >> this.pos; this.advance_pc() }
    int_srl() { this.RD = this.RT >>> this.pos; this.advance_pc() }
    int_rotr() { this.RD = BitUtils.rotr(this.RT, this.pos); this.advance_pc() }
    int_sllv() { this.RD = this.RT << (this.RS & 0b11111); this.advance_pc() }
    int_srav() { this.RD = this.RT >> (this.RS & 0b11111); this.advance_pc() }
    int_srlv() { this.RD = this.RT >>> (this.RS & 0b11111); this.advance_pc() }
    int_rotrv() { this.RD = BitUtils.rotr(this.RT, this.RS); this.advance_pc() }
    int_bitrev() { this.RD = BitUtils.bitrev32(this.RT); this.advance_pc() }
    int_and() { this.RD = this.RS & this.RT; this.advance_pc() }
    int_or() { this.RD = this.RS | this.RT; this.advance_pc() }
    int_xor() { this.RD = this.RS ^ this.RT; this.advance_pc()}
    int_nor() { this.RD = ~(this.RS | this.RT); this.advance_pc()}
    int_andi() { this.RT = this.RS & this.u_imm16; this.advance_pc() }
    int_ori() { this.RT = this.RS | this.u_imm16; this.advance_pc() }
    int_xori() { this.RT = this.RS ^ this.u_imm16; this.advance_pc() }
    int_mflo() { this.RD = this.LO; this.advance_pc() }
    int_mfhi() { this.RD = this.HI; this.advance_pc() }
    int_mfic() { this.RT = this.IC; this.advance_pc() }
    int_mfc0() { this.RT = this.readCop0(this.rd); this.advance_pc() }
    int_mtc0() { this.writeCop0(this.rd, this.RT); this.advance_pc() }
    int_cfc0() { this.RT = this.readCop0Control(this.rd); this.advance_pc() }
    int_ctc0() { this.writeCop0Control(this.rd, this.RT); this.advance_pc() }
    int_eret() { this.returnFromException(); }
    int_mtlo() { this.LO = this.RS; this.advance_pc() }
    int_mthi() { this.HI = this.RS; this.advance_pc() }
    int_mtic() { this.IC = this.RT; this.advance_pc() }
    int_slt() { this.RD = this.slt(this.RS, this.RT); this.advance_pc() }
    int_sltu() { this.RD = this.sltu(this.RS, this.RT); this.advance_pc() }
    int_slti() { this.RT = this.slt(this.RS, this.imm16); this.advance_pc() }
    int_sltiu() { this.RT = this.sltu(this.RS, this.imm16); this.advance_pc() }
    int_movz() { if (this.RT == 0) { this.RD = this.RS } this.advance_pc() }
    int_movn() { if (this.RT != 0) { this.RD = this.RS } this.advance_pc() }
    int_ext() { this.RT = BitUtils.extract(this.RS, this.pos, this.size_e); this.advance_pc() }
    int_ins() { this.RT = BitUtils.insert(this.RT, this.pos, this.size_i, this.RS); this.advance_pc() }
    int_clz() { this.RD = BitUtils.clz(this.RS); this.advance_pc() }
    int_clo() { this.RD = BitUtils.clo(this.RS); this.advance_pc() }
    int_seb() { this.RD = BitUtils.seb(this.RT); this.advance_pc() }
    int_seh() { this.RD = BitUtils.seh(this.RT); this.advance_pc() }
    int_wsbh() { this.RD = BitUtils.wsbh(this.RT); this.advance_pc() }
    int_special3_nop() { this.advance_pc() }
    int_wsbw() { this.RD = BitUtils.wsbw(this.RT); this.advance_pc() }
    int_min() { this.RD = this.min(this.RS, this.RT); this.advance_pc() }
    int_max() { this.RD = this.max(this.RS, this.RT); this.advance_pc() }
    int_div() { this.div(this.RS, this.RT); this.advance_pc() }
    int_divu() { this.divu(this.RS, this.RT); this.advance_pc() }
    int_mult() { this.mult(this.RS, this.RT); this.advance_pc() }
    int_multu() { this.multu(this.RS, this.RT); this.advance_pc() }
    int_madd() { this.madd(this.RS, this.RT); this.advance_pc() }
    int_maddu() { this.maddu(this.RS, this.RT); this.advance_pc() }
    int_msub() { this.msub(this.RS, this.RT); this.advance_pc() }
    int_msubu() { this.msubu(this.RS, this.RT); this.advance_pc() }
    int_cache() { this.cache(this.RS, this.rt, this.imm16); this.advance_pc() }
    // Guest memory accesses finish synchronously before the next instruction runs.
    int_sync() { this.advance_pc(); }
    int_syscall() { this.advance_pc(); this.syscall(this.vsyscall) }
    int_break() {
        const pc = this.PC, inDelaySlot = this.inBranchDelaySlot;
        this.advance_pc();
        this.break(pc, inDelaySlot);
    }
    int_reserved() { this.reservedInstruction(this.PC, this.IDATA, this.inBranchDelaySlot); }
    int_dbreak() { debugger; this.advance_pc() }

    // MEMORY

    int_sb  () { this.memory.sb(this.RS_IMM16, this.RT); this.advance_pc() }
    int_sh  () { this.memory.sh(this.RS_IMM16, this.RT); this.advance_pc() }
    int_sw  () { this.memory.sw(this.RS_IMM16, this.RT); this.advance_pc() }
    int_swc1() { this.memory.sw(this.RS_IMM16, this.FT_I); this.advance_pc() }
    int_sc  () { this.storeConditional(this.RS_IMM16, this.rt); this.advance_pc() }
    int_swl () { this.memory.swl(this.RS_IMM16, this.RT); this.advance_pc() }
    int_swr () { this.memory.swr(this.RS_IMM16, this.RT); this.advance_pc() }
    int_lb  () { this.RT = this.memory.lb(this.RS_IMM16); this.advance_pc() }
    int_lbu () { this.RT = this.memory.lbu(this.RS_IMM16); this.advance_pc() }
    int_lh  () { this.RT = this.memory.lh(this.RS_IMM16); this.advance_pc() }
    int_lhu () { this.RT = this.memory.lhu(this.RS_IMM16); this.advance_pc() }
    int_lw  () { this.RT = this.memory.lw(this.RS_IMM16); this.advance_pc() }
    int_ll  () { this.loadLinked(this.RS_IMM16, this.rt); this.advance_pc() }
    int_lwc1() { this.FT_I = this.memory.lw(this.RS_IMM16); this.advance_pc() }
    int_lwl () { this.RT = this.memory.lwl(this.RS_IMM16, this.RT); this.advance_pc() }
    int_lwr () { this.RT = this.memory.lwr(this.RS_IMM16, this.RT); this.advance_pc() }

    // VFPU memory transfers preserve the register bits, including NaN payloads.
    private get vfpuAddress() { return this.RS + this.IMM14 * 4 }
    private get vfpuQuadRegisters() { return getVectorRegs(this.VT5_1, VectorSize.Quad) }

    "int_lv.s"() { this.vfpr_i[this.VT5_2] = this.memory.lw(this.vfpuAddress); this.advance_pc() }
    "int_sv.s"() { this.memory.sw(this.vfpuAddress, this.vfpr_i[this.VT5_2]); this.advance_pc() }

    "int_lv.q"() {
        const registers = this.vfpuQuadRegisters;
        this.memory.loadQuad(this.vfpuAddress, this.vfpr_i, registers[0], registers[1], registers[2], registers[3]);
        this.advance_pc();
    }

    "int_sv.q"() {
        const registers = this.vfpuQuadRegisters;
        const values = this.vfpr_i;
        this.memory.storeQuad(this.vfpuAddress, values[registers[0]], values[registers[1]], values[registers[2]], values[registers[3]]);
        this.advance_pc();
    }

    "int_lvl.q"() { this.lvl_q(this.vfpuAddress, this.VT5_1); this.advance_pc() }
    "int_lvr.q"() { this.lvr_q(this.vfpuAddress, this.VT5_1); this.advance_pc() }
    "int_svl.q"() { this.svl_q(this.vfpuAddress, this.VT5_1); this.advance_pc() }
    "int_svr.q"() { this.svr_q(this.vfpuAddress, this.VT5_1); this.advance_pc() }

    int_vpfxs() { this.setVpfxs(this.IDATA); this.advance_pc() }
    int_vpfxt() { this.setVpfxt(this.IDATA); this.advance_pc() }
    int_vpfxd() { this.setVpfxd(this.IDATA); this.advance_pc() }
    int_viim() {
        this.vfpuWriteImmediate(this.VT, MathFloat.reinterpretFloatAsInt(this.imm16));
        this.advance_pc();
    }
    int_vfim() {
        this.vfpuWriteImmediate(this.VT, vfpuHalfToFloatBits(this.u_imm16));
        this.advance_pc();
    }

    vfpuWriteImmediate(register: number, bits: number) {
        if (this.vpfxd.enabled) this.vpfxd.storeFirstLane(this.vfpr_i, register, bits, true);
        else this.vfpr_i[register] = bits;
        this.eatPrefixes();
    }

    private static readonly vfpuScratchInput = [0, 0, 0, 0];
    private static readonly vfpuScratchLeft = [0, 0, 0, 0];
    private static readonly vfpuScratchRight = [0, 0, 0, 0];
    private static readonly vfpuScratchScalar = [0];
    private static readonly vfpuMatrixResult = new Float32Array(16);
    private static readonly vfpuMatrixResultBits = new Int32Array(CpuState.vfpuMatrixResult.buffer);
    // Matrix instructions run synchronously. Separate operands and results
    // keep the input bits intact when the guest aliases registers.
    private static readonly vfpuMatrixLeft = Array.from({length: 4}, () => [0, 0, 0, 0]);
    private static readonly vfpuMatrixRight = Array.from({length: 4}, () => [0, 0, 0, 0]);
    private static readonly vfpuMatrixRows = Array.from({length: 4}, () => [0, 0, 0, 0]);

    get hasVfpuPrefix() {
        return this.vpfxs.enabled || this.vpfxt.enabled || this.vpfxd.enabled;
    }

    private get fastVfpuWithoutPrefixes() {
        return this.config.vfpuPrecision === 'fast' && !this.hasVfpuPrefix;
    }

    private tryFastQuadTransform(destination: readonly number[], matrix: readonly number[], target: readonly number[]) {
        const values = this.vfpr;
        const x = dotOperand(values[target[0]]), y = dotOperand(values[target[1]]);
        const z = dotOperand(values[target[2]]), w = dotOperand(values[target[3]]);
        const row0 = quadDot(values, matrix, 0, x, y, z, w);
        const row1 = quadDot(values, matrix, 4, x, y, z, w);
        const row2 = quadDot(values, matrix, 8, x, y, z, w);
        const row3 = quadDot(values, matrix, 12, x, y, z, w);
        if (!isFastDotResult(row0) || !isFastDotResult(row1) || !isFastDotResult(row2) || !isFastDotResult(row3)) return false;
        // A destination can alias either operand. Leave it intact until all four dots are valid.
        values[destination[0]] = row0 === 0 ? 0 : row0;
        values[destination[1]] = row1 === 0 ? 0 : row1;
        values[destination[2]] = row2 === 0 ? 0 : row2;
        values[destination[3]] = row3 === 0 ? 0 : row3;
        this.eatPrefixes();
        return true;
    }

    private tryFastMatrixProduct(destination: readonly number[], source: readonly number[], target: readonly number[],
                                 size: VectorSize, inputSize: VectorSize, columns: number, scalarDots = false) {
        const values = this.vfpr;
        const result = CpuState.vfpuMatrixResult;
        let out = 0;
        for (let column = 0; column < columns; column++) {
            const offset = column * size;
            const x = dotOperand(values[target[offset]]), y = dotOperand(values[target[offset + 1]]);
            const z = inputSize >= VectorSize.Triple ? dotOperand(values[target[offset + 2]]) : Number(size === VectorSize.Triple);
            const w = inputSize === VectorSize.Quad ? dotOperand(values[target[offset + 3]]) : Number(size === VectorSize.Quad);
            for (let row = 0; row < size; row++) {
                const start = row * size;
                let dot = dotOperand(values[source[start]]) * x + dotOperand(values[source[start + 1]]) * y;
                if (size >= VectorSize.Triple) dot += dotOperand(values[source[start + 2]]) * z;
                if (size === VectorSize.Quad) dot += dotOperand(values[source[start + 3]]) * w;
                // Exceptional results use the PSP's normal dot-product handling.
                if (!Number.isFinite(dot) || ((scalarDots || dot !== 0) && Math.abs(dot) < minNormalFloat)) return false;
                result[out++] = dot === 0 ? 0 : dot;
            }
        }
        // All inputs must be read before writing any overlapping destination registers.
        for (let i = 0; i < out; i++) values[destination[i]] = result[i];
        this.eatPrefixes();
        return true;
    }

    private readVfpuScratch(output: number[], source: number, size: VectorSize, prefix: VfpuPrefixRead, clear = 0, force = 0) {
        prefix.readRegisterBits(this.vfpr_i, getVectorRegs(source, size), output, clear, force);
    }

    private readLatchedVfpuSource(source: number, size: VectorSize, replayInvalid: boolean) {
        const values = CpuState.vfpuScratchLeft;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        for (let lane = 0; lane < size; lane++) {
            if (this.vpfxs.enabled && this.vpfxs.hasInvalidSwizzle(lane, size)) {
                // Integer unpacking retains the previous source value when no lane is selected.
                if (replayInvalid) values[lane] = this.vfpuSourceLatch[lane];
            } else {
                this.vfpuSourceLatch[lane] = values[lane];
            }
        }
        return values;
    }

    private latchVfpuRegisters(source: number, size: VectorSize) {
        const input = getVectorRegs(source, size);
        for (let lane = 0; lane < size; lane++) this.vfpuSourceLatch[lane] = this.vfpr_i[input[lane]];
        return this.vfpuSourceLatch;
    }

    vfpuPackedConvert(destination: number, source: number, size: VectorSize, operation: VfpuPackOperation) {
        if (operation === VfpuPackOperation.SignedShortToInt && size <= VectorSize.Pair && this.fastVfpuWithoutPrefixes) {
            const output = getVectorRegs(destination, size * 2);
            // Latch every word before expanding in place. Invalid swizzles on
            // subsequent unpack operations can replay this source.
            const values = this.latchVfpuRegisters(source, size);
            for (let lane = 0; lane < size; lane++) {
                const word = values[lane];
                this.vfpr_i[output[lane * 2]] = word << 16;
                this.vfpr_i[output[lane * 2 + 1]] = word & 0xffff0000;
            }
            return;
        }
        if (operation === VfpuPackOperation.IntToUnsignedByte || operation === VfpuPackOperation.IntToSignedByte) {
            const signed = operation === VfpuPackOperation.IntToSignedByte;
            if (size === VectorSize.Quad && this.fastVfpuWithoutPrefixes) {
                const s = getVectorRegs(source, size), v = this.vfpr_i;
                v[destination] = vfpuPackBytes(signed, v[s[0]], v[s[1]], v[s[2]], v[s[3]]);
                return;
            }
            const values = CpuState.vfpuScratchLeft;
            this.readVfpuScratch(values, source, size, this.vpfxs);
            this.vfpuWriteImmediate(destination, vfpuPackBytes(signed, values[0], values[1], values[2], values[3]));
            return;
        }
        const unpack = operation >= VfpuPackOperation.UnsignedByteToInt && operation <= VfpuPackOperation.SignedShortToInt;
        const values = CpuState.vfpuScratchLeft, result = CpuState.vfpuScratchRight;
        if (unpack) this.readLatchedVfpuSource(source, size, true);
        else this.readVfpuScratch(values, source, size, this.vpfxs);
        if (operation === VfpuPackOperation.FloatToHalf) {
            for (let lane = 0; lane < values.length; lane++) {
                if (this.vpfxs.hasInvalidSwizzle(lane, size)) values[lane] = 0;
            }
        }
        const count = vfpuPackVector(values, size, operation, result);
        if (count) this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, count), result, true);
        this.eatPrefixes();
    }

    private interpretVfpuPackedConvert() {
        this.vfpuPackedConvert(this.VD, this.VS, this.ONE_TWO, (this.IDATA >>> 16) & 31);
        this.advance_pc();
    }

    int_vf2h() { this.interpretVfpuPackedConvert(); }
    int_vh2f() { this.interpretVfpuPackedConvert(); }
    int_vuc2i() { this.interpretVfpuPackedConvert(); }
    int_vc2i() { this.interpretVfpuPackedConvert(); }
    int_vus2i() { this.interpretVfpuPackedConvert(); }
    int_vs2i() { this.interpretVfpuPackedConvert(); }
    int_vi2uc() { this.interpretVfpuPackedConvert(); }
    int_vi2c() { this.interpretVfpuPackedConvert(); }
    int_vi2us() { this.interpretVfpuPackedConvert(); }
    int_vi2s() { this.interpretVfpuPackedConvert(); }

    vfpuScaledConvert(destination: number, source: number, size: VectorSize, shift: number, rounding: number) {
        const registers = getVectorRegs(destination, size);
        const scale = 2 ** shift;
        if (rounding < 0 && size === VectorSize.Quad && this.config.vfpuPrecision === 'fast' && !this.vpfxd.enabled) {
            const mask = this.vpfxs.enabled ? this.vpfxs.getInfo() : 0xe4;
            // A pure swizzle selects registers directly. Read all four before
            // converting in place, including when a source lane is repeated.
            if ((mask & ~0xff) === 0) {
                const s = getVectorRegs(source, size), v = this.vfpr_i;
                const x = v[s[mask & 3]], y = v[s[(mask >> 2) & 3]], z = v[s[(mask >> 4) & 3]], w = v[s[mask >> 6]];
                this.vfpr[registers[0]] = x / scale;
                this.vfpr[registers[1]] = y / scale;
                this.vfpr[registers[2]] = z / scale;
                this.vfpr[registers[3]] = w / scale;
                this.eatPrefixes();
                return;
            }
        }
        const values = CpuState.vfpuScratchLeft;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        if (rounding < 0) {
            for (let lane = 0; lane < size; lane++) values[lane] /= scale;
            this.vpfxd.storeTransformedValues(this.vfpr, registers, values);
        } else {
            const round = vfpuRounding[rounding];
            for (let lane = 0; lane < size; lane++) {
                const value = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(values[lane])) * scale;
                if (Number.isNaN(value) || value >= 2147483647) values[lane] = 2147483647;
                else if (value <= -2147483648) values[lane] = -2147483648;
                else values[lane] = round(value);
            }
            // Float-to-integer conversions honor the D write mask and bypass float saturation.
            this.vpfxd.storeTransformedValues(this.vfpr_i, registers, values, true, false);
        }
        this.eatPrefixes();
    }

    private interpretVfpuScaledConvert(rounding: number) {
        this.vfpuScaledConvert(this.VD, this.VS, this.ONE_TWO, this.IMM5, rounding);
        this.advance_pc();
    }

    int_vi2f() { this.interpretVfpuScaledConvert(-1); }
    int_vf2in() { this.interpretVfpuScaledConvert(0); }
    int_vf2iz() { this.interpretVfpuScaledConvert(1); }
    int_vf2iu() { this.interpretVfpuScaledConvert(2); }
    int_vf2id() { this.interpretVfpuScaledConvert(3); }

    int_mfv() { this.RT = this.vfpr_i[this.VD]; this.advance_pc() }
    int_mtv() { this.vfpr_i[this.VD] = this.RT; this.advance_pc(); }
    int_mfvc() {
        if (this.IMM7 < VFPU_CTRL.MAX) this.RT = this.readVfpuControl(this.IMM7, this.PC);
        this.advance_pc();
    }
    int_mtvc() { this.writeVfpuControl(this.IMM7, this.RT, this.PC); this.advance_pc(); }
    int_vmfvc() { this.vfpr_i[this.VD] = this.readVfpuControl((this.IDATA >>> 8) & 127); this.advance_pc(); }
    int_vmtvc() { this.writeVfpuControl(this.IMM7, this.vfpr_i[this.VS]); this.advance_pc(); }
    int_vnop() { this.advance_pc(); }
    int_vsync() { this.advance_pc(); }
    int_vflush() { this.advance_pc(); }
    int_vzero() { this.initVfpuVector(this.VD, this.ONE_TWO, 0); this.advance_pc(); }
    int_vone() { this.initVfpuVector(this.VD, this.ONE_TWO, 0x55); this.advance_pc(); }
    int_vcmp() {
        this.vfpuCompareRegisters(this.IMM4, this.VS, this.VT, this.ONE_TWO, this.PC);
        this.advance_pc();
    }

    private readVfpuMatrix(register: number, size: VectorSize, rows: number[][]) {
        const registers = getMatrixRegs(register, size);
        for (let row = 0; row < size; row++) {
            for (let lane = 0; lane < size; lane++) rows[row][lane] = this.vfpr_i[registers[row * size + lane]];
            for (let lane = size; lane < 4; lane++) rows[row][lane] = 0;
        }
    }

    private writeVfpuMatrix(destination: number, size: VectorSize, rows: number[][], lastElementOnly = false, applySaturation = true) {
        const registers = getMatrixRegs(destination, size);
        const last = size - 1;
        for (let row = 0; row < last; row++) {
            for (let lane = 0; lane < size; lane++) this.vfpr_i[registers[row * size + lane]] = rows[row][lane];
        }
        const start = last * size;
        if (lastElementOnly) this.writeVfpuLastLanePrefix(registers, rows[last], start);
        else {
            this.vpfxd.storeTransformedValues(this.vfpr_i, registers, rows[last], true, applySaturation, start);
            this.eatPrefixes();
        }
    }

    initVfpuMatrix(destination: number, size: VectorSize, diagonal: number, offDiagonal: number) {
        const rows = CpuState.vfpuMatrixRows;
        for (let row = 0; row < size; row++) {
            rows[row].fill(offDiagonal);
            rows[row][row] = diagonal;
        }
        const last = size - 1;
        const constants = offDiagonal ? 0x55 : diagonal ? 1 << (last * 2) : 0;
        this.vpfxs.transformValues(rows[last], rows[last], true, 0xff, 0xf000 | constants);
        this.writeVfpuMatrix(destination, size, rows, false, false);
    }

    int_vmzero() { this.initVfpuMatrix(this.VD, this.ONE_TWO, 0, 0); this.advance_pc(); }
    int_vmone() { this.initVfpuMatrix(this.VD, this.ONE_TWO, 0x3f800000, 0x3f800000); this.advance_pc(); }
    int_vmidt() { this.initVfpuMatrix(this.VD, this.ONE_TWO, 0x3f800000, 0); this.advance_pc(); }

    vfpuMatrixMove(destination: number, source: number, size: VectorSize) {
        if (this.fastVfpuWithoutPrefixes) {
            const from = getMatrixRegs(source, size), to = getMatrixRegs(destination, size);
            const values = this.vfpr_i, result = CpuState.vfpuMatrixResultBits;
            for (let i = 0; i < from.length; i++) result[i] = values[from[i]];
            for (let i = 0; i < to.length; i++) values[to[i]] = result[i];
            this.eatPrefixes();
            return;
        }
        const rows = CpuState.vfpuMatrixRows;
        this.readVfpuMatrix(source, size, rows);
        const last = size - 1;
        this.vpfxs.transformValues(rows[last], rows[last], true);
        this.writeVfpuMatrix(destination, size, rows);
    }

    vfpuMatrixScale(destination: number, source: number, target: number, size: VectorSize) {
        if (this.fastVfpuWithoutPrefixes) {
            const from = getMatrixRegs(source, size), to = getMatrixRegs(destination, size);
            const values = this.vfpr, result = CpuState.vfpuMatrixResultBits;
            const factor = values[getVectorRegs(target, VectorSize.Single)[0]];
            // Read the entire source before committing an aliased or transposed result.
            for (let i = 0; i < from.length; i++) result[i] = vfpuArithmeticBits(values[from[i]] * factor);
            for (let i = 0; i < to.length; i++) this.vfpr_i[to[i]] = result[i];
            this.eatPrefixes();
            return;
        }
        const rows = CpuState.vfpuMatrixRows;
        this.readVfpuMatrix(source, size, rows);
        const last = size - 1;
        this.vpfxs.transformValues(rows[last], rows[last], true);
        const scalar = this.vfpr[getVectorRegs(target, VectorSize.Single)[0]];
        const factors = this.readVfpuScalarFactors(target);
        for (let row = 0; row < last; row++) {
            for (let lane = 0; lane < size; lane++) {
                rows[row][lane] = vfpuArithmeticBits(MathFloat.reinterpretIntAsFloat(rows[row][lane]) * scalar);
            }
        }
        for (let lane = 0; lane < size; lane++) {
            rows[last][lane] = vfpuArithmeticBits(MathFloat.reinterpretIntAsFloat(rows[last][lane]) *
                MathFloat.reinterpretIntAsFloat(factors[lane]));
        }
        this.writeVfpuMatrix(destination, size, rows);
    }

    vfpuMatrixMultiply(destination: number, source: number, target: number, size: VectorSize) {
        if (size >= VectorSize.Pair && this.fastVfpuWithoutPrefixes &&
            this.tryFastMatrixProduct(getMatrixRegs(destination, size), getMatrixRegs(source, size),
                getMatrixRegs(target, size), size, size, size)) return;
        const left = CpuState.vfpuMatrixLeft, right = CpuState.vfpuMatrixRight, rows = CpuState.vfpuMatrixRows;
        this.readVfpuMatrix(source, size, left);
        this.readVfpuMatrix(target, size, right);
        const last = size - 1;
        const dot = this.config.vfpuDotProduct;
        for (let row = 0; row < size; row++) {
            for (let column = 0; column < size; column++) rows[row][column] = dot(left[column], right[row]);
        }
        this.vpfxs.transformValues(left[last], left[last], true);
        this.vpfxt.transformValues(right[last], right[last], true);
        rows[last][last] = dot(left[last], right[last]);
        this.writeVfpuMatrix(destination, size, rows, true);
    }

    int_vmmov() { this.vfpuMatrixMove(this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }
    int_vmscl() { this.vfpuMatrixScale(this.VD, this.VS, this.VT, this.ONE_TWO); this.advance_pc(); }
    int_vmmul() { this.vfpuMatrixMultiply(this.VD, this.VS, this.VT, this.ONE_TWO); this.advance_pc(); }

    vfpuTransformVector(destination: number, source: number, target: number, size: VectorSize, inputSize: VectorSize) {
        if (inputSize >= VectorSize.Pair && this.fastVfpuWithoutPrefixes) {
            const output = getVectorRegs(destination, size), matrix = getMatrixRegs(source, size), input = getVectorRegs(target, size);
            const done = size === VectorSize.Quad && inputSize === VectorSize.Quad
                ? this.tryFastQuadTransform(output, matrix, input)
                : this.tryFastMatrixProduct(output, matrix, input, size, inputSize, 1);
            if (done) return;
        }
        const matrix = CpuState.vfpuMatrixLeft;
        this.readVfpuMatrix(source, size, matrix);
        const registers = getVectorRegs(target, size);
        const input = CpuState.vfpuScratchInput, unprefixed = CpuState.vfpuScratchRight, values = CpuState.vfpuScratchLeft;
        const last = size - 1;
        for (let lane = 0; lane < 4; lane++) {
            input[lane] = lane < size ? this.vfpr_i[registers[lane]] : 0;
            unprefixed[lane] = lane < inputSize ? input[lane] : lane === last ? 0x3f800000 : 0;
        }
        const dot = this.config.vfpuDotProduct;
        for (let row = 0; row < last; row++) values[row] = dot(matrix[row], unprefixed);

        // Only the final dot uses prefixes. T supplies the implicit homogeneous coordinate and padding.
        this.vpfxs.transformValues(matrix[last], matrix[last], true);
        const clear = 0xff & ~((1 << (2 * inputSize)) - 1);
        const constants = (15 & ~((1 << inputSize) - 1)) << 12;
        const force = inputSize < size ? constants | (1 << (2 * last)) : constants;
        this.vpfxt.transformValues(input, input, true, clear, force);
        values[last] = dot(matrix[last], input);
        this.writeVfpuLastLanePrefix(getVectorRegs(destination, size), values);
    }

    private interpretVfpuTransform(size: VectorSize) {
        this.vfpuTransformVector(this.VD, this.VS, this.VT, size, this.ONE_TWO);
        this.advance_pc();
    }

    int_vtfm2() { this.interpretVfpuTransform(VectorSize.Pair); }
    int_vtfm3() { this.interpretVfpuTransform(VectorSize.Triple); }
    int_vtfm4() { this.interpretVfpuTransform(VectorSize.Quad); }

    vfpuSum(destination: number, source: number, size: VectorSize, average: boolean) {
        if (!average && this.fastVfpuWithoutPrefixes) {
            const regs = getVectorRegs(source, size), floats = this.vfpr;
            let sum = 0;
            for (let lane = 0; lane < size; lane++) sum += dotOperand(floats[regs[lane]]);
            // VFAD is a dot product with ones. Preserve the exceptional
            // cases handled by vfpuDotBitsFast, including cancellation.
            if (Number.isFinite(sum) && Math.abs(sum) >= minNormalFloat) {
                floats[destination] = sum;
                return;
            }
        }
        const values = CpuState.vfpuScratchLeft, factors = CpuState.vfpuScratchRight;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        // The T prefix uses one, one half, one third or one quarter as a weight per lane.
        this.readVfpuScratch(factors, source, size, this.vpfxt,
            average ? 0xfff : 0xff, average ? vfpuAverageWeights[size] : 0xf055);
        this.vfpuWriteImmediate(destination, this.config.vfpuDotProduct(values, factors));
    }

    int_vfad() { this.vfpuSum(this.VD, this.VS, this.ONE_TWO, false); this.advance_pc(); }
    int_vavg() { this.vfpuSum(this.VD, this.VS, this.ONE_TWO, true); this.advance_pc(); }
    vfpuMove(destination: number, source: number, size: VectorSize) {
        if (this.fastVfpuWithoutPrefixes) {
            const input = this.latchVfpuRegisters(source, size), output = getVectorRegs(destination, size);
            for (let lane = 0; lane < size; lane++) this.vfpr_i[output[lane]] = input[lane];
            return;
        }
        const values = this.readLatchedVfpuSource(source, size, false);
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true);
        this.eatPrefixes();
    }

    int_vmov() { this.vfpuMove(this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }
    vfpuSign(destination: number, source: number, size: VectorSize, negate: boolean) {
        const values = CpuState.vfpuScratchLeft;
        this.readVfpuScratch(values, source, size, this.vpfxs, 0, negate ? 0xf0000 : 0xf00);
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true);
        this.eatPrefixes();
    }

    vfpuSaturate(destination: number, source: number, size: VectorSize, signed: boolean) {
        const values = CpuState.vfpuScratchLeft;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        for (let lane = 0; lane < size; lane++) {
            const value = MathFloat.reinterpretIntAsFloat(values[lane]);
            if (value > 1) values[lane] = 0x3f800000;
            else if (signed ? value < -1 : value <= 0) values[lane] = signed ? 0xbf800000 : 0;
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true, !signed);
        this.eatPrefixes();
    }

    int_vneg() { this.vfpuSign(this.VD, this.VS, this.ONE_TWO, true); this.advance_pc(); }
    int_vabs() { this.vfpuSign(this.VD, this.VS, this.ONE_TWO, false); this.advance_pc(); }
    vfpuComplement(destination: number, source: number, size: VectorSize) {
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs, 0, 0xf0000);
        this.readVfpuScratch(right, source, size, this.vpfxt, 0xff, 0xf055);
        for (let lane = 0; lane < size; lane++) {
            const value = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(left[lane]));
            left[lane] = this.vpfxs.hasInvalidSwizzle(lane, size) ? 0 :
                vfpuArithmeticBits(value + MathFloat.reinterpretIntAsFloat(right[lane]));
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    int_vocp() { this.vfpuComplement(this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }
    int_vsat0() { this.vfpuSaturate(this.VD, this.VS, this.ONE_TWO, false); this.advance_pc(); }
    int_vsat1() { this.vfpuSaturate(this.VD, this.VS, this.ONE_TWO, true); this.advance_pc(); }
    vfpuSignum(destination: number, source: number, size: VectorSize) {
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, source, size, this.vpfxt, 0xff, 0xf000);
        for (let lane = 0; lane < size; lane++) {
            if (this.vpfxs.hasInvalidSwizzle(lane, size)) {
                left[lane] = 0;
                continue;
            }
            const bits = left[lane];
            const s = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(bits));
            const t = MathFloat.reinterpretIntAsFloat(right[lane]);
            const difference = Number.isNaN(s) ? bits : vfpuArithmeticBits(s - t);
            left[lane] = (difference & 0x7f800000) === 0 ? 0 :
                (difference & 0x80000000) ? 0xbf800000 : 0x3f800000;
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    int_vsgn() { this.vfpuSignum(this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }
    private writeVfpuLastLanePrefix(registers: readonly number[], values: number[], start = 0) {
        const last = registers.length - 1;
        for (let lane = start; lane < last; lane++) this.vfpr_i[registers[lane]] = values[lane - start];
        this.vpfxd.storeFirstLane(this.vfpr_i, registers[last], values[last - start], true);
        this.eatPrefixes();
    }

    private applyVfpuScalarPrefix(value: number, prefix: VfpuPrefixRead, clear = 0) {
        const scalar = CpuState.vfpuScratchScalar;
        scalar[0] = value;
        prefix.transformValues(scalar, scalar, true, clear);
        return scalar[0];
    }

    vfpuUnaryMath(destination: number, source: number, size: VectorSize, operation: VfpuMathOperation) {
        if (size === VectorSize.Single && !this.vpfxs.enabled) {
            this.vfpuWriteImmediate(destination, vfpuMathBits(this.vfpr_i[source], operation));
            return;
        }
        const input = getVectorRegs(source, size), values = CpuState.vfpuScratchLeft;
        const last = size - 1;
        // These math operations apply the first prefix lane to their final component.
        const ignoreNegate = operation === VfpuMathOperation.NegativeSine || operation === VfpuMathOperation.NegativeReciprocal ||
            operation === VfpuMathOperation.ReciprocalExp2;
        for (let lane = 0; lane < last; lane++) values[lane] = vfpuMathBits(this.vfpr_i[input[lane]], operation);
        const lastInput = this.applyVfpuScalarPrefix(this.vfpr_i[input[last]], this.vpfxs, ignoreNegate ? 1 << 16 : 0);
        values[last] = this.vpfxs.hasInvalidSwizzle(0, 1) ? 0 : vfpuMathBits(lastInput, operation);
        this.writeVfpuLastLanePrefix(getVectorRegs(destination, size), values);
    }

    private interpretVfpuMath(operation: VfpuMathOperation) {
        this.vfpuUnaryMath(this.VD, this.VS, this.ONE_TWO, operation);
        this.advance_pc();
    }

    int_vsin() { this.interpretVfpuMath(VfpuMathOperation.Sine); }
    int_vcos() { this.interpretVfpuMath(VfpuMathOperation.Cosine); }
    int_vnsin() { this.interpretVfpuMath(VfpuMathOperation.NegativeSine); }
    int_vrcp() { this.interpretVfpuMath(VfpuMathOperation.Reciprocal); }
    int_vnrcp() { this.interpretVfpuMath(VfpuMathOperation.NegativeReciprocal); }
    int_vrsq() { this.interpretVfpuMath(VfpuMathOperation.ReciprocalSqrt); }
    int_vsqrt() { this.interpretVfpuMath(VfpuMathOperation.Sqrt); }
    int_vlog2() { this.interpretVfpuMath(VfpuMathOperation.Log2); }
    int_vexp2() { this.interpretVfpuMath(VfpuMathOperation.Exp2); }
    int_vrexp2() { this.interpretVfpuMath(VfpuMathOperation.ReciprocalExp2); }
    int_vasin() { this.interpretVfpuMath(VfpuMathOperation.ArcSine); }

    vfpuDivide(destination: number, source: number, target: number, size: VectorSize) {
        const left = getVectorRegs(source, size), right = getVectorRegs(target, size), values = CpuState.vfpuScratchLeft;
        const last = size - 1;
        const leftLast = this.applyVfpuScalarPrefix(this.vfpr_i[left[last]], this.vpfxs);
        const rightLast = this.applyVfpuScalarPrefix(this.vfpr_i[right[last]], this.vpfxt);
        for (let lane = 0; lane < size; lane++) {
            const bits = lane === last ? leftLast : this.vfpr_i[left[lane]];
            const other = lane === last ? rightLast : this.vfpr_i[right[lane]];
            const result = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(bits)) /
                MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(other));
            values[lane] = vfpuArithmeticBits(result, (bits ^ other) & 0x80000000);
        }
        if (this.vpfxs.hasInvalidSwizzle(0, 1) || this.vpfxt.hasInvalidSwizzle(0, 1)) values[last] = 0;
        this.writeVfpuLastLanePrefix(getVectorRegs(destination, size), values);
    }

    private readVfpuScalarFactors(target: number) {
        const lane = (target >>> 5) & 3;
        const input = CpuState.vfpuScratchRight;
        input.fill(0);
        input[lane] = this.vfpr_i[getVectorRegs(target, VectorSize.Single)[0]];
        this.vpfxt.transformValues(input, input, true, 0xff, lane * 0x55);
        return input;
    }

    private directTargetSwizzle(size: VectorSize) {
        if (!this.vpfxt.enabled) return 0xe4;
        const mask = this.vpfxt.getInfo();
        if ((mask & ~0xff) !== 0 || this.config.vfpuPrecision !== 'fast') return -1;
        // A short vector can still broadcast a lane directly. Only selectors
        // used by this instruction need to reference a valid source lane.
        if (size !== VectorSize.Quad) {
            for (let lane = 0; lane < size; lane++) {
                if (((mask >>> (2 * lane)) & 3) >= size) return -1;
            }
        }
        return mask;
    }

    vfpuMultiply(destination: number, source: number, target: number, size: VectorSize, scalar: boolean) {
        if (size === VectorSize.Single && this.fastVfpuWithoutPrefixes) {
            // A scalar register number is already its lane index. Read both before writing either alias.
            const s = source & 127, t = target & 127;
            const product = arithmeticOperand(this.vfpr[s]) * arithmeticOperand(this.vfpr[t]);
            this.vfpr_i[destination & 127] = vfpuArithmeticBits(product, (this.vfpr_i[s] ^ this.vfpr_i[t]) & 0x80000000);
            return;
        }
        const targetSize = scalar ? VectorSize.Single : size;
        const swizzle = this.directTargetSwizzle(targetSize);
        if (this.config.vfpuPrecision === 'fast' && !this.vpfxs.enabled && swizzle >= 0) {
            const left = getVectorRegs(source, size), right = getVectorRegs(target, targetSize);
            const out = getVectorRegs(destination, size);
            const floats = this.vfpr, bits = this.vfpr_i, result = CpuState.vfpuScratchLeft;
            for (let i = 0; i < size; i++) {
                const s = left[i], t = right[scalar ? 0 : (swizzle >>> (i * 2)) & 3];
                const product = arithmeticOperand(floats[s]) * arithmeticOperand(floats[t]);
                result[i] = vfpuArithmeticBits(product, (bits[s] ^ bits[t]) & 0x80000000);
            }
            this.vpfxd.storeTransformedValues(bits, out, result, true);
            this.eatPrefixes();
            return;
        }
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs);
        if (scalar) this.readVfpuScalarFactors(target);
        else this.readVfpuScratch(right, target, size, this.vpfxt);
        for (let lane = 0; lane < size; lane++) {
            if (!scalar && (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size))) {
                left[lane] = 0;
                continue;
            }
            const bits = left[lane];
            const other = right[lane];
            const result = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(bits)) *
                MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(other));
            left[lane] = vfpuArithmeticBits(result, (bits ^ other) & 0x80000000);
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    vfpuAddSubtract(destination: number, source: number, target: number, size: VectorSize, subtract: boolean) {
        if (size === VectorSize.Single && this.fastVfpuWithoutPrefixes) {
            const a = arithmeticOperand(this.vfpr[source & 127]), b = arithmeticOperand(this.vfpr[target & 127]);
            this.vfpr_i[destination & 127] = vfpuArithmeticBits(subtract ? a - b : a + b);
            return;
        }
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        const out = getVectorRegs(destination, size);
        const swizzle = this.directTargetSwizzle(size);
        if (!this.vpfxs.enabled && !this.vpfxd.enabled && swizzle >= 0) {
            const sourceRegs = getVectorRegs(source, size), targetRegs = getVectorRegs(target, size);
            const values = this.vfpr;
            // Read all lanes before writing because the three register views can overlap.
            for (let lane = 0; lane < size; lane++) {
                const s = values[sourceRegs[lane]], t = values[targetRegs[(swizzle >>> (lane * 2)) & 3]];
                const a = arithmeticOperand(s), b = arithmeticOperand(t);
                const result = subtract ? a - b : a + b;
                left[lane] = Math.abs(result) < 2 ** -126 ? result * 0 : result;
            }
            for (let lane = 0; lane < size; lane++) {
                const result = left[lane];
                if (Number.isNaN(result)) this.vfpr_i[out[lane]] = vfpuArithmeticBits(result);
                else values[out[lane]] = result;
            }
            this.eatPrefixes();
            return;
        }
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, target, size, this.vpfxt);
        for (let lane = 0; lane < size; lane++) {
            if (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size)) {
                left[lane] = 0;
                continue;
            }
            const s = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(left[lane]));
            const t = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(right[lane]));
            left[lane] = vfpuArithmeticBits(subtract ? s - t : s + t);
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, out, left, true);
        this.eatPrefixes();
    }

    int_vadd() { this.vfpuAddSubtract(this.VD, this.VS, this.VT, this.ONE_TWO, false); this.advance_pc(); }
    int_vsub() { this.vfpuAddSubtract(this.VD, this.VS, this.VT, this.ONE_TWO, true); this.advance_pc(); }
    int_vmul() { this.vfpuMultiply(this.VD, this.VS, this.VT, this.ONE_TWO, false); this.advance_pc(); }
    int_vdiv() { this.vfpuDivide(this.VD, this.VS, this.VT, this.ONE_TWO); this.advance_pc(); }
    int_vmin() { this.vfpuMinMax(this.VD, this.VS, this.VT, this.ONE_TWO, false); this.advance_pc(); }
    int_vmax() { this.vfpuMinMax(this.VD, this.VS, this.VT, this.ONE_TWO, true); this.advance_pc(); }
    int_vscl() { this.vfpuMultiply(this.VD, this.VS, this.VT, this.ONE_TWO, true); this.advance_pc(); }

    vfpuSetCompare(destination: number, source: number, target: number, size: VectorSize, operation: VfpuCompareOperation) {
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        const out = getVectorRegs(destination, size);
        // A T prefix of [0,0,0,0] makes the target register irrelevant.
        // Finish reading S before writing any overlapping destination lanes.
        if (operation !== VfpuCompareOperation.ThreeWay && this.config.vfpuPrecision === 'fast' &&
            !this.vpfxs.enabled && !this.vpfxd.enabled && this.vpfxt.enabled && this.vpfxt.getInfo() === 0xf000) {
            const regs = getVectorRegs(source, size), floats = this.vfpr;
            for (let lane = 0; lane < size; lane++) {
                const s = dotOperand(floats[regs[lane]]);
                left[lane] = Number(operation === VfpuCompareOperation.GreaterOrEqual ? s >= 0 : s < 0);
            }
            for (let lane = 0; lane < size; lane++) floats[out[lane]] = left[lane];
            this.eatPrefixes();
            return;
        }
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, target, size, this.vpfxt);
        for (let lane = 0; lane < size; lane++) {
            if (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size)) {
                left[lane] = 0;
                continue;
            }
            const bits = left[lane];
            const s = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(bits));
            const t = MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(right[lane]));
            if (operation === VfpuCompareOperation.ThreeWay) {
                const difference = s - t;
                const order = Number.isNaN(difference) ? vfpuMinMaxKey(bits) - vfpuMinMaxKey(right[lane]) : difference;
                left[lane] = order > 0 ? 0x3f800000 : order < 0 ? 0xbf800000 : 0;
            } else {
                left[lane] = (operation === VfpuCompareOperation.GreaterOrEqual ? s >= t : s < t) ? 0x3f800000 : 0;
            }
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, out, left, true,
            operation === VfpuCompareOperation.ThreeWay);
        this.eatPrefixes();
    }

    int_vsge() { this.vfpuSetCompare(this.VD, this.VS, this.VT, this.ONE_TWO, VfpuCompareOperation.GreaterOrEqual); this.advance_pc(); }
    int_vslt() { this.vfpuSetCompare(this.VD, this.VS, this.VT, this.ONE_TWO, VfpuCompareOperation.LessThan); this.advance_pc(); }
    int_vscmp() { this.vfpuSetCompare(this.VD, this.VS, this.VT, this.ONE_TWO, VfpuCompareOperation.ThreeWay); this.advance_pc(); }

    vfpuCross(destination: number, source: number, target: number, size: VectorSize) {
        const out = getVectorRegs(destination, size);
        if (size === VectorSize.Single) {
            this.vfpr_i[out[0]] = 0;
            this.eatPrefixes();
            return;
        }

        const sourceRegs = getVectorRegs(source, size);
        const targetRegs = getVectorRegs(target, size);
        const bits = this.vfpr_i;
        const targetPrefixMask = 0x000f00ff;
        const targetPrefix = size === VectorSize.Pair ? 0 : 0x000200b1;
        const prefixedLeft = CpuState.vfpuScratchLeft, prefixedRight = CpuState.vfpuScratchRight;
        let last: number;
        if (size === VectorSize.Triple && !this.vpfxs.enabled && !this.vpfxt.enabled) {
            // The instruction's target swizzle supplies (y, -x, 0, z). Only x and y contribute.
            last = this.vfpuCrossLane(bits[sourceRegs[0]], bits[sourceRegs[1]], bits[targetRegs[1]], bits[targetRegs[0]]);
        } else {
            this.readVfpuScratch(prefixedLeft, source, size, this.vpfxs);
            this.readVfpuScratch(prefixedRight, target, size, this.vpfxt, targetPrefixMask, targetPrefix);
            if (size === VectorSize.Pair) {
                prefixedLeft[0] = prefixedLeft[2];
                prefixedRight[0] = prefixedRight[2];
                last = this.config.vfpuDotProduct(prefixedLeft, prefixedRight, 1);
            } else {
                // Invalid swizzles supply padding, which does not participate in infinity checks.
                for (let lane = 0; lane < 4; lane++) {
                    if (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size, targetPrefixMask, targetPrefix)) {
                        prefixedLeft[lane] = prefixedRight[lane] = 0;
                    }
                }
                last = this.config.vfpuDotProduct(prefixedLeft, prefixedRight);
            }
        }
        if (size === VectorSize.Pair) {
            this.vpfxd.storeFirstLane(bits, out[1], last, true);
            bits[out[0]] = 0;
        } else {
            if (this.vpfxd.enabled) this.vpfxd.storeFirstLane(bits, out[2], last, true);
            else bits[out[2]] = last;

            // Each earlier lane sees the registers written by the later lanes.
            bits[out[1]] = this.vfpuCrossLane(bits[sourceRegs[2]], bits[sourceRegs[0]], bits[targetRegs[0]], bits[targetRegs[2]]);
            bits[out[0]] = this.vfpuCrossLane(bits[sourceRegs[1]], bits[sourceRegs[2]], bits[targetRegs[2]], bits[targetRegs[1]]);
        }
        this.eatPrefixes();
    }

    private vfpuCrossLane(a: number, b: number, c: number, d: number) {
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        left[0] = a; left[1] = b;
        right[0] = c; right[1] = d ^ 0x80000000;
        return this.config.vfpuDotProduct(left, right, 2);
    }

    "int_vcrsp.s"() { this.runVfpuCross(); }
    "int_vcrsp.p"() { this.runVfpuCross(); }
    "int_vcrsp.t"() { this.runVfpuCross(); }

    private runVfpuCross() {
        this.vfpuCross(this.VD, this.VS, this.VT, this.ONE_TWO);
        this.advance_pc();
    }

    vfpuQuaternionMultiply(destination: number, source: number, target: number) {
        const size = VectorSize.Quad, out = getVectorRegs(destination, size);
        const s = getVectorRegs(source, size), t = getVectorRegs(target, size);
        const bits = this.vfpr_i, left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        for (let lane = 0; lane < size; lane++) left[lane] = bits[s[lane]];
        const x = bits[t[0]], y = bits[t[1]], z = bits[t[2]], w = bits[t[3]];
        const sign = 0x80000000;
        const dot = this.config.vfpuDotProduct;
        right[0] = w; right[1] = z; right[2] = y ^ sign; right[3] = x;
        const first = dot(left, right);
        right[0] = z ^ sign; right[1] = w; right[2] = x; right[3] = y;
        const second = dot(left, right);
        right[0] = y; right[1] = x ^ sign; right[2] = w; right[3] = z;
        const third = dot(left, right);
        right[0] = x; right[1] = y; right[2] = z; right[3] = w;
        this.vpfxs.transformValues(left, left, true);
        this.vpfxt.transformValues(right, right, true, 0x000f00ff, 0x000700e4);
        const last = dot(left, right);
        bits[out[0]] = first; bits[out[1]] = second; bits[out[2]] = third;
        this.vpfxd.storeFirstLane(bits, out[3], last, true);
        this.eatPrefixes();
    }

    int_vqmul() { this.vfpuQuaternionMultiply(this.VD, this.VS, this.VT); this.advance_pc(); }

    vfpuMinMax(destination: number, source: number, target: number, size: VectorSize, maximum: boolean) {
        if (this.fastVfpuWithoutPrefixes) {
            const bits = this.vfpr_i;
            if (size === VectorSize.Single) {
                const a = bits[source & 127], b = bits[target & 127];
                const order = vfpuMinMaxKey(a) - vfpuMinMaxKey(b);
                bits[destination & 127] = (maximum ? order > 0 : order < 0) ? a : b;
                return;
            }
            const s = getVectorRegs(source, size), t = getVectorRegs(target, size);
            const out = getVectorRegs(destination, size);
            const result = CpuState.vfpuScratchLeft;
            // Select the original bits (T wins ties) before writing overlapping registers.
            for (let lane = 0; lane < size; lane++) {
                const a = bits[s[lane]], b = bits[t[lane]];
                const order = vfpuMinMaxKey(a) - vfpuMinMaxKey(b);
                result[lane] = (maximum ? order > 0 : order < 0) ? a : b;
            }
            for (let lane = 0; lane < size; lane++) bits[out[lane]] = result[lane];
            this.eatPrefixes();
            return;
        }
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, target, size, this.vpfxt);
        for (let lane = 0; lane < size; lane++) {
            if (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size)) {
                left[lane] = 0;
                continue;
            }
            const order = vfpuMinMaxKey(left[lane]) - vfpuMinMaxKey(right[lane]);
            if (!(maximum ? order > 0 : order < 0)) left[lane] = right[lane];
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    vfpuConstant(destination: number, size: VectorSize, index: number) {
        const values = CpuState.vfpuScratchLeft.fill(VfpuConstants[index]?.value ?? 0);
        this.storeVd_prefixed(getVectorRegs(destination, size), values);
        this.eatPrefixes();
    }

    int_vcst() { this.vfpuConstant(this.VD, this.ONE_TWO, this.IMM5); this.advance_pc(); }

    vfpuHomogeneousDots(destination: number, source: number, target: number) {
        const size = VectorSize.Quad;
        if (this.fastVfpuWithoutPrefixes && this.tryFastMatrixProduct(getVectorRegs(destination, size),
            getMatrixRegs(target, size), getVectorRegs(source, size), size, VectorSize.Triple, 1, true)) return;
        // A prefix applies to the first scalar only. Replaying all four dots
        // also preserves scalar rounding on cancellation and exceptional inputs.
        for (let row = 0; row < 4; row++) this.vfpuDot(destination + 32 * row, source, target + row, size, true);
    }

    vfpuDot(destination: number, source: number, target: number, size: VectorSize, homogeneous: boolean) {
        if (this.fastVfpuWithoutPrefixes) {
            const s = getVectorRegs(source, size), t = getVectorRegs(target, size);
            const values = this.vfpr;
            const count = homogeneous ? size - 1 : size;
            let sum = 0;
            for (let i = 0; i < count; i++) sum += dotOperand(values[s[i]]) * dotOperand(values[t[i]]);
            if (homogeneous) sum += dotOperand(values[t[count]]);
            // Match vfpuDotBitsFast's PSP fallback on cancellation, underflow and non-finite results.
            if (Number.isFinite(sum) && Math.abs(sum) >= minNormalFloat) {
                values[destination] = sum;
                return;
            }
        }
        const lane = size - 1;
        // Vhdp forces the final S lane to constant 1, preserving that lane's abs and negate bits.
        const clear = homogeneous ? 3 << (2 * lane) : 0;
        const force = homogeneous ? (1 << (2 * lane)) | (1 << (12 + lane)) : 0;
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs, clear, force);
        this.readVfpuScratch(right, target, size, this.vpfxt);
        this.vfpuWriteImmediate(destination, this.config.vfpuDotProduct(left, right));
    }

    int_vdot() { this.vfpuDot(this.VD, this.VS, this.VT, this.ONE_TWO, false); this.advance_pc(); }
    int_vhdp() { this.vfpuDot(this.VD, this.VS, this.VT, this.ONE_TWO, true); this.advance_pc(); }

    vfpuDeterminant(destination: number, source: number, target: number, size: VectorSize) {
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, target, size, this.vpfxt, 0x0f, 0x01);
        left[1] ^= 0x80000000;
        this.vfpuWriteImmediate(destination, this.config.vfpuDotProduct(left, right));
    }

    int_vdet() { this.vfpuDeterminant(this.VD, this.VS, this.VT, this.ONE_TWO); this.advance_pc(); }

    vfpuHalfCross(destination: number, source: number, target: number) {
        const size = VectorSize.Triple;
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs, 0x3f, 0x09);
        this.readVfpuScratch(right, target, size, this.vpfxt, 0x3f, 0x12);
        for (let lane = 0; lane < size; lane++) {
            left[lane] = vfpuArithmeticBits(MathFloat.reinterpretIntAsFloat(left[lane]) * MathFloat.reinterpretIntAsFloat(right[lane]));
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    "int_vcrs.t"() { this.vfpuHalfCross(this.VD, this.VS, this.VT); this.advance_pc(); }

    vfpuButterfly(destination: number, source: number, size: VectorSize, wide: boolean) {
        // The narrow form swaps adjacent lanes. The wide form swaps the two halves.
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs, 0, wide ? 0xc0000 : 0xa0000);
        this.readVfpuScratch(right, source, size, this.vpfxt, 0xff, wide ? 0x4e : 0xb1);
        for (let lane = 0; lane < size; lane++) {
            left[lane] = vfpuArithmeticBits(MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(left[lane])) +
                MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(right[lane])));
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    int_vbfy1() { this.vfpuButterfly(this.VD, this.VS, this.ONE_TWO, false); this.advance_pc(); }
    int_vbfy2() { this.vfpuButterfly(this.VD, this.VS, this.ONE_TWO, true); this.advance_pc(); }

    vfpuSaturatedComplement(destination: number, source: number, size: VectorSize) {
        const outputSize = size === VectorSize.Single ? VectorSize.Pair : VectorSize.Quad;
        // S expands to [-x, x, -y, y]. T supplies [1, 0, 1, 0].
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs, 0xf00ff, 0x50050);
        this.readVfpuScratch(right, source, size, this.vpfxt, 0xff, 0xf011);
        for (let lane = 0; lane < outputSize; lane++) {
            left[lane] = vfpuArithmeticBits(MathFloat.sat0(MathFloat.reinterpretIntAsFloat(vfpuFlushDenormal(left[lane])) +
                MathFloat.reinterpretIntAsFloat(right[lane])));
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, outputSize), left, true, false);
        this.eatPrefixes();
    }

    int_vsocp() { this.vfpuSaturatedComplement(this.VD, this.VS, this.ONE_TWO); this.advance_pc(); }

    vfpuSortPairs(destination: number, source: number, size: VectorSize, reverse: boolean, outer: boolean) {
        if (size === VectorSize.Quad && this.fastVfpuWithoutPrefixes) {
            const input = getVectorRegs(source, size), out = getVectorRegs(destination, size);
            const bits = this.vfpr_i, result = CpuState.vfpuScratchLeft;
            // Read both pairs before writing overlapping destinations. On ties
            // both lanes select the first word for VSRT1/2 and the last for VSRT3/4.
            for (let pair = 0; pair < 2; pair++) {
                const first = outer ? pair : pair * 2, last = outer ? 3 - pair : first + 1;
                const a = bits[input[first]], b = bits[input[last]];
                const order = vfpuMinMaxKey(a) - vfpuMinMaxKey(b);
                result[first] = (reverse ? order > 0 : order <= 0) ? a : b;
                result[last] = (reverse ? order < 0 : order >= 0) ? a : b;
            }
            for (let lane = 0; lane < size; lane++) bits[out[lane]] = result[lane];
            this.eatPrefixes();
            return;
        }
        const left = CpuState.vfpuScratchLeft, right = CpuState.vfpuScratchRight;
        this.readVfpuScratch(left, source, size, this.vpfxs);
        this.readVfpuScratch(right, source, size, this.vpfxt, 0xff, outer ? 0x1b : 0xb1);
        for (let lane = 0; lane < size; lane++) {
            const partner = outer ? 3 - lane : lane ^ 1;
            if (partner >= size || this.vpfxs.hasInvalidSwizzle(lane, size)) {
                left[lane] = 0;
                continue;
            }
            const order = vfpuMinMaxKey(left[lane]) - vfpuMinMaxKey(right[lane]);
            const first = lane < partner;
            const maximum = first === reverse;
            if (order === 0 ? maximum : maximum ? order < 0 : order > 0) left[lane] = right[lane];
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), left, true);
        this.eatPrefixes();
    }

    int_vsrt1() { this.vfpuSortPairs(this.VD, this.VS, this.ONE_TWO, false, false); this.advance_pc(); }
    int_vsrt2() { this.vfpuSortPairs(this.VD, this.VS, this.ONE_TWO, false, true); this.advance_pc(); }
    int_vsrt3() { this.vfpuSortPairs(this.VD, this.VS, this.ONE_TWO, true, false); this.advance_pc(); }
    int_vsrt4() { this.vfpuSortPairs(this.VD, this.VS, this.ONE_TWO, true, true); this.advance_pc(); }

    int_vidt() {
        this.initVfpuVector(this.VD, this.ONE_TWO, vfpuIdentityMask(this.VD, this.ONE_TWO));
        this.advance_pc();
    }

    vfpuExponent(destination: number, source: number, size: VectorSize, operation: VfpuExponentOperation, operand: number) {
        const values = CpuState.vfpuScratchLeft;
        this.readVfpuScratch(values, source, size, this.vpfxs);
        const value = values[0];
        const exponent = (value >>> 23) & 255;
        const mantissa = value & 0x7fffff;
        switch (operation) {
            case VfpuExponentOperation.Vsbz:
                if (exponent !== 0 && (exponent !== 255 || mantissa === 0)) values[0] = 0x3f800000 | mantissa;
                break;
            case VfpuExponentOperation.Vlgb:
                if (exponent !== 255) values[0] = MathFloat.reinterpretFloatAsInt(exponent === 0 ? -Infinity : exponent - 127);
                break;
            case VfpuExponentOperation.Vsbn: {
                const right = CpuState.vfpuScratchRight;
                this.readVfpuScratch(right, operand, size, this.vpfxt);
                const target = right[0];
                if (exponent !== 0 && exponent !== 255) values[0] = (value & 0x807fffff) | (((127 + target) & 255) << 23);
                break;
            }
            case VfpuExponentOperation.Vwbn: {
                if (exponent === 0 || exponent === 255) {
                    values[0] = value | (operand << 23);
                } else {
                    const significand = mantissa | 0x800000;
                    const shift = Math.abs(operand - exponent) & 15;
                    const adjusted = operand > exponent ? significand >>> shift : significand << shift;
                    values[0] = (value & 0x80000000) | (operand << 23) | (adjusted & 0x7fffff);
                }
                break;
            }
        }
        if (operation === VfpuExponentOperation.Vlgb || operation === VfpuExponentOperation.Vwbn) {
            for (let lane = 0; lane < size; lane++) {
                if (this.vpfxs.hasInvalidSwizzle(lane, size) || this.vpfxt.hasInvalidSwizzle(lane, size)) values[lane] = 0;
            }
        }
        this.vpfxd.storeTransformedValues(this.vfpr_i, getVectorRegs(destination, size), values, true);
        this.eatPrefixes();
    }

    private interpretVfpuExponent(operation: VfpuExponentOperation, operand = 0) {
        this.vfpuExponent(this.VD, this.VS, this.ONE_TWO, operation, operand);
        this.advance_pc();
    }

    int_vsbz() { this.interpretVfpuExponent(VfpuExponentOperation.Vsbz); }
    int_vlgb() { this.interpretVfpuExponent(VfpuExponentOperation.Vlgb); }
    int_vsbn() { this.interpretVfpuExponent(VfpuExponentOperation.Vsbn, this.VT); }
    int_vwbn() { this.interpretVfpuExponent(VfpuExponentOperation.Vwbn, (this.IDATA >>> 16) & 255); }

    vfpuRotate(destination: number, source: number, size: VectorSize, immediate: number) {
        const sourceRegister = getVectorRegs(source, VectorSize.Single)[0];
        const original = this.vfpr_i[sourceRegister];
        // VROT uses the immediate's sine sign. The cosine ignores the source prefix.
        const sineInput = this.applyVfpuScalarPrefix(original, this.vpfxs, 1 << 16);
        const operation = immediate & 16 ? VfpuTrigOperation.NegativeSine : VfpuTrigOperation.Sine;
        const sine = this.vpfxs.hasInvalidSwizzle(0, 1) ? 0 : vfpuTrigBits(sineInput, operation);
        const cosineLane = immediate & 3;
        const sineLane = (immediate >> 2) & 3;
        const values = CpuState.vfpuScratchLeft.fill(sineLane === cosineLane ? sine : 0);
        if (sineLane < size) values[sineLane] = sine;
        const registers = getVectorRegs(destination, size);
        // An overlapping angle is read again after the sine and zero lanes have been formed.
        const overlap = registers.indexOf(sourceRegister);
        const cosine = vfpuTrigBits(overlap >= 0 ? values[overlap] : original, VfpuTrigOperation.Cosine);
        this.vpfxd.storeTransformedValues(this.vfpr_i, registers, values, true);
        if (cosineLane < size) this.vfpr_i[registers[cosineLane]] = cosine;
        this.eatPrefixes();
    }

    int_vrot() {
        this.vfpuRotate(this.VD, this.VS, this.ONE_TWO, this.IMM5);
        this.advance_pc();
    }

    vfpuPackColors(destination: number, source: number, size: VectorSize, format: number) {
        const pack = format === 1 ? this._vt4444_step : format === 2 ? this._vt5551_step : this._vt5650_step;
        const output = getVectorRegs(destination, size === VectorSize.Single ? VectorSize.Single : VectorSize.Pair);
        // All formats read four colors before writing either packed word.
        if (size === VectorSize.Quad && this.fastVfpuWithoutPrefixes) {
            const s = getVectorRegs(source, size), v = this.vfpr_i;
            const low = pack(v[s[0]], v[s[1]]), high = pack(v[s[2]], v[s[3]]);
            v[output[0]] = low;
            v[output[1]] = high;
            return;
        }
        const input = CpuState.vfpuScratchLeft, result = CpuState.vfpuScratchRight;
        this.readVfpuScratch(input, source, VectorSize.Quad, this.vpfxs);
        result[0] = pack(input[0], input[1]);
        result[1] = pack(input[2], input[3]);
        this.vpfxd.storeTransformedValues(this.vfpr_i, output, result, true);
        this.eatPrefixes();
    }

    private interpretVfpuColors() {
        this.vfpuPackColors(this.VD, this.VS, this.ONE_TWO, (this.IDATA >>> 16) & 3);
        this.advance_pc();
    }

    "int_vt4444.q"() { this.interpretVfpuColors(); }
    "int_vt5551.q"() { this.interpretVfpuColors(); }
    "int_vt5650.q"() { this.interpretVfpuColors(); }

    // BRANCHES

    private delaySlot = DelaySlot.None;
    get inBranchDelaySlot() { return this.delaySlot !== DelaySlot.None; }

    continueWasmDelaySlot(target: number, kind: DelaySlot) {
        if (kind === DelaySlot.Annulled) this.skipLikelySlot();
        else {
            this.nPC = target;
            this.delaySlot = kind;
        }
    }

    int__link() {
        this.RA = this.branchLinkAddress();
    }

    private branchLinkAddress() {
        return this.delaySlot === DelaySlot.Jump ? this.nPC : this.PC + 8;
    }

    int__branchN(cond: boolean, likely = false) {
        const redirected = this.delaySlot === DelaySlot.Branch || this.delaySlot === DelaySlot.Jump;
        if (cond) {
            const target = this.PC + 4 + this.imm16 * 4;
            if (redirected) this.setPC(target);
            else {
                this.jump_pc(target);
                this.delaySlot = DelaySlot.Branch;
            }
        } else if (likely && !redirected) {
            this.skipLikelySlot();
        } else {
            this.advance_pc();
            if (!redirected) this.delaySlot = DelaySlot.FallthroughBranch;
        }
    }

    private skipLikelySlot() {
        const pc = this.PC + 4;
        const word = this.memory.fetchInstruction(pc);
        const opcode = word >>> 26;
        const registerJump = opcode === 0 && ((word & 63) === 8 || (word & 63) === 9);
        this.kernelClock?.advance(1);
        this.setPC(pc + 4);
        // An annulled jump still transfers control with its own delay slot. Its link is discarded.
        if (registerJump || opcode === 2 || opcode === 3) {
            this.nPC = registerJump ? this.getGPR((word >>> 21) & 31) & ~3 :
                (pc & 0xf0000000) | ((word & 0x03ffffff) << 2);
            this.delaySlot = DelaySlot.Jump;
        }
    }

    int__branchN_likely(cond: boolean) { this.int__branchN(cond, true); }

    private jumpTo(target: number) {
        switch (this.delaySlot) {
            case DelaySlot.Branch: this.advance_pc(); break;
            case DelaySlot.Jump: this.setPC(target); break;
            default:
                this.jump_pc(target);
                this.delaySlot = DelaySlot.Jump;
                break;
        }
    }

    int__j(link: boolean) {
        if (link) this.int__link();
        this.jumpTo((this.PC & 0xf0000000) | this.jump_address);
    }

    int__jr(link: boolean) {
        const newAddress = this.RS & ~3;
        if (link) this.RD = this.branchLinkAddress();
        this.jumpTo(newAddress);
    }

    interpretBranchPair(pc: number) {
        this.PC = pc;
        this.nPC = pc + 4;
        this.delaySlot = DelaySlot.None;
        this.jumpCall = null;
        let cycles = 0;
        do {
            this.IDATA = this.fetchCpuInstruction(this.PC);
            const name = 'int_' + Instructions.instance.decodeForExecution(this.IDATA).name;
            const execute = (this as unknown as Record<string, (() => void) | undefined>)[name];
            if (execute) execute.call(this);
            else this.int_unknown(name);
            cycles++;
        } while (this.delaySlot !== DelaySlot.None);
        this.checkCycles(cycles);
    }

    int_beq () { this.int__branchN(this.RS == this.RT) }
    int_bne () { this.int__branchN(this.RS != this.RT) }
    int_bltz() { this.int__branchN(this.RS < 0) }
    int_blez() { this.int__branchN(this.RS <= 0) }
    int_bgtz() { this.int__branchN(this.RS > 0) }
    int_bgez() { this.int__branchN(this.RS >= 0) }

    int_beql () { this.int__branchN_likely(this.RS == this.RT) }
    int_bnel () { this.int__branchN_likely(this.RS != this.RT) }
    int_bltzl() { this.int__branchN_likely(this.RS < 0) }
    int_blezl() { this.int__branchN_likely(this.RS <= 0) }
    int_bgtzl() { this.int__branchN_likely(this.RS > 0) }
    int_bgezl() { this.int__branchN_likely(this.RS >= 0) }

    int_bltzal()  { const taken = this.RS < 0; this.int__link(); this.int__branchN(taken) }
    int_bgezal()  { const taken = this.RS >= 0; this.int__link(); this.int__branchN(taken) }
    int_bltzall() { const taken = this.RS < 0; this.int__link(); this.int__branchN_likely(taken) }
    int_bgezall() { const taken = this.RS >= 0; this.int__link(); this.int__branchN_likely(taken) }

    int_bc1t() { this.int__branchN(this.readFpuBranchCondition(this.PC)) }
    int_bc1f() { this.int__branchN(!this.readFpuBranchCondition(this.PC)) }
    int_bc1tl() { this.int__branchN_likely(this.readFpuBranchCondition(this.PC)) }
    int_bc1fl() { this.int__branchN_likely(!this.readFpuBranchCondition(this.PC)) }
    int_bvt() { this.int__branchN(this.getVfrCc(this.IMM3, this.PC)); }
    int_bvf() { this.int__branchN(!this.getVfrCc(this.IMM3, this.PC)); }
    int_bvtl() { this.int__branchN_likely(this.getVfrCc(this.IMM3, this.PC)); }
    int_bvfl() { this.int__branchN_likely(!this.getVfrCc(this.IMM3, this.PC)); }

    int_mfc1() { this.RT = this.FS_I; this.advance_pc() }
    int_mtc1() { this.FS_I = this.RT; this.advance_pc() }
    int_cfc1() { this._cfc1_impl(this.rd, this.rt); this.advance_pc() }
    int_ctc1() { this._ctc1_impl(this.rd, this.RT); this.advance_pc() }

    int_j() { this.int__j(false) }
    int_jr() { this.int__jr(false) }
    int_jal() { this.int__j(true) }
    int_jalr() { this.int__jr(true) }

    // FPU

    "int_mov.s"() { this.FD_I = this.FS_I; this.advance_pc() }
    "int_add.s"() { this.FD = this.fpuAdd(this.FS, this.FT); this.advance_pc() }
    "int_sub.s"() { this.FD = this.fpuAdd(this.FS, this.FT, true); this.advance_pc() }
    "int_mul.s"() { this.FD = this.fpuMul(this.FS, this.FT); this.advance_pc() }
    "int_div.s"() { this.FD = this.fpuDiv(this.FS, this.FT); this.advance_pc() }
    "int_abs.s"() { this.FD_I = this.FS_I & 0x7fffffff; this.advance_pc() }
    "int_sqrt.s"() { this.FD = this.fpuSqrt(this.FS); this.advance_pc() }
    "int_neg.s"() { this.FD_I = this.FS_I ^ 0x80000000; this.advance_pc() }

    "int_trunc.w.s"() { this.FD_I = this.fpuFloatToInt(this.FS, 1); this.advance_pc() }
    "int_round.w.s"() { this.FD_I = this.fpuFloatToInt(this.FS, 0); this.advance_pc() }
    "int_ceil.w.s"() { this.FD_I = this.fpuFloatToInt(this.FS, 2); this.advance_pc() }
    "int_floor.w.s"() { this.FD_I = this.fpuFloatToInt(this.FS, 3); this.advance_pc() }

    "int_cvt.s.w"() { this.FD = this.fpuIntToFloat(this.FS_I); this.advance_pc() }
    "int_cvt.w.s"() { this.FD_I = this.fpuFloatToInt(this.FS); this.advance_pc() }

    "int_c.f.s"() { return this.int__comp(0, 0) }
    "int_c.un.s"() { return this.int__comp(1, 0) }
    "int_c.eq.s"() { return this.int__comp(2, 0) }
    "int_c.ueq.s"() { return this.int__comp(3, 0) }
    "int_c.olt.s"() { return this.int__comp(4, 0) }
    "int_c.ult.s"() { return this.int__comp(5, 0) }
    "int_c.ole.s"() { return this.int__comp(6, 0) }
    "int_c.ule.s"() { return this.int__comp(7, 0) }

    "int_c.sf.s"() { return this.int__comp(0, 1) }
    "int_c.ngle.s"() { return this.int__comp(1, 1) }
    "int_c.seq.s"() { return this.int__comp(2, 1) }
    "int_c.ngl.s"() { return this.int__comp(3, 1) }
    "int_c.lt.s"() { return this.int__comp(4, 1) }
    "int_c.nge.s"() { return this.int__comp(5, 1) }
    "int_c.le.s"() { return this.int__comp(6, 1) }
    "int_c.ngt.s"() { return this.int__comp(7, 1) }

    int__comp(condition: number, _signalling: number) {
        this.compareFpu(this.FS, this.FT, condition, this.PC);
        this.advance_pc()
    }
}

const ast = new MipsAstBuilder();

export interface InstructionUsage {
	name: string;
	count: number;
}

class PspInstructionStm extends ANodeStm {
	public PC: number;
	constructor(public di: DecodedInstruction, public code: ANodeStm) {
		super();
		this.PC = di.PC;
	}

	toJs() {
		return `${this.code.toJs()} /* ${this.di.type.name} */`;
		//return "/*" + addressToHex(this.PC) + "*/ /* " + StringUtils.padLeft(this.di.type.name, ' ', 6) + " */  " + this.code.toJs();
	}
	optimize() { return new PspInstructionStm(this.di, this.code.optimize()); }
}

export interface FunctionInfo {
    start: number;
    max: number; // Last instruction, including any delay slot.
    labels: NumberDictionary<boolean>;
    instructions: DecodedInstruction[];
}

type ICpuFunction = (state: CpuState, clock: KernelClock | undefined) => void;
type IFunctionGenerator = (address: number, level: number) => ICpuFunction;

interface CompiledRegion {
    end: number;
    words: Int32Array;
    loops?: readonly WasmLoop[];
}

export class InvalidatableCpuFunction {
    // All incoming links share this entry, even when its code is replaced.
    run: ICpuFunction = this.compile;
    revision = 0;

    public constructor(public PC: number, private generator: IFunctionGenerator) { }
    public invalidate() { this.run = this.compile; this.revision++; }

    private compile(state: CpuState, clock: KernelClock | undefined) {
        const func = this.run = this.generator(this.PC, 0);
        func(state, clock);
    }

    public execute(state: CpuState, clock = state.kernelClock): void {
        this.run(state, clock);
    }
}

export class InstructionCache {
    guestDebugger?: import('./guest_debugger').GuestDebugger;
	private static readonly maxQueuedWasmCalls = 64;
	private static readonly wasmCallsPerBatch = 4;
	functionGenerator: FunctionGenerator;
	private cache: NumberDictionary<InvalidatableCpuFunction> = {};
    private readonly recent = new Array<InvalidatableCpuFunction | undefined>(4096);
    private readonly compiledRegions = new Map<number, CompiledRegion>();
    private readonly compiledRegionAliases = new Set<number>();
    private readonly pendingWasmCalls = new Set<number>();
	private createBind: IFunctionGenerator;
    private wasmLoops = new Map<number, WasmLoop>();
    blocks?: WasmBlockCache;
    private blockMode?: 'hybrid' | 'wasm-shared' | 'wasm-bus';
    observesFetches = false;

	constructor(public memory: Memory, public syscallManager: SyscallManager, private config?: CpuConfig) {
		this.functionGenerator = new FunctionGenerator(memory, syscallManager, this);
		this.createBind = this.create.bind(this);
	}

    invalidateAll() {
        this.blocks?.invalidate();
        this.wasmLoops.clear();
        this.compiledRegions.clear();
        this.compiledRegionAliases.clear();
        this.pendingWasmCalls.clear();
        for (const pc in this.cache) this.cache[pc].invalidate();
    }

    invalidateGuestAll() {
        this.memory.instructionCacheTags?.invalidateAll();
        this.invalidateAll();
    }

    syncFetchObservation() {
        const observes = this.memory.instructionCacheTags?.observed ?? false;
        if (this.observesFetches === observes) return;
        this.observesFetches = observes;
        this.invalidateAll();
        this.blocks = undefined;
        this.blockMode = undefined;
    }

    invalidateLine(address: number) {
        const low = address & Memory.MASK & ~63;
        const high = low + 64;
        // Generated regions are contiguous and bounded. Include earlier
        // entries with a tail or branch delay slot in the invalidated line.
        const first = Math.max(0, low - (FunctionGenerator.maxInstructions - 1) * 4);
        this.invalidateLineEntries(first, low, high);
        for (const alias of this.compiledRegionAliases) this.invalidateLineEntries(first + alias, low + alias, high + alias);
    }

    private invalidateLineEntries(first: number, low: number, high: number) {
        for (let start = first; start < high; start += 4) {
            if (this.wasmLoops.size) {
                const loop = this.wasmLoops.get(start);
                if (loop && loop.end > low) this.wasmLoops.delete(start);
            }
            const region = this.compiledRegions.get(start);
            if (!region || region.end <= low) continue;
            this.blocks?.invalidateRegion(start, region.end);
            this.cache[start]?.invalidate();
            this.compiledRegions.delete(start);
        }
    }

    invalidateRange(from: number, to: number) {
        const size = to - from;
        if (size <= 0) return;
        // A write changes the backing code for every executable alias.
        const low = from & Memory.MASK;
        const high = low + size;
        const wrappedEnd = high - (Memory.MASK + 1);
        const overlaps = (start: number, end: number) => {
            const physical = start & Memory.MASK;
            return (physical < high && physical + (end - start) > low) || physical < wrappedEnd;
        };
        const removed = this.blocks && new Set<number>();
        for (const [start, loop] of this.wasmLoops) {
            if (overlaps(start, loop.end)) this.wasmLoops.delete(start);
        }
        for (const [start, region] of this.compiledRegions) {
            if (overlaps(start, region.end)) {
                removed?.add(start);
                this.cache[start]?.invalidate();
                this.compiledRegions.delete(start);
            }
        }
        if (removed?.size) this.blocks?.invalidate(removed);
    }

    invalidateGuestRange(address: number, size: number) {
        this.memory.instructionCacheTags?.invalidateRange(address, size);
        this.invalidateRange(address, address + size);
        // Games can replace a much larger overlay and only flush the first
        // 16 KiB. Compiled blocks survive beyond the PSP I-cache capacity.
        if (size >= 0x4000) this.invalidateChangedCode();
    }

    invalidateChangedCode() {
        // Existing wrappers retain their verified loops. New wrappers will
        // compile loops from the current instruction bytes.
        this.wasmLoops.clear();
        this.pendingWasmCalls.clear();
        const removed = this.blocks && new Set<number>();
        for (const [start, region] of this.compiledRegions) {
            const matches = region.words.every((word, index) => this.memory.fetchInstruction(start + index * 4) === word);
            if (!matches || region.loops?.some(loop => !loop.matchesCode(this.memory))) {
                removed?.add(start);
                this.cache[start]?.invalidate();
                this.compiledRegions.delete(start);
            }
        }
        if (removed?.size) this.blocks?.invalidate(removed);
    }

    isCompiled(pc: number) {
        return this.compiledRegions.has(pc);
    }

    getWasmLoop(address: number, info: FunctionInfo) {
        if (this.config?.backend !== 'wasm' || this.blocks || this.observesFetches || typeof WebAssembly === 'undefined') return undefined;
        const cached = this.wasmLoops.get(address);
        if (cached) {
            if (cached.end - 4 > info.max) return undefined;
            for (let pc = address + 4; pc < cached.end; pc += 4) {
                if (info.labels[pc]) return undefined;
            }
            return cached;
        }
        const loop = compileWasmLoop(this.memory, address, info.max, info.labels, this.config.compilation);
        if (loop) this.wasmLoops.set(address, loop);
        return loop;
    }

    prepareWasmBlocks() {
        const {config, memory} = this;
        if (!config || config.interpreted || typeof WebAssembly === 'undefined') return;
        const sharedRam = workerWasmMemory(memory);
        const explicitWasm = config.backend === 'wasm';
        const usesBus = explicitWasm && (!sharedRam || config.vfpuPrecision !== 'fast' || !memory.coherentRam);
        const mode = usesBus ? 'wasm-bus' : explicitWasm ? 'wasm-shared' : 'hybrid';
        if (this.blockMode === mode) return this.blocks;
        // JavaScript can have recorded regions without creating a Wasm cache.
        if (this.blockMode !== undefined || this.compiledRegions.size) {
            this.invalidateAll();
            this.blocks = undefined;
        }
        this.blockMode = mode;
        const ram = usesBus ? memory.wasmLayout?.memory : sharedRam;
        const onIdle = (blocks: WasmBlockCache) => this.prepareWasmCalls(blocks);
        try {
            if (ram) {
                this.blocks = new WasmBlockCache(memory, ram, explicitWasm, config.compileWasmRegions, onIdle, undefined, this.observesFetches);
            } else if (usesBus) {
                this.blocks = WasmBlockCache.createWithMemoryBus(memory, config.compileWasmRegions, onIdle, this.observesFetches);
            }
        } catch {
            config.compilation.wasmFailures++;
        }
        if (this.blocks) this.blocks.onCompilationDisabled = () => { config.compilation.wasmFailures++; };
        return this.blocks;
    }

    prepareWasmRegion(address: number, blocks: WasmBlockCache) {
        if (!blocks.canCompile) return address + 4;
        this.pendingWasmCalls.delete(address);
        const owner = blocks.usesCompilerWorker ? blocks.visitPendingRegion(address) : undefined;
        const cached = this.compiledRegions.get(address);
        if (cached) return cached.end;
        if (owner !== undefined) {
            const region = this.compiledRegions.get(owner);
            // This entry already has a compiler request. Interpret live words
            // within the existing extent until that reservation is resolved.
            if (region) return region.end;
        }
        const info = this.functionGenerator.getFunctionInfo(address, 0, true);
        blocks.add(info, this.trackRegion(info));
        if (blocks.usesCompilerWorker) {
            const start = Memory.MAIN_OFFSET, end = start + this.memory.mainRamSize;
            for (const instruction of info.instructions) {
                if (this.pendingWasmCalls.size >= InstructionCache.maxQueuedWasmCalls) break;
                if (instruction.type.name !== 'jal') continue;
                const target = instruction.targetAddress;
                const physical = target & Memory.MASK;
                if (physical >= start && physical < end && !this.compiledRegions.has(target) && !blocks.hasPendingOrCompiledEntry(target)) {
                    this.pendingWasmCalls.add(target);
                }
            }
        }
        return info.max + 4;
    }

    prepareWasmResume(batches: readonly WasmCompileRegion[][], signal: AbortSignal) {
        const blocks = this.prepareWasmBlocks();
        if (!blocks || signal.aborted) return;
        const instructions = Instructions.instance;
        const vmov = instructions.findByName('vmov');
        const prefixes = ['vpfxs', 'vpfxt', 'vpfxd'].map(name => instructions.findByName(name));
        const moves = new Map<number, number>();
        const compareNops = new Map<number, boolean>();
        const endsInCompare = (words: Int32Array) => isScalarFpuCompare(words[words.length - 1]) &&
            (words.length === 1 || !instructions.decodeForExecution(words[words.length - 2]).hasDelayedBranch);
        for (const batch of batches) for (const {start, words} of batch) {
            if (words.length && vmov.match(words[0])) moves.set(start, words[0]);
            if (endsInCompare(words)) compareNops.set(start + words.length * 4, false);
        }
        // Earlier profiles can end before the no-op but include it in another
        // region. Use the recorded word and validate it with the restored code.
        if (compareNops.size) {
            for (const batch of batches) for (const {start, words} of batch) {
                for (let i = 0; i < words.length; i++) {
                    const pc = start + i * 4;
                    if (words[i] === 0 && compareNops.has(pc)) compareNops.set(pc, true);
                }
            }
        }
        const regions = batches.map(batch => batch.map(region => {
            const {start, words} = region;
            if (words.length >= FunctionGenerator.maxInstructions) return region;
            const end = start + words.length * 4;
            const move = moves.get(end);
            let tail: number | undefined;
            if (compareNops.get(end) && endsInCompare(words)) tail = 0;
            else if (move !== undefined && prefixes.some(prefix => prefix.match(words[words.length - 1]))) tail = move;
            if (tail === undefined) return region;
            const extended = new Int32Array(words.length + 1);
            extended.set(words);
            extended[words.length] = tail;
            return {...region, words: extended};
        }));
        return blocks.prepareResume(regions, () => !signal.aborted && this.blocks === blocks, ({start, words}) => {
            const end = start + words.length * 4;
            const previous = this.compiledRegions.get(start);
            if (!previous || previous.end < end) this.rememberCompiledRegion(start, {end, words, loops: previous?.loops});
        }, signal);
    }

    getWasmResumeRegion(start: number, blocks: WasmBlockCache): WasmCompileRegion | undefined {
        if (this.blocks !== blocks) return;
        const region = this.compiledRegions.get(start);
        if (!region) return;
        const entries = blocks.installedRegionEntries(start, region.end);
        if (entries.length) return {start, words: region.words, entries};
    }

    private prepareWasmCalls(blocks: WasmBlockCache) {
        if (this.blocks !== blocks) return;
        const deadline = performance.now() + 1;
        let attempted = 0;
        for (const target of this.pendingWasmCalls) {
            this.pendingWasmCalls.delete(target);
            if (this.compiledRegions.has(target) || blocks.hasPendingOrCompiledEntry(target)) continue;
            try {
                // A direct call may be unreachable. Decode live code once
                // and leave speculative decode errors to real execution.
                const info = this.functionGenerator.getFunctionInfo(target, 0, true);
                blocks.add(info, this.trackRegion(info));
            } catch {
                // Speculation must not interrupt guest execution.
            }
            if (++attempted >= InstructionCache.wasmCallsPerBatch || performance.now() >= deadline) break;
        }
    }

    private trackRegion(info: FunctionInfo, loops?: readonly WasmLoop[]) {
        const words = Int32Array.from(info.instructions, entry => entry.instruction.IDATA);
        this.rememberCompiledRegion(info.start, {
            end: info.max + 4,
            words,
            loops,
        });
        return words;
    }

    private rememberCompiledRegion(start: number, region: CompiledRegion) {
        const alias = (start & ~Memory.MASK) >>> 0;
        if (alias) this.compiledRegionAliases.add(alias);
        this.compiledRegions.set(start, region);
    }

    private create(address: number, level: number): ICpuFunction {
        const start = performance.now();
        const blocks = workerWasmMemory(this.memory) ? this.prepareWasmBlocks() : undefined;
        const result = this.functionGenerator.create(address, level);
        blocks?.add(result.info);
        this.trackRegion(result.info, result.code.loops);
        if (DEBUG_FUNCGEN) {
            console.log(result.info);
            console.log(result.code.code.toString(), result.code.args);
        }
        this.config?.compilation.javascript.record(performance.now() - start);
        return result.func;
    }

	getFunction(address: number, level:number): InvalidatableCpuFunction {
		address &= Memory.MASK;
		const slot = (address >>> 2) & (this.recent.length - 1);
		const recent = this.recent[slot];
		if (recent?.PC === address) return recent;
		const compiled = this.cache[address] ??= new InvalidatableCpuFunction(address, this.createBind);
		this.recent[slot] = compiled;
		return compiled;
	}
}

class FunctionGeneratorResult {
	constructor(public func: ICpuFunction, public code: FunctionCode, public info: FunctionInfo) { }
}

class FunctionCode {
	constructor(public code: string | ICpuFunction, public args: any, public loops?: readonly WasmLoop[]) { }
}

export class FunctionGenerator {
	private instructions: Instructions = Instructions.instance;
	private instructionAst = new InstructionAst();
	//private instructionGenerartorsByName = <StringDictionary<Function>>{ };
	private instructionUsageCount: StringDictionary<number> = {};

    // Bound the cost of a cold entry, including a resume at an interior PC.
    private static readonly scanInstructions = 128;
    static readonly maxInstructions = FunctionGenerator.scanInstructions + 1;
    private static readonly maxBackEdges = 2;

	constructor(public memory: Memory, public syscallManager: SyscallManager, public instructionCache: InstructionCache) {
	}

	getInstructionUsageCount(): InstructionUsage[] {
        const items: InstructionUsage[] = [];
        for (const key in this.instructionUsageCount) {
            const value = this.instructionUsageCount[key];
            items.push({ name: key, count: value });
		}
		items.sort((a, b) => compareNumbers(a.count, b.count)).reverse();
		return items;
	}

	private decodeInstruction(address: number) {
        const instruction = Instruction.fromMemoryAndPC(this.memory, address);
        const instructionType = this.instructions.decodeForExecution(instruction.IDATA);
        return new DecodedInstruction(instruction, instructionType);
	}

	private generatePspInstruction(di: DecodedInstruction, next?: DecodedInstruction): PspInstructionStm {
        if (di.type === reservedInstruction) return this.generateReservedInstruction(di, false);
        // Only a COP1 branch at PC + 4 can observe the old condition. If the
        // next straight-line instruction consumes that slot, no hazard survives.
        if (next && next.type !== reservedInstruction && !next.type.hasDelayedBranch && !next.type.isSyscall && !next.type.isBreak && next.type.name !== 'eret') {
            const name = di.type.name;
            const op = name === 'c.eq.s' ? '===' : name === 'c.lt.s' || name === 'c.olt.s' ? '<' :
                name === 'c.le.s' || name === 'c.ole.s' ? '<=' : undefined;
            if (op) {
                const {fs, ft} = di.instruction;
                const compare = ast.binop(ast.fpr(fs), op, ast.fpr(ft));
                return new PspInstructionStm(di, ast.stm(ast.assign(ast.raw('state.fcr31_cc'), compare)));
            }
        }
		return new PspInstructionStm(di, this.generateInstructionAstNode(di));
	}

    private generateReservedInstruction(di: DecodedInstruction, inDelaySlot: boolean) {
        return new PspInstructionStm(di, ast.raw(`return state.${CpuStateFields.reservedInstruction}(${di.PC}, ${di.instruction.IDATA}, ${inDelaySlot});`));
    }

	private generateInstructionAstNode(di: DecodedInstruction): ANodeStm {
        const instruction = di.instruction;
        const instructionType = di.type;
        const func: Function = (<any>this.instructionAst)[instructionType.name];
        if (func === undefined) throw (sprintf("Not implemented '%s' at 0x%08X", instructionType, di.instruction.PC));
		return func.call(this.instructionAst, instruction, di);
	}

	create(address: number, level:number): FunctionGeneratorResult {
		return this.getFunction(this.getFunctionInfo(address, level), level);
	}

	getFunction(info: FunctionInfo, level:number): FunctionGeneratorResult {
        const start = performance.now();
        const code = this.getFunctionCode(info, level);
        try {
            const startHex = addressToHex(info.start);
            const func = typeof code.code === 'function' ? code.code :
                new Function('args', 'state', 'clock', `"use strict"; ${code.code}`).bind(undefined, code.args) as ICpuFunction;
            Object.defineProperty(func, 'name', {value: `func_${startHex}`, configurable: true});
            const result = new FunctionGeneratorResult(func, code, info);
            const elapsed = performance.now() - start;
            if (elapsed >= 20) {
                console.warn(`generated function ${startHex}-${addressToHex(info.max)} in ${elapsed.toFixed(2)} ms (${info.instructions.length} instructions)`);
            }
			return result;
		} catch (e) {
			console.info('code:\n', code.code);
			console.info('args:\n', code.args);
			console.error(e);
			throw (e);
		}
	}
	
    getFunctionInfo(address: number, level: number, keepWasmTail = false): FunctionInfo {
        if (address === 0) throw new ProgramExitException("Trying to execute 0x00000000");
        const instructions: DecodedInstruction[] = [];
        const labels: NumberDictionary<boolean> = {[address]: true};
        if (address === CpuSpecialAddresses.EXIT_THREAD || address === CpuSpecialAddresses.EXIT_INTERRUPT ||
            address === CpuSpecialAddresses.EXIT_CALLBACK || address === CpuSpecialAddresses.EXIT_EXTENDED_STACK) {
            return {start: address, max: address, labels, instructions};
        }

        // Follow fallthrough and adjacent, reachable block entries. Never
        // compile the gap to a distant target.
        const branches: DecodedInstruction[] = [];
        const limit = address + FunctionGenerator.scanInstructions * 4;
        let backEdges = 0;
        let continuation: number | undefined;
        let pc = address;
        while (pc < limit) {
            // Prefer a handoff to an existing entry, but keep looking for a
            // loop across it. A timer can resume right at the loop's branch.
            if (continuation === undefined && pc !== address && this.instructionCache.isCompiled(pc)) continuation = pc;
            const di = this.decodeInstruction(pc);
            const type = di.type;
            if (type.hasDelayedBranch && pc + 4 >= limit) break;
            instructions.push(di);
            pc += 4;
            if (type === reservedInstruction || type.isBreak || type.name === 'eret' || type.isSyscall) break;
            if (!type.hasDelayedBranch) continue;

            // Always keep both words of a delay pair in the same region.
            const slot = this.decodeInstruction(pc);
            instructions.push(slot);
            pc += 4;
            if (slot.type.hasDelayedBranch) break;
            if (type.isJumpNoLink && type.isRegister) {
                // A forward conditional branch can jump over the return to a
                // block that rejoins the same loop.
                if (!branches.some(branch => branch.targetAddress === pc)) break;
                continue;
            }

            // Keep short direct calls and their fallthrough together. Imports
            // often suspend in a JR RA delay slot and resume at a new entry.
            if (type.isCall) {
                const target = di.targetAddress;
                const physical = target & Memory.MASK;
                if (type.name !== 'jal' || slot.type.isSyscall || instructions.length > FunctionGenerator.scanInstructions / 2 ||
                    physical < Memory.MAIN_OFFSET || physical >= Memory.MAIN_OFFSET + this.memory.mainRamSize ||
                    this.memory.fetchInstruction(target) === 0x03e00008) {
                    continuation ??= pc;
                }
                continue;
            }
            branches.push(di);
            const target = di.targetAddress;
            if (target >= address && target <= di.PC) {
                if (continuation !== undefined && target < continuation) continuation = undefined;
                backEdges++;
            }
            if (backEdges >= FunctionGenerator.maxBackEdges) break;
            // An earlier conditional can enter the instruction immediately
            // after this jump, including a loop tail that returns to our entry.
            if (di.isUnconditional && !branches.some(branch => branch.targetAddress === pc)) break;
        }

        if (continuation !== undefined) {
            let count = (continuation - address) / 4;
            if (keepWasmTail && isVfpuPrefixInstruction(instructions[count - 1].type.name)) {
                // Include one consumer even if it already has an entry. Wasm
                // can fold the prefix and hand off after the consumer.
                const end = Math.min(count + 2, instructions.length);
                let next = count;
                while (next < end && isVfpuPrefixInstruction(instructions[next].type.name)) next++;
                const consumer = instructions[next];
                if (consumer && !consumer.type.isLikely && !isVfpuPrefixInstruction(consumer.type.name)) {
                    count = next + (consumer.type.hasDelayedBranch ? 2 : 1);
                }
            }
            instructions.length = count;
            pc = address + count * 4;
        }
        if (keepWasmTail && instructions[instructions.length - 1]?.isScalarFpuCompare &&
            !instructions[instructions.length - 2]?.type.hasDelayedBranch && this.memory.isValidAddress(pc)) {
            // A no-op consumes the scalar compare hazard. Keep it with the
            // compare when a region limit or an existing entry splits the pair.
            const next = this.decodeInstruction(pc);
            if (!next.instruction.IDATA) {
                instructions.push(next);
                pc += 4;
            }
        }
        // A direct target can be a delay slot. Only a nested branch at
        // the end needs its own region to fetch its missing delay slot.
        const labelEnd = instructions[instructions.length - 1].type.hasDelayedBranch ? pc - 4 : pc;
        for (const branch of branches) {
            const target = branch.targetAddress;
            if (branch.PC < pc && target >= address && target < labelEnd) labels[target] = true;
        }
        return {start: address, max: pc - 4, labels, instructions};
    }

	getFunctionCode(info: FunctionInfo, level:number): FunctionCode {
        const instructions = info.instructions;
        if (instructions.length === 2 && instructions[0].type.name === 'jr' && instructions[1].type.isSyscall) {
            const syscallId = instructions[1].instruction.vsyscall;
            const register = instructions[0].instruction.rs;
            const args = DEBUG_FUNCGEN && {register, syscallId, name: this.syscallManager.getName(syscallId)};
            const fetchPc = this.instructionCache.observesFetches ? info.start : undefined;
            return new FunctionCode(CpuState.createSyscallStub(register, syscallId, fetchPc), args);
        }

        const args: any = {};
        // Ordinary entries already check the guest clock at their first label.
        const checkEntry = 'state.checkCycles(0);';
        if (info.start == CpuSpecialAddresses.EXIT_THREAD) return new FunctionCode(`${checkEntry} state.throwCpuBreakException();`, args);
        if (info.start == CpuSpecialAddresses.EXIT_INTERRUPT) return new FunctionCode(`${checkEntry} state.throwInterruptBreakException();`, args);
        if (info.start == CpuSpecialAddresses.EXIT_CALLBACK) return new FunctionCode(`${checkEntry} state.returnFromCallback();`, args);
        if (info.start == CpuSpecialAddresses.EXIT_EXTENDED_STACK) return new FunctionCode(`${checkEntry} state.thread.returnFromExtendedStack();`, args);

        const state_PC = `state.${CpuStateFields.PC}`
        const state_RA = `state.${CpuStateFields.RA}`
        const state_jumpCall = `state.${CpuStateFields.jumpCall}`

        const func = ast.func(
            info.start,
            ast.raw_stm(`let BRANCHPC = 0, BRANCHFLAG = false, expectedRA = 0, wordAddress = 0;
                const memory = state.memory, s32 = memory.s32, gpr = state.gpr, gpr_f = state.gpr_f;
                const fpr = state.fpr, fpr_i = state.fpr_i, vfpr = state.vfpr, vfpr_i = state.vfpr_i;
                const countHostCycles = !state.insideInterrupt && state.executionDeadline !== Infinity;`),
            ast.raw_stm(`${state_jumpCall} = null; return;`),
            []
        );

        const labels: NumberDictionary<ANodeStmLabel> = {};
        for (let labelPC in info.labels) labels[labelPC] = ast.label(<number><any>labelPC);

        let loops: WasmLoop[] | undefined;

		let cycles = 0;
        const observesFetches = this.instructionCache.observesFetches;
        const observeFetch = (pc: number) => ast.raw(`state.observeInstructionFetch(${pc});`);

		function createCycles(PC: number, afterCheck = 0) {
			const out = ast.raw(`${state_PC} = ${addressToHex(PC)}; state.checkCompiledCycles(clock, ${cycles}, countHostCycles, ${afterCheck});`);
			cycles = 0;
			return out;
		}

        function checkFallthrough(pc: number, next: DecodedInstruction | undefined) {
            // Labels, branches and system calls already check the clock on entry.
            if (!labels[pc] && !next?.type.hasDelayedBranch && !next?.type.isSyscall && next?.type.name !== 'eret') {
                func.add(createCycles(pc));
            }
        }

		for (let PC = info.start; PC <= info.max; PC += 4) {
            const di = instructions[(PC - info.start) / 4];
            const type = di.type;
            if (labels[PC]) {
                this.instructionAst.forgetPrefixes();
                if (cycles) func.add(createCycles(PC));
                func.add(labels[PC]);
                const loop = this.instructionCache.getWasmLoop(PC, info);
                // Branches and ERET include the entry poll in their own check.
                if (loop || (!type.hasDelayedBranch && type.name !== 'eret')) func.add(createCycles(PC));
                if (loop) {
                    const argument = `wasmLoop_${PC.toString(16)}`;
                    args[argument] = loop;
                    (loops ??= []).push(loop);
                    func.add(ast.raw(`args.${argument}.execute(state);`));
                    PC = loop.end - 4;
                    continue;
                }
            }
            const ins = this.generatePspInstruction(di, labels[PC + 4] ? undefined : instructions[(PC - info.start) / 4 + 1]);
            let delayedSlotInstruction: PspInstructionStm;

			if (type.name == 'syscall') {
				if (!labels[PC]) func.add(createCycles(PC));
				func.add(ast.raw(`${state_PC} = ${PC + 4};`));
                this.instructionAst.forgetPrefixes();
			}

            if (type === reservedInstruction || type.name === 'eret' || type.name === 'break') {
                func.add(createCycles(PC, 1));
                if (observesFetches) func.add(observeFetch(PC));
                func.add(ins);
            } else if (!type.hasDelayedBranch) {
				if (di.accessesCpuCounter && !labels[PC]) func.add(createCycles(PC));
				if (type.name !== 'syscall') cycles++;
                if (observesFetches) func.add(observeFetch(PC));
				func.add(ins);
			} else {
                const di2 = instructions[(PC - info.start) / 4 + 1];
                const timedSlot = di2.accessesCpuCounter;
                func.add(createCycles(PC, di2.type.hasDelayedBranch ? 0 : timedSlot ? 1 : 2));
                if (di2.type.hasDelayedBranch) {
                    func.add(ast.raw(`state.interpretBranchPair(${PC}); return;`));
                    this.instructionAst.forgetPrefixes();
                    PC += 4;
                    continue;
                }
                if (observesFetches) func.add(observeFetch(PC));
                delayedSlotInstruction = di2.type === reservedInstruction ? this.generateReservedInstruction(di2, true) : di2.type.name === 'break'
                    ? new PspInstructionStm(di2, ast.raw(`return state.${CpuStateFields.break}(${di2.PC}, true);`))
                    : this.generatePspInstruction(di2);
                if (observesFetches) delayedSlotInstruction = new PspInstructionStm(di2,
                    ast.stms([observeFetch(di2.PC), delayedSlotInstruction.code]));
                let isLikely = di.type.isLikely;
                const delay = di.type.isLikely ? ast._if(ast.branchflag(), delayedSlotInstruction) : delayedSlotInstruction;
                const delayedCode = timedSlot ? ast.stms([delay, ast.raw('clock?.advance(1);')]) : ast.stm(delay);

                const targetAddress = di.targetAddress & Memory.MASK;
                const nextAddress = (PC + 8) & Memory.MASK;
                const targetAddressHex = addressToHex(targetAddress);
                const nextAddressHex = addressToHex(nextAddress);

                if (type.name == 'jal' || type.name == 'j') {
                    const cachefuncName = `cache_${addressToHex(targetAddress)}`;
                    args[cachefuncName] = this.instructionCache.getFunction(targetAddress, level + 1);
                    func.add(ast.raw(`${state_PC} = ${targetAddressHex};`));
                    if (type.name == 'j') {
                        func.add(delayedCode);
                        if (labels[targetAddress]) {
                            func.add(ast.sjump(ast.raw('true'), targetAddress));
                        } else {
                            func.add(ast.raw(`${state_jumpCall} = args.${cachefuncName};`));
                            func.add(ast._return());
                        }
                    } else {
                        func.add(ast.raw(`expectedRA = ${state_RA} = ${nextAddressHex};`));
                        func.add(delayedCode);
                        func.add(ast.raw(`args.${cachefuncName}.run(state, clock);`));
                        func.add(ast.raw(`while (${state_PC} !== expectedRA && ${state_jumpCall} !== null) ${state_jumpCall}.run(state, clock);`));
                        const next = instructions[(PC - info.start) / 4 + 2];
                        if (next) {
                            // A callee can replace the code we were about to run.
                            const caller = args.caller ??= this.instructionCache.getFunction(info.start, level);
                            func.add(ast.raw(`if (${state_PC} !== expectedRA || args.caller.revision !== ${caller.revision}) break loop_label;`));
                            checkFallthrough(nextAddress, next);
                        } else {
                            func.add(ast.raw(`if (${state_PC} !== expectedRA) break loop_label;`));
                        }
                    }
				} else if (type.isJal) { // jalr, bgezal...
					const cachefuncName = `cachefunc_${addressToHex(PC)}`; args[cachefuncName] = null;
                    const cacheaddrName = `cacheaddr_${addressToHex(PC)}`; args[cacheaddrName] = -1;
					func.add(ins);
					func.add(delayedCode);
					func.add(ast.raw('if (BRANCHFLAG) {'));
                    if (observesFetches && type.isRegister) {
                        func.add(ast.raw(`if (BRANCHPC & ${~Memory.MASK}) { ${state_PC} = BRANCHPC; ${state_jumpCall} = null; return; }`));
                    }
					func.add(ast.raw(`${state_PC} = ${type.isRegister ? `BRANCHPC & ${Memory.MASK}` : targetAddressHex};`));
					func.add(ast.raw(`expectedRA = ${nextAddressHex};`));
					func.add(ast.raw(`if (args.${cacheaddrName} != ${state_PC}) args.${cachefuncName} = state.${CpuStateFields.getFunction}(args.${cacheaddrName} = ${state_PC});`));
					func.add(ast.raw(`args.${cachefuncName}.run(state, clock);`));
					func.add(ast.raw(`while ((${state_PC} != expectedRA) && (${state_jumpCall} != null)) ${state_jumpCall}.run(state, clock);`));
					func.add(ast.raw(`if (${state_PC} != expectedRA) { ${state_jumpCall} = null; return; }`));
					func.add(ast.raw(`} else { ${state_PC} = ${nextAddressHex}; }`));
				} else if (type.isJumpNoLink) {
					//func.add(ast.raw('state.jumpCall = state.getFunction(state.PC = BRANCHPC);'));
					if (type.name == 'jr') {
						func.add(ins);
						func.add(ast.raw(`${state_PC} = BRANCHPC;`));
						func.add(ast.raw(`${state_jumpCall} = null;`));
						func.add(delayedCode);
						func.add(ast._return());
					} else if (type.name == 'j') {
						func.add(ins);
						func.add(delayedCode);
						func.add(ast.raw(`${state_jumpCall} = state.${CpuStateFields.getFunction}(${state_PC} = BRANCHPC);`));
						func.add(ast._return());
					} else {
						debugger;
						throw new Error("Unexpected!");
					}
				} else { // branch
					if (type.isFixedAddressJump && labels[targetAddress]) {
						let bf:BranchFlagStm = <any>((<PspInstructionStm>ins).code);
						//console.log(ins);
						//console.log(bf.cond);
						
						if (isLikely) {
							func.add(ast.sjump(bf.cond, targetAddress, delayedSlotInstruction));
						} else {
							func.add(ins);
							func.add(delayedCode);
							func.add(ast.sjump(ast.raw('BRANCHFLAG'), targetAddress));
						}
					} else {
						func.add(ins);
						func.add(delayedCode);
						func.add(ast.raw(`if (BRANCHFLAG) {`));
						func.add(ast.raw(`${state_PC} = ${targetAddressHex};`));
                        // Keep the invalidatable wrapper, just as for a direct J.
                        const exit = `cache_${targetAddressHex}`;
                        args[exit] = this.instructionCache.getFunction(targetAddress, level + 1);
                        func.add(ast.raw(`${state_jumpCall} = args.${exit};`));
						func.add(ast.raw(`return;`));
						func.add(ast.raw(`}`));
					}
                    checkFallthrough(nextAddress, instructions[(PC - info.start) / 4 + 2]);
				}

                this.instructionAst.forgetPrefixes();
                if (!labels[PC + 4]) {
                    PC += 4;
                } else if (!type.isJumpNoLink && !di.isUnconditional) {
                    // Entering a delay slot directly runs it as an ordinary instruction.
                    // A branch falling through has already handled the slot and must skip that copy.
                    if (nextAddress <= info.max) {
                        info.labels[nextAddress] = true;
                        labels[nextAddress] ??= ast.label(nextAddress);
                        func.add(ast.sjump(ast.raw('true'), nextAddress));
                    } else {
                        func.add(ast.raw(`${state_PC} = ${nextAddressHex}; ${state_jumpCall} = null;`));
                        func.add(ast._return());
                    }
                }
			}
		}
        // The fallthrough edge can now leave the region before a return.
        // Flush the last straight-line run and resume at the next guest PC.
        if (cycles) func.add(createCycles(info.max + 4));
        return new FunctionCode(func.toJs(), args, loops);
	}
}

export interface CreateOptions {
    originalName?: string;
	disableInsideInterrupt?: boolean;
    preferGuestExport?: boolean;
    unimplemented?: boolean;
    observesInstructionCache?: boolean;
	doNotWait?: boolean
}

export function createNativeFunction(
    exportId: number,
    firmwareVersion: number,
    retvalIType: IType<any>|undefined,
    arcITypes: IType<any>[]|undefined,
    that: any,
    internalFunc: Function,
    options?: CreateOptions,
    classname?:string,
    name?:string
) {
	options = options || {};
	//const console = logger.named('createNativeFunction');
    let code = '';
    //let code = 'debugger;';

	let V0 = CpuState.GPR_access('state', 2);
	let V1 = CpuState.GPR_access('state', 3);

    const args: string[] = [];
    const maxGprIndex = 12;
    let gprindex = 4;
    let fprindex = 12;

	function _readGpr32() {
		const register = gprindex++;
		if (register < maxGprIndex) return CpuState.GPR_access('state', register);
		const stackPointer = CpuState.GPR_access('state', 29);
		const offset = (register - maxGprIndex) * 4;
		return `state.${CpuStateFields.memory}.lw(${stackPointer} + ${offset})`;
	}

	function readFpr32() { return `state.${CpuStateFields.fpr}[${fprindex++}]`; }
	function readGpr32_S() { return `(${_readGpr32()} | 0)`; }
	function readGpr32_U() { return `(${_readGpr32()} >>> 0)`; }

	function readGpr64() {
		gprindex = MathUtils.nextAligned(gprindex, 2);
        const gprLow = readGpr32_S();
        const gprHigh = readGpr32_S();
        return `Integer64.fromBits(${gprLow}, ${gprHigh})`;
	}

	if (arcITypes) {
        arcITypes.forEach(item => {
            switch (item) {
                case Int32: args.push(`${readGpr32_S()} | 0`); break;
                case UInt32: args.push(`${readGpr32_U()} >>> 0`); break;
                case Float32: args.push(readFpr32()); break;
                case BoolTypeType: args.push(`${readGpr32_S()} != 0`); break;
                case Ptr: args.push(`state.${CpuStateFields.memory}.getPointerStream(${readGpr32_S()})`); break;
                case BytesTypeType: args.push(`state.${CpuStateFields.memory}.getPointerStream(${readGpr32_S()}, ${readGpr32_S()})`); break;
                case ThreadTypeType: args.push(`state.${CpuStateFields.thread}`); break;
                case CpuStateTypeType: args.push(`state`); break;
                case MemoryTypeType: args.push(`state.${CpuStateFields.memory}`); break;
                case StringzVariable: args.push(`state.${CpuStateFields.memory}.readStringz(${readGpr32_S()})`); break;
                case Int64: args.push(readGpr64()); break;
                default:
                    if (item instanceof FixedBytesType) {
                        args.push(`state.${CpuStateFields.memory}.getPointerU8Array(${readGpr32_S()}, ${item.size})`);
                    } else {
                        throw new Error(`Invalid parameter type ${item.constructor.name}`)
                    }
            }
        })
    }

	if (options.disableInsideInterrupt) {
		// ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT
		code += `if (state.${CpuStateFields.insideInterrupt}) { ${V0} = 0x80020064 | 0; return; }\n`;
	}


	code += 'let error = false;\n';
	if (DEBUG_NATIVEFUNC) {
		code += `console.info(state.${CpuStateFields.thread}.name, nativeFunction.name);`;
	}
	code += `let result = internalFunc(${args.join(', ')});\n`;

	/*
	let debugSyscalls = false;
	//let debugSyscalls = true;

	if (debugSyscalls) {
		code += "const info = 'calling:' + state.thread.name + ':RA=' + state.RA.toString(16) + ':' + nativeFunction.name;\n";
		code += "if (DebugOnce(info, 10)) {\n";
		code += "logger.warn('#######', info, 'args=', args, 'result=', " + ((retval == 'uint') ? "sprintf('0x%08X', result) " : "result") + ");\n";
		code += "}\n";
	}
	*/

    //const nameof = <T>(name: Extract<keyof T, string>): string => name;



    if (!options.doNotWait) {
        code += `
            if (PromiseFast.isPromise(result)) {
                ${DEBUG_NATIVEFUNC ? 'console.log("returned promise!");' : ''}
                state.${CpuStateFields.thread}.suspendUntilPromiseDone(PromiseFast.ensure(result), nativeFunction);
                state.${CpuStateFields.throwEndCycles}();
                //return state.thread.suspendUntilPromiseDone(result, nativeFunction);
            }
            if (result instanceof WaitingThreadInfo) {
                ${DEBUG_NATIVEFUNC ? 'console.log("returned WaitingThreadInfo!");' : ''}
                if (PromiseFast.isPromise(result.promise)) {
                    state.${CpuStateFields.thread}.suspendUntilDone(result);
                    state.${CpuStateFields.throwEndCycles}();
                } else {
                    result = result.promise;
                }
            }
        `;
    }

    //console.log(arcITypes)

    if (retvalIType) {
        switch (retvalIType) {
            case VoidTypeType: break;
            case Int32: case UInt32: code += `${V0} = result | 0;\n`; break;
            case BoolTypeType: code += `${V0} = result ? 1 : 0;\n`; break;
            case Float32: code += 'state.fpr[0] = result;\n'; break;
            case Int64:
                code += 'if (!error) {\n';
                code += 'if (!(result instanceof Integer64)) { logger.info("FUNC:", nativeFunction); throw(new Error("Invalid long result. Expecting Integer64 but found \'" + result + "\'.")); }\n';
                code += `${V0} = result.low; ${V1} = result.high;\n`;
                code += '} else {\n';
                code += `${V0} = result; ${V1} = 0;\n`;
                code += '}\n';
                break;
            default: throw new Error(`Invalid return value "${retvalIType}"`)
        }
    }

    const nativeFunction = new NativeFunction();
    nativeFunction.name = name ?? 'unknown';
    nativeFunction.nid = exportId;
    nativeFunction.firmwareVersion = firmwareVersion;
    if (options.preferGuestExport) nativeFunction.preferGuestExport = true;
    if (options.unimplemented) nativeFunction.unimplemented = true;
    if (options.observesInstructionCache) nativeFunction.observesInstructionCache = true;
	
	if (DEBUG_FUNCGEN) {
		console.log(code);
	}

	nativeFunction.nativeCall = internalFunc.bind(that);
	const funcName = ensureValidFunctionName(`${classname}.${name}.${addressToHex(nativeFunction.nid)}`)
	nativeFunction.call = <any>new Function(
		'logger', 'internalFunc', 'nativeFunction',
		`return function ${funcName}_wrapper(context, state) { "use strict"; /* ${addressToHex(nativeFunction.nid)} ${classname}.${name} */\n${code} };`
	)(
		logger, nativeFunction.nativeCall, nativeFunction
	);

    return nativeFunction;
}

export function ensureValidFunctionName(name: string) {
    const out = String(name).replace(/\W/g, '_')
    return out.substr(0, 1).match(/\d/) ? `_${out}` : out
}

export const CpuStateFields = fields<CpuState>();
