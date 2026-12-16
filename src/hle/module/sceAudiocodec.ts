import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import {AcceptCallbacks} from '../../global/utils';
import {Atrac3Decoder, Atrac3Mode} from '../../me/atrac3/Atrac3Decoder';
import {SceKernelErrors} from '../SceKernelErrors';
import {MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32} from '../utils';

const atrac3 = 0x1001;
const contextSize = 0x80;
const codecMagic = 0x05100601;
const codecUnsupported = 0x807f00ff;

// Media Engine parameter order. Each size describes one channel's share of the input packet.
const atrac3Layouts: readonly [Atrac3Mode, number][] = [
    [Atrac3Mode.Stereo, 0x100], [Atrac3Mode.JointStereo, 0x100], [Atrac3Mode.Stereo, 0xd4], [Atrac3Mode.JointStereo, 0xd4],
    [Atrac3Mode.Stereo, 0xc0], [Atrac3Mode.JointStereo, 0xc0], [Atrac3Mode.Stereo, 0x98], [Atrac3Mode.JointStereo, 0x98],
    [Atrac3Mode.Stereo, 0x88], [Atrac3Mode.JointStereo, 0x88], [Atrac3Mode.Stereo, 0x60], [Atrac3Mode.JointStereo, 0x60],
    [Atrac3Mode.JointStereo, 0x44], [Atrac3Mode.JointStereo, 0x30], [Atrac3Mode.Mono, 0xc0], [Atrac3Mode.Mono, 0x98],
];

export class sceAudiocodec {
    private readonly edram = new MemoryPartition('Media Engine codec memory', 0x0018ea90, 0x00200000, false);
    private readonly allocations = new Map<number, MemoryPartition>();
    private readonly decoders = new Map<number, Atrac3Decoder>();

    constructor(private readonly context: EmulatorContext) {
        context.audiocodec = this;
    }

    reset() {
        for (const allocation of this.allocations.values()) allocation.deallocate();
        this.allocations.clear();
        this.decoders.clear();
    }

    @nativeFunction(0x9D3F790C, 150)
    @I32 sceAudiocodecCheckNeedMem(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec !== atrac3) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const memory = this.context.memory;
        memory.writeInt32(address, codecMagic);
        memory.writeInt32(address + 0x08, 0);
        memory.writeInt32(address + 0x10, 0x3de0);
        return this.wait(thread, 80, 0);
    }

    @nativeFunction(0x3A20A200, 150)
    @I32 sceAudiocodecGetEDRAM(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec !== atrac3) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const memory = this.context.memory;
        const key = address & Memory.MASK;
        let block = this.allocations.get(key);
        if (!block) {
            try {
                block = this.edram.allocateLow(memory.readUInt32(address + 0x10) + 63, 'Audiocodec', 16);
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
        if (codec !== atrac3) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const key = address & Memory.MASK;
        const memory = this.context.memory;
        this.decoders.delete(key);
        memory.writeInt32(address, codecMagic);
        memory.writeInt32(address + 0x08, 0);
        const layout = atrac3Layouts[memory.readUInt32(address + 0x28)];
        if (!layout) {
            memory.writeInt32(address + 0x08, 0x186);
            return this.wait(thread, 210, SceKernelErrors.ERROR_AVCODEC_INVALID_DATA);
        }
        const [mode, channelBytes] = layout;
        if (mono && mode !== Atrac3Mode.Mono) return codecUnsupported;
        memory.writeInt32(address + 0x2c, 44100);
        memory.writeInt32(address + 0x30, channelBytes);
        if (mode === Atrac3Mode.Mono) memory.writeInt32(address + 0x34, mono ? 1 : 2);
        this.decoders.set(key, new Atrac3Decoder(channelBytes * (mode === Atrac3Mode.Mono ? 1 : 2), mode));
        return this.wait(thread, 210, 0);
    }

    @nativeFunction(0x70A703F8, 150)
    @I32 sceAudiocodecDecode(@U32 address: number, @I32 codec: number, @THREAD thread: Thread) {
        if (codec !== atrac3) return codecUnsupported;
        if (!this.validRange(address, contextSize)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const decoder = this.decoders.get(address & Memory.MASK);
        if (!decoder) return SceKernelErrors.ERROR_AVCODEC_INVALID_DATA;
        const memory = this.context.memory;
        const input = memory.readUInt32(address + 0x18), output = memory.readUInt32(address + 0x20);
        const channels = decoder.mode === Atrac3Mode.Mono && memory.readUInt32(address + 0x34) !== 2 ? 1 : 2;
        const outputSize = Atrac3Decoder.samplesPerFrame * channels * 2;
        if (!this.validRange(input, decoder.bytesPerFrame) || !this.validRange(output, outputSize)) {
            memory.writeInt32(address + 0x08, 0x20b);
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        const frame = memory.getPointerU8Array(input, decoder.bytesPerFrame);
        const pcm = memory.getPointerDataView(output, outputSize);
        const error = decoder.decode(frame, pcm, channels);
        memory.writeInt32(address + 0x08, error);
        memory.writeInt32(address + 0x1c, error ? 0 : decoder.bytesPerFrame);
        memory.writeInt32(address + 0x24, error ? 0 : outputSize);
        if (error) return this.wait(thread, 169, SceKernelErrors.ERROR_AVCODEC_INVALID_DATA);
        return this.wait(thread, decoder.mode === Atrac3Mode.Mono ? 685 : 970 + Math.floor(decoder.bytesPerFrame * 0.44), 0);
    }

    @nativeFunction(0x8ACA11D5, 150)
    @I32 sceAudiocodecGetInfo(@U32 address: number, @I32 codec: number) {
        if (codec !== atrac3) return codecUnsupported;
        return this.validRange(address, contextSize) ? 0 : SceKernelErrors.ERROR_INVALID_POINTER;
    }

    @nativeFunction(0x59176A0F, 150)
    @I32 sceAudiocodecGetBlockSize(@U32 address: number, @I32 codec: number, @U32 output: number) {
        if (codec !== atrac3) return codecUnsupported;
        if (!this.validRange(address, contextSize) || !this.validRange(output, 4)) return SceKernelErrors.ERROR_INVALID_POINTER;
        this.context.memory.writeInt32(output, Atrac3Decoder.samplesPerFrame * 4);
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
}
