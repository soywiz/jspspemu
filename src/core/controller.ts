import "../emu/global"
import {
    Int8,
    Struct,
    StructUInt8,
    StructStructArray,
    StructUInt32
} from "../global/struct";
import {MathUtils} from "../global/math";
import {Component} from "./component";
import {Stream} from "../global/stream";
import {PromiseFast} from "../global/utils";

export const CTRL_SAMPLE_CAPACITY = 64;

export class PspController implements IPspController {
    data = new SceCtrlData()
    latchSamplingCount: number = 0

    private contributors: PspControllerContributor[] = []
    private samples = Array.from({length: CTRL_SAMPLE_CAPACITY}, () => new SceCtrlData());
    private writeIndex = 0;
    private unreadSamples = 1;
    private readers: Array<{output: Stream, count: number, resolve: (result: number) => void}> = [];

    addContributor(contributor: PspControllerContributor) {
        this.addContributors(contributor)
    }

    addContributors(...contributors: PspControllerContributor[]) {
        this.contributors.push(...contributors)
        contributors.forEach(it => it.register())
        return this
    }

    register() {
    }

    unregister() {
        this.readers = [];
        let contributor: PspControllerContributor | undefined
        while (contributor = this.contributors.pop()) {
            contributor.unregister()
        }
    }

    frame(timeStamp: number) {
        this.data.reset(timeStamp)
        for (const contributor of this.contributors) {
            contributor.computeFrame()
            this.data.setToMerge(this.data, contributor.data)
        }
        this.samples[this.writeIndex].copyFrom(this.data);
        this.writeIndex = (this.writeIndex + 1) % CTRL_SAMPLE_CAPACITY;
        this.unreadSamples = Math.min(this.unreadSamples + 1, CTRL_SAMPLE_CAPACITY);
        this.latchSamplingCount++;

        const reader = this.readers.shift();
        if (reader) reader.resolve(this.consumeSamples(reader.output, reader.count));
    }

    peekSamples(output: Stream, count: number) {
        for (let index = this.writeIndex - count; index < this.writeIndex; index++) {
            SceCtrlData.struct.write(output, this.samples[(index + CTRL_SAMPLE_CAPACITY) % CTRL_SAMPLE_CAPACITY]);
        }
        return count;
    }

    private consumeSamples(output: Stream, count: number) {
        const available = Math.min(count, this.unreadSamples);
        this.unreadSamples = 0;
        return this.peekSamples(output, available);
    }

    readSamples(output: Stream, count: number): number | PromiseFast<number> {
        if (count === 0) return 0;
        if (this.unreadSamples > 0) return this.consumeSamples(output, count);
        return new PromiseFast<number>(resolve => this.readers.push({output, count, resolve}));
    }
}

export class SceCtrlData extends Struct {
	@StructUInt32 timeStamp: number = 0;
    @StructUInt32 buttons: PspCtrlButtons = PspCtrlButtons.none;
    @StructUInt8 lx: number = 0;
    @StructUInt8 ly: number = 0;
	@StructStructArray(Int8, 6) _rsrv = new Int32Array(5)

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
    latchSamplingCount: number;
    peekSamples(output: Stream, count: number): number;
    readSamples(output: Stream, count: number): number | PromiseFast<number>;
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
}
