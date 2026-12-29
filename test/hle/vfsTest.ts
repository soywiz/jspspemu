
import {assert, before, after, it, describe, Object_definePropertyTemporarilly} from "../@microtest";
import {downloadFileAsync} from "../../src/global/async";
import {DelayedAsyncStream, MemoryAsyncStream, Stream} from "../../src/global/stream";
import {ArrayBufferUtils, CpuBreakException} from "../../src/global/utils";
import {parseIntFormat} from "../../src/global/math";
import {Iso} from "../../src/format/iso";
import {Psf} from "../../src/format/psf";
import {IsoVfs} from "../../src/hle/vfs/vfs_iso";
import {FileOpenFlags, VfsEntry} from "../../src/hle/vfs/vfs";
import {decodeState, encodeState, prepareStateResources, StateBindings} from "../../src/emu/persistent_state";
import {StorageVfs} from "../../src/hle/vfs/vfs_storage";
import {MemoryStickVfs} from "../../src/hle/vfs/vfs_ms";
import {MemoryVfs} from "../../src/hle/vfs/vfs_memory";
import {MountableVfs} from "../../src/hle/vfs/vfs_mountable";
import {FileManager} from "../../src/hle/manager/file";
import {ModuleManager} from "../../src/hle/manager/module";
import {CpuConfig, CpuState, SyscallManager} from "../../src/core/cpu/cpu_core";
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {create as createMemory, getMemoryInstance} from "../../src/core/memory";
import {EmulatorContext} from "../../src/emu/context";
import {Emulator} from "../../src/emu/emulator";
import {PspThreadAttributes} from "../../src/hle/manager/thread";
import {IoFileMgrForUser} from "../../src/hle/module/iofilemgr/IoFileMgrForUser";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {VfsError} from "../../src/hle/vfs/errors";
import {syscallFixture} from './syscallFixture';

export function ref() { } // Workaround to allow typescript to include this module

describe('PSP custom firmware driver lookup', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`returns the live guest descriptor and tracks its registration on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                const kernel = threadManager.create('Filesystem driver', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const user = threadManager.create('Filesystem client', 0, 0x21, 0x2000, PspThreadAttributes.User);
                let fixture = syscallFixture(backend === 'interpreter', context, kernel.state);
                const userCall = syscallFixture(backend === 'interpreter', context, user.state).call;
                const io = (nid: number, ...args: number[]) => {
                    const value = fixture.call('IoFileMgrForKernel', nid, ...args);
                    if (!kernel.inCallback) return value;
                    for (let step = 0; kernel.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(kernel.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(kernel.inCallback, false);
                    return kernel.state.V0 >>> 0;
                };
                const find = (name: number) => fixture.call('SystemCtrlForKernel', 0x78E46415, name);
                const descriptor = 0x08830000, descriptorName = descriptor + 0x40, query = descriptor + 0x60;
                const oldTable = descriptor + 0x100, newTable = descriptor + 0x180;
                const noop = descriptor + 0x200, fail = noop + 8, originalDevctl = noop + 16, updatedDevctl = noop + 24;
                const device = descriptor + 0x240;
                const write = (address: number, text: string) => memory.getPointerStream(address, 32)!.writeStringz(text);
                const guestReturn = (address: number, value: number) => {
                    memory.sw(address, 0x03e00008);
                    memory.sw(address + 4, 0x24020000 | (value & 0xffff));
                };
                for (const [address, value] of [[noop, 0], [fail, -7], [originalDevctl, 17], [updatedDevctl, 34]]) {
                    guestReturn(address, value);
                }
                write(descriptorName, 'eflash0a0f');
                write(query, 'MSSTOR');
                write(device, 'eflash0a0f0:');
                memory.getPointerStream(descriptor, 20)!.writeUInt32(descriptorName).writeUInt32(4)
                    .writeUInt32(0).writeUInt32(0).writeUInt32(oldTable);
                memory.sw(oldTable, fail);
                memory.sw(oldTable + 4, noop);
                memory.sw(oldTable + 80, originalDevctl);
                memory.sw(newTable, noop);
                memory.sw(newTable + 4, fail);
                memory.sw(newTable + 80, updatedDevctl);

                assert.equal(find(0), 0);
                assert.equal(find(query), 0);
                assert.equal(io(0x8E982A74, descriptor), 0);
                assert.equal(find(query), descriptor);
                write(query, 'EFLASH0A0F');
                assert.equal(find(query), descriptor);
                assert.equal(userCall('SystemCtrlForKernel', 0x78E46415, query), 0);
                write(query, 'eflash0a0f0:');
                assert.equal(find(query), 0);
                write(query, 'eflash0a0f');
                assert.equal(io(0x54F5FB11, device, 0, 0, 0, 0, 0), 17);
                memory.sw(find(query) + 16, newTable);
                assert.equal(io(0x54F5FB11, device, 0, 0, 0, 0, 0), 34);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(io(0xC7F35804, descriptorName), 0);
                assert.equal(find(query), 0);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, kernel.state);
                assert.equal(find(query), descriptor);
                assert.equal(io(0x54F5FB11, device, 0, 0, 0, 0, 0), 34);
                assert.equal(io(0xC7F35804, descriptorName), 0);
                assert.equal(find(query), 0);

                write(descriptorName, 'eflash0a0f1p');
                write(query, 'MSSTOR0P');
                assert.equal(io(0x8E982A74, descriptor), 0);
                assert.equal(find(query), descriptor);
                assert.equal(io(0xC7F35804, descriptorName), 0);
                assert.equal(find(query), 0);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('vfs', async () => {
	let isoData: Uint8Array;

	before(async () => {
        const data = await downloadFileAsync('data/samples/cube.iso')
        isoData = new Uint8Array(data);
	});

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`waits for queued Memory Stick writes through sceIoSync on the ${backend}`, async () => {
            const emulator = new Emulator(undefined, `io-sync-${backend}`);
            emulator.interpreted = interpreted;
            let commitStarted!: () => void;
            let finishCommit!: () => void;
            const started = new Promise<void>(resolve => { commitStarted = resolve; });
            const commit = new Promise<void>(resolve => { finishCommit = resolve; });
            emulator.saveMirror = {
                list: async () => undefined,
                read: async () => undefined,
                replace: async added => {
                    if (added.some(record => record.name.endsWith('/sync.bin') && record.content?.byteLength === 3)) {
                        commitStarted();
                        await commit;
                    }
                },
            };
            emulator.start();
            try {
                const {fileManager, threadManager} = emulator.context;
                const thread = threadManager.create('Memory Stick flush', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const name = 0x08830000;
                const device = (value: string) => memory.getPointerStream(name, 32)!.writeStringz(value);
                const data = Uint8Array.of(17, 34, 51);
                const writing = fileManager.writeDirectoryAsync('ms0:/PSP/SAVEDATA/SYNCTEST', [{name: 'sync.bin', data: data.buffer}]);
                await Promise.race([writing, started]);
                device('ms0:');
                call('IoFileMgrForUser', 0xAB96437F, name, 0);
                const flushing = thread.waitingPromise;
                assert.ok(flushing, 'the guest must wait while a commit is outstanding');
                finishCommit();
                await writing;
                await flushing;
                assert.equal(thread.state.V0, 0);

                device('fatms0:');
                assert.equal(call('IoFileMgrForKernel', 0xAB96437F, name, 1), 0);
                emulator.config.memoryStickInserted = false;
                assert.equal(call('IoFileMgrForUser', 0xAB96437F, name, 0), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
                device('missing:');
                assert.equal(call('IoFileMgrForUser', 0xAB96437F, name, 0), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
            } finally {
                finishCommit();
                emulator.stop();
            }
        });

        it(`reports real open PSP descriptors and their device types on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, threadManager} = emulator.context;
                const files = new MemoryVfs();
                await files.writeAllAsync('/file.bin', new Uint8Array([19, 84]).buffer);
                fileManager.mount('host0', files);
                const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(isoData.slice().buffer));
                fileManager.mount('umd0', new IsoVfs(iso, true));
                const thread = threadManager.create('Descriptor query', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const io = (nid: number, ...args: number[]) => call('IoFileMgrForUser', nid, ...args);
                const path = 0x08830000, buffer = path + 64, count = buffer + 32;
                const open = async (name: string) => {
                    memory.getPointerStream(path, 64)!.writeStringz(name);
                    const fd = io(0x109F50BC, path, FileOpenFlags.Read, 0);
                    if (!thread.waitingPromise) return fd;
                    await thread.waitingPromise;
                    return thread.state.V0 >>> 0;
                };
                const file = await open('host0:/file.bin');
                const block = await open('umd0:');
                assert.equal(file, 3);
                assert.equal(block, 4);
                assert.equal(io(0x08BD7374, 1), 0x10);
                assert.equal(io(0x08BD7374, file), 0x10);
                assert.equal(io(0x08BD7374, block), 4);
                assert.equal(io(0x08BD7374, 17), SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR);
                assert.equal(io(0xE8BC6571, file), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION);
                assert.equal(io(0xE8BC6571, block), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION);

                memory.sw(buffer + 8, 0xA5A5A5A5);
                assert.equal(io(0x5C2BE2CC, buffer, 2, count), 2);
                assert.equal(memory.lwu(buffer), 0);
                assert.equal(memory.lwu(buffer + 4), 1);
                assert.equal(memory.lwu(buffer + 8), 0xA5A5A5A5);
                assert.equal(memory.lwu(count), 5);
                assert.equal(io(0x5C2BE2CC, buffer, 5, 0), 5);
                assert.equal(memory.lwu(buffer + 12), file);
                assert.equal(memory.lwu(buffer + 16), block);
                assert.equal(io(0x5C2BE2CC, buffer + 1, 2, count), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                let close = io(0x810C4BC3, file);
                if (thread.waitingPromise) {
                    await thread.waitingPromise;
                    close = thread.state.V0 >>> 0;
                }
                assert.equal(close, 0);
                assert.equal(io(0x5C2BE2CC, 0, 0, count), 0);
                assert.equal(memory.lwu(count), 4);
                assert.equal(io(0x08BD7374, file), SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR);
            } finally {
                emulator.stop();
            }
        });

        it(`cancels through a registered PSP driver's guest callback on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const thread = threadManager.create('I/O driver callback', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const io = (nid: number, ...args: number[]) => {
                    const value = call('IoFileMgrForKernel', nid, ...args);
                    if (!thread.inCallback) return value;
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    return thread.state.V0 >>> 0;
                };
                const driver = 0x08831000, name = driver + 32, functions = driver + 64, path = driver + 160;
                const simple = driver + 192, cancel = driver + 208, result = driver + 256;
                memory.getPointerStream(name, 16)!.writeStringz('testdrv');
                memory.getPointerStream(path, 32)!.writeStringz('testdrv0:/fixture');
                memory.getPointerStream(driver, 20)!.writeUInt32(name).writeUInt32(4).writeUInt32(0)
                    .writeUInt32(0).writeUInt32(functions);
                const operations = memory.getPointerStream(functions, 88)!;
                for (let index = 0; index < 4; index++) operations.writeUInt32(simple);
                operations.sliceFrom(84).writeUInt32(cancel);
                memory.getPointerStream(simple, 8)!.writeUInt32(0x03e00008).writeUInt32(0x00001021); // Return zero.
                memory.getPointerStream(cancel, 16)!.writeUInt32(0x3c080883).writeUInt32(0xad041100)
                    .writeUInt32(0x03e00008).writeUInt32(0x34020007); // Store the file argument and return seven.

                assert.equal(io(0x8E982A74, driver), 0);
                const fd = io(0x109F50BC, path, FileOpenFlags.Read, 0);
                assert.equal(fd, 3);
                assert.equal(io(0x08BD7374, fd), 4);
                assert.equal(io(0xE8BC6571, fd), 0);
                assert.ok(memory.lwu(result) >= 0x88000000);
                assert.equal(io(0x08BD7374, fd), 4);
                assert.equal(io(0x810C4BC3, fd), 0);
                assert.equal(io(0xE8BC6571, fd), SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR);
                assert.equal(io(0xE8BC6571, 1), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION);
                assert.equal(io(0xC7F35804, name), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`dispatches synchronization and device control to registered PSP drivers on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const thread = threadManager.create('Device control callback', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const io = (nid: number, ...args: number[]) => {
                    const value = call('IoFileMgrForKernel', nid, ...args);
                    if (!thread.inCallback) return value;
                    for (let step = 0; thread.inCallback && step < 4; step++) {
                        try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                        catch (error) { if (!CpuBreakException.is(error)) throw error; }
                    }
                    assert.equal(thread.inCallback, false);
                    return thread.state.V0 >>> 0;
                };
                const driver = 0x08831000, name = driver + 32, functions = driver + 64, path = driver + 160;
                const noop = driver + 192, control = driver + 208, result = driver + 320;
                const input = result + 32, output = input + 4;
                memory.getPointerStream(name, 16)!.writeStringz('syncdrv');
                memory.getPointerStream(path, 32)!.writeStringz('syncdrv2:/file');
                memory.getPointerStream(driver, 20)!.writeUInt32(name).writeUInt32(4).writeUInt32(0)
                    .writeUInt32(0).writeUInt32(functions);
                memory.memset(functions, 0, 88);
                memory.sw(functions, noop);
                memory.sw(functions + 4, noop);
                memory.sw(functions + 80, control);
                memory.getPointerU32Array(noop, 8).set([0x03e00008, 0x00001021]);
                memory.getPointerU32Array(control, 36).set([
                    0x3c180883, 0xaf061140, 0x8cf90000, 0xaf191144, 0xaf081148,
                    0xaf09114c, 0xaf0a1150, 0x03e00008, 0x34020033,
                ]);

                assert.equal(io(0x8E982A74, driver), 0);
                assert.equal(io(0xAB96437F, path, 0x10203040), 0x33);
                assert.equal(memory.lwu(result), 0x100);
                assert.equal(memory.lwu(result + 4), 0x10203040);
                assert.equal(memory.lwu(result + 8), 4);
                assert.equal(memory.lwu(result + 12), 0);
                assert.equal(memory.lwu(result + 16), 0);

                memory.sw(input, 0xabcdef01);
                assert.equal(io(0x54F5FB11, path, 0x1234, input, 4, output, 4), 0x33);
                assert.equal(memory.lwu(result), 0x1234);
                assert.equal(memory.lwu(result + 4), 0xabcdef01);
                assert.equal(memory.lwu(result + 12), output);
                assert.equal(memory.lwu(result + 16), 4);
                assert.equal(io(0x54F5FB11, path, 0x1234, 0, 4, output, 4), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
                memory.sw(functions + 80, 0);
                assert.equal(io(0xAB96437F, path, 0), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION);
                assert.equal(io(0xC7F35804, name), 0);
            } finally {
                emulator.stop();
            }
        });
    }

    it('assigns a filesystem alias and only removes that alias through sceIoUnassign', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {fileManager, moduleManager, threadManager, memory} = emulator.context;
            const card = new MemoryVfs();
            await card.writeAllAsync('/DATA.BIN', new Uint8Array([19, 84]).buffer);
            fileManager.mount('fatms0', card);
            const thread = threadManager.create('File device assignment', 0, 0x20, 0x2000);
            const library = moduleManager.getByName('IoFileMgrForUser');
            const assign = library.getByNid(0xB2A628C1);
            const unassign = library.getByNid(0x6D08A871);
            assert.ok(unassign);
            assert.ok(moduleManager.getByName('IoFileMgrForKernel').getByNid(0x6D08A871));
            const io = library.getInstance(IoFileMgrForUser)!;
            const alias = thread.stackPartition.low;
            const physical = alias + 32, filesystem = physical + 32;
            memory.getPointerStream(physical, 32)!.writeStringz('msstor0p1:/');
            memory.getPointerStream(filesystem, 32)!.writeStringz('fatms0:');
            memory.getPointerStream(alias, 32)!.writeStringz('PFAT0:');
            function assignCard(mode: number) {
                for (const [index, value] of [alias, physical, filesystem, mode, 0, 0].entries()) {
                    thread.state.setGPR(4 + index, value);
                }
                assign.call(emulator.context, thread.state);
                assert.equal(thread.state.V0, 0);
            }
            function unassignCard() {
                thread.state.setGPR(4, alias);
                unassign.call(emulator.context, thread.state);
                assert.equal(thread.state.V0, 0);
            }

            assignCard(0);
            const handle = await io.sceIoOpen('pfat0:/DATA.BIN', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Assigned alias did not open');
            const asyncHandle = io.sceIoOpenAsync('pfat0:/DATA.BIN', FileOpenFlags.Read, 0, thread);
            unassignCard();
            assert.equal(await io.sceIoOpen('pfat0:/DATA.BIN', FileOpenFlags.Read, 0, thread), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
            assert.equal(new Uint8Array(await io.getFileById(handle).entry.readAllAsync()).join(','), '19,84');
            const result = Stream.fromSize(8);
            const deadline = performance.now() + 2000;
            let pending = io.sceIoPollAsync(thread, asyncHandle, result);
            while (pending === 1 && performance.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 1));
                pending = io.sceIoPollAsync(thread, asyncHandle, result);
            }
            assert.equal(pending, 0);
            assert.equal(result.slice().readUInt32(), asyncHandle);
            assert.ok(await fileManager.getStatAsync('fatms0:/DATA.BIN'));
            unassignCard();

            assignCard(1);
            assert.equal(await io.sceIoOpen('pfat0:/DATA.BIN', FileOpenFlags.Write, 0, thread), SceKernelErrors.ERROR_ERRNO_READ_ONLY);
            assert.equal(await io.sceIoMkdir('pfat0:/saves', 0o777), SceKernelErrors.ERROR_ERRNO_READ_ONLY);
            unassignCard();
        } finally {
            emulator.stop();
        }
    });

    it('keeps guest stdout available to listeners without turning every line into a warning', () => {
        const context = new EmulatorContext();
        const memory = context.memory = getMemoryInstance();
        const io = new IoFileMgrForUser(context);
        const address = 0x08810000;
        const line = 'lock failed\n';
        memory.writeUint8Array(address, new TextEncoder().encode(line));
        const output: string[] = [], warnings: unknown[][] = [];
        const warn = (...args: unknown[]) => warnings.push(args);
        const write = (fd: number) => io.sceIoWrite(fd, address, line.length, null!);
        Object_definePropertyTemporarilly(console, 'warn', {configurable: true, value: warn}, () => {
            assert.equal(write(1), 0);
            assert.equal(io.sceIoWrite(1, 0, line.length, null!), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
            context.onStdout.add(text => output.push(text));
            assert.equal(write(1), 0);
            assert.equal(output.join(''), line);
            assert.equal(warnings.length, 0);
            assert.equal(write(2), 0);
            assert.equal(warnings.length, 1);
            assert.ok(warnings[0].includes(line));
        });
    });

    it('reports a missing optional directory to the guest but still diagnoses storage failures', async () => {
        const context = new EmulatorContext();
        context.fileManager = new FileManager().mount('ms0', new StorageVfs('missing-directory'));
        const io = new IoFileMgrForUser(context);
        const errors: unknown[][] = [];
        const report = console.error;
        try {
            console.error = (...args) => errors.push(args);
            assert.equal(await io.sceIoDopen('ms0:/PSP/SAVEDATA/OPTIONAL/'), SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND);
            assert.equal(errors.length, 0);

            const failure = new VfsError(SceKernelErrors.ERROR_ERRNO_IO_ERROR, 'Storage unavailable');
            context.fileManager.openDirectoryAsync = async () => { throw failure; };
            assert.equal(await io.sceIoDopen('ms0:/'), failure.code);
            assert.equal(errors.length, 1);
            assert.ok(errors[0].includes(failure));
        } finally {
            console.error = report;
        }
    });

    it('resolves the parent directories of the mounted sample on its current device', async () => {
        const samples = new MountableVfs()
            .mountVfs('/', new MemoryVfs())
            .mountVfs('/PSP/GAME/virtual', new MemoryVfs());
        const files = new FileManager().mount('ms0', samples);
        files.chdir('ms0:/PSP/GAME/virtual');
        const parent = await files.openDirectoryAsync('..');
        assert.equal(parent.read().name, 'virtual');
        assert.ok((await files.getStatAsync('/PSP')).isDirectory);
        files.chdir('../..');
        assert.equal(files.cwd.path, 'ms0:/PSP');
        assert.equal(await samples.existsAsync('/PSP/GAME/virtual2'), false);
    });

    it('opens Memory Stick files through PSP paths with backslash separators', async () => {
        const card = new StorageVfs('memory-stick-path-separators', ['PSP', 'PSP/SAVEDATA']);
        const files = new FileManager().mount('ms0', card).mount('fatms0', card);
        files.assignDevice('stick:', 'fatms0:', false);
        await card.writeDirectoryAsync('PSP/SAVEDATA/GAMEDATA', [{name: 'DATA.BIN', data: Uint8Array.of(42).buffer}]);

        const open = await files.openAsync('ms0:PSP\\SAVEDATA\\GAMEDATA\\DATA.BIN', FileOpenFlags.Read, 0);
        try {
            assert.equal(new Uint8Array(await open.entry.readAllAsync())[0], 42);
        } finally {
            open.close();
        }
        assert.equal((await files.getStatAsync('stick:\\PSP/SAVEDATA\\GAMEDATA/DATA.BIN')).size, 1);
        files.chdir('fatms0:/PSP/SAVEDATA/GAMEDATA');
        assert.equal(files.resolveGuestPath('\\..\\GAMEDATA\\DATA.BIN')?.path, 'fatms0:/PSP/SAVEDATA/GAMEDATA/DATA.BIN');
    });

	it('iso', async () => {
        const asyncStream = new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData))
        const iso = await Iso.fromStreamAsync(asyncStream)
        const vfs = new IsoVfs(iso)
        const file = await vfs.openAsync("PSP_GAME/PARAM.SFO", FileOpenFlags.Read, parseInt('777', 8))
        const content = await file.readAllAsync()
        const psf = Psf.fromStream(Stream.fromArrayBuffer(content))
        assert.equal(psf.entriesByName["DISC_ID"], "UCJS10041")
	});

	it('storage', async () => {
        const storageVfs = new StorageVfs('test');

        await storageVfs.writeAllAsync('simple', new Uint8Array([1, 2, 3, 4, 5]).buffer)
        {
            const stat = await storageVfs.getStatAsync('simple')
            assert.equal('simple', stat.name)
            assert.equal(5, stat.size)
        }
        {
            const data = await storageVfs.readAllAsync('simple')
            assert.equal(5, data.byteLength)
        }
        {
            const e = await assert.catchExceptionAsync(async () => { await storageVfs.readAllAsync('nonExistant') })
            assert.equal("File 'nonExistant' doesn't exist", e.message)
        }
        {
            const file = await storageVfs.openAsync('simple2', FileOpenFlags.Create | FileOpenFlags.Write | FileOpenFlags.Truncate, parseIntFormat('0777'))
            await file.writeChunkAsync(0, new Int8Array([1, 2, 3, 4, 5]).buffer)
            await file.writeChunkAsync(2, new Int8Array([-3, -4, -5, -6, -7]).buffer)
            const data = await file.readAllAsync()
            const v = new Int8Array(data)
            assert.equal(7, v.length)
            assert.equal(1, v[0])
            assert.equal(2, v[1])
            assert.equal(-3, v[2])
            assert.equal(-4, v[3])
            assert.equal(-5, v[4])
            assert.equal(-6, v[5])
            assert.equal(-7, v[6])
        }
	});

    it('preserves earlier chunks when a PSP installer reopens with O_TRUNC and seeks before writing', async () => {
        const storage = new StorageVfs('truncate-chunks');
        const flags = FileOpenFlags.Write | FileOpenFlags.Create | FileOpenFlags.Truncate;
        await storage.writeAllAsync('archive', Uint8Array.of(1, 2, 3, 4, 5).buffer);
        const file = await storage.openAsync('archive', flags, 0);
        assert.equal(file.size, 0);
        assert.equal((await storage.getStatAsync('archive')).size, 0);
        await file.writeChunkAsync(2, Uint8Array.of(6).buffer);
        assert.equal(new Uint8Array(await file.readAllAsync()).join(), '1,2,6');
        await file.writeChunkAsync(1, Uint8Array.of(7).buffer);
        file.close();
        const next = await storage.openAsync('ARCHIVE', flags, 0);
        await next.writeChunkAsync(5, Uint8Array.of(8).buffer);
        next.close();
        assert.equal(new Uint8Array(await storage.readAllAsync('archive')).join(), '1,7,6,0,0,8');
        (await storage.openAsync('archive', flags, 0)).close();
        assert.equal((await storage.readAllAsync('archive')).byteLength, 0);
    });

    it('resumes a truncated Memory Stick handle before its first write', async () => {
        const storage = new StorageVfs('truncate-resume');
        await storage.writeAllAsync('archive', Uint8Array.of(1, 2, 3).buffer);
        const root: {file?: VfsEntry} = {};
        const bindings = new StateBindings(root, {});
        root.file = await storage.openAsync('archive', FileOpenFlags.Write | FileOpenFlags.Truncate, 0);
        const bytes = encodeState(root, bindings, 'vfs', 0, false);
        root.file.close();
        const next: typeof root = {};
        const resources = await prepareStateResources(bytes, 'vfs', storage);
        decodeState(bytes, new StateBindings(next, {}), 'vfs', resources.files).restore();
        await next.file!.writeChunkAsync(2, Uint8Array.of(4).buffer);
        next.file!.close();
        assert.equal(new Uint8Array(await storage.readAllAsync('archive')).join(), '1,2,4');
    });

    it('keeps FAT aliases when a sibling is deleted', async () => {
        const storage = new StorageVfs('short-names');
        await storage.mkdirAsync('LongDirectoryName');
        await storage.writeAllAsync('LongDirectoryName/LongFileOne.txt', Uint8Array.of(1).buffer);
        await storage.writeAllAsync('longdi~1/LongFileTwo.txt', Uint8Array.of(2).buffer);

        await storage.deleteAsync('longdi~1/longfi~1.txt');
        assert.ok(!await storage.existsAsync('longdi~1/longfi~1.txt'));
        const data = await storage.readAllAsync('LONGDI~1/LONGFI~2.TXT');
        assert.equal(new Uint8Array(data)[0], 2);
    });

    it('assigns a new FAT alias without reading save state contents', async () => {
        const storage = new StorageVfs('state-aliases', ['states']);
        const save = (name: string) => storage.replaceFilesAsync([{path: 'states/' + name, data: Uint8Array.of(1).buffer}]);
        await save('ABCDEF001-slot-1.state');
        await save('UVWXYZ001-slot-1.state');
        await save('abcdef001-slot-1.screen');
        const db = await storage['database']();
        const reads: string[] = [];
        const get = db.getAsync.bind(db);
        db.getAsync = key => { reads.push(key); return get(key); };
        await save('ABCDEF001-slot-2.state');
        assert.equal(reads.length, 0);
        assert.equal((await storage.getStatAsync('states/ABCDEF001-slot-2.state')).shortName, 'ABCDEF~2.STA');
    });

    it('checks shorter FAT stems when the alias number grows to two digits', async () => {
        const storage = new StorageVfs('long-aliases');
        for (const prefix of ['ABCDEZ', 'ABCDEF']) {
            for (let i = 1; i <= 10; i++) await storage.writeAllAsync(prefix + '-slot-' + i + '.state', Uint8Array.of(i).buffer);
        }
        const db = await storage['database']();
        const reads: string[] = [];
        const get = db.getAsync.bind(db);
        db.getAsync = key => { reads.push(key); return get(key); };
        await storage.replaceFilesAsync([{path: 'ABCDEF-slot-11.state', data: Uint8Array.of(11).buffer}]);
        assert.equal(reads.length, 0);
        assert.equal(new Uint8Array(await storage.readAllAsync('ABCDE~12.STA'))[0], 11);
        assert.equal(reads.join(), 'ABCDEF-slot-11.state');
        assert.equal((await storage.getStatAsync('ABCDEF-slot-11.state')).shortName, 'ABCDE~12.STA');
        assert.equal((await storage.getStatAsync('ABCDEZ-slot-10.state')).shortName, 'ABCDE~10.STA');
        assert.equal((await storage.getStatAsync('ABCDEF-slot-10.state')).shortName, 'ABCDE~11.STA');
    });

    it('reserves literal, legacy and batched FAT names together', async () => {
        const storage = new StorageVfs('legacy-aliases');
        const db = await storage['database']();
        const entry = (path: string) => ({path, data: Uint8Array.of(1).buffer});
        await storage.writeAllAsync('ABCDEF~1.STA', Uint8Array.of(1).buffer);
        const name = 'abcdef-old.state';
        await db.putAsync(name, {name, content: Uint8Array.of(2), date: new Date(), exists: true});
        await storage.replaceFilesAsync([entry('ABCDEF-X.state'), entry('ABCDEF-Y.state')]);
        assert.equal((await storage.getStatAsync(name)).shortName, 'ABCDEF~2.STA');
        assert.equal((await storage.getStatAsync('ABCDEF-X.state')).shortName, 'ABCDEF~3.STA');
        assert.equal((await storage.getStatAsync('ABCDEF-Y.state')).shortName, 'ABCDEF~4.STA');
    });

    it('scopes matching short names to the requested directory and reuses a renamed file alias', async () => {
        const storage = new StorageVfs('alias-directory', ['first', 'second']);
        await storage.writeAllAsync('first/ABCDEF-a.state', Uint8Array.of(1).buffer);
        await storage.writeAllAsync('second/ABCDEF-b.state', Uint8Array.of(2).buffer);
        await storage.renameAsync('first/ABCDEF-a.state', 'first/ABCDEF-c.state');
        assert.equal(new Uint8Array(await storage.readAllAsync('first/abcdef~1.sta'))[0], 1);
        assert.equal(new Uint8Array(await storage.readAllAsync('second/abcdef~1.sta'))[0], 2);
        assert.equal((await storage.getStatAsync('first/ABCDEF-c.state')).shortName, 'ABCDEF~1.STA');
    });

	it('memorystick', async () => {
        const storageVfs = new StorageVfs('test');
        const msVfs = new MemoryStickVfs([storageVfs], null as any, null as any);
        await msVfs.writeAllAsync('simple', new Uint8Array([1, 2, 3, 4, 5]).buffer)
        {
            const stat = await msVfs.getStatAsync('simple')
            assert.equal('simple', stat.name);
            assert.equal(5, stat.size);
        }
        {
            const data = await msVfs.readAllAsync('simple')
            assert.equal(5, data.byteLength);
        }
        {
            const e = await assert.catchExceptionAsync(async () => { await msVfs.readAllAsync('nonExistant') })
            assert.equal("File 'nonExistant' doesn't exist", `${e.message}`);
        }
	});

	it('memorystick_combined', async () => {
        const vfs1 = new MemoryVfs();
        const vfs2 = new MemoryVfs();
        const msVfs = new MemoryStickVfs([vfs1, vfs2], null as any, null as any);

        await vfs1.writeAllAsync('simple1', new Uint8Array([1, 2, 3, 4, 5]).buffer);
        await vfs2.writeAllAsync('simple2', new Uint8Array([1, 2, 3, 4, 5]).buffer);
        {
            const stat = await msVfs.getStatAsync('simple1')
            //console.log(stat);
            assert.equal('simple1', stat.name);
            assert.equal(5, stat.size);
        }
        {
            const stat = await msVfs.getStatAsync('simple2')
            assert.equal('simple2', stat.name);
            assert.equal(5, stat.size);
        }
	});
});
