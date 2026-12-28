import {logger} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {CPUSTATE, I32, nativeFunction, STRING, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {CpuState} from "../../core/cpu/cpu_core";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {Callback} from "../manager/callback";
import {LoadExecApiType} from '../loadExecApiType';

const console = logger.named('module.LoadExecForUser');

export class LoadExecForUser {
    constructor(private context: EmulatorContext) { }

    private exitCallback?: Callback;

	@nativeFunction(0x05572A5F, 150)
	@U32 sceKernelExitGame(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
        console.info('sceKernelExitGame');
		thread.stop('sceKernelExitGame');
		this.context.threadManager.exitGame(0);
		state.throwEndCycles()
        return 0;
	}

	@nativeFunction(0x2AC9954B, 150)
	@U32 sceKernelExitGameWithStatus(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
		return this.sceKernelExitGame(thread, state);
	}

	@nativeFunction(0xBD2F1094, 150)
	@I32 sceKernelLoadExec(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
		const apiType = path === 'disc0:/PSP_GAME/SYSDIR/BOOT.BIN' ? LoadExecApiType.GameBoot : LoadExecApiType.GameEboot;
		return this.loadExecutable(path, params, thread, apiType, false);
	}

	loadExecutable(path: string | null, params: number, thread: Thread, apiType: number, kernelAddresses: boolean) {
		if (path === null) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
		if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const args = this.readArguments(params, kernelAddresses);
		if (typeof args === 'number') return args;
		return this.context.loadExec?.(path, args, apiType) ?? Errors.ERROR_KERNEL_UNKNOWN_MODULE_FILE;
	}

	readArguments(params: number, kernelAddresses: boolean) {
		if (!params) return undefined;
		const memory = this.context.memory;
		if ((!kernelAddresses && params >= 0x80000000) || !memory.isValidRange(params, 16)) {
			return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		if (memory.readUInt32(params) < 16) return Errors.ERROR_KERNEL_ILLEGAL_SIZE;
		const size = memory.readUInt32(params + 4);
		const address = memory.readUInt32(params + 8);
		if (size && ((!kernelAddresses && address >= 0x80000000) || !memory.isValidRange(address, size))) {
			return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		return size ? memory.getPointerU8Array(address, size).slice() : new Uint8Array(0);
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
