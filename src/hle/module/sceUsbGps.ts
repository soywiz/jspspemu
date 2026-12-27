import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const gpsDataSize = 48;
const satelliteDataSize = 196;

export class sceUsbGps {
    private open = false;

    constructor(private context: EmulatorContext) { context.usbGps = this; }

    @nativeFunction(0x9F267D34, 271)
    @I32 sceUsbGpsOpen() {
        this.open = true;
        this.restorePositionSource();
        return 0;
    }

    @nativeFunction(0x6EED4811, 271)
    @I32 sceUsbGpsClose() {
        this.open = false;
        this.context.gps?.close();
        return 0;
    }

    restorePositionSource() {
        if (this.open) this.context.gps?.offer();
    }

    @nativeFunction(0x7C16AC3A, 271)
    @I32 sceUsbGpsGetState(@U32 address: number) {
        if (!this.validOutput(address, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const state = !this.open ? 0 : this.context.gps?.fix ? 3 : 1;
        this.context.memory.writeInt32(address, state);
        return 0;
    }

    @nativeFunction(0x934EC2B2, 271)
    @I32 sceUsbGpsGetData(@U32 position: number, @U32 satellites: number) {
        if ((position && !this.validOutput(position, gpsDataSize)) ||
            (satellites && !this.validOutput(satellites, satelliteDataSize))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        const {memory} = this.context;
        if (position) {
            memory.memset(position, 0, gpsDataSize);
            const fix = this.open && this.context.gps?.fix;
            if (fix) {
                const utc = new Date(fix.timestamp);
                memory.sh(position, utc.getUTCFullYear());
                memory.sh(position + 2, utc.getUTCMonth() + 1);
                memory.sh(position + 4, utc.getUTCDate());
                memory.sh(position + 6, utc.getUTCHours());
                memory.sh(position + 8, utc.getUTCMinutes());
                memory.sh(position + 10, utc.getUTCSeconds());
                // Geolocation reports accuracy in meters and provides no satellite geometry.
                memory.writeFloat32(position + 16, 1);
                memory.sw(position + 20, 513);
                memory.writeFloat32(position + 24, fix.latitude);
                memory.writeFloat32(position + 28, fix.longitude);
                memory.writeFloat32(position + 32, fix.altitude ?? 0);
                memory.writeFloat32(position + 40, (fix.speed ?? 0) * 3.6);
                memory.writeFloat32(position + 44, fix.heading ?? 0);
            }
        }
        if (satellites) memory.memset(satellites, 0, satelliteDataSize);
        return 0;
    }

    private validOutput(address: number, size: number) {
        return (address & 3) === 0 && this.context.memory.isValidRange(address, size);
    }
}
