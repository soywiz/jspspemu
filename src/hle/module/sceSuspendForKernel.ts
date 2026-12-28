import {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {CPUSTATE, I32, nativeFunction, THREAD, U32} from "../utils";
import {scePower} from "./scePower";
import type {Thread} from "../manager/thread";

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

    private get power() { return this.context.moduleManager.getByName('scePower').getInstance(scePower)!; }

    @nativeFunction(0xEADB1BD7, 150)
    @I32 sceKernelPowerLock(@I32 type: number) { return this.power.changePowerLock(type, 'kernel', 1); }

    @nativeFunction(0x3AEE7261, 150)
    @I32 sceKernelPowerUnlock(@I32 type: number) { return this.power.changePowerLock(type, 'kernel', -1); }

    @nativeFunction(0xB53B2147, 150)
    @I32 sceKernelPowerLockForUser(@I32 type: number, @THREAD thread?: Thread) { return this.power.scePowerLock(type, thread); }

    @nativeFunction(0xC7C928C7, 150)
    @I32 sceKernelPowerUnlockForUser(@I32 type: number) { return this.power.scePowerUnlock(type); }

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
        return this.dispatch(this.resume, state, event, true);
    }

    private register(active: Map<number, PowerHandler>, state: CpuState, slot: number, address: number, argument: number) {
        if (slot < 0 || slot >= SLOT_COUNT) return -1;
        if (!address) active.delete(slot);
        else if (address % 4 || !state.memory.isValidRange(address, 4)) return -1;
        else active.set(slot, {address, argument, gp: state.GP});
        return 0;
    }

    private dispatch(active: Map<number, PowerHandler>, state: CpuState, event: number, reverse = false) {
        for (let index = 0; index < SLOT_COUNT; index++) {
            const slot = reverse ? SLOT_COUNT - 1 - index : index;
            const handler = active.get(slot);
            if (handler) this.context.interop.execute(state, handler.address, [event, handler.argument], handler.gp);
        }
        return 0;
    }
}
