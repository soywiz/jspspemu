import {EmulatorContext} from "../../emu/context";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, THREAD} from "../utils";

const invalidHandle = 0x80671001;
const invalidBuffer = 0x80671002;
const invalidSize = 0x80671003;
const reservedStreamRequired = 0x80671102;
const uninitializedStream = 0x80671103;
const resourceUnavailable = 0x80671201;
const unsupportedVersion = 0x80671301;
const unsupportedRate = 0x80671302;
const invalidHeader = 0x807F00FD;
const streamWorkAreaSize = 1472;
const minimumEncodedSize = 8192;
const minimumPcmSize = 9216;
const maxHandles = 2;
const mpeg1BitRates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg1SampleRates = [44100, 48000, 32000];

interface Mp3Header {
    bitrate: number;
    frequency: number;
    channels: number;
}

class Mp3Stream {
    position: Integer64;
    buffered = 0;
    header?: Mp3Header;

    constructor(start: Integer64, readonly end: Integer64, readonly input: number, readonly inputSize: number) {
        this.position = start;
    }
}

function compareUnsigned(left: Integer64, right: Integer64) {
    return (left.high >>> 0) - (right.high >>> 0) || left.lowUnsigned - right.lowUnsigned;
}

export class sceMp3 {
    private resources = false;
    private readonly handles: Array<Mp3Stream | null | undefined> = new Array(maxHandles).fill(undefined);

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x35750070, 150)
    @I32 sceMp3InitResource(@THREAD thread: Thread) {
        if (this.resources) return 0;
        this.resources = true;
        return thread.delay(200, AcceptCallbacks.NO);
    }

    @nativeFunction(0x3C2FA058, 150)
    @I32 sceMp3TermResource(@THREAD thread: Thread) {
        if (!this.resources) return 0;
        this.handles.fill(undefined);
        this.resources = false;
        return thread.delay(100, AcceptCallbacks.NO);
    }

    @nativeFunction(0x07EC321A, 150)
    @I32 sceMp3ReserveMp3Handle(@PTR options: Stream | null) {
        const index = this.handles.indexOf(undefined);
        if (!this.resources || index < 0) return resourceUnavailable;
        if (!options) {
            this.handles[index] = null;
            return index;
        }
        if (options.available < 32) return SceKernelErrors.ERROR_INVALID_POINTER;
        const start = options.readInt64();
        const end = options.readInt64();
        const input = options.readUInt32();
        const inputSize = options.readInt32();
        const pcm = options.readUInt32();
        const pcmSize = options.readInt32();
        if (compareUnsigned(start, end) >= 0) return invalidSize;
        if (!input || !pcm) return invalidBuffer;
        if (inputSize < minimumEncodedSize || pcmSize < minimumPcmSize) return invalidSize;
        this.handles[index] = new Mp3Stream(start, end, input, inputSize);
        return index;
    }

    @nativeFunction(0xF5478233, 150)
    @I32 sceMp3ReleaseMp3Handle(@I32 handle: number) {
        if (handle < 0 || handle >= maxHandles) return invalidHandle;
        this.handles[handle] = undefined;
        return 0;
    }

    @nativeFunction(0xA703FE0F, 150)
    @I32 sceMp3GetInfoToAddStreamData(@I32 handle: number, @PTR destination: Stream | null,
        @PTR length: Stream | null, @PTR position: Stream | null) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream;
        const available = this.writableBytes(stream);
        if (destination && destination.available >= 4) {
            destination.writeUInt32(available ? stream.input + streamWorkAreaSize + stream.buffered : 0);
        }
        if (length && length.available >= 4) length.writeInt32(available);
        if (position && position.available >= 4) position.writeUInt32(available ? stream.position.lowUnsigned : 0);
        return 0;
    }

    @nativeFunction(0xD0A56296, 150)
    @I32 sceMp3CheckStreamDataNeeded(@I32 handle: number) {
        const stream = this.getStream(handle);
        return typeof stream === "number" ? stream : Number(this.writableBytes(stream) > 0);
    }

    @nativeFunction(0x0DB149F4, 150)
    @I32 sceMp3NotifyAddStreamData(@I32 handle: number, @I32 size: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream;
        stream.position = stream.position.add(Integer64.fromInt(size));
        stream.buffered += size;
        return 0;
    }

    @nativeFunction(0x44E07129, 150)
    @I32 sceMp3Init(@I32 handle: number, @THREAD thread: Thread) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream;
        const header = this.readHeader(stream);
        if (typeof header === "number") return thread.delay(500, AcceptCallbacks.NO, header);
        stream.header = header;
        return thread.delay(500, AcceptCallbacks.NO);
    }

    @nativeFunction(0x87677E40, 150)
    @I32 sceMp3GetBitRate(@I32 handle: number) {
        const header = this.getHeader(handle);
        return typeof header === "number" ? header : header.bitrate;
    }

    @nativeFunction(0x8F450998, 150)
    @I32 sceMp3GetSamplingRate(@I32 handle: number) {
        const header = this.getHeader(handle);
        return typeof header === "number" ? header : header.frequency;
    }

    @nativeFunction(0x7F696782, 150)
    @I32 sceMp3GetMp3ChannelNum(@I32 handle: number) {
        const header = this.getHeader(handle);
        return typeof header === "number" ? header : header.channels;
    }

    @nativeFunction(0x87C263D1, 150)
    @I32 sceMp3GetMaxOutputSample(@I32 handle: number) {
        const header = this.getHeader(handle);
        return typeof header === "number" ? header : 1152;
    }

    private getHeader(handle: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        return stream.header ?? uninitializedStream;
    }

    private getStream(handle: number) {
        if (handle < 0 || handle >= maxHandles) return invalidHandle;
        return this.handles[handle] ?? reservedStreamRequired;
    }

    private writableBytes(stream: Mp3Stream) {
        const space = Math.max(0, stream.inputSize - streamWorkAreaSize - stream.buffered);
        if (compareUnsigned(stream.position, stream.end) >= 0) return 0;
        const remaining = stream.end.sub(stream.position);
        return remaining.high === 0 ? Math.min(space, remaining.lowUnsigned) : space;
    }

    private readHeader(stream: Mp3Stream): Mp3Header | number {
        const address = stream.input + streamWorkAreaSize;
        const memory = this.context.memory;
        if (!memory.isValidAddress(address)) return invalidHeader;
        const length = Math.min(1443, memory.availableAfterAddress(address));
        const bytes = memory.getPointerU8Array(address, length);
        for (let offset = 0; offset + 3 < length; offset++) {
            if (bytes[offset] !== 0xFF || (bytes[offset + 1] & 0xE0) !== 0xE0) continue;
            const layer = (bytes[offset + 1] >>> 1) & 3;
            const version = (bytes[offset + 1] >>> 3) & 3;
            const bitrate = mpeg1BitRates[bytes[offset + 2] >>> 4];
            const frequency = mpeg1SampleRates[(bytes[offset + 2] >>> 2) & 3];
            if (layer !== 1 || !bitrate || !frequency) return invalidHeader;
            if (version !== 3) return unsupportedVersion;
            if (frequency !== 44100 && this.context.compiledSdkVersion < 0x03090500) return unsupportedRate;
            const channels = bytes[offset + 3] >>> 6 === 3 ? 1 : 2;
            return {bitrate, frequency, channels};
        }
        return invalidHeader;
    }
}

