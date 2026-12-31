import {Stream} from "../../global/stream";
import {AcceptCallbacks, Cancelable, Compensate, PromiseFast, Signal1, WaitingThreadInfo} from "../../global/utils";
import {Struct, StructUInt32} from "../../global/struct";
import {EmulatorContext} from "../../emu/context";
import {Memory} from "../../core/memory";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {PspGpuCallback} from "../../core/gpu/gpu_core";
import {SyncType} from "../../core/gpu/gpu_state";
import {GpuOpCodes as Op} from "../../core/gpu/gpu_opcodes";
import {SceKernelErrors} from "../SceKernelErrors";
import {registerStateCallback} from "../../global/state_callback";

export class sceGe_user {
    private static readonly finishSync = registerStateCallback('ge.finishSync', (
        {thread, promise, resolve, reject, start}: {thread: Thread, promise: PromiseFast<number>,
            resolve: (status: number) => void, reject: (error: unknown) => void, start?: number}, status: number | Error,
    ) => {
        if (typeof status !== 'number') return reject(status);
        // GE interrupts wake guest threads before the scheduler chooses another runnable thread.
        thread.completeWait(promise, status, start);
        resolve(status);
    });
    private static readonly cancelSync = registerStateCallback('ge.cancelSync', (subscription: Cancelable) => subscription.cancel());

    constructor(private context: EmulatorContext) {
	}

	@nativeFunction(0xB77905EA, 150)
    @U32 sceGeEdramSetAddrTranslation(@I32 size: number) {
        if (size !== 0 && size !== 0x200 && size !== 0x400 && size !== 0x800 && size !== 0x1000) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        return this.context.memory.setEdramTranslation(size);
	}

	@nativeFunction(0xA4FC06A4, 150)
    @U32 sceGeSetCallback(@THREAD thread: Thread, @PTR callbackDataPtr: Stream) {
        const info = CallbackData.struct.read(callbackDataPtr);
        return this.context.ge.setCallback(new PspGpuCallback(thread.state, info.signalFunction, info.signalArgument, info.finishFunction, info.finishArgument));
	}

	@nativeFunction(0x05DB22CE, 150)
    @U32 sceGeUnsetCallback(@I32 callbackId: number) {
        return this.context.ge.unsetCallback(callbackId);
	}

	@nativeFunction(0xAB49E76A, 150)
    @nativeFunction(0x7E2381D2, 600)
    @nativeFunction(0xD8A53104, 630)
    @nativeFunction(0xAFE6C9EF, 660)
    @U32 sceGeListEnQueue(@U32 start: number, @U32 stall: number, @I32 callbackId: number, @PTR argsPtr: Stream | null, @THREAD thread: Thread) {
		if (!this.context.memory.isValidAddress(start)) return SceKernelErrors.ERROR_INVALID_POINTER;
		const result = this.context.ge.listEnqueue(start, stall, callbackId, argsPtr, false, this.context.compiledSdkVersion);
		// The GE can make progress while the kernel returns from the enqueue syscall.
		thread.manager.clock.advance(490);
		return result;
    }

	@nativeFunction(0x1C0D95A6, 150)
	@U32 sceGeListEnQueueHead(@U32 start: number, @U32 stall: number, @I32 callbackId: number, @PTR argsPtr: Stream | null) {
		if (!this.context.memory.isValidAddress(start)) return SceKernelErrors.ERROR_INVALID_POINTER;
		return this.context.ge.listEnqueue(start, stall, callbackId, argsPtr, true, this.context.compiledSdkVersion);
	}

	@nativeFunction(0x5FB86AB0, 150)
	@I32 sceGeListDeQueue(@I32 id: number) {
		return this.context.ge.dequeueList(id);
	}

	@nativeFunction(0x438A385A, 150)
	@I32 sceGeSaveContext(@PTR context: Stream | null) {
		return this.context.ge.saveContext(context);
	}

	@nativeFunction(0x0BF608FB, 150)
	@I32 sceGeRestoreContext(@PTR context: Stream | null) {
		return this.context.ge.restoreContext(context);
	}

	@nativeFunction(0xDC93CFEF, 150)
	@U32 sceGeGetCmd(@I32 command: number) {
		if (command < 0 || command >= 256) return SceKernelErrors.ERROR_INVALID_INDEX;
		let mask = 0xffffff;
		switch (command) {
			case Op.BONEMATRIXDATA:
			case Op.WORLDMATRIXDATA:
			case Op.VIEWMATRIXDATA:
			case Op.PROJMATRIXDATA:
			case Op.TGENMATRIXDATA: mask = 0; break;
			case Op.BONEMATRIXNUMBER: mask = 0x7f; break;
			case Op.WORLDMATRIXNUMBER:
			case Op.VIEWMATRIXNUMBER:
			case Op.PROJMATRIXNUMBER:
			case Op.TGENMATRIXNUMBER: mask = 0xf; break;
		}
		return (command << 24) | (this.context.ge.state.data[command] & mask);
	}

	@nativeFunction(0x57C8945B, 150)
	@I32 sceGeGetMtx(@I32 type: number, @PTR destination: Stream) {
		const state = this.context.ge.state;
		const matrix = state.skinning.boneMatrices.concat([
			state.worldMatrix, state.viewMatrix, state.projectionMatrix, state.texture.matrix.subarray(0, 12),
		])[type];
		if (!matrix) return SceKernelErrors.ERROR_INVALID_INDEX;
		if (!destination || destination.available < matrix.length * 4) return SceKernelErrors.ERROR_INVALID_POINTER;
		if (matrix === state.projectionMatrix) {
			for (let index = 0; index < matrix.length; index++) destination.writeUInt32(state.getProjectionMatrixElement24(index));
			return 0;
		}
		const bits = new Uint32Array(matrix.buffer, matrix.byteOffset, matrix.length);
		for (const value of bits) destination.writeUInt32(value >>> 8);
		return 0;
	}

	@nativeFunction(0xE66CB92E, 150)
	@I32 sceGeGetStack(@I32 index: number, @PTR destination: Stream | null) {
		return this.context.ge.getStack(index, destination);
	}

	@nativeFunction(0x03444EB4, 150)
    @nativeFunction(0x23E9F5FA, 600)
    @nativeFunction(0xFEEC36F7, 630)
    @nativeFunction(0x4B9554EB, 660)
    @U32 sceGeListSync(@I32 displayListId: number, @I32 syncType: SyncType, @THREAD thread: Thread) {
        const result = this.context.ge.listSync(displayListId, syncType, this.waitError(thread),
            this.canYieldForPeek(thread, syncType));
        return this.waitForSync(thread, 'sceGeListSync', result, Compensate.NO);
    }

    @nativeFunction(0xE0D68148, 150)
    @U32 sceGeListUpdateStallAddr(@I32 displayListId: number, @I32 stall: number) {
        //console.warn('Not implemented sceGe_user.sceGeListUpdateStallAddr');
        return this.context.ge.updateStallAddr(displayListId, stall);
    }

	@nativeFunction(0xB287BD61, 150)
	@U32 sceGeDrawSync(@I32 syncType: SyncType, @THREAD thread: Thread) {
        if (syncType === SyncType.WaitForCompletion) {
            const error = this.waitError(thread);
            if (error) return error;
        }
        const result = this.context.ge.drawSync(syncType, this.canYieldForPeek(thread, syncType));
        return this.waitForSync(thread, 'sceGeDrawSync', result, Compensate.YES);
	}

    private canYieldForPeek(thread: Thread, syncType: SyncType) {
        const {state} = thread;
        return syncType === SyncType.Peek && state.canPauseForHost && !!state.IC && thread.manager.dispatchEnabled;
    }

    private waitForSync(thread: Thread, name: string, result: number | PromiseFast<number> | Signal1<number | Error>, compensate: Compensate) {
        if (typeof result === 'number') return result;
        const hostOnly = this.context.ge.isHostOnlySync(result);
        const gpu = this.context.gpu;
        if (result instanceof PromiseFast) {
            const waiting = new WaitingThreadInfo(name, gpu, result, AcceptCallbacks.NO, compensate);
            if (hostOnly) {
                const needsGuest = this.context.ge.whenHostWaitNeedsGuest?.(result);
                return thread.manager.waitForHost(thread, result, needsGuest && {waiting, needsGuest});
            }
            return waiting;
        }
        let resolve!: (status: number) => void;
        let reject!: (error: unknown) => void;
        const start = !hostOnly && compensate === Compensate.YES ? performance.now() : undefined;
        const promise = new PromiseFast<number>((finish, fail) => { resolve = finish; reject = fail; });
        const subscription = result.add(sceGe_user.finishSync({thread, promise, resolve, reject, start}));
        if (hostOnly) return thread.manager.waitForHost(thread, promise);
        return new WaitingThreadInfo(name, gpu, promise, AcceptCallbacks.NO, Compensate.NO, sceGe_user.cancelSync(subscription));
    }

	private waitError(thread: Thread) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		return 0;
	}

	@nativeFunction(0x4C06E472, 150)
	@U32 sceGeContinue() {
		return this.context.ge.continueList(this.context.compiledSdkVersion);
	}

	@nativeFunction(0xB448EC0D, 150)
	@U32 sceGeBreak(@I32 mode: number, @I32 breakAddress: number) {
		if (mode !== 0 && mode !== 1) return SceKernelErrors.ERROR_INVALID_MODE;
		if (breakAddress < 0 || ((breakAddress + 16) | 0) < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
		return this.context.ge.breakLists(mode);
	}

	@nativeFunction(0xE47E40E4, 150)
	@U32 sceGeEdramGetAddr() {
		return Memory.DEFAULT_FRAME_ADDRESS;
	}

	@nativeFunction(0x1F6752AD, 150)
    @nativeFunction(0xF489E74B, 600)
    @nativeFunction(0x670F15ED, 630)
    @nativeFunction(0x5D28A52B, 660)
	@U32 sceGeEdramGetSize() {
		return Memory.EDRAM_SIZE;
	}

	@nativeFunction(0x547EC5F0, 150)
	@U32 sceGeEdramGetHwSize() {
		return Memory.EDRAM_SIZE;
	}

    @nativeFunction(0x1DDA69CE, 395)
    @nativeFunction(0x1F226BA9, 501)
    @nativeFunction(0xD4D665C9, 600)
    @nativeFunction(0x2444EC4D, 630)
    @nativeFunction(0xD8633888, 660)
	@I32 sceGeEdramSetSize(@U32 size: number) {
		return size === Memory.EDRAM_SIZE ? 0 : SceKernelErrors.ERROR_INVALID_SIZE;
	}
}

// Keep the distinct module identity used in persistent states. Both use context.ge.
export class sceGe_driver extends sceGe_user { }

class CallbackData extends Struct {
	@StructUInt32 signalFunction: number = 0 // GE callback for the signal interrupt alias void function(int id, void *arg) PspGeCallback;
    @StructUInt32 signalArgument: number = 0 // GE callback argument for signal interrupt
    @StructUInt32 finishFunction: number = 0 // GE callback for the finish interrupt alias void function(int id, void *arg) PspGeCallback;
    @StructUInt32 finishArgument: number = 0 // GE callback argument for finish interrupt
}
