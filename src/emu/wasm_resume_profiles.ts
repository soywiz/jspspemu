import {FunctionGenerator, type InstructionCache} from '../core/cpu/cpu_core';
import {wasmRegionsPerRequest, type WasmCompileRegion} from '../core/cpu/cpu_wasm_blocks';
import type {PspDisplay} from '../core/display';
import {Memory} from '../core/memory';
import {indexedDbOpenAsync, type MyStorage} from '../hle/vfs/indexeddb';

const maxProfiles = 8;
const maxBatches = 256;
const maxWords = 256 * 1024;
const profileOrderKey = 'recent';
let database: Promise<MyStorage> | undefined;

function open() {
    return database ??= indexedDbOpenAsync('psp_wasm_resume', 3, ['items']).catch(error => {
        database = undefined;
        throw error;
    });
}

function validate(batches: unknown): WasmCompileRegion[][] | undefined {
    if (!Array.isArray(batches) || batches.length > maxBatches) return;
    let words = 0;
    for (const batch of batches) {
        if (!Array.isArray(batch) || !batch.length || batch.length > wasmRegionsPerRequest) return;
        for (const region of batch) {
            if (!region || !Number.isInteger(region.start) || region.start < Memory.MAIN_OFFSET || (region.start & 3) ||
                !(region.words instanceof Int32Array) || !region.words.length || region.words.length > FunctionGenerator.maxInstructions ||
                !Array.isArray(region.entries) || !region.entries.length || region.entries.length > region.words.length) return;
            const end = region.start + region.words.length * 4;
            let previous = region.start - 4;
            for (const pc of region.entries) {
                if (!Number.isInteger(pc) || (pc & 3) || pc <= previous || pc >= end) return;
                previous = pc;
            }
            words += region.words.length;
            if (words > maxWords) return;
        }
    }
    return batches;
}

export async function readWasmResumeProfile(key: string) {
    try { return validate(await (await open()).getAsync(key)); }
    catch { return undefined; }
}

function extendProfile(previous: WasmCompileRegion[][], batches: WasmCompileRegion[][]) {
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
        if (profile.length >= maxBatches) break;
        const size = batch.reduce((sum, region) => sum + region.words.length, 0);
        if (words + size > maxWords) continue;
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

async function write(key: string, batches: WasmCompileRegion[][], signal?: AbortSignal) {
    try {
        const storage = await open();
        if (signal?.aborted) return;
        await storage.updateAsync<WasmCompileRegion[][] | undefined>(key, value => {
            if (signal?.aborted) return value;
            const previous = validate(value);
            return previous ? extendProfile(previous, batches) : batches;
        });
        if (signal?.aborted) return;
        let removed: string[] = [];
        await storage.updateAsync<string[]>(profileOrderKey, previous => {
            const recent = [key, ...(Array.isArray(previous) ? previous : []).filter(item =>
                typeof item === 'string' && item !== key && item !== profileOrderKey)];
            removed = recent.splice(maxProfiles);
            return recent;
        });
        if (removed.length) await storage.replaceAsync([], removed);
    } catch {
        // The performance cache is optional even when the save uses storage.
    }
}

export async function clearWasmResumeProfile(key: string) {
    try { await (await open()).deleteAsync(key); }
    catch { }
}

export async function replaceWasmResumeProfile(key: string, capture?: Promise<WasmCompileRegion[][]>, signal?: AbortSignal) {
    await clearWasmResumeProfile(key);
    const batches = await capture;
    if (batches?.length && !signal?.aborted) await write(key, batches, signal);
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
            resolve(batches);
        };
        const vblank = display.vblank.add(frame => {
            if (frame >= boundary) finish();
        });
        signal.addEventListener('abort', finish, {once: true});
    });
}

export function captureWasmResumeProfile(key: string, cache: InstructionCache, display: PspDisplay,
                                         signal: AbortSignal) {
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
        if (!signal.aborted && count >= 64) void write(key, batches, signal);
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
    const vblank = display.vblank.add(frame => {
        if (frame >= boundary) finish();
    });
    blocks.onDemandRegions = capture;
    signal.addEventListener('abort', stop, {once: true});
}
