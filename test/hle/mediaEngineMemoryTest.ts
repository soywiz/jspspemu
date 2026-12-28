import type {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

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
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`changes reset and clock bits through firmware aliases on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const {clock} = context.threadManager;
                clock.leaveIdle();
                const {memory, call} = syscallFixture(interpreted, context);
                const sysreg = (nid: number) => call('sceSysreg_driver', nid);
                const reset = 0xbc10004c, bus = 0xbc100050;
                const checkBit = (register: number, bit: number, enable: number[], disable: number[]) => {
                    for (const nid of enable) {
                        memory.sw(register, 0x80);
                        assert.equal(sysreg(nid), 0);
                        assert.equal(memory.lwu(register), 0x80 | bit);
                        assert.equal(sysreg(nid), 1);
                    }
                    for (const nid of disable) {
                        memory.sw(register, 0x80 | bit);
                        assert.equal(sysreg(nid), 1);
                        assert.equal(memory.lwu(register), 0x80);
                        assert.equal(sysreg(nid), 0);
                    }
                };
                checkBit(bus, 1, [0x44F6CDA7, 0x3199CF1C, 0x38527743, 0x08E0EE7E, 0x2B3BE2C8, 0xB60FBA15, 0xD74D9041],
                    [0x158AD4FC, 0xC4C21CAB]);
                checkBit(reset, 4, [0xDE59DACB, 0xA9997109, 0x457FEBA9, 0x20C9E2C4, 0x97EA6913, 0xA36C4E9E, 0xB70793D7],
                    [0x2DB0EB28, 0x76220E94, 0x48F1C4AD, 0x2D858336, 0x5F190A4E, 0x8E6586AD, 0xE2606FCB]);
                checkBit(reset, 0x10, [0xD20581EA, 0x1A27B224], [0x7558064A, 0xB73D3619]);
                checkBit(reset, 0x20, [0x9BB70D34, 0x0AE8E549, 0x119647A7, 0x663D5471, 0x86FFE348, 0xD80E8AAF],
                    [0xFD6C562B, 0x55FF02E9]);

                const entry = 0xbfc00040, counter = 0xbfc00200;
                const program = [
                    // Set the Media Engine bootstrap bus clocks, as in me/audiofifo/audiofifo.
                    0x3c09bc10, 0x240a0304, 0xad2a0050,
                    // Advance a counter in the boot mailbox until reset.
                    0x3c1abfc0, 0x25080001, 0xaf480200, 0x1000fffd, 0,
                ];
                program.forEach((word, index) => memory.sw(entry + index * 4, word));
                const advance = () => {
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };
                memory.sw(counter, 0);
                sysreg(0x457FEBA9);
                advance();
                assert.equal(memory.lwu(counter), 0);
                sysreg(0x48F1C4AD);
                advance();
                const running = memory.lwu(counter);
                assert.ok(running > 0);
                assert.equal(memory.lwu(bus), 0x304);
                sysreg(0x457FEBA9);
                advance();
                assert.equal(memory.lwu(counter), running);
                memory.sw(counter, 0);
                sysreg(0x48F1C4AD);
                advance();
                assert.equal(memory.lwu(counter), running);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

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
