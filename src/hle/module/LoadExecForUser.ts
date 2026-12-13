import {logger} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {CPUSTATE, I32, nativeFunction, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {CpuState} from "../../core/cpu/cpu_core";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Callback} from "../manager/callback";

const console = logger.named('module.LoadExecForUser');

export class LoadExecForUser {
    constructor(private context: EmulatorContext) { }

    private exitCallback?: Callback;

    @nativeFunction(0xBD2F1094, 150)
	@U32 sceKernelExitGame(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
        console.info('sceKernelExitGame');
		thread.stop('sceKernelExitGame');
		this.context.threadManager.exitGame(0);
		state.throwEndCycles()
        return 0;
	}

	@nativeFunction(0x05572A5F, 150)
    @U32 sceKernelExitGame2(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
		console.info("Call stack:");
		state.printCallstack(this.context.symbolLookup);
		//this.context.instructionCache.functionGenerator.getInstructionUsageCount().forEach((item) => { console.log(item.name, ':', item.count); });

		console.info('sceKernelExitGame2');
		this.context.threadManager.exitGame(0);
		thread.stop('sceKernelExitGame2');
        state.throwEndCycles();
    }

    @nativeFunction(0x4AC57943, 150)
    @U32 sceKernelRegisterExitCallback(@I32 callbackId: number) {
        const callback = this.context.callbackManager.get(callbackId);
        if (!callback) return this.context.compiledSdkVersion >= 0x03090500 ? Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT : 0;
        this.exitCallback = callback;
        return 0;
    }

    @nativeFunction(0x362A956B, 150)
    @I32 LoadExecForUser_362A956B() {
        const callback = this.exitCallback;
        if (!callback || this.context.callbackManager.get(callback.id) !== callback) return Errors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        const memory = this.context.memory;
        const argument = callback.argument >>> 0;
        if ((argument & 3) || !memory.isValidAddress(argument - 8) || !memory.isValidAddress(argument - 1)) {
            return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        if (memory.readUInt32(argument - 8) >= 4) return Errors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        const params = memory.readUInt32(argument - 4);
        if ((params & 3) || !memory.isValidAddress(params) || !memory.isValidAddress(params + 11)) {
            return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        if (memory.readUInt32(params) < 12) return Errors.ERROR_KERNEL_ILLEGAL_SIZE;
        memory.writeInt32(params + 4, 0);
        memory.writeInt32(params + 8, -1);
        return 0;
    }
}
