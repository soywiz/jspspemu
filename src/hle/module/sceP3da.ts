import type {EmulatorContext} from '../../emu/context';
import type {Thread} from '../manager/thread';
import {nativeFunction, THREAD, U32} from '../utils';

export class sceP3da {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x013016F3, 280)
    @U32 sceP3daBridgeCore(@U32 _core: number, @U32 channels: number, @U32 samples: number,
        @U32 input: number, @U32 output: number, @THREAD thread: Thread) {
        this.mix(channels, samples, input, output);
        return thread.runKernelWork(240, 0);
    }

    private mix(channels: number, samples: number, input: number, output: number) {
        const {memory} = this.context;
        if (!samples || !input || !output || (input & 3) || (output & 1) ||
            !memory.isValidRange(input, channels * 4) || !memory.isValidRange(output, samples * 4)) return;
        const pointers = memory.getPointerU32Array(input, channels * 4);
        const stereo = memory.getPointerU16Array(output, samples * 4);
        stereo.fill(0);
        // The reference mixer attenuates each signed input by floor(log2(channels)).
        const shift = Math.max(0, 31 - Math.clz32(channels));
        for (const address of pointers) {
            if (!address || (address & 1) || !memory.isValidRange(address, samples * 2)) continue;
            const mono = memory.getPointerU16Array(address, samples * 2);
            for (let index = 0; index < samples; index++) {
                const sample = (mono[index] << 16 >> 16) >> shift;
                stereo[index * 2] += sample;
                stereo[index * 2 + 1] += sample;
            }
        }
    }
}
