import {Sample} from '../../core/audio';
import type {Memory} from '../../core/memory';
import {Atrac3Decoder, Atrac3Mode} from '../../me/atrac3/Atrac3Decoder';
import {SceKernelErrors} from '../SceKernelErrors';
import type {SoundSource} from './sceSasCore';
import {registerStateTypes} from "../../global/state_callback";

const firstSampleOffset = 0x90;
const fileEndOffset = 0xa4;
const streamOffset = 0xb0;
const bufferOffset = 0xb8;
const queuedBufferOffset = 0xbc;
const bufferSizeOffset = 0xc0;
const queuedSizeOffset = 0xc4;
const readyForBuffer = 0xffffffff;
const frameSamples = Atrac3Decoder.samplesPerFrame;

export class SasAtrac3Source implements SoundSource {
    private readonly sample = new Sample(0, 0);
    private readonly pcm = new DataView(new ArrayBuffer(frameSamples * 2));
    private readonly packet: Uint8Array;
    private decoder: Atrac3Decoder;
    private sampleOffset = frameSamples;
    private initialAddress = 0;
    private address = 0;
    private bytesRemaining = 0;
    private firstSample = 0;
    private started = false;
    private streaming = false;
    hasMore = true;

    constructor(private readonly memory: Memory, private readonly context: number, private readonly frameBytes: number) {
        this.packet = new Uint8Array(frameBytes);
        this.decoder = new Atrac3Decoder(frameBytes, Atrac3Mode.Mono);
    }

    reset() {
        this.decoder = new Atrac3Decoder(this.frameBytes, Atrac3Mode.Mono);
        this.sampleOffset = frameSamples;
        this.started = false;
        this.hasMore = true;
    }

    concatenate(address: number, size: number) {
        if (this.memory.readUInt32(this.context + queuedBufferOffset) !== readyForBuffer) {
            return SceKernelErrors.ERROR_SAS_ATRAC3_ALREADY_QUEUED;
        }
        if ((address || size) && (size <= 0 || !this.validRange(address, size))) {
            return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
        }
        this.memory.writeInt32(this.context + queuedBufferOffset, address);
        this.memory.writeInt32(this.context + queuedSizeOffset, size);
        return 0;
    }

    getNextSample() {
        if (!this.started) this.start();
        if (this.sampleOffset === frameSamples) this.decodeNextFrame();
        const value = this.sampleOffset < frameSamples ? this.pcm.getInt16(this.sampleOffset++ * 2, true) : 0;
        return this.sample.set(value, value);
    }

    private start() {
        const memory = this.memory, context = this.context;
        this.started = true;
        this.initialAddress = memory.readUInt32(context + bufferOffset) || this.initialAddress;
        this.address = this.initialAddress;
        const bufferSize = memory.readUInt32(context + bufferSizeOffset);
        this.bytesRemaining = Math.max(0, bufferSize - memory.readUInt32(context + streamOffset));
        this.streaming = memory.readUInt32(context + fileEndOffset) > bufferSize;
        this.firstSample = memory.readUInt32(context + firstSampleOffset);
        memory.writeInt32(context + bufferOffset, 0);
    }

    private decodeNextFrame() {
        const frame = this.readFrame();
        if (!frame) return;
        // SAS primes the decoder on the first packet. The full-frame preroll leaves the packet cursor in place.
        let error = this.decoder.decode(frame, this.pcm, 1);
        if (!error && this.firstSample >= frameSamples) error = this.decoder.decode(frame, this.pcm, 1);
        if (error) {
            this.hasMore = false;
            return;
        }
        this.sampleOffset = this.firstSample % frameSamples;
        this.firstSample = 0;
    }

    private readFrame() {
        const memory = this.memory, bytes = this.frameBytes;
        if (this.bytesRemaining >= bytes && this.validRange(this.address, bytes)) {
            const frame = memory.getPointerU8Array(this.address, bytes);
            this.address += bytes;
            this.bytesRemaining -= bytes;
            return frame;
        }
        if (!this.streaming || this.bytesRemaining >= bytes) {
            this.hasMore = false;
            return;
        }

        const next = memory.readUInt32(this.context + queuedBufferOffset);
        if (next === readyForBuffer) return;
        const size = memory.readUInt32(this.context + queuedSizeOffset);
        const tail = this.bytesRemaining, head = bytes - tail;
        if (!next || size < head || !this.validRange(next, head) || (tail && !this.validRange(this.address, tail))) {
            this.hasMore = false;
            return;
        }
        if (tail) this.packet.set(memory.getPointerU8Array(this.address, tail));
        this.packet.set(memory.getPointerU8Array(next, head), tail);
        this.address = next + head;
        this.bytesRemaining = size - head;
        memory.writeInt32(this.context + queuedBufferOffset, readyForBuffer);
        return this.packet;
    }

    private validRange(address: number, length: number) {
        return this.memory.isValidAddress(address) && this.memory.availableAfterAddress(address) >= length;
    }
}

registerStateTypes('hle.sas', {SasAtrac3Source});
