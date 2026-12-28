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
}
