import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Atrac3Decoder, Atrac3Mode, atrac3Mode} from "../../me/atrac3/Atrac3Decoder";
import {Atrac3PlusUtil, AtracFileInfo} from "../../me/atrac3plus/Atrac3PlusUtil";
import {Atrac3plusDecoder} from "../../me/atrac3plus/Atrac3plusDecoder";
import {Atrac3plusConstants, CodecType} from "../../me/atrac3plus/Atrac3plusConstants";
import {IMemory} from "../../me/MeUtils";
import {MemoryPartition} from "../manager/memory";
import {Thread} from "../manager/thread";
import {SasAtrac3Source} from "./SasAtrac3Source";
import {sceAudiocodec} from "./sceAudiocodec";
import {Memory} from "../../core/memory";
import {registerStateTypes} from "../../global/state_callback";

type Int = number

const atracContextSize = 256;
const atracContextInfoOffset = 128;
const atracContextStateOffset = atracContextInfoOffset + 21;

function decoderDelay(codec: number) { return codec === CodecType.PSP_MODE_AT_3_PLUS ? 368 : 69; }

const enum AtracBufferState {
    NoData = 1, Loaded = 2, Halfway = 3, Streaming = 4, StreamingLoop = 5, StreamingLoopWithTrailer = 6, LowLevel = 8, Sas = 16,
}

export class sceAtrac3plus {
	constructor(private context: EmulatorContext) {
        context.atrac = this;
    }

    createSasSource(address: number) {
        const physical = address & Memory.MASK;
        const id = this.atracIDs.find(slot => slot?.context?.low === physical);
        if (!id || !id.atrac3Decoder || id.atrac3Decoder.mode !== Atrac3Mode.Mono) return;
        if (this.getBufferState(id) !== AtracBufferState.Sas) return;
        return new SasAtrac3Source(this.context.memory, physical, id.info.atracBytesPerFrame);
    }

    getMaxSamples(codecType: CodecType) {
        switch (codecType) {
            case Atrac3plusConstants.PSP_CODEC_AT3: return 1024
            case Atrac3plusConstants.PSP_CODEC_AT3PLUS: return Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES
            default: return 0
        }
    }

    private readonly atracIDs: Array<AtracID | undefined> = new Array(6).fill(undefined);
    private readonly previousSecondBuffers: Array<{address: number, capacity: number} | undefined> = [];
    private codecSlots = this.makeSlots(2, 2);
    private initialized = true;

    private makeSlots(at3: number, at3plus: number): CodecType[] {
        const plusSlots = Math.min(3, Math.max(0, at3plus));
        const baseSlots = Math.min(6 - 2 * plusSlots, Math.max(0, at3));
        return [
            ...new Array<CodecType>(plusSlots).fill(CodecType.PSP_MODE_AT_3_PLUS),
            ...new Array<CodecType>(baseSlots).fill(CodecType.PSP_MODE_AT_3),
        ];
    }

    @nativeFunction(0x132F1ECA, 150)
    @U32 sceAtracReinit(@I32 at3: number, @I32 at3plus: number, @THREAD thread: Thread) {
        return this.reinitialize(at3, at3plus, thread, false);
    }

    @nativeFunction(0xD1F59FDB, 150)
    @U32 sceAtracStartEntry(@THREAD thread: Thread) { return this.reinitialize(2, 2, thread, true); }

    @nativeFunction(0xD5C28CC0, 150)
    @U32 sceAtracEndEntry(@THREAD thread: Thread) {
        const released = this.context.audiocodec?.releaseAtracWorkspace();
        return this.waitForEntry(thread, released ? 56 : 0, 0);
    }

    private reinitialize(at3: number, at3plus: number, thread: Thread, startEntry: boolean) {
        if (this.atracIDs.some(id => id !== undefined)) return startEntry ? 1 : SceKernelErrors.ERROR_BUSY;
        const slots = this.makeSlots(at3, at3plus);
        const closing = at3 === 0 && at3plus === 0;
        const opening = slots.length > 0 && (!this.initialized || (startEntry && !this.context.audiocodec?.hasAtracWorkspace));
        if (opening && thread.state.insideInterrupt) return startEntry ? 1 : 0x807F00FD;
        if (slots.length > 0) {
            const codec = this.context.moduleManager.getByName('sceAudiocodec').getInstance(sceAudiocodec)!;
            if (!codec.reserveAtracWorkspace()) return startEntry ? 1 : SceKernelErrors.ERROR_OUT_OF_MEMORY;
        } else if (closing) {
            this.context.audiocodec?.releaseAtracWorkspace();
        }
        this.codecSlots = slots;
        this.previousSecondBuffers.length = 0;
        this.initialized = !closing;
        const result = Math.max(0, at3) + 2 * Math.max(0, at3plus) > 6 ? SceKernelErrors.ERROR_OUT_OF_MEMORY : 0;
        return this.waitForEntry(thread, closing ? 200 : opening ? 400 : 0, result);
    }

    private waitForEntry(thread: Thread, microseconds: number, result: number) {
        return microseconds && !thread.state.insideInterrupt && thread.state.IC && thread.manager.dispatchEnabled ?
            thread.delay(microseconds, AcceptCallbacks.NO, result) : result;
    }

    @nativeFunction(0x7A20E7AF, 150)
	@U32 sceAtracSetDataAndGetID(@U32 dataPtr: number, @I32 bufferSize: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, bufferSize, bufferSize, thread);
	}

    @nativeFunction(0x0FAE370E, 150)
    @U32 sceAtracSetHalfwayBufferAndGetID(@U32 dataPtr: number, @U32 readSize: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, readSize, bufferSize, thread);
    }

    @nativeFunction(0x472E3825, 250)
    @U32 sceAtracSetMOutDataAndGetID(@U32 dataPtr: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, bufferSize, bufferSize, thread, true);
    }

    @nativeFunction(0x9CD7DE03, 250)
    @U32 sceAtracSetMOutHalfwayBufferAndGetID(@U32 dataPtr: number, @U32 readSize: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, readSize, bufferSize, thread, true);
    }

    @nativeFunction(0x5622B7C1, 250)
    @U32 sceAtracSetAA3DataAndGetID(@U32 dataPtr: number, @U32 bufferSize: number, @U32 fileSize: number,
        @U32 _unused: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, bufferSize, bufferSize, thread, false, fileSize);
    }

    @nativeFunction(0x5DD66588, 250)
    @U32 sceAtracSetAA3HalfwayBufferAndGetID(@U32 dataPtr: number, @U32 readSize: number, @U32 bufferSize: number,
        @U32 fileSize: number, @THREAD thread: Thread) {
        return this.setDataAndGetId(dataPtr, readSize, bufferSize, thread, false, fileSize);
    }

    private setDataAndGetId(dataPtr: number, readSize: number, bufferSize: number, thread: Thread, mono = false, aa3FileSize?: number) {
        if (readSize > bufferSize) return SceKernelErrors.ATRAC_ERROR_INCORRECT_READ_SIZE;
        const track = this.readTrack(dataPtr, readSize, bufferSize, aa3FileSize);
        if (typeof track === "number") return track;
        if (mono && track.info.atracChannels !== 1) return SceKernelErrors.ATRAC_ERROR_NOT_MONO;
        const id = this.sceAtracGetAtracID(track.codec);
        if (!this.hasById(id)) return id;
        const atrac = this.getAtrac(id);
        const error = this.setTrack(atrac, track.info, track.stored, dataPtr, track.capacity, mono);
        if (error) {
            this.sceAtracReleaseAtracID(id);
            return this.waitForDecoderSetup(thread, atrac, error);
        }
        return this.waitForDecoderSetup(thread, atrac, id);
    }

    @nativeFunction(0x0E2A73AB, 150)
    @U32 sceAtracSetData(@I32 atID: number, @U32 dataPtr: number, @I32 bufferSize: number, @THREAD thread: Thread) {
        return this.setData(atID, dataPtr, bufferSize, bufferSize, thread);
    }

    @nativeFunction(0x3F6E26B5, 150)
    @U32 sceAtracSetHalfwayBuffer(@I32 atID: number, @U32 dataPtr: number, @U32 readSize: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setData(atID, dataPtr, readSize, bufferSize, thread);
    }

    @nativeFunction(0xF6837A1A, 250)
    @U32 sceAtracSetMOutData(@I32 atID: number, @U32 dataPtr: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setData(atID, dataPtr, bufferSize, bufferSize, thread, true);
    }

    @nativeFunction(0x5CF9D852, 250)
    @U32 sceAtracSetMOutHalfwayBuffer(@I32 atID: number, @U32 dataPtr: number, @U32 readSize: number, @U32 bufferSize: number, @THREAD thread: Thread) {
        return this.setData(atID, dataPtr, readSize, bufferSize, thread, true);
    }

    private setData(atID: number, dataPtr: number, readSize: number, bufferSize: number, thread: Thread, mono = false) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        if (readSize > bufferSize) return SceKernelErrors.ATRAC_ERROR_INCORRECT_READ_SIZE;
        const id = this.getAtrac(atID);
        const track = this.readTrack(dataPtr, readSize, bufferSize);
        if (typeof track === "number") return track;
        if (track.codec !== id.codec) return 0x80630007;
        // On an existing ID the decoder is configured even when MOut reports stereo input.
        const error = this.setTrack(id, track.info, track.stored, dataPtr, track.capacity, mono);
        return this.waitForDecoderSetup(thread, id, error);
    }

    private waitForDecoderSetup(thread: Thread, id: AtracID, result: number) {
        const atrac3 = id.codec === CodecType.PSP_MODE_AT_3;
        // Buffer setup and submission run on the main CPU. Decoding preroll is Media Engine work.
        thread.manager.clock.advanceMicroseconds(atrac3 ? 250 : 640);
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
        if (atrac3) return thread.delay(620, AcceptCallbacks.NO, result);

        // The Media Engine initializes the decoder and discards any frames before the first sample.
        const mono = id.info.atracChannels === 1;
        const frameBytes = id.info.atracBytesPerFrame;
        const frameTime = mono ? 1500 + Math.floor(frameBytes * 0.84) : 1815 + Math.floor(frameBytes * 1.58);
        const initializationTime = mono ? 524 : 646;
        const discardedFrames = frameBytes > 0 ? id.readAddr / frameBytes : 0;
        return thread.delay(initializationTime + discardedFrames * frameTime, AcceptCallbacks.NO, result);
    }

    private readAA3Header(data: Uint8Array, fileSize: number, info: AtracFileInfo) {
        let offset = 0;
        if (data.length < 10) return SceKernelErrors.ATRAC_AA3_SIZE_TOO_SMALL;
        const tag = String.fromCharCode(data[0], data[1], data[2]);
        if (tag === 'ea3' || tag === 'ID3') {
            if (data[3] !== 3 || data[4] !== 0) return SceKernelErrors.ATRAC_AA3_INVALID_VERSION;
            // ID3 tag lengths use seven bits per byte, excluding the tag header.
            for (let i = 6; i < 10; i++) {
                if (data[i] & 0x80) return SceKernelErrors.ATRAC_AA3_INVALID_DATA;
                offset = offset * 128 + data[i];
            }
            offset += 10;
            if (data[offset] === 0) offset += 16;
        }
        if (offset + 36 > data.length) return SceKernelErrors.ATRAC_AA3_SIZE_TOO_SMALL;
        const view = new DataView(data.buffer, data.byteOffset + offset, data.length - offset);
        if ((view.getUint32(0) >>> 8) !== 0x454133 || view.getUint16(6) !== 0xffff) return SceKernelErrors.ATRAC_AA3_INVALID_DATA;
        const header = view.getUint16(4);
        if (header < 36) return SceKernelErrors.ATRAC_AA3_INVALID_DATA;
        offset += header;
        if (offset > data.length || offset > fileSize) return SceKernelErrors.ATRAC_AA3_SIZE_TOO_SMALL;
        const params = view.getUint32(32);
        if ((params >>> 24) > 1) return SceKernelErrors.ATRAC_AA3_INVALID_DATA;
        const plus = (params >>> 24) === 1;
        if ((params & 0xe000) !== 0x2000 || (plus && (params & 0x1c00) !== 0x800)) {
            return SceKernelErrors.ATRAC_AA3_BAD_CODEC_PARAMS;
        }
        info.atracBytesPerFrame = ((params & 0x3ff) + Number(plus)) * 8;
        info.atracCodingMode = plus ? 0 : (params >>> 17) & 1;
        if (!plus && atrac3Mode(info) === undefined) return SceKernelErrors.ATRAC_AA3_BAD_CODEC_PARAMS;
        const codec = plus ? CodecType.PSP_MODE_AT_3_PLUS : CodecType.PSP_MODE_AT_3;
        info.inputFileDataOffset = offset;
        info.inputFileSize = fileSize;
        info.inputDataSize = fileSize - offset;
        const frames = Math.floor(info.inputDataSize / info.atracBytesPerFrame);
        if (frames < 2) return SceKernelErrors.ATRAC_AA3_SIZE_TOO_SMALL;
        info.atracSampleOffset = this.getMaxSamples(codec);
        info.atracEndSample = (frames - 1) * info.atracSampleOffset - decoderDelay(codec) - 1;
        return codec;
    }

    private readTrack(address: number, size: number, capacity: number, aa3FileSize?: number) {
        const memory = this.context.memory;
        if (aa3FileSize === undefined && size >= 0 && size < 12) return Atrac3plusConstants.ERROR_ATRAC_INVALID_SIZE;
        if (!memory.isValidAddress(address)) return Atrac3plusConstants.ERROR_ATRAC_UNKNOWN_FORMAT;
        const available = memory.availableAfterAddress(address);
        const length = size < 0 ? available : Math.min(size, available);
        const stream = memory.getPointerStream(address, length)!;
        const info = new AtracFileInfo();
        const codec = aa3FileSize === undefined ? Atrac3PlusUtil.analyzeRiffFile(stream.clone(), 0, length, info) :
            this.readAA3Header(stream.clone().readBytes(length), aa3FileSize, info);
        if (codec !== CodecType.PSP_MODE_AT_3 && codec !== CodecType.PSP_MODE_AT_3_PLUS) return codec;
        if (codec === CodecType.PSP_MODE_AT_3 && atrac3Mode(info) === undefined) return SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS;
        const samplesPerFrame = this.getMaxSamples(codec as CodecType);
        const declaredSamples = Math.floor(info.inputDataSize / info.atracBytesPerFrame) * samplesPerFrame;
        const start = info.atracSampleOffset || samplesPerFrame;
        if (info.atracBytesPerFrame === 0 || (info.atracEndSample >= 0 &&
            info.atracEndSample + 1 + start + decoderDelay(codec) > declaredSamples)) {
            return SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS;
        }
        const offset = info.inputFileDataOffset;
        const stored = Math.max(0, Math.min(info.inputDataSize, length - offset));
        return {codec: codec as CodecType, info, stored, capacity: capacity < 0 ? available : Math.min(capacity, available)};
    }

    private setTrack(id: AtracID, info: AtracFileInfo, stored: number, address: number, capacity: number, mono: boolean) {
        id.lowLevel = false;
        id.info = info;
        id.monoOutput = mono;
        id.guestBuffer = address;
        id.guestCapacity = capacity;
        id.guestReadOffset = info.inputFileDataOffset;
        id.streamed = capacity < info.inputFileDataOffset + info.inputDataSize;
        // Guest I/O can finish after registration or AddStreamData. Keep a live view of the primary buffer.
        id.dataMem = new Uint8ArrayMem(id.streamed ? this.context.memory.getPointerU8Array(address, capacity) :
            this.context.memory.getPointerU8Array(address + info.inputFileDataOffset, info.inputDataSize));
        id.startAddr = id.readAddr = id.currentFrame = 0;
        id.endAddr = stored;
        id.loopByteOffset = 0;
        if (id.bufferState === AtracBufferState.StreamingLoopWithTrailer) {
            id.secondBufferAddress = id.secondBufferCapacity = 0;
        }
        id.secondPlaybackEnd = 0;
        id.resetDecoder();
        id.skipSamples = id.firstValidSample % id.frameSamples;
        id.pendingPreroll = Math.floor(id.firstValidSample / id.frameSamples);
        id.codecError = 0;
        const prerollError = this.decodePreroll(id);
        if (id.streamed && info.atracBytesPerFrame > 0) {
            // The ring wraps on a frame boundary. Its trailing partial frame is also visible at offset zero.
            const frameSize = info.atracBytesPerFrame;
            const wrap = info.inputFileDataOffset + Math.floor((capacity - info.inputFileDataOffset) / frameSize) * frameSize;
            if (wrap > 0 && wrap < capacity) this.context.memory.getPointerU8Array(address, capacity).copyWithin(0, wrap);
        }
        if (id.context) this.writeAtracContext(this.atracIDs.indexOf(id), id, true);
        if (mono && info.atracChannels === 2) return SceKernelErrors.ATRAC_ERROR_NOT_MONO;
        return id.codec === CodecType.PSP_MODE_AT_3 ? prerollError : 0;
    }

    getAtrac(id: Int) { return this.atracIDs[id]!; }

    @nativeFunction(0x231FC6B7, 600)
    @U32 _sceAtracGetContextAddress(@I32 atID: number) {
        if (!this.hasById(atID)) return 0;
        const id = this.getAtrac(atID);
        const create = id.context === undefined;
        if (create) {
            try {
                id.context = this.context.memoryManager.userPartition.allocateHigh(atracContextSize, 'Atrac context', 64);
            } catch {
                return 0;
            }
            this.context.memory.memset(id.context.low, 0, atracContextSize);
        }
        if (create || this.getBufferState(id) !== AtracBufferState.Sas) this.writeAtracContext(atID, id, create);
        return id.context!.low;
    }

    private writeAtracContext(atID: number, id: AtracID, initializeState: boolean) {
        const memory = this.context.memory;
        const base = id.context!.low;
        const info = id.info;
        const output = memory.getPointerStream(base + atracContextInfoOffset, atracContextSize - atracContextInfoOffset)!;
        output.position = 26;
        output.writeInt16(id.codec);
        output.position = 124;
        output.writeInt32(atID);
        if (id.lowLevel) {
            memory.writeInt32(base + 8, id.codecError);
            output.position = 23;
            output.writeUInt8(info.atracChannels).writeInt16(info.atracBytesPerFrame);
            if (initializeState) memory.writeInt8(base + atracContextStateOffset, AtracBufferState.LowLevel);
            return;
        }
        if (!id.dataMem) {
            if (initializeState) memory.writeInt8(base + atracContextStateOffset, AtracBufferState.NoData);
            return;
        }
        const firstValidSample = id.firstValidSample;
        const loop = info.loops[0];
        memory.writeInt32(base + 8, id.codecError);
        output.position = 0;
        output.writeInt32(firstValidSample + id.currentFrame).writeInt32(firstValidSample + info.atracEndSample);
        output.writeInt32(loop ? firstValidSample + loop.startSample : 0).writeInt32(loop ? firstValidSample + loop.endSample : 0);
        output.writeInt32(firstValidSample).writeUInt8(id.pendingPreroll);
        output.skip(1);
        output.writeUInt8(id.streamBuffer).writeUInt8(info.atracChannels).writeInt16(info.atracBytesPerFrame).writeInt16(id.codec);
        output.writeInt32(info.inputFileDataOffset).writeInt32(info.inputFileDataOffset + id.fileReadOffset);
        output.writeInt32(info.inputFileDataOffset + info.inputDataSize).writeInt32(info.loopNum);
        output.writeInt32(id.streamed ? id.byteAvailable : id.endAddr);
        output.writeInt32(id.streamed ? id.guestReadOffset : info.inputFileDataOffset);
        output.writeInt32(id.readingSecondBuffer ? id.fileReadOffset - id.loopEndOffset : 0);
        output.writeInt32(id.guestBuffer).writeInt32(id.secondBufferAddress);
        output.writeInt32(id.guestCapacity).writeInt32(id.secondBufferCapacity);
        if (initializeState) {
            memory.writeInt8(base + atracContextStateOffset, id.bufferState);
        }
    }

    private getBufferState(id: AtracID): AtracBufferState {
        return id.context ? this.context.memory.readUInt8(id.context.low + atracContextStateOffset) : id.bufferState;
    }

    private validateManagedTrack(atID: number) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(atID);
        const state = this.getBufferState(atrac);
        if (state === AtracBufferState.LowLevel) return SceKernelErrors.ATRAC_ERROR_IS_LOW_LEVEL;
        if (!atrac.dataMem || state === AtracBufferState.NoData) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (state === AtracBufferState.Sas) return SceKernelErrors.ATRAC_ERROR_IS_FOR_SCESAS;
        return 0;
    }

    @nativeFunction(0xECA32A99, 150)
    @I32 sceAtracIsSecondBufferNeeded(@I32 atID: number) {
        const error = this.validateManagedTrack(atID);
        if (error) return error;
        return Number(this.getBufferState(this.getAtrac(atID)) === AtracBufferState.StreamingLoopWithTrailer);
    }

    @nativeFunction(0x83E85EA0, 150)
    @U32 sceAtracGetSecondBufferInfo(@I32 atID: number, @PTR position: Stream, @PTR size: Stream) {
        const needed = this.sceAtracIsSecondBufferNeeded(atID);
        if (needed !== 0 && needed !== 1) return needed;
        if (!position || position.available < 4 || !size || size.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        const id = this.getAtrac(atID);
        position.writeInt32(needed ? id.info.inputFileDataOffset + id.loopEndOffset : 0);
        size.writeInt32(needed ? id.info.inputDataSize - id.loopEndOffset : 0);
        return needed ? 0 : SceKernelErrors.ATRAC_ERROR_SECOND_BUFFER_NOT_NEEDED;
    }

    @nativeFunction(0x83BF7AFD, 150)
    @U32 sceAtracSetSecondBuffer(@I32 atID: number, @U32 address: number, @I32 capacity: number) {
        const needed = this.sceAtracIsSecondBufferNeeded(atID);
        if (needed !== 0 && needed !== 1) return needed;
        const id = this.getAtrac(atID);
        const minimum = Math.min(3 * id.info.atracBytesPerFrame, id.info.inputDataSize - id.loopEndOffset);
        if (capacity < minimum) return SceKernelErrors.ATRAC_ERROR_SIZE_TOO_SMALL;
        if (!needed) return SceKernelErrors.ATRAC_ERROR_SECOND_BUFFER_NOT_NEEDED;
        id.secondBufferAddress = address;
        id.secondBufferCapacity = capacity;
        return 0;
    }

    @nativeFunction(0xA2BBA8BE, 150)
    @U32 sceAtracGetSoundSample(@I32 id: number, @PTR endSamplePtr: Stream, @PTR loopStartSamplePtr: Stream, @PTR loopEndSamplePtr: Stream) {
        const error = this.validateManagedTrack(id);
        if (error) return error;
        const atrac = this.getAtrac(id);
        const loop = atrac.info.loops[0];
        if (endSamplePtr?.available >= 4) endSamplePtr.writeInt32(atrac.info.atracEndSample);
        if (loopStartSamplePtr?.available >= 4) loopStartSamplePtr.writeInt32(loop?.startSample ?? -1);
        if (loopEndSamplePtr?.available >= 4) loopEndSamplePtr.writeInt32(loop?.endSample ?? -1);
        return 0;
    }

    @nativeFunction(0x868120B5, 150)
    @U32 sceAtracSetLoopNum(@I32 id: number, @I32 numberOfLoops: number) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        if (!atrac3.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (!atrac3.info.loops.length) return SceKernelErrors.ATRAC_ERROR_UNSET_PARAM;
        atrac3.info.loopNum = numberOfLoops;
        return 0;
    }
    /**
     * Gets the remaining (not decoded) number of frames
     * Pointer to a integer that receives either -1 if all at3 data is already on memory,
     * or the remaining (not decoded yet) frames at memory if not all at3 data is on memory
     * @return Less than 0 on error, otherwise 0
     */
    @nativeFunction(0x9AE849A7, 150)
    @U32 sceAtracGetRemainFrame(@I32 id: number, @PTR remainFramePtr: Stream) {
        const error = this.validateManagedTrack(id);
        if (error) return error;
        const atrac3 = this.getAtrac(id);
        if (remainFramePtr) remainFramePtr.writeInt32(atrac3.remainingFramesStatus);
        return 0;
    }

    @nativeFunction(0xE23E3A35, 150)
    @U32 sceAtracGetNextDecodePosition(@I32 id: number, @PTR samplePositionPtr: Stream) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        if (atrac3.decodingReachedEnd) return SceKernelErrors.ERROR_ATRAC_ALL_DATA_DECODED;
        if (samplePositionPtr) samplePositionPtr.writeInt32(atrac3.currentFrame);
        return 0;
    }

    @nativeFunction(0x6A8C3CD5, 150)
    @U32 sceAtracDecodeData(
        @I32 idAT: number,
        @PTR samplesAddr: Stream,
        @PTR samplesNbrAddr: Stream,
        @PTR outEndAddr: Stream,
        @PTR remainFramesAddr: Stream,
        @THREAD thread: Thread
    ) {
        if (!this.hasById(idAT)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const id = this.getAtrac(idAT);
        if (!id.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        const firstFrame = id.currentFrame === 0;

        const prerollError = this.decodePreroll(id);
        if (prerollError) {
            if (samplesNbrAddr?.available >= 4) samplesNbrAddr.writeInt32(0);
            return prerollError;
        }

        const samples = id.getNumberOfSamplesInNextFrame();
        const frameSamples = this.getMaxSamples(id.codec);
        if (samples === 0) {
            this.writeDecodeResult(samplesNbrAddr, outEndAddr, remainFramesAddr, 0, true, id.remainingFramesStatus);
            return SceKernelErrors.ATRAC_ERROR_ALL_DATA_DECODED;
        }
        if (id.remainFrames === 0) {
            this.writeDecodeResult(samplesNbrAddr, outEndAddr, remainFramesAddr, 0, false, 0);
            return SceKernelErrors.ATRAC_ERROR_BUFFER_IS_EMPTY;
        }
        const bytes = samples * id.sampleBytes;
        const direct = id.skipSamples === 0 && samples === frameSamples && samplesAddr?.available >= bytes;
        const pcm = direct ? samplesAddr : Stream.fromSize(frameSamples * id.sampleBytes);
        const decoded = this.decodeFrame(id, pcm);
        if (decoded < 0) {
            id.codecError = 0x20b;
            if (samplesNbrAddr?.available >= 4) samplesNbrAddr.writeInt32(0);
            if (outEndAddr?.available >= 4) outEndAddr.writeInt32(0);
            return SceKernelErrors.ATRAC_ERROR_API_FAIL;
        }
        if (!direct && samplesAddr?.available >= bytes) {
            samplesAddr.writeBytes(pcm.sliceWithLength(id.skipSamples * id.sampleBytes, bytes).readBytes(bytes));
        }
        id.finishFrame(samples);
        id.codecError = 0;
        this.writeDecodeResult(samplesNbrAddr, outEndAddr, remainFramesAddr, samples,
            id.getNumberOfSamplesInNextFrame() === 0, id.remainingFramesStatus);
        const monoAtrac3 = id.atrac3Decoder?.mode === Atrac3Mode.Mono;
        if (firstFrame && monoAtrac3) thread.manager.clock.advanceMicroseconds(155);
        const delay = id.atrac3Decoder ? monoAtrac3 ? (firstFrame ? 530 : 685) :
            970 + Math.floor(id.info.atracBytesPerFrame * 0.44) : firstFrame ? 2800 : 2300;
        return thread.delay(delay, AcceptCallbacks.NO);
    }

    private writeDecodeResult(samplesOut: Stream | null, endOut: Stream | null, framesOut: Stream | null,
        samples: number, ended: boolean, frames: number) {
        if (samplesOut && samplesOut.available >= 4) samplesOut.writeInt32(samples);
        if (endOut && endOut.available >= 4) endOut.writeInt32(Number(ended));
        if (framesOut && framesOut.available >= 4) framesOut.writeInt32(frames);
    }

	@nativeFunction(0x61EB33F5, 150)
    @U32 sceAtracReleaseAtracID(@I32 atID: number) {
		if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(atID);
        if (this.getBufferState(atrac) === AtracBufferState.Sas) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        this.previousSecondBuffers[atID] = {address: atrac.secondBufferAddress, capacity: atrac.secondBufferCapacity};
        atrac.context?.deallocate();
        this.atracIDs[atID] = undefined;
		this.context.threadManager.clock.advanceMicroseconds(22);
		return 0;
	}

	@nativeFunction(0xA554A158, 150)
	@U32 sceAtracGetBitrate(@I32 id: number, @PTR bitratePtr: Stream) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        if (!atrac3.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        const bitRate = atrac3.info.atracBytesPerFrame * 352800 / (this.getMaxSamples(atrac3.codec) * 1000);
        bitratePtr.writeInt32(atrac3.codec === CodecType.PSP_MODE_AT_3_PLUS ? (Math.floor(bitRate) + 8) & ~15 : Math.round(bitRate));
		return 0;
	}

	@nativeFunction(0x31668baa, 150)
	@U32 sceAtracGetChannel(@I32 id: number, @PTR channelsPtr: Stream) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        channelsPtr.writeInt32(atrac3.info.atracChannels);
		return 0;
	}

	@nativeFunction(0xD6A5F2F7, 150)
	@U32 sceAtracGetMaxSample(@I32 id: number, @PTR maxNumberOfSamplesPtr: Stream) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        maxNumberOfSamplesPtr.writeInt32(this.getMaxSamples(atrac3.codec));
		return 0;
	}

	@nativeFunction(0x36FAABFB, 150)
	@U32 sceAtracGetNextSample(@I32 id: number, @PTR numberOfSamplesInNextFramePtr: Stream) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);

        numberOfSamplesInNextFramePtr.writeInt32(atrac3.getNumberOfSamplesInNextFrame());
		return 0;
	}

	@nativeFunction(0x780F88D1, 150)
	@U32 sceAtracGetAtracID(@I32 codecType: CodecType) {
		if (codecType != CodecType.PSP_MODE_AT_3 && codecType != CodecType.PSP_MODE_AT_3_PLUS) {
			return SceKernelErrors.ATRAC_ERROR_INVALID_CODECTYPE;
		}
		const id = this.codecSlots.findIndex((codec, index) => codec === codecType && !this.atracIDs[index]);
		if (id < 0) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac = new AtracID(codecType);
        const previous = this.previousSecondBuffers[id];
        if (previous) {
            atrac.secondBufferAddress = previous.address;
            atrac.secondBufferCapacity = previous.capacity;
        }
		this.atracIDs[id] = atrac;
		this.context.threadManager.clock.advanceMicroseconds(23);
		return id;
	}

	hasById(id: number) {
        return this.atracIDs[id] !== undefined;
    }
	
	@nativeFunction(0x7DB31251, 150)
	@U32 sceAtracAddStreamData(@I32 id: number, @U32 bytesToAdd: number) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(id);
        if (atrac.lowLevel) return SceKernelErrors.ATRAC_ERROR_IS_LOW_LEVEL;
        if (!atrac.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (!atrac.streamed && atrac.endAddr >= atrac.info.inputDataSize) return SceKernelErrors.ATRAC_ERROR_ALL_DATA_LOADED;
        if (bytesToAdd === 0) return 0;

        const {bufferOffset, writable} = atrac.getStreamDataInfo();
        if (bytesToAdd > writable) return SceKernelErrors.ATRAC_ERROR_ADD_DATA_IS_TOO_BIG;
        const memory = this.context.memory;
        const address = atrac.guestBuffer + bufferOffset;
        if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < bytesToAdd) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        atrac.endAddr += bytesToAdd;
        atrac.includeSecondBuffer();
        if (atrac.context && !atrac.streamed && atrac.endAddr >= atrac.info.inputDataSize) {
            memory.writeInt8(atrac.context.low + atracContextStateOffset, AtracBufferState.Loaded);
        }
		return 0;
	}

	@nativeFunction(0x5D268707, 150)
	@U32 sceAtracGetStreamDataInfo(
	    @I32 id: number,
        @PTR writePointerPointer: Stream | null,
        @PTR availableBytesPtr: Stream | null,
        @PTR readOffsetPtr: Stream | null
    ) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(id);
        if (atrac.lowLevel) return SceKernelErrors.ATRAC_ERROR_IS_LOW_LEVEL;
        if (!atrac.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        const {bufferOffset, writable, fileOffset} = atrac.getStreamDataInfo();
        if (writePointerPointer && writePointerPointer.available >= 4) {
            writePointerPointer.writeUInt32(atrac.guestBuffer + bufferOffset);
        }
        if (availableBytesPtr && availableBytesPtr.available >= 4) availableBytesPtr.writeInt32(writable);
        if (readOffsetPtr && readOffsetPtr.available >= 4) readOffsetPtr.writeUInt32(fileOffset);
		return 0;
	}

    @nativeFunction(0xCA3CA3D2, 150)
    @nativeFunction(0x2DD3E298, 150)
    @U32 sceAtracGetBufferInfoForResetting(@I32 atID: number, @I32 sample: number, @PTR output: Stream, @THREAD thread: Thread) {
        const error = this.validateManagedTrack(atID);
        if (error) return error;
        const id = this.getAtrac(atID);
        const reset = this.getResetBufferInfo(id, sample);
        if (typeof reset === 'number') return reset;
        if (!output || output.available < 32) return SceKernelErrors.ERROR_INVALID_POINTER;
        output.writeInt32(reset.writeAddress).writeInt32(reset.writable).writeInt32(reset.required).writeInt32(reset.fileOffset);
        output.writeInt32(id.guestBuffer).writeInt32(0).writeInt32(0).writeInt32(0);
        const previousReadAddr = id.readAddr;
        const result = this.decodePreroll(id);
        return previousReadAddr !== id.readAddr ? thread.delay(300, AcceptCallbacks.NO, result) : result;
    }

    @nativeFunction(0x644E5607, 150)
    @U32 sceAtracResetPlayPosition(@I32 atID: number, @I32 sample: number, @U32 firstBytes: number,
        @U32 secondBytes: number, @THREAD thread: Thread) {
        const error = this.validateManagedTrack(atID);
        if (error) return error;
        const id = this.getAtrac(atID);
        const reset = this.getResetBufferInfo(id, sample);
        if (typeof reset === 'number') return reset;
        if (firstBytes < reset.required || firstBytes > reset.writable) return SceKernelErrors.ATRAC_ERROR_BAD_FIRST_RESET_SIZE;
        if (secondBytes !== 0) return SceKernelErrors.ATRAC_ERROR_BAD_SECOND_RESET_SIZE;
        const memory = this.context.memory;
        if (firstBytes && (!memory.isValidAddress(reset.writeAddress) || memory.availableAfterAddress(reset.writeAddress) < firstBytes)) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }

        id.currentFrame = sample;
        id.info.loopNum = 0;
        id.loopByteOffset = 0;
        id.secondPlaybackEnd = reset.secondEnd;
        id.readAddr = reset.readOffset;
        id.skipSamples = reset.skipSamples;
        id.pendingPreroll = reset.preroll;
        id.codecError = 0x20b;
        if (id.streamed) {
            id.startAddr = reset.readOffset;
            id.endAddr = reset.secondEnd && reset.readOffset >= id.loopEndOffset ? reset.secondEnd : reset.readOffset;
            id.guestReadOffset = 0;
            if (firstBytes) {
                const writeOffset = reset.fileOffset - id.info.inputFileDataOffset;
                id.endAddr = writeOffset + firstBytes;
            }
            id.includeSecondBuffer();
        } else if (firstBytes) {
            id.endAddr += firstBytes;
            if (id.context && id.endAddr >= id.info.inputDataSize) {
                memory.writeInt8(id.context.low + atracContextStateOffset, AtracBufferState.Loaded);
            }
        }
        id.resetDecoder();
        const result = this.decodePreroll(id);
        return thread.delay(result ? 200 : 3000, AcceptCallbacks.NO, result);
    }

    private getResetBufferInfo(id: AtracID, sample: number) {
        const state = this.getBufferState(id);
        if (state === AtracBufferState.StreamingLoopWithTrailer && !id.secondBufferCapacity) {
            return SceKernelErrors.ATRAC_ERROR_SECOND_BUFFER_NEEDED;
        }
        const absoluteSample = (sample + id.firstValidSample) >>> 0;
        if (absoluteSample > id.info.atracEndSample + id.firstValidSample) return SceKernelErrors.ATRAC_ERROR_BAD_SAMPLE;
        const frameSize = id.info.atracBytesPerFrame;
        const seek = id.getSeekPoint(absoluteSample);
        const dataOffset = id.info.inputFileDataOffset;
        if (id.streamed) {
            const capacity = Math.floor(id.guestCapacity / frameSize) * frameSize;
            let writeOffset = seek.readOffset;
            let writable = Math.min(capacity, id.info.inputDataSize - writeOffset);
            let required = (seek.preroll + 1) * frameSize;
            let secondEnd = 0;
            if (state === AtracBufferState.StreamingLoopWithTrailer) {
                const secondStart = id.loopEndOffset;
                const secondBytes = Math.floor(id.secondBufferCapacity / frameSize) * frameSize;
                const bufferedEnd = Math.min(id.info.inputDataSize, secondStart + secondBytes);
                if (writeOffset < secondStart) {
                    secondEnd = bufferedEnd;
                    const beforeSecond = secondStart - writeOffset;
                    writable = Math.min(writable, beforeSecond);
                    required = Math.min(required, beforeSecond);
                } else if (writeOffset < bufferedEnd) {
                    secondEnd = bufferedEnd;
                    if (secondStart + id.secondBufferCapacity >= id.info.inputDataSize) {
                        writeOffset = -dataOffset;
                        writable = required = 0;
                    } else {
                        required = Math.max(0, writeOffset + required - bufferedEnd);
                        writeOffset = bufferedEnd;
                        writable = Math.min(capacity, id.info.inputDataSize - writeOffset);
                    }
                }
            }
            return {writeAddress: id.guestBuffer, writable, required, fileOffset: dataOffset + writeOffset, secondEnd, ...seek};
        }
        if (state === AtracBufferState.Halfway) {
            const fileOffset = dataOffset + id.endAddr;
            const frameEnd = absoluteSample - seek.skipSamples + id.frameSamples;
            return {writeAddress: id.guestBuffer + fileOffset, writable: id.info.inputDataSize - id.endAddr,
                required: Math.max(0, frameEnd / id.frameSamples * frameSize - id.endAddr), fileOffset, secondEnd: 0, ...seek};
        }
        return {writeAddress: id.guestBuffer, writable: 0, required: 0, fileOffset: 0, secondEnd: 0, ...seek};
    }

    private decodeFrame(id: AtracID, output: Stream) {
        const bytes = id.info.atracBytesPerFrame;
        let data = id.dataMem, readOffset = id.readAddr;
        if (id.readingSecondBuffer) {
            const memory = this.context.memory;
            const offset = id.fileReadOffset - id.loopEndOffset;
            if (offset + bytes > id.secondBufferCapacity) return -1;
            const address = id.secondBufferAddress + offset;
            if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < bytes) return -1;
            data = new Uint8ArrayMem(memory.getPointerU8Array(address, bytes));
            readOffset = 0;
        } else if (id.streamed) {
            // The ring wraps at the last complete packet, independently of the logical file position.
            readOffset = id.guestReadOffset;
            if (readOffset < 0 || readOffset + bytes > id.guestCapacity) return -1;
            // Older save states stored a detached copy of the ring alongside dataMem.
            if (id.data) {
                id.data = undefined;
                id.dataMem = data = new Uint8ArrayMem(this.context.memory.getPointerU8Array(id.guestBuffer, id.guestCapacity));
            }
        }
        return this.decodePacket(id, data, readOffset, output);
    }

    private decodePacket(id: AtracID, data: IMemory, readOffset: number, output: Stream) {
        const bytes = id.info.atracBytesPerFrame;
        if (!id.atrac3Decoder) return id.decoder.decode(data, readOffset, bytes, output);
        const frame = new Uint8Array(bytes);
        for (let offset = 0; offset < bytes; offset++) frame[offset] = data.read8(readOffset + offset);
        const size = id.frameSamples * id.sampleBytes;
        const pcm = output.slice().readBytes(size);
        const error = id.atrac3Decoder.decode(frame, new DataView(pcm.buffer, pcm.byteOffset, pcm.length), id.outputChannels);
        if (error) return -1;
        output.skip(size);
        return bytes;
    }

    @nativeFunction(0x1575D64B, 620)
    @U32 sceAtracLowLevelInitDecoder(@I32 atID: number, @PTR params: Stream | null) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        if (!params || params.available < 12) return SceKernelErrors.ERROR_INVALID_POINTER;
        const channels = params.readUInt32(), output = params.readUInt32(), bytes = params.readUInt32();
        if ((channels !== 1 && channels !== 2) || (output !== 1 && output !== 2) || !bytes || bytes > 8192) {
            return SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS;
        }
        const old = this.getAtrac(atID);
        const id = new AtracID(old.codec);
        id.info.atracChannels = channels;
        id.info.atracBytesPerFrame = bytes;
        if (old.codec === CodecType.PSP_MODE_AT_3) {
            // Without a RIFF header the channel count distinguishes the two 192-byte layouts.
            id.info.atracCodingMode = Number(channels === 2 && bytes === 192);
            const mode = atrac3Mode(id.info);
            if (mode === undefined || (mode === Atrac3Mode.Mono) !== (channels === 1)) {
                return SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS;
            }
        }
        id.lowLevel = true;
        id.monoOutput = output === 1;
        id.resetDecoder();
        id.context = old.context;
        this.atracIDs[atID] = id;
        if (id.context) {
            this.context.memory.memset(id.context.low + atracContextInfoOffset, 0, atracContextSize - atracContextInfoOffset);
            this.writeAtracContext(atID, id, true);
        }
        return 0;
    }

    @nativeFunction(0x0C116E1B, 620)
    @U32 sceAtracLowLevelDecode(@I32 atID: number, @U32 source: number, @PTR consumed: Stream | null,
        @PTR samples: Stream | null, @PTR written: Stream | null, @THREAD thread: Thread) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const id = this.getAtrac(atID);
        if (!id.lowLevel) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        const memory = this.context.memory;
        const bytes = id.info.atracBytesPerFrame;
        const pcmBytes = id.frameSamples * id.sampleBytes;
        if (!memory.isValidAddress(source) || memory.availableAfterAddress(source) < bytes ||
            !consumed || consumed.available < 4 || !written || written.available < 4 ||
            !samples || samples.available < pcmBytes) return SceKernelErrors.ERROR_INVALID_POINTER;

        // The caller supplies exactly one packet. Keep the synthesis history across
        // calls, but never retain the input buffer or trim a file's encoder delay.
        const packet = new Uint8ArrayMem(memory.getPointerU8Array(source, bytes));
        const pcm = samples.sliceWithLength(0, pcmBytes);
        const result = this.decodePacket(id, packet, 0, pcm);
        id.codecError = result < 0 ? 0x20b : 0;
        consumed.writeInt32(result > 0 ? bytes : 0);
        written.writeInt32(result > 0 ? pcm.position : 0);
        if (result < 0) return SceKernelErrors.ATRAC_ERROR_API_FAIL;
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return 0;
        const delay = id.atrac3Decoder ? id.info.atracChannels === 1 ? 685 : 970 + Math.floor(bytes * 0.44) :
            id.info.atracChannels === 1 ? 1500 + Math.floor(bytes * 0.84) : 1815 + Math.floor(bytes * 1.58);
        return thread.delay(delay, AcceptCallbacks.NO);
    }

    private decodePreroll(id: AtracID) {
        if (!id.pendingPreroll) return 0;
        if (id.fileReadOffset < 0) return SceKernelErrors.ATRAC_ERROR_API_FAIL;
        const output = Stream.fromSize(id.frameSamples * id.sampleBytes);
        while (id.pendingPreroll > 0 && id.remainFrames > 0) {
            output.position = 0;
            if (this.decodeFrame(id, output) < 0) {
                return SceKernelErrors.ATRAC_ERROR_API_FAIL;
            }
            id.moveNext();
            id.pendingPreroll--;
            id.codecError = 0;
        }
        return 0;
    }

    @nativeFunction(0xE88F759B, 150)
    @U32 sceAtracGetInternalErrorInfo(@I32 id: number, @PTR errorResultPtr: Stream) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(id);
        if (this.getBufferState(atrac) === AtracBufferState.NoData) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (errorResultPtr?.available >= 4) errorResultPtr.writeInt32(atrac.codecError);
        return 0;
    }

    @nativeFunction(0xFAA4F89B, 150)
    @U32 sceAtracGetLoopStatus(@I32 id: number, @PTR count: Stream, @PTR status: Stream) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(id);
        if (!atrac.dataMem || this.getBufferState(atrac) === AtracBufferState.NoData) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        const loop = atrac.info.loops[0];
        if (count?.available >= 4) count.writeInt32(atrac.info.loopNum);
        if (status?.available >= 4) status.writeInt32(Number(!!loop && (atrac.info.loopNum !== 0 || atrac.currentFrame <= loop.endSample)));
        return 0;
    }

    @nativeFunction(0xB3B5D042, 250)
    @U32 sceAtracGetOutputChannel(@I32 id: number, @PTR outputChannelPtr: Stream) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const atrac = this.getAtrac(id);
        if (this.getBufferState(atrac) === AtracBufferState.NoData) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (outputChannelPtr?.available >= 4) outputChannelPtr.writeInt32(atrac.outputChannels);
        return 0;
    }
}

class Uint8ArrayMem implements IMemory {
    constructor(public data: Uint8Array) {
    }

    read8(addr: Int): Int {
        return this.data[addr % this.data.length];
    }
}

class AtracID {
    constructor(readonly codec: CodecType) {
    }

    decoder = new Atrac3plusDecoder()
    atrac3Decoder?: Atrac3Decoder;
    context?: MemoryPartition;
    info = new AtracFileInfo()
    atracCurrentSample: Int = 0
    get atracEndSample(): Int { return this.info.atracEndSample }
    secondBufferAddress = 0;
    secondBufferCapacity = 0;
    secondPlaybackEnd = 0;
    data?: Uint8Array;
    // @ts-ignore
    dataMem: IMemory
    startAddr: Int = 0
    readAddr: Int = 0
    endAddr: Int = 0
    currentFrame = 0
    skipSamples = 0;
    pendingPreroll = 0;
    codecError = 0;
    // Streaming buffers keep increasing their cursors while the source file returns to the loop start.
    loopByteOffset = 0;
    guestBuffer = 0;
    guestCapacity = 0;
    guestReadOffset = 0;
    streamed = false;
    monoOutput = false;
    lowLevel = false;

    get outputChannels() { return this.monoOutput ? 1 : 2; }
    get sampleBytes() { return this.outputChannels * 2; }

    resetDecoder() {
        if (this.codec === CodecType.PSP_MODE_AT_3) {
            this.atrac3Decoder = new Atrac3Decoder(this.info.atracBytesPerFrame, atrac3Mode(this.info)!);
        } else {
            this.decoder.init(this.info.atracBytesPerFrame, this.info.atracChannels, this.outputChannels, 0);
        }
    }

    get frameSamples() { return this.getMaxSamples(this.codec); }
    get decoderDelay() { return decoderDelay(this.codec); }
    get firstValidSample() { return Math.max(0, this.info.atracSampleOffset + this.decoderDelay); }
    get fileReadOffset() { return this.readAddr - this.loopByteOffset; }
    get loopEndOffset() {
        const loop = this.info.loops[0];
        const end = loop ? this.firstValidSample + loop.endSample : 0;
        return Math.min(this.info.inputDataSize, (Math.floor(end / this.frameSamples) + 1) * this.info.atracBytesPerFrame);
    }
    get readingSecondBuffer() { return this.fileReadOffset < this.secondPlaybackEnd && this.fileReadOffset >= this.loopEndOffset; }
    get streamBuffer() {
        if (this.readingSecondBuffer) return 1;
        return this.secondPlaybackEnd && this.fileReadOffset === this.secondPlaybackEnd ? 2 : 0;
    }

    includeSecondBuffer() {
        if (this.secondPlaybackEnd && this.endAddr - this.loopByteOffset === this.loopEndOffset) {
            this.endAddr = this.loopByteOffset + this.secondPlaybackEnd;
        }
    }

    get bufferState() {
        if (this.lowLevel) return AtracBufferState.LowLevel;
        if (!this.dataMem) return AtracBufferState.NoData;
        if (!this.streamed) return this.endAddr < this.info.inputDataSize ? AtracBufferState.Halfway : AtracBufferState.Loaded;
        const loop = this.info.loops[0];
        if (!loop) return AtracBufferState.Streaming;
        return loop.endSample >= this.info.atracEndSample ? AtracBufferState.StreamingLoop : AtracBufferState.StreamingLoopWithTrailer;
    }

    get byteLength(): Int { return this.endAddr - this.startAddr }
    get byteOffset(): Int { return this.readAddr - this.startAddr }
    get byteAvailable(): Int { return this.byteLength - this.byteOffset }
    get remainFrames(): Int {
        return Math.floor(this.byteAvailable / this.info.atracBytesPerFrame)
    }

    get remainingFramesStatus() {
        if (this.cyclicStream) return this.loopStreamRemainingFrames();
        const fullyBuffered = this.endAddr - this.loopByteOffset >= this.info.inputDataSize;
        if (!fullyBuffered) return Math.max(0, this.remainFrames - this.pendingPreroll);
        if (!this.streamed) return Atrac3plusConstants.PSP_ATRAC_ALLDATA_IS_ON_MEMORY;
        return this.bufferState === AtracBufferState.StreamingLoop ? Atrac3plusConstants.PSP_ATRAC_LOOP_STREAM_DATA_IS_ON_MEMORY :
            Atrac3plusConstants.PSP_ATRAC_NONLOOP_STREAM_DATA_IS_ON_MEMORY;
    }

    get decodingReachedEnd() {
        return this.info.inputDataSize - this.fileReadOffset < this.info.atracBytesPerFrame;
    }

    getStreamDataInfo() {
        const loopEnd = this.loopEndOffset;
        let dataOffset = this.endAddr - this.loopByteOffset;
        const writeLimit = this.cyclicStream || (this.secondPlaybackEnd && dataOffset < loopEnd) ? loopEnd : this.info.inputDataSize;
        if (this.cyclicStream && dataOffset >= loopEnd) {
            const loopStart = this.loopStartSeek.readOffset;
            dataOffset = loopStart + (dataOffset - loopEnd) % (loopEnd - loopStart);
        }
        const remaining = writeLimit - dataOffset;
        if (remaining <= 0) return {bufferOffset: 0, writable: 0, fileOffset: 0};
        const fileOffset = this.info.inputFileDataOffset + dataOffset;
        if (!this.streamed) return {bufferOffset: fileOffset, writable: remaining, fileOffset};

        // The circular buffer wraps at the last complete frame that fits after its read cursor.
        const frameSize = this.info.atracBytesPerFrame;
        const secondBytes = this.secondPlaybackEnd ? Math.max(0, Math.min(this.endAddr - this.loopByteOffset, this.secondPlaybackEnd) -
            Math.max(this.fileReadOffset, loopEnd)) : 0;
        const primaryBytes = this.byteAvailable - secondBytes;
        const guestOffset = this.readingSecondBuffer ? 0 : this.guestReadOffset;
        const end = guestOffset + Math.floor((this.guestCapacity - guestOffset) / frameSize) * frameSize;
        const next = guestOffset + primaryBytes;
        const offset = next >= end ? next - end : next;
        const space = next >= end ? end - primaryBytes : end - next;
        const free = Math.min(this.guestCapacity, this.info.inputDataSize) - primaryBytes;
        return {bufferOffset: offset, writable: Math.max(0, Math.min(remaining, space, free)), fileOffset};
    }

    getNumberOfSamplesInNextFrame() {
        if (this.decodingReachedEnd) return 0;
        const size = this.frameSamples - this.skipSamples;
        const endSample = this.info.atracEndSample;
        if (endSample < 0) return size;
        return Math.max(0, Math.min(size, endSample - this.currentFrame + 1));
    }

    private get playbackLoop() {
        const loop = this.info.loops[0];
        if (this.info.loopNum && loop && loop.startSample <= loop.endSample && this.currentFrame <= loop.endSample &&
            (!this.streamed || this.cyclicStream)) return loop;
        return undefined;
    }

    private get cyclicStream() {
        const state = this.bufferState;
        return (state === AtracBufferState.StreamingLoop ||
            (state === AtracBufferState.StreamingLoopWithTrailer && this.currentFrame <= this.info.loops[0].endSample)) &&
            this.loopEndOffset > this.loopStartSeek.readOffset;
    }

    private get loopStartSeek() { return this.getSeekPoint(this.firstValidSample + this.info.loops[0].startSample); }

    private loopStreamRemainingFrames() {
        const frameSize = this.info.atracBytesPerFrame;
        const loopEnd = this.loopEndOffset;
        const beyondLoop = this.endAddr - this.loopByteOffset - loopEnd;
        if (beyondLoop < 0) return Math.max(0, this.remainFrames - this.pendingPreroll);

        const loopStart = this.loopStartSeek;
        const loopBytes = loopEnd - loopStart.readOffset;
        const readyLoops = Math.floor(beyondLoop / loopBytes);
        if (this.info.loopNum >= 0 && readyLoops >= this.info.loopNum) {
            return Atrac3plusConstants.PSP_ATRAC_LOOP_STREAM_DATA_IS_ON_MEMORY;
        }
        const readyFrames = Math.floor((loopEnd - this.fileReadOffset) / frameSize);
        const repeatFrames = readyLoops * (loopBytes / frameSize - loopStart.preroll);
        const trailingFrames = Math.max(0, Math.floor((beyondLoop % loopBytes) / frameSize) - loopStart.preroll);
        return Math.max(0, readyFrames + repeatFrames + trailingFrames - this.pendingPreroll);
    }

    getSeekPoint(absoluteSample: number) {
        const frame = Math.floor(absoluteSample / this.frameSamples);
        const skipSamples = absoluteSample % this.frameSamples;
        const preroll = skipSamples < this.decoderDelay ? 2 : 1;
        const readOffset = (frame - (frame === 1 ? 1 : preroll)) * this.info.atracBytesPerFrame;
        return {readOffset, preroll, skipSamples};
    }

    finishFrame(samples: number) {
        const loop = this.playbackLoop;
        this.moveNext();
        this.currentFrame += samples;
        this.skipSamples = 0;
        if (!loop) {
            if (this.bufferState === AtracBufferState.StreamingLoopWithTrailer && this.currentFrame > this.info.loops[0].endSample &&
                this.fileReadOffset >= this.loopEndOffset && !this.secondPlaybackEnd) {
                const bytes = Math.floor(this.secondBufferCapacity / this.info.atracBytesPerFrame) * this.info.atracBytesPerFrame;
                this.secondPlaybackEnd = Math.min(this.info.inputDataSize, this.loopEndOffset + bytes);
                this.endAddr = this.loopByteOffset + this.secondPlaybackEnd;
            }
            return;
        }
        if (this.currentFrame <= loop.endSample) return;

        const seek = this.getSeekPoint(this.firstValidSample + loop.startSample);
        if (this.streamed) this.loopByteOffset = this.readAddr - seek.readOffset;
        else this.readAddr = seek.readOffset;
        this.currentFrame = loop.startSample;
        this.skipSamples = seek.skipSamples;
        this.pendingPreroll = seek.preroll;
        if (this.info.loopNum > 0) this.info.loopNum--;
    }

    getMaxSamples(codecType: CodecType) {
        switch (codecType) {
            case Atrac3plusConstants.PSP_CODEC_AT3: return 1024
            case Atrac3plusConstants.PSP_CODEC_AT3PLUS: return Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES
            default: return 0
        }
    }

    moveNext() {
        const frameBytes = this.info.atracBytesPerFrame;
        const second = this.readingSecondBuffer;
        this.readAddr += frameBytes;
        if (second) {
            if (!this.readingSecondBuffer) this.guestReadOffset = 0;
            return;
        }
        const next = this.guestReadOffset + frameBytes;
        this.guestReadOffset = this.streamed && next + frameBytes > this.guestCapacity ? 0 : next;
    }
}

registerStateTypes('hle.atrac', {AtracID, Uint8ArrayMem});
