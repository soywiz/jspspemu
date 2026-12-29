import {NativeFunction, type CpuState, type IEmulatorContext} from '../core/cpu/cpu_core';
import {registerStateCallback} from '../global/state_callback';
import {SceKernelErrors} from './SceKernelErrors';

const unlinkedNative = registerStateCallback('elf.unlinkedNative', (_parameters: undefined) => SceKernelErrors.ERROR_KERNEL_LIBRARY_IS_NOT_LINKED);
const unlinkedSyscall = registerStateCallback('elf.unlinkedSyscall', (_parameters: undefined, context: IEmulatorContext, state: CpuState, native?: NativeFunction) => {
    state.V0 = SceKernelErrors.ERROR_KERNEL_LIBRARY_IS_NOT_LINKED;
    if (native) context.reportUnlinkedImport?.(native.name);
});

export function createUnlinkedImport(library: string, nid: number, symbol?: string) {
    const hex = '0x' + nid.toString(16).padStart(8, '0').toUpperCase();
    const native = new NativeFunction();
    native.name = symbol ? `${library}:${symbol}:${hex}` : `${library}:${hex}`;
    native.nid = nid;
    native.firmwareVersion = 150;
    native.unimplemented = true;
    native.nativeCall = unlinkedNative(undefined);
    native.call = unlinkedSyscall(undefined);
    return native;
}
