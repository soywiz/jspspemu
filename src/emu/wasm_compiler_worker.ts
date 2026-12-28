import './global';
import {WasmRegionCompiler} from '../core/cpu/cpu_wasm_blocks';
import type {WasmCompilerReply, WasmCompilerRequest} from './wasm_compiler_client';

let compiler: WasmRegionCompiler | undefined;
let signature: string | undefined;
const reply = (message: WasmCompilerReply) => self.postMessage(message);

self.addEventListener('message', async ({data}: MessageEvent<WasmCompilerRequest>) => {
    const {id, settings, regions} = data;
    try {
        const key = JSON.stringify(settings);
        if (!compiler || key !== signature) {
            compiler = new WasmRegionCompiler(settings);
            signature = key;
        }
        reply({id, modules: await compiler.compile(regions)});
    } catch (error) {
        reply({id, error: error instanceof Error ? error.message : String(error)});
    }
});
