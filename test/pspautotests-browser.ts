import "../src/emu/global";
import {CpuBackend} from "../src/core/cpu/cpu_core";
import {OptimizedDrawBufferTransfer} from "../src/core/gpu/gpu_vertex";
import {WebGlPspDrawDriver} from "../src/core/gpu/webgl/webgl_driver";
import {Emulator} from "../src/emu/emulator";
import {browserPspAutotests} from "./pspautotests-enabled";
import {pspViewportHeight, pspViewportWidth, runPspAutotest} from "./pspautotest-runner";

function createRenderer(emulator: Emulator) {
    const canvas = document.createElement('canvas');
    canvas.width = pspViewportWidth;
    canvas.height = pspViewportHeight;
    // The draw driver reuses this context. Keep completed frames available until the guest captures them.
    const gl = canvas.getContext('webgl2', {alpha: false, depth: true, stencil: true, antialias: false, preserveDrawingBuffer: true});
    if (!gl) throw new Error('The browser autotests require WebGL 2');

    const driver = new WebGlPspDrawDriver(canvas, emulator.gpuStats);
    driver.register(emulator.memory);
    emulator.onDrawBatches.add((data, batches) => {
        driver.invalidatedMemoryAll();
        driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(data, batches));
        emulator.gpu.sync();
    });

    return {
        capture() {
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return pixels;
        },
        dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
    };
}

async function run() {
    const config: {cases: string[]; backends: CpuBackend[]} = JSON.parse(document.getElementById('config')!.textContent!);
    const cases = config.cases.length ? config.cases : browserPspAutotests;
    for (const backend of config.backends) {
        for (const test of cases) {
            let error: string | undefined;
            try {
                await runPspAutotest(test, backend, createRenderer);
            } catch (reason) {
                error = String(reason);
            }
            await fetch('/result', {method: 'POST', body: JSON.stringify({test, backend, error})});
        }
    }
    await fetch('/result', {method: 'POST', body: JSON.stringify({finished: true})});
}

void run();
