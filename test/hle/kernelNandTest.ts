import {create, Memory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP motherboard models', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reports both emulated PSP models through NAND driver imports on the ${backend}`, () => {
            for (const [ramSize, model, totalBlocks] of [
                [Memory.STANDARD_RAM_SIZE, 0, 2048],
                [Memory.STANDARD_RAM_SIZE * 2, 1, 4096],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, modules} = syscallFixture(interpreted, context);
                assert.equal(call('SysMemForKernel', 0x07C586A1), model);
                assert.equal(call('sceNand_driver', 0xCE9843E6), 512);
                assert.equal(call('sceNand_driver', 0xB07C41D4), 32);
                assert.equal(call('sceNand_driver', 0xC1376222), totalBlocks);
                assert.equal(modules.findByName('sceNand')?.getByNid(0xC1376222), undefined);
            }
        });

        it(`reports the motherboard revisions through hardware driver imports on the ${backend}`, () => {
            for (const [ramSize, tachyon, baryon, pommel] of [
                [Memory.STANDARD_RAM_SIZE, 0x00300000, 0x00040600, 0x103],
                [Memory.STANDARD_RAM_SIZE * 2, 0x00500000, 0x0022B200, 0x123],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, memory, modules} = syscallFixture(interpreted, context);
                const destination = 0x08830000;
                memory.sw(destination + 8, 0xAABBCCDD);
                assert.equal(call('sceSysreg_driver', 0xE2A5D1EE), tachyon);
                assert.equal(call('sceSyscon_driver', 0xFD5C58CB), baryon);
                assert.equal(call('sceSyscon_driver', 0x7EC5A957, destination), 0);
                assert.equal(call('sceSyscon_driver', 0xE7E87741, destination + 4), 0);
                assert.equal(memory.lwu(destination), baryon);
                assert.equal(memory.lwu(destination + 4), pommel);
                assert.equal(memory.lwu(destination + 8), 0xAABBCCDD);
                assert.equal(call('sceSyscon_driver', 0x7EC5A957, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(call('sceSyscon_driver', 0xE7E87741, destination + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(modules.findByName('sceSyscon')?.getByNid(0x7EC5A957), undefined);
            }
        });

        it(`reports consistent retail console identity through driver imports on the ${backend}`, () => {
            for (const [ramSize, series, subCode] of [
                [Memory.STANDARD_RAM_SIZE, 1, 1],
                [Memory.STANDARD_RAM_SIZE * 2, 2, 3],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, memory, modules} = syscallFixture(interpreted, context);
                const output = 0x08830000, identity = output + 32, driverIdentity = identity + 32;
                memory.memset(output, 0xcc, 12);
                assert.equal(call('sceChkreg_driver', 0x7939C851), series);
                assert.equal(call('sceChkreg_driver', 0x59F8491D, output), 0);
                assert.equal(memory.getPointerU8Array(output, 8).join(), `1,0,5,0,${subCode},0,1,0`);
                assert.equal(memory.lwu(output + 8), 0xcccccccc);
                assert.equal(call('sceChkreg_driver', 0x59F8491D, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(call('sceChkreg_driver', 0x6894A027, output + 8, 1), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(call('sceChkreg_driver', 0x6894A027, output + 8, 0), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(memory.lwu(output + 8), 0xcccccccc);

                assert.equal(call('sceOpenPSID', 0xC69BEBCE, identity), 0);
                assert.equal(call('sceOpenPSID_driver', 0x19D579F0, driverIdentity, 0), 0);
                assert.equal(memory.getPointerU8Array(driverIdentity, 16).join(), memory.getPointerU8Array(identity, 16).join());
                assert.equal(modules.getByName('sceOpenPSID').getByNid(0x19D579F0), undefined);
                assert.ok(modules.getByName('sceOpenPSID_driver').getByNid(0xC69BEBCE) === modules.getByName('sceOpenPSID').getByNid(0xC69BEBCE));
            }
        });
    }
});
