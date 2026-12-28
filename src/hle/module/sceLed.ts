import type {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const enum LedMode { Off, On, Blink, Sequence }
const enum LedCommand { Save = 1, JumpToSaved, BeginRepeat, Repeat, On = 16, Off, Switch, Blink }

interface LedChannel {
    mode: LedMode;
    onFrames: number;
    offFrames: number;
    phase: number;
    remaining: number;
    finalOn: boolean;
    cursor: number;
    savedCursor: number;
    delay: number;
    sequenceOn: boolean;
    repeats: {cursor: number; count: number}[];
}

export class sceLed_driver {
    private static readonly advance = registerStateCallback('led.advance', (driver: sceLed_driver) => driver.advance());

    // Both virtual PSP models have Memory Stick and WLAN indicators.
    private readonly channels: LedChannel[] = Array.from({length: 2}, () => ({
        mode: LedMode.Off, onFrames: 0, offFrames: 1, phase: 0, remaining: -1, finalOn: false,
        cursor: 0, savedCursor: 0, delay: 0, sequenceOn: false, repeats: [],
    }));
    private enabledOutputs = 7;
    private gpioOutputs = 0;

    constructor(private context: EmulatorContext) {
        context.display.vblank.add(sceLed_driver.advance(this));
    }

    setIndicatorPower(index: number, powered: boolean) {
        const enabled = this.enabledOutputs ?? 7;
        const bit = 1 << index;
        this.enabledOutputs = powered ? enabled | bit : enabled & ~bit;
        this.publishOutputs();
    }

    private publishOutputs() {
        const gpio = this.gpioOutputs ?? (this.context.ledState & 3);
        this.context.ledState = (gpio | 4) & (this.enabledOutputs ?? 7);
    }

    @nativeFunction(0xEA24BE03, 150)
    @I32 sceLedSetMode(@I32 led: number, @I32 mode: number, @U32 config: number) {
        const channel = this.channels[led];
        if (!channel) return SceKernelErrors.ERROR_INVALID_INDEX;
        if (mode < LedMode.Off || mode > LedMode.Sequence) return SceKernelErrors.ERROR_INVALID_MODE;
        const {memory} = this.context;
        if ((mode === LedMode.Blink && !memory.isValidRange(config, 20)) ||
            (mode === LedMode.Sequence && config !== 0 && !memory.isValidRange(config, 1))) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }

        const previousMode = channel.mode;
        channel.mode = mode;
        channel.remaining = -1;
        channel.cursor = 0;
        if (mode !== LedMode.Blink || previousMode !== mode) channel.phase = 0;
        if (mode === LedMode.Blink) {
            channel.onFrames = memory.lw(config + 4);
            channel.offFrames = memory.lw(config + 8);
            channel.remaining = memory.lw(config + 12);
            channel.finalOn = memory.lw(config + 16) !== 0;
        } else if (mode === LedMode.Sequence) {
            if (previousMode !== mode) channel.sequenceOn = previousMode === LedMode.On;
            channel.cursor = config;
            channel.savedCursor = 0;
            channel.delay = 1;
        } else {
            this.setOutput(channel, mode === LedMode.On);
        }
        return 0;
    }

    private setOutput(channel: LedChannel, on: boolean) {
        channel.onFrames = on ? 1 : 0;
        channel.offFrames = on ? 0 : 1;
    }

    private advance() {
        let output = 0;
        for (const [index, channel] of this.channels.entries()) {
            if (channel.mode === LedMode.Sequence) this.runSequence(channel);
            if (channel.remaining === 0) {
                this.setOutput(channel, channel.finalOn);
                channel.phase = 0;
            } else if (channel.remaining > 0) {
                channel.remaining--;
            }
            const period = (channel.onFrames + channel.offFrames) | 0;
            channel.phase = channel.phase + 1 < period ? channel.phase + 1 : 0;
            if (channel.phase < channel.onFrames) output |= 1 << index;
        }
        this.gpioOutputs = output;
        this.publishOutputs();
    }

    private runSequence(channel: LedChannel) {
        if (!channel.cursor || (channel.delay > 0 && --channel.delay > 0)) return;
        const {memory} = this.context;
        let cursor = channel.cursor;
        // A malformed sequence can jump to itself without a delay. Keep one VBlank bounded.
        for (let steps = 0; steps < 256 && cursor && memory.isValidRange(cursor, 1); steps++) {
            const command = memory.lbu(cursor++);
            if (command & 0x80) {
                channel.delay = command & 0x7f;
                channel.cursor = cursor;
                return;
            }
            switch (command) {
                case LedCommand.Save:
                    channel.savedCursor = cursor;
                    break;
                case LedCommand.JumpToSaved:
                    cursor = channel.savedCursor;
                    break;
                case LedCommand.BeginRepeat: {
                    if (channel.repeats.length >= 4 || !memory.isValidRange(cursor, 1)) {
                        cursor = 0;
                        break;
                    }
                    const count = memory.lbu(cursor++);
                    channel.repeats.push({cursor, count});
                    break;
                }
                case LedCommand.Repeat: {
                    const repeat = channel.repeats[channel.repeats.length - 1];
                    if (!repeat) {
                        cursor = 0;
                        break;
                    }
                    repeat.count = (repeat.count - 1) >>> 0;
                    if (repeat.count) cursor = repeat.cursor;
                    else channel.repeats.pop();
                    break;
                }
                case LedCommand.On:
                case LedCommand.Off:
                    channel.sequenceOn = command === LedCommand.On;
                    this.setOutput(channel, channel.sequenceOn);
                    break;
                case LedCommand.Switch:
                    this.setOutput(channel, channel.sequenceOn);
                    channel.sequenceOn = !channel.sequenceOn;
                    break;
                case LedCommand.Blink:
                    if (!memory.isValidRange(cursor, 2)) {
                        cursor = 0;
                        break;
                    }
                    channel.onFrames = memory.lbu(cursor++);
                    channel.offFrames = memory.lbu(cursor++);
                    channel.sequenceOn = false;
                    break;
                default:
                    cursor = 0;
            }
        }
        channel.cursor = 0;
    }
}
