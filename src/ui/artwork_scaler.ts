import {GPUBufferUsage, GPUTextureUsage} from '../core/gpu/webgpu/flags';
import {xbrzShader} from '../core/gpu/webgpu/xbrz';
import {convolution, depthToSpace} from './anime4k/shader';
import {layers} from './anime4k/weights';

export const artworkKey = 'jspspemu.artworkFilter';
export type ArtworkFilter = 'anime4k' | 'xbrz' | 'original';

export function artworkFilter(): ArtworkFilter {
    const value = localStorage.getItem(artworkKey);
    return value === 'xbrz' || value === 'original' ? value : 'anime4k';
}

async function createScaler() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const device = await adapter.requestDevice();
    void device.lost.then(() => { scaler = undefined; });

    function pipeline(code: string, label: string, constants?: Record<string, number>) {
        return device.createComputePipelineAsync({label, layout: 'auto', compute: {
            module: device.createShaderModule({label, code}), entryPoint: 'main', constants,
        }});
    }

    async function createAnime4K() {
        const [conv, expand] = await Promise.all([
            pipeline(convolution, 'Anime4K convolution'), pipeline(depthToSpace, 'Anime4K depth to space'),
        ]);
        const sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear'});
        const weights = layers.map(layer => {
            // The input layer has only RGB. Its unused negative kernels stay zero.
            const bias = 18 * 16;
            const buffer = device.createBuffer({size: (bias + 4) * 4, usage: GPUBufferUsage.UNIFORM, mappedAtCreation: true});
            const data = new Float32Array(buffer.getMappedRange());
            data.set(layer.slice(0, -4));
            data.set(layer.slice(-4), bias);
            buffer.unmap();
            return {buffer};
        });
        return {conv, expand, weights, sampler};
    }

    let cnn: ReturnType<typeof createAnime4K> | undefined;
    let xbrz: Promise<GPUComputePipeline> | undefined;
    return async (image: HTMLImageElement, filter: 'anime4k' | 'xbrz', factor: number, signal: AbortSignal) => {
        const model = filter === 'anime4k' ? await (cnn ??= createAnime4K()) : undefined;
        const pixelArt = filter === 'xbrz' ? await (xbrz ??= pipeline(xbrzShader, 'Launcher xBRZ', {artwork: 1})) : undefined;
        if (signal.aborted) return;
        const w = image.naturalWidth, h = image.naturalHeight;
        const surface = new OffscreenCanvas(w * factor, h * factor);
        const context = surface.getContext('webgpu') as GPUCanvasContext | null;
        if (!context) return;
        const textures: GPUTexture[] = [];
        function texture(scale: number, format: GPUTextureFormat, flags: number) {
            const texture = device.createTexture({size: [w * scale, h * scale], format,
                usage: GPUTextureUsage.TEXTURE_BINDING | flags});
            textures.push(texture);
            return texture;
        }

        device.pushErrorScope('validation');
        let bitmap: ImageBitmap;
        let validation;
        try {
            context.configure({device, format: 'rgba8unorm', alphaMode: 'premultiplied',
                usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
            const output = context.getCurrentTexture().createView();
            const input = texture(1, 'rgba8unorm', GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT);
            device.queue.copyExternalImageToTexture({source: image}, {texture: input, premultipliedAlpha: !!model}, [w, h]);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            function run(program: GPUComputePipeline, scale: number, ...bindings: GPUBindingResource[]) {
                pass.setPipeline(program);
                pass.setBindGroup(0, device.createBindGroup({layout: program.getBindGroupLayout(0),
                    entries: bindings.map((resource, binding) => ({resource, binding}))}));
                pass.dispatchWorkgroups(Math.ceil(w * scale / 8), Math.ceil(h * scale / 8));
            }
            let source = input.createView();
            if (pixelArt) run(pixelArt, 1, source, output);
            if (model) {
                for (let scale = 1; scale < factor; scale *= 2) {
                    const scratch = [0, 1].map(() => texture(scale, 'rgba16float', GPUTextureUsage.STORAGE_BINDING).createView());
                    let features = source;
                    for (const [i, layer] of model.weights.entries()) {
                        run(model.conv, scale, features, scratch[i % 2], layer);
                        features = scratch[i % 2];
                    }
                    const target = scale * 2 === factor ? output :
                        texture(scale * 2, 'rgba8unorm', GPUTextureUsage.STORAGE_BINDING).createView();
                    run(model.expand, scale * 2, source, target, features, model.sampler);
                    source = target;
                }
            }
            pass.end();
            device.queue.submit([encoder.finish()]);
            bitmap = surface.transferToImageBitmap();
        } finally {
            validation = device.popErrorScope();
            for (const work of textures) work.destroy();
            context.unconfigure();
        }
        const error = await validation;
        if (error || signal.aborted) {
            bitmap.close();
            if (error) throw new Error(error.message);
            return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.dataset.scaled = filter;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap);
        return canvas;
    };
}

let scaler: ReturnType<typeof createScaler> | undefined;

// Only keep the last selected game's stills, at most one resolution per layer.
export class ArtworkCache {
    private images = new Map<string, HTMLCanvasElement>();
    constructor(readonly filter: ArtworkFilter) {}

    async scale(image: HTMLImageElement, signal: AbortSignal) {
        if (this.filter === 'original' || !navigator.gpu || signal.aborted) return;
        if (!image.complete) await image.decode();
        const w = image.naturalWidth, h = image.naturalHeight;
        if (!w || !h || w > 1024 || h > 1024 || signal.aborted) return;
        const zoom = Math.max(image.clientWidth / w, image.clientHeight / h) * devicePixelRatio;
        const factor = zoom > 2 && w * h <= 256 * 1024 ? 4 : 2;
        const cached = this.images.get(image.className);
        if (cached?.width === w * factor && cached.height === h * factor) return cached;
        const process = await (scaler ??= createScaler());
        if (!process || signal.aborted) return;
        const canvas = await process(image, this.filter, factor, signal);
        if (canvas && !signal.aborted) {
            canvas.className = image.className;
            this.images.set(image.className, canvas);
            return canvas;
        }
    }
}
