import {MathFloat} from '../../global/math';

export function truncateFloat24(value: number) {
    return MathFloat.reinterpretIntAsFloat(MathFloat.reinterpretFloatAsInt(value) & 0xFFFFFF00);
}

export function truncateProductFloat24(value: number) {
    if (!value || !Number.isFinite(value)) return value;
    // A float32 round before discarding mantissa bits can round the product up to the next float24.
    const scale = 2 ** (15 - Math.floor(Math.log2(Math.abs(value))));
    return Math.trunc(value * scale) / scale;
}

export function addViewportCenter(position: number, center: number) {
    if (!position || !center) return position + center;
    // The GE aligns both terms to the larger exponent's 15 fractional bits before adding.
    const scale = 2 ** (15 - Math.floor(Math.log2(Math.max(Math.abs(position), Math.abs(center)))));
    return (Math.trunc(position * scale) + Math.trunc(center * scale)) / scale;
}

const viewportScales = Float64Array.from({length: 255}, (_, exponent) => 2 ** (142 - exponent));
const texturePlaneScales = Float64Array.from({length: 255}, (_, exponent) => 2 ** (141 - exponent));

// Both terms are GE floats. The exponent bits give the alignment grid for
// normal values, and the general path handles zeros and exceptional inputs.
export function addFloat24ViewportCenter(position: number, center: number) {
    if (!position || !center) return position + center;
    const exponent = biasedExponent(Math.max(Math.abs(position), Math.abs(center)));
    if (!exponent || exponent === 255) return addViewportCenter(position, center);
    const scale = viewportScales[exponent];
    return (Math.trunc(position * scale) + Math.trunc(center * scale)) / scale;
}

export function alignSpriteSpan(output: Float32Array, first: number, second: number, scale: number, center: number,
                         offset: number, startBias: number) {
    const a = Math.floor((addViewportCenter(truncateFloat24(first) * scale, center) - offset) * 16);
    const b = Math.floor((addViewportCenter(truncateFloat24(second) * scale, center) - offset) * 16);
    if (!scale || a === b) {
        output[0] = output[1] = first;
        output[2] = 0;
        output[3] = 1;
        return;
    }
    const start = Math.floor((a + (a < b ? startBias : 7)) / 16);
    const end = Math.floor((b + (a < b ? 7 : startBias)) / 16);
    output[0] = (start + offset - center) / scale;
    output[1] = (end + offset - center) / scale;
    output[2] = (16 * start - a) / (b - a);
    output[3] = (16 * end - a) / (b - a);
}

function productExponent(left: number, right: number) {
    if (!left || !right) return -Infinity;
    return biasedExponent(left) + biasedExponent(right);
}

function biasedExponent(value: number) { return (MathFloat.reinterpretFloatAsInt(value) >>> 23) & 255; }

const productScales = Float64Array.from({length: 511}, (_, exponent) => 2 ** (269 - exponent));

export function geDifferenceOfProducts(a: number, b: number, c: number, d: number) {
    const exponent = Math.max(productExponent(a, b), productExponent(c, d));
    if (exponent === -Infinity) return 0;
    const scale = productScales[exponent];
    return truncateFloat24((Math.trunc(a * b * scale) - Math.trunc(c * d * scale)) / scale);
}

export function geMatrixDot(matrix: Float32Array, row: number, x: number, y: number, z: number, w: number) {
    const a = matrix[row], b = matrix[row + 4], c = matrix[row + 8], d = matrix[row + 12];
    const exponent = Math.max(productExponent(a, x), productExponent(b, y), productExponent(c, z), productExponent(d, w));
    if (exponent === -Infinity) return 0;
    // The GE truncates each product to a common bit weight before summing the row.
    return sumGeProducts(a * x, b * y, c * z, d * w, productScales[exponent]);
}

function sumGeProducts(a: number, b: number, c: number, d: number, scale: number) {
    return truncateFloat24((Math.trunc(a * scale) + Math.trunc(b * scale) +
        Math.trunc(c * scale) + Math.trunc(d * scale)) / scale);
}

export function gePositionTransform(matrix: Float32Array) {
    const words = getMatrixWords(matrix);
    const exponents = new Float64Array(words.length);
    for (let i = 0; i < words.length; i++) exponents[i] = matrixOperandExponent(words[i]);
    return (out: Float32Array, x: number, y: number, z: number) => {
        // All four rows use these same vertex exponents and a homogeneous coordinate of one.
        const xExp = x ? biasedExponent(x) : -Infinity;
        const yExp = y ? biasedExponent(y) : -Infinity;
        const zExp = z ? biasedExponent(z) : -Infinity;
        for (let row = 0; row < 4; row++) {
            const exponent = Math.max(exponents[row] + xExp, exponents[row + 4] + yExp,
                exponents[row + 8] + zExp, exponents[row + 12] + 127);
            if (exponent === -Infinity) {
                out[row] = 0;
                continue;
            }
            const scale = productScales[exponent];
            out[row] = truncateFloat24((Math.trunc(matrix[row] * x * scale) + Math.trunc(matrix[row + 4] * y * scale) +
                Math.trunc(matrix[row + 8] * z * scale) + Math.trunc(matrix[row + 12] * scale)) / scale);
        }
    };
}

const matrixExponents = new Float64Array(16);
const matrixWords = new WeakMap<Float32Array, Uint32Array>();
const identityWords = new Int32Array(16);
const identityProduct = new Float32Array(identityWords.buffer);

function getMatrixWords(matrix: Float32Array) {
    let words = matrixWords.get(matrix);
    if (!words) {
        words = new Uint32Array(matrix.buffer, matrix.byteOffset, matrix.length);
        matrixWords.set(matrix, words);
    }
    return words;
}

function matrixOperandExponent(word: number) {
    const magnitude = word & 0x7fffffff;
    return magnitude === 0 || magnitude > 0x7f800000 ? -Infinity : magnitude >>> 23;
}

function isIdentityMatrix(matrix: Float32Array) {
    for (let i = 0; i < 16; i++) {
        if (matrix[i] !== (i % 5 === 0 ? 1 : 0)) return false;
    }
    return true;
}

function copyGeIdentityProduct(out: Float32Array, right: Uint32Array) {
    for (let i = 0; i < 16; i++) {
        const bits = right[i];
        const magnitude = bits & 0x7fffffff;
        // A row with one normal product needs only a float24 truncation.
        // Keep subnormal and non-finite terms on the ordered dot-product path.
        if (magnitude >= 0x7f800000 || (magnitude !== 0 && magnitude < 0x00800000)) return false;
        identityWords[i] = magnitude ? bits & 0xffffff00 : 0;
    }
    out.set(identityProduct);
    return true;
}

export function multiplyGeMatrices(out: Float32Array, left: Float32Array, right: Float32Array) {
    if (out.buffer === left.buffer || out.buffer === right.buffer) {
        // Keep the sequential reads when a write can change a later input.
        for (let column = 0; column < 16; column += 4) {
            const x = right[column], y = right[column + 1], z = right[column + 2], w = right[column + 3];
            for (let row = 0; row < 4; row++) out[column + row] = geMatrixDot(left, row, x, y, z, w);
        }
        return;
    }
    const rightWords = getMatrixWords(right);
    if (isIdentityMatrix(left) && copyGeIdentityProduct(out, rightWords)) return;
    const leftWords = getMatrixWords(left);
    for (let i = 0; i < 16; i++) matrixExponents[i] = matrixOperandExponent(leftWords[i]);
    for (let column = 0; column < 16; column += 4) {
        const x = right[column], y = right[column + 1], z = right[column + 2], w = right[column + 3];
        const xe = matrixOperandExponent(rightWords[column]), ye = matrixOperandExponent(rightWords[column + 1]);
        const ze = matrixOperandExponent(rightWords[column + 2]), we = matrixOperandExponent(rightWords[column + 3]);
        for (let row = 0; row < 4; row++) {
            const exponent = Math.max(matrixExponents[row] + xe, matrixExponents[row + 4] + ye,
                matrixExponents[row + 8] + ze, matrixExponents[row + 12] + we);
            out[column + row] = exponent === -Infinity ? 0 :
                sumGeProducts(left[row] * x, left[row + 4] * y, left[row + 8] * z, left[row + 12] * w, productScales[exponent]);
        }
    }
}

function interpolationCoefficients(segment: number) {
    const significand = 1 + segment / 256;
    // The rasterizer uses a piecewise linear reciprocal of a 17-bit significand.
    const intercept = segment ? 16 * Math.floor(524288 / significand) : 8388608 + 127;
    const slope = segment ? Math.floor(256 / (significand * significand)) : 257;
    return {intercept, slope};
}

function buildInterpolationReciprocals() {
    const table = new Uint32Array(65536);
    for (let segment = 0; segment < 256; segment++) {
        const {intercept, slope} = interpolationCoefficients(segment);
        for (let fraction = 0; fraction < 256; fraction++) {
            table[(segment << 8) + fraction] = (2 * intercept - slope * fraction) >> 8;
        }
    }
    return table;
}

let interpolationReciprocals: Uint32Array | undefined;
const interpolationScales = Float64Array.from({length: 32}, (_, exponent) => 2 ** (-exponent - 2));

export function geInterpolationScale(divisor: number) {
    const integer = divisor >>> 0;
    // GE triangle areas normally use integer subpixel coordinates. Normalize
    // those areas with shifts and leave other divisors on the general path.
    if (integer && integer === divisor) {
        const exponent = 31 - Math.clz32(integer);
        const significand = exponent >= 16 ? integer >>> (exponent - 16) : integer << (16 - exponent);
        const table = interpolationReciprocals ??= buildInterpolationReciprocals();
        return table[significand & 65535] * interpolationScales[exponent];
    }
    const exponent = Math.floor(Math.log2(divisor));
    const fraction = Math.floor(divisor * 2 ** (16 - exponent)) - 65536;
    const {intercept, slope} = interpolationCoefficients(fraction >>> 8);
    const reciprocal = (2 * intercept - slope * (fraction & 255)) >> 8;
    return reciprocal * 2 ** (-exponent - 2);
}

interface GePoint { x: number; y: number; }

export class GeTriangleSetup {
    private readonly points = [{x: 0, y: 0, index: 0}, {x: 0, y: 0, index: 1}, {x: 0, y: 0, index: 2}];
    private anchor = this.points[0];
    private bx = 0;
    private by = 0;
    private cx = 0;
    private cy = 0;
    private direction = 0;
    private scale = 0;
    rightEdge = false;

    set(vertices: readonly GePoint[]) {
        const points = this.points;
        for (let i = 0; i < 3; i++) {
            points[i].x = vertices[i].x * 16;
            points[i].y = vertices[i].y * 16;
        }
        const [a, b, c] = points;
        this.bx = b.x - a.x;
        this.by = b.y - a.y;
        this.cx = c.x - a.x;
        this.cy = c.y - a.y;
        const determinant = this.bx * this.cy - this.cx * this.by;
        if (!Number.isFinite(determinant) || !determinant) return false;
        this.direction = Math.sign(determinant);
        this.scale = this.direction * geInterpolationScale(Math.abs(determinant));
        // Equal heights cannot produce a middle vertex on the right edge.
        const top = a.y <= b.y && a.y <= c.y ? a : b.y <= c.y ? b : c;
        const bottom = a.y >= b.y && a.y >= c.y ? a : b.y >= c.y ? b : c;
        const middle = a !== top && a !== bottom ? a : b !== top && b !== bottom ? b : c;
        const edge = (bottom.x - top.x) * (middle.y - top.y) - (bottom.y - top.y) * (middle.x - top.x);
        const rightEdge = this.rightEdge = edge > 0 && top.y < middle.y && middle.y < bottom.y;
        let anchor = a;
        for (let index = 1; index < 3; index++) {
            const point = points[index];
            if ((rightEdge ? point.x > anchor.x : point.x < anchor.x) ||
                (point.x === anchor.x && point.y < anchor.y)) anchor = point;
        }
        this.anchor = anchor;
        return true;
    }

    private coefficients(aValue: number, bValue: number, cValue: number, triangleMargin?: number) {
        const {bx, by, cx, cy, scale, anchor, points: [a, b, c]} = this;
        const ba = bValue - aValue, ca = cValue - aValue;
        // The GE steps the fixed-point plane in 1/16-pixel increments.
        const dx = Math.floor((ba * cy - ca * by) * scale);
        const dy = Math.floor((ca * bx - ba * cx) * scale);
        const anchorValue = anchor.index === 0 ? aValue : anchor.index === 1 ? bValue : cValue;
        const base = anchorValue * 16384 - dx * anchor.x - dy * anchor.y;
        // Mipmap selection also samples the plane outside the triangle, within a four-pixel span.
        const limit = triangleMargin === undefined
            ? Math.abs(base) + 512 * 16 * Math.abs(dx) + 272 * 16 * Math.abs(dy)
            : Math.max(Math.abs(base + dx * a.x + dy * a.y), Math.abs(base + dx * b.x + dy * b.y),
                Math.abs(base + dx * c.x + dy * c.y)) + triangleMargin * (Math.abs(dx) + Math.abs(dy));
        if (limit < 0x80000000) return {base, dx, dy};
    }

    plane(values: readonly number[], triangleMargin?: number) {
        return this.coefficients(values[0], values[1], values[2], triangleMargin);
    }

    texturePlane(a: number, b: number, c: number, float24 = false) {
        // Each perspective component shares its largest vertex exponent across the triangle.
        const largest = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
        const exponent = float24 ? biasedExponent(largest) : 0;
        const scale = exponent && exponent !== 255 ? texturePlaneScales[exponent] :
            largest ? 2 ** (14 - Math.floor(Math.log2(largest))) : 1;
        const coefficients = this.coefficients(Math.trunc(a * scale), Math.trunc(b * scale), Math.trunc(c * scale), 64);
        if (coefficients) return {...coefficients, scale: 1 / scale};
    }

    private edge(p: GePoint, q: GePoint, opposite: GePoint) {
        const direction = this.direction;
        const dx = q.x - p.x, dy = q.y - p.y;
        const exclusive = dy ? Math.sign(dy) === direction : opposite.y < p.y;
        return {x: -direction * dy, y: direction * dx, base: direction * (dy * p.x - dx * p.y) - Number(exclusive)};
    }

    coverage() {
        const [a, b, c] = this.points;
        return [this.edge(a, b, c), this.edge(b, c, a), this.edge(c, a, b)];
    }
}

export function geTriangleSetup(vertices: readonly GePoint[]) {
    const setup = new GeTriangleSetup();
    if (setup.set(vertices)) return setup;
}

export function geTexturePlane(triangle: GeTriangleSetup, values: readonly number[]) {
    return triangle.texturePlane(values[0], values[1], values[2]);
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

export const geReciprocalSqrtTable = Array.from({length: 256}, (_, index) => {
    const parity = index >>> 7;
    const start = 1 + (index & 127) / 128;
    const midpoint = start + 1 / 256;
    const normalizer = Math.sqrt(1 << parity);
    // Fit the start value and the midpoint derivative separately for even and odd exponents.
    return [Math.floor(131072 / (normalizer * Math.sqrt(start))),
        -Math.floor(128 / (normalizer * midpoint ** 1.5))];
});

const reciprocalScales = Float64Array.from({length: 255}, (_, exponent) => 2 ** (111 - exponent));

export function geReciprocal(value: number) {
    const bits = MathFloat.reinterpretFloatAsInt(value);
    const exponent = (bits >>> 23) & 255;
    if (!exponent || exponent === 255) return 1 / value;
    const mantissa = (bits >>> 8) & 32767;
    const [base, slope] = geReciprocalTable[mantissa >>> 8];
    const reciprocal = (64 * base + 63 + slope * (mantissa & 255)) >> 7;
    return Math.sign(value) * reciprocal * reciprocalScales[exponent];
}
