import type {BatteryInfo} from '../core/battery';
import type {CameraInput, CameraRequest} from '../core/camera';
import type {MicrophoneInput} from '../core/microphone';
import type {GpsInput} from '../core/gps';
import type {PspCtrlButtons, SceCtrlData} from '../core/controller';
import type {CpuBackend, CpuConfig} from '../core/cpu/cpu_core';
import type {GuestBreakpointHit, GuestDebugState} from '../core/cpu/guest_debugger';
import type {PspLanguages} from '../hle/structs';
import type {SharedGameLaunch} from './game_sharing';
import type {SystemMessageOptions, SystemMessageResult} from './context';
import type {GpuPlayerControl, GpuWorkerReply, GpuWorkerSettings} from './gpu_worker_protocol';
import type {PresentationSettings} from '../core/gpu/webgpu/presentation';
import type {ConsoleLogLevel} from '../ui/developer_console';

export type EmulatorWorkerRequest =
    {kind: 'prepare'; id: number; source: string | File} |
    {kind: 'start'; id: number; mainRamSize: number; backend: CpuBackend; precision: CpuConfig['vfpuPrecision']; language: PspLanguages;
        nickname?: string; resumeState?: ArrayBuffer; profileShaders?: boolean;
        adhoc?: MessagePort; gameSharing?: MessagePort; sharedGame?: SharedGameLaunch; saves?: MessagePort; emulateDataCache: boolean;
        canvas: OffscreenCanvas; ram: SharedArrayBuffer | WebAssembly.Memory; mailbox: SharedArrayBuffer; input: SharedArrayBuffer;
        ge: MessagePort | {canvas: OffscreenCanvas; settings: GpuWorkerSettings; presentation?: PresentationSettings}} |
    {kind: 'graphics'; id: number; control: GpuPlayerControl} |
    {kind: 'save' | 'load'; id: number; slot: number} |
    {kind: 'refreshSlots'; id: number} |
    {kind: 'captureSnapshot'; id: number; restart: boolean} |
    {kind: 'restoreSnapshot'; id: number; snapshot: ArrayBuffer} |
    {kind: 'debugBreakpoints'; id: number; addresses?: number[]} |
    {kind: 'debugStep'; id: number} |
    {kind: 'debugLogLevel'; level: ConsoleLogLevel} |
    {kind: 'audioDone'; token: number} |
    {kind: 'dialogDone'; token: number; answer: SystemMessageResult} |
    {kind: 'battery'; info: BatteryInfo} |
    {kind: 'cameraInput'; input: CameraInput} |
    {kind: 'microphoneInput'; input: MicrophoneInput} |
    {kind: 'gpsInput'; input: GpsInput} |
    {kind: 'dataCache'; enabled: boolean} |
    {kind: 'fastForward'; enabled: boolean} |
    {kind: 'pause'; paused: boolean} |
    {kind: 'powerSwitch'} |
    {kind: 'language'; language: PspLanguages} |
    {kind: 'nickname'; nickname: string} |
    {kind: 'precision'; precision: CpuConfig['vfpuPrecision']};

export type EmulatorWorkerReply =
    {kind: 'graphics'; result: GpuWorkerReply} |
    {kind: 'cameraRequest'; request?: CameraRequest} |
    {kind: 'cameraFrameReceived'} |
    {kind: 'microphoneRequest'; token?: number} |
    {kind: 'microphoneSamplesReceived'} |
    {kind: 'gpsRequest'; token?: number} |
    {kind: 'stateSlots'; slots: number[]} |
    {kind: 'result'; id: number; slots: number[]; title?: string; discId?: string; extendedRam?: boolean; resumeState?: ArrayBuffer;
        debugState?: GuestDebugState; error?: string} |
    {kind: 'audioStart' | 'audioStop'; channel: number} |
    {kind: 'audio'; token: number; channel: number; channels: number; data: Int16Array; left: number; right: number; rate: number; realtime: boolean; guestMs: number} |
    {kind: 'dialog'; token: number; message: string; options: Omit<SystemMessageOptions, 'signal'>} |
    {kind: 'dismissDialog'; token?: number} |
    {kind: 'gameIcon'; data: Uint8Array} |
    {kind: 'display'; webGpu: boolean} |
    {kind: 'standby'} |
    {kind: 'breakpointHit'; hit: GuestBreakpointHit} |
    {kind: 'error'; message: string};

export class WorkerInput {
    static create() { return new WorkerInput(new SharedArrayBuffer(12)); }
    private readonly words = new Int32Array(this.buffer);
    constructor(readonly buffer: SharedArrayBuffer) {}

    publish(buttons: PspCtrlButtons, lx: number, ly: number) {
        Atomics.add(this.words, 0, 1);
        Atomics.store(this.words, 1, buttons);
        Atomics.store(this.words, 2, lx | ly << 8);
        Atomics.add(this.words, 0, 1);
    }

    read(data: SceCtrlData) {
        // A host sample has two payload words. Read both from the same refresh.
        for (let attempt = 0; attempt < 3; attempt++) {
            const sequence = Atomics.load(this.words, 0);
            if (sequence & 1) continue;
            const buttons = Atomics.load(this.words, 1);
            const axes = Atomics.load(this.words, 2);
            if (sequence !== Atomics.load(this.words, 0)) continue;
            if (sequence === 0) return;
            data.buttons = buttons;
            data.lx = axes & 255;
            data.ly = axes >>> 8;
            return;
        }
    }
}
