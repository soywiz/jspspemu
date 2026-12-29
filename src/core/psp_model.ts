import {Memory} from './memory';

const europeRegion = 2;
const worldwideGameRegion = 0xf;
const videoMediaType = 0x20;

export const retailPspIdentity = {
    companyCode: 1,
    productCode: 5,
    factoryCode: 1,
    umdRegionCodes: [europeRegion, worldwideGameRegion, videoMediaType | europeRegion] as readonly number[],
};

const psp1000 = {
    kernelId: 0, series: 1, productSubCode: 1, tachyon: 0x00300000, baryon: 0x00040600, pommel: 0x103, nandMiB: 32,
    usbChargingSupported: false,
};
const psp2000 = {
    kernelId: 1, series: 2, productSubCode: 3, tachyon: 0x00500000, baryon: 0x0022B200, pommel: 0x123, nandMiB: 64,
    usbChargingSupported: true,
};

export function pspModelForMemory(memory: Memory) {
    return memory.mainRamSize > Memory.STANDARD_RAM_SIZE ? psp2000 : psp1000;
}
