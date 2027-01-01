import {CameraWhiteBalance, type CameraFormat, type CameraImageControls} from '../../core/camera';
import type {CpuState} from '../../core/cpu/cpu_core';
import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import {AcceptCallbacks} from '../../global/utils';
import type {Stream} from '../../global/stream';
import {registerStateCallback} from '../../global/state_callback';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {KernelWaitQueue} from '../manager/waitqueue';
import {CPUSTATE, I32, nativeFunction, PTR, STRING, THREAD, U32} from '../utils';
import {scePower} from './scePower';
import {sceUtility} from './sceUtility';

const cameraProduct = 0x282;
const microphoneProduct = 0x25B;
const busDriver = 'USBBusDriver';
const cameraDriver = 'USBCamDriver';
const microphoneDriver = 'USBMicDriver';
const usbDriverSize = 0x44;
const usbDriverStart = 0x38;
const usbDriverStop = 0x3c;
const usbDriverListEntrySize = 48;
const usbDriverListMaxName = 31;
const usbInterruptContextError = 0x80000030;

const enum UsbDriverState { Started = 1, Stopped = 2 }

interface UsbStateRequest { mask: number; mode: number; }

export class sceUsb {
    private static readonly resumeWait = registerStateCallback('usb.resumeWait', (
        {usb, request}: {usb: sceUsb, request: UsbStateRequest},
    ) => usb.matchState(request));
    private drivers = new Set<string>();
    private guestDrivers?: Map<string, {address: number; gp: number}>;
    private stoppedDrivers?: Set<string>;
    private product = 0;
    private chargeRequested = false;
    private waiters?: KernelWaitQueue<UsbStateRequest>;

    constructor(private context: EmulatorContext) { context.usb = this; }

    private get power() { return this.context.moduleManager.getByName('scePower').getInstance(scePower)!; }

    get chargingRequested() { return this.product !== 0 && this.chargeRequested; }
    get chargingSessionActive() { return this.product !== 0 && this.drivers.has(busDriver); }
    get microphoneDriverStarted() { return this.drivers.has(microphoneDriver); }
    get microphoneSessionActive() { return this.product === microphoneProduct && this.microphoneDriverStarted; }
    get accessoryAttached() {
        return (this.product === cameraProduct && this.drivers.has(cameraDriver) && this.context.camera?.connected) ||
            (this.microphoneSessionActive && this.context.microphone?.connected);
    }

    refreshStoppedDrivers() {
        // Utility's own load records also recover registrations from older snapshots.
        const utility = this.context.moduleManager.getInitializedInstance('sceUtility', sceUtility);
        const registered = new Set(this.guestDrivers?.keys());
        for (const name of utility?.loadedUsbDrivers ?? []) registered.add(name);
        const stopped = this.stoppedDrivers ??= new Set<string>();
        for (const name of stopped) {
            if (this.drivers.has(name) || !registered.has(name)) stopped.delete(name);
        }
        for (const name of registered) {
            if (!this.drivers.has(name)) stopped.add(name);
        }
        return stopped;
    }

    @nativeFunction(0xB1644BE7, 150)
    @I32 sceUsbbdRegister(@U32 address: number, @CPUSTATE state: CpuState) {
        const {memory} = this.context;
        if (!address || (address & 3) || !memory.isValidRange(address, usbDriverSize)) return Errors.ERROR_USB_INVALID_ARGUMENT;
        const nameAddress = memory.lwu(address);
        if (!nameAddress || !memory.isValidRange(nameAddress, 1)) return Errors.ERROR_USB_INVALID_ARGUMENT;
        const nameBuffer = memory.getPointerStream(nameAddress)!;
        const name = nameBuffer.readStringz();
        if (!name || nameBuffer.position === name.length) return Errors.ERROR_USB_INVALID_ARGUMENT;
        const registered = this.guestDrivers ??= new Map();
        if (registered.has(name) || this.drivers.has(name)) return Errors.ERROR_USB_ALREADY_DONE;
        registered.set(name, {address, gp: state.GP});
        this.refreshStoppedDrivers();
        return 0;
    }

    @nativeFunction(0xC1E2A540, 150)
    @I32 sceUsbbdUnregister(@U32 address: number) {
        if (!address || (address & 3)) return Errors.ERROR_USB_INVALID_ARGUMENT;
        for (const [name, driver] of this.guestDrivers ?? []) {
            if ((driver.address & Memory.MASK) !== (address & Memory.MASK)) continue;
            if (this.drivers.has(name)) return Errors.ERROR_USB_ALREADY_DONE;
            this.guestDrivers!.delete(name);
            this.refreshStoppedDrivers();
            return 0;
        }
        return Errors.ERROR_USB_DRIVER_NOT_FOUND;
    }

    private callDriver(name: string, offset: number, size: number, args: number, state?: CpuState) {
        // These drivers already have a host implementation of their transport.
        if (name === busDriver || name === cameraDriver || name === microphoneDriver) return 0;
        const driver = this.guestDrivers?.get(name);
        if (!driver || !state) return 0;
        const {memory, interop} = this.context;
        const callback = memory.lwu(driver.address + offset);
        if (!callback) return 0;
        if ((callback & 3) || !memory.isValidRange(callback, 4)) return Errors.ERROR_USB_INVALID_ARGUMENT | 0;
        return interop.execute(state, callback, [size, args], driver.gp) | 0;
    }

    @nativeFunction(0xAE5DE6AF, 150)
    @I32 sceUsbStart(@STRING driver: string, @U32 size: number, @U32 args: number, @CPUSTATE state?: CpuState) {
        if (this.guestDrivers?.has(driver) && this.drivers.has(driver)) return Errors.ERROR_USB_ALREADY_DONE;
        const result = this.callDriver(driver, usbDriverStart, size, args, state);
        if (result < 0) return result;
        this.drivers.add(driver);
        this.refreshStoppedDrivers();
        this.updateState();
        return result;
    }

    @nativeFunction(0xC2464FA0, 150)
    @I32 sceUsbStop(@STRING driver: string, @U32 size: number, @U32 args: number, @CPUSTATE state?: CpuState) {
        if (this.guestDrivers?.has(driver) && !this.drivers.has(driver)) return Errors.ERROR_USB_ALREADY_DONE;
        const result = this.callDriver(driver, usbDriverStop, size, args, state);
        if (result < 0) return result;
        if (this.drivers.delete(driver)) this.refreshStoppedDrivers();
        if (!this.drivers.size || driver === cameraDriver || driver === busDriver ||
                (this.product === microphoneProduct && driver === microphoneDriver)) {
            this.sceUsbDeactivate(this.product);
        }
        this.updateState();
        return result;
    }

    @nativeFunction(0x586DB82C, 150)
    @I32 sceUsbActivate(@U32 product: number) {
        return this.sceUsbActivateWithCharging(product, 0);
    }

    @nativeFunction(0xE20B23A6, 280)
    @I32 sceUsbActivateWithCharging(@U32 product: number, @U32 charging: number) {
        if (this.product && this.product !== product) this.sceUsbDeactivate(this.product);
        this.product = product;
        this.chargeRequested = charging !== 0;
        if (this.context.battery) this.power.setUsbChargingEnabled(this.chargingRequested, true);
        if (product === cameraProduct) {
            this.context.moduleManager.getByName('sceUsbCam').getInstance(sceUsbCam)!.activate();
        }
        if (this.microphoneSessionActive) this.context.microphone?.offer();
        this.updateState();
        return 0;
    }

    @nativeFunction(0xC572A9C8, 150)
    @I32 sceUsbDeactivate(@U32 product: number) {
        if (this.product === product) {
            this.product = 0;
            this.chargeRequested = false;
            if (product !== 0 && this.context.battery) this.power.setUsbChargingEnabled(false, true);
            if (product === cameraProduct) this.context.usbCam?.deactivate();
            if (product === microphoneProduct) this.context.microphone?.release('audio');
            this.updateState();
        }
        return 0;
    }

    @nativeFunction(0xC21645A4, 150)
    @I32 sceUsbGetState() { return this.currentState() || Errors.ERROR_USB_BUS_DRIVER_NOT_STARTED; }

    @nativeFunction(0x112CC951, 150)
    @I32 sceUsbGetDrvState(@STRING driver: string | null) {
        if (driver === null) return Errors.ERROR_INVALID_POINTER;
        if (this.isDriverStarted(driver)) return UsbDriverState.Started;
        if (driver === busDriver || this.refreshStoppedDrivers().has(driver)) return UsbDriverState.Stopped;
        return Errors.ERROR_USB_DRIVER_NOT_FOUND;
    }

    @nativeFunction(0x4E537366, 150)
    @I32 sceUsbGetDrvList(@U32 flags: number, @U32 output: number, @I32 count: number, @CPUSTATE state: CpuState) {
        if (count !== 0 && !output) return Errors.ERROR_INVALID_POINTER;
        if ((flags & (UsbDriverState.Started | UsbDriverState.Stopped)) === 0) return Errors.ERROR_INVALID_FLAG;
        if (state.insideInterrupt) return usbInterruptContextError;
        const memory = this.context.memory;
        if (count < 0 || (output >= 0x80000000 && !state.thread?.isKernelMode) ||
            (count > 0 && ((output & 3) || !memory.isValidRange(output, count * usbDriverListEntrySize)))) {
            return Errors.ERROR_INVALID_POINTER;
        }
        for (let index = 0; index < count; index++) {
            if (memory.lwu(output + index * usbDriverListEntrySize) !== usbDriverListEntrySize) return Errors.ERROR_INVALID_VALUE;
        }

        let matches = 0;
        const add = (name: string, driverState: UsbDriverState) => {
            if (name === busDriver) return;
            if (matches < count) {
                const entry = output + matches * usbDriverListEntrySize;
                memory.getPointerStream(entry + 4, usbDriverListMaxName + 1)!.writeStringz(name.slice(0, usbDriverListMaxName));
                memory.sw(entry + 36, driverState);
            }
            matches++;
        };
        if (flags & UsbDriverState.Started) {
            for (const name of this.drivers) add(name, UsbDriverState.Started);
        }
        if (flags & UsbDriverState.Stopped) {
            for (const name of this.refreshStoppedDrivers()) add(name, UsbDriverState.Stopped);
        }
        for (let index = matches; index < count; index++) {
            const entry = output + index * usbDriverListEntrySize;
            memory.sb(entry + 4, 0);
            memory.sw(entry + 36, 0);
        }
        return matches;
    }

    isDriverStarted(driver: string) { return this.drivers.has(driver); }

    private get hostConnected() {
        return this.context.usbHostConnection?.connected && this.drivers.has(busDriver);
    }

    private currentState() {
        if (!this.drivers.size) return 0;
        const microphone = this.microphoneSessionActive ? this.context.microphone : undefined;
        microphone?.offer();
        const connected = this.hostConnected || (this.product === cameraProduct && this.context.camera?.connected) || microphone?.connected;
        return 2 | (connected ? 0x20 : 0x10) | (this.product ? 0x200 : 0x100);
    }

    private matchState(request: UsbStateRequest, state = this.currentState()) {
        const match = state & request.mask;
        if (request.mode === 0 ? match === request.mask : match !== 0) return state;
    }

    updateState() {
        if (this.context.battery) this.power.updateUsbCharging();
        const waiters = this.waiters;
        if (!waiters || !this.context.threadManager.running) return;
        const state = this.currentState();
        waiters.cleanup();
        for (const waiter of waiters.entries.slice()) {
            if (this.matchState(waiter.value, state) !== undefined) waiter.finish(state);
        }
    }

    private waitState(mask: number, mode: number, timeout: Stream | null, thread: Thread, callbacks: AcceptCallbacks) {
        if (mode > 1) return Errors.ERROR_KERNEL_ILLEGAL_MODE;
        if (!mask) return Errors.ERROR_KERNEL_EVENT_FLAG_ILLEGAL_WAIT_PATTERN;
        if (timeout && ((timeout.byteOffset & 3) || timeout.available < 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        const request = {mask, mode};
        const state = this.matchState(request);
        if (state !== undefined) {
            if (callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(thread, state);
            return state;
        }
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        this.context.usb = this;
        const waiters = this.waiters ??= new KernelWaitQueue(this, 'sceUsbWaitState');
        return waiters.wait(thread, request, timeout, callbacks, {
            timeoutResult: Errors.ERROR_USB_WAIT_TIMEOUT,
            resume: sceUsb.resumeWait({usb: this, request}),
        });
    }

    @nativeFunction(0x5BE0E002, 150, {disableInsideInterrupt: true})
    @I32 sceUsbWaitState(@U32 mask: number, @U32 mode: number, @PTR timeout: Stream | null, @THREAD thread: Thread) {
        return this.waitState(mask, mode, timeout, thread, AcceptCallbacks.NO);
    }

    @nativeFunction(0x616F2B61, 150, {disableInsideInterrupt: true})
    @I32 sceUsbWaitStateCB(@U32 mask: number, @U32 mode: number, @PTR timeout: Stream | null, @THREAD thread: Thread) {
        return this.waitState(mask, mode, timeout, thread, AcceptCallbacks.YES);
    }

    @nativeFunction(0x1C360735, 150)
    @I32 sceUsbWaitCancel(@THREAD thread: Thread) {
        const preempt = this.waiters?.finishAll(Errors.ERROR_USB_WAIT_CANCELLED, thread.priority);
        return thread.rescheduleAfterWake(preempt ?? false);
    }
}

export class sceUsbAcc {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x0CD7D4AA, 270)
    @I32 sceUsbAccGetInfo(@U32 output: number) {
        // SceUsbAccInfo is an eight-byte output in the guest user address space.
        if (output >= 0x80000000 || !this.context.memory.isValidRange(output, 8)) return Errors.ERROR_USB_INVALID_ARGUMENT;
        return this.accessoryError;
    }

    @nativeFunction(0x79A1C743, 270)
    @I32 sceUsbAccGetAuthStat() {
        return this.accessoryError;
    }

    private get accessoryError() {
        // The media ports supply frames and samples. Access to those ports
        // does not establish authentication of a physical PSP accessory.
        return this.context.usb?.accessoryAttached ? Errors.ERROR_USBACC_NOT_AUTHENTICATED : Errors.ERROR_USB_BUS_DRIVER_NOT_STARTED;
    }
}

const resolutions = [[160, 120], [176, 144], [320, 240], [352, 288], [640, 480], [1024, 768], [1280, 960], [480, 272], [360, 272]];
const extendedResolutions = [0, 1, 2, 3, 8, 7, 4, 5, 6];
const videoModes = [...extendedResolutions.map(id => resolutions[id]), [1280, 1024]];
const frameRates = [3.75, 5, 7.5, 10, 15, 20, 30, 60];
const mainsFrequencies = [undefined, 50, 60] as const;
const notSetup = 0x80243901;
const notAttached = 0x80243902;
const invalidSize = 0x80243903;
const invalidAddress = 0x80243904;
const outOfRange = 0x80243905;
const invalidAdjustment = 0x80243906;
const invalidPointer = 0x80243907;
const notInitialized = 0x80243908;
const busy = 0x80243909;
const tooSmall = 0x8024390A;
const notPending = 0x8024390C;
const unknownControl = 0x8024390D;
const noFrame = 0x8024390E;
const noCallback = 0x8024390F;
const callbackAlreadyRegistered = 0x80243910;
const defaultImageControls: CameraImageControls = {
    brightness: 128, contrast: 64, saturation: 125, sharpness: 0, effectMode: 0, whiteBalance: CameraWhiteBalance.Auto,
};
const directImageControls: Readonly<Partial<Record<number, keyof CameraImageControls>>> = {
    1: 'brightness', 2: 'contrast', 3: 'saturation', 4: 'sharpness', 7: 'effectMode', 0x14: 'evLevel',
};

interface VideoRead { address: number; size: number; }
interface StillRead extends VideoRead { started: boolean; format: CameraFormat; result?: number; cancelDelay?: () => void; }
interface MicRead extends VideoRead { frequency: number; cancelDelay?: () => void; }

export class sceUsbCam {
    private static readonly finishVideoWait = registerStateCallback('usbCam.finishVideoWait', (
        {camera, read}: {camera: sceUsbCam, read: VideoRead},
    ) => {
        const waiter = camera.videoWaiters?.entries.find(entry => entry.value === read);
        if (waiter) waiter.finish(camera.copyVideoFrame(read));
    });
    private static readonly startStill = registerStateCallback('usbCam.startStill', (
        {camera, read}: {camera: sceUsbCam, read: StillRead},
    ) => camera.startStill(read));
    private static readonly finishMicRead = registerStateCallback('usbCam.finishMicRead', (
        {camera, read}: {camera: sceUsbCam, read: MicRead},
    ) => camera.finishMicRead(read));
    private active = false;
    private streaming = false;
    private format?: CameraFormat;
    private videoResolution?: {sensor: number; output: number};
    private reverseMode = 0;
    private autoImageReverse = false;
    private lensCallback?: number;
    private zoom = 10;
    private imageControls?: CameraImageControls;
    private antiFlicker?: number;
    private videoRead?: VideoRead;
    private videoWaiters?: KernelWaitQueue<VideoRead>;
    private videoStartTime?: number;
    private videoLength = 0;
    private stillFormat?: CameraFormat;
    private stillDelay = 0;
    private stillRead?: StillRead;
    private stillWaiters?: KernelWaitQueue<StillRead>;
    private stillLength = 0;
    private micFrequency = 44100;
    private micStarted = false;
    private micDue = 0;
    private micLength = 0;
    private micRead?: MicRead;
    private micWaiters?: KernelWaitQueue<MicRead>;

    constructor(private context: EmulatorContext) { context.usbCam = this; }

    activate() {
        this.active = true;
        this.restoreCamera();
    }

    deactivate() {
        this.active = false;
        if (this.stillRead) this.sceUsbCamStillCancelInput();
        this.sceUsbCamStopVideo();
        this.sceUsbCamStopMic();
    }

    restoreCamera() {
        const still = this.stillRead;
        if (still?.started && still.result === undefined) this.context.camera?.offer(still.format);
        else if (this.active || this.streaming) this.context.camera?.offer(this.streaming ? this.format : undefined);
    }

    private valid(address: number, size: number) {
        const memory = this.context.memory;
        return size > 0 && memory.isValidAddress(address) && size <= memory.availableAfterAddress(address) &&
            memory.isValidAddress(address + size - 1);
    }

    @nativeFunction(0x17F7B2FB, 271)
    @I32 sceUsbCamSetupVideo(@U32 param: number, @U32 work: number, @I32 workSize: number) {
        if (!this.valid(param, 48)) return invalidAddress;
        const memory = this.context.memory;
        return this.configureVideo(memory.lwu(param + 4), memory.lwu(param + 8), memory.lwu(param + 36),
            this.readVideoImage(param + 16, param + 32, param + 44, memory.lwu(param + 12)));
    }

    @nativeFunction(0xCFE9E999, 271)
    @I32 sceUsbCamSetupVideoEx(@U32 param: number, @U32 work: number, @I32 workSize: number) {
        if (!this.valid(param, 100)) return invalidAddress;
        const memory = this.context.memory;
        return this.configureVideo(extendedResolutions[memory.lwu(param + 8)], memory.lwu(param + 12), memory.lwu(param + 88),
            this.readVideoImage(param + 28, param + 64, param + 96, memory.lwu(param + 24)), memory.lwu(param + 44));
    }

    private readVideoImage(levels: number, effect: number, exposure: number, whiteBalance: CameraWhiteBalance): CameraImageControls {
        const {memory} = this.context;
        return {
            saturation: memory.lwu(levels) & 0xff,
            brightness: memory.lwu(levels + 4) & 0xff,
            contrast: memory.lwu(levels + 8) & 0xff,
            sharpness: memory.lwu(levels + 12) & 0xff,
            effectMode: Math.min(memory.lwu(effect), 6),
            evLevel: Math.min(memory.lwu(exposure), 16),
            whiteBalance,
        };
    }

    private configureVideo(resolutionId: number, rateId: number, maxBytes: number, image: CameraImageControls,
                           antiFlicker = this.antiFlicker ?? 0) {
        const resolution = resolutions[resolutionId];
        const fps = frameRates[rateId];
        if (!resolution || !fps || antiFlicker >= mainsFrequencies.length ||
            (image.whiteBalance ?? CameraWhiteBalance.Auto) > CameraWhiteBalance.Incandescent) return outOfRange;
        const [width, height] = resolution;
        this.imageControls = image;
        this.antiFlicker = antiFlicker;
        this.format = {width, height, fps, maxBytes: Math.min(maxBytes || 40000, width * height * 3), ...this.videoAdjustments()};
        this.videoResolution = this.defaultVideoResolution(width, height, fps);
        if (this.streaming) this.restoreCamera();
        return 0;
    }

    @nativeFunction(0x574A8C3F, 271)
    @I32 sceUsbCamStartVideo() {
        if (!this.format) return notSetup;
        if (this.stillRead) return busy;
        this.streaming = true;
        this.videoStartTime = this.context.threadManager.clock.microseconds;
        this.restoreCamera();
        return 0;
    }

    @nativeFunction(0x6CF32CB9, 271)
    @I32 sceUsbCamStopVideo() {
        this.streaming = false;
        this.videoLength = 0;
        this.videoWaiters?.finishAll(0, 0x7f);
        if (!this.stillRead) this.updateCameraAfterCapture();
        return 0;
    }

    @nativeFunction(0xF93C4669, 271)
    @I32 sceUsbCamAutoImageReverseSW(@I32 enabled: number) {
        this.autoImageReverse = enabled !== 0;
        return 0;
    }

    @nativeFunction(0x11A1F128, 271)
    @I32 sceUsbCamGetAutoImageReverseState() { return Number(!!this.autoImageReverse); }

    @nativeFunction(0x00631D06, 271)
    @I32 sceUsbCamGetCameraVersion() { return 1; } // The virtual camera uses the older frame transport.

    @nativeFunction(0x4C34F553, 271)
    @I32 sceUsbCamGetLensDirection() { return 0; }

    @nativeFunction(0xD293A100, 271)
    @I32 sceUsbCamRegisterLensRotationCallback(@U32 callback: number) {
        if (!this.context.callbackManager.get(callback)) return outOfRange;
        if (this.lensCallback !== undefined) {
            this.lensCallback = undefined;
            return callbackAlreadyRegistered;
        }
        this.lensCallback = callback;
        return 0;
    }

    @nativeFunction(0x41EE8797, 271)
    @I32 sceUsbCamUnregisterLensRotationCallback() {
        const callback = this.lensCallback;
        this.lensCallback = undefined;
        return callback ?? noCallback;
    }

    @nativeFunction(0x951BEDF5, 271)
    @I32 sceUsbCamSetReverseMode(@U32 flags: number) {
        const mode = flags & 0xffff;
        if (mode === (this.reverseMode ?? 0)) return 0;
        this.reverseMode = mode;
        this.updateVideoAdjustments();
        return 0;
    }

    @nativeFunction(0xD5279339, 271)
    @I32 sceUsbCamGetReverseMode(@U32 output: number) {
        if (!this.valid(output, 4)) return invalidAddress;
        const mode = (this.reverseMode ?? 0) | 0x10000;
        this.context.memory.sw(output, mode);
        return 0;
    }

    @nativeFunction(0xC484901F, 271)
    @I32 sceUsbCamSetZoom(@U32 zoom: number) {
        if (zoom !== 0 && (zoom < 10 || zoom > 80)) return outOfRange;
        if (zoom === (this.zoom ?? 10)) return 0;
        this.zoom = zoom;
        this.updateVideoAdjustments();
        return 0;
    }

    @nativeFunction(0x9E8AAF8D, 271)
    @I32 sceUsbCamGetZoom(@U32 output: number) {
        if (!this.valid(output, 4)) return invalidAddress;
        this.context.memory.sw(output, this.zoom ?? 10);
        return 0;
    }

    @nativeFunction(0x4F3D84D5, 271)
    @I32 sceUsbCamSetBrightness(@U32 value: number) { return this.setImageControl('brightness', value); }

    @nativeFunction(0x70F522C5, 271)
    @I32 sceUsbCamGetBrightness(@U32 output: number) { return this.getImageControl('brightness', output); }

    @nativeFunction(0x09C26C7E, 271)
    @I32 sceUsbCamSetContrast(@U32 value: number) { return this.setImageControl('contrast', value); }

    @nativeFunction(0xA063A957, 271)
    @I32 sceUsbCamGetContrast(@U32 output: number) { return this.getImageControl('contrast', output); }

    @nativeFunction(0x6E205974, 271)
    @I32 sceUsbCamSetSaturation(@U32 value: number) { return this.setImageControl('saturation', value); }

    @nativeFunction(0x383E9FA8, 271)
    @I32 sceUsbCamGetSaturation(@U32 output: number) { return this.getImageControl('saturation', output); }

    @nativeFunction(0x622F83CC, 271)
    @I32 sceUsbCamSetSharpness(@U32 value: number) { return this.setImageControl('sharpness', value); }

    @nativeFunction(0xFDB68C23, 271)
    @I32 sceUsbCamGetSharpness(@U32 output: number) { return this.getImageControl('sharpness', output); }

    @nativeFunction(0x1D686870, 271)
    @I32 sceUsbCamSetEvLevel(@U32 value: number) {
        return value > 16 ? outOfRange : this.setImageControl('evLevel', value);
    }

    @nativeFunction(0x2BCD50C0, 271)
    @I32 sceUsbCamGetEvLevel(@U32 output: number) { return this.getImageControl('evLevel', output); }

    @nativeFunction(0xD4876173, 271)
    @I32 sceUsbCamSetImageEffectMode(@U32 value: number) { return this.setImageControl('effectMode', Math.min(6, value)); }

    @nativeFunction(0x994471E0, 271)
    @I32 sceUsbCamGetImageEffectMode(@U32 output: number) { return this.getImageControl('effectMode', output); }

    @nativeFunction(0x6784E6A8, 271)
    @I32 sceUsbCamSetAntiFlicker(@U32 value: number) {
        const status = this.cameraControlStatus();
        if (status) return status;
        if (value >= mainsFrequencies.length) return outOfRange;
        if (value !== (this.antiFlicker ?? 0)) {
            this.antiFlicker = value;
            this.updateVideoAdjustments();
        }
        return 0;
    }

    @nativeFunction(0xAA7D94BA, 271)
    @I32 sceUsbCamGetAntiFlicker(@U32 output: number) {
        if (!this.valid(output, 4)) return invalidAddress;
        const status = this.cameraControlStatus();
        if (status) return status;
        this.context.memory.sw(output, this.antiFlicker ?? 0);
        return 0;
    }

    private cameraControlStatus() {
        if (!this.context.usb?.isDriverStarted(cameraDriver)) return notInitialized;
        return this.active && this.context.camera?.connected ? 0 : notAttached;
    }

    @nativeFunction(0x1E958148, 271)
    @I32 sceUsbCamIoctl(@U32 command: number, @U32 address: number) {
        if (!address) return invalidPointer;
        const get = (command >>> 31) !== 0;
        const id = command & 0x7fffffff;
        if (id === 0x0c) return this.videoResolutionControl(get, address);
        if (id === 0x0f) {
            if (!this.valid(address, 4)) return invalidAddress;
            const status = this.cameraControlStatus();
            if (status) return status;
            if (get) return this.getImageControl('whiteBalance', address);
            const value = this.context.memory.lwu(address);
            return value > CameraWhiteBalance.Incandescent ? outOfRange : this.setImageControl('whiteBalance', value);
        }
        const control = directImageControls[id];
        const formatControl = (id === 9 && !get) || id === 0x0d;
        if (!control && id !== 5 && id !== 6 && id !== 0x10 && !formatControl) return unknownControl;
        if (!this.valid(address, 4)) return invalidAddress;
        if (formatControl) return this.videoFormatControl(id, get, address);
        if (get) {
            if (id === 5) return this.sceUsbCamGetZoom(address);
            if (id === 6) return this.sceUsbCamGetReverseMode(address);
            if (id === 0x10) return this.sceUsbCamGetAntiFlicker(address);
            return this.getImageControl(control!, address);
        }
        const value = this.context.memory.lwu(address);
        if (id === 5) return this.sceUsbCamSetZoom(value);
        if (id === 6) return this.sceUsbCamSetReverseMode(value);
        if (id === 7) return this.sceUsbCamSetImageEffectMode(value);
        if (id === 0x10) return this.sceUsbCamSetAntiFlicker(value);
        if (id === 0x14) return this.sceUsbCamSetEvLevel(value);
        return this.setImageControl(control!, value);
    }

    private defaultVideoResolution(width: number, height: number, fps: number) {
        const output = videoModes.findIndex(mode => mode[0] === width && mode[1] === height);
        return {sensor: Math.max(fps < 20 ? 9 : 6, output), output};
    }

    private videoResolutionControl(get: boolean, address: number) {
        if (!this.valid(address, 8)) return invalidAddress;
        const format = this.format;
        if (!format) return notSetup;
        const {memory} = this.context;
        if (get) {
            const pair = this.videoResolution ?? this.defaultVideoResolution(format.width, format.height, format.fps);
            memory.sw(address, pair.sensor);
            memory.sw(address + 4, pair.output);
            return 0;
        }

        const sensor = memory.lwu(address), output = memory.lwu(address + 4);
        const sensorSize = videoModes[sensor], outputSize = videoModes[output];
        if (!sensorSize || !outputSize || sensorSize[0] < outputSize[0] || sensorSize[1] < outputSize[1]) return outOfRange;
        this.videoResolution = {sensor, output};
        const [width, height] = outputSize;
        if (format.width !== width || format.height !== height) {
            this.format = {...format, width, height};
            if (this.streaming) this.restoreCamera();
        }
        return 0;
    }

    private videoFormatControl(id: number, get: boolean, address: number) {
        const format = this.format;
        if (!format) return notSetup;
        const {memory} = this.context;
        if (get) {
            memory.sw(address, frameRates.indexOf(format.fps));
            return 0;
        }

        const value = memory.lwu(address);
        if (id === 9) {
            const resolution = resolutions[value];
            if (!resolution) return outOfRange;
            const [width, height] = resolution;
            if (format.width === width && format.height === height) return 0;
            this.format = {...format, width, height};
            this.videoResolution = this.defaultVideoResolution(width, height, format.fps);
        } else {
            const fps = frameRates[value];
            if (!fps) return outOfRange;
            if (format.fps === fps) return 0;
            this.format = {...format, fps};
            this.videoStartTime = this.context.threadManager.clock.microseconds;
        }
        if (this.streaming) this.restoreCamera();
        return 0;
    }

    private setImageControl(control: keyof CameraImageControls, value: number) {
        if (value > 255) return invalidAdjustment;
        const current = this.imageControls ?? defaultImageControls;
        if (current[control] !== value) {
            this.imageControls = {...current, [control]: value};
            this.updateVideoAdjustments();
        }
        return 0;
    }

    private getImageControl(control: keyof CameraImageControls, output: number) {
        if (!this.valid(output, 4)) return invalidAddress;
        this.context.memory.sw(output, (this.imageControls ?? defaultImageControls)[control] ?? 0);
        return 0;
    }

    private videoAdjustments() {
        const mode = this.reverseMode ?? 0;
        return {
            flip: (mode & 1) !== 0, mirror: (mode & 0x100) !== 0, zoom: (this.zoom || 10) / 10, image: this.imageControls,
            mainsFrequency: mainsFrequencies[this.antiFlicker ?? 0],
        };
    }

    private updateVideoAdjustments() {
        if (!this.format) return;
        this.format = {...this.format, ...this.videoAdjustments()};
        if (this.streaming) this.restoreCamera();
    }

    @nativeFunction(0x99D86281, 271)
    @I32 sceUsbCamReadVideoFrame(@U32 address: number, @U32 size: number) {
        if (!address) return invalidPointer;
        if (!this.streaming) return notPending;
        if (this.videoRead || this.videoWaiters?.entries.length) return busy;
        if (!size) return invalidSize;
        if (!this.valid(address, size)) return invalidAddress;
        this.videoRead = {address, size};
        return 0;
    }

    @nativeFunction(0x7DAC0C71, 271, {disableInsideInterrupt: true})
    @I32 sceUsbCamReadVideoFrameBlocking(@U32 address: number, @U32 size: number, @THREAD thread: Thread) {
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const result = this.sceUsbCamReadVideoFrame(address, size);
        return result || this.sceUsbCamWaitReadVideoFrameEnd(thread);
    }

    @nativeFunction(0xF90B2293, 271, {disableInsideInterrupt: true})
    @I32 sceUsbCamWaitReadVideoFrameEnd(@THREAD thread: Thread) {
        const read = this.videoRead;
        if (!read) return notPending;
        if (!this.streaming || !this.format) return this.sceUsbCamPollReadVideoFrameEnd();
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        this.videoRead = undefined;
        const queue = this.videoWaiters ??= new KernelWaitQueue(this, 'sceUsbCamWaitReadVideoFrameEnd');
        const clock = thread.manager.clock;
        const now = clock.microseconds;
        const interval = Math.round(1000000 / this.format.fps);
        const elapsed = now - (this.videoStartTime ?? now);
        clock.schedule(interval - elapsed % interval, sceUsbCam.finishVideoWait({camera: this, read}));
        return queue.wait(thread, read, null, AcceptCallbacks.NO);
    }

    @nativeFunction(0x41E73E95, 271)
    @I32 sceUsbCamPollReadVideoFrameEnd() {
        if (!this.videoRead) return notPending;
        if (this.streaming && !this.context.camera?.frame) return noFrame;
        const read = this.videoRead;
        this.videoRead = undefined;
        return this.copyVideoFrame(read);
    }

    private copyVideoFrame({address, size}: VideoRead) {
        this.videoLength = 0;
        if (!this.streaming) return 0;
        const frame = this.context.camera?.frame;
        if (!frame) return noFrame;
        this.context.memory.getPointerU8Array(address, size).set(frame.subarray(0, size));
        if (frame.length > size) return tooSmall;
        this.videoLength = frame.length;
        return this.videoLength;
    }

    @nativeFunction(0xDF9D0C92, 271)
    @I32 sceUsbCamGetReadVideoFrameSize() { return this.videoLength; }

    @nativeFunction(0x3F0CF289, 271)
    @I32 sceUsbCamSetupStill(@U32 params: number) {
        if (!this.valid(params, 24)) return invalidAddress;
        const memory = this.context.memory;
        const reverse = memory.lwu(params + 12);
        return this.configureStill(memory.lwu(params + 4), memory.lwu(params + 8), memory.lwu(params + 16),
            memory.lwu(params + 20), !!(reverse & 1), !!(reverse & 0x100));
    }

    @nativeFunction(0x0A41A298, 271)
    @I32 sceUsbCamSetupStillEx(@U32 params: number) {
        if (!this.valid(params, 60)) return invalidAddress;
        const memory = this.context.memory;
        return this.configureStill(extendedResolutions[memory.lwu(params + 8)], memory.lwu(params + 12), memory.lwu(params + 36),
            memory.lwu(params + 16), !!memory.lwu(params + 28), !!memory.lwu(params + 32));
    }

    private configureStill(resolutionId: number, maxBytes: number, delay: number, compression: number, flip: boolean, mirror: boolean) {
        if (this.stillRead) return busy;
        const resolution = resolutions[resolutionId];
        if (!resolution || delay > 3) return outOfRange;
        const [width, height] = resolution;
        this.stillFormat = {width, height, maxBytes: Math.min(maxBytes || width * height * 3, width * height * 3), fps: 30,
            flip, mirror, quality: compression ? .95 - .8 * (Math.min(compression, 63) - 1) / 62 : undefined};
        this.stillDelay = delay * 10000000;
        this.stillLength = 0;
        return 0;
    }

    @nativeFunction(0xFB0A6C5D, 271)
    @I32 sceUsbCamStillInput(@U32 address: number, @U32 size: number) {
        if (size < 64) return invalidSize;
        if (!this.valid(address, size)) return invalidAddress;
        if (!this.stillFormat) return notSetup;
        if (this.streaming || this.stillRead) return busy;
        this.stillLength = 0;
        const read: StillRead = this.stillRead = {address, size, started: false, format: {...this.stillFormat, image: this.imageControls}};
        if (this.stillDelay) {
            read.cancelDelay = this.context.threadManager.clock.schedule(this.stillDelay, sceUsbCam.startStill({camera: this, read}));
        } else this.startStill(read);
        return 0;
    }

    private startStill(read: StillRead) {
        if (this.stillRead !== read) return;
        read.cancelDelay = undefined;
        read.started = true;
        if (!this.context.camera?.onRequest) this.finishStill(read, noFrame);
        else this.restoreCamera();
    }

    receiveStillInput(connected: boolean) {
        const read = this.stillRead;
        if (!read?.started || read.result !== undefined) return;
        if (!connected) {
            this.finishStill(read, noFrame);
            return;
        }
        const frame = this.context.camera?.frame;
        if (!frame) return;
        this.stillLength = Math.min(read.size, frame.byteLength);
        this.context.memory.getPointerU8Array(read.address, this.stillLength).set(frame.subarray(0, this.stillLength));
        this.finishStill(read, frame.byteLength > read.size ? tooSmall : this.stillLength);
    }

    private finishStill(read: StillRead, result: number) {
        read.result = result;
        const waiter = this.stillWaiters?.entries[0];
        if (waiter) {
            this.stillRead = undefined;
            waiter.finish(result);
        }
        this.updateCameraAfterCapture();
    }

    private updateCameraAfterCapture() {
        if (this.active) this.restoreCamera();
        else this.context.camera?.close();
    }

    @nativeFunction(0x61BE5CAC, 271, {disableInsideInterrupt: true})
    @I32 sceUsbCamStillInputBlocking(@U32 address: number, @U32 size: number, @THREAD thread: Thread) {
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return this.sceUsbCamStillInput(address, size) || this.sceUsbCamStillWaitInputEnd(thread);
    }

    @nativeFunction(0x7563AFA1, 271, {disableInsideInterrupt: true})
    @I32 sceUsbCamStillWaitInputEnd(@THREAD thread: Thread) {
        const read = this.stillRead;
        if (!read || read.result !== undefined) return this.sceUsbCamStillPollInputEnd();
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const queue = this.stillWaiters ??= new KernelWaitQueue(this, 'sceUsbCamStillWaitInputEnd');
        return queue.entries.length ? busy : queue.wait(thread, read, null, AcceptCallbacks.NO);
    }

    @nativeFunction(0x1A46CFE7, 271)
    @I32 sceUsbCamStillPollInputEnd() {
        const read = this.stillRead;
        if (!read) return notPending;
        if (read.result === undefined) return noFrame;
        this.stillRead = undefined;
        return read.result;
    }

    @nativeFunction(0xA720937C, 271)
    @I32 sceUsbCamStillCancelInput() {
        if (!this.stillRead) return notPending;
        this.stillRead.cancelDelay?.();
        this.stillRead = undefined;
        this.stillWaiters?.finishAll(notPending, 0x7f);
        this.updateCameraAfterCapture();
        return 0;
    }

    @nativeFunction(0xE5959C36, 271)
    @I32 sceUsbCamStillGetInputLength() { return this.stillFormat ? this.stillLength : notSetup; }

    @nativeFunction(0x03ED7A82, 271)
    @I32 sceUsbCamSetupMic(@U32 param: number, @U32 work: number, @I32 workSize: number) {
        if (!this.valid(param, 20)) return invalidAddress;
        const frequency = this.context.memory.lwu(param + 16);
        if (![44100, 22050, 11025].includes(frequency)) return 0x8024390B;
        this.micFrequency = frequency;
        return 0;
    }

    @nativeFunction(0x2E930264, 271)
    @I32 sceUsbCamSetupMicEx(@U32 param: number, @U32 work: number, @I32 workSize: number) {
        if (workSize < 0x108) return tooSmall;
        if (!this.valid(param, 0x24) || !this.valid(work, 0x108)) return invalidAddress;
        const memory = this.context.memory;
        const frequency = memory.lwu(param + 0x1c);
        if (![44100, 22050, 11025, 48000].includes(frequency)) return 0x8024390B;
        if (memory.lwu(param + 0x20)) return outOfRange;
        this.micFrequency = frequency;
        return 0;
    }

    @nativeFunction(0x82A64030, 271)
    @I32 sceUsbCamStartMic() {
        this.micStarted = true;
        return 0;
    }

    @nativeFunction(0x5145868A, 271)
    @I32 sceUsbCamStopMic() {
        this.micStarted = false;
        this.micRead?.cancelDelay?.();
        this.micRead = undefined;
        this.micLength = this.micDue = 0;
        this.micWaiters?.finishAll(0, 0x7f);
        this.context.microphone?.release('camera');
        return 0;
    }

    @nativeFunction(0x3DC0088E, 271)
    @I32 sceUsbCamReadMic(@U32 address: number, @U32 size: number) {
        return this.beginMicRead(address, size, true);
    }

    @nativeFunction(0x36636925, 271, {disableInsideInterrupt: true})
    @I32 sceUsbCamReadMicBlocking(@U32 address: number, @U32 size: number, @THREAD thread: Thread) {
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const result = this.beginMicRead(address, size, false);
        return result || this.sceUsbCamWaitReadMicEnd(thread);
    }

    private beginMicRead(address: number, size: number, nonblocking: boolean) {
        if (!this.micStarted) return notSetup;
        if (!size || (size & 1)) return invalidSize;
        if (!this.valid(address, size)) return invalidAddress;
        const {clock} = this.context.threadManager;
        const now = clock.eventMicroseconds;
        if (now < this.micDue) return busy;
        if (this.micRead) this.finishMicRead(this.micRead);
        const read: MicRead = {address, size, frequency: this.micFrequency};
        this.micRead = read;
        const delay = Math.ceil(size * 500000 / read.frequency);
        const {microphone, memory} = this.context;
        microphone?.offer('camera');
        if (nonblocking && !microphone?.connected) memory.memset(address, 0, size);
        this.micDue = clock.eventMicrosecondsAfter(delay);
        this.micLength = 0;
        read.cancelDelay = clock.schedule(delay, sceUsbCam.finishMicRead({camera: this, read}));
        return 0;
    }

    private finishMicRead(read: MicRead) {
        if (read !== this.micRead) return;
        const {microphone, memory} = this.context;
        microphone?.offer('camera');
        if (microphone?.connected) {
            microphone.writePcm(memory.getPointerStream(read.address, read.size)!, read.size / 2, read.frequency);
        } else {
            memory.memset(read.address, 0, read.size);
        }
        this.micRead = undefined;
        this.micLength = read.size;
        this.micWaiters?.finishAll(read.size, 0x7f);
    }

    @nativeFunction(0x5778B452, 271)
    @I32 sceUsbCamGetMicDataLength() {
        if (this.context.threadManager.clock.microseconds < this.micDue) return 0;
        if (this.micRead) this.finishMicRead(this.micRead);
        return this.micLength;
    }

    @nativeFunction(0xF8847F60, 271)
    @I32 sceUsbCamPollReadMicEnd() {
        return this.sceUsbCamGetMicDataLength();
    }

    @nativeFunction(0xB048A67D, 271)
    @I32 sceUsbCamWaitReadMicEnd(@THREAD thread: Thread) {
        const wait = this.micDue - this.context.threadManager.clock.microseconds;
        if (wait <= 0) return this.sceUsbCamGetMicDataLength();
        if (!this.micRead) return thread.delay(wait, AcceptCallbacks.NO, this.micLength);
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const waiters = this.micWaiters ??= new KernelWaitQueue(this, 'sceUsbCamWaitReadMicEnd');
        return waiters.wait(thread, this.micRead, null, AcceptCallbacks.NO);
    }
}
