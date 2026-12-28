import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel debug exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`exposes retail boot switches and disc mode on the ${backend}`, () => {
            const {call} = syscallFixture(interpreted);
            const debug = (nid: number, ...args: number[]) => call('KDebugForKernel', nid, ...args);
            assert.equal(debug(0x43F0F8AB), 0);
            assert.equal(debug(0x6CB0BDA4), 0);
            for (const nid of [0x24C32559, 0x86010FCB]) {
                for (const bit of [0, 24, 31, 32, 63]) assert.equal(debug(nid, bit), 0);
                assert.equal(debug(nid, -1), SceKernelErrors.ERROR_ERROR);
                assert.equal(debug(nid, 64), SceKernelErrors.ERROR_ERROR);
            }
            assert.equal(debug(0x47570AC5), 0);
            assert.equal(debug(0xACF427DC), debug(0x86010FCB, 30));
            assert.equal(call('SystemCtrlForKernel', 0x22A45DB7), 0);
            assert.equal(call('SystemCtrlForUser', 0x22A45DB7), 0);
            assert.equal(debug(0xB41E2430), 0);
            assert.equal(debug(0x27B23800), 1);
        });

        it(`stores separate SM1 and DECI2 operations through the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const debug = (nid: number, ...args: number[]) => call('KDebugForKernel', nid, ...args);
            const table = 0x08830000;
            memory.memset(table, 0xa5, 60);
            assert.equal(debug(0xE892D9A1), 0);
            assert.equal(debug(0xF339073C), 0);
            assert.equal(debug(0x02668C61, table), 0);
            assert.equal(debug(0x604276EB, 0xD2345678), 0);
            assert.equal(debug(0xE892D9A1), table);
            assert.equal(debug(0xF339073C), 0xD2345678);
            assert.equal(debug(0x02668C61, 0x100), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(debug(0xE892D9A1), table);
            assert.ok(memory.readBytes(table, 60).every(byte => byte === 0xa5));
            assert.equal(debug(0x02668C61, 0), 0);
            assert.equal(debug(0xE892D9A1), 0);
            assert.equal(debug(0xF339073C), 0xD2345678);
            assert.equal(debug(0x604276EB, 0), 0);
            assert.equal(debug(0xF339073C), 0);
        });
    }
});
