import {GPUBufferUsage, GPUMapMode} from './flags';

interface Timing {
    count: number;
    totalMs: number;
    maxMs: number;
}

interface HostOperation {
    start: number;
    timings: Map<string, Timing>;
}

export interface ShaderProfile {
    elapsedMs: number;
    gpuTimestamps: boolean;
    compilation: Record<string, Timing>;
    pendingCompilation: number;
    gpuPasses: Record<string, Timing>;
    hostOperations: Record<string, Timing>;
    skippedGpuSamples: number;
}

interface QuerySample {
    queries: GPUQuerySet;
    resolved: GPUBuffer;
    readback: GPUBuffer;
    labels: string[];
}

const queryCount = 128;
const maxGpuSamples = 4;

function record(timings: Map<string, Timing>, label: string, elapsed: number) {
    if (!Number.isFinite(elapsed) || elapsed < 0) return;
    const key = timings.size < 128 || timings.has(label) ? label : 'other';
    const value = timings.get(key) ?? {count: 0, totalMs: 0, maxMs: 0};
    value.count++;
    value.totalMs += elapsed;
    value.maxMs = Math.max(value.maxMs, elapsed);
    timings.set(key, value);
}

export class ShaderProfiler {
    private capture?: () => Promise<ShaderProfile>;
    private hostOperations?: Map<string, Timing>;

    constructor(private readonly device: GPUDevice) {}

    beginHostOperation(): HostOperation | undefined {
        const timings = this.hostOperations;
        if (timings) return {start: performance.now(), timings};
    }

    endHostOperation(label: string, operation?: HostOperation) {
        if (operation && operation.timings === this.hostOperations) {
            record(operation.timings, label, performance.now() - operation.start);
        }
    }

    measureWait<T>(label: string, pending: Promise<T>) {
        const operation = this.beginHostOperation();
        return operation ? pending.finally(() => this.endHostOperation(label, operation)) : pending;
    }

    start() {
        if (this.capture) throw new Error('Shader profiling is already running.');
        const {device} = this, {queue} = device;
        const compilation = new Map<string, Timing>(), gpuPasses = new Map<string, Timing>();
        const hostOperations = this.hostOperations = new Map<string, Timing>();
        const start = performance.now(), gpuTimestamps = device.features.has('timestamp-query');
        const pending = new Set<Promise<void>>();
        const commands = new WeakMap<GPUCommandBuffer, QuerySample>();
        const samples = new Set<QuerySample>();
        let recording = true, encoders = 0, skippedGpuSamples = 0, pendingCompilation = 0;
        const original = {
            shader: device.createShaderModule, render: device.createRenderPipeline, renderAsync: device.createRenderPipelineAsync,
            compute: device.createComputePipeline, computeAsync: device.createComputePipelineAsync,
            encoder: device.createCommandEncoder, submit: queue.submit,
        };
        const measure = <T>(kind: string, label: string, action: () => T): T => {
            const time = performance.now();
            try { return action(); }
            finally { record(compilation, kind + ' ' + label, performance.now() - time); }
        };
        const measureAsync = async <T>(kind: string, label: string, action: () => Promise<T>): Promise<T> => {
            const time = performance.now();
            pendingCompilation++;
            try { return await action(); }
            finally {
                pendingCompilation--;
                if (recording) record(compilation, kind + ' ' + label, performance.now() - time);
            }
        };
        const renderLabel = (desc: GPURenderPipelineDescriptor) => desc.label || desc.fragment?.entryPoint || 'unlabelled';
        const computeLabel = (desc: GPUComputePipelineDescriptor) => desc.label || desc.compute.entryPoint || 'unlabelled';
        device.createShaderModule = desc => measure('module', desc.label || 'WGSL', () => original.shader.call(device, desc));
        device.createRenderPipeline = desc => measure('render', renderLabel(desc), () => original.render.call(device, desc));
        device.createComputePipeline = desc => measure('compute', computeLabel(desc), () => original.compute.call(device, desc));
        if (original.renderAsync) device.createRenderPipelineAsync = desc =>
            measureAsync('render async', renderLabel(desc), () => original.renderAsync.call(device, desc));
        if (original.computeAsync) device.createComputePipelineAsync = desc =>
            measureAsync('compute async', computeLabel(desc), () => original.computeAsync.call(device, desc));

        const release = (sample: QuerySample) => {
            sample.queries.destroy();
            sample.resolved.destroy();
            sample.readback.destroy();
            samples.delete(sample);
        };

        if (gpuTimestamps) {
            device.createCommandEncoder = desc => {
                const encoder = original.encoder.call(device, desc);
                const index = encoders++;
                if (index % 8 !== (index >>> 3) % 8) return encoder;
                if (samples.size >= maxGpuSamples) { skippedGpuSamples++; return encoder; }
                const sample: QuerySample = {
                    queries: device.createQuerySet({type: 'timestamp', count: queryCount}),
                    resolved: device.createBuffer({size: queryCount * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC}),
                    readback: device.createBuffer({size: queryCount * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST}),
                    labels: [],
                };
                samples.add(sample);
                const beginRender = encoder.beginRenderPass.bind(encoder), beginCompute = encoder.beginComputePass.bind(encoder);
                const finish = encoder.finish.bind(encoder);
                const timed = <D extends GPUComputePassDescriptor | GPURenderPassDescriptor>(pass: D, fallback: string): D => {
                    if (!recording || pass.timestampWrites || sample.labels.length * 2 >= queryCount) return pass;
                    const index = sample.labels.length * 2;
                    sample.labels.push(pass.label || fallback);
                    return {...pass, timestampWrites: {querySet: sample.queries, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1}};
                };
                encoder.beginRenderPass = pass => beginRender(timed(pass, 'render'));
                encoder.beginComputePass = (pass = {}) => beginCompute(timed(pass, 'compute'));
                encoder.finish = finishDesc => {
                    const count = sample.labels.length * 2;
                    if (!count) { release(sample); return finish(finishDesc); }
                    encoder.resolveQuerySet(sample.queries, 0, count, sample.resolved, 0);
                    encoder.copyBufferToBuffer(sample.resolved, 0, sample.readback, 0, count * 8);
                    const buffer = finish(finishDesc);
                    commands.set(buffer, sample);
                    return buffer;
                };
                return encoder;
            };
            queue.submit = buffers => {
                const submitted = Array.from(buffers);
                original.submit.call(queue, submitted);
                for (const buffer of submitted) {
                    const sample = commands.get(buffer);
                    if (!sample) continue;
                    commands.delete(buffer);
                    const size = sample.labels.length * 16;
                    const read = sample.readback.mapAsync(GPUMapMode.READ, 0, size).then(() => {
                        const values = new BigUint64Array(sample.readback.getMappedRange(0, size));
                        for (const [i, label] of sample.labels.entries()) {
                            record(gpuPasses, label, Number(values[2 * i + 1] - values[2 * i]) / 1e6);
                        }
                        sample.readback.unmap();
                    }).catch(() => { skippedGpuSamples++; }).finally(() => {
                        release(sample);
                        pending.delete(read);
                    });
                    pending.add(read);
                }
            };
        }

        this.capture = async () => {
            recording = false;
            this.hostOperations = undefined;
            const elapsedMs = performance.now() - start;
            const compilationInFlight = pendingCompilation;
            device.createShaderModule = original.shader;
            device.createRenderPipeline = original.render;
            device.createComputePipeline = original.compute;
            device.createRenderPipelineAsync = original.renderAsync;
            device.createComputePipelineAsync = original.computeAsync;
            device.createCommandEncoder = original.encoder;
            queue.submit = original.submit;
            await Promise.all(pending);
            return {elapsedMs, gpuTimestamps, compilation: Object.fromEntries(compilation),
                pendingCompilation: compilationInFlight, gpuPasses: Object.fromEntries(gpuPasses),
                hostOperations: Object.fromEntries(hostOperations),
                skippedGpuSamples: skippedGpuSamples + samples.size};
        };
    }

    async stop() {
        if (!this.capture) throw new Error('Start shader profiling first.');
        const capture = this.capture;
        this.capture = undefined;
        return capture();
    }
}
