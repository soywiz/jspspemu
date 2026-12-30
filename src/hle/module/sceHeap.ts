import {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {Heap} from "../manager/heap";
import {memoryBlockAlignment, OutOfMemoryError} from "../manager/memory";
import {SceKernelErrors} from "../SceKernelErrors";
import {CPUSTATE, I32, nativeFunction, PTR, U32} from "../utils";

const HIGH_MEMORY = 0x4000;
const AUTO_EXTEND = 1;
const HEAP_HEADER_SIZE = 128;
const LEGACY_HEAP_HEADER_SIZE = 96;
const CREATE_HEAP = 0x7DE281C2;
const GET_MALLINFO = 0x2A0C2009;
const MALLINFO_SIZE = 40;

export class sceHeap {
    private heaps = new Map<number, Heap>();

    constructor(private context: EmulatorContext) {}

    @nativeFunction(CREATE_HEAP, 500)
    @U32 sceHeapCreateHeap(@PTR name: Stream | null, @U32 size: number, @U32 attributes: number, @PTR _options: Stream | null) {
        const partition = this.context.memoryManager.userPartition;
        if (!name || !name.available || size === 0 || size > partition.size) return 0;
        const label = name.readStringz(31);
        const reserve = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        const version = this.getGuestHeapModule()?.moduleInfo.moduleVersion;
        const header = version !== undefined && version < 0x0107 ? LEGACY_HEAP_HEADER_SIZE : HEAP_HEADER_SIZE;
        const high = (attributes & HIGH_MEMORY) !== 0;
        try {
            const backing = high
                ? partition.allocateHigh(reserve, label, memoryBlockAlignment)
                : partition.allocateLow(reserve, label, memoryBlockAlignment);
            const heap = new Heap(backing, reserve, header, attributes & AUTO_EXTEND ? reserve : 0, high);
            this.heaps.set(heap.address, heap);
            return heap.address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0x70210B73, 500)
    @I32 sceHeapDeleteHeap(@U32 address: number) {
        const heap = this.heaps.get(address);
        if (!heap) return SceKernelErrors.ERROR_INVALID_ID;
        heap.delete();
        this.heaps.delete(address);
        return 0;
    }

    @nativeFunction(0xA8E102A0, 500)
    @U32 sceHeapAllocHeapMemory(@U32 address: number, @U32 size: number) {
        const heap = this.heaps.get(address);
        return heap ? heap.allocate(size, 4) : SceKernelErrors.ERROR_INVALID_ID;
    }

    @nativeFunction(0x2B7299D8, 500)
    @U32 sceHeapAllocHeapMemoryWithOption(@U32 address: number, @U32 size: number, @PTR options: Stream | null) {
        return this.heaps.get(address)?.allocate(size, this.getAlignment(options)) ?? 0;
    }

    @nativeFunction(0x0E875980, 500)
    @U32 sceHeapReallocHeapMemory(@U32 address: number, @U32 memory: number, @I32 size: number) {
        return this.heaps.get(address)?.reallocate(memory, size, 4, this.context.memory) ?? 0;
    }

    @nativeFunction(0x1C84B58D, 500)
    @U32 sceHeapReallocHeapMemoryWithOption(@U32 address: number, @U32 memory: number, @I32 size: number, @PTR options: Stream | null) {
        return this.heaps.get(address)?.reallocate(memory, size, this.getAlignment(options), this.context.memory) ?? 0;
    }

    @nativeFunction(0x2ABADC63, 500)
    @I32 sceHeapFreeHeapMemory(@U32 address: number, @U32 memory: number) {
        const heap = this.heaps.get(address);
        if (!heap) return SceKernelErrors.ERROR_INVALID_ID;
        return heap.free(memory) ? 0 : SceKernelErrors.ERROR_INVALID_POINTER;
    }

    @nativeFunction(0x4929B40D, 500)
    @I32 sceHeapGetTotalFreeSize(@U32 address: number) {
        return this.heaps.get(address)?.freeSize ?? SceKernelErrors.ERROR_INVALID_ID;
    }

    @nativeFunction(GET_MALLINFO, 500)
    @I32 sceHeapGetMallinfo(@U32 address: number, @U32 output: number, @CPUSTATE state: CpuState) {
        const heap = this.heaps.get(address);
        const memory = this.context.memory;
        const validOutput = !(output & 3) && memory.isValidRange(output, MALLINFO_SIZE);
        // A loaded libheap can also create heaps through its own internal entry points.
        if (!heap && !(address & 3) && memory.isValidRange(address, 4) && memory.lwu(address) === address + 1) {
            const module = this.getGuestHeapModule();
            const target = module?.getGuestFunction('sceHeap', GET_MALLINFO);
            if (module && target !== undefined) {
                if (!validOutput) return SceKernelErrors.ERROR_INVALID_POINTER;
                return this.context.interop.execute(state, target, [address, output], module.moduleInfo.gp);
            }
        }
        if (!heap) return SceKernelErrors.ERROR_INVALID_ID;
        if (!validOutput) return SceKernelErrors.ERROR_INVALID_POINTER;
        const {total, allocations, regions, free} = heap.statistics;
        const info = memory.getPointerStream(output, MALLINFO_SIZE)!;
        info.writeInt32(total).writeInt32(allocations).writeInt32(0).writeInt32(regions).writeInt32(total)
            .writeInt32(0).writeInt32(0).writeInt32(total - free).writeInt32(free).writeInt32(0);
        return 0;
    }

    private getGuestHeapModule() {
        const modules = this.context.moduleManager;
        const create = modules.findGuestFunction('sceHeap', CREATE_HEAP);
        const id = create === undefined ? undefined : modules.findGuestModuleIdBySegment(create);
        return id === undefined ? undefined : modules.getGuestModule(id);
    }

    @nativeFunction(0x7012BBDD, 500)
    @I32 sceHeapIsAllocatedHeapMemory(@U32 address: number, @U32 memory: number) {
        if (!this.context.memory.isValidRange(memory, 1)) return SceKernelErrors.ERROR_INVALID_POINTER;
        return Number(this.heaps.get(address)?.has(memory) ?? false);
    }

    private getAlignment(options: Stream | null) {
        if (!options) return 4;
        if (options.available < 8 || options.readUInt32() < 8) return 0;
        const alignment = options.readUInt32() || 4;
        return alignment >= 4 && (alignment & (alignment - 1)) === 0 ? alignment : 0;
    }
}
