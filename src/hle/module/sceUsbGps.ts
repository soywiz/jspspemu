import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const gpsDataSize = 48;
const satelliteDataSize = 196;

export class sceUsbGps {
    private open = false;

    constructor(private context: EmulatorContext) {}

    @nativeFunction(0x9F267D34, 271)
    @I32 sceUsbGpsOpen() {
        this.open = true;
        return 0;
    }

    @nativeFunction(0x6EED4811, 271)
    @I32 sceUsbGpsClose() {
        this.open = false;
        return 0;
    }

    @nativeFunction(0x7C16AC3A, 271)
    @I32 sceUsbGpsGetState(@U32 address: number) {
        if (!this.validOutput(address, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        // The receiver is searching while there is no positioning source.
        this.context.memory.writeInt32(address, this.open ? 1 : 0);
        return 0;
    }

    @nativeFunction(0x934EC2B2, 271)
    @I32 sceUsbGpsGetData(@U32 position: number, @U32 satellites: number) {
        if ((position && !this.validOutput(position, gpsDataSize)) ||
            (satellites && !this.validOutput(satellites, satelliteDataSize))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        // Empty records contain neither a fix timestamp nor any visible satellites.
        const {memory} = this.context;
        if (position) memory.memset(position, 0, gpsDataSize);
        if (satellites) memory.memset(satellites, 0, satelliteDataSize);
        return 0;
    }

    private validOutput(address: number, size: number) {
        const {memory} = this.context;
        return address !== 0 && (address & 3) === 0 && memory.isValidAddress(address) &&
            memory.availableAfterAddress(address) >= size && memory.isValidAddress(address + size - 1);
    }
}
