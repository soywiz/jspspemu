import {DataCacheOperation} from '../../core/cpu_data_cache';
import {Memory} from '../../core/memory';
import type {MediaEngine} from '../../core/media_engine';
import {OpenH264Decoder} from '../../core/openh264';
import type {AvcFrame} from '../../core/openh264';
import type {EmulatorContext} from '../../emu/context';
import {AvcPictureTiming} from '../../format/avc';
import type {AvcAccessUnitInfo} from '../../format/avc';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import type {MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {I32, THREAD, U32, nativeFunction} from '../utils';
import {registerStateCallback, registerStateTypes} from '../../global/state_callback';
import {RawAvcVideo} from './avc_playback';
import {avcTileSizes, tileAvcYCbCr, untileAvcYCbCr} from './mpeg_ycbcr';

const contextMagic = 0x05100601;
const contextSize = 0x60;
const edramAddress = 0x14;
const edramSize = 0x18;
const edramToken = 0x5c;
const recordSize = 0xa4;
const pictureSlots = 4;
const descriptorSize = 0x2c;

interface AvcPicturePlanes {
    width: number;
    height: number;
    yuv: NonNullable<AvcFrame['yuv']>;
}

function prepareOutputPlanes(mediaEngine: MediaEngine, store: MemoryPartition | undefined, sizes: number[]) {
    const length = outputPlaneBytes(sizes);
    if (!store?.allocated || store.size < length) {
        // Avoid the low address range shared with the CPU's scratchpad.
        const replacement = mediaEngine.allocateMemoryBlock(length, true);
        if (!replacement) return;
        if (store?.allocated) store.deallocate();
        store = replacement;
    }
    return {...readOutputPlanes(mediaEngine, store.low, sizes), store};
}

function alignedPlaneSize(size: number) { return (size + 63) & ~63; }

function outputPlaneBytes(sizes: number[]) {
    return sizes.reduce((total, size) => total + alignedPlaneSize(size), 0);
}

function readOutputPlanes(mediaEngine: MediaEngine, start: number, sizes: number[]) {
    let next = start;
    const addresses = sizes.map(size => {
        const pointer = next;
        next += alignedPlaneSize(size);
        return pointer;
    });
    const planes = sizes.map((size, index) => mediaEngine.readLocalRam(addresses[index], size)!);
    return {addresses, planes};
}

interface CodecDecode {
    codec: sceVideocodec;
    session: VideoCodecSession;
    address: number;
    output: number;
    input: number;
    bytes: Uint8Array;
    cancelWait?: () => void;
}

class VideoCodecSession {
    readonly playback = new RawAvcVideo();
    readonly metadata = new Map<number, AvcAccessUnitInfo>();
    readonly stores: MemoryPartition[] = [];
    decoder?: OpenH264Decoder;
    pending?: CodecDecode;
    lastUnit?: AvcAccessUnitInfo;
    initialized = false;
    pictureMemory?: {width: number; height: number; slotSize: number; store: MemoryPartition};
    frameCount = 0;
    width = 0;
    height = 0;

    constructor(readonly type: number) { }

    reset() {
        this.pending = undefined;
        this.decoder?.close();
        this.decoder = undefined;
        this.playback.reset();
        this.metadata.clear();
        this.lastUnit = undefined;
    }

    close() {
        this.reset();
        if (this.pictureMemory?.store.allocated) this.pictureMemory.store.deallocate();
        this.pictureMemory = undefined;
        this.freeDynamicStores();
    }

    freeDynamicStores() {
        for (const store of this.stores) if (store?.allocated) store.deallocate();
        this.stores.length = 0;
    }
}

export class sceVideocodec {
    private readonly allocations = new Map<number, MemoryPartition>();
    private readonly sessions = new Map<number, VideoCodecSession>();

    private static readonly completeDecode = registerStateCallback('videocodec.completeDecode', (job: CodecDecode) =>
        job.codec.completeDecode(job));
    private static readonly cancelDecode = registerStateCallback('videocodec.cancelDecode', (job: CodecDecode) => {
        if (job.session.pending === job) job.session.pending = undefined;
        job.cancelWait?.();
    });

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xC01EC829, 150)
    @I32 sceVideocodecOpen(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        const result = this.openContext(address, type);
        if (result !== 0) return result;
        this.context.memory.writeInt32(address, contextMagic);
        return this.wait(thread, 96);
    }

    openContext(address: number, type: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize) || (type !== 0 && type !== 1)) return -1;
        this.openSession(address, type);
        memory.writeInt32(address + 8, type === 0 ? 1 : 0);
        memory.writeInt32(address + edramSize, type === 0 ? 0x3c2c : 0x264c);
        memory.writeInt32(address + 0x20, type === 0 ? 0x15c00 : 0xb69e3);
        const output = memory.readUInt32(address + 0x10);
        if (type === 0 && memory.isValidRange(output, 8)) {
            memory.writeInt32(output, 0x1f6400);
            memory.writeInt32(output + 4, 0x15c00);
        }
        return 0;
    }

    @nativeFunction(0x2D31F5B1, 150)
    @I32 sceVideocodecGetEDRAM(@U32 address: number, @I32 _type: number, @THREAD thread: Thread) {
        const {memory, mediaEngine} = this.context;
        if (!memory.isValidRange(address, contextSize)) return -1;
        const key = address & Memory.MASK;
        if (memory.readUInt32(address + edramToken) || this.allocations.get(key)?.allocated) {
            return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        }
        const requested = memory.readUInt32(address + edramSize);
        if (requested > 0xffffffff - 63) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        const allocation = mediaEngine.allocateMemoryBlock(((requested + 63) | 63) >>> 0);
        if (!allocation) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        this.allocations.set(key, allocation);
        memory.writeInt32(address + edramAddress, allocation.low);
        memory.writeInt32(address + edramToken, allocation.low);
        return this.wait(thread, 146);
    }

    @nativeFunction(0x4F160BF4, 150)
    @I32 sceVideocodecReleaseEDRAM(@U32 address: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize)) return -1;
        if (!memory.readUInt32(address + edramToken)) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        this.freeEDRAM(address);
        return this.wait(thread, 66);
    }

    private freeEDRAM(address: number) {
        const key = address & Memory.MASK;
        const allocation = this.allocations.get(key);
        if (allocation?.allocated) allocation.deallocate();
        this.allocations.delete(key);
        const {memory} = this.context;
        memory.writeInt32(address + edramAddress, 0);
        memory.writeInt32(address + edramToken, 0);
    }

    @nativeFunction(0x26927D19, 150)
    @I32 sceVideocodecGetVersion(@U32 address: number, @I32 _type: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize)) return -1;
        memory.writeInt32(address + 4, 0x78);
        return this.wait(thread, 94);
    }

    @nativeFunction(0x17099F0A, 150)
    @I32 sceVideocodecInit(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize) || (type !== 0 && type !== 1)) return -1;
        this.openSession(address, type).initialized = true;
        memory.writeInt32(address + 12, memory.readUInt32(address + edramAddress) + 8);
        return this.wait(thread, 26600);
    }

    @nativeFunction(0x745A7B7A, 150)
    @I32 sceVideocodecSetMemory(@U32 address: number, @I32 type: number) {
        return this.setPictureOutput(address, type, DataCacheOperation.WritebackInvalidate);
    }

    @nativeFunction(0x893B32B1, 150)
    @I32 sceVideocodecSetMode(@U32 address: number, @I32 type: number) {
        // Raw YCbCr mode publishes the output descriptor without dropping the CPU's cached copy.
        return this.setPictureOutput(address, type, DataCacheOperation.Writeback);
    }

    private setPictureOutput(address: number, type: number, cacheOperation: DataCacheOperation) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize)) return Errors.ERROR_PRIV_REQUIRED;
        if (type !== 0) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        const output = memory.readUInt32(address + 0x10);
        if (!memory.isValidRange(output, 0x28)) return Errors.ERROR_PRIV_REQUIRED;
        if (memory.readUInt32(address) > contextMagic) return Errors.ERROR_AVC_VIDEO_BAD_VERSION;
        if (cacheOperation === DataCacheOperation.Writeback) memory.maintainDataCache(cacheOperation, output, 0x28);
        const result = this.configurePictureMemory(address);
        if (result === -4) return Errors.ERROR_AVC_VIDEO_FATAL;
        if (result !== 0) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        if (cacheOperation === DataCacheOperation.WritebackInvalidate) memory.maintainDataCache(cacheOperation, output, 0x28);
        return 0;
    }

    configurePictureMemory(address: number) {
        const {memory, mediaEngine} = this.context;
        const session = this.sessions.get(address & Memory.MASK);
        if (session?.type !== 0 || session.pending || !memory.isValidRange(address, contextSize)) return -1;
        // Earlier snapshots only recorded the instance pointer that Init wrote into the guest context.
        if (!(session.initialized ?? Boolean(memory.readUInt32(address + 12)))) return -1;

        const width = memory.readUInt32(address + 0x40), height = memory.readUInt32(address + 0x44);
        if (!width || !height || width > 720 || height > 576 || ((width | height) & 15) ||
            memory.readUInt32(address + 0x48) !== 2 || memory.readUInt32(address + 0x4c) !== 0) return -1;

        const slotSize = outputPlaneBytes(avcTileSizes(width, height));
        const previous = session.pictureMemory?.store;
        const length = slotSize * pictureSlots;
        const store = previous?.allocated && previous.size >= length ? previous : mediaEngine.allocateMemoryBlock(length, true);
        if (!store) return -4;
        if (previous?.allocated && previous !== store) previous.deallocate();
        session.freeDynamicStores();
        session.pictureMemory = {width, height, slotSize, store};
        memory.writeInt32(address + 8, 0);
        return 0;
    }

    @nativeFunction(0xDBA273FA, 150)
    @I32 sceVideocodecDecode(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        const {memory, mediaEngine} = this.context;
        const session = this.sessions.get(address & Memory.MASK);
        if (!session || session.type !== type || !memory.isValidRange(address, contextSize)) return -1;
        if (session.pending) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        const output = memory.readUInt32(address + 16);
        memory.writeInt32(address + 8, 0);
        if (!memory.isValidRange(output, 108)) return -1;
        const input = memory.readUInt32(address + 36);
        const size = memory.readInt32(address + 40);
        if (type === 0 && size <= 0) return Errors.ERROR_AVC_VIDEO_FATAL;
        const bytes = size > 0 && (mediaEngine.readLocalRam(input, size) ??
            (memory.isValidRange(input, size) ? memory.readBytes(input, size) : undefined));
        if (!bytes) {
            if (type === 0) this.publishTiled(session, address, output, []);
            else this.publishPlanar(session, address, output, input, size);
            return 0;
        }
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) {
            return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const delay = session.width && session.height ? Math.ceil(3400 * session.width * session.height / (480 * 272)) : 3400;
        const wait = thread.delay(delay, AcceptCallbacks.NO);
        const job: CodecDecode = {codec: this, session, address, output, input, bytes: bytes.slice(), cancelWait: wait.cancel};
        session.pending = job;
        const complete = sceVideocodec.completeDecode(job);
        const result = session.decoder ? PromiseFast.ensure(wait.promise).thenFast(complete) :
            Promise.all([OpenH264Decoder.create().then(decoder => {
                if (session.pending !== job) decoder.close();
                else session.decoder = decoder;
            }), wait.promise]).then(complete, () => {
                if (session.pending === job) session.pending = undefined;
                job.cancelWait?.();
                return Errors.ERROR_AVCODEC_DECODE_FAILED;
            });
        return new WaitingThreadInfo('sceVideocodecDecode', session, result, AcceptCallbacks.NO, Compensate.NO,
            sceVideocodec.cancelDecode(job)).asInternal();
    }

    @nativeFunction(0xA2F0564E, 150)
    @I32 sceVideocodecStop(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        const session = this.sessions.get(address & Memory.MASK);
        if (!session || session.type !== type || !memory.isValidRange(address, contextSize)) return -1;
        if (session.pending) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        const output = memory.readUInt32(address + 16);
        if (!memory.isValidRange(output, 108)) return -1;
        try {
            if (type === 0) this.publishTiled(session, address, output, session.playback.flush(session.decoder, true));
        } catch {
            return Errors.ERROR_AVC_VIDEO_FATAL;
        } finally {
            session.reset();
        }
        return this.wait(thread, 132);
    }

    @nativeFunction(0x307E6E1C, 150)
    @I32 sceVideocodecDelete(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        if (!this.context.memory.isValidRange(address, contextSize) || (type !== 0 && type !== 1)) return -1;
        const key = address & Memory.MASK;
        this.sessions.get(key)?.close();
        this.sessions.delete(key);
        if (this.allocations.has(key)) this.freeEDRAM(address);
        return this.wait(thread, 21000);
    }

    @nativeFunction(0xD95C24D5, 150)
    @I32 sceVideocodecCopyYCbCr(@U32 address: number, @I32 _type: number) {
        const {memory, mediaEngine} = this.context;
        if (!memory.isValidRange(address, 56)) return -1;
        const width = memory.readUInt32(address), height = memory.readUInt32(address + 4);
        if (!width || !height || width > 720 || height > 576 || ((width | height) & 15)) {
            return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        }
        const sizes = avcTileSizes(width, height);
        // The copy descriptor groups left and right columns instead of alternating them.
        const order = [0, 2, 4, 6, 1, 3, 5, 7];
        const planes: Uint8Array[] = [];
        for (const [index, plane] of order.entries()) {
            const pointer = memory.readUInt32(address + 12 + index * 4);
            const size = sizes[plane];
            const data = !size ? new Uint8Array(0) : memory.isValidRange(pointer, size) ? memory.readBytes(pointer, size) :
                pointer ? mediaEngine.readLocalRam(pointer, size) : undefined;
            if (!data) return -1;
            planes[plane] = data;
        }
        const lumaSize = width * height, chromaSize = lumaSize >> 2;
        const destination = [memory.readUInt32(address + 44), memory.readUInt32(address + 48), memory.readUInt32(address + 52)];
        if (!memory.isValidRange(destination[0], lumaSize) ||
            !memory.isValidRange(destination[1], chromaSize) || !memory.isValidRange(destination[2], chromaSize)) return -1;
        const {y, cb, cr} = untileAvcYCbCr(planes, width, height);
        for (const [index, data] of [y, cb, cr].entries()) memory.writeUint8Array(destination[index], data);
        return 0;
    }

    private openSession(address: number, type: number) {
        const key = address & Memory.MASK;
        this.sessions.get(key)?.close();
        const session = new VideoCodecSession(type);
        this.sessions.set(key, session);
        return session;
    }

    private completeDecode(job: CodecDecode) {
        const {session, address, output, input, bytes} = job;
        if (session.pending !== job || !session.decoder) return Errors.ERROR_AVCODEC_INVALID_DATA;
        session.pending = undefined;
        try {
            if (session.type === 0) {
                const {index, info} = session.playback.prepare(bytes);
                const timestamp = index + 1;
                session.lastUnit = info;
                session.metadata.set(timestamp, info);
                // Bound records for access units that never yield a picture.
                session.metadata.delete(timestamp - 64);
                const frame = session.decoder.decode(bytes, true, timestamp);
                this.publishTiled(session, address, output, session.playback.complete(index, frame, session.decoder, true));
            } else {
                this.publishPlanar(session, address, output, input, bytes.length, session.decoder.decode(bytes, true));
            }
        } catch {
            session.reset();
            return Errors.ERROR_AVC_VIDEO_FATAL;
        }
        return 0;
    }

    private frameStore(session: VideoCodecSession, sizes: number[], slots: number) {
        const slot = session.frameCount % slots;
        const configured = session.pictureMemory;
        if (configured) return readOutputPlanes(this.context.mediaEngine, configured.store.low + slot * configured.slotSize, sizes);
        const output = prepareOutputPlanes(this.context.mediaEngine, session.stores[slot], sizes);
        if (output) session.stores[slot] = output.store;
        return output;
    }

    private publishTiled(session: VideoCodecSession, address: number, output: number, frames: AvcFrame[]) {
        const {memory} = this.context;
        const descriptors = memory.readUInt32(address + 44);
        const records = memory.readUInt32(address + 56);
        const configured = session.pictureMemory;
        const pictures = frames.slice(0, pictureSlots);
        if (configured && pictures.some(frame => frame.width > configured.width || frame.height > configured.height)) {
            throw new RangeError('Decoded picture exceeds the configured Media Engine geometry');
        }
        let published = 0;
        for (const frame of pictures) {
            const descriptor = descriptors + published * descriptorSize;
            if (!descriptors || !frame.yuv || !memory.isValidRange(descriptor, descriptorSize)) break;
            const width = (frame.width + 15) & ~15, height = (frame.height + 15) & ~15;
            const store = this.frameStore(session, avcTileSizes(width, height), pictureSlots);
            if (!store) break;
            tileAvcYCbCr(frame, frame.yuv, store.planes, width, height);
            store.addresses.forEach((value, index) => memory.writeInt32(descriptor + index * 4, value));
            const info = frame.timestamp === undefined ? undefined : session.metadata.get(frame.timestamp);
            if (frame.timestamp !== undefined) session.metadata.delete(frame.timestamp);
            const record = records + published * recordSize * 2;
            const validRecord = records && memory.isValidRange(record, recordSize * 2);
            memory.writeInt32(descriptor + 32, Number(!!info?.intra));
            memory.writeInt32(descriptor + 36, validRecord ? record : 0);
            memory.writeInt32(descriptor + 40, validRecord ? record + recordSize : 0);
            if (validRecord) {
                const bytes = new Uint8Array(recordSize * 2);
                if (info) writeSupplementalInfo(bytes, info);
                memory.writeUint8Array(record, bytes);
            }
            if (!published) {
                session.width = frame.width;
                session.height = frame.height;
                memory.writeInt32(output + 8, frame.width);
                memory.writeInt32(output + 12, frame.height);
                memory.writeInt32(output + 28, 1);
                const vui = memory.readUInt32(address + 48);
                if (info?.sequence?.vui && memory.isValidRange(vui, 0x64)) writeVui(memory, vui, info.sequence.vui);
            }
            published++;
            session.frameCount++;
        }
        if (!published && configured) {
            memory.writeInt32(output + 8, configured.width);
            memory.writeInt32(output + 12, configured.height);
            memory.writeInt32(output + 28, 1);
        }
        memory.writeInt32(output + 32, published);
        memory.writeInt32(output + 36, published ? 0 : 1);
    }

    private publishPlanar(session: VideoCodecSession, address: number, output: number, input: number, size: number, frame?: AvcFrame) {
        const {memory} = this.context;
        const yuv = frame?.yuv;
        const store = yuv && this.frameStore(session, [yuv.y.length, yuv.cr.length, yuv.cb.length], 2);
        const ready = !!(store && frame && yuv);
        for (const [offset, value] of [[0, input], [4, size], [8, memory.readUInt32(address + 56)], [12, 0x40], [16, 0],
            [44, size], [48, ready ? frame.width : 0], [52, ready ? frame.height : 0], [60, ready ? 2 : 1],
            [64, 1], [72, -1], [76, session.frameCount * 0x64], [80, 2997]]) memory.writeInt32(output + offset, value);
        if (ready) {
            const width = frame.width, chroma = (width + 1) >> 1;
            for (const [index, plane] of [yuv.y, yuv.cr, yuv.cb].entries()) {
                store.planes[index].set(plane);
                memory.writeInt32(output + 84 + index * 4, store.addresses[index]);
                memory.writeInt32(output + 96 + index * 4, index ? chroma : width);
            }
            session.width = width;
            session.height = frame.height;
            session.frameCount++;
        }
    }

    private wait(thread: Thread, microseconds: number) {
        return thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled ? 0 :
            thread.delay(microseconds, AcceptCallbacks.NO, 0);
    }

    @nativeFunction(0x627B7D42, 150)
    @U32 sceVideocodecGetSEI(@U32 address: number, @I32 type: number) {
        if (type !== 0) return Errors.ERROR_AVCODEC_INVALID_DATA;
        const {memory, avcContexts} = this.context;
        const key = address & Memory.MASK;
        const codec = avcContexts.get(key);
        if (codec) return codec.copySupplementalInfo();
        const session = this.sessions.get(key);
        if (session?.type !== type || !memory.isValidRange(address, contextSize)) return Errors.ERROR_AVCODEC_INVALID_DATA;
        const destination = memory.readUInt32(address + 0x50);
        if (!memory.isValidRange(destination, recordSize)) return Errors.ERROR_INVALID_POINTER;
        const bytes = new Uint8Array(recordSize);
        if (session.lastUnit) writeSupplementalInfo(bytes, session.lastUnit);
        memory.writeUint8Array(destination, bytes);
        return 0;
    }
}

export class sceMeVideo_driver {
    constructor(private readonly context: EmulatorContext) { }

    private get codec() { return this.context.moduleManager.getByName('sceVideocodec').getInstance(sceVideocodec)!; }

    @nativeFunction(0xC441994C, 660)
    @I32 sceMeVideo_driver_C441994C(@I32 type: number, @U32 address: number) {
        return this.codec.openContext(address, type);
    }

    @nativeFunction(0xE8CD3C75, 660)
    @I32 sceMeVideo_driver_E8CD3C75(@I32 type: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.sceVideocodecInit(address, type, thread);
    }

    @nativeFunction(0x8768915D, 660)
    @I32 sceMeVideo_driver_8768915D(@I32 type: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.sceVideocodecDecode(address, type, thread);
    }

    @nativeFunction(0x4D78330C, 660)
    @I32 sceMeVideo_driver_4D78330C(@I32 type: number, @U32 address: number, @THREAD thread: Thread) {
        return this.codec.sceVideocodecStop(address, type, thread);
    }

    @nativeFunction(0x6D68B223, 660)
    @I32 sceMeVideo_driver_6D68B223(@I32 type: number, @I32 operation: number, @U32 address: number, @THREAD thread: Thread) {
        if (operation === 1 && type === 0) return this.codec.configurePictureMemory(address);
        if (operation === 3 && (type === 0 || type === 1)) return this.codec.sceVideocodecGetVersion(address, type, thread);
        return -1;
    }
}

export class MediaAvcContext {
    private readonly timing = new AvcPictureTiming();
    // The ME alternates its two SEI work buffers and leaves absent payload fields intact.
    private readonly supplemental = [new Uint8Array(recordSize), new Uint8Array(recordSize)];
    private lastIndex = 1;
    private readonly descriptors: number;
    private readonly vui: number;
    // Undefined when the decoder has no previous picture awaiting presentation.
    private previousIntra?: boolean;
    private output?: {width: number; height: number; intra: boolean; records: number; recordsChanged: boolean};
    private pictureStore?: MemoryPartition;
    private pendingPicture?: AvcPicturePlanes;
    pictureDetailsExposed = false;

    constructor(private readonly memory: Memory, readonly address: number, private readonly extended = false) {
        const work = address + 0x80;
        this.descriptors = address + 0xc0;
        this.vui = address + 0x180;
        const context = this.memory.getPointerStream(address, 0x60)!;
        // PSMF mode work-area descriptors for the Media Engine and its maximum picture size.
        for (const value of [contextMagic, 0x78, 0, 0x001b3140, work, 0x001b3140, 0x3c2c, 0x09000000,
            0x15c00, 0x4a000, 0, this.descriptors, this.vui, 0, 0, pictureSlots, 480, 272, 2, 0, 0, 0, 0, 0]) {
            context.writeUInt32(value);
        }
        this.memory.memset(work, 0, this.descriptors - work);
        this.memory.memset(this.descriptors, 0, descriptorSize * pictureSlots);
        this.memory.memset(this.vui, 0, 0x64);
    }

    update(bytes: Uint8Array, frame: AvcFrame | undefined, readPending: () => AvcFrame | undefined) {
        const previous = this.supplemental[this.lastIndex];
        this.lastIndex ^= 1;
        const current = this.supplemental[this.lastIndex];
        this.output = undefined;
        this.memory.writeInt32(this.address + 0x28, bytes.length);

        let accessUnit: AvcAccessUnitInfo;
        try { accessUnit = this.timing.readAccessUnit(bytes); }
        catch { accessUnit = {intra: false}; }
        writeSupplementalInfo(current, accessUnit);
        if (accessUnit.sequence?.vui) writeVui(this.memory, this.vui, accessUnit.sequence.vui);

        // OpenH264 can hold the first picture even when the SEI specifies immediate output.
        // Keep reordered streams on their normal path, including the final DecodeStop.
        const pending = this.previousIntra !== undefined;
        if (!pending && !frame && accessUnit.picture?.output === 0) frame = readPending();
        const intra = this.previousIntra ?? accessUnit.intra;
        const records = this.memory.readUInt32(this.address + 0x38);
        const recordBuffer = this.validBuffer(records, pictureSlots * recordSize * 2) ? records : 0;
        const recordsChanged = recordBuffer !== this.memory.readUInt32(this.descriptors + 0x24);
        for (let i = 0; i < pictureSlots; i++) {
            const descriptor = this.descriptors + i * descriptorSize;
            const record = recordBuffer ? recordBuffer + i * recordSize * 2 : 0;
            this.memory.writeInt32(descriptor + 0x20, Number(i === 0 && !!frame && intra));
            this.memory.writeInt32(descriptor + 0x24, record);
            this.memory.writeInt32(descriptor + 0x28, record ? record + recordSize : 0);
        }
        if (frame) {
            if (recordBuffer) this.memory.writeUint8Array(recordBuffer, pending ? previous : current);
            this.output = {width: frame.width, height: frame.height, intra, records: recordBuffer, recordsChanged};
        }
        this.stagePicture(frame);
        this.previousIntra = pending || !frame ? accessUnit.intra : undefined;
        return frame;
    }

    stagePicture(frame: AvcFrame | undefined) {
        if (this.pictureStore) this.memory.memset(this.descriptors, 0, 32);
        this.pendingPicture = frame?.yuv ? {width: frame.width, height: frame.height, yuv: frame.yuv} : undefined;
        const info = this.address + 0x80;
        if (frame) {
            this.memory.sw(info + 8, frame.width);
            this.memory.sw(info + 12, frame.height);
        }
        this.memory.sw(info + 32, Number(!!frame));
    }

    publishPicture(mediaEngine: MediaEngine) {
        const frame = this.pendingPicture;
        if (!frame) return 0;
        const width = (frame.width + 15) & ~15, height = (frame.height + 15) & ~15;
        const output = prepareOutputPlanes(mediaEngine, this.pictureStore, avcTileSizes(width, height));
        if (!output) return Errors.ERROR_MPEG_NO_MEMORY;
        this.pictureStore = output.store;
        tileAvcYCbCr(frame, frame.yuv, output.planes, width, height);
        output.addresses.forEach((address, plane) => this.memory.sw(this.descriptors + plane * 4, address));
        this.pendingPicture = undefined;
        return 0;
    }

    exposePictureDetails(mediaEngine: MediaEngine) {
        const result = this.publishPicture(mediaEngine);
        if (!result) this.pictureDetailsExposed = true;
        return result;
    }

    resetOutput() {
        this.output = undefined;
        this.previousIntra = undefined;
        this.stagePicture(undefined);
        if (this.pictureStore?.allocated) this.pictureStore.deallocate();
        this.pictureStore = undefined;
    }

    copyDetail(destination: Stream, imageIndex = 0) {
        if (destination.available < 4) return Errors.ERROR_MPEG_INVALID_ADDR;
        destination.writeUInt32(0);
        const output = this.output;
        if (!output || imageIndex !== 0 || destination.available < 0x30) return Errors.ERROR_AVC_VIDEO_INVALID_VALUE;
        const record = output.records;
        for (const value of [Number(output.intra), output.width, output.height, 0, 0, 0, 0,
            1, Number(output.recordsChanged), this.vui, record, record ? record + recordSize : 0]) destination.writeUInt32(value);
        return 0;
    }

    copySupplementalInfo() {
        const destination = this.memory.readUInt32(this.address + 0x50);
        if (!this.validBuffer(destination, recordSize)) return Errors.ERROR_INVALID_POINTER;
        this.memory.writeUint8Array(destination, this.supplemental[this.lastIndex]);
        return 0;
    }

    get supplementalOutputAddress() {
        // The extended work area reserves picture records between VUI and the SEI output.
        return this.extended ? this.vui + 0x80 + 0x540 : 0;
    }

    exportSupplementalInfo(output: Stream) {
        const address = this.supplementalOutputAddress;
        if (!address) return Errors.ERROR_INVALID_POINTER;
        this.memory.writeInt32(this.address + 0x50, address);
        const result = this.copySupplementalInfo();
        if (result === 0) output.writeUInt32(address);
        return result;
    }

    private validBuffer(address: number, size: number) {
        return this.memory.isValidAddress(address) && this.memory.availableAfterAddress(address) >= size;
    }

}

function writeVui(memory: Memory, address: number, vui: NonNullable<NonNullable<AvcAccessUnitInfo['sequence']>['vui']>) {
    const info = memory.getPointerDataView(address, 0x64);
    const byte = (offset: number, value = 0) => info.setUint8(offset, value);
    const word = (offset: number, value = 0) => info.setUint32(offset, value, true);
    byte(0, Number(vui.aspect !== undefined));
    byte(1, vui.aspect);
    word(4, vui.sar?.width);
    word(8, vui.sar?.height);
    byte(12, Number(vui.overscan !== undefined));
    byte(13, vui.overscan);
    byte(14, Number(!!vui.signal));
    byte(15, vui.signal?.format);
    byte(16, vui.signal?.fullRange);
    byte(17, Number(!!vui.signal?.colour));
    byte(18, vui.signal?.colour?.primaries);
    byte(19, vui.signal?.colour?.transfer);
    byte(20, vui.signal?.colour?.matrix);
    byte(21, Number(!!vui.chroma));
    byte(22, Number(!!vui.timing));
    word(24, vui.chroma?.top);
    word(28, vui.chroma?.bottom);
    word(32, vui.timing?.ticks);
    word(36, vui.timing?.scale);
    byte(40, vui.timing?.fixedRate);
    byte(41, Number(!!vui.nal));
    byte(42, Number(!!vui.vcl));
    byte(43, vui.lowDelay);
    byte(44, vui.pictureStructure);
    const delays = vui.nal ?? vui.vcl;
    if (delays) {
        byte(0x48, delays.initialBits - 1);
        byte(0x49, delays.removalBits - 1);
        byte(0x4a, delays.outputBits - 1);
        byte(0x4b, delays.timeOffsetBits);
    }
    for (const [offset, hrd] of [[0x4c, vui.nal], [0x58, vui.vcl]] as const) {
        byte(offset, (hrd?.schedules.length ?? 1) - 1);
        byte(offset + 1, hrd?.bitRateScale);
        byte(offset + 2, hrd?.bufferSizeScale);
        byte(offset + 3, hrd?.schedules[0]?.constant);
        word(offset + 4, hrd?.schedules[0]?.bitRate);
        word(offset + 8, hrd?.schedules[0]?.bufferSize);
    }
}

function writeSupplementalInfo(data: Uint8Array, unit: AvcAccessUnitInfo) {
    const view = new DataView(data.buffer);
    const word = (offset: number, value = 0) => view.setUint32(offset, value, true);
    const {buffering, picture, recovery} = unit;
    word(0, Number(!!buffering) | (Number(!!picture) << 1) | (Number(!!recovery) << 2));
    if (buffering) {
        word(4, buffering.sequenceId);
        word(8, buffering.nal?.[0]?.delay);
        word(12, buffering.nal?.[0]?.offset);
        word(16, buffering.vcl?.[0]?.delay);
        word(20, buffering.vcl?.[0]?.offset);
    }
    if (picture) {
        word(24, picture.removal);
        word(28, picture.output);
        data[32] = picture.structure;
        for (let i = 0; i < picture.clocks.length; i++) {
            const clock = picture.clocks[i];
            data[33 + i] = Number(!!clock);
            if (!clock) continue;
            const offset = 36 + i * 20;
            data.set([clock.type, clock.fieldBased, clock.countingType, clock.full, clock.discontinuity, clock.dropped,
                clock.frames, Number(clock.seconds !== undefined), clock.seconds ?? 0, Number(clock.minutes !== undefined),
                clock.minutes ?? 0, Number(clock.hours !== undefined), clock.hours ?? 0], offset);
            word(offset + 16, clock.timeOffset);
        }
    }
    if (recovery) {
        word(0x60, recovery.frames);
        data.set([recovery.exact, recovery.broken, recovery.sliceGroup], 0x64);
    }
}

registerStateTypes('hle.avc', {MediaAvcContext, VideoCodecSession});
