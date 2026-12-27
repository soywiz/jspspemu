import type {CpuState} from '../../core/cpu/cpu_core';
import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {CPUSTATE, I32, nativeFunction, U32} from '../utils';

const handlerSize = 0x40;
const handlerMask = 0x08;
const handlerCallback = 0x0C;
const handlerGp = 0x10;
const handlerBusy = 0x14;
const handlerNext = 0x18;

export class sceSysEventForKernel {
    private first = 0;

    constructor(private context: EmulatorContext) {}

    private validHandler(address: number) {
        const {memory} = this.context;
        return (address & 3) === 0 && memory.isValidAddress(address) &&
            memory.isValidAddress(address + handlerSize - 1) && memory.availableAfterAddress(address) >= handlerSize;
    }

    private *handlers() {
        const {memory} = this.context;
        const visited = new Set<number>();
        for (let address = this.first; this.validHandler(address); address = memory.lwu(address + handlerNext)) {
            const physical = address & Memory.MASK;
            // Handler links are in guest memory and can be modified by the guest.
            if (visited.has(physical) || visited.size === 0x10000) break;
            visited.add(physical);
            yield address;
        }
    }

    @nativeFunction(0x68D55505, 150)
    @U32 sceKernelReferSysEventHandler() { return this.first; }

    @nativeFunction(0xAEB300AE, 150)
    @I32 sceKernelIsRegisterSysEventHandler(@U32 handler: number) {
        for (const address of this.handlers()) {
            if ((address & Memory.MASK) === (handler & Memory.MASK)) return 1;
        }
        return 0;
    }

    @nativeFunction(0xCD9E4BB5, 150)
    @I32 sceKernelRegisterSysEventHandler(@CPUSTATE state: CpuState, @U32 handler: number) {
        if (!this.validHandler(handler)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (this.sceKernelIsRegisterSysEventHandler(handler)) return SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER;
        const {memory} = this.context;
        memory.sw(handler + handlerGp, state.GP);
        memory.sb(handler + handlerBusy, 0);
        memory.sw(handler + handlerNext, this.first);
        this.first = handler;
        return 0;
    }

    @nativeFunction(0xD7D3FDCD, 150)
    @I32 sceKernelUnregisterSysEventHandler(@U32 handler: number) {
        if (!this.validHandler(handler)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const {memory} = this.context;
        if (memory.lbu(handler + handlerBusy)) return -1;
        let previous = 0;
        for (const address of this.handlers()) {
            if ((address & Memory.MASK) === (handler & Memory.MASK)) {
                const next = memory.lwu(address + handlerNext);
                if (previous) memory.sw(previous + handlerNext, next);
                else this.first = next;
                return 0;
            }
            previous = address;
        }
        return SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER;
    }

    @nativeFunction(0x36331294, 150)
    @I32 sceKernelSysEventDispatch(@CPUSTATE state: CpuState, @U32 mask: number, @I32 event: number,
        @U32 name: number, @U32 parameter: number, @U32 result: number, @I32 stopOnError: number, @U32 stoppedAt: number) {
        const {memory} = this.context;
        if (stoppedAt && ((stoppedAt & 3) !== 0 || !memory.isValidRange(stoppedAt, 4))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        for (const address of this.handlers()) {
            if ((memory.lwu(address + handlerMask) & mask) === 0 || memory.lbu(address + handlerBusy)) continue;
            const callback = memory.lwu(address + handlerCallback);
            if ((callback & 3) !== 0 || !memory.isValidRange(callback, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
            memory.sb(address + handlerBusy, 1);
            try {
                const status = this.context.interop.execute(state, callback, [event, name, parameter, result], memory.lwu(address + handlerGp));
                if ((status | 0) < 0 && stopOnError) {
                    if (stoppedAt) memory.sw(stoppedAt, address);
                    return status;
                }
            } finally {
                memory.sb(address + handlerBusy, 0);
            }
        }
        return 0;
    }
}
