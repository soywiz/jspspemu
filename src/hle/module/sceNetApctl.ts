import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, U32} from "../utils";

export class sceNetApctl {
    private initialized = false;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xE2F91F9B, 150)
    @I32 sceNetApctlInit(@I32 stackSize: number, @I32 priority: number) {
        if (this.initialized) return SceKernelErrors.ERROR_NET_APCTL_ALREADY_INITIALIZED;
        this.initialized = true;
        return 0;
    }

    @nativeFunction(0xB3EDD0EC, 150)
    @I32 sceNetApctlTerm() {
        this.initialized = false;
        return 0;
    }

    @nativeFunction(0x5DEAC81B, 150)
    @I32 sceNetApctlGetState(@U32 address: number) {
        if (!this.initialized) return SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED;
        const memory = this.context.memory;
        if ((address & 3) !== 0 || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < 4) {
            return SceKernelErrors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        }
        memory.sw(address, 0); // PSP_NET_APCTL_STATE_DISCONNECTED
        return 0;
    }
}
