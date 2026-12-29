import {Emulator} from '../../src/emu/emulator';
import {waitAsync} from '../../src/global/async';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP access point control driver imports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`scans and delivers a callback through kernel imports on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {config, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const bssid = new Uint8Array([0x02, 0x11, 0x22, 0x33, 0x44, 0x55]);
                config.wlanAccessPoints = [{ssid: 'Local test access point', bssid, channel: 6, strength: 90, security: 0}];
                config.wlanProfiles[1] = {name: 'Local test access point', ssid: 'Local test access point', startBrowser: true};
                const {memory, modules, call} = syscallFixture(interpreted, emulator.context);
                const user = (nid: number, ...args: number[]) => call('sceNetApctl', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('sceNetApctl_lib', nid, ...args);
                const library2 = (nid: number, ...args: number[]) => call('sceNetApctl_lib2', nid, ...args);
                const code = 0x08830000, out = code + 0x100, size = out + 16, results = size + 8, descriptor = results + 16;
                memory.memset(out, 0, 16);
                for (const nid of [0x0C7FFA5C, 0x4C19731F, 0x7CFAB990, 0x96BEB231, 0xB3CF6849, 0xE11BAFAB]) {
                    assert.ok(modules.getByName('sceNetApctl').getByNid(nid)?.unimplemented);
                }
                for (const callback of [code, code + 8]) memory.sw(callback, 0x03e00008);
                // sw a2,0(t0); lw t1,4(t0); addiu t1,t1,1; sw t1,4(t0); jr ra; nop
                [0xad060000, 0x8d090004, 0x25290001, 0xad090004, 0x03e00008, 0].forEach((word, i) => memory.sw(code + 16 + i * 4, word));
                assert.equal(kernel(0xB3CF6849), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                assert.equal(library2(0x4C19731F, 1, descriptor), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                assert.equal(user(0xE2F91F9B, 0x1600, 0x30), 0);
                assert.equal(user(0x8ABADD51, code, 0), 0);
                assert.equal(user(0x8ABADD51, code + 8, 0), 1);
                const handler = kernel(0x7CFAB990, code + 16, out);
                assert.equal(handler, 2);
                const internal03 = user(0xA7BB73DF, code + 16, out + 8);
                assert.equal(internal03, 3);
                assert.equal(user(0x8ABADD51, code + 24, 0), SceKernelErrors.ERROR_NET_APCTL_TOO_MANY_HANDLERS);
                assert.equal(kernel(0xB3CF6849), 0);
                clock.advanceMicroseconds(1200);
                while (clock.runDue()) { }
                clock.advanceMicroseconds(1600000);
                while (clock.runDue()) { }

                assert.equal(kernel(0x0C7FFA5C, size, 0), 0);
                assert.equal(memory.lw(size), 8);
                assert.equal(kernel(0x0C7FFA5C, size, results), 0);
                assert.equal(memory.lw(results), 0);
                const id = memory.lw(results + 4);
                assert.equal(id, 1);
                assert.equal(kernel(0x96BEB231, id, 0, descriptor), 0);
                assert.ok(memory.readBytes(descriptor, 6).every((byte, i) => byte === bssid[i]));

                resumeScheduler();
                // The callback thread can yield to the host before both scan events are delivered.
                for (let attempt = 0; attempt < 100 && (memory.lw(out + 4) < 2 || memory.lw(out + 12) < 2); attempt++) {
                    Microtask.execute();
                    await waitAsync(1);
                }
                assert.equal(memory.lw(out), 2);
                assert.equal(memory.lw(out + 4), 2);
                assert.equal(memory.lw(out + 8), 2);
                assert.equal(memory.lw(out + 12), 2);
                assert.equal(user(0x5963991B, internal03), SceKernelErrors.ERROR_NET_APCTL_INVALID_INDEX);
                assert.equal(user(0x6F5D2981, internal03), 0);
                assert.equal(user(0x6F5D2981, internal03), SceKernelErrors.ERROR_NET_APCTL_NO_ENTRY);
                assert.equal(kernel(0xE11BAFAB, handler), 0);
                assert.equal(kernel(0xE11BAFAB, handler), SceKernelErrors.ERROR_NET_APCTL_NO_ENTRY);
                assert.equal(user(0xCFB957C6, 1), 0);
                clock.advanceMicroseconds(400000);
                while (clock.runDue()) { }
                memory.memset(descriptor, 0, 6);
                assert.equal(library2(0x4C19731F, 1, descriptor), 0);
                assert.ok(memory.readBytes(descriptor, 6).every((byte, i) => byte === bssid[i]));
                memory.sw(descriptor + 4, 0xa5a5a5a5);
                assert.equal(user(0x2BEFDF23, 17, descriptor), 0);
                assert.equal(memory.lwu(descriptor), 1);
                config.wlanProfiles[1] = 'Local test access point';
                assert.equal(library2(0x4C19731F, 17, descriptor), 0);
                assert.equal(memory.lwu(descriptor), 1);
                assert.equal(memory.lwu(descriptor + 4), 0xa5a5a5a5);
                assert.equal(user(0x2BEFDF23, 17, 0), SceKernelErrors.ERROR_NET_APCTL_INVALID_ARGUMENT);
                assert.equal(library2(0x4C19731F, 0x100, descriptor), SceKernelErrors.ERROR_NET_APCTL_INVALID_CODE);
                assert.equal(memory.lw(out + 12), 2);
                assert.equal(user(0xB3EDD0EC), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
