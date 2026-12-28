import './global';
import {WasmRegionCompiler} from '../core/cpu/cpu_wasm_blocks';
import {wasmCompilerBuild, type WasmCompilerReply, type WasmCompilerRequest} from './wasm_compiler_client';

let compiler: WasmRegionCompiler | undefined;
let signature: string | undefined;
const reply = (message: WasmCompilerReply) => self.postMessage(message);

self.addEventListener('message', async ({data}: MessageEvent<WasmCompilerRequest>) => {
    const {id, build, settings, regions} = data;
    try {
        if (build !== wasmCompilerBuild) throw new Error('The Wasm compiler worker does not match the emulator build.');
        const key = JSON.stringify(settings);
        if (!compiler || key !== signature) {
            compiler = new WasmRegionCompiler(settings);
            signature = key;
        }
        reply({id, build: wasmCompilerBuild, modules: await compiler.compile(regions)});
    } catch (error) {
        reply({id, error: error instanceof Error ? error.message : String(error)});
    }
});
