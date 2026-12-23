import {AcceptCallbacks, logger, sprintf, WaitingThreadInfo} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {I32, U32, THREAD, F32, nativeFunction} from "../utils";
import {Thread} from "../manager/thread";
import {PspDisplay} from "../../core/display";
import {Memory} from "../../core/memory";
import {PixelFormat} from "../../core/pixelformat";
import {SceKernelErrors} from "../SceKernelErrors";

const console = logger.named("sceDisplay")

export class sceDisplay {
	constructor(private context: EmulatorContext) { }

	private initialized = false;
	private hcountOffset = 0;
    private brightness = 84;
    private resumeMode = 0;
    private holdMode = 0;

	@nativeFunction(0x0E20F177, 150)
    @U32 sceDisplaySetMode(@U32 mode: number, @U32 width: number, @U32 height: number, @THREAD thread: Thread) {
		console.info(sprintf("sceDisplay.sceDisplaySetMode(mode: %d, width: %d, height: %d)", mode, width, height));
		if (mode !== 0) return SceKernelErrors.ERROR_INVALID_MODE;
		if (width !== 480 || height !== 272) return SceKernelErrors.ERROR_INVALID_SIZE;
		this.initialized = true;
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return 0;
		return this._waitVblankStartAsync(thread, AcceptCallbacks.NO);
	}

	@nativeFunction(0xDEA197D4, 150)
    @U32 sceDisplayGetMode(@U32 modePtr: number, @U32 widthPtr: number, @U32 heightPtr: number) {
        if ((modePtr | widthPtr | heightPtr) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
		this.writeDisplayValue(modePtr, 0);
		this.writeDisplayValue(widthPtr, 480);
		this.writeDisplayValue(heightPtr, 272);
		return 0;
	}

	_waitVblankAsync(thread: Thread, acceptCallbacks: AcceptCallbacks) {
		if (this.context.display.syncToCurrentVblank(thread)) return 1;
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		return new WaitingThreadInfo('_waitVblankAsync', this.context.display, this.context.display.waitVblankStartAsync(thread), acceptCallbacks);
	}

	_waitVblankStartAsync(thread: Thread, acceptCallbacks: AcceptCallbacks, count = 1) {
		if (count <= 0) return SceKernelErrors.ERROR_INVALID_VALUE;
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		return new WaitingThreadInfo('_waitVblankStartAsync', this.context.display, this.context.display.waitVblankStartAsync(thread, count), acceptCallbacks);
	}

	@nativeFunction(0x36CDFADE, 150)
    @U32 sceDisplayWaitVblank(@THREAD thread: Thread, @I32 cycleNum: number) {
		return this._waitVblankAsync(thread, AcceptCallbacks.NO);
	}

	@nativeFunction(0x8EB9EC49, 150)
    @U32 sceDisplayWaitVblankCB(@THREAD thread: Thread, @I32 cycleNum: number) {
		return this._waitVblankAsync(thread, AcceptCallbacks.YES);
	}

	@nativeFunction(0x984C27E7, 150, {disableInsideInterrupt: true})
    @U32 sceDisplayWaitVblankStart(@THREAD thread: Thread) {
		return this._waitVblankStartAsync(thread, AcceptCallbacks.NO);
	}

	@nativeFunction(0x46F186C3, 150, {disableInsideInterrupt: true})
    @nativeFunction(0xE38CA615, 660, {disableInsideInterrupt: true})
    @U32 sceDisplayWaitVblankStartCB(@THREAD thread: Thread) {
		return this._waitVblankStartAsync(thread, AcceptCallbacks.YES);
	}

	@nativeFunction(0x40F1469C, 500)
	@I32 sceDisplayWaitVblankStartMulti(@I32 count: number, @THREAD thread: Thread) {
		return this._waitVblankStartAsync(thread, AcceptCallbacks.NO, count);
	}

	@nativeFunction(0x77ED8B3A, 500)
	@I32 sceDisplayWaitVblankStartMultiCB(@I32 count: number, @THREAD thread: Thread) {
		return this._waitVblankStartAsync(thread, AcceptCallbacks.YES, count);
	}

	@nativeFunction(0x9C6EAAD7, 150)
    @I32 sceDisplayGetVcount() {
		this.context.threadManager.clock.advance(150);
		this.context.display.updateTime();
		return this.context.display.vblankCount;
	}

	@nativeFunction(0xDBA6C4C4, 150)
    @F32 sceDisplayGetFramePerSec() {
		return PspDisplay.VERTICAL_SYNC_HZ;
	}

	@nativeFunction(0x4D4E10EC, 150)
	@I32 sceDisplayIsVblank() {
		this.context.display.updateTime();
		return (this.context.display.secondsLeftForVblank == 0);
	}

	@nativeFunction(0xB4F378FA, 150)
	@I32 sceDisplayIsForeground() { return Number(this.initialized && this.context.display.foreground); }

	@nativeFunction(0x21038913, 150)
	@I32 sceDisplayIsVsync() {
		this.context.display.updateTime();
		return Number(this.context.display.vsync);
	}

	@nativeFunction(0x69B53541, 150)
	@I32 sceDisplayGetVblankRest() {
		this.context.display.updateTime();
		return this.context.display.vblankRest;
	}

	@nativeFunction(0x289D82FE, 150)
	@U32 sceDisplaySetFrameBuf(@U32 address: number, @I32 bufferWidth: number, @U32 pixelFormat: PixelFormat, @U32 sync: SebufMode, @THREAD thread: Thread) {
        const display = this.context.display;
        if (sync !== SebufMode.IMMEDIATE && sync !== SebufMode.NEXTFRAME) return SceKernelErrors.ERROR_INVALID_MODE;
        const segment = address >>> 29;
        const physical = address & 0x1fffffff;
        const inVram = physical >= Memory.DEFAULT_FRAME_ADDRESS && physical < Memory.DEFAULT_FRAME_ADDRESS + 0x800000;
        const inRam = physical >= Memory.MAIN_OFFSET && physical < 0x10000000;
        if ((address & 15) || (segment !== 0 && segment !== 2 && segment !== 4 && segment !== 5) ||
            (address !== 0 && !inVram && !inRam)) return SceKernelErrors.ERROR_INVALID_POINTER;
        if ((bufferWidth & 63) || (address !== 0 && bufferWidth === 0)) return SceKernelErrors.ERROR_INVALID_SIZE;
        if (pixelFormat > PixelFormat.RGBA_8888) return SceKernelErrors.ERROR_INVALID_FORMAT;
        if (sync === SebufMode.IMMEDIATE) {
            const latched = display.getFrameBuffer(true);
            if (bufferWidth !== latched.bufferWidth || pixelFormat !== latched.pixelFormat) return SceKernelErrors.ERROR_INVALID_MODE;
        }
        const previous = display.address;
        // A game can complete a GE list and swap buffers without calling sceGeDrawSync.
        const frame = {address, bufferWidth, pixelFormat};
        const immediateFlip = sync === SebufMode.IMMEDIATE && previous && address && previous !== address;
        this.context.ge.finishRenderTargetWrites(immediateFlip ? frame : undefined);
        display.setFrameBuffer(frame, sync === SebufMode.NEXTFRAME);
        display.sync = sync;
        if (display instanceof PspDisplay && previous && address && previous !== address && display.mustWaitVBlank) {
            // Interrupt handlers can flip without a guest wait. Pace the host
            // scheduler at its next turn, leaving the interrupt synchronous.
            thread.manager.clock.paceFrame();
            if (thread.manager.dispatchEnabled && !thread.state.insideInterrupt) {
                const wait = display.paceBufferSwap();
                if (wait) return new WaitingThreadInfo('sceDisplaySetFrameBuf', display, wait, AcceptCallbacks.NO);
            }
        }
        return 0;
	}

	@nativeFunction(0xEEDA2E54, 150)
    @U32 sceDisplayGetFrameBuf(@U32 topaddrPtr: number, @U32 bufferWidthPtr: number, @U32 pixelFormatPtr: number, @I32 sync: SebufMode) {
        if ((topaddrPtr | bufferWidthPtr | pixelFormatPtr) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        if (!topaddrPtr) return SceKernelErrors.ERROR_INVALID_POINTER;
		const frame = this.context.display.getFrameBuffer(sync === SebufMode.NEXTFRAME);
		this.writeDisplayValue(topaddrPtr, frame.address);
		this.writeDisplayValue(bufferWidthPtr, frame.bufferWidth);
		this.writeDisplayValue(pixelFormatPtr, frame.pixelFormat);
		return 0;
	}

    @nativeFunction(0x7ED59BC4, 150, {disableInsideInterrupt: true})
    @nativeFunction(0x3552AB11, 660, {disableInsideInterrupt: true})
    @U32 sceDisplaySetHoldMode(@U32 mode: number) {
        this.holdMode = mode;
        return 0;
    }

    @nativeFunction(0xA544C486, 150, {disableInsideInterrupt: true})
    @nativeFunction(0x03F16FD4, 660, {disableInsideInterrupt: true})
    @U32 sceDisplaySetResumeMode(@U32 mode: number) {
        this.resumeMode = mode;
        return 0;
    }

    @nativeFunction(0x996881D2, 660)
    @U32 sceDisplay_driver_996881D2() {
        // Type 1 LCD panel identifier queried by the VSH video player.
        return 0x0103000B;
    }

    @nativeFunction(0x9E3C6DC6, 150)
    @U32 sceDisplaySetBrightness(@I32 level: number, @I32 sync: number) {
        if (level < 0 || level > 100) return SceKernelErrors.ERROR_INVALID_ARGUMENT;
        if (sync !== 0 && sync !== 1) return SceKernelErrors.ERROR_INVALID_MODE;
        this.brightness = level;
        return 0;
    }

    @nativeFunction(0x31C4BAA8, 150)
    @U32 sceDisplayGetBrightness(@U32 level: number, @U32 other: number) {
        if ((level | other) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        this.writeDisplayValue(level, this.brightness ?? 84);
        this.writeDisplayValue(other, 0);
        return 0;
    }

    @nativeFunction(0xBF79F646, 150)
    @U32 sceDisplayGetResumeMode(@U32 mode: number) {
        if ((mode | 0) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        this.writeDisplayValue(mode, this.resumeMode ?? 0);
        return 0;
    }

	private writeDisplayValue(output: number, value: number) {
        const memory = this.context.memory;
		if (output && !(output & 3) && memory.isValidAddress(output) && memory.availableAfterAddress(output) >= 4) {
            memory.writeInt32(output, value);
        }
	}

	@nativeFunction(0x773DD3A3, 150)
    @U32 sceDisplayGetCurrentHcount() {
		this.context.threadManager.clock.advance(275);
		this.context.display.updateTime();
		return this.context.display.hcountCurrent;
	}

	@nativeFunction(0x210EAB3A, 150)
	@I32 sceDisplayGetAccumulatedHcount() {
		this.context.display.updateTime();
		const count = (this.context.display.hcountTotal + this.hcountOffset) & 0x7fffffff;
		this.context.threadManager.clock.advance(235);
		return count;
	}

	@nativeFunction(0xA83EF139, 150)
	@I32 sceDisplayAdjustAccumulatedHcount(@I32 value: number) {
		if (value < 0) return SceKernelErrors.ERROR_INVALID_VALUE;
		this.context.display.updateTime();
		this.hcountOffset = value - this.context.display.hcountTotal;
		return 0;
	}
}

enum SebufMode {
    IMMEDIATE = 0,
    NEXTFRAME = 1
}
