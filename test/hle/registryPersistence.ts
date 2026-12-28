import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {syscallFixture} from './syscallFixture';

function equal(actual: number, expected: number, operation: string) {
    if (actual !== expected) throw new Error(`${operation}: got 0x${actual.toString(16)}, expected 0x${expected.toString(16)}`);
}

export async function checkRegistryPersistence(interpreted: boolean, storageKey: string, reopenDatabase = false) {
    let emulator = new Emulator(undefined, storageKey);
    async function run(test: (registry: {
        openProfile(writable: boolean): Promise<number>; openCategory(root: number, name: string, writable?: boolean): Promise<number>;
        writeKey(handle: number, value: number): Promise<void>; readKey(handle: number): Promise<number>;
        flushCategory(handle: number, driver?: boolean): Promise<number>; flushRegistry(handle: number): Promise<number>;
        closeRegistry(handle: number): Promise<number>; removeProfile(): Promise<number>;
    }) => Promise<void>) {
        emulator.interpreted = interpreted;
        emulator.start();
        const {threadManager} = emulator.context;
        const resume = threadManager.pauseForSnapshot();
        try {
            const thread = threadManager.create('Registry guest', 0, 0x20, 0x2000);
            const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
            const params = 0x08820000, categoryAddress = params + 0x200, keyAddress = params + 0x300, out = params + 0x400;
            const profile = '/persistence-fixture';
            memory.getPointerStream(params + 4)!.writeStringz(profile);
            memory.sw(params + 260, profile.length);
            memory.getPointerStream(keyAddress)!.writeStringz('value');
            const syscall = async (library: string, nid: number, ...args: number[]) => {
                call(library, nid, ...args);
                const waiting = thread.waitingPromise;
                if (waiting) await new Promise<void>((resolve, reject) => waiting.thenFast(() => resolve(), reject));
                return thread.state.V0 >>> 0;
            };
            const reg = (nid: number, ...args: number[]) => syscall('sceReg', nid, ...args);
            await test({
                async openProfile(writable) {
                    const result = await reg(0x92E41280, params, writable ? 1 : 2, out);
                    return result || memory.lwu(out);
                },
                async openCategory(root, name, writable = false) {
                    memory.getPointerStream(categoryAddress)!.writeStringz(name);
                    const result = await reg(0x1D8A762E, root, categoryAddress, writable ? 1 : 2, out);
                    return result || memory.lwu(out);
                },
                async writeKey(handle, value) {
                    equal(await reg(0x57641A81, handle, keyAddress, 2, 4), 0, 'Create integer key');
                    memory.sw(out, value);
                    equal(await reg(0x17768E14, handle, keyAddress, out, 4), 0, 'Set integer key');
                },
                async readKey(handle) {
                    equal(await reg(0x30BE0259, handle, keyAddress, out, 4), 0, 'Read integer key');
                    return memory.lwu(out);
                },
                flushCategory: (handle, driver) => driver ? syscall('sceReg_driver', 0xD743A608, handle) : reg(0x0D69BF40, handle),
                flushRegistry: handle => syscall('sceReg_driver', 0x5FD4764A, handle),
                closeRegistry: handle => reg(0xFA8A5739, handle),
                removeProfile: () => reg(0xDEDA92BF, params),
            });
        } finally {
            emulator.stop();
            resume();
        }
        if (reopenDatabase) emulator = new Emulator(undefined, storageKey);
    }

    await run(async registry => {
        equal(await registry.flushRegistry(0), 0x80082715, 'Reject a system registry that was never opened');
        const root = await registry.openProfile(true);
        equal(root, 1, 'Open writable registry');
        const keep = await registry.openCategory(root, '/GAME/OPTIONS', true);
        const discard = await registry.openCategory(root, '/GAME/DISPLAY', true);
        equal(keep, 1, 'Open options category');
        equal(discard, 2, 'Open display category');
        await registry.writeKey(keep, 73);
        await registry.writeKey(discard, 91);
        equal(await registry.flushCategory(keep), 0, 'Flush category');
        const storage = emulator.context.registryStorage!;
        emulator.context.setRegistryStorage(() => Promise.reject(new Error('Simulated registry disk error')));
        try {
            equal(await registry.flushCategory(discard), SceKernelErrors.ERROR_ERRNO_IO_ERROR, 'Report storage failure');
        } finally {
            emulator.context.setRegistryStorage(() => storage);
        }
        equal(await registry.flushCategory(0x1337), 0xffffffff, 'Reject invalid category');
        equal(await registry.closeRegistry(root), 0, 'Close profile');
        equal(await registry.flushCategory(keep), 0xffffffff, 'Reject closed category');
    });

    await run(async registry => {
        const root = await registry.openProfile(true);
        const keep = await registry.openCategory(root, '/GAME/OPTIONS');
        equal(await registry.readKey(keep), 73, 'Reload persisted category');
        equal(await registry.openCategory(root, '/GAME/DISPLAY'), 0x80082718, 'Sibling was not flushed');
        const display = await registry.openCategory(root, '/GAME/DISPLAY', true);
        const sound = await registry.openCategory(root, '/GAME/SOUND', true);
        await registry.writeKey(display, 91);
        await registry.writeKey(sound, 29);
        equal(await registry.flushCategory(display, true), 0, 'Flush category through driver import');
    });

    await run(async registry => {
        const root = await registry.openProfile(true);
        equal(await registry.readKey(await registry.openCategory(root, '/GAME/DISPLAY')), 91, 'Reload driver flush');
        equal(await registry.openCategory(root, '/GAME/SOUND'), 0x80082718, 'Driver flush is category scoped');
        const sound = await registry.openCategory(root, '/GAME/SOUND', true);
        await registry.writeKey(sound, 29);
        equal(await registry.flushRegistry(root), 0, 'Flush full registry through driver import');
        equal(await registry.removeProfile(), SceKernelErrors.ERROR_BUSY, 'Reject deleting an open registry');
    });

    await run(async registry => {
        const storage = emulator.context.registryStorage!;
        emulator.context.setRegistryStorage(() => Promise.reject(new Error('Simulated registry open error')));
        const root = await registry.openProfile(true);
        const category = await registry.openCategory(root, '/GAME/OPTIONS', true);
        await registry.writeKey(category, 105);
        emulator.context.setRegistryStorage(() => storage);
        equal(await registry.flushRegistry(root), SceKernelErrors.ERROR_ERRNO_IO_ERROR, 'Do not overwrite a profile after a failed read');
    });

    await run(async registry => {
        const root = await registry.openProfile(false);
        equal(await registry.readKey(await registry.openCategory(root, '/GAME/OPTIONS')), 73, 'Preserve older category');
        equal(await registry.readKey(await registry.openCategory(root, '/GAME/DISPLAY')), 91, 'Reload second category');
        equal(await registry.readKey(await registry.openCategory(root, '/GAME/SOUND')), 29, 'Reload registry-wide flush');
        equal(await registry.closeRegistry(root), 0, 'Close before deletion');
        equal(await registry.removeProfile(), 0, 'Delete stored profile');
    });

    await run(async registry => {
        equal(await registry.openProfile(false), 0x80082715, 'Deleted registry is not restored');
    });
}
