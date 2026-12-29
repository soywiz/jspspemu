import "../emu/global"
import {
    Int8,
    Struct,
    StructUInt8,
    StructStructArray,
    StructUInt32
} from "../global/struct";
import {MathUtils} from "../global/math";
import {Component, EmulatedClock} from "./component";
import {Stream} from "../global/stream";
import {registerStateCallback} from "../global/state_callback";
import {PromiseFast} from "../global/utils";

export const CTRL_SAMPLE_CAPACITY = 64;

export class PspController implements IPspController {
    private static readonly sampleTimer = registerStateCallback('controller.sampleTimer', (controller: PspController) => controller.sampleDue());
    private static readonly blockedHostInput = new WeakSet<PspController>();
    // The host observer belongs to this launch and survives restores of older guest states.
    private static readonly holdObservers = new WeakMap<PspController, (held: boolean) => void>();
    data = new SceCtrlData()
    samplingMode = 0;
    onHoldChanged?: (held: number) => void;
    private cycle = 0;

    private registered = false;
    private cancelSample?: () => void;
    private nextSampleTime = 0;
    private latchSamplingCount = 0;
    private previousButtons = 0;
    private make = 0;
    private break = 0;
    private press = 0;
    private release = 0;
    private interceptedButtons = 0;

    private contributors: PspControllerContributor[] = []
    private samples = Array.from({length: CTRL_SAMPLE_CAPACITY}, () => new SceCtrlData());
    private outputSample = new SceCtrlData();
    private writeIndex = 0;
    private unreadSamples = 1;
    private readers: Array<{output: Stream, count: number, negative: boolean, resolve: (result: number) => void}> = [];

    constructor(private clock?: EmulatedClock, observeHold?: (held: boolean) => void) {
        if (observeHold) PspController.holdObservers.set(this, observeHold);
    }

    private get currentMicroseconds() { return this.clock ? this.clock.microseconds : performance.now() * 1000; }

    addContributor(contributor: PspControllerContributor) {
        this.addContributors(contributor)
    }

    getContributors() { return this.contributors.slice(); }

    get hostInputContributors() { return this.contributors as readonly PspControllerContributor[]; }

    setHostInputBlocked(blocked: boolean) {
        if (blocked) PspController.blockedHostInput.add(this);
        else PspController.blockedHostInput.delete(this);
    }

    setButtonIntercept(buttons: number, intercept: boolean) {
        if (intercept) this.interceptedButtons |= buttons;
        else this.interceptedButtons &= ~buttons;
    }

    addContributors(...contributors: PspControllerContributor[]) {
        this.contributors.push(...contributors)
        contributors.forEach(it => it.register())
        return this
    }

    register() {
        this.registered = true;
        if (this.cycle) this.restartSamplingTimer();
    }

    unregister() {
        this.registered = false;
        this.restartSamplingTimer();
        this.readers = [];
        let contributor: PspControllerContributor | undefined
        while (contributor = this.contributors.pop()) {
            contributor.unregister()
        }
    }

    frame(timeStamp: number) {
        if (this.cycle === 0) this.sample(timeStamp);
    }

    get samplingCycle() { return this.cycle; }

    setSamplingCycle(cycle: number) {
        const previous = this.cycle;
        this.cycle = cycle;
        this.restartSamplingTimer();
        return previous;
    }

    private restartSamplingTimer() {
        this.cancelSample?.();
        this.cancelSample = undefined;
        if (!this.registered || !this.cycle) return;
        this.nextSampleTime = this.currentMicroseconds + this.cycle;
        this.scheduleSample();
    }

    pauseHostSampling() {
        if (this.clock) return;
        this.cancelSample?.();
        this.cancelSample = undefined;
    }

    resumeHostSampling(rewindMs = 0) {
        if (this.clock || !this.registered || !this.cycle) return;
        this.nextSampleTime += rewindMs * 1000;
        this.scheduleSample();
    }

    private scheduleSample() {
        const delay = this.nextSampleTime - this.currentMicroseconds;
        const sample = PspController.sampleTimer(this);
        if (this.clock) this.cancelSample = this.clock.schedule(Math.max(1, delay), sample);
        else {
            const timer = setTimeout(sample, Math.max(0, Math.ceil(delay / 1000)));
            this.cancelSample = () => clearTimeout(timer);
        }
    }

    private sampleDue() {
        this.cancelSample = undefined;
        const now = this.currentMicroseconds;
        const due = Math.floor((now - this.nextSampleTime) / this.cycle) + 1;
        const missed = Math.max(0, due - CTRL_SAMPLE_CAPACITY);
        this.nextSampleTime += missed * this.cycle;
        this.latchSamplingCount += missed;
        for (let i = missed; i < due; i++) {
            this.sample(this.nextSampleTime >>> 0);
            this.nextSampleTime += this.cycle;
        }
        this.scheduleSample();
    }

    private sample(timeStamp: number) {
        this.data.reset(timeStamp)
        const blocked = PspController.blockedHostInput.has(this);
        for (const contributor of this.contributors) {
            contributor.computeFrame()
            if (!blocked) this.data.setToMerge(this.data, contributor.data)
        }
        const sample = this.samples[this.writeIndex];
        sample.copyFrom(this.data);
        if (this.samplingMode === 0) sample.x = sample.y = 0;
        this.writeIndex = (this.writeIndex + 1) % CTRL_SAMPLE_CAPACITY;
        this.unreadSamples = Math.min(this.unreadSamples + 1, CTRL_SAMPLE_CAPACITY - 1);
        const buttons = sample.buttons & PspCtrlButtons.userMask;
        const changed = this.previousButtons ^ buttons;
        this.make |= buttons & changed;
        this.break |= this.previousButtons & changed;
        this.press |= buttons;
        this.release |= ~buttons;
        this.previousButtons = buttons;
        this.latchSamplingCount++;

        const reader = this.readers.shift();
        if (reader) reader.resolve(this.consumeSamples(reader.output, reader.count, reader.negative));
        if (changed & PspCtrlButtons.hold) {
            const held = (buttons & PspCtrlButtons.hold) !== 0;
            PspController.holdObservers.get(this)?.(held);
            this.onHoldChanged?.(Number(held));
        }
    }

    peekSamples(output: Stream, count: number, negative = false) {
        count = Math.min(count, Math.floor(output.available / SceCtrlData.struct.length));
        for (let index = this.writeIndex - count; index < this.writeIndex; index++) {
            this.outputSample.copyFrom(this.samples[(index + CTRL_SAMPLE_CAPACITY) % CTRL_SAMPLE_CAPACITY]);
            const buttons = this.outputSample.buttons & PspCtrlButtons.userMask & ~this.interceptedButtons;
            this.outputSample.buttons = negative ? ~buttons : buttons;
            SceCtrlData.struct.write(output, this.outputSample);
        }
        return count;
    }

    private consumeSamples(output: Stream, count: number, negative: boolean) {
        const available = Math.min(count, this.unreadSamples);
        this.unreadSamples = 0;
        return this.peekSamples(output, available, negative);
    }

    readSamples(output: Stream, count: number, negative = false): number | PromiseFast<number> {
        if (count === 0) return 0;
        if (this.unreadSamples > 0) return this.consumeSamples(output, count, negative);
        return new PromiseFast<number>(resolve => this.readers.push({output, count, negative, resolve}));
    }

    readLatch(output: Stream | null, reset: boolean) {
        const count = this.latchSamplingCount;
        if (output && output !== Stream.INVALID && output.available >= 16) {
            const visible = ~this.interceptedButtons;
            output.writeInt32(this.make & visible).writeInt32(this.break & visible).writeInt32(this.press & visible);
            output.writeInt32(this.release | (count ? this.interceptedButtons : 0));
        }
        if (reset) {
            this.make = this.break = this.press = this.release = 0;
            this.latchSamplingCount = 0;
        }
        return count;
    }
}

export class SceCtrlData extends Struct {
	@StructUInt32 timeStamp: number = 0;
    @StructUInt32 buttons: PspCtrlButtons = PspCtrlButtons.none;
    @StructUInt8 lx: number = 0;
    @StructUInt8 ly: number = 0;
	@StructStructArray(Int8, 6) _rsrv = new Int32Array(6)

    constructor() {
	    super()
		this.x = 0;
		this.y = 0;
	}

	reset(timeStamp: number = 0) {
	    this.timeStamp = timeStamp
        this.buttons = PspCtrlButtons.none
	    this.x = 0
        this.y = 0
    }

    setToMerge(l: SceCtrlData, r: SceCtrlData) {
	    this.timeStamp = l.timeStamp
	    this.x = l.x + r.x
        this.y = l.y + r.y
        this.buttons = l.buttons | r.buttons
    }

    copyFrom(other: SceCtrlData) {
        this.timeStamp = other.timeStamp
        this.buttons = other.buttons
        this.lx = other.lx
        this.ly = other.ly
    }
		
	get x() { return (this.lx - 128) / (this.lx < 128 ? 128 : 127); }
	get y() { return (this.ly - 128) / (this.ly < 128 ? 128 : 127); }

	set x(value: number) { this.lx = Math.round(MathUtils.clamp0_255(128 + value * (value < 0 ? 128 : 127))); }
	set y(value: number) { this.ly = Math.round(MathUtils.clamp0_255(128 + value * (value < 0 ? 128 : 127))); }
}

export abstract class PspControllerContributor implements Component {
    public data: SceCtrlData = new SceCtrlData()
    computeFrame(): void { }
    register(): void { }
    unregister(): void { }
}

export interface IPspController extends Component {
    data: SceCtrlData;
    samplingMode: number;
    onHoldChanged?: (held: number) => void;
    readonly samplingCycle: number;
    setSamplingCycle(cycle: number): number;
    setButtonIntercept(buttons: number, intercept: boolean): void;
    peekSamples(output: Stream, count: number, negative?: boolean): number;
    readSamples(output: Stream, count: number, negative?: boolean): number | PromiseFast<number>;
    readLatch(output: Stream | null, reset: boolean): number;
}

// noinspection JSUnusedGlobalSymbols
export const enum PspCtrlButtons {
    none = 0x0000000,
	select = 0x0000001,
	start = 0x0000008,
	up = 0x0000010,
	right = 0x0000020,
	down = 0x0000040,
	left = 0x0000080,
	leftTrigger = 0x0000100,
	rightTrigger = 0x0000200,
	triangle = 0x0001000,
	circle = 0x0002000,
	cross = 0x0004000,
	square = 0x0008000,
	home = 0x0010000,
	hold = 0x0020000,
	wirelessLanUp = 0x0040000,
	remote = 0x0080000,
	volumeUp = 0x0100000,
	volumeDown = 0x0200000,
	screen = 0x0400000,
	note = 0x0800000,
	discPresent = 0x1000000,
	memoryStickPresent = 0x2000000,
    userMask = select | start | up | right | down | left | leftTrigger | rightTrigger | triangle | circle | cross | square |
        home | hold | wirelessLanUp | remote | volumeUp | volumeDown | screen | note,
}
