import {GPUBufferUsage, GPUTextureUsage} from '../flags';
import {convolution, depthToSpace} from './shader';
import {layers} from './weights';

export class Anime4KUpscaler {
    private readonly conv: GPUComputePipeline;
    private readonly first: GPUComputePipeline;
    private readonly expand: GPUComputePipeline;
    private readonly weights: GPUBuffer[];
    private readonly sampler: GPUSampler;

    constructor(private readonly device: GPUDevice, gameTexture = false) {
        const convolutionModule = device.createShaderModule({label: 'Anime4K convolution', code: convolution});
        const pipeline = (module: GPUShaderModule, label: string, constants?: Record<string, number>) =>
            device.createComputePipeline({label, layout: 'auto', compute: {module, entryPoint: 'main', constants}});
        this.conv = pipeline(convolutionModule, 'Anime4K convolution');
        this.first = gameTexture ? pipeline(convolutionModule, 'Anime4K texture input', {premultiplyInput: 1}) : this.conv;
        this.expand = pipeline(device.createShaderModule({label: 'Anime4K depth to space', code: depthToSpace}),
            'Anime4K depth to space', {gameTexture: Number(gameTexture)});
        this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear'});
        this.weights = layers.map(layer => {
            // The input layer has only RGB. Its unused negative kernels stay zero.
            const bias = 18 * 16;
            const buffer = device.createBuffer({size: (bias + 4) * 4, usage: GPUBufferUsage.UNIFORM, mappedAtCreation: true});
            const data = new Float32Array(buffer.getMappedRange());
            data.set(layer.slice(0, -4));
            data.set(layer.slice(-4), bias);
            buffer.unmap();
            return buffer;
        });
    }

    createScratch(width: number, height: number) {
        return [0, 1].map(() => this.device.createTexture({label: 'Anime4K features', size: [width, height], format: 'rgba16float',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING}));
    }

    createPass(input: GPUTexture, scratch: GPUTexture[], output: GPUTextureView) {
        const source = input.createView();
        const features = scratch.map(texture => texture.createView());
        const bind = (pipeline: GPUComputePipeline, ...resources: GPUBindingResource[]) =>
            this.device.createBindGroup({layout: pipeline.getBindGroupLayout(0),
                entries: resources.map((resource, binding) => ({resource, binding}))});
        const conv = this.weights.map((buffer, i) =>
            bind(i ? this.conv : this.first, i ? features[(i - 1) % 2] : source, features[i % 2], {buffer}));
        const expand = bind(this.expand, source, output, features[(conv.length - 1) % 2], this.sampler);
        const x = Math.ceil(input.width / 8), y = Math.ceil(input.height / 8);
        return (pass: GPUComputePassEncoder) => {
            pass.setPipeline(this.first);
            for (let i = 0; i < conv.length; i++) {
                if (i === 1 && this.first !== this.conv) pass.setPipeline(this.conv);
                pass.setBindGroup(0, conv[i]);
                pass.dispatchWorkgroups(x, y);
            }
            pass.setPipeline(this.expand);
            pass.setBindGroup(0, expand);
            pass.dispatchWorkgroups(Math.ceil(input.width / 4), Math.ceil(input.height / 4));
        };
    }

    dispose() {
        for (const buffer of this.weights) buffer.destroy();
    }
}
