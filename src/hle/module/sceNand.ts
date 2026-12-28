import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction} from '../utils';

const pageSize = 512;
const pagesPerBlock = 32;

export class sceNand_driver {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xCE9843E6, 150)
    @I32 sceNandGetPageSize() { return pageSize; }

    @nativeFunction(0xB07C41D4, 150)
    @I32 sceNandGetPagesPerBlock() { return pagesPerBlock; }

    @nativeFunction(0xC1376222, 150)
    @I32 sceNandGetTotalBlocks() {
        const {nandMiB} = pspModelForMemory(this.context.memory);
        return nandMiB * 1024 * 1024 / (pageSize * pagesPerBlock);
    }
}
