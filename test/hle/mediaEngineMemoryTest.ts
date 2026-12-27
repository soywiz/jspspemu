import type {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {assert, describe, it} from '../@microtest';

describe('PSP Media Engine memory', () => {
    it('links the allocator imports and clears only the requested bytes in Media Engine RAM', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {mediaEngine, moduleManager, threadManager} = emulator.context;
            const module = moduleManager.getByName('sceMeMemory_driver');
            const thread = threadManager.create('Media Engine memory', 0, 0x20, 0x2000);
            const call = (nid: number, a0: number, a1 = 0) => {
                const fn = module.getByNid(nid);
                assert.ok(fn);
                thread.state.setGPR(4, a0);
                thread.state.setGPR(5, a1);
                fn.call(emulator.context, thread.state);
                return thread.state.V0 >>> 0;
            };
            const meRam: Memory = Reflect.get(mediaEngine, 'memory');
            const first = call(0xA177798D, 64);
            const second = call(0x92D3BAA1, 64);
            assert.equal(first, 0x10000);
            assert.equal(second, first + 64);
            meRam.sw(first, 0x76543210);
            meRam.sw(second, 0x12345678);
            call(0x5AD660FA, first);
            assert.equal(call(0xC86500E3, 3, 1), first);
            assert.equal(meRam.lwu(first), 0x76000000);
            assert.equal(meRam.lwu(second), 0x12345678);
            assert.equal(call(0xC4EDA9F4, 0x10000, 0x10000), 0);
            assert.equal(call(0xC86500E3, 0, 64), 0);
            assert.equal(call(0xA177798D, 0x00200000), 0);
            call(0x6ED69327, second);
            assert.equal(call(0xA177798D, 64), second);
        } finally {
            emulator.stop();
        }
    });
});
