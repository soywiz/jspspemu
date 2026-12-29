import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import type {CpuBackend} from '../../src/core/cpu/cpu_core';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {ElfLoader} from '../../src/format/elf';
import {Iso} from '../../src/format/iso';
import {Psf} from '../../src/format/psf';
import {downloadFileAsync} from '../../src/global/async';
import {MemoryAsyncStream, Stream} from '../../src/global/stream';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

function makePbp(executable: ArrayBuffer, sfo: ArrayBuffer) {
    const dataStart = 40 + sfo.byteLength;
    const pbp = Stream.fromSize(dataStart + executable.byteLength);
    pbp.writeUInt32(0x50425000).writeUInt32(0x10000).writeUInt32(40);
    for (let section = 1; section <= 6; section++) pbp.writeUInt32(dataStart);
    pbp.writeUInt32(pbp.length);
    pbp.writeBytes(new Uint8Array(sfo));
    pbp.writeBytes(new Uint8Array(executable));
    return pbp.toArrayBuffer();
}

describe('PSP boot chunks', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const satisfies readonly CpuBackend[]) {
        it(`reports the USB/WLAN boot source to a received game on ${backend}`, async () => {
            const executable = await downloadFileAsync('data/pspautotests-disabled/tests/modules/loadexec/simple.prx');
            const sfo = Psf.encode({TITLE: {value: 'Shared boot test'}, CATEGORY: {value: 'WG'}});
            const file = makePbp(executable, sfo);
            const room = {product: '00000000544553543030303031', network: {group: 'TEST', channel: 1, bssid: Uint8Array.of(2, 1, 2, 3, 4, 5)}};
            const legacyHost = {mac: Uint8Array.of(2, 6, 7, 8, 9, 10), name: 'TEST'};
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            let resumeScheduler: (() => void) | undefined;
            emulator.onRuntimeStarted = () => { resumeScheduler = emulator.context.threadManager.pauseForSnapshot(); };
            try {
                for (const sharedGame of [{room, legacyHost}, {room}, {}, undefined]) {
                    await emulator.loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(file), 'shared.pbp', undefined, undefined, sharedGame);
                    const {context} = emulator;
                    const owner = context.threadManager.create('Shared boot test', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                    const {call} = syscallFixture(backend === 'interpreter', context, owner.state);
                    const init = (nid: number) => call('InitForKernel', nid);
                    assert.equal(init(0x7A2333AD), sharedGame ? 0x130 : 0x141);
                    assert.equal(init(0x27932388), sharedGame ? 0x30 : 0x40);
                    assert.equal(init(0x9D33A110), sharedGame ? 0x30 : 0x40);
                    assert.equal(init(0x7233B5BC), 0x200);
                    assert.equal(init(0xA6E71B93) === 0, !!sharedGame);
                    assert.equal(context.netManager.gameSharingRoom, sharedGame?.room);
                    const main = context.threadManager.threads.elements.find(thread => thread.name === 'main')!;
                    const argumentSize = main.state.getGPR(4), argumentAddress = main.state.getGPR(5);
                    const argumentsBytes = context.memory.readBytes(argumentAddress, argumentSize);
                    const bootPath = 'ms0:/PSP/GAME/virtual/EBOOT.PBP';
                    const strings = new TextDecoder().decode(argumentsBytes).split('\0');
                    const expected = sharedGame?.legacyHost ? [bootPath, '02:06:07:08:09:0a', 'TEST', ''] : [bootPath, ''];
                    assert.equal(strings.join('|'), expected.join('|'));
                    assert.equal(context.fileManager.cwd.path, 'ms0:/PSP/GAME/virtual');
                    emulator.stop();
                    resumeScheduler?.();
                }
            } finally {
                emulator.stop();
                resumeScheduler?.();
            }
        });

        it(`keeps the USB/WLAN user level in shared game threads on ${backend}`, async () => {
            const executable = await downloadFileAsync('data/pspautotests-disabled/tests/modules/loadexec/simple.prx');
            const elf = ElfLoader.fromStream(Stream.fromArrayBuffer(executable));
            const moduleInfo = elf.sectionHeadersByName['.rodata.sceModuleInfo'].offset;
            new DataView(executable).setUint16(moduleInfo, 0x0400, true);
            const sfo = Psf.encode({TITLE: {value: 'Shared user level test'}, CATEGORY: {value: 'WG'}});
            const file = makePbp(executable, sfo);
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            let resumeScheduler: (() => void) | undefined;
            emulator.onRuntimeStarted = () => { resumeScheduler = emulator.context.threadManager.pauseForSnapshot(); };
            try {
                for (const sharing of [{}, undefined]) {
                    await emulator.loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(file), 'shared.pbp', undefined, undefined, sharing);
                    const {context} = emulator;
                    const main = context.threadManager.threads.elements.find(thread => thread.name === 'main')!;
                    const fixture = syscallFixture(backend === 'interpreter', context, main.state);
                    const expected = sharing ? 5 : 4;
                    assert.equal(fixture.call('ThreadManForUser', 0xF6427665), expected);

                    const name = 0x08830000;
                    fixture.memory.getPointerStream(name, 32)!.writeStringz('Shared child');
                    const childId = fixture.call('ThreadManForUser', 0x446D8DE6, name, main.entryPoint, 0x20, 0x1000,
                        PspThreadAttributes.User, 0);
                    const child = context.threadManager.threadUids.get(childId);
                    assert.ok(!!child);
                    const childCall = syscallFixture(backend === 'interpreter', context, child!.state).call;
                    assert.equal(childCall('ThreadManForUser', 0xF6427665), expected);
                    assert.equal(childCall('ThreadManForUser', 0x85A2A5BF), 1);
                    emulator.stop();
                    resumeScheduler?.();
                }
            } finally {
                emulator.stop();
                resumeScheduler?.();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`classifies firmware boot API types through the guest import on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {call} = syscallFixture(interpreted, context);
            const init = (nid: number) => call('InitForKernel', nid);
            const applicationType = 0x7233B5BC;
            assert.equal(init(applicationType), 0x200);

            // A launch API can describe a different mode from the executable's device.
            context.executablePath = 'disc0:/PSP_GAME/SYSDIR/EBOOT.BIN';
            for (const [type, apiTypes] of [
                [0x100, [0x000, 0x117, 0x119, 0x161, 0x200, 0x210, 0x220, 0x300]],
                [0x110, [0x121, 0x140, 0x151]],
                [0x200, [0x110, 0x111, 0x112, 0x113, 0x114, 0x115, 0x116, 0x118, 0x120, 0x122, 0x123, 0x124, 0x125, 0x126,
                    0x130, 0x131, 0x132, 0x133, 0x141, 0x142, 0x145, 0x152, 0x153, 0x156, 0x160, 0x170, 0x171]],
                [0x300, [0x144, 0x155]],
                [0x400, [0x143, 0x154]],
            ] as const) {
                for (const apiType of apiTypes) {
                    context.loadExecApiType = apiType;
                    assert.equal(init(0x7A2333AD), apiType);
                    assert.equal(init(applicationType), type, `Application type for API 0x${apiType.toString(16)}`);
                }
            }
        });

        it(`classifies a frontend flash launch from its guest boot path on the ${backend}`, async () => {
            const executable = await downloadFileAsync('data/pspautotests-disabled/tests/modules/loadexec/simple.prx');
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            let resumeScheduler: (() => void) | undefined;
            emulator.onRuntimeStarted = () => { resumeScheduler = emulator.context.threadManager.pauseForSnapshot(); };
            try {
                await emulator.loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(executable), 'simple.prx', undefined,
                    'flash0:/vsh/module/simple.prx');
                const {call} = syscallFixture(interpreted, emulator.context);
                assert.equal(call('InitForKernel', 0x7A2333AD), 0);
                assert.equal(call('InitForKernel', 0x7233B5BC), 0x100);
            } finally {
                emulator.stop();
                resumeScheduler?.();
            }
        });

        it(`exposes the actual PBP and UMD boot metadata through guest imports on the ${backend}`, async () => {
            const executable = await downloadFileAsync('data/pspautotests-disabled/tests/modules/loadexec/simple.prx');
            const sfo = Psf.encode({TITLE: {value: 'Boot chunk test'}, CATEGORY: {value: 'MG'}, DISC_ID: {value: 'TEST00001'}});
            const oversizedSfo = Psf.encode({TITLE: {value: 'Oversized boot metadata', capacity: 0x300000}});
            const disc = await downloadFileAsync('data/samples/cube.iso');
            const image = await Iso.fromStreamAsync(MemoryAsyncStream.fromArrayBuffer(disc));
            const discParam = image.get('PSP_GAME/PARAM.SFO');
            const discSfo = await discParam.readChunkAsync(0, discParam.size);

            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.cpuConfig.emulateDataCache = true;
            let resumeScheduler: (() => void) | undefined;
            emulator.onRuntimeStarted = () => { resumeScheduler = emulator.context.threadManager.pauseForSnapshot(); };
            try {
                for (const [file, data, expected] of [
                    ['EBOOT.PBP', makePbp(executable, sfo), sfo], ['cube.iso', disc, discSfo],
                    ['oversized.pbp', makePbp(executable, oversizedSfo), undefined], ['simple.prx', executable, undefined],
                ] as const) {
                    emulator.stop();
                    resumeScheduler?.();
                    await emulator.loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(data), file);
                    const {context} = emulator;
                    const {threadManager} = context;
                    const owner = threadManager.create('InitForKernel test', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                    const {memory, call, state} = syscallFixture(interpreted, context, owner.state);
                    const init = (nid: number, ...args: number[]) => call('InitForKernel', nid, ...args);
                    assert.equal(init(0x7233B5BC), 0x200);
                    const blockHead = (id: number) => call('SysMemForKernel', 0x9D9A5BA1, id);
                    const get = 0x2C6E9FE9, register = 0x1D3256BA, release = 0xCE88E870, initSfo = 0xD83A9BD7;
                    const sizeOut = 0x08900000;
                    const vsh = init(get, 0), vshAddress = blockHead(vsh);
                    assert.ok(vsh > 0 && vsh < 0xffffffff && vshAddress !== 0);
                    assert.equal(memory.lwu(vshAddress), 256);
                    assert.equal(memory.lwu(vshAddress + 4), 32);
                    assert.equal(memory.lwu(vshAddress + 24), 0);
                    assert.equal(init(get, 15), 0xffffffff);
                    assert.equal(init(register, 15, vsh), vsh);
                    assert.equal(init(get, 15), vsh);
                    assert.equal(init(register, 15, -7), 0xfffffff9);
                    assert.equal(init(get, 15), 0xfffffff9);
                    assert.equal(init(release, 15), 0xffffffff);
                    assert.equal(init(get, 15), 0xffffffff);
                    assert.equal(blockHead(vsh), vshAddress);
                    for (const invalid of [-1, 16]) {
                        assert.equal(init(get, invalid), SceKernelErrors.ERROR_KERNEL_ILLEGAL_CHUNK_ID);
                        assert.equal(init(register, invalid, vsh), SceKernelErrors.ERROR_KERNEL_ILLEGAL_CHUNK_ID);
                        assert.equal(init(release, invalid), SceKernelErrors.ERROR_KERNEL_ILLEGAL_CHUNK_ID);
                    }

                    memory.sw(sizeOut, -1);
                    const address = init(initSfo, sizeOut);
                    assert.equal(memory.lwu(sizeOut), expected?.byteLength ?? 0);
                    assert.equal(init(initSfo, 0), address);
                    assert.equal(init(initSfo, sizeOut + 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                    if (!expected) {
                        if (file === 'oversized.pbp') assert.equal(context.gameTitle, 'Oversized boot metadata');
                        assert.equal(init(get, 4), 0xffffffff);
                        assert.equal(address, 0);
                        continue;
                    }
                    const block = init(get, 4);
                    assert.ok(block !== 0xffffffff && address !== 0);
                    assert.equal(address, blockHead(block));
                    const bytes = new Uint8Array(expected);
                    assert.ok(bytes.every((byte, offset) => memory.lbu(address + offset) === byte));
                    if (file === 'EBOOT.PBP') await emulator.saveState();
                    assert.equal(init(release, 4), 0xffffffff);
                    assert.equal(init(get, 4), 0xffffffff);
                    assert.equal(init(initSfo, sizeOut), address);
                    assert.equal(blockHead(block), address);
                    if (file === 'EBOOT.PBP') {
                        await emulator.loadState();
                        assert.equal(init(get, 4), block);
                        assert.equal(init(initSfo, sizeOut), address);
                    }

                    const callback = sizeOut + 0x100, handler = callback + 0x40, log = handler + 0x40;
                    new MipsAssembler().assembleToMemory(memory, callback, [
                        'addiu r8, r0, 0x100', 'bne r4, r8, done', 'addu r2, r0, r0',
                        'lw r8, 20(r6)', 'lw r9, 68(r8)', 'sw r9, 0(r28)', 'lw r9, 72(r8)', 'sw r9, 4(r28)',
                        'addiu r2, r0, -1', ':done', 'jr r31', 'nop',
                    ]);
                    state.GP = log;
                    memory.sw(handler, 0x40);
                    memory.sw(handler + 8, 0xff00);
                    memory.sw(handler + 12, callback);
                    assert.equal(call('sceSysEventForKernel', 0xCD9E4BB5, handler), 0);
                    assert.equal(call('scePower', 0xAC32C9CC), 0);
                    threadManager.clock.advanceMicroseconds(20_000);
                    while (threadManager.clock.runDue()) { }
                    assert.equal(memory.lwu(log), address);
                    assert.equal(memory.lwu(log + 4), expected.byteLength);
                }
            } finally {
                emulator.stop();
                resumeScheduler?.();
            }
        });
    }
});
