import type {CpuState} from '../../core/cpu/cpu_core';
import {CPUSTATE, I32, nativeFunction, U32} from '../utils';

const illegalAddress = 0xFFFFFEFD;
const macContextSize = 40;
const cipherContextSize = 24;

export class sceChnnlsv {
    @nativeFunction(0xE7833020, 150)
    @I32 sceSdSetIndex(@U32 address: number, @I32 mode: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, macContextSize)) return illegalAddress;
        state.memory.writeInt32(address, mode);
        state.memory.memset(address + 4, 0, macContextSize - 4);
        return 0;
    }

    @nativeFunction(0x21BE78B4, 150)
    @I32 sceSdCleanList(@U32 address: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, cipherContextSize)) return illegalAddress;
        state.memory.memset(address, 0, cipherContextSize);
        return 0;
    }

    private canAccess(state: CpuState, address: number, size: number) {
        return state.memory.isValidRange(address, size) && (address < 0x80000000 || state.thread?.isKernelMode === true);
    }
}
