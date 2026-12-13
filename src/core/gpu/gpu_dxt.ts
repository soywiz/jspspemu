import {PixelFormat} from '../pixelformat';

export function dxtBlockSize(format: PixelFormat) {
    if (format === PixelFormat.COMPRESSED_DXT1) return 8;
    if (format === PixelFormat.COMPRESSED_DXT3 || format === PixelFormat.COMPRESSED_DXT5) return 16;
    return 0;
}

function decodeEndpoint(bits: number) {
    // DXT stores red in the high five bits and leaves the expanded low bits at zero.
    const red = (bits >>> 8) & 0xF8;
    const green = (bits >>> 3) & 0xFC;
    const blue = (bits << 3) & 0xF8;
    return red | (green << 8) | (blue << 16);
}

function interpolateColor(first: number, second: number, firstWeight: number, divisor: number) {
    let result = 0;
    for (let shift = 0; shift < 24; shift += 8) {
        const channel = (((first >>> shift) & 255) * firstWeight + ((second >>> shift) & 255)) / divisor;
        result |= Math.floor(channel) << shift;
    }
    return result;
}

function decodeDxt5Alpha(first: number, second: number, alpha: Uint8Array) {
    alpha[0] = first;
    alpha[1] = second;
    const steps = first > second ? 7 : 5;
    for (let index = 1; index < steps; index++) {
        const left = Math.floor(first * (steps - index) * 256 / steps);
        const right = Math.floor(second * index * 256 / steps);
        alpha[index + 1] = (left + right + 31) >> 8;
    }
    if (steps === 5) {
        alpha[6] = 0;
        alpha[7] = 255;
    }
}

export function decodeDxt(format: PixelFormat, data: Uint8Array, width: number, height: number, useAlpha: boolean) {
    const output = new Uint32Array(width * height);
    const source = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const dxt1 = format === PixelFormat.COMPRESSED_DXT1;
    const dxt3 = format === PixelFormat.COMPRESSED_DXT3;
    const blockSize = dxt1 ? 8 : 16;
    const colors = new Uint32Array(4);
    const alpha = new Uint8Array(8);
    let offset = 0;

    for (let y = 0; y < height; y += 4) {
        const rows = Math.min(4, height - y);
        for (let x = 0; x < width; x += 4, offset += blockSize) {
            const columns = Math.min(4, width - x);
            // The PSP block begins with four color-index bytes, followed by two RGB565 endpoints.
            const first = source.getUint16(offset + 4, true);
            const second = source.getUint16(offset + 6, true);
            colors[0] = decodeEndpoint(first);
            colors[1] = decodeEndpoint(second);
            if (first > second) {
                colors[2] = interpolateColor(colors[0], colors[1], 2, 3);
                colors[3] = interpolateColor(colors[1], colors[0], 2, 3);
            } else {
                colors[2] = interpolateColor(colors[0], colors[1], 1, 2);
                colors[3] = 0;
            }

            let alphaIndices = 0;
            if (useAlpha && !dxt1 && !dxt3) {
                alphaIndices = source.getUint32(offset + 8, true) + source.getUint16(offset + 12, true) * 0x100000000;
                decodeDxt5Alpha(source.getUint8(offset + 14), source.getUint8(offset + 15), alpha);
            }
            for (let row = 0; row < rows; row++) {
                const colorLine = source.getUint8(offset + row);
                const alphaLine = useAlpha && dxt3 ? source.getUint16(offset + 8 + row * 2, true) :
                    Math.floor(alphaIndices / 2 ** (row * 12));
                for (let col = 0; col < columns; col++) {
                    const index = (colorLine >> (col * 2)) & 3;
                    let opacity = 255;
                    if (useAlpha) {
                        if (dxt1) opacity = index === 3 && first <= second ? 0 : 255;
                        else if (dxt3) opacity = ((alphaLine >> (col * 4)) & 15) << 4;
                        else opacity = alpha[(alphaLine >> (col * 3)) & 7];
                    }
                    output[(y + row) * width + x + col] = colors[index] | (opacity << 24);
                }
            }
        }
    }
    return output;
}
