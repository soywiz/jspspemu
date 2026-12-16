import {EmulatorContext} from "../../emu/context";
import {findMp3Sync, maxMp3FrameBytes, mp3Available, Mp3Decoder, Mp3Frame, prepareMp3, readMp3Frame} from "../../core/mp3";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, WaitingThreadInfo} from "../../global/utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {registerStateTypes} from "../../global/state_callback";

const invalidHandle = 0x80671001;
const invalidBuffer = 0x80671002;
const invalidSize = 0x80671003;
const reservedStreamRequired = 0x80671102;
const uninitializedStream = 0x80671103;
const resourceUnavailable = 0x80671201;
const unsupportedVersion = 0x80671301;
const unsupportedRate = 0x80671302;
const invalidFrameNumber = 0x80671501;
const invalidHeader = 0x807F00FD;
const streamWorkAreaSize = 1472;
const minimumEncodedSize = 8192;
const minimumPcmSize = 9216;
const maxHandles = 2;
const pcmBytesPerSample = 4;

class LowLevelMp3 {
    decoder?: Mp3Decoder;
}

class Mp3Stream {
    streamOffset = 0;
    readOffset = 0;
    writeOffset = 0;
    outputHalf = 0;
    loopCount = -1;
    decodedSamples = 0;
    header?: Mp3Frame;
    decoder?: Mp3Decoder;
    readonly length: number;
    readonly halfSize: number;

    constructor(readonly start: Integer64, end: Integer64, readonly dataAddress: number, inputSize: number,
        readonly pcm: number, readonly pcmHalfSize: number) {
        const length = end.sub(start);
        this.length = (length.high >>> 0) * 0x100000000 + length.lowUnsigned;
        this.halfSize = Math.floor((inputSize - streamWorkAreaSize) / 2);
    }

    ringOffset(offset: number) {
        const size = this.halfSize * 2;
        return ((offset % size) + size) % size;
    }

    get remainingLength() { return this.length - this.streamOffset; }

    restart(offset: number, samples: number) {
        this.streamOffset = offset;
        this.readOffset = this.writeOffset = 0;
        this.decodedSamples = samples;
        this.decoder?.reset();
    }
}

function compareUnsigned(left: Integer64, right: Integer64) {
    return (left.high >>> 0) - (right.high >>> 0) || left.lowUnsigned - right.lowUnsigned;
}

export class sceMp3 {
    private resources = false;
    private readonly handles: Array<Mp3Stream | LowLevelMp3 | null | undefined> = new Array(maxHandles).fill(undefined);

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x35750070, 150)
    @I32 sceMp3InitResource(@THREAD thread: Thread) {
        if (this.resources) return 0;
        this.resources = true;
        void prepareMp3();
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
        this.handles[index] = new Mp3Stream(start, end, input + streamWorkAreaSize, inputSize, pcm, Math.floor(pcmSize / 2));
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
            destination.writeUInt32(available ? stream.dataAddress + stream.ringOffset(stream.writeOffset) : 0);
        }
        if (length && length.available >= 4) length.writeInt32(available);
        if (position && position.available >= 4) {
            position.writeUInt32(available ? stream.start.lowUnsigned + stream.streamOffset + stream.writeOffset : 0);
        }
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
        stream.writeOffset += size;
        return 0;
    }

    @nativeFunction(0x44E07129, 150)
    @I32 sceMp3Init(@I32 handle: number, @THREAD thread: Thread) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream;
        const header = this.readHeader(stream);
        if (typeof header === "number") return thread.delay(500, AcceptCallbacks.NO, header);
        stream.header = header;
        return this.waitForDecoder(thread, 500);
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
        return typeof header === "number" ? header : header.samples;
    }

    @nativeFunction(0xAE6D2027, 150)
    @I32 sceMp3GetMPEGVersion(@I32 handle: number) {
        const header = this.getHeader(handle);
        if (typeof header === "number") return header === uninitializedStream ? reservedStreamRequired : header;
        return header.version;
    }

    @nativeFunction(0x3548AEC8, 150)
    @I32 sceMp3GetFrameNum(@I32 handle: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        return stream.header ? this.frameCount(stream, stream.header) : uninitializedStream;
    }

    @nativeFunction(0xD8F54A51, 150)
    @I32 sceMp3GetLoopNum(@I32 handle: number) {
        const stream = this.getStream(handle);
        return typeof stream === "number" ? stream : stream.loopCount;
    }

    @nativeFunction(0x3CEF484F, 150)
    @I32 sceMp3SetLoopNum(@I32 handle: number, @I32 count: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream;
        stream.loopCount = Math.max(-1, count);
        return 0;
    }

    @nativeFunction(0x354D27EA, 150)
    @I32 sceMp3GetSumDecodedSample(@I32 handle: number) {
        const stream = this.getStream(handle);
        return typeof stream === "number" ? (this.resources ? stream : invalidHandle) : stream.decodedSamples;
    }

    @nativeFunction(0x0840E808, 150)
    @I32 sceMp3ResetPlayPositionByFrame(@I32 handle: number, @U32 frame: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        const header = stream.header;
        if (!header) return uninitializedStream;
        if (frame >= this.frameCount(stream, header)) return invalidFrameNumber;
        const baseSize = header.samples * 125 * header.bitrate / header.frequency;
        const offset = frame === 0 ? 0 : Math.floor(frame * baseSize) - 1;
        stream.restart(offset, frame * header.samples);
        return 0;
    }

    @nativeFunction(0x2A368661, 150)
    @I32 sceMp3ResetPlayPosition(@I32 handle: number) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        if (!stream.header) return uninitializedStream;
        stream.restart(0, 0);
        return 0;
    }

    @nativeFunction(0xD021C0FB, 150)
    @I32 sceMp3Decode(@I32 handle: number, @PTR destination: Stream | null, @THREAD thread: Thread) {
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        if (!stream.header) return uninitializedStream;
        if (!mp3Available()) return invalidHeader;

        const memory = this.context.memory;
        const outputAddress = stream.pcm + stream.outputHalf * stream.pcmHalfSize;
        if (!memory.isValidAddress(outputAddress) || memory.availableAfterAddress(outputAddress) < stream.pcmHalfSize) {
            return invalidBuffer;
        }
        if (destination && destination.available >= 4) destination.writeUInt32(outputAddress);
        stream.outputHalf ^= 1;

        let outputSize = 0;
        if (stream.readOffset < stream.remainingLength) {
            const input = this.readStreamBytes(stream);
            const offset = findMp3Sync(input);
            const frame = offset < 0 ? undefined : readMp3Frame(input, offset);
            if (frame && frame.offset + frame.length <= input.length) {
                const output = memory.getPointerStream(outputAddress, stream.pcmHalfSize)!;
                const samples = (stream.decoder ??= new Mp3Decoder()).decode(input, frame, output);
                stream.readOffset += frame.offset + frame.length;
                stream.decodedSamples += samples;
                outputSize = samples * pcmBytesPerSample;
            } else if (stream.writeOffset >= stream.remainingLength) {
                stream.readOffset = stream.remainingLength;
            }
        }

        const ended = stream.readOffset >= stream.remainingLength;
        if (ended && stream.loopCount !== 0) {
            if (stream.loopCount > 0) stream.loopCount--;
            stream.restart(0, 0);
        }
        memory.memset(outputAddress + outputSize, 0, stream.pcmHalfSize - outputSize);
        if (outputSize === 0 && !ended) outputSize = stream.pcmHalfSize;
        return outputSize === 0 ? 0 : thread.delay(2400, AcceptCallbacks.NO, outputSize);
    }

    @nativeFunction(0x1B839B83, 150)
    @I32 sceMp3LowLevelInit(@I32 handle: number, @U32 _options: number, @THREAD thread: Thread) {
        if (handle < 0 || handle >= maxHandles || this.handles[handle] === undefined) return invalidHandle;
        this.handles[handle] = new LowLevelMp3();
        return this.waitForDecoder(thread, 600);
    }

    @nativeFunction(0xE3EE2C81, 150)
    @I32 sceMp3LowLevelDecode(@I32 handle: number, @PTR source: Stream | null, @PTR consumed: Stream | null,
        @PTR output: Stream | null, @PTR outputSize: Stream | null) {
        const slot = this.handles[handle];
        if (!(slot instanceof LowLevelMp3)) return invalidHandle;
        if (!source || !consumed || !output || !outputSize || consumed.available < 4 || outputSize.available < 4) return invalidBuffer;

        const input = source.readBytes(Math.min(source.available, 4096));
        const offset = findMp3Sync(input);
        const frame = offset < 0 ? undefined : readMp3Frame(input, offset);
        let length = 0;
        let samples = 0;
        if (frame && frame.offset + frame.length <= input.length) {
            if (output.available < frame.samples * pcmBytesPerSample) return invalidBuffer;
            if (!mp3Available()) return invalidHeader;
            length = frame.offset + frame.length;
            samples = (slot.decoder ??= new Mp3Decoder()).decode(input, frame, output);
        }
        consumed.writeInt32(length);
        outputSize.writeInt32(samples * pcmBytesPerSample);
        return 0;
    }

    private waitForDecoder(thread: Thread, microseconds: number) {
        const wait = thread.delay(microseconds, AcceptCallbacks.NO);
        if (mp3Available()) return wait;
        const ready = Promise.all([wait.promise, prepareMp3()]).then(() => mp3Available() ? 0 : invalidHeader);
        return new WaitingThreadInfo('sceMp3Init', this, ready, AcceptCallbacks.NO, Compensate.NO, wait.cancel);
    }

    private frameCount(stream: Mp3Stream, header: Mp3Frame) {
        return Math.floor((stream.length >>> 0) * header.frequency / (header.samples * 125 * header.bitrate));
    }

    private getHeader(handle: number) {
        if (this.handles[handle] instanceof LowLevelMp3) return 0;
        const stream = this.getStream(handle);
        if (typeof stream === "number") return stream === invalidHandle ? invalidHandle : uninitializedStream;
        return stream.header ?? uninitializedStream;
    }

    private getStream(handle: number) {
        if (handle < 0 || handle >= maxHandles) return invalidHandle;
        const stream = this.handles[handle];
        return stream instanceof Mp3Stream ? stream : reservedStreamRequired;
    }

    private writableBytes(stream: Mp3Stream) {
        if (stream.writeOffset >= stream.remainingLength) return 0;
        // The producer gets a half back once the decoder has consumed that entire half.
        const halvesRead = Math.floor(stream.readOffset / stream.halfSize);
        return Math.max(0, (halvesRead + 2) * stream.halfSize - stream.writeOffset);
    }

    private readStreamBytes(stream: Mp3Stream) {
        const size = Math.max(0, Math.min(stream.writeOffset - stream.readOffset,
            stream.remainingLength - stream.readOffset, stream.halfSize * 2, maxMp3FrameBytes + 1440));
        const offset = stream.ringOffset(stream.readOffset);
        const firstSize = Math.min(size, stream.halfSize * 2 - offset);
        const memory = this.context.memory;
        const address = stream.dataAddress + offset;
        if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < firstSize) return new Uint8Array(0);
        const first = memory.getPointerU8Array(address, firstSize);
        if (firstSize === size) return first;
        if (!memory.isValidAddress(stream.dataAddress) || memory.availableAfterAddress(stream.dataAddress) < size - firstSize) return first;
        const bytes = new Uint8Array(size);
        bytes.set(first);
        bytes.set(memory.getPointerU8Array(stream.dataAddress, size - firstSize), firstSize);
        return bytes;
    }

    private readHeader(stream: Mp3Stream): Mp3Frame | number {
        const memory = this.context.memory;
        if (!memory.isValidAddress(stream.dataAddress)) return invalidHeader;
        const length = Math.min(1443, memory.availableAfterAddress(stream.dataAddress));
        const bytes = memory.getPointerU8Array(stream.dataAddress, length);
        const offset = findMp3Sync(bytes, 1440);
        if (offset < 0) return invalidHeader;
        const flags = bytes[offset + 1];
        const version = (flags >>> 3) & 3;
        if (((flags >>> 1) & 3) === 1 && version !== 3 && this.context.compiledSdkVersion < 0x06000000) {
            return unsupportedVersion;
        }
        const frame = readMp3Frame(bytes, offset);
        if (!frame) return invalidHeader;
        if (frame.frequency !== 44100 && this.context.compiledSdkVersion < 0x03090500) return unsupportedRate;
        return frame;
    }
}

registerStateTypes('hle.mp3', {LowLevelMp3, Mp3Stream});
