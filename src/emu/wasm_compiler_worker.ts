import './global';
import {WasmRegionCompiler, type CompiledWasmModule, type WasmModuleBytes} from '../core/cpu/cpu_wasm_blocks';
import {wasmCompilerArtifactVersion} from './wasm_compiler_artifact_version';
import {wasmCompilerBuild, type WasmCompilerReply, type WasmCompilerRequest} from './wasm_compiler_client';
import {WasmResumeArtifacts} from './wasm_resume_artifacts';

let compiler: WasmRegionCompiler | undefined;
let signature: string | undefined;
const artifacts = new WasmResumeArtifacts(wasmCompilerArtifactVersion ?? wasmCompilerBuild);
const reply = (message: WasmCompilerReply) => self.postMessage(message);

self.addEventListener('message', async ({data}: MessageEvent<WasmCompilerRequest>) => {
    const {id, build, settings, regions, cancelled, lookupResume, cacheForResume} = data;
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
        const activeCompiler = compiler;
        let modules: CompiledWasmModule[] | undefined;
        // Only resume jobs look up stored artifacts. Demand jobs never wait for IndexedDB.
        const artifactKey = lookupResume && cancelled && artifacts.key(key, regions);
        if (artifactKey && cancelled) {
            const cached = artifacts.read(artifactKey, regions);
            if (cached) {
                const binaries = await cached;
                if (Atomics.load(cancelled, 0)) {
                    reply({id, build: wasmCompilerBuild, modules: []});
                    return;
                }
                if (binaries) {
                    try {
                        modules = await Promise.all(binaries.map(async ({bytes, entries}) =>
                            ({module: await WebAssembly.compile(bytes), entries})));
                    } catch { }
                }
            }
        }
        const emitted: WasmModuleBytes[] | undefined = !modules && (artifactKey || cacheForResume) ? [] : undefined;
        if (!modules) {
            modules = await activeCompiler.compile(regions, emitted && (binary => { emitted.push(binary); }), cancelled);
        }
        const obsolete = cancelled && Atomics.load(cancelled, 0);
        reply({id, build: wasmCompilerBuild, modules: obsolete ? [] : modules});
        if (emitted?.length && !obsolete) artifacts.remember(artifactKey || artifacts.key(key, regions), regions, emitted);
    } catch (error) {
        reply({id, error: error instanceof Error ? error.message : String(error)});
    }
});
