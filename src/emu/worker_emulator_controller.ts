import {NetManager} from '../hle/manager/net';
import type {SharedGameLaunch} from './game_sharing';
import {serveAdhoc} from './adhoc_port';
import type {CameraInput, CameraRequest} from '../core/camera';
import type {MicrophoneInput} from '../core/microphone';
import type {GpsInput} from '../core/gps';
import type {TextureScaling} from '../core/gpu/webgpu/texture_scaler';
import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import {SceCtrlData, type PspCtrlButtons} from '../core/controller';
import {CpuConfig, type CpuBackend} from '../core/cpu/cpu_core';
import type {GuestBreakpointHit} from '../core/cpu/guest_debugger';
import {GpuStats} from '../core/gpu/gpu_stats';
import {defaultFastBlend16Bit} from '../core/gpu/webgpu/commands';
import {allocateWorkerRam, Memory} from '../core/memory';
import {isWebKit} from '../global/browser';
import {Signal0} from '../global/utils';
import type {PspLanguages} from '../hle/structs';
import {Config} from '../hle/config';
import {Html5Audio2} from '../html5/Html5Audio';
import {Html5Battery} from '../html5/Html5Battery';
import {Html5Gamepad} from '../html5/Html5Gamepad';
import {Html5Icons} from '../html5/Html5Icons';
import {Html5Keyboard} from '../html5/Html5Keyboard';
import {Html5Touch} from '../html5/Html5Touch';
import {EmulatorUI, SystemDialogs} from '../ui/emulator_ui';
import type {ConsoleLogLevel} from '../ui/developer_console';
import {DebugOverlay, type DebugRenderer} from './emulator_overlay';
import {type EmulatorWorkerReply, type EmulatorWorkerRequest, WorkerInput} from './emulator_worker_protocol';
import {GeListMailbox} from './ge_list_protocol';
import {playerAssetUrl, useUnifiedWorker, type GeWorkerMode} from './player_execution';
import {serveSaveMirror} from './save_mirror_port';
import type {SaveMirror} from '../hle/vfs/vfs_storage';
import type {GpuPlayerControl, GpuWorkerReply} from './gpu_worker_protocol';

type CpuResult = Extract<EmulatorWorkerReply, {kind: 'result'}>;
type MicrophoneSamples = Extract<MicrophoneInput, {samples: Float32Array}>;
interface Reply<T> {resolve: (reply: T) => void; reject: (error: Error) => void}

const maxQueuedMicrophoneSeconds = 0.125;

function appendMicrophoneSamples(queued: MicrophoneSamples | undefined, input: MicrophoneSamples): MicrophoneSamples {
    const {samples, sampleRate, token} = input;
    // Keep the connection signal even when the queue drops the first PCM block.
    const connect = input.connect ?? (queued?.token === token ? queued.connect : undefined);
    const next = connect === input.connect ? input : {...input, connect};
    const capacity = Math.floor(sampleRate * maxQueuedMicrophoneSeconds);
    if (samples.length > capacity) return {...next, samples: samples.slice(-capacity)};
    if (!queued || queued.token !== token || queued.sampleRate !== sampleRate || samples.length === capacity) return next;
    const kept = Math.min(queued.samples.length, capacity - samples.length);
    const data = new Float32Array(kept + samples.length);
    data.set(queued.samples.subarray(queued.samples.length - kept));
    data.set(samples, kept);
    return {...next, samples: data};
}

interface PlayerSession {
    cpu: Worker;
    ge?: Worker;
    input: WorkerInput;
    mailbox: GeListMailbox;
    audio: Set<number>;
    cameraFramePending?: boolean;
    microphoneSamplesPending?: boolean;
    queuedMicrophoneSamples?: MicrophoneSamples;
    saves?: MessagePort;
    closeAdhoc?: () => void;
    closeGameSharing?: () => void;
    dialogs: Map<number, AbortController>;
    cpuReplies: Map<number, Reply<CpuResult>>;
    geReplies: Map<number, Reply<GpuWorkerReply>>;
}

export class WorkerEmulatorController implements DebugRenderer {
    onGuestBreakpoint?: (hit: GuestBreakpointHit) => void;
    readonly stats = new GpuStats();
    readonly onDraw = new Signal0();
    readonly supportsLazyReadback = true;
    enableLazyReadback = true;
    enableColors = true;
    enableTextures = true;
    enableSkinning = true;
    enableBilinear = true;
    textureScaling: TextureScaling = 'off';
    preciseBlending = false;
    fastBlend16Bit: boolean = defaultFastBlend16Bit;
    antialiasing = false;
    drawRatio = 1;

    private readonly audio = new Html5Audio2();
    private language = Config.detectLanguage();
    private nickname?: string;
    private debugLogLevel?: ConsoleLogLevel;
    private readonly cpuConfig = new CpuConfig();
    private readonly input = new SceCtrlData();
    private readonly gamepad = new Html5Gamepad();
    private readonly keyboard = new Html5Keyboard();
    private readonly touch: Html5Touch;
    private readonly dialogs: SystemDialogs;
    private readonly overlay: DebugOverlay;
    private width: number;
    private height: number;
    private sequence = 0;
    private session?: PlayerSession;
    private presentation?: PresentationSettings;
    private geReady = false;
    private savedSlots = new Set<number>();
    onStateSlotsChanged?: () => void;
    onSessionFailed?: () => void;
    onStandby?: () => void;
    onCameraRequest?: (request?: CameraRequest) => void;
    onMicrophoneRequest?: (token?: number) => void;
    onGpsRequest?: (token?: number) => void;
    sendCamera(input: CameraInput) {
        const session = this.session;
        if (!session) return;
        // Bound camera work when the emulated CPU stalls. Disconnects always pass through.
        if (input.jpeg) {
            if (session.cameraFramePending) return;
            session.cameraFramePending = true;
        }
        const message: EmulatorWorkerRequest = {kind: 'cameraInput', input};
        session.cpu.postMessage(message, input.jpeg ? [input.jpeg.buffer as ArrayBuffer] : []);
    }
    sendMicrophone(input: MicrophoneInput) {
        const session = this.session;
        if (!session) return;
        const message: EmulatorWorkerRequest = {kind: 'microphoneInput', input};
        if ('samples' in input) {
            if (session.microphoneSamplesPending) {
                session.queuedMicrophoneSamples = appendMicrophoneSamples(session.queuedMicrophoneSamples, input);
                return;
            }
            session.cpu.postMessage(message, [input.samples.buffer as ArrayBuffer]);
            session.microphoneSamplesPending = true;
        } else {
            session.queuedMicrophoneSamples = undefined;
            session.cpu.postMessage(message);
        }
    }
    sendGps(input: GpsInput) {
        const message: EmulatorWorkerRequest = {kind: 'gpsInput', input};
        this.session?.cpu.postMessage(message);
    }
    private inputBlocked = false;
    private menuOpen = false;
    private frame = 0;
    private statsTimer?: number;
    private geWorkerMode: GeWorkerMode = 'auto';

    constructor(private canvas: HTMLCanvasElement, private webgpuCanvas: HTMLCanvasElement, touchControls: HTMLElement,
                debugTools: HTMLElement, systemDialog: HTMLDialogElement) {
        this.width = webgpuCanvas.width;
        this.height = webgpuCanvas.height;
        this.touch = new Html5Touch(touchControls);
        this.dialogs = new SystemDialogs(systemDialog, blocked => {
            this.inputBlocked = blocked;
            if (blocked) this.session?.input.publish(0, 128, 128);
        });
        EmulatorUI.showError = message => this.dialogs.show(message, {language: this.language});
        this.overlay = new DebugOverlay(debugTools, this, this.cpuConfig,
            frozen => { this.sendSettings({kind: 'freezeLists', frozen}); if (frozen) this.redrawLastTransfer(); },
            () => this.sendSettings({kind: 'dumpLists'}),
            precision => this.sendCpu({kind: 'precision', precision}),
            enabled => this.sendCpu({kind: 'dataCache', enabled}));
        Html5Battery.registerAndSetCallback(info => this.sendCpu({kind: 'battery', info}));
        // A message to the CPU worker cannot interrupt a synchronous GE wait.
        const visibility = () => this.session?.mailbox.setPageHidden(document.hidden);
        const suspend = () => this.session?.mailbox.setPageHidden(true);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pagehide', suspend);
        window.addEventListener('pageshow', visibility);
        document.addEventListener('freeze', suspend);
        document.addEventListener('resume', visibility);
    }

    private request<T extends CpuResult | GpuWorkerReply, M extends {kind: string}>(worker: Worker, replies: Map<number, Reply<T>>,
            message: M, transfer: Transferable[]) {
        return new Promise<T>((resolve, reject) => {
            const id = ++this.sequence;
            replies.set(id, {resolve, reject});
            try { worker.postMessage({...message, id}, transfer); }
            catch (error) { replies.delete(id); reject(error); }
        });
    }

    private complete<T extends {id: number; error?: string}>(replies: Map<number, Reply<T>>, message: T) {
        const request = replies.get(message.id);
        if (!request) return;
        replies.delete(message.id);
        if (message.error !== undefined) request.reject(new Error(message.error));
        else request.resolve(message);
    }

    private receive(session: PlayerSession, message: EmulatorWorkerReply) {
        if (this.session !== session) return;
        switch (message.kind) {
            case 'graphics': this.complete(session.geReplies, message.result); break;
            case 'cameraRequest': this.onCameraRequest?.(message.request); break;
            case 'cameraFrameReceived': session.cameraFramePending = false; break;
            case 'microphoneRequest': this.onMicrophoneRequest?.(message.token); break;
            case 'microphoneSamplesReceived': {
                session.microphoneSamplesPending = false;
                const queued = session.queuedMicrophoneSamples;
                session.queuedMicrophoneSamples = undefined;
                if (queued) this.sendMicrophone(queued);
                break;
            }
            case 'gpsRequest': this.onGpsRequest?.(message.token); break;
            case 'stateSlots':
                this.savedSlots = new Set(message.slots);
                this.onStateSlotsChanged?.();
                break;
            case 'result':
                this.savedSlots = new Set(message.slots);
                this.complete(session.cpuReplies, message);
                break;
            case 'audioStart':
                session.audio.add(message.channel);
                this.audio.startChannel(message.channel);
                break;
            case 'audioStop':
                session.audio.delete(message.channel);
                this.audio.stopChannel(message.channel);
                break;
            case 'audio':
                session.audio.add(message.channel);
                void this.audio.playDataAsync(message.channel, message.channels, message.data, message.left, message.right,
                    message.rate, message.realtime, message.guestMs)
                    .finally(() => { if (this.session === session) this.sendCpu({kind: 'audioDone', token: message.token}); });
                break;
            case 'dialog': {
                const controller = new AbortController();
                session.dialogs.set(message.token, controller);
                void this.dialogs.show(message.message, {...message.options, signal: controller.signal}).then(answer => {
                    if (this.session !== session) return;
                    session.dialogs.delete(message.token);
                    this.sendCpu({kind: 'dialogDone', token: message.token, answer});
                });
                break;
            }
            case 'dismissDialog':
                if (message.token === undefined) this.dialogs.dismissAll();
                else session.dialogs.get(message.token)?.abort();
                break;
            case 'gameIcon': Html5Icons.setPic0(message.data); break;
            case 'display': this.showScreen(message.webGpu); break;
            case 'breakpointHit': this.onGuestBreakpoint?.(message.hit); break;
            case 'standby':
                this.stop();
                this.onStandby?.();
                break;
            case 'error': this.fail(session, new Error(message.message)); break;
        }
    }

    private fail(session: PlayerSession, error: Error) {
        if (this.session !== session) return;
        this.stop(error);
        this.onSessionFailed?.();
        void this.dialogs.show(error.message, {language: this.language});
    }

    private showScreen(webGpu: boolean) {
        this.canvas.style.display = webGpu ? 'none' : 'block';
        this.webgpuCanvas.style.display = webGpu ? 'block' : 'none';
    }

    private sampleInput = () => {
        if (!this.session) return;
        this.input.reset();
        if (!this.inputBlocked && !this.menuOpen) {
            for (const source of [this.keyboard, this.gamepad, this.touch]) {
                source.computeFrame();
                this.input.setToMerge(this.input, source.data);
            }
        }
        this.session.input.publish(this.input.buttons, this.input.lx, this.input.ly);
        this.frame = requestAnimationFrame(this.sampleInput);
    };

    private releaseCanvases() {
        // A WebGPU canvas cannot be transferred back after its worker has configured a context.
        const canvas = this.canvas.cloneNode() as HTMLCanvasElement;
        const webgpu = this.webgpuCanvas.cloneNode() as HTMLCanvasElement;
        this.canvas.replaceWith(canvas);
        this.webgpuCanvas.replaceWith(webgpu);
        this.canvas = canvas;
        this.webgpuCanvas = webgpu;
    }

    setGeWorkerMode(mode: GeWorkerMode) { this.geWorkerMode = mode; }

    async load(source: string | File, backend: CpuBackend, mirror?: SaveMirror, sharedGame?: SharedGameLaunch,
               resumeState?: ArrayBuffer, profileShaders = false) {
        this.stop();
        const cpu = new Worker(playerAssetUrl('emulator_worker.js'));
        const session: PlayerSession = {
            cpu, input: WorkerInput.create(), mailbox: GeListMailbox.create(),
            audio: new Set(), dialogs: new Map(), cpuReplies: new Map(), geReplies: new Map(),
        };
        this.session = session;
        if (this.debugLogLevel) this.sendCpu({kind: 'debugLogLevel', level: this.debugLogLevel});
        session.mailbox.setPageHidden(document.hidden);
        cpu.onmessage = ({data}: MessageEvent<EmulatorWorkerReply>) => this.receive(session, data);
        const handleErrors = (worker: Worker) => {
            worker.onerror = event => this.fail(session, new Error(event.message || 'The emulator worker stopped.'));
            worker.onmessageerror = () => this.fail(session, new Error('Could not read the emulator worker reply.'));
        };
        handleErrors(cpu);
        this.webgpuCanvas.width = this.width;
        this.webgpuCanvas.height = this.height;
        this.showScreen(false);
        const webgpu = this.webgpuCanvas.transferControlToOffscreen();
        const canvas = this.canvas.transferControlToOffscreen();
        this.keyboard.register();
        this.touch.register();
        this.sampleInput();
        try {
            const {extendedRam, discId} = await this.request(cpu, session.cpuReplies, {kind: 'prepare', source}, []);
            const unified = useUnifiedWorker(isWebKit(), discId, this.geWorkerMode);
            const channel = unified ? undefined : new MessageChannel();
            const ge = session.ge = unified ? cpu : new Worker(playerAssetUrl('gpu_worker.js'));
            if (channel) {
                ge.onmessage = ({data}: MessageEvent<GpuWorkerReply>) => this.complete(session.geReplies, data);
                handleErrors(ge);
            }
            const mainRamSize = extendedRam ? Memory.EXTENDED_RAM_SIZE : Memory.STANDARD_RAM_SIZE;
            const useWasmRam = backend === 'wasm' || (backend === 'javascript' && this.cpuConfig.vfpuPrecision === 'fast');
            const ram = allocateWorkerRam(useWasmRam, mainRamSize);
            if (channel) {
                await this.request(ge, session.geReplies, {kind: 'initLists', canvas: webgpu, ram, mainRamSize,
                    mailbox: session.mailbox.buffer, port: channel.port2}, [webgpu, channel.port2]);
                this.geReady = true;
                if (profileShaders) await this.startShaderProfile();
                this.redrawLastTransfer();
                if (this.presentation) this.setPresentation(this.presentation);
            }
            const transfer: Transferable[] = [canvas, channel?.port1 ?? webgpu];
            let saves: MessagePort | undefined;
            if (mirror) {
                const {port1, port2} = new MessageChannel();
                session.saves = port1;
                serveSaveMirror(port1, mirror);
                saves = port2;
                transfer.push(port2);
            }
            let adhoc: MessagePort | undefined;
            if (NetManager.adhocFactory) {
                const {port1, port2} = new MessageChannel();
                session.closeAdhoc = serveAdhoc(port1, NetManager.adhocFactory);
                adhoc = port2;
                transfer.push(port2);
            }
            let gameSharing: MessagePort | undefined;
            if (NetManager.gameSharingFactory) {
                const {port1, port2} = new MessageChannel();
                session.closeGameSharing = serveAdhoc(port1, NetManager.gameSharingFactory);
                gameSharing = port2;
                transfer.push(port2);
            }
            const result = await this.request(cpu, session.cpuReplies, {kind: 'start', mainRamSize, backend, saves, adhoc, gameSharing, sharedGame, resumeState,
                profileShaders,
                precision: this.cpuConfig.vfpuPrecision, emulateDataCache: this.cpuConfig.emulateDataCache,
                language: this.language, nickname: this.nickname, canvas, ram,
                mailbox: session.mailbox.buffer, input: session.input.buffer,
                ge: channel?.port1 ?? {canvas: webgpu, settings: this.graphicsSettings(), presentation: this.presentation}}, transfer);
            if (unified) {
                this.geReady = true;
                this.redrawLastTransfer();
                if (this.presentation) this.setPresentation(this.presentation);
            }
            this.overlay.setGameActive(true);
            if (result.title) document.title = `${result.title} - JSPspEmu`;
            return result.title;
        } catch (error) {
            if (session === this.session) this.stop();
            throw error;
        }
    }

    stop(error = new Error('The active game changed.')) {
        const session = this.session;
        if (!session) return;
        this.session = undefined;
        this.onCameraRequest?.();
        this.onMicrophoneRequest?.();
        this.onGpsRequest?.();
        this.geReady = false;
        session.cpu.terminate();
        session.closeAdhoc?.();
        session.closeGameSharing?.();
        session.saves?.close();
        if (session.ge !== session.cpu) session.ge?.terminate();
        for (const replies of [session.cpuReplies, session.geReplies]) {
            for (const reply of replies.values()) reply.reject(error);
            replies.clear();
        }
        for (const channel of session.audio) this.audio.stopChannel(channel);
        this.audio.setPaused(false);
        this.dialogs.dismissAll();
        cancelAnimationFrame(this.frame);
        this.keyboard.unregister();
        this.touch.unregister();
        this.savedSlots.clear();
        this.overlay.setGameActive(false);
        this.releaseCanvases();
    }

    showDeveloperTools(visible: boolean) {
        this.overlay.setVisible(visible);
        window.clearInterval(this.statsTimer);
        if (visible) this.statsTimer = window.setInterval(() => {
            const session = this.session;
            if (session && this.geReady) void this.requestGraphics(session, {kind: 'listStats'}).then(result => {
                if (this.session === session && result.stats) {
                    Object.assign(this.stats, result.stats);
                    this.stats.onStats.dispatch(this.stats);
                    this.onDraw.dispatch();
                }
            }, () => {});
        }, 250);
    }

    clearTouchControls() { this.touch.clear(); }
    setDebugButtons(buttons: PspCtrlButtons) { this.touch.debugButtons = buttons; }
    setFastForward(enabled: boolean) { this.sendCpu({kind: 'fastForward', enabled}); }
    setPaused(paused: boolean) {
        this.audio.setPaused(paused);
        this.sendCpu({kind: 'pause', paused});
    }
    pressPowerSwitch() { this.sendCpu({kind: 'powerSwitch'}); }
    setLanguage(language: PspLanguages) {
        this.language = language;
        this.sendCpu({kind: 'language', language});
    }
    setNickname(nickname: string) {
        this.nickname = nickname;
        this.sendCpu({kind: 'nickname', nickname});
    }

    setMenuOpen(open: boolean) {
        this.menuOpen = open;
        if (open) this.session?.input.publish(0, 128, 128);
    }
    focusSystemDialog() { return this.dialogs.focus(); }
    get presentedFrames() { return this.session?.mailbox.presentedFrames ?? 0; }
    get generatedFrames() { return this.session?.mailbox.generatedFrames ?? 0; }
    get displayActivity() { return this.session?.mailbox.displayActivity; }
    get activeExecution() {
        const session = this.session;
        if (session?.ge) return session.ge === session.cpu ? 'unified-worker' : 'split-workers';
    }
    async getGpuStats() {
        const session = this.session;
        if (session && this.geReady) return (await this.requestGraphics(session, {kind: 'listStats'})).stats;
    }
    async startShaderProfile() {
        const session = this.session;
        if (!session || !this.geReady) throw new Error('The WebGPU worker is not running.');
        await this.requestGraphics(session, {kind: 'shaderProfileStart'});
    }
    async stopShaderProfile() {
        const session = this.session;
        if (!session || !this.geReady) throw new Error('The WebGPU worker is not running.');
        const {shaderProfile} = await this.requestGraphics(session, {kind: 'shaderProfileStop'});
        if (!shaderProfile) throw new Error('Shader profile is unavailable.');
        return shaderProfile;
    }
    hasStateInSlot(slot: number) { return this.savedSlots.has(slot); }
    async refreshStateSlots() {
        const session = this.session;
        if (session?.saves) await this.request(session.cpu, session.cpuReplies, {kind: 'refreshSlots'}, []);
    }

    captureRestartState() { return this.captureSnapshot(true); }

    async captureSnapshot(restart = false) {
        const session = this.session;
        if (!session) throw new Error('Start a game before saving or loading a state.');
        const {resumeState} = await this.request(session.cpu, session.cpuReplies, {kind: 'captureSnapshot', restart}, []);
        if (!resumeState) throw new Error('The emulator did not return a save state.');
        return resumeState;
    }

    async restoreSnapshot(data: ArrayBuffer) {
        const session = this.session;
        if (!session) throw new Error('Start a game before loading a snapshot.');
        const snapshot = data.slice(0);
        await this.request(session.cpu, session.cpuReplies, {kind: 'restoreSnapshot', snapshot}, [snapshot]);
    }

    setDebugLogLevel(level: ConsoleLogLevel) {
        this.debugLogLevel = level;
        this.sendCpu({kind: 'debugLogLevel', level});
    }

    async debugBreakpoints(addresses?: number[]) {
        const session = this.session;
        if (!session) throw new Error('Start a game before setting breakpoints.');
        return (await this.request(session.cpu, session.cpuReplies, {kind: 'debugBreakpoints', addresses}, [])).debugState!;
    }

    async stepGuestInstruction() {
        const session = this.session;
        if (!session) throw new Error('Start a game before stepping.');
        await this.request(session.cpu, session.cpuReplies, {kind: 'debugStep'}, []);
    }

    async saveState(slot = 1) { await this.changeState('save', slot); }
    async loadState(slot = 1) { await this.changeState('load', slot); }
    private async changeState(kind: 'save' | 'load', slot: number) {
        const session = this.session;
        if (!session) throw new Error('Start a game before saving or loading a state.');
        await this.request(session.cpu, session.cpuReplies, {kind, slot}, []);
    }

    private sendCpu(message: Exclude<EmulatorWorkerRequest, {id: number}>) { this.session?.cpu.postMessage(message); }
    private requestGraphics(session: PlayerSession, control: GpuPlayerControl) {
        const ge = session.ge!;
        return this.request(ge, session.geReplies, ge === session.cpu ? {kind: 'graphics', control} : control, []);
    }
    private sendSettings(message: GpuPlayerControl) {
        const session = this.session;
        if (session && this.geReady) void this.requestGraphics(session, message).catch(error => this.fail(session, error));
    }

    setPresentation(settings: PresentationSettings, size?: PresentationRenderSize) {
        this.presentation = settings;
        if (size) this.setFramebufferSize(size.width, size.height);
        if (this.geReady) this.sendSettings({kind: 'presentation', settings, size});
    }
    setFramebufferSize(width: number, height: number) { this.width = width; this.height = height; }
    getFramebufferSize() { return {width: this.width, height: this.height}; }
    private graphicsSettings() {
        return {
            width: this.width, height: this.height, drawRatio: this.drawRatio,
            enableColors: this.enableColors, antialiasing: this.antialiasing, enableTextures: this.enableTextures,
            enableSkinning: this.enableSkinning, enableBilinear: this.enableBilinear,
            textureScaling: this.textureScaling,
            preciseBlending: this.preciseBlending, fastBlend16Bit: this.fastBlend16Bit, enableLazyReadback: this.enableLazyReadback,
        };
    }
    redrawLastTransfer() { this.sendSettings({kind: 'redraw', settings: this.graphicsSettings()}); }
}
