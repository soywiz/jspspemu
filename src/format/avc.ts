interface HrdDelays {
    removalBits: number;
    outputBits: number;
}

interface SequenceParameters {
    references: number;
    frameOnly: boolean;
    delays?: HrdDelays;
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
    const schedules = bits.unsigned() + 1;
    if (schedules > 32) throw new RangeError('Invalid H.264 HRD schedule count');
    bits.skip(8);
    for (let i = 0; i < schedules; i++) {
        bits.unsigned();
        bits.unsigned();
        bits.skip(1);
    }
    bits.skip(5);
    const removalBits = bits.read(5) + 1;
    const outputBits = bits.read(5) + 1;
    bits.skip(5);
    return {removalBits, outputBits};
}

function readVuiDelays(bits: AvcBits) {
    if (bits.read(1) && bits.read(8) === 255) bits.skip(32);
    if (bits.read(1)) bits.skip(1);
    if (bits.read(1)) {
        bits.skip(4);
        if (bits.read(1)) bits.skip(24);
    }
    if (bits.read(1)) {
        bits.unsigned();
        bits.unsigned();
    }
    if (bits.read(1)) bits.skip(65);
    const nal = bits.read(1) ? readHrd(bits) : undefined;
    const vcl = bits.read(1) ? readHrd(bits) : undefined;
    return nal ?? vcl;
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
    return {references, frameOnly, delays: bits.read(1) ? readVuiDelays(bits) : undefined};
}

function readPictureDelay(nal: Uint8Array, delays: HrdDelays) {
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
        if (type === 1) {
            const bits = new AvcBits(data.subarray(offset, end));
            bits.skip(delays.removalBits);
            return bits.read(delays.outputBits);
        }
        offset = end;
    }
}

export class AvcPictureTiming {
    private sequence?: SequenceParameters;

    read(unit: Uint8Array) {
        let outputDelay: number | undefined;
        for (const nal of annexB(unit)) {
            const type = nal[0] & 31;
            if (type === 7) this.sequence = readSequence(nal);
            else if (type === 6 && this.sequence?.delays) {
                const delay = readPictureDelay(nal, this.sequence.delays);
                if (delay !== undefined) outputDelay = this.sequence.frameOnly ? Math.ceil(delay / 2) : delay;
            }
        }
        return {references: this.sequence?.references, outputDelay};
    }
}
