import {BitUtils, MathFloat} from '../../global/math';
import {isWebKit} from '../../global/browser';
import {guestMemoryBase, Memory, savedBufferLength, workerVramPages} from '../memory';
import {instructionCacheLineSize} from '../cpu_instruction_cache';
import {type CpuState, type FunctionInfo, DelaySlot, FpuException, VCondition, VFPU_CTRL} from './cpu_core';
import {DecodedInstruction, Instruction} from './cpu_instruction';
import {Instructions, reservedInstruction} from './cpu_instructions';
import {getMatrixRegs, getVectorRegs, VectorSize, VfpuCompareOperation, VfpuConstants, vfpuAverageWeights, vfpuHalfToFloatBits,
    vfpuIdentityMask, VfpuExponentOperation, VfpuMathOperation, vfpuPrefixConstant, VfpuTrigOperation, isVfpuPrefixInstruction} from './cpu_vfpu';
import {arcSineSegments, exponentSegments, logarithmSegments, reciprocalSegments, reciprocalSqrtSegments, sineSegments, squareRootSegments} from './cpu_vfpu_tables';
import {branchComparisons, constant, field, immediateBinary, immediateShift, Op, registerBinary, section, unsignedLeb} from './cpu_wasm';
import type {KernelClock} from '../../hle/manager/kernelclock';

// Worker RAM is rounded up to whole Wasm pages. The registers live in the
// final padding, outside all guest views, cache data and persistent saves.
const lo = 64, hi = 65, cc = 66, vectorCondition = 67, remaining = 68;
const scalarMode = remaining + 1;
const useVectorHelper = scalarMode + 1;
const vfpuBase = useVectorHelper + 1;
const sourceLatch = vfpuBase + 128;
const pendingComparePc = sourceLatch + 4;
const previousVectorCondition = pendingComparePc + 1;
const useVramFastPath = previousVectorCondition + 1;
const vramWriteBase = useVramFastPath + 1, vramWriteMask = vramWriteBase + 1;
const pendingHandoff = vramWriteMask + 4; // Two i64 masks cover the 128-byte write group.
const vfpuControl = pendingHandoff + 1;
const randomControl = vfpuControl + VFPU_CTRL.RCX0;
const scalarExceptions = vfpuControl + VFPU_CTRL.MAX;
const handoffOperand = scalarExceptions + 1;
const reservedWord = handoffOperand + 1;
const scratchWords = reservedWord + 1;
// After the register scratch and the GE's page flags, outside saved guest RAM.
const mathTablesOffset = 8192;
const mathTables = [reciprocalSegments, reciprocalSqrtSegments, squareRootSegments];
const mathTablesSize = mathTables.reduce((size, table) => size + table.byteLength, 0);
const sineTableOffset = mathTablesOffset + mathTablesSize;
const exponentTableOffset = sineTableOffset + sineSegments.byteLength;
const exponentTablesSize = exponentTableOffset + exponentSegments.byteLength - mathTablesOffset;
const arcSineTableOffset = exponentTableOffset + exponentSegments.byteLength;
const arcSineTablesSize = arcSineTableOffset + arcSineSegments.byteLength - mathTablesOffset;
const logarithmTableOffset = arcSineTableOffset + arcSineSegments.byteLength;
const logarithmTablesSize = logarithmTableOffset + logarithmSegments.byteLength - mathTablesOffset;
const enum TableMathOperation { Reciprocal, ReciprocalSqrt, Sqrt, Exp2, Log2 }
const logarithmVectorSizeShift = 28;
const vramWriteGroupSize = 32 * 4;
const slotBits = 20;
const slots = 1 << slotBits;
const slot = (pc: number) => (pc >>> 2) & (slots - 1);
// The slot supplies the middle 20 address bits. Pack the remaining bits
// into a 16-bit tag and reserve zero for an empty table slot.
const pcTag = (pc: number) => (((pc >>> slotBits) & ~3) | (pc & 3)) + 1;
const maxDispatchCycles = 32768;
const ramBusMask = Memory.MASK | 0x10000000;
const eretOpcode = 0x42000018;
const dbreakOpcode = 0x7000003f;
// Syscall and ERET words have their low two bits clear. A BREAK handoff
// sets bit 0 and uses bit 1 for the delay slot. DBREAK sets only bit 1.
const breakHandoff = 1, breakDelaySlot = 2;
const debugBreakHandoff = 2;
// This function field is distinct from SYSCALL and ERET. The delay kind
// occupies the next three bits, leaving the full target in its own word.
const delaySlotHandoff = 0x20;
const reservedHandoff = 0x24;
const i32 = 0x7f, f64 = 0x7c, voidType = 0x40;
const v128 = 0x7b, vectorSource = 4, vectorTarget = 5, vectorResult = 6;
const vramStoreImport = 3;
const rootImport = vramStoreImport + 1, trigImport = rootImport + 1;
const scalarImport = trigImport + 1;
const vramStoreFunction = 4;
const exponentFunction = 8; // Last helper in the dispatcher module without the shared VRAM store.
const busLoadFunction = exponentFunction + 2; // The shared VRAM store shifts the exponent helper by one.
const vramNarrowStoreFunction = busLoadFunction + 1;
const vramByteStoreFunction = vramNarrowStoreFunction + 1;
const enum ScalarMode { Fast, Nearest, Host }
const scalarModeFor = (state: CpuState) => state.fastScalar ? ScalarMode.Fast :
    state.fcr31_rm === 0 ? ScalarMode.Nearest : ScalarMode.Host;
const get = (index: number) => [Op.LocalGet, index];
const put = (index: number) => [Op.LocalSet, index];
const signBit = constant(0x80000000);
const minNormalExponent = 1023 - 126;
const biasedExponent = [Op.I64ReinterpretF64, Op.I64Const, 52, Op.I64ShrU, Op.I32WrapI64, ...constant(0x7ff), Op.And];
const normalDotResult = [...biasedExponent, ...constant(minNormalExponent), Op.Sub,
    ...constant(0x7ff - minNormalExponent), Op.LtU];
const f64Zero = [Op.F64Const, 0, 0, 0, 0, 0, 0, 0, 0];
function float64Constant(value: number) {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, value, true);
    return [Op.F64Const, ...bytes];
}
const scalarMinNormal = float64Constant(2 ** -126);
const scalarMaxFinite = float64Constant((2 - 2 ** -23) * 2 ** 127);
const scalarIntMin = float64Constant(-0x80000000), scalarIntMax = float64Constant(0x7fffffff);
const scalarRound = [Op.F64Nearest, Op.F64Trunc, Op.F64Ceil, Op.F64Floor];
const vectorWeightConstants = Array.from({length: 16}, (_, bits) => {
    const magnitude = vfpuPrefixConstant(bits & 3, (bits >>> 2) & 1);
    return float64Constant(Math.fround(bits & 8 ? -magnitude : magnitude));
});
const vectorInitializers = new Set(['vzero', 'vone', 'vidt']);
const vectorArithmetic = new Set(['vadd', 'vsub', 'vmul', 'vscl', 'vdiv']);
const vectorSetComparisons = new Set(['vslt', 'vsge', 'vscmp']);
const vectorConversions = new Set(['vi2f', 'vf2in', 'vf2iz', 'vf2iu', 'vf2id']);
const vectorExponentOps = new Set(['vsbz', 'vlgb', 'vsbn', 'vwbn']);

const enum Simd {
    Load = 0x00, Store = 0x0b, Const = 0x0c, Shuffle = 0x0d, Splat32 = 0x11,
    Eq32 = 0x37, Ne32 = 0x38, NeFloat = 0x42, LtFloat = 0x43, GeFloat = 0x46,
    And = 0x4e, Or = 0x50, Xor = 0x51, Select = 0x52, AnyTrue = 0x53,
    Load32Lane = 0x56, Store32Lane = 0x5a, Load32Zero = 0x5c,
    AbsFloat = 0xe0, AddFloat = 0xe4, SubFloat = 0xe5, MulFloat = 0xe6,
}

function simd(op: Simd, ...operands: number[]) {
    return [0xfd, ...unsignedLeb(op), ...operands];
}

function simdConstant(bits: number) {
    const lane = [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, bits >>> 24];
    return simd(Simd.Const, ...lane, ...lane, ...lane, ...lane);
}

const vectorZero = simdConstant(0);
const vectorSignBit = simdConstant(0x80000000);
const vectorExponent = simdConstant(0x7f800000);
const vectorNaN = simdConstant(0x7f800001);
const vectorMinNormal = simdConstant(0x00800000);
const isContiguousQuad = (lanes: readonly number[]) =>
    lanes.length === VectorSize.Quad && lanes.every((lane, i) => lane === lanes[0] + i);
const butterflyLanes = [1, 2].map(distance => ({
    signs: simd(Simd.Const, ...Array.from({length: 16}, (_, byte) =>
        (byte & 3) === 3 && ((byte >>> 2) & distance) ? 128 : 0)),
    shuffle: simd(Simd.Shuffle, ...Array.from({length: 16}, (_, byte) => byte ^ (distance << 2))),
}));

// Swap adjacent groups as in BitUtils.bitrev32. Local 3 holds the branch
// decision or return address when BITREV runs in a delay slot.
const reverseBits = [0x55555555, 0x33333333, 0x0f0f0f0f, 0x00ff00ff].flatMap((mask, i) => [
    Op.LocalTee, 2, ...constant(1 << i), Op.ShrU, ...constant(mask), Op.And,
    ...get(2), ...constant(mask), Op.And, ...constant(1 << i), Op.Shl, Op.Or,
]).concat(constant(16), Op.Rotr);

const floats: Record<string, Op> = {'add.s': Op.F32Add, 'sub.s': Op.F32Sub, 'mul.s': Op.F32Mul, 'div.s': Op.F32Div};
const scalarRamMinLength = 8;
const scalarRamRegisterLocals = 32;
const isScalarRamOperation = (name: string) => name === 'lwc1' || name === 'swc1' || !!floats[name];
const isCop1Branch = (di?: DecodedInstruction) => di !== undefined && (di.instruction.IDATA & 0xffe00000) === 0x45000000;
const needsScalarCompareHandoff = (next?: DecodedInstruction) =>
    !next || next.type === reservedInstruction || isCop1Branch(next) || next.type.isSyscall || next.type.isBreak || next.type.name === 'eret';
const vectorComparisons: Partial<Record<VCondition, Op>> = {
    [VCondition.EQ]: Op.F32Eq, [VCondition.NE]: Op.F32Ne,
    [VCondition.LT]: Op.F32Lt, [VCondition.LE]: Op.F32Le,
    [VCondition.GE]: Op.F32Ge, [VCondition.GT]: Op.F32Gt,
};
// VCMP flushes subnormal inputs to zero before it tests their class.
const vectorClassTests = {
    [VCondition.EZ]: [0x00800000, Op.LtU], [VCondition.NZ]: [0x00800000, Op.GeU],
    [VCondition.EN]: [0x7f800000, Op.GtU], [VCondition.NN]: [0x7f800000, Op.LeU],
    [VCondition.EI]: [0x7f800000, Op.Eq], [VCondition.NI]: [0x7f800000, Op.Ne],
    [VCondition.ES]: [0x7f800000, Op.GeU], [VCondition.NS]: [0x7f800000, Op.LtU],
} as const;
const loads: Record<string, Op> = {
    lw: Op.Load, lwc1: Op.Load, lwl: Op.Load, lwr: Op.Load, lh: Op.Load16S, lhu: Op.Load16U, lb: Op.Load8S, lbu: Op.Load8U,
};
const stores: Record<string, Op> = {sw: Op.Store, swc1: Op.Store, sh: Op.Store16, sb: Op.Store8};
const isWordAccess = (name: string) => name === 'lw' || name === 'sw' || name === 'lwc1' || name === 'swc1';
const enum Transfer { LoadQuad, StoreQuad, LoadScalar, StoreScalar, StoreWordLeft, StoreWordRight, LoadLinked, StoreConditional,
    LoadQuadLeft, LoadQuadRight, StoreQuadLeft, StoreQuadRight,
    ConvertToInt, Convert, Sqrt, Immediate, Vector, Cache, Compare, ReadControl, HomogeneousDots,
    ScalarArithmetic, LoadHalfwords, LoadUnsignedHalfwords, ReadScalarControl, WriteScalarControl,
    ReadVectorControl, WriteVectorControl, WriteDelayedVectorCondition, WriteScalarComparison,
    ReadCop0, WriteCop0, ReadCop0Control, WriteCop0Control, ReadInterruptControl, WriteInterruptControl, CpuCounter, InstructionFetch }

// Four scalar destinations in one column, with a common input vector and
// consecutive columns of a matrix. Reject even partial input/output aliasing.
function isHomogeneousTransform(instructions: DecodedInstruction[], start: number) {
    if (start + 3 >= instructions.length) return false;
    const {VD, VS, VT, ONE_TWO} = instructions[start].instruction;
    if (ONE_TWO !== VectorSize.Quad || VD >= 32 || VT >= 32 || (VT & 3)) return false;
    if ((VD & 0x1c) === (VS & 0x1c) || (VD & 0x1c) === VT) return false;
    for (let row = 1; row < 4; row++) {
        const {instruction: i, type} = instructions[start + row];
        if (type.name !== 'vhdp' || i.ONE_TWO !== VectorSize.Quad ||
            i.VD !== VD + 32 * row || i.VS !== VS || i.VT !== VT + row) return false;
    }
    return true;
}

// Share the dynarec's prefix and overlap handling for vector arithmetic.
function packColors(state: CpuState, i: Instruction) {
    state.vfpuPackColors(i.VD, i.VS, i.ONE_TWO, (i.IDATA >>> 16) & 3);
}

function packedConvert(state: CpuState, i: Instruction) {
    state.vfpuPackedConvert(i.VD, i.VS, i.ONE_TWO, (i.IDATA >>> 16) & 31);
}

const vectors = {
    vsin: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Sine),
    vcos: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Cosine),
    vnsin: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.NegativeSine),
    vrsq: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.ReciprocalSqrt),
    vsqrt: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Sqrt),
    vrcp: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Reciprocal),
    vexp2: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Exp2),
    vlog2: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.Log2),
    vasin: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.ArcSine),
    vrot: (s, i) => s.vfpuRotate(i.VD, i.VS, i.ONE_TWO, i.IMM5),
    vrnds: (s, i) => s.seedVfpuRandom(i.VS),
    vrndi: (s, i) => s.generateVfpuRandom(i.VD, i.ONE_TWO, 0),
    vrndf1: (s, i) => s.generateVfpuRandom(i.VD, i.ONE_TWO, 0x3f800000),
    vrndf2: (s, i) => s.generateVfpuRandom(i.VD, i.ONE_TWO, 0x40000000),
    vzero: (s, i) => s.initVfpuVector(i.VD, i.ONE_TWO, 0),
    vone: (s, i) => s.initVfpuVector(i.VD, i.ONE_TWO, 0x55),
    vidt: (s, i) => s.initVfpuVector(i.VD, i.ONE_TWO, vfpuIdentityMask(i.VD, i.ONE_TWO)),
    vcst: (s, i) => s.vfpuConstant(i.VD, i.ONE_TWO, i.IMM5),
    vabs: (s, i) => s.vfpuSign(i.VD, i.VS, i.ONE_TWO, false),
    vneg: (s, i) => s.vfpuSign(i.VD, i.VS, i.ONE_TWO, true),
    vsat0: (s, i) => s.vfpuSaturate(i.VD, i.VS, i.ONE_TWO, false),
    vsat1: (s, i) => s.vfpuSaturate(i.VD, i.VS, i.ONE_TWO, true),
    vocp: (s, i) => s.vfpuComplement(i.VD, i.VS, i.ONE_TWO),
    vadd: (s, i) => s.vfpuAddSubtract(i.VD, i.VS, i.VT, i.ONE_TWO, false),
    vsub: (s, i) => s.vfpuAddSubtract(i.VD, i.VS, i.VT, i.ONE_TWO, true),
    vmul: (s, i) => s.vfpuMultiply(i.VD, i.VS, i.VT, i.ONE_TWO, false),
    vscl: (s, i) => s.vfpuMultiply(i.VD, i.VS, i.VT, i.ONE_TWO, true),
    vmov: (s, i) => s.vfpuMove(i.VD, i.VS, i.ONE_TWO),
    vcmovt: (s, i) => s.vcmovtf(i.VCMOV_CC, true, i.VD, i.VS, i.ONE_TWO),
    vcmovf: (s, i) => s.vcmovtf(i.VCMOV_CC, false, i.VD, i.VS, i.ONE_TWO),
    vdot: (s, i) => s.vfpuDot(i.VD, i.VS, i.VT, i.ONE_TWO, false),
    vhdp: (s, i) => s.vfpuDot(i.VD, i.VS, i.VT, i.ONE_TWO, true),
    vfad: (s, i) => s.vfpuSum(i.VD, i.VS, i.ONE_TWO, false),
    vavg: (s, i) => s.vfpuSum(i.VD, i.VS, i.ONE_TWO, true),
    vslt: (s, i) => s.vfpuSetCompare(i.VD, i.VS, i.VT, i.ONE_TWO, VfpuCompareOperation.LessThan),
    vsge: (s, i) => s.vfpuSetCompare(i.VD, i.VS, i.VT, i.ONE_TWO, VfpuCompareOperation.GreaterOrEqual),
    vscmp: (s, i) => s.vfpuSetCompare(i.VD, i.VS, i.VT, i.ONE_TWO, VfpuCompareOperation.ThreeWay),
    vbfy1: (s, i) => s.vfpuButterfly(i.VD, i.VS, i.ONE_TWO, false),
    vbfy2: (s, i) => s.vfpuButterfly(i.VD, i.VS, i.ONE_TWO, true),
    vpfxs: (s, i) => s.setVpfxs(i.IDATA),
    vpfxt: (s, i) => s.setVpfxt(i.IDATA),
    vpfxd: (s, i) => s.setVpfxd(i.IDATA),
    vf2h: packedConvert, vh2f: packedConvert,
    vuc2i: packedConvert, vc2i: packedConvert, vus2i: packedConvert, vs2i: packedConvert,
    vi2uc: packedConvert, vi2c: packedConvert, vi2us: packedConvert, vi2s: packedConvert,
    'vt4444.q': packColors,
    'vt5551.q': packColors,
    'vt5650.q': packColors,
    vi2f: (s, i) => s.vfpuScaledConvert(i.VD, i.VS, i.ONE_TWO, i.IMM5, -1),
    vf2in: (s, i) => s.vfpuScaledConvert(i.VD, i.VS, i.ONE_TWO, i.IMM5, 0),
    vf2iz: (s, i) => s.vfpuScaledConvert(i.VD, i.VS, i.ONE_TWO, i.IMM5, 1),
    vf2iu: (s, i) => s.vfpuScaledConvert(i.VD, i.VS, i.ONE_TWO, i.IMM5, 2),
    vf2id: (s, i) => s.vfpuScaledConvert(i.VD, i.VS, i.ONE_TWO, i.IMM5, 3),
    vqmul: (s, i) => s.vfpuQuaternionMultiply(i.VD, i.VS, i.VT),
    'vcrsp.t': (s, i) => s.vfpuCross(i.VD, i.VS, i.VT, i.ONE_TWO),
    vmidt: (s, i) => s.initVfpuMatrix(i.VD, i.ONE_TWO, 0x3f800000, 0),
    vmzero: (s, i) => s.initVfpuMatrix(i.VD, i.ONE_TWO, 0, 0),
    vmone: (s, i) => s.initVfpuMatrix(i.VD, i.ONE_TWO, 0x3f800000, 0x3f800000),
    vmmov: (s, i) => s.vfpuMatrixMove(i.VD, i.VS, i.ONE_TWO),
    vmscl: (s, i) => s.vfpuMatrixScale(i.VD, i.VS, i.VT, i.ONE_TWO),
    vtfm2: (s, i) => s.vfpuTransformVector(i.VD, i.VS, i.VT, VectorSize.Pair, i.ONE_TWO),
    vtfm3: (s, i) => s.vfpuTransformVector(i.VD, i.VS, i.VT, VectorSize.Triple, i.ONE_TWO),
    vtfm4: (s, i) => s.vfpuTransformVector(i.VD, i.VS, i.VT, VectorSize.Quad, i.ONE_TWO),
    vdiv: (s, i) => s.vfpuDivide(i.VD, i.VS, i.VT, i.ONE_TWO),
    vmin: (s, i) => s.vfpuMinMax(i.VD, i.VS, i.VT, i.ONE_TWO, false),
    vmax: (s, i) => s.vfpuMinMax(i.VD, i.VS, i.VT, i.ONE_TWO, true),
    vsrt1: (s, i) => s.vfpuSortPairs(i.VD, i.VS, i.ONE_TWO, false, false),
    vsrt2: (s, i) => s.vfpuSortPairs(i.VD, i.VS, i.ONE_TWO, false, true),
    vsrt3: (s, i) => s.vfpuSortPairs(i.VD, i.VS, i.ONE_TWO, true, false),
    vsrt4: (s, i) => s.vfpuSortPairs(i.VD, i.VS, i.ONE_TWO, true, true),
    vmmul: (s, i) => s.vfpuMatrixMultiply(i.VD, i.VS, i.VT, i.ONE_TWO),
    vsgn: (s, i) => s.vfpuSignum(i.VD, i.VS, i.ONE_TWO),
    vnrcp: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.NegativeReciprocal),
    vrexp2: (s, i) => s.vfpuUnaryMath(i.VD, i.VS, i.ONE_TWO, VfpuMathOperation.ReciprocalExp2),
    'vcrs.t': (s, i) => s.vfpuHalfCross(i.VD, i.VS, i.VT),
    'vcrsp.s': (s, i) => s.vfpuCross(i.VD, i.VS, i.VT, VectorSize.Single),
    'vcrsp.p': (s, i) => s.vfpuCross(i.VD, i.VS, i.VT, VectorSize.Pair),
    vdet: (s, i) => s.vfpuDeterminant(i.VD, i.VS, i.VT, i.ONE_TWO),
    vsbz: (s, i) => s.vfpuExponent(i.VD, i.VS, i.ONE_TWO, VfpuExponentOperation.Vsbz, 0),
    vlgb: (s, i) => s.vfpuExponent(i.VD, i.VS, i.ONE_TWO, VfpuExponentOperation.Vlgb, 0),
    vsbn: (s, i) => s.vfpuExponent(i.VD, i.VS, i.ONE_TWO, VfpuExponentOperation.Vsbn, i.VT),
    vwbn: (s, i) => s.vfpuExponent(i.VD, i.VS, i.ONE_TWO, VfpuExponentOperation.Vwbn, i.IMM8),
    vsocp: (s, i) => s.vfpuSaturatedComplement(i.VD, i.VS, i.ONE_TWO),
} satisfies Record<string, (state: CpuState, instruction: Instruction) => void>;
const vectorIndex = new Map(Object.keys(vectors).map((name, index) => [name, index]));
const vectorHandlers = Object.values(vectors);
const conditionalMoveTrue = vectorIndex.get('vcmovt');
const conditionalMoveFalse = vectorIndex.get('vcmovf');

function transfer(kind: Transfer, operand: number, index: number[]) {
    return [...constant(kind), ...constant(operand), ...index, Op.Call, 2];
}

interface Block {
    pc: number;
    owner: number;
    count: number;
    targets: number[];
    prefix: number[];
    body: number[];
    stopsDispatch: boolean;
}

function writesDelayedVectorCondition(di?: DecodedInstruction) {
    return di?.type.name === 'mtvc' && di.instruction.IMM7 === VFPU_CTRL.CC;
}

export interface WasmCompilerSettings {
    scratch: number;
    ramSize: number;
    vramPagesOffset: number;
    simd: boolean;
    pages: number;
    link: boolean;
    shared: boolean;
    observesFetches?: boolean;
    compactWordStores?: boolean;
}

export interface WasmCompileRegion {
    start: number;
    words: Int32Array;
    entries: number[];
}

export interface CompiledWasmModule {
    module: WebAssembly.Module;
    entries: number[];
}

export interface WasmModuleBytes {
    bytes: Uint8Array<ArrayBuffer>;
    entries: number[];
}

interface WasmCompileOptions {
    optional?: boolean;
    signal?: AbortSignal;
    cacheForResume?: boolean;
}

export type CompileWasmRegions = (settings: WasmCompilerSettings, regions: WasmCompileRegion[],
                                  options?: WasmCompileOptions) => Promise<CompiledWasmModule[]>;

export const wasmRegionsPerRequest = 24;
const wasmRequestDelayMs = 4;
const queuedRegionPollInterval = 32;
const maxRegionModuleEntries = 256;
const maxConcurrentResumeBatches = 24;

interface WasmRegionReservation {
    owner: number;
    visitsUntilPoll?: number;
}

interface PendingWasmRegion extends WasmCompileRegion {
    reservation: WasmRegionReservation;
}

function invalidatesInstructionLine(di?: DecodedInstruction) {
    return di?.type.name === 'cache' && (di.instruction.rt === 0x04 || di.instruction.rt === 0x08);
}

function isRegionEntry({instructions, labels}: FunctionInfo, index: number) {
    return index === 0 || labels[instructions[index].PC] || instructions[index - 2]?.type.hasDelayedBranch ||
        invalidatesInstructionLine(instructions[index - 1]);
}

// Older engines can still dispatch every branch through the shared table.
export function supportsWasmTailCalls() {
    return WebAssembly.validate(new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0,
        ...section(1, [1, 0x60, 0, 0]), ...section(3, [1, 0]),
        ...section(10, [1, 4, 0, Op.ReturnCall, 0, Op.End]),
    ]));
}

export function supportsWasmSimd() {
    const body = [0, ...vectorZero, Op.Drop, Op.End];
    return WebAssembly.validate(new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0,
        ...section(1, [1, 0x60, 0, 0]), ...section(3, [1, 0]),
        ...section(10, [1, body.length, ...body]),
    ]));
}

function blockSuffix(block: Block, blocks: Block[], local: Map<number, number>, firstBlockFunction: number) {
    const {owner, count, targets} = block;
    // A CACHE during async compilation can require linking this block
    // again with different local indices. Keep the emitted body intact.
    const suffix: number[] = [];
    const edge = (pc?: number) => {
        const index = pc === undefined ? undefined : local.get(pc);
        const direct = index !== undefined && blocks[index].owner === owner;
        // Local 3 holds the computed destination for jr/jalr or the condition
        // captured before the delay slot for a two-way branch.
        // Publish the next PC before a syscall or delayed VFPU condition needs the CPU.
        return [...(pc === undefined ? get(3) : constant(pc)), ...get(1), ...constant(count), Op.Sub,
            ...(block.stopsDispatch ? [...constant(-1), Op.Xor, Op.Return] :
                direct ? [Op.ReturnCall, ...unsignedLeb(firstBlockFunction + index)] : [Op.Return])];
    };
    if (targets.length === 2) suffix.push(...get(3), Op.If, voidType, ...edge(targets[0]), Op.End);
    suffix.push(...edge(targets[targets.length - 1]), Op.End);
    return suffix;
}

class BlockEmitter {
    private readonly offsets: number[][];
    private readonly loads: number[][];
    private readonly floatLoads: number[][];
    private readonly ramLimit: number[];
    private readonly accessTails: number[][][] = [];
    // getVectorRegs reuses lane layouts. The emitted offsets belong to this emitter.
    private readonly vectorReads = new WeakMap<readonly number[], readonly number[]>();
    private readonly vectorWrites = new WeakMap<readonly number[], readonly number[]>();
    private readonly firstExtraLocal: number;
    private firstFloatLocal: number;
    private floatLocals = 2;
    private emitInteger = this.emitIntegerBody;
    constructor(private readonly scratch: number, private readonly ramSize: number, private readonly vramPagesOffset: number,
                private readonly simdEnabled: boolean, private readonly compileSyscalls: boolean, private readonly shared: boolean,
                private readonly tableBytes: number, private readonly observesFetches = false,
                private readonly compactWordStores = false) {
        this.firstFloatLocal = this.firstExtraLocal = simdEnabled ? vectorResult + 1 : 4;
        this.offsets = Array.from({length: scratchWords}, (_, i) => unsignedLeb(scratch + i * 4));
        const reads = (op: Op) => this.offsets.map((offset, index) => index ? [Op.Const, 0, op, 2, ...offset] : constant(0));
        this.loads = reads(Op.Load);
        this.floatLoads = reads(Op.F32Load);
        // Strip the cached/uncached bus alias bits, but keep the MMIO bit
        // so a device address can never pass the physical RAM bounds test.
        this.ramLimit = [...constant(ramBusMask), Op.And, ...constant(Memory.MAIN_OFFSET), Op.Sub, ...constant(ramSize), Op.LtU];
    }

    private read(index: number, op = Op.Load) {
        return (op === Op.F32Load ? this.floatLoads : this.loads)[index];
    }

    private write(index: number, value: number[], op = Op.Store) {
        return index ? [Op.Const, 0, ...value, op, 2, ...this.offsets[index]] : [...value, Op.Drop];
    }

    private readVector(lanes: readonly number[]) {
        const cached = this.vectorReads.get(lanes);
        if (cached) return cached;
        const offsets = this.offsets;
        const first = lanes[0];
        let code: number[];
        if (isContiguousQuad(lanes)) {
            code = [...constant(0), ...simd(Simd.Load, 2, ...offsets[vfpuBase + first])];
        } else {
            code = [...constant(0), ...simd(Simd.Load32Zero, 2, ...offsets[vfpuBase + first])];
            for (let lane = 1; lane < lanes.length; lane++) {
                code = [...constant(0), ...code, ...simd(Simd.Load32Lane, 2, ...offsets[vfpuBase + lanes[lane]], lane)];
            }
        }
        this.vectorReads.set(lanes, code);
        return code;
    }

    private writeVector(lanes: readonly number[]) {
        const cached = this.vectorWrites.get(lanes);
        if (cached) return cached;
        const offsets = this.offsets;
        const first = lanes[0];
        const code = isContiguousQuad(lanes)
            ? [...constant(0), ...get(vectorResult), ...simd(Simd.Store, 2, ...offsets[vfpuBase + first])]
            : lanes.flatMap((reg, lane) => [
                ...constant(0), ...get(vectorResult), ...simd(Simd.Store32Lane, 2, ...offsets[vfpuBase + reg], lane),
            ]);
        this.vectorWrites.set(lanes, code);
        return code;
    }

    // Coherent RAM aliases share the same backing. Keep the original bus
    // address when calling into a device or resolving VRAM dependencies.
    private access(di: DecodedInstruction, op: Op, code: number[] = [], compactWordStores = false) {
        const {rs, rt, imm16} = di.instruction;
        const name = di.type.name;
        const index = rt + (name.endsWith('c1') ? 32 : 0);
        const load = !!loads[name];
        const merge = name === 'lwl' || name === 'lwr' ? name : undefined;
        const compact = compactWordStores && op === Op.Store;

        if (load && index) code.push(Op.Const, 0);
        code.push(...this.read(rs));
        if (imm16) code.push(...constant(imm16), Op.Add);

        // The base and immediate vary with each instruction. Once the guest
        // address is on the stack, the guard and register access can be reused.
        if (merge) code.push(...this.accessTail(op, index, load, compact, merge));
        else {
            const tails = this.accessTails[op] ??= [];
            // The first 64 indices cover the GPRs and FPRs in the inline template.
            const key = compact ? index + 64 : index;
            code.push(...(tails[key] ??= this.accessTail(op, index, load, compact)));
        }
        return code;
    }

    private accessTail(op: Op, index: number, load: boolean, compact: boolean, merge?: 'lwl' | 'lwr') {
        if (compact) {
            // Reuse the dispatcher guard for isolated stores outside known loops.
            return [...this.read(index), ...constant(Op.Store), Op.Call, 1];
        }
        const align = op === Op.Load || op === Op.Store ? 2 :
            op === Op.Load16S || op === Op.Load16U || op === Op.Store16 ? 1 : 0;
        const code: number[] = [];
        if (this.shared) {
            code.push(Op.LocalTee, 2, ...this.ramLimit, Op.If, load ? i32 : voidType,
                Op.LocalGet, 2, ...constant(Memory.MASK & (-1 << align)), Op.And);
            if (!load) code.push(...this.read(index));
            code.push(op, align, ...unsignedLeb(guestMemoryBase), Op.Else, Op.LocalGet, 2);
        } else if (merge) {
            code.push(Op.LocalTee, 2);
        }

        if (load) {
            if (merge) code.push(...constant(-4), Op.And);
            code.push(...constant(op), Op.Call, 0);
            if (this.shared) code.push(Op.End);
            if (merge) {
                // Use the original address to merge bytes from the aligned word.
                const left = merge === 'lwl', shift = left ? Op.Shl : Op.ShrU;
                code.push(Op.LocalGet, 2);
                if (left) code.push(...constant(3), Op.Xor);
                code.push(...constant(3), Op.And, ...constant(3), Op.Shl, Op.LocalTee, 2, shift,
                    ...this.read(index), ...constant(-1), Op.LocalGet, 2, shift, ...constant(-1), Op.Xor, Op.And, Op.Or);
            }
            if (index) code.push(Op.Store, 2, ...this.offsets[index]);
            else code.push(Op.Drop);
        } else {
            code.push(...this.read(index));
            if (this.shared && op === Op.Store) code.push(Op.Call, vramStoreImport);
            else code.push(...constant(op), Op.Call, 1);
            if (this.shared) code.push(Op.End);
        }
        return code;
    }

    private storeVramWord(index: number) {
        return [...get(2), ...this.read(index), Op.Call, vramStoreImport];
    }

    private seedVectorRandom(di: DecodedInstruction) {
        const source = vfpuBase + getVectorRegs(di.instruction.VS, VectorSize.Single)[0];
        const code = [...this.read(source), ...put(2)];
        for (let word = 0; word < 8; word++) {
            code.push(...this.write(randomControl + word, [
                ...get(2), ...constant(word < 4 ? 0 : 16), Op.ShrU, ...constant(0xffff), Op.And,
                ...get(2), ...constant(word * 4), Op.ShrU, ...constant(15), Op.And,
                ...constant(16), Op.Shl, Op.Or, ...constant(0x3f800000), Op.Or,
            ]));
        }
        return code;
    }

    private vectorRandom(di: DecodedInstruction, exponent: number) {
        const {VD, ONE_TWO} = di.instruction;
        const lanes = getVectorRegs(VD, ONE_TWO);
        const packed = lanes.reduce((bits, lane, index) => bits | (lane << (index * 7)), (ONE_TWO - 1) << 28);
        return [...constant(packed), ...constant(exponent), Op.Call, this.shared ? vramStoreImport + 1 : vramStoreImport];
    }

    private vectorUnaryMath(di: DecodedInstruction,
                            operation: TableMathOperation | VfpuTrigOperation | VfpuMathOperation.ArcSine,
                            helper: number, negateInput = false, source = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const fn = helper + Number(this.shared);
        const last = size - 1;
        const masked = ((destination >>> 8) & 1) << last;
        const code = getVectorRegs(VS, size).flatMap((reg, lane) => {
            if (masked & (1 << lane)) return [];
            // Unary math uses prefix lane zero for the final component only.
            const bits = lane === last ? this.vectorLaneBits([reg], source, 0) : this.read(vfpuBase + reg);
            const result = bits ? [...bits, ...(negateInput ? [...signBit, Op.Xor] : []), ...constant(operation), Op.Call, fn] : constant(0);
            return [Op.Const, 0, ...result, ...(lane === last ? this.saturateVectorLane(destination & 3) : [])];
        });
        return this.storeVector(code, getVectorRegs(VD, size), masked);
    }

    private vectorRotate(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size, IMM5: immediate} = di.instruction;
        const source = getVectorRegs(VS, VectorSize.Single)[0], output = getVectorRegs(VD, size);
        const sineLane = (immediate >>> 2) & 3, cosineLane = immediate & 3;
        const sine = immediate & 16 ? VfpuTrigOperation.NegativeSine : VfpuTrigOperation.Sine;
        const angle = this.read(vfpuBase + source);
        const fn = trigImport + Number(this.shared);
        const suppliesSine = (lane: number) => lane === sineLane || sineLane === cosineLane;
        const code = [...angle, ...constant(sine), Op.Call, fn, ...put(2)];
        const overlap = output.indexOf(source);
        for (let lane = 0; lane < size; lane++) {
            code.push(Op.Const, 0);
            if (lane === cosineLane) {
                // An aliased angle observes the sine or zero written to its
                // lane before the cosine is computed.
                const input = overlap < 0 ? angle : suppliesSine(overlap) ? get(2) : constant(0);
                code.push(...input, ...constant(VfpuTrigOperation.Cosine), Op.Call, fn);
            } else code.push(...(suppliesSine(lane) ? get(2) : constant(0)));
        }
        return this.storeVector(code, output);
    }

    private interpolateMathSegment(table: number, segment: number, remainder: number, distance: number) {
        const base = this.scratch + table;
        return [
            ...get(remainder), ...constant(6), Op.ShrU, ...constant(512), Op.Sub, ...put(distance),
            // Both products round toward negative infinity. Only the linear product needs i64.
            ...get(segment), Op.Load, 2, ...unsignedLeb(base),
            ...get(segment), Op.Load, 2, ...unsignedLeb(base + 4), Op.ExtendS,
            ...get(remainder), Op.ExtendU, Op.I64Mul, Op.I64Const, 17, Op.I64ShrS, Op.I32WrapI64, Op.Add,
            ...get(segment), Op.Load, 2, ...unsignedLeb(base + 8),
            ...get(distance), ...get(distance), Op.Mul, ...constant(255), Op.Add, ...constant(8), Op.ShrU, Op.Mul,
            ...constant(9), Op.ShrS, Op.Add,
        ];
    }

    root() {
        const word = 0, operation = 1;
        const sign = 2, magnitude = 3, adjustment = 4, segment = 5, remainder = 6, distance = 7;
        const infinity = constant(0x7f800000), minNormal = constant(0x00800000), nan = constant(0x7f800001);
        const is = (kind: TableMathOperation) => [...get(operation), ...constant(kind), Op.Eq];
        const signed = (bits: number[]) => [...get(sign), ...bits, Op.Or];
        return [
            1, 6, i32,
            ...get(operation), ...constant(TableMathOperation.Exp2), Op.GeU, Op.If, voidType,
            ...get(word), ...get(operation), Op.Call, exponentFunction + Number(this.shared), Op.Return, Op.End,
            ...get(word), ...signBit, Op.And, ...put(sign),
            ...get(word), ...constant(0x7fffffff), Op.And, Op.LocalTee, magnitude, ...minNormal, Op.LtU,
            Op.If, voidType,
                ...constant(0), ...signed(infinity), ...is(TableMathOperation.Sqrt), Op.Select, Op.Return,
            Op.End,
            ...is(TableMathOperation.Reciprocal), Op.If, voidType,
                ...get(magnitude), ...infinity, Op.GtU, Op.If, voidType, ...signed(nan), Op.Return, Op.End,
                ...get(magnitude), ...constant(0x7e800000), Op.GtU, Op.If, voidType, ...get(sign), Op.Return, Op.End,
                ...constant(0x3f800000), ...get(magnitude), ...infinity, Op.And, Op.Sub, ...put(adjustment),
            Op.Else,
                ...get(sign), ...get(magnitude), ...infinity, Op.GtU, Op.Or,
                Op.If, voidType, ...nan, ...signed(nan), ...is(TableMathOperation.Sqrt), Op.Select, Op.Return, Op.End,
                ...get(magnitude), ...infinity, Op.Eq, Op.If, voidType,
                    ...infinity, ...constant(0), ...is(TableMathOperation.Sqrt), Op.Select, Op.Return,
                Op.End,
                ...get(magnitude), ...minNormal, Op.Add, ...constant(1), Op.ShrU, Op.LocalTee, magnitude,
                ...infinity, Op.And, ...constant(0x20000000), Op.Sub, ...put(adjustment),
                ...get(adjustment), ...constant(0), ...get(adjustment), Op.Sub, ...is(TableMathOperation.Sqrt), Op.Select,
                ...put(adjustment),
            Op.End,
            ...get(operation), ...constant(reciprocalSegments.byteLength), Op.Mul,
            ...get(magnitude), ...constant(16), Op.ShrU, ...constant(127), Op.And, ...constant(12), Op.Mul,
            Op.Add, ...put(segment),
            ...get(magnitude), ...constant(0xffff), Op.And, ...put(remainder),
            ...this.interpolateMathSegment(mathTablesOffset, segment, remainder, distance),
            ...get(adjustment), Op.Add, ...constant(-4), Op.And, ...get(sign), Op.Or, Op.End,
        ];
    }

    exponentMath() {
        const word = 0, magnitude = 2, negative = 3, fixed = 4;
        const fraction = 5, segment = 6, remainder = 7, distance = 8;
        const one = constant(0x3f800000);
        const hasLogarithm = this.tableBytes >= logarithmTablesSize;
        return [
            1, hasLogarithm ? 14 : 7, i32,
            ...(hasLogarithm ? [
                ...get(1), ...constant(1 << logarithmVectorSizeShift), Op.GeU, Op.If, voidType,
                ...this.logarithmVector(), ...constant(0), Op.Return, Op.End,
                ...get(1), ...constant(TableMathOperation.Log2), Op.Eq, Op.If, voidType,
                ...this.logarithm2(), Op.Return, Op.End,
            ] : []),
            ...get(word), ...constant(0x7fffffff), Op.And, Op.LocalTee, magnitude,
            ...constant(0x00800000), Op.LtU, Op.If, voidType, ...one, Op.Return, Op.End,
            ...get(magnitude), ...constant(0x7f800000), Op.GtU,
            Op.If, voidType, ...constant(0x7f800001), Op.Return, Op.End,
            ...get(word), Op.Const, 0, Op.LtS, Op.LocalTee, negative,
            ...get(magnitude), ...constant(0x42fc0000), Op.GeU, Op.And,
            Op.If, voidType, ...constant(0), Op.Return, Op.End,
            ...get(magnitude), ...constant(0x43000000), Op.GeU,
            Op.If, voidType, ...constant(0x7f800000), Op.Return, Op.End,
            // Scaling by a power of two preserves the input's float significand.
            ...get(word), Op.F32ReinterpretI32, ...constant(0x4b000000), Op.F32ReinterpretI32, Op.F32Mul,
            Op.Misc, 0, ...get(negative), Op.Sub, Op.LocalTee, fixed,
            ...constant(0x7fffff), Op.And, Op.LocalTee, fraction, Op.If, i32,
                ...get(fraction), ...constant(16), Op.ShrU, ...constant(12), Op.Mul, ...put(segment),
                ...get(fraction), ...constant(0xffff), Op.And, ...put(remainder),
                ...this.interpolateMathSegment(exponentTableOffset, segment, remainder, distance),
                ...constant(-4), Op.And,
            Op.Else, ...one, Op.End,
            ...get(fixed), ...constant(0xff800000), Op.And, Op.Add, Op.End,
        ];
    }

    private vectorLogarithm(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const pack = (reg: number) => getVectorRegs(reg, size).reduce((bits, lane, index) => bits | (lane << (index * 7)), 0);
        return [...constant(pack(VS)), ...constant(pack(VD) | (size << logarithmVectorSizeShift)),
            Op.Call, rootImport + Number(this.shared), Op.Drop];
    }

    private logarithmVector() {
        const sources = 0, destinations = 1, count = 11, firstResult = 12;
        const address = (packed: number, lane: number) => [
            ...get(packed), ...constant(lane * 7), Op.ShrU, ...constant(127), Op.And, ...constant(2), Op.Shl,
        ];
        const inRange = (lane: number) => [...get(count), ...constant(lane), Op.GtU, Op.If, voidType];
        const offset = unsignedLeb(this.scratch + 4 * vfpuBase);
        const code = [...get(destinations), ...constant(logarithmVectorSizeShift), Op.ShrU, ...put(count)];
        // Read every input before writing any result so overlapping lanes behave identically.
        for (let lane = 0; lane < VectorSize.Quad; lane++) {
            code.push(...inRange(lane), ...address(sources, lane), Op.Load, 2, ...offset,
                ...constant(TableMathOperation.Log2), Op.Call, exponentFunction + Number(this.shared),
                ...put(firstResult + lane), Op.End);
        }
        for (let lane = 0; lane < VectorSize.Quad; lane++) {
            code.push(...inRange(lane), ...address(destinations, lane), ...get(firstResult + lane), Op.Store, 2, ...offset, Op.End);
        }
        return code;
    }

    private logarithm2() {
        const word = 0, magnitude = 2, exponent = 3, segment = 4, remainder = 5, distance = 6;
        const precision = 7, step = 8, curvature = 9, roundedCurvature = 10;
        const table = this.scratch + logarithmTableOffset;
        const negativeExponent = [...get(exponent), Op.Const, 0, Op.LtS];
        const clearLowBits = (multiple: number) => [Op.Const, 0, ...get(multiple), Op.Sub, Op.And];
        return [
            ...get(word), ...constant(0x7fffffff), Op.And, Op.LocalTee, magnitude,
            ...constant(0x00800000), Op.LtU, Op.If, voidType, ...constant(0xff800000), Op.Return, Op.End,
            ...get(word), Op.Const, 0, Op.LtS, ...get(magnitude), ...constant(0x7f800000), Op.GtU,
            Op.Or, Op.If, voidType, ...constant(0x7f800001), Op.Return, Op.End,
            ...get(magnitude), ...constant(0x7f800000), Op.Eq,
            Op.If, voidType, ...constant(0x7f800000), Op.Return, Op.End,
            ...get(magnitude), ...constant(23), Op.ShrU, ...constant(127), Op.Sub, ...put(exponent),
            ...get(magnitude), ...constant(16), Op.ShrU, ...constant(127), Op.And, ...constant(12), Op.Mul, ...put(segment),
            ...get(magnitude), ...constant(0xffff), Op.And, Op.LocalTee, remainder,
            ...constant(6), Op.ShrU, ...constant(512), Op.Sub, ...put(distance),
            // Positive results use the exponent's leading bit to choose the interpolation grid.
            ...constant(128), ...constant(1), ...constant(31), ...get(exponent), ...constant(1), Op.Or,
            Op.Clz, Op.Sub, Op.Shl, ...negativeExponent, Op.Select, Op.LocalTee, precision,
            ...constant(2), Op.Shl, ...put(step),
            // Truncate the curvature towards zero before aligning the base and quadratic terms.
            ...get(segment), Op.Load, 2, ...unsignedLeb(table + 8), Op.LocalTee, curvature,
            ...get(curvature), ...constant(31), Op.ShrS, ...get(precision), ...constant(1), Op.Sub, Op.And,
            Op.Add, ...clearLowBits(precision), ...put(roundedCurvature),
            ...get(segment), Op.Load, 2, ...unsignedLeb(table),
            ...get(curvature), ...get(roundedCurvature), Op.Sub, ...constant(1), Op.Shl, Op.Add, ...clearLowBits(precision),
            ...get(roundedCurvature), ...get(distance), ...get(distance), Op.Mul, ...constant(255), Op.Add,
            ...constant(8), Op.ShrU, Op.Mul, ...constant(9), Op.ShrS, ...clearLowBits(precision), Op.Add,
            // Round the linear term in the same direction as the final grid. The other
            // terms are integers, so the two floor operations (or two ceilings) compose.
            ...get(segment), Op.Load, 2, ...unsignedLeb(table + 4), ...clearLowBits(step), Op.ExtendS,
            ...get(remainder), Op.ExtendU, Op.I64Mul,
            ...constant(131071), Op.Const, 0, ...negativeExponent, Op.Select, Op.ExtendU, Op.I64Add,
            Op.I64Const, 17, Op.I64ShrS, Op.I32WrapI64, Op.Add,
            ...get(step), ...constant(1), Op.Sub, Op.Const, 0, ...negativeExponent, Op.Select, Op.Add, ...clearLowBits(step),
            // The signed 8.24 result fits in i32. Converting and scaling by 2^-24
            // rounds once to f32, including at the transition through signed zero.
            ...get(exponent), ...constant(24), Op.Shl, Op.Add, Op.F32ConvertI32S,
            ...constant((127 - 24) << 23), Op.F32ReinterpretI32, Op.F32Mul,
            Op.I32ReinterpretF32, ...constant(0x7fffffff), Op.And, ...get(exponent), ...signBit, Op.And, Op.Or,
        ];
    }

    private fixedAngleFloat(table: number, fractionalBits: number, segment: number, fixed: number, shift: number) {
        return [
            ...get(segment), Op.Load, 2, ...unsignedLeb(this.scratch + table + 12), ...put(shift),
            ...get(fixed), ...get(shift), Op.Shl, ...get(fixed), ...constant(0), ...get(shift), Op.Sub, Op.ShrS,
            ...get(shift), ...constant(0), Op.GeS, Op.Select,
            Op.F32ConvertI32S, ...constant((127 - fractionalBits) << 23), Op.F32ReinterpretI32, Op.F32Mul,
            Op.I32ReinterpretF32,
        ];
    }

    trig() {
        const word = 0, operation = 1;
        const sign = 2, exponent = 3, shift = 4, significand = 5, phase = 6, halfTurn = 7;
        const angle = 8, segment = 9, remainder = 10, distance = 11, fixed = 12;
        const quarter = 0x00800000;
        const cosine = [...get(operation), ...constant(VfpuTrigOperation.Cosine), Op.Eq];
        const arcSine = this.tableBytes >= arcSineTablesSize ? [
            ...get(operation), ...constant(VfpuMathOperation.ArcSine), Op.Eq, Op.If, voidType,
            ...get(word), ...signBit, Op.And, ...put(sign),
            ...get(word), ...constant(0x7fffffff), Op.And, Op.LocalTee, angle,
            ...constant(0x3f800000), Op.GtU, Op.If, voidType,
                ...get(sign), ...constant(0x7f800001), Op.Or, Op.Return,
            Op.End,
            ...get(angle), Op.F32ReinterpretI32, ...constant(0x4b000000), Op.F32ReinterpretI32, Op.F32Mul,
            Op.Misc, 0, Op.LocalTee, angle,
            Op.Eqz, Op.If, voidType, ...get(sign), Op.Return, Op.End,
            ...get(angle), ...constant(quarter), Op.Eq, Op.If, voidType,
                ...get(sign), ...constant(0x3f800000), Op.Or, Op.Return,
            Op.End,
            ...get(angle), ...constant(16), Op.ShrU, ...constant(4), Op.Shl, ...put(segment),
            ...get(angle), ...constant(0xffff), Op.And, ...put(remainder),
            ...this.interpolateMathSegment(arcSineTableOffset, segment, remainder, distance),
            ...constant(-2), ...constant(-4), ...get(segment), Op.Eqz, Op.Select, Op.And, ...put(fixed),
            ...this.fixedAngleFloat(arcSineTableOffset, 30, segment, fixed, shift), ...get(sign), Op.Or, Op.Return,
            Op.End,
        ] : [];
        return [
            1, 11, i32, ...arcSine,
            ...constant(0), ...get(word), ...signBit, Op.And, ...cosine, Op.Select,
            ...get(operation), ...constant(VfpuTrigOperation.NegativeSine), Op.Eq, ...constant(31), Op.Shl, Op.Xor, ...put(sign),
            ...get(word), ...constant(23), Op.ShrU, ...constant(255), Op.And, Op.LocalTee, exponent,
            ...constant(255), Op.Eq, Op.If, voidType, ...get(sign), ...constant(0x7f800001), Op.Or, Op.Return, Op.End,
            // Reduce the angle in quarter turns, preserving the PSP's wrapped shift counts.
            ...get(word), ...constant(quarter - 1), Op.And, ...constant(quarter), Op.Or, ...put(significand),
            ...get(exponent), ...constant(127), Op.Sub, Op.LocalTee, shift, ...constant(0), Op.LtS,
            Op.If, i32,
                ...get(significand), ...constant(0), ...get(shift), Op.Sub, Op.ShrU,
                ...constant(0), ...get(shift), ...constant(-23), Op.GeS, Op.Select,
            Op.Else,
                ...constant(0), ...get(significand), ...get(shift), Op.Shl,
                ...get(shift), ...constant(25), Op.Sub, ...constant(7), Op.LtU,
                ...get(exponent), ...constant(0x9f), Op.And, ...constant(0x9f), Op.Eq, Op.Or, Op.Select,
            Op.End,
            ...constant(4 * quarter - 1), Op.And, Op.LocalTee, phase,
            ...constant(2 * quarter - 1), Op.And, ...put(halfTurn),
            ...get(sign), ...get(phase), ...constant(2 * quarter), Op.And, ...constant(7), Op.Shl, Op.Xor,
            ...get(halfTurn), ...constant(quarter), Op.And, ...constant(8), Op.Shl, ...cosine, Op.Mul, Op.Xor, ...put(sign),
            ...get(halfTurn), ...constant(2 * quarter), ...get(halfTurn), Op.Sub,
            ...get(halfTurn), ...constant(quarter), Op.LeU, Op.Select, ...put(angle),
            ...constant(quarter), ...get(angle), Op.Sub, ...get(angle), ...cosine, Op.Select, Op.LocalTee, angle,
            Op.Eqz, Op.If, voidType, ...get(sign), Op.Return, Op.End,
            ...get(angle), ...constant(quarter), Op.Eq,
            Op.If, voidType, ...get(sign), ...constant(0x3f800000), Op.Or, Op.Return, Op.End,
            // The table is indexed from the peak. Scale its quantized result before rounding to float.
            ...constant(quarter), ...get(angle), Op.Sub, Op.LocalTee, remainder, ...constant(16), Op.ShrU,
            ...constant(4), Op.Shl, ...put(segment),
            ...get(remainder), ...constant(0xffff), Op.And, ...put(remainder),
            ...this.interpolateMathSegment(sineTableOffset, segment, remainder, distance),
            ...constant(-4), Op.And, ...put(fixed),
            ...this.fixedAngleFloat(sineTableOffset, 28, segment, fixed, shift), ...get(sign), Op.Or, Op.End,
        ];
    }

    random() {
        const registers = 0, exponent = 1;
        const linear = 2, xor = 3, previous = 4, current = 5, carry = 6, next = 7, shift = 8, mask = 9;
        const state = [linear, xor, previous, current];
        return [
            1, 8, i32,
            ...state.flatMap((local, word) => [
                ...this.read(randomControl + word), ...constant(0xffff), Op.And,
                ...this.read(randomControl + 4 + word), ...constant(16), Op.Shl, Op.Or, ...put(local),
            ]),
            // Guest writes can set a carry nibble in every RCX word before a draw.
            ...Array.from({length: 8}, (_, word) => [
                ...this.read(randomControl + word), ...constant(16), Op.ShrU, ...constant(15), Op.And,
                ...constant(word * 4), Op.Shl, ...(word ? [Op.Or] : []),
            ]).flat(),
            ...put(carry),
            ...constant(-1), ...constant(0x7fffff), ...get(exponent), Op.Eqz, Op.Select, ...put(mask),
            ...get(registers), ...constant(28), Op.ShrU, ...constant(7), Op.Mul, ...put(shift),
            Op.Loop, voidType,
            ...get(linear), ...constant(69069), Op.Mul, ...constant(1), Op.Add, ...put(linear),
            ...[13, -17, 5].flatMap(step => [
                ...get(xor), ...get(xor), ...constant(Math.abs(step)), step < 0 ? Op.ShrU : Op.Shl, Op.Xor, ...put(xor),
            ]),
            ...get(current), ...constant(1), Op.Shl, ...get(previous), Op.Add, ...get(carry), Op.Add, ...put(next),
            // The carry uses half the previous current value, in a separate unsigned sum.
            ...get(previous), Op.ExtendU, ...get(current), ...constant(1), Op.ShrU, Op.ExtendU, Op.I64Add,
            ...get(carry), Op.ExtendU, Op.I64Add, Op.I64Const, 32, Op.I64ShrU, Op.I32WrapI64, ...put(carry),
            ...get(current), ...put(previous), ...get(next), ...put(current),
            // The first generated value goes to the last lane.
            ...get(registers), ...get(shift), Op.ShrU, ...constant(127), Op.And, ...constant(2), Op.Shl,
            ...get(linear), ...get(xor), Op.Add, ...get(current), Op.Add, ...get(mask), Op.And, ...get(exponent), Op.Or,
            Op.Store, 2, ...this.offsets[vfpuBase],
            ...get(shift), ...constant(7), Op.Sub, Op.LocalTee, shift, ...constant(0), Op.GeS, Op.BranchIf, 0,
            Op.End,
            ...state.flatMap((local, word) => [
                ...this.write(randomControl + word, [
                    ...get(local), ...constant(0xffff), Op.And, ...constant(0x3f800000), Op.Or,
                    ...(word ? [] : [...get(carry), ...constant(16), Op.Shl, Op.Or]),
                ]),
                ...this.write(randomControl + word + 4, [
                    ...get(local), ...constant(16), Op.ShrU, ...constant(0x3f800000), Op.Or,
                ]),
            ]),
            Op.End,
        ];
    }

    private scratchpadOffset() {
        return [...get(0), ...constant(ramBusMask), Op.And, ...constant(Memory.SCRATCHPAD_OFFSET), Op.Sub];
    }

    busLoad() {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pageShift = Math.log2(Memory.VRAM_PAGE_SIZE);
        const offset = 2;
        const physicalReads = (address: number) => {
            const base = unsignedLeb(guestMemoryBase + address);
            const read = (op: Op, alignment: number) => [
                ...get(1), ...constant(op), Op.Eq, Op.If, voidType,
                ...get(offset), ...(alignment ? [...constant(-1 << alignment), Op.And] : []),
                op, alignment, ...base, Op.Return, Op.End,
            ];
            return [...read(Op.Load, 2), ...read(Op.Load16S, 1), ...read(Op.Load16U, 1),
                ...read(Op.Load8S, 0), ...read(Op.Load8U, 0)];
        };
        return [
            1, 1, i32,
            ...this.scratchpadOffset(), Op.LocalTee, offset, ...constant(Memory.SCRATCHPAD_SIZE), Op.LtU, Op.If, voidType,
            ...physicalReads(Memory.SCRATCHPAD_OFFSET), Op.End,
            // The first bank is physical. Align after the live page check so
            // byte and halfword loads retain their position within the word.
            ...get(0), ...constant(ramBusMask), Op.And, ...constant(base), Op.Sub, Op.LocalTee, offset,
            ...constant(Memory.EDRAM_SIZE), Op.LtU, ...this.read(useVramFastPath), Op.And, Op.If, voidType,
            ...get(offset), ...constant(pageShift), Op.ShrU, ...constant(2), Op.Shl,
            0xfe, 0x10, 2, ...unsignedLeb(this.vramPagesOffset), // i32.atomic.load
            Op.Eqz, Op.If, voidType,
            ...physicalReads(base),
            Op.End, Op.End, ...get(0), ...get(1), Op.Call, 0, Op.End,
        ];
    }

    vramStore(width: 1 | 2 | 4 = 4) {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const align = width === 4 ? 2 : width - 1;
        const storeOp = width === 4 ? Op.Store : width === 2 ? Op.Store16 : Op.Store8;
        // Keep the MMIO bit in the bounds check. The bus must also handle
        // translated banks and any page the GE can still supply.
        const address = [...get(0), ...constant(ramBusMask & (-1 << align)), Op.And];
        const offset = [...address, ...constant(base), Op.Sub];
        const group = [...address, ...constant(-vramWriteGroupSize), Op.And];
        const maskOffset = this.offsets[vramWriteMask];
        const groupMask = [
            Op.Const, 0, Op.I64Load, 2, ...maskOffset,
            Op.Const, 0, Op.I64Load, 2, ...this.offsets[vramWriteMask + 2], Op.I64Or,
        ];
        const maskHalf = [...address, ...constant(vramWriteGroupSize / 2), Op.And, ...constant(3), Op.ShrU];
        // Guest byte and halfword stores share one import. A word store
        // already calls its dedicated guard.
        const byteStore = width === 2 ? [
            ...get(2), ...constant(Op.Store8), Op.Eq, Op.If, voidType,
            ...get(0), ...get(1), ...get(2), Op.Call, vramByteStoreFunction, Op.Return, Op.End,
        ] : [];
        const wordStore = width === 2 && this.compactWordStores ? [
            ...get(2), ...constant(Op.Store), Op.Eq, Op.If, voidType,
            ...get(0), ...this.ramLimit, Op.If, voidType,
            ...get(0), ...constant(Memory.MASK & ~3), Op.And, ...get(1), Op.Store, 2, ...unsignedLeb(guestMemoryBase),
            Op.Else, ...get(0), ...get(1), Op.Call, vramStoreFunction, Op.End, Op.Return, Op.End,
        ] : [];
        const widthCheck = width === 2 ? [...get(2), ...constant(Op.Store16), Op.Eq, Op.And] : [];
        const pageShift = Math.log2(Memory.VRAM_PAGE_SIZE);
        return [
            0, ...wordStore, ...byteStore,
            // Scratchpad is coherent and has no GE ownership to resolve.
            ...this.scratchpadOffset(), ...constant(Memory.SCRATCHPAD_SIZE), Op.LtU, ...widthCheck, Op.If, voidType,
            ...address, ...get(1), storeOp, align, ...unsignedLeb(guestMemoryBase), Op.Return, Op.End,
            ...this.read(useVramFastPath), ...offset, ...constant(Memory.EDRAM_SIZE), Op.LtU, Op.And, ...widthCheck,
            Op.If, i32,
            ...groupMask, Op.I64Eqz, ...this.read(vramWriteBase), ...group, Op.Eq, Op.Or,
            ...offset, ...constant(pageShift), Op.ShrU, ...constant(2), Op.Shl,
            0xfe, 0x10, 2, ...unsignedLeb(this.vramPagesOffset), // i32.atomic.load
            Op.Eqz, Op.And,
            Op.Else, ...constant(0), Op.End,
            Op.If, voidType,
            ...address, ...get(1), storeOp, align, ...unsignedLeb(guestMemoryBase),
            ...this.write(vramWriteBase, group),
            // The aligned address selects the mask half and its byte lanes.
            ...maskHalf, ...maskHalf, Op.I64Load, 2, ...maskOffset,
            Op.I64Const, (1 << width) - 1, ...address, Op.ExtendU, Op.I64Shl, Op.I64Or, Op.I64Store, 2, ...maskOffset,
            Op.Else, ...get(0), ...get(1), ...(width === 2 ? get(2) : constant(storeOp)), Op.Call, 1, Op.End, Op.End,
        ];
    }

    private halfwordLoadRun(instructions: DecodedInstruction[], start: number, budget: number) {
        const first = instructions[start];
        const {rs, imm16} = first.instruction;
        const name = first.type.name;
        const limit = Math.min(4, budget, instructions.length - start);
        let count = 0;
        while (count < limit) {
            const {instruction, type} = instructions[start + count];
            if (type.name !== name || instruction.rs !== rs || instruction.imm16 !== imm16 + count * 2) break;
            count++;
            if (rs && instruction.rt === rs) break;
        }
        if (count < 3) return;

        const signed = name === 'lh';
        const span = (count - 1) * 2;
        const code = [
            ...this.read(rs), ...constant(imm16), Op.Add, ...constant(ramBusMask), Op.And,
            ...constant(Memory.MAIN_OFFSET), Op.Sub, Op.LocalTee, 2, ...constant(this.ramSize - span),
            Op.LtU, Op.If, voidType, ...get(2), ...constant(-2), Op.And, ...put(2),
        ];
        // Pack up to four GPR indices below the count in the bus call operand.
        let destinations = count << 20;
        for (let lane = 0; lane < count; lane++) {
            const register = instructions[start + lane].instruction.rt;
            destinations |= register << (lane * 5);
            const offset = unsignedLeb(guestMemoryBase + Memory.MAIN_OFFSET + lane * 2);
            code.push(...this.write(register, [...get(2), signed ? Op.Load16S : Op.Load16U, 1, ...offset]));
        }
        code.push(Op.Else,
            ...transfer(signed ? Transfer.LoadHalfwords : Transfer.LoadUnsignedHalfwords, destinations,
                [...this.read(rs), ...constant(imm16), Op.Add]),
            Op.End);
        return {code, count};
    }

    private hasScalarRamRun(instructions: DecodedInstruction[], start: number) {
        let length = 0;
        for (let i = start, end = Math.min(start + 64, instructions.length); i < end; i++) {
            const {type} = instructions[i];
            if (type.hasDelayedBranch || type.isSyscall || type.isBreak) break;
            length = isScalarRamOperation(type.name) ? length + 1 : 0;
            if (length === scalarRamMinLength) return true;
        }
        return false;
    }

    private scalarRamRun(instructions: DecodedInstruction[], start: number, budget: number) {
        if (budget < scalarRamMinLength) return;
        const windows = new Map<number, {low: number; high: number; local: number}>();
        const limit = Math.min(start + Math.min(budget, 32), instructions.length);
        let end = start, arithmetic = 0, accesses = 0;
        for (; end < limit; end++) {
            const {instruction, type} = instructions[end];
            if (floats[type.name]) {
                arithmetic++;
                continue;
            }
            if (type.name !== 'lwc1' && type.name !== 'swc1') break;
            const {rs, imm16} = instruction;
            let window = windows.get(rs);
            if (!window) {
                if (windows.size === 2) break;
                window = {low: imm16, high: imm16, local: 2 + windows.size};
                windows.set(rs, window);
            }
            if ((window.low ^ imm16) & 3) break;
            window.low = Math.min(window.low, imm16);
            window.high = Math.max(window.high, imm16);
            accesses++;
        }
        const count = end - start;
        if (count < scalarRamMinLength || arithmetic < 3 || accesses < 3) return;

        // These instructions leave their GPR bases unchanged. Prove that the
        // whole run uses ordinary RAM and the fast scalar mode before caching
        // FPRs, so none of its memory or arithmetic needs a host call.
        const code = [...this.read(scalarMode), Op.Eqz];
        for (const [rs, {low, high, local}] of windows) {
            code.push(...this.read(rs), ...constant(low), Op.Add, ...constant(ramBusMask), Op.And, Op.LocalTee, local,
                ...constant(Memory.MAIN_OFFSET), Op.Sub, ...constant(this.ramSize - (high - low)), Op.LtU, Op.And);
        }
        code.push(Op.If, voidType);
        for (const {local} of windows.values()) code.push(...get(local), ...constant(-4), Op.And, ...put(local));

        const dirty = new Set<number>();
        const read = (register: number, asFloat = false) => {
            if (!dirty.has(register)) return this.read(register + 32, asFloat ? Op.F32Load : Op.Load);
            const bits = get(this.firstExtraLocal + register);
            if (asFloat) bits.push(Op.F32ReinterpretI32);
            return bits;
        };
        const write = (register: number, bits: number[]) => {
            dirty.add(register);
            code.push(...bits, ...put(this.firstExtraLocal + register));
        };
        for (let i = start; i < end; i++) {
            const {instruction, type} = instructions[i];
            const operation = floats[type.name];
            if (operation) {
                const {fd, fs, ft} = instruction;
                write(fd, [...read(fs, true), ...read(ft, true), operation, Op.I32ReinterpretF32]);
                continue;
            }
            const {rs, rt, imm16} = instruction;
            const {local, low} = windows.get(rs)!;
            const offset = unsignedLeb(guestMemoryBase + imm16 - low);
            if (type.name === 'lwc1') write(rt, [...get(local), Op.Load, 2, ...offset]);
            else code.push(...get(local), ...read(rt), Op.Store, 2, ...offset);
        }
        for (const register of dirty) code.push(...this.write(register + 32, get(this.firstExtraLocal + register)));
        code.push(Op.Else);
        for (let i = start; i < end; i++) code.push(...this.instruction(instructions[i])!);
        code.push(Op.End);
        return {code, count};
    }

    private consecutiveWordVectorStart(instructions: DecodedInstruction[], start: number, end: number, descending: boolean) {
        if (start + 4 > end) return;
        const {instruction: first, type} = instructions[start];
        const last = instructions[start + 3].instruction;
        const step = descending && last.rt < first.rt ? -1 : 1;
        for (let lane = 1; lane < 4; lane++) {
            const next = instructions[start + lane];
            if (next.type !== type || next.instruction.rt !== first.rt + lane * step ||
                next.instruction.imm16 !== first.imm16 + lane * step * 4) return;
        }
        return step < 0 ? last : first;
    }

    private wordAccessRun(instructions: DecodedInstruction[], start: number, budget: number) {
        const {rs, imm16} = instructions[start].instruction;
        if (!rs) return;
        let end = start, low = imm16, high = imm16;
        const limit = Math.min(instructions.length, start + budget, start + 8);
        for (; end < limit; end++) {
            const {instruction, type} = instructions[end];
            // Equal alignment lets every access use a displacement from the same aligned address.
            if (instruction.rs !== rs || ((instruction.imm16 ^ imm16) & 3) || !isWordAccess(type.name)) break;
            low = Math.min(low, instruction.imm16);
            high = Math.max(high, instruction.imm16);
            if (type.name === 'lw' && instruction.rt === rs) {
                end++;
                break;
            }
        }
        const count = end - start, span = high - low;
        if (count < 3 || span >= this.ramSize) return;

        // The entire range must fit in one physical RAM alias or in scratchpad.
        const checkScratchpad = span < Memory.SCRATCHPAD_SIZE ? [
            Op.If, i32, ...constant(1), Op.Else, ...get(2), ...constant(Memory.SCRATCHPAD_OFFSET), Op.Sub,
            ...constant(Memory.SCRATCHPAD_SIZE - span), Op.LtU, Op.End,
        ] : [];
        const code = [
            ...this.read(rs), ...constant(low), Op.Add, ...constant(ramBusMask), Op.And, Op.LocalTee, 2,
            ...constant(Memory.MAIN_OFFSET), Op.Sub, ...constant(this.ramSize - span),
            Op.LtU, ...checkScratchpad, Op.If, voidType,
            ...get(2), ...constant(-4), Op.And, ...put(2),
        ];
        for (let i = start; i < end; i++) {
            const {instruction, type} = instructions[i];
            const registerBase = type.name.endsWith('c1') ? 32 : 0;
            const load = loads[type.name];
            const vector = this.simdEnabled ? this.consecutiveWordVectorStart(instructions, i, end, !load) : undefined;
            if (vector && (vector.rt || registerBase)) {
                // The guard covers all four words in coherent memory. The
                // low address maps to the low register in either guest order.
                const registers = this.offsets[registerBase + vector.rt];
                const offset = unsignedLeb(guestMemoryBase + vector.imm16 - low);
                if (load) code.push(...constant(0), ...get(2), ...simd(Simd.Load, 2, ...offset), ...simd(Simd.Store, 2, ...registers));
                else code.push(...get(2), ...constant(0), ...simd(Simd.Load, 2, ...registers), ...simd(Simd.Store, 2, ...offset));
                i += 3;
                continue;
            }
            const index = registerBase + instruction.rt;
            const offset = unsignedLeb(guestMemoryBase + instruction.imm16 - low);
            if (load) code.push(...this.write(index, [...get(2), Op.Load, 2, ...offset]));
            else code.push(...get(2), ...this.read(index), Op.Store, 2, ...offset);
        }

        // Resolve non-RAM accesses in guest order with their original bus addresses.
        code.push(Op.Else);
        for (let i = start; i < end; i++) {
            const {instruction, type} = instructions[i];
            const index = instruction.rt + (type.name.endsWith('c1') ? 32 : 0);
            const address = [...this.read(rs), ...constant(instruction.imm16), Op.Add];
            if (loads[type.name]) code.push(...this.write(index, [...address, ...constant(Op.Load), Op.Call, 0]));
            else code.push(...address, ...put(2), ...this.storeVramWord(index));
        }
        code.push(Op.End);
        return {code, count};
    }

    private vectorAccess(di: DecodedInstruction) {
        const {rs, IMM14, VT5_1, VT5_2} = di.instruction;
        const load = di.type.name.startsWith('lv'), quad = di.type.name.endsWith('.q');
        const kind = quad ? (load ? Transfer.LoadQuad : Transfer.StoreQuad) :
            (load ? Transfer.LoadScalar : Transfer.StoreScalar);
        const reg = quad ? VT5_1 : VT5_2;
        if (!this.shared) return transfer(kind, reg, [...this.read(rs), ...constant(IMM14 * 4), Op.Add]);
        const lanes = getVectorRegs(reg, quad ? VectorSize.Quad : VectorSize.Single);
        // Physical RAM ends on a quad boundary. One aligned range check
        // covers all lanes, including a transposed row. Keep raw NaN bits.
        const code = [...this.read(rs), ...constant(IMM14 * 4), Op.Add, Op.LocalTee, 2, ...this.ramLimit,
            ...get(2), ...constant(quad ? 15 : 3), Op.And, Op.Eqz, Op.And, Op.If, voidType,
            ...get(2), ...constant(Memory.MASK), Op.And, ...put(2)];
        if (quad && this.simdEnabled) {
            const offset = unsignedLeb(guestMemoryBase);
            if (load) code.push(...get(2), ...simd(Simd.Load, 4, ...offset), ...put(vectorResult), ...this.writeVector(lanes));
            else code.push(...get(2), ...this.readVector(lanes), ...simd(Simd.Store, 4, ...offset));
        } else {
            for (let lane = 0; lane < lanes.length; lane++) {
                const index = vfpuBase + lanes[lane];
                const offset = unsignedLeb(guestMemoryBase + lane * 4);
                if (load) code.push(...this.write(index, [...get(2), Op.Load, 2, ...offset]));
                else code.push(...get(2), ...this.read(index), Op.Store, 2, ...offset);
            }
        }
        return [...code, Op.Else, ...transfer(kind, reg, get(2)), Op.End];
    }

    private partialQuadAccess(di: DecodedInstruction) {
        const {rs, IMM14, VT5_1} = di.instruction;
        const op = di.type.name;
        const load = op === 'lvl.q' || op === 'lvr.q';
        const left = op === 'lvl.q' || op === 'svl.q';
        const kind = load ? (left ? Transfer.LoadQuadLeft : Transfer.LoadQuadRight) :
            (left ? Transfer.StoreQuadLeft : Transfer.StoreQuadRight);
        const address = [...this.read(rs), ...constant(IMM14 * 4), Op.Add];
        if (!this.shared) return transfer(kind, VT5_1, address);

        // Each transfer stays inside the aligned quad containing the address.
        // A left transfer ends at the addressed word and fills the last lanes.
        // A right transfer starts there and fills the first lanes.
        const code = [...address, Op.LocalTee, 2, ...this.ramLimit,
            ...get(2), ...constant(3), Op.And, Op.Eqz, Op.And, Op.If, voidType,
            ...get(2), ...constant(Memory.MASK), Op.And, ...put(2)];
        const lanes = getVectorRegs(VT5_1, VectorSize.Quad);
        for (let lane = 0; lane < lanes.length; lane++) {
            const displacement = (left ? lane - 3 : lane) * 4;
            if (displacement) {
                code.push(...get(2), ...constant(12), Op.And,
                    ...constant(left ? -displacement : 12 - displacement), left ? Op.GeU : Op.LeU,
                    Op.If, voidType);
            }
            const register = vfpuBase + lanes[lane];
            const offset = unsignedLeb(guestMemoryBase + displacement);
            if (load) code.push(...this.write(register, [...get(2), Op.Load, 2, ...offset]));
            else code.push(...get(2), ...this.read(register), Op.Store, 2, ...offset);
            if (displacement) code.push(Op.End);
        }
        return [...code, Op.Else, ...transfer(kind, VT5_1, get(2)), Op.End];
    }

    private vectorMove(di: DecodedInstruction, source = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const to = getVectorRegs(VD, size);
        const code: number[] = [];
        if (di.type.name === 'vmov') {
            // Read every input first. Masked outputs still latch the source;
            // invalid swizzles write signed zero and leave the latch alone.
            const from = getVectorRegs(VS, size);
            if (this.simdEnabled && size === VectorSize.Quad && source === 0xe4 && destination === 0) {
                return [...constant(0), ...this.readVector(from), Op.LocalTee, vectorResult,
                    ...simd(Simd.Store, 2, ...this.offsets[sourceLatch]), ...this.writeVector(to)];
            }
            const values = from.map((_, lane) => this.vectorLaneBits(from, source, lane));
            for (let i = 0; i < size; i++) {
                const bits = values[i];
                if (bits) code.push(...this.write(sourceLatch + i, bits));
            }
            for (let i = 0; i < size; i++) {
                if (destination & (1 << (8 + i))) continue;
                const bits = values[i] ? this.read(sourceLatch + i) : source & (1 << (16 + i)) ? signBit : constant(0);
                code.push(...this.write(vfpuBase + to[i], bits));
            }
        } else {
            const value = VfpuConstants[di.instruction.IMM5]?.value ?? 0;
            const bits = constant(MathFloat.reinterpretFloatAsInt(value));
            for (const lane of to) code.push(...this.write(vfpuBase + lane, bits));
        }
        return code;
    }

    private vectorInitialize(di: DecodedInstruction, source = 0, destination = 0) {
        const {VD, ONE_TWO: size} = di.instruction;
        const name = di.type.name;
        const selectors = name === 'vidt' ? vfpuIdentityMask(VD, size) : name === 'vone' ? 0x55 : 0;
        return getVectorRegs(VD, size).flatMap((reg, lane) => {
            if (destination & (1 << (8 + lane))) return [];
            // These instructions force the constant selectors. The source
            // prefix can still extend the constants or negate them.
            const index = (selectors >>> (2 * lane)) & 3;
            const extended = (source >>> (8 + lane)) & 1;
            const sign = source & (1 << (16 + lane)) ? -1 : 1;
            const value = Math.fround(sign * vfpuPrefixConstant(index, extended));
            const saturation = (destination >>> (2 * lane)) & 3;
            const result = saturation === 1 ? MathFloat.sat0(value) : saturation === 3 ? MathFloat.sat1(value) : value;
            return this.write(vfpuBase + reg, constant(MathFloat.reinterpretFloatAsInt(result)));
        });
    }

    private vectorConditionalMove(di: DecodedInstruction, sourcePrefix = 0xe4, targetPrefix = 0xe4, destPrefix = 0) {
        const {VD, VS, VCMOV_CC, ONE_TWO: size} = di.instruction;
        const source = getVectorRegs(VS, size), destination = getVectorRegs(VD, size);
        const invert = di.type.name === 'vcmovf' ? [Op.Eqz] : [];
        const masked = destPrefix >>> 8;
        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (masked & (1 << lane)) continue;
            const bit = VCMOV_CC === 6 ? lane : VCMOV_CC;
            code.push(Op.Const, 0, ...this.vectorLaneBits(source, sourcePrefix, lane, true)!,
                ...this.vectorLaneBits(destination, targetPrefix, lane, true)!,
                ...this.read(vectorCondition), ...constant(1 << bit), Op.And, ...invert, Op.Select,
                ...this.saturateVectorLane((destPrefix >>> (lane * 2)) & 3));
        }
        return this.storeVector(code, destination, masked);
    }

    private matrixConstant(di: DecodedInstruction) {
        const {VD, ONE_TWO: size} = di.instruction;
        const diagonal = di.type.name === 'vmzero' ? 0 : 0x3f800000;
        const offDiagonal = di.type.name === 'vmone' ? diagonal : 0;
        return getMatrixRegs(VD, size).flatMap((reg, cell) =>
            this.write(vfpuBase + reg, constant(cell % (size + 1) === 0 ? diagonal : offDiagonal)));
    }

    private matrixMove(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const code = getMatrixRegs(VS, size).flatMap(reg => [Op.Const, 0, ...this.read(vfpuBase + reg)]);
        return this.storeVector(code, getMatrixRegs(VD, size));
    }

    private vectorFloat(reg: number, keepSign = false) {
        return this.floatFromVectorBits(this.read(vfpuBase + reg), keepSign);
    }

    private floatFromVectorBits(bits: number[], keepSign: boolean) {
        // Dots and conversions flush to +0. Arithmetic preserves the zero sign.
        return [
            ...bits, Op.LocalTee, 2, ...(keepSign ? [...get(2), ...signBit, Op.And] : constant(0)),
            ...get(2), ...constant(0x7f800000), Op.And, Op.Select,
            Op.F32ReinterpretI32,
        ];
    }

    private vectorOperand(reg: number | undefined, keepSign = false) {
        if (reg === undefined) return [...constant(0), Op.F32ReinterpretI32, Op.F64PromoteF32];
        return [...this.vectorFloat(reg, keepSign), Op.F64PromoteF32];
    }

    private swizzleLanes(lanes: readonly number[], mask: number) {
        if (mask === 0xe4) return lanes;
        // Only a constant +0 may omit the register read. Still emit the
        // operation so signed zero and zero times infinity behave normally.
        return lanes.map((_, i) => mask & (1 << (12 + i)) ? undefined : lanes[(mask >>> (i * 2)) & 3]);
    }

    private storeVector(code: number[], d: readonly number[], maskedLanes = 0) {
        // Pop address/value pairs only after reading all inputs, including
        // scales and rows that overlap a destination column.
        for (let lane = d.length - 1; lane >= 0; lane--) {
            if (!(maskedLanes & (1 << lane))) code.push(Op.Store, 2, ...this.offsets[vfpuBase + d[lane]]);
        }
        return code;
    }

    private vectorSign(di: DecodedInstruction, source = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const input = getVectorRegs(VS, size), code: number[] = [];
        const maskedLanes = destination >>> 8;
        const prefix = source | (di.type.name === 'vneg' ? 0xf0000 : 0xf00);
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            code.push(Op.Const, 0, ...this.vectorLaneBits(input, prefix, lane, true)!);
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorSignum(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const input = getVectorRegs(VS, size), output = getVectorRegs(VD, size);
        const one = 0x3f800000, exponent = 0x7f800000;
        // A single SIMD store is cheaper than scattering four sign bits.
        if (this.simdEnabled && isContiguousQuad(output) && source === 0xe4 && target === 0xe4 && destination === 0) {
            return [
                ...this.readVector(input), Op.LocalTee, vectorSource,
                ...vectorSignBit, ...simd(Simd.And), ...simdConstant(one), ...simd(Simd.Or),
                ...get(vectorSource), ...vectorExponent, ...simd(Simd.And), ...vectorZero, ...simd(Simd.Ne32),
                ...simd(Simd.And), ...put(vectorResult), ...this.writeVector(output),
            ];
        }

        const code: number[] = [];
        const maskedLanes = destination >>> 8;
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            code.push(Op.Const, 0);
            const bits = this.vectorLaneBits(input, source, lane);
            if (!bits) {
                code.push(...constant(0));
                continue;
            }
            if (target & (0x100 << lane)) {
                // VSGN forces T to zero or its extended constant, three.
                // Preserve the NaN sign from S when subtracting the constant.
                const three = constant(target & (0x10000 << lane) ? 0xc0400000 : 0x40400000);
                code.push(...this.floatFromVectorBits(bits, true), ...three, Op.F32ReinterpretI32,
                    Op.F32Sub, Op.I32ReinterpretF32, ...get(2),
                    ...get(2), ...constant(0x7fffffff), Op.And, ...constant(exponent), Op.LeU, Op.Select);
            } else {
                code.push(...bits);
            }
            const clampNegative = ((destination >>> (lane * 2)) & 3) === 1;
            code.push(Op.LocalTee, 2, ...signBit, Op.And, ...constant(one), Op.Or, ...constant(0),
                ...get(2), ...constant(clampNegative ? 0xff800000 : exponent), Op.And,
                ...(clampNegative ? [Op.Const, 0, Op.GtS] : []), Op.Select);
        }
        return this.storeVector(code, output, maskedLanes);
    }

    private vectorExponent(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const name = di.type.name;
        const s = getVectorRegs(VS, size), t = getVectorRegs(VT, size);
        const result: number[] = [];
        const maskedLanes = destination >>> 8;
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            const bits = this.vectorLaneBits(s, source, lane);
            // VLGB and VWBN zero any lane whose S or T selection is invalid.
            const invalid = (name === 'vlgb' || name === 'vwbn') && (!bits || !this.vectorLaneBits(t, target, lane));
            result.push(Op.Const, 0);
            if (invalid) {
                result.push(...constant(0));
            } else {
                const value = bits ?? this.vectorLaneBits(s, source, lane, true)!;
                result.push(...(lane === 0 ? this.vectorExponentLane(di, value, t, target) : value));
            }
            result.push(...this.saturateVectorLane((destination >>> (lane * 2)) & 3));
        }
        return this.storeVector(result, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorExponentLane(di: DecodedInstruction, bits: number[], target: readonly number[], prefix: number) {
        const word = get(2);
        const setup = [...bits, ...put(2)];
        const exponent = [...word, ...constant(23), Op.ShrU, ...constant(255), Op.And];
        const mantissa = [...word, ...constant(0x7fffff), Op.And];
        const normal = [...exponent, ...constant(1), Op.Sub, ...constant(254), Op.LtU];
        switch (di.type.name) {
            case 'vsbz':
                return [...setup, ...mantissa, ...constant(0x3f800000), Op.Or, ...word,
                    ...word, ...constant(0x7f800000), Op.And, Op.Eqz, Op.Eqz,
                    ...exponent, ...constant(255), Op.Ne, ...mantissa, Op.Eqz, Op.Or, Op.And, Op.Select];
            case 'vlgb':
                return [...setup, ...exponent, ...constant(127), Op.Sub, Op.F32ConvertI32S, Op.I32ReinterpretF32,
                    ...constant(0xff800000), ...exponent, Op.Select, ...word, ...exponent, ...constant(255), Op.Ne, Op.Select];
            case 'vsbn':
                return [...setup, ...word, ...constant(0x807fffff), Op.And,
                    ...this.vectorLaneBits(target, prefix, 0, true)!, ...constant(127), Op.Add,
                    ...constant(23), Op.Shl, ...constant(0x7f800000), Op.And, Op.Or, ...word, ...normal, Op.Select];
        }

        const immediate = di.instruction.IMM8;
        const significand = [...mantissa, ...constant(0x800000), Op.Or];
        const replacement = constant(immediate << 23), shiftMask = constant(15), requested = constant(immediate);
        return [...setup, ...normal, Op.If, i32,
            ...word, ...signBit, Op.And, ...replacement, Op.Or,
            ...requested, ...exponent, Op.GtU, Op.If, i32,
                ...significand, ...requested, ...exponent, Op.Sub, ...shiftMask, Op.And, Op.ShrU,
            Op.Else,
                ...significand, ...exponent, ...requested, Op.Sub, ...shiftMask, Op.And, Op.Shl,
            Op.End,
            ...constant(0x7fffff), Op.And, Op.Or,
        Op.Else, ...word, ...replacement, Op.Or, Op.End];
    }

    private vectorLaneBits(registers: readonly number[], prefix: number, lane: number, missingIsZero = false) {
        const index = (prefix >>> (2 * lane)) & 3;
        const absolute = (prefix >>> (8 + lane)) & 1;
        const negate = prefix & (1 << (16 + lane));
        if (prefix & (1 << (12 + lane))) {
            const value = vfpuPrefixConstant(index, absolute);
            return constant(MathFloat.reinterpretFloatAsInt(negate ? -value : value));
        }
        const register = registers[index];
        if (register === undefined) return missingIsZero ? (negate ? signBit : constant(0)) : undefined;
        const bits = this.read(vfpuBase + register);
        if (!absolute && !negate) return bits;
        return [...bits, ...(absolute ? [...constant(0x7fffffff), Op.And] : []), ...(negate ? [...signBit, Op.Xor] : [])];
    }

    private vectorConvert(di: DecodedInstruction, source = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size, IMM5: shift} = di.instruction;
        const op = di.type.name, toFloat = op === 'vi2f';
        const from = getVectorRegs(VS, size), maskedLanes = destination >>> 8;
        const code: number[] = [];
        // A power of two preserves the significand. Any f32 overflow here
        // will saturate to the same signed integer as a double intermediate.
        const exponent = 127 + (toFloat ? -shift : shift);
        const scale = shift ? [...constant(exponent << 23), Op.F32ReinterpretI32, Op.F32Mul] : [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            code.push(Op.Const, 0);
            const bits = this.vectorLaneBits(from, source, lane, true)!;
            if (toFloat) {
                code.push(...bits, Op.F32ConvertI32S, ...scale, Op.I32ReinterpretF32,
                    ...this.saturateVectorLane((destination >>> (lane * 2)) & 3));
                continue;
            }
            // Float-to-integer conversions honor the D mask but ignore its saturation.
            code.push(...this.floatFromVectorBits(bits, false), ...scale);
            if (op === 'vf2in') code.push(Op.F32Nearest);
            if (op === 'vf2iu') code.push(Op.F32Ceil);
            if (op === 'vf2id') code.push(Op.F32Floor);
            // i32.trunc_sat_f32_s gives zero for NaN. PSP gives INT_MAX
            // for either sign of NaN. Local 2 still holds the input bits.
            code.push(Op.Misc, 0, ...constant(0x7fffffff), ...get(2), ...constant(0x7fffffff), Op.And,
                ...constant(0x7f800000), Op.LeU, Op.Select);
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private unpackShorts(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const count = Math.min(size, VectorSize.Pair);
        const from = getVectorRegs(VS, size), to = getVectorRegs(VD, count * 2);
        const unsigned = di.type.name === 'vus2i';
        const lowMask = unsigned ? [...constant(0xffff), Op.And] : [];
        const highShift = unsigned ? [...constant(1), Op.ShrU] : [];
        const code = from.flatMap((reg, lane) => this.write(sourceLatch + lane, this.read(vfpuBase + reg)));
        // Wider encodings expand the first two words. Latch the entire source
        // before any writes, including lanes recalled by later swizzles.
        for (let lane = 0; lane < count; lane++) {
            const word = this.read(sourceLatch + lane);
            code.push(...this.write(vfpuBase + to[2 * lane], [...word, ...lowMask, ...constant(unsigned ? 15 : 16), Op.Shl]),
                ...this.write(vfpuBase + to[2 * lane + 1], [...word, ...constant(0xffff0000), Op.And, ...highShift]));
        }
        return code;
    }

    private unpackBytes(di: DecodedInstruction) {
        const {VD, VS} = di.instruction;
        const signed = di.type.name === 'vc2i';
        const word = this.read(vfpuBase + VS);
        // Keep the original word for in-place expansion and for a later
        // unpack that selects an invalid source lane.
        const code = this.write(sourceLatch, [...word, Op.LocalTee, 2]);
        const to = getVectorRegs(VD, VectorSize.Quad);
        for (let lane = 0; lane < VectorSize.Quad; lane++) {
            const bits = get(2);
            if (signed) {
                if (lane < 3) bits.push(...constant(24 - 8 * lane), Op.Shl);
                if (lane) bits.push(...constant(0xff000000), Op.And);
            } else {
                if (lane) bits.push(...constant(8 * lane), Op.ShrU);
                bits.push(...constant(0xff), Op.And, ...constant(0x01010101), Op.Mul, ...constant(1), Op.ShrU);
            }
            code.push(...this.write(vfpuBase + to[lane], bits));
        }
        return code;
    }

    private packBytes(di: DecodedInstruction) {
        const {VD, VS} = di.instruction;
        const signed = di.type.name === 'vi2c';
        const from = getVectorRegs(VS, VectorSize.Quad);
        const bytes: number[] = [];
        for (let lane = 0; lane < VectorSize.Quad; lane++) {
            bytes.push(...this.read(vfpuBase + from[lane]));
            if (signed) {
                bytes.push(...constant(0xff000000), Op.And);
                if (lane < 3) bytes.push(...constant(24 - 8 * lane), Op.ShrU);
            } else {
                bytes.push(Op.LocalTee, 2, ...constant(0), ...get(2), ...constant(0), Op.GeS, Op.Select,
                    ...constant(23), Op.ShrU);
                if (lane) bytes.push(...constant(8 * lane), Op.Shl);
            }
            if (lane) bytes.push(Op.Or);
        }
        return this.write(vfpuBase + VD, bytes);
    }

    private packShorts(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const signed = di.type.name === 'vi2s';
        const from = getVectorRegs(VS, size);
        const clamp = signed ? [] : [Op.LocalTee, 2, ...constant(0), ...get(2), ...constant(0), Op.GeS, Op.Select];
        const half = (reg: number) => [...this.read(vfpuBase + reg), ...clamp, ...constant(signed ? 16 : 15), Op.ShrU];
        const code: number[] = [];
        for (let lane = 0; lane < size; lane += 2) {
            code.push(Op.Const, 0, ...half(from[lane]));
            if (lane + 1 < size) {
                code.push(...half(from[lane + 1]), ...constant(16), Op.Shl, Op.Or);
            }
        }
        // A final unpaired lane supplies the low half. Stage both words
        // before writing, since a destination column can overlap its source row.
        return this.storeVector(code, getVectorRegs(VD, (size + 1) >>> 1));
    }

    private saturateVectorLane(mode: number) {
        if (mode !== 1 && mode !== 3) return [];
        const upper = constant(0x3f800000);
        const lower = constant(mode === 1 ? 0 : 0xbf800000);
        // Select among the raw result and bounds. Ordered comparisons leave
        // NaN bits alone, and only [0, 1] saturation replaces negative zero.
        return [
            Op.LocalTee, 2, ...upper, ...get(2), Op.F32ReinterpretI32,
            ...upper, Op.F32ReinterpretI32, Op.F32Gt, Op.Eqz, Op.Select,
            ...lower, ...get(2), Op.F32ReinterpretI32,
            ...lower, Op.F32ReinterpretI32, mode === 1 ? Op.F32Le : Op.F32Lt, Op.Eqz, Op.Select,
        ];
    }

    private vectorSaturate(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const saturation = this.saturateVectorLane(di.type.name === 'vsat0' ? 1 : 3);
        const code = getVectorRegs(VS, size).flatMap(reg => [Op.Const, 0, ...this.read(vfpuBase + reg), ...saturation]);
        return this.storeVector(code, getVectorRegs(VD, size));
    }

    private vectorComplement(di: DecodedInstruction) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const one = [...constant(0x3f800000), Op.F32ReinterpretI32, Op.F64PromoteF32];
        const result = this.arithmeticBits();
        const code = getVectorRegs(VS, size).flatMap(reg =>
            [Op.Const, 0, ...one, ...this.vectorOperand(reg, true), Op.F64Sub, ...result]);
        return this.storeVector(code, getVectorRegs(VD, size));
    }

    private vectorSaturatedComplement(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const input = getVectorRegs(VS, size), output = size === VectorSize.Single ? VectorSize.Pair : VectorSize.Quad;
        const left = (source & ~0xf00ff) | 0x50050;
        const right = (target & ~0xff) | 0xf011;
        const maskedLanes = destination >>> 8;
        const code: number[] = [];
        for (let lane = 0; lane < output; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            code.push(Op.Const, 0,
                ...this.floatFromVectorBits(this.vectorLaneBits(input, left, lane, true)!, true), Op.F64PromoteF32,
                ...this.vectorLaneBits(input, right, lane)!, Op.F32ReinterpretI32, Op.F64PromoteF32, Op.F64Add,
                ...f64Zero, Op.F64Max, ...vectorWeightConstants[1], Op.F64Min, ...this.arithmeticBits());
        }
        // The instruction saturates its own results. D can only mask lanes.
        return this.storeVector(code, getVectorRegs(VD, output), maskedLanes);
    }

    private vectorArithmetic(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        if (di.type.name === 'vdiv') return this.vectorDivide(di, source, target, destination);
        if (this.simdEnabled && di.instruction.ONE_TWO >= VectorSize.Triple && source === 0xe4 && target === 0xe4 && destination === 0) {
            return this.vectorArithmeticSimd(di);
        }
        return this.vectorArithmeticScalar(di, source, target, destination);
    }

    private flushVectorDenormals(local: number) {
        return [
            ...get(local), ...get(local), ...vectorExponent, ...simd(Simd.And), ...vectorZero, ...simd(Simd.Ne32),
            ...vectorSignBit, ...simd(Simd.Or), ...simd(Simd.And),
        ];
    }

    private vectorButterfly(di: DecodedInstruction, wide: boolean) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        const source = getVectorRegs(VS, size), destination = getVectorRegs(VD, size);
        const distance = wide ? 2 : 1;
        if (this.simdEnabled && size === VectorSize.Quad) {
            const {signs, shuffle} = butterflyLanes[Number(wide)];
            return [
                ...this.readVector(source), ...put(vectorSource),
                ...get(vectorSource), ...get(vectorSource), ...shuffle, ...put(vectorTarget),
                ...this.flushVectorDenormals(vectorSource), ...signs, ...simd(Simd.Xor),
                ...this.flushVectorDenormals(vectorTarget), ...simd(Simd.AddFloat), ...put(vectorResult),
                ...vectorNaN, ...this.flushVectorDenormals(vectorResult),
                ...get(vectorResult), ...get(vectorResult), ...simd(Simd.NeFloat), ...simd(Simd.Select),
                ...put(vectorResult), ...this.writeVector(destination),
            ];
        }
        const result = this.arithmeticBits();
        const code = source.flatMap((reg, lane) => [
            Op.Const, 0, ...this.vectorOperand(reg, true), ...(lane & distance ? [Op.F64Neg] : []),
            ...this.vectorOperand(source[lane ^ distance], true), Op.F64Add, ...result,
        ]);
        return this.storeVector(code, destination);
    }

    private vectorArithmeticSimd(di: DecodedInstruction) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const name = di.type.name;
        const op = name === 'vadd' ? Simd.AddFloat : name === 'vsub' ? Simd.SubFloat : Simd.MulFloat;
        const t = name === 'vscl' ? [...this.read(vfpuBase + VT), ...simd(Simd.Splat32)] : this.readVector(getVectorRegs(VT, size));
        const code = [
            ...this.readVector(getVectorRegs(VS, size)), ...put(vectorSource), ...t, ...put(vectorTarget),
            ...this.flushVectorDenormals(vectorSource), ...this.flushVectorDenormals(vectorTarget), ...simd(op), ...put(vectorResult),
        ];
        if (op === Simd.MulFloat) {
            // A product can round from below the normal range up to its
            // boundary. VFPU flushes the exact result before rounding.
            code.push(...get(vectorResult), ...simd(Simd.AbsFloat), ...vectorMinNormal, ...simd(Simd.Eq32), ...simd(Simd.AnyTrue),
                Op.If, voidType, ...transfer(Transfer.Vector, vectorIndex.get(name)!, constant(di.instruction.IDATA)), Op.Else);
        }
        code.push(...vectorNaN);
        if (op === Simd.MulFloat) {
            code.push(...get(vectorSource), ...get(vectorTarget), ...simd(Simd.Xor), ...vectorSignBit,
                ...simd(Simd.And), ...simd(Simd.Or));
        }
        code.push(...this.flushVectorDenormals(vectorResult), ...get(vectorResult), ...get(vectorResult), ...simd(Simd.NeFloat),
            ...simd(Simd.Select), ...put(vectorResult), ...this.writeVector(getVectorRegs(VD, size)));
        if (op === Simd.MulFloat) code.push(Op.End);
        return code;
    }

    private vectorArithmeticScalar(di: DecodedInstruction, source: number, target: number, destination: number) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const name = di.type.name;
        const op = name === 'vadd' ? Op.F64Add : name === 'vsub' ? Op.F64Sub : Op.F64Mul;
        const scalar = name === 'vscl';
        const s = getVectorRegs(VS, size);
        // VSCL broadcasts the scalar's physical lane, including when a
        // prefix turns some of its uses into constants.
        const t = scalar ? [VT, VT, VT, VT] : getVectorRegs(VT, size);
        if (scalar) target = (target & ~0xff) | (((VT >>> 5) & 3) * 0x55);
        const maskedLanes = destination >>> 8;
        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            const a = this.vectorLaneBits(s, source, lane, scalar);
            const b = this.vectorLaneBits(t, target, lane);
            code.push(Op.Const, 0);
            if (!a || !b) code.push(...constant(0));
            else {
                code.push(...this.vectorBinaryBits(a, b, op, op === Op.F64Mul),
                    ...this.saturateVectorLane((destination >>> (lane * 2)) & 3));
            }
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorDivide(di: DecodedInstruction, source: number, target: number, destination: number) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const left = getVectorRegs(VS, size), right = getVectorRegs(VT, size);
        const last = size - 1;
        // VDIV applies the X prefix of each operand to the final component alone.
        const maskedLanes = ((destination >>> 8) & 1) << last;
        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            const a = lane === last ? this.vectorLaneBits([left[lane]], source, 0) : this.read(vfpuBase + left[lane]);
            const b = lane === last ? this.vectorLaneBits([right[lane]], target, 0) : this.read(vfpuBase + right[lane]);
            code.push(Op.Const, 0);
            if (!a || !b) code.push(...constant(0));
            else {
                code.push(...this.vectorBinaryBits(a, b, Op.F64Div, true));
                if (lane === last) code.push(...this.saturateVectorLane(destination & 3));
            }
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorBinaryBits(a: number[], b: number[], op: Op, signedNaN: boolean) {
        const nanSign = signedNaN ? [...a, ...b, Op.Xor, ...signBit, Op.And, Op.Or] : [];
        return [
            ...this.floatFromVectorBits(a, true), Op.F64PromoteF32,
            ...this.floatFromVectorBits(b, true), Op.F64PromoteF32, op,
            ...this.arithmeticBits(nanSign),
        ];
    }

    private vectorOrderKey(bits: number[]) {
        const magnitudeMask = constant(0x7fffffff);
        // Reverse the order of negative magnitudes while keeping the sign.
        // Both zero encodings and denormals compare equal, but stores use the
        // original bits, including the payload and sign of a NaN.
        return [
            ...bits, Op.LocalTee, 2, ...get(2), ...constant(31), Op.ShrS, ...magnitudeMask, Op.And, Op.Xor,
            ...constant(0), ...get(2), ...magnitudeMask, Op.And, ...constant(0x00800000), Op.GeU, Op.Select,
        ];
    }

    private vectorMinMax(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const s = getVectorRegs(VS, size), t = getVectorRegs(VT, size);
        const operation = di.type.name === 'vmin' ? Op.LtS : Op.GtS;
        const maskedLanes = destination >>> 8;
        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            const a = this.vectorLaneBits(s, source, lane), b = this.vectorLaneBits(t, target, lane);
            code.push(Op.Const, 0);
            if (!a || !b) code.push(...constant(0));
            else code.push(...a, ...b, ...this.vectorOrderKey(a), ...this.vectorOrderKey(b), operation, Op.Select);
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorSetCompare(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const s = getVectorRegs(VS, size), t = getVectorRegs(VT, size), d = getVectorRegs(VD, size);
        const op = di.type.name;
        const threeWay = op === 'vscmp';
        const maskedLanes = destination >>> 8;
        if (!threeWay && this.simdEnabled && size >= VectorSize.Triple && source === 0xe4 && target === 0xe4 && !maskedLanes) {
            const flush = (local: number) => [
                ...get(local), ...get(local), ...vectorExponent, ...simd(Simd.And), ...vectorZero,
                ...simd(Simd.Ne32), ...simd(Simd.And),
            ];
            return [
                ...this.readVector(s), ...put(vectorSource), ...this.readVector(t), ...put(vectorTarget),
                ...flush(vectorSource), ...flush(vectorTarget), ...simd(op === 'vslt' ? Simd.LtFloat : Simd.GeFloat),
                ...simdConstant(0x3f800000), ...simd(Simd.And), ...put(vectorResult), ...this.writeVector(d),
            ];
        }

        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            const a = this.vectorLaneBits(s, source, lane), b = this.vectorLaneBits(t, target, lane);
            code.push(Op.Const, 0);
            if (!a || !b) code.push(...constant(0));
            else if (threeWay) {
                const clampNegative = ((destination >>> (lane * 2)) & 3) === 1;
                // VSCMP uses the same order as VMIN/VMAX. Compare signed
                // keys without overflowing when opposite signs are far apart.
                code.push(...this.vectorOrderKey(a), Op.ExtendS, ...this.vectorOrderKey(b), Op.ExtendS, Op.I64Sub,
                    Op.F32ConvertI64S, Op.I32ReinterpretF32, ...put(2),
                    ...get(2), ...signBit, Op.And, ...constant(0x3f800000), Op.Or, ...constant(0),
                    ...get(2), ...(clampNegative ? [...constant(0), Op.GtS] : []), Op.Select);
            } else {
                code.push(...this.floatFromVectorBits(a, false), ...this.floatFromVectorBits(b, false),
                    op === 'vslt' ? Op.F32Lt : Op.F32Ge, Op.F32ConvertI32S, Op.I32ReinterpretF32);
            }
        }
        return this.storeVector(code, d, maskedLanes);
    }

    private arithmeticBits(nanSign: number[] = []) {
        const result = this.firstFloatLocal;
        return [
            Op.LocalTee, result, ...get(result), Op.F64Ne, Op.If, i32, ...constant(0x7f800001), ...nanSign,
            // vfpuArithmeticBits tests for underflow before f32 rounding.
            Op.Else, ...get(result), Op.F32DemoteF64, Op.I32ReinterpretF32, Op.LocalTee, 2,
            ...get(2), ...signBit, Op.And, ...get(result), ...biasedExponent, ...constant(minNormalExponent), Op.GeU,
            Op.Select, Op.End,
        ];
    }

    private matrixScale(di: DecodedInstruction, source = 0xe4) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        const from = getMatrixRegs(VS, size);
        const last = (size - 1) * size;
        const finalRow = this.swizzleLanes(from.slice(last), source);
        const factor = getVectorRegs(VT, VectorSize.Single)[0];
        const scale = this.firstFloatLocal + 1;
        const code = [...this.read(vfpuBase + factor, Op.F32Load), Op.F64PromoteF32, ...put(scale)];
        const bits = this.arithmeticBits();
        for (let i = 0; i < from.length; i++) {
            const reg = i < last ? from[i] : finalRow[i - last];
            // VMSCL keeps denormal inputs and uses an unsigned VFPU NaN result.
            const input = reg === undefined ? [...constant(0), Op.F32ReinterpretI32] : this.read(vfpuBase + reg, Op.F32Load);
            code.push(Op.Const, 0, ...input, Op.F64PromoteF32, ...get(scale), Op.F64Mul, ...bits);
        }
        return this.storeVector(code, getMatrixRegs(VD, size));
    }

    private prefixedVector(prefixes: DecodedInstruction[], op: DecodedInstruction, prefixesClear?: boolean) {
        const name = op.type.name;
        const sign = name === 'vneg' || name === 'vabs';
        const signum = name === 'vsgn';
        const arithmetic = vectorArithmetic.has(name);
        const minMax = name === 'vmin' || name === 'vmax';
        const setCompare = vectorSetComparisons.has(name);
        const compare = name === 'vcmp';
        const sum = name === 'vfad' || name === 'vavg';
        const move = name === 'vmov', convert = vectorConversions.has(name), initialize = vectorInitializers.has(name);
        const conditional = name === 'vcmovt' || name === 'vcmovf';
        const sqrt = name === 'vsqrt' && this.tableBytes >= mathTablesSize;
        const asin = name === 'vasin' && this.tableBytes >= arcSineTablesSize;
        const halfCross = name === 'vcrs.t', determinant = name === 'vdet', pairCross = name === 'vcrsp.p';
        const exponent = vectorExponentOps.has(name), saturatedComplement = name === 'vsocp';
        const readsLaneBits = sign || signum || arithmetic || minMax || setCompare || sum || move || convert || conditional || sqrt || asin ||
            halfCross || determinant || pairCross || exponent || saturatedComplement;
        if (!readsLaneBits && !compare && !initialize && name !== 'vdot' && name !== 'vmscl') return;
        let s = 0xe4, t = 0xe4, d = 0;
        for (const prefix of prefixes) {
            const bits = prefix.instruction.IDATA;
            if (prefix.type.name === 'vpfxs') s = bits & 0xfffff;
            else if (prefix.type.name === 'vpfxt') t = bits & 0xfffff;
            else d = bits & 0xfff;
        }
        if (!compare && !initialize && !conditional && !sqrt && !asin &&
            ((!arithmetic && !setCompare && !sum && !convert && !signum && !halfCross && !determinant &&
                !pairCross && !exponent && !saturatedComplement && (d & 0x55)) ||
                (d && !readsLaneBits))) return;
        if (name === 'vmscl') {
            const size = op.instruction.ONE_TWO;
            // VMSCL broadcasts T and this path accepts only plain S swizzles and zero literals.
            if (t > 0xff || (s & 0xf0f00)) return;
            for (let i = 0; i < size; i++) {
                const index = (s >>> (i * 2)) & 3;
                const literal = s & (1 << (12 + i));
                if (literal ? index !== 0 : index >= size) return;
            }
        }
        // A linked block may inherit prefixes. Replay the original sequence
        // in that case and for exceptional dot products.
        const call = (di: DecodedInstruction) => transfer(Transfer.Vector, vectorIndex.get(di.type.name)!, constant(di.instruction.IDATA));
        const consumerFallback = compare ? transfer(Transfer.Compare, op.PC, constant(op.instruction.IDATA)) : call(op);
        const fallback = [...prefixes.flatMap(call), ...consumerFallback];
        const fast = initialize ? this.vectorInitialize(op, s, d) :
            compare ? this.emitVectorComparison(op, s, t) : sign ? this.vectorSign(op, s, d) :
            signum ? this.vectorSignum(op, s, t, d) : minMax ? this.vectorMinMax(op, s, t, d) :
            setCompare ? this.vectorSetCompare(op, s, t, d) : sum ? this.vectorSum(op, fallback, s, t, d) :
            move ? this.vectorMove(op, s, d) : convert ? this.vectorConvert(op, s, d) :
            conditional ? this.vectorConditionalMove(op, s, t, d) :
            sqrt ? this.vectorUnaryMath(op, TableMathOperation.Sqrt, rootImport, false, s, d) :
            asin ? this.vectorUnaryMath(op, VfpuMathOperation.ArcSine, trigImport, false, s, d) :
            halfCross ? this.vectorHalfCross(op, s, t, d) :
            pairCross ? this.vectorCrossPair(op, fallback, s, t, d) :
            exponent ? this.vectorExponent(op, s, t, d) :
            saturatedComplement ? this.vectorSaturatedComplement(op, s, t, d) :
            determinant || name === 'vdot' ? this.vectorDot(op, fallback, s, t, d) :
            name === 'vmscl' ? this.matrixScale(op, s) : this.vectorArithmetic(op, s, t, d);
        if (prefixesClear) return fast;
        return [...this.read(useVectorHelper), Op.If, voidType, ...fallback, Op.Else, ...fast, Op.End];
    }

    private vectorDot(di: DecodedInstruction, fallback: number[], source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT, ONE_TWO: size} = di.instruction;
        if (destination & 0x100) return [];
        const s = getVectorRegs(VS, size), t = getVectorRegs(VT, size);
        const determinant = di.type.name === 'vdet';
        const targetPrefix = determinant ? (target & ~0x0f) | 0x01 : target;
        const prefixed = source !== 0xe4 || target !== 0xe4;
        const code: number[] = [];
        const zeroTerms: number[] = [];
        const isZero = (bits: number[]) => [...bits, ...constant(0x7f800000), Op.And, Op.Eqz];
        // Prefixes can select a register or constant beyond the written width.
        // Accumulate left to right and retain zero times infinity or NaN.
        for (let lane = 0; lane < (prefixed || determinant ? VectorSize.Quad : size); lane++) {
            const addend = !prefixed && di.type.name === 'vhdp' && lane === size - 1;
            const left = this.vectorLaneBits(s, source, lane);
            const right = this.vectorLaneBits(t, targetPrefix, lane);
            if (lane >= size && !left && !right) continue;
            if (!addend) {
                code.push(...this.floatFromVectorBits(
                    determinant && lane === 1 && left ? [...left, ...signBit, Op.Xor] : left ?? constant(0), false),
                Op.F64PromoteF32);
            }
            code.push(...this.floatFromVectorBits(right ?? constant(0), false), Op.F64PromoteF32);
            if (!addend) code.push(Op.F64Mul);
            if (lane) code.push(Op.F64Add);
            if (!right || (!addend && !left)) continue;
            const previousTerms = zeroTerms.length > 0;
            if (!addend) zeroTerms.push(...isZero(left!));
            zeroTerms.push(...isZero(right));
            if (!addend) zeroTerms.push(Op.Or);
            if (previousTerms) zeroTerms.push(Op.And);
        }
        const retry = [
            ...get(this.firstFloatLocal), ...f64Zero, Op.F64Eq,
            Op.If, i32, ...(zeroTerms.length ? zeroTerms : constant(1)), Op.Else, ...constant(0), Op.End,
            // A zero sum with no nonzero products is +0. Other zero sums
            // can cancel differently in the PSP's narrower accumulator.
            Op.If, voidType, ...this.write(vfpuBase + VD, constant(0)), Op.Else, ...fallback, Op.End,
        ];
        return this.writeNormalDot(code, VD, retry, destination & 3);
    }

    private vectorSum(di: DecodedInstruction, fallback: number[], source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, ONE_TWO: size} = di.instruction;
        if (destination & 0x100) return [];
        const average = di.type.name === 'vavg';
        // The hardware forces T to constants. VFAD keeps its absolute bits,
        // whereas VAVG uses them to select the scale for the vector width.
        const weights = average ? (target & ~0xfff) | vfpuAverageWeights[size] : (target & ~0xff) | 0xf055;
        const input = getVectorRegs(VS, size);
        const code: number[] = [];
        for (let lane = 0; lane < VectorSize.Quad; lane++) {
            const bits = this.vectorLaneBits(input, source, lane);
            if (!bits) continue;
            const sum = code.length > 0;
            const swizzle = (weights >>> (lane * 2)) & 3;
            const extended = (weights >>> (8 + lane)) & 1;
            const negate = (weights >>> (16 + lane)) & 1;
            const weight = swizzle | (extended << 2) | (negate << 3);
            code.push(...this.floatFromVectorBits(bits, false), Op.F64PromoteF32);
            if (weight === 9) code.push(Op.F64Neg);
            else if (weight !== 1) code.push(...vectorWeightConstants[weight], Op.F64Mul);
            if (sum) code.push(Op.F64Add);
        }
        if (!code.length) return this.write(vfpuBase + VD, constant(0));
        return this.writeNormalDot(code, VD, fallback, destination & 3);
    }

    private writeNormalDot(code: number[], destination: number, fallback: number[], saturation = 0) {
        // Only accept finite sums with |sum| >= 2^-126. Check the biased f64
        // exponent in one unsigned comparison. Leave overlapping inputs intact
        // until we know the PSP cancellation and exception helper isn't needed.
        const result = this.firstFloatLocal;
        const value = [...get(result), Op.F32DemoteF64];
        const store = saturation ? this.write(vfpuBase + destination,
            [...value, Op.I32ReinterpretF32, ...this.saturateVectorLane(saturation)]) :
            this.write(vfpuBase + destination, value, Op.F32Store);
        code.push(Op.LocalTee, result, ...normalDotResult,
            Op.If, voidType, ...store,
            Op.Else, ...fallback, Op.End);
        return code;
    }

    private writeVectorDots(code: number[], output: readonly number[], firstResult: number, fallback: number[],
                            firstCrossProduct?: number) {
        // Check all lanes before modifying any operand. Exceptional results
        // must be recomputed from the original registers.
        for (let lane = 0; lane < output.length; lane++) {
            const result = get(firstResult + lane);
            code.push(...result, ...normalDotResult);
            if (firstCrossProduct !== undefined) {
                // For a - b, a zero result with a zero first term proves
                // both terms were zero. Nonzero terms may cancel differently on PSP.
                code.push(...result, Op.F64Abs, ...get(firstCrossProduct + lane), Op.F64Abs, Op.F64Add,
                    ...f64Zero, Op.F64Eq, Op.Or);
            }
            if (lane) code.push(Op.And);
        }
        code.push(Op.If, voidType);
        for (let lane = 0; lane < output.length; lane++) {
            code.push(...this.write(vfpuBase + output[lane], [...get(firstResult + lane), Op.F32DemoteF64], Op.F32Store));
        }
        code.push(Op.Else, ...fallback, Op.End);
        return code;
    }

    private vectorCross(di: DecodedInstruction, fallback: number[]) {
        const {VD, VS, VT} = di.instruction;
        const size = VectorSize.Triple;
        const output = getVectorRegs(VD, size), s = getVectorRegs(VS, size), t = getVectorRegs(VT, size);
        const firstResult = this.firstFloatLocal, firstProduct = firstResult + size;
        this.floatLocals = Math.max(this.floatLocals, 2 * size);
        const operand = (reg: number, lane: number) => {
            const written = output.indexOf(reg);
            // Later lanes are written first. An overlapping operand sees the
            // rounded f32 value of that lane, with denormals flushed.
            if (written <= lane) return this.vectorOperand(reg);
            return [...this.floatFromVectorBits([...get(firstResult + written), Op.F32DemoteF64, Op.I32ReinterpretF32], false),
                Op.F64PromoteF32];
        };
        const code: number[] = [];
        for (let lane = size - 1; lane >= 0; lane--) {
            const a = (lane + 1) % size, b = (lane + 2) % size;
            // An empty VFPU dot stores positive zero, even for -0 - +0.
            code.push(...operand(s[a], lane), ...operand(t[b], lane), Op.F64Mul, Op.LocalTee, firstProduct + lane,
                ...operand(s[b], lane), ...operand(t[a], lane), Op.F64Mul, Op.F64Sub,
                ...f64Zero, Op.F64Add, ...put(firstResult + lane));
        }
        return this.writeVectorDots(code, output, firstResult, fallback, firstProduct);
    }

    private vectorCrossPair(di: DecodedInstruction, fallback: number[], source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT} = di.instruction;
        const size = VectorSize.Pair, output = getVectorRegs(VD, size);
        const clearFirst = this.write(vfpuBase + output[0], constant(0));
        if (destination & 0x100) return clearFirst;
        // The pair encoding multiplies the third prefixed S lane by the third
        // prefixed T lane, whose register selector and negate are forced to zero.
        const left = this.vectorLaneBits(getVectorRegs(VS, size), source, 2, true)!;
        const right = this.vectorLaneBits(getVectorRegs(VT, size), target & ~0xf00ff, 2, true)!;
        const product = [
            ...this.floatFromVectorBits(left, false), Op.F64PromoteF32,
            ...this.floatFromVectorBits(right, false), Op.F64PromoteF32, Op.F64Mul,
        ];
        const retry = [
            ...get(this.firstFloatLocal), ...f64Zero, Op.F64Eq, Op.If, voidType,
            ...this.write(vfpuBase + output[1], constant(0)), Op.Else, ...fallback, Op.End,
        ];
        return [...this.writeNormalDot(product, output[1], retry, destination & 3), ...clearFirst];
    }

    private vectorHalfCross(di: DecodedInstruction, source = 0xe4, target = 0xe4, destination = 0) {
        const {VD, VS, VT} = di.instruction;
        const size = VectorSize.Triple;
        const input = getVectorRegs(VS, size), factors = getVectorRegs(VT, size);
        const sourcePrefix = (source & ~0x3f) | 0x09;
        const targetPrefix = (target & ~0x3f) | 0x12;
        const maskedLanes = destination >>> 8;
        const code: number[] = [];
        for (let lane = 0; lane < size; lane++) {
            if (maskedLanes & (1 << lane)) continue;
            // VCRS multiplies its operands before flushing a denormal result.
            code.push(Op.Const, 0,
                ...this.vectorLaneBits(input, sourcePrefix, lane)!, Op.F32ReinterpretI32, Op.F64PromoteF32,
                ...this.vectorLaneBits(factors, targetPrefix, lane)!, Op.F32ReinterpretI32, Op.F64PromoteF32,
                Op.F64Mul, ...this.arithmeticBits(), ...this.saturateVectorLane((destination >>> (lane * 2)) & 3));
        }
        return this.storeVector(code, getVectorRegs(VD, size), maskedLanes);
    }

    private vectorQuaternion(di: DecodedInstruction, fallback: number[]) {
        const {VD, VS, VT} = di.instruction;
        const size = VectorSize.Quad;
        const firstSource = this.firstFloatLocal, firstTarget = firstSource + size, firstResult = firstTarget + size;
        this.floatLocals = Math.max(this.floatLocals, size * 3);
        const code: number[] = [];
        for (const [vector, first] of [[VS, firstSource], [VT, firstTarget]]) {
            getVectorRegs(vector, size).forEach((reg, lane) => code.push(...this.vectorOperand(reg), ...put(first + lane)));
        }
        // Each row is a permutation of the target with one-based signed lanes.
        const targetLanes = [[4, 3, -2, 1], [-3, 4, 1, 2], [2, -1, 4, 3], [-1, -2, -3, 4]];
        targetLanes.forEach((row, result) => {
            row.forEach((target, lane) => {
                code.push(...get(firstSource + lane), ...get(firstTarget + Math.abs(target) - 1));
                if (target < 0) code.push(Op.F64Neg);
                code.push(Op.F64Mul);
                if (lane) code.push(Op.F64Add);
            });
            code.push(...put(firstResult + result));
        });
        return this.writeVectorDots(code, getVectorRegs(VD, size), firstResult, fallback);
    }

    private matrixProduct(di: DecodedInstruction, fallback: number[], size: VectorSize,
                          operation: 'transform' | 'multiply' | 'homogeneousDots') {
        const {VD, VS, VT, ONE_TWO} = di.instruction;
        const homogeneousDots = operation === 'homogeneousDots';
        const columns = operation === 'multiply' ? size : 1;
        const inputSize = homogeneousDots ? VectorSize.Triple : ONE_TWO;
        // VHDP uses the vector in S and reads one matrix column from T.
        const matrix = getMatrixRegs(homogeneousDots ? VT : VS, size);
        const input = columns === 1 ? getVectorRegs(homogeneousDots ? VS : VT, size) : getMatrixRegs(VT, size);
        const output = columns === 1 ? getVectorRegs(VD, size) : getMatrixRegs(VD, size);
        const firstInput = this.firstFloatLocal, firstResult = firstInput + size;
        const firstMatrix = firstResult + output.length;
        const cacheMatrix = columns > 1;
        this.floatLocals = Math.max(this.floatLocals, firstMatrix - firstInput + (cacheMatrix ? matrix.length : 0));
        const code: number[] = [];
        if (cacheMatrix) {
            for (let i = 0; i < matrix.length; i++) code.push(...this.vectorOperand(matrix[i]), ...put(firstMatrix + i));
        }
        for (let column = 0; column < columns; column++) {
            for (let lane = 0; lane < inputSize; lane++) {
                code.push(...this.vectorOperand(input[column * size + lane]), ...put(firstInput + lane));
            }
            for (let row = 0; row < size; row++) {
                for (let lane = 0; lane < size; lane++) {
                    const element = row * size + lane;
                    const left = cacheMatrix ? get(firstMatrix + element) : this.vectorOperand(matrix[element]);
                    code.push(...left);
                    // A homogeneous transform supplies +1 for the last term.
                    if (lane < inputSize) code.push(...get(firstInput + lane), Op.F64Mul);
                    if (lane) code.push(Op.F64Add);
                }
                code.push(...put(firstResult + column * size + row));
            }
        }
        if (homogeneousDots) return this.writeVectorDots(code, output, firstResult, fallback);
        // Validate every dot before overwriting either input. The fast JS
        // matrix operations accept exact zero and normalize it to positive zero.
        for (let i = 0; i < output.length; i++) {
            const result = get(firstResult + i);
            code.push(...result, ...normalDotResult, ...result, ...f64Zero, Op.F64Eq, Op.Or);
            if (i) code.push(Op.And);
        }
        code.push(Op.If, voidType);
        for (let i = 0; i < output.length; i++) {
            code.push(...this.write(vfpuBase + output[i], [...get(firstResult + i), ...f64Zero, Op.F64Add, Op.F32DemoteF64], Op.F32Store));
        }
        code.push(Op.Else, ...fallback, Op.End);
        return code;
    }

    private vectorCompare(di: DecodedInstruction, prefixesClear: boolean | undefined) {
        const fallback = transfer(Transfer.Compare, di.PC, constant(di.instruction.IDATA));
        if (prefixesClear === false) return fallback;
        const code = this.emitVectorComparison(di);
        if (prefixesClear) return code;
        return [...this.read(useVectorHelper), Op.If, voidType, ...fallback, Op.Else, ...code, Op.End];
    }

    private emitVectorComparison(di: DecodedInstruction, sourcePrefix = 0xe4, targetPrefix = 0xe4) {
        const {IMM4, VS, VT, ONE_TWO: size} = di.instruction;
        const lanes = (1 << size) - 1;
        const code: number[] = [];
        if (IMM4 === VCondition.FL || IMM4 === VCondition.TR) {
            code.push(...constant(IMM4 === VCondition.TR ? lanes : 0));
        } else {
            const source = getVectorRegs(VS, size);
            const compare = vectorComparisons[IMM4 as VCondition];
            const target = compare === undefined ? undefined : getVectorRegs(VT, size);
            for (let lane = 0; lane < size; lane++) {
                // VCMP sees out-of-range swizzles as zero, including on narrow vectors.
                const left = this.vectorLaneBits(source, sourcePrefix, lane, true)!;
                if (target && compare !== undefined) {
                    const right = this.vectorLaneBits(target, targetPrefix, lane, true)!;
                    code.push(...this.floatFromVectorBits(left, false), ...this.floatFromVectorBits(right, false), compare);
                } else {
                    const [limit, test] = vectorClassTests[IMM4 as keyof typeof vectorClassTests];
                    code.push(...left, ...constant(0x7fffffff), Op.And, ...constant(limit), test);
                }
                if (lane) code.push(...constant(lane), Op.Shl, Op.Or);
            }
        }
        // Keep the new condition available to linked code. Publish the last
        // compare and its read hazard before any JavaScript observer needs them.
        code.push(...put(2),
            ...this.write(previousVectorCondition, this.read(vectorCondition)),
            ...this.write(vectorCondition, [
                ...this.read(vectorCondition), ...constant(~(lanes | 0x30)), Op.And,
                ...get(2), Op.Or,
                ...get(2), ...constant(0), Op.Ne, ...constant(4), Op.Shl, Op.Or,
                ...get(2), ...constant(lanes), Op.Eq, ...constant(5), Op.Shl, Op.Or,
            ]),
            ...this.write(pendingComparePc, constant(di.PC)));
        return code;
    }

    private divide(rs: number, rt: number, signed: boolean) {
        const dividend = this.read(rs), divisor = this.read(rt);
        // Widen signed division so INT32_MIN / -1 wraps to the Allegrex result.
        const quotient = signed ? [...dividend, Op.ExtendS, ...divisor, Op.ExtendS, Op.I64DivS, Op.I32WrapI64]
            : [...dividend, ...divisor, Op.DivU];
        const zeroQuotient = signed ? [...constant(1), ...constant(-1), ...dividend, ...constant(0), Op.LtS, Op.Select]
            : [...constant(0xffff), ...constant(-1), ...dividend, ...constant(0xffff), Op.LeU, Op.Select];
        return [
            ...divisor, Op.If, voidType,
            ...this.write(lo, quotient),
            ...this.write(hi, [...dividend, ...divisor, signed ? Op.RemS : Op.RemU]),
            Op.Else,
            ...this.write(lo, zeroQuotient), ...this.write(hi, dividend),
            Op.End,
        ];
    }

    private writeInteger(code: number[], register: number, left: number[], right: number[], op: Op) {
        if (register) code.push(Op.Const, 0, ...left, ...right, op, Op.Store, 2, ...this.offsets[register]);
        else code.push(...left, ...right, op, Op.Drop);
    }

    reuseIntegerBodies() {
        const words = new Int32Array(4096);
        const bodies: number[][] = [];
        this.emitInteger = (di, code) => {
            // These integer operations depend on the encoding and register
            // layout. Their bytes can be shared across guest addresses.
            const word = di.instruction.IDATA | 0;
            if (!word) return true;
            const index = Math.imul(word ^ (word >>> 15), 0x9e3779b9) >>> 20;
            if (words[index] === word) {
                code.push(...bodies[index]);
                return true;
            }
            const start = code.length;
            if (!this.emitIntegerBody(di, code)) return false;
            bodies[index] = code.slice(start);
            words[index] = word;
            return true;
        };
    }

    private emitIntegerBody(di: DecodedInstruction, code: number[]) {
        const {instruction} = di;
        if (!instruction.IDATA) return true;
        const op = di.type.name;
        if (registerBinary[op]) {
            this.writeInteger(code, instruction.rd, this.read(instruction.rs), this.read(instruction.rt), registerBinary[op]);
        } else if (immediateBinary[op]) {
            const unsigned = op === 'andi' || op === 'ori' || op === 'xori';
            this.writeInteger(code, instruction.rt, this.read(instruction.rs),
                constant(unsigned ? instruction.u_imm16 : instruction.imm16), immediateBinary[op]);
        } else if (immediateShift[op]) {
            this.writeInteger(code, instruction.rd, this.read(instruction.rt), constant(instruction.fd), immediateShift[op]);
        } else if (op === 'sllv' || op === 'srlv' || op === 'srav' || op === 'rotrv') {
            this.writeInteger(code, instruction.rd, this.read(instruction.rt), this.read(instruction.rs), immediateShift[op.slice(0, -1)]);
        } else return false;
        return true;
    }

    private writeScalarExceptions(cause: number[]) {
        const flags = this.read(scalarExceptions);
        // Preserve the enables and sticky flags. An enabled exception sets
        // the current cause but does not add a sticky flag.
        return this.write(scalarExceptions, [
            ...cause, Op.LocalTee, 2, ...constant(12), Op.Shl,
            ...get(2), ...constant(2), Op.Shl, ...flags, ...constant(5), Op.ShrU, ...constant(-1), Op.Xor, Op.And,
            Op.Or, ...flags, ...constant(0xfff), Op.And, Op.Or,
        ]);
    }

    private scalarFloatToInt(fs: number, fd: number, round: Op) {
        const input = this.firstFloatLocal, rounded = input + 1;
        const valid = [...get(rounded), ...scalarIntMin, Op.F64Ge, ...get(rounded), ...scalarIntMax, Op.F64Le, Op.And];
        const cause = [
            ...valid, Op.If, i32,
                ...get(input), ...get(rounded), Op.F64Ne,
            Op.Else, ...constant(FpuException.Invalid), Op.End,
        ];
        return [
            ...this.read(fs + 32, Op.F32Load), Op.F64PromoteF32, Op.LocalTee, input, round, ...put(rounded),
            ...this.writeScalarExceptions(cause),
            // Saturation already matches both overflow signs. NaNs are the
            // exception, returning INT_MAX where trunc_sat would return zero.
            ...this.write(fd + 32, [
                ...get(rounded), Op.Misc, 2, ...constant(0x7fffffff),
                ...get(rounded), ...get(rounded), Op.F64Eq, Op.Select,
            ]),
        ];
    }

    private scalarIntToFloat(fs: number, fd: number) {
        const input = this.firstFloatLocal, rounded = input + 1;
        return [
            ...this.read(fs + 32), Op.F64ConvertI32S, Op.LocalTee, input, Op.F32DemoteF64,
            Op.F64PromoteF32, ...put(rounded),
            ...this.writeScalarExceptions([...get(rounded), ...get(input), Op.F64Ne]),
            ...this.write(fd + 32, [...get(rounded), Op.F32DemoteF64], Op.F32Store),
        ];
    }

    private scalarSquareRoot(fs: number, fd: number) {
        const input = this.firstFloatLocal, rounded = input + 1;
        return [
            ...this.read(fs + 32, Op.F32Load), Op.F64PromoteF32, Op.LocalTee, input, ...f64Zero, Op.F64Ge,
            ...this.read(scalarMode), ...constant(ScalarMode.Host), Op.Ne, Op.And, Op.If, voidType,
                ...get(input), Op.F64Sqrt, Op.F32DemoteF64, Op.F64PromoteF32, ...put(rounded),
                // Squaring a float32 result is exact at float64 precision.
                ...this.writeScalarExceptions([...get(rounded), ...get(rounded), Op.F64Mul, ...get(input), Op.F64Ne]),
                ...this.write(fd + 32, [...get(rounded), Op.F32DemoteF64], Op.F32Store),
            Op.Else,
                ...transfer(Transfer.Sqrt, fs, constant(fd)),
            Op.End,
        ];
    }

    private nearestScalarConversion(fast: number[], fallback: Transfer, fs: number, fd: number) {
        return [
            ...this.read(scalarMode), ...constant(ScalarMode.Host), Op.Eq, Op.If, voidType,
            ...transfer(fallback, fs, constant(fd)), Op.Else, ...fast, Op.End,
        ];
    }

    private scalarComparison(di: DecodedInstruction) {
        const {fs, ft, IDATA} = di.instruction;
        const left = this.read(fs + 32, Op.F32Load), right = this.read(ft + 32, Op.F32Load);
        const ordered = (op: Op) => [...left, ...right, op];
        let result: number[];
        switch (IDATA & 7) {
            case 0: result = constant(0); break;
            case 1: result = [...left, ...left, Op.F32Ne, ...right, ...right, Op.F32Ne, Op.Or]; break;
            case 2: result = ordered(Op.F32Eq); break;
            case 3: result = [...ordered(Op.F32Lt), ...ordered(Op.F32Gt), Op.Or, Op.Eqz]; break;
            case 4: result = ordered(Op.F32Lt); break;
            case 5: result = [...ordered(Op.F32Ge), Op.Eqz]; break;
            case 6: result = ordered(Op.F32Le); break;
            default: result = [...ordered(Op.F32Gt), Op.Eqz]; break;
        }
        return this.write(cc, result);
    }

    private instruction(di: DecodedInstruction, next?: DecodedInstruction, previous?: DecodedInstruction,
                        prefixesClear?: boolean): number[] | undefined {
        const {rs, rt, rd, fd, fs, ft, imm16, u_imm16} = di.instruction;
        const op = di.type.name;
        if (loads[op] || stores[op]) return this.access(di, loads[op] || stores[op]);
        // A CTC1 transfer refreshes the policy before the next operation, including across links.
        if (floats[op]) return [
            ...this.read(scalarMode), Op.If, voidType,
            ...constant(floats[op]), ...constant(di.instruction.IDATA), Op.Call, scalarImport + Number(this.shared),
            Op.Else,
            ...this.write(fd + 32, [
                ...this.read(fs + 32, Op.F32Load), ...this.read(ft + 32, Op.F32Load), floats[op],
            ], Op.F32Store),
            Op.End,
        ];
        if (di.isScalarFpuCompare) {
            return needsScalarCompareHandoff(next)
                ? transfer(Transfer.WriteScalarComparison, di.PC, constant(di.instruction.IDATA))
                : this.scalarComparison(di);
        }
        const vector = vectorIndex.get(op);
        if (vector !== undefined) {
            const fallback = transfer(Transfer.Vector, vector, constant(di.instruction.IDATA));
            if (prefixesClear === false) return fallback;
            let fast: number[];
            if (op === 'vrnds') fast = this.seedVectorRandom(di);
            else if (op === 'vrndi' || op === 'vrndf1' || op === 'vrndf2') {
                fast = this.vectorRandom(di, op === 'vrndi' ? 0 : op === 'vrndf1' ? 0x3f800000 : 0x40000000);
            } else if (op === 'vdiv') fast = this.vectorDivide(di, 0xe4, 0xe4, 0);
            else if (vectorSetComparisons.has(op)) fast = this.vectorSetCompare(di);
            else if (this.tableBytes >= mathTablesSize && (op === 'vrcp' || op === 'vnrcp' || op === 'vrsq' || op === 'vsqrt')) {
                const operation = op === 'vrsq' ? TableMathOperation.ReciprocalSqrt :
                    op === 'vsqrt' ? TableMathOperation.Sqrt : TableMathOperation.Reciprocal;
                fast = this.vectorUnaryMath(di, operation, rootImport, op === 'vnrcp');
            } else if (this.tableBytes >= exponentTablesSize && (op === 'vexp2' || op === 'vrexp2')) {
                fast = this.vectorUnaryMath(di, TableMathOperation.Exp2, rootImport, op === 'vrexp2');
            } else if (this.tableBytes >= logarithmTablesSize && op === 'vlog2') {
                fast = this.vectorLogarithm(di);
            } else if (op === 'vrot' && this.tableBytes >= mathTablesSize + sineSegments.byteLength) {
                fast = this.vectorRotate(di);
            } else if (this.tableBytes >= mathTablesSize + sineSegments.byteLength && (op === 'vsin' || op === 'vcos' || op === 'vnsin')) {
                const operation = op === 'vsin' ? VfpuTrigOperation.Sine :
                    op === 'vcos' ? VfpuTrigOperation.Cosine : VfpuTrigOperation.NegativeSine;
                fast = this.vectorUnaryMath(di, operation, trigImport);
            } else if (this.tableBytes >= arcSineTablesSize && op === 'vasin') {
                fast = this.vectorUnaryMath(di, VfpuMathOperation.ArcSine, trigImport);
            } else if (op === 'vbfy1' || op === 'vbfy2') {
                const wide = op === 'vbfy2', size = di.instruction.ONE_TWO;
                if (size !== VectorSize.Quad && (wide || size !== VectorSize.Pair)) return fallback;
                fast = this.vectorButterfly(di, wide);
            } else if (vectorInitializers.has(op)) fast = this.vectorInitialize(di);
            else if (vectorConversions.has(op)) fast = this.vectorConvert(di);
            else if (op === 'vsgn') fast = this.vectorSignum(di);
            else if (op === 'vi2s' || op === 'vi2us') fast = this.packShorts(di);
            else if (op === 'vs2i' || op === 'vus2i') fast = this.unpackShorts(di);
            else if (op === 'vcrs.t') fast = this.vectorHalfCross(di);
            else if (op === 'vcrsp.s') fast = this.write(vfpuBase + di.instruction.VD, constant(0));
            else if (vectorExponentOps.has(op)) fast = this.vectorExponent(di);
            else if (op === 'vsocp') fast = this.vectorSaturatedComplement(di);
            else if (!this.shared) return fallback;
            else switch (op) {
                case 'vmov': case 'vcst': fast = this.vectorMove(di); break;
                case 'vcmovt': case 'vcmovf': fast = this.vectorConditionalMove(di); break;
                case 'vabs': case 'vneg': fast = this.vectorSign(di); break;
                case 'vsat0': case 'vsat1': fast = this.vectorSaturate(di); break;
                case 'vocp': fast = this.vectorComplement(di); break;
                case 'vmidt': case 'vmzero': case 'vmone': fast = this.matrixConstant(di); break;
                case 'vmmov': fast = this.matrixMove(di); break;
                case 'vmscl': fast = this.matrixScale(di); break;
                case 'vadd': case 'vsub': case 'vmul': case 'vscl': fast = this.vectorArithmetic(di); break;
                case 'vmin': case 'vmax': fast = this.vectorMinMax(di); break;
                case 'vdot': case 'vhdp': case 'vdet': fast = this.vectorDot(di, fallback); break;
                case 'vfad': case 'vavg': fast = this.vectorSum(di, fallback); break;
                case 'vcrsp.p': fast = this.vectorCrossPair(di, fallback); break;
                case 'vcrsp.t': case 'vqmul': {
                    if (op === 'vqmul' && di.instruction.ONE_TWO !== VectorSize.Quad) return fallback;
                    fast = op === 'vcrsp.t' ? this.vectorCross(di, fallback) : this.vectorQuaternion(di, fallback);
                    break;
                }
                case 'vtfm2': case 'vtfm3': case 'vtfm4': {
                    const size = op === 'vtfm2' ? VectorSize.Pair : op === 'vtfm3' ? VectorSize.Triple : VectorSize.Quad;
                    const inputSize = di.instruction.ONE_TWO;
                    if (inputSize !== size && inputSize !== size - 1) return fallback;
                    fast = this.matrixProduct(di, fallback, size, 'transform');
                    break;
                }
                case 'vmmul': {
                    const size = di.instruction.ONE_TWO;
                    if (size === VectorSize.Single) return fallback;
                    fast = this.matrixProduct(di, fallback, size, 'multiply');
                    break;
                }
                case 'vc2i': case 'vuc2i':
                    if (di.instruction.ONE_TWO !== VectorSize.Single) return fallback;
                    fast = this.unpackBytes(di);
                    break;
                case 'vi2c': case 'vi2uc':
                    if (di.instruction.ONE_TWO !== VectorSize.Quad) return fallback;
                    fast = this.packBytes(di);
                    break;
                default: return fallback;
            }
            if (prefixesClear) return fast;
            return [...this.read(useVectorHelper), Op.If, voidType, ...fallback, Op.Else, ...fast, Op.End];
        }
        switch (op) {
            case 'break': return this.writeBreakHandoff(di.PC, false);
            case 'reserved': return this.writeReservedHandoff(di, false);
            case 'dbreak': return this.write(pendingHandoff, constant(di.PC | debugBreakHandoff));
            case 'eret': return this.write(pendingHandoff, constant(eretOpcode));
            case 'special3_nop': return [];
            // The memory bus already orders the emulated CPU's accesses.
            case 'sync': return [];
            // VFPU operations have already completed. Keep the instruction
            // in the cycle count and the PC gap between VCMP and MFVC.
            case 'vnop': case 'vsync': case 'vflush': return [];
            case 'vcmp': return this.vectorCompare(di, this.shared ? prefixesClear : false);
            case 'mfvc':
                if (!rt || di.instruction.IMM7 >= VFPU_CTRL.MAX) return [];
                // VCMP updates the branch condition immediately, but the next
                // MFVC still sees the old CC. A known intervening instruction
                // makes the block's copy safe to read without a host call.
                if (di.instruction.IMM7 === VFPU_CTRL.CC && previous && previous.type.name !== 'vcmp') {
                    return this.write(rt, this.read(vectorCondition));
                }
                return transfer(Transfer.ReadControl, di.PC, constant(di.instruction.IDATA));
            case 'vmfvc': {
                const index = di.instruction.VS;
                const destination = vfpuBase + di.instruction.VD;
                // VMFVC is not subject to the one-instruction VCMP read delay.
                if (index === VFPU_CTRL.CC) return this.write(destination, this.read(vectorCondition));
                if (index >= VFPU_CTRL.MAX) return this.write(destination, constant(0));
                return transfer(Transfer.ReadVectorControl, di.instruction.VD, constant(index));
            }
            case 'mtvc':
                if (writesDelayedVectorCondition(di)) {
                    return transfer(Transfer.WriteDelayedVectorCondition, di.PC, this.read(rt));
                }
                return transfer(Transfer.WriteVectorControl, di.instruction.IMM7, this.read(rt));
            case 'vmtvc':
                return transfer(Transfer.WriteVectorControl, di.instruction.IMM7, this.read(vfpuBase + di.instruction.VS));
            case 'cache':
                // Coherent RAM has no data-cache line to allocate or fill.
                if (this.shared && (rt === 0x18 || rt === 0x1e)) return [];
                return transfer(Transfer.Cache, rt, [...this.read(rs), ...constant(imm16), Op.Add]);
            case 'll': case 'sc': return transfer(op === 'll' ? Transfer.LoadLinked : Transfer.StoreConditional,
                rt, [...this.read(rs), ...constant(imm16), Op.Add]);
            case 'ext': return this.write(rt, [...this.read(rs), ...constant(di.instruction.pos), Op.ShrU,
                ...constant(BitUtils.mask(di.instruction.size_e)), Op.And]);
            case 'ins': {
                const {pos, size_i} = di.instruction;
                const mask = BitUtils.mask(size_i) << pos;
                return this.write(rt, [...this.read(rt), ...constant(~mask), Op.And,
                    ...this.read(rs), ...constant(pos), Op.Shl, ...constant(mask), Op.And, Op.Or]);
            }
            case 'viim': case 'vfim': {
                const register = di.instruction.VT;
                const bits = constant(op === 'viim' ? MathFloat.reinterpretFloatAsInt(imm16) : vfpuHalfToFloatBits(u_imm16));
                const fallback = transfer(Transfer.Immediate, register, bits);
                if (prefixesClear === false) return fallback;
                const fast = this.write(vfpuBase + register, bits);
                return prefixesClear ? fast : [...this.read(useVectorHelper), Op.If, voidType, ...fallback, Op.Else, ...fast, Op.End];
            }
            case 'lv.q': case 'sv.q': case 'lv.s': case 'sv.s': return this.vectorAccess(di);
            case 'lvl.q': case 'lvr.q': case 'svl.q': case 'svr.q': return this.partialQuadAccess(di);
            case 'mtv': return this.write(vfpuBase + di.instruction.VD, this.read(rt));
            case 'mfv': return this.write(rt, this.read(vfpuBase + di.instruction.VD));
            case 'round.w.s': case 'trunc.w.s': case 'ceil.w.s': case 'floor.w.s':
                return this.scalarFloatToInt(fs, fd, scalarRound[di.instruction.IDATA & 3]);
            case 'cvt.w.s': return this.nearestScalarConversion(
                this.scalarFloatToInt(fs, fd, Op.F64Nearest), Transfer.ConvertToInt, fs, fd);
            case 'cvt.s.w': return this.nearestScalarConversion(this.scalarIntToFloat(fs, fd), Transfer.Convert, fs, fd);
            case 'sqrt.s': return this.scalarSquareRoot(fs, fd);
            case 'lui': return this.write(rt, constant(u_imm16 << 16));
            case 'nor': return this.write(rd, [...this.read(rs), ...this.read(rt), Op.Or, ...constant(-1), Op.Xor]);
            case 'movn': case 'movz': return this.write(rd, [...this.read(rs), ...this.read(rd), ...this.read(rt),
                ...(op === 'movz' ? [Op.Eqz] : []), Op.Select]);
            case 'mfc1': return this.write(rt, this.read(fs + 32));
            case 'mtc1': return this.write(fs + 32, this.read(rt));
            case 'cfc1': return rt ? transfer(Transfer.ReadScalarControl, rt, constant(rd)) : [];
            case 'ctc1': return rd === 31 ? transfer(Transfer.WriteScalarControl, rd, this.read(rt)) : [];
            case 'mfc0': return di.accessesCpuCounter ? undefined : rt ? transfer(Transfer.ReadCop0, rt, constant(rd)) : [];
            case 'mtc0': return di.accessesCpuCounter ? undefined : transfer(Transfer.WriteCop0, rd, this.read(rt));
            case 'cfc0': return rt ? transfer(Transfer.ReadCop0Control, rt, constant(rd)) : [];
            case 'ctc0': return transfer(Transfer.WriteCop0Control, rd, this.read(rt));
            case 'mfic': return rt ? transfer(Transfer.ReadInterruptControl, rt, constant(0)) : [];
            case 'mtic': return transfer(Transfer.WriteInterruptControl, 0, this.read(rt));
            case 'mov.s': return this.write(fd + 32, this.read(fs + 32));
            case 'neg.s': return this.write(fd + 32, [...this.read(fs + 32), ...constant(0x80000000), Op.Xor]);
            case 'abs.s': return this.write(fd + 32, [...this.read(fs + 32), ...constant(0x7fffffff), Op.And]);
            case 'clz': return this.write(rd, [...this.read(rs), Op.Clz]);
            case 'clo': return this.write(rd, [...this.read(rs), ...constant(-1), Op.Xor, Op.Clz]);
            case 'wsbh': case 'wsbw': {
                const rightMask = op === 'wsbh' ? 0x00ff00ff : 0xff00ff00;
                return this.write(rd, [
                    ...this.read(rt), Op.LocalTee, 2, ...constant(8), Op.Rotr, ...constant(rightMask), Op.And,
                    ...get(2), ...constant(24), Op.Rotr, ...constant(~rightMask), Op.And, Op.Or,
                ]);
            }
            case 'bitrev': return this.write(rd, [...this.read(rt), ...reverseBits]);
            case 'min': case 'max': return this.write(rd, [...this.read(rs), ...this.read(rt),
                ...this.read(rs), ...this.read(rt), op === 'min' ? Op.LtS : Op.GtS, Op.Select]);
            case 'seb': return this.write(rd, [...this.read(rt), Op.Extend8S]);
            case 'seh': return this.write(rd, [...this.read(rt), Op.Extend16S]);
            case 'mflo': return this.write(rd, this.read(lo));
            case 'mfhi': return this.write(rd, this.read(hi));
            case 'mtlo': return this.write(lo, this.read(rs));
            case 'mthi': return this.write(hi, this.read(rs));
            case 'div': case 'divu': return this.divide(rs, rt, op === 'div');
            case 'swl': case 'swr': return transfer(op === 'swl' ? Transfer.StoreWordLeft : Transfer.StoreWordRight,
                rt, [...this.read(rs), ...constant(imm16), Op.Add]);
            case 'mult': case 'multu': case 'madd': case 'maddu': case 'msub': case 'msubu': {
                const extend = op === 'mult' || op === 'madd' || op === 'msub' ? Op.ExtendS : Op.ExtendU;
                const product = [...this.read(rs), extend, ...this.read(rt), extend, Op.I64Mul];
                if (op === 'mult' || op === 'multu') return this.write(lo, product, Op.I64Store);
                // Consecutive LO and HI words form the little-endian 64-bit accumulator.
                const accumulator = [Op.Const, 0, Op.I64Load, 2, ...this.offsets[lo]];
                const arithmetic = op === 'madd' || op === 'maddu' ? Op.I64Add : Op.I64Sub;
                return this.write(lo, [...accumulator, ...product, arithmetic], Op.I64Store);
            }
        }
    }

    private integerBranchTest(di: DecodedInstruction, name: string) {
        const comparison = branchComparisons[name];
        if (!comparison) return;
        const right = comparison === Op.Eq || comparison === Op.Ne ? di.instruction.rt : 0;
        return [...this.read(di.instruction.rs), ...this.read(right), comparison];
    }

    private branchCondition(di: DecodedInstruction) {
        const name = di.type.name;
        const base = di.type.isLikely ? name.slice(0, -1) : name;
        if (base === 'bvt' || base === 'bvf') {
            const condition = [...this.read(vectorCondition), ...constant(1 << di.instruction.IMM3), Op.And];
            if (base === 'bvf') condition.push(Op.Eqz);
            return condition;
        }
        if (base === 'bc1f') return [...this.read(cc), Op.Eqz];
        if (base === 'bc1t') return this.read(cc);
        return this.integerBranchTest(di, di.type.isCall ? base.slice(0, -2) : base);
    }

    private jumpAddress(di: DecodedInstruction) {
        return di.type.isRegister ? [...this.read(di.instruction.rs), ...constant(-4), Op.And] :
            constant(di.targetAddress);
    }

    private jumpWithBranchInSlot(outer: DecodedInstruction, inner: DecodedInstruction, body: number[]) {
        const condition = inner.type.isBranch ? this.branchCondition(inner) : undefined;
        if (!condition && (inner.type.isBranch || !inner.type.isJump)) return;

        // The outer jump always supplies the inner link address, even when
        // the inner branch is not taken. Read both register targets before
        // the corresponding link writes in case the registers are the same.
        if (condition || inner.type.isCall) body.push(...this.jumpAddress(outer), ...put(2));
        if (outer.type.isCall) body.push(...this.write(outer.type.isRegister ? outer.instruction.rd : 31, constant(outer.PC + 8)));
        if (condition) body.push(...constant(inner.targetAddress), ...get(2), ...condition, Op.Select, ...put(3));
        else if (inner.type.isRegister) body.push(...this.jumpAddress(inner), ...put(3));
        if (inner.type.isCall) body.push(...this.write(inner.type.isRegister ? inner.instruction.rd : 31, get(2)));
        return condition || inner.type.isRegister ? [] : [inner.targetAddress];
    }

    private conditionalWithBranchInSlot(outer: DecodedInstruction, inner: DecodedInstruction, body: number[],
                                        compare?: DecodedInstruction) {
        const outerCondition = this.branchCondition(outer);
        const branch = inner.type.isBranch;
        const innerValue = branch ? this.branchCondition(inner) : this.jumpAddress(inner);
        if (!outerCondition || !innerValue || (!branch && !inner.type.isJump)) return false;
        const next = outer.PC + 8;
        const takeOuter = branch ? [...constant(inner.targetAddress), ...constant(outer.targetAddress), ...get(3), Op.Select] :
            constant(outer.targetAddress);
        const keepInnerDelay = (target: number[], kind: number[], resume = constant(next)) => [
            ...this.write(handoffOperand, target),
            ...this.write(pendingHandoff, [...kind, ...constant(6), Op.Shl, ...constant(delaySlotHandoff), Op.Or]),
            ...resume, ...put(3),
        ];
        const jumpDelay = (target: number[]) => keepInnerDelay(target, constant(DelaySlot.Jump));

        body.push(...outerCondition, ...put(2));
        if (compare) body.push(...this.scalarComparison(compare));
        if (outer.type.isCall) body.push(...this.write(31, constant(next)));
        if (outer.type.isLikely) body.push(...get(2), Op.If, voidType);

        if (this.observesFetches) body.push(...transfer(Transfer.InstructionFetch, 0, constant(inner.PC)));
        // The inner comparison or register target uses the old link register.
        body.push(...innerValue, ...put(3));
        if (inner.type.isCall) body.push(...this.write(inner.type.isRegister ? inner.instruction.rd : 31, constant(inner.PC + 8)));
        if (!outer.type.isLikely) body.push(...get(2), Op.If, voidType);
        body.push(...takeOuter, ...put(3), Op.Else);

        // A taken inner branch can override the outer target. A taken outer
        // conditional ignores the inner jump while preserving its link.
        // A fallthrough can leave a third live slot.
        if (outer.type.isLikely) {
            body.push(...(branch ? [...constant(next), ...put(3)] : jumpDelay(this.jumpAddress(inner))));
        } else if (branch) {
            const likely = inner.type.isLikely;
            body.push(...keepInnerDelay(
                [...constant(inner.targetAddress), ...constant(inner.PC + 8), ...get(3), Op.Select],
                [...constant(DelaySlot.Branch), ...constant(likely ? DelaySlot.Annulled : DelaySlot.FallthroughBranch), ...get(3), Op.Select],
                likely ? [...constant(next), ...constant(inner.PC), ...get(3), Op.Select] : constant(next),
            ));
        } else body.push(...jumpDelay(get(3)));
        body.push(Op.End);
        return true;
    }

    private branch(di: DecodedInstruction, delay: number[], body: number[], compare?: DecodedInstruction) {
        const name = di.type.name;
        const fall = di.PC + 8;
        if (name === 'j' || name === 'jal') {
            if (name === 'jal') body.push(...this.write(31, constant(fall)));
            body.push(...delay);
            return [di.targetAddress];
        }
        if (name === 'jr' || name === 'jalr') {
            body.push(...this.jumpAddress(di), ...put(3));
            if (name === 'jalr') body.push(...this.write(di.instruction.rd, constant(fall)));
            body.push(...delay);
            return [];
        }
        const condition = this.branchCondition(di);
        if (!condition) return;
        body.push(...condition, ...put(3));
        // An immediately preceding comparison publishes its new bit after
        // the branch samples the old bit and before the delay slot reads it.
        if (compare) body.push(...this.scalarComparison(compare));
        // Test the old rs (possibly ra), then link even on fallthrough.
        if (di.type.isCall) body.push(...this.write(31, constant(fall)));
        if (di.type.isLikely) body.push(...get(3), Op.If, voidType, ...delay, Op.End);
        else body.push(...delay);
        return [di.targetAddress, fall];
    }

    private writeBreakHandoff(pc: number, delayed: boolean) {
        return this.write(pendingHandoff, constant(pc | breakHandoff | (delayed ? breakDelaySlot : 0)));
    }

    private writeReservedHandoff(di: DecodedInstruction, delayed: boolean) {
        return [
            ...this.write(handoffOperand, constant(di.PC | Number(delayed))),
            ...this.write(reservedWord, constant(di.instruction.IDATA)),
            ...this.write(pendingHandoff, constant(reservedHandoff)),
        ];
    }

    private cpuCounter(di: DecodedInstruction, preceding: number) {
        // Local 1 carries the remaining budget on entry to this block. Pay up
        // to the transfer's instruction so Count and Compare observe its time.
        return [...constant(Transfer.CpuCounter), ...get(1), ...constant(preceding), Op.Sub,
            ...constant(di.instruction.IDATA), Op.Call, 2];
    }

    private likelyBranchWithHandoff(di: DecodedInstruction, delay: number[], executed: number, body: number[]) {
        if (!di.type.isLikely) return;
        const test = this.integerBranchTest(di, di.type.name.slice(0, -1));
        if (!test) return;
        // Keep the annulled path linked. Only the taken path needs the handoff.
        body.push(...test, Op.If, voidType, ...delay, ...constant(di.targetAddress), ...get(1), ...constant(executed),
            Op.Sub, ...constant(-1), Op.Xor, Op.Return, Op.End);
        return [di.PC + 8];
    }

    block(instructions: DecodedInstruction[], start: number, owner: number, end = instructions.length,
          compactWordStores = false): Block | undefined {
        const pc = instructions[start].PC;
        const body: number[] = [];
        let lastFetchedLine = -1;
        const observe = this.observesFetches ? (offset: number, firstPc: number, count: number, changesCache = false) => {
            // Consecutive fetches from the same resident line keep the same LRU order.
            const firstLine = (firstPc & -instructionCacheLineSize) >>> 0;
            const startLine = firstLine === lastFetchedLine ? firstLine + instructionCacheLineSize : firstLine;
            const end = firstPc + count * 4;
            if (startLine < end) {
                const fetches: number[] = [];
                for (let line = startLine; line < end; line += instructionCacheLineSize) {
                    fetches.push(...transfer(Transfer.InstructionFetch, 0, constant(Math.max(firstPc, line))));
                    lastFetchedLine = line;
                }
                body.splice(offset, 0, ...fetches);
            }
            // CACHE can evict or reorder this line before the next instruction runs.
            if (changesCache) lastFetchedLine = -1;
        } : undefined;
        const scalarLocals = this.shared && !this.observesFetches && this.hasScalarRamRun(instructions, start)
            ? scalarRamRegisterLocals : 0;
        this.firstFloatLocal = this.firstExtraLocal + scalarLocals;
        this.floatLocals = 2;
        let count = 0, target: number[] | undefined;
        let stopsDispatch = false, extraBudget = 0;
        // Unknown on entry, including direct links. Only emit a runtime
        // guard until we see a prefix write or a guaranteed consumer.
        let prefixesClear: boolean | undefined;
        for (let j = start; j < end && count < 64; j++) {
            const di = instructions[j];
            const offset = body.length;
            const next = instructions[j + 1];
            const scalarCompare = di.isScalarFpuCompare;
            if (scalarCompare && next?.instruction.IDATA === 0) {
                // Include the no-op in the block's budget even at the last slot.
                body.push(...this.scalarComparison(di));
                observe?.(offset, di.PC, 2);
                count += 2;
                j++;
                continue;
            }
            const compareBeforeBranch = scalarCompare && isCop1Branch(next);
            if (di.type.hasDelayedBranch || compareBeforeBranch) {
                const branch = compareBeforeBranch ? next : di;
                const slot = instructions[j + (compareBeforeBranch ? 2 : 1)];
                if (di.type.isJump && !di.type.isBranch && slot?.type.hasDelayedBranch) {
                    target = this.jumpWithBranchInSlot(di, slot, body);
                    if (target) {
                        observe?.(offset, di.PC, 2);
                        count += 2;
                        break;
                    }
                }
                if (branch.type.isBranch && slot?.type.hasDelayedBranch &&
                    this.conditionalWithBranchInSlot(branch, slot, body, compareBeforeBranch ? di : undefined)) {
                    observe?.(offset, di.PC, compareBeforeBranch ? 2 : 1);
                    count += compareBeforeBranch ? 3 : 2;
                    // An untaken inner likely branch can also annul the next instruction.
                    extraBudget = Number(!branch.type.isLikely && slot.type.isLikely);
                    target = [];
                    stopsDispatch = true;
                    break;
                }
                const syscall = this.compileSyscalls && !!slot?.type.isSyscall;
                const breakInDelaySlot = slot?.type.name === 'break';
                const reservedInDelaySlot = slot?.type === reservedInstruction;
                const stopsInDelaySlot = slot?.type.isBreak || reservedInDelaySlot;
                const integer: number[] = [];
                const slotCode = syscall ? this.write(pendingHandoff, constant(slot.instruction.IDATA)) :
                    breakInDelaySlot ? this.writeBreakHandoff(slot.PC, true) :
                    reservedInDelaySlot ? this.writeReservedHandoff(slot, true) :
                    slot?.accessesCpuCounter ? this.cpuCounter(slot, count + (compareBeforeBranch ? 2 : 1)) :
                    slot && (this.emitInteger(slot, integer) ? integer : this.instruction(slot, undefined, undefined, prefixesClear));
                const delay = this.observesFetches && slotCode ?
                    transfer(Transfer.InstructionFetch, 0, constant(slot.PC)).concat(slotCode) : slotCode;
                if (stopsInDelaySlot && delay && !compareBeforeBranch) {
                    target = this.likelyBranchWithHandoff(branch, delay, count + 2, body);
                    if (target) {
                        observe?.(offset, di.PC, 1);
                        count += 2;
                        break;
                    }
                }
                if (delay) target = this.branch(branch, delay, body, compareBeforeBranch ? di : undefined);
                if (target) {
                    observe?.(offset, di.PC, compareBeforeBranch ? 2 : 1);
                    count += compareBeforeBranch ? 3 : 2;
                    stopsDispatch = syscall || stopsInDelaySlot || invalidatesInstructionLine(slot) ||
                        slot?.type.name === 'eret' || writesDelayedVectorCondition(slot) ||
                        !!slot?.isScalarFpuCompare;
                    break;
                }
                if (!compareBeforeBranch) break;
            }
            if (this.compileSyscalls && di.type.isSyscall) {
                body.push(...this.write(pendingHandoff, constant(di.instruction.IDATA)));
                observe?.(offset, di.PC, 1);
                target = [di.PC + 4];
                stopsDispatch = true;
                count++;
                break;
            }
            if (this.emitInteger(di, body)) {
                observe?.(offset, di.PC, 1);
                count++;
                continue;
            }
            if (scalarLocals && isScalarRamOperation(di.type.name)) {
                const run = this.scalarRamRun(instructions, j, 64 - count);
                if (run) {
                    body.push(...run.code);
                    count += run.count;
                    j += run.count - 1;
                    continue;
                }
            }
            const accessRun = !this.shared ? undefined : di.type.name === 'lh' || di.type.name === 'lhu'
                ? this.halfwordLoadRun(instructions, j, 64 - count)
                : isWordAccess(di.type.name) ? this.wordAccessRun(instructions, j, 64 - count) : undefined;
            if (accessRun) {
                body.push(...accessRun.code);
                observe?.(offset, di.PC, accessRun.count);
                count += accessRun.count;
                j += accessRun.count - 1;
                continue;
            }
            const accessOp = loads[di.type.name] || stores[di.type.name];
            if (accessOp) {
                this.access(di, accessOp, body, compactWordStores);
                observe?.(offset, di.PC, 1);
                count++;
                continue;
            }
            if (di.accessesCpuCounter) {
                body.push(...this.cpuCounter(di, count));
                observe?.(offset, di.PC, 1);
                count++;
                continue;
            }
            if (prefixesClear !== false && isVfpuPrefixInstruction(di.type.name)) {
                let end = j + 1;
                while (end - j < 3 && instructions[end] && isVfpuPrefixInstruction(instructions[end].type.name)) end++;
                const next = instructions[end];
                const branch = next?.type.hasDelayedBranch && !next.type.isLikely ? next : undefined;
                const op = branch ? instructions[end + 1] : next;
                // Allow the contiguous consumer past the nominal block limit,
                // just as a branch can bring its delay slot past the limit.
                const sequence = op && (this.shared || op.type.name === 'vdiv' || op.type.name === 'vsgn' || op.type.name === 'vcrs.t' ||
                    op.type.name === 'vsocp' || vectorSetComparisons.has(op.type.name) || vectorInitializers.has(op.type.name) ||
                    vectorConversions.has(op.type.name) || vectorExponentOps.has(op.type.name)) &&
                    this.prefixedVector(instructions.slice(j, end), op, prefixesClear);
                if (sequence) {
                    if (branch) {
                        // The branch cannot observe a prefix write and always
                        // executes the consumer in its delay slot.
                        const delay = this.observesFetches ? transfer(Transfer.InstructionFetch, 0, constant(op.PC)).concat(sequence) : sequence;
                        target = this.branch(branch, delay, body);
                        if (target) {
                            observe?.(offset, di.PC, end - j + 1);
                            count += end - j + 2;
                            break;
                        }
                    } else {
                        body.push(...sequence);
                        observe?.(offset, di.PC, end - j + 1);
                        prefixesClear = true;
                        count += end - j + 1;
                        j = end;
                        continue;
                    }
                }
            }
            if (this.shared && di.type.name === 'vhdp' && count <= 60 && isHomogeneousTransform(instructions, j)) {
                const fallback = transfer(Transfer.HomogeneousDots, di.instruction.VD, constant(di.instruction.IDATA));
                if (prefixesClear === false) body.push(...fallback);
                else {
                    const fast = this.matrixProduct(di, fallback, VectorSize.Quad, 'homogeneousDots');
                    if (prefixesClear) body.push(...fast);
                    else body.push(...this.read(useVectorHelper), Op.If, voidType, ...fallback, Op.Else, ...fast, Op.End);
                }
                prefixesClear = true;
                observe?.(offset, di.PC, 4);
                count += 4;
                j += 3;
                continue;
            }
            const bytes = this.instruction(di, next, j > start ? instructions[j - 1] : undefined, prefixesClear);
            if (!bytes) break;
            switch (di.type.name) {
                case 'vpfxs': case 'vpfxt': case 'vpfxd': prefixesClear = false; break;
                case 'mtvc': case 'vmtvc':
                    if (di.instruction.IMM7 <= VFPU_CTRL.DPREFIX) prefixesClear = false;
                    break;
                case 'vmov': case 'vzero': case 'vone': case 'vidt': case 'viim': case 'vfim': case 'vcst':
                case 'vcmovt': case 'vcmovf':
                case 'vabs': case 'vneg': case 'vsgn': case 'vsat0': case 'vsat1': case 'vocp': case 'vsocp':
                case 'vmidt': case 'vmzero': case 'vmone': case 'vmmov':
                case 'vmscl':
                case 'vadd': case 'vsub': case 'vmul': case 'vscl': case 'vdiv': case 'vmin': case 'vmax':
                case 'vslt': case 'vsge': case 'vscmp': case 'vbfy1': case 'vbfy2':
                case 'vi2f': case 'vf2in': case 'vf2iz': case 'vf2iu': case 'vf2id': case 'vs2i': case 'vus2i':
                case 'vc2i': case 'vuc2i': case 'vi2c': case 'vi2uc': case 'vi2s': case 'vi2us':
                case 'vdot': case 'vhdp': case 'vfad': case 'vavg': case 'vcmp':
                case 'vcrs.t': case 'vcrsp.s': case 'vcrsp.p': case 'vdet':
                case 'vsbz': case 'vlgb': case 'vsbn': case 'vwbn':
                case 'vtfm2': case 'vtfm3': case 'vtfm4': case 'vmmul':
                case 'vrot': case 'vrcp': case 'vnrcp': case 'vrsq': case 'vsqrt': case 'vsin': case 'vcos': case 'vnsin':
                case 'vrnds': case 'vrndi': case 'vrndf1': case 'vrndf2':
                case 'vexp2': case 'vrexp2': case 'vlog2': case 'vasin': prefixesClear = true; break;
            }
            body.push(...bytes);
            observe?.(offset, di.PC, 1, di.type.name === 'cache');
            count++;
            // CACHE can unlink code that is already in this module. Check the
            // dispatcher again before executing the following guest instruction.
            if (invalidatesInstructionLine(di) || di.type.isBreak || di.type === reservedInstruction || di.type.name === 'eret' ||
                writesDelayedVectorCondition(di) || (scalarCompare && needsScalarCompareHandoff(next))) {
                stopsDispatch = true;
                break;
            }
        }
        if (!count) return;
        // (PC, budget) -> (next PC, remaining). A negative result encodes
        // ~budget when the dispatcher must stop and return to JavaScript.
        const prefix = this.simdEnabled ? [3 + Number(!!scalarLocals), 2, i32, 3, v128] : [2 + Number(!!scalarLocals), 2, i32];
        if (scalarLocals) prefix.push(scalarLocals, i32);
        prefix.push(this.floatLocals, f64,
            ...get(0), ...constant(pc), Op.Ne, ...get(1), ...constant(count + extraBudget), Op.LtS, Op.Or,
            Op.If, voidType, ...get(0), ...get(1), ...constant(-1), Op.Xor, Op.Return, Op.End);
        return {pc, owner, count, stopsDispatch, targets: target ?? [pc + count * 4], prefix, body};
    }

    dispatcher() {
        return [
            1, 1, i32, Op.Block, voidType, Op.Loop, voidType,
            ...get(0), ...constant(2), Op.ShrU, ...constant(slots - 1), Op.And, Op.LocalTee, 2,
            Op.TableGet, 0, Op.RefIsNull, Op.BranchIf, 1,
            ...get(0), ...get(1), ...get(2), Op.CallIndirect, 0, 0, ...put(1), ...put(0),
            ...get(1), ...constant(0), Op.GtS, Op.BranchIf, 0, Op.End, Op.End,
            ...this.write(remaining, [...get(1), ...get(1), ...constant(-1), Op.Xor,
                ...get(1), ...constant(0), Op.GeS, Op.Select]),
            ...get(0), Op.End,
        ];
    }

    scalarArithmetic() {
        const operation = 0, instructionWord = 1;
        const left = 2, right = 3, exact = 4, rounded = 5, magnitude = 6;
        const is = (operationCode: Op) => [...get(operation), ...constant(operationCode), Op.Eq];
        const register = (shift: number) => [
            ...get(instructionWord), ...constant(shift), Op.ShrU, ...constant(31), Op.And, ...constant(2), Op.Shl,
        ];
        const read = (shift: number) => [...register(shift), Op.F32Load, 2, ...this.offsets[32], Op.F64PromoteF32];
        const fallback = [
            ...constant(Transfer.ScalarArithmetic), ...get(operation), ...get(instructionWord), Op.Call, 2,
            Op.Return,
        ];
        const flags = this.read(scalarExceptions);
        const storeResult = [...register(6), ...get(exact), Op.F32DemoteF64, Op.F32Store, 2, ...this.offsets[32]];
        return [
            1, 5, f64,
            ...this.read(scalarMode), ...constant(ScalarMode.Nearest), Op.Ne,
            Op.If, voidType, ...fallback, Op.End,
            ...read(11), ...put(left), ...read(16), ...put(right),
            ...is(Op.F32Sub), Op.If, voidType, ...get(right), Op.F64Neg, ...put(right), Op.End,
            ...is(Op.F32Div), Op.If, f64,
                ...get(left), ...get(right), Op.F64Div,
            Op.Else,
                ...is(Op.F32Mul), Op.If, f64, ...get(left), ...get(right), Op.F64Mul,
                Op.Else, ...get(left), ...get(right), Op.F64Add, Op.End,
            Op.End,
            ...put(exact),
            // Exceptional results and values whose rounded form crosses the normal
            // range need the same underflow, overflow and NaN handling as the interpreter.
            ...get(exact), Op.F64Abs, Op.LocalTee, magnitude, ...scalarMinNormal, Op.F64Ge,
            ...get(magnitude), ...scalarMaxFinite, Op.F64Le, Op.And, Op.Eqz,
            Op.If, voidType,
                // Binary32 operands cannot underflow to zero in binary64.
                // These exact zeros keep their sign and clear only the cause bits.
                ...get(exact), ...f64Zero, Op.F64Eq, Op.If, voidType,
                    ...storeResult, ...this.write(scalarExceptions, [...flags, ...constant(0xfff), Op.And]), Op.Return,
                Op.End,
                ...fallback,
            Op.End,
            ...register(6), ...get(exact), Op.F32DemoteF64, Op.F64PromoteF32, Op.LocalTee, rounded,
            Op.F32DemoteF64, Op.F32Store, 2, ...this.offsets[32],
            ...this.write(scalarExceptions, [
                ...flags, ...constant(0xfff), Op.And,
                ...is(Op.F32Div), Op.If, i32,
                    ...get(rounded), ...get(right), Op.F64Mul, ...get(left), Op.F64Ne,
                Op.Else,
                    ...get(exact), ...get(rounded), Op.F64Ne,
                    // Addition can lose a tiny operand even at double precision.
                    // In that case the rounded result is the other operand.
                    ...get(operation), ...constant(Op.F32Mul), Op.LtU, Op.If, i32,
                        ...get(rounded), ...get(left), Op.F64Eq, ...get(right), ...f64Zero, Op.F64Ne, Op.And,
                        ...get(rounded), ...get(right), Op.F64Eq, ...get(left), ...f64Zero, Op.F64Ne, Op.And, Op.Or,
                    Op.Else, ...constant(0), Op.End, Op.Or,
                Op.End,
                Op.If, i32,
                    // Set the current cause and add the sticky flag when masked.
                    ...flags, ...constant(0x80), Op.And, ...constant(5), Op.ShrU, ...constant(0x1004), Op.Xor,
                Op.Else, ...constant(0), Op.End, Op.Or,
            ]),
            Op.End,
        ];
    }
}

const moduleHeaders = new Map<number, Uint8Array>();

function moduleHeader(pages: number, shared: boolean, emitsBlocks: boolean) {
    const key = pages * 4 + Number(shared) * 2 + Number(emitsBlocks);
    const cached = moduleHeaders.get(key);
    if (cached) return cached;
    const importsVramStore = shared && emitsBlocks;
    const header = Uint8Array.from([
        0, 97, 115, 109, 1, 0, 0, 0,
        ...section(1, [5, 0x60, 2, i32, i32, 2, i32, i32, 0x60, 2, i32, i32, 1, i32,
            0x60, 3, i32, i32, i32, 0, 0x60, 2, i32, i32, 1, i32, 0x60, 2, i32, i32, 0]),
        ...section(2, [5 + +importsVramStore + 4 * +emitsBlocks, ...field('env'), ...field('load'), 0, 1, ...field('env'), ...field('store'), 0, 2,
            ...field('env'), ...field('transfer'), 0, 2,
            ...(importsVramStore ? [...field('env'), ...field('vramStore'), 0, 4] : []),
            ...(emitsBlocks ? [...field('env'), ...field('random'), 0, 4, ...field('env'), ...field('root'), 0, 1,
                ...field('env'), ...field('trig'), 0, 1,
                ...field('env'), ...field('scalarArithmetic'), 0, 4] : []),
            ...field('env'), ...field('table'), 1, 0x70, 0, ...unsignedLeb(slots),
            ...field('env'), ...field('ram'), 2, shared ? 3 : 1, ...unsignedLeb(pages), ...unsignedLeb(pages)]),
    ]);
    moduleHeaders.set(key, header);
    return header;
}

function lebSize(value: number) {
    let length = 1;
    while (value >= 0x80) {
        value >>>= 7;
        length++;
    }
    return length;
}

// Module lengths, function indices and table offsets are non-negative.
function writeLeb(bytes: Uint8Array, offset: number, value: number, signed = false) {
    const limit = signed ? 0x40 : 0x80;
    while (value >= limit) {
        bytes[offset++] = (value & 0x7f) | 0x80;
        value >>>= 7;
    }
    bytes[offset++] = value;
    return offset;
}

function moduleBytes(pages: number, shared: boolean, emitter: BlockEmitter, blocks: Block[], link = false) {
    // Link only blocks compiled together and invalidated as one region. Every
    // other destination returns to the dispatcher for its current mapping.
    const local = new Map<number, number>();
    if (link) blocks.forEach(({pc}, index) => local.set(pc, index));
    // Compile the VRAM guards once with the dispatcher. Shared-memory blocks
    // call them directly and only cross to JavaScript for a memory bus access.
    const emitsBlocks = blocks.length !== 0;
    const firstBlockFunction = shared ? 8 : 7;
    const code = emitsBlocks ? blocks.map(block => [block.prefix, block.body, blockSuffix(block, blocks, local, firstBlockFunction)]) :
        [emitter.dispatcher(), ...(shared ? [emitter.vramStore()] : []), emitter.random(), emitter.root(), emitter.trig(),
            emitter.scalarArithmetic(), emitter.exponentMath(), ...(shared ? [emitter.busLoad(), emitter.vramStore(2), emitter.vramStore(1)] : [])]
            .map(body => [body]);
    const count = code.length;
    const countSize = lebSize(count);
    const lengths = new Uint32Array(count);
    let codeSize = countSize;
    for (let i = 0; i < count; i++) {
        let length = 0;
        for (const part of code[i]) length += part.length;
        lengths[i] = length;
        codeSize += lebSize(length) + length;
    }

    const functionSize = countSize + count;
    const exportSection = emitsBlocks ? [] : section(7, [
        shared ? 8 : 5, ...field('run'), 0, 3, ...(shared ? [...field('vramStore'), 0, vramStoreFunction] : []),
        ...field('random'), 0, shared ? 5 : 4, ...field('root'), 0, shared ? 6 : 5, ...field('trig'), 0, shared ? 7 : 6,
        ...field('scalarArithmetic'), 0, shared ? 8 : 7,
        ...(shared ? [...field('busLoad'), 0, busLoadFunction, ...field('vramNarrowStore'), 0, vramNarrowStoreFunction] : []),
    ]);
    let elementSize = countSize;
    for (let i = 0; i < blocks.length; i++) {
        // A non-negative signed LEB takes the same space as the doubled unsigned value.
        elementSize += 4 + lebSize(slot(blocks[i].pc) * 2) + lebSize(firstBlockFunction + i);
    }

    const header = moduleHeader(pages, shared, emitsBlocks);
    const middleSize = emitsBlocks ? 1 + lebSize(elementSize) + elementSize : exportSection.length;
    const bytes = new Uint8Array(header.length + 2 + lebSize(functionSize) + functionSize +
        middleSize + lebSize(codeSize) + codeSize);
    bytes.set(header);
    let offset = header.length;
    bytes[offset++] = 3;
    offset = writeLeb(bytes, offset, functionSize);
    offset = writeLeb(bytes, offset, count);
    if (!emitsBlocks) bytes.set(shared ? [3, 4, 4, 1, 1, 4, 1, 1, 2, 2] : [3, 4, 1, 1, 4, 1], offset);
    offset += count; // All guest blocks use type 0, already set by zero initialization.

    if (emitsBlocks) {
        bytes[offset++] = 9;
        offset = writeLeb(bytes, offset, elementSize);
        offset = writeLeb(bytes, offset, count);
        for (let i = 0; i < count; i++) {
            bytes[offset++] = 0;
            bytes[offset++] = Op.Const;
            offset = writeLeb(bytes, offset, slot(blocks[i].pc), true);
            bytes[offset++] = Op.End;
            bytes[offset++] = 1;
            offset = writeLeb(bytes, offset, firstBlockFunction + i);
        }
    } else {
        bytes.set(exportSection, offset);
        offset += exportSection.length;
    }

    bytes[offset++] = 10;
    offset = writeLeb(bytes, offset, codeSize);
    offset = writeLeb(bytes, offset, count);
    for (let i = 0; i < count; i++) {
        offset = writeLeb(bytes, offset, lengths[i]);
        for (const part of code[i]) {
            bytes.set(part, offset);
            offset += part.length;
        }
    }
    return bytes;
}

// Compile immutable instruction words so the job can run while the guest
// writes RAM, changes overlays or restores a save state.
export class WasmRegionCompiler {
    private readonly emitter;

    constructor(private settings: WasmCompilerSettings) {
        const {scratch, ramSize, vramPagesOffset, simd, pages, shared} = settings;
        const tableBytes = pages * 65536 - scratch - mathTablesOffset;
        this.emitter = new BlockEmitter(scratch, ramSize, vramPagesOffset, simd, true, shared, tableBytes, settings.observesFetches);
        const userAgent = globalThis.navigator?.userAgent ?? '';
        const v8 = (typeof process !== 'undefined' && !!process.versions?.v8) || /\b(?:Headless)?Chrom(?:e|ium)\//.test(userAgent);
        // Reusing the byte arrays reduces V8 emission time and costs more in WebKit.
        if (v8 && !isWebKit(userAgent)) this.emitter.reuseIntegerBodies();
    }

    compile(regions: WasmCompileRegion[], emitted?: (binary: WasmModuleBytes) => void, cancelled?: Int32Array) {
        const {pages, link, shared, compactWordStores: compactStores} = this.settings;
        const emitter = this.emitter;
        const modules: Promise<CompiledWasmModule>[] = [];
        const usedSlots = new Set<number>();
        const isCancelled = () => cancelled !== undefined && Atomics.load(cancelled, 0) !== 0;
        let blocks: Block[] = [];
        const submit = () => {
            if (!blocks.length || isCancelled()) return;
            const entries = blocks.map(block => block.pc);
            const bytes = moduleBytes(pages, shared, emitter, blocks, link);
            emitted?.({bytes, entries});
            if (!isCancelled()) modules.push(WebAssembly.compile(bytes).then(module => ({module, entries})));
            blocks = [];
            usedSlots.clear();
        };
        const decoder = Instructions.instance;
        for (const {start, words, entries} of regions) {
            if (isCancelled()) break;
            const instructions: DecodedInstruction[] = [];
            // Avoid an imported Wasm call on stores in a guest loop.
            let compactWordStores = shared && !!compactStores;
            for (let index = 0; index < words.length; index++) {
                const word = words[index];
                const pc = start + index * 4;
                const di = new DecodedInstruction(new Instruction(pc, word), decoder.decodeForExecution(word));
                instructions.push(di);
                if (compactWordStores && (di.type.isBranch || di.isUnconditionalFixedJump) && di.targetAddress <= pc) {
                    compactWordStores = false;
                }
            }
            for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
                const entry = entries[entryIndex], nextEntry = entries[entryIndex + 1];
                // Fall through to the next prepared entry instead of emitting
                // its straight-line instructions a second time. The emitter
                // still sees the entire region for delay slots and lookahead.
                const end = nextEntry > entry ? (nextEntry - start) >>> 2 : undefined;
                const block = emitter.block(instructions, (entry - start) >>> 2, start, end, compactWordStores);
                if (!block) continue;
                const index = slot(entry);
                // Avoid repeating module compilation overhead across dense
                // region requests. Colliding table slots still need separate modules.
                if (blocks.length === maxRegionModuleEntries || usedSlots.has(index)) submit();
                blocks.push(block);
                usedSlots.add(index);
            }
        }
        submit();
        if (isCancelled()) {
            // The engine can still finish modules submitted before the abort.
            void Promise.all(modules).catch(() => undefined);
            return Promise.resolve([]);
        }
        return Promise.all(modules);
    }
}

// Only the CPU worker enters this dispatcher. It shares RAM with the GE but
// copies registers at scheduler boundaries so each guest thread keeps its own state.
export class WasmBlockCache {
    private static readonly inUse = new WeakSet<ArrayBufferLike>();
    private readonly link = supportsWasmTailCalls();
    private readonly table = new WebAssembly.Table({initial: slots, element: 'anyfunc'});
    private readonly entryTags = new Uint16Array(slots);
    // Code 4 MiB apart shares a table slot. Retain the displaced function
    // by full PC so the next dispatch can promote it without recompiling.
    private readonly displaced = new Map<number, (pc: number, budget: number) => [number, number]>();
    private readonly pendingSlots = new Set<number>();
    // Keep the pending block or region reservation until installation.
    private readonly owners = new Map<number, number | WasmRegionReservation | Block>();
    private readonly emitter: BlockEmitter;
    private readonly imports: WebAssembly.Imports;
    private readonly registers: Int32Array;
    private readonly vramPages?: Int32Array;
    readonly usesMemoryBus: boolean;
    private readonly gpr: Int32Array;
    private readonly fpr: Int32Array;
    private readonly views;
    private readonly pages: number;
    private readonly run: (pc: number, budget: number) => number;
    private pending: Block[] = [];
    private timer?: ReturnType<typeof setTimeout>;
    private readonly compilerSettings?: WasmCompilerSettings;
    private pendingRegions: PendingWasmRegion[] = [];
    private readonly activeRegionJobs = new Map<AbortController, PendingWasmRegion[]>();
    private regionTimer?: ReturnType<typeof setTimeout>;
    private regionDeadline = Infinity;
    private compilationDisabled = false;
    private active?: CpuState;
    private remainingClockBudget = 0;

    static createWithMemoryBus(memory: Memory, compileRegions: CompileWasmRegions | undefined,
                               onCompilerIdle: (cache: WasmBlockCache) => void, observesFetches = false) {
        // Keep guest RAM and its caches in place. The Wasm page holds only
        // the dispatcher's registers and tables, with PSP accesses on the bus.
        const scratchMemory = new WebAssembly.Memory({initial: 1, maximum: 1});
        return new WasmBlockCache(memory, scratchMemory, true, compileRegions, onCompilerIdle, 0, observesFetches);
    }

    constructor(private readonly memory: Memory, ram: WebAssembly.Memory, compileSyscalls = false,
                private compileRegions?: CompileWasmRegions,
                private readonly onCompilerIdle?: (cache: WasmBlockCache) => void,
                scratch = savedBufferLength(ram.buffer), private readonly observesFetches = false) {
        this.pages = ram.buffer.byteLength / 65536;
        this.usesMemoryBus = ram.buffer instanceof ArrayBuffer;
        let tableOffset = scratch + mathTablesOffset;
        const tableBytes = ram.buffer.byteLength - tableOffset;
        if (tableBytes >= mathTablesSize) {
            for (const table of mathTables) {
                new Int32Array(ram.buffer, tableOffset, table.length).set(table);
                tableOffset += table.byteLength;
            }
        }
        if (tableBytes >= mathTablesSize + sineSegments.byteLength) {
            new Int32Array(ram.buffer, tableOffset, sineSegments.length).set(sineSegments);
        }
        if (tableBytes >= exponentTablesSize) {
            new Int32Array(ram.buffer, scratch + exponentTableOffset, exponentSegments.length).set(exponentSegments);
        }
        if (tableBytes >= arcSineTablesSize) {
            new Int32Array(ram.buffer, scratch + arcSineTableOffset, arcSineSegments.length).set(arcSineSegments);
        }
        if (tableBytes >= logarithmTablesSize) {
            new Int32Array(ram.buffer, scratch + logarithmTableOffset, logarithmSegments.length).set(logarithmSegments);
        }
        this.registers = new Int32Array(ram.buffer, scratch, scratchWords);
        this.gpr = this.registers.subarray(0, 32);
        this.fpr = this.registers.subarray(32, 64);
        const vectorBits = this.registers.subarray(vfpuBase, sourceLatch);
        const floats = new Float32Array(ram.buffer, this.fpr.byteOffset, 32);
        this.views = {
            gpr: this.gpr, gpr_f: new Float32Array(ram.buffer, this.gpr.byteOffset, 32),
            fpr_i: this.fpr, fpr: floats,
            vfpr_i: vectorBits, vfpr: new Float32Array(ram.buffer, vectorBits.byteOffset, vectorBits.length),
            vfprc: this.registers.subarray(vfpuControl, scalarExceptions),
            vfpuSourceLatch: this.registers.subarray(sourceLatch, pendingComparePc),
        };
        const scalar = new Instruction(0, 0);
        const vector = new Instruction(0, 0);
        this.vramPages = this.usesMemoryBus ? undefined : workerVramPages(memory);
        const ramSize = memory.mainRamSize, vramPagesOffset = this.vramPages?.byteOffset ?? 0, simd = supportsWasmSimd();
        const shared = !this.usesMemoryBus;
        // The smaller blocks help cold compilation in WebKit. Chromium
        // executed the fully inlined stores faster in warmed game replays.
        const compactWordStores = shared && !!compileRegions && compileSyscalls && isWebKit();
        this.emitter = new BlockEmitter(scratch, ramSize, vramPagesOffset, simd, compileSyscalls, shared,
            tableBytes, observesFetches, compactWordStores);
        if (compileRegions && compileSyscalls) {
            this.compilerSettings = {scratch, ramSize, vramPagesOffset, simd, pages: this.pages, link: this.link,
                shared, observesFetches, compactWordStores};
        }
        const env: WebAssembly.ModuleImports = {
            ram, table: this.table,
            // Scalar conversions must update FCR31 even when normal
            // arithmetic runs at host precision.
            transfer: (op: Transfer, reg: number, value: number) => {
                if (op <= Transfer.StoreQuadRight || op === Transfer.Cache ||
                    op === Transfer.LoadHalfwords || op === Transfer.LoadUnsignedHalfwords) {
                    this.publishVramStores();
                }
                const state = this.active!;
                const v = state.vfpr_i;
                switch (op) {
                    case Transfer.InstructionFetch: state.observeInstructionFetch(value); break;
                    case Transfer.LoadHalfwords: case Transfer.LoadUnsignedHalfwords: {
                        const read = op === Transfer.LoadHalfwords ? memory.lh : memory.lhu;
                        const count = reg >>> 20;
                        for (let lane = 0; lane < count; lane++) {
                            const register = (reg >>> (lane * 5)) & 31;
                            const bits = read.call(memory, (value + lane * 2) | 0);
                            if (register) this.gpr[register] = bits;
                        }
                        break;
                    }
                    case Transfer.LoadQuad: case Transfer.StoreQuad: {
                        const [x, y, z, w] = getVectorRegs(reg, VectorSize.Quad);
                        if (op === Transfer.LoadQuad) memory.loadQuad(value, v, x, y, z, w);
                        else memory.storeQuad(value, v[x], v[y], v[z], v[w]);
                        break;
                    }
                    case Transfer.LoadScalar: v[reg] = memory.lw(value); break;
                    case Transfer.StoreScalar: memory.sw(value, v[reg]); break;
                    case Transfer.StoreWordLeft: memory.swl(value, reg ? this.gpr[reg] : 0); break;
                    case Transfer.StoreWordRight: memory.swr(value, reg ? this.gpr[reg] : 0); break;
                    case Transfer.LoadLinked: state.loadLinked(value, reg); break;
                    case Transfer.StoreConditional: state.storeConditional(value, reg); break;
                    case Transfer.LoadQuadLeft: state.lvl_q(value, reg); break;
                    case Transfer.LoadQuadRight: state.lvr_q(value, reg); break;
                    case Transfer.StoreQuadLeft: state.svl_q(value, reg); break;
                    case Transfer.StoreQuadRight: state.svr_q(value, reg); break;
                    case Transfer.ReadCop0: this.gpr[reg] = state.readCop0(value); break;
                    case Transfer.WriteCop0: state.writeCop0(reg, value); break;
                    case Transfer.CpuCounter: {
                        state.advanceWasmCpuCycles(this.remainingClockBudget - reg);
                        this.remainingClockBudget = reg;
                        scalar.IDATA = value;
                        if (scalar.rs === 4) state.writeCop0(scalar.rd, state.getGPR(scalar.rt));
                        else state.setGPR(scalar.rt, state.readCop0(scalar.rd));
                        break;
                    }
                    case Transfer.ReadCop0Control: this.gpr[reg] = state.readCop0Control(value); break;
                    case Transfer.WriteCop0Control: state.writeCop0Control(reg, value); break;
                    case Transfer.ReadInterruptControl: this.gpr[reg] = state.IC; break;
                    case Transfer.WriteInterruptControl: state.IC = value; break;
                    case Transfer.ReadScalarControl:
                        if (value === 31) {
                            state.fcr31_cc = !!this.registers[cc];
                            state.fcr31Exceptions = this.registers[scalarExceptions];
                        }
                        state._cfc1_impl(value, reg);
                        break;
                    case Transfer.WriteScalarControl:
                        state._ctc1_impl(reg, value);
                        this.registers[cc] = +state.fcr31_cc;
                        this.registers[scalarExceptions] = state.fcr31Exceptions;
                        this.registers[scalarMode] = scalarModeFor(state);
                        break;
                    case Transfer.WriteScalarComparison:
                        scalar.IDATA = value;
                        state.fcr31_cc = !!this.registers[cc];
                        state.compareFpu(floats[scalar.fs], floats[scalar.ft], value & 7, reg);
                        this.registers[cc] = +state.fcr31_cc;
                        break;
                    case Transfer.ConvertToInt: case Transfer.Convert: case Transfer.Sqrt:
                    case Transfer.ScalarArithmetic: {
                        state.fcr31Exceptions = this.registers[scalarExceptions];
                        switch (op) {
                            case Transfer.ConvertToInt: this.fpr[value] = state.fpuFloatToInt(floats[reg]); break;
                            case Transfer.Convert: floats[value] = state.fpuIntToFloat(this.fpr[reg]); break;
                            case Transfer.Sqrt: floats[value] = state.fpuSqrt(floats[reg]); break;
                            case Transfer.ScalarArithmetic: {
                                scalar.IDATA = value;
                                const left = floats[scalar.fs], right = floats[scalar.ft];
                                switch (reg) {
                                    case Op.F32Add: floats[scalar.fd] = state.fpuAdd(left, right); break;
                                    case Op.F32Sub: floats[scalar.fd] = state.fpuAdd(left, right, true); break;
                                    case Op.F32Mul: floats[scalar.fd] = state.fpuMul(left, right); break;
                                    case Op.F32Div: floats[scalar.fd] = state.fpuDiv(left, right); break;
                                }
                                break;
                            }
                        }
                        this.registers[scalarExceptions] = state.fcr31Exceptions;
                        break;
                    }
                    case Transfer.Immediate:
                        state.vfpuWriteImmediate(reg, value);
                        this.registers[useVectorHelper] = 0;
                        break;
                    case Transfer.Cache: state.cache(value, reg, 0); break;
                    case Transfer.Compare:
                        this.publishVectorComparison(state);
                        vector.IDATA = value;
                        // A branch sees the new CC immediately. MFVC must still use
                        // the original PC to observe the one-instruction read hazard.
                        state.vfpuCompareRegisters(vector.IMM4, vector.VS, vector.VT, vector.ONE_TWO, reg);
                        this.registers[vectorCondition] = state.vfprc[VFPU_CTRL.CC];
                        this.registers[useVectorHelper] = 0;
                        break;
                    case Transfer.ReadControl:
                        this.publishVectorComparison(state);
                        vector.IDATA = value;
                        this.gpr[vector.rt] = state.readVfpuControl(vector.IMM7, reg);
                        break;
                    case Transfer.ReadVectorControl:
                        this.registers[vfpuBase + reg] = state.readVfpuControl(value);
                        break;
                    case Transfer.WriteVectorControl:
                        if (reg === VFPU_CTRL.CC) this.publishVectorComparison(state);
                        state.writeVfpuControl(reg, value);
                        if (reg === VFPU_CTRL.CC) this.registers[vectorCondition] = state.vfprc[reg];
                        this.registers[useVectorHelper] = +state.hasVfpuPrefix;
                        break;
                    case Transfer.WriteDelayedVectorCondition:
                        this.publishVectorComparison(state);
                        state.writeVfpuControl(VFPU_CTRL.CC, value, reg);
                        break;
                    case Transfer.HomogeneousDots:
                        vector.IDATA = value;
                        state.vfpuHomogeneousDots(reg, vector.VS, vector.VT);
                        this.registers[useVectorHelper] = 0;
                        break;
                    case Transfer.Vector:
                        if (reg === conditionalMoveTrue || reg === conditionalMoveFalse) this.publishVectorComparison(state);
                        vector.IDATA = value;
                        vectorHandlers[reg](state, vector);
                        // Prefix writes also go through this import, including
                        // delay slots that execute just before a direct link.
                        this.registers[useVectorHelper] = +state.hasVfpuPrefix;
                        break;
                }
            },
            load: (address: number, op: Op) => {
                this.publishVramStores();
                switch (op) {
                    case Op.Load: return memory.lw(address);
                    case Op.Load16S: return memory.lh(address);
                    case Op.Load16U: return memory.lhu(address);
                    case Op.Load8S: return memory.lb(address);
                    default: return memory.lbu(address);
                }
            },
            store: (address: number, value: number, op: Op) => {
                this.publishVramStores();
                if (op === Op.Store) memory.sw(address, value);
                else if (op === Op.Store16) memory.sh(address, value);
                else memory.sb(address, value);
            },
        };
        this.imports = {env};
        const module = new WebAssembly.Module(moduleBytes(this.pages, !this.usesMemoryBus, this.emitter, []));
        const {run, vramStore, busLoad, vramNarrowStore, random, root, trig, scalarArithmetic} =
            new WebAssembly.Instance(module, this.imports).exports;
        this.run = run as typeof this.run;
        env.random = random;
        env.root = root;
        env.trig = trig;
        env.scalarArithmetic = scalarArithmetic;
        if (!this.usesMemoryBus) {
            env.vramStore = vramStore;
            // The dispatcher already bound the original bus imports. Guest
            // blocks bind the Wasm guards, which can still call that bus.
            env.load = busLoad;
            env.store = vramNarrowStore;
        }
    }

    add(info: FunctionInfo, words?: Int32Array) {
        if (this.compilationDisabled || (info.start & Memory.MASK) < Memory.MAIN_OFFSET) return;
        if (words && this.usesCompilerWorker) {
            this.queueRegion(info, words);
            return;
        }
        const {instructions} = info;
        for (let i = 0; i < instructions.length; i++) {
            const pc = instructions[i].PC;
            if (!isRegionEntry(info, i) || this.owners.has(pc)) continue;
            const block = this.emitter.block(instructions, i, info.start);
            if (!block) continue;
            // Element segments in one instance must not overwrite each other.
            if (this.pendingSlots.has(slot(pc))) void this.flush();
            this.pendingSlots.add(slot(pc));
            this.owners.set(pc, block);
            this.pending.push(block);
            if (this.pending.length === 128) void this.flush();
        }
        if (this.pending.length && !this.timer) this.timer = setTimeout(() => void this.flush(), 32);
    }

    get canCompile() { return !this.compilationDisabled; }

    get usesCompilerWorker() {
        return this.canCompile && this.compilerSettings !== undefined && this.compileRegions !== undefined;
    }

    get hasCompilerWork() {
        return this.usesCompilerWorker && (this.activeRegionJobs.size > 0 || this.pendingRegions.length > 0);
    }

    onDemandRegions?: (regions: WasmCompileRegion[]) => boolean;
    onCompilationDisabled?: () => void;

    prepareResume(batches: readonly WasmCompileRegion[][], isCurrent: () => boolean,
                  remember: (region: WasmCompileRegion) => void, signal: AbortSignal) {
        const worker = this.compileRegions, settings = this.compilerSettings;
        if (this.compilationDisabled || !worker || !settings) return;
        const ready: {regions: WasmCompileRegion[]; modules: CompiledWasmModule[]}[] = [];
        let activated = false;
        const requests: WasmCompileRegion[][] = [];
        for (const batch of batches) {
            const regions: WasmCompileRegion[] = [];
            for (const region of batch) {
                const physical = region.start & Memory.MASK;
                if (physical < Memory.MAIN_OFFSET || physical + region.words.length * 4 > Memory.MAIN_OFFSET + settings.ramSize) continue;
                const entries = region.entries.filter(pc => !this.owners.has(pc));
                if (entries.length) regions.push({...region, entries});
            }
            if (regions.length) requests.push(regions);
        }
        // Bound speculative messages so a large saved profile cannot fill the
        // compiler worker's queue ahead of regions the guest actually reaches.
        let next = 0;
        const compile = async () => {
            while (next < requests.length && isCurrent() && !this.compilationDisabled) {
                const regions = requests[next++];
                try {
                    const modules = await worker(settings, regions, {optional: true, signal});
                    if (!isCurrent() || this.compilationDisabled) return;
                    if (activated) this.installResume(regions, modules, remember);
                    else ready.push({regions, modules});
                } catch {
                    // Ordinary demand compilation can still compile these entries.
                }
            }
        };
        for (let lane = 0; lane < Math.min(requests.length, maxConcurrentResumeBatches); lane++) void compile();
        return () => {
            activated = true;
            if (isCurrent() && !this.compilationDisabled) {
                for (const {regions, modules} of ready) this.installResume(regions, modules, remember);
            }
            ready.length = 0;
        };
    }

    private installResume(regions: WasmCompileRegion[], modules: CompiledWasmModule[],
                          remember: (region: WasmCompileRegion) => void) {
        const owners = new Map<number, WasmCompileRegion>();
        for (const region of regions) {
            // Validate against the restored RAM at publication, even if the
            // compiler began while the previous game state was still running.
            if (!region.words.every((word, i) => this.memory.fetchInstruction(region.start + i * 4) === word)) continue;
            for (const pc of region.entries) owners.set(pc, region);
        }
        const installed = new Set<WasmCompileRegion>();
        let replacedDemand = false;
        for (const {module, entries} of modules) {
            if (entries.every(pc => typeof this.owners.get(pc) === 'number')) continue;
            if (!entries.every(pc => {
                const hint = owners.get(pc), owner = this.owners.get(pc);
                // Replacing a pending reservation is safe. Its demand batch
                // will recheck ownership before publishing any remaining entries.
                return hint && (typeof owner !== 'number' || owner === hint.start);
            })) continue;
            for (const pc of entries) this.retainSlot(slot(pc));
            try { new WebAssembly.Instance(module, this.imports); }
            catch { continue; }
            for (const pc of entries) {
                const region = owners.get(pc)!;
                installed.add(region);
                replacedDemand ||= typeof this.owners.get(pc) === 'object';
                this.owners.set(pc, region.start);
                this.entryTags[slot(pc)] = pcTag(pc);
            }
        }
        for (const region of installed) remember(region);
        if (replacedDemand) this.cancelObsoleteRegionJobs();
    }

    hasPendingOrCompiledEntry(pc: number) {
        return this.owners.has(pc);
    }

    visitPendingRegion(pc: number) {
        const owner = this.owners.get(pc);
        if (typeof owner !== 'object' || 'pc' in owner) return;
        // The guest can keep revisiting this region before the host timer
        // gets a turn. Submit the same batch once its wait has elapsed.
        if (owner.visitsUntilPoll !== undefined && --owner.visitsUntilPoll === 0) {
            owner.visitsUntilPoll = queuedRegionPollInterval;
            if (performance.now() >= this.regionDeadline) void this.flushRegions();
        }
        return owner.owner;
    }

    private queueRegion(info: FunctionInfo, words: Int32Array) {
        const reservation: WasmRegionReservation = {owner: info.start, visitsUntilPoll: queuedRegionPollInterval};
        const entries: number[] = [];
        for (let i = 0; i < info.instructions.length; i++) {
            const pc = info.instructions[i].PC;
            if (!isRegionEntry(info, i) || this.owners.has(pc)) continue;
            this.owners.set(pc, reservation);
            entries.push(pc);
        }
        if (!entries.length) return;
        this.pendingRegions.push({start: info.start, words, entries, reservation});
        if (this.pendingRegions.length >= wasmRegionsPerRequest) void this.flushRegions();
        else if (this.regionTimer === undefined) {
            this.regionDeadline = performance.now() + wasmRequestDelayMs;
            this.regionTimer = setTimeout(() => void this.flushRegions(), wasmRequestDelayMs);
        }
    }

    private async flushRegions() {
        if (this.regionTimer !== undefined) clearTimeout(this.regionTimer);
        this.regionTimer = undefined;
        this.regionDeadline = Infinity;
        let pending = this.pendingRegions;
        this.pendingRegions = [];
        if (!pending.length || this.compilationDisabled) return;
        const settings = this.compilerSettings!;
        const controller = new AbortController();
        const {signal} = controller;
        this.activeRegionJobs.set(controller, pending);
        try {
            compile: while (pending.length && !this.compilationDisabled) {
                const reservations = new Map<number, WasmRegionReservation>();
                const regions: WasmCompileRegion[] = [];
                for (const {start, words, entries, reservation} of pending) {
                    reservation.visitsUntilPoll = undefined;
                    const current = entries.filter(pc => this.owners.get(pc) === reservation);
                    if (!current.length) continue;
                    regions.push({start, words, entries: current});
                    for (const pc of current) reservations.set(pc, reservation);
                }
                if (!regions.length) return;
                const worker = this.compileRegions;
                let modules: CompiledWasmModule[] | undefined;
                if (worker) {
                    try {
                        const cacheForResume = this.onDemandRegions?.(regions);
                        modules = await worker(settings, regions, {signal, cacheForResume});
                    }
                    catch {
                        if (signal.aborted) return;
                        this.compileRegions = undefined;
                    }
                }
                if (signal.aborted) return;
                // Another batch can discover a worker failure while this one
                // is in flight. Compile its surviving entries locally too.
                if (worker !== this.compileRegions) modules = undefined;
                const fromWorker = modules !== undefined;
                modules ??= await new WasmRegionCompiler(settings).compile(regions);
                if (signal.aborted || this.compilationDisabled) return;
                const retry = new Set<number>();
                for (const {module, entries} of modules) {
                    // A table element segment installs all entries at once.
                    // Recompile the survivors if even one reservation expired.
                    if (!entries.every(pc => this.owners.get(pc) === reservations.get(pc))) {
                        for (const pc of entries) retry.add(pc);
                        continue;
                    }
                    for (const pc of entries) this.retainSlot(slot(pc));
                    try { new WebAssembly.Instance(module, this.imports); }
                    catch (error) {
                        if (!fromWorker || !(error instanceof WebAssembly.LinkError)) throw error;
                        this.compileRegions = undefined;
                        // Installed entries have already released their
                        // reservations. Only current, unlinked entries retry.
                        continue compile;
                    }
                    for (const pc of entries) {
                        this.owners.set(pc, reservations.get(pc)!.owner);
                        this.entryTags[slot(pc)] = pcTag(pc);
                    }
                }
                for (const [pc, token] of reservations) {
                    if (!retry.has(pc) && this.owners.get(pc) === token) this.owners.delete(pc);
                }
                if (!retry.size) return;
                pending = pending.map(region => ({...region, entries: region.entries.filter(pc => retry.has(pc))}));
            }
        } catch {
            if (!signal.aborted) this.disableCompilation();
        } finally {
            this.activeRegionJobs.delete(controller);
            if (this.usesCompilerWorker && !this.activeRegionJobs.size && !this.pendingRegions.length) this.onCompilerIdle?.(this);
        }
    }

    async flush() {
        if (this.pendingRegions.length) await this.flushRegions();
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.pending.length || this.compilationDisabled) return;
        const current = (block: Block) => this.owners.get(block.pc) === block;
        let blocks = this.pending.filter(current);
        this.pending = [];
        this.pendingSlots.clear();
        try {
            while (blocks.length) {
                const module = await WebAssembly.compile(moduleBytes(this.pages, !this.usesMemoryBus, this.emitter, blocks, this.link));
                if (this.compilationDisabled) return;
                // Instantiation writes the whole table segment. A guest CACHE
                // may have replaced just one region while compilation ran.
                if (!blocks.every(current)) {
                    blocks = blocks.filter(current);
                    continue;
                }
                for (const {pc} of blocks) this.retainSlot(slot(pc));
                new WebAssembly.Instance(module, this.imports);
                for (const {pc, owner} of blocks) {
                    this.owners.set(pc, owner);
                    this.entryTags[slot(pc)] = pcTag(pc);
                }
                break;
            }
        } catch {
            this.disableCompilation();
        }
    }

    private disableCompilation() {
        if (this.compilationDisabled) return;
        this.compilationDisabled = true;
        for (const controller of this.activeRegionJobs.keys()) controller.abort();
        if (this.timer !== undefined) clearTimeout(this.timer);
        if (this.regionTimer !== undefined) clearTimeout(this.regionTimer);
        this.timer = this.regionTimer = undefined;
        this.regionDeadline = Infinity;
        this.pending = [];
        this.pendingSlots.clear();
        this.pendingRegions = [];
        // Module compilation has no effect on previously installed blocks.
        for (const [pc, owner] of this.owners) {
            if (typeof owner !== 'number') this.owners.delete(pc);
        }
        this.onCompilationDisabled?.();
    }

    private retainSlot(index: number) {
        const tag = this.entryTags[index];
        if (!tag) return;
        const bits = tag - 1;
        const pc = (((bits & ~3) << slotBits) | (index << 2) | (bits & 3)) >>> 0;
        if (pc) this.displaced.set(pc, this.table.get(index));
    }

    private matchesEntry(pc: number, index: number) {
        return pc === (pc >>> 0) && this.entryTags[index] === pcTag(pc);
    }

    private promote(pc: number) {
        const block = this.displaced.get(pc);
        if (!block) return false;
        const index = slot(pc);
        this.retainSlot(index);
        this.displaced.delete(pc);
        this.table.set(index, block);
        this.entryTags[index] = pcTag(pc);
        return true;
    }

    private unlink(pc: number) {
        this.owners.delete(pc);
        this.displaced.delete(pc);
        const index = slot(pc);
        if (!this.matchesEntry(pc, index)) return;
        this.entryTags[index] = 0;
        this.table.set(index, null);
    }

    invalidateRegion(start: number, end: number) {
        // Direct links never cross owners. Retract every entry in this
        // region, including those outside the modified instruction line.
        let removedPending = false;
        for (let pc = start; pc < end; pc += 4) {
            const value = this.owners.get(pc);
            if ((typeof value === 'number' ? value : value?.owner) !== start) continue;
            removedPending ||= typeof value === 'object';
            this.unlink(pc);
        }
        if (removedPending) this.cancelObsoleteRegionJobs();
    }

    invalidate(removed?: Set<number>) {
        if (!removed) {
            this.pending = [];
            this.pendingSlots.clear();
            if (this.timer !== undefined) clearTimeout(this.timer);
            this.timer = undefined;
            this.pendingRegions = [];
            if (this.regionTimer !== undefined) clearTimeout(this.regionTimer);
            this.regionTimer = undefined;
            this.regionDeadline = Infinity;
        }
        for (const [pc, value] of this.owners) {
            if (!removed || removed.has(typeof value === 'number' ? value : value.owner)) this.unlink(pc);
        }
        this.cancelObsoleteRegionJobs(!removed);
    }

    private cancelObsoleteRegionJobs(all = false) {
        // Let mixed jobs finish so surviving reservations can link or retry.
        for (const [controller, regions] of this.activeRegionJobs) {
            if (controller.signal.aborted) continue;
            if (all || !regions.some(({entries, reservation}) => entries.some(pc => this.owners.get(pc) === reservation))) {
                controller.abort();
            }
        }
    }

    // Interrupts can synchronously re-enter the executor. A nested dispatch
    // must not borrow a second thread's live registers, even via another cache.
    withRegisters<T>(state: CpuState, run: () => T): T {
        const buffer = this.registers.buffer;
        if (WasmBlockCache.inUse.has(buffer)) return run();
        WasmBlockCache.inUse.add(buffer);
        this.active = state;
        try {
            return state.withWorkerRegisters(this.views, run);
        } finally {
            this.active = undefined;
            WasmBlockCache.inUse.delete(buffer);
        }
    }

    private publishVectorComparison(state: CpuState) {
        const registers = this.registers, pc = registers[pendingComparePc];
        if (!pc) return;
        state.setVfpuComparison(registers[vectorCondition], registers[previousVectorCondition], pc);
        registers[pendingComparePc] = 0;
    }

    private publishVramStores() {
        // Publish only the bytes written by this batch before a bus call can
        // send a command, or before the scheduler runs a different thread.
        const r = this.registers;
        const first = r[vramWriteMask], second = r[vramWriteMask + 1];
        const third = r[vramWriteMask + 2], fourth = r[vramWriteMask + 3];
        if (!(first | second | third | fourth)) return;
        const group = r[vramWriteBase];
        r[vramWriteMask] = r[vramWriteMask + 1] = r[vramWriteMask + 2] = r[vramWriteMask + 3] = 0;
        this.publishVramBytes(group, first);
        this.publishVramBytes(group + 32, second);
        this.publishVramBytes(group + 64, third);
        this.publishVramBytes(group + 96, fourth);
    }

    private publishVramBytes(base: number, mask: number) {
        while (mask) {
            const first = 31 - Math.clz32(mask & -mask);
            const gaps = ~(mask | ((1 << first) - 1));
            const end = gaps ? 31 - Math.clz32(gaps & -gaps) : 32;
            this.memory.markVramWrite(base + first, end - first);
            mask = end < 32 ? mask & (-1 << end) : 0;
        }
    }

    execute(state: CpuState, cycleLimit: number | KernelClock = maxDispatchCycles): boolean {
        const pc = state.PC >>> 0;
        if (!pc || this.observesFetches !== state.icache.observesFetches) return false;
        const entryMatches = this.matchesEntry(pc, slot(pc));
        if (!entryMatches && !this.displaced.size) return false;
        const budget = typeof cycleLimit === 'number' ? cycleLimit : cycleLimit.boundedCyclesUntilDeadline(maxDispatchCycles);
        if (budget < 1 || (!entryMatches && !this.promote(pc))) return false;
        if (!state.canRunWasmBlocks) return false;
        if (this.active !== state) {
            if (WasmBlockCache.inUse.has(this.registers.buffer)) return false;
            return this.withRegisters(state, () => this.execute(state, budget));
        }
        const r = this.registers;
        r[lo] = state.LO;
        r[hi] = state.HI;
        r[cc] = +state.fcr31_cc;
        r[scalarMode] = scalarModeFor(state);
        r[scalarExceptions] = state.fcr31Exceptions;
        r[useVectorHelper] = +state.hasVfpuPrefix;
        r[useVramFastPath] = +(this.vramPages !== undefined && this.memory.canAccessVramWithPages(this.vramPages));
        r[vectorCondition] = state.vfprc[VFPU_CTRL.CC];
        r[pendingHandoff] = 0;
        this.remainingClockBudget = budget;
        let next: number;
        try {
            next = this.run(pc, budget);
        } finally {
            state.fcr31Exceptions = r[scalarExceptions];
            this.publishVramStores();
            this.publishVectorComparison(state);
        }
        const elapsed = this.remainingClockBudget - r[remaining];
        if (!elapsed) return false;
        state.LO = r[lo];
        state.HI = r[hi];
        state.fcr31_cc = !!r[cc];
        state.PC = next;
        state.nPC = next + 4;
        state.jumpCall = null;
        const clock = state.kernelClock;
        const countHostCycles = !state.insideInterrupt && state.executionDeadline !== Infinity;
        const handoff = r[pendingHandoff];
        if (handoff) {
            if (handoff & breakHandoff) {
                state.completeWasmBreak(handoff & ~3, !!(handoff & breakDelaySlot), clock, elapsed, countHostCycles);
                return true;
            }
            if (handoff & debugBreakHandoff) {
                state.IDATA = dbreakOpcode;
                state.completeWasmDebugBreak(handoff & ~3, clock, elapsed, countHostCycles);
                return true;
            }
            if (handoff === reservedHandoff) {
                const operand = r[handoffOperand];
                state.completeWasmReservedInstruction(operand & ~3, r[reservedWord], !!(operand & 1), clock, elapsed, countHostCycles);
                return true;
            }
            if ((handoff & 63) === delaySlotHandoff) {
                state.continueWasmDelaySlot(r[handoffOperand], handoff >>> 6);
            } else if (handoff !== eretOpcode) {
                state.completeWasmSyscall(handoff, clock, elapsed, countHostCycles);
                return true;
            } else {
                // Return after publishing the block's registers.
                state.returnFromException();
            }
        }
        state.checkCompiledCycles(clock, elapsed, countHostCycles, 0);
        return true;
    }
}
