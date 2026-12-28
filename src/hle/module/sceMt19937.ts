import type {Memory} from '../../core/memory';
import {getMt19937Context, initMt19937, nextMt19937} from '../manager/mt19937';
import {MEMORY, nativeFunction, U32} from '../utils';

export class sceMt19937 {
    @nativeFunction(0xECF5D379, 150, {preferGuestExport: true})
    @U32 sceMt19937Init(@MEMORY memory: Memory, @U32 address: number, @U32 seed: number) {
        const context = getMt19937Context(memory, address);
        if (!context) return -1;
        initMt19937(context, seed);
        return 0;
    }

    @nativeFunction(0xF40C98E6, 150, {preferGuestExport: true})
    @U32 sceMt19937UInt(@MEMORY memory: Memory, @U32 address: number) {
        const context = getMt19937Context(memory, address);
        return context ? nextMt19937(context) : -1;
    }
}
