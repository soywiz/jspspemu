import "../emu/global"

import {ArrayBufferUtils, logger, PromiseFast, Signal1} from "../global/utils";
import {PixelConverter, PixelFormat} from "./pixelformat";
import {Memory} from "./memory";
import {InterruptManager, PspInterrupts} from "./interrupt";

export interface ThreadWaiter {
	delayMicrosecondsAsync(delayMicroseconds: number, allowcompensating:boolean): Promise<number>;
}

export interface IPspDisplay {
	address: number;
	bufferWidth: number;
	pixelFormat: PixelFormat;
	sync: number;
	waitVblankAsync(waiter: ThreadWaiter): Promise<number>;
	waitVblankStartAsync(waiter: ThreadWaiter, count?: number): Promise<number>;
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

	waitVblankAsync(waiter: ThreadWaiter) {
		return waiter.delayMicrosecondsAsync(20000, true);
	}

	waitVblankStartAsync(waiter: ThreadWaiter, count = 1) {
		return waiter.delayMicrosecondsAsync(20000 * count, true);
	}

	setEnabledDisplay(enable: boolean) {
	}
}

const console = logger.named('display')

export class PspDisplay extends BasePspDisplay implements IPspDisplay {
	private context: CanvasRenderingContext2D|null;
	vblank = new Signal1<number>();
    // @ts-ignore
	private imageData: ImageData;
	private enabled: boolean = true;
	private _hcount: number = 0;
	private startTime: number = 0;

	static PROCESSED_PIXELS_PER_SECOND = 9000000; // hz
	static CYCLES_PER_PIXEL = 1;
	static PIXELS_IN_A_ROW = 525;

	static VSYNC_ROW = 272;
	//static VSYNC_ROW = 100;

	static NUMBER_OF_ROWS = 286;
	static HCOUNT_PER_VBLANK = 285.72;

	static HORIZONTAL_SYNC_HZ = (PspDisplay.PROCESSED_PIXELS_PER_SECOND * PspDisplay.CYCLES_PER_PIXEL) / PspDisplay.PIXELS_IN_A_ROW; // 17142.85714285714
	static HORIZONTAL_SECONDS = 1 / PspDisplay.HORIZONTAL_SYNC_HZ; // 5.8333333333333E-5

	static VERTICAL_SYNC_HZ = PspDisplay.HORIZONTAL_SYNC_HZ / PspDisplay.HCOUNT_PER_VBLANK; // 59.998800024
	static VERTICAL_SECONDS = 1 / PspDisplay.VERTICAL_SYNC_HZ; // 0.016667
    private static HOST_FRAME_BUDGET_MS = PspDisplay.VERTICAL_SECONDS * 1000 * 1.2;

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
    private vblankTimer: ReturnType<typeof setTimeout> | undefined;
    private vblankWaiters: Array<{target: number, resolve: (result: number) => void}> = [];

    private getCurrentMs() { return performance.now() }

    updateTime() {
        const elapsed = (this.getCurrentMs() - this.startTime) / 1000;
        const period = PspDisplay.VERTICAL_SECONDS;
        const blankStart = PspDisplay.VSYNC_ROW * PspDisplay.HORIZONTAL_SECONDS;
        const phase = elapsed % period;
        const untilBlank = blankStart - phase;
        this.hcountTotal = Math.floor(elapsed * PspDisplay.HORIZONTAL_SYNC_HZ);
        this.hcountCurrent = Math.floor(phase * PspDisplay.HORIZONTAL_SYNC_HZ);
        this.vblankCount = Math.floor((elapsed - blankStart) / period) + 1;
        this.secondsLeftForVblank = Math.max(0, untilBlank);
        this.secondsLeftForVblankStart = untilBlank > 0 ? untilBlank : untilBlank + period;
    }

	constructor(public memory: Memory, private interruptManager: InterruptManager, public canvas: HTMLCanvasElement, private webglcanvas: HTMLCanvasElement) {
		super();
		if (this.canvas) {
            console.info('Canvas');
			this.context = <CanvasRenderingContext2D>this.canvas.getContext('2d');
			this.imageData = this.context.createImageData(512, 272);
			this.setEnabledDisplay(true);
		} else {
            console.info('NO Canvas');
			this.context = null;
			this.setEnabledDisplay(false);
		}
	}

	update() {
		if (!this.context || !this.imageData) return;
		if (!this.enabled) return;

        const imageData = this.imageData;
        //const w8 = <Uint8ClampedArray><any>imageData.data;
        const w8 = <Uint8Array><any>imageData.data;
        const w32 = ArrayBufferUtils.uint8ToUint32(w8);
        const baseAddress = this.address & 0x0FFFFFFF;

        PixelConverter.decode(this.pixelFormat, this.memory.getPointerU8Array(baseAddress), w32, false);
		this.context.putImageData(imageData, 0, 0);
	}

	setEnabledDisplay(enable: boolean) {
		//console.log(`display.setEnabledDisplay:${enable}`);
		this.enabled = enable;
		if (this.canvas) this.canvas.style.display = enable ? 'block' : 'none';
		if (this.webglcanvas) this.webglcanvas.style.display = !enable ? 'block' : 'none';

		//this.canvas.style.display = 'none';
		//this.webglcanvas.style.display = 'block';
	}

    register() {
        this.startTime = this.getCurrentMs();
        this.dispatchedVblank = 0;
        this.bufferSwapVblank = -1;
        this.lastHostFrameMs = this.startTime;
        this.lastSlowHostFrameMs = -Infinity;
        this.clockRunning = true;
        this.updateTime();
        this.scheduleVblank();
    }

    unregister() {
        this.clockRunning = false;
        if (this.vblankTimer !== undefined) clearTimeout(this.vblankTimer);
        this.vblankTimer = undefined;
        this.vblankWaiters = [];
    }

    private scheduleVblank() {
        const blankStart = PspDisplay.VSYNC_ROW * PspDisplay.HORIZONTAL_SECONDS;
        const deadline = this.startTime + 1000 * (blankStart + this.dispatchedVblank * PspDisplay.VERTICAL_SECONDS);
        this.vblankTimer = setTimeout(() => {
            this.vblankTimer = undefined;
            // If rendering is falling behind, let the next host frame wake the guest.
            const now = this.getCurrentMs();
            if (this.canvas && (now - this.lastHostFrameMs > PspDisplay.HOST_FRAME_BUDGET_MS || !this.hostKeepingUp(now))) return;
            this.dispatchVblank();
            if (this.clockRunning) this.scheduleVblank();
        }, Math.max(0, Math.ceil(deadline - this.getCurrentMs())));
    }

    frame() {
        const now = this.getCurrentMs();
        if (now - this.lastHostFrameMs > PspDisplay.HOST_FRAME_BUDGET_MS) this.lastSlowHostFrameMs = now;
        this.lastHostFrameMs = now;
        this.dispatchVblank();
        if (this.clockRunning && this.vblankTimer === undefined && this.hostKeepingUp(now)) this.scheduleVblank();
    }

    private hostKeepingUp(now: number) {
        return !this.canvas || now - this.lastSlowHostFrameMs >= PspDisplay.HOST_FRAME_BUDGET_MS * 3;
    }

    private dispatchVblank() {
        this.updateTime();
        if (this.vblankCount <= this.dispatchedVblank) return;

        // The browser's refresh can also service a due guest VBlank if it gets there first.
        this.dispatchedVblank = this.vblankCount;
        const waiters = this.vblankWaiters;
        this.vblankWaiters = [];
        this.update();
        this.vblank.dispatch(this.vblankCount);
        this.interruptManager.interrupt(PspInterrupts.PSP_VBLANK_INT);
        for (const waiter of waiters) {
            if (waiter.target <= this.dispatchedVblank) waiter.resolve(0);
            else this.vblankWaiters.push(waiter);
        }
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

    async waitVblankAsync(waiter: ThreadWaiter) {
        this.updateTime();
        if (this.secondsLeftForVblank === 0) return 0;
        return this.waitVblankStartAsync(waiter);
    }

    async waitVblankStartAsync(_waiter: ThreadWaiter, count = 1) {
        if (!this.mustWaitVBlank) return 0;
        this.updateTime();
        return this.waitForVblank(this.vblankCount + count);
    }

    private waitForVblank(target: number) {
        return new Promise<number>(resolve => this.vblankWaiters.push({target, resolve}));
    }
}
