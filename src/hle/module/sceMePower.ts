import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, U32, nativeFunction} from '../utils';

export const enum MeClockCommand {
    EnableAwEdramBus = 0x183,
    DisableAwEdramBus = 0x184,
    SetCpuGear = 0x186,
    SetBusGear = 0x187,
}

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

    @nativeFunction(0x984E2608, 660)
    @I32 sceMePowerControlAwEdramBusClock(@I32 enabled: number) {
        this.context.mediaEngine.setAwEdramBusClock(enabled !== 0);
        return 0;
    }

    @nativeFunction(0x55F11AF6, 150)
    @nativeFunction(0x1862B784, 660)
    @I32 sceMePowerSetCpuClockGear(@U32 numerator: number, @U32 denominator: number) {
        return this.context.mediaEngine.setClockGear(true, numerator, denominator) ? 0 : SceKernelErrors.ERROR_INVALID_VALUE;
    }

    @nativeFunction(0x8EBBBBA3, 150)
    @nativeFunction(0xE9F69ACF, 660)
    @I32 sceMePowerSetBusClockGear(@U32 numerator: number, @U32 denominator: number) {
        return this.context.mediaEngine.setClockGear(false, numerator, denominator) ? 0 : SceKernelErrors.ERROR_INVALID_VALUE;
    }
}

export class sceMeWrapper_driver { }
