import type {CompiledWasmModule, CompileWasmRegions, WasmCompilerSettings, WasmCompileRegion} from '../core/cpu/cpu_wasm_blocks';

declare const PLAYER_BUILD: {revision: string; date: string};
export const wasmCompilerBuild = typeof PLAYER_BUILD === 'undefined' ? 'dev' : `${PLAYER_BUILD.revision}@${PLAYER_BUILD.date}`;

export interface WasmCompilerRequest {
    id: number;
    build: string;
    settings: WasmCompilerSettings;
    regions: WasmCompileRegion[];
}

export type WasmCompilerReply =
    {id: number; build: string; modules: CompiledWasmModule[]} |
    {id: number; error: string};

export function connectWasmCompiler(worker: Worker): CompileWasmRegions {
    const pending = new Map<number, {resolve: (modules: CompiledWasmModule[]) => void;
        reject: (error: Error) => void; optional: boolean}>();
    let id = 0;
    let failure: Error | undefined;
    const fail = (error: Error) => {
        if (failure) return;
        failure = error;
        worker.terminate();
        for (const {reject} of pending.values()) reject(error);
        pending.clear();
    };
    worker.onmessage = ({data}: MessageEvent<WasmCompilerReply>) => {
        const request = pending.get(data.id);
        if (!request) return;
        if ('error' in data) {
            const error = new Error(data.error);
            if (request.optional) {
                pending.delete(data.id);
                request.reject(error);
            } else fail(error);
            return;
        }
        if (data.build !== wasmCompilerBuild) {
            fail(new Error('The Wasm compiler worker does not match the emulator build.'));
            return;
        }
        pending.delete(data.id);
        request.resolve(data.modules);
    };
    worker.onerror = event => fail(new Error(event.message || 'The Wasm compiler worker could not start.'));
    worker.onmessageerror = () => fail(new Error('Could not receive the compiled Wasm modules.'));
    return (settings, regions, optional = false) => new Promise<CompiledWasmModule[]>((resolve, reject) => {
        if (failure) {
            reject(failure);
            return;
        }
        const request: WasmCompilerRequest = {id: ++id, build: wasmCompilerBuild, settings, regions};
        pending.set(id, {resolve, reject, optional});
        // Keep the CPU's copy of the instruction words for cache invalidation.
        try { worker.postMessage(request); }
        catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
}
