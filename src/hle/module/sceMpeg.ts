import {CPUSTATE, I32, nativeFunction, PTR, THREAD, U32} from '../utils';
import {CpuState} from '../../core/cpu/cpu_core';
import { EmulatorContext } from '../../emu/context';
import {PixelConverter, PixelFormat} from '../../core/pixelformat';
import {Memory} from '../../core/memory';
import {OpenH264Decoder, writeVideoFrame} from '../../core/openh264';
import type {AvcFrame} from '../../core/openh264';
import {AvcPictureTiming} from '../../format/avc';
import {readMp4AvcSample} from '../../format/mp4';
import {PSMF_AUDIO_DURATION, PSMF_HEADER_SIZE, PSMF_USERDATA_ES_SIZE, PsmfAtracReader, PsmfPcmReader, PsmfPrivateDataReader, PsmfProgramReader,
	PsmfUserdataReader, PsmfVideoReader, readPsmfHeader} from '../../format/psmf';
import type {PsmfAccessUnit, PsmfPacket} from '../../format/psmf';
import {Atrac3plusDecoder} from '../../me/atrac3plus/Atrac3plusDecoder';
import {Atrac3plusConstants} from '../../me/atrac3plus/Atrac3plusConstants';
import { SceKernelErrors } from '../SceKernelErrors';
import {MathUtils} from '../../global/math';
import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, Microtask, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {Thread} from '../manager/thread';
import {OutOfMemoryError} from '../manager/memory';
import type {MemoryPartition} from '../manager/memory';
import {MediaAvcContext} from './sceVideocodec';
import {RawAvcVideo} from './avc_playback';
import {convertAvcYCbCr, copyAvcYCbCr, exportAvcYuv420, getAvcYCbCrSize, initAvcYCbCr, writeAvcYCbCr} from './mpeg_ycbcr';
import {Struct, StructInt32, StructInt32_l, StructUInt32_l} from "../../global/struct";
import {registerStateCallback, registerStateTypes} from "../../global/state_callback";

interface RingPut {
	module: sceMpeg;
	mpeg: Mpeg;
	thread: Thread;
	buffer: Stream;
	requested: number;
	total: number;
	generation: number;
	gp: number;
}

interface AuWait {
	mpeg: Mpeg;
	track: MpegTrack;
	address: number;
	au: Stream;
	attributes: Stream | null;
	cancelled: boolean;
	cancelWait?: () => void;
}

interface AvcWait {
	module: sceMpeg;
	mpeg: Mpeg;
	generation: number;
	streamGeneration: number;
	bytes: Uint8Array;
	readyAt?: number;
	frame?: AvcFrame;
	ycbcr: boolean;
	buffer: Stream | null;
	status: Stream;
	address: number;
	stride: number;
	cancelled: boolean;
	cancelWait?: () => void;
}

interface AvcNalAu {
	address: number;
	size: number;
	bytes: Uint8Array;
}

export class sceMpeg {
	private static readonly continuePut = registerStateCallback('mpeg.continuePut', (put: RingPut) => put.module.putPackets(put));
	private static readonly resumePut = registerStateCallback('mpeg.resumePut',
		({put, count}: {put: RingPut; count: number}, result: number) => put.module.resumePackets(put, count, result));
	private static readonly completeAu = registerStateCallback('mpeg.completeAu', (wait: AuWait) => {
		const unit = !wait.cancelled && wait.track.active ? wait.mpeg.getAu(wait.track, wait.address) : undefined;
		return unit ? writeAu(wait.au, wait.attributes, unit, wait.track.video) : SceKernelErrors.ERROR_MPEG_NO_DATA;
	});
	private static readonly cancelAu = registerStateCallback('mpeg.cancelAu', (wait: AuWait) => {
		wait.cancelled = true;
		wait.cancelWait?.();
	});
	private static readonly completeAvc = registerStateCallback('mpeg.completeAvc', (wait: AvcWait) => {
		const {module, mpeg, generation, streamGeneration, readyAt, ycbcr, buffer, status, stride} = wait;
		if (wait.cancelled || mpeg.videoGeneration !== generation || mpeg.generation !== streamGeneration) {
			return SceKernelErrors.ERROR_MPEG_NOT_YET_INIT;
		}
		let frame = wait.frame;
		let frames: AvcFrame[];
		if (mpeg.rawVideo && readyAt !== undefined) {
			frames = mpeg.rawVideo.complete(readyAt, frame, mpeg.decoder, ycbcr);
		} else {
			if (mpeg.videoCodec) frame = mpeg.videoCodec.update(wait.bytes, frame, () => mpeg.decoder?.flush(true));
			else if (module.legacyLayout) frame = mpeg.completeLegacyPicture(wait.bytes, frame, ycbcr);
			const details = module.publishAvcDetail(mpeg, buffer, frame, status);
			if (details !== undefined) return details;
			if (!ycbcr) return module.outputVideo(mpeg, frame, wait.address, stride, status);
			frames = frame ? [frame] : [];
		}
		return ycbcr ? module.outputYCbCrFrames(mpeg, frames, buffer, status) : module.outputVideoFrames(mpeg, frames, buffer!, stride, status);
	});
	private static readonly cancelAvc = registerStateCallback('mpeg.cancelAvc', (wait: AvcWait) => {
		wait.cancelled = true;
		wait.cancelWait?.();
	});

	constructor(private context: EmulatorContext) { }

	static RING_BUFFER_PACKET_SIZE = 0x800;
	private static readonly RING_BUFFER_BYTES_PER_PACKET = sceMpeg.RING_BUFFER_PACKET_SIZE + 0x68;
	static MPEG_MEMSIZE = 64 * 1024;
	private static readonly MPEG_MEMSIZE_0104 = 0xb3db;
	private avcResource?: MemoryPartition;

	private get legacyLayout() {
		return (this.context.moduleManager.getGuestModuleVersion('sceMpeg_library') ?? 0x0105) < 0x0105;
	}

	@nativeFunction(0xFCBDB5AD, 150)
	@U32 sceMpegAvcResourceInit(@I32 mode: number) {
		if (mode !== 1) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		if (this.avcResource) return SceKernelErrors.ERROR_MPEG_ALREADY_INITIALIZED;
		try {
			this.avcResource = this.context.memoryManager.userPartition.allocateLow(0x40000, 'AVC resource', 64);
			return 0;
		} catch (error) {
			if (!(error instanceof OutOfMemoryError)) throw error;
			return SceKernelErrors.ERROR_MPEG_NO_MEMORY;
		}
	}

	@nativeFunction(0x8160A2FE, 150)
	@U32 sceMpegAvcResourceFinish() {
		this.avcResource?.deallocate();
		this.avcResource = undefined;
		return 0;
	}

	@nativeFunction(0x63B9536A, 150)
	@U32 sceMpegAvcResourceGetAvcDecTopAddr() { return this.avcResource?.low ?? 0; }

	@nativeFunction(0xAF26BB01, 150)
	@U32 sceMpegAvcResourceGetAvcEsBuf() { return this.avcResource ? this.avcResource.low + 8 : 0; }

	@nativeFunction(0x682A619B, 150)
	@U32 sceMpegInit(@THREAD thread: Thread) {
		return this.finishOperation(thread, 750);
	}
	
	@nativeFunction(0x874624D6, 150)
    @U32 sceMpegFinish(@THREAD thread: Thread) {
		for (const handle of this.mpegs.keys()) this.closeMpeg(handle);
		return this.finishOperation(thread, 250);
	}

	private finishOperation(thread: Thread, microseconds: number, result = 0) {
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
		return thread.delay(microseconds, AcceptCallbacks.NO, result);
	}

	private readHeader(bufferAddr: number) {
		const buffer = this.context.memory.getPointerStream(bufferAddr);
		if (!buffer || buffer.available < 16 || buffer.readString(4) !== 'PSMF') return;
		const offset = buffer.sliceFrom(8).readUInt32BE();
		const size = buffer.sliceFrom(12).readUInt32BE();
		const pts = buffer.length < 0x5a ? 90000 : buffer.sliceFrom(0x54).readUInt16BE() * 0x100000000 + buffer.sliceFrom(0x56).readUInt32BE();
		const tracks = buffer.length >= PSMF_HEADER_SIZE ?
			readPsmfHeader(this.context.memory.readArrayBuffer(bufferAddr, PSMF_HEADER_SIZE), offset + size) : undefined;
		return {offset, size, pts, version: buffer.sliceFrom(4).readString(4), audio: tracks?.audio, pcm: tracks?.pcm, userdata: tracks?.userdata};
	}

	@nativeFunction(0x21FF80E4, 150)
    @U32 sceMpegQueryStreamOffset(@U32 mpegAddr: number, @U32 bufferAddr: number, @PTR output: Stream) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return -1;
		const header = this.readHeader(bufferAddr);
		if (!header || !output || output.available < 4) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		mpeg.streamSize = header.size;
		mpeg.legacyAvcPacketHeader = header.version === '0012';
		mpeg.startPts = header.pts;
		mpeg.audioStreams = header.audio;
		mpeg.pcmStreams = header.pcm;
		mpeg.userdataStreams = header.userdata;
		output.writeUInt32(header.offset);
		return 0;
	}
	
	@nativeFunction(0x611E9E11, 150)
    @U32 sceMpegQueryStreamSize(@U32 bufferAddr: number, @PTR output: Stream) {
		const header = this.readHeader(bufferAddr);
		if (!header || !output || output.available < 4) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		output.writeUInt32(header.size);
		return 0;
	}
	
	@nativeFunction(0xA11C7026, 150)
    @U32 sceMpegAvcDecodeMode(@U32 mpegAddr: number, @PTR modeAddr: Stream) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg || !modeAddr || modeAddr.available < 8) return -1;
        const mode = SceMpegAvcMode.struct.createProxy(modeAddr);
		if ((mode.pixelformat >= PixelFormat.RGBA_5650) && (mode.pixelformat <= PixelFormat.RGBA_8888)) {
			mpeg.pixelFormat = mode.pixelformat;
		}
		return 0;
	}
	
	@nativeFunction(0xA780CF7E, 150)
    @U32 sceMpegMallocAvcEsBuf(@U32 mpegAddr: number) {
		return this.getMpeg(mpegAddr)?.allocAvcEsBuf() ?? -1;
	}

	@nativeFunction(0xCEB870B1, 150)
	@U32 sceMpegFreeAvcEsBuf(@U32 mpegAddr: number, @U32 buffer: number) {
		return this.getMpeg(mpegAddr)?.avcBuffers.delete(buffer) ? 0 : SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
	}
	
	@nativeFunction(0x167AFD9E, 150)
    @U32 sceMpegInitAu(@U32 mpegAddr: number, @U32 bufferAddr: number, @U32 auAddr: number) {
		const mpeg = this.getMpeg(mpegAddr);
		const au = this.context.memory.getPointerStream(auAddr);
		if (!mpeg || !au || au.available < 24) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		mpeg.nalUnits?.delete(auAddr & Memory.MASK);
		au.writeUInt32(0).writeUInt32(0).writeUInt32(0).writeUInt32(0).writeUInt32(bufferAddr).writeUInt32(0);
		return 0;
	}

	@nativeFunction(0x11F95CF1, 150)
	@U32 sceMpegGetAvcNalAu(@U32 mpegAddr: number, @PTR descriptor: Stream | null, @U32 auAddr: number) {
		const {memory} = this.context;
		const mpeg = this.getMpeg(mpegAddr);
		const au = memory.getPointerStream(auAddr);
		if (!mpeg || !descriptor || descriptor.available < 32 || !au || au.available < 24) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const sps = descriptor.readUInt32(), spsSize = descriptor.readUInt32();
		const pps = descriptor.readUInt32(), ppsSize = descriptor.readUInt32();
		const lengthSize = descriptor.readUInt32(), address = descriptor.readUInt32();
		const size = descriptor.readUInt32(), mode = descriptor.readUInt32();
		if (!size || !memory.isValidRange(address, size) || mode > 3) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const headers = [];
		for (const [flag, pointer, length] of [[1, sps, spsSize], [2, pps, ppsSize]]) {
			if (!(mode & flag)) continue;
			if (!length || length > 0xFFFF || !memory.isValidRange(pointer, length)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
			headers.push(memory.readBytes(pointer, length));
		}
		let bytes: Uint8Array;
		try { bytes = readMp4AvcSample(memory.readBytes(address, size), lengthSize, headers); }
		catch (error) {
			if (!(error instanceof RangeError)) throw error;
			return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		}
		// Keep the packet's PSP AU metadata separate from the Annex B data consumed by OpenH264.
		(mpeg.nalUnits ??= new Map()).set(auAddr & Memory.MASK, {address, size, bytes});
		mpeg.units.delete(auAddr);
		writeAuTimestamps(au, 0, 0);
		au.sliceFrom(16).writeUInt32(address).writeUInt32(size);
		return 0;
	}

	private queryEsSize(mpegAddr: number, es: Stream | null, out: Stream | null, size: number, outputSize: number) {
		if (!this.getMpeg(mpegAddr) || !es || !out || es.available < 4 || out.available < 4 ||
			((es.byteOffset | out.byteOffset) & 3)) return -1;
		es.writeUInt32(size);
		out.writeUInt32(outputSize);
		return 0;
	}

	@nativeFunction(0xF8DCB679, 150)
	@U32 sceMpegQueryAtracEsSize(@U32 mpegAddr: number, @PTR es: Stream | null, @PTR out: Stream | null) {
		return this.queryEsSize(mpegAddr, es, out, 2112, 8192);
	}

	@nativeFunction(0xC02CF6B5, 150)
	@U32 sceMpegQueryPcmEsSize(@U32 mpegAddr: number, @PTR es: Stream | null, @PTR out: Stream | null) {
		return this.queryEsSize(mpegAddr, es, out, 320, 320);
	}

	@nativeFunction(0xC45C99CC, 150)
	@U32 sceMpegQueryUserdataEsSize(@U32 mpegAddr: number, @PTR es: Stream | null, @PTR out: Stream | null) {
		return this.queryEsSize(mpegAddr, es, out, PSMF_USERDATA_ES_SIZE, PSMF_USERDATA_ES_SIZE);
	}
	
	@nativeFunction(0x42560F23, 150)
    @U32 sceMpegRegistStream(@U32 mpegAddr: number, @U32 streamType: StreamType, @U32 streamNum: number) {
		return this.getMpeg(mpegAddr)?.registerStream(streamType, streamNum) ?? -1;
	}

	@nativeFunction(0x591A4AA2, 150)
	@U32 sceMpegUnRegistStream(@U32 mpegAddr: number, @U32 streamId: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return -1;
		mpeg.unregisterStream(streamId);
		return 0;
	}

	@nativeFunction(0x9DCFB7EA, 150)
	@U32 sceMpegChangeGetAuMode(@U32 mpegAddr: number, @U32 streamId: number, @I32 mode: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg?.streams.has(streamId) || (mode !== 0 && mode !== 1)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const flags = streamId + streamFlagsOffset;
		const memory = this.context.memory;
		memory.writeInt32(flags, (memory.readUInt32(flags) & ~1) | mode);
		return 0;
	}

	@nativeFunction(0x234586AE, 150, {disableInsideInterrupt: true})
	@U32 sceMpegChangeGetAvcAuMode(@U32 mpegAddr: number, @U32 streamId: number, @I32 mode: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg?.streams.has(streamId) || (mode !== 0 && mode !== 2)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const flags = streamId + streamFlagsOffset;
		const memory = this.context.memory;
		memory.writeInt32(flags, (memory.readUInt32(flags) & ~2) | mode);
		return 0;
	}

	@nativeFunction(0x500F0429, 150, {disableInsideInterrupt: true})
	@U32 sceMpegFlushStream(@U32 mpegAddr: number, @U32 streamId: number) {
		return this.getMpeg(mpegAddr)?.flushStream(streamId) ?? SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
	}

	@nativeFunction(0x707B7629, 150)
	@U32 sceMpegFlushAllStream(@U32 mpegAddr: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return -1;
		mpeg.flush();
		return 0;
	}
	
	@nativeFunction(0xC132E22F, 150)
    @U32 sceMpegQueryMemSize(@I32 mode: number) {
		return this.legacyLayout ? sceMpeg.MPEG_MEMSIZE_0104 : sceMpeg.MPEG_MEMSIZE;
	}

	private getMpeg(mpegAddr: number) {
		return this.mpegs.get(this.readHandle(mpegAddr));
	}

	private readHandle(address: number) {
		const memory = this.context.memory;
		return memory.isValidAddress(address) && memory.availableAfterAddress(address) >= 4 ? memory.readUInt32(address) : 0;
	}
	
	private mpegs = new Map<number, Mpeg>();

	@nativeFunction(0xd8c5f121, 150)
    @U32 sceMpegCreate(@U32 mpegAddr: number, @U32 dataPtr: number, @U32 size: number, @U32 ringbufferAddr: number,
                        @U32 frameWidth: number, @U32 mode: number, @U32 ddrTop: number, @THREAD thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_MPEG_IN_INTERRUPT;
		const memory = this.context.memory;
		if (!memory.isValidAddress(mpegAddr) || memory.availableAfterAddress(mpegAddr) < 4) return -1;
		const legacy = this.legacyLayout;
		if (size < (legacy ? sceMpeg.MPEG_MEMSIZE_0104 : sceMpeg.MPEG_MEMSIZE)) return SceKernelErrors.ERROR_MPEG_NO_MEMORY;
		if (!memory.isValidAddress(dataPtr) || memory.availableAfterAddress(dataPtr) < size) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const data = ringbufferAddr ? memory.getPointerStream(ringbufferAddr) : null;
		if (ringbufferAddr && (!data || data.available < ringGpOffset)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const handleAddress = MathUtils.nextAligned(dataPtr, 64);
		const handle = memory.getPointerStream(handleAddress, 24)!;
		handle.writeString('LIBMPEG\0' + '001\0');
		handle.writeInt32(-1);
		const ringBuffer = data ? RingBuffer.struct.createProxy(data) : undefined;
		if (ringBuffer) {
			ringBuffer.packetsAvail = ringBuffer.packetSize ? ringBuffer.packets - (ringBuffer.dataUpperBound - ringBuffer.data) / ringBuffer.packetSize : 0;
			ringBuffer.mpeg = mpegAddr;
			handle.writeUInt32(ringbufferAddr).writeUInt32(ringBuffer.dataUpperBound);
		}
		memory.writeInt32(mpegAddr, handleAddress);
		this.closeMpeg(handleAddress);
		let videoCodec: MediaAvcContext | undefined;
		// The modern AVC descriptor extends past the end of the 1.04 work area.
		const extendedAvc = mode >= 3 && mode <= 6;
		if (ringBuffer && (mode === 0 || extendedAvc) && !legacy) {
			videoCodec = new MediaAvcContext(memory, (dataPtr & 0x3fffffff) + 0xb330, extendedAvc);
			this.context.avcContexts.set(videoCodec.address, videoCodec);
			memory.writeInt32(handleAddress + 0x6c0, videoCodec.address);
			memory.writeInt32(handleAddress + 0x6f0, videoCodec.supplementalOutputAddress);
		}
		this.mpegs.set(handleAddress, new Mpeg(memory, handleAddress, frameWidth, ringbufferAddr, mode === 1 && !ringBuffer, videoCodec));
		return this.finishOperation(thread, 29000);
	}

	@nativeFunction(0x606A4649, 150)
    @U32 sceMpegDelete(@U32 sceMpegPointer: number, @THREAD thread: Thread) {
		const handle = this.readHandle(sceMpegPointer);
		if (!this.closeMpeg(handle)) return -1;
		return this.finishOperation(thread, 40000);
	}

	private closeMpeg(handle: number) {
		const mpeg = this.mpegs.get(handle);
		if (!mpeg) return false;
		if (mpeg.videoCodec) this.context.avcContexts.delete(mpeg.videoCodec.address);
		mpeg.close();
		this.mpegs.delete(handle);
		return true;
	}

	@nativeFunction(0xB5F6DC87, 150)
    @U32 sceMpegRingbufferAvailableSize(@PTR buffer: Stream | null) {
        if (!buffer || buffer === Stream.INVALID || buffer.available < ringGpOffset) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        // Avoid building a full struct proxy on every poll. The guest can
        // edit the counters or redirect the handle between calls.
        const ring = buffer.clone();
        ring.position = ringMpegOffset;
        const mpeg = this.getMpeg(ring.readInt32LE());
        if (!mpeg) return SceKernelErrors.ERROR_MPEG_NOT_YET_INIT;
        // Movie players poll this and Vcount in a tight loop between frames.
        this.context.threadManager.clock.advance(2020);
        ring.position = 0;
        const packets = ring.readInt32LE();
        ring.position = ringPacketsAvailOffset;
        return mpeg.availablePackets({packets, packetsAvail: ring.readInt32LE()});
	}

	@nativeFunction(0xD7A29F46, 150)
    @U32 sceMpegRingbufferQueryMemSize(@I32 numberOfPackets: number) {
		return Math.imul(numberOfPackets, sceMpeg.RING_BUFFER_BYTES_PER_PACKET) >>> 0;
	}

	@nativeFunction(0x769BEBB6, 150)
    @U32 sceMpegRingbufferQueryPackNum(@U32 memorySize: number) {
		return Math.floor(memorySize / sceMpeg.RING_BUFFER_BYTES_PER_PACKET);
	}
	
	@nativeFunction(0x37295ED8, 150)
    @U32 sceMpegRingbufferConstruct(@PTR buffer: Stream | null, @I32 numPackets: number, @U32 data: number,
                                    @I32 size: number, @U32 callbackAddr: number, @U32 callbackArg: number,
                                    @CPUSTATE state: CpuState) {
        const legacy = this.legacyLayout;
        if (!buffer || buffer === Stream.INVALID || buffer.available < (legacy ? ringGpOffset : RingBuffer.struct.length)) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        // Firmware allows packet counts above this limit even when their reported size exceeds the allocation.
        if (size < 0 || ((numPackets >>> 0) < 0x100000 && this.sceMpegRingbufferQueryMemSize(numPackets) > size)) {
            return SceKernelErrors.ERROR_MPEG_NO_MEMORY;
        }
        const buf = RingBuffer.struct.createProxy(buffer);
        buf.packets = numPackets;
		buf.packetsRead = 0;
		buf.packetsWritten = 0;
		buf.packetsAvail = 0;
		buf.packetSize = sceMpeg.RING_BUFFER_PACKET_SIZE;
		buf.data = data;
		buf.callback_addr = callbackAddr;
		buf.callback_args = callbackArg;
		buf.dataUpperBound = data + Math.imul(numPackets, sceMpeg.RING_BUFFER_PACKET_SIZE);
		buf.mpeg = 0;
		if (!legacy) buf.gp = state.GP;
		return 0;
	}
	
	@nativeFunction(0x13407F13, 150)
    @U32 sceMpegRingbufferDestruct(@U32 _ringBufferPointer: number) {
		return 0;
	}
	
	@nativeFunction(0xB240A59E, 150)
    @U32 sceMpegRingbufferPut(@PTR buffer: Stream | null, @I32 numPackets: number, @I32 available: number, @THREAD thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_MPEG_IN_INTERRUPT;
		if (!buffer || buffer.available < ringGpOffset) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const ring = RingBuffer.struct.createProxy(buffer);
		if (ring.packets <= 0 || !ring.callback_addr) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const mpeg = this.getMpeg(ring.mpeg);
		if (!mpeg?.ring) return SceKernelErrors.ERROR_MPEG_NOT_YET_INIT;
		const requested = Math.min(numPackets, available, mpeg.availablePackets(ring));
		if (requested <= 0 || mpeg.putting) return 0;
		const gp = !this.legacyLayout && buffer.available >= RingBuffer.struct.length ? ring.gp : thread.state.GP;
		mpeg.putting = true;
		const put = {module: this, mpeg, thread, buffer, requested, total: 0, generation: mpeg.generation, gp};
		// The callback runs on the calling thread and can block in a file read.
		return thread.state.continueAfterSyscall(sceMpeg.continuePut(put));
	}

	private putPackets(put: RingPut) {
		const {buffer, mpeg, thread, requested, total, gp} = put;
		const ring = RingBuffer.struct.createProxy(buffer);
		const offset = ring.packetsWritten % ring.packets;
		const count = Math.min(requested - total, ring.packets - offset, mpeg.availablePackets(ring));
		if (count <= 0) return this.finishPut(put, 0);
		const address = ring.data + offset * sceMpeg.RING_BUFFER_PACKET_SIZE;
		const memory = this.context.memory;
		if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < count * sceMpeg.RING_BUFFER_PACKET_SIZE) {
			return this.finishPut(put, SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
		}
		thread.beginCallback(ring.callback_addr, [address, count, ring.callback_args], sceMpeg.resumePut({put, count}));
		thread.state.GP = gp;
	}

	private resumePackets(put: RingPut, count: number, result: number) {
		const {mpeg, buffer, generation, requested} = put;
		const ring = RingBuffer.struct.createProxy(buffer);
		if (mpeg.generation !== generation || this.getMpeg(ring.mpeg) !== mpeg) {
			return this.finishPut(put, SceKernelErrors.ERROR_MPEG_NOT_YET_INIT);
		}
		if (result <= 0) return this.finishPut(put, result);
		const packets = Math.min(result, count);
		put.total += packets;
		mpeg.addPackets(packets);
		if (put.total === requested) this.finishPut(put, 0);
		else this.putPackets(put);
	}

	private finishPut(put: RingPut, result: number) {
		if (put.mpeg.generation === put.generation) put.mpeg.putting = false;
		put.thread.state.V0 = put.total || result;
	}

	@nativeFunction(0xFE246728, 150)
	@U32 sceMpegGetAvcAu(@U32 mpegAddr: number, @U32 streamId: number, @U32 auAddr: number, @PTR attributes: Stream | null,
		@THREAD thread: Thread) {
		return this.getAu(mpegAddr, streamId, auAddr, attributes, true, thread);
	}

	@nativeFunction(0x3C37A7A6, 150, {disableInsideInterrupt: true})
	@U32 sceMpegNextAvcRpAu(@U32 mpegAddr: number, @U32 streamId: number) {
		return this.getMpeg(mpegAddr)?.nextAvcRecoveryPoint(streamId) ?? SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
	}

	@nativeFunction(0xB27711A8, 150)
	@U32 sceMpeg_B27711A8(@U32 mpegAddr: number, @U32 streamId: number, @I32 index: number, @U32 output: number) {
		const mpeg = this.getMpeg(mpegAddr);
		const track = mpeg?.streams.get(streamId);
		if (!mpeg?.ring || !track?.video) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const {memory} = this.context;
		const capacity = sceMpeg.RING_BUFFER_PACKET_SIZE;
		if ((output & 3) || !memory.isValidRange(output, 8 + capacity)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;

		let frame = 0, consumed = 0;
		let payload: Uint8Array | undefined;
		const recoveryIndex = memory.lwu(streamId + 16);
		const recoveryTable = memory.lwu(streamId + 12);
		if (index === 0 && recoveryIndex !== 0x7fff && recoveryTable) {
			if (!memory.isValidRange(recoveryTable, capacity)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
			frame = recoveryIndex;
			consumed = memory.lwu(streamId + 44);
			payload = memory.readBytes(recoveryTable, capacity);
		} else {
			payload = mpeg.peekAvcPacket(track, Math.max(0, index));
			if (!payload) return SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA;
			if (payload.length > capacity) return SceKernelErrors.ERROR_MPEG_ILLEGAL_STREAM;
		}
		memory.sw(output, frame);
		memory.sw(output + 4, consumed);
		memory.writeUint8Array(output + 8, payload);
		if (mpeg.legacyAvcPacketHeader) {
			const endFlag = output + 8 + 15 + memory.lbu(output + 8 + 17) * 4;
			memory.sb(endFlag, memory.lbu(endFlag) & 0x7f);
		}
		return 0;
	}

	@nativeFunction(0xE1CE83A7, 150)
	@U32 sceMpegGetAtracAu(@U32 mpegAddr: number, @U32 streamId: number, @U32 auAddr: number, @PTR attributes: Stream | null,
		@THREAD thread: Thread) {
		return this.getAu(mpegAddr, streamId, auAddr, attributes, false, thread);
	}

	@nativeFunction(0xC2F02CDD, 150)
	@U32 sceMpeg_C2F02CDD(@U32 mpegAddr: number, @U32 videoId: number, @U32 audioId: number, @U32 output: number) {
		const mpeg = this.getMpeg(mpegAddr);
		const video = mpeg?.streams.get(videoId), audio = mpeg?.streams.get(audioId);
		if (!mpeg?.ring || !video?.reader || !audio?.reader) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const {memory} = this.context;
		if ((output & 3) || !memory.isValidRange(output, 4)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const videoPacket = mpeg.firstPendingSector(video), audioPacket = mpeg.firstPendingSector(audio);
		if (videoPacket === undefined || audioPacket === undefined) return SceKernelErrors.ERROR_MPEG_NO_DATA;
		memory.sw(output, videoPacket - audioPacket);
		return 0;
	}

	@nativeFunction(0x8C1E027D, 150, {disableInsideInterrupt: true})
	@U32 sceMpegGetPcmAu(@U32 mpegAddr: number, @U32 streamId: number, @U32 auAddr: number, @PTR attributes: Stream | null,
		@THREAD thread: Thread) {
		return this.getPrivateAu(mpegAddr, streamId, auAddr, attributes, StreamType.Pcm, thread);
	}

	@nativeFunction(0x01977054, 150)
	@U32 sceMpegGetUserdataAu(@U32 mpegAddr: number, @U32 streamId: number, @U32 auAddr: number, @PTR header: Stream | null,
		@THREAD thread: Thread) {
		return this.getPrivateAu(mpegAddr, streamId, auAddr, header, StreamType.Data, thread);
	}

	@nativeFunction(0xD4DD6E75, 150)
	@U32 sceMpeg_D4DD6E75(@U32 mpegAddr: number, @U32 streamId: number, @U32 auAddress: number, @U32 pointer: number,
		@THREAD thread: Thread) {
		const mpeg = this.getMpeg(mpegAddr);
		const track = mpeg?.streams.get(streamId);
		const {memory} = this.context;
		if (!mpeg || !track || !(track.reader instanceof PsmfPrivateDataReader) || !memory.isValidRange(auAddress, 24)) {
			return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		}
		if (pointer && ((pointer & 3) || !memory.isValidRange(pointer, 4))) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const unit = mpeg.peekAu(track);
		const fragment = unit?.dataFragment;
		if (!unit || !fragment) return track.reader.invalid ? SceKernelErrors.ERROR_MPEG_ILLEGAL_STREAM : SceKernelErrors.ERROR_MPEG_NO_DATA;

		const au = memory.getPointerStream(auAddress, 24)!;
		const es = au.sliceFrom(16).readUInt32();
		const count = fragment.offset + unit.bytes.length;
		const skip = mpeg.skipsAu(track);
		if (!skip && !memory.isValidRange(es, count)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		if (!skip) memory.writeUint8Array(es + fragment.offset, unit.bytes);
		if (fragment.offset === 0) writeAuTimestamps(au, unit.pts ?? -1, unit.dts ?? -1);
		memory.sw(auAddress + 20, count);
		memory.sw(streamId + 36, fragment.complete ? 0 : (fragment.size ?? 4) - count);
		memory.sw(streamId + 44, fragment.complete ? 0 : count);
		memory.sw(streamId + 56, 4 - fragment.lengthPrefix.length);
		memory.writeUint8Array(streamId + 60, fragment.lengthPrefix);
		if (pointer) memory.sw(pointer, !skip && count >= 14 ? this.sceMpeg_C345DED2(es, 4) : 0);
		mpeg.consumeAu(track, unit);
		return this.finishOperation(thread, 100);
	}

	@nativeFunction(0xC345DED2, 150)
	@U32 sceMpeg_C345DED2(@U32 address: number, @I32 mode: number) {
		const {memory} = this.context;
		if (!memory.isValidRange(address, 14)) return 0;
		const flags = memory.lbu(address + 13);
		const hasExtension = (flags & 2) !== 0;
		const hasPayload = (flags & 1) !== 0;
		const extension = address + 18;
		const headerEnd = address + (hasExtension ? 24 : 20);
		let result: number;
		switch (mode) {
			case 1: result = address + 14; break;
			case 2: result = hasExtension ? extension : 0; break;
			case 3: result = hasPayload ? headerEnd : 0; break;
			case 4: result = headerEnd + (hasPayload ? 64 : 0); break;
			case 5:
				if (!hasExtension || !memory.isValidRange(headerEnd - 2, 2)) return 0;
				result = address - memory.getPointerDataView(headerEnd - 2, 2).getUint16(0, false);
				break;
			case 8000: result = headerEnd; break;
			default: return 0;
		}
		return result >= 0 && result <= 0xffffffff && memory.isValidAddress(result) ? result : 0;
	}

	private getPrivateAu(mpegAddr: number, streamId: number, auAddr: number, output: Stream | null,
		type: StreamType.Pcm | StreamType.Data, thread: Thread) {
		const memory = this.context.memory;
		const au = memory.getPointerStream(auAddr);
		const mpeg = this.getMpeg(mpegAddr);
		if (!au || au.available < 24 || mpeg?.streams.get(streamId)?.type !== type) {
			return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		}
		const track = mpeg.requestTrack(streamId, false)!;
		const unit = mpeg.peekAu(track);
		if (!unit) return SceKernelErrors.ERROR_MPEG_NO_DATA;
		if (!mpeg.skipsAu(track)) {
			const es = au.sliceFrom(16).readUInt32();
			if (!memory.isValidAddress(es) || memory.availableAfterAddress(es) < unit.bytes.length) {
				return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
			}
			memory.writeUint8Array(es, unit.bytes);
		}
		mpeg.consumeAu(track, unit);
		if (unit.header && output && output.available >= unit.header.length) output.writeBytes(unit.header);
		return this.finishOperation(thread, 100, writeAu(au, type === StreamType.Pcm ? output : null, unit, false));
	}

	private getAu(mpegAddr: number, streamId: number, auAddr: number, attributes: Stream | null, video: boolean, thread: Thread) {
		const mpeg = this.getMpeg(mpegAddr);
		const au = this.context.memory.getPointerStream(auAddr);
		if (!mpeg || !au || au.available < 24) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const type = mpeg.streams.get(streamId)?.type;
		if (!video && type !== StreamType.Atrac && type !== StreamType.Audio) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const track = mpeg.requestTrack(streamId, video);
		if (!track) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const unit = mpeg.getAu(track, auAddr);
		if (unit) return this.finishOperation(thread, 100, writeAu(au, attributes, unit, video));
		if (!video && !track.next) return SceKernelErrors.ERROR_MPEG_NO_DATA;
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_MPEG_NO_DATA;
		// A refill can also supply a missing video unit during the syscall delay.
		const wait = thread.delay(100, AcceptCallbacks.NO);
		const state = {mpeg, track, address: auAddr, au, attributes, cancelled: false, cancelWait: wait.cancel};
		const result = PromiseFast.ensure(wait.promise).thenFast(sceMpeg.completeAu(state));
		// Keep the internal delay protected while the demuxer finishes the caller's AU.
		return new WaitingThreadInfo('sceMpegGetAu', mpeg, result, AcceptCallbacks.NO, Compensate.NO, sceMpeg.cancelAu(state)).asInternal();
	}

	@nativeFunction(0x0E3C2E9D, 150)
	@U32 sceMpegAvcDecode(@U32 mpegAddr: number, @U32 auAddr: number, @I32 frameWidth: number,
		@PTR buffer: Stream | null, @PTR status: Stream | null, @THREAD thread: Thread) {
		if (!status || status.available < 4 || (buffer && buffer.available < 4)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		return this.decodeAvc(mpegAddr, auAddr, status, thread, false, buffer, frameWidth);
	}

	@nativeFunction(0x211A057C, 150)
	@U32 sceMpegAvcQueryYCbCrSize(@U32 mpegAddr: number, @I32 mode: number, @I32 width: number, @I32 height: number, @PTR output: Stream | null) {
		if (!this.getMpeg(mpegAddr) || !output || output.available < 4) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const size = getAvcYCbCrSize(width, height, mode);
		output.writeUInt32(size);
		return size ? 0 : SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
	}

	@nativeFunction(0x67179B1B, 150)
	@U32 sceMpegAvcInitYCbCr(@U32 mpegAddr: number, @I32 mode: number, @I32 width: number, @I32 height: number, @U32 address: number) {
		if (!getAvcYCbCrSize(width, height, mode) || !this.getMpeg(mpegAddr)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		return initAvcYCbCr(this.context.memory, address, width, height, mode) ? 0 : SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
	}

	@nativeFunction(0x0558B075, 150)
	@U32 sceMpegAvcCopyYCbCr(@U32 mpegAddr: number, @U32 destination: number, @U32 source: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const memory = this.context.memory;
		if (!memory.isValidAddress(destination) || memory.availableAfterAddress(destination) < 48) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		if (memory.readUInt32(destination + 16) === 2) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		return copyAvcYCbCr(memory, destination, source, mpeg.pictures) ? 0 : SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
	}

	@nativeFunction(0xF5E7EA31, 150)
	@U32 sceMpegAvcConvertToYuv420(@U32 mpegAddr: number, @U32 destination: number, @U32 source: number, @I32 _unknown: number) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		return exportAvcYuv420(this.context.memory, destination, source, mpeg.pictures) ?? SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
	}

	@nativeFunction(0xF0EB1125, 150)
	@U32 sceMpegAvcDecodeYCbCr(@U32 mpegAddr: number, @U32 auAddr: number, @PTR buffer: Stream | null,
		@PTR status: Stream | null, @THREAD thread: Thread) {
		if (!buffer || buffer.available < 4 || !status || status.available < 4) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		return this.decodeAvc(mpegAddr, auAddr, status, thread, true, buffer);
	}

	@nativeFunction(0xF2930C9C, 150)
	@U32 sceMpegAvcDecodeStopYCbCr(@U32 mpegAddr: number, @PTR buffer: Stream | null, @PTR status: Stream | null) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg || !status || status.available < 4) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		if (mpeg.rawVideo) return this.outputYCbCrFrames(mpeg, mpeg.rawVideo.flush(mpeg.decoder, true), buffer, status);
		const frame = mpeg.decoder?.flush(true);
		const frames = frame ? [frame] : [];
		return this.outputYCbCrFrames(mpeg, frames, buffer, status);
	}

	@nativeFunction(0x31BD0272, 150)
	@U32 sceMpegAvcCsc(@U32 mpegAddr: number, @U32 source: number, @PTR range: Stream | null, @I32 stride: number,
		@U32 destination: number, @THREAD thread: Thread) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg || !range || range.available < 16) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const x = range.readInt32(), y = range.readInt32(), width = range.readInt32(), height = range.readInt32();
		if (x < 0 || y < 0 || width <= 0 || height <= 0 || ((x | y | width | height) & 15)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const frame = convertAvcYCbCr(this.context.memory, source, x, y, width, height, mpeg.pictures);
		if (!frame) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const result = this.writeRgbFrame(mpeg, frame, destination, stride || mpeg.frameWidth || width);
		return result || this.finishOperation(thread, 600);
	}

	private outputYCbCrFrames(mpeg: Mpeg, frames: AvcFrame[], buffer: Stream | null, status: Stream) {
		status.slice().writeUInt32(0);
		if (frames.length && (!buffer || buffer.available < frames.length * 4)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		if (frames.length) mpeg.pictures = [];
		for (const [index, frame] of frames.entries()) {
			if (!writeAvcYCbCr(this.context.memory, buffer!.readUInt32(), frame, mpeg.pictures, index)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		}
		status.slice().writeUInt32(frames.length);
		return 0;
	}

	private decodeAvc(mpegAddr: number, auAddr: number, status: Stream, thread: Thread, ycbcr: boolean,
		buffer: Stream | null, frameWidth = 0) {
		const mpeg = this.getMpeg(mpegAddr);
		const au = this.context.memory.getPointerStream(auAddr);
		const prepared = mpeg?.units.get(auAddr);
		if (!mpeg || !au || au.available < 24 || (!buffer && !mpeg.videoCodec)) {
			return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		}
		const auSize = au.sliceWithLength(20, 4);
		const size = auSize.slice().readUInt32();
		const es = au.sliceFrom(16).readUInt32();
		const input = mpeg.nalUnits?.get(auAddr & Memory.MASK);
		const nalBytes = input?.size === size && input.address === es ? input.bytes : undefined;
		if (!size || (!prepared?.track.video && !mpeg.rawVideo && !nalBytes)) return SceKernelErrors.ERROR_AVC_VIDEO_FATAL;
		if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) {
			return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		}
		let bytes = nalBytes ?? prepared?.unit.bytes.subarray(0, size);
		let readyAt: number | undefined;
		if (mpeg.rawVideo && (nalBytes || !bytes)) {
			if (!bytes) {
				const memory = this.context.memory;
				if (!memory.isValidRange(es, size)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
				bytes = memory.readBytes(es, size).slice();
			}
			try { readyAt = mpeg.rawVideo.submit(bytes); }
			catch { return SceKernelErrors.ERROR_AVC_VIDEO_FATAL; }
		}
		if (!bytes) return SceKernelErrors.ERROR_AVC_VIDEO_FATAL;
		const address = ycbcr ? 0 : buffer?.slice().readUInt32() ?? 0;
		const decodePlanes = ycbcr || !!mpeg.videoCodec;
		const generation = mpeg.videoGeneration;
		const streamGeneration = mpeg.generation;
		mpeg.units.delete(auAddr);
		mpeg.nalUnits?.delete(auAddr & Memory.MASK);
		auSize.writeUInt32(0);
		status.slice().writeUInt32(0);
		thread.manager.clock.paceFrame();
		const wait = thread.delay(3000, AcceptCallbacks.NO);
		const state: AvcWait = {module: this, mpeg, generation, streamGeneration, bytes, readyAt, ycbcr, buffer, status,
			address, stride: frameWidth || mpeg.frameWidth, cancelled: false, cancelWait: wait.cancel};
		const complete = sceMpeg.completeAvc(state);
		let result: Promise<number> | PromiseFast<number>;
		if (mpeg.decoder) {
			// Once OpenH264 is ready the picture is already available. Waiting for
			// native promises here can cost a full host timeslice per frame.
			try {
				state.frame = mpeg.decoder.decode(bytes, decodePlanes);
			} catch {
				wait.cancel?.();
				return SceKernelErrors.ERROR_MPEG_NO_DATA;
			}
			result = PromiseFast.ensure(wait.promise).thenFast(complete);
		} else {
			result = Promise.all([mpeg.openAndDecodeVideo(bytes, decodePlanes), wait.promise]).then(([frame]) => {
				state.frame = frame;
				return complete();
			}, () => SceKernelErrors.ERROR_MPEG_NO_DATA);
		}
		return new WaitingThreadInfo(ycbcr ? 'sceMpegAvcDecodeYCbCr' : 'sceMpegAvcDecode', mpeg, result,
			AcceptCallbacks.NO, Compensate.NO, sceMpeg.cancelAvc(state)).asInternal();
	}

	@nativeFunction(0x0F6C18D7, 150)
	@U32 sceMpegAvcDecodeDetail(@U32 mpegAddr: number, @PTR detail: Stream | null) {
		return this.sceMpegAvcDecodeDetailIndex(mpegAddr, 0, detail);
	}

	@nativeFunction(0xAB0E9556, 150)
	@U32 sceMpegAvcDecodeDetailIndex(@U32 mpegAddr: number, @I32 index: number, @PTR detail: Stream | null) {
		const codec = this.getMpeg(mpegAddr)?.videoCodec;
		if (!codec || !detail) return SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE;
		return codec.copyDetail(detail, index);
	}

	@nativeFunction(0x6F314410, 150)
	@U32 sceMpegAvcDecodeGetDecodeSEI(@U32 mpegAddr: number, @PTR seiAddress: Stream | null) {
		const codec = this.getMpeg(mpegAddr)?.videoCodec;
		if (!codec || !seiAddress || seiAddress.available < 4) return SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE;
		return codec.exportSupplementalInfo(seiAddress);
	}

	@nativeFunction(0xCF3547A2, 150)
	@U32 sceMpegAvcDecodeDetail2(@U32 mpegAddr: number, @PTR output: Stream | null) {
		const codec = this.getMpeg(mpegAddr)?.videoCodec;
		if (!codec || (output && output.available < 4)) return SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE;
		const result = codec.exposePictureDetails(this.context.mediaEngine);
		if (result) return result;
		if (!output) return codec.address;
		output.writeUInt32(codec.address);
		return 0;
	}

	@nativeFunction(0x4571CC64, 150)
	@U32 sceMpegAvcDecodeFlush(@U32 mpegAddr: number, @THREAD thread: Thread) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg) return -1;
		const decoding = !!mpeg.decoder;
		mpeg.resetVideo();
		return decoding ? this.finishOperation(thread, 1000) : 0;
	}

	@nativeFunction(0x740FCCD1, 150)
	@U32 sceMpegAvcDecodeStop(@U32 mpegAddr: number, @I32 frameWidth: number, @PTR buffer: Stream | null, @PTR status: Stream | null) {
		const mpeg = this.getMpeg(mpegAddr);
		if (!mpeg || !status || status.available < 4 || (buffer ? buffer.available < 4 : !mpeg.videoCodec)) {
			return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		}
		if (mpeg.rawVideo) {
			return this.outputVideoFrames(mpeg, mpeg.rawVideo.flush(mpeg.decoder), buffer!, frameWidth || mpeg.frameWidth, status);
		}
		const frame = mpeg.decoder?.flush(!!mpeg.videoCodec);
		mpeg.videoCodec?.stagePicture(frame);
		const details = this.publishAvcDetail(mpeg, buffer, frame, status);
		if (details !== undefined) return details;
		return this.outputVideo(mpeg, frame, buffer!.readUInt32(), frameWidth || mpeg.frameWidth, status);
	}

	private publishAvcDetail(mpeg: Mpeg, framebuffer: Stream | null, frame: AvcFrame | undefined, status: Stream): number | undefined {
		const codec = mpeg.videoCodec;
		if (!codec || (framebuffer && !codec.pictureDetailsExposed)) return;
		const result = !framebuffer && frame && !frame.yuv ? SceKernelErrors.ERROR_AVC_VIDEO_FATAL :
			codec.publishPicture(this.context.mediaEngine);
		if (result || !framebuffer) {
			status.slice().writeUInt32(Number(result === 0 && !!frame));
			return result;
		}
	}

	private outputVideoFrames(mpeg: Mpeg, frames: AvcFrame[], buffer: Stream, stride: number, status: Stream) {
		status.slice().writeUInt32(0);
		if (buffer.available < frames.length * 4) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		for (const frame of frames) {
			const code = this.outputVideo(mpeg, frame, buffer.readUInt32(), stride, status);
			if (code) return code;
		}
		status.slice().writeUInt32(frames.length);
		return 0;
	}

	private outputVideo(mpeg: Mpeg, frame: AvcFrame | undefined, address: number, stride: number, status: Stream) {
		status.slice().writeUInt32(0);
		if (!frame) return 0;
		const result = this.writeRgbFrame(mpeg, frame, address, stride);
		if (!result) status.slice().writeUInt32(1);
		return result;
	}

	private writeRgbFrame(mpeg: Mpeg, frame: AvcFrame, address: number, stride: number) {
		const memory = this.context.memory;
		if (stride < frame.width || !memory.isValidAddress(address)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const size = PixelConverter.getSizeInBytes(mpeg.pixelFormat, (frame.height - 1) * stride + frame.width);
		if (size > memory.availableAfterAddress(address)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		writeVideoFrame(memory, address, size, frame, stride, mpeg.pixelFormat, this.context.ge);
		return 0;
	}

	@nativeFunction(0x800C44DF, 150)
	@U32 sceMpegAtracDecode(@U32 mpegAddr: number, @U32 auAddr: number, @PTR buffer: Stream | null, @I32 initialize: number,
		@THREAD thread: Thread) {
		const mpeg = this.getMpeg(mpegAddr);
		const prepared = mpeg?.units.get(auAddr);
		const size = Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES * 4;
		if (!mpeg) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		if (initialize !== 0 && initialize !== 1) return this.finishOperation(thread, 2300, SceKernelErrors.ERROR_AVCODEC_DECODE_FAILED);
		if (!prepared || prepared.track.video) return this.finishOperation(thread, 2300, SceKernelErrors.ERROR_AVCODEC_INVALID_DATA);
		if (!buffer || buffer.available < size) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		mpeg.units.delete(auAddr);
		const {bytes} = prepared.unit;
		const {track} = prepared;
		if (!track.audio || initialize) {
			track.audio = new Atrac3plusDecoder();
			track.audio.init(bytes.length, 2, 2, 0);
		}
		const pcm = buffer.sliceWithLength(0, size);
		thread.manager.clock.paceFrame();
		const consumed = track.audio.decode({read8: offset => bytes[offset] ?? 0}, 0, bytes.length, pcm);
		return this.finishOperation(thread, 2300, consumed < 0 || pcm.position !== size ? SceKernelErrors.ERROR_MPEG_NO_DATA : 0);
	}
}

enum StreamType {
	Avc = 0,
	Atrac = 1,
	Pcm = 2,
	Data = 3,
	PrivateData = 5,
	Audio = 15,
}

const streamFlagsOffset = 48;
const mpegStreamLayouts: Partial<Record<StreamType, {offset: number; channels: number; substreamBase?: number}>> = {
	[StreamType.Avc]: {offset: 0x12c0, channels: 16},
	[StreamType.Atrac]: {offset: 0x1700, channels: 32},
	[StreamType.Pcm]: {offset: 0x1f80, channels: 16, substreamBase: 0x10},
	[StreamType.Data]: {offset: 0x23c0, channels: 16, substreamBase: 0x20},
	[StreamType.PrivateData]: {offset: 0x2800, channels: 32, substreamBase: 0x80},
	[StreamType.Audio]: {offset: 0x1700, channels: 32},
};

class Mpeg {
	private static readonly ringViews = new WeakMap<Mpeg, RingBuffer>();
	private static readonly readProgram = registerStateCallback('mpeg.readProgram', (
		{mpeg, track, offset}: {mpeg: Mpeg, track: MpegTrack, offset: number}, position: number, size: number,
	) => mpeg.read(track, offset + position, size));
	private static readonly notePacket = registerStateCallback('mpeg.notePacket', (
		state: {mpeg: Mpeg, track: MpegTrack, streamId: number, audioId: number, foundTrack: boolean}, packet: PsmfPacket,
	) => {
		if (state.track.video ? packet.streamId === state.streamId : packet.substreamId === state.audioId) {
			state.foundTrack = true;
			state.track.notePendingPacket(packet);
		}
		if (!state.foundTrack) state.mpeg.consumeThrough(state.track, packet.payloadOffset + packet.payload.length);
	});

	readonly streams = new Map<number, MpegTrack>();
	readonly units = new Map<number, {track: MpegTrack; unit: PsmfAccessUnit}>();
	nalUnits?: Map<number, AvcNalAu>;
	readonly avcBuffers = new Set<number>();
	pictures: AvcFrame[] = [];
	pixelFormat = PixelFormat.RGBA_8888;
	startPts = 90000;
	streamSize = Number.MAX_SAFE_INTEGER;
	legacyAvcPacketHeader = false;
	audioStreams?: number[];
	pcmStreams?: number[];
	userdataStreams?: number[];
	generation = 0;
	videoGeneration = 0;
	putting = false;
	decoder?: OpenH264Decoder;
	readonly rawVideo?: RawAvcVideo;
	private legacyPictureTiming?: AvcPictureTiming;
	private legacyPicturePending?: boolean;
	private opening?: Promise<OpenH264Decoder>;
	private bytesWritten = 0;
	private bufferedPackets = 0;

	constructor(private memory: Memory, private handle: number, readonly frameWidth: number, private ringAddress: number, raw = false,
		readonly videoCodec?: MediaAvcContext) {
		if (raw) this.rawVideo = new RawAvcVideo();
	}

	get ring() {
		if (!this.ringAddress) return;
		const cached = Mpeg.ringViews.get(this);
		if (cached) return cached;
		const ring: RingBuffer = RingBuffer.struct.createProxy(this.memory.getPointerStream(this.ringAddress)!);
		Mpeg.ringViews.set(this, ring);
		return ring;
	}

	private streamAddress(type: StreamType, num: number) {
		return this.handle + mpegStreamLayouts[type]!.offset + num * 0x44;
	}

	registerStream(type: StreamType, num: number) {
		// The guest handle is the address of the channel's stream descriptor in the MPEG work area.
		const layout = mpegStreamLayouts[type];
		if (!layout || num >= layout.channels) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const id = this.streamAddress(type, num);
		if (!this.streams.has(id)) {
			if (type === StreamType.Avc) this.memory.sw(id + 16, 0x7fff);
			if (type === StreamType.PrivateData) this.initPrivateDataStream(id, num);
			this.memory.writeInt32(id + streamFlagsOffset, 0);
			this.streams.set(id, this.openTrack(type, num));
		}
		return id;
	}

	private initPrivateDataStream(id: number, channel: number) {
		this.memory.memset(id, 0, 0x44);
		this.memory.sw(id, 0xbd800000 | (channel << 16));
		this.memory.sw(id + 4, 0xffff0000);
		this.memory.sw(id + 8, -1);
		this.memory.sw(id + 16, 0x7fff);
		this.memory.sw(id + 20, 2);
		this.memory.sw(id + 24, 1);
	}

	private resetPrivateDataProgress(id: number) {
		this.memory.sw(id + 24, 1);
		this.memory.memset(id + 28, 0, 20);
		this.memory.memset(id + 52, 0, 16);
	}

	private openTrack(type: StreamType, num: number,
		offset = Math.max(0, this.bytesWritten - this.bufferedPackets * sceMpeg.RING_BUFFER_PACKET_SIZE)) {
		const track = new MpegTrack(type, num, offset, this.startPts);
		this.openReader(track);
		return track;
	}

	private programEnd(offset: number) {
		if (!this.streamSize || offset < this.streamSize) return this.streamSize;
		return offset - offset % this.streamSize + this.streamSize;
	}

	private openReader(track: MpegTrack) {
		const {type, num, startOffset: offset} = track;
		const streamId = 0xe0 | num;
		const substreamId = num | (mpegStreamLayouts[type]?.substreamBase ?? 0);
		const program = new PsmfProgramReader(this.programEnd(offset) - offset, Mpeg.readProgram({mpeg: this, track, offset}),
			Mpeg.notePacket({mpeg: this, track, streamId, audioId: substreamId, foundTrack: false}));
		if (track.video) track.reader = new PsmfVideoReader(program, streamId);
		else if (type === StreamType.Pcm) track.reader = new PsmfPcmReader(program, substreamId);
		else if (type === StreamType.Data) track.reader = new PsmfUserdataReader(program, substreamId);
		else if (type === StreamType.PrivateData) track.reader = new PsmfPrivateDataReader(program, substreamId);
		else if (type === StreamType.Atrac || type === StreamType.Audio) track.reader = new PsmfAtracReader(program, num);
	}

	private retainsPackets(track: MpegTrack) {
		if (track.type === StreamType.PrivateData) return true;
		const listed = track.type === StreamType.Pcm ? this.pcmStreams :
			track.type === StreamType.Data ? this.userdataStreams : this.audioStreams;
		return track.video || track.requested || !listed || listed.includes(track.num);
	}

	requestTrack(id: number, video: boolean) {
		let track = this.streams.get(id);
		if (!track || track.video !== video || !track.reader) return;
		// Some multilingual movies list only the first language in the PSMF header.
		// Start an unlisted reader at the oldest retained sector on its first request.
		if (!this.retainsPackets(track)) {
			track.active = false;
			track = this.openTrack(track.type, track.num);
			this.streams.set(id, track);
		}
		track.requested = true;
		return track;
	}

	availablePackets(ring: Pick<RingBuffer, 'packets' | 'packetsAvail'>) {
		return ring.packets - (this.bytesWritten ? this.bufferedPackets : ring.packetsAvail);
	}

	unregisterStream(id: number) {
		const track = this.streams.get(id);
		if (!track) return;
		this.discardTrack(track);
		this.streams.delete(id);
		this.updateAvailablePackets();
	}

	private discardTrack(track: MpegTrack) {
		track.active = false;
		for (const [address, prepared] of this.units) if (prepared.track === track) this.units.delete(address);
	}

	flushStream(id: number) {
		const track = this.streams.get(id);
		if (!track) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		this.discardTrack(track);
		const replacement = this.openTrack(track.type, track.num, this.bytesWritten);
		replacement.requested = track.requested;
		replacement.needsPackets = true;
		this.streams.set(id, replacement);
		if (track.type === StreamType.PrivateData) this.resetPrivateDataProgress(id);
		const flags = id + streamFlagsOffset;
		this.memory.writeInt32(flags, this.memory.readUInt32(flags) & ~4);
		this.updateAvailablePackets();
		return 0;
	}

	allocAvcEsBuf() {
		for (const id of [1, 2]) {
			if (this.avcBuffers.has(id)) continue;
			this.avcBuffers.add(id);
			return id;
		}
		return 0;
	}

	flush() {
		const streams = Array.from(this.streams);
		this.clearStreams();
		if (!this.videoCodec) this.resetVideo();
		this.bytesWritten = 0;
		this.bufferedPackets = 0;
		if (this.ring) this.ring.packetsRead = this.ring.packetsWritten = this.ring.packetsAvail = 0;
		for (const [id, track] of streams) {
			if (track.type === StreamType.PrivateData) this.resetPrivateDataProgress(id);
			this.streams.set(id, this.openTrack(track.type, track.num));
		}
	}

	close() {
		this.clearStreams();
		this.resetVideo();
	}

	private clearStreams() {
		this.pictures = [];
		this.generation++;
		this.putting = false;
		for (const track of this.streams.values()) track.active = false;
		this.streams.clear();
		this.units.clear();
		this.nalUnits?.clear();
	}

	resetVideo() {
		this.pictures = [];
		this.videoGeneration++;
		this.decoder?.close();
		this.decoder = this.opening = undefined;
		this.rawVideo?.reset();
		this.legacyPictureTiming = undefined;
		this.legacyPicturePending = false;
		this.nalUnits?.clear();
		this.videoCodec?.resetOutput();
	}

	completeLegacyPicture(bytes: Uint8Array, frame: AvcFrame | undefined, ycbcr: boolean) {
		if (!this.ringAddress || this.legacyPicturePending) return frame;
		// The 1.04 MPEG work area has no MediaAvcContext, but its PSMF stream still carries picture timing.
		const timing = this.legacyPictureTiming ??= new AvcPictureTiming();
		let outputDelay: number | undefined;
		try { outputDelay = timing.readAccessUnit(bytes).picture?.output; }
		catch { /* Keep the normal decoder output when timing metadata cannot be read. */ }
		if (!frame && outputDelay === 0) frame = this.decoder?.flush(ycbcr);
		this.legacyPicturePending = !frame;
		return frame;
	}

	async openAndDecodeVideo(bytes: Uint8Array, ycbcr: boolean) {
		const generation = this.videoGeneration;
		const decoder = await (this.opening ??= OpenH264Decoder.create().then(decoder => {
			if (this.videoGeneration !== generation) decoder.close();
			else {
				this.decoder = decoder;
				this.opening = undefined;
			}
			return decoder;
		}, error => {
			if (this.videoGeneration === generation) this.opening = undefined;
			throw error;
		}));
		if (this.videoGeneration !== generation) return;
		return decoder.decode(bytes, ycbcr);
	}

	getAu(track: MpegTrack, address: number) {
		// Skip still consumes the unit and reports its timestamps and size.
		// Keep the mode in guest memory across reader resets and save states.
		const skip = this.skipsAu(track);
		if (skip) this.units.delete(address);
		const prepared = this.units.get(address);
		if (prepared?.track === track) return prepared.unit;
		const unit = track.next;
		if (unit) {
			this.nalUnits?.delete(address & Memory.MASK);
			if (!skip) this.units.set(address, {track, unit});
			this.consumeAu(track, unit);
		} else if (!track.needsPackets) {
			// On demand, finish parsing resident packets before the PSP
			// deadline even if the host has not run any promise callbacks.
			this.prefetch(track);
		}
		return unit;
	}

	skipsAu(track: MpegTrack) {
		const flags = this.memory.readInt32(this.streamAddress(track.type, track.num) + streamFlagsOffset);
		return (flags & 1) !== 0 || (flags >= 0 && (flags & 2) !== 0);
	}

	peekAu(track: MpegTrack) {
		this.prefetch(track);
		return track.next;
	}

	firstPendingSector(track: MpegTrack) {
		if (track.firstPendingPacket === undefined) this.prefetch(track);
		const offset = track.firstPendingPacket;
		// Absolute offsets retain the order when the ring's physical addresses wrap.
		return offset === undefined ? undefined : Math.floor((track.startOffset + offset) / sceMpeg.RING_BUFFER_PACKET_SIZE);
	}

	peekAvcPacket(track: MpegTrack, index: number) {
		let packet = track.pendingPacket(index);
		if (!packet) this.prefetch(track);
		const reader = track.reader;
		if (!(reader instanceof PsmfVideoReader)) return;
		packet ??= track.pendingPacket(index);
		while (!packet && !track.ended && reader.canBufferPacket()) {
			const step = reader.readVideoPacket(true).next();
			if (!step.done) throw new Error('Unexpected asynchronous MPEG ring read');
			if (!step.value) break;
			packet = track.pendingPacket(index);
		}
		if (!packet || packet.payload) return packet?.payload;
		// A save state from before payload tracking can still have this PES in the live ring.
		const ring = this.ring!;
		const capacity = ring.packets * sceMpeg.RING_BUFFER_PACKET_SIZE;
		const absolute = track.startOffset + packet.offset;
		const size = packet.end - packet.offset;
		if (!capacity || absolute < this.bytesWritten - capacity || absolute + size > this.bytesWritten) return;
		const position = absolute % capacity;
		const head = Math.min(size, capacity - position);
		const payload = new Uint8Array(size);
		payload.set(this.memory.readBytes(ring.data + position, head));
		if (head < size) payload.set(this.memory.readBytes(ring.data, size - head), head);
		return payload;
	}

	nextAvcRecoveryPoint(id: number) {
		const track = this.streams.get(id);
		if (!this.ring || !track || !(track.reader instanceof PsmfVideoReader)) return SceKernelErrors.ERROR_MPEG_INVALID_VALUE;
		const step = track.reader.readRecoveryPoint().next();
		if (!step.done) throw new Error('Unexpected asynchronous MPEG ring read');
		const point = step.value;
		track.next = undefined;
		track.needsPackets = point === null;
		track.ended = point === undefined;
		track.consumePendingPackets(point?.offset ?? Infinity);
		this.consumeThrough(track, point?.end ?? Math.min(this.bytesWritten, this.programEnd(track.startOffset)) - track.startOffset);
		this.memory.sw(id + 16, 0x7fff);
		this.memory.sw(id + 44, 0);
		const flags = id + streamFlagsOffset;
		this.memory.sw(flags, this.memory.lwu(flags) & ~4);
		return point ? 0 : SceKernelErrors.ERROR_MPEG_NO_NEXT_DATA;
	}

	consumeAu(track: MpegTrack, unit: PsmfAccessUnit) {
		track.next = undefined;
		if (track.reader instanceof PsmfVideoReader) track.reader.consumePreparedFrame();
		track.consumePendingPackets(unit.endOffset);
		this.consumeThrough(track, unit.endOffset);
		// A partial following unit must not release its sector during this call.
		Microtask.queue(() => this.prefetch(track));
	}

	private prefetch(track: MpegTrack) {
		// The PSMF length describes one pass. A guest can keep the stream
		// registered and feed the opening pack again through the same ring.
		// Each track crosses the boundary independently, without rewinding
		// the producer or replaying sectors that have not been refilled.
		if (track.active && track.ended) {
			const end = this.programEnd(track.startOffset);
			const ring = this.ring, sector = sceMpeg.RING_BUFFER_PACKET_SIZE;
			if (!ring || !end || end % sector || track.readOffset !== end || end >= this.bytesWritten) return;
			const address = ring.data + end % (ring.packets * sector);
			if (this.memory.readUInt32(address) !== 0xba010000) return; // MPEG pack start, 00 00 01 BA
			track.restart(end, this.startPts);
			this.openReader(track);
		}
		track.prefetch(() => {
			// End-of-stream padding can occupy the last transport sector after the final access unit.
			this.consumeThrough(track, Math.min(this.bytesWritten, this.programEnd(track.startOffset)) - track.startOffset);
		});
	}

	private consumeThrough(track: MpegTrack, offset: number) {
		// A split access unit can finish after its first sector has already been reused.
		if (track.startOffset + offset <= track.readOffset) return;
		track.readOffset = track.startOffset + offset;
		this.updateAvailablePackets();
	}

	addPackets(count: number) {
		const ring = this.ring!;
		ring.packetsRead += count;
		ring.packetsWritten += count;
		this.bytesWritten += count * sceMpeg.RING_BUFFER_PACKET_SIZE;
		this.updateAvailablePackets();
		for (const track of this.streams.values()) if (track.needsPackets) this.prefetch(track);
	}

	private updateAvailablePackets() {
		const ring = this.ring;
		if (!ring) return;
		let oldest = this.bytesWritten;
		for (const track of this.streams.values()) {
			if (track.reader && this.retainsPackets(track)) oldest = Math.min(oldest, track.readOffset);
		}
		// The ring's public counters record input. The Media Engine owns the decoded packet cursor.
		this.bufferedPackets = ring.packetsWritten - Math.floor(oldest / sceMpeg.RING_BUFFER_PACKET_SIZE);
	}

	private read(track: MpegTrack, offset: number, size: number) {
		const ring = this.ring;
		const end = this.programEnd(track.startOffset);
		if (!ring || !track.active || offset >= end) return new ArrayBuffer(0);
		if (offset >= this.bytesWritten) {
			// The demuxer owns copies of all preceding bytes, including incomplete units.
			// Let the producer refill the ring even if the next boundary needs more data.
			this.consumeThrough(track, this.bytesWritten - track.startOffset);
			return null;
		}
		const capacity = ring.packets * sceMpeg.RING_BUFFER_PACKET_SIZE;
		const position = offset % capacity;
		const count = Math.min(size, this.bytesWritten - offset, end - offset, capacity - position);
		return this.memory.readArrayBuffer(ring.data + position, count);
	}
}

class MpegTrack {
	active = true;
	requested = false;
	needsPackets = false;
	get video() { return this.type === StreamType.Avc; }
	reader?: PsmfVideoReader | PsmfAtracReader | PsmfPcmReader | PsmfUserdataReader | PsmfPrivateDataReader;
	audio?: Atrac3plusDecoder;
	next?: PsmfAccessUnit;
	ended = false;
	private pendingPackets?: {offset: number; end: number; payload?: Uint8Array}[];

	readOffset: number;

	constructor(readonly type: StreamType, readonly num: number, public startOffset: number, private nextPts: number) {
		this.readOffset = startOffset;
	}

	restart(offset: number, pts: number) {
		this.startOffset = offset;
		this.nextPts = pts;
		this.ended = false;
		this.pendingPackets = undefined;
	}

	get firstPendingPacket() { return this.pendingPackets?.[0]?.offset; }
	pendingPacket(index: number) { return this.pendingPackets?.[index]; }

	notePendingPacket(packet: PsmfPacket) {
		const offset = packet.payloadOffset;
		(this.pendingPackets ??= []).push({offset, end: offset + packet.payload.length, payload: this.video ? packet.payload : undefined});
	}

	consumePendingPackets(end: number) {
		const pending = this.pendingPackets;
		while (pending?.length && pending[0].end <= end) pending.shift();
	}

	prefetch(onEnd: () => void) {
		if (!this.reader || !this.active || this.ended || this.next) return;
		let read;
		try {
			read = this.reader instanceof PsmfVideoReader ? this.reader.readFrame(false).next() : this.reader.readFrame().next();
		} catch {
			this.ended = true;
			return;
		}
		if (!read.done) throw new Error('Unexpected asynchronous MPEG ring read');
		const frame = read.value;
		this.needsPackets = frame === null;
		if (frame === null) return;
		this.ended = !frame;
		if (!frame) return onEnd();
		if (this.type === StreamType.Atrac || this.type === StreamType.Audio) {
			frame.pts ??= this.nextPts;
			frame.dts = frame.pts;
			this.nextPts = frame.pts + PSMF_AUDIO_DURATION;
		}
		this.next = frame;
	}
}

function writeAuTimestamps(au: Stream, pts: number, dts: number) {
	au.slice().writeUInt32(Math.floor(pts / 0x100000000)).writeUInt32(pts)
		.writeUInt32(Math.floor(dts / 0x100000000)).writeUInt32(dts);
}

function writeAu(au: Stream, attributes: Stream | null, unit: PsmfAccessUnit, video: boolean) {
	writeAuTimestamps(au, unit.pts ?? -1, unit.dts ?? -1);
	au.sliceFrom(20).writeUInt32(unit.bytes.length);
	if (attributes && attributes.available >= 4) attributes.writeUInt32(unit.attributes ?? Number(video && !unit.endsPacket));
	return 0;
}

class SceMpegAvcMode extends Struct {
	@StructInt32 mode: number = 0;
    @StructInt32 pixelformat: number = 0;
}

class RingBuffer extends Struct {
	@StructInt32_l packets: number = 0
    @StructInt32_l packetsRead: number = 0
    @StructInt32_l packetsWritten: number = 0
    @StructInt32_l packetsAvail: number = 0 // pspsdk: unk2, noxa: iUnk0
    @StructInt32_l packetSize: number = 0 // 2048
    @StructUInt32_l data: number = 0 // address, ring buffer
    @StructUInt32_l callback_addr: number = 0 // see sceMpegRingbufferPut
    @StructInt32_l callback_args: number = 0
    @StructInt32_l dataUpperBound: number = 0
    @StructInt32_l semaID: number = 0 // unused?
    @StructInt32_l mpeg: number = 0 // pointer to mpeg struct, fixed up in sceMpegCreate
	// Note: not available in all versions.
    @StructInt32_l gp: number = 0
}

const ringMpegOffset = RingBuffer.struct.offsetOfField('mpeg');
const ringGpOffset = RingBuffer.struct.offsetOfField('gp');
const ringPacketsAvailOffset = RingBuffer.struct.offsetOfField('packetsAvail');

registerStateTypes('hle.mpeg', {Mpeg, MpegTrack, RingBuffer});
