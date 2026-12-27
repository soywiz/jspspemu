import {CpuConfig, CpuSpecialAddresses, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {getMemoryInstance} from '../../src/core/memory';
import {PspRtc} from '../../src/core/rtc';
import {EmulatorContext} from '../../src/emu/context';
import {Interop} from '../../src/hle/manager/interop';
import {MemoryManager} from '../../src/hle/manager/memory';
import {ModuleManager} from '../../src/hle/manager/module';
import {registerModulesAndSyscalls} from '../../src/hle/pspmodules';

const nextStubAddress = new WeakMap<EmulatorContext, number>();

export function syscallFixture(interpreted: boolean, context = new EmulatorContext(), threadState?: CpuState) {
    const memory = context.memory ??= getMemoryInstance();
    context.memoryManager ??= new MemoryManager(context.kernelObjects, memory.mainRamSize);
    context.interop ??= new Interop();
    context.rtc ??= new PspRtc();
    const syscalls = threadState?.syscallManager ?? new SyscallManager(context);
    if (!context.moduleManager) {
        context.moduleManager = new ModuleManager(context);
        registerModulesAndSyscalls(syscalls, context.moduleManager);
    }
    const modules = context.moduleManager;
    const state = threadState ?? new CpuState(memory, syscalls, new CpuConfig(interpreted));
    const stubs = new Map<string, number>();
    const call = (library: string, nid: number, ...args: number[]) => {
        const key = `${library}/${nid}`;
        let address = stubs.get(key);
        if (address === undefined) {
            const fn = modules.findByName(library)?.getByNid(nid);
            if (!fn) throw new Error(`Missing export ${library}/0x${nid.toString(16)}`);
            const id = syscalls.register(fn);
            address = nextStubAddress.get(context) ?? 0x08810000;
            nextStubAddress.set(context, address + 8);
            memory.writeInt32(address, 0x03e00008); // jr $ra
            memory.writeInt32(address + 4, (id << 6) | 0x0c); // syscall in the import stub's delay slot
            stubs.set(key, address);
        }
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        state.setPC(address);
        args.forEach((value, index) => state.setGPR(4 + index, value));
        CpuExecutor.executeAtPCAsync(state);
        return state.V0 >>> 0;
    };
    return {memory, state, modules, call};
}
