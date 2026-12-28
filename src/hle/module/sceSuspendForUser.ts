import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {Thread} from "../manager/thread";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {scePower} from "./scePower";

export class sceSuspendForUser {
	constructor(private context: EmulatorContext) { }

    private get power() { return this.context.moduleManager.getByName('scePower').getInstance(scePower)!; }

    @nativeFunction(0x3E0271D3, 150)
    @I32 sceKernelVolatileMemLock(@THREAD thread: Thread, @I32 mode: number, @PTR address: Stream | null, @PTR size: Stream | null) {
        return this.context.memoryManager.volatileMemory.lock(thread, mode, address, size, true);
    }

    @nativeFunction(0xA14F40B2, 150)
    @I32 sceKernelVolatileMemTryLock(@THREAD thread: Thread, @I32 mode: number, @PTR address: Stream | null, @PTR size: Stream | null) {
        return this.context.memoryManager.volatileMemory.lock(thread, mode, address, size, false);
    }

    @nativeFunction(0xA569E425, 150)
    @I32 sceKernelVolatileMemUnlock(@THREAD thread: Thread, @I32 mode: number) {
        return this.context.memoryManager.volatileMemory.unlock(thread, mode);
    }

    @nativeFunction(0xEADB1BD7, 150)
    @U32 sceKernelPowerLock(@U32 type: number, @THREAD thread?: Thread) { return this.power.scePowerLock(type, thread); }

    @nativeFunction(0x3AEE7261, 150)
    @U32 sceKernelPowerUnlock(@U32 type: number) { return this.power.scePowerUnlock(type); }

    @nativeFunction(0x090CCB3F, 150)
    @U32 sceKernelPowerTick(@U32 type: number) { return this.power.scePowerTick(type); }
}
