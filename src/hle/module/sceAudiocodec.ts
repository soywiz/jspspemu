import {Memory} from '../../core/memory';
import {mediaCodecMemoryEnd, mediaCodecMemoryStart} from '../../core/media_engine';
import {Mp3Decoder, mp3Available, prepareMp3, readMp3Frame} from '../../core/mp3';
import type {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import {Stream} from '../../global/stream';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {AacDecodeError, AacFrameDecoder, AAC_FRAME_LENGTH} from '../../me/aac/AacFrameDecoder';
import {Atrac3Decoder, Atrac3Mode} from '../../me/atrac3/Atrac3Decoder';
import {Atrac3plusDecoder} from '../../me/atrac3plus/Atrac3plusDecoder';
import {CodecUtils} from '../../me/MeUtils';
import {SceKernelErrors} from '../SceKernelErrors';
import {MemoryPartition, OutOfMemoryError} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32, VOID} from '../utils';

const atrac3plus = 0x1000;
const atrac3 = 0x1001;
const mp3 = 0x1002;
const aac = 0x1003;
const contextSize = 0x80;
const codecMagic = 0x05100601;
const codecUnsupported = 0x807f00ff;
const invalidData = SceKernelErrors.ERROR_AVCODEC_INVALID_DATA;
const invalidPointer = SceKernelErrors.ERROR_INVALID_POINTER;
const plusRates = [32000, 44100, 48000];
const plusChannels = [0, 1, 2, 3, 4, 6, 7, 8];
const plusWorkspaces = [0, 1, 1, 2, 3, 4, 5, 5];
const aacRates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 11025, 8000];
const mp3Versions = [2, -1, 0, 1];
const mp3VersionUnknown = 9999;

type CodecState =
    | {format: typeof atrac3; decoder: Atrac3Decoder}
    | {format: typeof atrac3plus; decoder: Atrac3plusDecoder; preroll: number}
    | {format: typeof mp3; decoder?: Mp3Decoder}
    | {format: typeof aac; decoder: AacFrameDecoder; preroll: number};

// Media Engine parameter order. Each size describes one channel's share of the input packet.
const atrac3Layouts: readonly [Atrac3Mode, number][] = [
    [Atrac3Mode.Stereo, 0x100], [Atrac3Mode.JointStereo, 0x100], [Atrac3Mode.Stereo, 0xd4], [Atrac3Mode.JointStereo, 0xd4],
    [Atrac3Mode.Stereo, 0xc0], [Atrac3Mode.JointStereo, 0xc0], [Atrac3Mode.Stereo, 0x98], [Atrac3Mode.JointStereo, 0x98],
    [Atrac3Mode.Stereo, 0x88], [Atrac3Mode.JointStereo, 0x88], [Atrac3Mode.Stereo, 0x60], [Atrac3Mode.JointStereo, 0x60],
    [Atrac3Mode.JointStereo, 0x44], [Atrac3Mode.JointStereo, 0x30], [Atrac3Mode.Mono, 0xc0], [Atrac3Mode.Mono, 0x98],
];

export class sceAudiocodec {
    private static readonly driverStatus = registerStateCallback('audiocodec.driverStatus', (codecError: number, status: number) => {
        if (status === codecUnsupported || status === SceKernelErrors.ERROR_BAD_ARGUMENT) return -1;
        if (status === invalidData) return codecError >= 0x100 ? -4 : -3;
        return status;
    });
    private readonly edram = new MemoryPartition('Media Engine codec memory', mediaCodecMemoryStart, mediaCodecMemoryEnd, false);
    private atracWorkspace?: MemoryPartition;
    private readonly allocations = new Map<number, MemoryPartition>();
    private readonly decoders = new Map<number, CodecState>();
    private readonly plusPcm = new Uint8Array(8192);
    private readonly plusPcmView = new DataView(this.plusPcm.buffer);

    constructor(private readonly context: EmulatorContext) {
        context.audiocodec = this;
    }

    reset() {
        this.releaseAtracWorkspace();
        for (const allocation of this.allocations.values()) allocation.deallocate();
        this.allocations.clear();
        this.decoders.clear();
    }

    private allocateEdram(size: number, name: string) {
        // The codec presents a 64-byte aligned address from a 16-byte aligned allocation.
        return this.edram.allocateLow(size + 63, name, 16);
    }

    get hasAtracWorkspace() { return this.atracWorkspace !== undefined; }

    reserveAtracWorkspace() {
        try {
            this.atracWorkspace ??= this.allocateEdram(0x19000, 'ATRAC workspace');
            return true;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return false;
            throw error;
        }
    }

    releaseAtracWorkspace() {
        if (!this.atracWorkspace) return false;
        this.atracWorkspace.deallocate();
        this.atracWorkspace = undefined;
        return true;
    }

    @nativeFunction(0x9D3F790C, 150)
    @I32 sceAudiocodecCheckNeedMem(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec < atrac3plus || codec > 0x1005) return SceKernelErrors.ERROR_BAD_ARGUMENT;
        if (!this.validRange(address, contextSize)) return invalidPointer;
        const memory = this.context.memory;
        memory.writeInt32(address, codecMagic);
        let size: number, duration: number;
        switch (codec) {
            case atrac3plus: {
                const {rate, channels} = this.readPlusFormat(address);
                if (!rate || !channels) {
                    if (rate) memory.writeInt32(address + 0x08, 0x20f);
                    return this.wait(thread, 147, invalidData);
                }
                size = 0xc0 + plusWorkspaces[channels] * 0xa00 + plusChannels[channels] * 0x3880;
                duration = 147;
                break;
            }
            case atrac3: size = 0x3de0; duration = 80; break;
            case mp3: size = 0x3b68; duration = 79; break;
            case aac: size = 0x658c; duration = 57; break;
            case 0x1005: size = 0x80000003; duration = 0; break;
            default: return codecUnsupported;
        }
        memory.writeInt32(address + 0x08, 0);
        memory.writeInt32(address + 0x10, size);
        return duration ? this.wait(thread, duration, 0) : 0;
    }

    @nativeFunction(0x3A20A200, 150)
    @I32 sceAudiocodecGetEDRAM(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec < atrac3plus || codec > aac) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const memory = this.context.memory;
        const key = address & Memory.MASK;
        let block = this.allocations.get(key);
        if (!block) {
            try {
                block = this.allocateEdram(memory.readUInt32(address + 0x10), 'Audiocodec');
            } catch {
                return SceKernelErrors.ERROR_OUT_OF_MEMORY;
            }
            this.allocations.set(key, block);
        }
        memory.writeInt32(address + 0x0c, (block.low + 63) & ~63);
        memory.writeInt32(address + 0x68, block.low);
        return this.wait(thread, 56, 0);
    }

    @nativeFunction(0x29681260, 150)
    @I32 sceAudiocodecReleaseEDRAM(@U32 address: number, @THREAD thread: Thread) {
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const key = address & Memory.MASK;
        this.allocations.get(key)?.deallocate();
        this.allocations.delete(key);
        this.decoders.delete(key);
        this.context.memory.writeInt32(address + 0x0c, 0);
        this.context.memory.writeInt32(address + 0x68, 0);
        return this.wait(thread, 56, 0);
    }

    @nativeFunction(0x5B37EB1D, 150)
    @I32 sceAudiocodecInit(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        return this.init(address, codec, false, thread);
    }

    @nativeFunction(0x3DD7EE1A, 150)
    @I32 sceAudiocodecInitMono(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        return this.init(address, codec, true, thread);
    }

    private init(address: number, codec: number, mono: boolean, thread: Thread) {
        if (codec < atrac3plus || codec > aac) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return invalidPointer;
        const key = address & Memory.MASK;
        const memory = this.context.memory;
        this.decoders.delete(key);
        memory.writeInt32(address, codecMagic);
        memory.writeInt32(address + 0x08, 0);
        switch (codec) {
            case atrac3: return this.initAtrac3(address, key, mono, thread);
            case atrac3plus: return this.initPlus(address, key, mono, thread);
            case mp3: {
                memory.writeInt32(address + 0x38, mp3VersionUnknown);
                if (mono) return codecUnsupported;
                this.decoders.set(key, {format: mp3});
                const wait = this.wait(thread, 517, 0);
                if (mp3Available() || typeof wait === 'number') return wait;
                const ready = Promise.all([wait.promise, prepareMp3()]).then(() => mp3Available() ? 0 : invalidData);
                return new WaitingThreadInfo('sceAudiocodecInit', this, ready, AcceptCallbacks.NO, Compensate.NO, wait.cancel);
            }
            case aac: {
                const rate = memory.readUInt32(address + 0x28);
                if (mono || !aacRates.includes(rate)) return codecUnsupported;
                if (memory.readUInt16(address + 0x2c) && !this.context.mediaEngine?.supportsExtendedAac) {
                    return this.wait(thread, 230, codecUnsupported);
                }
                this.decoders.set(key, {format: aac, decoder: new AacFrameDecoder(rate), preroll: 2});
                return this.wait(thread, 230, 0);
            }
        }
        return codecUnsupported;
    }

    private initAtrac3(address: number, key: number, mono: boolean, thread: Thread) {
        const memory = this.context.memory;
        const layout = atrac3Layouts[memory.readUInt32(address + 0x28)];
        if (!layout) {
            memory.writeInt32(address + 0x08, 0x186);
            return this.wait(thread, 210, invalidData);
        }
        const [mode, channelBytes] = layout;
        if (mono && mode !== Atrac3Mode.Mono) return codecUnsupported;
        memory.writeInt32(address + 0x2c, 44100);
        memory.writeInt32(address + 0x30, channelBytes);
        if (mode === Atrac3Mode.Mono) memory.writeInt32(address + 0x34, mono ? 1 : 2);
        const decoder = new Atrac3Decoder(channelBytes * (mode === Atrac3Mode.Mono ? 1 : 2), mode);
        this.decoders.set(key, {format: atrac3, decoder});
        return this.wait(thread, 210, 0);
    }

    private readPlusFormat(address: number) {
        const memory = this.context.memory;
        const word = this.plusFormatWord(address + 0x28);
        const channels = (word >>> 10) & 7, bytes = ((word & 1023) + 1) * 8;
        const rate = plusRates[word >>> 13];
        memory.writeInt32(address + 0x3c, channels);
        if (rate) {
            memory.writeInt32(address + 0x34, rate);
            memory.writeInt32(address + 0x40, bytes);
        }
        return {rate, channels, bytes};
    }

    private plusFormatWord(address: number) {
        const memory = this.context.memory;
        return (memory.readUInt8(address) << 8) | memory.readUInt8(address + 1);
    }

    private initPlus(address: number, key: number, mono: boolean, thread: Thread) {
        const memory = this.context.memory;
        const {rate, channels, bytes} = this.readPlusFormat(address);
        const duration = channels === 1 ? 524 : 646;
        if (!rate) return this.wait(thread, duration, invalidData);
        if (mono && channels > 1) return this.wait(thread, 56, codecUnsupported);
        let error = 0;
        if (channels === 0) {
            error = 0x202;
        } else {
            memory.writeInt32(address + 0x48, mono ? 1 : Math.max(2, plusChannels[channels]));
            if (rate === 32000) {
                error = 0x201;
            } else if (bytes > 0x1000) {
                error = 0x203;
            } else {
                memory.writeInt32(address + 0x44, Math.floor(bytes * rate / 256000));
                if (memory.readUInt32(address + 0x14) !== 1) error = 0x8001;
            }
        }
        if (error) {
            memory.writeInt32(address + 0x08, error);
            return this.wait(thread, duration, invalidData);
        }
        const decoder = new Atrac3plusDecoder();
        decoder.init(bytes, channels, 2, 0);
        this.decoders.set(key, {format: atrac3plus, decoder, preroll: 1});
        return this.wait(thread, duration, 0);
    }

    @nativeFunction(0x70A703F8, 150)
    @I32 sceAudiocodecDecode(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec < atrac3plus || codec > aac) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return invalidPointer;
        const state = this.decoders.get(address & Memory.MASK);
        if (!state || state.format !== codec) return invalidData;
        const memory = this.context.memory;
        const input = memory.readUInt32(address + 0x18), output = memory.readUInt32(address + 0x20);
        switch (state.format) {
            case atrac3: return this.decodeAtrac3(address, input, output, state.decoder, thread);
            case atrac3plus: return this.decodePlus(address, input, output, state, thread);
            case mp3: return this.decodeMp3(address, input, output, state, thread);
            case aac: return this.decodeAac(address, input, output, state, thread);
        }
    }

    private decodeAtrac3(address: number, input: number, output: number, decoder: Atrac3Decoder, thread: Thread) {
        const memory = this.context.memory;
        const mono = decoder.mode === Atrac3Mode.Mono;
        const channels = mono && memory.readUInt32(address + 0x34) !== 2 ? 1 : 2;
        const outputSize = Atrac3Decoder.samplesPerFrame * channels * 2;
        if (!this.validRange(input, decoder.bytesPerFrame) || !this.validRange(output, outputSize)) {
            this.writeFrameResult(address, 0, 0, 0x20b);
            return invalidPointer;
        }
        const frame = memory.getPointerU8Array(input, decoder.bytesPerFrame);
        const pcm = memory.getPointerDataView(output, outputSize);
        const error = decoder.decode(frame, pcm, channels);
        this.writeFrameResult(address, error ? 0 : decoder.bytesPerFrame, error ? 0 : outputSize, error);
        if (error) return this.wait(thread, 169, invalidData);
        return this.wait(thread, mono ? 685 : 970 + Math.floor(decoder.bytesPerFrame * 0.44), 0);
    }

    private decodePlus(address: number, input: number, output: number, state: Extract<CodecState, {format: typeof atrac3plus}>, thread: Thread) {
        const memory = this.context.memory;
        let word = this.plusFormatWord(address + 0x28), headerBytes = 0;
        const channels = (word >>> 10) & 7;
        if (channels > 2) {
            this.writeFrameResult(address, 0, 0, 0x20a);
            return this.wait(thread, 214, invalidData);
        }
        if (memory.readUInt32(address + 0x30)) {
            let error = 0;
            if (!this.validRange(input, 8) || this.plusFormatWord(input) !== 0x0fd0) {
                error = 0x211;
            } else {
                word = this.plusFormatWord(input + 2);
                if (((word >>> 10) & 7) !== channels) error = 0x213;
            }
            if (error) {
                this.writeFrameResult(address, 0, 0, error);
                return this.wait(thread, 142, invalidData);
            }
            headerBytes = 8;
        }
        const bytes = ((word & 1023) + 1) * 8;
        const outputChannels = memory.readUInt32(address + 0x48) === 1 ? 1 : 2;
        const outputBytes = outputChannels * state.decoder.numberOfSamples * 2;
        if (!this.validRange(input, bytes + headerBytes) || !this.validRange(output, outputBytes)) {
            this.writeFrameResult(address, 0, 0, 0x20b);
            return invalidPointer;
        }
        const frame = memory.getPointerU8Array(input + headerBytes, bytes);
        const pcm = Stream.fromDataView(this.plusPcmView);
        const consumed = state.decoder.decode({read8: offset => frame[offset] ?? 0}, 0, bytes, pcm);
        if (consumed <= 0 || consumed > bytes || pcm.position !== this.plusPcm.length) {
            this.writeFrameResult(address, 0, 0, 0x20a);
            return this.wait(thread, 214, invalidData);
        }
        let written = 0;
        if (state.preroll > 0) {
            state.preroll--;
        } else {
            if (outputChannels === 2) {
                memory.getPointerU8Array(output, outputBytes).set(this.plusPcm);
            } else {
                const out = memory.getPointerDataView(output, outputBytes);
                for (let sample = 0; sample < outputBytes; sample += 2) {
                    const left = this.plusPcmView.getInt16(sample * 2, true);
                    const right = this.plusPcmView.getInt16(sample * 2 + 2, true);
                    out.setInt16(sample, (left + right) >> 1, true);
                }
            }
            written = outputBytes;
        }
        this.writeFrameResult(address, bytes + headerBytes, written, 0);
        return this.wait(thread, channels === 1 ? 1500 + Math.floor(bytes * 0.84) : 1815 + Math.floor(bytes * 1.58), 0);
    }

    private decodeMp3(address: number, input: number, output: number, state: Extract<CodecState, {format: typeof mp3}>, thread: Thread) {
        const memory = this.context.memory;
        const maxBytes = memory.readInt32(address + 0x28) || memory.readUInt32(address + 0x1c);
        if (!this.validRange(input, 4)) return invalidPointer;
        const inputBytes = Math.min(maxBytes, memory.availableAfterAddress(input));
        const data = memory.getPointerU8Array(input, Math.max(0, inputBytes));
        const frame = data.length >= 4 && data[0] === 0xff && (data[1] & 0xe0) === 0xe0 ? readMp3Frame(data, 0) : undefined;
        if (!frame || frame.length > data.length || !mp3Available()) {
            this.writeFrameResult(address, 0, 0, 0x20b);
            return invalidData;
        }
        const bytes = frame.samples * 4;
        if (!this.validRange(output, bytes)) return invalidPointer;
        const pcm = memory.getPointerStream(output, bytes)!;
        const decoder = state.decoder ??= new Mp3Decoder();
        const samples = decoder.decode(data, frame, pcm);
        // The first frame can lack reservoir data while still occupying one frame of output.
        if (samples < frame.samples) memory.memset(output + samples * 4, 0, bytes - samples * 4);
        this.readMp3Info(address, true);
        this.writeFrameResult(address, frame.length, bytes, 0);
        const duration = frame.version === 3 ? 2492 + Math.floor(frame.length / 5) : 1358 + Math.floor(frame.length / 2);
        return this.wait(thread, duration, 0);
    }

    private decodeAac(address: number, input: number, output: number, state: Extract<CodecState, {format: typeof aac}>, thread: Thread) {
        const memory = this.context.memory;
        if (!this.validRange(input, 1) || !this.validRange(output, AAC_FRAME_LENGTH * 4)) return invalidPointer;
        const inputBytes = Math.min(0x600, memory.availableAfterAddress(input));
        let frame: ReturnType<AacFrameDecoder['decodeFrame']>;
        try {
            frame = state.decoder.decodeFrame(memory.getPointerU8Array(input, inputBytes));
        } catch (error) {
            if (!(error instanceof AacDecodeError)) throw error;
            this.writeFrameResult(address, 0, 0, 0x20b);
            return this.wait(thread, 230, invalidData);
        }
        let written = 0;
        if (state.preroll > 0) {
            state.preroll--;
        } else {
            written = AAC_FRAME_LENGTH * 4;
            const pcm = memory.getPointerStream(output, written)!;
            CodecUtils.writeOutput(frame.channels, pcm, AAC_FRAME_LENGTH, frame.channels.length, 2);
        }
        this.writeFrameResult(address, frame.bytesRead, written, 0);
        return this.wait(thread, 1400 + Math.floor(Math.min(frame.bytesRead, 400) * 1.6), 0);
    }

    private writeFrameResult(address: number, inputBytes: number, outputBytes: number, error: number) {
        const memory = this.context.memory;
        memory.writeInt32(address + 0x08, error);
        memory.writeInt32(address + 0x1c, inputBytes);
        memory.writeInt32(address + 0x24, outputBytes);
    }

    private readMp3Info(address: number, decoding: boolean) {
        const memory = this.context.memory;
        const input = memory.readUInt32(address + 0x18);
        if (!this.validRange(input, 4)) return false;
        const [sync, flags, rate, mode] = memory.getPointerU8Array(input, 4);
        const version = mp3Versions[(flags >>> 3) & 3], layer = (flags >>> 1) & 3;
        if (sync !== 0xff || (flags & 0xe0) !== 0xe0 || version < 0 || layer === 0) return false;
        const channelMode = mode >>> 6;
        const fields = [
            version, 4 - layer, (flags & 1) ^ 1, rate >>> 4, (rate >>> 2) & 3,
            (rate >>> 1) & 1, rate & 1, channelMode, (mode >>> 4) & 3,
            (mode >>> 3) & 1, (mode >>> 2) & 1, mode & 3,
        ];
        for (let index = 0; index < fields.length; index++) {
            memory.writeInt32(address + 0x38 + index * 4, fields[index]);
        }
        if (decoding) {
            memory.writeInt32(address + 0x2c, 0);
            memory.writeInt32(address + 0x30, channelMode === 3 ? 1 : 2);
            memory.writeInt32(address + 0x34, version === 1 ? 2 : 1);
        }
        return true;
    }

    @nativeFunction(0x8ACA11D5, 150)
    @I32 sceAudiocodecGetInfo(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec < atrac3plus || codec > aac) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return invalidPointer;
        if (codec === mp3 && !this.readMp3Info(address, false)) {
            const memory = this.context.memory;
            memory.writeInt32(address + 0x08, -2);
            memory.writeInt32(address + 0x2c, -1);
            for (let offset = 0x38; offset <= 0x64; offset += 4) memory.writeInt32(address + offset, -1);
            return this.wait(thread, 82, invalidData);
        }
        return codec === mp3 || codec === atrac3plus ? this.wait(thread, 82, 0) : 0;
    }

    @nativeFunction(0x59176A0F, 150)
    @I32 sceAudiocodecGetBlockSize(@U32 address: number, @I32 codec: number, @U32 output: number, @THREAD thread: Thread) {
        if (codec < atrac3plus || codec > aac) return codecUnsupported;
        if (!this.validRange(address, contextSize) || !this.validRange(output, 4)) return invalidPointer;
        const memory = this.context.memory;
        let size = 0x1000;
        switch (codec) {
            case atrac3plus: size = memory.readUInt32(address + 0x48) << 12; break;
            case aac: size = memory.readUInt8(address + 0x2d) ? 0x2000 : 0x1000; break;
            case mp3: {
                if (memory.readInt32(address + 0x38) === mp3VersionUnknown && !this.readMp3Info(address, false)) {
                    memory.writeInt32(address + 0x08, -0x15);
                    return this.wait(thread, 82, invalidData);
                }
                size = memory.readInt32(address + 0x38) === 1 ? 0x1200 : 0x900;
                break;
            }
        }
        memory.writeInt32(output, size);
        return 0;
    }

    private validRange(address: number, bytes: number) {
        const memory = this.context.memory;
        return memory.isValidAddress(address) && memory.availableAfterAddress(address) >= bytes;
    }

    private wait(thread: Thread, microseconds: number, result: number) {
        return thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled ? result :
            thread.delay(microseconds, AcceptCallbacks.NO, result);
    }

    runDriver(address: number, operation: () => number | WaitingThreadInfo<number>, decode = false) {
        if (!this.validRange(address, contextSize)) return invalidPointer;
        const memory = this.context.memory;
        if (memory.readUInt32(address) !== codecMagic) return -2;
        if (decode) {
            if (!memory.readUInt32(address + 0x0c)) return invalidPointer;
            memory.writeInt32(address + 0x08, 0);
            memory.writeInt32(address + 0x24, 0);
        }
        const result = operation();
        const driverStatus = sceAudiocodec.driverStatus(memory.readInt32(address + 0x08));
        if (typeof result === 'number') return driverStatus(result);
        const {promise} = result;
        result.promise = promise instanceof PromiseFast ? promise.thenFast(driverStatus) : promise.then(driverStatus);
        return result;
    }
}

export class sceMeAudio {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xE7F06E2B, 660)
    @VOID sceMeAudioSetGeStallAddress(@U32 address: number) {
        this.context.ge.updateCurrentStallAddr(address);
    }
}

export class sceMeAudio_driver {
    constructor(private readonly context: EmulatorContext) { }

    private get codec() { return this.context.moduleManager.getByName('sceAudiocodec').getInstance(sceAudiocodec)!; }

    @nativeFunction(0x81956A0B, 150)
    @I32 sceMeAudio_driver_81956A0B(@I32 codec: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.runDriver(address, () => this.codec.sceAudiocodecCheckNeedMem(address, codec, thread));
    }

    @nativeFunction(0x6AD33F60, 150)
    @I32 sceMeAudio_driver_6AD33F60(@I32 codec: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.runDriver(address, () => this.codec.sceAudiocodecInit(address, codec, thread));
    }

    @nativeFunction(0x9A9E21EE, 150)
    @I32 sceMeAudio_driver_9A9E21EE(@I32 codec: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.runDriver(address, () => this.codec.sceAudiocodecDecode(address, codec, thread), true);
    }
}
