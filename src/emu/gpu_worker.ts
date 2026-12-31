import './global';
import {GpuStats} from '../core/gpu/gpu_stats';
import {OptimizedDrawBufferTransfer} from '../core/gpu/gpu_vertex';
import {WebGpuPspDrawDriver} from '../core/gpu/webgpu/driver';
import {createSharedMemory, Memory, workerVramPages} from '../core/memory';
import {isWebKit} from '../global/browser';
import {Microtask} from '../global/utils';
import {GeListMailbox, type GeRendererMessage, type GeRendererReply} from './ge_list_protocol';
import {GeListProcessor} from './ge_list_processor';
import {configureGpuDriver, GeResult, GeWorkerMemory, type GpuWorkerRequest, type GpuWorkerStats} from './gpu_worker_protocol';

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
let listProcessor: GeListProcessor | undefined;
let listStats: GpuWorkerStats | undefined;
let queue = Promise.resolve();

async function receive(request: GpuWorkerRequest) {
    try {
        switch (request.kind) {
            case 'init':
                shared = new GeWorkerMemory(request.shared);
                driver = await WebGpuPspDrawDriver.create(request.canvas, stats, memory, false);
                break;
            case 'initLists': {
                Microtask.useMessageChannel = true;
                const {memory: ram} = createSharedMemory(request.ram, request.mainRamSize);
                const mailbox = new GeListMailbox(request.mailbox, workerVramPages(ram));
                const webKit = isWebKit();
                const port = request.port;
                const reply = (message: GeRendererReply) => port.postMessage(message);
                driver = await WebGpuPspDrawDriver.create(request.canvas, stats, ram, false, true);
                const present = (frame: Parameters<WebGpuPspDrawDriver['presentDisplay']>[0]) => {
                    const shown = driver.presentDisplay(frame);
                    mailbox.publishFrame(stats.presentedFrames, shown, stats.generatedFrames);
                };
                let completedPortOrder = 0;
                const takeTailEnqueue = webKit ? (translation: number) => mailbox.takeCommand(completedPortOrder, translation) : undefined;
                const createLists = () => {
                    const lists: GeListProcessor = new GeListProcessor(ram, stats, mailbox, reply,
                        (buffer, batches) => driver.drawBatchesTransfer(
                            OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches, 'ge-worker'), lists.gpu.state),
                        present, webKit, takeTailEnqueue);
                    lists.gpu.drawBuffer.setRenderer(driver);
                    lists.gpu.drawBuffer.reuseContextPages();
                    return lists;
                };
                listProcessor = createLists();
                stats.onStats.add(({onStats: _signal, ...counters}) => { listStats = counters; });
                let pending = Promise.resolve();
                const schedule = (operation: () => void | Promise<void>) => {
                    pending = pending.then(operation).catch(error => reply({kind: 'error', message: String(error)}));
                };
                const drainCommand = () => {
                    const command = mailbox.takeCommand(completedPortOrder);
                    if (command) return listProcessor!.handle(command);
                };
                port.onmessage = ({data}: MessageEvent<GeRendererMessage>) => {
                    schedule(async () => {
                        try {
                            if (data.kind === 'restoreDisplay') {
                                await driver.reset(true);
                                driver.restoreFrame(data.frame);
                                reply({kind: 'displayRestored', sequence: data.sequence});
                            } else if (data.kind === 'captureDisplay') {
                                const frame = driver.captureFrame();
                                reply({kind: 'displayCaptured', sequence: data.sequence, frame});
                            } else if (data.kind === 'resetLists') {
                                listProcessor?.close();
                                await driver.reset(data.keepTextures);
                                if (data.discardVram) ram.discardPendingVramWrites();
                                listProcessor = createLists();
                                mailbox.pendingVram.fill(0);
                                mailbox.publishFrame(stats.presentedFrames, false, stats.generatedFrames);
                                reply({kind: 'listsReset', sequence: data.sequence});
                            } else if (data.kind === 'hostDraw') {
                                ram.setEdramTranslation(data.vram.translation);
                                ram.invalidateVramRanges(data.vram.writes);
                                present(data.frame);
                                await driver.drawBatchesTransfer(data.transfer);
                                ram.flushVramWrites();
                                present(data.frame);
                                reply({kind: 'hostDrawDone', sequence: data.sequence});
                            } else {
                                const handled = listProcessor!.handle(data);
                                if (data.portOrder === undefined) return handled;
                                await handled;
                            }
                        } finally {
                            if (data.portOrder !== undefined) {
                                completedPortOrder = data.portOrder;
                                // A command waiting on the port can run in the same turn.
                                await drainCommand();
                            }
                        }
                    });
                };
                if (webKit) void mailbox.listenForRendererWakeups(() => schedule(drainCommand));
                break;
            }
            case 'draw': {
                memory.setEdramTranslation(request.translation);
                shared.applyInput(memory);
                configureGpuDriver(driver, request.settings);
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
                self.postMessage({id: request.id, shown: driver.presentDisplay(request.frame), frames: stats.presentedFrames,
                    generated: stats.generatedFrames});
                return;
            case 'presentation':
                driver.setPresentation(request.settings, request.size);
                break;
            case 'redraw':
                configureGpuDriver(driver, request.settings);
                driver.redrawLastTransfer();
                break;
            case 'listStats': {
                const {onStats: _signal, ...current} = stats;
                self.postMessage({id: request.id, stats: {...(listStats ?? current), presentedFrames: current.presentedFrames,
                    webgpuBufferCount: current.webgpuBufferCount, webgpuUploadBytes: current.webgpuUploadBytes,
                    textureChecks: current.textureChecks, textureBytesChecked: current.textureBytesChecked}});
                return;
            }
            case 'shaderProfileStart': driver.startShaderProfile(); break;
            case 'shaderProfileStop':
                self.postMessage({id: request.id, shaderProfile: await driver.stopShaderProfile()});
                return;
            case 'freezeLists':
                if (listProcessor) listProcessor.gpu.freezing.value = request.frozen;
                break;
            case 'dumpLists': listProcessor?.gpu.dumpCommands(); break;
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
