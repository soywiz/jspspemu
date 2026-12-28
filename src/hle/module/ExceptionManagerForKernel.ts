import type {EmulatorContext} from "../../emu/context";
import {Memory} from "../../core/memory";
import {SceKernelErrors} from "../SceKernelErrors";
import type {Thread} from "../manager/thread";
import {nativeFunction, THREAD, U32} from "../utils";

const handlerNotFound = 0x80020033;
const handlerAlreadyRegistered = 0x80020034;

export class ExceptionManagerForKernel {
	constructor(private readonly context: EmulatorContext) { }

	@nativeFunction(0x565C0B0E, 150)
	@nativeFunction(0x0A998599, 660)
	@U32 sceKernelRegisterDefaultExceptionHandler(@U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const {memory} = this.context;
		if (!address || (address & 3) || !memory.isValidRange(address, 12)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		const {manager} = thread;
		const handlers = manager.defaultExceptionHandlers ??= [];
		const physical = address & Memory.MASK;
		if (memory.lwu(address) || handlers.some(header => (header & Memory.MASK) === physical)) {
			return handlerAlreadyRegistered;
		}
		memory.sw(address, manager.defaultExceptionHandler);
		handlers.unshift(address);
		return 0;
	}

	@nativeFunction(0x27E6A663, 660)
	@U32 sceKernelGetActiveDefaultExceptionHandler(@THREAD thread: Thread) {
		return thread.isKernelMode ? thread.manager.defaultExceptionHandler : SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
	}

	@nativeFunction(0x409DBB53, 660)
	@U32 sceKernelReleaseDefaultExceptionHandler(@U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const handlers = thread.manager.defaultExceptionHandlers;
		const physical = address & Memory.MASK;
		const index = handlers?.findIndex(header => (header & Memory.MASK) === physical) ?? -1;
		if (!handlers || index < 0) return handlerNotFound;
		const {memory} = this.context;
		if (index > 0) {
			const next = handlers[index + 1];
			memory.sw(handlers[index - 1], next === undefined ? 0 : next + 8);
		}
		memory.sw(handlers[index], 0);
		handlers.splice(index, 1);
		return 0;
	}
}
