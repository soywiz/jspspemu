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

describe('PSP Media Engine power', () => {
    it('updates the DMACPlus clock and the AVC power and reset registers through their driver imports', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {mediaEngine, moduleManager, threadManager} = emulator.context;
            const library = moduleManager.findByName('sceMePower_driver');
            assert.ok(library, 'sceMePower_driver must link');
            const {state} = threadManager.create('Media Engine power', 0, 0x20, 0x2000);
            const call = (nid: number, enabled: number) => {
                const fn = library!.getByNid(nid);
                assert.ok(fn);
                state.setGPR(4, enabled);
                state.setGPR(2, -1);
                fn.call(emulator.context, state);
                assert.equal(state.V0, 0);
            };
            const reset = 0x1c10004c, clock = 0x1c100050, power = 0x1c100070, mailbox = 0x1fc00718;
            mediaEngine.writeWord(reset, 0x34);
            mediaEngine.writeWord(clock, 0x81);
            mediaEngine.writeWord(power, 0x80);

            call(0xB6FE3E62, 1);
            assert.equal(mediaEngine.readWord(clock), 0x91);
            call(0x05B2C420, 1);
            assert.equal(mediaEngine.readWord(power), 0x84);
            assert.equal(mediaEngine.readWord(reset), 0x14);
            assert.equal(mediaEngine.readWord(mailbox), 4);

            call(0xB6FE3E62, 0);
            assert.equal(mediaEngine.readWord(clock), 0x81);
            call(0x05B2C420, 0);
            assert.equal(mediaEngine.readWord(power), 0x80);
            assert.equal(mediaEngine.readWord(reset), 0x34);
            assert.equal(mediaEngine.readWord(mailbox), 0);
        } finally {
            emulator.stop();
        }
    });
});
