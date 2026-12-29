import type {EmulatorContext} from "../../emu/context";
import {Memory} from "../../core/memory";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import type {PriorityExceptionHandler, Thread, ThreadManager} from "../manager/thread";
import {I32, nativeFunction, THREAD, U32} from "../utils";

const exceptionCount = 32;
const priorityHandlerLimit = 32;

export class ExceptionManagerForKernel {
	constructor(private readonly context: EmulatorContext) { }

	private checkHandlerAddress(address: number, manager: ThreadManager) {
		const {memory} = this.context;
		if (!address || (address & 3) || !memory.isValidRange(address, 12)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
		const physical = address & Memory.MASK;
		if (memory.lwu(address) || manager.defaultExceptionHandlers?.some(header => (header & Memory.MASK) === physical) ||
			Object.values(manager.priorityExceptionHandlers ?? {}).some(chain =>
				chain?.some(handler => (handler.address & Memory.MASK) === physical))) {
			return Errors.ERROR_KERNEL_EXPHANDLER_USED;
		}
		return 0;
	}

	private linkPriorityHandlers(manager: ThreadManager, handlers: readonly PriorityExceptionHandler[]) {
		const {memory} = this.context;
		for (const [index, handler] of handlers.entries()) {
			const next = handlers[index + 1];
			memory.sw(handler.address, next ? next.address + 8 : manager.defaultExceptionHandler);
		}
	}

	private updateDefaultLinks(manager: ThreadManager) {
		for (const handlers of Object.values(manager.priorityExceptionHandlers ?? {})) {
			if (handlers?.length) this.context.memory.sw(handlers[handlers.length - 1].address, manager.defaultExceptionHandler);
		}
	}

	@nativeFunction(0x565C0B0E, 150)
	@nativeFunction(0x0A998599, 660)
	@U32 sceKernelRegisterDefaultExceptionHandler(@U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const {manager} = thread;
		const error = this.checkHandlerAddress(address, manager);
		if (error) return error;
		this.context.memory.sw(address, manager.defaultExceptionHandler);
		(manager.defaultExceptionHandlers ??= []).unshift(address);
		this.updateDefaultLinks(manager);
		return 0;
	}

	@nativeFunction(0xDF83875E, 150)
	@nativeFunction(0x27E6A663, 660)
	@U32 sceKernelGetActiveDefaultExceptionHandler(@THREAD thread: Thread) {
		return thread.isKernelMode ? thread.manager.defaultExceptionHandler : Errors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
	}

	@nativeFunction(0x291FF031, 150)
	@nativeFunction(0x409DBB53, 660)
	@U32 sceKernelReleaseDefaultExceptionHandler(@U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const {manager} = thread;
		const handlers = manager.defaultExceptionHandlers;
		const physical = address & Memory.MASK;
		const index = handlers?.findIndex(header => (header & Memory.MASK) === physical) ?? -1;
		if (!handlers || index < 0) return Errors.ERROR_KERNEL_EXPHANDLER_NOUSE;
		const {memory} = this.context;
		if (index > 0) {
			const next = handlers[index + 1];
			memory.sw(handlers[index - 1], next === undefined ? 0 : next + 8);
		}
		memory.sw(handlers[index], 0);
		handlers.splice(index, 1);
		if (index === 0) this.updateDefaultLinks(manager);
		return 0;
	}

	@nativeFunction(0x3FB264FC, 150)
	@nativeFunction(0xFBC2353A, 660)
	@U32 sceKernelRegisterExceptionHandler(@I32 code: number, @U32 address: number, @THREAD thread: Thread) {
		return this.sceKernelRegisterPriorityExceptionHandler(code, 2, address, thread);
	}

	@nativeFunction(0x5A837AD4, 150)
	@nativeFunction(0x7C11759D, 660)
	@U32 sceKernelRegisterPriorityExceptionHandler(@I32 code: number, @I32 priority: number, @U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		const {manager} = thread;
		const error = this.checkHandlerAddress(address, manager);
		if (error) return error;
		if (code < 0 || code >= exceptionCount) return Errors.ERROR_KERNEL_ILLEGAL_EXPCODE;
		const chains = manager.priorityExceptionHandlers ??= {};
		const count = Object.values(chains).reduce((total, chain) => total + (chain?.length ?? 0), 0);
		if (count >= priorityHandlerLimit) return Errors.ERROR_KERNEL_NO_MEMORY;
		const handlers = chains[code] ??= [];
		priority &= 3;
		const index = handlers.findIndex(handler => handler.priority >= priority);
		handlers.splice(index < 0 ? handlers.length : index, 0, {address, priority});
		this.linkPriorityHandlers(manager, handlers);
		return 0;
	}

	@nativeFunction(0x1AA6CFFA, 150)
	@nativeFunction(0x54B0CAD2, 660)
	@U32 sceKernelReleaseExceptionHandler(@I32 code: number, @U32 address: number, @THREAD thread: Thread) {
		if (!thread.isKernelMode) return Errors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL;
		if (code < 0 || code >= exceptionCount) return Errors.ERROR_KERNEL_ILLEGAL_EXPCODE;
		const {manager} = thread;
		const handlers = manager.priorityExceptionHandlers?.[code];
		const physical = address & Memory.MASK;
		const index = handlers?.findIndex(handler => (handler.address & Memory.MASK) === physical) ?? -1;
		if (!handlers || index < 0) return Errors.ERROR_KERNEL_EXPHANDLER_NOUSE;
		const [handler] = handlers.splice(index, 1);
		this.context.memory.sw(handler.address, 0);
		this.linkPriorityHandlers(manager, handlers);
		return 0;
	}
}
