import {GPUTextureUsage} from '../core/gpu/webgpu/flags';
import {Anime4KUpscaler} from '../core/gpu/webgpu/anime4k/upscaler';
import {CanvasBlit} from '../core/gpu/webgpu/presentation';
import {xbrzShader} from '../core/gpu/webgpu/xbrz';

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
    const format = navigator.gpu.getPreferredCanvasFormat();
    const blit = new CanvasBlit(device);
    void device.lost.then(() => { scaler = undefined; });

    function pipeline(code: string, label: string, constants?: Record<string, number>) {
        return device.createComputePipelineAsync({label, layout: 'auto', compute: {
            module: device.createShaderModule({label, code}), entryPoint: 'main', constants,
        }});
    }

    let cnn: Anime4KUpscaler | undefined;
    let xbrz: Promise<GPUComputePipeline> | undefined;
    return async (image: HTMLImageElement, filter: 'anime4k' | 'xbrz', factor: number, signal: AbortSignal) => {
        const pixelArt = filter === 'xbrz' ? await (xbrz ??= pipeline(xbrzShader, 'Launcher xBRZ', {artwork: 1})) : undefined;
        if (signal.aborted) return;
        const w = image.naturalWidth, h = image.naturalHeight;
        const surface = new OffscreenCanvas(w * factor, h * factor);
        const context = surface.getContext('webgpu') as GPUCanvasContext | null;
        if (!context) return;
        const textures: GPUTexture[] = [];
        function texture(scale: number, flags: number) {
            const texture = device.createTexture({size: [w * scale, h * scale], format: 'rgba8unorm',
                usage: GPUTextureUsage.TEXTURE_BINDING | flags});
            textures.push(texture);
            return texture;
        }

        device.pushErrorScope('validation');
        let bitmap: ImageBitmap;
        let validation;
        try {
            const model = filter === 'anime4k' ? cnn ??= new Anime4KUpscaler(device) : undefined;
            context.configure({device, format, alphaMode: 'premultiplied',
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST |
                    (format === 'rgba8unorm' ? GPUTextureUsage.STORAGE_BINDING : 0)});
            const target = context.getCurrentTexture();
            const scaled = format === 'rgba8unorm' ? undefined :
                texture(factor, GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);
            const output = (scaled ?? target).createView();
            const input = texture(1, GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT);
            device.queue.copyExternalImageToTexture({source: image}, {texture: input, premultipliedAlpha: !!model}, [w, h]);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            if (pixelArt) {
                pass.setPipeline(pixelArt);
                pass.setBindGroup(0, device.createBindGroup({layout: pixelArt.getBindGroupLayout(0),
                    entries: [{binding: 0, resource: input.createView()}, {binding: 1, resource: output}]}));
                pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
            }
            if (model) {
                let source = input;
                for (let scale = 1; scale < factor; scale *= 2) {
                    const scratch = model.createScratch(source.width, source.height);
                    textures.push(...scratch);
                    const intermediate = scale * 2 < factor ?
                        texture(scale * 2, GPUTextureUsage.STORAGE_BINDING) : undefined;
                    model.createPass(source, scratch, intermediate?.createView() ?? output)(pass);
                    if (intermediate) source = intermediate;
                }
            }
            pass.end();
            if (scaled) blit.draw(encoder, scaled, target);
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
