import type {CpuState} from '../../core/cpu/cpu_core';
import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, STRING, THREAD, U32} from '../utils';
import {ModuleMgrForUser} from './ModuleMgrForUser';

const moduleInfoSize = 0x9c;

export class KUBridge {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x24331850, 150)
    @I32 kuKernelGetModel() {
        return pspModelForMemory(this.context.memory).kernelId;
    }

    @nativeFunction(0x219DE4D2, 150)
    @I32 kuKernelIcacheInvalidateAll(@CPUSTATE state: CpuState) {
        state.icache.invalidateAll();
        return 0;
    }

    @nativeFunction(0x4C25EA72, 150)
    @I32 kuKernelLoadModule(@STRING path: string | null, @U32 flags: number, @U32 options: number, @THREAD thread: Thread) {
        const loader = this.context.moduleManager.getByName('ModuleMgrForUser').getInstance(ModuleMgrForUser)!;
        return loader.sceKernelLoadModule(path, flags, options, thread);
    }

    @nativeFunction(0x4B321167, 150)
    @I32 kuKernelFindModuleByName(@U32 nameAddress: number, @U32 destination: number) {
        const {memory, moduleManager} = this.context;
        if (!memory.isValidAddress(nameAddress) || !memory.isValidAddress(destination) ||
            memory.availableAfterAddress(destination) < moduleInfoSize) return -1;

        const bytes = memory.getPointerU8Array(nameAddress, Math.min(29, memory.availableAfterAddress(nameAddress)));
        const end = bytes.indexOf(0);
        if (end < 0) return -1;
        const name = String.fromCharCode(...bytes.subarray(0, end));
        const descriptor = moduleManager.getGuestModuleDescriptor(moduleManager.findGuestModuleIdByName(name));
        if (!descriptor) return -2;
        memory.copy(descriptor, destination, moduleInfoSize);
        return 0;
    }
}
