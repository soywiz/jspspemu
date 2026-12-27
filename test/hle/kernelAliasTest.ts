import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP firmware and cross-library aliases', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`binds the shared kernel functions without shadowing existing exports on the ${backend}`, () => {
            const {memory, state, modules, call} = syscallFixture(interpreted);
            const aliases: [string, string, number[]][] = [
                ['Kernel_Library', 'LoadExecForUser', [0x05572A5F, 0x4AC57943]],
                ['Kernel_Library', 'ThreadManForUser', [0xD13BDE95]],
                ['Kernel_Library', 'SysMemForKernel', [0x8AE776AF]],
                ['ThreadManForUser', 'UtilsForUser', [0x71EC4271, 0x79D1C3FA, 0x91E4F6A7, 0xB435DEC5]],
                ['InterruptManager', 'InterruptManagerForKernel', [0xFE28C6D9]],
                ['sceSuspendForKernel', 'sceSuspendForUser', [0x3E0271D3, 0xA14F40B2, 0xA569E425]],
            ];
            for (const [alias, canonical, nids] of aliases) {
                for (const nid of nids) {
                    const fn = modules.getByName(canonical).getByNid(nid);
                    assert.ok(fn);
                    assert.ok(modules.getByName(alias).getByNid(nid) === fn);
                }
            }
            const addr = 0x08820000;
            assert.equal(call('Kernel_Library', 0x8AE776AF, addr, 0xD5, 4), addr);
            assert.equal(memory.lwu(addr), 0xD5D5D5D5);
            assert.equal(call('ThreadManForUser', 0x71EC4271, addr, 0), 0);
            assert.ok(memory.lwu(addr) > 0);
            state.insideInterrupt = true;
            assert.equal(call('InterruptManager', 0xFE28C6D9), 1);
            assert.equal(call('InterruptManager', 0x4023E1A7, 0xFFFFFFFF, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
        });

        it(`shares user memory UIDs and SDK values across firmware NIDs on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const sysmem = (nid: number, ...args: number[]) => call('SysMemUserForUser', nid, ...args);
            const name = 0x08820000;
            memory.getPointerStream(name)!.writeStringz('firmware alias');
            const uid = sysmem(0x7158CE7E, 2, name, 1, 0x123, 0);
            const address = sysmem(0x9D9A5BA1, uid);
            assert.ok(memory.isValidRange(address, 0x123));
            assert.equal(sysmem(0xF12A62F7, uid), address);
            assert.equal(sysmem(0xACBD88CA), memory.mainRamSize - 0x800000);
            assert.equal(sysmem(0xC1A26C6F, uid), 0);
            assert.equal(sysmem(0x50F61D8A, uid), SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID);
            assert.equal(sysmem(0xC886B169), sysmem(0x3FC9AE6A));
            assert.equal(sysmem(0x7591C7DB, 0x06060110), 0);
            assert.equal(sysmem(0xB4F00CB5), 0x06060110);
        });
    }
});
