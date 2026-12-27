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
    const scale = productScales[exponent];
    return truncateFloat24((Math.trunc(a * x * scale) + Math.trunc(b * y * scale) +
        Math.trunc(c * z * scale) + Math.trunc(d * w * scale)) / scale);
}

export function gePositionTransform(matrix: Float32Array) {
    const exponents = Float64Array.from(matrix, value => value ? biasedExponent(value) : -Infinity);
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

export function multiplyGeMatrices(out: Float32Array, left: Float32Array, right: Float32Array) {
    for (let column = 0; column < 16; column += 4) {
        const x = right[column], y = right[column + 1], z = right[column + 2], w = right[column + 3];
        for (let row = 0; row < 4; row++) out[column + row] = geMatrixDot(left, row, x, y, z, w);
    }
}

export function geInterpolationScale(divisor: number) {
    const exponent = Math.floor(Math.log2(divisor));
    const fraction = Math.floor(divisor * 2 ** (16 - exponent)) - 65536;
    const segment = fraction >>> 8;
    const significand = 1 + segment / 256;
    // The rasterizer uses a piecewise linear reciprocal of a 17-bit significand.
    const intercept = segment ? 16 * Math.floor(524288 / significand) : 8388608 + 127;
    const slope = segment ? Math.floor(256 / (significand * significand)) : 257;
    const reciprocal = (2 * intercept - slope * (fraction & 255)) >> 8;
    return reciprocal * 2 ** (-exponent - 2);
}

export function geTriangleSetup(vertices: readonly {x: number; y: number}[]) {
    const points = vertices.map(({x, y}, index) => ({x: x * 16, y: y * 16, index}));
    const [a, b, c] = points;
    const bx = b.x - a.x, by = b.y - a.y;
    const cx = c.x - a.x, cy = c.y - a.y;
    const determinant = bx * cy - cx * by;
    if (!Number.isFinite(determinant) || !determinant) return;
    const scale = Math.sign(determinant) * geInterpolationScale(Math.abs(determinant));
    // Equal heights cannot produce a middle vertex on the right edge.
    const top = a.y <= b.y && a.y <= c.y ? a : b.y <= c.y ? b : c;
    const bottom = a.y >= b.y && a.y >= c.y ? a : b.y >= c.y ? b : c;
    const middle = a !== top && a !== bottom ? a : b !== top && b !== bottom ? b : c;
    const edge = (bottom.x - top.x) * (middle.y - top.y) - (bottom.y - top.y) * (middle.x - top.x);
    const rightEdge = edge > 0 && top.y < middle.y && middle.y < bottom.y;
    let anchor = a;
    for (let index = 1; index < 3; index++) {
        const point = points[index];
        if ((rightEdge ? point.x > anchor.x : point.x < anchor.x) ||
            (point.x === anchor.x && point.y < anchor.y)) anchor = point;
    }
    const plane = (values: readonly number[], triangleMargin?: number) => {
        const ba = values[1] - values[0], ca = values[2] - values[0];
        // The GE steps the fixed-point plane in 1/16-pixel increments.
        const dx = Math.floor((ba * cy - ca * by) * scale);
        const dy = Math.floor((ca * bx - ba * cx) * scale);
        const base = values[anchor.index] * 16384 - dx * anchor.x - dy * anchor.y;
        // Mipmap selection also samples the plane outside the triangle, within a four-pixel span.
        const limit = triangleMargin === undefined
            ? Math.abs(base) + 512 * 16 * Math.abs(dx) + 272 * 16 * Math.abs(dy)
            : Math.max(Math.abs(base + dx * a.x + dy * a.y), Math.abs(base + dx * b.x + dy * b.y),
                Math.abs(base + dx * c.x + dy * c.y)) + triangleMargin * (Math.abs(dx) + Math.abs(dy));
        if (limit < 0x80000000) return {base, dx, dy};
    };
    const coverage = () => points.map((p, edge) => {
        const q = points[(edge + 1) % 3], opposite = points[(edge + 2) % 3];
        const direction = Math.sign(determinant);
        const dx = q.x - p.x, dy = q.y - p.y;
        const exclusive = dy ? Math.sign(dy) === direction : opposite.y < p.y;
        return {x: -direction * dy, y: direction * dx, base: direction * (dy * p.x - dx * p.y) - Number(exclusive)};
    });
    return {plane, coverage, rightEdge};
}

export function geTexturePlane(triangle: NonNullable<ReturnType<typeof geTriangleSetup>>, values: number[]) {
    // Each perspective component shares its largest vertex exponent across the triangle.
    const [a, b, c] = values;
    const largest = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    const scale = largest ? 2 ** (14 - Math.floor(Math.log2(largest))) : 1;
    const coefficients = triangle.plane([Math.trunc(a * scale), Math.trunc(b * scale), Math.trunc(c * scale)], 64);
    if (coefficients) return {...coefficients, scale: 1 / scale};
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
