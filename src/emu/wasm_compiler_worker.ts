import './global';
import {WasmRegionCompiler} from '../core/cpu/cpu_wasm_blocks';
import {wasmCompilerBuild, type WasmCompilerReply, type WasmCompilerRequest} from './wasm_compiler_client';

let compiler: WasmRegionCompiler | undefined;
let signature: string | undefined;
const reply = (message: WasmCompilerReply) => self.postMessage(message);

self.addEventListener('message', async ({data}: MessageEvent<WasmCompilerRequest>) => {
    const {id, build, settings, regions, cancelled} = data;
    try {
        if (build !== wasmCompilerBuild) throw new Error('The Wasm compiler worker does not match the emulator build.');
        if (cancelled && Atomics.load(cancelled, 0)) {
            reply({id, build: wasmCompilerBuild, modules: []});
            return;
        }
        const key = JSON.stringify(settings);
        if (!compiler || key !== signature) {
            compiler = new WasmRegionCompiler(settings);
            signature = key;
        }
        const modules = await compiler.compile(regions);
        reply({id, build: wasmCompilerBuild, modules: cancelled && Atomics.load(cancelled, 0) ? [] : modules});
    } catch (error) {
        reply({id, error: error instanceof Error ? error.message : String(error)});
    }
});
