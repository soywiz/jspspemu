import {PspController, PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {PspLanguages} from '../../src/hle/structs';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP controller interception and system settings', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`round-trips the impose status through firmware and VSH imports on ${backend}`, () => {
            const emu = new Emulator();
            emu.cpuConfig.backend = backend;
            emu.start();
            try {
                const {context} = emu;
                const thread = context.threadManager.create('Impose status', 0, 0x20, 0x2000);
                const {call, modules} = syscallFixture(backend === 'interpreter', context, thread.state);
                const driver = (nid: number, ...args: number[]) => call('sceImpose_driver', nid, ...args);
                const bridge = (nid: number, ...args: number[]) => call('sceVshBridge', nid, ...args);
                const readers = [0x1B6E3400, 0xE5CC539F, 0x2EC0246D, 0x5B7331D7, 0x04BC5517, 0xB3EAE8F0];
                const writers = [0x9C8C6C81, 0xC10C3D39, 0x8434B075, 0x4EFE93B1, 0xC860DB52, 0x01EF0650, 0x2462EFE4, 0xBB12F974];
                assert.equal(driver(0xBB12F974, 4), 0);
                for (const nid of readers) assert.equal(driver(nid), 4);
                for (const [index, nid] of writers.entries()) {
                    const status = index % 5;
                    assert.equal(driver(nid, status), 0);
                    assert.equal(bridge(0xCA719C34), status);
                    assert.equal(modules.getByName('sceImpose').getByNid(nid), undefined);
                }
                assert.equal(bridge(0x4E4E4DA3, 4), 0);
                assert.equal(driver(0xB3EAE8F0), 4);
                assert.equal(driver(0x0F067E16), 0);
                assert.equal(driver(0x3C318569, 8, 1), 0);
                assert.equal(bridge(0xCA719C34), 4);
                assert.equal(driver(0x0F067E16), 9);
                assert.equal(driver(0x0F067E16), 0);
            } finally {
                emu.stop();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`filters positive, negative and latched reads through the controller on the ${backend}`, () => {
            const emu = new Emulator();
            emu.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emu.context);
                const controller = emu.context.controller as PspController;
                const input = new class extends PspControllerContributor {}();
                input.data.buttons = PspCtrlButtons.cross | PspCtrlButtons.circle;
                controller.addContributor(input);
                controller.frame(123);
                const out = 0x08820000;
                assert.equal(call('sceCtrl', 0x3A622550, out, 1), 1);
                assert.equal(memory.lwu(out + 4), input.data.buttons);
                assert.equal(call('sceCtrl_driver', 0x7CA723DC, PspCtrlButtons.circle, 1), 0);
                assert.equal(call('sceCtrl', 0x3A622550, out, 1), 1);
                assert.equal(memory.lwu(out + 4), PspCtrlButtons.cross);
                assert.equal(call('sceCtrl', 0xC152080A, out, 1), 1);
                assert.equal(memory.lwu(out + 4), ~PspCtrlButtons.cross >>> 0);
                assert.ok(call('sceCtrl', 0xB1D0E5CD, out) > 0);
                assert.equal(memory.lwu(out + 8), PspCtrlButtons.cross);
                assert.ok(memory.lwu(out + 12) & PspCtrlButtons.circle);
                assert.equal(call('sceCtrl', 0x7CA723DC, PspCtrlButtons.circle, 0), 0);
                assert.equal(call('sceCtrl', 0x3A622550, out, 1), 1);
                assert.equal(memory.lwu(out + 4), input.data.buttons);
            } finally {
                emu.stop();
            }
        });

        it(`tracks settings and consumes shared change flags on the ${backend}`, () => {
            const emu = new Emulator();
            emu.start();
            try {
                const {call} = syscallFixture(interpreted, emu.context);
                const impose = (nid: number, ...args: number[]) => call('sceImpose', nid, ...args);
                assert.equal(impose(0x531C9778, 1), 30);
                assert.equal(impose(0x810FB7FB, 1, 21), 0);
                assert.equal(impose(0xDC3BECFF, 1), 21);
                assert.equal(impose(0x3C318569, 8, 1), 0);
                assert.equal(impose(0x531C9778, 1), 0);
                assert.equal(impose(0x3C318569, 8, 2), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(impose(0x810FB7FB, 0x80, PspLanguages.SPANISH), 0);
                assert.equal(emu.context.config.language, PspLanguages.SPANISH);
                assert.equal(impose(0x967F6D4A, 120), 0);
                assert.equal(impose(0xDC3BECFF, 0x200), 120);
                assert.equal(call('sceImpose_driver', 0x0F067E16), 0x289);
                assert.equal(impose(0xB415FC59), 0);
                assert.equal(impose(0x531C9778, 0xFFFFFFFF), SceKernelErrors.ERROR_INVALID_MODE);
            } finally {
                emu.stop();
            }
        });

        it(`shares system settings across firmware driver NIDs on the ${backend}`, () => {
            const emu = new Emulator();
            emu.start();
            try {
                const {call} = syscallFixture(interpreted, emu.context);
                const driver = (nid: number, ...args: number[]) => call('sceImpose_driver', nid, ...args);
                assert.equal(driver(0xD1E9019F, 1, 21), 0);
                for (const nid of [0x4C4DF719, 0xC94AC8E2, 0x4B02F047, 0x6F502C0A]) {
                    assert.equal(driver(nid, 1), 21);
                    assert.equal(driver(nid, 0xFFFFFFFF), SceKernelErrors.ERROR_INVALID_MODE);
                }
                for (const nid of [0x44F17A7A, 0x55864BD7, 0x0BBCA0BF, 0xCD1291FD]) {
                    assert.equal(call('sceImpose', 0x810FB7FB, 8, 1), 0);
                    assert.equal(driver(nid), 9);
                    assert.equal(driver(0x0F067E16), 0);
                }
            } finally {
                emu.stop();
            }
        });
    }
});
