import {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {CPUSTATE, I32, nativeFunction, U32} from "../utils";

const SLOT_COUNT = 32;

interface PowerHandler {
    address: number;
    argument: number;
    gp: number;
}

export class sceSuspendForKernel {
    private readonly suspend = new Map<number, PowerHandler>();
    private readonly resume = new Map<number, PowerHandler>();

    constructor(private context: EmulatorContext) {}

    @nativeFunction(0x91A77137, 150)
    @I32 sceKernelRegisterSuspendHandler(@CPUSTATE state: CpuState, @I32 slot: number, @U32 address: number, @I32 argument: number) {
        return this.register(this.suspend, state, slot, address, argument);
    }

    @nativeFunction(0xB43D1A8C, 150)
    @I32 sceKernelRegisterResumeHandler(@CPUSTATE state: CpuState, @I32 slot: number, @U32 address: number, @I32 argument: number) {
        return this.register(this.resume, state, slot, address, argument);
    }

    @nativeFunction(0x8F58B1EC, 150)
    @I32 sceKernelDispatchSuspendHandlers(@CPUSTATE state: CpuState, @I32 event: number) {
        return this.dispatch(this.suspend, state, event);
    }

    @nativeFunction(0x0AB0C6F3, 150)
    @I32 sceKernelDispatchResumeHandlers(@CPUSTATE state: CpuState, @I32 event: number) {
        return this.dispatch(this.resume, state, event);
    }

    private register(active: Map<number, PowerHandler>, state: CpuState, slot: number, address: number, argument: number) {
        if (slot < 0 || slot >= SLOT_COUNT) return -1;
        if (!address) active.delete(slot);
        else if (address % 4 || !state.memory.isValidRange(address, 4)) return -1;
        else active.set(slot, {address, argument, gp: state.GP});
        return 0;
    }

    private dispatch(active: Map<number, PowerHandler>, state: CpuState, event: number) {
        for (let slot = 0; slot < SLOT_COUNT; slot++) {
            const handler = active.get(slot);
            if (handler) this.context.interop.execute(state, handler.address, [event, handler.argument], handler.gp);
        }
        return 0;
    }
}
