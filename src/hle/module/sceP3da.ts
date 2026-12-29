import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {nativeFunction, THREAD, U32} from '../utils';

function validGeometry(channels: number, samples: number) {
    return channels >= 1 && channels <= 4 && samples >= 64 && samples <= 2048 && (samples & 31) === 0;
}

export class sceP3da {
    // Older guests can use the implicit mixer until they explicitly close it.
    private workspace?: Uint16Array | null;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x374500A5, 280)
    @U32 sceP3daBridgeInit(@U32 channels: number, @U32 samples: number) {
        if (!validGeometry(channels, samples)) return SceKernelErrors.ERROR_INVALID_SIZE;
        this.workspace = new Uint16Array(samples * 2);
        return 0;
    }

    @nativeFunction(0x43F756A2, 280)
    @U32 sceP3daBridgeExit() {
        this.workspace = null;
        return 0;
    }

    @nativeFunction(0x013016F3, 280)
    @U32 sceP3daBridgeCore(@U32 _core: number, @U32 channels: number, @U32 samples: number,
        @U32 input: number, @U32 output: number, @THREAD thread: Thread) {
        if (this.workspace === null) return SceKernelErrors.ERROR_NOT_INITIALIZED;
        if (this.workspace && !validGeometry(channels, samples)) return SceKernelErrors.ERROR_INVALID_SIZE;
        if (!this.mix(channels, samples, input, output) && this.workspace) return SceKernelErrors.ERROR_INVALID_POINTER;
        return thread.runKernelWork(240, 0);
    }

    private mix(channels: number, samples: number, input: number, output: number) {
        const {memory} = this.context;
        if (!samples || !input || !output || (input & 3) || (output & 1) ||
            !memory.isValidRange(input, channels * 4) || !memory.isValidRange(output, samples * 4)) return false;
        const pointers = memory.getPointerU32Array(input, channels * 4);
        const destination = memory.getPointerU16Array(output, samples * 4);
        if (this.workspace && this.workspace.length < samples * 2) this.workspace = new Uint16Array(samples * 2);
        const stereo = this.workspace?.subarray(0, samples * 2) ?? destination;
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
        if (stereo !== destination) destination.set(stereo);
        return true;
    }
}
