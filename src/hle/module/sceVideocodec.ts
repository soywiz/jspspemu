import {Memory} from '../../core/memory';
import type {AvcFrame} from '../../core/openh264';
import type {EmulatorContext} from '../../emu/context';
import {AvcPictureTiming} from '../../format/avc';
import type {AvcAccessUnitInfo} from '../../format/avc';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks} from '../../global/utils';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import type {MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {I32, THREAD, U32, nativeFunction} from '../utils';
import {registerStateTypes} from "../../global/state_callback";
import {avcTileSizes, untileAvcYCbCr} from './mpeg_ycbcr';

const contextMagic = 0x05100601;
const contextSize = 0x60;
const edramAddress = 0x14;
const edramSize = 0x18;
const edramToken = 0x5c;
const recordSize = 0xa4;
const pictureSlots = 4;
const descriptorSize = 0x2c;

export class sceVideocodec {
    private readonly allocations = new Map<number, MemoryPartition>();

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xC01EC829, 150)
    @I32 sceVideocodecOpen(@U32 address: number, @I32 type: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize) || (type !== 0 && type !== 1)) return -1;
        memory.writeInt32(address, contextMagic);
        memory.writeInt32(address + 8, type === 0 ? 1 : 0);
        memory.writeInt32(address + edramSize, type === 0 ? 0x3c2c : 0x264c);
        memory.writeInt32(address + 0x20, type === 0 ? 0x15c00 : 0xb69e3);
        const output = memory.readUInt32(address + 0x10);
        if (type === 0 && memory.isValidRange(output, 8)) {
            memory.writeInt32(output, 0x1f6400);
            memory.writeInt32(output + 4, 0x15c00);
        }
        return this.wait(thread, 96);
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
        const key = address & Memory.MASK;
        const allocation = this.allocations.get(key);
        if (allocation?.allocated) allocation.deallocate();
        this.allocations.delete(key);
        memory.writeInt32(address + edramAddress, 0);
        memory.writeInt32(address + edramToken, 0);
        return this.wait(thread, 66);
    }

    @nativeFunction(0x26927D19, 150)
    @I32 sceVideocodecGetVersion(@U32 address: number, @I32 _type: number, @THREAD thread: Thread) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, contextSize)) return -1;
        memory.writeInt32(address + 4, 0x78);
        return this.wait(thread, 94);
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

    private wait(thread: Thread, microseconds: number) {
        return thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled ? 0 :
            thread.delay(microseconds, AcceptCallbacks.NO, 0);
    }

    @nativeFunction(0x627B7D42, 150)
    @U32 sceVideocodecGetSEI(@U32 address: number, @I32 type: number) {
        const codec = this.context.avcContexts.get(address & 0x3fffffff);
        if (!codec || type !== 0) return Errors.ERROR_AVCODEC_INVALID_DATA;
        return codec.copySupplementalInfo();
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
        this.writeSupplementalInfo(current, accessUnit);
        if (accessUnit.sequence?.vui) this.writeVui(accessUnit.sequence.vui);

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
        this.previousIntra = pending || !frame ? accessUnit.intra : undefined;
        return frame;
    }

    resetOutput() {
        this.output = undefined;
        this.previousIntra = undefined;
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

    private writeVui(vui: NonNullable<NonNullable<AvcAccessUnitInfo['sequence']>['vui']>) {
        const info = this.memory.getPointerDataView(this.vui, 0x64);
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

    private writeSupplementalInfo(data: Uint8Array, unit: AvcAccessUnitInfo) {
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
}

registerStateTypes('hle.avc', {MediaAvcContext});
