import type {EmulatorContext} from '../../emu/context';
import {PSMF_HEADER_SIZE, PsmfStreamType as Type, readPsmfStreams} from '../../format/psmf';
import type {PsmfStream} from '../../format/psmf';
import type {Thread} from '../manager/thread';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, THREAD, U32} from '../utils';

const MAGIC = 0x50534d46;
const DESCRIPTOR_SIZE = 32;
const ENTRY_SIZE = 10;
const NOT_FOUND = Errors.ERROR_PSMF_NOT_FOUND;
const NOT_INITIALIZED = Errors.ERROR_PSMF_NOT_INITIALIZED;
const INVALID_ID = Errors.ERROR_PSMF_INVALID_ID;
const ILLEGAL_ADDRESS = Errors.ERROR_KERNEL_ILLEGAL_ADDR;

function matches(stream: PsmfStream, type: number) {
    if (type === Type.Audio) return stream.type === Type.Atrac || stream.type === Type.Pcm;
    return stream.type === type;
}

export class scePsmf {
    constructor(private context: EmulatorContext) {}

    private validRange(address: number, size: number) {
        const memory = this.context.memory;
        return memory.isValidAddress(address) && memory.availableAfterAddress(address) >= size &&
            memory.isValidAddress(address + size - 1);
    }

    private validWords(address: number, bytes: number) {
        return !(address & 3) && this.validRange(address, bytes);
    }

    private writeWord(output: number, value: number) {
        if (this.validWords(output, 4)) this.context.memory.writeInt32(output, value);
        return 0;
    }

    @nativeFunction(0x2673646B, 150)
    @U32 scePsmfVerifyPsmf(@U32 input: number, @THREAD thread: Thread) {
        if (!this.validWords(input, 12)) return NOT_FOUND;
        const memory = this.context.memory;
        if (memory.getPointerDataView(input, 4).getUint32(0) !== MAGIC || memory.readInt32(input + 4) < 0) return NOT_FOUND;
        const scratch = (thread.state.SP >>> 0) - 0x20;
        if (this.validRange(scratch, 0x20)) memory.memset(scratch, 0, 0x20);
        return 0;
    }

    private query(input: number, offset: number, output: number) {
        if (!this.validRange(input, offset + 4)) return 0;
        return this.writeWord(output, this.context.memory.getPointerDataView(input, offset + 4).getUint32(offset));
    }

    @nativeFunction(0x5B70FCC1, 150)
    @U32 scePsmfQueryStreamOffset(@U32 input: number, @U32 output: number) {
        return this.query(input, 8, output);
    }

    @nativeFunction(0x9553CC91, 150)
    @U32 scePsmfQueryStreamSize(@U32 input: number, @U32 output: number) {
        return this.query(input, 12, output);
    }

    @nativeFunction(0xC22C8327, 150)
    @U32 scePsmfSetPsmf(@U32 handle: number, @U32 input: number) {
        if (!this.validWords(handle, DESCRIPTOR_SIZE) || !this.validRange(input, PSMF_HEADER_SIZE)) return ILLEGAL_ADDRESS;
        const memory = this.context.memory;
        const header = memory.getPointerDataView(input, PSMF_HEADER_SIZE);
        if (header.getUint32(0) !== MAGIC) return Errors.ERROR_PSMF_INVALID_PSMF;
        const version = header.getUint32(4, true), size = header.getUint32(12);
        if (!version) return Errors.ERROR_PSMF_BAD_VERSION;
        if (!header.getUint32(8) || !readPsmfStreams(header)) return Errors.ERROR_PSMF_INVALID_VALUE;

        // PPSSPP's PsmfData layout. Copies in guest RAM have independent selections.
        memory.memset(handle, 0, DESCRIPTOR_SIZE);
        memory.writeInt32(handle, version);
        memory.writeInt32(handle + 4, PSMF_HEADER_SIZE);
        memory.writeInt32(handle + 8, input);
        memory.writeInt32(handle + 12, size);
        return 0;
    }

    private descriptor(handle: number) {
        const memory = this.context.memory;
        if (!this.validWords(handle, DESCRIPTOR_SIZE) || memory.readUInt32(handle + 4) !== PSMF_HEADER_SIZE) return;
        const address = memory.readUInt32(handle + 8);
        if (!this.validRange(address, PSMF_HEADER_SIZE)) return;
        const header = memory.getPointerDataView(address, PSMF_HEADER_SIZE);
        if (header.getUint32(0) !== MAGIC) return;
        const streams = readPsmfStreams(header);
        if (!streams) return;
        const current = memory.readUInt32(handle + 20);
        return {address, header, streams, current, selected: streams[current] as PsmfStream | undefined};
    }

    @nativeFunction(0xE1283895, 150)
    @U32 scePsmfGetPsmfVersion(@U32 handle: number) {
        return this.descriptor(handle) ? this.context.memory.readUInt32(handle) : NOT_FOUND;
    }

    @nativeFunction(0xB78EB9E9, 150)
    @U32 scePsmfGetHeaderSize(@U32 handle: number, @U32 output: number) {
        return this.descriptor(handle) ? this.writeWord(output, PSMF_HEADER_SIZE) : NOT_FOUND;
    }

    @nativeFunction(0xA5EBFE81, 150)
    @U32 scePsmfGetStreamSize(@U32 handle: number, @U32 output: number) {
        return this.descriptor(handle) ? this.writeWord(output, this.context.memory.readUInt32(handle + 12)) : NOT_FOUND;
    }

    private presentationTime(handle: number, output: number, offset: number) {
        const data = this.descriptor(handle);
        if (!data) return NOT_FOUND;
        // The API returns the low 32 bits of the six-byte timestamp.
        return this.writeWord(output, data.header.getUint32(offset + 2));
    }

    @nativeFunction(0x76D3AEBA, 150)
    @U32 scePsmfGetPresentationStartTime(@U32 handle: number, @U32 output: number) {
        return this.presentationTime(handle, output, 0x54);
    }

    @nativeFunction(0xBD8AE0D8, 150)
    @U32 scePsmfGetPresentationEndTime(@U32 handle: number, @U32 output: number) {
        return this.presentationTime(handle, output, 0x5a);
    }

    @nativeFunction(0xEAED89CD, 150)
    @U32 scePsmfGetNumberOfStreams(@U32 handle: number) {
        return this.descriptor(handle)?.streams.length ?? NOT_INITIALIZED;
    }

    @nativeFunction(0x68D42328, 150)
    @U32 scePsmfGetNumberOfSpecificStreams(@U32 handle: number, @I32 type: number) {
        return this.descriptor(handle)?.streams.filter(stream => matches(stream, type)).length ?? NOT_INITIALIZED;
    }

    @nativeFunction(0x28240568, 150)
    @U32 scePsmfGetCurrentStreamNumber(@U32 handle: number) {
        return this.descriptor(handle)?.current ?? NOT_INITIALIZED;
    }

    @nativeFunction(0xC7DB3A5B, 150)
    @U32 scePsmfGetCurrentStreamType(@U32 handle: number, @U32 type: number, @U32 channel: number) {
        const selected = this.descriptor(handle)?.selected;
        if (!selected) return NOT_INITIALIZED;
        if (!this.validWords(type, 4) || !this.validWords(channel, 4)) return ILLEGAL_ADDRESS;
        this.context.memory.writeInt32(type, selected.type);
        this.context.memory.writeInt32(channel, selected.channel);
        return 0;
    }

    @nativeFunction(0x4BC9BDE0, 150)
    @U32 scePsmfSpecifyStream(@U32 handle: number, @I32 index: number) {
        const data = this.descriptor(handle);
        if (!data) return NOT_INITIALIZED;
        const valid = !!data.streams[index];
        this.context.memory.writeInt32(handle + 20, valid ? index : NOT_INITIALIZED);
        return valid ? 0 : INVALID_ID;
    }

    @nativeFunction(0x1E6D9013, 150)
    @U32 scePsmfSpecifyStreamWithStreamType(@U32 handle: number, @I32 type: number, @I32 channel: number) {
        const data = this.descriptor(handle);
        if (!data) return NOT_INITIALIZED;
        const index = data.streams.findIndex(stream => stream.type === type && stream.channel === channel);
        // The channel selector reports a miss through the current stream number.
        this.context.memory.writeInt32(handle + 20, index < 0 ? INVALID_ID : index);
        return 0;
    }

    @nativeFunction(0x0C120E1D, 150)
    @U32 scePsmfSpecifyStreamWithStreamTypeNumber(@U32 handle: number, @I32 type: number, @I32 ordinal: number) {
        const data = this.descriptor(handle);
        if (!data) return NOT_INITIALIZED;
        const index = data.streams.findIndex(stream => matches(stream, type) && ordinal-- === 0);
        if (index < 0) return INVALID_ID;
        this.context.memory.writeInt32(handle + 20, index);
        return 0;
    }

    @nativeFunction(0x0BA514E5, 150)
    @U32 scePsmfGetVideoInfo(@U32 handle: number, @U32 output: number) {
        const stream = this.descriptor(handle)?.selected;
        if (!stream) return NOT_INITIALIZED;
        if (!this.validWords(output, 8)) return ILLEGAL_ADDRESS;
        if (stream.type !== Type.Avc) return INVALID_ID;
        this.context.memory.writeInt32(output, stream.width);
        this.context.memory.writeInt32(output + 4, stream.height);
        return 0;
    }

    @nativeFunction(0xA83F7113, 150)
    @U32 scePsmfGetAudioInfo(@U32 handle: number, @U32 output: number) {
        const stream = this.descriptor(handle)?.selected;
        if (!stream) return NOT_INITIALIZED;
        if (!this.validWords(output, 8)) return ILLEGAL_ADDRESS;
        if (stream.type !== Type.Atrac && stream.type !== Type.Pcm) return INVALID_ID;
        this.context.memory.writeInt32(output, stream.channels);
        this.context.memory.writeInt32(output + 4, stream.frequency);
        return 0;
    }

    private entryMap(handle: number) {
        const data = this.descriptor(handle);
        if (!data) return;
        const video = data.selected?.type === Type.Avc ? data.selected : data.streams.find(stream => stream.type === Type.Avc);
        const start = data.header.getUint32(0x56);
        if (video?.type === Type.Avc && video.entryCount && video.entryOffset) {
            // Validate before any address truncation, including maps beyond the first sector.
            const size = video.entryCount * ENTRY_SIZE;
            const end = video.entryOffset + size;
            if (end <= data.header.getUint32(8) && this.validRange(data.address, end)) {
                const entries = this.context.memory.getPointerDataView(data.address + video.entryOffset, size);
                return {start, entries, count: video.entryCount};
            }
        }
        return {start, entries: undefined, count: 0};
    }

    @nativeFunction(0x7491C438, 150)
    @U32 scePsmfGetNumberOfEPentries(@U32 handle: number) {
        return this.entryMap(handle)?.count ?? NOT_FOUND;
    }

    @nativeFunction(0x971A3A90, 150)
    @U32 scePsmfCheckEPmap(@U32 handle: number) {
        return this.entryMap(handle)?.count ? 0 : NOT_FOUND;
    }

    private writeEntry(entries: DataView, index: number, output: number) {
        if (index < 0 || index >= entries.byteLength / ENTRY_SIZE) return NOT_FOUND;
        if (!this.validWords(output, 16)) return 0;
        const at = index * ENTRY_SIZE;
        const pts = entries.getUint32(at + 2), sector = entries.getUint32(at + 6);
        const reference = entries.getUint8(at), picture = entries.getUint8(at + 1);
        const memory = this.context.memory;
        memory.writeInt32(output, pts);
        memory.writeInt32(output + 4, sector);
        memory.writeInt32(output + 8, reference);
        memory.writeInt32(output + 12, picture);
        return 0;
    }

    @nativeFunction(0x4E624A34, 150)
    @U32 scePsmfGetEPWithId(@U32 handle: number, @I32 index: number, @U32 output: number) {
        const map = this.entryMap(handle);
        if (!map) return NOT_INITIALIZED;
        return map.entries ? this.writeEntry(map.entries, index, output) : NOT_FOUND;
    }

    private findEntry(entries: DataView, timestamp: number) {
        let best = -1, bestTime = -1;
        for (let at = 0; at < entries.byteLength; at += ENTRY_SIZE) {
            const pts = entries.getUint32(at + 2);
            if (pts === timestamp) return at / ENTRY_SIZE;
            if (pts < timestamp && pts >= bestTime) {
                best = at / ENTRY_SIZE;
                bestTime = pts;
            }
        }
        return best;
    }

    @nativeFunction(0x7C0E7AC3, 150)
    @U32 scePsmfGetEPWithTimestamp(@U32 handle: number, @U32 timestamp: number, @U32 output: number) {
        const map = this.entryMap(handle);
        if (!map) return NOT_INITIALIZED;
        if (!map.entries || timestamp < map.start) return NOT_FOUND;
        return this.writeEntry(map.entries, this.findEntry(map.entries, timestamp), output);
    }

    @nativeFunction(0x5F457515, 150)
    @U32 scePsmfGetEPidWithTimestamp(@U32 handle: number, @U32 timestamp: number) {
        const map = this.entryMap(handle);
        if (!map?.entries) return NOT_FOUND;
        if (timestamp < map.start) return Errors.ERROR_PSMF_INVALID_TIMESTAMP;
        const index = this.findEntry(map.entries, timestamp);
        return index < 0 ? INVALID_ID : index;
    }
}
