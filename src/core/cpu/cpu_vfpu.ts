export const enum VectorSize { Single = 1, Pair = 2, Triple = 3, Quad = 4 }
export const enum MatrixSize { M_2x2 = 2, M_3x3 = 3, M_4x4 = 4 }

export function vfpuHalfToFloatBits(half: number) {
    const sign = (half & 0x8000) << 16;
    const exponent = (half >>> 10) & 31;
    const mantissa = half & 0x3ff;
    if (exponent === 0) return sign;
    // The VFPU retains the bit positions of NaN payloads when unpacking a half.
    if (exponent === 31) return sign | 0x7f800000 | mantissa;
    return sign | ((exponent + 112) << 23) | (mantissa << 13);
}

export function vfpuMinMaxKey(bits: number) {
    const magnitude = bits & 0x7fffffff;
    if (magnitude < 0x00800000) return 0;
    return bits < 0 ? -magnitude : magnitude;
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

export function getVectorRegs(vectorReg: number, N: VectorSize) {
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

export function getMatrixRegs(matrixReg: number, N: MatrixSize) {
    const mtx = (matrixReg >> 2) & 7;
    const col = matrixReg & 3;

    let row = 0;
    let side = 0;

    switch (N) {
		case MatrixSize.M_2x2: row = (matrixReg >> 5) & 2; side = 2; break;
		case MatrixSize.M_3x3: row = (matrixReg >> 6) & 1; side = 3; break;
		case MatrixSize.M_4x4: row = (matrixReg >> 5) & 2; side = 4; break;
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
