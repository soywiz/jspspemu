import {FunctionGenerator, type InstructionCache} from '../core/cpu/cpu_core';
import {wasmRegionsPerRequest, type WasmBlockCache, type WasmCompileRegion} from '../core/cpu/cpu_wasm_blocks';
import type {PspDisplay} from '../core/display';
import {Memory} from '../core/memory';
import {indexedDbOpenAsync, type MyStorage} from '../hle/vfs/indexeddb';

const maxProfiles = 8;
const maxBootProfiles = 4;
const maxPortableProfiles = 4;
const maxRelatedPortableBatches = 96;
const maxBatches = 256;
const maxWords = 256 * 1024;
const maxPortableResumeWords = 192 * 1024;
const maxFollowupBatches = 128;
const maxFollowupWords = 64 * 1024;
const followupBoundaries = [32, 96, 160, 240];
const bootFollowupBoundaries = [8, ...followupBoundaries];
const followupLead = 24;
const followupBatchesPerVblank = 8;
const minFollowupRegions = 192;
const profileOrderKey = 'recent';
const bootProfileOrderKey = 'recent-boot';
const portableProfileOrderKey = 'recent-snapshot';
const bootProfilePrefix = 'boot:';
const portableWasmResumePrefix = 'snapshot:';
let database: Promise<MyStorage> | undefined;

export function portableWasmResumeGamePrefix(game: string) { return `${portableWasmResumePrefix}${game}:`; }

function open() {
    return database ??= indexedDbOpenAsync('psp_wasm_resume', 3, ['items']).catch(error => {
        database = undefined;
        throw error;
    });
}

function validate(batches: unknown, batchLimit = maxBatches, wordLimit = maxWords): WasmCompileRegion[][] | undefined {
    if (!Array.isArray(batches) || batches.length > batchLimit) return;
    let words = 0;
    for (const batch of batches) {
        if (!Array.isArray(batch) || !batch.length || batch.length > wasmRegionsPerRequest) return;
        for (const region of batch) {
            if (!region || region.start !== (region.start >>> 0) || (region.start & Memory.MASK) < Memory.MAIN_OFFSET || (region.start & 3) ||
                !(region.words instanceof Int32Array) || !region.words.length || region.words.length > FunctionGenerator.maxInstructions ||
                !Array.isArray(region.entries) || !region.entries.length || region.entries.length > region.words.length) return;
            const end = region.start + region.words.length * 4;
            let previous = region.start - 4;
            for (const pc of region.entries) {
                if (pc !== (pc >>> 0) || (pc & 3) || pc <= previous || pc >= end) return;
                previous = pc;
            }
            words += region.words.length;
            if (words > wordLimit) return;
        }
    }
    return batches;
}

// Preserve complete batches so the reader can reuse the same compiler artifacts.
export function packWasmResumeProfile(batches: readonly WasmCompileRegion[][]) {
    let size = 1, count = 0;
    for (const batch of batches) {
        const words = 1 + batch.reduce((total, {words, entries}) => total + 3 + words.length + entries.length, 0);
        if (size + words > maxPortableResumeWords) break;
        size += words;
        count++;
    }
    if (!count) return;
    const packed = new Int32Array(size);
    packed[0] = count;
    let position = 1;
    for (const batch of batches.slice(0, count)) {
        packed[position++] = batch.length;
        for (const {start, words, entries} of batch) {
            packed[position++] = start;
            packed[position++] = words.length;
            packed[position++] = entries.length;
            packed.set(words, position);
            position += words.length;
            packed.set(entries, position);
            position += entries.length;
        }
    }
    return packed.buffer;
}

export function unpackWasmResumeProfile(data: ArrayBuffer, offset: number, size: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size <= 0 || size % 4 ||
        size > maxPortableResumeWords * 4 || offset + size > data.byteLength) return;
    // The state metadata can leave the binary data at an unaligned file offset.
    const packed = new Int32Array(data.slice(offset, offset + size));
    const count = packed[0];
    if (count < 1 || count > maxBatches) return;
    const batches: WasmCompileRegion[][] = [];
    let position = 1;
    for (let index = 0; index < count; index++) {
        if (position >= packed.length) return;
        const regions = packed[position++];
        if (regions < 1 || regions > wasmRegionsPerRequest) return;
        const batch: WasmCompileRegion[] = [];
        for (let region = 0; region < regions; region++) {
            if (position + 3 > packed.length) return;
            const start = packed[position++] >>> 0, words = packed[position++], entries = packed[position++];
            if (words < 1 || words > FunctionGenerator.maxInstructions || entries < 1 || entries > words ||
                position + words + entries > packed.length) return;
            const code = packed.subarray(position, position + words);
            position += words;
            batch.push({start, words: code, entries: Array.from(packed.subarray(position, position + entries), pc => pc >>> 0)});
            position += entries;
        }
        batches.push(batch);
    }
    if (position === packed.length) return validate(batches);
}

export async function readWasmResumeProfile(key: string) {
    try { return validate(await (await open()).getAsync(key)); }
    catch { return undefined; }
}

export async function readPortableWasmResumeProfile(key: string, game: string) {
    try {
        const storage = await open();
        const current = storage.getAsync(key);
        const recent = storage.getAsync(portableProfileOrderKey).catch(() => undefined);
        const exact = validate(await current);
        if (exact?.length) return {batches: exact, exact: true};

        // A nearby save can share gameplay code with a snapshot that has no
        // profile yet. Installation still checks the restored instruction words.
        const prefix = portableWasmResumeGamePrefix(game);
        const keys = await recent;
        if (!Array.isArray(keys)) return;
        for (const candidate of keys.slice(0, maxPortableProfiles)) {
            if (typeof candidate !== 'string' || candidate === key || !candidate.startsWith(prefix)) continue;
            const batches = validate(await storage.getAsync(candidate));
            if (batches?.length) return {batches: batches.slice(0, maxRelatedPortableBatches), exact: false};
        }
    } catch { }
}

function extendProfile(previous: WasmCompileRegion[][], batches: WasmCompileRegion[][], batchLimit: number, wordLimit: number) {
    let words = 0;
    const byStart = new Map<number, WasmCompileRegion[]>();
    const retain = (batch: WasmCompileRegion[]) => {
        for (const region of batch) {
            let regions = byStart.get(region.start);
            if (!regions) byStart.set(region.start, regions = []);
            regions.push(region);
            words += region.words.length;
        }
    };
    const profile = previous.slice();
    for (const batch of previous) retain(batch);
    for (const batch of batches) {
        if (profile.length >= batchLimit) break;
        const size = batch.reduce((sum, region) => sum + region.words.length, 0);
        if (words + size > wordLimit) continue;
        const covered = batch.every(region => byStart.get(region.start)?.some(old =>
            old.words.length === region.words.length &&
            old.words.every((word, index) => word === region.words[index]) &&
            region.entries.every(pc => old.entries.includes(pc))));
        if (covered) continue;
        // Keep the original groups so the compiler can reuse their stored artifacts.
        profile.push(batch);
        retain(batch);
    }
    return profile;
}

export function mergePortableWasmResumeProfile(embedded?: WasmCompileRegion[][], learned?: WasmCompileRegion[][]) {
    return embedded && learned ? extendProfile(embedded, learned, maxBatches, maxWords) : embedded ?? learned;
}

function followupKey(key: string, start: number) { return `${key}/followup/${start}`; }

function followupBounds(key: string) {
    return key.startsWith(bootProfilePrefix) ? bootFollowupBoundaries : followupBoundaries;
}

function profileKeys(key: string) {
    if (key.startsWith(portableWasmResumePrefix)) return [key];
    return [key, ...followupBounds(key).slice(0, -1).map(start => followupKey(key, start))];
}

export async function readWasmFollowupProfile(key: string, start: number) {
    try { return validate(await (await open()).getAsync(followupKey(key, start)), maxFollowupBatches, maxFollowupWords); }
    catch { return undefined; }
}

async function write(key: string, batches: WasmCompileRegion[][], signal?: AbortSignal, start?: number, prioritize = false) {
    try {
        const storage = await open();
        if (signal?.aborted) return;
        const batchLimit = start === undefined ? maxBatches : maxFollowupBatches;
        const wordLimit = start === undefined ? maxWords : maxFollowupWords;
        await storage.updateAsync<WasmCompileRegion[][] | undefined>(start === undefined ? key : followupKey(key, start), value => {
            if (signal?.aborted) return value;
            const previous = validate(value, batchLimit, wordLimit);
            if (!previous) return batches;
            return prioritize ? extendProfile(batches, previous, batchLimit, wordLimit) :
                extendProfile(previous, batches, batchLimit, wordLimit);
        });
        if (signal?.aborted) return;
        let removed: string[] = [];
        const [orderKey, limit] = key.startsWith(bootProfilePrefix) ? [bootProfileOrderKey, maxBootProfiles] :
            key.startsWith(portableWasmResumePrefix) ? [portableProfileOrderKey, maxPortableProfiles] : [profileOrderKey, maxProfiles];
        await storage.updateAsync<string[]>(orderKey, previous => {
            const recent = [key, ...(Array.isArray(previous) ? previous : []).filter(item =>
                typeof item === 'string' && item !== key && item !== orderKey)];
            removed = recent.splice(limit);
            return recent;
        });
        if (removed.length) await storage.replaceAsync([], removed.flatMap(profileKeys));
    } catch {
        // The performance cache is optional even when the save uses storage.
    }
}

export async function clearWasmResumeProfile(key: string) {
    try { await (await open()).replaceAsync([], profileKeys(key)); }
    catch { }
}

export async function replaceWasmResumeProfile(key: string, capture?: WasmCompileRegion[][] | Promise<WasmCompileRegion[][]>, signal?: AbortSignal,
                                               afterSave?: Promise<WasmCompileRegion[][]>) {
    await clearWasmResumeProfile(key);
    const batches = await capture;
    if (batches?.length && !signal?.aborted) await write(key, batches, signal);
    // The recent history is useful even if the following VBlanks never arrive.
    void afterSave?.then(next => {
        if (next.length && !signal?.aborted) return write(key, next, signal, undefined, true);
    }, () => undefined);
}

function savedResumeBatches(cache: InstructionCache, blocks: WasmBlockCache, regions: Iterable<number>) {
    const batches: WasmCompileRegion[][] = [];
    let batch: WasmCompileRegion[] = [], words = 0;
    for (const start of regions) {
        const region = cache.getWasmResumeRegion(start, blocks);
        if (!region) continue;
        words += region.words.length;
        if (words > maxWords) break;
        batch.push(region);
        if (batch.length < wasmRegionsPerRequest) continue;
        batches.push(batch);
        batch = [];
        if (batches.length === maxBatches) break;
    }
    if (batch.length) batches.push(batch);
    return batches;
}

export function captureRecentWasmResumeProfile(cache: InstructionCache) {
    const blocks = cache.blocks;
    if (blocks?.usesCompilerWorker) return savedResumeBatches(cache, blocks, blocks.recentRegionStarts());
}

export function captureSavedWasmResumeProfile(cache: InstructionCache, display: PspDisplay, signal: AbortSignal) {
    const blocks = cache.blocks;
    if (!blocks?.usesCompilerWorker || signal.aborted) return;
    const regions = new Set<number>();
    blocks.resumeRegionCapture = regions;
    const boundary = display.vblankCount + 12;
    return new Promise<WasmCompileRegion[][]>(resolve => {
        const finish = () => {
            if (blocks.resumeRegionCapture === regions) blocks.resumeRegionCapture = undefined;
            vblank.cancel();
            signal.removeEventListener('abort', finish);
            if (signal.aborted) return resolve([]);
            resolve(savedResumeBatches(cache, blocks, regions));
        };
        const vblank = display.observeHostVblank(frame => {
            if (frame >= boundary) finish();
        });
        signal.addEventListener('abort', finish, {once: true});
    });
}

export function captureWasmResumeProfile(key: string, cache: InstructionCache, display: PspDisplay,
                                         signal: AbortSignal, seed?: WasmCompileRegion[][]) {
    const blocks = cache.blocks;
    if (!blocks?.usesCompilerWorker || signal.aborted) return;
    const batches: WasmCompileRegion[][] = [];
    let words = 0, count = 0;
    const boundary = display.vblankCount + 3;
    const stop = () => {
        if (blocks.onDemandRegions === capture) blocks.onDemandRegions = undefined;
        vblank.cancel();
        signal.removeEventListener('abort', stop);
    };
    const finish = () => {
        stop();
        // A warm replay has few unexplored regions. Keep its useful profile.
        if (!signal.aborted && count >= 64) {
            // Blocks installed by the seed do not appear in demand capture.
            // Retain their batches so a reopened snapshot can still warm them.
            const profile = seed ? extendProfile(batches, seed, maxBatches, maxWords) : batches;
            void write(key, profile, signal);
        }
    };
    const capture = (batch: WasmCompileRegion[]) => {
        const size = batch.reduce((sum, region) => sum + region.words.length, 0);
        if (words + size > maxWords || batches.length === maxBatches) {
            finish();
            return false;
        }
        words += size;
        count += batch.length;
        batches.push(batch);
        return true;
    };
    const vblank = display.observeHostVblank(frame => {
        if (frame >= boundary) finish();
    });
    blocks.onDemandRegions = capture;
    signal.addEventListener('abort', stop, {once: true});
}

export function captureWasmFollowup(key: string, cache: InstructionCache, display: PspDisplay,
                                    signal: AbortSignal) {
    const blocks = cache.blocks;
    if (!blocks?.usesCompilerWorker || signal.aborted) return;
    const startedAt = display.vblankCount;
    // Bound each interval separately so early code does not fill the entire profile.
    const boundaries = followupBounds(key);
    for (let index = 0; index < boundaries.length - 1; index++) {
        const start = boundaries[index], end = boundaries[index + 1];
        const batches: WasmCompileRegion[][] = [];
        let words = 0, count = 0;
        let prefetch: WasmCompileRegion[][] | undefined;
        let nextBatch = 0;
        const stop = () => {
            prefetch = undefined;
            if (blocks.onDemandRegions === capture) blocks.onDemandRegions = undefined;
            vblank.cancel();
            signal.removeEventListener('abort', stop);
        };
        const capture = (batch: WasmCompileRegion[]) => {
            if (batches.length === maxFollowupBatches) return false;
            const size = batch.reduce((sum, region) => sum + region.words.length, 0);
            if (words + size > maxFollowupWords) return false;
            words += size;
            count += batch.length;
            batches.push(batch);
            return true;
        };
        const vblank = display.observeHostVblank(frame => {
            const age = frame - startedAt;
            if (cache.blocks !== blocks) return stop();
            if (age >= end) {
                stop();
                // A few misses during a warm replay do not merit another profile write.
                if (count >= minFollowupRegions) void write(key, batches, signal, start);
                return;
            }
            if (prefetch && age >= start - followupLead) {
                const next = prefetch.slice(nextBatch, nextBatch + followupBatchesPerVblank);
                nextBatch += next.length;
                if (nextBatch === prefetch.length) prefetch = undefined;
                cache.prepareWasmResume(next, signal)?.();
            }
            if (age >= start && blocks.onDemandRegions === undefined) blocks.onDemandRegions = capture;
        });
        signal.addEventListener('abort', stop, {once: true});
        void readWasmFollowupProfile(key, start).then(batches => {
            if (!signal.aborted && batches?.length && cache.blocks === blocks && display.vblankCount - startedAt < end) {
                prefetch = batches;
            }
        });
    }
}

// Executable boots use the same local artifacts and live code validation as restores.
export function prepareWasmBootProfile(game: string, cache: InstructionCache, display: PspDisplay, signal: AbortSignal) {
    if (signal.aborted) return;
    const blocks = cache.prepareWasmBlocks();
    if (!blocks?.usesCompilerWorker) return;
    const key = bootProfilePrefix + game;
    void readWasmResumeProfile(key).then(batches => {
        if (batches?.length && !signal.aborted && cache.blocks === blocks) cache.prepareWasmResume(batches, signal)?.();
    }).catch(() => undefined);
    captureWasmResumeProfile(key, cache, display, signal);
    captureWasmFollowup(key, cache, display, signal);
}
