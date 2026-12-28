import type {CpuState} from '../../core/cpu/cpu_core';
import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {SceKernelErrors} from '../SceKernelErrors';
import {CPUSTATE, I32, nativeFunction, PTR, U32} from '../utils';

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

    @nativeFunction(0x8B1DD83A, 660)
    @nativeFunction(0x789597AB, 660)
    @nativeFunction(0xE7849809, 660)
    @nativeFunction(0xC7FC7669, 660)
    @nativeFunction(0x643169E5, 660)
    @I32 sceSysreg_driver_8B1DD83A(@I32 index: number) { return this.setIndexedBit(0x50, 0x8000, index); }

    @nativeFunction(0xB1751B06, 660)
    @nativeFunction(0x8E9E76AE, 660)
    @nativeFunction(0xB733A263, 660)
    @nativeFunction(0x823FFD7A, 660)
    @nativeFunction(0x67583EF1, 660)
    @I32 sceSysreg_driver_B1751B06(@I32 index: number) { return this.setIndexedBit(0x58, 0x10000, index); }

    @nativeFunction(0x4634C9DC, 660)
    @nativeFunction(0xD1999F94, 660)
    @nativeFunction(0x5D3DD0B3, 660)
    @nativeFunction(0x410C74F7, 660)
    @nativeFunction(0xE08034E0, 660)
    @I32 sceSysreg_driver_4634C9DC(@I32 index: number) { return this.setIndexedBit(0x78, 0x80, index); }

    @nativeFunction(0x4B4CCE80, 660)
    @nativeFunction(0x9984A972, 660)
    @nativeFunction(0x94914740, 660)
    @nativeFunction(0xE46A0890, 660)
    @nativeFunction(0x21797DCF, 660)
    @I32 sceSysreg_driver_4B4CCE80() { return this.context.mediaEngine.setSystemBit(0x78, 0x800, true); }

    @nativeFunction(0x41B0337B, 660)
    @nativeFunction(0x9E80B4E2, 660)
    @nativeFunction(0x47966D28, 660)
    @nativeFunction(0x48869494, 660)
    @nativeFunction(0xC4B60AB3, 660)
    @I32 sceSysreg_driver_41B0337B(@I32 value: number) {
        if (value !== 0 && value !== 1) return SceKernelErrors.ERROR_INVALID_VALUE;
        return this.context.mediaEngine.setSystemBit(0x60, 1 << 18, value !== 0);
    }

    @nativeFunction(0x0143E8A8, 660)
    @nativeFunction(0x45596E3F, 660)
    @nativeFunction(0x4643F826, 660)
    @nativeFunction(0x461B8077, 660)
    @nativeFunction(0xD83733C9, 660)
    @I32 sceSysregSemaTryLock(@CPUSTATE state: CpuState) { return this.context.mediaEngine.tryLockSemaphore(state.memory); }

    @nativeFunction(0xDB97C70E, 660)
    @nativeFunction(0x0CFD5A8A, 660)
    @nativeFunction(0x314A489C, 660)
    @nativeFunction(0x0E6301D0, 660)
    @nativeFunction(0xE65B0490, 660)
    @I32 sceSysregSemaUnlock(@CPUSTATE state: CpuState) { return this.context.mediaEngine.unlockSemaphore(state.memory); }

    private setIndexedBit(register: number, bit: number, index: number) {
        if (index !== 0 && index !== 1) return SceKernelErrors.ERROR_INVALID_INDEX;
        return this.context.mediaEngine.setSystemBit(register, bit << index, true);
    }
}
