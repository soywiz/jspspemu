import type {CompiledWasmModule, CompileWasmRegions, WasmCompilerSettings, WasmCompileRegion} from '../core/cpu/cpu_wasm_blocks';

export interface WasmCompilerRequest {
    id: number;
    settings: WasmCompilerSettings;
    regions: WasmCompileRegion[];
}

export type WasmCompilerReply =
    {id: number; modules: CompiledWasmModule[]} |
    {id: number; error: string};

export function connectWasmCompiler(worker: Worker): CompileWasmRegions {
    const pending = new Map<number, {resolve: (modules: CompiledWasmModule[]) => void; reject: (error: Error) => void}>();
    let id = 0;
    let failure: Error | undefined;
    const fail = (error: Error) => {
        failure = error;
        worker.terminate();
        for (const {reject} of pending.values()) reject(error);
        pending.clear();
    };
    worker.onmessage = ({data}: MessageEvent<WasmCompilerReply>) => {
        if ('error' in data) {
            fail(new Error(data.error));
            return;
        }
        const request = pending.get(data.id);
        pending.delete(data.id);
        request?.resolve(data.modules);
    };
    worker.onerror = event => fail(new Error(event.message || 'The Wasm compiler worker could not start.'));
    worker.onmessageerror = () => fail(new Error('Could not receive the compiled Wasm modules.'));
    return (settings, regions) => new Promise<CompiledWasmModule[]>((resolve, reject) => {
        if (failure) {
            reject(failure);
            return;
        }
        const request: WasmCompilerRequest = {id: ++id, settings, regions};
        pending.set(id, {resolve, reject});
        // Keep the CPU's copy of the instruction words for cache invalidation.
        try { worker.postMessage(request); }
        catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
}
