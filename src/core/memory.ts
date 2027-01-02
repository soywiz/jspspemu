import "../emu/global"
import {fields, printf, Signal0, Signal2, sprintf} from "../global/utils";
import {IType, Pointer} from "../global/struct";
import {Stream} from "../global/stream";
import {MathUtils} from "../global/math";
import {CpuDataCache, DataCacheOperation} from './cpu_data_cache';
import {CpuInstructionCache, instructionCacheTagsOffset} from './cpu_instruction_cache';

function saveAs(data: Blob, fileName: string): void {
    const a = document.createElement("a");
    document.body.appendChild(a)
    a.style.display = 'none'
    const url = URL.createObjectURL(data)
    a.href = url
    a.download = fileName
    a.click()
    URL.revokeObjectURL(url)
    document.body.removeChild(a)
}

const MASK = 0x0FFFFFFF;
const vramPageShift = 12;

const LWR_MASK = new Uint32Array([0x00000000, 0xFF000000, 0xFFFF0000, 0xFFFFFF00]);
const LWR_SHIFT = new Uint32Array([0, 8, 16, 24]);

const LWL_MASK = new Uint32Array([0x00FFFFFF, 0x0000FFFF, 0x000000FF, 0x00000000]);
const LWL_SHIFT = new Uint32Array([24, 16, 8, 0]);

const SWL_MASK = new Uint32Array([0xFFFFFF00, 0xFFFF0000, 0xFF000000, 0x00000000]);
const SWL_SHIFT = new Uint32Array([24, 16, 8, 0]);

const SWR_MASK = new Uint32Array([0x00000000, 0x000000FF, 0x0000FFFF, 0x00FFFFFF]);
const SWR_SHIFT = new Uint32Array([0, 8, 16, 24]);

export interface WasmMemoryLayout {
    memory: WebAssembly.Memory;
    guestBase: number;
    guestSize: number;
    registerScratch: Int32Array;
}
const wasmLayouts = new WeakMap<Memory, WasmMemoryLayout>();

interface PendingVramWrite {
    start: number;
    end: number;
    rowBytes: number;
    // The full snapshot may also contain an unchanged suffix of each row.
    // Only the dirty prefix needs resolving for a read-only access.
    writtenRowBytes?: number;
    dirtyRowBytes?: number;
    // Exclusive physical address of the last row that may also have dirty padding.
    paddingDirtyEnd?: number;
    sourceAddress: number;
    finish: (destination?: Uint8Array) => void;
    readColor?: (address: number, size: 1 | 4) => number | undefined;
    readHalfword?: (address: number) => number | undefined;
    prepareRead?: (start: number, size: number) => Promise<void> | undefined;
    overwritten?: VramRange[];
    rasterized?: boolean;
}

export interface VramRange {
    start: number;
    end: number;
}

export interface DisplayRows {
    start: number;
    pitch: number;
    visible: number;
}

type VramAccess = (start: number, size: number, writing: boolean, rows?: DisplayRows) => void;

// Dirty ranges are sorted and disjoint. Both endpoints increase, so only
// the first range reaching the requested byte can contain it.
function firstVramRangeEndingAtLeast(ranges: VramRange[], end: number, high = ranges.length) {
    let low = 0;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (ranges[middle].end < end) low = middle + 1;
        else high = middle;
    }
    return low;
}

function mergeVramRange(ranges: VramRange[], start: number, end: number, hint = 0) {
    // Consecutive command words often extend a list below other dirty regions.
    // Recheck both ends because a flush can split or replace the ranges.
    const previous = ranges[hint];
    if (previous && previous.end === start && (hint + 1 === ranges.length || ranges[hint + 1].start > end)) {
        previous.end = end;
        return hint;
    }

    return insertVramRange(ranges, start, end);
}

function insertVramRange(ranges: VramRange[], start: number, end: number) {
    // Most out-of-order writes are near the tail. Bound the backward scan
    // for fragmented lists by finding the first touching interval by end.
    const tail = 8;
    let first = ranges.length;
    if (first >= tail && ranges[first - tail].end >= start) {
        first = firstVramRangeEndingAtLeast(ranges, start, first - tail);
    } else {
        while (first > 0 && ranges[first - 1].end >= start) first--;
    }
    let last = first;
    let high = end;
    while (last < ranges.length && ranges[last].start <= high) high = Math.max(high, ranges[last++].end);
    if (first < last) {
        ranges[first].start = Math.min(ranges[first].start, start);
        ranges[first].end = high;
        if (last > first + 1) ranges.splice(first + 1, last - first - 1);
    } else {
        ranges.splice(first, 0, {start, end});
    }
    return first;
}

function overlapsVramWrite(start: number, end: number, address: number, write: PendingVramWrite, rows?: DisplayRows) {
    if (start >= end) return false;
    if (rows) {
        const x = (start - rows.start) % rows.pitch;
        if (x >= rows.visible && end - start <= rows.pitch - x) return false;
        // A second display page can occupy the padding of every scanline.
        // Compare the original column even when the requested interval clips it.
        if (write.rowBytes === rows.pitch && write.writtenRowBytes) {
            const column = ((address - rows.start) % rows.pitch + rows.pitch) % rows.pitch;
            if (column >= rows.visible && column + write.writtenRowBytes <= rows.pitch) return false;
        }
    }
    if (write.writtenRowBytes === undefined || write.writtenRowBytes >= write.rowBytes) return true;
    const column = (start - address) % write.rowBytes;
    return column < write.writtenRowBytes || start + write.rowBytes - column < end;
}

function hasPendingVramBytes(start: number, end: number, write: PendingVramWrite, rows?: DisplayRows) {
    if (start >= end) return false;
    if (write.overwritten) {
        for (const range of write.overwritten) {
            if (overlapsVramWrite(start, Math.min(end, range.start), write.start, write, rows)) return true;
            start = Math.max(start, range.end);
            if (start >= end) return false;
        }
    }
    return overlapsVramWrite(start, end, write.start, write, rows);
}

export interface WordMmio {
    readWord(address: number): number | undefined;
    writeWord(address: number, value: number): boolean;
}

export abstract class Memory {
    // The worker callback and page caches belong to the current launch.
    #beforeVramAccess?: VramAccess;
    #pendingGePages?: Int32Array;
    #cleanGePage = -1;
    // The dynarec can use FastMemory's existing s32 view within this bound only.
    protected directRamEnd = 0;
    get coherentRam() { return this.directRamEnd !== 0; }
    get wasmLayout() { return wasmLayouts.get(this); }
    get instructionCacheTags(): CpuInstructionCache | undefined { return undefined; }
    wordMmio?: WordMmio;
    enableWasmMemory(_preserve = true) { }
    setDataCacheEnabled(_enabled: boolean) { }
    maintainDataCache(_operation: DataCacheOperation, _address = Memory.MAIN_OFFSET, _size = this.mainRamSize) { }
    maintainDataCacheLine(_operation: DataCacheOperation, _address: number) { }
    probeDataCache(_address: number) { return false; }
    probeDataCacheRange(_address: number, size: number) { return Number(size !== 0); }
    readDataCacheTag(_address: number, _way: number) { return 0; }
    fillDataCacheLine(_address: number) { }
    fetchInstruction(address: number) { return this.lw(address); }
    readGeWord(address4: number) { return this.lw_2(address4); }
    readGeBytes(address: number, size: number): Uint8Array { return this.readByteRange(address, size, 'view'); }

    read8(addr: number): number {
        return this.lb(addr)
    }

    lwl(address: number, value: number) {
        const align = address & 3;
        const oldvalue = this.lw(address & ~3);
        return ((oldvalue << LWL_SHIFT[align]) | (value & LWL_MASK[align]));
	}

	lwr(address: number, value: number) {
        const align = address & 3;
        const oldvalue = this.lw(address & ~3);
        return ((oldvalue >>> LWR_SHIFT[align]) | (value & LWR_MASK[align]));
	}

	swl(address: number, value: number) {
        const align = address & 3;
        const aadress = address & ~3;
        const vwrite = (value >>> SWL_SHIFT[align]) | (this.lw(aadress) & SWL_MASK[align]);
        this.sw(aadress, vwrite);
	}

	swr(address: number, value: number) {
        const align = address & 3;
        const aadress = address & ~3;
        const vwrite = (value << SWR_SHIFT[align]) | (this.lw(aadress) & SWR_MASK[align]);
        this.sw(aadress, vwrite);
	}

	// ALIASES!
	writeInt8(address: number, value: number) { this.sb(address, value); }
	writeInt16(address: number, value: number) { this.sh(address, value); }
	writeInt32(address: number, value: number) { this.sw(address, value); }
	writeFloat32(address: number, value: number) { this.swc1(address, value); }
	readInt8(address: number) { return this.lb(address); }
	readUInt8(address: number) { return this.lbu(address); }
	readInt16(address: number) { return this.lh(address); }
	readUInt16(address: number) { return this.lhu(address); }
	readInt32(address: number) { return this.lw(address); }
	readUInt32(address: number) { return this.lwu(address); }
	readFloat32(address: number) { return this.lwc1(address); }
	readUInt32_2(address: number) { return this.lw_2(address); }
	
	sb(address: number, value: number): void { throw `Must override`; }
	sh(address: number, value: number): void { throw `Must override`; }
	sw(address: number, value: number): void { throw `Must override`; }
	swc1(address: number, value: number): void { throw `Must override`; }
	lb(address: number): number { throw `Must override`; }
	lbu(address: number): number { throw `Must override`; }
	lh(address: number): number { throw `Must override`; }
	lhu(address: number): number { throw `Must override`; }
	lw(address: number): number { throw `Must override`; }
	lwu(address: number): number { throw `Must override`; }
	lwc1(address: number): number { throw `Must override`; }
	lw_2(address: number): number { throw `Must override`; }

    loadQuad(address: number, registers: Int32Array, x: number, y: number, z: number, w: number) {
        registers[x] = this.lw(address);
        registers[y] = this.lw(address + 4);
        registers[z] = this.lw(address + 8);
        registers[w] = this.lw(address + 12);
    }

    storeQuad(address: number, x: number, y: number, z: number, w: number) {
        this.sw(address, x);
        this.sw(address + 4, y);
        this.sw(address + 8, z);
        this.sw(address + 12, w);
    }

	protected getBuffer(address: number):ArrayBufferLike { throw `Must override`; }
	protected getOffsetInBuffer(address: number):number { throw `Must override`; }
	availableAfterAddress(address: number): number { throw `Must override`; }

	static DEFAULT_FRAME_ADDRESS: number = 0x04000000;
	static readonly EDRAM_SIZE = 2 * 1024 * 1024;
    static readonly VRAM_PAGE_SIZE = 1 << vramPageShift;
	static readonly VRAM_WINDOW_SIZE = Memory.EDRAM_SIZE * 4;
	static MASK = 0x0FFFFFFF;
	static isUncachedAddress(address: number) { return (address & 0x40000000) !== 0 || (address >>> 29) === 5; }
	static MAIN_OFFSET = 0x08000000;
    static readonly SCRATCHPAD_OFFSET = 0x00010000;
    static readonly SCRATCHPAD_SIZE = 16 * 1024;
	static readonly STANDARD_RAM_SIZE = 32 * 1024 * 1024;
    static readonly EXTENDED_RAM_SIZE = 64 * 1024 * 1024;

	get mainRamSize() { return Memory.STANDARD_RAM_SIZE; }

    private readonly pendingVramWrites = new Map<PendingVramWrite, true>();
    private hasRasterizedVramWrites = false;
    private cpuVramWrites: VramRange[] = [];
    private cpuVramWriteIndex = 0;
    private edramTranslation = 0x400;
    private edramBankXor = 0x2040;
    private edramRotateMask = 0x3E0;
    private edramRotateShift = 4;

    static isVramAddress(address: number) {
        return (((address & MASK) - Memory.DEFAULT_FRAME_ADDRESS) >>> 0) < Memory.VRAM_WINDOW_SIZE;
    }

    setEdramTranslation(size: number) {
        const previous = this.edramTranslation;
        if (previous !== size) this.resolveVramWrites(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE);
        this.edramTranslation = size;
        this.edramBankXor = size === 0 ? 0x600 : (size << 3) | 0x40;
        this.edramRotateMask = size === 0 ? 0x600 : (size - 1) & ~31;
        this.edramRotateShift = size === 0 ? 1 : Math.log2(size) - 6;
        return previous;
    }

    mapVramAddress(address: number) {
        let offset = address & (Memory.EDRAM_SIZE - 1);
        if (address & Memory.EDRAM_SIZE) {
            // Mirrors 1 and 3 change the bank bits. Mirror 3 also permutes the bits above the 32-byte run.
            if (address & (Memory.EDRAM_SIZE * 2)) {
                const bank = offset & this.edramRotateMask;
                const rotated = (bank << 1) | (bank >>> this.edramRotateShift);
                offset = (offset & ~this.edramRotateMask) | (rotated & this.edramRotateMask);
            }
            offset ^= this.edramBankXor;
        }
        return Memory.DEFAULT_FRAME_ADDRESS + offset;
    }

    protected backingAddress(address: number) {
        return Memory.isVramAddress(address) ? this.mapVramAddress(address) : address & MASK;
    }

    vramContiguousBytes(address: number, size: number) {
        if (!Memory.isVramAddress(address)) return size;
        const span = (address & Memory.EDRAM_SIZE) ? 32 : Memory.EDRAM_SIZE;
        return Math.min(size, span - (address & (span - 1)));
    }

    vramMappedRange(address: number, size: number) {
        const bankBits = this.edramBankXor | this.edramRotateMask;
        const mask = (address & Memory.EDRAM_SIZE) ? (2 ** (32 - Math.clz32(bankBits)) - 1) : 0;
        const offset = address & (Memory.EDRAM_SIZE - 1);
        const start = offset & ~mask;
        const end = ((offset + size - 1) | mask) + 1;
        return {start: Memory.DEFAULT_FRAME_ADDRESS + start, size: end - start};
    }

    markVramWrite(start: number, size: number) {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const end = Math.min(start + size, base + Memory.EDRAM_SIZE);
        start = Math.max(start, base);
        if (start >= end) return;

        this.cpuVramWriteIndex = mergeVramRange(this.cpuVramWrites, start, end, this.cpuVramWriteIndex);
    }

    hasCpuVramWrites(start: number, size: number, pitch = 0, visible = 0) {
        const ranges = this.cpuVramWrites, end = start + size;
        if (!ranges.length || ranges[0].start >= end || ranges[ranges.length - 1].end <= start) return false;
        // Framebuffer queries run per draw. Touching the boundary is not an overlap.
        const index = firstVramRangeEndingAtLeast(ranges, start + 1);
        if (pitch <= visible) return ranges[index].start < end;
        // LCD scanout can ignore a run wholly in one row's padding. Keep
        // those bytes dirty for a subsequent GE bind, texture read or save.
        for (let i = index; i < ranges.length && ranges[i].start < end; i++) {
            const first = Math.max(start, ranges[i].start);
            const column = (first - start) % pitch;
            if (column < visible || Math.min(end, ranges[i].end) - first > pitch - column) return true;
        }
        return false;
    }

    cpuVramWritesCover(start: number, size: number) {
        const ranges = this.cpuVramWrites;
        const index = firstVramRangeEndingAtLeast(ranges, start + size);
        return index < ranges.length && ranges[index].start <= start;
    }

    get hasPendingCpuVramWrites() { return this.cpuVramWrites.length !== 0; }

    takeCpuVramWriteRanges() {
        const ranges = this.cpuVramWrites;
        this.cpuVramWrites = [];
        return ranges;
    }

    invalidateVramRanges(ranges: readonly VramRange[] | Uint32Array) {
        if (ranges instanceof Uint32Array) {
            for (let index = 0; index < ranges.length; index += 2) {
                this.invalidateVramRange(ranges[index], ranges[index + 1]);
            }
            return;
        }
        for (const {start, end} of ranges) this.invalidateVramRange(start, end);
    }

    private invalidateVramRange(start: number, end: number) {
        this.overwriteVramWrites(start, end);
        this.markVramWrite(start, end - start);
    }

    setVramAccessHandler(handler?: VramAccess, pendingPages?: Int32Array) {
        this.#pendingGePages = handler && pendingPages?.length === Memory.EDRAM_SIZE / Memory.VRAM_PAGE_SIZE
            ? pendingPages : undefined;
        this.#beforeVramAccess = handler;
    }

    canAccessVramWithPages(pages: Int32Array) {
        const active = this.#pendingGePages;
        return active?.buffer === pages.buffer && active.byteOffset === pages.byteOffset && !this.pendingVramWrites.size;
    }

    pendingVramPages(pages: Uint8Array, pageSize: number) {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        pages.fill(0);
        for (const write of this.pendingVramWrites.keys()) {
            const first = Math.max(0, Math.floor((write.start - base) / pageSize));
            const last = Math.min(pages.length, Math.ceil((write.end - base) / pageSize));
            for (let page = first; page < last; page++) {
                const start = base + page * pageSize;
                if (hasPendingVramBytes(Math.max(start, write.start), Math.min(start + pageSize, write.end), write)) pages[page] = 1;
            }
        }
    }

    // A CPU-written scanline can share its page with GPU-owned padding.
    // Bound a run of reads by the next possible GPU byte, without fetching it.
    readableVramEnd(start: number) {
        let end = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE;
        for (const write of this.pendingVramWrites.keys()) {
            if (write.end <= start || write.start >= end) continue;
            let first = Math.max(start, write.start);
            for (const range of write.overwritten ?? []) {
                if (range.start > first) break;
                first = Math.max(first, range.end);
            }
            if (first < write.end) end = Math.min(end, first);
        }
        return end;
    }

    get vramTranslation() { return this.edramTranslation; }

    takeCpuVramWrites(start: number, size: number, pitch = size) {
        const end = start + size;
        const ranges = this.cpuVramWrites;
        if (!this.hasCpuVramWrites(start, size)) return undefined;
        let dirtyStart = end;
        let dirtyEnd = start;
        let rowBytes = 0;
        this.cpuVramWrites = [];
        for (const range of ranges) {
            if (range.start < start) this.cpuVramWrites.push({start: range.start, end: Math.min(range.end, start)});
            if (range.end > end) this.cpuVramWrites.push({start: Math.max(range.start, end), end: range.end});
            if (range.start < end && range.end > start) {
                const first = Math.max(start, range.start), last = Math.min(end, range.end);
                // Only report a rectangle for equal, consecutive runs. A
                // bounding box would include pixels the guest never wrote.
                if (dirtyStart === end) {
                    dirtyStart = first;
                    rowBytes = last - first;
                } else if (last !== dirtyEnd + pitch || last - first !== rowBytes) {
                    rowBytes = 0;
                }
                dirtyEnd = last;
            }
        }
        return {start: dirtyStart, end: dirtyEnd, rowBytes};
    }

    deferVramWrite(start: number, size: number, rowBytes: number, finish: PendingVramWrite['finish'], sourceAddress = start,
                   {supersedes, writtenRowBytes, dirtyRowBytes, paddingDirtyEnd, replaceOverlaps, rasterizedHoles}: {
                       supersedes?: {start: number; pending: PendingVramWrite};
                       writtenRowBytes?: number;
                       dirtyRowBytes?: number;
                       paddingDirtyEnd?: number;
                       replaceOverlaps?: boolean;
                       rasterizedHoles?: readonly VramRange[];
                   } = {}) {
        const end = start + size;
        // The renderer can already have the earlier pixels in the replacement image.
        if (supersedes && start <= supersedes.start && end >= supersedes.pending.end &&
            this.hasPendingVramWrite(supersedes.start, supersedes.pending)) {
            const previous = supersedes.pending;
            if (dirtyRowBytes && (previous.rowBytes !== rowBytes || (previous.start - start) % rowBytes ||
                !previous.dirtyRowBytes || previous.dirtyRowBytes > dirtyRowBytes)) dirtyRowBytes = undefined;
            if (dirtyRowBytes && previous.paddingDirtyEnd) {
                paddingDirtyEnd = Math.max(paddingDirtyEnd ?? 0, previous.paddingDirtyEnd);
            }
            this.pendingVramWrites.delete(supersedes.pending);
            supersedes.pending.finish();
        }
        for (const previous of this.pendingVramWrites.keys()) {
            // An overlapping target may have changed the padding without
            // publishing it to guest RAM. Only inherit a known clean suffix.
            if (dirtyRowBytes && previous.start < end && previous.end > start) dirtyRowBytes = undefined;
            if (previous.start !== start || previous.end !== end || previous.rowBytes !== rowBytes ||
                previous.sourceAddress !== sourceAddress || previous.writtenRowBytes !== writtenRowBytes || rasterizedHoles) continue;
            // A newer snapshot of the same pixels supersedes the older one on the GPU.
            this.pendingVramWrites.delete(previous);
            previous.finish();
        }
        if (rasterizedHoles) {
            // A translated rectangle can leave holes in the physical address range.
            // The new snapshot never owned those bytes, even before a CPU store.
            let first = start;
            for (const hole of rasterizedHoles) {
                if (first < hole.start) this.overwriteVramWrites(first, hole.start);
                first = hole.end;
            }
            if (first < end) this.overwriteVramWrites(first, end);
        } else if (replaceOverlaps && writtenRowBytes) {
            if (writtenRowBytes === rowBytes) this.overwriteVramWrites(start, end);
            else for (let row = start; row < end; row += rowBytes) this.overwriteVramWrites(row, Math.min(end, row + writtenRowBytes));
        } else {
            this.resolveVramWrites(start, size, true);
        }
        const write: PendingVramWrite = {start, end, rowBytes, writtenRowBytes, dirtyRowBytes, paddingDirtyEnd,
            sourceAddress, finish, overwritten: rasterizedHoles?.map(hole => ({...hole})), rasterized: rasterizedHoles !== undefined};
        if (rasterizedHoles) this.hasRasterizedVramWrites = true;
        this.#cleanGePage = -1;
        this.pendingVramWrites.set(write, true);
        return write;
    }

    // Display lists often occupy unused rows of a resident framebuffer. Prove a
    // run is safe without downloading any pixels ahead of the GE's current PC.
    // Only deferVramWrite can add hazards. Overwrites and readbacks remove them.
    protected canFetchGeVram(address: number) {
        if (this.#beforeVramAccess) return false;
        const page = address & ~511;
        if (this.#cleanGePage === page) return true;
        for (const write of this.pendingVramWrites.keys()) {
            if (hasPendingVramBytes(Math.max(page, write.start), Math.min(page + 512, write.end), write)) return false;
        }
        this.#cleanGePage = page;
        return true;
    }

    hasPendingVramWrite(start: number, write: PendingVramWrite) {
        return write.start === start && this.pendingVramWrites.has(write) && !write.overwritten;
    }

    pendingVramRanges(write: PendingVramWrite, low = write.start, high = write.end) {
        const ranges: VramRange[] = [];
        const {rowBytes, writtenRowBytes} = write;
        if (!writtenRowBytes || !this.pendingVramWrites.has(write)) return ranges;
        const add = (start: number, end: number) => {
            if (start >= end) return;
            if (rowBytes === writtenRowBytes) {
                ranges.push({start, end});
                return;
            }
            const firstRow = write.start + Math.floor((start - write.start) / rowBytes) * rowBytes;
            for (let row = firstRow; row < end; row += rowBytes) {
                const first = Math.max(row, start), last = Math.min(row + writtenRowBytes, end);
                if (first < last) ranges.push({start: first, end: last});
            }
        };
        let start = Math.max(write.start, low);
        const end = Math.min(write.end, high);
        if (start >= end) return ranges;
        for (const replaced of write.overwritten ?? []) {
            add(start, Math.min(end, replaced.start));
            start = Math.max(start, replaced.end);
            if (start >= end) return ranges;
        }
        add(start, end);
        return ranges;
    }

    flushVramWrites() {
        this.resolveVramWrites(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE);
    }

    readVramRange(start: number, size: number, rows?: DisplayRows) {
        this.resolveVramWrites(start, size, false, 'view', rows);
    }

    // At a worker barrier we can wait for an in-flight copy before falling
    // back to a synchronous download. Ignore padding and newer CPU stores.
    prepareVramRead(start: number, size: number, rows?: DisplayRows) {
        for (const write of this.pendingVramWrites.keys()) {
            if (write.prepareRead && hasPendingVramBytes(Math.max(start, write.start), Math.min(start + size, write.end), write, rows)) {
                const ready = write.prepareRead(start, size);
                if (ready) return ready;
            }
        }
    }

    publishRasterizedVramWrites() {
        if (!this.hasRasterizedVramWrites) return;
        this.hasRasterizedVramWrites = false;
        for (const write of this.pendingVramWrites.keys()) {
            if (write.rasterized) this.finishVramWrite(write);
        }
    }

    protected resolveVramWrites(start: number, size: number, includeOverwritten = false,
                                access: 'read' | 'write' | 'view' = 'view', rows?: DisplayRows) {
        if (start >= Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE ||
            start + size <= Memory.DEFAULT_FRAME_ADDRESS) return;
        const handler = this.#beforeVramAccess;
        handler?.(start, size, access === 'write', rows);
        if (!this.pendingVramWrites.size) return;
        for (const write of this.pendingVramWrites.keys()) {
            const address = write.start;
            const first = Math.max(start, address), end = Math.min(start + size, write.end);
            if (includeOverwritten ? !overlapsVramWrite(first, end, address, write) : !hasPendingVramBytes(first, end, write, rows)) continue;
            // A mutable view must resolve the snapshot before the caller can
            // change any bytes that a later full-width download would replace.
            if (access === 'read' && write.dirtyRowBytes && first >= (write.paddingDirtyEnd ?? 0)) {
                const column = (first - address) % write.rowBytes;
                if (column >= write.dirtyRowBytes && end - first <= write.rowBytes - column) continue;
            }
            // The CPU owns the returned bytes, even if a mutable view changes
            // them before the rest of the snapshot is resolved.
            if (write.readColor && !includeOverwritten && access !== 'write' &&
                (size === 1 || (size === 4 && !(start & 3) && end - first === 4 &&
                    !write.overwritten?.some(range => range.start < end && range.end > start)))) {
                // A color word must still belong entirely to the same snapshot.
                const value = write.readColor(start, size);
                if (value !== undefined) {
                    const buffer = this.getBuffer(start), offset = this.getOffsetInBuffer(start);
                    if (size === 4) new Uint32Array(buffer, offset, 1)[0] = value;
                    else new Uint8Array(buffer, offset, 1)[0] = value;
                    mergeVramRange(write.overwritten ??= [], start, end);
                    // Bound fragmentation even when an entire band was prefetched.
                    if (write.overwritten.length >= 16) write.readColor = undefined;
                    continue;
                }
            }
            // Limit fragmentation and never replace a newer single byte
            // with a cached depth halfword from the original snapshot.
            if (write.readHalfword && !includeOverwritten && access !== 'write' &&
                size === 2 && !(start & 1) && end - first === 2 &&
                (!write.overwritten || (write.overwritten.length < 16 &&
                    !write.overwritten.some(range => range.start < end && range.end > start)))) {
                const value = write.readHalfword(start);
                if (value !== undefined) {
                    new Uint16Array(this.getBuffer(start), this.getOffsetInBuffer(start), 1)[0] = value;
                    mergeVramRange(write.overwritten ??= [], start, end);
                    continue;
                }
            }
            this.finishVramWrite(write);
        }
    }

    private finishVramWrite(write: PendingVramWrite) {
        this.pendingVramWrites.delete(write);
        const address = write.start;
        const destination = new Uint8Array(this.getBuffer(address), this.getOffsetInBuffer(address), write.end - address);
        const overwritten = write.overwritten;
        if (!overwritten) {
            write.finish(destination);
            return;
        }
        const preserved = overwritten.map(range => destination.slice(range.start - address, range.end - address));
        try {
            write.finish(destination);
        } finally {
            overwritten.forEach((range, i) => destination.set(preserved[i], range.start - address));
        }
    }

    // Restore will replace the underlying bytes after the renderer has stopped.
    discardPendingVramWrites() {
        this.#cleanGePage = -1;
        for (const write of this.pendingVramWrites.keys()) write.finish();
        this.pendingVramWrites.clear();
        this.hasRasterizedVramWrites = false;
    }

    protected clearVramWrites() {
        this.discardPendingVramWrites();
        this.cpuVramWrites.length = 0;
        this.setEdramTranslation(0x400);
    }

    private vramPageMayHavePendingWrites(aligned: number) {
        // An aligned scalar access fits in one physical page. Check its
        // live flag even for adjacent words, since the GE can run ahead.
        const pages = this.#pendingGePages;
        return !pages || this.pendingVramWrites.size !== 0 ||
            Atomics.load(pages, (aligned - Memory.DEFAULT_FRAME_ADDRESS) >>> vramPageShift) !== 0;
    }

    protected prepareVramStore(aligned: number, size: number) {
        if (this.vramPageMayHavePendingWrites(aligned)) {
            this.resolveVramWrites(aligned, size, false, 'write');
        }
        // A mapped scalar cannot straddle the end of physical VRAM.
        this.cpuVramWriteIndex = mergeVramRange(this.cpuVramWrites, aligned, aligned + size, this.cpuVramWriteIndex);
    }

    protected accessAddress(address: number, size: number, writing = false) {
        return this.accessAlignedAddress((address & MASK) & ~(size - 1), size, writing);
    }

    protected accessAlignedAddress(aligned: number, size: number, writing: boolean) {
        const offset = (aligned - Memory.DEFAULT_FRAME_ADDRESS) >>> 0;
        if (offset < Memory.VRAM_WINDOW_SIZE) {
            // The first bank is already physical. Translate the mirrors
            // before checking page ownership and recording a write.
            if (offset >= Memory.EDRAM_SIZE) aligned = this.mapVramAddress(aligned);
            if (writing) this.prepareVramStore(aligned, size);
            else if (this.vramPageMayHavePendingWrites(aligned)) this.resolveVramWrites(aligned, size, false, 'read');
        }
        return aligned;
    }

	isAddressInRange(address: number, min: number, max: number) {
		address &= FastMemory.MASK; address >>>= 0;
		min &= FastMemory.MASK; min >>>= 0;
		max &= FastMemory.MASK; max >>>= 0;

		return (address >= min) && (address < max);
	}

	isValidAddress(address: number) {
		address &= FastMemory.MASK;
		if (Memory.isVramAddress(address)) return true;
		if ((address & 0xBFFF0000) == 0x00010000) return true;
		return this.isAddressInRange(address, Memory.MAIN_OFFSET, Memory.MAIN_OFFSET + this.mainRamSize);
	}

    isValidRange(address: number, size: number) {
        return Number.isInteger(size) && size >= 0 && size <= this.rangeBytesAvailable(address);
    }

    validRangeSize(address: number) {
        return Math.max(0, this.rangeBytesAvailable(address));
    }

    private rangeBytesAvailable(address: number) {
        const start = address & Memory.MASK;
        if (!this.isValidAddress(start)) return -1;
        if (start >= Memory.MAIN_OFFSET) return Memory.MAIN_OFFSET + this.mainRamSize - start;
        if (Memory.isVramAddress(start)) return this.availableAfterAddress(start);
        return 0x00014000 - start;
    }

	invalidateDataRange = new Signal2<number, number>();
	invalidateDataAll = new Signal0();

	constructor() {
		//this._updateWriteFunctions();
	}

	getPointerPointer<T>(type: IType<T>, address: number) {
		if (address == 0) return null;
		return new Pointer<T>(type, this, address);
	}

	getPointerDataView(address: number, size: number = this.availableAfterAddress(address)) {
		address = this.backingAddress(address);
        const buffer = this.getBuffer(address), offset = this.getOffsetInBuffer(address);
        this.resolveVramWrites(address & MASK, size);
        return new DataView(buffer, offset, size);
	}
	
	slice(low: number, high: number) {
        return this.getPointerU8Array(low, high - low);
	}

    getPointerU8Array(address: number, size: number = this.availableAfterAddress(address)): Uint8Array {
        return this.byteView(address, size, 'view');
    }

    private byteView(address: number, size: number, access: 'read' | 'view') {
        address = this.backingAddress(address);
        const buffer = this.getBuffer(address), offset = this.getOffsetInBuffer(address);
        this.resolveVramWrites(address & MASK, size, false, access);
        return new Uint8Array(buffer, offset, size);
    }

	getPointerU16Array(address: number, size: number = this.availableAfterAddress(address)) {
		address = this.backingAddress(address);
        const buffer = this.getBuffer(address), offset = this.getOffsetInBuffer(address);
        this.resolveVramWrites(address & MASK, size);
        return new Uint16Array(buffer, offset, size / 2);
	}

	getPointerU32Array(address: number, size: number = this.availableAfterAddress(address)) {
		address = this.backingAddress(address);
        const buffer = this.getBuffer(address), offset = this.getOffsetInBuffer(address);
        this.resolveVramWrites(address & MASK, size);
        return new Uint32Array(buffer, offset, size / 4);
	}

	getPointerStream(address: number, size?: number): Stream | null {
		//console.log(sprintf("getPointerStream: %08X", address));
		if (address == 0) return null;
		if (size === 0) return new Stream(new DataView(new ArrayBuffer(0)));
		if (!this.isValidAddress(address)) return Stream.INVALID;
		if (size === undefined) size = this.availableAfterAddress(address & FastMemory.MASK);
		if (size < 0) return Stream.INVALID;
		//if (size > this.u8.length - (address & FastMemory.MASK)) return Stream.INVALID;
		return new Stream(this.getPointerDataView(address & FastMemory.MASK, size));
	}

	getU8Array(address: number, size?: number) {
		if (address == 0) return null;
		if (!this.isValidAddress(address)) return null;
		return this.getPointerU8Array(address & FastMemory.MASK, size);
	}

	getU16Array(address: number, size?: number) {
		if (address == 0) return null;
		if (!this.isValidAddress(address)) return null;
		return this.getPointerU16Array(address & FastMemory.MASK, size);
	}

	private writeBreakpoints = <{ address: number; action: (address: number) => void; }[]>[]

	/*
	_updateWriteFunctions() {
		if (this.writeBreakpoints.length > 0) {
			this.writeInt8 = this._writeInt8_break;
			this.writeInt16 = this._writeInt16_break;
			this.writeInt32 = this._writeInt32_break;
			this.writeFloat32 = this._writeFloat32_break;
		} else {
			this.writeInt8 = this._writeInt8;
			this.writeInt16 = this._writeInt16;
			this.writeInt32 = this._writeInt32;
			this.writeFloat32 = this._writeFloat32;
		}
	}

	protected _writeInt8(address: number, value: number) { this.writeInt8(address, value); }
	protected _writeInt16(address: number, value: number) { this.writeInt16(address, value); }
	protected _writeInt32(address: number, value: number) { this.writeInt32(address, value); }
	protected _writeFloat32(address: number, value: number) { this.writeFloat32(address, value); }

	protected _writeInt8_break(address: number, value: number) { this._writeInt8(address, value); this._checkWriteBreakpoints(address, address + 1); }
	protected _writeInt16_break(address: number, value: number) { this._writeInt16(address, value); this._checkWriteBreakpoints(address, address + 2); }
	protected _writeInt32_break(address: number, value: number) { this._writeInt32(address, value); this._checkWriteBreakpoints(address, address + 4); }
	protected _writeFloat32_break(address: number, value: number) { this._writeFloat32(address, value); this._checkWriteBreakpoints(address, address + 4); }
	*/

	addWatch4(address: number) {
		this.addWriteAction(address, (address: number) => {
			console.log(sprintf('Watch:0x%08X <- 0x%08X', address, this.lwu(address)));
		});
	}

	addBreakpointOnValue(address: number, value: number) {
		//Watch: 0x0951044C < - 0x2A000000 

		this.addWriteAction(address, (actualAddress: number) => {
            const actualValue: number = this.lwu(address);

            console.log(sprintf('TryBreakpoint:0x%08X <- 0x%08X | 0x%08X (%d)', address, actualValue, value, (actualValue == value)));

			if (actualValue == value) {
				debugger;
			}
		});
	}

	addWriteAction(address: number, action: (address: number) => void) {
		this.writeBreakpoints.push({ address: address, action: action });
		//this._updateWriteFunctions();
	}

	/*
	_checkWriteBreakpoints(start: number, end: number) {
		start &= FastMemory.MASK;
		end &= FastMemory.MASK;
		for (let n = 0; n < this.writeBreakpoints.length; n++) {
			const writeBreakpoint = this.writeBreakpoints[n];
			const addressCheck = writeBreakpoint.address & FastMemory.MASK;
			if (addressCheck >= start && addressCheck < end) {
				writeBreakpoint.action(writeBreakpoint.address);
			}
		}
	}
	*/

    // Only the visible bytes of each row are current in this view. A movie
    // can replace every LCD pixel while leaving the row padding on the GE.
    readDisplay(address: number, length: number, pitch: number, visible: number) {
        if (pitch <= visible || !Memory.isVramAddress(address) || this.vramContiguousBytes(address, length) !== length) {
            return this.readBytes(address, length);
        }
        const start = this.mapVramAddress(address);
        this.readVramRange(start, length, {start, pitch, visible});
        return new Uint8Array(this.getBuffer(start), this.getOffsetInBuffer(start), length);
    }

    readBytes(address: number, length: number) { return this.readByteRange(address, length, 'read'); }

    private readByteRange(address: number, length: number, access: 'read' | 'view') {
        // A typed view can only span contiguous backing storage. Gather runs for logical VRAM reads.
        if (this.vramContiguousBytes(address, length) === length) return this.byteView(address, length, access);
        const out = new Uint8Array(length);
        for (let offset = 0; offset < length;) {
            const size = this.vramContiguousBytes(address + offset, length - offset);
            out.set(this.byteView(address + offset, size, access), offset);
            offset += size;
        }
        return out;
    }

	readArrayBuffer(address: number, length: number) {
		const out = new Uint8Array(length);
		out.set(this.readBytes(address, length));
		return out.buffer;
	}

	sliceWithBounds(low: number, high: number) {
		return new Stream(this.getPointerDataView(low, high - low));
	}

	sliceWithSize(address: number, size: number) {
		return new Stream(this.getPointerDataView(address, size));
	}

	abstract reset(mainRamSize?: number): this

	copy(from: number, to: number, length: number) {
		if (length <= 0) return;
		this.writeUint8Array(to, this.readBytes(from, length));
	}

    // This range describes an already validated physical memory interval.
    physicalViewRange(address: number, size: number) {
        const start = this.getOffsetInBuffer(address);
        return {buffer: this.getBuffer(address), start, end: start + size};
    }

    // Both physical ranges are contiguous and disjoint. Only the source
    // needs to resolve pending pixels before the GE replaces the destination.
    copyToVram(from: number, to: number, length: number) {
        const source = this.readBytes(from, length);
        new Uint8Array(this.getBuffer(to), this.getOffsetInBuffer(to), length).set(source);
        this.overwriteVramWrites(to, to + length);
        this.markVramWrite(to, length);
    }

    private overwriteVramWrites(address: number, end: number) {
        for (const write of this.pendingVramWrites.keys()) {
            const start = write.start;
            const first = Math.max(start, address), last = Math.min(write.end, end);
            if (!overlapsVramWrite(first, last, start, write)) continue;
            const overwritten = write.overwritten ??= [];
            mergeVramRange(overwritten, first, last);
            if (!hasPendingVramBytes(start, write.end, write)) {
                this.pendingVramWrites.delete(write);
                write.finish();
            }
        }
    }

	memset(address: number, value: number, length: number) {
		for (let offset = 0; offset < length;) {
			const start = address + offset;
			const size = this.vramContiguousBytes(start, length - offset);
			this.getPointerU8Array(start, size).fill(value & 0xFF);
			this.markVramWrite(this.backingAddress(start), size);
			offset += size;
		}
	}

	writeBytes(address: number, data: ArrayBuffer) {
		this.writeUint8Array(address, new Uint8Array(data));
	}

	writeUint8Array(address: number, data: Uint8Array) {
		// The input can alias the destination. Preserve memmove semantics across noncontiguous runs.
		const source = this.vramContiguousBytes(address, data.length) < data.length ? data.slice() : data;
		for (let offset = 0; offset < source.length;) {
			const start = address + offset;
			const size = this.vramContiguousBytes(start, source.length - offset);
			this.getPointerU8Array(start, size).set(size === source.length ? source : source.subarray(offset, offset + size));
			this.markVramWrite(this.backingAddress(start), size);
			offset += size;
		}
	}

	writeStream(address: number, stream: Stream) {
		this.writeUint8Array(address, stream.slice().readAllBytes());
		//this._checkWriteBreakpoints(address, address + stream.length);
	}

	readStringz(address: number): string|null {
		if (address == 0) return null;
        let endAddress = address;
        while (this.lbu(endAddress) != 0) endAddress++;
        const length = endAddress - address
		const data = this.readBytes(address, length)
		// @ts-ignore
        return String.fromUint8Array(data);
	}

	/*
	hashWordCount(addressAligned: number, count: number) {
		addressAligned >>>= 2;
		count >>>= 2;

		let result = 0;
		for (let n = 0; n < count; n++) {
			const v = this.lw_2(addressAligned + n);
			result = (result + v ^ n) | 0;
		}
		return result;
	}
	*/

	hashWordCount(_addressAligned: number, _count: number) {
		let addressAligned = (_addressAligned >>> 2) | 0;
		let count = (_count >>> 2) | 0;

        let result = 0;
        for (let n = 0; n < count; n++) {
            const v = this.lw_2(addressAligned + n);
            result = (result + v ^ n);
		}
		return result;
	}

	hash(address: number, count: number) {
		let result = 0;
		
		address &= MASK;

		while ((address & 3) != 0) { result += this.lbu(address++); count--; }

		const count2 = MathUtils.prevAligned(count, 4);

		result += this.hashWordCount(address, count2);

		address += count2;
		count -= count2;

		while ((address & 3) != 0) { result += this.lbu(address++) * 7; count--; }

		return result;
	}

	static memoryCopy(source: ArrayBuffer, sourcePosition: number, destination: ArrayBuffer, destinationPosition: number, length: number) {
        const _source = new Uint8Array(source, sourcePosition, length);
        const _destination = new Uint8Array(destination, destinationPosition, length);
        _destination.set(_source);
	}

	dump(name = 'memory.bin') {
		saveAs(new Blob([this.readArrayBuffer(0x08000000, 0x2000000)]), name);
	}
}

export const MemoryFields = fields<Memory>()

export const guestMemoryBase = 65536;

class FastMemory extends Memory {
	private buffer!: ArrayBufferLike;
	private s8!: Int8Array;
	private u8!: Uint8Array;
	private s16!: Int16Array;
	private u16!: Uint16Array;
	private s32!: Int32Array;
	private u32!: Uint32Array;
	private f32!: Float32Array;
    private dataCache!: CpuDataCache;
    #instructionCacheTags!: CpuInstructionCache;
    #triedWasmMemory = false;
    get instructionCacheTags() { return this.#instructionCacheTags; }

	get mainRamSize() { return Math.max(0, this.size - Memory.MAIN_OFFSET - 4); }

	constructor(private size: number, shared?: SharedArrayBuffer) {
		super();
		this.setBuffer(shared ?? new ArrayBuffer(guestMemoryBase + size));
	}

    private setBuffer(buffer: ArrayBufferLike) {
        this.buffer = buffer;
        const size = guestMemoryBase + this.size;
        this.s8 = new Int8Array(buffer, 0, size);
        this.u8 = new Uint8Array(buffer, 0, size);
        this.u16 = new Uint16Array(buffer, 0, size / 2);
        this.s16 = new Int16Array(buffer, 0, size / 2);
        this.s32 = new Int32Array(buffer, 0, size / 4);
        this.u32 = new Uint32Array(buffer, 0, size / 4);
        this.f32 = new Float32Array(buffer, 0, size / 4);
        this.dataCache = new CpuDataCache(this.u8, guestMemoryBase);
        this.#instructionCacheTags = new CpuInstructionCache(buffer, instructionCacheTagsOffset);
    }

    enableWasmMemory(preserve = true) {
        if (this.#triedWasmMemory || typeof WebAssembly === 'undefined' || !(this.buffer instanceof ArrayBuffer)) return;
        this.#triedWasmMemory = true;
        // Leave space for the block dispatcher's registers after guest memory.
        const pages = Math.ceil((this.size + 4096) / guestMemoryBase) + 1;
        let memory: WebAssembly.Memory;
        try {
            memory = new WebAssembly.Memory({initial: pages, maximum: pages});
        } catch {
            return;
        }
        if (preserve) new Uint8Array(memory.buffer).set(this.u8);
        this.setBuffer(memory.buffer);
        guestLengths.set(memory.buffer, guestMemoryBase + this.size);
        wasmLayouts.set(this, {
            memory,
            guestBase: guestMemoryBase,
            guestSize: this.size,
            registerScratch: new Int32Array(memory.buffer, 0, 32),
        });
    }

	reset(mainRamSize = this.mainRamSize) {
        this.clearVramWrites();
        if (mainRamSize !== this.mainRamSize) {
            // The main-thread renderer retains this Memory instance between boots.
            if (!(this.buffer instanceof ArrayBuffer)) throw new Error('Cannot resize shared guest memory.');
            const size = Memory.MAIN_OFFSET + mainRamSize + 4;
            const buffer = new ArrayBuffer(guestMemoryBase + size);
            this.size = size;
            wasmLayouts.delete(this);
            this.#triedWasmMemory = false;
            this.setBuffer(buffer);
            if (this.directRamEnd) this.directRamEnd = size - 4;
        } else {
            this.s8.fill(0);
        }
        return this
    }

    protected accessAddress(address: number, size: number, writing = false) {
        const physical = (address & MASK) & ~(size - 1);
        if (physical >= Memory.MAIN_OFFSET && physical < this.size - 4) {
            if (this.directRamEnd) return guestMemoryBase + physical;
            return this.dataCache.address(physical, Memory.isUncachedAddress(address), writing, address);
        }
        return guestMemoryBase + this.accessAlignedAddress(physical, size, writing);
    }

    private isAlignedRamQuad(address: number) {
        const physical = address & MASK;
        return (address & 0x1000000f) === 0 && physical >= Memory.MAIN_OFFSET && physical + 16 <= this.size - 4;
    }

    loadQuad(address: number, registers: Int32Array, x: number, y: number, z: number, w: number) {
        if (!this.isAlignedRamQuad(address)) return super.loadQuad(address, registers, x, y, z, w);
        // An aligned quad fits in one PSP cache line and shares its bus alias.
        const index = this.accessAddress(address, 4) >>> 2;
        registers[x] = this.s32[index];
        registers[y] = this.s32[index + 1];
        registers[z] = this.s32[index + 2];
        registers[w] = this.s32[index + 3];
    }

    storeQuad(address: number, x: number, y: number, z: number, w: number) {
        if (!this.isAlignedRamQuad(address)) return super.storeQuad(address, x, y, z, w);
        const index = this.accessAddress(address, 4, true) >>> 2;
        this.s32[index] = x;
        this.s32[index + 1] = y;
        this.s32[index + 2] = z;
        this.s32[index + 3] = w;
    }

    setDataCacheEnabled(enabled: boolean) {
        // Publish dirty CPU lines and import clean lines written via the bus
        // before the aliases start sharing RAM. A restored state may have
        // populated the tags even when the host already selected fast mode.
        if (!enabled) this.maintainDataCache(DataCacheOperation.WritebackInvalidate);
        this.directRamEnd = enabled ? 0 : this.size - 4;
    }

    maintainDataCache(operation: DataCacheOperation, address = Memory.MAIN_OFFSET, size = this.mainRamSize) {
        this.dataCache.apply(operation, address & MASK, size);
    }

    maintainDataCacheLine(operation: DataCacheOperation, address: number) {
        const physical = address & MASK;
        if (physical >= Memory.MAIN_OFFSET && physical < this.size - 4) this.dataCache.applyLine(operation, physical);
    }

    probeDataCache(address: number) {
        const physical = address & MASK;
        return !this.coherentRam && physical >= Memory.MAIN_OFFSET && physical < this.size - 4 && this.dataCache.hasLine(physical);
    }

    readDataCacheTag(address: number, way: number) {
        return this.coherentRam ? 0 : this.dataCache.readTag(address, way);
    }

    probeDataCacheRange(address: number, size: number) {
        return this.coherentRam ? super.probeDataCacheRange(address, size) : this.dataCache.probeRange(address, size);
    }

    fillDataCacheLine(address: number) {
        const physical = address & MASK;
        if (physical >= Memory.MAIN_OFFSET && physical < this.size - 4) this.accessAddress(address, 1);
    }

    fetchInstruction(address: number) { return this.lw_2((address & MASK) >>> 2) | 0; }
    readGeWord(address4: number) {
        const address = address4 << 2;
        // Lists in RAM use the bus view without going through CPU MMIO or VRAM dispatch.
        if (address >= Memory.MAIN_OFFSET && address < this.size - 4) {
            return this.u32[this.dataCache.readBusAddress(address) >>> 2];
        }
        if ((address - Memory.DEFAULT_FRAME_ADDRESS >>> 0) < Memory.EDRAM_SIZE && this.canFetchGeVram(address)) {
            return this.u32[(guestMemoryBase + address) >>> 2];
        }
        return this.lwu(0x40000000 | address);
    }

    readGeBytes(address: number, size: number): Uint8Array {
        const bytes = super.readGeBytes(address, size);
        const physical = address & MASK;
        // Inline display list data uses the same bus view as GE commands.
        return physical >= Memory.MAIN_OFFSET ? this.dataCache.readBusBytes(physical, bytes) : bytes;
    }

    sb(address: number, value: number) { this.u8[this.accessAddress(address, 1, true)] = value; }
	sh(address: number, value: number) { this.u16[this.accessAddress(address, 2, true) >> 1] = value; }
	sw(address: number, value: number) {
        if (address >= Memory.MAIN_OFFSET && address < this.directRamEnd) {
            this.u32[(guestMemoryBase + address) >>> 2] = value;
            return;
        }
        if ((address & 0x10000000) && this.wordMmio?.writeWord(address & 0x1ffffffc, value)) return;
        // Display lists often stream thousands of words through an uncached
        // alias of the first VRAM bank. Its bus offset is already physical.
        const physical = address & (MASK & ~3);
        if (((physical - Memory.DEFAULT_FRAME_ADDRESS) >>> 0) < Memory.EDRAM_SIZE) {
            this.prepareVramStore(physical, 4);
            this.u32[(guestMemoryBase + physical) >>> 2] = value;
            return;
        }
        this.u32[this.accessAddress(address, 4, true) >> 2] = value;
    }
	swc1(address: number, value: number) { this.f32[this.accessAddress(address, 4, true) >> 2] = value; }
	lb(address: number) { return this.s8[this.accessAddress(address, 1)]; }
	lbu(address: number) { return this.u8[this.accessAddress(address, 1)]; }
	lh(address: number) { return this.s16[this.accessAddress(address, 2) >> 1]; }
	lhu(address: number) { return this.u16[this.accessAddress(address, 2) >> 1]; }
	lw(address: number) {
        if (address >= Memory.MAIN_OFFSET && address < this.directRamEnd) return this.s32[(guestMemoryBase + address) >>> 2];
        if (address & 0x10000000) {
            const value = this.wordMmio?.readWord(address & 0x1ffffffc);
            if (value !== undefined) return value | 0;
        }
        return this.s32[this.accessAddress(address, 4) >> 2];
    }
	lwu(address: number) {
        if (address & 0x10000000) {
            const value = this.wordMmio?.readWord(address & 0x1ffffffc);
            if (value !== undefined) return value >>> 0;
        }
        return this.u32[this.accessAddress(address, 4) >> 2];
    }
	lwc1(address: number) { return this.f32[this.accessAddress(address, 4) >> 2]; }
	lw_2(address: number) {
        if (Memory.isVramAddress(address * 4)) return this.lwu(address * 4);
		return this.u32[(guestMemoryBase >>> 2) + address];
    }

	protected getBuffer(address: number):ArrayBufferLike { return this.buffer; }
	protected getOffsetInBuffer(address: number):number { return guestMemoryBase + (address & MASK); }

	availableAfterAddress(address: number): number {
		if (Memory.isVramAddress(address)) {
            const remaining = Memory.DEFAULT_FRAME_ADDRESS + Memory.VRAM_WINDOW_SIZE - (address & MASK);
            return Math.min(remaining, this.size - this.mapVramAddress(address));
        }
		return this.size - (address & MASK);
	}
}

class LowMemorySegment {
	size: number;
	low: number;
	high: number;
	s8: Int8Array;
	u8: Uint8Array;
	s16: Int16Array;
	u16: Uint16Array;
	s32: Int32Array;
	u32: Uint32Array;
	f32: Float32Array;

	constructor(public name: string, public offset: number, public buffer: ArrayBuffer) {
		this.size = buffer.byteLength;
		this.low = offset;
		this.high = this.low + this.size;
		this.s8 = new Int8Array(this.buffer);
		this.u8 = new Uint8Array(this.buffer);
		this.u16 = new Uint16Array(this.buffer);
		this.s16 = new Int16Array(this.buffer);
		this.s32 = new Int32Array(this.buffer);
		this.u32 = new Uint32Array(this.buffer);
		this.f32 = new Float32Array(this.buffer);
	}

	contains(address: number) {
		address &= MASK;
		return address >= this.low && address < this.high;
	}

	private fixAddress(address:number) { return (address & MASK) - this.offset; }

	sb(address: number, value: number) { this.u8[this.fixAddress(address) >> 0] = value; }
	sh(address: number, value: number) { this.u16[this.fixAddress(address) >> 1] = value; }
	sw(address: number, value: number) { this.u32[this.fixAddress(address) >> 2] = value; }
	swc1(address: number, value: number) { this.f32[this.fixAddress(address) >> 2] = value; }
	lb(address: number) { return this.s8[this.fixAddress(address) >> 0]; }
	lbu(address: number) { return this.u8[this.fixAddress(address) >> 0]; }
	lh(address: number) { return this.s16[this.fixAddress(address) >> 1]; }
	lhu(address: number) { return this.u16[this.fixAddress(address) >> 1]; }
	lw(address: number) { return this.s32[this.fixAddress(address) >> 2]; }
	lwu(address: number) { return this.u32[this.fixAddress(address) >> 2]; }
	lwc1(address: number) { return this.f32[this.fixAddress(address) >> 2]; }

	getBuffer(address: number):ArrayBuffer { return this.buffer; }
	getOffsetInBuffer(address: number):number { return this.fixAddress(address); }

	availableAfterAddress(address: number): number {
		return this.buffer.byteLength - this.fixAddress(address);
	}
}

class LowMemory extends Memory {
	private scratchpad: LowMemorySegment;
	private videomem: LowMemorySegment;
	private mainmem: LowMemorySegment;

	get mainRamSize() { return this.mainmem.size; }

	constructor(mainRamSize: number) {
		super();
		this.scratchpad = new LowMemorySegment('scatchpad', 0x00000000, new ArrayBuffer(Memory.SCRATCHPAD_OFFSET + Memory.SCRATCHPAD_SIZE));
		this.videomem = new LowMemorySegment('videomem', Memory.DEFAULT_FRAME_ADDRESS, new ArrayBuffer(Memory.EDRAM_SIZE));
		this.mainmem = new LowMemorySegment('mainmem', Memory.MAIN_OFFSET, new ArrayBuffer(mainRamSize));
	}

    reset(mainRamSize = this.mainRamSize) {
        this.clearVramWrites();
	    this.scratchpad.u8.fill(0)
        this.videomem.u8.fill(0)
        if (this.mainRamSize === mainRamSize) this.mainmem.u8.fill(0);
        else this.mainmem = new LowMemorySegment('mainmem', Memory.MAIN_OFFSET, new ArrayBuffer(mainRamSize));
        return this
    }

    getMemRange(address: number): LowMemorySegment | null {
		address &= MASK;
		if (address >= 0x08000000) {
			return this.mainmem;
		} else {
            if (this.mainmem.contains(address)) return this.mainmem;
            if (this.videomem.contains(address)) return this.videomem;
			if (this.scratchpad.contains(address)) return this.scratchpad;
			// 02203738
			printf("Unmapped: %08X", address);
			return null;
		}
	}

	sb(address: number, value: number) {
		const offset = this.accessAddress(address, 1, true);
		return this.getMemRange(offset)!.sb(offset, value);
	}
	sh(address: number, value: number) {
		const offset = this.accessAddress(address, 2, true);
		return this.getMemRange(offset)!.sh(offset, value);
	}
	sw(address: number, value: number) {
        if ((address & 0x10000000) && this.wordMmio?.writeWord(address & 0x1ffffffc, value)) return;
		const offset = this.accessAddress(address, 4, true);
		return this.getMemRange(offset)!.sw(offset, value);
	}
	swc1(address: number, value: number) {
		const offset = this.accessAddress(address, 4, true);
		return this.getMemRange(offset)!.swc1(offset, value);
	}
	lb(address: number) {
		const offset = this.accessAddress(address, 1);
		return this.getMemRange(offset)!.lb(offset);
	}
	lbu(address: number) {
		const offset = this.accessAddress(address, 1);
		return this.getMemRange(offset)!.lbu(offset);
	}
	lh(address: number) {
		const offset = this.accessAddress(address, 2);
		return this.getMemRange(offset)!.lh(offset);
	}
	lhu(address: number) {
		const offset = this.accessAddress(address, 2);
		return this.getMemRange(offset)!.lhu(offset);
	}
	lw(address: number) {
        if (address & 0x10000000) {
            const value = this.wordMmio?.readWord(address & 0x1ffffffc);
            if (value !== undefined) return value | 0;
        }
		const offset = this.accessAddress(address, 4);
		return this.getMemRange(offset)!.lw(offset);
	}
	lwu(address: number) {
        if (address & 0x10000000) {
            const value = this.wordMmio?.readWord(address & 0x1ffffffc);
            if (value !== undefined) return value >>> 0;
        }
		const offset = this.accessAddress(address, 4);
		return this.getMemRange(offset)!.lwu(offset);
	}
	lwc1(address: number) {
		const offset = this.accessAddress(address, 4);
		return this.getMemRange(offset)!.lwc1(offset);
	}
	lw_2(address4: number) { return this.lw(address4 * 4); }

	protected getBuffer(address: number):ArrayBuffer { return this.getMemRange(address)!.getBuffer(address); }
	protected getOffsetInBuffer(address: number):number { return this.getMemRange(address)!.getOffsetInBuffer(address); }

	availableAfterAddress(address: number): number {
		const physical = this.backingAddress(address);
        return this.getMemRange(physical)!.availableAfterAddress(physical);
	}
}

export class TestMemory extends FastMemory {
    constructor(size: number) {
        super(size);
    }
}

declare const process: any;
function isNodeJs() {
	return typeof process != 'undefined';
}

function allowBigAlloc() {
	try {
        const ab = new ArrayBuffer(0x0a000000 + 4);
        return true;
	} catch (e) {
		return false;
	}
}

function supportFastMemory() {
	//return !isNodeJs() && allowBigAlloc();
	//return !isNodeJs();
	return true;
}

export function create(mainRamSize = Memory.STANDARD_RAM_SIZE): Memory {
	if (supportFastMemory()) {
		return new FastMemory(Memory.MAIN_OFFSET + mainRamSize + 4);
	} else {
		return new LowMemory(mainRamSize);
	}
}

// Keep the host allocation and its padding out of the serializable PSP state.
const workerMemories = new WeakMap<Memory, WebAssembly.Memory>();
const guestLengths = new WeakMap<ArrayBufferLike, number>();
export function workerWasmMemory(memory: Memory) { return workerMemories.get(memory); }
export function savedBufferLength(buffer: ArrayBufferLike) { return guestLengths.get(buffer) ?? buffer.byteLength; }

// Keep GE ownership flags in the Wasm allocation beside the CPU scratch
// registers so compiled stores can check them without calling out to JS.
export function workerVramPages(memory: Memory) {
    const buffer: ArrayBufferLike | undefined = workerWasmMemory(memory)?.buffer;
    if (buffer && buffer instanceof SharedArrayBuffer) {
        return new Int32Array(buffer, savedBufferLength(buffer) + 4096, Memory.EDRAM_SIZE / Memory.VRAM_PAGE_SIZE);
    }
}

export function allocateWorkerRam(useWasm: boolean, mainRamSize = Memory.STANDARD_RAM_SIZE) {
    const bytes = guestMemoryBase + Memory.MAIN_OFFSET + mainRamSize + 4;
    if (useWasm && typeof WebAssembly !== 'undefined') {
        const pages = Math.ceil(bytes / 65536);
        try {
            const memory = new WebAssembly.Memory({initial: pages, maximum: pages, shared: true});
            if (memory.buffer instanceof SharedArrayBuffer) return memory;
        } catch {
            // Some browsers support shared buffers without shared Wasm memory.
        }
    }
    return new SharedArrayBuffer(bytes);
}

export function createSharedMemory(buffer?: SharedArrayBuffer | WebAssembly.Memory, mainRamSize = Memory.STANDARD_RAM_SIZE):
    {memory: Memory; buffer: SharedArrayBuffer} {
    const size = Memory.MAIN_OFFSET + mainRamSize + 4;
    const byteLength = guestMemoryBase + size;
    if (buffer && typeof WebAssembly !== 'undefined' && buffer instanceof WebAssembly.Memory) {
        const shared = buffer.buffer as ArrayBufferLike;
        if (!(shared instanceof SharedArrayBuffer) || shared.byteLength !== Math.ceil(byteLength / 65536) * 65536) {
            throw new RangeError('Unexpected shared Wasm guest memory.');
        }
        const memory = new FastMemory(size, shared);
        workerMemories.set(memory, buffer);
        guestLengths.set(shared, byteLength);
        return {memory, buffer: shared};
    }
    const shared = buffer ?? new SharedArrayBuffer(byteLength);
    if (!(shared instanceof SharedArrayBuffer) || shared.byteLength !== byteLength) throw new RangeError('Unexpected size for shared guest memory.');
    return {memory: new FastMemory(size, shared), buffer: shared};
}

let _instance: Memory | null = null;
export function getMemoryInstance() {
	if (_instance == null) _instance = create();
	return _instance;
}

export function getMemoryInstanceReset() {
    return getMemoryInstance().reset()
}
