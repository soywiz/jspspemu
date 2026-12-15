import {MathFloat} from '../../global/math';

export function truncateFloat24(value: number) {
    return MathFloat.reinterpretIntAsFloat(MathFloat.reinterpretFloatAsInt(value) & 0xFFFFFF00);
}

export function addViewportCenter(position: number, center: number) {
    if (!position || !center) return position + center;
    // The GE aligns both terms to the larger exponent's 15 fractional bits before adding.
    const scale = 2 ** (15 - Math.floor(Math.log2(Math.max(Math.abs(position), Math.abs(center)))));
    return (Math.trunc(position * scale) + Math.trunc(center * scale)) / scale;
}

function productExponent(left: number, right: number) {
    if (!left || !right) return -Infinity;
    return ((MathFloat.reinterpretFloatAsInt(left) >>> 23) & 255)
        + ((MathFloat.reinterpretFloatAsInt(right) >>> 23) & 255);
}

export function geMatrixDot(matrix: Float32Array, row: number, x: number, y: number, z: number, w: number) {
    const a = matrix[row], b = matrix[row + 4], c = matrix[row + 8], d = matrix[row + 12];
    const exponent = Math.max(productExponent(a, x), productExponent(b, y), productExponent(c, z), productExponent(d, w));
    if (exponent === -Infinity) return 0;
    // The GE truncates each product to a common bit weight before summing the row.
    const scale = 2 ** (269 - exponent);
    return truncateFloat24((Math.trunc(a * x * scale) + Math.trunc(b * y * scale) +
        Math.trunc(c * z * scale) + Math.trunc(d * w * scale)) / scale);
}

export function multiplyGeMatrices(out: Float32Array, left: Float32Array, right: Float32Array) {
    for (let column = 0; column < 16; column += 4) {
        const x = right[column], y = right[column + 1], z = right[column + 2], w = right[column + 3];
        for (let row = 0; row < 4; row++) out[column + row] = geMatrixDot(left, row, x, y, z, w);
    }
}

function textureReciprocalTable() {
    // Fit each segment to the reciprocal over its 256 input mantissas, minimizing the
    // largest error after the GE's rounding step. Keep exact powers of two exact.
    const segments: [number, number][] = [];
    for (let segment = 0; segment < 128; segment++) {
        const start = 1 + segment / 128;
        const end = start + 1 / 128;
        const intercept = Math.floor(131072 / start);
        const slope = Math.round(32768 * (1 / end - 1 / start));
        const exact = Float64Array.from({length: 256}, (_, step) => 65536 / (start + step / 32768));
        const minIntercept = segment === 0 ? intercept : intercept - 3;
        const maxIntercept = segment === 0 ? intercept : intercept + 2;
        let bestIntercept = intercept, bestSlope = slope, bestError = Infinity;
        for (let b = minIntercept; b <= maxIntercept; b++) {
            for (let m = slope - 2; m <= slope + 2; m++) {
                let error = 0;
                for (let step = 0; step < exact.length && error < bestError; step++) {
                    error = Math.max(error, Math.abs(((64 * b + 63 + m * step) >> 7) - exact[step]));
                }
                if (error < bestError) {
                    bestError = error;
                    bestIntercept = b;
                    bestSlope = m;
                }
            }
        }
        segments.push([bestIntercept, bestSlope]);
    }
    return segments;
}

export const geReciprocalTable = textureReciprocalTable();

export function geReciprocal(value: number) {
    const bits = MathFloat.reinterpretFloatAsInt(value);
    const exponent = (bits >>> 23) & 255;
    if (!exponent || exponent === 255) return 1 / value;
    const mantissa = (bits >>> 8) & 32767;
    const [base, slope] = geReciprocalTable[mantissa >>> 8];
    const reciprocal = (64 * base + 63 + slope * (mantissa & 255)) >> 7;
    return Math.sign(value) * reciprocal * 2 ** (111 - exponent);
}
