import './global';
import {NetManager} from '../hle/manager/net';
import {workerAdhoc} from './adhoc_port';
import {PspControllerContributor} from '../core/controller';
import {OptimizedDrawBufferTransfer, type BatchesTransfer, type DisplayFrameState} from '../core/gpu/gpu_vertex';
import {WebGpuPspDrawDriver} from '../core/gpu/webgpu/driver';
import {createSharedMemory, workerVramPages} from '../core/memory';
import {readGameExecutionInfo} from '../format/game_info';
import {type AsyncStream, BufferedAsyncStream, FileAsyncStream, UrlAsyncStream} from '../global/stream';
import {Microtask} from '../global/utils';
import {ButtonPreference} from '../hle/structs';
import {EmulatorUI} from '../ui/emulator_ui';
import {setConsoleLogLevel} from '../ui/developer_console';
import type {SystemMessageOptions, SystemMessageResult} from './context';
import {Emulator, saveStateSlots} from './emulator';
import {type EmulatorWorkerReply, type EmulatorWorkerRequest, WorkerInput} from './emulator_worker_protocol';
import {GeListClient} from './ge_list_client';
import {GeListMailbox} from './ge_list_protocol';
import {configureGpuDriver} from './gpu_worker_protocol';
import {playerAssetUrl} from './player_execution';
import {workerSaveMirror} from './save_mirror_port';
import {connectWasmCompiler} from './wasm_compiler_client';

Microtask.useMessageChannel = true;
const reply = (message: EmulatorWorkerReply, transfer: Transferable[] = []) => self.postMessage(message, {transfer});
const describeError = (error: unknown) => error instanceof Error ? error.message : String(error);
let runtime: WorkerRuntime | undefined;
let prepared: {stream: AsyncStream; url: string} | undefined;

self.addEventListener('message', async (event: MessageEvent<EmulatorWorkerRequest>) => {
    const request = event.data;
    if (request.kind === 'debugLogLevel') {
        setConsoleLogLevel(request.level);
    } else if (request.kind === 'prepare') {
        // Keep the open stream here so URL launches probe and boot from one download.
        try {
            const source = request.source;
            const stream = typeof source === 'string' ? await UrlAsyncStream.fromUrlAsync(source)
                : new BufferedAsyncStream(new FileAsyncStream(source));
            const execution = await readGameExecutionInfo(stream);
            prepared = {stream, url: typeof source === 'string' ? source : '.'};
            reply({kind: 'result', id: request.id, slots: [], ...execution});
        } catch (error) {
            reply({kind: 'result', id: request.id, slots: [], error: describeError(error)});
        }
    } else if (request.kind === 'start') {
        try {
            if (!prepared) throw new Error('Missing boot stream.');
            NetManager.adhocFactory = request.adhoc ? workerAdhoc(request.adhoc) : undefined;
            NetManager.gameSharingFactory = request.gameSharing ? workerAdhoc(request.gameSharing) : undefined;
            runtime = new WorkerRuntime(request);
            void runtime.start(request, prepared.stream, prepared.url);
            prepared = undefined;
        } catch (error) {
            reply({kind: 'result', id: request.id, slots: [], error: describeError(error)});
        }
    } else runtime?.handle(request);
});

class SharedInputContributor extends PspControllerContributor {
    constructor(private input: WorkerInput) { super(); }
    computeFrame() { this.input.read(this.data); }
}

class WorkerRuntime {
    readonly emulator: Emulator;
    private readonly mailbox: GeListMailbox;
    private readonly gePort?: MessagePort;
    private driver?: WebGpuPspDrawDriver;
    private readonly input: SharedInputContributor;
    private ge?: GeListClient;
    private remote = false;
    private graphicsReady = false;
    private preparing = Promise.resolve();
    private rendering = false;
    private displayMatched?: boolean;
    private presentedFrames = 0;
    private displayFrame?: DisplayFrameState;
    private token = 0;
    private readonly sounds = new Map<number, () => void>();
    private readonly dialogs = new Map<number, (answer: SystemMessageResult) => void>();
    private failure?: Error;

    constructor(launch: Extract<EmulatorWorkerRequest, {kind: 'start'}>) {
        this.gePort = launch.ge instanceof MessagePort ? launch.ge : undefined;
        this.input = new SharedInputContributor(new WorkerInput(launch.input));
        const {memory} = createSharedMemory(launch.ram, launch.mainRamSize);
        this.mailbox = new GeListMailbox(launch.mailbox, workerVramPages(memory));
        const emulator = this.emulator = new Emulator(memory);
        emulator.onGuestBreakpoint = hit => reply({kind: 'breakpointHit', hit});
        emulator.onStandby = () => reply({kind: 'standby'});
        if (launch.saves) emulator.saveMirror = workerSaveMirror(launch.saves);
        emulator.canvas = launch.canvas;
        // Preserve the host references in saves created by the main-thread player.
        emulator.webgpu_canvas = launch.ge instanceof MessagePort ? new OffscreenCanvas(0, 0) : launch.ge.canvas;
        emulator.config.language = launch.language;
        if (launch.nickname !== undefined) emulator.setNickname(launch.nickname);
        emulator.cpuConfig.backend = launch.backend;
        if (launch.backend === 'wasm') {
            const base = self.location.href;
            try {
                emulator.cpuConfig.compileWasmRegions = connectWasmCompiler(new Worker(playerAssetUrl('wasm_compiler_worker.js', base, base)));
            } catch {
                // Keep using the CPU worker's compiler if workers cannot be nested.
            }
        }
        emulator.cpuConfig.vfpuPrecision = launch.precision;
        emulator.cpuConfig.emulateDataCache = launch.emulateDataCache;
        emulator.showSystemMessage = (message, options) => this.showDialog(message, options);
        emulator.dismissSystemMessages = () => this.dismissDialogs();
        EmulatorUI.showError = message => this.showDialog(message);
        emulator.onPic0.add(data => reply({kind: 'gameIcon', data}, [data.buffer as ArrayBuffer]));
        emulator.camera.onRequest = request => reply({kind: 'cameraRequest', request});
        emulator.microphone.onRequest = token => reply({kind: 'microphoneRequest', token});
        emulator.gps.onRequest = token => reply({kind: 'gpsRequest', token});
        emulator.onRuntimeStarted = () => this.startGraphics();
        emulator.onStateSlotsChanged = () => reply({kind: 'stateSlots', slots: saveStateSlots.filter(slot => emulator.hasStateInSlot(slot))});
        emulator.captureDisplayFrame = () => this.driver && this.mailbox.frames ? this.driver.captureFrame() : this.displayFrame;
        emulator.prepareDisplaySave = () => this.prepareSave();
        emulator.prepareDisplayRestore = preserveVram => this.prepareRestore(preserveVram);
        emulator.restoreDisplayFrame = async frame => {
            if (frame) {
                if (this.driver) this.driver.restoreFrame(frame);
                else await this.ge?.restoreDisplay(frame);
            }
            // Reattach while the restored guest is paused and its GE can still be idle.
            this.attachGe();
        };
        emulator.onDrawBatches.add(async (buffer, batches) => {
            const gpu = emulator.gpu;
            const display = emulator.display;
            const driver = this.driver;
            let localTransfer: BatchesTransfer | undefined;
            this.rendering = true;
            try {
                if (driver) buffer.setRenderer(driver);
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(buffer, batches, !!driver);
                if (driver) localTransfer = transfer;
                if (!driver || !this.graphicsReady) await this.preparing;
                if (!this.graphicsReady || gpu !== emulator.gpu) return;
                if (driver) {
                    if (this.mailbox.frames && !gpu.freezing.value) this.present();
                    localTransfer = undefined;
                    await driver.drawBatchesTransfer(transfer);
                } else await this.ge!.drawHostBatches(display.getFrameBuffer(false), transfer);
            } catch (error) {
                this.fail(error);
            } finally {
                if (localTransfer) OptimizedDrawBufferTransfer.release(localTransfer);
                this.rendering = false;
                gpu.sync();
                if (gpu === emulator.gpu) this.present();
            }
        });
        emulator.audio.onStart.add(channel => reply({kind: 'audioStart', channel}));
        emulator.audio.onStop.add(channel => reply({kind: 'audioStop', channel}));
        emulator.audio.onPlayDataAsync.add((channel, channels, samples, left, right) => new Promise<number>(resolve => {
            const token = ++this.token;
            const data = samples.slice();
            this.sounds.set(token, () => resolve(0));
            reply({kind: 'audio', token, channel, channels, data, left, right, rate: emulator.audio.getChannelFrequency(channel),
                realtime: emulator.audio.isClockedChannel(channel), guestMs: emulator.context.threadManager.clock.microseconds / 1000}, [data.buffer]);
        }));
    }

    private fail(error: unknown) {
        if (this.failure) return;
        this.failure = error instanceof Error ? error : new Error(String(error));
        this.emulator.stop();
        reply({kind: 'error', message: this.failure.message});
    }

    private startGraphics() {
        const {gpu, controller, display} = this.emulator;
        this.remote = false;
        this.graphicsReady = false;
        this.displayMatched = undefined;
        this.presentedFrames = this.mailbox.presentedFrames;
        if (!controller.getContributors().includes(this.input)) controller.addContributor(this.input);
        if (this.driver) this.preparing = this.driver.reset();
        else if (this.ge) this.preparing = this.ge.reset(gpu);
        else this.ge = new GeListClient(this.gePort!, this.mailbox, gpu, this.emulator.memory, error => this.fail(error));
        display.setHostVblankCallback(() => {
            const activity = display.hostDisplayActivity!;
            this.mailbox.publishDisplayActivity(activity.vblanks, activity.flips);
            return this.present();
        });
        display.setHostCanvasFrameCallback(() => this.mailbox.addCanvasFrame());
        this.preparing.then(() => {
            if (gpu !== this.emulator.gpu || this.failure) return;
            this.graphicsReady = true;
            this.attachGe();
        }, error => this.fail(error));
    }

    private attachGe() {
        if (!this.graphicsReady || this.remote || this.rendering || !this.ge || this.failure) return;
        const {gpu, context} = this.emulator;
        const state = gpu.captureIdleState();
        if (!state) return;
        // Commands posted after the restore see this state even while the worker is acknowledging it.
        void this.ge.restoreIdleState(state).catch(error => this.fail(error));
        for (const [id, callback] of gpu.callbacks.entries()) this.ge.publishCallback(id, callback);
        context.setGeBackend(this.ge);
        this.remote = true;
    }

    private present() {
        if (!this.graphicsReady) return false;
        this.attachGe();
        const {display, gpu} = this.emulator;
        if (this.remote) this.ge!.vblank(display.getFrameBuffer(false));
        else if (this.driver && !gpu.freezing.value) {
            const shown = this.driver.presentDisplay(display.getFrameBuffer(false));
            this.mailbox.publishFrame(this.driver.stats.presentedFrames, shown, this.driver.stats.generatedFrames);
        }
        const matched = this.mailbox.displayMatches;
        if (matched !== this.displayMatched) {
            this.displayMatched = matched;
            display.setEnabledDisplay(!matched);
            reply({kind: 'display', webGpu: matched});
        }
        const frames = this.mailbox.presentedFrames;
        const presented = frames > this.presentedFrames;
        this.presentedFrames = frames;
        return presented;
    }

    private async prepareSave() {
        if (this.driver) return true;
        const ge = this.ge!;
        if (this.remote) {
            const state = await ge.captureIdleState();
            if (!state) return false;
            await ge.flushVram();
            this.emulator.gpu.restoreIdleState(state);
        }
        this.displayFrame = this.mailbox.frames ? await ge.captureDisplay() : undefined;
        return true;
    }

    private async prepareRestore(preserveVram = false) {
        const {context, gpu} = this.emulator;
        this.graphicsReady = false;
        if (this.driver) {
            await this.driver.reset(preserveVram);
            this.graphicsReady = true;
            return;
        }
        if (preserveVram && this.remote) await this.ge!.flushVram();
        this.remote = false;
        context.setGeBackend();
        await this.ge!.reset(gpu, {keepTextures: !preserveVram, discardVram: !preserveVram});
        this.graphicsReady = true;
    }

    private showDialog(message: string, allOptions: SystemMessageOptions = {}) {
        const {signal, ...options} = allOptions;
        if (signal?.aborted) return Promise.resolve(undefined);
        return new Promise<SystemMessageResult>(resolve => {
            const token = ++this.token;
            const abort = () => { reply({kind: 'dismissDialog', token}); this.dialogs.get(token)?.(undefined); };
            signal?.addEventListener('abort', abort, {once: true});
            this.dialogs.set(token, answer => {
                this.dialogs.delete(token);
                signal?.removeEventListener('abort', abort);
                resolve(answer);
            });
            const ports = [options.progress, options.savedata?.screenshotPreviews].filter((port): port is MessagePort => !!port);
            reply({kind: 'dialog', token, message, options: {language: this.emulator.config.language,
                swapButtons: this.emulator.config.buttonPreference === ButtonPreference.JAP, ...options}},
                ports);
        });
    }

    private dismissDialogs() {
        if (!this.dialogs.size) return;
        for (const finish of this.dialogs.values()) finish(undefined);
        reply({kind: 'dismissDialog'});
    }

    async start(request: Extract<EmulatorWorkerRequest, {kind: 'start'}>, stream: AsyncStream, url: string) {
        try {
            if (!(request.ge instanceof MessagePort)) {
                const {canvas, settings, presentation} = request.ge;
                this.driver = await WebGpuPspDrawDriver.create(canvas, this.emulator.gpuStats, this.emulator.memory, false, true);
                if (request.profileShaders) this.driver.startShaderProfile();
                configureGpuDriver(this.driver, settings);
                if (presentation) this.driver.setPresentation(presentation);
            }
            await this.emulator.loadAndExecuteAsync(stream, url, undefined, undefined, request.sharedGame, request.resumeState);
            if (this.failure) throw this.failure;
            this.result(request.id, undefined, this.emulator.context.gameTitle);
        } catch (error) {
            this.result(request.id, error);
        }
    }

    handle(request: Exclude<EmulatorWorkerRequest, {kind: 'prepare' | 'start'}>) {
        switch (request.kind) {
            case 'graphics': {
                const {id, control} = request;
                const driver = this.driver;
                try {
                    if (!driver) throw new Error('The local graphics device is not ready.');
                    switch (control.kind) {
                        case 'redraw': configureGpuDriver(driver, control.settings); driver.redrawLastTransfer(); break;
                        case 'presentation': driver.setPresentation(control.settings, control.size); break;
                        case 'listStats': {
                            const {onStats: _signal, ...stats} = driver.stats;
                            reply({kind: 'graphics', result: {id, stats}});
                            return;
                        }
                        case 'shaderProfileStart': driver.startShaderProfile(); break;
                        case 'shaderProfileStop':
                            void driver.stopShaderProfile().then(
                                shaderProfile => reply({kind: 'graphics', result: {id, shaderProfile}}),
                                error => reply({kind: 'graphics', result: {id, error: describeError(error)}}));
                            return;
                        case 'freezeLists': this.emulator.gpu.freezing.value = control.frozen; break;
                        case 'dumpLists': this.emulator.gpu.dumpCommands(); break;
                    }
                    reply({kind: 'graphics', result: {id}});
                } catch (error) {
                    reply({kind: 'graphics', result: {id, error: describeError(error)}});
                }
                break;
            }
            case 'audioDone':
                this.sounds.get(request.token)?.();
                this.sounds.delete(request.token);
                break;
            case 'dialogDone': this.dialogs.get(request.token)?.(request.answer); break;
            case 'battery': this.emulator.setBatteryInfo(request.info); break;
            case 'cameraInput':
                this.emulator.camera.receive(request.input);
                if (request.input.jpeg) reply({kind: 'cameraFrameReceived'});
                break;
            case 'microphoneInput':
                this.emulator.microphone.receive(request.input);
                if ('samples' in request.input) reply({kind: 'microphoneSamplesReceived'});
                break;
            case 'gpsInput': this.emulator.gps.receive(request.input); break;
            case 'language': this.emulator.config.language = request.language; break;
            case 'nickname': this.emulator.setNickname(request.nickname); break;
            case 'fastForward': this.emulator.setFastForward(request.enabled); break;
            case 'pause': this.emulator.setPaused(request.paused); break;
            case 'powerSwitch': this.emulator.pressPowerSwitch(); break;
            case 'precision': this.emulator.cpuConfig.vfpuPrecision = request.precision; break;
            case 'dataCache':
                this.emulator.cpuConfig.emulateDataCache = request.enabled;
                this.emulator.memory.setDataCacheEnabled(request.enabled);
                break;
            case 'captureSnapshot':
                void this.emulator.captureSnapshot(request.restart).then(data => this.result(request.id, undefined, undefined, data),
                    error => this.result(request.id, error));
                break;
            case 'restoreSnapshot':
                void this.emulator.restoreSnapshot(request.snapshot).then(() => this.result(request.id),
                    error => this.result(request.id, error));
                break;
            case 'debugBreakpoints':
                try {
                    reply({kind: 'result', id: request.id, slots: saveStateSlots.filter(slot => this.emulator.hasStateInSlot(slot)),
                        debugState: this.emulator.debugBreakpoints(request.addresses)});
                } catch (error) { this.result(request.id, error); }
                break;
            case 'debugStep':
                try {
                    this.emulator.stepGuestInstruction();
                    this.result(request.id);
                } catch (error) { this.result(request.id, error); }
                break;
            case 'refreshSlots':
                void this.emulator.refreshStateSlots().then(() => this.result(request.id), error => this.result(request.id, error));
                break;
            case 'load':
            case 'save': {
                const operation = request.kind === 'load' ? this.emulator.loadState(request.slot) : this.emulator.saveState(request.slot);
                void operation.then(() => this.result(request.id), error => this.result(request.id, error));
                break;
            }
        }
    }

    private result(id: number, error?: unknown, title?: string, resumeState?: ArrayBuffer) {
        reply({kind: 'result', id, error: error == null ? undefined : describeError(error), title, resumeState,
            slots: saveStateSlots.filter(slot => this.emulator.hasStateInSlot(slot))}, resumeState ? [resumeState] : []);
    }
}
