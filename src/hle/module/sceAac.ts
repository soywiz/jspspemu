import type {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import type {Integer64} from '../../global/int64';
import {registerStateTypes} from '../../global/state_callback';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks} from '../../global/utils';
import {AacDecodeError, AacFrameDecoder, AAC_FRAME_LENGTH} from '../../me/aac/AacFrameDecoder';
import {AAC_SAMPLE_RATES} from '../../me/aac/aac-tables';
import {CodecUtils} from '../../me/MeUtils';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, PTR, THREAD} from '../utils';

const resourceBytesPerId = 0x19000;
const inputWorkBytes = 1600;
const pcmBytesPerSample = 4;
const pcmBytesPerFrame = AAC_FRAME_LENGTH * pcmBytesPerSample;
const decodeDelay = 2300;
const supportedRates = [24000, 32000, 44100, 48000];

function filePosition(value: Integer64) {
    return value.high * 0x100000000 + value.lowUnsigned;
}

class AacStream {
    private writeCursor = 0;
    private readCursor = 0;
    buffered = 0;
    outputOffset = 0;
    loopCount = -1;
    decodedSamples = 0;
    position: number;
    decoder: AacFrameDecoder;

    constructor(readonly start: number, readonly end: number, readonly input: number, readonly capacity: number,
        readonly output: number, readonly outputSize: number, readonly frequency: number) {
        this.position = start;
        this.decoder = new AacFrameDecoder(frequency);
    }

    get writeAddress() { return this.input + this.writeCursor; }
    get writeSize() { return Math.min(this.capacity - this.writeCursor, this.capacity - this.buffered, this.end - this.position); }
    get atEnd() { return this.position === this.end; }

    add(size: number) {
        this.writeCursor = (this.writeCursor + size) % this.capacity;
        this.position += size;
        this.buffered += size;
    }

    peek(memory: Memory, length: number) {
        const contiguous = Math.min(length, this.capacity - this.readCursor);
        const first = memory.getPointerU8Array(this.input + this.readCursor, contiguous);
        if (contiguous === length) return first;
        const combined = new Uint8Array(length);
        combined.set(first);
        combined.set(memory.getPointerU8Array(this.input, length - contiguous), contiguous);
        return combined;
    }

    consume(size: number) {
        this.readCursor = (this.readCursor + size) % this.capacity;
        this.buffered -= size;
        this.decodedSamples += AAC_FRAME_LENGTH;
        this.outputOffset += pcmBytesPerFrame;
        if (this.outputOffset + pcmBytesPerFrame > this.outputSize) this.outputOffset = 0;
        if (this.atEnd && !this.buffered && this.loopCount !== 0) {
            if (this.loopCount > 0) this.loopCount--;
            this.restart();
        }
    }

    restart() {
        this.position = this.start;
        this.readCursor = this.writeCursor = this.outputOffset = this.buffered = this.decodedSamples = 0;
        this.decoder = new AacFrameDecoder(this.frequency);
    }
}

export class sceAac {
    private resources?: MemoryPartition;
    private handles: (AacStream | undefined)[] = [];

    constructor(private context: EmulatorContext) { context.aac = this; }

    @nativeFunction(0x5CFFC57C, 395)
    @I32 sceAacInitResource(@I32 count: number) {
        if (count < 1) return Errors.ERROR_AAC_INVALID_PARAMETER;
        if (this.resources) return 0;
        try {
            this.resources = this.context.memoryManager.userPartition.allocateLow(count * resourceBytesPerId, 'SceLibAacResource');
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_AAC_NOT_ENOUGH_MEMORY;
            throw error;
        }
        this.context.memory.memset(this.resources.low, 0, this.resources.size);
        this.handles = new Array(count).fill(undefined);
        return 0;
    }

    @nativeFunction(0x23D35CAE, 395)
    @I32 sceAacTermResource() {
        this.resources?.deallocate();
        this.resources = undefined;
        this.handles = [];
        return 0;
    }

    @nativeFunction(0xE0C89ACA, 395)
    @I32 sceAacInit(@PTR params: Stream | null) {
        if (!params || params.available < 40 || (params.byteOffset & 3)) return Errors.ERROR_AAC_INVALID_ADDRESS;
        const start = filePosition(params.readInt64());
        const end = filePosition(params.readInt64());
        const input = params.readUInt32();
        const inputSize = params.readUInt32();
        const output = params.readUInt32();
        const outputSize = params.readUInt32();
        const frequency = params.readUInt32();
        if (start < 0 || !Number.isSafeInteger(end) || start > end || inputSize < 8192 || outputSize < 8192 ||
            !supportedRates.includes(frequency) || params.readUInt32() !== 0) return Errors.ERROR_AAC_INVALID_PARAMETER;
        const memory = this.context.memory;
        if (!memory.isValidRange(input, inputSize) || !memory.isValidRange(output, outputSize)) return Errors.ERROR_AAC_INVALID_ADDRESS;
        if (!this.resources) return Errors.ERROR_AAC_RESOURCE_NOT_INITIALIZED;
        const id = this.handles.indexOf(undefined);
        if (id < 0) return Errors.ERROR_AAC_NO_MORE_FREE_ID;
        this.handles[id] = new AacStream(start, end, input + inputWorkBytes, inputSize - inputWorkBytes, output, outputSize, frequency);
        return id;
    }

    @nativeFunction(0x33B8C009, 395)
    @I32 sceAacExit(@I32 id: number) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        this.handles[id] = undefined;
        return 0;
    }

    private getStream(id: number) {
        if (!this.resources) return Errors.ERROR_AAC_RESOURCE_NOT_INITIALIZED;
        if (id < 0 || id >= this.handles.length) return Errors.ERROR_AAC_INVALID_ID;
        return this.handles[id] ?? Errors.ERROR_AAC_ID_NOT_INITIALIZED;
    }

    @nativeFunction(0x02098C69, 395)
    @I32 sceAacGetInfoToAddStreamData(@I32 id: number, @PTR address: Stream | null, @PTR size: Stream | null, @PTR position: Stream | null) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        if ([address, size, position].some(output => output && (output.available < 4 || (output.byteOffset & 3)))) {
            return Errors.ERROR_AAC_INVALID_ADDRESS;
        }
        address?.writeUInt32(stream.writeAddress);
        size?.writeUInt32(stream.writeSize);
        position?.writeUInt32(stream.position);
        return 0;
    }

    @nativeFunction(0xD7C51541, 395)
    @I32 sceAacCheckStreamDataNeeded(@I32 id: number) {
        const stream = this.getStream(id);
        return typeof stream === 'number' ? stream : Number(stream.writeSize > 0);
    }

    @nativeFunction(0xAC6DCBE3, 395)
    @I32 sceAacNotifyAddStreamData(@I32 id: number, @I32 size: number) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        if (size < 0 || size > stream.writeSize) return Errors.ERROR_AAC_INVALID_PARAMETER;
        stream.add(size);
        return 0;
    }

    @nativeFunction(0x7E4CFEE4, 395)
    @I32 sceAacDecode(@I32 id: number, @PTR outputAddress: Stream | null, @THREAD thread: Thread) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        if (outputAddress && (outputAddress.available < 4 || (outputAddress.byteOffset & 3))) return Errors.ERROR_AAC_INVALID_ADDRESS;
        const memory = this.context.memory;
        const pcmAddress = stream.output + stream.outputOffset;
        if (stream.buffered) {
            const result = this.decodePacket(stream, memory, pcmAddress);
            if (result !== 0) return result;
        } else memory.memset(pcmAddress, 0, pcmBytesPerFrame);
        outputAddress?.writeUInt32(pcmAddress);
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return pcmBytesPerFrame;
        return thread.delay(decodeDelay, AcceptCallbacks.NO, pcmBytesPerFrame);
    }

    private decodePacket(stream: AacStream, memory: Memory, pcmAddress: number) {
        const pcm = memory.getPointerStream(pcmAddress, pcmBytesPerFrame)!;
        if (stream.buffered >= 7) {
            const header = stream.peek(memory, 7);
            const headerSize = (header[1] & 1) ? 7 : 9;
            const frameSize = ((header[3] & 3) << 11) | (header[4] << 3) | (header[5] >> 5);
            const rate = AAC_SAMPLE_RATES[(header[2] >> 2) & 15];
            if (header[0] !== 0xff || (header[1] & 0xf6) !== 0xf0 || (header[2] >> 6) !== 1 || (header[6] & 3) ||
                rate !== stream.frequency || frameSize <= headerSize || frameSize > stream.capacity) return Errors.ERROR_AAC_DECODING_ERROR;
            if (frameSize <= stream.buffered) {
                try {
                    const {channels} = stream.decoder.decodeFrame(stream.peek(memory, frameSize).subarray(headerSize));
                    if (channels.length < 1 || channels.length > 2) return Errors.ERROR_AAC_DECODING_ERROR;
                    CodecUtils.writeOutput(channels, pcm, AAC_FRAME_LENGTH, channels.length, 2);
                } catch (error) {
                    if (error instanceof AacDecodeError) return Errors.ERROR_AAC_DECODING_ERROR;
                    throw error;
                }
                stream.consume(frameSize);
                return 0;
            }
        }
        if (stream.atEnd) return Errors.ERROR_AAC_DECODING_ERROR;
        memory.memset(pcmAddress, 0, pcmBytesPerFrame);
        return 0;
    }

    @nativeFunction(0x523347D9, 395)
    @I32 sceAacGetLoopNum(@I32 id: number) {
        const stream = this.getStream(id);
        return typeof stream === 'number' ? stream : stream.loopCount;
    }

    @nativeFunction(0xBBDD6403, 395)
    @I32 sceAacSetLoopNum(@I32 id: number, @I32 count: number) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        stream.loopCount = count;
        return 0;
    }

    @nativeFunction(0x6DC7758A, 395)
    @I32 sceAacGetMaxOutputSample(@I32 id: number) {
        const stream = this.getStream(id);
        return typeof stream === 'number' ? stream : Math.floor(stream.outputSize / pcmBytesPerSample);
    }

    @nativeFunction(0x506BF66C, 395)
    @I32 sceAacGetSumDecodedSample(@I32 id: number) {
        const stream = this.getStream(id);
        return typeof stream === 'number' ? stream : stream.decodedSamples;
    }

    @nativeFunction(0xD2DA2BBA, 395)
    @I32 sceAacResetPlayPosition(@I32 id: number) {
        const stream = this.getStream(id);
        if (typeof stream === 'number') return stream;
        stream.restart();
        return 0;
    }
}

registerStateTypes('hle.aac', {AacStream});
