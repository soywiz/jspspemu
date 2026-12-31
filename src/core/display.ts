import "../emu/global"

import {ArrayBufferUtils, logger, PromiseFast, Signal1} from "../global/utils";
import {PixelConverter, PixelFormat} from "./pixelformat";
import {Memory} from "./memory";
import {InterruptManager, PspInterrupts} from "./interrupt";
import type {EmulatedClock} from "./component";

export interface ThreadWaiter {
	delayMicrosecondsAsync(delayMicroseconds: number, allowcompensating:boolean): Promise<number>;
}

export interface DisplayFrameBuffer {
    address: number;
    bufferWidth: number;
    pixelFormat: PixelFormat;
}

export type DisplayCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface IPspDisplay {
	address: number;
	bufferWidth: number;
	pixelFormat: PixelFormat;
	sync: number;
	foreground: boolean;
	vsync: boolean;
	vblankRest: number;
	getFrameBuffer(latched: boolean): DisplayFrameBuffer;
	setFrameBuffer(frame: DisplayFrameBuffer, latched: boolean): void;
	syncToCurrentVblank(waiter: ThreadWaiter): boolean;
	waitVblankStartAsync(waiter: ThreadWaiter, count?: number): Promise<number> | PromiseFast<number>;
	setEnabledDisplay(enable: boolean): void;
	updateTime(): void;
	vblankCount: number;
	hcountTotal: number;
	hcountCurrent: number;
	secondsLeftForVblank: number;
	secondsLeftForVblankStart: number;
	vblank: Signal1<number>;
}

export class BasePspDisplay {
	address = Memory.DEFAULT_FRAME_ADDRESS
	bufferWidth = 512
	pixelFormat = PixelFormat.RGBA_8888
	sync = 1
	foreground = false;
	vsync = false;
	vblankRest = -1;
	private latchedFrame?: DisplayFrameBuffer;

    getFrameBuffer(latched: boolean): DisplayFrameBuffer {
        if (latched && this.latchedFrame) return this.latchedFrame;
        return {address: this.address, bufferWidth: this.bufferWidth, pixelFormat: this.pixelFormat};
    }

    setFrameBuffer(frame: DisplayFrameBuffer, latched: boolean) {
        this.bufferWidth = frame.bufferWidth;
        this.pixelFormat = frame.pixelFormat;
        if (latched) this.latchedFrame = frame;
        else {
            this.address = frame.address;
            this.latchedFrame = undefined;
        }
    }

    protected applyLatchedFrame() {
        if (this.latchedFrame) this.setFrameBuffer(this.latchedFrame, false);
        this.foreground = this.address !== 0;
    }
}

export class DummyPspDisplay extends BasePspDisplay implements IPspDisplay {
	vblankCount: number = 0;
	hcountTotal = 0;
	hcountCurrent = 0;
	secondsLeftForVblank = 0.1;
	secondsLeftForVblankStart = 0.1;
	vblank = new Signal1<number>();

	constructor() {
		super();
	}

	updateTime() {
	}

	syncToCurrentVblank(_waiter: ThreadWaiter) { return false; }

	waitVblankStartAsync(waiter: ThreadWaiter, count = 1) {
		return waiter.delayMicrosecondsAsync(20000 * count, true);
	}

	setEnabledDisplay(enable: boolean) {
	}
}

const console = logger.named('display')

export class PspDisplay extends BasePspDisplay implements IPspDisplay {
    // Host callbacks belong to the current launch and stay outside PSP save states.
    private static readonly hostVblankCallbacks = new WeakMap<PspDisplay, {
        present: () => boolean | void; vblanks: number; flips: number; previousAddress: number;
    }>();
    private static readonly hostVblankObservers = new WeakMap<PspDisplay, Signal1<number>>();
    private static readonly hostCanvasFrames = new WeakMap<PspDisplay, {present: () => void, previous: Uint8Array, valid: boolean}>();
	private context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
	vblank = new Signal1<number>();
    vblankEnd = new Signal1<number>();
    // @ts-ignore
	private imageData: ImageData;
	private enabled: boolean = true;
	private _hcount: number = 0;
	private startTime: number = 0;

	static PROCESSED_PIXELS_PER_SECOND = 9000000; // hz
	static CYCLES_PER_PIXEL = 1;
	static PIXELS_IN_A_ROW = 525;

	static NUMBER_OF_ROWS = 286;

	static HORIZONTAL_SYNC_HZ = (PspDisplay.PROCESSED_PIXELS_PER_SECOND * PspDisplay.CYCLES_PER_PIXEL) / PspDisplay.PIXELS_IN_A_ROW; // 17142.85714285714
	static HORIZONTAL_SECONDS = 1 / PspDisplay.HORIZONTAL_SYNC_HZ; // 5.8333333333333E-5

	static VERTICAL_SYNC_HZ = PspDisplay.HORIZONTAL_SYNC_HZ / PspDisplay.NUMBER_OF_ROWS;
	static VERTICAL_SECONDS = 1 / PspDisplay.VERTICAL_SYNC_HZ;
    private static VBLANK_SECONDS = 0.000818;
    private static FIRST_VBLANK_SECONDS = PspDisplay.VERTICAL_SECONDS - PspDisplay.VBLANK_SECONDS;
    private static HOST_FRAME_BUDGET_MS = PspDisplay.VERTICAL_SECONDS * 1000 * 1.2;
    private static VBLANK_NO_HANDLER_US = 63;
    private static VBLANK_HANDLER_ENTRY_US = 29;
    private static VBLANK_HANDLER_EXIT_US = 43;
    private static VBLANK_WAKE_US = 16;
    private static VBLANK_EXTRA_WAITER_US = 3;
    // Thread dispatch accounts for the remainder of the measured waiter-to-waiter latency.
    private static VBLANK_WAIT_SYSCALL_US = 6;

    hcountTotal = 0;
    hcountCurrent = 0;
    vblankCount = 0;
    secondsLeftForVblank = 0;
    secondsLeftForVblankStart = 0;
    private dispatchedVblank = 0;
    private bufferSwapVblank = -1;
    private lastHostFrameMs = 0;
    private lastSlowHostFrameMs = -Infinity;
    private clockRunning = false;
    private cancelVblank?: () => void;
    private cancelVblankEnd?: () => void;
    private vblankWaiters: Array<{target: number, thread?: ThreadWaiter, resolve: (result: number) => void}> = [];
    private lastVblankByThread = new WeakMap<ThreadWaiter, number>();

    private getCurrentMs() { return this.clock ? this.clock.microseconds / 1000 : performance.now(); }

    nextVblankEndDelay() {
        this.updateTime();
        return Math.ceil((this.secondsLeftForVblankStart + PspDisplay.VBLANK_SECONDS) * 1_000_000);
    }

    updateTime() {
        const elapsed = (this.getCurrentMs() - this.startTime) / 1000;
        const period = PspDisplay.VERTICAL_SECONDS;
        const fromFirstVblank = elapsed - PspDisplay.FIRST_VBLANK_SECONDS;
        this.vblankCount = Math.floor(fromFirstVblank / period) + 1;
        const phase = fromFirstVblank - (this.vblankCount - 1) * period;
        const inVblank = phase < PspDisplay.VBLANK_SECONDS;
        this.hcountCurrent = Math.floor(phase * PspDisplay.HORIZONTAL_SYNC_HZ);
        this.hcountTotal = this.vblankCount * PspDisplay.NUMBER_OF_ROWS + this.hcountCurrent;
        this.secondsLeftForVblankStart = period - phase;
        this.secondsLeftForVblank = inVblank ? 0 : this.secondsLeftForVblankStart;
        this.vsync = phase >= 0.0005925 && phase <= 0.0007265;
        this.vblankRest = inVblank ? Math.ceil((PspDisplay.VBLANK_SECONDS - phase) * PspDisplay.HORIZONTAL_SYNC_HZ) : -1;
    }

	constructor(public memory: Memory, private interruptManager: InterruptManager, public canvas: DisplayCanvas,
                private webgpuCanvas: DisplayCanvas, private clock?: EmulatedClock) {
		super();
		if (this.canvas) {
            console.info('Canvas');
			this.context = this.canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
			if (this.context) this.imageData = this.context.createImageData(this.canvas.width, this.canvas.height);
			this.setEnabledDisplay(!!this.context);
		} else {
            console.info('NO Canvas');
			this.context = null;
			this.setEnabledDisplay(false);
		}
	}

	update() {
		if (!this.context || !this.imageData) return;
		if (!this.enabled) return;
        const baseAddress = this.address & Memory.MASK;
		if (!baseAddress || !this.memory.isValidAddress(baseAddress) || !this.bufferWidth) {
            this.invalidateCanvasFrame();
			this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
			return;
		}

        const imageData = this.imageData;
        const {width, height} = imageData;
        const bytesPerPixel = PixelConverter.getSizeInBytes(this.pixelFormat, 1);
        const rowBytes = width * bytesPerPixel;
        const pitch = this.bufferWidth * bytesPerPixel;
        const available = Math.floor(this.memory.availableAfterAddress(baseAddress) / bytesPerPixel) * bytesPerPixel;
        const size = Math.min(available, (height - 1) * pitch + rowBytes);
        const source = this.memory.readDisplay(baseAddress, size, pitch, rowBytes);
        const rgba = new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength);
        const pixels = ArrayBufferUtils.uint8ToUint32(rgba);
        if (pitch === rowBytes) {
            PixelConverter.decode(this.pixelFormat, source, pixels, false);
        } else {
            for (let y = 0; y < height; y++) {
                const row = source.subarray(y * pitch, y * pitch + rowBytes);
                PixelConverter.decode(this.pixelFormat, row, pixels.subarray(y * width, (y + 1) * width), false);
            }
        }
        // Movies can repeat a frame at every other vblank, even when the
        // game flips addresses. Compare visible pixels only, excluding pitch.
        const host = PspDisplay.hostCanvasFrames.get(this);
        if (host?.valid && ArrayBufferUtils.equalBytes(host.previous, rgba)) return;
        this.context.putImageData(imageData, 0, 0);
        if (host) {
            if (host.previous.length !== rgba.length) host.previous = new Uint8Array(rgba.length);
            host.previous.set(rgba);
            host.valid = true;
            host.present();
        }
	}

    setHostCanvasFrameCallback(present: () => void) {
        PspDisplay.hostCanvasFrames.set(this, {present, previous: new Uint8Array(0), valid: false});
    }

    private invalidateCanvasFrame() {
        const host = PspDisplay.hostCanvasFrames.get(this);
        if (host) host.valid = false;
    }

	setEnabledDisplay(enable: boolean) {
        if (this.enabled && !enable) this.invalidateCanvasFrame();
		this.enabled = enable;
		if (this.canvas && 'style' in this.canvas) this.canvas.style.display = enable ? 'block' : 'none';
		if (this.webgpuCanvas && 'style' in this.webgpuCanvas) this.webgpuCanvas.style.display = !enable ? 'block' : 'none';

	}

    // A callback can report that the player presented a new image.
    setHostVblankCallback(callback: () => boolean | void) {
        PspDisplay.hostVblankCallbacks.set(this, {present: callback, vblanks: 0, flips: 0, previousAddress: 0});
    }

    get hostDisplayActivity(): {vblanks: number; flips: number} | undefined {
        return PspDisplay.hostVblankCallbacks.get(this);
    }

    observeHostVblank(callback: (frame: number) => void) {
        let signal = PspDisplay.hostVblankObservers.get(this);
        if (!signal) PspDisplay.hostVblankObservers.set(this, signal = new Signal1<number>());
        return signal.add(callback);
    }

    register() {
        // Create the line before save-state bindings can observe the first VBlank.
        this.interruptManager.get(PspInterrupts.PSP_VBLANK_INT);
        this.startTime = this.getCurrentMs();
        this.dispatchedVblank = 0;
        this.bufferSwapVblank = -1;
        this.lastVblankByThread = new WeakMap();
        this.lastHostFrameMs = this.startTime;
        this.lastSlowHostFrameMs = -Infinity;
        this.clockRunning = true;
        this.updateTime();
        this.scheduleVblank();
    }

    unregister() {
        this.clockRunning = false;
        this.cancelVblank?.();
        this.cancelVblankEnd?.();
        this.cancelVblank = undefined;
        this.cancelVblankEnd = undefined;
        this.vblankWaiters = [];
    }

    pauseHostTimers() {
        const waitingForVblankEnd = this.cancelVblankEnd !== undefined;
        this.cancelVblank?.();
        this.cancelVblankEnd?.();
        this.cancelVblank = this.cancelVblankEnd = undefined;
        return waitingForVblankEnd;
    }

    restoreClock(clock: EmulatedClock, savedAt: number) {
        this.invalidateCanvasFrame();
        if (this.clock) return;
        // Browser states made with a wall-clock display retain their position
        // within the PSP refresh when loading on an emulated display clock.
        const elapsed = savedAt - this.startTime;
        this.clock = clock;
        this.startTime = this.getCurrentMs() - elapsed;
    }

    resumeHostTimers(waitingForVblankEnd: boolean, rewindMs = 0) {
        if (!this.clock) {
            this.startTime += rewindMs;
            this.lastHostFrameMs += rewindMs;
            this.lastSlowHostFrameMs += rewindMs;
        }
        if (waitingForVblankEnd) this.scheduleVblankEnd(this.dispatchedVblank);
        if (this.clockRunning) this.scheduleVblank();
        if (rewindMs) {
            this.setEnabledDisplay(this.enabled);
            this.update();
        }
    }

    private scheduleVblank() {
        const deadline = this.startTime + 1000 * (PspDisplay.FIRST_VBLANK_SECONDS + this.dispatchedVblank * PspDisplay.VERTICAL_SECONDS);
        const delay = deadline - this.getCurrentMs();
        if (this.clock) {
            this.cancelVblank = this.clock.schedule(Math.max(1, delay * 1000), () => {
                this.cancelVblank = undefined;
                this.dispatchVblank();
                if (this.clockRunning) this.scheduleVblank();
            });
            return;
        }
        const timer = setTimeout(() => {
            this.cancelVblank = undefined;
            // If rendering is falling behind, let the next host frame wake the guest.
            const now = this.getCurrentMs();
            if (this.canvas && (now - this.lastHostFrameMs > PspDisplay.HOST_FRAME_BUDGET_MS || !this.hostKeepingUp(now))) return;
            this.dispatchVblank();
            if (this.clockRunning) this.scheduleVblank();
        }, Math.max(0, Math.ceil(delay)));
        this.cancelVblank = () => clearTimeout(timer);
    }

    frame() {
        if (this.clock) return;
        const now = this.getCurrentMs();
        if (now - this.lastHostFrameMs > PspDisplay.HOST_FRAME_BUDGET_MS) this.lastSlowHostFrameMs = now;
        this.lastHostFrameMs = now;
        this.dispatchVblank();
        if (this.clockRunning && this.cancelVblank === undefined && this.hostKeepingUp(now)) this.scheduleVblank();
    }

    private hostKeepingUp(now: number) {
        return !this.canvas || now - this.lastSlowHostFrameMs >= PspDisplay.HOST_FRAME_BUDGET_MS * 3;
    }

    private scheduleVblankEnd(frame: number) {
        if (!this.vblankEnd.length) return;
        this.cancelVblankEnd?.();
        const delay = this.startTime + frame * PspDisplay.VERTICAL_SECONDS * 1000 - this.getCurrentMs();
        const finish = () => {
            this.cancelVblankEnd = undefined;
            this.vblankEnd.dispatch(frame);
        };
        if (delay <= 0) finish();
        else if (this.clock) this.cancelVblankEnd = this.clock.schedule(delay * 1000, finish);
        else {
            const timer = setTimeout(finish, Math.ceil(delay));
            this.cancelVblankEnd = () => clearTimeout(timer);
        }
    }

    private dispatchVblank() {
        this.updateTime();
        if (this.vblankCount <= this.dispatchedVblank) return;

        // The browser's refresh can also service a due guest VBlank if it gets there first.
        this.dispatchedVblank = this.vblankCount;
        const waiters = this.vblankWaiters;
        this.vblankWaiters = [];
        this.applyLatchedFrame();
        this.vblank.dispatch(this.vblankCount);
        PspDisplay.hostVblankObservers.get(this)?.dispatch(this.vblankCount);
        const host = PspDisplay.hostVblankCallbacks.get(this);
        if (host) {
            host.vblanks++;
            if (this.address && host.previousAddress && this.address !== host.previousAddress) host.flips++;
            host.previousAddress = this.address;
            if (host.present()) this.clock?.paceFrame?.();
        }
        this.update();
        const ready = waiters.filter(waiter => waiter.target <= this.dispatchedVblank);
        this.vblankWaiters.push(...waiters.filter(waiter => waiter.target > this.dispatchedVblank));

        const clock = this.interruptManager.enabled ? this.clock : undefined;
        const handler = this.interruptManager.hasEnabledHandler(PspInterrupts.PSP_VBLANK_INT);
        // The guest CPU is servicing VBlank during this interval, including when no handler is installed.
        if (handler) clock?.advanceMicroseconds(PspDisplay.VBLANK_HANDLER_ENTRY_US);
        this.interruptManager.interrupt(PspInterrupts.PSP_VBLANK_INT);
        clock?.advanceMicroseconds(handler ? PspDisplay.VBLANK_HANDLER_EXIT_US : PspDisplay.VBLANK_NO_HANDLER_US);
        if (ready.length > 0) {
            clock?.advanceMicroseconds(PspDisplay.VBLANK_WAKE_US + PspDisplay.VBLANK_EXTRA_WAITER_US * (ready.length - 1));
            for (const waiter of ready) {
                if (waiter.thread) this.lastVblankByThread.set(waiter.thread, this.dispatchedVblank);
                waiter.resolve(0);
            }
        }
        this.scheduleVblankEnd(this.dispatchedVblank);
    }

    mustWaitVBlank = true;

    paceBufferSwap() {
        if (!this.canvas || !this.mustWaitVBlank) return;
        this.updateTime();
        if (this.vblankCount > this.bufferSwapVblank) {
            this.bufferSwapVblank = this.vblankCount;
            return;
        }

        // A tight swap loop can saturate the browser before it paints even one frame.
        this.bufferSwapVblank = this.vblankCount + 1;
        return this.waitForVblank(this.bufferSwapVblank);
    }

    syncToCurrentVblank(waiter: ThreadWaiter) {
        this.updateTime();
        if (this.secondsLeftForVblank !== 0) return false;
        this.lastVblankByThread.set(waiter, this.vblankCount);
        return true;
    }

    waitVblankStartAsync(waiter: ThreadWaiter, count = 1) {
        if (!this.mustWaitVBlank) return PromiseFast.resolve(0);
        this.updateTime();
        const tooLateForNext = this.clock && this.secondsLeftForVblankStart <= 115 / 1000000;
        const earliest = this.vblankCount + (tooLateForNext ? 2 : 1);
        const previous = this.lastVblankByThread.get(waiter);
        // Multi waits measure their interval from the same thread's last completed wait.
        const target = previous === undefined ? earliest : Math.max(earliest, previous + count);
        this.clock?.advanceMicroseconds(PspDisplay.VBLANK_WAIT_SYSCALL_US);
        return this.waitForVblank(target, waiter);
    }

    private waitForVblank(target: number, thread?: ThreadWaiter) {
        const addWaiter = (resolve: (result: number) => void) => {
            this.vblankWaiters.push({target, thread, resolve});
        };
        return this.clock || this.canvas ? new PromiseFast<number>(addWaiter) : new Promise<number>(addWaiter);
    }
}
