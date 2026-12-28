import {PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP NP sign-in utility', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        it(`reports an unavailable service and handles PSP button cancellation on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('NP sign-in utility', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
                const clock = threadManager.clock;
                const input = new class extends PspControllerContributor {}();
                emulator.controller.addContributor(input);
                const buttons = (value: PspCtrlButtons) => {
                    input.data.buttons = value;
                    emulator.controller.frame(clock.microseconds);
                };
                const address = 0x08830000, marker = 0x76543210;
                const init = (pointer = address) => utility(0x16D02AF0, pointer);
                const status = () => utility(0x86ABDB1B);
                const update = () => utility(0xF3FBC572, 1);
                const shutdown = () => utility(0xE19C97D6);
                const prepare = (buttonSwap: number) => {
                    memory.sw(address, 0x40);
                    memory.sw(address + 8, buttonSwap);
                    for (let offset = 0x1c; offset <= 0x40; offset += 4) memory.sw(address + offset, marker + offset);
                };
                const checkRequest = (result: number, signinStatus: number) => {
                    assert.equal(memory.lwu(address), 0x40);
                    for (let offset = 0x1c; offset <= 0x40; offset += 4) {
                        assert.equal(memory.lwu(address + offset),
                            offset === 0x1c ? result : offset === 0x30 ? signinStatus : marker + offset);
                    }
                };
                assert.equal(status(), Errors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(init(0), Errors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                memory.sw(address, 0x3c);
                assert.equal(init(), Errors.ERROR_UTILITY_INVALID_PARAM_SIZE);
                const lastWord = address + memory.validRangeSize(address) - 4;
                memory.sw(lastWord, 0x40);
                assert.equal(init(lastWord), Errors.ERROR_UTILITY_INVALID_PARAM_ADDR);

                prepare(0);
                assert.equal(init(address + 1), Errors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                assert.equal(init(), 0);
                assert.equal(status(), 1);
                assert.equal(utility(0xF6269B82, 0), Errors.ERROR_UTILITY_INVALID_STATUS); // OSK init
                assert.equal(update(), Errors.ERROR_UTILITY_INVALID_STATUS);
                assert.equal(shutdown(), Errors.ERROR_UTILITY_INVALID_STATUS);
                clock.advanceMicroseconds(201000);
                assert.equal(status(), 2);
                assert.equal(update(), 0);
                clock.advanceMicroseconds(1001000);
                assert.equal(status(), 2);
                assert.equal(update(), 0);
                assert.equal(status(), 2);
                clock.advanceMicroseconds(502000);
                assert.equal(status(), 3);
                assert.equal(update(), Errors.ERROR_UTILITY_INVALID_STATUS);
                checkRequest(marker + 0x1c, marker + 0x30);
                assert.equal(shutdown(), 0);
                assert.equal(status(), 4);
                checkRequest(0x80550401, 3);
                assert.equal(init(), Errors.ERROR_UTILITY_INVALID_STATUS);
                clock.advanceMicroseconds(502000);
                assert.equal(status(), 0);

                prepare(1);
                buttons(PspCtrlButtons.circle);
                assert.equal(init(), 0);
                clock.advanceMicroseconds(201000);
                assert.equal(update(), 0); // Held before launch.
                clock.advanceMicroseconds(502000);
                assert.equal(status(), 2);
                buttons(PspCtrlButtons.cross);
                assert.equal(update(), 0); // Confirm button with buttonSwap = 1.
                buttons(PspCtrlButtons.circle);
                assert.equal(update(), 0);
                clock.advanceMicroseconds(502000);
                assert.equal(status(), 3);
                assert.equal(shutdown(), 0);
                checkRequest(2, 2);
                clock.advanceMicroseconds(502000);
                memory.sw(address, 0x38);
                memory.sw(address + 0x30, 0); // NETCONF infrastructure action.
                assert.equal(utility(0x4DB1E739, address), 0); // Netconf can open without polling sign-in again.
                assert.equal(status(), Errors.ERROR_UTILITY_WRONG_TYPE);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});
