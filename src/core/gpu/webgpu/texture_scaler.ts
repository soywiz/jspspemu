import {GPUTextureUsage} from './flags';
import {Anime4KUpscaler} from './anime4k/upscaler';
import {xbrzShader} from './xbrz';

export type TextureScaling = 'off' | 'bicubic' | 'xbrz' | 'anime4k';
export type TextureReconstruction = 'xbrz' | 'anime4k';

export class TextureScaler {
    private pipeline?: GPUComputePipeline;
    private anime?: Anime4KUpscaler;
    private scratch?: GPUTexture[];
    private encoder?: GPUCommandEncoder;
    private pass?: GPUComputePassEncoder;
    private readonly images = new Map<GPUTexture, {image: GPUTexture; view: GPUTextureView; frame: number; mode: TextureReconstruction}>();
    private bytes = 0;

    constructor(private device: GPUDevice, private retired: GPUTexture[]) {}

    invalidate(source: GPUTexture) {
        const entry = this.images.get(source);
        if (!entry) return;
        this.images.delete(source);
        this.bytes -= entry.image.width * entry.image.height * 4;
        this.retired.push(entry.image);
    }

    scale(source: GPUTexture, view: GPUTextureView, factor: number, frame: number, mode: TextureReconstruction) {
        const width = source.width * factor;
        const height = source.height * (factor + 1);
        const cached = this.images.get(source);
        if (cached?.image.width === width && cached.mode === mode) {
            if (cached.frame !== frame) {
                this.images.delete(source);
                cached.frame = frame;
                this.images.set(source, cached);
            }
            return cached.view;
        }
        if (cached) this.invalidate(source);
        // A 512² page costs 20 MiB at 4× including the native rows. Keep a
        // larger working set at that factor so draws across GE submissions
        // do not repeatedly reconstruct the same pages.
        const budget = (factor === 4 ? 192 : 64) * 1024 * 1024;
        const bytes = width * height * 4;
        while (this.bytes + bytes > budget) {
            const oldest = this.images.entries().next().value;
            if (!oldest || oldest[1].frame === frame) return;
            this.invalidate(oldest[0]);
        }

        if (!this.pass) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginComputePass();
        }
        const image = this.device.createTexture({size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING});
        const scaled = image.createView();
        if (mode === 'anime4k') {
            this.anime ??= new Anime4KUpscaler(this.device, true);
            if (this.scratch?.[0].width !== source.width || this.scratch[0].height !== source.height) {
                if (this.scratch) this.retired.push(...this.scratch);
                this.scratch = this.anime.createScratch(source.width, source.height);
            }
            this.anime.createPass(source, this.scratch, scaled)(this.pass);
        } else {
            this.pipeline ??= this.device.createComputePipeline({layout: 'auto', compute: {
                module: this.device.createShaderModule({label: 'xBRZ', code: xbrzShader}), entryPoint: 'main',
            }});
            this.pass.setPipeline(this.pipeline);
            this.pass.setBindGroup(0, this.device.createBindGroup({layout: this.pipeline.getBindGroupLayout(0), entries: [
                {binding: 0, resource: view}, {binding: 1, resource: scaled},
            ]}));
            this.pass.dispatchWorkgroups(Math.ceil(source.width / 8), Math.ceil(source.height / 8));
        }
        this.images.set(source, {image, view: scaled, frame, mode});
        this.bytes += bytes;
        return scaled;
    }

    finish() {
        if (!this.pass) return;
        this.pass.end();
        this.pass = undefined;
        const commands = this.encoder!.finish();
        this.encoder = undefined;
        return commands;
    }

    dispose() {
        this.finish();
        this.anime?.dispose();
        this.anime = undefined;
        if (this.scratch) for (const texture of this.scratch) texture.destroy();
        this.scratch = undefined;
        for (const {image} of this.images.values()) image.destroy();
        this.images.clear();
        this.bytes = 0;
    }
}
