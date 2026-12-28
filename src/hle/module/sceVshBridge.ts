import type {CpuState} from '../../core/cpu/cpu_core';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, PTR, THREAD, U32} from '../utils';
import {LoadExecForUser} from './LoadExecForUser';
import {ModuleMgrForUser} from './ModuleMgrForUser';
import {sceCtrl} from './sceCtrl';

export class sceVshBridge {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xC9626587, 150)
    @U32 vshKernelLoadModuleBufferVSH(@U32 size: number, @U32 address: number, @U32 flags: number, @U32 options: number,
        @THREAD thread: Thread) {
        const manager = this.context.moduleManager.getByName('ModuleMgrForKernel').getInstance(ModuleMgrForUser)!;
        return manager.sceKernelLoadModuleBufferVSH(size, address, flags, options, thread);
    }

    @nativeFunction(0xC6395C03, 150)
    @U32 vshCtrlReadBufferPositive(@PTR output: Stream | null, @I32 count: number, @THREAD thread: Thread) {
        const ctrl = this.context.moduleManager.getByName('sceCtrl').getInstance(sceCtrl)!;
        return ctrl.sceCtrlReadBufferPositive(thread, output, count);
    }

    @nativeFunction(0x9929DDA5, 150)
    @U32 vshKernelExitVSH(@THREAD thread: Thread, @CPUSTATE state: CpuState) {
        const loader = this.context.moduleManager.getByName('LoadExecForUser').getInstance(LoadExecForUser)!;
        return loader.sceKernelExitGame(thread, state);
    }
}
