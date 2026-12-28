import type {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction} from '../utils';

export class sceMePower_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xB6FE3E62, 150)
    @I32 sceMePowerControlDmacplusClock(@I32 enabled: number) {
        this.context.mediaEngine.setDmacPlusClock(enabled !== 0);
        return 0;
    }

    @nativeFunction(0x05B2C420, 150)
    @nativeFunction(0xB37562AA, 660)
    @I32 sceMePowerControlAvcPower(@I32 enabled: number) {
        this.context.mediaEngine.setAvcPower(enabled !== 0);
        return 0;
    }
}

export class sceMeWrapper_driver { }
