import type {CpuState} from '../../core/cpu/cpu_core';
import type {Memory} from '../../core/memory';
import {registerStatePrototype} from '../../global/state_callback';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Interop} from './interop';
import {MemoryManager, MemoryPartition, OutOfMemoryError} from './memory';
import type {Thread} from './thread';

interface KernelTlsSlot {
    size: number;
    callback: number;
    argument: number;
    gp: number;
    blocks: Map<Thread, MemoryPartition>;
}

export class KernelTlsManager {
    private readonly slots = new Array<KernelTlsSlot | null>(16).fill(null);
    private readonly releasing = new Set<Thread>();

    constructor(private memory: Memory, private memoryManager: MemoryManager, private interop: Interop) {}

    allocate(size: number, callback: number, argument: number, gp: number) {
        if (size <= 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
        if (callback && ((callback & 3) !== 0 || !this.memory.isValidRange(callback, 4))) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const index = this.slots.indexOf(null);
        if (index < 0) return SceKernelErrors.ERROR_KERNEL_KTLS_IS_FULL;
        this.slots[index] = {size, callback, argument, gp, blocks: new Map()};
        return index;
    }

    free(index: number) {
        const slot = this.slots[index];
        if (!slot) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_KTLS;
        if (slot.blocks.size) return SceKernelErrors.ERROR_KERNEL_KTLS_IS_BUSY;
        this.slots[index] = null;
        return 0;
    }

    address(index: number, thread: Thread, allocate: boolean) {
        const slot = this.slots[index];
        if (!slot) return 0;
        const existing = slot.blocks.get(thread);
        if (existing) return existing.low;
        if (!allocate || this.releasing.has(thread)) return 0;
        try {
            const block = this.memoryManager.userPartition.allocateLow(slot.size, 'Kernel TLS', 4);
            this.memory.memset(block.low, 0, block.size);
            slot.blocks.set(thread, block);
            return block.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    releaseOwnedBy(thread: Thread, state: CpuState) {
        if (this.releasing.has(thread)) return;
        this.releasing.add(thread);
        try {
            for (const slot of this.slots) {
                if (!slot) continue;
                const block = slot.blocks.get(thread);
                if (!block) continue;
                try {
                    if (slot.callback) this.interop.execute(state, slot.callback, [block.low, slot.argument], slot.gp);
                } finally {
                    slot.blocks.delete(thread);
                    block.deallocate();
                }
            }
        } finally {
            this.releasing.delete(thread);
        }
    }
}

registerStatePrototype('KernelTlsManager', KernelTlsManager.prototype);
