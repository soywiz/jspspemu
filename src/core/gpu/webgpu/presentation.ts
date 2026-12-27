import {GPUBufferUsage, GPUTextureUsage} from './flags';
import {presentationShader} from './presentation_shader';
import {FrameInterpolator} from './interpolation';
import type {GpuStats} from '../gpu_stats';
import {Anime4KUpscaler} from './anime4k/upscaler';

export interface PresentationSettings {
    // Height of the aspect-fitted player in physical display pixels.
    height: number;
    fsr: boolean;
    fxaa: boolean;
    interpolation: boolean;
    anime4k?: boolean;
}

export interface PresentationRenderSize { width: number; height: number }

export function presentationSize(width: number, height: number, settings?: PresentationSettings) {
    const anime4k = !!settings?.anime4k;
    const target = settings?.fsr ? Math.min(2160, Math.round(settings.height)) : 0;
    const fsr = !anime4k && target > 1080 && target > height;
    return {
        width: anime4k ? width * 2 : fsr ? Math.round(width * target / height) : width,
        height: anime4k ? height * 2 : fsr ? target : height,
        fsr, anime4k, fxaa: !!settings?.fxaa, interpolation: !!settings?.interpolation,
    };
}

type Pass = 'fxaa' | 'easu' | 'rcas' | 'opaque' | 'blit';

class ScreenPass {
    private readonly targets = new Map<GPUTextureFormat, {pipeline: GPURenderPipeline; groups: WeakMap<GPUTexture, GPUBindGroup>}>();

    constructor(private device: GPUDevice, private module: GPUShaderModule, private name: Pass,
                private params?: GPUBuffer, private sampler?: GPUSampler) {}

    draw(encoder: GPUCommandEncoder, input: GPUTexture, output: GPUTexture) {
        let target = this.targets.get(output.format);
        if (!target) {
            const {device, module, name} = this;
            const pipeline = device.createRenderPipeline({label: name, layout: 'auto',
                vertex: {module, entryPoint: 'corner'}, fragment: {module, entryPoint: name, targets: [{format: output.format}]}});
            this.targets.set(output.format, target = {pipeline, groups: new WeakMap()});
        }
        let group = target.groups.get(input);
        if (!group) {
            const entries: GPUBindGroupEntry[] = [{binding: 0, resource: input.createView()}];
            if (this.params) entries.push({binding: 1, resource: {buffer: this.params}});
            if (this.sampler) entries.push({binding: 2, resource: this.sampler});
            group = this.device.createBindGroup({layout: target.pipeline.getBindGroupLayout(0), entries});
            target.groups.set(input, group);
        }
        const pass = encoder.beginRenderPass({colorAttachments: [
            {view: output.createView(), loadOp: 'clear', storeOp: 'store'},
        ]});
        pass.setPipeline(target.pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
    }
}

export class CanvasBlit {
    private pass?: ScreenPass;

    constructor(private readonly device: GPUDevice, private module?: GPUShaderModule) {}

    draw(encoder: GPUCommandEncoder, source: GPUTexture, output: GPUTexture) {
        if (source.format === output.format) {
            encoder.copyTextureToTexture({texture: source}, {texture: output},
                [Math.min(source.width, output.width), Math.min(source.height, output.height)]);
        } else {
            this.module ??= this.device.createShaderModule({label: 'Canvas blit', code: presentationShader});
            this.pass ??= new ScreenPass(this.device, this.module, 'blit');
            this.pass.draw(encoder, source, output);
        }
    }
}

class Anime4KPass {
    private readonly input: GPUTexture;
    private readonly output: GPUTexture;
    private readonly scratch: GPUTexture[];
    private readonly upscale: (pass: GPUComputePassEncoder) => void;

    constructor(device: GPUDevice, model: Anime4KUpscaler, readonly width: number, readonly height: number) {
        this.input = device.createTexture({label: 'Anime4K visible scanout', size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT});
        this.output = device.createTexture({label: 'Anime4K upscaled scanout', size: [width * 2, height * 2], format: 'rgba8unorm',
            usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING});
        this.scratch = model.createScratch(width, height);
        this.upscale = model.createPass(this.input, this.scratch, this.output.createView());
    }

    draw(encoder: GPUCommandEncoder, source: GPUTexture, crop: ScreenPass) {
        // The scanout is opaque and can have hidden stride columns and padded rows.
        // Feed only visible pixels to the convolution so those texels cannot affect the LCD edges.
        crop.draw(encoder, source, this.input);
        const pass = encoder.beginComputePass({label: 'Anime4K presentation'});
        this.upscale(pass);
        pass.end();
        return this.output;
    }

    dispose() {
        this.input.destroy();
        this.output.destroy();
        for (const texture of this.scratch) texture.destroy();
    }
}

// These textures only participate in presentation. They are never exposed to GE reads or save states.
export class PresentationFilter {
    private module: GPUShaderModule;
    private readonly blit: CanvasBlit;
    private params: GPUBuffer;
    private fxaa?: ScreenPass;
    private easu?: ScreenPass;
    private rcas?: ScreenPass;
    private smoothed?: GPUTexture;
    private upscaled?: GPUTexture;
    private resolved?: GPUTexture;
    private smooth = false;
    private interpolation?: FrameInterpolator;
    private animeModel?: Anime4KUpscaler;
    private anime?: Anime4KPass;
    private opaque?: ScreenPass;

    constructor(private device: GPUDevice) {
        this.module = device.createShaderModule({label: 'PSP presentation', code: presentationShader});
        this.blit = new CanvasBlit(device, this.module);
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
        if (!output.anime4k || this.anime?.width !== width || this.anime.height !== height) {
            this.anime?.dispose();
            this.anime = undefined;
            if (output.anime4k) {
                this.animeModel ??= new Anime4KUpscaler(this.device);
                this.opaque ??= new ScreenPass(this.device, this.module, 'opaque');
                this.anime = new Anime4KPass(this.device, this.animeModel, width, height);
            }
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
        if (this.anime) {
            this.blit.draw(encoder, this.anime.draw(encoder, source, this.smooth ? this.fxaa! : this.opaque!), output);
            return;
        }
        if (this.smooth) this.fxaa!.draw(encoder, source, this.smoothed ?? output);
        if (this.upscaled) {
            this.easu!.draw(encoder, this.smoothed ?? source, this.upscaled);
            this.rcas!.draw(encoder, this.upscaled, output);
        } else if (!this.smooth) this.blit.draw(encoder, source, output);
    }

    dispose() {
        this.interpolation?.dispose();
        this.anime?.dispose();
        this.animeModel?.dispose();
        this.params.destroy();
        this.smoothed?.destroy();
        this.upscaled?.destroy();
        this.resolved?.destroy();
    }
}
