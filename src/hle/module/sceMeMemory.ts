import type {EmulatorContext} from '../../emu/context';
import {nativeFunction, U32, VOID} from '../utils';

export class sceMeMemory_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xA177798D, 150)
    @nativeFunction(0x92D3BAA1, 150)
    @U32 sceMeMalloc(@U32 size: number) {
        return this.context.mediaEngine.allocateMemory(size);
    }

    @nativeFunction(0xC86500E3, 150)
    @nativeFunction(0xC4EDA9F4, 150)
    @U32 sceMeCalloc(@U32 count: number, @U32 size: number) {
        return this.context.mediaEngine.allocateMemory(count * size, true);
    }

    @nativeFunction(0x5AD660FA, 150)
    @nativeFunction(0x6ED69327, 150)
    @VOID sceMeFree(@U32 address: number) {
        this.context.mediaEngine.freeMemory(address);
    }
}
