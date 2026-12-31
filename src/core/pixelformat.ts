import "../emu/global"
import {ArrayBufferUtils} from "../global/utils";
import {BitUtils} from "../global/math";

export class PixelFormatUtils {
	static hasClut(pixelFormat: PixelFormat) {
		return ((pixelFormat >= PixelFormat.PALETTE_T4) && (pixelFormat <= PixelFormat.PALETTE_T32));
	}
}

export enum PixelFormat {
	NONE = -1,
	RGBA_5650 = 0,
	RGBA_5551 = 1,
	RGBA_4444 = 2,
	RGBA_8888 = 3,
	PALETTE_T4 = 4,
	PALETTE_T8 = 5,
	PALETTE_T16 = 6,
	PALETTE_T32 = 7,
	COMPRESSED_DXT1 = 8,
	COMPRESSED_DXT3 = 9,
	COMPRESSED_DXT5 = 10,
}

const sizes = new Float32Array(16);
sizes[PixelFormat.COMPRESSED_DXT1] = 0.5;
sizes[PixelFormat.COMPRESSED_DXT3] = 1;
sizes[PixelFormat.COMPRESSED_DXT5] = 1;
sizes[PixelFormat.PALETTE_T16] = 2;
sizes[PixelFormat.PALETTE_T32] = 4;
sizes[PixelFormat.PALETTE_T8] = 1;
sizes[PixelFormat.PALETTE_T4] = 0.5;
sizes[PixelFormat.RGBA_4444] = 2;
sizes[PixelFormat.RGBA_5551] = 2;
sizes[PixelFormat.RGBA_5650] = 2;
sizes[PixelFormat.RGBA_8888] = 4;

const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

export class PixelConverter {
    static getSizeInBits(format: PixelFormat) {
        return sizes[format] * 8;
    }

	static getSizeInBytes(format: PixelFormat, count: number) {
		return sizes[format] * count;
	}

	static unswizzleInline(format: PixelFormat, from: Uint8Array, width: number, height: number) {
        const pixels = PixelConverter.unswizzle(format, from, width, height);
        ArrayBufferUtils.copy(pixels, 0, from, 0, pixels.length);
    }

    // Swizzled tiles always occupy 16 bytes by 8 rows, even at the last
    // mip level. The next tile starts 128 bytes after the previous one.
    private static swizzledOffset(rowWidth: number, xByte: number, y: number) {
        const tile = (y >> 3) * Math.ceil(rowWidth / 16) + (xByte >> 4);
        return tile * 128 + (y & 7) * 16 + (xByte & 15);
    }

    static swizzledSize(format: PixelFormat, width: number, height: number) {
        const rowWidth = Math.ceil(PixelConverter.getSizeInBytes(format, width));
        if (!rowWidth || !height) return 0;
        if (!(rowWidth & 15) && !(height & 7)) return rowWidth * height;
        return PixelConverter.swizzledOffset(rowWidth, rowWidth - 1, height - 1) + 1;
    }

    static unswizzle(format: PixelFormat, input: Uint8Array, width: number, height: number) {
        const rowWidth = Math.ceil(PixelConverter.getSizeInBytes(format, width));
        const output = new Uint8Array(rowWidth * height);
        if (!(rowWidth & 15) && !(height & 7) && !(input.byteOffset & 3) && input.length >= output.length) {
            const bxc = rowWidth / 16, byc = height / 8;
            const source = new Uint32Array(input.buffer, input.byteOffset, output.length / 4);
            const destination = new Uint32Array(output.buffer);
            const stride = rowWidth / 4;
            let src = 0;
            for (let by = 0; by < byc; by++) {
                for (let bx = 0; bx < bxc; bx++) {
                    let dest = by * stride * 8 + bx * 4;
                    for (let row = 0; row < 8; row++, dest += stride) {
                        destination[dest] = source[src++];
                        destination[dest + 1] = source[src++];
                        destination[dest + 2] = source[src++];
                        destination[dest + 3] = source[src++];
                    }
                }
            }
            return output;
        }

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < rowWidth; x += 16) {
                const src = PixelConverter.swizzledOffset(rowWidth, x, y);
                const bytes = Math.min(16, rowWidth - x, input.length - src);
                for (let i = 0; i < bytes; i++) output[y * rowWidth + x + i] = input[src + i];
            }
        }
        return output;
    }
	
	static decodeIndex(format: PixelFormat, from: Uint8Array, to: Uint8Array):Uint8Array {
		switch (format) {
			case PixelFormat.PALETTE_T4:
                let m = 0;
                for (let n = 0; n < from.length; n++) {
                    const value = from[n];
                    to[m++] = (value >> 0) & 0xF;
					to[m++] = (value >> 4) & 0xF; 
				}
				return to;
			case PixelFormat.PALETTE_T8: 
				to.set(from);
				return to;
			default: throw new Error(`Unsupported pixel format ${format}`);
		}
	}
	
	static decode(format: PixelFormat, from: Uint8Array, to: Uint32Array, useAlpha: boolean = true, palette: Uint32Array|null = null,
	              clutStart: number = 0, clutShift: number = 0, clutMask: number = 0, clutBank: number = 0):Uint32Array {
		//static decode(format: PixelFormat, from: ArrayBuffer, fromIndex:number, to: Uint8Array, toIndex: number, count: number, useAlpha: boolean = true, palette: Uint32Array = null, clutStart: number = 0, clutShift: number = 0, clutMask: number = 0) {
		//console.log(`${format}:${PixelFormat[format]}`);
		switch (format) {
			case PixelFormat.RGBA_8888: return PixelConverter.decode8888(from, to, useAlpha);
			case PixelFormat.RGBA_5551: return PixelConverter.update5551(ArrayBufferUtils.uint8ToUint16(from), to, useAlpha);
			case PixelFormat.RGBA_5650: return PixelConverter.update5650(ArrayBufferUtils.uint8ToUint16(from), to);
			case PixelFormat.RGBA_4444: return PixelConverter.update4444(ArrayBufferUtils.uint8ToUint16(from), to, useAlpha);
            case PixelFormat.PALETTE_T4:
            case PixelFormat.PALETTE_T8:
            case PixelFormat.PALETTE_T16:
            case PixelFormat.PALETTE_T32:
                return PixelConverter.decodeIndexed(format, from, to, palette!, clutStart, clutShift, clutMask, clutBank, useAlpha);
			default: throw new Error(`Unsupported pixel format ${format} [${PixelFormat[format]}]`);
		}
	}

    private static decodeIndexed(format: PixelFormat, from: Uint8Array, to: Uint32Array, palette: Uint32Array,
                                 start: number, shift: number, mask: number, bank: number, useAlpha: boolean) {
        const opaque = useAlpha ? 0 : 0xFF000000;
        const color = (index: number) => palette[(((index >>> shift) & mask) | start) + bank] | opaque;
        if (format === PixelFormat.PALETTE_T4) {
            const colors = new Uint32Array(16);
            for (let index = 0; index < colors.length; index++) colors[index] = color(index);
            for (let pixel = 0; pixel < to.length; pixel += 2) {
                const indices = from[pixel >> 1] | 0;
                to[pixel] = colors[indices & 15];
                to[pixel + 1] = colors[indices >>> 4];
            }
        } else if (format === PixelFormat.PALETTE_T8) {
            for (let pixel = 0; pixel < to.length; pixel++) to[pixel] = color(from[pixel]);
        } else if (format === PixelFormat.PALETTE_T32 && littleEndian && !(from.byteOffset & 3) && from.byteLength >= to.byteLength) {
            const indices = new Uint32Array(from.buffer, from.byteOffset, to.length);
            for (let pixel = 0; pixel < to.length; pixel++) {
                to[pixel] = palette[(((indices[pixel] >>> shift) & mask) | start) + bank] | opaque;
            }
        } else {
            const source = new DataView(from.buffer, from.byteOffset, from.byteLength);
            if (format === PixelFormat.PALETTE_T16) {
                for (let pixel = 0; pixel < to.length; pixel++) to[pixel] = color(source.getUint16(pixel * 2, true));
            } else {
                for (let pixel = 0; pixel < to.length; pixel++) to[pixel] = color(source.getUint32(pixel * 4, true));
            }
        }
        return to;
    }

	private static decode8888(from8: Uint8Array, to: Uint32Array, useAlpha: boolean = true) {
		const from = ArrayBufferUtils.uint8ToUint32(from8);
		const opaque = useAlpha ? 0 : 0xFF000000;
		for (let n = 0; n < to.length; n++) to[n] = from[n] | opaque;
		return to;
	}

	private static update5551(from: Uint16Array, to: Uint32Array, useAlpha: boolean = true) {
		for (let n = 0; n < to.length; n++) {
			to[n] = this.decode5551(from[n], useAlpha);
		}
		return to;
	}

	private static update5650(from: Uint16Array, to: Uint32Array) {
		for (let n = 0; n < to.length; n++) {
			to[n] = this.decode5650(from[n]);
		}
		return to;
	}

	private static update4444(from: Uint16Array, to: Uint32Array, useAlpha: boolean = true): Uint32Array {
		for (let n = 0; n < to.length; n++) {
			to[n] = this.decode4444(from[n], useAlpha)
		}
		return to;
	}

    private static _decode8888(it: number, useAlpha: boolean = true): number {
        const orValue = useAlpha ? 0 : 0xFF000000;
        return it | orValue
    }

    private static expand5(value: number) {
        return (value << 3) | (value >> 2);
    }

	private static decode5551(it: number, useAlpha: boolean = true): number {
        const red = this.expand5(it & 31);
        const green = this.expand5((it >>> 5) & 31);
        const blue = this.expand5((it >>> 10) & 31);
        const alpha = !useAlpha || (it & 0x8000) !== 0 ? 255 : 0;
        return red | (green << 8) | (blue << 16) | (alpha << 24);
    }

    private static decode5650(it: number): number {
        const red = this.expand5(it & 31);
        const greenBits = (it >>> 5) & 63;
        const green = (greenBits << 2) | (greenBits >> 4);
        const blue = this.expand5((it >>> 11) & 31);
        return red | (green << 8) | (blue << 16) | 0xFF000000;
    }

	private static decode4444(it: number, useAlpha: boolean = true): number {
        let value = 0;
        value |= BitUtils.extractScalei(it, 0, 4, 0xFF) << 0;
        value |= BitUtils.extractScalei(it, 4, 4, 0xFF) << 8;
        value |= BitUtils.extractScalei(it, 8, 4, 0xFF) << 16;
        value |= (useAlpha ? BitUtils.extractScalei(it, 12, 4, 0xFF) : 0xFF) << 24;
        return value
    }

    static unpackToRGBA(pixelFormat: PixelFormat, rawColor: number, useAlpha: boolean = true): number {
	    switch (pixelFormat) {
            case PixelFormat.RGBA_8888: return this._decode8888(rawColor, useAlpha)
            case PixelFormat.RGBA_5551: return this.decode5551(rawColor, useAlpha)
            case PixelFormat.RGBA_5650: return this.decode5650(rawColor)
            case PixelFormat.RGBA_4444: return this.decode4444(rawColor, useAlpha)
            default: throw new Error(`Unsupported pixelFormat ${pixelFormat}`)
        }
    }

    static framebufferStencilBits(pixelFormat: PixelFormat): number {
        switch (pixelFormat) {
            case PixelFormat.RGBA_5551: return 1;
            case PixelFormat.RGBA_4444: return 4;
            case PixelFormat.RGBA_8888: return 8;
            default: return 0;
        }
    }

    static packFramebufferColor(pixelFormat: PixelFormat, rgba: number, previous: number, stencil?: number): number {
        switch (pixelFormat) {
            case PixelFormat.RGBA_5650:
                return ((rgba >>> 3) & 31) | (((rgba >>> 10) & 63) << 5) | (((rgba >>> 19) & 31) << 11);
            case PixelFormat.RGBA_5551:
                return ((rgba >>> 3) & 31) | (((rgba >>> 11) & 31) << 5) | (((rgba >>> 19) & 31) << 10) |
                    (stencil === undefined ? previous & 0x8000 : (stencil & 0x80) << 8);
            case PixelFormat.RGBA_4444:
                return ((rgba >>> 4) & 15) | (((rgba >>> 12) & 15) << 4) | (((rgba >>> 20) & 15) << 8) |
                    (stencil === undefined ? previous & 0xf000 : (stencil & 0xf0) << 8);
            case PixelFormat.RGBA_8888:
                return (rgba & 0xffffff) | (stencil === undefined ? previous & 0xff000000 : stencil << 24);
            default:
                return previous;
        }
    }
}

export default { PixelFormat };
