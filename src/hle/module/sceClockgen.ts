import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction} from '../utils';

export class sceClockgen_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xDAB6E612, 150)
    @I32 sceClockgenAudioClkSetFreq(@I32 frequency: number) {
        if (frequency !== 44100 && frequency !== 48000) return SceKernelErrors.ERROR_INVALID_VALUE;
        const now = this.context.threadManager.clock.microseconds;
        this.context.mediaEngine.audioFifo.setFrequency(frequency, now);
        return 0;
    }
}
