import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {SceKernelErrors} from '../SceKernelErrors';
import {I32, nativeFunction, PTR, U32} from '../utils';

export class sceSyscon_driver {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xFD5C58CB, 150)
    @U32 _sceSysconGetBaryonVersion() { return pspModelForMemory(this.context.memory).baryon; }

    @nativeFunction(0x7EC5A957, 150)
    @I32 sceSysconGetBaryonVersion(@PTR output: Stream | null) {
        return this.writeRevision(output, this._sceSysconGetBaryonVersion());
    }

    @nativeFunction(0xE7E87741, 150)
    @I32 sceSysconGetPommelVersion(@PTR output: Stream | null) {
        return this.writeRevision(output, pspModelForMemory(this.context.memory).pommel);
    }

    private writeRevision(output: Stream | null, revision: number) {
        if (!output || (output.byteOffset & 3) !== 0 || output.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        output.writeUInt32(revision);
        return 0;
    }
}

export class sceSysreg_driver {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xE2A5D1EE, 150)
    @U32 sceSysregGetTachyonVersion() { return pspModelForMemory(this.context.memory).tachyon; }

    @nativeFunction(0x44F6CDA7, 150)
    @nativeFunction(0x3199CF1C, 371)
    @nativeFunction(0x38527743, 660)
    @nativeFunction(0x08E0EE7E, 660)
    @nativeFunction(0x2B3BE2C8, 660)
    @nativeFunction(0xB60FBA15, 660)
    @nativeFunction(0xD74D9041, 660)
    @I32 sceSysregMeBusClockEnable() { return this.context.mediaEngine.setSystemBit(0x50, 0x01, true); }

    @nativeFunction(0x158AD4FC, 150)
    @nativeFunction(0xC4C21CAB, 660)
    @I32 sceSysregMeBusClockDisable() { return this.context.mediaEngine.setSystemBit(0x50, 0x01, false); }

    @nativeFunction(0xDE59DACB, 150)
    @nativeFunction(0xA9997109, 371)
    @nativeFunction(0x457FEBA9, 660)
    @nativeFunction(0x20C9E2C4, 660)
    @nativeFunction(0x97EA6913, 660)
    @nativeFunction(0xA36C4E9E, 660)
    @nativeFunction(0xB70793D7, 660)
    @I32 sceSysregMeResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x04, true); }

    @nativeFunction(0x2DB0EB28, 150)
    @nativeFunction(0x76220E94, 371)
    @nativeFunction(0x48F1C4AD, 660)
    @nativeFunction(0x2D858336, 660)
    @nativeFunction(0x5F190A4E, 660)
    @nativeFunction(0x8E6586AD, 660)
    @nativeFunction(0xE2606FCB, 660)
    @I32 sceSysregMeResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x04, false); }

    @nativeFunction(0xD20581EA, 150)
    @nativeFunction(0x1A27B224, 660)
    @I32 sceSysregVmeResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x10, true); }

    @nativeFunction(0x7558064A, 150)
    @nativeFunction(0xB73D3619, 660)
    @I32 sceSysregVmeResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x10, false); }

    @nativeFunction(0x9BB70D34, 150)
    @nativeFunction(0x0AE8E549, 660)
    @nativeFunction(0x119647A7, 660)
    @nativeFunction(0x663D5471, 660)
    @nativeFunction(0x86FFE348, 660)
    @nativeFunction(0xD80E8AAF, 660)
    @I32 sceSysregAvcResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x20, true); }

    @nativeFunction(0xFD6C562B, 150)
    @nativeFunction(0x55FF02E9, 660)
    @I32 sceSysregAvcResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x20, false); }
}
