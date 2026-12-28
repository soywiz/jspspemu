import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {WlanProfileStore} from '../../src/hle/manager/wlan_profile_store';
import {indexedDbOpenAsync, type MyStorage} from '../../src/hle/vfs/indexeddb';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

const output = 0x08830000;

async function withGuestProfiles(interpreted: boolean, open: () => Promise<MyStorage>, test: (guest: {
    edit(nid: number, ...args: number[]): Promise<number>;
    check(id: number): Promise<number>;
    get(id: number, field: number): Promise<number>;
    text(value: string): void;
    number(value: number): void;
    readText(): string;
    readNumber(): number;
}) => Promise<void>) {
    const emulator = new Emulator(createMemory());
    emulator.interpreted = interpreted;
    emulator.config.wlanProfiles[2] = 'Built-in PSP network';
    emulator.start();
    const {context} = emulator;
    context.setWlanProfileStore(new WlanProfileStore(context.config, open));
    const {threadManager} = context;
    const resume = threadManager.pauseForSnapshot();
    try {
        const thread = threadManager.create('Network profile client', 0, 0x20, 0x4000);
        const {call, memory} = syscallFixture(interpreted, context, thread.state);
        const invoke = async (library: string, nid: number, ...args: number[]) => {
            call(library, nid, ...args);
            const waiting = thread.waitingPromise;
            if (waiting) await new Promise<void>((resolve, reject) => waiting.thenFast(() => resolve(), reject));
            return thread.state.V0 >>> 0;
        };
        await test({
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
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`commits saved slots independently of temporary edits on the ${backend}`, async () => {
            const storage = await indexedDbOpenAsync(`test-wlan-profiles-${backend}`, 3, ['items']);
            const open = async () => storage;
            await withGuestProfiles(interpreted, open, async guest => {
                assert.equal(await guest.edit(0x072DEBF2, 4), 0);
                guest.text('Saved access point');
                assert.equal(await guest.edit(0xFC4516F3, 0, output), 0);
                guest.text('Guest WLAN');
                assert.equal(await guest.edit(0xFC4516F3, 1, output), 0);
                guest.text('proxy.psp.test');
                assert.equal(await guest.edit(0xFC4516F3, 14, output), 0);
                guest.number(8080);
                assert.equal(await guest.edit(0xFC4516F3, 15, output), 0);
                assert.equal(await guest.edit(0xFB0C4840, 0, 4), 0);
                guest.text('Temporary edit');
                assert.equal(await guest.edit(0xFC4516F3, 0, output), 0);
            });

            await withGuestProfiles(interpreted, open, async guest => {
                assert.equal(await guest.get(4, 0), 0);
                assert.equal(guest.readText(), 'Saved access point');
                assert.equal(await guest.get(4, 14), 0);
                assert.equal(guest.readText(), 'proxy.psp.test');
                assert.equal(await guest.get(4, 15), 0);
                assert.equal(guest.readNumber(), 8080);
                assert.equal(await guest.edit(0x4CB183A4, 4, 5), 0);
                assert.equal(await guest.edit(0x61D0686E, 4), 0);
                assert.equal(await guest.edit(0x61D0686E, 2), 0);
            });

            const failingStorage = Object.create(storage) as MyStorage;
            failingStorage.updateAsync = async () => { throw new Error('Simulated profile write error'); };
            await withGuestProfiles(interpreted, async () => failingStorage, async guest => {
                assert.equal(await guest.check(2), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(4), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.edit(0x61D0686E, 5), Errors.ERROR_ERRNO_IO_ERROR);
                assert.equal(await guest.edit(0x6B1BC62C, 6), Errors.ERROR_ERRNO_IO_ERROR);
                assert.equal(await guest.check(6), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.get(5, 1), 0);
                assert.equal(guest.readText(), 'Guest WLAN');
            });

            await withGuestProfiles(interpreted, open, async guest => {
                assert.equal(await guest.check(2), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(4), Errors.ERROR_NETPARAM_BAD_NETCONF);
                assert.equal(await guest.check(5), 0);
                assert.equal(await guest.check(6), Errors.ERROR_NETPARAM_BAD_NETCONF);
            });
        });
    }
});
