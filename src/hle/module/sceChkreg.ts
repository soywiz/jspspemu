import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, PTR, U32, nativeFunction} from '../utils';

const companyCode = 1;
const retailEuropeProduct = 5;
const retailFactory = 1;

export class sceChkreg_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x59F8491D, 150)
    @I32 sceChkregGetPsCode(@PTR output: Stream | null) {
        if (!output || output.available < 8) return Errors.ERROR_INVALID_POINTER;
        const {productSubCode} = pspModelForMemory(this.context.memory);
        output.writeUInt16(companyCode).writeUInt16(retailEuropeProduct).writeUInt16(productSubCode).writeUInt16(retailFactory);
        return 0;
    }

    @nativeFunction(0x6894A027, 150)
    @I32 sceChkregGetPsFlags(@U32 _output: number, @I32 index: number) {
        // The modeled retail console cannot expose the diagnostic factory flags.
        return index === 0 ? Errors.ERROR_INVALID_VALUE : Errors.ERROR_INVALID_INDEX;
    }

    @nativeFunction(0x7939C851, 150)
    @I32 sceChkregGetPspModel() {
        return pspModelForMemory(this.context.memory).series;
    }
}
