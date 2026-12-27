import {EmulatorContext} from '../../src/emu/context';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel memory exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`queries and resizes tracked memory blocks on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const name = 0x08820000, out = name + 0x100;
            memory.getPointerStream(name)!.writeStringz('kernel-block');
            const max = kernel(0xE6581468, 1);
            const block = kernel(0x7158CE7E, 1, name, 0, 257, 0);
            const address = kernel(0xF12A62F7, block);
            assert.equal(address, 0x88000000);
            const blockHeadNids = [0x9D9A5BA1, 0xBC3AFFF2, 0x5136926D, 0x9E55F4DA,
                0x950BCB31, 0x2BDA1AC9, 0xFEB5C72B, 0x52B54B93];
            for (const nid of blockHeadNids) assert.equal(kernel(nid, block), address);
            assert.equal(kernel(0xE6581468, 1), max - 512);
            assert.equal(kernel(0xFAF29F34, address + 4, out, out + 4), 0);
            assert.equal(memory.lwu(out), 1);
            assert.equal(memory.lwu(out + 4), block);
            for (const nid of [0x55A40B2C, 0xC4EEAF20]) {
                memory.sw(out, 16);
                assert.equal(kernel(nid, 1, out), 0);
                assert.equal(memory.lwu(out + 4), address);
                assert.equal(memory.lwu(out + 12), 0xC);
            }
            memory.sw(out, 56);
            assert.equal(kernel(0xE860BE8F, block, out), 0);
            assert.equal(memory.getPointerStream(out + 4)!.readStringz(), 'kernel-block');
            assert.equal(memory.lwu(out + 40), address);
            assert.equal(memory.lwu(out + 44), 257);
            assert.equal(kernel(0xFB5BEB66, block, 256, 0), SceKernelErrors.ERROR_KERNEL_FAILED_RESIZE_MEMBLOCK);
            assert.equal(kernel(0xFB5BEB66, block, 0, 256), 0);
            assert.equal(kernel(0xE860BE8F, block, out), 0);
            assert.equal(memory.lwu(out + 44), 513);
            assert.equal(kernel(0xB6D61D02, block), 0);
            for (const nid of blockHeadNids) assert.equal(kernel(nid, block), 0);
            assert.equal(kernel(0xE6581468, 1), max);
            assert.equal(kernel(0xFAF29F34, address, out, out + 4), 0xFFFFFFFF);
        });

        it(`shares firmware metadata and performs kernel copies and fills on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x100;
            const userVersion = call('SysMemUserForUser', 0x3FC9AE6A);
            assert.equal(kernel(0x3FC9AE6A), userVersion);
            assert.equal(call('SysMemUserForUser', 0x7591C7DB, 0x05050000), 0);
            for (const nid of [0xFC114573, 0x9110439F, 0x12720EDA, 0x1DFCB40D,
                0x2CFF6F90, 0xF3A2E92B, 0xB9796F69, 0xF0E0AB7A, 0xB4F00CB5]) {
                assert.equal(kernel(nid), 0x05050000);
            }
            for (const nid of [0x07C586A1, 0x458A70B5, 0x4823B9D9, 0x6373995D, 0x864EBFD7, 0xA3B0B6BC, 0xDA07DC6E]) {
                assert.equal(kernel(nid), memory.mainRamSize > 32 * 1024 * 1024 ? 1 : 0);
            }
            assert.equal(kernel(0x6D9E2DD6), memory.mainRamSize);
            const memsetNids = [0xA089ECA4, 0xB232294A, 0xCFF98084, 0x48BC0048, 0x10652B45,
                0x2358E4B1, 0x74F3DC82, 0x2CFE3B22, 0x8AE776AF];
            for (const [index, nid] of memsetNids.entries()) {
                const value = 0xA5 - memsetNids.length + index + 1;
                assert.equal(kernel(nid, src, value, 16), src);
                assert.equal(memory.lbu(src + 15), value);
            }
            assert.equal(kernel(0x22A114DC, src + 4, 0x12345678, 4), 0);
            assert.equal(kernel(0x181065AB, dst, src, 16), dst);
            assert.equal(memory.lwu(dst), 0xA5A5A5A5);
            assert.equal(memory.lwu(dst + 4), 0x12345678);
            assert.equal(kernel(0x9BAC123D, dst + 4, dst, 12), dst + 4);
            assert.equal(memory.lwu(dst + 8), 0x12345678);
        });

        it(`keeps the game metadata block stable across firmware versions on the ${backend}`, () => {
            const context = new EmulatorContext();
            context.gameId = 'ULUS12345';
            const {memory, call} = syscallFixture(interpreted, context);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const gameInfoNids = [0xCD617A94, 0xB1634112, 0xB3C487AF, 0xB7BB3534, 0x0D547E7F,
                0x2694D47F, 0xAB5E85E5, 0x3C4C5630, 0xEF29061C];
            const pointer = kernel(gameInfoNids[0]);
            assert.ok(pointer >= 0x88000000);
            for (const nid of gameInfoNids) assert.equal(kernel(nid), pointer);
            assert.equal(memory.lwu(pointer), 220);
            assert.equal(memory.readStringz(pointer + 68), 'ULUS12345');

            assert.equal(call('SysMemUserForUser', 0x7591C7DB, 0x05050000), 0);
            assert.equal(call('SysMemUserForUser', 0xF77D77CB, 0x04050000), 0);
            assert.equal(memory.lwu(pointer + 100), 0x05050000);
            assert.equal(memory.lwu(pointer + 104), 0x04050000);
            assert.equal(kernel(0x1404C1AA, 1), 0);
            assert.equal(memory.lwu(pointer + 96), 1);

            const product = 0x08830000, savedata = product + 32, version = product + 64, firmware = product + 96;
            memory.getPointerStream(product, 32)!.writeStringz('PRODUCT-LONG-123456');
            memory.getPointerStream(savedata, 32)!.writeStringz('GAMEDATA12345');
            memory.getPointerStream(version, 32)!.writeStringz('09.01-extra');
            memory.getPointerStream(firmware, 32)!.writeStringz('6.60');
            assert.equal(kernel(0x807179E7, product, 4, savedata, version, 1, 5, firmware), 0);
            assert.equal(memory.readStringz(pointer + 68), 'PRODUCT-LONG-');
            assert.equal(memory.lwu(pointer + 84), 4);
            assert.equal(memory.readStringz(pointer + 88), '6.60');
            assert.equal(memory.readStringz(pointer + 180), 'GAMEDATA12');
            assert.equal(memory.readStringz(pointer + 196), '09.01-e');
            assert.equal(memory.lwu(pointer + 212), 1);
            assert.equal(memory.lwu(pointer + 216), 5);
            assert.equal(memory.lwu(pointer + 4) & 0x1300, 0x1300);
            assert.equal(kernel(0x2A3505B9, 0, 0, 0, 0, 0, 0, 0), 0);
            assert.equal(memory.lbu(pointer + 68), 0);
            assert.equal(memory.lwu(pointer + 4) & 0x1300, 0x1200);
            assert.equal(kernel(0x4BFF26D9, product, 2, 0, 0, 1, 0, 0), 0);
            assert.equal(memory.lwu(pointer + 84), 2);
            assert.equal(kernel(0xEF29061C), pointer);
        });

        it(`creates and removes kernel UID types with real inheritance records on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const name = 0x08830000, childName = name + 32, result = name + 64, table = name + 96;
            memory.getPointerStream(name, 32)!.writeStringz('Custom');
            memory.getPointerStream(childName, 32)!.writeStringz('Derived');
            const uidman = kernel(0x536AD5E1);
            assert.ok(uidman >= 0x88000000);
            assert.equal(kernel(0xAC12F678), uidman);
            const root = memory.lwu(uidman), basic = memory.lwu(uidman + 8);
            assert.equal(memory.readStringz(memory.lwu(root + 16)), 'Root');
            assert.equal(memory.readStringz(memory.lwu(basic + 16)), 'Basic');
            assert.equal(memory.lwu(root + 24), basic);
            const generation = memory.lwu(uidman + 12);
            assert.equal(kernel(0x034129FB, name, 5, table, 0, result), 0);
            const type = memory.lwu(result);
            const meta = memory.lwu(type + 8);
            assert.equal(memory.lwu(type), type);
            assert.equal(memory.lwu(type + 4), type);
            assert.equal(memory.lwu(type + 12), ((type << 5) | ((generation & 63) << 1) | 1) >>> 0);
            assert.equal(memory.lbu(type + 20), 9);
            assert.equal(memory.lbu(type + 21), 7);
            assert.equal(memory.lwu(type + 28), basic);
            assert.equal(memory.lwu(type + 32), table);
            assert.equal(memory.lwu(meta + 28), memory.lwu(basic + 8));
            assert.equal(memory.readStringz(memory.lwu(meta + 16)), 'MetaCustom');
            assert.equal(memory.lwu(root + 24), type);
            assert.equal(kernel(0xFEFC8666, name, 0, 0, 0, result), SceKernelErrors.ERROR_KERNEL_UIDTYPE_ALREADY_EXISTS);
            assert.equal(kernel(0xAD09C397, childName, childName, 0, 0, 0, result), SceKernelErrors.ERROR_KERNEL_UIDTYPE_NOT_FOUND);
            assert.equal(kernel(0xD222DAA7, name, childName, 4, 0, 0, result), 0);
            const derived = memory.lwu(result);
            assert.equal(memory.lwu(derived + 28), type);
            assert.equal(memory.lbu(derived + 20), 10);
            assert.equal(memory.lwu(meta + 24), 1);
            assert.equal(kernel(0x1ECAB5C4, type), SceKernelErrors.ERROR_KERNEL_UIDTYPE_NOT_EMPTY);
            assert.equal(kernel(0xD1BAB054, derived), 0);
            assert.equal(memory.lwu(meta + 24), 0);
            assert.equal(kernel(0x1ECAB5C4, type), 0);
            assert.equal(memory.lwu(root + 24), basic);
        });
    }
});
