import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {AcceptCallbacks, logger} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Atrac3PlusUtil, AtracFileInfo} from "../../me/atrac3plus/Atrac3PlusUtil";
import {Atrac3plusDecoder} from "../../me/atrac3plus/Atrac3plusDecoder";
import {Atrac3plusConstants, CodecType} from "../../me/atrac3plus/Atrac3plusConstants";
import {IMemory} from "../../me/MeUtils";
import {Thread} from "../manager/thread";

type Int = number

export class sceAtrac3plus {
	constructor(private context: EmulatorContext) { }

    getMaxSamples(codecType: CodecType) {
        switch (codecType) {
            case Atrac3plusConstants.PSP_CODEC_AT3: return 1024
            case Atrac3plusConstants.PSP_CODEC_AT3PLUS: return Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES
            default: return 0
        }
    }

    private readonly atracIDs: Array<AtracID | undefined> = new Array(6).fill(undefined);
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
        if (this.atracIDs.some(id => id !== undefined)) return SceKernelErrors.ERROR_BUSY;
        if (!this.initialized && thread.state.insideInterrupt && (at3 > 0 || at3plus > 0)) return 0x807F00FD;
        this.codecSlots = this.makeSlots(at3, at3plus);
        const closing = at3 === 0 && at3plus === 0;
        const opening = !this.initialized && this.codecSlots.length > 0;
        this.initialized = !closing;
        const result = Math.max(0, at3) + 2 * Math.max(0, at3plus) > 6 ? SceKernelErrors.ERROR_OUT_OF_MEMORY : 0;
        if ((closing || opening) && !thread.state.insideInterrupt && thread.state.IC && thread.manager.dispatchEnabled) {
            return thread.delay(closing ? 200 : 400, AcceptCallbacks.NO, result);
        }
        return result;
    }

    @nativeFunction(0x7A20E7AF, 150)
	@U32 sceAtracSetDataAndGetID(@U32 dataPtr: number, @I32 bufferSize: number) {
        const track = this.readTrack(dataPtr, bufferSize);
        if (typeof track === "number") return track;
        const id = this.sceAtracGetAtracID(track.codec);
        if (!this.hasById(id)) return id;
        this.setTrack(this.getAtrac(id), track.info, track.data);
        return id;
	}

    @nativeFunction(0x0E2A73AB, 150)
    @U32 sceAtracSetData(@I32 atID: number, @U32 dataPtr: number, @I32 bufferSize: number) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        const id = this.getAtrac(atID);
        const track = this.readTrack(dataPtr, bufferSize);
        if (typeof track === "number") return track;
        if (track.codec !== id.codec) return 0x80630007;
        this.setTrack(id, track.info, track.data);
        return 0;
    }

    private readTrack(address: number, size: number) {
        const memory = this.context.memory;
        if (size >= 0 && size < 12) return Atrac3plusConstants.ERROR_ATRAC_INVALID_SIZE;
        if (!memory.isValidAddress(address)) return Atrac3plusConstants.ERROR_ATRAC_UNKNOWN_FORMAT;
        const available = memory.availableAfterAddress(address);
        const length = size < 0 ? available : Math.min(size, available);
        const stream = memory.getPointerStream(address, length)!;
        const info = new AtracFileInfo();
        const codec = Atrac3PlusUtil.analyzeRiffFile(stream.clone(), 0, length, info);
        if (codec < 0) return codec;
        const offset = info.inputFileDataOffset;
        const stored = Math.max(0, Math.min(info.inputDataSize, length - offset));
        const data = stream.sliceWithLength(offset, stored).readBytesCloned(stored);
        return {codec: codec as CodecType, info, data};
    }

    private setTrack(id: AtracID, info: AtracFileInfo, data: Uint8Array) {
        id.info = info;
        id.data = data;
        id.dataMem = new Uint8ArrayMem(data);
        id.startAddr = id.readAddr = id.currentFrame = 0;
        id.endAddr = data.length;
        id.decoder.init(info.atracBytesPerFrame, info.atracChannels, 2, 0);
        const samples = this.getMaxSamples(id.codec);
        const delay = id.codec === CodecType.PSP_MODE_AT_3_PLUS ? 368 : 69;
        const firstSample = Math.max(0, info.atracSampleOffset + delay);
        id.skipSamples = firstSample % samples;
        if (id.codec === CodecType.PSP_MODE_AT_3_PLUS && info.atracBytesPerFrame > 0) {
            const preroll = Math.min(Math.floor(firstSample / samples), Math.floor(data.length / info.atracBytesPerFrame));
            const output = Stream.fromSize(samples * 4);
            for (let frame = 0; frame < preroll; frame++) {
                output.position = 0;
                if (id.decoder.decode(id.dataMem, id.readAddr, info.atracBytesPerFrame, output) < 0) break;
                id.moveNext();
            }
        }
    }

    getAtrac(id: Int) { return this.atracIDs[id]!; }

    @nativeFunction(0x83E85EA0, 150)
    @U32 sceAtracGetSecondBufferInfo(@I32 atID: number, @PTR puiPosition: Stream, @PTR puiDataByte: Stream) {
        if (!this.hasById(atID)) return SceKernelErrors.ATRAC_ERROR_BAD_ATRACID;
        logger.error(`sceAtracGetSecondBufferInfo Not implemented (${atID}, ${puiPosition}, ${puiDataByte})`)
        const id = this.getAtrac(atID)
        if (!id.isSecondBufferNeeded) {
            puiPosition.writeInt32(0)
            puiDataByte.writeInt32(0)
            return SceKernelErrors.ERROR_ATRAC_SECOND_BUFFER_NOT_NEEDED
        } else {
            puiPosition.writeInt32(id.secondBufferReadPosition)
            puiDataByte.writeInt32(id.secondBufferSize)
            return 0
        }
    }

    @nativeFunction(0x83BF7AFD, 150)
    @U32 sceAtracSetSecondBuffer(@I32 id: number, @PTR pucSecondBufferAddr: Stream, @U32 uiSecondBufferByte: number) {
        //throw (new Error("Not implemented sceAtracSetSecondBuffer"));
        return 0;
    }

    @nativeFunction(0xA2BBA8BE, 150)
    @U32 sceAtracGetSoundSample(@I32 id: number, @PTR endSamplePtr: Stream, @PTR loopStartSamplePtr: Stream, @PTR loopEndSamplePtr: Stream) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        const hasLoops = (atrac3.info.loops != null) && (atrac3.info.loops.length > 0);
        if (endSamplePtr) endSamplePtr.writeInt32(atrac3.info.atracEndSample)
        //if (loopStartSamplePtr) loopStartSamplePtr.writeInt32(hasLoops ? atrac3.LoopInfoList[0].StartSample : -1);
        if (loopStartSamplePtr) loopStartSamplePtr.writeInt32(-1);
        //if (loopEndSamplePtr) *LoopEndSamplePointer = hasLoops ? atrac3.LoopInfoList[0].EndSample : -1;
        if (loopEndSamplePtr) loopEndSamplePtr.writeInt32(-1);
        return 0;
    }

    @nativeFunction(0x868120B5, 150)
    @U32 sceAtracSetLoopNum(@I32 id: number, @I32 numberOfLoops: number) {
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        if (!atrac3.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
        if (!atrac3.info.loops.length) return SceKernelErrors.ATRAC_ERROR_UNSET_PARAM;
        atrac3.info.numLoops = numberOfLoops;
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
        if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        if (!atrac3.dataMem) return SceKernelErrors.ATRAC_ERROR_NO_DATA;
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
        if (id.isSecondBufferNeeded && !id.isSecondBufferSet) return SceKernelErrors.ERROR_ATRAC_SECOND_BUFFER_NEEDED;

        const samples = id.getNumberOfSamplesInNextFrame();
        const frameSamples = this.getMaxSamples(id.codec);
        if (samples === 0) {
            this.writeDecodeResult(samplesNbrAddr, outEndAddr, remainFramesAddr, 0, true, id.remainingFramesStatus);
            return SceKernelErrors.ATRAC_ERROR_ALL_DATA_DECODED;
        }
        if (id.codec !== CodecType.PSP_MODE_AT_3_PLUS) return SceKernelErrors.ATRAC_ERROR_API_FAIL;
        const direct = id.skipSamples === 0 && samples === frameSamples && samplesAddr?.available >= samples * 4;
        const pcm = direct ? samplesAddr : Stream.fromSize(frameSamples * 4);
        const decoded = id.decoder.decode(id.dataMem, id.readAddr, id.info.atracBytesPerFrame, pcm);
        if (decoded < 0) return SceKernelErrors.ATRAC_ERROR_API_FAIL;
        if (!direct && samplesAddr?.available >= samples * 4) {
            samplesAddr.writeBytes(pcm.sliceWithLength(id.skipSamples * 4, samples * 4).readBytes(samples * 4));
        }
        id.moveNext();
        id.currentFrame += samples;
        id.skipSamples = 0;
        this.writeDecodeResult(samplesNbrAddr, outEndAddr, remainFramesAddr, samples,
            id.getNumberOfSamplesInNextFrame() === 0, id.remainingFramesStatus);
        return thread.delay(2300, AcceptCallbacks.NO);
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
        this.atracIDs[atID] = undefined;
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
		this.atracIDs[id] = new AtracID(codecType);
		return id;
	}

	hasById(id: number) {
        return this.atracIDs[id] !== undefined;
    }
	
	@nativeFunction(0x7DB31251, 150)
	@U32 sceAtracAddStreamData(@I32 id: number, @I32 bytesToAdd: number) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        //console.warn("Not implemented sceAtracAddStreamData", id, bytesToAdd, atrac3);
		//throw (new Error("Not implemented sceAtracAddStreamData"));
		//return -1;
		return 0;
	}

	@nativeFunction(0x5D268707, 150)
	@U32 sceAtracGetStreamDataInfo(
	    @I32 id: number,
        @PTR writePointerPointer: Stream,
        @PTR availableBytesPtr: Stream,
        @PTR readOffsetPtr: Stream
    ) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        writePointerPointer.writeInt32(0);
		availableBytesPtr.writeInt32(0);
		readOffsetPtr.writeInt32(0);
		//WritePointerPointer = Atrac.PrimaryBuffer.Low; // @FIXME!!
		//AvailableBytes = Atrac.PrimaryBuffer.Size;
		//ReadOffset = Atrac.PrimaryBufferReaded;

		//console.warn("Not implemented sceAtracGetStreamDataInfo");
		//throw (new Error("Not implemented sceAtracGetStreamDataInfo"));
		//return -1;
		return 0;
	}

	@nativeFunction(0xCA3CA3D2, 150)
	@U32 sceAtracGetBufferInfoForReseting(@I32 id: number, @U32 uiSample: number, @PTR bufferInfoPtr: Stream) {
		throw new Error("Not implemented sceAtracGetBufferInfoForReseting");
	}

	@nativeFunction(0x644E5607, 150)
	@U32 sceAtracResetPlayPosition(@I32 id: number, @U32 uiSample: number, @U32 uiWriteByteFirstBuf: number, @U32 uiWriteByteSecondBuf: number) {
		throw new Error("Not implemented sceAtracResetPlayPosition");
	}

	@nativeFunction(0xE88F759B, 150)
	@U32 sceAtracGetInternalErrorInfo(@I32 id: number, @PTR errorResultPtr: Stream) {
		throw new Error("Not implemented sceAtracGetInternalErrorInfo");
	}

	@nativeFunction(0xB3B5D042, 150)
	@U32 sceAtracGetOutputChannel(@I32 id: number, @PTR outputChannelPtr: Stream) {
		if (!this.hasById(id)) return SceKernelErrors.ATRAC_ERROR_NO_ATRACID;
        const atrac3 = this.getAtrac(id);
        const sceAudioChReserve = this.context.moduleManager.getByName('sceAudio').getByName('sceAudioChReserve').nativeCall;
        const channel = sceAudioChReserve(-1, this.getMaxSamples(Atrac3plusConstants.PSP_CODEC_AT3PLUS), 0);
        outputChannelPtr.writeInt32(channel);
		return 0;
	}
}

class Uint8ArrayMem implements IMemory {
    constructor(public data: Uint8Array) {
    }

    read8(addr: Int): Int {
        return this.data[addr]
    }
}

class AtracID {
    constructor(readonly codec: CodecType) {
    }

    decoder = new Atrac3plusDecoder()
    isSecondBufferNeeded = false
    isSecondBufferSet = false
    info = new AtracFileInfo()
    atracCurrentSample: Int = 0
    get atracEndSample(): Int { return this.info.atracEndSample }
    secondBufferReadPosition: Int = 0
    secondBufferSize: Int = 0
    data = new Uint8Array(0)
    // @ts-ignore
    dataMem: IMemory
    startAddr: Int = 0
    readAddr: Int = 0
    endAddr: Int = 0
    currentFrame = 0
    skipSamples = 0;

    get byteLength(): Int { return this.endAddr - this.startAddr }
    get byteOffset(): Int { return this.readAddr - this.startAddr }
    get byteAvailable(): Int { return this.byteLength - this.byteOffset }
    get remainFrames(): Int {
        return Math.floor(this.byteAvailable / this.info.atracBytesPerFrame)
    }

    get remainingFramesStatus() {
        return this.data.length >= this.info.inputDataSize ? Atrac3plusConstants.PSP_ATRAC_ALLDATA_IS_ON_MEMORY : this.remainFrames;
    }

    get decodingReachedEnd() {
        return this.remainFrames <= 0
    }

    getNumberOfSamplesInNextFrame() {
        if (this.decodingReachedEnd) return 0;
        const size = this.getMaxSamples(this.codec) - this.skipSamples;
        if (this.info.atracEndSample < 0) return size;
        return Math.max(0, Math.min(size, this.info.atracEndSample - this.currentFrame + 1));
    }

    getMaxSamples(codecType: CodecType) {
        switch (codecType) {
            case Atrac3plusConstants.PSP_CODEC_AT3: return 1024
            case Atrac3plusConstants.PSP_CODEC_AT3PLUS: return Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES
            default: return 0
        }
    }

    moveNext() {
        this.readAddr += this.info.atracBytesPerFrame
    }
}
