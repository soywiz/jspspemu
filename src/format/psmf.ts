import {registerStateTypes} from "../global/state_callback";
export const PSMF_HEADER_SIZE = 2048;
export const PSMF_FRAME_DURATION = 3003; // 90 kHz clock at 30000/1001 fps
export const PSMF_AUDIO_DURATION = 4180; // 2048 samples at 44.1 kHz on a 90 kHz clock
export const PSMF_USERDATA_ES_SIZE = 0xa0000;

export interface PsmfVideoTrack {
    id: number;
    width: number;
    hasEntryPoints: boolean;
}

export const enum PsmfStreamType { Avc = 0, Atrac = 1, Pcm = 2, Data = 3, Audio = 15 }

export type PsmfStream =
    | {type: PsmfStreamType.Avc; channel: number; id: number; width: number; height: number; entryOffset: number; entryCount: number}
    | {type: PsmfStreamType.Atrac | PsmfStreamType.Pcm; channel: number; channels: number; frequency: number}
    | {type: PsmfStreamType.Data; channel: number; userdata: boolean};

// Keep the original stream order for scePsmf, including tracks the player cannot decode.
export function readPsmfStreams(header: DataView) {
    if (header.byteLength < 0x82) return;
    const count = header.getUint16(0x80);
    if (0x82 + count * 16 > Math.min(header.byteLength, PSMF_HEADER_SIZE)) return;
    const streams: PsmfStream[] = [];
    for (let index = 0; index < count; index++) {
        const at = 0x82 + index * 16;
        const id = header.getUint8(at), substream = header.getUint8(at + 1);
        if ((id & 0xf0) === 0xe0) {
            streams.push({type: PsmfStreamType.Avc, id, channel: id & 15,
                width: header.getUint8(at + 12) * 16, height: header.getUint8(at + 13) * 16,
                entryOffset: header.getUint32(at + 4), entryCount: header.getUint32(at + 8)});
        } else if (id === 0xbd && substream < 0x20) {
            streams.push({type: substream < 0x10 ? PsmfStreamType.Atrac : PsmfStreamType.Pcm,
                channel: substream & 15, channels: header.getUint8(at + 14), frequency: header.getUint8(at + 15)});
        } else {
            streams.push({type: PsmfStreamType.Data, channel: substream & 15, userdata: id === 0xbd && (substream & 0xf0) === 0x20});
        }
    }
    return streams;
}

export function readPsmfHeader(data: ArrayBuffer, available: number) {
    if (data.byteLength < PSMF_HEADER_SIZE) return;
    const header = new DataView(data);
    if (header.getUint32(0) !== 0x50534d46) return; // PSMF
    const offset = header.getUint32(8);
    const size = header.getUint32(12);
    if (offset < PSMF_HEADER_SIZE || size > available - offset) return;
    const streams = readPsmfStreams(header);
    if (!streams?.length) return;

    const timestamp = (at: number) => header.getUint16(at) * 0x100000000 + header.getUint32(at + 2);
    const video: PsmfVideoTrack[] = [];
    const audio: number[] = [];
    const pcm: number[] = [];
    const userdata: number[] = [];
    for (const stream of streams) {
        if (stream.type === PsmfStreamType.Avc) {
            video.push({id: stream.id, width: stream.width,
                hasEntryPoints: stream.entryOffset !== 0 && stream.entryCount !== 0});
        } else if (stream.type === PsmfStreamType.Atrac) audio.push(stream.channel);
        else if (stream.type === PsmfStreamType.Pcm) pcm.push(stream.channel);
        else if (stream.type === PsmfStreamType.Data && stream.userdata) userdata.push(stream.channel);
    }
    const startPts = timestamp(0x54);
    return {offset, size, startPts, duration: timestamp(0x5a) - startPts, video, audio, pcm, pcmTracks: pcm.length, userdata};
}

export type PsmfHeader = NonNullable<ReturnType<typeof readPsmfHeader>>;

const READ_SIZE = 64 * 1024;
const MAX_AVC_UNIT_SIZE = 2 * 1024 * 1024;

// Only file-backed readers need to yield. The MPEG ring is already in RAM
// and its consumer must see the available packets in the current PSP turn.
type PsmfRead<T> = Generator<PromiseLike<ArrayBuffer>, T, ArrayBuffer>;

async function readAsync<T>(read: PsmfRead<T>): Promise<T> {
    let step = read.next();
    while (!step.done) step = read.next(await step.value);
    return step.value;
}
const PRIVATE_STREAM = 0xbd;
const PRIVATE_STREAM_2 = 0xbf;

export interface PsmfPacket {
    streamId: number;
    substreamId?: number;
    payload: Uint8Array<ArrayBuffer>;
    payloadOffset: number;
    pts?: number;
    dts?: number;
}

export interface PsmfAccessUnit {
    bytes: Uint8Array;
    endOffset: number;
    endsPacket: boolean;
    pts?: number;
    dts?: number;
    attributes?: number;
    header?: Uint8Array;
    dataFragment?: {offset: number; size?: number; complete: boolean; lengthPrefix: Uint8Array};
}

class PsmfPayloadOffsets {
    private readonly offsets: {elementary: number; program: number; size: number}[] = [];

    add(elementary: number, program: number, size: number) {
        this.offsets.push({elementary, program, size});
    }

    clear() { this.offsets.length = 0; }

    consume(end: number, discard = true) {
        let index = 0;
        while (index + 1 < this.offsets.length && this.offsets[index + 1].elementary < end) index++;
        const start = this.offsets[index];
        const endsPacket = end === start.elementary + start.size;
        // Headers and padding up to the next payload are no longer needed at a PES boundary.
        const next = endsPacket ? this.offsets[index + 1] : undefined;
        if (discard && index) this.offsets.splice(0, index);
        return {endOffset: next?.program ?? start.program + end - start.elementary, endsPacket};
    }
}

function append(first: Uint8Array<ArrayBuffer>, second: Uint8Array<ArrayBuffer>) {
    if (first.length === 0) return second;
    const bytes = new Uint8Array(first.length + second.length);
    bytes.set(first);
    bytes.set(second, first.length);
    return bytes;
}

interface PsmfRecoveryPoint { offset: number; end: number; elementary: number; }

/** Pulls one Annex B access unit at a time from the selected PSMF video track. */
export class PsmfVideoReader {
    private elementary = new Uint8Array(0);
    private elementaryPosition = 0;
    private unitOffset = 0;
    private readonly timestamps: {offset: number; pts: number; dts?: number}[] = [];
    private readonly payloads = new PsmfPayloadOffsets();
    private hasSlice = false;
    private eof = false;
    private recoveryPoints?: PsmfRecoveryPoint[];
    private preparedSize?: number;

    constructor(private program: PsmfProgramReader, private streamId: number) { }

    async nextUnit(): Promise<Uint8Array | undefined> {
        return (await this.nextFrame())?.bytes;
    }

    nextFrame() { return readAsync(this.readFrame()); }

    canBufferPacket() { return this.elementary.length <= MAX_AVC_UNIT_SIZE; }

    *readFrame(consume = true): PsmfRead<PsmfAccessUnit | null | undefined> {
        while (!this.eof) {
            const boundary = this.nextBoundary();
            if (boundary > 0) return this.prepareUnit(boundary, consume);
            if (!this.canBufferPacket()) throw new Error('PSMF AVC access unit is too large');
            const packet = yield* this.readVideoPacket(!consume);
            if (packet === null) return null;
        }
        const boundary = this.nextBoundary();
        if (boundary > 0) return this.prepareUnit(boundary, consume);
        if (this.hasSlice) return this.prepareUnit(this.elementary.length, consume);
    }

    *readVideoPacket(includeRecoveryPoints: boolean): PsmfRead<PsmfPacket | null | undefined> {
        while (!this.eof) {
            const packet = yield* this.program.readPacket(includeRecoveryPoints);
            if (packet === null) return null;
            if (!packet) {
                this.eof = true;
                return;
            }
            if (this.isRecoveryPoint(packet)) this.noteRecoveryPoint(packet);
            if (packet.streamId !== this.streamId) continue;
            const offset = this.unitOffset + this.elementary.length;
            this.payloads.add(offset, packet.payloadOffset, packet.payload.length);
            if (packet.pts !== undefined) this.timestamps.push({offset, pts: packet.pts, dts: packet.dts});
            this.elementary = append(this.elementary, packet.payload);
            return packet;
        }
    }

    *readRecoveryPoint(): PsmfRead<PsmfRecoveryPoint | null | undefined> {
        const point = this.recoveryPoints?.[0];
        if (point) {
            this.discardElementary(Math.max(0, point.elementary - this.unitOffset));
            return point;
        }
        this.discardElementary(this.elementary.length);
        this.payloads.clear();
        while (!this.eof) {
            const packet = yield* this.program.readPacket(true);
            if (packet === null) return null;
            if (!packet) this.eof = true;
            else if (this.isRecoveryPoint(packet)) return this.noteRecoveryPoint(packet);
        }
    }

    consumePreparedFrame() {
        if (this.preparedSize === undefined) return;
        const points = this.recoveryPoints;
        while (points?.length && points[0].elementary <= this.unitOffset) points.shift();
        this.discardElementary(this.preparedSize);
    }

    private isRecoveryPoint(packet: PsmfPacket) {
        return packet.streamId === PRIVATE_STREAM_2 && packet.payload[0] === 1 && packet.payload[1] === this.streamId;
    }

    private noteRecoveryPoint(packet: PsmfPacket) {
        const points = this.recoveryPoints ??= [];
        const point = {offset: packet.payloadOffset, end: packet.payloadOffset + packet.payload.length,
            elementary: this.unitOffset + this.elementary.length};
        // Adjacent markers with no AVC data between them identify the same recovery boundary.
        if (points[points.length - 1]?.elementary !== point.elementary) points.push(point);
        else points[points.length - 1] = point;
        return point;
    }

    private discardElementary(size: number) {
        this.unitOffset += size;
        if (size) this.payloads.consume(this.unitOffset);
        while (this.timestamps.length && this.timestamps[0].offset < this.unitOffset) this.timestamps.shift();
        this.elementary = this.elementary.subarray(size);
        this.elementaryPosition = 0;
        this.hasSlice = false;
        this.preparedSize = undefined;
    }

    private prepareUnit(size: number, consume: boolean) {
        // sceMpeg exposes a timestamp when the PES payload begins on the access unit boundary.
        const timestamp = this.timestamps[0]?.offset === this.unitOffset ? this.timestamps[0] : undefined;
        const unit = {bytes: this.elementary.subarray(0, size), ...this.payloads.consume(this.unitOffset + size, false),
            pts: timestamp?.pts, dts: timestamp?.dts};
        if (consume) this.discardElementary(size);
        else this.preparedSize = size;
        return unit;
    }

    private nextBoundary() {
        const bytes = this.elementary;
        // Keep enough bytes to recognize a prefix or slice header split between PES packets.
        while (this.elementaryPosition + 5 < bytes.length) {
            const start = this.elementaryPosition++;
            if (bytes[start] !== 0 || bytes[start + 1] !== 0) continue;
            const header = bytes[start + 2] === 1 ? start + 3 :
                bytes[start + 2] === 0 && bytes[start + 3] === 1 ? start + 4 : -1;
            if (header < 0) continue;
            const type = bytes[header] & 31;
            const slice = type >= 1 && type <= 5;
            const firstSlice = slice && (bytes[header + 1] & 0x80) !== 0;
            if (this.hasSlice && (type === 9 || type === 7 || type === 8 || type === 6 || firstSlice)) return start;
            this.hasSlice ||= slice;
            this.elementaryPosition = header + 1;
        }
        return 0;
    }
}

/** Extracts ATRAC3+ access units from a private PSMF substream. */
export class PsmfAtracReader {
    private bytes = new Uint8Array(0);
    private offset = 0;
    private readonly payloads = new PsmfPayloadOffsets();
    private timestamp?: number;
    private markers: {offset: number; pts: number}[] = [];

    constructor(private program: PsmfProgramReader, private substreamId: number) { }

    nextFrame() { return readAsync(this.readFrame()); }

    *readFrame(): PsmfRead<PsmfAccessUnit | null | undefined> {
        while (true) {
            let sync = 0;
            while (sync + 1 < this.bytes.length && (this.bytes[sync] !== 0x0f || this.bytes[sync + 1] !== 0xd0)) sync++;
            this.discard(sync);
            if (this.bytes.length >= 8) {
                const payloadSize = (((this.bytes[2] & 3) << 8) | this.bytes[3]) * 8 + 8;
                const size = 8 + payloadSize;
                if (size <= this.bytes.length) {
                    const frame = {bytes: this.bytes.subarray(8, size), ...this.payloads.consume(this.offset + size), pts: this.timestamp};
                    this.timestamp = undefined;
                    this.discard(size);
                    return frame;
                }
            }
            const packet = yield* this.program.readPacket();
            if (!packet) return packet;
            if (packet.substreamId !== this.substreamId || packet.payload.length <= 4) continue;
            this.payloads.add(this.offset + this.bytes.length, packet.payloadOffset + 4, packet.payload.length - 4);
            if (packet.pts !== undefined) this.markers.push({offset: this.offset + this.bytes.length, pts: packet.pts});
            this.bytes = append(this.bytes, packet.payload.subarray(4));
        }
    }

    private discard(count: number) {
        this.bytes = this.bytes.subarray(count);
        this.offset += count;
        while (this.markers.length > 0 && this.markers[0].offset <= this.offset) this.timestamp = this.markers.shift()!.pts;
    }
}

/** Reads the PCM frames carried in private stream 0x10 through 0x1f. */
export class PsmfPcmReader {
    private bytes = new Uint8Array(0);
    private offset = 0;
    private readonly payloads = new PsmfPayloadOffsets();
    private readonly markers: {offset: number; attributes: number; pts?: number; dts?: number}[] = [];
    private attributes = 0;
    private pts?: number;
    private dts?: number;

    constructor(private program: PsmfProgramReader, private substreamId: number) { }

    *readFrame(): PsmfRead<PsmfAccessUnit | null | undefined> {
        while (true) {
            const marker = this.markers[0];
            if (marker?.offset === this.offset) {
                this.markers.shift();
                this.attributes = marker.attributes;
                this.pts = marker.pts;
                this.dts = marker.dts;
            }
            const size = (this.attributes & 15) * 160;
            const boundary = this.markers[0]?.offset;
            if (boundary !== undefined && (!size || size > 320 || this.offset + size > boundary)) {
                // A new frame boundary supersedes an incomplete frame or an invalid size.
                this.discard(boundary - this.offset);
                continue;
            }
            if (size > 0 && size <= 320 && size <= this.bytes.length) {
                const frame = {bytes: this.bytes.subarray(0, size), ...this.discard(size),
                    attributes: this.attributes, pts: this.pts, dts: this.dts};
                this.pts = this.dts = undefined;
                return frame;
            }
            if (this.bytes.length && (!size || size > 320)) this.discard(this.bytes.length);
            const packet = yield* this.program.readPacket();
            if (!packet) return packet;
            const payload = packet.payload;
            if (packet.substreamId !== this.substreamId || payload.length <= 4) continue;
            const frameOffset = payload[2] * 256 + payload[3];
            const hasStart = frameOffset < payload.length - 4;
            const start = this.offset + this.bytes.length;
            if (hasStart) {
                this.markers.push({offset: start + frameOffset, attributes: payload[1], pts: packet.pts, dts: packet.dts});
            }
            this.payloads.add(start, packet.payloadOffset + 4, payload.length - 4);
            this.bytes = append(this.bytes, payload.subarray(4));
        }
    }

    private discard(count: number) {
        this.bytes = this.bytes.subarray(count);
        this.offset += count;
        return this.payloads.consume(this.offset);
    }
}

/** Reads length-prefixed userdata from private stream 0x20 through 0x2f. */
export class PsmfUserdataReader {
    private bytes = new Uint8Array(0);
    private offset = 0;
    private readonly payloads = new PsmfPayloadOffsets();
    private synchronized = false;
    private pts?: number;
    private dts?: number;

    constructor(private program: PsmfProgramReader, private substreamId: number) { }

    *readFrame(): PsmfRead<PsmfAccessUnit | null | undefined> {
        while (true) {
            if (this.bytes.length >= 8) {
                const length = new DataView(this.bytes.buffer, this.bytes.byteOffset, 8).getUint32(0) - 4;
                if (length < 0 || length > PSMF_USERDATA_ES_SIZE) {
                    this.discard(this.bytes.length);
                    this.synchronized = false;
                } else if (length <= this.bytes.length - 8) {
                    const end = 8 + length;
                    const frame = {header: this.bytes.subarray(0, 8), bytes: this.bytes.subarray(8, end),
                        ...this.discard(end), pts: this.pts, dts: this.dts};
                    this.pts = this.dts = undefined;
                    return frame;
                }
            }
            const packet = yield* this.program.readPacket();
            if (!packet) return packet;
            if (packet.substreamId !== this.substreamId || packet.payload.length <= 2) continue;
            if (packet.pts !== undefined || packet.dts !== undefined) {
                if (this.bytes.length) this.discard(this.bytes.length);
                this.synchronized = true;
                this.pts = packet.pts;
                this.dts = packet.dts;
            }
            if (!this.synchronized) continue;
            const bytes = packet.payload.subarray(2);
            this.payloads.add(this.offset + this.bytes.length, packet.payloadOffset + 2, bytes.length);
            this.bytes = append(this.bytes, bytes);
        }
    }

    private discard(count: number) {
        this.bytes = this.bytes.subarray(count);
        this.offset += count;
        return this.payloads.consume(this.offset);
    }
}

/** Reads the length-prefixed packets on private substreams 0x80 through 0x9f. */
export class PsmfPrivateDataReader {
    private bytes = new Uint8Array(0);
    private offset = 0;
    private readonly payloads = new PsmfPayloadOffsets();
    private readonly lengthPrefix = new Uint8Array(4);
    private prefixSize = 0;
    private emitted = 0;
    private frameSize?: number;
    private synchronized = false;
    private pts?: number;
    private dts?: number;
    invalid = false;

    constructor(private program: PsmfProgramReader, private substreamId: number) { }

    *readFrame(): PsmfRead<PsmfAccessUnit | null | undefined> {
        while (!this.invalid) {
            this.readLength();
            if (this.invalid) return;
            const remaining = this.frameSize === undefined ? undefined : this.frameSize - this.emitted;
            if (remaining !== undefined && remaining <= this.bytes.length) return this.takeFragment(remaining, true);

            const packet = yield* this.program.readPacket();
            if (!packet) return this.bytes.length ? this.takeFragment(this.bytes.length, false) : packet;
            if (packet.substreamId !== this.substreamId || packet.payload.length <= 2) continue;
            if (!this.synchronized) {
                if (packet.pts === undefined && packet.dts === undefined) continue;
                this.synchronized = true;
                this.pts = packet.pts;
                this.dts = packet.dts;
            }
            const data = packet.payload.subarray(2);
            this.payloads.add(this.offset + this.bytes.length, packet.payloadOffset + 2, data.length);
            this.bytes = append(this.bytes, data);
        }
    }

    private readLength() {
        if (this.frameSize !== undefined) return;
        const available = Math.min(4, this.emitted + this.bytes.length);
        while (this.prefixSize < available) {
            this.lengthPrefix[this.prefixSize] = this.bytes[this.prefixSize - this.emitted];
            this.prefixSize++;
        }
        if (this.prefixSize === 4) {
            this.frameSize = new DataView(this.lengthPrefix.buffer).getUint32(0) + 4;
            this.invalid = this.frameSize > 0x19100;
        }
    }

    private takeFragment(count: number, complete: boolean) {
        const end = this.offset + count;
        const fragment = {bytes: this.bytes.subarray(0, count), ...this.payloads.consume(end),
            pts: this.pts, dts: this.dts, dataFragment: {offset: this.emitted, size: this.frameSize, complete,
                lengthPrefix: this.lengthPrefix.slice(0, this.prefixSize)}};
        this.bytes = this.bytes.subarray(count);
        this.offset = end;
        this.emitted += count;
        this.pts = this.dts = undefined;
        if (complete) {
            this.emitted = this.prefixSize = 0;
            this.frameSize = undefined;
            this.synchronized = this.bytes.length > 0;
        }
        return fragment;
    }
}

/** Reads the MPEG program stream in bounded chunks and preserves split PES packets. */
export class PsmfProgramReader {
    private program = new Uint8Array(0);
    private position = 0;
    private offset = 0;
    private eof = false;

    // A null read means that the guest has yet to supply the next sector.
    // Keep the demuxer's position and let its caller retry after more input.
    constructor(private size: number, private read: (offset: number, size: number) => ArrayBuffer | null | PromiseLike<ArrayBuffer>,
        private onPacket?: (packet: PsmfPacket) => void) { }

    private *fill(minimum: number): PsmfRead<boolean | null> {
        while (this.program.length - this.position < minimum && this.offset < this.size) {
            const count = Math.min(READ_SIZE, this.size - this.offset);
            const read = this.read(this.offset, count);
            if (read === null) return null;
            const data = 'then' in read ? yield read : read;
            const next = new Uint8Array(data);
            if (next.length === 0) break;
            this.offset += next.length;
            this.program = append(this.program.subarray(this.position), next);
            this.position = 0;
        }
        return this.program.length - this.position >= minimum;
    }

    nextPacket() { return readAsync(this.readPacket()); }

    *readPacket(includePrivateStream2 = false): PsmfRead<PsmfPacket | null | undefined> {
        while (!this.eof) {
            const header = yield* this.fill(6);
            if (header === null) return null;
            if (!header) break;
            const start = this.findStartCode();
            if (start < 0) continue;
            const code = this.program[start + 3];
            if (code === 0xb9) break;
            if (code === 0xba) {
                const packHeader = yield* this.fill(14);
                if (packHeader === null) return null;
                if (!packHeader) break;
                const packSize = 14 + (this.program[this.position + 13] & 7);
                const pack = yield* this.fill(packSize);
                if (pack === null) return null;
                if (!pack) break;
                this.position += packSize;
                continue;
            }
            const packetSize = 6 + (this.program[start + 4] << 8) + this.program[start + 5];
            const filled = yield* this.fill(packetSize);
            if (filled === null) return null;
            if (!filled) break;
            const head = this.position;
            this.position += packetSize;
            if (includePrivateStream2 && code === PRIVATE_STREAM_2 && packetSize >= 9) {
                const payloadStart = head + 6;
                return {streamId: code, payload: this.program.subarray(payloadStart, this.position),
                    payloadOffset: this.offset - this.program.length + payloadStart};
            }
            if ((code !== PRIVATE_STREAM && (code & 0xf0) !== 0xe0) || packetSize < 9) continue;
            const payloadStart = head + 9 + this.program[head + 8];
            if (payloadStart >= this.position) continue;
            const payload = this.program.subarray(payloadStart, this.position);
            const hasPts = (this.program[head + 7] & 0x80) !== 0 && this.program[head + 8] >= 5;
            const hasDts = (this.program[head + 7] & 0xc0) === 0xc0 && this.program[head + 8] >= 10;
            const packet = {streamId: code, substreamId: code === PRIVATE_STREAM ? payload[0] : undefined, payload,
                payloadOffset: this.offset - this.program.length + payloadStart,
                pts: hasPts ? this.readPts(head + 9) : undefined, dts: hasDts ? this.readPts(head + 14) : undefined};
            this.onPacket?.(packet);
            return packet;
        }
        this.eof = true;
    }

    private findStartCode() {
        while (this.position + 6 <= this.program.length) {
            const at = this.position;
            if (this.program[at] === 0 && this.program[at + 1] === 0 && this.program[at + 2] === 1 && this.program[at + 3] >= 0xb9) return at;
            this.position++;
        }
        return -1;
    }

    private readPts(at: number) {
        const bytes = this.program;
        return (bytes[at] & 14) * 0x20000000 + bytes[at + 1] * 0x400000 + (bytes[at + 2] & 254) * 0x4000 +
            bytes[at + 3] * 0x80 + (bytes[at + 4] >> 1);
    }
}

registerStateTypes('psmf', {PsmfPayloadOffsets, PsmfVideoReader, PsmfAtracReader, PsmfPcmReader, PsmfUserdataReader,
    PsmfPrivateDataReader, PsmfProgramReader});
