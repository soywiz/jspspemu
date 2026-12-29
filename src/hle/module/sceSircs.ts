import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, U32, nativeFunction} from '../utils';

const carrierHz = 40000;
const repeatPeriod = 45000;

export class sceSircs {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x71EEF62D, 150)
    @I32 sceSircsSend(@U32 address: number, @I32 count: number) {
        const {memory} = this.context;
        if (!address || (address & 3) || !memory.isValidRange(address, 4)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const bits = memory.lbu(address);
        if (count <= 0 || (bits !== 12 && bits !== 15 && bits !== 20)) return SceKernelErrors.ERROR_INVALID_VALUE;

        const command = memory.lbu(address + 1) & 0x7f;
        const device = memory.lhu(address + 2);
        const word = command | (device << 7);
        const frame = [2400, 600];
        let duration = 3000;
        for (let bit = 0; bit < bits; bit++) {
            const mark = (word & (1 << bit)) ? 1200 : 600;
            frame.push(mark, 600);
            duration += mark + 600;
        }
        frame[frame.length - 1] += repeatPeriod - duration;
        this.context.onInfraredTransmission.dispatch({carrierHz, frame, count});
        return 0;
    }
}
