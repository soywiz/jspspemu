import {Stream} from "../../../global/stream";
import {EmulatorContext} from "../../../emu/context";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {Thread} from "../../manager/thread";

export class ThreadManForUser {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x19CFF145, 380, {disableInsideInterrupt: true})
	@I32 sceKernelCreateLwMutex(@U32 address: number, @STRING name: string | null, @U32 attributes: number,
	                          @I32 count: number, @PTR options: Stream | null, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.create(thread, address, name, attributes, count);
	}

	@nativeFunction(0x60107536, 380, {disableInsideInterrupt: true})
	@I32 sceKernelDeleteLwMutex(@U32 address: number, @THREAD thread: Thread) {
		return thread.rescheduleAfterWake(this.context.threadManager.lwMutexes.delete(address, thread.priority));
	}

	@nativeFunction(0x4C145944, 380)
	@I32 sceKernelReferLwMutexStatusByID(@I32 uid: number, @PTR info: Stream | null) {
		return this.context.threadManager.lwMutexes.refer(uid, info);
	}

	@nativeFunction(0xB7D098C6, 150)
	@U32 sceKernelCreateMutex(@STRING name: string, @I32 attribute: number, @I32 options: number) {
		return -1;
	}

	@nativeFunction(0x5BF4DD27, 150)
    @U32 sceKernelLockMutexCB(@I32 mutexId:number, @I32 count:number, @PTR timeout:Stream) {
		return -1;
	}
}
