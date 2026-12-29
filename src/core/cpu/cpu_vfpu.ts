import {MathFloat} from "../../global/math";
import {arcSineSegments, exponentSegments, logarithmSegments, reciprocalSegments, reciprocalSqrtSegments, sineSegments,
    squareRootSegments} from './cpu_vfpu_tables';

export const enum VectorSize { Single = 1, Pair = 2, Triple = 3, Quad = 4 }
export type VfpuPrecision = 'accurate' | 'fast';

export const enum VfpuTrigOperation { Sine, Cosine, NegativeSine }
export const enum VfpuExponentOperation { Vsbz, Vlgb, Vsbn, Vwbn }
export const enum VfpuCompareOperation { LessThan, GreaterOrEqual, ThreeWay }
export const enum VfpuMathOperation {
    Sine, Cosine, NegativeSine, Reciprocal, NegativeReciprocal, ReciprocalSqrt, Sqrt, Log2, Exp2, ReciprocalExp2, ArcSine,
}

const FLOAT_SIGN = 0x80000000;
const FLOAT_INFINITY = 0x7f800000;
const VFPU_NAN = 0x7f800001;
const MIN_NORMAL = 0x00800000;
const FRACTION_MASK = 0x007fffff;
const QUARTER_TURN = 0x00800000;

const prefixConstants = [0, 1, 2, 1 / 2, 3, 1 / 3, 1 / 4, 1 / 6];
export const vfpuAverageWeights = [0, 0xf000, 0xf0ff, 0xff55, 0xffaa] as const;

export function isVfpuPrefixInstruction(name: string) {
    return name === 'vpfxs' || name === 'vpfxt' || name === 'vpfxd';
}

export function vfpuIdentityMask(destination: number, size: VectorSize) {
    return 1 << (2 * (destination & (size >= VectorSize.Triple ? 3 : 1)));
}

export function vfpuPrefixConstant(index: number, extended: number) {
    return prefixConstants[index | (extended << 2)];
}

export function vfpuFlushDenormal(bits: number) {
    return (bits & FLOAT_INFINITY) === 0 ? bits & FLOAT_SIGN : bits;
}

export function vfpuArithmeticBits(value: number, nanSign = 0) {
    if (Number.isNaN(value)) return VFPU_NAN | nanSign;
    // The result flushes before rounding can promote it to the smallest normal float.
    if (Math.abs(value) < 2 ** -126) return value < 0 || Object.is(value, -0) ? FLOAT_SIGN : 0;
    return MathFloat.reinterpretFloatAsInt(value);
}

function quadraticWeight(remainder: number) {
    // The squarer uses only the upper ten bits of the offset within a segment.
    const distance = (remainder >>> 6) - 512;
    return Math.ceil(distance * distance / 256);
}

function interpolate(table: Int32Array, index: number, fields = 3) {
    const start = (index >>> 16) * fields;
    const remainder = index & 0xffff;
    const linear = Math.floor(table[start + 1] * remainder / 131072);
    const quadratic = Math.floor(table[start + 2] * quadraticWeight(remainder) / 512);
    return table[start] + linear + quadratic;
}

function interpolateAngle(table: Int32Array, index: number, fractionalBits: number, mask: number) {
    const shift = table[(index >>> 16) * 4 + 3];
    // The VFPU truncates the scaled fixed-point result before converting it to float.
    const fixed = Math.floor((interpolate(table, index, 4) & mask) * 2 ** shift);
    return MathFloat.reinterpretFloatAsInt(fixed / 2 ** fractionalBits);
}

function logarithm(magnitude: number) {
    const exponent = (magnitude >>> 23) - 127;
    const fraction = magnitude & FRACTION_MASK;
    const start = (fraction >>> 16) * 3;
    const remainder = fraction & 0xffff;
    // The fractional part uses a coarser grid when it is added to a larger integer exponent.
    const precision = exponent < 0 ? 128 : 2 ** Math.max(0, 31 - Math.clz32(exponent));
    const curvature = logarithmSegments[start + 2];
    const roundedCurvature = Math.trunc(curvature / precision) * precision;
    const base = (logarithmSegments[start] + 2 * (curvature - roundedCurvature)) & -precision;
    const quadratic = Math.floor(roundedCurvature * quadraticWeight(remainder) / 512) & -precision;
    const step = precision * 4;
    const slope = logarithmSegments[start + 1] & -step;
    const mantissa = (base + quadratic + slope * remainder / 131072) / step;
    const rounded = exponent < 0 ? Math.ceil(mantissa) : Math.floor(mantissa);
    const absolute = Math.abs(exponent + rounded * step / 16777216);
    return MathFloat.reinterpretFloatAsInt(absolute) | (exponent < 0 ? FLOAT_SIGN : 0);
}

export function vfpuMathBits(bits: number, operation: VfpuMathOperation): number {
    const magnitude = bits & ~FLOAT_SIGN;
    const sign = bits & FLOAT_SIGN;
    const value = MathFloat.reinterpretIntAsFloat(bits);
    switch (operation) {
        case VfpuMathOperation.Sine: return vfpuTrigBits(bits, VfpuTrigOperation.Sine);
        case VfpuMathOperation.Cosine: return vfpuTrigBits(bits, VfpuTrigOperation.Cosine);
        case VfpuMathOperation.NegativeSine: return vfpuTrigBits(bits, VfpuTrigOperation.NegativeSine);
        case VfpuMathOperation.NegativeReciprocal: return vfpuMathBits(bits, VfpuMathOperation.Reciprocal) ^ FLOAT_SIGN;
        case VfpuMathOperation.Reciprocal:
            if (magnitude < MIN_NORMAL) return sign | FLOAT_INFINITY;
            if (magnitude > FLOAT_INFINITY) return sign | VFPU_NAN;
            if (magnitude > 0x7e800000) return sign;
            return sign | ((interpolate(reciprocalSegments, magnitude & FRACTION_MASK) + 0x3f800000 - (magnitude & FLOAT_INFINITY)) & ~3);
        case VfpuMathOperation.ReciprocalSqrt: {
            if (magnitude < MIN_NORMAL) return sign | FLOAT_INFINITY;
            if (sign || magnitude > FLOAT_INFINITY) return sign | VFPU_NAN;
            if (magnitude === FLOAT_INFINITY) return 0;
            const normalized = (magnitude + MIN_NORMAL) >>> 1;
            const exponent = (normalized & FLOAT_INFINITY) - 0x20000000;
            return (interpolate(reciprocalSqrtSegments, normalized & FRACTION_MASK) - exponent) & ~3;
        }
        case VfpuMathOperation.Sqrt: {
            if (magnitude < MIN_NORMAL) return 0;
            if (sign || magnitude > FLOAT_INFINITY) return VFPU_NAN;
            if (magnitude === FLOAT_INFINITY) return FLOAT_INFINITY;
            const normalized = (magnitude + MIN_NORMAL) >>> 1;
            const exponent = (normalized & FLOAT_INFINITY) - 0x20000000;
            return (interpolate(squareRootSegments, normalized & FRACTION_MASK) + exponent) & ~3;
        }
        case VfpuMathOperation.Log2:
            if (magnitude < MIN_NORMAL) return FLOAT_SIGN | FLOAT_INFINITY;
            if (sign || magnitude > FLOAT_INFINITY) return VFPU_NAN;
            if (magnitude === FLOAT_INFINITY) return FLOAT_INFINITY;
            return logarithm(magnitude);
        case VfpuMathOperation.ReciprocalExp2: return vfpuMathBits(bits ^ FLOAT_SIGN, VfpuMathOperation.Exp2);
        case VfpuMathOperation.Exp2: {
            if (magnitude < MIN_NORMAL) return 0x3f800000;
            if (magnitude > FLOAT_INFINITY) return VFPU_NAN;
            if (value <= -126) return 0;
            if (value >= 128) return FLOAT_INFINITY;
            const fixed = Math.trunc(value * MIN_NORMAL) - Number(value < 0);
            const fraction = fixed & FRACTION_MASK;
            const positive = fraction ? interpolate(exponentSegments, fraction) & ~3 : 0x3f800000;
            return positive + (fixed & ~FRACTION_MASK);
        }
        case VfpuMathOperation.ArcSine: {
            if (magnitude > 0x3f800000) return sign | VFPU_NAN;
            const phase = Math.floor(Math.abs(value) * QUARTER_TURN);
            if (phase === 0) return sign;
            if (phase === QUARTER_TURN) return sign | 0x3f800000;
            return sign | interpolateAngle(arcSineSegments, phase, 30, phase < 65536 ? ~1 : ~3);
        }
    }
}

export function vfpuTrigBits(bits: number, operation: VfpuTrigOperation) {
    const cosine = operation === VfpuTrigOperation.Cosine;
    const sign = 0x80000000;
    let outputSign = cosine ? 0 : bits & sign;
    if (operation === VfpuTrigOperation.NegativeSine) outputSign ^= sign;
    const exponent = (bits >>> 23) & 255;
    if (exponent === 255) return outputSign | VFPU_NAN;

    // The angle reducer shifts the significand into quarter turns with 23 fractional bits.
    // Large exponents wrap the shift count, except when the reducer clears the significand.
    const shift = exponent - 127;
    const significand = (bits & 0x7fffff) | 0x800000;
    let fixed = 0;
    if (shift < 0) {
        if (shift >= -23) fixed = significand >>> -shift;
    } else if (!(shift >= 25 && shift < 32) && (exponent & 0x9f) !== 0x9f) {
        fixed = significand << shift;
    }
    const phase = fixed & (4 * QUARTER_TURN - 1);
    const halfTurn = phase & (2 * QUARTER_TURN - 1);
    if (phase >= 2 * QUARTER_TURN) outputSign ^= sign;
    if (cosine && halfTurn >= QUARTER_TURN) outputSign ^= sign;
    const acuteAngle = Math.min(halfTurn, 2 * QUARTER_TURN - halfTurn);
    const sineAngle = cosine ? QUARTER_TURN - acuteAngle : acuteAngle;
    if (sineAngle === 0) return outputSign;
    if (sineAngle === QUARTER_TURN) return outputSign | 0x3f800000;
    return outputSign | interpolateAngle(sineSegments, QUARTER_TURN - sineAngle, 28, ~3);
}

export const enum VfpuPackOperation {
    FloatToHalf = 0x12, HalfToFloat = 0x13,
    UnsignedByteToInt = 0x18, SignedByteToInt, UnsignedShortToInt, SignedShortToInt,
    IntToUnsignedByte, IntToSignedByte, IntToUnsignedShort, IntToSignedShort,
}

export function vfpuHalfToFloatBits(half: number) {
    const sign = (half & 0x8000) << 16;
    const exponent = (half >>> 10) & 31;
    const mantissa = half & 0x3ff;
    if (exponent === 0) return sign;
    // The VFPU retains the bit positions of NaN payloads when unpacking a half.
    if (exponent === 31) return sign | 0x7f800000 | mantissa;
    return sign | ((exponent + 112) << 23) | (mantissa << 13);
}

function vfpuFloatToHalfBits(bits: number) {
    const sign = (bits >>> 16) & 0x8000;
    const exponent = (bits >>> 23) & 0xff;
    if (exponent === 255) return sign | 0x7c00 | (bits & 0x3ff);
    if (exponent >= 143) return sign | 0x7c00;
    if (exponent <= 112) return sign;
    return sign | ((exponent - 112) << 10) | ((bits >>> 13) & 0x3ff);
}

export function vfpuPackBytes(signed: boolean, x: number, y: number, z: number, w: number) {
    if (signed) return (x >>> 24) | ((y >>> 24) << 8) | ((z >>> 24) << 16) | (w & 0xff000000);
    return (Math.max(0, x) >>> 23) | ((Math.max(0, y) >>> 23) << 8) |
        ((Math.max(0, z) >>> 23) << 16) | ((Math.max(0, w) >>> 23) << 24);
}

export function vfpuPackVector(source: number[], size: VectorSize, operation: VfpuPackOperation, result: number[]) {
    let length = 0;
    switch (operation) {
        case VfpuPackOperation.FloatToHalf:
            for (let lane = 0; lane < size; lane += 2) {
                result[length++] = vfpuFloatToHalfBits(source[lane]) | (vfpuFloatToHalfBits(source[lane + 1]) << 16);
            }
            break;
        case VfpuPackOperation.HalfToFloat:
            for (let lane = 0; lane < Math.min(size, 2); lane++) {
                result[length++] = vfpuHalfToFloatBits(source[lane]);
                result[length++] = vfpuHalfToFloatBits(source[lane] >>> 16);
            }
            break;
        case VfpuPackOperation.UnsignedByteToInt:
        case VfpuPackOperation.SignedByteToInt:
            for (let lane = 0; lane < 4; lane++) {
                const byte = (source[0] >>> (lane * 8)) & 0xff;
                result[length++] = operation === VfpuPackOperation.SignedByteToInt ? byte << 24 : (byte * 0x01010101) >>> 1;
            }
            break;
        case VfpuPackOperation.UnsignedShortToInt:
        case VfpuPackOperation.SignedShortToInt: {
            const shift = operation === VfpuPackOperation.SignedShortToInt ? 16 : 15;
            for (let lane = 0; lane < Math.min(size, 2); lane++) {
                result[length++] = (source[lane] & 0xffff) << shift;
                result[length++] = (source[lane] >>> 16) << shift;
            }
            break;
        }
        case VfpuPackOperation.IntToUnsignedByte:
        case VfpuPackOperation.IntToSignedByte:
            result[length++] = vfpuPackBytes(operation === VfpuPackOperation.IntToSignedByte, source[0], source[1], source[2], source[3]);
            break;
        case VfpuPackOperation.IntToUnsignedShort:
        case VfpuPackOperation.IntToSignedShort: {
            const signed = operation === VfpuPackOperation.IntToSignedShort;
            for (let lane = 0; lane < size; lane += 2) {
                const low = signed ? source[lane] >>> 16 : Math.max(0, source[lane]) >>> 15;
                const high = signed ? source[lane + 1] >>> 16 : Math.max(0, source[lane + 1]) >>> 15;
                result[length++] = low | (high << 16);
            }
            break;
        }
    }
    return length;
}

export function vfpuMinMaxKey(bits: number) {
    const magnitude = bits & 0x7fffffff;
    if (magnitude < 0x00800000) return 0;
    return bits < 0 ? -magnitude : magnitude;
}

const dotProducts = new Int32Array(VectorSize.Quad);
const dotExponents = new Int32Array(VectorSize.Quad);
const fastDotBits = new Int32Array(2);
const fastDotFloats = new Float32Array(fastDotBits.buffer);

export function vfpuDotBitsFast(left: number[], right: number[], count = left.length) {
    let sum = 0;
    for (let lane = 0; lane < count; lane++) {
        fastDotBits[0] = vfpuFlushDenormal(left[lane]);
        fastDotBits[1] = vfpuFlushDenormal(right[lane]);
        sum += fastDotFloats[0] * fastDotFloats[1];
    }
    // Keep the PSP result for exceptional operands and results near zero.
    if (!Number.isFinite(sum) || Math.abs(sum) < 2 ** -126) return vfpuDotBits(left, right, count);
    return MathFloat.reinterpretFloatAsInt(sum);
}

export function vfpuDotBits(left: number[], right: number[], count = left.length) {
    const fractionMask = 0x7fffff;
    const implicitBit = 0x800000;
    const productUnit = 0x200000;
    let terms = 0;
    let largestExponent = -254;
    let infinitySign = 0;
    for (let lane = 0; lane < count; lane++) {
        const x = left[lane], y = right[lane];
        const xExponent = (x >>> 23) & 255, yExponent = (y >>> 23) & 255;
        const xFraction = x & fractionMask, yFraction = y & fractionMask;
        const sign = (x ^ y) < 0 ? -1 : 1;
        if (xExponent === 255 || yExponent === 255) {
            if ((xExponent === 255 && xFraction !== 0) || (yExponent === 255 && yFraction !== 0) ||
                xExponent === 0 || yExponent === 0 || (infinitySign && infinitySign !== sign)) return 0x7f800001;
            infinitySign = sign;
        }
        if (!xExponent || !yExponent) continue;

        // The intermediate multiplier keeps two extra bits and rounds an inexact product to odd.
        const product = (implicitBit + xFraction) * (implicitBit + yFraction);
        const extraPrecision = Math.floor(product / productUnit) | Number((product & (productUnit - 1)) !== 0);
        dotProducts[terms] = sign * extraPrecision;
        const exponent = xExponent + yExponent - 254;
        dotExponents[terms++] = exponent;
        largestExponent = Math.max(largestExponent, exponent);
    }
    if (infinitySign) return infinitySign < 0 ? 0xff800000 : 0x7f800000;

    let sum = 0;
    for (let lane = 0; lane < terms; lane++) {
        const product = dotProducts[lane];
        const aligned = Math.abs(product) >>> Math.min(28, largestExponent - dotExponents[lane]);
        sum += product < 0 ? -aligned : aligned;
    }
    const sign = sum < 0 ? 0x80000000 : 0;
    let mantissa = Math.abs(sum) >>> 2;
    if (!mantissa) return sign;

    const shift = 8 - Math.clz32(mantissa);
    largestExponent += shift;
    if (shift > 0) {
        const half = 1 << (shift - 1);
        const top = mantissa >>> shift;
        const remainder = mantissa & (2 * half - 1);
        mantissa = top + Number(remainder + (top & 1) > half);
        if (mantissa === 2 * implicitBit) {
            mantissa >>>= 1;
            largestExponent++;
        }
    } else {
        mantissa <<= -shift;
    }
    if (largestExponent < -126) return sign;
    if (largestExponent > 127) return sign | 0x7f800000;
    return sign | ((largestExponent + 127) << 23) | (mantissa & fractionMask);
}

export const VfpuConstants = [
	{ name: "VFPU_ZERO", value: 0.0 },
	{ name: "VFPU_HUGE", value: 340282346638528859811704183484516925440 },
	{ name: "VFPU_SQRT2", value: Math.sqrt(2.0) },
	{ name: "VFPU_SQRT1_2", value: Math.sqrt(1.0 / 2.0) },
	{ name: "VFPU_2_SQRTPI", value: 2.0 / Math.sqrt(Math.PI) },
	{ name: "VFPU_2_PI", value: 2.0 / Math.PI },
	{ name: "VFPU_1_PI", value: 1.0 / Math.PI },
	{ name: "VFPU_PI_4", value: Math.PI / 4.0 },
	{ name: "VFPU_PI_2", value: Math.PI / 2.0 },
	{ name: "VFPU_PI", value: Math.PI },
	{ name: "VFPU_E", value: Math.E },
	{ name: "VFPU_LOG2E", value: Math.log2(Math.E) },
	{ name: "VFPU_LOG10E", value: Math.log10(Math.E) },
	{ name: "VFPU_LN2", value: Math.log(2) },
	{ name: "VFPU_LN10", value: Math.log(10) },
	{ name: "VFPU_2PI", value: 2.0 * Math.PI },
	{ name: "VFPU_PI_6", value: Math.PI / 6.0 },
	{ name: "VFPU_LOG10TWO", value: Math.log10(2.0) },
	{ name: "VFPU_LOG2TEN", value: Math.log2(10.0) },
	{ name: "VFPU_SQRT3_2", value: Math.sqrt(3.0) / 2.0 },
];

function computeVectorRegs(vectorReg: number, N: VectorSize): readonly number[] {
    const mtx = (vectorReg >>> 2) & 7;
    const col = vectorReg & 3;
    let row = 0;
    let length = 0;
    let transpose = (vectorReg >>> 5) & 1;

    switch (N) {
		case VectorSize.Single: transpose = 0; row = (vectorReg >>> 5) & 3; length = 1; break;
		case VectorSize.Pair: row = (vectorReg >>> 5) & 2; length = 2; break;
		case VectorSize.Triple: row = (vectorReg >>> 6) & 1; length = 3; break;
		case VectorSize.Quad: row = (vectorReg >>> 5) & 2; length = 4; break;
		default: debugger;
	}

    const regs: number[] = new Array(length);
    for (let i = 0; i < length; i++) {
        let index = mtx * 4;
        if (transpose) {
			index += ((row + i) & 3) + col * 32;
		} else {
			index += col + ((row + i) & 3) * 32;
		}
		regs[i] = index;
	}
	return regs;
}

const vectorRegisters = [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad].map(size =>
    Array.from({length: 128}, (_, reg) => computeVectorRegs(reg, size)));

export function getVectorRegs(vectorReg: number, size: VectorSize): readonly number[] {
    return vectorRegisters[size - 1][vectorReg & 127];
}

function computeMatrixRegs(matrixReg: number, N: VectorSize) {
    if (N === VectorSize.Single) return getVectorRegs(matrixReg, N);
    const mtx = (matrixReg >> 2) & 7;
    const col = matrixReg & 3;

    let row = 0;
    let side = 0;

    switch (N) {
		case VectorSize.Pair: row = (matrixReg >> 5) & 2; side = 2; break;
		case VectorSize.Triple: row = (matrixReg >> 6) & 1; side = 3; break;
		case VectorSize.Quad: row = (matrixReg >> 5) & 2; side = 4; break;
		default: debugger;
	}

    const transpose = (matrixReg >> 5) & 1;

    const regs: number[] = new Array(side * side);
    for (let i = 0; i < side; i++) {
		for (let j = 0; j < side; j++) {
            let index = mtx * 4;
            if (transpose) {
				index += ((row + i) & 3) + ((col + j) & 3) * 32;
			} else {
				index += ((col + j) & 3) + ((row + i) & 3) * 32;
			}
			regs[j * side + i] = index;
		}
	}
	return regs;
}

const matrixRegisters = [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad].map(size =>
    Array.from({length: 128}, (_, reg) => computeMatrixRegs(reg, size)));

export function getMatrixRegs(matrixReg: number, size: VectorSize): readonly number[] {
    return matrixRegisters[size - 1][matrixReg & 127];
}
