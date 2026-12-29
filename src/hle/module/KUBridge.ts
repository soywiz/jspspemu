import type {CpuState} from '../../core/cpu/cpu_core';
import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, STRING, THREAD, U32} from '../utils';
import {ModuleMgrForUser} from './ModuleMgrForUser';

const moduleInfoSize = 0x9c;

export class KUBridge {
    private static readonly completeCall = registerStateCallback('kubridge.completeCall', (
        {thread, argumentsAddress}: {thread: Thread; argumentsAddress: number}, result: number, resultHigh: number,
    ) => {
        const state = thread.state;
        state.memory.sw(argumentsAddress + 0x30, result);
        state.memory.sw(argumentsAddress + 0x34, resultHigh);
        state.V0 = state.V1 = 0;
    });

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x24331850, 150)
    @I32 kuKernelGetModel() {
        return pspModelForMemory(this.context.memory).kernelId;
    }

    @nativeFunction(0x219DE4D2, 150)
    @I32 kuKernelIcacheInvalidateAll(@CPUSTATE state: CpuState) {
        state.icache.invalidateGuestAll();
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

    @nativeFunction(0x9060F69D, 150)
    @I32 kuKernelCall(@U32 address: number, @U32 argumentsAddress: number, @THREAD thread: Thread) {
        const state = thread.state;
        const {memory} = state;
        // The PSP EABI passes eight words in registers and the remaining four on the stack.
        const stack = ((state.SP & ~15) - 16) >>> 0;
        if (((address | argumentsAddress) & 3) !== 0 || !memory.isValidRange(address, 4) ||
            !memory.isValidRange(argumentsAddress, 0x38) || !memory.isValidRange(stack, 16)) return -1;

        const args = Array.from({length: 12}, (_, index) => memory.lw(argumentsAddress + index * 4));
        return state.continueAfterSyscall(() => {
            thread.beginCallback(address, args.slice(0, 8), KUBridge.completeCall({thread, argumentsAddress}));
            thread.state.SP = stack;
            for (let index = 0; index < 4; index++) memory.sw(stack + index * 4, args[index + 8]);
        });
    }
}
