import type {CpuState} from '../../core/cpu/cpu_core';
import {CPUSTATE, F32, I32, nativeFunction, U32} from '../utils';

const controlMask = 0x01800003; // Flush-to-zero, condition, and rounding mode.

export class sceFpu {
    @nativeFunction(0x3AF6984A, 150)
    @I32 sceFpuRound(@F32 value: number) {
        if (Number.isNaN(value)) return 0;
        return Math.max(-0x80000000, Math.min(0x7fffffff, Math.round(value)));
    }

    @nativeFunction(0x6CF7A73F, 150)
    @U32 sceFpuGetControl(@CPUSTATE state: CpuState) { return state.fcr31 & controlMask; }

    @nativeFunction(0xB9EEFCEA, 150)
    @U32 sceFpuSetControl(@CPUSTATE state: CpuState, @U32 bits: number) {
        const previous = state.fcr31;
        state.fcr31 = (previous & ~controlMask) | (bits & controlMask);
        return previous & controlMask;
    }
}
