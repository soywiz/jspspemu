import {CPUSTATE, I32, nativeFunction, PTR, THREAD, U32} from '../utils';
import {CpuState} from '../../core/cpu/cpu_core';
import { EmulatorContext } from '../../emu/context';
import { PixelFormat } from '../../core/pixelformat';
import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {AcceptCallbacks, addressToHex} from "../../global/utils";
import {Thread} from '../manager/thread';
import {
    Int32,
    Int32_l,
    Int64,
    Stringn,
    Struct,
    StructClass,
    StructInt32, StructInt32_l, StructInt64, StructStructStringn,
    StructUInt32, StructUInt32_l,
    UInt32,
    UInt32_l
} from "../../global/struct";
import {Integer64} from "../../global/int64";

export class sceMpeg {
	constructor(private context: EmulatorContext) { }

	static RING_BUFFER_PACKET_SIZE = 0x800;
	private static readonly RING_BUFFER_BYTES_PER_PACKET = sceMpeg.RING_BUFFER_PACKET_SIZE + 0x68;
	static MPEG_MEMSIZE = 64 * 1024;

	@nativeFunction(0x682A619B, 150)
	@U32 sceMpegInit(@THREAD thread: Thread) {
		return this.finishOperation(thread, 750);
	}
	
	@nativeFunction(0x874624D6, 150)
    @U32 sceMpegFinish(@THREAD thread: Thread) {
		this.mpegs.clear();
		return this.finishOperation(thread, 250);
	}

	private finishOperation(thread: Thread, microseconds: number) {
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return 0;
		return thread.delay(microseconds, AcceptCallbacks.NO);
	}

	_sceMpegReadField(name: string, bufferAddr: number, output: Stream, readField: (p: PmfStruct) => number) {
		const buffer = this.context.memory.getPointerStream(bufferAddr)!
		console.log(`${name}: ${addressToHex(bufferAddr)}`);
        const pmf = PmfStruct.struct.createProxy(buffer)
		if (pmf.magic != 'PSMF') { debugger; return SceKernelErrors.ERROR_MPEG_INVALID_VALUE; }
        const result = readField(pmf);
		output.writeInt32(result);
		console.log(`--> ${result}`);
		return 0;
	}

	@nativeFunction(0x21FF80E4, 150)
    @U32 sceMpegQueryStreamOffset(@U32 mpegAddr: number, @U32 bufferAddr: number, @PTR output: Stream) {
		if (!this.isValidMpeg(mpegAddr)) return -1;
		return this._sceMpegReadField('sceMpegQueryStreamOffset', bufferAddr, output, p => p.offset);
	}
	
	@nativeFunction(0x611E9E11, 150)
    @U32 sceMpegQueryStreamSize(@U32 bufferAddr: number, @PTR output: Stream) {
		return this._sceMpegReadField('sceMpegQueryStreamSize', bufferAddr, output, p => p.size);
	}
	
	
	private mode: number = 0
	private pixelformat: PixelFormat = PixelFormat.RGBA_8888;
	
	@nativeFunction(0xA11C7026, 150)
    @U32 sceMpegAvcDecodeMode(@U32 mpegAddr: number, @PTR modeAddr: Stream) {
		if (!this.isValidMpeg(mpegAddr)) return -1;
        const mode = SceMpegAvcMode.struct.createProxy(modeAddr);
        this.mode = mode.mode;
		if ((mode.pixelformat >= PixelFormat.RGBA_5650) && (mode.pixelformat <= PixelFormat.RGBA_8888)) {
			this.pixelformat = mode.pixelformat;
		} else {
			console.warn(`sceMpegAvcDecodeMode(${mode.mode}, ${mode.pixelformat}) invalid pixelformat`);
		}
		return 0;
	}
	
	@nativeFunction(0xA780CF7E, 150)
    @U32 sceMpegMallocAvcEsBuf(@U32 mpegAddr: number) {
		if (!this.isValidMpeg(mpegAddr)) return -1;
		const mpeg = this.mpegs.get(this.readHandle(mpegAddr))!;
		return mpeg.allocAvcEsBuf();
	}
	
	@nativeFunction(0x167AFD9E, 150)
    @U32 sceMpegInitAu(@U32 mpegAddr: number, @U32 bufferAddr: number, @PTR auPointer: Stream) {
		const au = SceMpegAu.struct.createProxy(auPointer);
		au.esBuffer = bufferAddr;
		au.esSize = 2112;
		au.pts = Integer64.fromNumber(0);
		au.dts = Integer64.fromNumber(0);
		return 0;
	}

	@nativeFunction(0xF8DCB679, 150)
    @U32 sceMpegQueryAtracEsSize(@U32 mpegAddr: number, @PTR esSizeAddr: Stream, @PTR outSizeAddr: Stream) {
		esSizeAddr.writeInt32(2112);
		outSizeAddr.writeInt32(8192);
		return 0;
	}
	
	@nativeFunction(0x42560F23, 150)
    @U32 sceMpegRegistStream(@U32 mpegAddr: number, @U32 streamType: StreamType, @U32 streamNum: number) {
		if (!this.isValidMpeg(mpegAddr)) return -1;
        const mpeg = this.mpegs.get(this.readHandle(mpegAddr))!;
        return mpeg.registerStream(streamType, streamNum);
	}
	
	@nativeFunction(0xC132E22F, 150)
    @U32 sceMpegQueryMemSize(@I32 mode: number) {
		return sceMpeg.MPEG_MEMSIZE;
	}

	private isValidMpeg(mpegAddr: number) {
		return this.mpegs.has(this.readHandle(mpegAddr));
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
		if (size < sceMpeg.MPEG_MEMSIZE) return SceKernelErrors.ERROR_MPEG_NO_MEMORY;
		if (!memory.isValidAddress(dataPtr) || memory.availableAfterAddress(dataPtr) < size) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const data = ringbufferAddr ? memory.getPointerStream(ringbufferAddr) : null;
		if (ringbufferAddr && (!data || data.available < RingBuffer.struct.length - 4)) return SceKernelErrors.ERROR_MPEG_INVALID_ADDR;
		const handleAddress = dataPtr + 0x30;
		const handle = memory.getPointerStream(handleAddress, 24)!;
		handle.writeString('LIBMPEG\0' + '001\0');
		handle.writeInt32(-1);
		if (data) {
			const ringBuffer = RingBuffer.struct.createProxy(data);
			ringBuffer.packetsAvail = ringBuffer.packetSize ? ringBuffer.packets - (ringBuffer.dataUpperBound - ringBuffer.data) / ringBuffer.packetSize : 0;
			ringBuffer.mpeg = mpegAddr;
			handle.writeUInt32(ringbufferAddr).writeUInt32(ringBuffer.dataUpperBound);
		}
		memory.writeInt32(mpegAddr, handleAddress);
		this.mpegs.set(handleAddress, new Mpeg());
		return this.finishOperation(thread, 29000);
	}

	@nativeFunction(0x606A4649, 150)
    @U32 sceMpegDelete(@U32 sceMpegPointer: number, @THREAD thread: Thread) {
		if (!this.mpegs.delete(this.readHandle(sceMpegPointer))) return -1;
		return this.finishOperation(thread, 40000);
	}

	@nativeFunction(0xB5F6DC87, 150)
    @U32 sceMpegRingbufferAvailableSize(@PTR buffer: Stream | null) {
        if (!buffer || buffer === Stream.INVALID || buffer.available < RingBuffer.struct.length - 4) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        const ringbuffer = RingBuffer.struct.createProxy(buffer);
        if (!this.isValidMpeg(ringbuffer.mpeg)) return SceKernelErrors.ERROR_MPEG_NOT_YET_INIT;
        return ringbuffer.packets - ringbuffer.packetsAvail;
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
        if (!buffer || buffer === Stream.INVALID || buffer.available < RingBuffer.struct.length) {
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
		buf.gp = state.GP;
		return 0;
	}
	
	@nativeFunction(0x13407F13, 150)
    @U32 sceMpegRingbufferDestruct(@U32 _ringBufferPointer: number) {
		return 0;
	}
	
	private _mpegRingbufferRead() {
		
	}

	@nativeFunction(0xB240A59E, 150)
    @U32 sceMpegRingbufferPut(@PTR ringbufferAddr: Stream, @U32 numPackets: number, @U32 available: number) {
        const state = this.context.currentState;

        //console.log('sceMpegRingbufferPut');
		this._mpegRingbufferRead();
		numPackets = Math.min(numPackets, available);
		if (numPackets <= 0) {
			debugger;
			return 0;
		}

        const ringbuffer = RingBuffer.struct.createProxy(ringbufferAddr.clone());

        //console.log(this.context.memory.getPointerU8Array(ringbuffer.data, ringbuffer.packetSize));
		
		// Execute callback function as a direct MipsCall, no blocking here so no messing around with wait states etc
		if (ringbuffer.callback_addr != 0) {
            const packetsThisRound = Math.min(numPackets, ringbuffer.packets);
            this.context.interop.execute(state, ringbuffer.callback_addr, [
				ringbuffer.data, packetsThisRound, ringbuffer.callback_args
			]);
			console.log(state.V0);
		} else {
			console.warn("sceMpegRingbufferPut: callback_addr zero");
			debugger;
		}
		
		this.mpegs.get(this.readHandle(ringbuffer.mpeg))?.addData(this.context.memory.getPointerU8Array(ringbuffer.data, ringbuffer.packetSize));
		
		return state.V0;
	}

}

enum StreamType {
	Avc = 0,
	Atrac = 1,
	Pcm = 2,
	Data = 3,
	Audio = 15,
}

class Mpeg {
	private streamIdGen: number = 1;
	private avcEsBuf: number = 1;
	
	
	addData(data:Uint8Array) {
		
	}
	
	registerStream(type: StreamType, num: number) {
		return this.streamIdGen++;
	}
	
	allocAvcEsBuf() {
		return this.avcEsBuf++;
	}
}

class SceMpegAvcMode extends Struct {
	@StructInt32 mode: number = 0;
    @StructInt32 pixelformat: number = 0;
}

class SceMpegAu extends Struct {
	@StructInt64 pts: Integer64 = Integer64.ZERO  // presentation time stamp
    @StructInt64 dts: Integer64 = Integer64.ZERO  // decode time stamp
    @StructUInt32 esBuffer: number = 0
    @StructUInt32 esSize: number = 0
}

class PmfStruct extends Struct {
    // PSP info
	@StructStructStringn(4) magic: string = '' // PSMF
	@StructUInt32 version: number = 0
    @StructUInt32 offset: number = 0
    @StructUInt32 size: number = 0
    @StructStructStringn(0x44) _unknown: number = 0
    @StructStructStringn(6) firstTimestampOffset: string = ''
    @StructStructStringn(6) lastTimestampOffset: string = ''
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

