import {Memory} from "../../core/memory";
import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {compareBytes} from "../libc";
import {memoryBlockAlignment, MemoryPartition, OutOfMemoryError} from "../manager/memory";
import {I32, nativeFunction, PTR, U32} from "../utils";

export class SysclibForUser {
    private readonly allocations = new Map<number, MemoryPartition>();

    constructor(private context: EmulatorContext) {}

    @nativeFunction(0x4C0FE24C, 150)
    @U32 user_malloc(@U32 size: number) { return this.user_memalign(memoryBlockAlignment, size); }

    @nativeFunction(0xB19C939A, 150)
    @U32 user_memalign(@U32 alignment: number, @U32 size: number) {
        return this.allocate(this.context.memoryManager.userPartition, 'user_malloc', alignment, size, true);
    }

    allocateKernel(size: number) {
        return this.allocate(this.context.memoryManager.kernelPartition, 'oe_malloc', memoryBlockAlignment, size, false);
    }

    private allocate(partition: MemoryPartition, name: string, alignment: number, size: number, fromHigh: boolean) {
        if (!size || size > partition.size || (alignment & (alignment - 1)) !== 0) return 0;
        const reserve = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        const aligned = Math.max(alignment, memoryBlockAlignment);
        try {
            const range = fromHigh ? partition.allocateHigh(reserve, name, aligned) : partition.allocateLow(reserve, name, aligned);
            this.allocations.set(range.low & Memory.MASK, range);
            return range.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0xA65E8BC4, 150)
    @nativeFunction(0x12BC667F, 150)
    @I32 oe_free(@U32 address: number) {
        const physical = address & Memory.MASK;
        const range = this.allocations.get(physical);
        if (range) {
            range.deallocate();
            this.allocations.delete(physical);
        }
        return 0;
    }

    @nativeFunction(0xBC7554DF, 150)
    @I32 strcasecmp(@PTR a: Stream | null, @PTR b: Stream | null) { return compareBytes(a, b, Infinity, true, true); }

    @nativeFunction(0xAC7554DF, 150)
    @I32 strncasecmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 count: number) {
        return compareBytes(a, b, count, true, true);
    }

    @nativeFunction(0x7F8A6F23, 150)
    @I32 bcmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 count: number) {
        return Number(compareBytes(a, b, count, false) !== 0);
    }
}
