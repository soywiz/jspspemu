
import {assert, before, after, it, describe, Object_definePropertyTemporarilly} from "../@microtest";
import {downloadFileAsync} from "../../src/global/async";
import { DummyPspDisplay } from '../../src/core/display';
import {PspController, PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import { ElfPspModuleExport, ElfPspModuleImport, PspElfLoader } from '../../src/hle/elf_psp';
import { EmulatorContext } from '../../src/emu/context';
import {Emulator} from "../../src/emu/emulator";
import {decodeState, encodeState, StateBindings} from "../../src/emu/persistent_state";
import {MemoryAsyncStream, Stream} from "../../src/global/stream";
import {CpuBreakException} from '../../src/global/utils';
import {getMemoryInstance} from "../../src/core/memory";
import {registerModulesAndSyscalls} from "../../src/hle/pspmodules";
import {unimplementedHle} from "../../src/hle/unimplemented_hle";
import {MemoryManager} from "../../src/hle/manager/memory";
import {HleFile} from "../../src/hle/manager/file";
import {CpuSpecialAddresses, SyscallManager} from "../../src/core/cpu/cpu_core";
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {ModuleManager} from "../../src/hle/manager/module";
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {ModuleMgrForUser} from "../../src/hle/module/ModuleMgrForUser";
import {IoFileMgrForUser} from "../../src/hle/module/iofilemgr/IoFileMgrForUser";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {FileOpenFlags, Vfs, VfsEntryStream} from "../../src/hle/vfs/vfs";
import {MemoryVfs} from '../../src/hle/vfs/vfs_memory';
import {syscallFixture} from './syscallFixture';
import {ElfHeader, ElfLoader, ElfMachine, ElfProgramHeader, ElfProgramHeaderType, ElfPspModuleNids, ElfRelocType,
    ElfSectionHeader, ElfSectionHeaderFlags, ElfSectionHeaderType, ElfType} from "../../src/format/elf";

export function ref() { } // Workaround to allow typescript to include this module

describe('elf', () => {
	let stream: Stream;

	before(async () => {
        const data = await downloadFileAsync('data/samples/counter.elf')
        stream = Stream.fromArrayBuffer(data)
	});

    it('load', () => {
        //const stream = Stream.fromBase64(minifireElfBase64);
        const memory = getMemoryInstance();
        const memoryManager = new MemoryManager();
        const display = new DummyPspDisplay();
        const context = new EmulatorContext();
        const syscallManager = new SyscallManager(context);
        const moduleManager = new ModuleManager(context);
        registerModulesAndSyscalls(syscallManager, moduleManager);

		context.init(null as any, display, null as any, null as any, memoryManager, null as any, null as any, memory, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any);

        const elf = new PspElfLoader(memory, memoryManager, moduleManager, syscallManager);
        elf.load(stream);
        assert.ok(true)
    });

    it('loads a module from the current file offset and leaves the descriptor open', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {moduleManager, threadManager} = emulator.context;
            const io = moduleManager.getByName('IoFileMgrForUser').getInstance(IoFileMgrForUser)!;
            const modules = new ModuleMgrForUser(emulator.context);
            const thread = threadManager.create('Module descriptor test', 0x08810000, 0x20);
            threadManager.dispatchEnabled = false;
            const offset = 32;
            const image = new Uint8Array(offset + stream.length);
            image.set(new Uint8Array(stream.toArrayBuffer()), offset);
            const file = new HleFile(new VfsEntryStream(new MemoryAsyncStream(image.buffer)), FileOpenFlags.Read, 'disc0');
            file.cursor = offset;
            const id = io.fileUids.allocate(file);

            const load = modules.sceKernelLoadModuleByID(id, 0, 0, thread);
            assert.ok(typeof load !== 'number');
            if (typeof load === 'number') throw new Error('Expected the module load to wait for I/O');
            const moduleId = await load.promise;
            assert.ok(moduleId > 0);
            assert.ok(moduleManager.getGuestModule(moduleId) instanceof PspElfLoader);
            assert.equal(file.cursor, image.length);
            assert.equal(io.getFileById(id), file);
            assert.equal(modules.sceKernelLoadModuleByID(id + 1, 0, 0, thread), SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR);
        } finally {
            emulator.stop();
        }
    });

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`returns the module global pointer for loaded segments on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, state, modules, call} = syscallFixture(interpreted, context);
            const base = 0x08900000, gp = base + 0x80;
            const image = guestImage(base);
            image.sliceFrom(0x120).writeUInt32(gp);
            const loader = new PspElfLoader(memory, context.memoryManager, modules, state.syscallManager);
            const id = loader.load(image.sliceFrom(0));
            const getModuleGp = (address: number) => call('LoadCoreForKernel', 0x410084F9, address);
            try {
                assert.equal(getModuleGp(base + 0xe0), gp);
                assert.equal(getModuleGp((base + 0xff) | 0x80000000), gp);
                assert.equal(getModuleGp(base + 0x100), 0);
            } finally {
                modules.unregisterGuestModule(id);
                loader.release();
            }
            assert.equal(getModuleGp(base), 0);
        });

        it(`returns stable kernel module descriptors by UID, name and address on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, state, modules, call} = syscallFixture(interpreted, context);
            const kernelFree = context.memoryManager.kernelPartition.getTotalFreeMemory();
            const load = (base: number) => {
                const image = guestImage(base);
                image.sliceFrom(0x102).writeUInt16(0x0102).writeStringz('kernel-lookup');
                image.sliceFrom(0x120).writeUInt32(base + 0x80);
                image.sliceFrom(ElfHeader.struct.length + 28).writeUInt32(0x100);
                const loader = new PspElfLoader(memory, context.memoryManager, modules, state.syscallManager);
                return {loader, id: loader.load(image.sliceFrom(0))};
            };
            const first = load(0x08900000);
            const second = load(0x08901000);
            const kernel = (nid: number, argument: number) => call('LoadCoreForKernel', nid, argument);
            const name = 0x08830000;
            memory.getPointerStream(name, 32)!.writeStringz('kernel-lookup');
            const pointer = kernel(0xCCE4A157, first.id);
            const latest = kernel(0x40972E6E, second.id);
            assert.ok(pointer >= 0x88000000);
            assert.ok(latest >= 0x88000000 && latest !== pointer);
            assert.equal(memory.lwu(pointer), latest);
            assert.equal(memory.lwu(latest), 0);
            assert.equal(memory.lhu(pointer + 6), 0x0102);
            assert.equal(memory.lwu(pointer + 40), 0x10001);
            assert.equal(memory.lwu(pointer + 44), first.id);
            assert.equal(memory.lwu(pointer + 104), 0x08900080);
            assert.equal(memory.lwu(pointer + 124), 1);
            assert.equal(memory.lwu(pointer + 128), 0x08900000);
            assert.equal(memory.lwu(pointer + 144), 0x100);
            assert.equal(memory.lwu(pointer + 160), 0x100);
            assert.equal(memory.lhu(pointer + 36), 0x103);
            assert.equal(kernel(0xCF8A41B1, name), latest);
            assert.equal(kernel(0xF6B1BF0F, name), latest);
            assert.equal(kernel(0x40972E6E, 0x10001), pointer);
            assert.equal(kernel(0xFB8AE27D, 0x089000e0), pointer);
            assert.equal(kernel(0xBC99C625, 0x089010ff), latest);
            assert.equal(kernel(0xBC99C625, 0x08901100), 0);

            modules.unregisterGuestModule(second.id);
            second.loader.release();
            assert.equal(memory.lwu(pointer), 0);
            assert.equal(kernel(0x40972E6E, second.id), 0);
            assert.equal(kernel(0xF6B1BF0F, name), pointer);
            modules.unregisterGuestModule(first.id);
            first.loader.release();
            assert.equal(kernel(0xCCE4A157, first.id), 0);
            assert.equal(context.memoryManager.kernelPartition.getTotalFreeMemory(), kernelFree);
        });

        it(`reports the PSP game key configuration and boot device on the ${backend}`, async () => {
            const iso = await downloadFileAsync('data/samples/cube.iso');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            try {
                await emulator.loadAndExecuteAsync(new MemoryAsyncStream(iso), 'cube.iso');
                const disc = syscallFixture(interpreted, emulator.context);
                assert.equal(disc.call('InitForKernel', 0x27932388), 0x20);
                assert.equal(disc.call('InitForKernel', 0x7A2333AD), 0x120);
                assert.equal(disc.call('InitForKernel', 0x7233B5BC), 0x200);
                const info = disc.call('SysMemForKernel', 0xEF29061C);
                assert.equal(disc.memory.readStringz(info + 68), 'UCJS10041');
                assert.equal(disc.memory.readStringz(info + 88), '1.50');
                await emulator.loadAndExecuteAsync(new MemoryAsyncStream(stream.toArrayBuffer()), 'counter.elf');
                const memoryStick = syscallFixture(interpreted, emulator.context);
                assert.equal(memoryStick.call('InitForKernel', 0x27932388), 0x40);
                assert.equal(memoryStick.call('InitForKernel', 0x7A2333AD), 0x141);
                assert.equal(memoryStick.call('InitForKernel', 0x7233B5BC), 0x200);
            } finally {
                emulator.stop();
            }
        });

        it(`loads, starts, finds and unloads PRXs through kernel firmware imports on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, moduleManager, threadManager} = emulator.context;
                const files = new MemoryVfs();
                files.addFile('/child.prx', image);
                fileManager.mount('host0', files);
                const thread = threadManager.create('Kernel loader', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const kernel = 'ModuleMgrForKernel';
                const path = thread.stackPartition.low, name = path + 64, status = name + 64;
                memory.getPointerStream(path, 64)!.writeStringz('host0:/child.prx');
                memory.getPointerStream(name, 64)!.writeStringz('startoptionschild');
                const loadNids = [0x24C5ABC2, 0xC5A281C5, 0xE3CCC6EA, 0xFFB9B760,
                    0xA1A78C58, 0xD5DDAB1F, 0xA4370E7C, 0xCCDE84A8, 0xFE586962, 0x329C89DB, 0x8909A807, 0xBDFEEC4F];
                const startNids = [0x63A3CAFB, 0xBB8C8FDF, 0xDF8FFFAB, 0xE6BF3960];
                const search = 0xD86DD11B;
                const waitForCall = async (nid: number, ...args: number[]) => {
                    call(kernel, nid, ...args);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return thread.state.V0 >>> 0;
                };

                assert.equal(call(kernel, search, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(kernel, search, name), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE);
                for (const [index, nid] of loadNids.entries()) {
                    const id = await waitForCall(nid, path, 0, 0);
                    assert.equal(moduleManager.getGuestModule(id)?.moduleInfo.name, 'startoptionschild');
                    assert.equal(call(kernel, search, name), id);
                    if (index < startNids.length) {
                        const descriptor = call('LoadCoreForKernel', 0xCCE4A157, id);
                        assert.ok(descriptor >= 0x88000000);
                        assert.equal(memory.lhu(descriptor + 36) & 0xF, 3);
                        memory.sw(status, -1);
                        assert.equal(await waitForCall(startNids[index], id, 0, 0, status, 0), id);
                        assert.equal(memory.lw(status), 0);
                        assert.equal(memory.lhu(descriptor + 36) & 0xF, 5);
                        assert.equal(await waitForCall(0xE5D6087B, id, 0, 0, status, 0), 0);
                        assert.equal(memory.lhu(descriptor + 36) & 0xF, 7);
                    }
                    assert.equal(call(kernel, 0x2E0911AA, id), id);
                    assert.equal(call(kernel, search, name), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE);
                }
            } finally {
                emulator.stop();
            }
        });

        it(`loads a disc PRX and queries its info through the kernel-only 6.60 imports on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, moduleManager, threadManager} = emulator.context;
                const disc = new MemoryVfs();
                disc.addFile('/child.prx', image);
                fileManager.mount('disc0', disc);
                const thread = threadManager.create('Kernel module manager', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const kernel = 'ModuleMgrForKernel', user = 'ModuleMgrForUser';
                const load = 0xCE0A74A5, query = 0x22BDBEFF;
                const path = 0x08830000, low = path + 0x100;
                const high = emulator.context.memoryManager.kernelPartition.allocateLow(0x100, 'Kernel module query').low;
                const options = high + 0x80;
                memory.memset(options, 0, 0x14);
                memory.sw(options, 0x14);
                const loadDisc = async () => {
                    call(kernel, load, path, 0, options);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return state.V0 >>> 0;
                };

                memory.getPointerStream(path, 64)!.writeStringz('disc0:/missing.prx');
                assert.equal(await loadDisc(), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
                memory.getPointerStream(path, 64)!.writeStringz('disc0:/child.prx');
                const id = await loadDisc();
                assert.equal(moduleManager.getGuestModule(id)?.moduleInfo.name, 'startoptionschild');
                assert.ok(moduleManager.getByName(user).getByNid(load)?.unimplemented);
                assert.ok(moduleManager.getByName(user).getByNid(query)?.unimplemented);
                assert.equal(moduleManager.getByName(kernel).getInstance(ModuleMgrForUser), moduleManager.getByName(user).getInstance(ModuleMgrForUser));

                memory.memset(low, 0xA5, 0x61);
                memory.memset(high, 0xA5, 0x61);
                memory.sw(low, 0x60);
                memory.sw(high, 0x60);
                assert.equal(call(user, 0x748CBED9, id, high), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(user, 0x748CBED9, id, low), 0);
                assert.equal(call(kernel, query, id, high), 0);
                const expected = memory.readBytes(low, 0x60);
                assert.ok(memory.readBytes(high, 0x60).every((byte, index) => byte === expected[index]));
                assert.equal(memory.lbu(high + 0x60), 0xA5);
                assert.equal(call(kernel, 0x2E0911AA, id), id);
                assert.equal(call(kernel, query, id, high), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE);
            } finally {
                emulator.stop();
            }
        });

        it(`loads and unloads a flash applet through the private Utility imports on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, memoryManager, moduleManager, threadManager} = emulator.context;
                const flash = new MemoryVfs();
                flash.addFile('/vsh/module/htmlviewer_ui.prx', image);
                fileManager.mount('flash0', flash);
                const thread = threadManager.create('Utility applet loader', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const name = 0x08830000;
                const options = memoryManager.kernelPartition.allocateLow(0x14, 'Applet module options').low;
                memory.memset(options, 0, 0x14);
                memory.sw(options, 0x14);
                const execute = async (library: string, nid: number, ...args: number[]) => {
                    call(library, nid, ...args);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return state.V0 >>> 0;
                };
                const utility = 'sceUtility_private', modules = 'ModuleMgrForUser';
                const load = 0x048BFC46, unload = 0x78A2FE0C;
                const applet = (value: string) => memory.getPointerStream(name, 64)!.writeStringz(value);
                assert.equal(await execute(utility, load, 0, 0, 0), 0xffffffff);
                applet('../htmlviewer_ui');
                assert.equal(await execute(utility, load, name, 0, 0), 0xffffffff);
                applet('netfront');
                assert.equal(await execute(utility, load, name, 0, 0), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);

                applet('htmlviewer_ui');
                const first = await execute(utility, load, name, 0, options);
                assert.equal(moduleManager.getGuestModule(first)?.moduleInfo.name, 'startoptionschild');
                assert.equal(await execute(modules, 0x50F0C1EC, first, 0, 0, 0, 0), first);
                assert.equal(await execute(utility, unload, first), SceKernelErrors.ERROR_KERNEL_MODULE_CANNOT_REMOVE);
                assert.equal(await execute(modules, 0xD1FF982A, first, 0, 0, 0, 0), 0);
                assert.equal(await execute(utility, unload, first), first);
                assert.equal(await execute(utility, unload, first), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE);
                const second = await execute(utility, 0x00948E27, name, 0, 0);
                assert.equal(moduleManager.getGuestModule(second)?.moduleInfo.name, 'startoptionschild');
                assert.equal(await execute(utility, 0x4ACD6532, second), second);
            } finally {
                emulator.stop();
            }
        });

        it(`loads a PRX, copies its module descriptor and invalidates code through KUBridge on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, moduleManager, threadManager} = emulator.context;
                const files = new MemoryVfs();
                files.addFile('/child.prx', image);
                fileManager.mount('host0', files);
                const thread = threadManager.create('KUBridge caller', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const bridge = (nid: number, ...args: number[]) => call('KUBridge', nid, ...args);
                const path = 0x08830000, name = path + 0x100, output = name + 0x100;
                memory.getPointerStream(path, 64)!.writeStringz('host0:/child.prx');
                memory.getPointerStream(name, 64)!.writeStringz('startoptionschild');
                assert.equal(bridge(0x24331850), call('SysMemForKernel', 0x07C586A1));
                const code = output + 0x100;
                memory.sw(code, 0x03e00008);
                memory.sw(code + 4, 0x2402000B);
                const cached = state.getFunction(code);
                const revision = cached.revision;
                assert.equal(bridge(0x219DE4D2), 0);
                assert.equal(cached.revision, revision + 1);

                const find = 0x4B321167;
                memory.memset(output - 1, 0xA5, 0x9e);
                assert.equal(bridge(find, 0, output), (-1) >>> 0);
                assert.equal(bridge(find, name, 0), (-1) >>> 0);
                assert.equal(bridge(find, name, output), (-2) >>> 0);
                assert.equal(memory.lbu(output), 0xA5);
                bridge(0x4C25EA72, path, 0, 0);
                if (thread.waitingPromise) await thread.waitingPromise;
                const moduleId = state.V0 >>> 0;
                assert.equal(moduleManager.getGuestModule(moduleId)?.moduleInfo.name, 'startoptionschild');
                assert.equal(bridge(find, name, output), 0);
                assert.equal(memory.readStringz(output + 8), 'startoptionschild');
                assert.equal(memory.lwu(output + 44), moduleId);
                const descriptor = moduleManager.getGuestModuleDescriptor(moduleId);
                const expected = memory.readBytes(descriptor, 0x9c);
                assert.ok(memory.readBytes(output, 0x9c).every((byte, index) => byte === expected[index]));
                assert.equal(memory.lbu(output - 1), 0xA5);
                assert.equal(memory.lbu(output + 0x9c), 0xA5);
                assert.equal(call('ModuleMgrForKernel', 0x2E0911AA, moduleId), moduleId);
                assert.equal(bridge(find, name, output), (-2) >>> 0);
            } finally {
                emulator.stop();
            }
        });

        it(`passes twelve arguments and returns both result registers through KUBridge on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('KUBridge guest call', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const code = 0x08830000, args = code + 0x100;
                const invoke = (functionAddress: number, argumentAddress: number) => call('KUBridge', 0x9060F69D, functionAddress, argumentAddress);
                memory.memset(args, 0xA5, 0x39);
                for (let index = 0; index < 12; index++) memory.sw(args + index * 4, 1 << index);
                assert.equal(invoke(code + 1, args), (-1) >>> 0);
                assert.equal(invoke(code, 0), (-1) >>> 0);
                assert.equal(memory.lwu(args + 0x30), 0xA5A5A5A5);

                // Sum a0 through t3, then the four words at sp. Return the caller's s0 in v1.
                const words = [0x00851021]; // addu v0, a0, a1
                for (let register = 6; register <= 11; register++) words.push(0x00401021 | (register << 16));
                for (let index = 0; index < 4; index++) words.push(0x8FAC0000 | (index * 4), 0x004C1021);
                words.push(0x02001825, 0x24100000, 0x03E00008, 0);
                words.forEach((word, index) => memory.sw(code + index * 4, word));

                const stack = state.SP;
                state.setGPR(16, 0x01234567);
                invoke(code, args);
                assert.equal(thread.inCallback, true);
                for (let step = 0; thread.inCallback && step < 4; step++) {
                    try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                }
                assert.ok(thread.state === state);
                assert.equal(state.V0, 0);
                assert.equal(state.SP, stack);
                assert.equal(state.getGPR(16), 0x01234567);
                assert.equal(memory.lwu(args + 0x30), 4095);
                assert.equal(memory.lwu(args + 0x34), 0x01234567);
                assert.equal(memory.lbu(args + 0x38), 0xA5);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`calls guest functions from SystemCtrl syscall numbers on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('SystemCtrl syscall', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, emulator.context, thread.state);
                const code = 0x08830000, stub = code + 0x100;
                const query = (address: number) => call('SystemCtrlForKernel', 0x56CEAF00, address);
                assert.equal(query(0), 0xffffffff);
                assert.equal(query(code + 1), 0xffffffff);
                // addu v0,a0,t3; addu v1,a3,t0; jr ra; nop
                [0x008b1021, 0x00e81821, 0x03e00008, 0].forEach((word, index) => memory.sw(code + index * 4, word));
                const syscall = query(code);
                assert.ok(syscall > 0 && syscall < 0x100000);
                assert.equal(query(code), syscall);
                memory.sw(stub, 0x03e00008);
                memory.sw(stub + 4, (syscall << 6) | 0x0c);
                assert.equal(call('InterruptManagerForKernel', 0x8B61808B, stub), syscall);

                const entry = state.PC;
                state.RA = entry;
                state.setPC(stub);
                [5, 6, 7, 9, 13, 14, 15, 16].forEach((value, index) => state.setGPR(4 + index, value));
                try { CpuExecutor.executeAtPC(state, performance.now() + 30); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
                assert.ok(thread.inCallback);
                for (let step = 0; thread.inCallback && step < 4; step++) {
                    try { CpuExecutor.executeAtPC(thread.state, performance.now() + 30); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                }
                assert.equal(thread.inCallback, false);
                assert.equal(state.V0, 21);
                assert.equal(state.V1, 22);
                assert.equal(state.PC, entry);
                for (let slot = 1; slot < 8; slot++) assert.ok(query(code + slot * 16) < 0x100000);
                assert.equal(query(code + 8 * 16), 0xffffffff);
                assert.equal(query(code), syscall);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`redirects registered guest syscalls through SystemCtrl on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memoryManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = threadManager.create('Syscall table caller', 0, 0x20, 0x2000,
                    PspThreadAttributes.Kernel, memoryManager.kernelPartition);
                const user = threadManager.create('User syscall caller', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, context, kernel.state);
                const userCall = syscallFixture(interpreted, context, user.state).call;
                const code = 0x08830000, stub = code + 0x80;
                const functions = [code, code + 8, code + 16];
                const ids = functions.map((address, index) => {
                    memory.sw(address, 0x03e00008); // jr ra
                    memory.sw(address + 4, 0x2402000a + index); // li v0, result
                    return call('SystemCtrlForKernel', 0x56CEAF00, address);
                });
                const dispatch = () => {
                    try { CpuExecutor.executeAtPC(kernel.state, performance.now() + 30); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                };
                const invoke = (id: number) => {
                    memory.sw(stub, 0x03e00008);
                    memory.sw(stub + 4, (id << 6) | 0x0c);
                    state.icache.invalidateGuestRange(stub, 8);
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setPC(stub);
                    dispatch();
                    for (let attempt = 0; kernel.inCallback && attempt < 4; attempt++) dispatch();
                    assert.equal(kernel.inCallback, false);
                    return state.V0 >>> 0;
                };
                assert.equal(invoke(ids[0]), 10);
                call('SystemCtrlForKernel', 0xF988C1DC, functions[0], functions[1]);
                assert.equal(invoke(ids[0]), 11);
                userCall('SystemCtrlForKernel', 0xF988C1DC, functions[1], functions[2]);
                assert.equal(invoke(ids[0]), 11);
                call('SystemCtrlForKernel', 0xF988C1DC, functions[1], functions[2]);
                assert.equal(invoke(ids[0]), 12);
                assert.equal(invoke(ids[1]), 12);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`runs the SystemCtrl start handler before the guest module entry point on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {fileManager, threadManager} = emulator.context;
                const files = new MemoryVfs();
                const image = guestImage(0x08900000);
                image.sliceFrom(0x104).writeStringz('hookchild');
                const entry = image.sliceFrom(0x1e0);
                // Record the descriptor the start handler stored, followed by the entry arguments.
                for (const word of [0x3c080883, 0x8d090200, 0xad090204, 0xad040208, 0x8ca90000, 0xad09020c, 0x03e00008, 0x00001021]) {
                    entry.writeUInt32(word);
                }
                files.addFile('/hookchild.elf', image.toArrayBuffer());
                fileManager.mount('host0', files);
                const caller = threadManager.create('Module start caller', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, emulator.context, caller.state);
                const path = 0x08830000, args = path + 0x80, result = path + 0x200, handler = path + 0x300;
                memory.getPointerStream(path, 64)!.writeStringz('host0:/hookchild.elf');
                memory.sw(args, 0x72511648);
                // The handler records its descriptor argument, clobbers a0, and returns -1.
                const handlerCode = [0x3c080883, 0xad040200, 0x24040000, 0x03e00008, 0x2402ffff];
                handlerCode.forEach((word, index) => memory.sw(handler + index * 4, word));
                const register = (address: number, kernel = false) => call(kernel ? 'SystemCtrlForKernel' : 'SystemCtrlForUser', 0x1C90BECB, address);
                const moduleCall = async (nid: number, ...arguments_: number[]) => {
                    call('ModuleMgrForUser', nid, ...arguments_);
                    if (caller.waitingPromise) {
                        let deadline: number | undefined;
                        try {
                            await Promise.race([caller.waitingPromise, new Promise<never>((_, reject) => {
                                deadline = window.setTimeout(() => reject(new Error(`Module syscall 0x${nid.toString(16)} did not finish`)), 3000);
                            })]);
                        } finally {
                            window.clearTimeout(deadline);
                        }
                    }
                    return state.V0 >>> 0;
                };

                assert.equal(register(handler), 0);
                assert.equal(register(handler, true), handler);
                for (const withHandler of [true, false]) {
                    memory.memset(result, 0, 16);
                    const id = await moduleCall(0x977DE386, path, 0, 0);
                    const descriptor = call('LoadCoreForKernel', 0xCCE4A157, id);
                    assert.ok(descriptor >= 0x88000000);
                    assert.equal(await moduleCall(0x50F0C1EC, id, 4, args, 0, 0), id);
                    assert.equal(memory.lwu(result), withHandler ? descriptor : 0);
                    assert.equal(memory.lwu(result + 4), withHandler ? descriptor : 0);
                    assert.equal(memory.lwu(result + 8), 4);
                    assert.equal(memory.lwu(result + 12), 0x72511648);
                    assert.equal(await moduleCall(0xD1FF982A, id, 0, 0, 0, 0), 0);
                    assert.equal(await moduleCall(0x2E0911AA, id), id);
                    assert.equal(register(0, true), withHandler ? handler : 0);
                }
            } finally {
                emulator.stop();
            }
        });

        it(`exposes live resident-library buckets through the LoadCore control block on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memoryManager, moduleManager, threadManager} = emulator.context;
                const thread = threadManager.create('LoadCore control block', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, emulator.context, thread.state);
                const query = (nid: number) => call('LoadCoreForKernel', nid);
                const descriptor = (id: number) => call('LoadCoreForKernel', 0xCCE4A157, id);
                const unload = (id: number) => call('ModuleMgrForUser', 0x2E0911AA, id);
                const control = query(0x696594C8), bucket = control + 27 * 4;
                assert.ok(memoryManager.kernelPartition.contains(control));
                assert.equal(query(0xC99DD47A), control);
                assert.equal(memory.lwu(bucket), 0);
                assert.equal(memory.lwu(control + 532), 0);

                const add = (base: number, name: string) => {
                    const image = guestImage(base);
                    image.sliceFrom(0x124).writeUInt32(base + 0x40).writeUInt32(base + 0x40 + ElfPspModuleExport.struct.length);
                    ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
                        nameOffset: base + 0x80, version: 0x0201, flags: 1, entrySize: 4, functionCount: 1, exports: base + 0xa0,
                    }));
                    image.sliceFrom(0x180).writeStringz(name);
                    image.sliceFrom(0x1a0).writeUInt32(0x51e3902d).writeUInt32(base + 0xe0);
                    image.sliceFrom(0x1e0).writeUInt32(0x03e00008).writeUInt32(0);
                    return new PspElfLoader(memory, memoryManager, moduleManager, state.syscallManager).load(image.sliceFrom(0));
                };

                const first = add(0x08900000, 'ControlLib'), firstRecord = memory.lwu(bucket);
                const second = add(0x08a00000, 'ControlEntry129'), secondRecord = memory.lwu(bucket);
                assert.ok(memoryManager.kernelPartition.contains(firstRecord));
                assert.ok(memoryManager.kernelPartition.contains(secondRecord));
                assert.equal(memory.lwu(secondRecord), firstRecord);
                assert.equal(memory.lwu(firstRecord), 0);
                assert.equal(memory.readStringz(memory.lwu(firstRecord + 68)), 'ControlLib');
                assert.equal(memory.readStringz(memory.lwu(secondRecord + 68)), 'ControlEntry129');
                assert.equal(memory.lwu(firstRecord + 4), 0x08900040);
                assert.equal(memory.lhu(firstRecord + 8), 0x0201);
                assert.equal(memory.lhu(firstRecord + 12), 1);
                assert.equal(memory.lwu(firstRecord + 32), 0x089000a0);
                assert.equal(memory.lwu(firstRecord + 36), 0x089000a4);
                assert.equal(memory.lwu(control + 524), descriptor(first));
                assert.equal(memory.lwu(control + 528), descriptor(second));
                assert.equal(memory.lwu(control + 532), 2);

                assert.equal(unload(first), first);
                assert.equal(memory.lwu(bucket), secondRecord);
                assert.equal(memory.lwu(secondRecord), 0);
                assert.equal(memory.lwu(control + 524), descriptor(second));
                assert.equal(memory.lwu(control + 532), 1);
                assert.equal(unload(second), second);
                assert.equal(memory.lwu(bucket), 0);
                assert.equal(memory.lwu(control + 524), 0);
                assert.equal(memory.lwu(control + 528), 0);
                assert.equal(memory.lwu(control + 532), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`finds loaded PSP exports and stable HLE entry points through SystemCtrl on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memoryManager, moduleManager, threadManager, interop} = emulator.context;
                const thread = threadManager.create('SystemCtrl lookup', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const name = 0x08830000, libraryName = name + 0x40, hleName = name + 0x80;
                const missingName = name + 0xc0, base = 0x08900000, functionNid = 0x51e3902d;
                memory.getPointerStream(name)!.writeStringz('lookupExport');
                memory.getPointerStream(libraryName)!.writeStringz('LookupLibrary');
                memory.getPointerStream(hleName)!.writeStringz('SysMemForKernel');
                memory.getPointerStream(missingName)!.writeStringz('missing');
                const find = (module: number, library: number, nid: number) => call('SystemCtrlForKernel', 0x159AF5CC, module, library, nid);
                assert.equal(find(name, libraryName, functionNid), 0);

                const image = guestImage(base);
                image.sliceFrom(0x104).writeStringz('lookupExport');
                image.sliceFrom(0x124).writeUInt32(base + 0x40).writeUInt32(base + 0x40 + ElfPspModuleExport.struct.length);
                ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
                    nameOffset: base + 0x80, entrySize: 4, functionCount: 1, exports: base + 0xa0,
                }));
                image.sliceFrom(0x180).writeStringz('LookupLibrary');
                image.sliceFrom(0x1a0).writeUInt32(functionNid).writeUInt32(base + 0xe0);
                image.sliceFrom(0x1e0).writeUInt32(0x03e00008).writeUInt32(0x2402004d);
                const loaded = new PspElfLoader(memory, memoryManager, moduleManager, state.syscallManager).load(image.sliceFrom(0));
                const guest = find(name, libraryName, functionNid);
                assert.equal(guest, base + 0xe0);
                assert.equal(find(name, 0, functionNid), guest);
                assert.equal(find(0, libraryName, functionNid), guest);
                assert.equal(find(missingName, libraryName, functionNid), 0);
                assert.equal(find(name, missingName, functionNid), 0);
                assert.equal(interop.execute(state, guest, []), 0x4d);

                const hle = find(missingName, hleName, 0x07C586A1);
                assert.ok(memoryManager.kernelPartition.contains(hle));
                assert.equal(call('SystemCtrlForUser', 0x159AF5CC, 0, hleName, 0x07C586A1), hle);
                assert.equal(interop.execute(state, hle, []), call('SysMemForKernel', 0x07C586A1));
                assert.equal(call('ModuleMgrForKernel', 0x2E0911AA, loaded), loaded);
                assert.equal(find(name, libraryName, functionNid), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`redirects a loaded module's own imports through SystemCtrl on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, state, modules, call} = syscallFixture(interpreted, context);
            const base = 0x08900000, name = base + 0x80, target = base + 0xc0, stub = base + 0xe0;
            const library = 'SysMemUserForUser';
            const nid = 0x3FC9AE6A;
            const image = guestImage(base);
            image.sliceFrom(0x12c).writeUInt32(base + 0x40).writeUInt32(base + 0x40 + ElfPspModuleImport.struct.length);
            ElfPspModuleImport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleImport(), {
                nameOffset: name, entrySize: 5, functionCount: 1, nidAddress: base + 0xa0, callAddress: stub,
            }));
            image.sliceFrom(0x180).writeStringz(library);
            image.sliceFrom(0x1a0).writeUInt32(nid);
            image.sliceFrom(0x1c0).writeUInt32(0x03e00008).writeUInt32(0x24020057); // jr ra, li v0, 0x57
            const loader = new PspElfLoader(memory, context.memoryManager, modules, state.syscallManager);
            const id = loader.load(image.sliceFrom(0));
            const descriptor = call('LoadCoreForKernel', 0xCCE4A157, id);
            const runImport = () => {
                state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                state.setPC(stub);
                try { CpuExecutor.executeAtPC(state, performance.now() + 30); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
                assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
                return state.V0 >>> 0;
            };
            try {
                assert.equal(runImport(), 0x06060110);
                assert.equal(call('SystemCtrlForKernel', 0x72F47790, descriptor, name, nid + 1, target), 0xfffffffe);
                assert.equal(call('SystemCtrlForKernel', 0x72F47790, descriptor + 4, name, nid, target), 0xffffffff);
                assert.equal(call('SystemCtrlForKernel', 0x72F47790, descriptor, name, nid, target + 1), 0xffffffff);
                assert.equal(call('SystemCtrlForKernel', 0x72F47790, descriptor, name, nid, target | 0x80000000), 0xfffffffd);
                assert.equal(runImport(), 0x06060110);
                assert.equal(call('SystemCtrlForKernel', 0x869F24E9, descriptor, name, nid, target), 0);
                assert.equal(runImport(), 0x57);
                assert.equal(call('SystemCtrlForUser', 0x72F47790, descriptor, name, nid, 0x71), 0);
                assert.equal(runImport(), 0x71);
            } finally {
                modules.unregisterGuestModule(id);
                loader.release();
            }
        });

        it(`calls the original PSP guest procedure through a SystemCtrl trampoline on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, state, modules, call} = syscallFixture(interpreted, context);
            const base = 0x08900000, patch = base + 0x40, original = base + 0x70;
            const replacement = base + 0xc0, procedure = base + 0xe0;
            const image = guestImage(base);
            image.sliceFrom(0x1b0).writeUInt32(0x10000000).writeUInt32(0); // beq zero, zero, next
            image.sliceFrom(0x1c0).writeUInt32(0x03e00008).writeUInt32(0x2402006b); // jr ra, li v0, 0x6b
            image.sliceFrom(0x1e0).writeUInt32(0x00851021).writeUInt32(0x24420002) // addu v0, a0, a1; addiu v0, v0, 2
                .writeUInt32(0x03e00008).writeUInt32(0x24420001); // jr ra, addiu v0, v0, 1
            const loader = new PspElfLoader(memory, context.memoryManager, modules, state.syscallManager);
            const id = loader.load(image.sliceFrom(0));
            const run = (address: number) => {
                state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                state.setPC(address);
                state.setGPR(4, 3);
                state.setGPR(5, 4);
                try { CpuExecutor.executeAtPC(state, performance.now() + 30); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
                assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
                return state.V0 >>> 0;
            };
            const hook = (library: string, address: number, entry = patch) => call(library, 0xDB39A3EC, entry, address, replacement, original);
            try {
                assert.equal(run(procedure), 10);
                assert.equal(hook('SystemCtrlForKernel', procedure, procedure + 4), 0xffffffff);
                assert.equal(hook('SystemCtrlForKernel', base + 0xb0), 0xffffffff);
                assert.equal(call('SystemCtrlForUser', 0xDB39A3EC, patch, procedure, replacement, original | 0x80000000), 0xffffffff);
                assert.equal(memory.lwu(procedure), 0x00851021);
                assert.equal(hook('SystemCtrlForUser', procedure), 0);
                assert.equal(memory.lwu(original), patch);
                assert.equal(run(procedure), 0x6b);
                assert.equal(run(patch), 10);
            } finally {
                modules.unregisterGuestModule(id);
                loader.release();
            }
        });

        it(`loads a plain PRX from both kernel buffer ABIs on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager, moduleManager} = emulator.context;
                const thread = threadManager.create('Buffered module', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const kernel = 'ModuleMgrForKernel';
                const address = 0x08A00000, size = image.byteLength;
                const bytes = new Uint8Array(image);
                memory.writeUint8Array(address, bytes);
                assert.equal(call(kernel, 0xBA889C07, address, 0, 0, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE);
                assert.equal(call(kernel, 0xC6DE0B9C, size, 0, 0, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(kernel, 0xC6DE0B9C, size, address, 0, 0x100), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);

                const first = call(kernel, 0xBA889C07, address, size, 0, 0);
                assert.equal(moduleManager.getGuestModule(first)?.moduleInfo.name, 'startoptionschild');
                assert.equal(call(kernel, 0x2E0911AA, first), first);
                const second = call(kernel, 0xC6DE0B9C, size, address, 0, 0);
                assert.equal(moduleManager.getGuestModule(second)?.moduleInfo.name, 'startoptionschild');
                assert.equal(call(kernel, 0x2E0911AA, second), second);
                assert.ok(memory.readBytes(address, size).every((byte, index) => byte === bytes[index]));
                memory.sw(address, 0);
                assert.equal(call(kernel, 0xBA889C07, address, size, 0, 0), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
            } finally {
                emulator.stop();
            }
        });

        it(`loads a module, samples the controller and exits through VSH imports on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager, moduleManager, controller} = emulator.context;
                const thread = threadManager.create('VSH bridge', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const bridge = (nid: number, ...args: number[]) => call('sceVshBridge', nid, ...args);
                const address = 0x08a00000, sample = 0x08830000;
                memory.writeUint8Array(address, new Uint8Array(image));
                assert.equal(bridge(0xC9626587, image.byteLength, 0, 0, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                const id = bridge(0xC9626587, image.byteLength, address, 0, 0);
                assert.equal(moduleManager.getGuestModule(id)?.moduleInfo.name, 'startoptionschild');
                assert.equal(call('ModuleMgrForKernel', 0x2E0911AA, id), id);
                const input = new class extends PspControllerContributor {}();
                input.data.buttons = PspCtrlButtons.cross;
                (controller as PspController).addContributor(input);
                (controller as PspController).frame(12345);
                assert.equal(bridge(0xC6395C03, sample, 1), 1);
                assert.equal(memory.lwu(sample), 12345);
                assert.equal(memory.lwu(sample + 4), PspCtrlButtons.cross);

                bridge(0x9929DDA5);
                assert.equal(await threadManager.waitExitGameAsync(), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`loads plain and wrapped user buffers through the USB/WLAN ABI on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx');
            const elf = ElfLoader.fromStream(Stream.fromArrayBuffer(image));
            const info = elf.sectionHeadersByName['.rodata.sceModuleInfo'].offset;
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager, moduleManager} = emulator.context;
                const thread = threadManager.create('Module buffer caller', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const address = 0x08a00000, size = image.byteLength;
                const load = (data: number, length = size) => call('ModuleMgrForUser', 0xF9275D98, length, data, 0, 0);
                const bytes = new Uint8Array(image);
                memory.writeUint8Array(address, bytes);
                assert.equal(load(address), SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL);
                memory.sh(address + info, 0x0200);
                const caller = call('ModuleMgrForKernel', 0xBA889C07, address, size, 0, 0);
                thread.entryPoint = moduleManager.getGuestModule(caller)!.moduleInfo.pc;
                memory.writeUint8Array(address, bytes);
                thread.state.insideInterrupt = true;
                assert.equal(load(address), SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT);
                thread.state.insideInterrupt = false;
                assert.equal(load(address, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE);
                assert.equal(load(0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                memory.sh(address + info, 0x1000);
                assert.equal(load(address), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE);
                memory.writeUint8Array(address, bytes);
                const id = load(address);
                assert.equal(moduleManager.getGuestModule(id)?.moduleInfo.name, 'startoptionschild');
                assert.ok(memory.readBytes(address, size).every((byte, index) => byte === bytes[index]));
                assert.equal(call('ModuleMgrForKernel', 0x2E0911AA, id), id);
                assert.equal(call('ModuleMgrForKernel', 0x2E0911AA, caller), caller);

                const wrapped = new Uint8Array(await downloadFileAsync('data/samples/TEST_EBOOT.BIN'));
                memory.writeUint8Array(address, wrapped);
                thread.attributes |= PspThreadAttributes.UsbWlan;
                let wrappedId = load(address, wrapped.byteLength);
                if (thread.waitingPromise) {
                    await thread.waitingPromise;
                    wrappedId = thread.state.V0 >>> 0;
                }
                assert.equal(moduleManager.getGuestModule(wrappedId)?.moduleInfo.name, 'PUZZLEBOBBLE');
            } finally {
                emulator.stop();
            }
        });
    }

    it('loads kernel PRXs from a disc into kernel RAM', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memoryManager, moduleManager, threadManager} = emulator.context;
            const modules = new ModuleMgrForUser(emulator.context);
            const thread = threadManager.create('PRX load test', 0x08810000, 0x20);
            threadManager.dispatchEnabled = false;
            const userFree = memoryManager.userPartition.getTotalFreeMemory();
            const kernelFree = memoryManager.kernelPartition.getTotalFreeMemory();
            const image = Stream.fromSize(0x200);
            image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
            image.position = 16;
            image.writeUInt16(ElfType.Prx).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1)
                .writeUInt32(0x80).writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
                .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(1);
            image.position = ElfHeader.struct.length;
            ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
                type: ElfProgramHeaderType.Load, offset: 0x100, psysicalAddress: 0x80000100,
                fileSize: 0x100, memorySize: 0x6000, alignment: 0x100,
            }));
            image.sliceFrom(0x100).writeUInt16(0x1000).writeUInt16(0x100).writeStringz('KernelLibrary');
            image.sliceFrom(0x180).writeUInt32(0x03e00008);
            const io = moduleManager.getByName('IoFileMgrForUser').getInstance(IoFileMgrForUser)!;
            const file = new HleFile(new VfsEntryStream(new MemoryAsyncStream(image.toArrayBuffer())), FileOpenFlags.Read, 'disc0');
            const descriptor = io.fileUids.allocate(file);
            const load = modules.sceKernelLoadModuleByID(descriptor, 0, 0, thread);
            if (typeof load === 'number') throw new Error('Expected the module load to wait for I/O');
            const module = moduleManager.getGuestModule(await load.promise)!;

            assert.equal(module.partition.low, memoryManager.kernelPartition.low);
            assert.equal(emulator.context.memory.readUInt32(module.moduleInfo.pc), 0x03e00008);
            assert.equal(memoryManager.userPartition.getTotalFreeMemory(), userFree);
            assert.equal(memoryManager.kernelPartition.getTotalFreeMemory(), kernelFree - 0x6000);
        } finally {
            emulator.stop();
        }
    });

    function guestImage(address: number) {
        const image = Stream.fromSize(0x200);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Executable).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1)
            .writeUInt32(address + 0xe0).writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(1);
        image.position = ElfHeader.struct.length;
        ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
            type: ElfProgramHeaderType.Load, offset: 0x100, virtualAddress: address, psysicalAddress: 0x100,
            fileSize: 0x100, memorySize: 0x100,
        }));
        image.sliceFrom(0x180).writeStringz('guesttest');
        return image;
    }

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`validates the USB/WLAN module option size at SDK 2.80 on ${backend}`, async () => {
            const image = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/modules/startoptions/child.prx'));
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {threadManager, moduleManager} = emulator.context;
                const thread = threadManager.create('Module option caller', 0x08830000, 0x20, 0x2000, PspThreadAttributes.UsbWlan);
                const {memory, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const buffer = 0x08a00000, options = 0x08831000;
                memory.writeUint8Array(buffer, image);
                const load = () => call('ModuleMgrForUser', 0xF9275D98, image.byteLength, buffer, 0, options);
                const unload = (id: number) => call('ModuleMgrForUser', 0x2E0911AA, id);
                const setSdk = (version: number) => call('SysMemUserForUser', 0x342061E5, version);

                assert.equal(setSdk(0x0207ffff), 0);
                memory.sw(options, 0x10);
                const legacy = load();
                assert.equal(moduleManager.getGuestModule(legacy)?.moduleInfo.name, 'startoptionschild');
                assert.equal(unload(legacy), legacy);

                assert.equal(setSdk(0x02080000), 0);
                const resident = moduleManager.getGuestModuleIds();
                assert.equal(load(), SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE);
                assert.equal(moduleManager.getGuestModuleIds().join(), resident.join());

                memory.sw(options, 0x14);
                const current = load();
                assert.equal(moduleManager.getGuestModule(current)?.moduleInfo.name, 'startoptionschild');
                assert.equal(unload(current), current);
            } finally { emulator.stop(); }
        });

        it(`loads and splits a caller-owned PRX block on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {fileManager, memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const callerEntry = 0x08830000, name = callerEntry + 0x300, path = name + 0x40, out = path + 0x100;
            const options = out + 0x10, result = out + 0x30;
            const thread = threadManager.create('Module block caller', callerEntry, 0x20, 0x2000, PspThreadAttributes.Kernel);
            try {
                const {call, state} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const kernel = 'ModuleMgrForKernel', sysmem = 'SysMemForKernel';
                const loadNids = [0xD4EE2D26, 0x3E4FEDDC, 0xEF4B241D, 0xD0F3018A, 0x7E6628EB, 0x31757B4D,
                    0x558B2274, 0x07290699, 0xAFBC3911];
                for (const [slot, nid] of loadNids.entries()) {
                    const load = moduleManager.getByName(kernel).getByNid(nid);
                    assert.ok(load);
                    const syscall = state.syscallManager.register(load!);
                    // Store the syscall's v0 and return using the normal thread exit path.
                    [((syscall << 6) | 0x0c), 0xae020000, 0x03e00008, 0].forEach((word, i) => memory.sw(callerEntry + slot * 16 + i * 4, word));
                }
                const run = (block: number, destination = out, option = 0, slot = 0) => {
                    thread.prepareStart(0, 0);
                    state.setPC(callerEntry + slot * 16);
                    [path, block, destination, 0, option].forEach((value, i) => state.setGPR(4 + i, value));
                    state.setGPR(16, result);
                    return new Promise<number>(resolve => {
                        thread.onExit = () => resolve(memory.lwu(result));
                        thread.start();
                    });
                };
                const image = Stream.fromSize(0x200);
                image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
                image.position = 16;
                image.writeUInt16(ElfType.Prx).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1)
                    .writeUInt32(0x80).writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
                    .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(2);
                image.position = ElfHeader.struct.length;
                ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
                    type: ElfProgramHeaderType.Load, offset: 0x100, psysicalAddress: 0x80000100,
                    fileSize: 0x100, memorySize: 0x280, alignment: 64,
                }));
                ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
                    type: ElfProgramHeaderType.Reloc1, offset: 0xf0, fileSize: 8,
                }));
                image.sliceFrom(0xf0).writeUInt32(0xc0).writeUInt32(ElfRelocType.Mips32);
                image.sliceFrom(0x100).writeUInt16(0x1000).writeUInt16(0x100).writeStringz('KernelBlockFixture');
                image.sliceFrom(0x180).writeUInt32(0x03e00008).writeUInt32(0x24020071);
                image.sliceFrom(0x1c0).writeUInt32(0x80);
                const good = image.toArrayBuffer(), malformed = good.slice(0);
                const invalidImports = new DataView(malformed);
                invalidImports.setUint32(0x12c, 0x88010000, true);
                invalidImports.setUint32(0x130, 0x88010014, true);
                let permission = true, canReadPlain = true, reads = 0, closes = 0;
                const commands: number[] = [];
                fileManager.mount('modulefixture', new class extends Vfs {
                    async openPromiseAsync(file: string, flags: FileOpenFlags, mode: number) {
                        assert.equal(flags, FileOpenFlags.Read | FileOpenFlags.Encrypted);
                        assert.equal(mode, 0o777);
                        return new class extends VfsEntryStream {
                            ioctl(command: number) {
                                commands.push(command);
                                if (command === 0x208007 && permission) return 0;
                                if (command === 0x208082 && canReadPlain) return 0;
                                return SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED;
                            }
                            readChunkAsync(offset: number, length: number) { reads++; return super.readChunkAsync(offset, length); }
                            close() { closes++; }
                        }(new MemoryAsyncStream(file.endsWith('invalid.prx') ? malformed : good));
                    }
                });
                const setPath = (filename: string) => memory.getPointerStream(path, 256)!.writeStringz(filename);
                setPath('modulefixture:/valid.prx');
                memory.getPointerStream(name)!.writeStringz('caller PRX block');
                const allocate = (size: number, partition = 1) => call(sysmem, 0x7158CE7E, partition, name, 0, size, 0);
                const head = (id: number) => call(sysmem, 0xF12A62F7, id);
                const free = (id: number) => assert.equal(call(sysmem, 0xB6D61D02, id), 0);
                const block = allocate(0x1000);
                const original = head(block), marker = 0x9ba7412f;
                memory.sw(original, marker);
                memory.sw(out, marker);
                for (const slot of loadNids.keys()) {
                    assert.equal(await run(block, 0, 0, slot), SceKernelErrors.ERROR_KERNEL_INVALID_ARGUMENT);
                }
                memory.sw(options, 0x14);
                memory.sb(options + 0x10, 4);
                assert.equal(await run(block, out, options), SceKernelErrors.ERROR_KERNEL_INVALID_ARGUMENT);
                thread.attributes = PspThreadAttributes.User;
                assert.equal(await run(block), SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL);
                thread.attributes = PspThreadAttributes.Kernel;
                assert.equal(commands.length, 0);

                permission = false;
                assert.equal(await run(block), SceKernelErrors.ERROR_KERNEL_PROHIBIT_LOADMODULE_DEVICE);
                assert.equal(commands.join(','), String(0x208007));
                assert.equal(reads, 0);
                assert.equal(closes, 1);
                permission = true;
                canReadPlain = false;
                assert.equal(await run(block), SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE);
                assert.equal(reads, 0);
                assert.equal(closes, 2);
                canReadPlain = true;

                setPath('modulefixture:/invalid.prx');
                assert.equal(await run(block), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
                assert.equal(memory.lwu(out), marker);
                assert.equal(memory.lwu(original), marker);
                assert.equal(memoryManager.memoryBlocks.get(block)!.size, 0x1000);
                assert.equal(moduleManager.getGuestModuleIds().length, 0);
                setPath('modulefixture:/valid.prx');

                const wrongPartition = allocate(0x1000, 2);
                assert.equal(await run(wrongPartition), SceKernelErrors.ERROR_KERNEL_PARTITION_MISMATCH);
                free(wrongPartition);
                assert.equal(await run(0x78ff), SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID);
                assert.equal(memory.lwu(out), marker);
                memory.sb(options + 0x10, 1);
                const id = await run(block, out, options);
                const remainder = memory.lwu(out);
                const module = moduleManager.getGuestModule(id);
                assert.equal(module?.moduleInfo.name, 'KernelBlockFixture');
                assert.equal(head(remainder), original);
                assert.equal(head(block), original + 0xd00);
                assert.equal(module?.moduleInfo.pc, original + 0xe00);
                assert.equal(memory.lwu(original + 0xe40), original + 0xe00);
                assert.equal(memory.lwu(original), marker);
                const descriptor = call('LoadCoreForKernel', 0xCCE4A157, id);
                assert.equal(memory.lhu(descriptor + 36) & 0x1000, 0x1000);
                assert.equal(memory.lwu(descriptor + 52), block);
                state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                state.setPC(module!.moduleInfo.pc);
                CpuExecutor.executeAtPC(state);
                assert.equal(state.V0, 0x71);
                assert.equal(call(kernel, 0x2E0911AA, id), id);
                assert.equal(head(block), original + 0xd00);
                assert.equal(head(remainder), original);
                free(block);
                free(remainder);

                const exact = allocate(0x300);
                const exactAddress = head(exact);
                const lowId = await run(exact, out, 0, 1);
                assert.equal(moduleManager.getGuestModule(lowId)?.moduleInfo.pc, exactAddress + 0x80);
                assert.equal(memory.lwu(exactAddress + 0xc0), exactAddress + 0x80);
                assert.equal(memory.lwu(out), SceKernelErrors.ERROR_KERNEL_MEMBLOCK_CANNOT_SEPARATE);
                assert.equal(call(kernel, 0x2E0911AA, lowId), lowId);
                free(exact);
                assert.equal(reads, 5);
                assert.equal(closes, 7);
            } finally {
                emulator.stop();
            }
        });

        it(`uses the loaded MT19937 library ahead of its HLE fallback on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
                const thread = threadManager.create('MT19937 library test', 0x08810000, 0x20);
                const {state, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const init = 0xECF5D379, next = 0xF40C98E6;
                const work = 0x08840000, importer = 0x08860000, exporter = 0x08880000;
                const load = (address: number, suppliesExports: boolean) => {
                    const image = guestImage(address);
                    image.sliceFrom(0x180).writeStringz('sceMt19937');
                    const table = image.sliceFrom(0x1a0).writeUInt32(init).writeUInt32(next);
                    if (suppliesExports) {
                        image.sliceFrom(0x124).writeUInt32(address + 0x40).writeUInt32(address + 0x50);
                        ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
                            nameOffset: address + 0x80, entrySize: 4, functionCount: 2, exports: address + 0xa0,
                        }));
                        table.writeUInt32(address + 0xe0).writeUInt32(address + 0xe8);
                        image.sliceFrom(0x1e0).writeUInt32(0x03e00008).writeUInt32(0x2402004d)
                            .writeUInt32(0x03e00008).writeUInt32(0x24020059);
                    } else {
                        image.sliceFrom(0x12c).writeUInt32(address + 0x40).writeUInt32(address + 0x54);
                        ElfPspModuleImport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleImport(), {
                            nameOffset: address + 0x80, entrySize: 5, functionCount: 2,
                            nidAddress: address + 0xa0, callAddress: address + 0xe0,
                        }));
                    }
                    return new PspElfLoader(memory, memoryManager, moduleManager, state.syscallManager).load(image.sliceFrom(0));
                };
                const invoke = (address: number, args: number[]) => state.preserveRegisters(() => {
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    args.forEach((value, index) => state.setGPR(4 + index, value));
                    state.setPC(address);
                    CpuExecutor.executeAtPC(state);
                    return state.V0 >>> 0;
                });
                const unload = (id: number) => assert.equal(call('ModuleMgrForUser', 0x2E0911AA, id), id);
                const imports = load(importer, false);
                const initialize = (address: number, context: number) => invoke(address + 0xe0, [context, 5489]);
                const draw = (address: number, context: number) => invoke(address + 0xe8, [context]);

                memory.sw(work + 2500, 0xAABBCCDD);
                assert.equal(initialize(importer, work), 0);
                assert.equal(memory.lwu(work), 0);
                assert.equal(memory.lwu(work + 2500), 0xAABBCCDD);
                assert.equal(draw(importer, work), 0xd091bb5c);
                assert.equal(draw(importer, work + 1), 0xffffffff);
                assert.equal(initialize(importer, 0x00013ffc), 0xffffffff);
                assert.equal(memory.lwu(work), 1);
                const library = load(exporter, true);
                assert.equal(initialize(importer, work), 0x4d);
                assert.equal(draw(importer, work), 0x59);
                assert.equal(memory.lwu(work), 1);
                unload(library);
                assert.equal(draw(importer, work), 0x22ae9ef6);
                unload(imports);

                const otherLibrary = load(exporter, true);
                load(importer, false);
                assert.equal(draw(importer, work), 0x59);
                unload(otherLibrary);
                assert.equal(draw(importer, work), 0xe7e1faee);
            } finally {
                emulator.stop();
            }
        });
    }

    it('registers the unimplemented catalog by exact library and NID', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const manager = emulator.context.moduleManager;
            for (const [library, entries] of unimplementedHle) {
                const wrapper = manager.getByName(library);
                for (const [nid, name] of entries) {
                    const fn = wrapper.getByNid(nid);
                    assert.ok(fn?.unimplemented, `${library}/${nid.toString(16)} ${name}`);
                    assert.equal(fn.nid, nid);
                    assert.equal(fn.nativeCall(), SceKernelErrors.ERROR_KERNEL_LIBRARY_IS_NOT_LINKED);
                }
            }
            for (const library of ['sceLibFttt', 'sceFont']) {
                const fontSize = manager.getByName(library).getByNid(0x2F67356A);
                assert.equal(fontSize?.name, 'sceFontCalcMemorySize');
                assert.ok(!fontSize?.unimplemented);
            }
            const utility = manager.getByName('sceUtility');
            assert.ok(utility.getByNid(0x2995D020).unimplemented);
            assert.ok(!utility.getByNid(0x7853182D).unimplemented);
            assert.ok(!utility.getByNid(0xC492F751).unimplemented);
            assert.ok(!manager.getByName('sceCcc').getByNid(0x00D1378F).unimplemented);
        } finally {
            emulator.stop();
        }
    });

    for (const [backend, library, nid, display] of [
        ['javascript', 'guesttest', 0x51e3902d, 'guesttest\n0x51E3902D'],
        ['javascript', 'sceGameUpdate', 0xcbe69fb3, ''],
        ['interpreter', 'sceGameUpdate', 0xcbe69fb3, ''],
        ['wasm', 'sceGameUpdate', 0xcbe69fb3, ''],
    ] as const) it(`relinks ${library} imports after load, unload and save-state restore on ${backend}`, async () => {
        const emulator = new Emulator();
        emulator.cpuConfig.backend = backend;
        const messages: string[] = [];
        emulator.showSystemMessage = message => { messages.push(message); return undefined; };
        emulator.start();
        try {
            const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Module link test', 0x08810000, 0x20);
            const {call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
            const descriptor = (id: number) => call('LoadCoreForKernel', 0xCCE4A157, id);
            const load = (address: number, exports: boolean) => {
                const image = guestImage(address);
                image.sliceFrom(0x180).writeStringz(library);
                if (exports) {
                    image.sliceFrom(0x124).writeUInt32(address + 0x40).writeUInt32(address + 0x40 + ElfPspModuleExport.struct.length);
                    ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
                        nameOffset: address + 0x80, entrySize: 4, functionCount: 1, exports: address + 0xa0,
                    }));
                    image.sliceFrom(0x1a0).writeUInt32(nid).writeUInt32(address + 0xe0);
                    image.sliceFrom(0x1e0).writeUInt32(0x03e00008).writeUInt32(0x2402002a);
                } else {
                    image.sliceFrom(0x12c).writeUInt32(address + 0x40).writeUInt32(address + 0x40 + ElfPspModuleImport.struct.length);
                    ElfPspModuleImport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleImport(), {
                        nameOffset: address + 0x80, entrySize: 5, functionCount: 1, nidAddress: address + 0xa0, callAddress: address + 0xe0,
                    }));
                    image.sliceFrom(0x1a0).writeUInt32(nid);
                }
                return new PspElfLoader(memory, memoryManager, moduleManager, thread.state.syscallManager).load(image.sliceFrom(0));
            };
            const importer = 0x08860000;
            const exporter = 0x08880000;
            const stub = importer + 0xe0;
            const importerId = load(importer, false);
            emulator.context.symbolLookup = moduleManager.getGuestModule(importerId)!;
            const importerDescriptor = descriptor(importerId);
            assert.ok(importerDescriptor >= 0x88000000);
            assert.equal(memory.lwu(importerDescriptor), 0);
            assert.equal(memory.readUInt32(stub), 0x03e00008);
            const fallback = memory.readUInt32(stub + 4);
            assert.equal(fallback & 0x3f, 12);
            const invoke = () => thread.state.preserveRegisters(() => {
                thread.state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                thread.state.setGPR(4, 0);
                thread.state.setPC(stub);
                CpuExecutor.executeAtPC(thread.state);
                return thread.state.V0 >>> 0;
            });
            const checkFallback = () => {
                if (display) {
                    assert.equal(invoke(), SceKernelErrors.ERROR_KERNEL_LIBRARY_IS_NOT_LINKED);
                    assert.equal(invoke(), SceKernelErrors.ERROR_KERNEL_LIBRARY_IS_NOT_LINKED);
                    assert.equal(messages.length, 1);
                    assert.ok(messages[0].includes(display));
                } else {
                    assert.equal(invoke(), 0);
                    assert.equal(invoke(), 0x80560002);
                    assert.equal(messages.length, 0);
                }
            };
            assert.equal(messages.length, 0);
            await emulator.saveState(1);

            const module = load(exporter, true);
            const exporterDescriptor = descriptor(module);
            assert.ok(exporterDescriptor >= 0x88000000);
            assert.equal(memory.lwu(importerDescriptor), exporterDescriptor);
            assert.equal(memory.readUInt32(stub) >>> 26, 2);
            assert.equal((memory.readUInt32(stub) & 0x03ffffff) << 2, exporter + 0xe0);
            assert.equal(memory.readUInt32(stub + 4), 0);
            assert.equal(invoke(), 42);
            await emulator.saveState(2);

            // Return to the unlinked state while the exporter is still live.
            await emulator.loadState(1);
            assert.equal(descriptor(importerId), importerDescriptor);
            assert.equal(descriptor(module), 0);
            assert.equal(memory.lwu(importerDescriptor), 0);
            assert.equal(memory.readUInt32(stub + 4), fallback);
            checkFallback();
            assert.equal(load(exporter, true), module);
            assert.equal(memory.readUInt32(stub) >>> 26, 2);
            moduleManager.unregisterGuestModule(module);
            assert.equal(memory.readUInt32(stub + 4), fallback);

            // Restore the linked state after unload, then unload again.
            await emulator.loadState(2);
            assert.equal(descriptor(module), exporterDescriptor);
            assert.equal(memory.lwu(importerDescriptor), exporterDescriptor);
            assert.equal(memory.readUInt32(stub) >>> 26, 2);
            moduleManager.unregisterGuestModule(module);
            assert.equal(memory.lwu(importerDescriptor), 0);
            assert.equal(memory.readUInt32(stub), 0x03e00008);
            assert.equal(memory.readUInt32(stub + 4), fallback);
            checkFallback();
            load(exporter + 0x1000, true);
            assert.equal((memory.readUInt32(stub) & 0x03ffffff) << 2, exporter + 0x10e0);
        } finally {
            emulator.stop();
        }
    });

    function variableImporter(address: number) {
        const image = guestImage(address);
        image.sliceFrom(0x12c).writeUInt32(address + 0x40).writeUInt32(address + 0x58);
        ElfPspModuleImport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleImport(), {
            nameOffset: address + 0x80, entrySize: 6, variableCount: 1,
        }));
        image.sliceFrom(0x154).writeUInt32(address + 0xa0);
        image.sliceFrom(0x1a0).writeUInt32(address + 0xa8).writeUInt32(0x51e3902d);
        const refs = image.sliceFrom(0x1a8);
        for (const [type, offset] of [[ElfRelocType.MipsHi16, 0xc0], [ElfRelocType.MipsHi16, 0xc4],
            [ElfRelocType.MipsLo16, 0xc8], [ElfRelocType.Mips32, 0xcc]]) {
            refs.writeUInt32((type << 26) | ((address + offset) >>> 2));
        }
        image.sliceFrom(0x1c0).writeUInt32(0x3c020000).writeUInt32(0x3c030001).writeUInt32(0x8c51fff0).writeUInt32(12);
        return image;
    }

    it('relocates PRX variable references in either load order and across save states', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Variable link test', 0x08810000, 0x20);
            const load = (image: Stream) => new PspElfLoader(memory, memoryManager, moduleManager, thread.state.syscallManager)
                .load(image.sliceFrom(0));
            const provide = (address: number, extended: boolean) => {
                const image = guestImage(address);
                image.sliceFrom(0x124).writeUInt32(address + 0x40).writeUInt32(address + (extended ? 0x54 : 0x50));
                ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
                    nameOffset: address + 0x80, entrySize: extended ? 5 : 4, functionCount: extended ? 1 : 0,
                    variableCount: extended ? 0 : 1, exports: address + 0xa0,
                }));
                const table = image.sliceFrom(0x1a0);
                if (extended) {
                    image.sliceFrom(0x150).writeUInt16(1);
                    table.writeUInt32(0xabcd1234).writeUInt32(0x51e3902d).writeUInt32(address + 0xd0);
                } else {
                    table.writeUInt32(0x51e3902d);
                }
                table.writeUInt32(address + 0xe0);
                return load(image);
            };
            const base = 0x08860000;
            emulator.context.symbolLookup = moduleManager.getGuestModule(load(variableImporter(base)))!;
            await emulator.saveState(1);
            const id = provide(0x08888000, true);
            assert.equal(memory.readUInt32(base + 0xc0), 0x3c020889);
            assert.equal(memory.readUInt32(base + 0xc4), 0x3c03088a);
            assert.equal(memory.readUInt32(base + 0xc8), 0x8c5180d0);
            assert.equal(memory.readUInt32(base + 0xcc), 0x088880ec);
            assert.equal(moduleManager.findGuestFunction('guesttest', 0xabcd1234), 0x088880d0);
            assert.equal(moduleManager.findGuestFunction('guesttest', 0x51e3902d), undefined);
            await emulator.saveState(2);
            await emulator.loadState(1);
            provide(0x08888000, true);
            assert.equal(memory.readUInt32(base + 0xcc), 0x088880ec);
            moduleManager.unregisterGuestModule(id);
            await emulator.loadState(2);
            moduleManager.unregisterGuestModule(id);
            assert.equal(memory.readUInt32(base + 0xc0), 0x3c020000);
            assert.equal(memory.readUInt32(base + 0xc8), 0x8c51fff0);
            assert.equal(memory.readUInt32(base + 0xcc), 12);
            const second = provide(0x08897f20, false);
            load(variableImporter(base + 0x1000));
            // The -16 addend keeps the signed low half just below the carry boundary.
            assert.equal(memory.readUInt32(base + 0xc0), 0x3c020889);
            assert.equal(memory.readUInt32(base + 0xc8), 0x8c517ff0);
            assert.equal(memory.readUInt32(base + 0x10cc), 0x0889800c);
            memory.writeInt32(base + 0xcc, 0x1234);
            moduleManager.unregisterGuestModule(second);
            assert.equal(memory.readUInt32(base + 0xcc), 0x1234);
            assert.equal(memory.readUInt32(base + 0x10cc), 12);
        } finally {
            emulator.stop();
        }
    });

    it('rejects unterminated and out-of-module PRX variable references before patching memory', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, memoryManager, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Variable validation test', 0x08810000, 0x20);
            const base = 0x08860000;
            for (const target of [base + 0xc0, base + 0x100]) {
                const image = variableImporter(base);
                image.sliceFrom(0x1a0).writeUInt32(base + 0xfc);
                image.sliceFrom(0x1fc).writeUInt32((ElfRelocType.Mips32 << 26) | (target >>> 2));
                const loader = new PspElfLoader(memory, memoryManager, moduleManager, thread.state.syscallManager);
                const error = await assert.catchExceptionAsync(() => loader.load(image.sliceFrom(0)));
                assert.ok(error.message.includes('PSP variable'));
            }
        } finally {
            emulator.stop();
        }
    });

    it('persists a guest module loaded after the save-state bindings were created', () => {
        const newRuntime = () => {
            const memory = getMemoryInstance();
            const context = new EmulatorContext();
            const memoryManager = new MemoryManager();
            const moduleManager = new ModuleManager(context);
            const syscallManager = new SyscallManager(context);
            registerModulesAndSyscalls(syscallManager, moduleManager);
            const root = {module: null as PspElfLoader | null, memoryManager};
            const bindings = new StateBindings(root, {memory, moduleManager, syscallManager});
            const load = () => {
                const module = new PspElfLoader(memory, memoryManager, moduleManager, syscallManager);
                module.load(stream.sliceFrom(0));
                return module;
            };
            return {root, bindings, load};
        };
        const source = newRuntime();
        const module = source.root.module = source.load();
        const data = encodeState(source.root, source.bindings, 'module', 0, false);

        const restored = newRuntime();
        decodeState(data, restored.bindings, 'module').restore();
        assert.ok(restored.root.module instanceof PspElfLoader);
        assert.equal(restored.root.module!.getLifecycleEntry(true), module.getLifecycleEntry(true));
        assert.equal(restored.root.module!.textSize, module.textSize);
    });

    it('boots a fixed ELF with a zero entry at its exported module_start', async () => {
        // The first segment starts 64 bytes above the root argument block.
        const address = 0x08804040;
        const image = guestImage(address);
        image.sliceFrom(24).writeUInt32(0);
        image.sliceFrom(0x124).writeUInt32(address + 0x40).writeUInt32(address + 0x50);
        ElfPspModuleExport.struct.write(image.sliceFrom(0x140), Object.assign(new ElfPspModuleExport(), {
            flags: 0x8000, entrySize: 4, functionCount: 1, exports: address + 0xa0,
        }));
        image.sliceFrom(0x1a0).writeUInt32(ElfPspModuleNids.MODULE_START).writeUInt32(address + 0xe0);
        image.sliceFrom(0x1e0).writeUInt32(0x1000ffff);
        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(image.toArrayBuffer()), 'fixed.elf');
            const thread = emulator.context.threadManager.threads.elements.find(thread => thread.name === 'main');
            assert.equal(thread?.entryPoint, address + 0xe0);
            assert.equal(emulator.context.memory.readUInt32(address + 0xe0), 0x1000ffff);
        } finally {
            emulator.stop();
        }
    });

    it('uses the executable startup thread stack size when booting', async () => {
        const address = 0x08810000;
        const entry = address + 0x40;
        const exports = address + 0x50;
        const exportTable = address + 0x60;
        const threadParameters = address + 0x70;
        const image = Stream.fromSize(0x180);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Executable).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(entry)
            .writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(1);
        image.position = ElfHeader.struct.length;
        ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
            type: ElfProgramHeaderType.Load, offset: 0x100, virtualAddress: address, psysicalAddress: 0x100,
            fileSize: 0x80, memorySize: 0x80,
        }));
        image.sliceFrom(0x124).writeUInt32(exports).writeUInt32(exports + ElfPspModuleExport.struct.length);
        image.sliceFrom(0x140).writeUInt32(0x1000ffff); // Branch to self while the test inspects the startup thread.
        ElfPspModuleExport.struct.write(image.sliceFrom(0x150), Object.assign(new ElfPspModuleExport(), {
            flags: 0x8000, entrySize: 4, variableCount: 1, exports: exportTable,
        }));
        image.sliceFrom(0x160).writeUInt32(ElfPspModuleNids.MODULE_START_THREAD_PARAMETER).writeUInt32(threadParameters);
        image.sliceFrom(0x170).writeUInt32(3).writeUInt32(0).writeUInt32(0x400).writeUInt32(0);

        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(image.toArrayBuffer()), 'startup.elf');
            const thread = emulator.context.threadManager.threads.elements.find(thread => thread.name === 'main');
            assert.equal(thread?.stackPartition.size, 0x400);
        } finally {
            emulator.stop();
        }
    });

    it('links function imports in a table with mixed five- and six-word entries', () => {
        const address = 0x08810000;
        const image = Stream.fromSize(0x240);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Executable).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(address)
            .writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(1);
        image.position = ElfHeader.struct.length;
        ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
            type: ElfProgramHeaderType.Load, offset: 0x100, virtualAddress: address, psysicalAddress: 0x100,
            fileSize: 0x140, memorySize: 0x140,
        }));
        const imports = 0x40;
        image.sliceFrom(0x12c).writeUInt32(address + imports).writeUInt32(address + imports + (5 + 6 + 5) * 4);
        let entry = imports;
        const libraries = [
            {name: 'sceDisplay', nid: 0x0E20F177, fn: 'sceDisplaySetMode', words: 5},
            {name: 'sceCtrl', nid: 0x3A622550, fn: 'sceCtrlPeekBufferPositive', words: 6},
            {name: 'sceDisplay', nid: 0xEEDA2E54, fn: 'sceDisplayGetFrameBuf', words: 5},
        ];
        for (const [index, library] of libraries.entries()) {
            const name = 0x90 + index * 0x18;
            const nid = 0xe0 + index * 4;
            const stub = 0xf0 + index * 8;
            image.sliceFrom(0x100 + name).writeStringz(library.name);
            image.sliceFrom(0x100 + nid).writeUInt32(library.nid);
            ElfPspModuleImport.struct.write(image.sliceFrom(0x100 + entry), Object.assign(new ElfPspModuleImport(), {
                nameOffset: address + name, entrySize: library.words, functionCount: 1,
                nidAddress: address + nid, callAddress: address + stub,
            }));
            if (library.words === 6) image.sliceFrom(0x100 + entry + 20).writeUInt32(address + 0x120);
            entry += library.words * 4;
        }

        const memory = getMemoryInstance();
        const context = new EmulatorContext();
        const modules = new ModuleManager(context);
        const syscalls = new SyscallManager(context);
        registerModulesAndSyscalls(syscalls, modules);
        const loader = new PspElfLoader(memory, new MemoryManager(), modules, syscalls);
        loader.load(image.sliceFrom(0));
        try {
            for (const [index, library] of libraries.entries()) {
                const stub = address + 0xf0 + index * 8;
                assert.equal(memory.readUInt32(stub), 0x03e00008);
                const instruction = memory.readUInt32(stub + 4);
                assert.equal(instruction & 0x3f, 0x0c);
                assert.equal(syscalls.getName((instruction >>> 6) & 0xfffff), library.fn);
            }
        } finally {
            loader.release();
        }
    });

    it('only reports unsupported SHT_REL when the target needs runtime relocation', () => {
        for (const [type, flags, expectedErrors] of [
            [ElfType.Executable, ElfSectionHeaderFlags.Allocate, 0],
            [ElfType.Prx, ElfSectionHeaderFlags.None, 0],
            [ElfType.Prx, ElfSectionHeaderFlags.Allocate, 1],
        ]) {
            const address = type === ElfType.Executable ? 0x08810000 : 0;
            const image = Stream.fromSize(0x200);
            image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
            image.position = 16;
            image.writeUInt16(type).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(address + 0x40)
                .writeUInt32(ElfHeader.struct.length).writeUInt32(0x180).writeUInt32(0)
                .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(1)
                .writeUInt16(ElfSectionHeader.struct.length).writeUInt16(3).writeUInt16(0);
            ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), {
                type: ElfProgramHeaderType.Load, offset: 0x100, virtualAddress: address, psysicalAddress: 0x100,
                fileSize: 0x44, memorySize: 0x44,
            }));
            image.sliceFrom(0x140).writeUInt32(address + 0x20);
            image.sliceFrom(0x150).writeUInt32(address + 0x40).writeUInt32(ElfRelocType.Mips32);
            const sections = image.sliceFrom(0x180);
            ElfSectionHeader.struct.write(sections, new ElfSectionHeader());
            ElfSectionHeader.struct.write(sections, Object.assign(new ElfSectionHeader(), {
                type: ElfSectionHeaderType.ProgramBits, flags, address: address + 0x40, offset: 0x140, size: 4,
            }));
            ElfSectionHeader.struct.write(sections, Object.assign(new ElfSectionHeader(), {
                type: ElfSectionHeaderType.Relocation, info: 1, offset: 0x150, size: 8,
            }));
            const memory = getMemoryInstance();
            const context = new EmulatorContext();
            const loader = new PspElfLoader(memory, new MemoryManager(), new ModuleManager(context), new SyscallManager(context));
            const errors: string[] = [];
            Object_definePropertyTemporarilly(console, 'error', {configurable: true, value: (...args: unknown[]) => errors.push(args.join(' '))},
                () => loader.load(image.sliceFrom(0)));
            try {
                assert.equal(memory.readUInt32(loader.baseAddress + address + 0x40), address + 0x20);
                assert.equal(errors.length, expectedErrors, errors.join('\n'));
            } finally {
                loader.release();
            }
        }
    });

    it('applies uncompressed PRX relocations once when present in segments, sections, or both', () => {
        const image = Stream.fromSize(0x230);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Prx).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(0x40)
            .writeUInt32(ElfHeader.struct.length).writeUInt32(0x1d0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(3)
            .writeUInt16(ElfSectionHeader.struct.length).writeUInt16(0).writeUInt16(0);
        const headers = [
            {type: ElfProgramHeaderType.Load, offset: 0x100, psysicalAddress: 0x100, fileSize: 0x60, memorySize: 0x60},
            {type: ElfProgramHeaderType.Load, offset: 0x170, virtualAddress: 0x8000, fileSize: 4, memorySize: 4},
            {type: ElfProgramHeaderType.Reloc1, offset: 0x180, fileSize: 32},
        ];
        for (const header of headers) ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), header));
        image.sliceFrom(0x140).writeUInt32(16).writeUInt32(0x3c080000).writeUInt32(0x2508fff0).writeUInt32(0x08000004);
        const relocations = image.sliceFrom(0x180);
        for (const [index, type] of [ElfRelocType.Mips32, ElfRelocType.MipsHi16, ElfRelocType.MipsLo16, ElfRelocType.Mips26].entries()) {
            relocations.writeUInt32(0x40 + index * 4).writeUInt32(0x10000 | type);
        }
        ElfSectionHeader.struct.write(image.sliceFrom(0x1d0), new ElfSectionHeader());
        ElfSectionHeader.struct.write(image.sliceFrom(0x1d0 + ElfSectionHeader.struct.length), Object.assign(new ElfSectionHeader(), {
            type: ElfSectionHeaderType.PrxRelocation, offset: 0x180, size: 32,
        }));

        for (const [segmentType, sectionCount] of [
            [ElfProgramHeaderType.Reloc1, 0],
            [ElfProgramHeaderType.Reloc1, 2],
            [ElfProgramHeaderType.NoLoad, 2],
        ]) {
            image.sliceFrom(48).writeUInt16(sectionCount);
            image.sliceFrom(ElfHeader.struct.length + 2 * ElfProgramHeader.struct.length).writeUInt32(segmentType);
            const memory = getMemoryInstance();
            const context = new EmulatorContext();
            const loader = new PspElfLoader(memory, new MemoryManager(), new ModuleManager(context), new SyscallManager(context));
            loader.load(image.sliceFrom(0));
            try {
                const address = loader.baseAddress + 0x40;
                const target = loader.baseAddress + 0x8000;
                assert.equal(memory.readUInt32(address), target + 16);
                assert.equal(memory.readUInt32(address + 4), 0x3c080000 | ((target - 16 + 0x8000) >>> 16));
                assert.equal(memory.readUInt32(address + 8), 0x25080000 | ((target - 16) & 0xffff));
                assert.equal(memory.readUInt32(address + 12), 0x08000000 | ((target >>> 2) + 4));
            } finally {
                loader.release();
            }
        }
    });

    it('loads packed PRX relocations against another segment', () => {
        const image = Stream.fromSize(0x200);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Prx).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(0x40)
            .writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(3);
        image.position = ElfHeader.struct.length;
        // The flag table describes the offset encodings. The type table maps command indexes to relocations.
        const commands = Stream.fromSize(0x30);
        commands.writeBytes(Uint8Array.of(0, 0, 3, 3, 5, 0, 1, 0x11, 9, 6, 2, 4, 5, 7, 0));
        commands.writeUInt16(0x401).writeUInt16(0x1a).writeUInt16(0x22b).writeInt16(-16);
        commands.writeUInt16(0x22c).writeUInt16(0x23a).writeUInt16(0x24a);
        const headers = [
            {type: ElfProgramHeaderType.Load, offset: 0x100, psysicalAddress: 0x100, fileSize: 0x60, memorySize: 0x60},
            {type: ElfProgramHeaderType.Load, offset: 0x170, virtualAddress: 0x8000, fileSize: 4, memorySize: 4},
            {type: ElfProgramHeaderType.Reloc2, offset: 0x180, fileSize: commands.position},
        ];
        for (const program of headers) ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), program));
        image.sliceFrom(0x140).writeUInt32(16).writeUInt32(0x3c080000).writeUInt32(0x3c090000)
            .writeUInt32(0x2508fff0).writeUInt32(0x08000004);
        image.sliceFrom(0x180).writeStream(commands.sliceWithLength(0, commands.position));

        const memory = getMemoryInstance();
        const context = new EmulatorContext();
        const loader = new PspElfLoader(memory, new MemoryManager(), new ModuleManager(context), new SyscallManager(context));
        loader.load(image.sliceFrom(0));
        const address = loader.baseAddress + 0x40;
        const target = loader.baseAddress + 0x8000;
        assert.equal(memory.readUInt32(address), target + 16);
        assert.equal(memory.readUInt32(address + 4), 0x3c080000 | ((target + 0x7ff0) >>> 16));
        assert.equal(memory.readUInt32(address + 8), 0x3c090000 | ((target + 0x7ff0) >>> 16));
        assert.equal(memory.readUInt32(address + 12), 0x25080000 | ((target - 16) & 0xffff));
        assert.equal(memory.readUInt32(address + 16), 0x0c000000 | ((target >>> 2) + 4));
    });
});
