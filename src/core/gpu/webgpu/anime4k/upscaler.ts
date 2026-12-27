import {GPUBufferUsage, GPUTextureUsage} from '../flags';
import {convolution, depthToSpace} from './shader';
import {layers} from './weights';

export class Anime4KUpscaler {
    private readonly conv: GPUComputePipeline;
    private readonly expand: GPUComputePipeline;
    private readonly weights: GPUBuffer[];
    private readonly sampler: GPUSampler;

    constructor(private readonly device: GPUDevice) {
        const pipeline = (code: string, label: string) => device.createComputePipeline({label, layout: 'auto', compute: {
            module: device.createShaderModule({label, code}), entryPoint: 'main',
        }});
        this.conv = pipeline(convolution, 'Anime4K convolution');
        this.expand = pipeline(depthToSpace, 'Anime4K depth to space');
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
            bind(this.conv, i ? features[(i - 1) % 2] : source, features[i % 2], {buffer}));
        const expand = bind(this.expand, source, output, features[(conv.length - 1) % 2], this.sampler);
        const x = Math.ceil(input.width / 8), y = Math.ceil(input.height / 8);
        return (pass: GPUComputePassEncoder) => {
            pass.setPipeline(this.conv);
            for (const group of conv) {
                pass.setBindGroup(0, group);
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
