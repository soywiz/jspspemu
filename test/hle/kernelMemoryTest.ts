import {EmulatorContext} from '../../src/emu/context';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {KernelObjectType} from '../../src/hle/manager/kernelobjects';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel memory exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`calls the registered kernel reboot routine with its argument and global pointer on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const set = 0x96A3CE2C, reboot = 0xE73FBC0B, callback = 0x08820000, arg = callback + 128;
            assert.equal(kernel(reboot, arg), SceKernelErrors.ERROR_ERROR);
            // sw $gp,0($a0); addiu $v0,$a0,7; jr $ra; nop
            [0xac9c0000, 0x24820007, 0x03e00008, 0].forEach((word, i) => memory.sw(callback + i * 4, word));
            state.GP = 0x12345678;
            assert.equal(kernel(set, callback), 0);
            state.GP = 0x01020304;
            assert.equal(kernel(reboot, arg), arg + 7);
            assert.equal(memory.lwu(arg), 0x12345678);
            assert.equal(state.GP, 0x01020304);

            // sw $zero,0($a0); addiu $v0,$zero,-9; jr $ra; nop
            [0xac800000, 0x2402fff7, 0x03e00008, 0].forEach((word, i) => memory.sw(callback + 16 + i * 4, word));
            assert.equal(kernel(set, callback + 16), 0);
            assert.equal(kernel(reboot, arg), 0xfffffff7);
            assert.equal(memory.lwu(arg), 0);
            assert.equal(kernel(set, callback + 1), 0);
            assert.equal(kernel(reboot, arg), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(kernel(set, 0), 0);
            assert.equal(kernel(reboot, arg), SceKernelErrors.ERROR_ERROR);
        });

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

        it(`splits, joins and size-locks live PSP memory blocks on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const name = 0x08820000, out = name + 0x100;
            const allocate = (size: number, partition = 1) => kernel(0x7158CE7E, partition, name, 0, size, 0);
            const head = (id: number) => kernel(0xF12A62F7, id);
            const bytes = (id: number) => {
                memory.sw(out, 56);
                assert.equal(kernel(0xE860BE8F, id, out), 0);
                assert.equal(memory.readStringz(out + 4), 'split block');
                return memory.lwu(out + 44);
            };
            const blockAt = (address: number, id: number) => {
                assert.equal(kernel(0xFAF29F34, address, out, out + 4), 0);
                assert.equal(memory.lwu(out), 1);
                assert.equal(memory.lwu(out + 4), id);
            };
            const separate = [0x915EF4AC, 0x012071B7, 0x02707A77, 0x20500D8B, 0xBBCC8D4B,
                0xF17D7F21, 0x7BC702B2, 0xC8D26E46, 0xF7E78B33];
            const join = [0x5EBE73DE, 0x8C851B7A, 0xEB5817FD, 0x05B31B82, 0x978DEAEC,
                0x7D35A0A0, 0x138082C6, 0x0B791D79, 0x1AB50974];
            const lock = [0xEE867074, 0x6AB69B9A, 0xF480558F, 0xBA0B1C9A, 0x3D4B9F09,
                0x27A45A12, 0x5FBC6777, 0x30D2160C, 0x8E742787];
            memory.getPointerStream(name)!.writeStringz('split block');
            const max = kernel(0xE6581468, 1);
            let block = allocate(0x900);
            const address = head(block);
            memory.sw(address, 0xa1234567);
            memory.sw(address + 0x8fc, 0xca765432);
            for (const [index, splitNid] of separate.entries()) {
                const cutBefore = index % 2;
                const remainder = kernel(splitNid, block, cutBefore, 0x201);
                assert.ok(remainder > 0 && remainder < 0x80000000 && remainder !== block);
                assert.equal(head(block), address + (cutBefore ? 0x600 : 0));
                assert.equal(head(remainder), address + (cutBefore ? 0 : 0x300));
                assert.equal(bytes(block), 0x300);
                assert.equal(bytes(remainder), 0x600);
                blockAt(address, cutBefore ? remainder : block);
                blockAt(address + 0x8ff, cutBefore ? block : remainder);
                assert.equal(kernel(0xE6581468, 1), max - 0x900);
                const low = cutBefore ? remainder : block, high = cutBefore ? block : remainder;
                assert.equal(kernel(join[index], high, low), SceKernelErrors.ERROR_KERNEL_MEMBLOCK_FRAGMENTED);
                const joined = kernel(join[index], low, high);
                assert.ok(joined > 0 && joined < 0x80000000 && joined !== low && joined !== high);
                assert.equal(head(low), 0);
                assert.equal(head(high), 0);
                block = joined;
                assert.equal(head(block), address);
                assert.equal(bytes(block), 0x900);
                assert.equal(memory.lwu(address), 0xa1234567);
                assert.equal(memory.lwu(address + 0x8fc), 0xca765432);
            }
            assert.equal(kernel(separate[0], block, 0, 0), SceKernelErrors.ERROR_KERNEL_MEMBLOCK_CANNOT_SEPARATE);
            assert.equal(kernel(separate[0], block, 0, 0x801), SceKernelErrors.ERROR_KERNEL_MEMBLOCK_CANNOT_SEPARATE);
            assert.equal(bytes(block), 0x900);
            assert.equal(kernel(0xB6D61D02, block), 0);

            for (const lockNid of lock) {
                const low = allocate(0x200), high = allocate(0x200);
                assert.equal(kernel(lockNid, high), 0);
                assert.equal(kernel(separate[0], high, 1, 0x100), SceKernelErrors.ERROR_KERNEL_INHIBITED_RESIZE_MEMBLOCK);
                assert.equal(kernel(join[0], low, high), SceKernelErrors.ERROR_KERNEL_INHIBITED_RESIZE_MEMBLOCK);
                assert.equal(kernel(0xFB5BEB66, high, 0, 1), 0);
                assert.equal(kernel(0xFB5BEB66, high, 0, 0x100), SceKernelErrors.ERROR_KERNEL_INHIBITED_RESIZE_MEMBLOCK);
                assert.equal(bytes(high), 0x200);
                assert.equal(kernel(0xB6D61D02, low), 0);
                assert.equal(kernel(0xB6D61D02, high), 0);
                assert.equal(kernel(lockNid, high), SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID);
            }
            assert.equal(kernel(0xE6581468, 1), max);

            const kernelBlock = allocate(0x200, 2);
            const userBlock = call('SysMemUserForUser', 0x237DBD4F, 2, name, 0, 0x200, 0);
            assert.equal(head(userBlock), head(kernelBlock) + 0x200);
            assert.equal(kernel(join[0], kernelBlock, userBlock), SceKernelErrors.ERROR_KERNEL_MEMBLOCK_CANNOT_JOINT);
            assert.equal(bytes(kernelBlock), 0x200);
            assert.equal(bytes(userBlock), 0x200);
            assert.equal(kernel(0xB6D61D02, kernelBlock), 0);
            assert.equal(kernel(0xB6D61D02, userBlock), 0);

            const semaphore = context.kernelObjects.allocate(KernelObjectType.Semaphore);
            assert.equal(kernel(separate[0], semaphore, 0, 0x100), SceKernelErrors.ERROR_KERNEL_UNMATCH_TYPE_UID);
            assert.equal(kernel(join[0], semaphore, block), SceKernelErrors.ERROR_KERNEL_UNMATCH_TYPE_UID);
            assert.equal(kernel(lock[0], semaphore), SceKernelErrors.ERROR_KERNEL_UNMATCH_TYPE_UID);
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

        it(`allocates, dispatches methods on and releases custom kernel UID objects on the ${backend}`, () => {
            const {memory, state, modules, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const name = 0x08830000, derivedName = name + 32, objectName = name + 64, renamed = name + 96;
            const result = name + 128, table = name + 160, initializer = name + 192, method = name + 224;
            memory.getPointerStream(name, 32)!.writeStringz('Custom');
            memory.getPointerStream(derivedName, 32)!.writeStringz('Derived');
            memory.getPointerStream(objectName, 32)!.writeStringz('object');
            memory.getPointerStream(renamed, 32)!.writeStringz('renamed');
            const code = memory.getPointerStream(initializer, 32)!;
            code.writeUInt32(0x34081234).writeUInt32(0xac88001c).writeUInt32(0x03e00008).writeUInt32(0); // Store 0x1234 at $a0 + 28.
            memory.getPointerStream(method, 8)!.writeUInt32(0x03e00008).writeUInt32(0x00e01021); // Return the fourth argument.
            memory.getPointerStream(table, 24)!.writeUInt32(0xD310D2D9).writeUInt32(initializer)
                .writeUInt32(0x12345678).writeUInt32(method).writeUInt32(0).writeUInt32(0);

            assert.equal(kernel(0x034129FB, name, 4, table, 0, result), 0);
            const type = memory.lwu(result);
            assert.equal(kernel(0xD222DAA7, name, derivedName, 8, 0, 0, result), 0);
            const derived = memory.lwu(result);
            assert.equal(kernel(0x0A34C078, derived, objectName, 0x5A, result), 0);
            const object = memory.lwu(result), uid = memory.lwu(object + 12);
            assert.ok(object >= 0x88000000);
            assert.equal(memory.lwu(object + 8), derived);
            assert.equal(memory.lhu(object + 22), 0x5A);
            assert.equal(memory.lwu(object + 28), 0x1234);
            assert.equal(memory.lwu(derived + 4), object);
            assert.equal(memory.lwu(derived), object);
            assert.equal(memory.readStringz(memory.lwu(object + 16)), 'object');

            for (const nid of [0xCF4DE78C, 0x3DE3C6DF, 0x523E300A, 0xD7E24299, 0xF5780DAA, 0xC90B0992]) {
                assert.equal(kernel(nid, uid, result), 0);
                assert.equal(memory.lwu(result), object);
            }
            assert.equal(kernel(0x44BDF332, uid, type, result), SceKernelErrors.ERROR_KERNEL_UNMATCH_TYPE_UID);
            assert.equal(kernel(0x41FFC7F9, uid, derived, result), 0);
            assert.equal(memory.lwu(result), object);
            assert.equal(kernel(0xA7622297, uid, renamed), 0);
            assert.equal(memory.readStringz(memory.lwu(object + 16)), 'renamed');
            assert.equal(kernel(0x2E3402CC, memory.lwu(derived + 12), renamed), 0);
            assert.equal(memory.readStringz(memory.lwu(derived + 16)), 'renamed');
            assert.equal(kernel(0x235C2646, object, derived, 0x12345678, result), result);
            assert.equal(kernel(0x1ECAB5C4, derived), SceKernelErrors.ERROR_KERNEL_UIDTYPE_NOT_EMPTY);

            assert.equal(kernel(0x89A74008, derived, objectName, 0, result), 0);
            const second = memory.lwu(result), secondId = memory.lwu(second + 12);
            assert.equal(memory.lwu(derived + 4), second);
            assert.equal(memory.lwu(second + 4), object);
            assert.equal(kernel(0x8F20C4C0, uid), 0);
            assert.equal(memory.lwu(second + 4), derived);
            assert.equal(kernel(0xC90B0992, uid, result), SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID);
            const destructor = name + 256;
            const common = state.syscallManager.register(modules.getByName('SysMemForKernel').getByNid(0x235C2646)!);
            memory.getPointerStream(destructor, 8)!.writeUInt32(0x03e00008).writeUInt32((common << 6) | 0x0c);
            memory.getPointerStream(table + 16, 16)!.writeUInt32(0x87089863).writeUInt32(destructor).writeUInt32(0).writeUInt32(0);
            assert.equal(kernel(0x361F0F88, secondId), 0);
            assert.equal(memory.lwu(derived + 4), derived);
            assert.equal(kernel(0x1ECAB5C4, derived), 0);
        });
    }
});
