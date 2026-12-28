import {PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import type {SystemMessageOptions, SystemMessageResult} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP HTML viewer', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        it(`owns its guest workspace and hands web URLs to the user on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                const thread = threadManager.create('HTML viewer probe', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, thread.state);
                const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
                const address = 0x08830000, url = address + 0x100, netconf = address + 0x800;
                const init = (pointer = address) => utility(0xCDC3AA41, pointer);
                const update = () => utility(0x05AFB9E4, 1);
                const status = () => utility(0xBDA7D894);
                const shutdown = () => utility(0xF5CE1134);
                const free = () => memoryManager.userPartition.getTotalFreeMemory();
                const write = (value: string) => memory.getPointerStream(url, value.length + 1)!.writeStringz(value);
                const input = new class extends PspControllerContributor {}();
                emulator.controller.addContributor(input);
                const press = (value: PspCtrlButtons) => {
                    input.data.buttons = value;
                    emulator.controller.frame(clock.microseconds);
                };
                const prepare = (size: number, options = 0) => {
                    memory.memset(address, 0, 0xac);
                    memory.sw(address, size);
                    memory.sw(address + 0x1c, 0x12345678);
                    memory.sw(address + 0x4c, options);
                    memory.sw(address + size, 0xa5a5a5a5);
                };

                assert.equal(status(), Errors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(update(), Errors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(shutdown(), Errors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(init(0), Errors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                memory.sw(address, 0x74);
                assert.equal(init(), Errors.ERROR_UTILITY_INVALID_PARAM_SIZE);
                memory.sw(netconf, 0x38);
                memory.sw(netconf + 0x30, 0);
                assert.equal(utility(0x4DB1E739, netconf), 0);
                prepare(0x70, 0x400);
                const before = free();
                const pad = memoryManager.userPartition.allocateHigh(before - 0x300000, 'HTML workspace pressure');
                assert.equal(init(), Errors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK);
                assert.equal(status(), Errors.ERROR_UTILITY_WRONG_TYPE);
                pad.deallocate();

                press(PspCtrlButtons.circle);
                assert.equal(init(), 0);
                assert.equal(free(), before - 0x380000);
                assert.equal(status(), 1);
                assert.equal(utility(0x6332AA39), 1);
                assert.equal(init(0), Errors.ERROR_UTILITY_INVALID_STATUS);
                assert.equal(update(), Errors.ERROR_UTILITY_INVALID_STATUS);
                clock.advanceMicroseconds(201000);
                assert.equal(status(), 2);
                assert.equal(update(), 0); // The button was held at launch.
                assert.equal(shutdown(), Errors.ERROR_UTILITY_INVALID_STATUS);
                press(PspCtrlButtons.cross);
                assert.equal(update(), 0);
                assert.equal(status(), 2);
                press(PspCtrlButtons.circle);
                assert.equal(update(), 0);
                assert.equal(status(), 3);
                assert.equal(memory.lwu(address + 0x1c), 0);
                assert.equal(memory.lwu(address + 0x70), 0xa5a5a5a5);
                assert.equal(free(), before - 0x380000);
                assert.equal(shutdown(), 0);
                assert.equal(free(), before);
                assert.equal(status(), 4);
                clock.advanceMicroseconds(41000);
                assert.equal(status(), 0);
                assert.equal(utility(0x6332AA39), 2);

                let answer!: (result: SystemMessageResult) => void;
                const prompts: SystemMessageOptions[] = [];
                context.showSystemMessage = (_message, options) => {
                    prompts.push(options!);
                    return new Promise(resolve => answer = resolve);
                };
                const finish = async () => {
                    assert.equal(status(), 2);
                    answer(null);
                    await Promise.resolve();
                    assert.equal(status(), 3);
                    assert.equal(shutdown(), 0);
                    clock.advanceMicroseconds(41000);
                };
                prepare(0xa8, 0x400);
                write('https://Example.test/path');
                memory.sw(address + 0x68, url); // Use the home address when no initial address was supplied.
                assert.equal(init(), 0);
                assert.equal(free(), before - 0x480000);
                clock.advanceMicroseconds(201000);
                assert.equal(update(), 0);
                assert.equal(update(), 0);
                assert.equal(prompts.length, 1);
                assert.equal(prompts[0].browser?.url, 'https://example.test/path');
                assert.equal(prompts[0].swapButtons, false);
                assert.equal(memory.lwu(address + 0x1c), 0x12345678);
                await finish();

                for (const unsafe of ['javascript:alert(1)', 'https://name:secret@example.test/', 'https://example.test/\\foo']) {
                    prepare(0xa8);
                    write(unsafe);
                    memory.sw(address + 0x40, url);
                    assert.equal(init(), 0);
                    clock.advanceMicroseconds(201000);
                    assert.equal(update(), 0);
                    assert.equal(prompts[prompts.length - 1].browser?.url, undefined);
                    await finish();
                }
                assert.equal(prompts.length, 4);
                assert.equal(free(), before);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});
