import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync, waitAsync} from '../../src/global/async';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {Uri} from '../../src/hle/manager/file';
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {MemoryVfs} from '../../src/hle/vfs/vfs_memory';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel LoadExec', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        const launches = [
            {source: 'a VSH file', apiType: 0x120, oldBoot: 0x20, boot: 0x20},
            {source: 'a Memory Stick launch', apiType: 0x141, oldBoot: 0x40, boot: 0x40},
            {source: 'disc emulation', apiType: 0x123, oldBoot: 0x20, boot: 0x40},
            {source: 'guest memory', apiType: 0x130, oldBoot: 0x30, boot: 0x30},
            {source: 'SystemCtrl', apiType: 0x152, oldBoot: 0x50, boot: 0x50},
            {source: 'SystemCtrl in updater mode', apiType: 0x151, oldBoot: 0x50, boot: 0x50, applicationType: 0x110},
            {source: 'SystemCtrl in application mode', apiType: 0x143, oldBoot: 0x40, boot: 0x40, applicationType: 0x400},
            {source: 'SystemCtrl in POPS mode', apiType: 0x144, oldBoot: 0x40, boot: 0x40, applicationType: 0x300},
            {source: 'a user executable', apiType: 0x110, oldBoot: 0x20, boot: 0x20},
        ];
        for (const {source, apiType, oldBoot, boot, applicationType = 0x200} of launches) it(`replaces the runtime from ${source} on the ${backend}`, async () => {
            const executable = await downloadFileAsync('data/pspautotests-disabled/tests/modules/loadexec/simple.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            emulator.setHeadphoneConnection(true);
            const context = emulator.context;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const disc = new MemoryVfs();
                disc.addFile('/simple.prx', executable);
                context.fileManager.mount('disc0', disc);
                const user = source === 'a user executable';
                const thread = context.threadManager.create('Launcher', 0, 0x20, 0x2000, user ? 0 : PspThreadAttributes.Kernel);
                const {memory, call, modules} = syscallFixture(interpreted, context, thread.state);
                const path = 0x08830000, parameters = path + 64, argumentsAddress = parameters + 64;
                memory.getPointerStream(argumentsAddress)!.writeStringz('test argument');
                memory.getPointerStream(parameters)!.writeUInt32(48).writeUInt32(14).writeUInt32(argumentsAddress);
                const invoke = async (library: string, nid: number, ...args: number[]) => {
                    call(library, nid, ...args);
                    const wait = thread.waitingPromise;
                    if (wait) await new Promise((resolve, reject) => wait.thenFast(resolve, reject));
                    return thread.state.V0 >>> 0;
                };
                const exec = (nid: number, ...args: number[]) => invoke('LoadExecForKernel', nid, ...args);
                const image = 0x08900000;
                let launch: () => Promise<number>;
                if (source === 'guest memory') {
                    const nid = 0xBEF585EC;
                    assert.equal(await exec(nid, 0, image, parameters), SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE);
                    assert.equal(await exec(nid, executable.byteLength, 0, parameters), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                    memory.memset(image, 0xcc, 32);
                    assert.equal(await exec(nid, 32, image, parameters), SceKernelErrors.ERROR_KERNEL_ILLEGAL_OBJECT_FORMAT);
                    assert.equal(emulator.context, context);
                    assert.equal(modules.getByName('LoadExecForUser').getByNid(nid), undefined);
                    context.fileManager.host0Directory = new Uri('disc0:/keep');
                    memory.writeBytes(image, executable);
                    launch = () => exec(nid, executable.byteLength, image, parameters);
                } else if (source.startsWith('SystemCtrl')) {
                    memory.getPointerStream(path)!.writeStringz('disc0:/missing.prx');
                    for (const nid of [0xABA7F1B0, 0xAF22D576]) {
                        assert.equal(await invoke('SystemCtrlForKernel', nid, path, parameters), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
                    }
                    const nid = 0x2D10FB28;
                    assert.equal(await invoke('SystemCtrlForKernel', nid, apiType, path, parameters), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
                    assert.equal(await invoke('SystemCtrlForUser', nid, apiType, 0, parameters), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                    assert.equal(emulator.context, context);
                    memory.getPointerStream(path)!.writeStringz('disc0:/simple.prx');
                    launch = () => invoke('SystemCtrlForUser', nid, apiType, path, parameters);
                } else if (source === 'a VSH file') {
                    memory.getPointerStream(path)!.writeStringz('disc0:/missing.prx');
                    for (const nid of [0x28D0D249, 0xD940C83C, 0xF9CFCF2F]) {
                        assert.equal(await exec(nid, path, parameters), SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE);
                        assert.equal(emulator.context, context);
                        assert.equal(modules.getByName('LoadExecForUser').getByNid(nid), undefined);
                    }
                    memory.sw(parameters + 8, 0);
                    assert.equal(await exec(0xD8320A28, path, parameters), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                    memory.getPointerStream(path)!.writeStringz('disc0:/simple.prx');
                    launch = () => exec(0xD8320A28, path, parameters);
                } else {
                    memory.getPointerStream(path)!.writeStringz('disc0:/simple.prx');
                    launch = user ? () => invoke('LoadExecForUser', 0xBD2F1094, path, parameters)
                        : () => exec(source === 'disc emulation' ? 0xF9CFCF2F : 0xD940C83C, path, parameters);
                }
                memory.sw(parameters + 8, user ? argumentsAddress : argumentsAddress | 0x80000000);
                const output: string[] = [];
                context.onStdout.add(value => output.push(value));
                let argument = '';
                let fileName: string | null | undefined;
                let bootValues: number[] | undefined;
                emulator.onStateSlotsChanged = () => {
                    const started = emulator.context.threadManager.threads.elements.find(candidate => candidate.name === 'main');
                    if (started && started.state.getGPR(4) === 14) {
                        argument = emulator.memory.getPointerStream(started.state.getGPR(5), 14)!.readString(14);
                        const {call, memory} = syscallFixture(interpreted, emulator.context);
                        const init = (nid: number) => call('InitForKernel', nid);
                        const file = init(0xA6E71B93);
                        fileName = file ? memory.readStringz(file) : '';
                        assert.equal(init(0xA6E71B93), file);
                        bootValues = [init(0x7A2333AD), init(0x27932388), init(0x9D33A110), init(0xEE67E450), init(0x977A0F90),
                            init(0x7233B5BC)];
                    }
                };
                await launch();
                assert.ok(emulator.context !== context);
                if (source === 'guest memory') {
                    assert.equal(emulator.context.gameId, 'SIMPLE');
                    assert.equal(emulator.context.executablePath, 'ms0:/PSP/GAME/virtual/EBOOT.ELF');
                    assert.equal(emulator.context.fileManager.host0Directory?.path, 'disc0:/keep');
                } else {
                    assert.equal(emulator.context.executablePath, 'disc0:/simple.prx');
                }
                assert.equal(argument, 'test argument\0');
                assert.equal(fileName, source === 'guest memory' ? '' : 'disc0:/simple.prx');
                assert.equal(bootValues?.join(','), [apiType, oldBoot, boot, boot, boot, applicationType].join(','));
                for (let step = 0; step < 100 && !output.join('').includes('Hello world!'); step++) await waitAsync(10);
                assert.equal(output.join('').trim(), 'Hello world!');
                const afterBoot = syscallFixture(interpreted, emulator.context);
                assert.equal(afterBoot.call('InitForKernel', 0xA6E71B93), 0);
                assert.equal(afterBoot.call('InitForKernel', 0x7A2333AD), apiType);
                assert.equal(afterBoot.call('InitForKernel', 0x7233B5BC), applicationType);
                assert.equal(afterBoot.call('sceHprm', 0x7E69EDA4), 1);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`exits through a VSH kernel alias on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const thread = context.threadManager.create('VSH exit', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const {call, modules} = syscallFixture(interpreted, context, thread.state);
                const kernel = modules.getByName('LoadExecForKernel');
                for (const nid of [0x08F7166C, 0xA3D5E142, 0x6D302D3D, 0xC3474C2A, 0xFCD765C9, 0x29413885, 0x9C9BB2D8, 0x63D88393]) {
                    assert.ok(kernel.getByNid(nid));
                }
                assert.ok(kernel.getByNid(0x4AC57943) === modules.getByName('LoadExecForUser').getByNid(0x4AC57943));
                call('LoadExecForKernel', 0xFCD765C9, 0);
                assert.equal(await context.threadManager.waitExitGameAsync(), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
