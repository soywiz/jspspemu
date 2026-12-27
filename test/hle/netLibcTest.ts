import {Config} from '../../src/hle/config';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {EmulatorContext} from '../../src/emu/context';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP network utility exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`round-trips the network driver drop settings on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const result = 0x08830000;
            memory.memset(result, 0xA5, 12);
            assert.equal(call('sceNetIfhandle', 0xC80181A2, result, result + 4), 0);
            assert.equal(memory.lwu(result), 0);
            assert.equal(memory.lwu(result + 4), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xFD8585E1, 25, 300), 0);
            assert.equal(call('sceNetIfhandle', 0xC80181A2, result, result + 4), 0);
            assert.equal(memory.lwu(result), 25);
            assert.equal(memory.lwu(result + 4), 300);
            assert.equal(memory.lwu(result + 8), 0xA5A5A5A5);
            assert.equal(call('sceNetIfhandle', 0xFD8585E1, 50, 900), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xC80181A2, 0, result + 4), 0);
            assert.equal(call('sceNetIfhandle_driver', 0xC80181A2, result + 1, 0), 0);
            assert.equal(memory.lwu(result), 25);
            assert.equal(memory.lwu(result + 4), 900);
        });

        it(`writes the guest WLAN system settings through utility imports on the ${backend}`, () => {
            const context = new EmulatorContext();
            context.config = new Config();
            const {memory, call} = syscallFixture(interpreted, context);
            const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
            const result = 0x08830000;
            const set = 0x45C18506, get = 0xA5DA2406;
            assert.equal(utility(set, 2, 11), 0);
            assert.equal(utility(get, 2, result), 0);
            assert.equal(memory.lwu(result), 11);
            assert.equal(utility(set, 2, 7), SceKernelErrors.ERROR_UTILITY_INVALID_ADHOC_CHANNEL);
            assert.equal(context.config.adhocChannel, 11);
            assert.equal(utility(set, 3, 0), 0);
            assert.equal(utility(get, 3, result), 0);
            assert.equal(memory.lwu(result), 0);
            assert.equal(context.config.wlanPowerSave, false);
            assert.equal(utility(set, 3, 1), 0);
            assert.equal(context.config.wlanPowerSave, true);
            assert.equal(utility(set, 9, 0), SceKernelErrors.ERROR_UTILITY_INVALID_SYSTEM_PARAM_ID);
        });

        it(`exports only the matching network library alias NIDs on the ${backend}`, () => {
            const {memory, modules, call} = syscallFixture(interpreted);
            const user = modules.getByName('sceNet');
            const alias = modules.getByName('sceNet_lib');
            const nids = [0x2A73ADDC, 0x4753D878, 0x80C9F02A, 0x94DCA9F0, 0x9CFBC7E3,
                0xA0F16ABD, 0xB5CE388A, 0xBCBE14CF, 0xD8722983, 0xE0A81C7C];
            for (const nid of nids) {
                assert.ok(user.getByNid(nid));
                assert.ok(alias.getByNid(nid) === user.getByNid(nid));
            }
            assert.ok(!alias.getByNid(0x39AF39A6)); // sceNetInit belongs to the user library.
            assert.ok(!alias.getByNid(0xCF705E46));

            const src = 0x08820000, dst = src + 0x100;
            memory.getPointerStream(src)!.writeStringz('Hello');
            assert.equal(call('sceNet_lib', 0x80C9F02A, dst, src), dst);
            assert.equal(call('sceNet_lib', 0xD8722983, dst), 5);
            assert.equal(call('sceNet_lib', 0xBCBE14CF, dst, 0x6C), dst + 2);
            assert.equal(call('sceNet_lib', 0x4753D878, dst + 1, dst, 6), dst + 1);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), 'HHello');
            assert.equal(call('sceNet_lib', 0xE0A81C7C, dst + 1, src, 6), 0);
            assert.equal(call('sceNet_lib', 0xA0F16ABD, dst + 1, src), 0);
            assert.equal(call('sceNet_lib', 0x94DCA9F0, dst + 1, src, 2), 0);
            memory.getPointerStream(src)!.writeStringz('HELLO');
            assert.equal(call('sceNet_lib', 0x9CFBC7E3, dst + 1, src), 0);
            assert.equal(call('sceNet_lib', 0xB5CE388A, dst, src, 8), dst);
            assert.equal(memory.getPointerU8Array(dst + 5, 3).join(), '0,0,0');
            memory.getPointerStream(src)!.writeStringz('0x1f?');
            assert.equal(call('sceNet_lib', 0x2A73ADDC, src, dst, 0), 31);
            assert.equal(memory.lwu(dst), src + 4);
        });

        it(`formats, copies and swaps guest data without a transport on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const net = (nid: number, ...args: number[]) => call('sceNet', nid, ...args);
            const src = 0x08820000, dst = src + 0x100, fmt = src + 0x200, args = src + 0x300;
            assert.equal(net(0x39C1BF02, 0x1234), 0x3412);
            assert.equal(net(0x4CE03207, 0x3412), 0x1234);
            assert.equal(net(0xF5805EFE, 0x12345678), 0x78563412);
            assert.equal(net(0x93C4AF7E, 0x78563412), 0x12345678);
            assert.equal(net(0x750F705D, 0x41), 0x41);
            assert.equal(net(0x96EF9DA1, 0x41), 0x61);
            assert.equal(net(0xC13C9307, 0x61), 0x41);

            memory.getPointerStream(src)!.writeStringz(' -42abc');
            assert.equal(net(0x1FB2FDDD, src), 0xFFFFFFD6);
            assert.equal(net(0x2F305274, src, dst, 8), dst);
            assert.equal(net(0xB9085A96, src, dst, 8), 0);
            assert.equal(net(0xF48963C6, dst, 0x63), dst + 6);
            assert.equal(net(0x5705F6F9, dst, src), dst);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc -42abc');

            memory.getPointerStream(fmt)!.writeStringz('%s %02X');
            assert.equal(net(0xCF705E46, dst, fmt, src, 0xF), 10);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc 0F');
            memory.sw(args, src);
            memory.sw(args + 4, 0xAC);
            assert.equal(net(0x8687B5AB, dst, fmt, args), 10);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), ' -42abc AC');
            assert.ok(new Set(Array.from({length: 4}, () => net(0x1858883D))).size > 1);
        });
    }
});
