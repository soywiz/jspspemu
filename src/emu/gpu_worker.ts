import './global';
import {GpuStats} from '../core/gpu/gpu_stats';
import {OptimizedDrawBufferTransfer} from '../core/gpu/gpu_vertex';
import {WebGpuPspDrawDriver} from '../core/gpu/webgpu/driver';
import {createSharedMemory, Memory} from '../core/memory';
import {Microtask} from '../global/utils';
import {GeListMailbox, type GeRendererReply, type GeRendererRequest} from './ge_list_protocol';
import {GeListProcessor} from './ge_list_processor';
import {GeResult, GeWorkerMemory, GpuWorkerRequest, GpuWorkerSettings} from './gpu_worker_protocol';

class WorkerVram extends Memory {
    private readonly bytes = new ArrayBuffer(Memory.EDRAM_SIZE);
    protected getBuffer() { return this.bytes; }
    protected getOffsetInBuffer(address: number) { return address - Memory.DEFAULT_FRAME_ADDRESS; }
    reset() {
        this.clearVramWrites();
        new Uint8Array(this.bytes).fill(0);
        return this;
    }
}

const memory = new WorkerVram();
const stats = new GpuStats();
let driver: WebGpuPspDrawDriver;
let shared: GeWorkerMemory;
let queue = Promise.resolve();

function configure(settings: GpuWorkerSettings) {
    const {width, height, ...options} = settings;
    const previous = driver.getFramebufferSize();
    const antialiasing = driver.antialiasing;
    Object.assign(driver, options);
    if (previous.width !== width || previous.height !== height || antialiasing !== driver.antialiasing) {
        driver.setFramebufferSize(width, height);
    }
}

async function receive(request: GpuWorkerRequest) {
    try {
        switch (request.kind) {
            case 'init':
                shared = new GeWorkerMemory(request.shared);
                driver = await WebGpuPspDrawDriver.create(request.canvas, stats, memory, false);
                break;
            case 'initLists': {
                Microtask.useMessageChannel = true;
                const {memory: ram} = createSharedMemory(request.ram);
                const mailbox = new GeListMailbox(request.mailbox);
                const port = request.port;
                const reply = (message: GeRendererReply) => port.postMessage(message);
                driver = await WebGpuPspDrawDriver.create(request.canvas, stats, ram, false, true);
                const present = (frame: Parameters<WebGpuPspDrawDriver['presentDisplay']>[0]) => {
                    const shown = driver.presentDisplay(frame);
                    mailbox.publishFrame(stats.presentedFrames, shown);
                };
                const lists = new GeListProcessor(ram, stats, mailbox, reply,
                    async (buffer, batches, frame) => {
                        present(frame);
                        await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches, true));
                        present(frame);
                    }, present);
                lists.gpu.drawBuffer.setTextureCapture(driver.captureTexture);
                let pending = Promise.resolve();
                port.onmessage = ({data}: MessageEvent<GeRendererRequest>) => {
                    pending = pending.then(async () => {
                        if (data.kind === 'restoreDisplay') {
                            await driver.reset();
                            driver.restoreFrame(data.frame);
                        } else if (data.kind === 'hostDraw') {
                            ram.setEdramTranslation(data.vram.translation);
                            ram.invalidateVramRanges(data.vram.writes);
                            present(data.frame);
                            await driver.drawBatchesTransfer(data.transfer);
                            ram.flushVramWrites();
                            present(data.frame);
                            reply({kind: 'hostDrawDone', sequence: data.sequence});
                        } else {
                            lists.handle(data);
                        }
                    }).catch(error => reply({kind: 'error', message: String(error)}));
                };
                break;
            }
            case 'draw': {
                memory.setEdramTranslation(request.translation);
                shared.applyInput(memory);
                configure(request.settings);
                driver.presentDisplay(request.display);
                stats.textureChecks = stats.textureBytesChecked = 0;
                await driver.drawBatchesTransfer(request.transfer);
                const displayMatches = driver.presentDisplay(request.display);
                shared.storeOutput(memory);
                const frame = driver.captureFrame();
                shared.vertexState.set(frame.normal, 0);
                shared.vertexState.set(frame.texcoord, 3);
                shared.vertexState.set(frame.transferNormal, 5);
                shared.vertexState.set(frame.transferTexcoord, 8);
                shared.status[GeResult.Buffers] = stats.webgpuBufferCount;
                shared.status[GeResult.UploadBytes] = stats.webgpuUploadBytes;
                shared.status[GeResult.TextureChecks] = stats.textureChecks;
                shared.status[GeResult.TextureBytes] = stats.textureBytesChecked;
                shared.status[GeResult.PresentedFrames] = stats.presentedFrames;
                shared.status[GeResult.DisplayMatches] = Number(displayMatches);
                shared.status[GeResult.Failed] = 0;
                shared.publish(request.sequence);
                return;
            }
            case 'reset':
                await driver.reset();
                memory.reset();
                break;
            case 'present':
                self.postMessage({id: request.id, shown: driver.presentDisplay(request.frame), frames: stats.presentedFrames});
                return;
            case 'redraw':
                configure(request.settings);
                driver.redrawLastTransfer();
                break;
            case 'restore':
                await driver.reset();
                memory.setEdramTranslation(request.translation);
                memory.writeUint8Array(Memory.DEFAULT_FRAME_ADDRESS, request.vram);
                if (request.frame) driver.restoreFrame(request.frame);
                break;
        }
        self.postMessage({id: request.id});
    } catch (error) {
        if (request.kind === 'draw') {
            console.error('GE worker rendering failed', error);
            shared.status[GeResult.Failed] = 1;
            shared.publish(request.sequence);
        } else {
            self.postMessage({id: request.id, error: String(error)});
        }
    }
}

self.addEventListener('message', (event: MessageEvent<GpuWorkerRequest>) => {
    queue = queue.then(() => receive(event.data));
});
