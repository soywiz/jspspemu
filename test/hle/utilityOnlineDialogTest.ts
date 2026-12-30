import {Emulator} from '../../src/emu/emulator';
import type {SystemMessageResult} from '../../src/emu/context';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {PspLanguages} from '../../src/hle/structs';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

const psn = {init: 0xA7BB7C67, update: 0x0940A1B9, status: 0x094198B8, close: 0xC130D441, size: 0x54};
const checkout = {init: 0xDA97F1AA, update: 0xB8592D5F, status: 0x3AAD51DC, close: 0x54A5C62F, size: 0x50};
const serviceDown = 0x80550401;

describe('PSP PSN and Store Checkout utility dialogs', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`returns the user's cancellation or the unavailable service result on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('PSN utility guest', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(emulator.interpreted, context, thread.state);
                const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
                const address = 0x08830000, resultOffset = 0x1C;
                let respond: ((result: SystemMessageResult) => void) | undefined;
                const messages: string[] = [];
                const presenter: NonNullable<typeof context.showSystemMessage> = (message, options) => {
                    messages.push(message);
                    assert.equal(options?.language, PspLanguages.SPANISH);
                    assert.equal(options?.swapButtons, true);
                    return new Promise(resolve => { respond = resolve; });
                };
                const start = ({init, size, status, update, close}: typeof psn) => {
                    memory.memset(address, 0xA5, size + 4);
                    memory.sw(address, size);
                    memory.sw(address + 4, PspLanguages.SPANISH);
                    memory.sw(address + 8, 0);
                    assert.equal(utility(init, address + 1), Errors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                    assert.equal(utility(init, address), 0);
                    assert.equal(utility(status), 1);
                    assert.equal(utility(update, 1), Errors.ERROR_UTILITY_INVALID_STATUS);
                    assert.equal(utility(close), Errors.ERROR_UTILITY_INVALID_STATUS);
                    threadManager.clock.advanceMicroseconds(250_000);
                    assert.equal(utility(status), 2);
                };
                const finish = ({status, close, size}: typeof psn, result: number) => {
                    assert.equal(utility(status), 3);
                    assert.equal(memory.lwu(address + resultOffset), result);
                    assert.equal(memory.lwu(address + size - 4), 0xA5A5A5A5);
                    assert.equal(memory.lwu(address + size), 0xA5A5A5A5);
                    assert.equal(utility(close), 0);
                    assert.equal(utility(status), 4);
                    threadManager.clock.advanceMicroseconds(50_000);
                    assert.equal(utility(status), 0);
                };

                assert.equal(utility(psn.status), Errors.ERROR_UTILITY_WRONG_TYPE);
                memory.sw(address, checkout.size);
                assert.equal(utility(psn.init, address), Errors.ERROR_UTILITY_INVALID_PARAM_SIZE);
                context.showSystemMessage = presenter;
                start(psn);
                assert.equal(utility(checkout.init, address), Errors.ERROR_UTILITY_INVALID_STATUS);
                assert.equal(utility(checkout.update, 1), Errors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(utility(psn.update, 1), 0);
                assert.equal(utility(psn.update, 1), 0);
                assert.equal(messages.length, 1);
                assert.ok(messages[0].includes('PlayStation Network'));
                assert.equal(memory.lwu(address + resultOffset), 0xA5A5A5A5);
                respond!(true);
                await Promise.resolve();
                finish(psn, serviceDown);

                start(checkout);
                assert.equal(utility(checkout.update, 1), 0);
                assert.equal(messages.length, 2);
                assert.ok(messages[1].includes('PlayStation Store'));
                respond!(undefined); // A dismissed host prompt can be shown again on the next update.
                await Promise.resolve();
                assert.equal(utility(checkout.status), 2);
                assert.equal(utility(checkout.update, 1), 0);
                assert.equal(messages.length, 3);
                respond!(null);
                await Promise.resolve();
                finish(checkout, 1);

                context.showSystemMessage = undefined;
                start(checkout);
                assert.equal(utility(checkout.update, 1), 0);
                finish(checkout, serviceDown);
            } finally {
                emulator.stop();
                resume();
            }
        });
    }
});
