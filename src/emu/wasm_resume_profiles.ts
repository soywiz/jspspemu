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

async function write(key: string, batches: WasmCompileRegion[][]) {
    try {
        const storage = await open();
        const words = (profile: WasmCompileRegion[][]) => profile.reduce((total, batch) =>
            total + batch.reduce((sum, region) => sum + region.words.length, 0), 0);
        await storage.updateAsync<WasmCompileRegion[][]>(key, value => {
            const previous = validate(value);
            // After a cache hit, we only observe the remaining demand misses.
            return previous && words(previous) >= words(batches) ? previous : batches;
        });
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
        if (!signal.aborted && count >= 64) void write(key, batches);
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
