import {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction} from '../utils';

enum BootDevice {
    Flash = 0x00,
    Disc = 0x20,
    MemoryStick = 0x40,
    InternalStorage = 0x50,
    Flash3 = 0x80,
}

export class InitForKernel {
    constructor(private context: EmulatorContext) {}

    @nativeFunction(0x27932388, 150)
    @I32 sceKernelBootFrom() {
        const device = this.context.executablePath?.split(':', 1)[0].toLowerCase();
        switch (device) {
            case 'disc0': case 'disc1': case 'umd0': case 'umd1': return BootDevice.Disc;
            case 'ef0': return BootDevice.InternalStorage;
            case 'flash0': case 'flash1': case 'flash2': return BootDevice.Flash;
            case 'flash3': return BootDevice.Flash3;
            default: return BootDevice.MemoryStick;
        }
    }

    @nativeFunction(0x7233B5BC, 150)
    @I32 sceKernelApplicationType() {
        return 0x200; // PSP game key configuration, used by the game's ELF loader.
    }
}
