import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {F32, I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {internalFonts} from "../font_registry";
import {FileOpenFlags} from "../vfs/vfs";
import {PgfFont, PgfGlyph, PgfReadOperation, readPgfMetadata} from "../../format/pgf";
import {MemoryPartition, OutOfMemoryError} from '../manager/memory';
import {registerStateCallback} from "../../global/state_callback";

const enum FontError {
	OutOfMemory = 0x80460001,
	InvalidLibrary = 0x80460002,
	InvalidParameter = 0x80460003,
	FileNotFound = 0x80460005,
	InvalidFontData = 0x80460006,
	TooManyFonts = 0x80460009,
}

const paramsSize = 0x2C;
const librarySize = 0x4C;
const resolutionOffset = 0x38;
const libraryFontLimit = 9;
const fontReferenceLimit = 4;
const fontStyleSize = 0xA8;
const fontInfoSize = 264;
const fontSlotSize = 0x4C;
const fontCharInfoSize = 60;

const internalFontSizes = [1581700, 69108, 65124, 72948, 67700, 72828, 68220, 77032, 71144,
	41000, 40164, 42692, 41488, 43136, 41772, 45184, 43044, 394192];
const internalFontCacheSizes = [145844, 16680, 16920, 16872, 17112, 16648, 16928, 16792, 17160,
	16192, 16476, 16300, 16656, 16176, 16436, 16272, 16704, 51856];
// Guest allocation callbacks describe firmware tables, independent of the
// replacement PGF's byte layout. Preserve the individual blocks where known.
const internalFontCacheBlocks = new Map([
	['jpn0.pgf', [2040, 2040, 2040, 848, 1020, 0, 0, 114632, 23224]],
	['ltn0.pgf', [2040, 1760, 648, 1144, 648, 0, 0, 9872, 568]],
]);
type FontStyle = typeof internalFonts[number];

interface FontLibrary {
	handle: number;
	userData: number;
	alloc: number;
	free: number;
	slots: number;
	slotAddress: number;
	allocations: number[];
	reserved: Set<number>;
	bitmap: {address: number, size: number} | null;
}

interface FontGlyph extends PgfGlyph {
	sourceWidth?: number;
	pixels?: Uint8Array;
}

interface LoadedFont {
	library: FontLibrary;
	font: PgfFont;
	style: FontStyle | null;
	key: string | null;
	allocations: number[];
	renderCache?: {character: number; shadow: boolean; addresses: number[]; length: number};
	references: number;
	onDemand: boolean;
	source?: UserFontFile;
}

interface UserFontFile {
	library: FontLibrary;
	name: string;
	open: number;
	close: number;
	read: number;
	seek: number;
	metadataCurrent?: boolean;
}

type FontAllocator = Pick<FontLibrary, 'alloc' | 'free' | 'userData'>;

interface FontBlockAllocation {
	module: sceLibFont;
	thread: Thread;
	callbacks: FontAllocator;
	sizes: number[];
	addresses: number[];
	complete: (addresses?: number[]) => void;
}

interface FontBlockRelease {
	thread: Thread;
	callbacks: Pick<FontAllocator, 'free' | 'userData'>;
	addresses: number[];
	index: number;
	complete: () => void;
}

export class sceLibFont {
	private static readonly allocateNext = registerStateCallback('font.allocateNext',
		(state: FontBlockAllocation, result: number) => state.module.advanceAllocation(state, result));
	private static readonly releaseNext = registerStateCallback('font.releaseNext', (state: FontBlockRelease) => sceLibFont.advanceRelease(state));
	private static readonly clearReturn = registerStateCallback('font.clearReturn', (thread: Thread) => { thread.state.V0 = 0; });
	private static readonly finishLibrary = registerStateCallback('font.finishLibrary', (
		{module, thread, parameters, userData, fontSlots, alloc, free, error}: {module: sceLibFont; thread: Thread;
			parameters: Uint8Array; userData: number; fontSlots: number; alloc: number; free: number; error: Stream},
		blocks?: number[],
	) => {
		if (!blocks) {
			error.writeUInt32(FontError.OutOfMemory);
			thread.state.V0 = 0;
			return;
		}
		const [handle, slots, fontInfos, internalInfos] = blocks;
		const header = module.context.memory.getPointerStream(handle, librarySize)!;
		header.writeBytes(parameters);
		header.position = 4;
		header.writeUInt32(fontSlots);
		header.position = paramsSize;
		header.writeUInt32(slots);
		header.writeUInt32(fontInfos);
		header.writeUInt32(0);
		header.writeFloat32(128).writeFloat32(128);
		header.writeUInt32(internalFonts.length);
		header.writeUInt32(internalInfos);
		header.writeUInt16(0x5F).writeUInt16(0);
		module.libraries.set(handle, {handle, userData, alloc, free, slots: fontSlots, slotAddress: slots,
			allocations: [internalInfos, slots, fontInfos, handle], reserved: new Set(), bitmap: null});
		error.writeUInt32(0);
		thread.suspendUntilDone(thread.delay(30000, AcceptCallbacks.NO, handle));
	});

	constructor(private context: EmulatorContext) { }

	private libraries = new Map<number, FontLibrary>();
	private fonts = new Map<number, LoadedFont>();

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

		const fontInfoSize = 0x230;
		const sizes = [librarySize, fontSlots * fontSlotSize, fontSlots * fontInfoSize, internalFonts.length * fontStyleSize];
		const caller = thread.state;
		this.allocateGuestBlocks(thread, {alloc, free, userData}, sizes,
			sceLibFont.finishLibrary({module: this, thread, parameters, userData, fontSlots, alloc, free, error: errorCodePtr}));
		return caller.throwEndCycles();
	}

	@nativeFunction(0x574B6FBC, 150)
	@I32 sceFontDoneLib(@U32 handle: number, @THREAD thread: Thread) {
		const library = this.libraries.get(handle);
		if (!library) return 0;
		this.libraries.delete(handle);
		const allocations: number[] = [];
		for (let slot = 0; slot < library.slots; slot++) {
			const fontHandle = library.slotAddress + slot * fontSlotSize;
			const font = this.fonts.get(fontHandle);
			if (font) allocations.push(...font.allocations, ...(font.renderCache?.addresses ?? []));
			this.fonts.delete(fontHandle);
		}
		if (library.bitmap) allocations.push(library.bitmap.address);
		allocations.push(...library.allocations);
		return this.freeAllocations(thread, library, allocations);
	}

	private freeAllocations(thread: Thread, library: FontLibrary, addresses: number[]) {
		const caller = thread.state;
		this.releaseGuestBlocks(thread, library, addresses, sceLibFont.clearReturn(thread));
		return caller.throwEndCycles();
	}

	private allocateGuestBlocks(thread: Thread, callbacks: FontAllocator, sizes: number[], complete: (addresses?: number[]) => void) {
		this.requestAllocation({module: this, thread, callbacks, sizes, addresses: [], complete});
	}

	private requestAllocation(state: FontBlockAllocation) {
		const {thread, callbacks, sizes, addresses, complete} = state;
		if (addresses.length === sizes.length) return complete(addresses);
		thread.beginCallback(callbacks.alloc, [callbacks.userData, sizes[addresses.length]], sceLibFont.allocateNext(state));
	}

	private advanceAllocation(state: FontBlockAllocation, result: number) {
		const {thread, callbacks, sizes, addresses, complete} = state;
		const memory = this.context.memory;
		const size = sizes[addresses.length], address = result >>> 0;
		if (size && (!memory.isValidAddress(address) || size > memory.availableAfterAddress(address))) {
			return this.releaseGuestBlocks(thread, callbacks, addresses.reverse(), complete);
		}
		addresses.push(address);
		this.requestAllocation(state);
	}

	private releaseGuestBlocks(thread: Thread, callbacks: Pick<FontAllocator, 'free' | 'userData'>, addresses: number[], complete: () => void) {
		sceLibFont.advanceRelease({thread, callbacks, addresses: addresses.filter(Boolean), index: 0, complete});
	}

	private static advanceRelease(state: FontBlockRelease) {
		const {thread, callbacks, addresses, complete} = state;
		if (state.index === addresses.length) return complete();
		thread.beginCallback(callbacks.free, [callbacks.userData, addresses[state.index++]], sceLibFont.releaseNext(state));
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
		let lastMatch = -1;
		let lastLanguageMatch = 0;
		for (let index = 0; index < internalFonts.length; index++) {
			const font = internalFonts[index];
			if (language === font.language) lastLanguageMatch = index;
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
		if (nearestIndex >= 0) return nearestIndex;
		if (lastMatch >= 0) return lastMatch;
		// If no face matches the requested style, retry with the language alone.
		return lastLanguageMatch;
	}

	@nativeFunction(0x099EF33C, 150)
	@I32 sceFontFindOptimumFont(@PTR library: Stream | null, @PTR criteria: Stream | null, @PTR error: Stream | null) {
		return this.findFont(library, criteria, error, true);
	}

	@nativeFunction(0x681E61A7, 150)
	@I32 sceFontFindFont(@PTR library: Stream | null, @PTR criteria: Stream | null, @PTR error: Stream | null) {
		return this.findFont(library, criteria, error, false);
	}

	@nativeFunction(0x2F67356A, 150)
	@I32 sceFontCalcMemorySize(@U32 handle: number, @PTR style: Stream | null, @PTR error: Stream | null) {
		if (!error || error.available < 4) return FontError.InvalidParameter;
		const library = this.libraries.has(handle) && this.context.memory.getPointerStream(handle, librarySize);
		if (!library) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		if (!style || style.available < fontStyleSize) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		const index = this.findFont(library, style, error.slice(), false);
		if (index < 0) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		return internalFontCacheSizes[index];
	}

	private writeFontStyle(destination: Stream, font: FontStyle | null, pgf?: PgfFont) {
		destination.writeFloat32(font?.size ?? pgf!.horizontalSize).writeFloat32(font?.size ?? pgf!.verticalSize);
		destination.writeFloat32(font ? 128 : pgf!.horizontalDpi).writeFloat32(font ? 128 : pgf!.verticalDpi).writeFloat32(0);
		destination.writeUInt16(font?.family ?? 0).writeUInt16(font?.style ?? 0).writeUInt16(0);
		destination.writeUInt16(font?.language ?? 0).writeUInt16(0).writeUInt16(font?.country ?? 0);
		destination.writeString((font?.name ?? '').padEnd(64, '\0'));
		destination.writeString((font?.file ?? '').padEnd(64, '\0'));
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

	private reserveFont(library: FontLibrary, key: string | null, error: Stream) {
		let handle = 0;
		for (let slot = 0; slot < library.slots; slot++) {
			const candidate = library.slotAddress + slot * fontSlotSize;
			const font = this.fonts.get(candidate);
			if (font?.references && key !== null && font.key === key) {
				if (font.references >= fontReferenceLimit) {
					error.writeUInt32(FontError.TooManyFonts);
					return 0;
				}
				font.references++;
				error.writeUInt32(0);
				return candidate;
			}
			if (!handle && !font?.references && !library.reserved.has(candidate)) handle = candidate;
		}
		if (!handle) {
			error.writeUInt32(FontError.TooManyFonts);
			return 0;
		}
		library.reserved.add(handle);
		return {handle, library, key};
	}

	private allocateFont(thread: Thread, slot: {handle: number, library: FontLibrary, key: string | null},
		pgf: PgfFont, style: FontStyle | null, size: number, onDemand: boolean, error: Stream, done: (value: number) => void,
		source?: UserFontFile) {
		const {handle, library, key} = slot;
		const sizes = (style && onDemand ? internalFontCacheBlocks.get(style.file) : undefined) ?? [size];
		this.allocateGuestBlocks(thread, library, sizes, blocks => {
			library.reserved.delete(handle);
			if (!blocks) {
				error.writeUInt32(FontError.OutOfMemory);
				done(0);
				return;
			}
			if (this.libraries.get(library.handle) !== library) {
				error.writeUInt32(FontError.InvalidLibrary);
				this.releaseGuestBlocks(thread, library, blocks.reverse(), () => done(0));
				return;
			}
			const allocations = blocks.length === 9 ? [8, 7, 5, 6, 4, 0, 1, 2, 3].map(index => blocks[index]) : blocks;
			this.fonts.set(handle, {library, font: pgf, style, key, allocations, references: 1, onDemand, source});
			error.writeUInt32(0);
			done(handle);
		});
	}

	private readUserFont<T>(thread: Thread, file: UserFontFile, operations: Generator<PgfReadOperation, T, Uint8Array>,
		callback: (status: number, value: T | undefined, complete: (value: number) => void) => void,
		onCancel?: () => void, first?: IteratorYieldResult<PgfReadOperation>) {
		const memory = this.context.memory;
		const partition = this.context.memoryManager.userPartition;
		let control: MemoryPartition;
		try {
			control = partition.allocateLow(file.name.length + 5, 'Font file callback', 4);
		} catch (error) {
			if (!(error instanceof OutOfMemoryError)) throw error;
			let result = 0;
			callback(FontError.OutOfMemory, undefined, value => result = value);
			return result;
		}
		const errorAddress = control.low;
		const nameAddress = control.low + 4;
		memory.getPointerStream(nameAddress)!.writeStringz(file.name);
		let buffer: MemoryPartition | undefined;
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			buffer?.deallocate();
			control.deallocate();
		};
		const caller = thread.state;
		let complete!: (value: number) => void;
		const promise = new PromiseFast<number>(resolve => complete = resolve);
		thread.suspendUntilDone(new WaitingThreadInfo('sceFont file callback', file, promise, AcceptCallbacks.NO, Compensate.NO, () => {
			release();
			onCancel?.();
		}).asInternal());
		const finish = (status: number, value?: T) => {
			release();
			callback(status, value, complete);
		};
		const userData = file.library.userData;
		const empty = new Uint8Array(0);
		memory.sw(errorAddress, 0);
		thread.beginCallback(file.open, [userData, nameAddress, errorAddress], handle => {
			if (memory.lw(errorAddress) || handle < 0) {
				finish(FontError.FileNotFound);
				return;
			}
			const close = (status: number, value?: T) => thread.beginCallback(file.close, [userData, handle], () => finish(status, value));
			const advance = (bytes: Uint8Array) => {
				let next: IteratorResult<PgfReadOperation, T>;
				try {
					next = first ?? operations.next(bytes);
					first = undefined;
				} catch {
					close(FontError.InvalidFontData);
					return;
				}
				if (next.done) {
					close(0, next.value);
					return;
				}
				const request = next.value;
				if ('seek' in request) {
					thread.beginCallback(file.seek, [userData, handle, request.seek], status => {
						if (status) close(FontError.InvalidFontData);
						else thread.manager.clock.schedule(100, () => {
							if (!released) advance(empty);
						});
					});
					return;
				}
				const size = request.size * request.count;
				if (!buffer || buffer.size < size) {
					buffer?.deallocate();
					buffer = undefined;
					try {
						buffer = partition.allocateLow(size, 'Font file data', 4);
					} catch (error) {
						if (!(error instanceof OutOfMemoryError)) throw error;
						close(FontError.OutOfMemory);
						return;
					}
				}
				const address = buffer.low;
				memory.sw(errorAddress, 0);
				thread.beginCallback(file.read, [userData, handle, address, request.size, request.count, errorAddress], count => {
					if (count === request.count && !memory.lw(errorAddress)) advance(memory.readBytes(address, size).slice());
					else if (request.optional) advance(empty);
					else close(FontError.InvalidFontData);
				});
			};
			advance(empty);
		});
		return caller.throwEndCycles();
	}

	private openFontFile(thread: Thread, library: FontLibrary, name: string, key: string | null,
		style: FontStyle | null, size: number | null, onDemand: boolean, error: Stream) {
		const slot = this.reserveFont(library, key, error);
		if (typeof slot === 'number') return slot;
		let cancelled = false;
		const promise = new PromiseFast<number>(resolve => {
			const fail = (code: number) => {
				library.reserved.delete(slot.handle);
				if (cancelled) return;
				error.writeUInt32(code);
				resolve(0);
			};
			const read = async () => {
				const file = await this.context.fileManager.openAsync(name, FileOpenFlags.Read, 0);
				try {
					return new Uint8Array(await file.entry.readAllAsync());
				} finally {
					file.close();
				}
			};
			PromiseFast.ensure(read()).thenFast(bytes => {
				if (cancelled || this.libraries.get(library.handle) !== library) {
					fail(FontError.InvalidLibrary);
					return;
				}
				let pgf: PgfFont;
				try {
					pgf = new PgfFont(bytes);
				} catch {
					fail(FontError.InvalidFontData);
					return;
				}
				this.allocateFont(thread, slot, pgf, style, size ?? bytes.length + 12, onDemand, error, resolve);
				thread.manager.eventOcurred();
			}, () => fail(FontError.FileNotFound));
		});
		return new WaitingThreadInfo('sceFontOpen', library, promise, AcceptCallbacks.NO, Compensate.NO, () => {
			cancelled = true;
			library.reserved.delete(slot.handle);
		}).asInternal();
	}

	@nativeFunction(0xA834319D, 150)
	@U32 sceFontOpen(@U32 handle: number, @I32 index: number, @I32 mode: number, @PTR error: Stream | null, @THREAD thread: Thread) {
		if (!error || error.available < 4) return FontError.InvalidParameter;
		const library = this.libraries.get(handle);
		if (!library) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		const font = internalFonts[index];
		if (!font) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		const size = mode === 1 ? internalFontSizes[index] + 12 : internalFontCacheSizes[index];
		return this.openFontFile(thread, library, 'flash0:/font/' + font.file, font.file, font, size, mode !== 1, error);
	}

	@nativeFunction(0x57FCB733, 150)
	@U32 sceFontOpenUserFile(@U32 handle: number, @STRING name: string | null, @I32 mode: number, @PTR error: Stream | null, @THREAD thread: Thread) {
		if (!error || error.available < 4) return FontError.InvalidParameter;
		const library = this.libraries.get(handle);
		if (!library) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		if (!name) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		if (mode === 1) return this.openFontFile(thread, library, name, `file:${name}`, null, null, false, error);
		const memory = this.context.memory;
		const [open, close, read, seek] = memory.getPointerU32Array(handle + 20, 16);
		if (![open, close, read, seek].every(address => address && memory.isValidAddress(address))) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		const slot = this.reserveFont(library, `callback:${name}`, error);
		if (typeof slot === 'number') return slot;
		const file = {library, name, open, close, read, seek, metadataCurrent: true};
		return this.readUserFont(thread, file, readPgfMetadata(), (status, bytes, done) => {
			let pgf: PgfFont | undefined;
			try {
				if (bytes) pgf = new PgfFont(bytes);
			} catch {
				status = FontError.InvalidFontData;
			}
			if (!pgf || this.libraries.get(handle) !== library) {
				library.reserved.delete(slot.handle);
				error.writeUInt32(status || FontError.InvalidLibrary);
				done(0);
				return;
			}
			this.allocateFont(thread, slot, pgf, null, pgf.metadataSize, true, error, done, file);
		}, () => library.reserved.delete(slot.handle));
	}

	@nativeFunction(0xBB8E7FE6, 150)
	@U32 sceFontOpenUserMemory(@U32 handle: number, @U32 address: number, @U32 length: number, @PTR error: Stream | null, @THREAD thread: Thread) {
		if (!error || error.available < 4) return FontError.InvalidParameter;
		const library = this.libraries.get(handle);
		if (!library) {
			error.writeUInt32(FontError.InvalidLibrary);
			return 0;
		}
		const memory = this.context.memory.getPointerStream(address);
		if (!memory || memory.available === 0 || !length) {
			error.writeUInt32(FontError.InvalidParameter);
			return 0;
		}
		let pgf: PgfFont;
		try {
			pgf = new PgfFont(memory.readBytes(Math.min(length, memory.available)));
		} catch {
			error.writeUInt32(FontError.InvalidFontData);
			return 0;
		}
		const slot = this.reserveFont(library, `memory:${address}`, error);
		if (typeof slot === 'number') return slot;
		const caller = thread.state;
		this.allocateFont(thread, slot, pgf, null, 12, false, error, value => {
			thread.state.V0 = value;
		});
		return caller.throwEndCycles();
	}

	// Clear references before calling guest code. The release callback can reenter libfont.
	private takeGlyphBuffers(font: LoadedFont, addresses: number[], releaseRenderCache = true) {
		if (releaseRenderCache && font.renderCache) {
			addresses.push(...font.renderCache.addresses);
			font.renderCache = undefined;
		}
		if (font.library.bitmap) {
			addresses.push(font.library.bitmap.address);
			font.library.bitmap = null;
		}
	}

	@nativeFunction(0x02D7F94B, 150)
	@I32 sceFontFlush(@U32 handle: number, @THREAD thread: Thread) {
		const font = this.fonts.get(handle);
		if (!font) return FontError.InvalidParameter;
		const addresses: number[] = [];
		this.takeGlyphBuffers(font, addresses);
		return addresses.length ? this.freeAllocations(thread, font.library, addresses) : 0;
	}

	@nativeFunction(0x3AEA8CB6, 150)
	@I32 sceFontClose(@U32 handle: number, @THREAD thread: Thread) {
		const font = this.fonts.get(handle);
		if (!font || !font.references) return 0;
		const addresses: number[] = [];
		if (--font.references === 0) {
			addresses.push(...font.allocations);
			font.allocations.length = 0;
		}
		this.takeGlyphBuffers(font, addresses, font.references === 0);
		return addresses.length ? this.freeAllocations(thread, font.library, addresses) : 0;
	}

	@nativeFunction(0x0DA7535E, 150)
	@U32 sceFontGetFontInfo(@U32 handle: number, @PTR destination: Stream | null) {
		const font = this.fonts.get(handle);
		if (!font || !destination || destination.available < fontInfoSize) return FontError.InvalidParameter;
		font.font.writeFontInfo(destination);
		this.writeFontStyle(destination, font.style, font.font);
		destination.writeUInt8(font.font.bitsPerPixel);
        return 0;
	}

	@nativeFunction(0xEE232411, 150)
	@I32 sceFontSetAltCharacterCode(@PTR library: Stream | null, @U32 character: number) {
		if (!library || library.available < librarySize) return FontError.InvalidLibrary;
		library.position = 0x48;
		library.writeUInt16(character);
		return 0;
	}

	@nativeFunction(0xDCC80C2F, 150)
	@I32 sceFontGetCharInfo(@U32 handle: number, @U32 character: number, @PTR destination: Stream | null, @THREAD thread: Thread) {
		const font = this.fonts.get(handle);
		if (!font || !destination || destination.available < fontCharInfoSize) return FontError.InvalidParameter;
		return this.loadUserGlyph(thread, font, character, false, (status, complete) => {
			if (status) complete(status);
			else this.getCharInfo(thread, font, character, destination, complete);
		}) ?? this.getCharInfo(thread, font, character, destination);
	}

	private getCharInfo(thread: Thread, font: LoadedFont, character: number, destination: Stream, complete?: (value: number) => void) {
		const glyph = this.findGlyph(font, character);
		this.writeCharInfo(destination, glyph);
		const bitmapSize = glyph ? glyph.width * glyph.height : 0;
		const library = font.library;
		if (!font.references || !bitmapSize || (library.bitmap?.size ?? 0) >= bitmapSize) {
			complete?.(0);
			return 0;
		}

		const caller = thread.state;
		thread.beginCallback(library.alloc, [library.userData, bitmapSize], value => {
			const address = value >>> 0;
			if (!address) {
				if (complete) complete(FontError.OutOfMemory);
				else thread.state.V0 = FontError.OutOfMemory;
				return;
			}
			const previous = library.bitmap;
			library.bitmap = {address, size: bitmapSize};
			const finish = () => {
				if (complete) thread.manager.clock.schedule(100, () => complete(0));
				else if (font.onDemand) thread.suspendUntilDone(thread.delay(100, AcceptCallbacks.NO));
				else thread.state.V0 = 0;
			};
			if (previous) thread.beginCallback(library.free, [library.userData, previous.address], finish);
			else finish();
		});
		return complete ? 0 : caller.throwEndCycles();
	}

	private writeCharInfo(destination: Stream, glyph: PgfGlyph | null) {
		if (!glyph) {
			destination.writeBytes(new Uint8Array(fontCharInfoSize));
			return;
		}
		const [[width, height], [bearingX, verticalBearingX], [bearingY, verticalBearingY], [advance, verticalAdvance]] = glyph.metrics;
		destination.writeInt32(glyph.width).writeInt32(glyph.height).writeInt32(glyph.left).writeInt32(glyph.top);
		destination.writeInt32(width).writeInt32(height).writeInt32(bearingY).writeInt32(bearingY - height);
		destination.writeInt32(bearingX).writeInt32(bearingY).writeInt32(verticalBearingX).writeInt32(verticalBearingY);
		destination.writeInt32(advance).writeInt32(verticalAdvance);
		destination.writeUInt16(glyph.shadowFlags).writeUInt16(glyph.shadowId);
	}

	private findGlyph(font: LoadedFont, character: number, shadow = false): FontGlyph | null {
		character &= 0xFFFF;
		if (character < font.font.firstCharacter) return null;
		const alternate = this.context.memory.lhu(font.library.handle + 0x48);
		if (shadow) return font.font.readShadow(character) ?? font.font.readShadow(alternate);
		const glyph = font.font.readGlyph(character);
		// Older save states can still contain the former Sazanami face.
		if (font.key === 'jpn0.pgf' && glyph && font.font.name === 'Sazanami Gothic') {
			if (glyph.width === 5 && glyph.height === 5 && glyph.left === 7 && glyph.top === 10) {
				return this.systemSymbol(font.font, character, glyph);
			}
			// The bundled font pairs fixed-cell Latin bitmaps with proportional
			// metrics. Fit the ink to that box without changing the pen advance.
			if (character > 0x20 && character <= 0xff && glyph.width) {
				const inkWidth = glyph.metrics[0][0] / 64;
				if (inkWidth >= 0.5 && inkWidth <= 127) {
					// Keep native stroke weights when there is room for the original.
					const width = Math.min(glyph.width, Math.round(inkWidth));
					const left = Math.round(glyph.metrics[1][0] / 64 + (inkWidth - width) / 2);
					return {...glyph, sourceWidth: glyph.width, width, left};
				}
			}
		}
		return glyph ?? font.font.readGlyph(alternate);
	}

	private decodeGlyph(font: PgfFont, glyph: FontGlyph) {
		if (glyph.pixels) return glyph.pixels;
		const {width, height, sourceWidth} = glyph;
		if (!sourceWidth || sourceWidth === width) return font.decodeBitmap(glyph);
		// Decode the original RLE row boundaries before resizing the coverage.
		const source = font.decodeBitmap({...glyph, width: sourceWidth});
		if (!source) return null;
		const pixels = new Uint8Array(width * height);
		for (let x = 0; x < width; x++) {
			const u = Math.max(0, Math.min(sourceWidth - 1, (x + 0.5) * sourceWidth / width - 0.5));
			const left = Math.floor(u), right = Math.ceil(u), fraction = u - left;
			for (let y = 0; y < height; y++) {
				const start = y * sourceWidth;
				pixels[y * width + x] = Math.round(source[start + left] * (1 - fraction) + source[start + right] * fraction);
			}
		}
		return pixels;
	}

	private systemSymbol(font: PgfFont, character: number, glyph: PgfGlyph): FontGlyph {
		let source: number;
		switch (character) {
			case 0x2122: { // ™
				const pixels = Uint8Array.from([
					'###### ##   ##',
					'###### ### ###',
					'  ##   ### ###',
					'  ##   ## # ##',
					'  ##   ## # ##',
					'  ##   ##   ##',
					'  ##   ##   ##',
					'  ##   ##   ##',
				].join(''), pixel => pixel === '#' ? 15 : 0);
				return {...glyph, width: 14, height: 8, left: 0, top: 14, pixels};
			}
			case 0x2573: source = 0x00d7; break; // ╳ from ×
			case 0x25c0: source = 0x25b2; break; // ◀ from ▲
			case 0x25b6: source = 0x25bc; break; // ▶ from ▼
			case 0x25c1: source = 0x25b3; break; // ◁ from △
			case 0x25b7: source = 0x25bd; break; // ▷ from ▽
			default: return glyph;
		}
		const shape = font.readGlyph(source);
		if (!shape) return glyph;
		const result = {...shape, metrics: glyph.metrics, shadowId: glyph.shadowId, shadowFlags: glyph.shadowFlags};
		if (source === 0x00d7) return result;
		// Swap PGF row and column order to transpose the triangle at decode.
		result.flags ^= 3;
		result.width = shape.height;
		result.height = shape.width;
		result.left = Math.round(glyph.metrics[1][0] / 64);
		result.top = Math.round(glyph.metrics[2][0] / 64);
		return result;
	}

	private loadUserGlyph(thread: Thread, font: LoadedFont, character: number, shadow: boolean,
		ready: (status: number, complete: (value: number) => void) => void) {
		character &= 0xFFFF;
		if (!font.source || character < font.font.firstCharacter) return;
		const alternate = this.context.memory.lhu(font.library.handle + 0x48);
		const operations = this.readUserGlyph(font, font.source, character, alternate, shadow);
		const first = operations.next();
		if (first.done) return;
		return this.readUserFont(thread, font.source, operations, (status, _value, complete) => {
			ready(this.libraries.get(font.library.handle) === font.library ? status : FontError.InvalidLibrary, complete);
		}, undefined, first);
	}

	private *readUserGlyph(font: LoadedFont, file: UserFontFile, character: number, alternate: number, shadow: boolean) {
		// A restored callback-backed font reopens its source. Refresh offsets for bundled PGFs
		// whose shadow tables may have changed since that metadata was saved.
		if (!file.metadataCurrent) {
			const path = file.name.replace(/^flash0:\/+/, 'flash0:/');
			if (internalFonts.some(({file: name}) => `flash0:/font/${name}` === path)) {
				font.font = new PgfFont(yield* readPgfMetadata());
			}
			file.metadataCurrent = true;
		}
		yield* font.font.loadGlyphForCharacter(character, alternate, shadow);
	}

	@nativeFunction(0x5C3E4A9E, 150)
	@I32 sceFontGetCharImageRect(@U32 handle: number, @U32 character: number, @PTR destination: Stream | null, @THREAD thread: Thread) {
		return this.getImageRect(thread, handle, character, destination, false);
	}

	@nativeFunction(0x48B06520, 150)
	@I32 sceFontGetShadowImageRect(@U32 handle: number, @U32 character: number, @PTR destination: Stream | null, @THREAD thread: Thread) {
		return this.getImageRect(thread, handle, character, destination, true);
	}

	@nativeFunction(0xAA3DE7B5, 150)
	@I32 sceFontGetShadowInfo(@U32 handle: number, @U32 character: number, @PTR destination: Stream | null, @THREAD thread: Thread) {
		const font = this.fonts.get(handle);
		if (!font || !destination || destination.available < fontCharInfoSize) return FontError.InvalidParameter;
		const write = () => {
			this.writeCharInfo(destination, this.findGlyph(font, character, true));
			return 0;
		};
		return this.loadUserGlyph(thread, font, character, true, (status, complete) => complete(status || write())) ?? write();
	}

	private getImageRect(thread: Thread, handle: number, character: number, destination: Stream | null, shadow: boolean) {
		const font = this.fonts.get(handle);
		if (!font || !destination || destination.available < 4) return FontError.InvalidParameter;
		const write = () => {
			const glyph = this.findGlyph(font, character, shadow);
			destination.writeUInt16(glyph?.width ?? 0).writeUInt16(glyph?.height ?? 0);
			return 0;
		};
		return this.loadUserGlyph(thread, font, character, shadow, (status, complete) => complete(status || write())) ?? write();
	}

	private renderGlyph(thread: Thread, handle: number, character: number, image: Stream | null,
		clipX: number, clipY: number, clipWidth: number, clipHeight: number, shadow = false) {
		const font = this.fonts.get(handle);
		if (!font || !image || image.available < 24) return FontError.InvalidParameter;
		if (font.style && font.onDemand && font.references) {
			const glyph = this.findGlyph(font, character, shadow);
			const length = glyph ? glyph.width * glyph.height : 0;
			const cache = font.renderCache;
			const memory = this.context.memory;
			if (glyph && length && cache?.character === character && cache.shadow === shadow && cache.length === length) {
				const bitmap = memory.getPointerU8Array(cache.addresses[1], length);
				return this.renderLoadedGlyph(font, glyph, image, clipX, clipY, clipWidth, clipHeight, bitmap);
			}
			const bitmap = glyph && this.decodeGlyph(font.font, glyph);
			if (!glyph || !bitmap) return 0;
			const generation = thread.state;
			this.allocateGuestBlocks(thread, font.library, [glyph.record.length, bitmap.length], addresses => {
				if (!addresses) {
					thread.state.V0 = FontError.OutOfMemory;
					return;
				}
				if (this.fonts.get(handle) !== font || !font.references) {
					this.releaseGuestBlocks(thread, font.library, addresses, () => { thread.state.V0 = FontError.InvalidParameter; });
					return;
				}
				const previous = font.renderCache;
				font.renderCache = {character, shadow, addresses, length};
				if (glyph.record.length) memory.writeUint8Array(addresses[0], glyph.record);
				memory.writeUint8Array(addresses[1], bitmap);
				const result = this.renderLoadedGlyph(font, glyph, image, clipX, clipY, clipWidth, clipHeight, bitmap);
				this.releaseGuestBlocks(thread, font.library, previous?.addresses ?? [], () => { thread.state.V0 = result; });
			});
			return generation.throwEndCycles();
		}
		const draw = () => this.renderLoadedGlyph(font, this.findGlyph(font, character, shadow), image, clipX, clipY, clipWidth, clipHeight);
		return this.loadUserGlyph(thread, font, character, shadow, (status, complete) => complete(status || draw())) ?? draw();
	}

	private renderLoadedGlyph(font: LoadedFont, glyph: FontGlyph | null, image: Stream,
		clipX: number, clipY: number, clipWidth: number, clipHeight: number, cachedBitmap?: Uint8Array) {
		if (!glyph) return 0;
		const format = image.readUInt32();
		if (format !== 0 && format !== 2) return 0;
		const positionX = image.readInt32(), positionY = image.readInt32();
		const bufferWidth = image.readUInt16(), bufferHeight = image.readUInt16();
		const stride = image.readUInt16();
		image.readUInt16(); // Padding before the buffer pointer.
		const address = image.readUInt32();
		const memory = this.context.memory;
		const buffer = memory.getU8Array(address);
		if (!buffer) return 0;

		const isPacked = format === 0;
		const x = positionX >> 6, y = positionY >> 6;
		const fraction = positionX & 63;
		const firstX = Math.max(x, 0, clipX);
		const firstY = Math.max(y, 0, clipY);
		const lastX = Math.min(x + glyph.width + (fraction ? 1 : 0), bufferWidth,
			clipWidth < 0 ? bufferWidth : Math.max(clipX, 0) + clipWidth);
		const lastY = Math.min(y + glyph.height, bufferHeight,
			clipHeight < 0 ? bufferHeight : Math.max(clipY, 0) + clipHeight);
		if (firstX >= lastX || firstY >= lastY) return 0;
		const bitmap = cachedBitmap ?? this.decodeGlyph(font.font, glyph);
		if (!bitmap) return 0;

		const scale = isPacked ? 1 : 17;
		let firstWrite = buffer.length, lastWrite = 0;
		for (let row = firstY; row < lastY; row++) {
			const start = (row - y) * glyph.width;
			for (let column = firstX; column < lastX; column++) {
				const offset = row * stride + (isPacked ? column >>> 1 : column);
				if (offset >= buffer.length) break;
				const localX = column - x;
				const left = localX > 0 ? bitmap[start + localX - 1] * scale : 0;
				const right = localX < glyph.width ? bitmap[start + localX] * scale : 0;
				// Blend horizontally, using the destination format's precision.
				const coverage = ((left * fraction) >> 6) + ((right * (64 - fraction) + 63) >> 6);
				if (!coverage) continue;
				if (isPacked) {
					const shift = (column & 1) * 4;
					const byte = buffer[offset];
					const color = Math.min(((byte >>> shift) & 15) + coverage, 15);
					buffer[offset] = (byte & ~(15 << shift)) | (color << shift);
				} else {
					buffer[offset] = Math.min(buffer[offset] + coverage, 255);
				}
				firstWrite = Math.min(firstWrite, offset);
				lastWrite = Math.max(lastWrite, offset + 1);
			}
		}
		if (firstWrite < lastWrite) memory.invalidateDataRange.dispatch(address + firstWrite, address + lastWrite);
		return 0;
	}

	@nativeFunction(0x980F4895, 150)
	@I32 sceFontGetCharGlyphImage(@U32 handle: number, @U32 character: number, @PTR image: Stream | null, @THREAD thread: Thread) {
		return this.renderGlyph(thread, handle, character, image, 0, 0, -1, -1);
	}

	@nativeFunction(0xCA1E6945, 150)
	@I32 sceFontGetCharGlyphImage_Clip(@U32 handle: number, @U32 character: number, @PTR image: Stream | null,
		@I32 x: number, @I32 y: number, @I32 width: number, @I32 height: number, @THREAD thread: Thread) {
		return this.renderGlyph(thread, handle, character, image, x, y, width, height);
	}

	@nativeFunction(0x568BE516, 150)
	@I32 sceFontGetShadowGlyphImage(@U32 handle: number, @U32 character: number, @PTR image: Stream | null, @THREAD thread: Thread) {
		return this.renderGlyph(thread, handle, character, image, 0, 0, -1, -1, true);
	}

	@nativeFunction(0x5DCF6858, 150)
	@I32 sceFontGetShadowGlyphImage_Clip(@U32 handle: number, @U32 character: number, @PTR image: Stream | null,
		@I32 x: number, @I32 y: number, @I32 width: number, @I32 height: number, @THREAD thread: Thread) {
		return this.renderGlyph(thread, handle, character, image, x, y, width, height, true);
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
