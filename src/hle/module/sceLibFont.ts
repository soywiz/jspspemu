import {AcceptCallbacks, UidCollection} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {F32, I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";

const enum FontError {
	OutOfMemory = 0x80460001,
	InvalidLibrary = 0x80460002,
	InvalidParameter = 0x80460003,
}

const paramsSize = 0x2C;
const librarySize = 0x4C;
const resolutionOffset = 0x38;
const libraryFontLimit = 9;
const fontStyleSize = 0xA8;

const latinStyles = [1, 2, 5, 6];
const internalFonts = [
	{file: 'jpn0.pgf', name: 'FTT-NewRodin Pro DB', size: 10.125, family: 1, style: 103, language: 1, country: 1},
	...Array.from({length: 16}, (_, index) => {
		const serif = (index & 1) !== 0;
		return {
			file: `ltn${index}.pgf`,
			name: serif ? 'FTT-Matisse Pro Latin' : 'FTT-NewRodin Pro Latin',
			size: index < 8 ? 10.125 : 7,
			family: serif ? 2 : 1,
			style: latinStyles[(index >>> 1) & 3],
			language: 2,
			country: 1,
		};
	}),
	{file: 'kr0.pgf', name: 'AsiaNHH(512Johab)', size: 10.125, family: 1, style: 1, language: 3, country: 3},
];

export class sceLibFont {
	constructor(private context: EmulatorContext) { }

	private libraries = new Map<number, {userData: number, free: number}>();
	private fontUid = new UidCollection<Font>(1);

	@nativeFunction(0x67F17ED7, 150)
    @U32 sceFontNewLib(@PTR paramsPtr: Stream | null, @PTR errorCodePtr: Stream | null, @THREAD thread: Thread) {
		if (!paramsPtr || paramsPtr.available < paramsSize || !errorCodePtr || errorCodePtr.available < 4) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		const params = paramsPtr.sliceWithLength(paramsPtr.position, paramsSize);
		const parameters = params.toUInt8Array();
		const userData = params.readUInt32();
		const fontSlots = Math.min(params.readUInt32(), libraryFontLimit);
		params.readUInt32(); // Cache data pointer.
		const alloc = params.readUInt32();
		const free = params.readUInt32();
		const memory = this.context.memory;
		if (!alloc || !free || !memory.isValidAddress(alloc) || !memory.isValidAddress(free)) {
			errorCodePtr.writeUInt32(FontError.InvalidParameter);
			return 0;
		}

		const slotSize = 0x4C;
		const fontInfoSize = 0x230;
		const internalInfoOffset = librarySize + fontSlots * (slotSize + fontInfoSize);
		const allocationSize = internalInfoOffset + internalFonts.length * fontStyleSize;
		const caller = thread.state;
		thread.beginCallback(alloc, [userData, allocationSize], result => {
			const handle = result >>> 0;
			const header = memory.getPointerStream(handle);
			if (!header || header.available < allocationSize) {
				errorCodePtr.writeUInt32(FontError.OutOfMemory);
				thread.state.V0 = 0;
				return;
			}
			header.writeBytes(parameters);
			header.position = 4;
			header.writeUInt32(fontSlots);
			header.position = paramsSize;
			header.writeUInt32(handle + librarySize);
			header.writeUInt32(handle + librarySize + fontSlots * slotSize);
			header.writeUInt32(0);
			header.writeFloat32(128).writeFloat32(128);
			header.writeUInt32(internalFonts.length);
			header.writeUInt32(handle + internalInfoOffset);
			header.writeUInt16(0x5F).writeUInt16(0);
			this.libraries.set(handle, {userData, free});
			errorCodePtr.writeUInt32(0);
			thread.suspendUntilDone(thread.delay(30000, AcceptCallbacks.NO, handle));
		});
		return caller.throwEndCycles();
	}

	@nativeFunction(0x574B6FBC, 150)
	@I32 sceFontDoneLib(@U32 handle: number, @THREAD thread: Thread) {
		const library = this.libraries.get(handle);
		if (!library) return 0;
		this.libraries.delete(handle);
		const caller = thread.state;
		thread.beginCallback(library.free, [library.userData, handle], () => {
			thread.state.V0 = 0;
		});
		return caller.throwEndCycles();
	}

	private findFont(library: Stream | null, criteria: Stream | null, error: Stream | null, optimum: boolean) {
		if (!error || error.available < 4) return SceKernelErrors.ERROR_INVALID_ARGUMENT;
		if (!library || library.available < librarySize) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		if (!criteria || criteria.available < fontStyleSize) {
			error.writeUInt32(optimum ? FontError.InvalidLibrary : FontError.InvalidParameter);
			return 0;
		}

		const requested = criteria.slice();
		const horizontalSize = requested.readFloat32();
		const verticalSize = requested.readFloat32();
		const horizontalDpi = requested.readFloat32();
		const verticalDpi = requested.readFloat32();
		requested.position = 20;
		const family = requested.readUInt16();
		const style = requested.readUInt16();
		requested.position = 26;
		const language = requested.readUInt16();
		requested.position = 30;
		const country = requested.readUInt16();
		const name = requested.readStringz(64);
		requested.position = 96;
		const file = requested.readStringz(64);
		const filter = family || style || language || country || name || file;

		library.position = resolutionOffset;
		const defaultDpiH = library.readFloat32();
		const defaultDpiV = library.readFloat32();
		const horizontalTarget = Math.fround(horizontalSize * (horizontalDpi > 0 ? horizontalDpi : defaultDpiH));
		// PSP firmware checks the horizontal size for both axes.
		const verticalTarget = Math.fround(horizontalSize * (verticalDpi > 0 ? verticalDpi : defaultDpiV));
		error.writeUInt32(0);
		let nearestIndex = -1;
		let nearestDistance = Infinity;
		let lastMatch = 0;
		for (let index = 0; index < internalFonts.length; index++) {
			const font = internalFonts[index];
			if ((family && family !== font.family) || (style && style !== font.style) ||
				(language && language !== font.language) || (country && country !== font.country) ||
				(name && name !== font.name) || (file && file !== font.file)) continue;

			const size = font.size * 128;
			const horizontalDistance = horizontalSize > 0 ? Math.abs(size - horizontalTarget) : Infinity;
			if (!optimum) {
				if (horizontalSize > 0 ? horizontalDistance > 0.001 : verticalSize > 0) continue;
				return index;
			}
			if (filter) lastMatch = index;
			const verticalDistance = verticalSize > 0 && !Number.isNaN(verticalTarget) ? Math.abs(size - verticalTarget) : Infinity;
			const distance = Math.min(horizontalDistance, verticalDistance);
			if (distance < nearestDistance) {
				nearestIndex = index;
				nearestDistance = distance;
			}
		}
		if (!optimum) return -1;
		return nearestIndex >= 0 ? nearestIndex : lastMatch;
	}

	@nativeFunction(0x099EF33C, 150)
	@I32 sceFontFindOptimumFont(@PTR library: Stream | null, @PTR criteria: Stream | null, @PTR error: Stream | null) {
		return this.findFont(library, criteria, error, true);
	}

	@nativeFunction(0x681E61A7, 150)
	@I32 sceFontFindFont(@PTR library: Stream | null, @PTR criteria: Stream | null, @PTR error: Stream | null) {
		return this.findFont(library, criteria, error, false);
	}

	private writeFontStyle(destination: Stream, font: typeof internalFonts[number]) {
		destination.writeFloat32(font.size).writeFloat32(font.size);
		destination.writeFloat32(128).writeFloat32(128).writeFloat32(0);
		destination.writeUInt16(font.family).writeUInt16(font.style).writeUInt16(0);
		destination.writeUInt16(font.language).writeUInt16(0).writeUInt16(font.country);
		destination.writeString(font.name.padEnd(64, '\0'));
		destination.writeString(font.file.padEnd(64, '\0'));
		destination.writeUInt32(0).writeUInt32(0);
	}

	@nativeFunction(0x5333322D, 150)
	@I32 sceFontGetFontInfoByIndexNumber(@U32 handle: number, @PTR destination: Stream | null, @I32 index: number) {
		if (!handle || !this.context.memory.isValidAddress(handle)) return FontError.InvalidLibrary;
		const font = internalFonts[index];
		if (!this.libraries.has(handle) || !font || !destination || destination.available < fontStyleSize) {
			return FontError.InvalidParameter;
		}
		this.writeFontStyle(destination, font);
		return 0;
	}

	@nativeFunction(0xBC75D85B, 150)
	@I32 sceFontGetFontList(@U32 handle: number, @PTR destination: Stream | null, @I32 count: number, @THREAD thread: Thread) {
		if (!handle || !this.context.memory.isValidAddress(handle)) return FontError.InvalidLibrary;
		if (!destination || destination.available < fontStyleSize) return FontError.InvalidParameter;
		if (this.libraries.has(handle)) {
			const limit = Math.min(count, internalFonts.length, Math.floor(destination.available / fontStyleSize));
			for (let index = 0; index < limit; index++) this.writeFontStyle(destination, internalFonts[index]);
		}
		return thread.delay(100, AcceptCallbacks.NO);
	}

	@nativeFunction(0x27F6E642, 150)
	@I32 sceFontGetNumFontList(@U32 handle: number, @PTR error: Stream | null) {
		if (!error || error.available < 4) return FontError.InvalidParameter;
		if (!handle || !this.context.memory.isValidAddress(handle)) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		error.writeUInt32(0);
		return this.libraries.has(handle) ? internalFonts.length : 0;
	}

	@nativeFunction(0xA834319D, 150)
    @U32 sceFontOpen(@I32 fontLibId: number, @I32 index: number, @I32 mode:number, @PTR errorCodePointer:Stream) {
        return this.fontUid.allocate(new Font());
	}

	@nativeFunction(0x0DA7535E, 150)
	@U32 sceFontGetFontInfo(@I32 fontId: number, @PTR fontInfoPointer: Stream) {
        const font = this.fontUid.get(fontId);
        return 0;
	}

	@nativeFunction(0x48293280, 150)
	@U32 sceFontSetResolution(@PTR library: Stream | null, @F32 horizontalResolution: number, @F32 verticalResolution: number) {
		if (!library || library.available < librarySize) return FontError.InvalidLibrary;
		if (!(horizontalResolution > 0) || !(verticalResolution > 0)) return FontError.InvalidParameter;
		library.position = resolutionOffset;
		library.writeFloat32(horizontalResolution).writeFloat32(verticalResolution);
		return 0;
	}

	private convertFontSize(library: Stream | null, value: number, error: Stream | null, resolution: number, toPixels: boolean) {
		if (!library || library.available < librarySize) {
			if (error && error.available >= 4) error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		if (error && error.available >= 4) error.writeUInt32(0);
		library.position = resolution;
		const dpi = library.readFloat32();
		return toPixels ? Math.fround(value * dpi) / 72 : Math.fround(value * 72) / dpi;
	}

	@nativeFunction(0x74B21701, 150)
	@F32 sceFontPixelToPointH(@PTR library: Stream | null, @F32 pixels: number, @PTR error: Stream | null) {
		return this.convertFontSize(library, pixels, error, resolutionOffset, false);
	}

	@nativeFunction(0xF8F0752E, 150)
	@F32 sceFontPixelToPointV(@PTR library: Stream | null, @F32 pixels: number, @PTR error: Stream | null) {
		return this.convertFontSize(library, pixels, error, resolutionOffset + 4, false);
	}

	@nativeFunction(0x472694CD, 150)
	@F32 sceFontPointToPixelH(@PTR library: Stream | null, @F32 points: number, @PTR error: Stream | null) {
		return this.convertFontSize(library, points, error, resolutionOffset, true);
	}

	@nativeFunction(0x3C4B7E82, 150)
	@F32 sceFontPointToPixelV(@PTR library: Stream | null, @F32 points: number, @PTR error: Stream | null) {
		return this.convertFontSize(library, points, error, resolutionOffset + 4, true);
	}
}

class Font {
}

/*
class FontInfo {
	private Fixed26_6 MaxGlyphWidthI;
	private Fixed26_6 MaxGlyphHeightI;
	private Fixed26_6 MaxGlyphAscenderI;
	private Fixed26_6 MaxGlyphDescenderI;
	private Fixed26_6 MaxGlyphLeftXI;
	private Fixed26_6 MaxGlyphBaseYI;
	private Fixed26_6 MinGlyphCenterXI;
	private Fixed26_6 MaxGlyphTopYI;
	private Fixed26_6 MaxGlyphAdvanceXI;
	private Fixed26_6 MaxGlyphAdvanceYI;

	private float MaxGlyphWidthF;
	private float MaxGlyphHeightF;
	private float MaxGlyphAscenderF;
	private float MaxGlyphDescenderF;
	private float MaxGlyphLeftXF;
	private float MaxGlyphBaseYF;
	private float MinGlyphCenterXF;
	private float MaxGlyphTopYF;
	private float MaxGlyphAdvanceXF;
	private float MaxGlyphAdvanceYF;

	public float MaxGlyphAscender { set { MaxGlyphAscenderI = MaxGlyphAscenderF = value; } get { return MaxGlyphAscenderF; } }
	public float MaxGlyphDescender { set { MaxGlyphDescenderI = MaxGlyphDescenderF = value; } get { return MaxGlyphDescenderF; } }
	public float MaxGlyphLeftX { set { MaxGlyphLeftXI = MaxGlyphLeftXF = value; } get { return MaxGlyphLeftXF; } }
	public float MaxGlyphBaseY { set { MaxGlyphBaseYI = MaxGlyphBaseYF = value; } get { return MaxGlyphBaseYF; } }
	public float MinGlyphCenterX { set { MinGlyphCenterXI = MinGlyphCenterXF = value; } get { return MinGlyphCenterXF; } }
	public float MaxGlyphTopY { set { MaxGlyphTopYI = MaxGlyphTopYF = value; } get { return MaxGlyphTopYF; } }
	public float MaxGlyphAdvanceX { set { MaxGlyphAdvanceXI = MaxGlyphAdvanceXF = value; } get { return MaxGlyphAdvanceXF; } }
	public float MaxGlyphAdvanceY { set { MaxGlyphAdvanceYI = MaxGlyphAdvanceYF = value; } get { return MaxGlyphAdvanceYF; } }

	public ushort MaxGlyphWidth { set { MaxGlyphWidthI = MaxGlyphWidthF = _MaxGlyphWidth = value; } get { return _MaxGlyphWidth; } }
	public ushort MaxGlyphHeight { set { MaxGlyphHeightI = MaxGlyphHeightF = _MaxGlyphHeight = value; } get { return _MaxGlyphHeight; } }

	#region Bitmap dimensions.
/// <summary>
/// 
/// </summary>
private ushort _MaxGlyphWidth;

	/// <summary>
	/// 
	/// </summary>
	private ushort _MaxGlyphHeight;

	/// <summary>
	/// Number of elements in the font's charmap.
	/// </summary>
	public uint CharMapLength;

	/// <summary>
	/// Number of elements in the font's shadow charmap.
	/// </summary>
	public uint ShadowMapLength;

	/// <summary>
	/// Font style (used by font comparison functions).
	/// </summary>
	public FontStyle FontStyle;
	#endregion

	/// <summary>
	/// Font's BPP. = 4
	/// </summary>
	public byte BPP;

	/// <summary>
	/// Padding.
	/// </summary>
	public fixed byte Pad[3];
}
*/
