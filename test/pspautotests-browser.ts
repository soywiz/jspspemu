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

interface TestResult {
    test: string;
    backend: CpuBackend;
    error?: string;
}

async function runCase(test: string, backend: CpuBackend): Promise<TestResult> {
    try {
        await runPspAutotest(test, backend, test.startsWith('net/adhoc/pair/') ? undefined : createRenderer);
        return {test, backend};
    } catch (reason) {
        return {test, backend, error: String(reason)};
    }
}

function runInFrame(test: string, backend: CpuBackend): Promise<TestResult> {
    // Each console needs its own CPU, memory, and scheduler globals.
    const frame = document.createElement('iframe');
    frame.width = '1';
    frame.height = '1';
    frame.src = '/?' + new URLSearchParams({pairTest: test, backend});
    return new Promise(resolve => {
        const receive = (event: MessageEvent) => {
            if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
            const result: TestResult | undefined = event.data?.pspAutotestResult;
            if (result?.test !== test || result.backend !== backend) return;
            window.removeEventListener('message', receive);
            frame.remove();
            resolve(result);
        };
        window.addEventListener('message', receive);
        document.body.append(frame);
    });
}

async function run() {
    const config: {cases: string[]; backends: CpuBackend[]} = JSON.parse(document.getElementById('config')!.textContent!);
    const params = new URLSearchParams(location.search);
    const pairTest = params.get('pairTest');
    const frameBackend = config.backends.find(backend => backend === params.get('backend'));
    if (window.parent !== window && pairTest && frameBackend) {
        window.parent.postMessage({pspAutotestResult: await runCase(pairTest, frameBackend)}, location.origin);
        return;
    }

    const cases = config.cases.length ? config.cases : browserPspAutotests;
    for (const backend of config.backends) {
        const startedPairs = new Set<string>();
        for (const test of cases) {
            const pair = /^(net\/adhoc\/pair\/[\w-]+)_(?:host|client)$/.exec(test)?.[1];
            if (pair && startedPairs.has(pair)) continue;
            if (pair) startedPairs.add(pair);
            const results = pair
                ? await Promise.all(['host', 'client'].map(role => runInFrame(`${pair}_${role}`, backend)))
                : [await runCase(test, backend)];
            for (const result of results) {
                await fetch('/result', {method: 'POST', body: JSON.stringify(result)});
            }
        }
    }
    await fetch('/result', {method: 'POST', body: JSON.stringify({finished: true})});
}

void run();
