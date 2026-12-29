import {pspModelForMemory, retailPspIdentity} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, PTR, U32, nativeFunction} from '../utils';

export class sceChkreg_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x54495B19, 150)
    @I32 sceChkregCheckRegion(@U32 mediaType: number, @U32 region: number) {
        return Number(retailPspIdentity.umdRegionCodes.includes((mediaType | region) >>> 0));
    }

    @nativeFunction(0x59F8491D, 150)
    @I32 sceChkregGetPsCode(@PTR output: Stream | null) {
        if (!output || output.available < 8) return Errors.ERROR_INVALID_POINTER;
        const {productSubCode} = pspModelForMemory(this.context.memory);
        const {companyCode, productCode, factoryCode} = retailPspIdentity;
        output.writeUInt16(companyCode).writeUInt16(productCode).writeUInt16(productSubCode).writeUInt16(factoryCode);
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
