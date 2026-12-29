import {AllegrexCacheTag} from './cpu_cache_tag';

export const instructionCacheLineSize = 64;
export const instructionCacheSize = 16 * 1024;
export const instructionCacheTagsOffset = 1536;

const sets = instructionCacheSize / instructionCacheLineSize / 2;
const lineMask = ~(instructionCacheLineSize - 1);
const locked = 1;

// Store the hardware tags in the saved RAM prefix alongside the data cache.
// The contents of the native code cache can then be discarded on restore.
export class CpuInstructionCache {
    private readonly tags: Uint32Array;
    private readonly recent: Uint8Array;
    private readonly tracking: Uint8Array;

    constructor(buffer: ArrayBufferLike, offset: number) {
        this.tags = new Uint32Array(buffer, offset, sets * 2);
        this.recent = new Uint8Array(buffer, offset + this.tags.byteLength, sets);
        this.tracking = new Uint8Array(buffer, offset + this.tags.byteLength + this.recent.byteLength, 1);
    }

    get observed() { return this.tracking[0] !== 0; }
    observe() { this.tracking[0] = 1; }

    private set(address: number) { return (address >>> 6) & (sets - 1); }

    private find(line: number, first: number) {
        if ((this.tags[first] & lineMask) === line) return first;
        return (this.tags[first + 1] & lineMask) === line ? first + 1 : -1;
    }

    hasLine(address: number) {
        const line = address & lineMask;
        return line !== 0 && this.find(line, this.set(line) * 2) >= 0;
    }

    readTag(address: number, way: number) {
        const line = this.tags[this.set(address) * 2 + way];
        return line ? (line >>> 13) | AllegrexCacheTag.Valid : 0;
    }

    fill(address: number, lock = false) {
        const line = address & lineMask;
        if (!line) return;
        const set = this.set(line), first = set * 2;
        let way = this.find(line, first);
        if (way < 0) {
            if (!this.tags[first]) way = first;
            else if (!this.tags[first + 1]) way = first + 1;
            else {
                way = first + (this.recent[set] ^ 1);
                if (this.tags[way] & locked) way ^= 1;
                if (this.tags[way] & locked) return;
            }
            this.tags[way] = line;
        }
        if (lock) this.tags[way] |= locked;
        this.recent[set] = way & 1;
    }

    invalidateLine(address: number) {
        const line = address & lineMask;
        const way = this.find(line, this.set(line) * 2);
        if (way >= 0) this.tags[way] = 0;
    }

    invalidateIndex(address: number) {
        const way = this.indexWay(address);
        const line = this.tags[way] & lineMask;
        this.tags[way] = 0;
        return line;
    }

    private indexWay(address: number) {
        const set = this.set(address), first = set * 2;
        const oldest = first + (this.recent[set] ^ 1);
        return this.tags[oldest] ? oldest : oldest ^ 1;
    }

    unlockIndex(address: number) {
        this.tags[this.indexWay(address)] &= ~locked;
    }

    invalidateRange(address: number, size: number) {
        if (size <= 0) return;
        const first = (address & lineMask) >>> 0, end = (address >>> 0) + size;
        const wrappedEnd = end - 0x100000000;
        for (let way = 0; way < this.tags.length; way++) {
            const line = (this.tags[way] & lineMask) >>> 0;
            if ((line >= first && line < end) || line < wrappedEnd) this.tags[way] = 0;
        }
    }

    invalidateAll() {
        this.tags.fill(0);
        this.recent.fill(0);
    }
}
