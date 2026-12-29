import type {CpuBackend} from '../../src/core/cpu/cpu_core';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {WlanProfileStore} from '../../src/hle/manager/wlan_profile_store';
import {sceUtility} from '../../src/hle/module/sceUtility';
import {indexedDbOpenAsync, type MyStorage} from '../../src/hle/vfs/indexeddb';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

const output = 0x08830000;
type GuestSyscall = (library: string, nid: number, ...args: number[]) => Promise<number>;

interface GuestProfiles {
    invoke: GuestSyscall;
    context: Emulator['context'];
    memory: Emulator['context']['memory'];
    seedLegacySelection(id: number): void;
    edit(nid: number, ...args: number[]): Promise<number>;
    check(id: number): Promise<number>;
    get(id: number, field: number): Promise<number>;
    text(value: string): void;
    number(value: number): void;
    readText(): string;
    readNumber(): number;
}

async function withGuestProfiles(backend: CpuBackend, open: () => Promise<MyStorage>,
    test: (guest: GuestProfiles) => Promise<void>, openRegistry?: () => Promise<MyStorage>) {
    const emulator = new Emulator(createMemory());
    emulator.cpuConfig.backend = backend;
    emulator.config.wlanProfiles[2] = 'Built-in PSP network';
    emulator.start();
    const {context} = emulator;
    context.setWlanProfileStore(new WlanProfileStore(context.config, open));
    if (openRegistry) context.setRegistryStorage(openRegistry);
    const {threadManager} = context;
    const resume = threadManager.pauseForSnapshot();
    try {
        const thread = threadManager.create('Network profile client', 0, 0x20, 0x4000);
        const {call, memory} = syscallFixture(backend === 'interpreter', context, thread.state);
        const invoke: GuestSyscall = async (library, nid, ...args) => {
            call(library, nid, ...args);
            const waiting = thread.waitingPromise;
            if (waiting) await new Promise<void>((resolve, reject) => waiting.thenFast(() => resolve(), reject));
            return thread.state.V0 >>> 0;
        };
        await test({
            invoke, context, memory,
            seedLegacySelection(id) {
                const utility = context.moduleManager.getByName('sceUtility').getInstance(sceUtility)!;
                Object.defineProperty(utility, 'latestNetParamId', {value: id, writable: true});
            },
            edit: (nid, ...args) => invoke('sceUtility_netparam_internal', nid, ...args),
            check: id => invoke('sceUtility', 0x5EEE6548, id),
            get: (id, field) => invoke('sceUtility', 0x434D4B3A, id, field, output),
            text: value => { memory.getPointerStream(output, 128)!.writeStringz(value); },
            number: value => { memory.sw(output, value); },
            readText: () => memory.getPointerStream(output, 128)!.readStringz(),
            readNumber: () => memory.lwu(output),
        });
    } finally {
        emulator.stop();
        resume();
    }
}

describe('PSP network profile persistence', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports a saved hotspot profile and its associated APCTL settings on ${backend}`, async () => {
            const storage = await indexedDbOpenAsync(`test-wlan-hotspot-${backend}`, 3, ['items']);
            const open = async () => storage;
            await withGuestProfiles(backend, open, async guest => {
                assert.equal(await guest.edit(0x072DEBF2, 4), 0);
                guest.text('Test hotspot');
                assert.equal(await guest.edit(0xFC4516F3, 1, output), 0);
                guest.number(1);
                assert.equal(await guest.edit(0x5D63AA06, 18, output), 0);
                guest.number(2);
                assert.equal(await guest.edit(0xFC4516F3, 24, output), 0);
                guest.number(4);
                assert.equal(await guest.edit(0x5D63AA06, 24, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                assert.equal(await guest.edit(0xFB0C4840, 0, 4), 0);
            });

            await withGuestProfiles(backend, open, async guest => {
                const {context, invoke, memory} = guest;
                const apctl = (nid: number, ...args: number[]) => invoke('sceNetApctl', nid, ...args);
                assert.equal(await guest.get(4, 24), 0);
                assert.equal(guest.readNumber(), 2);
                assert.equal(await invoke('sceUtility_netparam_internal', 0x67C2105B, 4, 24, output), 0);
                assert.equal(guest.readNumber(), 2);
                assert.equal(await guest.get(2, 24), 0);
                assert.equal(guest.readNumber(), 0);

                context.config.wlanAccessPoints.push({
                    ssid: 'Test hotspot', bssid: Uint8Array.of(2, 1, 2, 3, 4, 5), channel: 6, strength: 70, security: 2,
                });
                const clock = context.threadManager.clock;
                assert.equal(await apctl(0xE2F91F9B, 0x1000, 0x30), 0);
                assert.equal(await apctl(0x2BEFDF23, 18, output), Errors.ERROR_NET_APCTL_NOT_CONNECTED);
                assert.equal(await apctl(0xCFB957C6, 4), 0);
                clock.advanceMicroseconds(400000);
                while (clock.runDue()) { }
                assert.equal(await apctl(0x5DEAC81B, output), 0);
                assert.equal(guest.readNumber(), 3); // The AP has associated and is waiting for an IP lease.

                for (const field of [16, 18]) {
                    memory.sw(output + 4, 0xabcdef98);
                    assert.equal(await apctl(0x2BEFDF23, field, output), 0);
                    assert.equal(guest.readNumber(), 1);
                    assert.equal(await invoke('sceNetApctl_lib2', 0x4C19731F, field, output), 0);
                    assert.equal(guest.readNumber(), 1);
                    assert.equal(memory.lwu(output + 4), 0xabcdef98);
                    assert.equal(await apctl(0x2BEFDF23, field, 0), Errors.ERROR_NET_APCTL_INVALID_ARGUMENT);
                }

                assert.equal(await guest.edit(0xFB0C4840, 4, 0), 0);
                guest.number(0);
                assert.equal(await guest.edit(0x5D63AA06, 24, output), 0);
                assert.equal(await guest.edit(0xFC4516F3, 18, output), 0);
                assert.equal(await guest.edit(0xFB0C4840, 0, 4), 0);
                assert.equal(await guest.get(4, 24), 0);
                assert.equal(guest.readNumber(), 0);
                assert.equal(await apctl(0x2BEFDF23, 18, output), 0);
                assert.equal(guest.readNumber(), 1); // The established association uses its own profile snapshot.

                assert.equal(await apctl(0x24FE91A1), 0);
                clock.advanceMicroseconds(65000);
                while (clock.runDue()) { }
                assert.equal(await apctl(0x2BEFDF23, 16, output), Errors.ERROR_NET_APCTL_NOT_CONNECTED);
                assert.equal(await apctl(0xCFB957C6, 4), 0);
                clock.advanceMicroseconds(400000);
                while (clock.runDue()) { }
                for (const field of [16, 18]) {
                    assert.equal(await apctl(0x2BEFDF23, field, output), 0);
                    assert.equal(guest.readNumber(), 0);
                }
                assert.equal(await apctl(0xB3EDD0EC), 0);
            });
        });

        it(`preserves guest WLAN authentication settings across a reload on ${backend}`, async () => {
            const storage = await indexedDbOpenAsync(`test-wlan-auth-${backend}`, 3, ['items']);
            const open = async () => storage;
            const scalars = [[2, 3], [18, 1], [21, 1]] as const;
            const credentials = [[3, Uint8Array.of(0x41, 0x80, 0xff, 0x42, 0x43)],
                [19, Uint8Array.of(0x75, 0xff)], [20, new Uint8Array(127).fill(0xa6)],
                [22, new TextEncoder().encode('guest-passphrase')]] as const;
            const verify = async (guest: GuestProfiles, id: number) => {
                for (const [field, value] of scalars) {
                    assert.equal(await guest.get(id, field), 0);
                    assert.equal(guest.readNumber(), value);
                }
                for (const [field, bytes] of credentials) {
                    guest.memory.memset(output, 0x5a, 129);
                    assert.equal(await guest.get(id, field), 0);
                    assert.ok(guest.memory.readBytes(output, bytes.length).every((byte, i) => byte === bytes[i]));
                    assert.equal(guest.memory.lbu(output + bytes.length), 0);
                    assert.equal(guest.memory.lbu(output + bytes.length + 1), 0x5a);
                }
            };

            await withGuestProfiles(backend, open, async guest => {
                assert.equal(await guest.get(2, 2), 0);
                assert.equal(guest.readNumber(), 0);
                assert.equal(await guest.get(2, 22), 0);
                assert.equal(guest.memory.lbu(output), 0);
                assert.equal(await guest.edit(0x6B1BC62C, 4), 0);
                for (const [field, value] of scalars) {
                    guest.number(value);
                    assert.equal(await guest.edit(0x5D63AA06, field, output), 0);
                }
                for (const [field, bytes] of credentials) {
                    guest.memory.writeUint8Array(output, bytes);
                    guest.memory.sb(output + bytes.length, 0);
                    assert.equal(await guest.edit(0xFC4516F3, field, output), 0);
                }
                guest.number(99);
                assert.equal(await guest.edit(0x5D63AA06, 2, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                guest.memory.memset(output, 0x55, 128);
                assert.equal(await guest.edit(0x5D63AA06, 20, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                await verify(guest, 0);
                assert.equal(await guest.edit(0x4CB183A4, 0, 4), 0);
                guest.memory.sb(output, 0);
                assert.equal(await guest.edit(0x5D63AA06, 22, output), 0);
                assert.equal(await guest.get(0, 22), 0);
                assert.equal(guest.memory.lbu(output), 0);
            });

            await withGuestProfiles(backend, open, async guest => {
                await verify(guest, 4);
                assert.equal(await guest.invoke('sceUtility', 0x434D4B3A, 4, 22, 0), Errors.ERROR_INVALID_POINTER);
                assert.equal(await guest.edit(0x4CB183A4, 4, 5), 0);
                assert.equal(await guest.edit(0x61D0686E, 4), 0);
                await verify(guest, 5);
                assert.equal(await guest.invoke('sceUtility_netparam_internal', 0x67C2105B, 5, 18, output), 0);
                assert.equal(guest.readNumber(), 1);
            });
        });

        it(`preserves PSP proxy login bytes across saved profile copies on the ${backend}`, async () => {
            const storage = await indexedDbOpenAsync(`test-wlan-proxy-login-${backend}`, 3, ['items']);
            const open = async () => storage;
            const username = Uint8Array.of(0x75, 0x80, 0xff);
            const password = new Uint8Array(127).fill(0xa6);
            const readLogin = async (guest: GuestProfiles, id: number, field: number, bytes: Uint8Array) => {
                guest.memory.memset(output, 0x5a, 129);
                assert.equal(await guest.get(id, field), 0);
                assert.ok(guest.memory.readBytes(output, bytes.length).every((byte, i) => byte === bytes[i]));
                assert.equal(guest.memory.lbu(output + bytes.length), 0);
                assert.equal(guest.memory.lbu(output + bytes.length + 1), 0x5a);
            };

            await withGuestProfiles(backend, open, async guest => {
                await readLogin(guest, 2, 11, new Uint8Array());
                assert.equal(await guest.edit(0x6B1BC62C, 4), 0);
                guest.memory.writeUint8Array(output, username);
                guest.memory.sb(output + username.length, 0);
                assert.equal(await guest.edit(0x5D63AA06, 11, output), 0);
                guest.memory.writeUint8Array(output, password);
                guest.memory.sb(output + password.length, 0);
                assert.equal(await guest.edit(0xFC4516F3, 12, output), 0);
                guest.memory.memset(output, 0x55, 128);
                assert.equal(await guest.edit(0x5D63AA06, 12, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                assert.equal(await guest.get(0, 12), 0);
                assert.ok(guest.memory.readBytes(output, password.length).every(byte => byte === 0xa6));
                assert.equal(await guest.edit(0x4CB183A4, 0, 4), 0);
                guest.memory.sb(output, 0);
                assert.equal(await guest.edit(0x5D63AA06, 11, output), 0);
                await readLogin(guest, 0, 11, new Uint8Array());
            });

            await withGuestProfiles(backend, open, async guest => {
                await readLogin(guest, 4, 11, username);
                await readLogin(guest, 4, 12, password);
                assert.equal(await guest.invoke('sceUtility', 0x434D4B3A, 4, 12, 0), Errors.ERROR_INVALID_POINTER);
                assert.equal(await guest.edit(0x4CB183A4, 4, 5), 0);
                assert.equal(await guest.edit(0x61D0686E, 4), 0);
                await readLogin(guest, 5, 11, username);
                await readLogin(guest, 5, 12, password);
            });
        });

        it(`commits saved slots independently of temporary edits on the ${backend}`, async () => {
            const storage = await indexedDbOpenAsync(`test-wlan-profiles-${backend}`, 3, ['items']);
            const open = async () => storage;
            const manualFields = [[5, '192.168.77.42'], [6, '255.255.255.0'], [7, '192.168.77.1'],
                [9, '192.168.77.2'], [10, '192.168.77.1']] as const;
            await withGuestProfiles(backend, open, async guest => {
                assert.equal(await guest.edit(0x072DEBF2, 4), 0);
                guest.text('Saved access point');
                assert.equal(await guest.edit(0xFC4516F3, 0, output), 0);
                guest.text('Guest WLAN');
                assert.equal(await guest.edit(0xFC4516F3, 1, output), 0);
                guest.text('proxy.psp.test');
                assert.equal(await guest.edit(0xFC4516F3, 14, output), 0);
                guest.number(8080);
                assert.equal(await guest.edit(0xFC4516F3, 15, output), 0);
                guest.number(2);
                assert.equal(await guest.edit(0x5D63AA06, 4, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                guest.number(1);
                assert.equal(await guest.edit(0x5D63AA06, 4, output), 0);
                assert.equal(await guest.edit(0x5D63AA06, 8, output), 0);
                for (const [field, address] of manualFields) {
                    guest.text(address);
                    assert.equal(await guest.edit(0xFC4516F3, field, output), 0);
                }
                guest.text('192.168.77.256');
                assert.equal(await guest.edit(0x5D63AA06, 5, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                guest.number(1);
                assert.equal(await guest.edit(0x5D63AA06, 23, output), 0);
                guest.number(2);
                assert.equal(await guest.edit(0x5D63AA06, 23, output), Errors.ERROR_NETPARAM_BAD_PARAM);
                assert.equal(await guest.get(0, 23), 0);
                assert.equal(guest.readNumber(), 1);
                assert.equal(await guest.edit(0xFB0C4840, 0, 4), 0);
                guest.text('Temporary edit');
                assert.equal(await guest.edit(0xFC4516F3, 0, output), 0);
                guest.text('192.168.77.43');
                assert.equal(await guest.edit(0x5D63AA06, 5, output), 0);
                guest.text('192.168.77.3');
                assert.equal(await guest.edit(0x5D63AA06, 9, output), 0);
                guest.number(0);
                assert.equal(await guest.edit(0x5D63AA06, 23, output), 0);
            });

            await withGuestProfiles(backend, open, async guest => {
                assert.equal(await guest.get(4, 0), 0);
                assert.equal(guest.readText(), 'Saved access point');
                assert.equal(await guest.get(4, 14), 0);
                assert.equal(guest.readText(), 'proxy.psp.test');
                assert.equal(await guest.get(4, 15), 0);
                assert.equal(guest.readNumber(), 8080);
                assert.equal(await guest.get(2, 4), 0);
                assert.equal(guest.readNumber(), 0);
                assert.equal(await guest.get(2, 23), 0);
                assert.equal(guest.readNumber(), 0);
                assert.equal(await guest.get(4, 23), 0);
                assert.equal(guest.readNumber(), 1);
                assert.equal(await guest.get(4, 4), 0);
                assert.equal(guest.readNumber(), 1);
                assert.equal(await guest.get(4, 8), 0);
                assert.equal(guest.readNumber(), 1);
                for (const [field, address] of manualFields) {
                    assert.equal(await guest.get(4, field), 0);
                    assert.equal(guest.readText(), address);
                }
                assert.equal(await guest.edit(0x4CB183A4, 4, 5), 0);
                assert.equal(await guest.edit(0x61D0686E, 4), 0);
                assert.equal(await guest.edit(0x61D0686E, 2), 0);
            });

            const failingStorage = Object.create(storage) as MyStorage;
            failingStorage.updateAsync = async () => { throw new Error('Simulated profile write error'); };
            await withGuestProfiles(backend, async () => failingStorage, async guest => {
                assert.equal(await guest.check(2), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(4), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.edit(0x61D0686E, 5), Errors.ERROR_ERRNO_IO_ERROR);
                assert.equal(await guest.edit(0x6B1BC62C, 6), Errors.ERROR_ERRNO_IO_ERROR);
                assert.equal(await guest.check(6), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.get(5, 1), 0);
                assert.equal(guest.readText(), 'Guest WLAN');
            });

            await withGuestProfiles(backend, open, async guest => {
                assert.equal(await guest.check(2), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(4), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(5), 0);
                assert.equal(await guest.check(6), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.get(5, 5), 0);
                assert.equal(guest.readText(), '192.168.77.42');
                assert.equal(await guest.get(5, 23), 0);
                assert.equal(guest.readNumber(), 1);
            });
        });

        it(`shares the latest profile with the system registry on the ${backend}`, async () => {
            const profiles = await indexedDbOpenAsync(`test-wlan-latest-profiles-${backend}`, 3, ['items']);
            const registry = await indexedDbOpenAsync(`test-wlan-latest-registry-${backend}`, 3, ['items']);
            // An older system registry has no infrastructure category.
            await registry.updateAsync('system', () => ({CONFIG: {NETWORK: {GO_MESSENGER: {auth_name: 'saved user'}}}}));
            const openProfiles = async () => profiles;
            const openRegistry = async () => registry;
            const path = output + 0x100, key = output + 0x200;
            const openInfrastructure = async (invoke: GuestSyscall, memory: Emulator['context']['memory']) => {
                memory.getPointerStream(path)!.writeStringz('/CONFIG/NETWORK/INFRASTRUCTURE');
                memory.getPointerStream(key)!.writeStringz('latest_id');
                assert.equal(await invoke('sceReg', 0x92E41280, 0, 1, output), 0);
                assert.equal(memory.lwu(output), 0);
                assert.equal(await invoke('sceReg', 0x1D8A762E, 0, path, 1, output), 0);
                return memory.lwu(output);
            };

            await withGuestProfiles(backend, openProfiles, async guest => {
                guest.seedLegacySelection(2);
                const {invoke, memory} = guest;
                const category = await openInfrastructure(invoke, memory);
                assert.equal(await invoke('sceReg', 0x30BE0259, category, key, output, 4), 0);
                assert.equal(guest.readNumber(), 2);
                assert.equal(await guest.get(0, 1), 0);
                assert.equal(guest.readText(), 'Built-in PSP network');
                assert.equal(await guest.edit(0x072DEBF2, 4), 0);
                guest.text('Saved access point');
                assert.equal(await guest.edit(0xFC4516F3, 0, output), 0);
                assert.equal(await guest.edit(0xFB0C4840, 0, 4), 0);
                assert.equal(await guest.edit(0x6D77B975, 25), Errors.ERROR_NETPARAM_BAD_CONFIG_ID);
                assert.equal(await guest.edit(0x6D77B975, 4), 0);
                assert.equal(await invoke('sceReg', 0x30BE0259, category, key, output, 4), 0);
                assert.equal(guest.readNumber(), 4);
            }, openRegistry);

            const failed = Object.create(registry) as MyStorage;
            failed.updateAsync = async () => { throw new Error('Simulated registry transaction failure'); };
            await withGuestProfiles(backend, openProfiles, async guest => {
                assert.equal(await guest.get(0, 0), 0);
                assert.equal(guest.readText(), 'Saved access point');
                assert.equal(await guest.edit(0x6D77B975, 2), Errors.ERROR_ERRNO_IO_ERROR);
                assert.equal(await guest.invoke('sceUtility', 0x4FED24D8, output), 0);
                assert.equal(guest.readNumber(), 4);
            }, async () => failed);

            await withGuestProfiles(backend, openProfiles, async guest => {
                const {invoke, memory} = guest;
                const category = await openInfrastructure(invoke, memory);
                assert.equal(await invoke('sceReg', 0x30BE0259, category, key, output, 4), 0);
                assert.equal(guest.readNumber(), 4);
                guest.number(2);
                assert.equal(await invoke('sceReg', 0x17768E14, category, key, output, 4), 0);
                assert.equal(await invoke('sceUtility', 0x4FED24D8, output), 0);
                assert.equal(guest.readNumber(), 2);
                assert.equal(await invoke('sceReg', 0x0D69BF40, category), 0);
            }, openRegistry);

            await withGuestProfiles(backend, openProfiles, async guest => {
                assert.equal(await guest.invoke('sceUtility', 0x4FED24D8, output), 0);
                assert.equal(guest.readNumber(), 2);
            }, openRegistry);
            const saved = await registry.getAsync('system');
            assert.equal(saved.CONFIG.NETWORK.GO_MESSENGER.auth_name, 'saved user');
        });
    }
});
