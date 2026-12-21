import {GPUBufferUsage, GPUTextureUsage} from './flags';
import {presentationShader} from './presentation_shader';
import {FrameInterpolator} from './interpolation';
import type {GpuStats} from '../gpu_stats';

export interface PresentationSettings {
    // Height of the aspect-fitted player in physical display pixels.
    height: number;
    fsr: boolean;
    fxaa: boolean;
    interpolation: boolean;
}

export function presentationSize(width: number, height: number, settings?: PresentationSettings) {
    const target = settings?.fsr ? Math.min(2160, Math.round(settings.height)) : 0;
    const fsr = target > 1080 && target > height;
    return {
        width: fsr ? Math.round(width * target / height) : width,
        height: fsr ? target : height,
        fsr, fxaa: !!settings?.fxaa, interpolation: !!settings?.interpolation,
    };
}

type Pass = 'fxaa' | 'easu' | 'rcas';

class ScreenPass {
    private pipeline: GPURenderPipeline;
    private groups = new WeakMap<GPUTexture, GPUBindGroup>();

    constructor(private device: GPUDevice, module: GPUShaderModule, name: Pass,
                private params?: GPUBuffer, private sampler?: GPUSampler) {
        this.pipeline = device.createRenderPipeline({label: name, layout: 'auto',
            vertex: {module, entryPoint: 'corner'},
            fragment: {module, entryPoint: name, targets: [{format: 'rgba8unorm'}]}});
    }

    draw(encoder: GPUCommandEncoder, input: GPUTexture, output: GPUTexture) {
        let group = this.groups.get(input);
        if (!group) {
            const entries: GPUBindGroupEntry[] = [{binding: 0, resource: input.createView()}];
            if (this.params) entries.push({binding: 1, resource: {buffer: this.params}});
            if (this.sampler) entries.push({binding: 2, resource: this.sampler});
            group = this.device.createBindGroup({layout: this.pipeline.getBindGroupLayout(0), entries});
            this.groups.set(input, group);
        }
        const pass = encoder.beginRenderPass({colorAttachments: [
            {view: output.createView(), loadOp: 'clear', storeOp: 'store'},
        ]});
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
    }
}

// These textures only participate in presentation. They are never exposed to GE reads or save states.
export class PresentationFilter {
    private module: GPUShaderModule;
    private params: GPUBuffer;
    private fxaa?: ScreenPass;
    private easu?: ScreenPass;
    private rcas?: ScreenPass;
    private smoothed?: GPUTexture;
    private upscaled?: GPUTexture;
    private resolved?: GPUTexture;
    private smooth = false;
    private interpolation?: FrameInterpolator;

    constructor(private device: GPUDevice) {
        this.module = device.createShaderModule({label: 'PSP presentation', code: presentationShader});
        this.params = device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    }

    private target(previous: GPUTexture | undefined, width: number, height: number) {
        if (previous?.width === width && previous.height === height) return previous;
        previous?.destroy();
        if (!width) return undefined;
        return this.device.createTexture({size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
    }

    configure(width: number, height: number, output: ReturnType<typeof presentationSize>) {
        this.smooth = output.fxaa;
        if (!output.interpolation || this.interpolation?.width !== width || this.interpolation.height !== height) {
            this.interpolation?.dispose();
            this.interpolation = output.interpolation ? new FrameInterpolator(this.device, width, height) : undefined;
        }
        this.reset();
        this.device.queue.writeBuffer(this.params, 0, new Float32Array([width, height, output.width, output.height]));
        this.smoothed = this.target(this.smoothed, output.fsr && output.fxaa ? width : 0, height);
        this.upscaled = this.target(this.upscaled, output.fsr ? output.width : 0, output.height);
        if (output.fxaa) {
            this.fxaa ??= new ScreenPass(this.device, this.module, 'fxaa', this.params,
                this.device.createSampler({minFilter: 'linear', magFilter: 'linear'}));
        }
        if (output.fsr) {
            this.easu ??= new ScreenPass(this.device, this.module, 'easu', this.params);
            this.rcas ??= new ScreenPass(this.device, this.module, 'rcas');
        }
    }

    resolveTarget(width: number, height: number) {
        return this.resolved = this.target(this.resolved, width, height)!;
    }

    reset() { this.interpolation?.reset(); }

    present(encoder: GPUCommandEncoder, source: GPUTexture, output: GPUTexture, context: GPUCanvasContext, stats: GpuStats) {
        const frame = this.interpolation?.push(encoder, source, performance.now(), current => {
            const next = this.device.createCommandEncoder();
            this.draw(next, current, context.getCurrentTexture());
            this.device.queue.submit([next.finish()]);
            stats.generatedFrames++;
        });
        this.draw(encoder, frame ?? source, output);
    }

    draw(encoder: GPUCommandEncoder, source: GPUTexture, output: GPUTexture) {
        if (this.smooth) this.fxaa!.draw(encoder, source, this.smoothed ?? output);
        if (this.upscaled) {
            this.easu!.draw(encoder, this.smoothed ?? source, this.upscaled);
            this.rcas!.draw(encoder, this.upscaled, output);
        } else if (!this.smooth && this.interpolation) {
            encoder.copyTextureToTexture({texture: source}, {texture: output},
                [this.interpolation.width, this.interpolation.height]);
        }
    }

    dispose() {
        this.interpolation?.dispose();
        this.params.destroy();
        this.smoothed?.destroy();
        this.upscaled?.destroy();
        this.resolved?.destroy();
    }
}
