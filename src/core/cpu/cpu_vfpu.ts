export const enum VectorSize { Single = 1, Pair = 2, Triple = 3, Quad = 4 }
export const enum MatrixSize { M_2x2 = 2, M_3x3 = 3, M_4x4 = 4 }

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
