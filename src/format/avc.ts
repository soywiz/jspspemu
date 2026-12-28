import {registerStateTypes} from "../global/state_callback";
interface HrdDelays {
    initialBits: number;
    removalBits: number;
    outputBits: number;
    timeOffsetBits: number;
    bitRateScale: number;
    bufferSizeScale: number;
    schedules: {bitRate: number; bufferSize: number; constant: number}[];
}

interface SequenceParameters {
    references: number;
    frameOnly: boolean;
    vui?: ReturnType<typeof readVui>;
}

class AvcBits {
    private position = 0;

    constructor(private readonly bytes: Uint8Array) { }

    read(count: number) {
        if (this.position + count > this.bytes.length * 8) throw new RangeError('Truncated H.264 field');
        let value = 0;
        while (count--) {
            const position = this.position++;
            value = value * 2 + ((this.bytes[position >>> 3] >>> (7 - (position & 7))) & 1);
        }
        return value;
    }

    skip(count: number) { this.read(count); }

    unsigned() {
        let prefix = 0;
        while (!this.read(1)) if (++prefix > 31) throw new RangeError('Invalid H.264 Exp-Golomb value');
        return 2 ** prefix - 1 + this.read(prefix);
    }

    signed() {
        const value = this.unsigned();
        return value & 1 ? (value + 1) / 2 : -value / 2;
    }

    signedBits(count: number) {
        const value = this.read(count);
        return count > 0 && value >= 2 ** (count - 1) ? value - 2 ** count : value;
    }
}

function rbsp(nal: Uint8Array) {
    const output = new Uint8Array(nal.byteLength - 1);
    let size = 0, zeros = 0;
    for (let i = 1; i < nal.byteLength; i++) {
        const byte = nal[i];
        if (zeros === 2 && byte === 3) {
            zeros = 0;
            continue;
        }
        output[size++] = byte;
        zeros = byte === 0 ? zeros + 1 : 0;
    }
    return output.subarray(0, size);
}

function* annexB(bytes: Uint8Array) {
    let start = -1;
    for (let i = 2; i < bytes.length; i++) {
        if (bytes[i - 2] || bytes[i - 1] || bytes[i] !== 1) continue;
        if (start >= 0) yield bytes.subarray(start, i - 2 - Number(bytes[i - 3] === 0));
        start = i + 1;
        i += 2;
    }
    if (start >= 0 && start < bytes.length) yield bytes.subarray(start);
}

function readHrd(bits: AvcBits): HrdDelays {
    const count = bits.unsigned() + 1;
    if (count > 32) throw new RangeError('Invalid H.264 HRD schedule count');
    const bitRateScale = bits.read(4), bufferSizeScale = bits.read(4);
    const schedules: HrdDelays['schedules'] = [];
    for (let i = 0; i < count; i++) {
        schedules.push({bitRate: bits.unsigned(), bufferSize: bits.unsigned(), constant: bits.read(1)});
    }
    const initialBits = bits.read(5) + 1;
    const removalBits = bits.read(5) + 1;
    const outputBits = bits.read(5) + 1;
    const timeOffsetBits = bits.read(5);
    return {initialBits, removalBits, outputBits, timeOffsetBits, bitRateScale, bufferSizeScale, schedules};
}

function readVui(bits: AvcBits) {
    const aspect = bits.read(1) ? bits.read(8) : undefined;
    const sar = aspect === 255 ? {width: bits.read(16), height: bits.read(16)} : undefined;
    const overscan = bits.read(1) ? bits.read(1) : undefined;
    const signal = bits.read(1) ? {format: bits.read(3), fullRange: bits.read(1),
        colour: bits.read(1) ? {primaries: bits.read(8), transfer: bits.read(8), matrix: bits.read(8)} : undefined} : undefined;
    const chroma = bits.read(1) ? {top: bits.unsigned(), bottom: bits.unsigned()} : undefined;
    const timing = bits.read(1) ? {ticks: bits.read(32), scale: bits.read(32), fixedRate: bits.read(1)} : undefined;
    const nal = bits.read(1) ? readHrd(bits) : undefined;
    const vcl = bits.read(1) ? readHrd(bits) : undefined;
    const lowDelay = nal || vcl ? bits.read(1) : 0;
    const pictureStructure = bits.read(1);
    return {aspect, sar, overscan, signal, chroma, timing, nal, vcl, lowDelay, pictureStructure};
}

const extendedProfiles = new Set([44, 83, 86, 100, 110, 118, 122, 128, 134, 135, 138, 139, 144, 244]);

function readSequence(nal: Uint8Array): SequenceParameters {
    const bits = new AvcBits(rbsp(nal));
    const profile = bits.read(8);
    bits.skip(16);
    bits.unsigned(); // seq_parameter_set_id
    if (extendedProfiles.has(profile)) {
        const chroma = bits.unsigned();
        if (chroma === 3) bits.skip(1);
        bits.unsigned();
        bits.unsigned();
        bits.skip(1);
        if (bits.read(1)) {
            const tables = chroma === 3 ? 12 : 8;
            for (let i = 0; i < tables; i++) {
                if (!bits.read(1)) continue;
                let last = 8, next = 8;
                for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
                    if (next) next = (last + bits.signed() + 256) & 255;
                    if (next) last = next;
                }
            }
        }
    }
    bits.unsigned(); // log2_max_frame_num_minus4
    const order = bits.unsigned();
    if (order === 0) bits.unsigned();
    else if (order === 1) {
        bits.skip(1);
        bits.signed();
        bits.signed();
        const deltaCount = bits.unsigned();
        if (deltaCount > 255) throw new RangeError('Invalid H.264 picture order cycle');
        for (let i = 0; i < deltaCount; i++) bits.signed();
    }
    const references = bits.unsigned();
    bits.skip(1);
    bits.unsigned();
    bits.unsigned();
    const frameOnly = Boolean(bits.read(1));
    if (!frameOnly) bits.skip(1);
    bits.skip(1);
    if (bits.read(1)) for (let i = 0; i < 4; i++) bits.unsigned();
    return {references, frameOnly, vui: bits.read(1) ? readVui(bits) : undefined};
}

function* supplementalMessages(nal: Uint8Array) {
    const data = rbsp(nal);
    let offset = 0;
    const extended = () => {
        let value = 0;
        while (offset < data.length && data[offset] === 255) { value += 255; offset++; }
        if (offset >= data.length) throw new RangeError('Truncated H.264 SEI');
        return value + data[offset++];
    };
    while (offset + 1 < data.length) {
        const type = extended(), size = extended();
        const end = offset + size;
        if (end > data.length) throw new RangeError('Truncated H.264 SEI payload');
        yield {type, bits: new AvcBits(data.subarray(offset, end))};
        offset = end;
    }
}

const clocksPerStructure = [1, 1, 1, 2, 2, 3, 3, 2, 3];

function readClockTimestamp(bits: AvcBits, timeOffsetBits: number) {
    if (!bits.read(1)) return;
    const type = bits.read(2), fieldBased = bits.read(1), countingType = bits.read(5);
    const full = bits.read(1), discontinuity = bits.read(1), dropped = bits.read(1), frames = bits.read(8);
    const seconds = full || bits.read(1) ? bits.read(6) : undefined;
    const minutes = full || (seconds !== undefined && bits.read(1)) ? bits.read(6) : undefined;
    const hours = full || (minutes !== undefined && bits.read(1)) ? bits.read(5) : undefined;
    return {type, fieldBased, countingType, full, discontinuity, dropped, frames, seconds, minutes, hours,
        timeOffset: bits.signedBits(timeOffsetBits)};
}

function readPictureTiming(bits: AvcBits, vui: NonNullable<SequenceParameters['vui']>) {
    const delays = vui.nal ?? vui.vcl;
    const removal = delays ? bits.read(delays.removalBits) : 0;
    const output = delays ? bits.read(delays.outputBits) : undefined;
    const structure = vui.pictureStructure ? bits.read(4) : 0;
    const clocks = [];
    if (vui.pictureStructure) {
        for (let i = 0; i < (clocksPerStructure[structure] ?? 0); i++) {
            clocks.push(readClockTimestamp(bits, delays?.timeOffsetBits ?? 0));
        }
    }
    return {removal, output, structure, clocks};
}

function readBufferingPeriod(bits: AvcBits, vui: NonNullable<SequenceParameters['vui']>) {
    const sequenceId = bits.unsigned();
    const read = (hrd?: HrdDelays) => hrd?.schedules.map(() => ({delay: bits.read(hrd.initialBits), offset: bits.read(hrd.initialBits)}));
    return {sequenceId, nal: read(vui.nal), vcl: read(vui.vcl)};
}

export interface AvcAccessUnitInfo {
    sequence?: SequenceParameters;
    buffering?: ReturnType<typeof readBufferingPeriod>;
    picture?: ReturnType<typeof readPictureTiming>;
    recovery?: {frames: number; exact: number; broken: number; sliceGroup: number};
    intra: boolean;
}

export class AvcPictureTiming {
    private sequence?: SequenceParameters;

    read(unit: Uint8Array) {
        const info = this.readAccessUnit(unit);
        const delay = info.picture?.output;
        const outputDelay = delay === undefined ? undefined : this.sequence?.frameOnly ? Math.ceil(delay / 2) : delay;
        return {references: this.sequence?.references, outputDelay, info};
    }

    readAccessUnit(unit: Uint8Array): AvcAccessUnitInfo {
        const info: AvcAccessUnitInfo = {intra: false};
        for (const nal of annexB(unit)) {
            const type = nal[0] & 31;
            if (type === 7) this.sequence = readSequence(nal);
            else if (type === 6) {
                const vui = this.sequence?.vui;
                for (const message of supplementalMessages(nal)) {
                    const {bits} = message;
                    if (message.type === 0 && vui) info.buffering = readBufferingPeriod(bits, vui);
                    else if (message.type === 1 && vui) info.picture = readPictureTiming(bits, vui);
                    else if (message.type === 6) info.recovery = {frames: bits.unsigned(), exact: bits.read(1), broken: bits.read(1), sliceGroup: bits.read(2)};
                }
            } else if ((type === 1 || type === 5) && !info.intra) {
                const bits = new AvcBits(rbsp(nal.subarray(0, 32)));
                bits.unsigned(); // first_mb_in_slice
                const slice = bits.unsigned() % 5;
                info.intra = slice === 2 || slice === 4;
            }
        }
        info.sequence = this.sequence;
        return info;
    }
}

registerStateTypes('avc', {AvcPictureTiming});
