import {AllegrexCacheTag} from './cpu_cache_tag';

export const dataCacheLineSize = 64;
export const dataCacheSets = 128;
export const dataCacheTagsOffset = 256;
export const dataCacheRecentOffset = dataCacheTagsOffset + dataCacheSets * 8;
export const dataCacheShadowOffset = 4096;
export const dataCacheDirty = 2;

const shadowed = 1;
// Retain the segment of the guest address that filled the physical line.
const segmentMask = 0xf << 2;
const lineMask = ~(dataCacheLineSize - 1);

export const enum DataCacheOperation { Invalidate, Writeback, WritebackInvalidate }

export class CpuDataCache {
    private readonly tags: Uint32Array;
    private readonly recent: Uint8Array;

    constructor(private readonly bytes: Uint8Array, private readonly ramBase: number) {
        this.tags = new Uint32Array(bytes.buffer, dataCacheTagsOffset, dataCacheSets * 2);
        this.recent = new Uint8Array(bytes.buffer, dataCacheRecentOffset, dataCacheSets);
    }

    address(physical: number, uncached: boolean, writing: boolean, guestAddress = physical) {
        const line = physical & lineMask;
        const set = (line >>> 6) & (dataCacheSets - 1);
        const first = set * 2;
        if (!uncached) {
            const recentSlot = first + this.recent[set];
            const tag = this.tags[recentSlot];
            if ((tag & lineMask) === line) {
                // Sequential accesses often stay in this way for the entire cache line.
                if (writing && !(tag & dataCacheDirty)) this.markDirty(recentSlot, line);
                return this.ramBase + physical;
            }
        }
        let slot = this.find(line, first);
        if (uncached) {
            if (slot < 0) return this.ramBase + physical;
            if (writing) this.preserve(slot, line);
            if (this.tags[slot] & shadowed) return this.shadowAddress(slot) + (physical - line);
            return this.ramBase + physical;
        }
        if (slot < 0) {
            slot = first + (this.tags[first] ? (this.tags[first + 1] ? this.recent[set] ^ 1 : 1) : 0);
            this.maintain(slot, DataCacheOperation.WritebackInvalidate);
            this.tags[slot] = line | ((guestAddress >>> 28) << 2);
        }
        this.recent[set] = slot & 1;
        if (writing && !(this.tags[slot] & dataCacheDirty)) this.markDirty(slot, line);
        return this.ramBase + physical;
    }

    apply(operation: DataCacheOperation, from: number, size: number) {
        if (size <= 0) return;
        const first = from & lineMask;
        const end = from + size;
        for (let slot = 0; slot < this.tags.length; slot++) {
            const line = this.tags[slot] & lineMask;
            if (line && line >= first && line < end) this.maintain(slot, operation);
        }
    }

    applyLine(operation: DataCacheOperation, physical: number) {
        const line = physical & lineMask;
        const set = (line >>> 6) & (dataCacheSets - 1);
        const slot = this.find(line, set * 2);
        if (slot >= 0) this.maintain(slot, operation);
    }

    hasLine(physical: number) {
        const line = physical & lineMask;
        const set = (line >>> 6) & (dataCacheSets - 1);
        return line !== 0 && this.find(line, set * 2) >= 0;
    }

    readTag(address: number, way: number) {
        const set = (address >>> 6) & (dataCacheSets - 1);
        const tag = this.tags[set * 2 + way];
        if (!tag) return 0;
        return (tag >>> 13) | ((tag & segmentMask) << 13) | AllegrexCacheTag.Valid |
            ((tag & dataCacheDirty) ? AllegrexCacheTag.Dirty : 0);
    }

    probeRange(address: number, size: number) {
        if (!size) return 0;
        const first = address & lineMask;
        const last = (address + size - 1) | (dataCacheLineSize - 1);
        for (const tag of this.tags) {
            if (!tag) continue;
            const line = (tag & lineMask) | ((tag & segmentMask) << 26);
            // The firmware scans each set in way order and returns on the first decisive tag.
            if (((last - line) | (line - first)) < 0) return 0;
            if (tag & dataCacheDirty) return 2;
        }
        return 1;
    }

    readBusAddress(physical: number) {
        const line = physical & lineMask;
        const first = ((line >>> 6) & (dataCacheSets - 1)) * 2;
        const backingTag = line | shadowed;
        const backingMask = lineMask | shadowed;
        // A read from the GE does not fill the cache or change its replacement state.
        if ((this.tags[first] & backingMask) === backingTag) return this.shadowAddress(first) + (physical - line);
        if ((this.tags[first + 1] & backingMask) === backingTag) return this.shadowAddress(first + 1) + (physical - line);
        return this.ramBase + physical;
    }

    readBusBytes(physical: number, bytes: Uint8Array): Uint8Array {
        if (!bytes.length) return bytes;
        const end = physical + bytes.length;
        const firstLine = physical >>> 6;
        const sets = Math.min(dataCacheSets, ((end - 1) >>> 6) - firstLine + 1);
        let result = bytes;
        for (let slotOffset = 0; slotOffset < sets * 2; slotOffset++) {
            const slot = (firstLine * 2 + slotOffset) & (this.tags.length - 1);
            const tag = this.tags[slot];
            if (!(tag & shadowed)) continue;
            const line = tag & lineMask;
            const from = Math.max(line, physical);
            const to = Math.min(line + dataCacheLineSize, end);
            if (from >= to) continue;
            if (result === bytes) result = bytes.slice();
            const shadow = this.shadowAddress(slot) + (from - line);
            result.set(this.bytes.subarray(shadow, shadow + (to - from)), from - physical);
        }
        return result;
    }

    private find(line: number, first: number) {
        if ((this.tags[first] & lineMask) === line) return first;
        return (this.tags[first + 1] & lineMask) === line ? first + 1 : -1;
    }

    private shadowAddress(slot: number) { return dataCacheShadowOffset + slot * dataCacheLineSize; }

    private markDirty(slot: number, line: number) {
        this.preserve(slot, line);
        this.tags[slot] |= dataCacheDirty;
    }

    private preserve(slot: number, line: number) {
        if (this.tags[slot] & shadowed) return;
        // The main RAM view remains coherent with HLE. Keep the backing bytes for the CPU's uncached alias.
        const start = this.ramBase + line;
        this.bytes.copyWithin(this.shadowAddress(slot), start, start + dataCacheLineSize);
        this.tags[slot] |= shadowed;
    }

    private maintain(slot: number, operation: DataCacheOperation) {
        const tag = this.tags[slot];
        const line = tag & lineMask;
        const dirty = (tag & dataCacheDirty) !== 0;
        if (operation === DataCacheOperation.Writeback) {
            if (dirty) this.tags[slot] = tag & ~(shadowed | dataCacheDirty);
            return;
        }
        if ((tag & shadowed) && (!dirty || operation === DataCacheOperation.Invalidate)) {
            const start = this.shadowAddress(slot);
            this.bytes.copyWithin(this.ramBase + line, start, start + dataCacheLineSize);
        }
        this.tags[slot] = 0;
    }
}
