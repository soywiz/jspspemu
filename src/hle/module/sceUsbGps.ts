import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const gpsDataSize = 48;
const satelliteDataSize = 196;

const enum InitDataLocation {
    Flash1,
    MemoryStick,
    Host,
}

export class sceUsbGps {
    private open = false;
    private initDataLocation = InitDataLocation.Flash1;
    private staticNavigation = false;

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
        if (!this.open) return;
        this.context.gps?.setStaticNavigation(Boolean(this.staticNavigation));
        this.context.gps?.offer();
    }

    @nativeFunction(0x54D26AA4, 271)
    @I32 sceUsbGpsGetInitDataLocation(@U32 address: number) {
        if (!this.validOutput(address, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        this.context.memory.writeInt32(address, this.initDataLocation ?? InitDataLocation.Flash1);
        return 0;
    }

    @nativeFunction(0x268F95CA, 271)
    @I32 sceUsbGpsSetInitDataLocation(@U32 location: InitDataLocation) {
        if (!this.open) return SceKernelErrors.ERROR_USBGPS_NOT_OPENED;
        if (location > InitDataLocation.Host) return SceKernelErrors.ERROR_USBGPS_INVALID_PARAM;
        this.initDataLocation = location;
        return 0;
    }

    @nativeFunction(0x69E4AAA8, 271)
    @I32 sceUsbGpsSaveInitData() {
        if (!this.open) return SceKernelErrors.ERROR_USBGPS_NOT_OPENED;
        // Host position fixes contain no satellite ephemeris or almanac to save.
        return SceKernelErrors.ERROR_USBGPS_NO_INIT_DATA;
    }

    @nativeFunction(0xA259CD67, 271)
    @I32 sceUsbGpsReset(@U32 type: number) {
        if (!this.open) return SceKernelErrors.ERROR_USBGPS_NOT_OPENED;
        if (type > 3) return SceKernelErrors.ERROR_USBGPS_INVALID_PARAM;
        if (type !== 0) return SceKernelErrors.ERROR_USBGPS_NO_INIT_DATA;
        this.context.gps?.close();
        this.restorePositionSource();
        return 0;
    }

    @nativeFunction(0x5881C826, 370)
    @I32 sceUsbGpsGetStaticNavMode(@U32 address: number) {
        if (!this.open) return SceKernelErrors.ERROR_USBGPS_NOT_OPENED;
        if (!this.context.memory.isValidRange(address, 1)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        this.context.memory.sb(address, Number(Boolean(this.staticNavigation)));
        return 0;
    }

    @nativeFunction(0xA8ED0BC2, 370)
    @I32 sceUsbGpsSetStaticNavMode(@U32 mode: number) {
        if (!this.open) return SceKernelErrors.ERROR_USBGPS_NOT_OPENED;
        if (mode > 1) return SceKernelErrors.ERROR_USBGPS_INVALID_PARAM;
        this.staticNavigation = mode === 1;
        this.context.gps?.setStaticNavigation(this.staticNavigation);
        return 0;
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
