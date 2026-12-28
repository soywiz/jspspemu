import {EmulatorContext} from '../../src/emu/context';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP SSL memory pool', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reserves and releases guest RAM through the SSL imports on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const ssl = (nid: number, ...args: number[]) => call('sceSsl', nid, ...args);
            const arena = context.memoryManager.userPartition;
            const available = arena.getTotalFreeMemory(), output = 0x08830000, size = 0x4000;
            assert.equal(ssl(0x191CDEFF), SceKernelErrors.ERROR_SSL_NOT_INIT);
            assert.equal(ssl(0x0EB43B06, output), SceKernelErrors.ERROR_SSL_NOT_INIT);
            assert.equal(ssl(0x957ECBE2, 0), SceKernelErrors.ERROR_SSL_INVALID_PARAMETER);
            assert.equal(ssl(0x957ECBE2, -1), SceKernelErrors.ERROR_SSL_INVALID_PARAMETER);
            assert.equal(ssl(0x957ECBE2, available + 1), SceKernelErrors.ERROR_SSL_OUT_OF_MEMORY);
            assert.equal(arena.getTotalFreeMemory(), available);
            assert.equal(ssl(0x957ECBE2, size), 0);
            assert.equal(arena.getTotalFreeMemory(), available - size);
            assert.equal(ssl(0x957ECBE2, size * 2), SceKernelErrors.ERROR_SSL_ALREADY_INIT);

            assert.equal(ssl(0xB99EDE6A, output), 0);
            assert.equal(memory.lwu(output), size);
            assert.equal(ssl(0x0EB43B06, output + 4), 0);
            assert.equal(memory.lwu(output + 4), 0);
            assert.equal(ssl(0xB99EDE6A, output + 1), SceKernelErrors.ERROR_SSL_INVALID_PARAMETER);
            assert.equal(memory.lwu(output), size);
            assert.equal(ssl(0x191CDEFF), 0);
            assert.equal(arena.getTotalFreeMemory(), available);
            assert.equal(ssl(0xB99EDE6A, output), SceKernelErrors.ERROR_SSL_NOT_INIT);
            assert.equal(ssl(0x957ECBE2, size * 2), 0);
            assert.equal(ssl(0xB99EDE6A, output), 0);
            assert.equal(memory.lwu(output), size * 2);
            assert.equal(ssl(0x191CDEFF), 0);
            assert.equal(arena.getTotalFreeMemory(), available);
        });
    }
});
