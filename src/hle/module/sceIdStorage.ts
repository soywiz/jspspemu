import {pspModelForMemory, retailPspIdentity} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, U32} from '../utils';

const leafSize = 512;
const umdRegionLeaf = 0x102;
const umdRegionLeafCount = 5;
const umdRegionBackupOffset = 0x20;
const umdRegionTableOffset = 0xb0;

export class sceIdStorage_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xEB830733, 150)
    @I32 sceIdStorageGetLeafSize() { return leafSize; }

    @nativeFunction(0xEB00C509, 150)
    @I32 sceIdStorageReadLeaf(@U32 key: number, @U32 output: number) {
        return this.sceIdStorageLookup(key, 0, output, leafSize);
    }

    @nativeFunction(0x6FE062D1, 150)
    @I32 sceIdStorageLookup(@U32 key: number, @U32 offset: number, @U32 output: number, @U32 length: number) {
        key &= 0xffff;
        if (key > 0xffef) return Errors.ERROR_INVALID_ID;
        if (offset >= leafSize || length > leafSize - offset) return Errors.ERROR_INVALID_VALUE;
        const data = this.readDeviceLeaf(key);
        if (!data) return Errors.ERROR_NOT_FOUND;
        const {memory} = this.context;
        if (!memory.isValidRange(output, length)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        memory.writeUint8Array(output, data.subarray(offset, offset + length));
        return 0;
    }

    private readDeviceLeaf(key: number) {
        const data = new Uint8Array(leafSize);
        const view = new DataView(data.buffer);
        const primary = key >= umdRegionLeaf + umdRegionBackupOffset ? key - umdRegionBackupOffset : key;
        if (primary >= umdRegionLeaf && primary < umdRegionLeaf + umdRegionLeafCount) {
            if (primary === umdRegionLeaf) {
                let offset = umdRegionTableOffset;
                for (const code of retailPspIdentity.umdRegionCodes) {
                    view.setUint32(offset, code, true);
                    view.setUint32(offset + 4, 0x80000000, true);
                    offset += 8;
                }
                // Firmware stops on the (1, 0) terminator.
                view.setUint32(offset, 1, true);
            }
            return data;
        }
        switch (key) {
            case 0x41:
                view.setUint32(0, 0x054c, true);
                writeUsbString(view, 4, 'Sony');
                view.setUint32(68, 5, true);
                for (const [index, letter] of [...'ABCDE'].entries()) {
                    const offset = 72 + 68 * index;
                    view.setUint32(offset, 0x1c8 + index, true);
                    writeUsbString(view, offset + 4, `PSP Type ${letter}`);
                }
                break;
            case 0x44:
                data.set(this.context.netManager.mac);
                break;
            case 0x45: {
                const model = pspModelForMemory(this.context.memory);
                view.setUint16(0, model.series > 1 ? 0x1002 : 2, true);
                data[2] = 1;
                break;
            }
            default: return undefined;
        }
        return data;
    }
}

function writeUsbString(view: DataView, offset: number, value: string) {
    view.setUint8(offset, (value.length + 1) * 2);
    view.setUint8(offset + 1, 3);
    for (let index = 0; index < value.length; index++) view.setUint16(offset + 2 + index * 2, value.charCodeAt(index), true);
}
