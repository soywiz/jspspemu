import "../src/emu/global";
import {parentPort, workerData} from "worker_threads";
import {LoggerLevel, loggerPolicies} from "../src/global/utils";
import {pspViewportHeight, pspViewportWidth, runPspAutotest} from "./pspautotest-runner";
import {needsWebGpu} from "./pspautotests-enabled";
import {OptimizedDrawBufferTransfer} from "../src/core/gpu/gpu_vertex";
import {WebGpuPspDrawDriver} from "../src/core/gpu/webgpu/driver";
import {Emulator} from "../src/emu/emulator";

async function createRenderer(emulator: Emulator) {
    const canvas = new OffscreenCanvas(pspViewportWidth, pspViewportHeight);
    const driver = await WebGpuPspDrawDriver.create(canvas, emulator.gpuStats, emulator.memory);
    let failure: unknown;
    emulator.onDrawBatches.add(async (data, batches) => {
        const gpu = emulator.gpu;
        try {
            await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(data, batches));
        } catch (error) {
            failure = error;
        } finally {
            gpu.sync();
        }
    });
    return {
        capture: () => driver.readFramebuffer(),
        dispose() {
            driver.dispose();
            if (failure) throw failure;
        },
    };
}

loggerPolicies.minLogLevel = LoggerLevel.WARN;
const {name, backend, origin} = workerData;
Object.defineProperty(globalThis, "location", {value: origin ? new URL(origin) : undefined});
runPspAutotest(name, backend, needsWebGpu(name) ? createRenderer : undefined).then(
    () => parentPort!.postMessage({}),
    error => parentPort!.postMessage({error: error instanceof Error ? error.stack : String(error)}),
);
