import {GPUBufferUsage, GPUTextureUsage} from './flags';
import {Anime4KUpscaler} from './anime4k/upscaler';
import {xbrzShader} from './xbrz';

export type TextureScaling = 'off' | 'bicubic' | 'xbrz' | 'anime4k';
export type TextureReconstruction = 'xbrz' | 'anime4k';
export interface ReconstructionRegion {
    x: number;
    y: number;
    endX: number;
    endY: number;
}

interface ScaledTexture {
    image: GPUTexture;
    view: GPUTextureView;
    frame: number;
    mode: TextureReconstruction;
    factor: number;
    region?: ReconstructionRegion;
}

export class TextureScaler {
    private xbrz?: GPUShaderModule;
    private pipeline?: GPUComputePipeline;
    private boundedPipeline?: GPUComputePipeline;
    private anime?: Anime4KUpscaler;
    private scratch?: GPUTexture[];
    private encoder?: GPUCommandEncoder;
    private pass?: GPUComputePassEncoder;
    private readonly images = new Map<GPUTexture, ScaledTexture>();
    private bytes = 0;

    constructor(private device: GPUDevice, private retired: (GPUTexture | GPUBuffer)[]) {}

    invalidate(source: GPUTexture) {
        const entry = this.images.get(source);
        if (!entry) return;
        this.images.delete(source);
        this.bytes -= entry.image.width * entry.image.height * 4;
        this.retired.push(entry.image);
    }

    scale(source: GPUTexture, view: GPUTextureView, factor: number, frame: number, mode: TextureReconstruction,
          region?: ReconstructionRegion) {
        if (mode !== 'xbrz') region = undefined;
        const cached = this.images.get(source);
        if (cached?.factor === factor && cached.mode === mode) {
            const previous = cached.region;
            if (!previous || (region && region.x >= previous.x && region.y >= previous.y &&
                region.endX <= previous.endX && region.endY <= previous.endY)) {
                if (cached.frame !== frame) {
                    this.images.delete(source);
                    cached.frame = frame;
                    this.images.set(source, cached);
                }
                return cached;
            }
            if (region) {
                // Earlier draws still refer to the current image. Build the
                // expanded region separately and retire the old image after submit.
                region = {x: Math.min(region.x, previous.x), y: Math.min(region.y, previous.y),
                    endX: Math.max(region.endX, previous.endX), endY: Math.max(region.endY, previous.endY)};
            }
        }
        if (cached) this.invalidate(source);
        const width = (region ? region.endX - region.x : source.width) * factor;
        const height = (region ? region.endY - region.y : source.height) * (factor + 1);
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

        const image = this.device.createTexture({size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING});
        const scaled = image.createView();
        if (mode === 'anime4k') {
            this.anime ??= new Anime4KUpscaler(this.device, true);
            if (this.scratch?.[0].width !== source.width || this.scratch[0].height !== source.height) {
                if (this.scratch) this.retired.push(...this.scratch);
                this.scratch = this.anime.createScratch(source.width, source.height);
            }
            this.anime.createPass(source, this.scratch, scaled)(this.computePass());
        } else {
            this.scaleXbrz(source, view, scaled, region);
        }
        const entry = {image, view: scaled, frame, mode, factor, region};
        this.images.set(source, entry);
        this.bytes += bytes;
        return entry;
    }

    private computePass() {
        if (!this.pass) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginComputePass();
        }
        return this.pass;
    }

    private scaleXbrz(source: GPUTexture, view: GPUTextureView, scaled: GPUTextureView, region?: ReconstructionRegion) {
        this.xbrz ??= this.device.createShaderModule({label: 'xBRZ', code: xbrzShader});
        const entries: GPUBindGroupEntry[] = [{binding: 0, resource: view}, {binding: 1, resource: scaled}];
        let width = source.width, height = source.height;
        if (region) {
            width = region.endX - region.x;
            height = region.endY - region.y;
            const buffer = this.device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM, mappedAtCreation: true});
            new Uint32Array(buffer.getMappedRange()).set([region.x, region.y, width, height]);
            buffer.unmap();
            this.retired.push(buffer);
            entries.push({binding: 2, resource: {buffer}});
        }
        const pipeline = region ? this.boundedPipeline ??= this.device.createComputePipeline({
            layout: 'auto', compute: {module: this.xbrz, entryPoint: 'bounded'},
        }) : this.pipeline ??= this.device.createComputePipeline({
            layout: 'auto', compute: {module: this.xbrz, entryPoint: 'main'},
        });
        const pass = this.computePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries}));
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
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
