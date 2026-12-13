export const PSMF_HEADER_SIZE = 2048;
export const PSMF_FRAME_DURATION = 3003; // 90 kHz clock at 30000/1001 fps

export interface PsmfVideoTrack {
    id: number;
    width: number;
    hasEntryPoints: boolean;
}

export function readPsmfHeader(data: ArrayBuffer, available: number) {
    if (data.byteLength < PSMF_HEADER_SIZE) return;
    const header = new DataView(data);
    if (header.getUint32(0) !== 0x50534d46) return; // PSMF
    const offset = header.getUint32(8);
    const size = header.getUint32(12);
    const streamCount = header.getUint16(0x80);
    if (offset < PSMF_HEADER_SIZE || size > available - offset || streamCount === 0 ||
        0x82 + streamCount * 16 > PSMF_HEADER_SIZE) return;

    const timestamp = (at: number) => header.getUint16(at) * 0x100000000 + header.getUint32(at + 2);
    const video: PsmfVideoTrack[] = [];
    let audioTracks = 0;
    let pcmTracks = 0;
    for (let index = 0; index < streamCount; index++) {
        const at = 0x82 + index * 16;
        const id = header.getUint8(at);
        if ((id & 0xf0) === 0xe0) {
            video.push({id, width: header.getUint8(at + 12) * 16,
                hasEntryPoints: header.getUint32(at + 4) !== 0 && header.getUint32(at + 8) !== 0});
        } else if (id === 0xbd) {
            if ((header.getUint8(at + 1) & 0xf0) === 0) audioTracks++;
            else if ((header.getUint8(at + 1) & 0xf0) === 0x10) pcmTracks++;
        }
    }
    return {offset, size, duration: timestamp(0x5a) - timestamp(0x54), video, audioTracks, pcmTracks};
}

export type PsmfHeader = NonNullable<ReturnType<typeof readPsmfHeader>>;

const READ_SIZE = 64 * 1024;
const MAX_AVC_UNIT_SIZE = 2 * 1024 * 1024;

function append(first: Uint8Array, second: Uint8Array) {
    if (first.length === 0) return second;
    const bytes = new Uint8Array(first.length + second.length);
    bytes.set(first);
    bytes.set(second, first.length);
    return bytes;
}

/** Pulls one Annex B access unit at a time from the selected PSMF video track. */
export class PsmfVideoReader {
    private program = new Uint8Array(0);
    private programPosition = 0;
    private elementary = new Uint8Array(0);
    private elementaryPosition = 0;
    private hasSlice = false;
    private offset = 0;
    private eof = false;

    constructor(private size: number, private streamId: number,
        private read: (offset: number, size: number) => PromiseLike<ArrayBuffer>) { }

    async nextUnit(): Promise<Uint8Array | undefined> {
        while (!this.eof) {
            const boundary = this.nextBoundary();
            if (boundary > 0) return this.takeUnit(boundary);
            if (this.elementary.length > MAX_AVC_UNIT_SIZE) throw new Error('PSMF AVC access unit is too large');
            const payload = await this.nextPayload();
            if (payload) this.elementary = append(this.elementary, payload);
        }
        const boundary = this.nextBoundary();
        if (boundary > 0) return this.takeUnit(boundary);
        if (this.hasSlice) return this.takeUnit(this.elementary.length);
    }

    private takeUnit(end: number) {
        const unit = this.elementary.subarray(0, end);
        this.elementary = this.elementary.subarray(end);
        this.elementaryPosition = 0;
        this.hasSlice = false;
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

    private async fill(minimum: number) {
        while (this.program.length - this.programPosition < minimum && this.offset < this.size) {
            const count = Math.min(READ_SIZE, this.size - this.offset);
            const next = new Uint8Array(await this.read(this.offset, count));
            if (next.length === 0) break;
            this.offset += next.length;
            this.program = append(this.program.subarray(this.programPosition), next);
            this.programPosition = 0;
        }
        return this.program.length - this.programPosition >= minimum;
    }

    private async nextPayload() {
        while (await this.fill(6)) {
            const start = this.programPosition;
            const code = this.program[start + 3];
            if (this.program[start] !== 0 || this.program[start + 1] !== 0 || this.program[start + 2] !== 1 || code < 0xb9) {
                this.programPosition++;
                continue;
            }
            if (code === 0xb9) break;
            if (code === 0xba) {
                if (!await this.fill(14)) break;
                const packSize = 14 + (this.program[this.programPosition + 13] & 7);
                if (!await this.fill(packSize)) break;
                this.programPosition += packSize;
                continue;
            }
            const packetSize = 6 + (this.program[start + 4] << 8) + this.program[start + 5];
            if (!await this.fill(packetSize)) break;
            const head = this.programPosition;
            this.programPosition += packetSize;
            if (code === this.streamId && packetSize >= 9) {
                const payload = head + 9 + this.program[head + 8];
                if (payload < this.programPosition) return this.program.subarray(payload, this.programPosition);
            }
        }
        this.eof = true;
    }
}
