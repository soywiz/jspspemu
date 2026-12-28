import type {EmulatorContext} from '../../emu/context';
import type {Thread} from '../manager/thread';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, STRING, THREAD, U32, nativeFunction} from '../utils';
import {LoadExecForUser} from './LoadExecForUser';

export class LoadExecForKernel {
    constructor(private readonly context: EmulatorContext) { }

    private get loader() {
        return this.context.moduleManager.getByName('LoadExecForUser').getInstance(LoadExecForUser)!;
    }

    @nativeFunction(0x28D0D249, 150)
    @nativeFunction(0xD940C83C, 660)
    @I32 sceKernelLoadExecVSHMs2(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        return this.loader.loadExecutable(path, params, thread, thread.isKernelMode);
    }

    @nativeFunction(0xD8320A28, 660)
    @I32 sceKernelLoadExecVSHDisc(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        return this.sceKernelLoadExecVSHMs2(path, params, thread);
    }

    @nativeFunction(0xF9CFCF2F, 660)
    @I32 sceKernelLoadExec_F9CFCF2F(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        return this.sceKernelLoadExecVSHMs2(path, params, thread);
    }

    @nativeFunction(0x08F7166C, 660)
    @nativeFunction(0xA3D5E142, 150)
    @I32 sceKernelExitVSHVSH(@U32 params: number, @THREAD thread: Thread) {
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (params && !this.context.memory.isValidRange(params, 16)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        return this.loader.sceKernelExitGame(thread, thread.state);
    }

    @nativeFunction(0x6D302D3D, 150)
    @nativeFunction(0xFCD765C9, 150)
    @nativeFunction(0x29413885, 150)
    @nativeFunction(0x9C9BB2D8, 150)
    @nativeFunction(0x63D88393, 150)
    @nativeFunction(0xC3474C2A, 660)
    @I32 sceKernelExitVSHKernel(@U32 params: number, @THREAD thread: Thread) {
        return this.sceKernelExitVSHVSH(params, thread);
    }
}
