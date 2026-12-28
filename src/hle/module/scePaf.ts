import type {CpuState} from '../../core/cpu/cpu_core';
import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {memoryBlockAlignment, MemoryPartition, OutOfMemoryError} from '../manager/memory';
import {CPUSTATE, I32, nativeFunction, PTR, U32, VOID} from '../utils';
import {SysclibForKernel} from './SysclibForKernel';

export class scePaf {
    private readonly allocations = new Map<number, MemoryPartition>();

    constructor(private context: EmulatorContext) { }

    private get libc() {
        return this.context.moduleManager.getByName('SysclibForKernel').getInstance(SysclibForKernel)!;
    }

    @nativeFunction(0x0FCDFA1E, 150)
    @U32 malloc(@U32 size: number) { return this.memalign(memoryBlockAlignment, size); }

    @nativeFunction(0x0C2CD696, 150)
    @U32 memalign(@U32 alignment: number, @U32 size: number) {
        const partition = this.context.memoryManager.userPartition;
        if (!size || size > partition.size || !alignment || (alignment & (alignment - 1))) return 0;
        const reserved = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        try {
            const block = partition.allocateLow(reserved, 'scePaf', Math.max(alignment, memoryBlockAlignment));
            this.allocations.set(block.low, block);
            return block.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0x71B92320, 150)
    @VOID free(@U32 address: number) {
        const physical = address & Memory.MASK;
        const block = this.allocations.get(physical);
        if (block) {
            block.deallocate();
            this.allocations.delete(physical);
        }
    }

    @nativeFunction(0x9A418CCC, 150)
    @nativeFunction(0xB4652CFE, 150)
    @U32 memcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
        return this.libc.memcpy(destination, source, size);
    }

    @nativeFunction(0xBB89C9EA, 150)
    @nativeFunction(0xD9E2D6E1, 150)
    @U32 memset(@U32 destination: number, @I32 value: number, @U32 size: number) {
        return this.libc.memset(destination, value, size);
    }

    @nativeFunction(0x9CD6C5F4, 150)
    @nativeFunction(0xB05D9677, 150)
    @I32 memcmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 size: number) { return this.libc.memcmp(a, b, size); }

    @nativeFunction(0x1F02DD65, 150)
    @nativeFunction(0x706ABBFF, 150)
    @U32 strncpy(@U32 destination: number, @PTR source: Stream | null, @U32 count: number) {
        return this.libc.strncpy(destination, source, count);
    }

    @nativeFunction(0x3C4BC2CD, 150)
    @I32 strtol(@U32 address: number, @PTR end: Stream | null, @I32 radix: number) { return this.libc.strtol(address, end, radix); }

    @nativeFunction(0xA138A376, 660)
    @I32 sprintf(@CPUSTATE state: CpuState, @PTR output: Stream | null, @PTR format: Stream | null) {
        return this.libc.sprintf(state, output, format);
    }
}
