import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {waitAsync} from '../../src/global/async';
import {CpuBreakException, Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP access point control driver imports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`connects through a temporary AP dialog profile and reports its result on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {config, threadManager, netManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const caller = threadManager.create('AP dialog fixture', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const dialog = (nid: number, ...args: number[]) => call('sceNetApDialogDummy', nid, ...args);
                const apctl = (nid: number, ...args: number[]) => call('sceNetApctl', nid, ...args);
                const init = 0xBB73FF67, connect = 0x3811281E, get = 0xCA9BE5BF, term = 0xF213BE65;
                const profile = 0x08830000, status = profile + 0x400, details = status + 0x20;
                const ssid = 'Test Access Point', bssid = Uint8Array.of(2, 0, 0, 0, 0, 7);
                const lease = {ip: 0xc0000208, mask: 0xffffff00, gateway: 0xc0000201};
                config.wlanAccessPoints = [{ssid, bssid, channel: 6, strength: 90, security: 0, localNetwork: true}];
                config.wlanProfiles[4] = {name: 'Saved profile', ssid: 'Keep me'};
                let associations = 0;
                netManager.joinInfrastructure = (target, onLease, requested) => {
                    assert.equal(target.join(), bssid.join());
                    assert.equal(JSON.stringify(requested), JSON.stringify(lease));
                    associations++;
                    onLease(lease);
                };
                const advance = (microseconds: number) => {
                    const clock = threadManager.clock;
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                    const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetApctl');
                    for (let count = 0; count < 24 && worker?.running && !worker.suspended; count++) {
                        try { worker.runStep(); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                };
                const write = (offset: number, value: string) => memory.getPointerStream(profile + offset)!.writeStringz(value);
                const readStatus = (state: number, error = 0) => {
                    memory.memset(status, 0x5a, 12);
                    assert.equal(dialog(get, status), 0);
                    assert.equal(memory.lwu(status), state);
                    assert.equal(memory.lwu(status + 4), error);
                    assert.equal(memory.lwu(status + 8), 0x5a5a5a5a);
                };
                memory.memset(profile, 0, 0x330);
                write(0, ssid);
                memory.sw(profile + 0x38, 1);
                write(0x3c, '192.0.2.8');
                write(0x4c, '255.255.255.0');
                write(0x5c, '192.0.2.1');
                memory.sw(profile + 0x13c, 1);
                write(0x140, '192.0.2.53');
                write(0x150, '0.0.0.0');
                memory.sw(profile + 0x160, 1);
                write(0x164, 'proxy.psp.test');
                memory.sh(profile + 0x1e4, 8080);

                readStatus(0);
                assert.equal(dialog(get, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(dialog(connect, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(dialog(init), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                assert.equal(apctl(0xE2F91F9B, 0x2000, 0x30), 0);
                assert.equal(dialog(init), 0);
                assert.equal(dialog(init), SceKernelErrors.ERROR_ALREADY);
                assert.equal(dialog(connect, profile), 0);
                assert.equal(dialog(connect, profile), SceKernelErrors.ERROR_BUSY);
                readStatus(1);
                advance(2600000);
                readStatus(2);
                assert.equal(associations, 1);
                assert.equal(dialog(connect, profile), 0);
                readStatus(2);
                assert.equal(associations, 1);
                assert.equal(apctl(0x2BEFDF23, 14, details), 0);
                assert.equal(memory.getPointerStream(details)!.readStringz(), 'proxy.psp.test');
                assert.equal(config.wlanProfile(4)?.ssid, 'Keep me');

                assert.equal(apctl(0x24FE91A1), 0);
                advance(1100000);
                readStatus(3);
                write(0, 'Unknown AP');
                memory.sw(profile + 0x24, 4);
                memory.sw(profile + 0x13c, 0);
                memory.memset(profile + 0x140, 0, 32);
                memory.sw(profile + 0x2ec, 1);
                write(0x2f0, 'synthetic key');
                assert.equal(dialog(connect, profile), 0);
                const draft = config.wlanProfile(0);
                assert.equal(draft?.authentication?.security, 4);
                assert.equal(draft?.authentication?.wpaKeyType, 1);
                assert.equal(new TextDecoder().decode(draft?.authentication?.wpaKey), 'synthetic key');
                assert.equal(draft?.ipv4?.primaryDns, 0);
                readStatus(1);
                advance(400000);
                readStatus(3, 0x80410a07);
                assert.equal(dialog(term), 0);
                assert.equal(dialog(term), 0);
                readStatus(3, 0x80410a07);
                assert.equal(apctl(0x8ABADD51, profile + 0x400, 0), 0);
                assert.equal(apctl(0xB3EDD0EC), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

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
