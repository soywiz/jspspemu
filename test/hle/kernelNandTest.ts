import {create, Memory} from '../../src/core/memory';
import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {PspControllerContributor, PspCtrlButtons} from '../../src/core/controller';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {Integer64} from '../../src/global/int64';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {NetManager} from '../../src/hle/manager/net';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP motherboard models', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reports both emulated PSP models through NAND driver imports on the ${backend}`, () => {
            for (const [ramSize, model, totalBlocks] of [
                [Memory.STANDARD_RAM_SIZE, 0, 2048],
                [Memory.STANDARD_RAM_SIZE * 2, 1, 4096],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, modules} = syscallFixture(interpreted, context);
                assert.equal(call('SysMemForKernel', 0x07C586A1), model);
                assert.equal(call('sceNand_driver', 0xCE9843E6), 512);
                assert.equal(call('sceNand_driver', 0xB07C41D4), 32);
                assert.equal(call('sceNand_driver', 0xC1376222), totalBlocks);
                assert.ok(modules.findByName('sceNand')?.getByNid(0xC1376222)?.unimplemented);
            }
        });

        it(`reports the motherboard revisions through hardware driver imports on the ${backend}`, () => {
            for (const [ramSize, tachyon, baryon, pommel] of [
                [Memory.STANDARD_RAM_SIZE, 0x00300000, 0x00040600, 0x103],
                [Memory.STANDARD_RAM_SIZE * 2, 0x00500000, 0x0022B200, 0x123],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, memory, modules} = syscallFixture(interpreted, context);
                const destination = 0x08830000;
                memory.sw(destination + 8, 0xAABBCCDD);
                assert.equal(call('sceSysreg_driver', 0xE2A5D1EE), tachyon);
                assert.equal(call('sceSyscon_driver', 0xFD5C58CB), baryon);
                assert.equal(call('sceSyscon_driver', 0x7EC5A957, destination), 0);
                assert.equal(call('sceSyscon_driver', 0xE7E87741, destination + 4), 0);
                assert.equal(memory.lwu(destination), baryon);
                assert.equal(memory.lwu(destination + 4), pommel);
                assert.equal(memory.lwu(destination + 8), 0xAABBCCDD);
                assert.equal(call('sceSyscon_driver', 0x7EC5A957, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(call('sceSyscon_driver', 0xE7E87741, destination + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.ok(modules.findByName('sceSyscon')?.getByNid(0x7EC5A957)?.unimplemented);
            }
        });

        it(`controls Memory Stick access independently of insertion through Syscon on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {config, threadManager} = emulator.context;
                const thread = threadManager.create('Memory Stick power', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const device = 0x08830000, path = device + 0x80, input = path + 0x80, output = input + 0x80;
                memory.getPointerStream(device)!.writeStringz('ms0:');
                memory.getPointerStream(path)!.writeStringz('ms0:/PSP');
                memory.sw(input, output);
                const control = [0x99BBB24C, 0x2749A528, 0xD55A725C, 0x583C0A71, 0xB54121CA,
                    0x8D31411B, 0x895E11F0, 0x3B4D7F65, 0x62EAAA17, 0x1088ABA8];
                const query = [0x628F2351, 0xA4DDA869, 0x238E2631, 0x51471088, 0x43597A77,
                    0x37CE5FEB, 0x0A39E600, 0x9141E498, 0x3A67BD9B, 0x7672103B];
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const io = (nid: number, ...args: number[]) => call('IoFileMgrForUser', nid, ...args);
                const inserted = () => {
                    assert.equal(io(0x54F5FB11, device, 0x02425823, 0, 0, output, 4), 0);
                    return memory.lwu(output);
                };
                const capacity = () => io(0x54F5FB11, device, 0x02425818, input, 4, 0, 0);
                const open = async () => {
                    io(0xB29DDF9C, path);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return state.V0 >>> 0;
                };

                assert.equal(inserted(), 1);
                assert.equal(capacity(), 0);
                for (let index = 0; index < control.length; index++) {
                    assert.equal(syscon(query[index]), 1);
                    assert.equal(syscon(control[index], 0), 0);
                    assert.equal(syscon(query[index]), 0);
                    assert.equal(inserted(), 1);
                    assert.equal(capacity(), SceKernelErrors.ERROR_ERRNO_DEVICE_NOT_FOUND);
                    assert.equal(syscon(control[index], 1), 0);
                    assert.equal(capacity(), 0);
                }
                assert.equal(syscon(0x1088ABA8, 0), 0);
                assert.equal(await open(), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
                assert.equal(syscon(0x1088ABA8, 1), 0);
                const directory = await open();
                assert.equal(io(0xEB092469, directory), 0);

                config.memoryStickInserted = false;
                assert.equal(syscon(0x7672103B), 1);
                assert.equal(inserted(), 0);
                assert.equal(capacity(), SceKernelErrors.ERROR_ERRNO_DEVICE_NOT_FOUND);
            } finally {
                emulator.stop();
            }
        });

        it(`delivers Syscon battery and AC changes to registered guest callbacks on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Syscon battery and AC', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const callback = 0x08830000, low = callback + 0x100, ac = low + 0x10, ac2 = ac + 0x10;
                const gp = 0x0883f000;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                const aliases = [
                    {output: low, nids: [0xAD555CE5, 0xD71FFC69, 0x4F1FBB31, 0xCF99ED19, 0x00BE5698,
                        0x99B1350A, 0xBB14D9A5, 0x17B5F203, 0x6552B9B1, 0x599EB8A0]},
                    {output: ac, nids: [0xE540E532, 0xE31CA09E, 0xA7027F13, 0xBC848718, 0xFAD66DFB,
                        0x7A3CF713, 0xA4CB83DF, 0x76986BED, 0x6AB36FE6, 0x657DCEF7]},
                    {output: ac2, nids: [0x4AB44BFC, 0x2488E5CA, 0x64C0D24E, 0xE23C4829,
                        0xD5D8748E, 0x6B8C9E3F, 0x9C99FD01, 0xAA1B32D4]},
                ];
                state.GP = gp;
                for (const {output, nids} of aliases) {
                    for (const nid of nids) assert.equal(syscon(nid, callback, output), 0);
                    assert.equal(syscon(nids[0], callback + 1, output), SceKernelErrors.ERROR_INVALID_POINTER);
                }
                state.GP = 0;
                const sample = (charging: boolean, level: number) => {
                    emulator.setBatteryInfo({charging, level, lifetime: 3600});
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };
                sample(false, 0.1);
                for (const [result, value] of [[low, 1], [ac, 0], [ac2, 0]]) {
                    assert.equal(memory.lwu(result), value);
                    assert.equal(memory.lwu(result + 4), gp);
                    assert.equal(memory.lwu(result + 8), 1);
                }
                sample(false, 0.08);
                for (const {output} of aliases) assert.equal(memory.lwu(output + 8), 1);
                assert.equal(syscon(0xAA1B32D4, 0, 0), 0);
                sample(true, 0.14);
                assert.equal(memory.lwu(low), 0);
                assert.equal(memory.lwu(low + 8), 2);
                assert.equal(memory.lwu(ac), 1);
                assert.equal(memory.lwu(ac + 8), 2);
                assert.equal(memory.lwu(ac2 + 8), 1);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`delivers RTC alarm edges to the registered Syscon handler on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Syscon RTC alarm', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const callback = 0x08830000, result = callback + 0x100, tick = result + 0x20, gp = 0x0883f000;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                const syscon = (nid: number, address: number, argument: number) => call('sceSyscon_driver', nid, address, argument);
                const rtc = (nid: number, ...args: number[]) => call('sceRtc', nid, ...args);
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const alarmIn = (microseconds: number) => {
                    assert.equal(rtc(0x3F7AD767, tick), 0);
                    const target = memory.getPointerStream(tick, 8)!.readInt64().add(Integer64.fromInt(microseconds));
                    memory.getPointerStream(tick, 8)!.writeUInt64(target);
                    assert.equal(rtc(0x7D1FBED3, tick), 0);
                };

                state.GP = gp;
                assert.equal(syscon(0xA068B3D0, callback, result), 0);
                assert.equal(syscon(0x2B7A0D32, callback, result), 0);
                assert.equal(syscon(0x2B7A0D32, callback + 1, result), SceKernelErrors.ERROR_INVALID_POINTER);
                state.GP = 0;
                alarmIn(20000);
                advance(10000);
                assert.equal(memory.lwu(result + 8), 0);
                alarmIn(50000);
                advance(20000);
                assert.equal(memory.lwu(result + 8), 0);
                advance(31000);
                assert.equal(rtc(0x81FCDA34), 1);
                assert.equal(call('sceSyscon_driver', 0xC8DB7B74), 1);
                assert.equal(memory.lwu(result), 1);
                assert.equal(memory.lwu(result + 4), gp);
                assert.equal(memory.lwu(result + 8), 1);
                assert.equal(rtc(0x7D1FBED3, 0), 0);
                advance(1000);
                assert.equal(rtc(0x81FCDA34), 0);
                assert.equal(call('sceSyscon_driver', 0xEA5B9823), 0);
                assert.equal(memory.lwu(result), 0);
                assert.equal(memory.lwu(result + 8), 2);
                alarmIn(5000);
                assert.equal(syscon(0x2B7A0D32, 0, 0), 0);
                advance(10000);
                assert.equal(rtc(0x81FCDA34), 1);
                assert.equal(memory.lwu(result + 8), 2);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`reports sampled Hold switch edges through Syscon on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {controller} = emulator;
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const input = new class extends PspControllerContributor {}();
                controller.addContributor(input);
                const thread = threadManager.create('Syscon Hold switch', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const callback = 0x08830000, result = callback + 0x100, gp = 0x0883f000;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                state.GP = gp;
                const getters = [0xF6BB4649, 0x01792223];
                const setters = [0x7479DB05, 0x399708EB];
                for (const nid of getters) assert.equal(syscon(nid), 0);
                for (const nid of setters) assert.equal(syscon(nid, callback, result), 0);
                assert.equal(syscon(setters[0], callback + 1, result), SceKernelErrors.ERROR_INVALID_POINTER);
                state.GP = 0;
                const sample = (buttons: PspCtrlButtons) => {
                    input.data.buttons = buttons;
                    controller.frame(clock.microseconds);
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };

                sample(PspCtrlButtons.hold);
                for (const nid of getters) assert.equal(syscon(nid), 1);
                assert.equal(memory.lwu(result), 1);
                assert.equal(memory.lwu(result + 4), gp);
                assert.equal(memory.lwu(result + 8), 1);
                sample(PspCtrlButtons.hold | PspCtrlButtons.cross);
                assert.equal(memory.lwu(result + 8), 1);
                sample(PspCtrlButtons.cross);
                assert.equal(syscon(getters[1]), 0);
                assert.equal(memory.lwu(result), 0);
                assert.equal(memory.lwu(result + 8), 2);
                assert.equal(syscon(setters[1], 0, 0), 0);
                sample(PspCtrlButtons.hold);
                assert.equal(syscon(getters[0]), 1);
                assert.equal(memory.lwu(result + 8), 2);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`reports headphone jack changes through Syscon and HPRM on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Headphone jack', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const callback = 0x08830000, result = callback + 0x100, gp = 0x0883f000;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                const checkConnection = (connected: number) => {
                    assert.equal(syscon(0xE0DDFE18), connected);
                    assert.equal(syscon(0x2D6F2728), connected);
                    assert.equal(call('sceHprm', 0x7E69EDA4), connected);
                    assert.equal(call('sceHprm', 0x71B5FB67), connected);
                    assert.equal(call('sceHprm_driver', 0x71B5FB67), connected);
                    assert.equal(call('sceHprm', 0x208DB1BD), 0);
                    assert.equal(call('sceHprm', 0x219C58F1), 0);
                };
                const plug = (connected: boolean) => {
                    emulator.setHeadphoneConnection(connected);
                    checkConnection(Number(connected));
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };

                emulator.setHeadphoneConnection(true);
                checkConnection(1);
                plug(false);
                state.GP = gp;
                assert.equal(syscon(0xBBFB70C0, callback, result), 0);
                assert.equal(syscon(0x672B79E8, callback + 1, result), SceKernelErrors.ERROR_INVALID_POINTER);
                state.GP = 0;
                assert.equal(memory.lwu(result + 8), 0);
                plug(true);
                assert.equal(memory.lwu(result), 1);
                assert.equal(memory.lwu(result + 4), gp);
                assert.equal(memory.lwu(result + 8), 1);
                plug(true);
                assert.equal(memory.lwu(result + 8), 1);
                plug(false);
                assert.equal(memory.lwu(result), 0);
                assert.equal(memory.lwu(result + 8), 2);
                assert.equal(syscon(0x672B79E8, 0, 0), 0);
                plug(true);
                assert.equal(memory.lwu(result + 8), 2);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`applies Syscon WLAN changes to the radio and guest callbacks on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {config, netManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const runTimers = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const thread = threadManager.create('Syscon WLAN', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const apctl = (nid: number, ...args: number[]) => call('sceNetApctl', nid, ...args);
                const callback = 0x08830000, switchOut = callback + 0x100, powerOut = switchOut + 16, product = powerOut + 16;
                const gp = 0x0883f000;
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                thread.state.GP = gp;
                assert.equal(syscon(0x50446BE5, callback, switchOut), 0);
                assert.equal(syscon(0xD2C053E7, callback, powerOut), 0);
                thread.state.GP = 0;
                assert.equal(syscon(0x2D510164), 1);
                assert.equal(call('sceWlanDrv', 0xD7763699), 1);
                assert.equal(call('sceWlanDrv', 0x93440B11), 1);

                config.wlanAccessPoints = [{ssid: 'Syscon test', bssid: Uint8Array.of(2, 1, 2, 3, 4, 5), channel: 6, strength: 90, security: 0}];
                config.wlanProfiles[1] = 'Syscon test';
                assert.equal(apctl(0xE2F91F9B, 0x1600, 0x30), 0);
                assert.equal(apctl(0xCFB957C6, 1), 0);
                runTimers(400000);
                assert.equal(netManager.infrastructureActive, true);
                assert.equal(syscon(0x8CBC7987, 1, 0), SceKernelErrors.ERROR_INVALID_MODE);
                assert.equal(syscon(0x8CBC7987, 1, 1), SceKernelErrors.ERROR_NOT_SUPPORTED);
                assert.equal(syscon(0x8CBC7987, 2, 1), SceKernelErrors.ERROR_NOT_SUPPORTED);
                assert.equal(syscon(0x8CBC7987, 0x20, 1), SceKernelErrors.ERROR_NOT_SUPPORTED);
                assert.equal(syscon(0x8CBC7987, 4, 0), 0);
                assert.equal(netManager.infrastructureActive, true);
                assert.equal(syscon(0x8CBC7987, 4, 1), 0);
                assert.equal(netManager.infrastructureActive, false);
                assert.equal(syscon(0x2D510164), 1);
                assert.equal(syscon(0x7216917F), 1);
                assert.equal(apctl(0xCFB957C6, 1), 0);
                assert.equal(syscon(0x8CBC7987, 0x84, 0), 0);
                runTimers(400000);
                assert.equal(netManager.infrastructureActive, false);
                assert.equal(memory.lwu(switchOut + 8), 0);
                assert.equal(memory.lwu(powerOut + 8), 0);
                assert.equal(apctl(0xCFB957C6, 1), 0);
                runTimers(400000);
                assert.equal(netManager.infrastructureActive, true);
                assert.equal(syscon(0x0B51E34D, 0), 0xffffffff);
                runTimers(1000);
                assert.equal(syscon(0x2D510164), 0);
                assert.equal(syscon(0xBDA16E46), 0);
                assert.equal(call('sceWlanDrv', 0xD7763699), 0);
                assert.equal(memory.lwu(switchOut), 0);
                assert.equal(memory.lwu(switchOut + 4), gp);
                assert.equal(memory.lwu(switchOut + 8), 1);
                assert.equal(netManager.infrastructureActive, false);
                assert.equal(apctl(0xE9B2E5E6), SceKernelErrors.ERROR_NET_APCTL_WLAN_SWITCH_OFF);
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1600, 0x30, product), 0);
                assert.equal(call('sceNetAdhocctl', 0x08FFF7A0), 0xffffffff);
                assert.equal(syscon(0x0B51E34D, 0), 0);
                runTimers(1000);
                assert.equal(memory.lwu(switchOut + 8), 1);

                assert.equal(syscon(0x0B51E34D, 0xff), 0);
                assert.equal(syscon(0x2D510164), 1);
                runTimers(1000);
                assert.equal(memory.lwu(switchOut), 1);
                assert.equal(memory.lwu(switchOut + 8), 2);
                assert.equal(syscon(0x48448373, 0), 0);
                runTimers(1000);
                assert.equal(call('sceWlanDrv', 0x93440B11), 0);
                assert.equal(syscon(0x7216917F), 0);
                assert.equal(syscon(0xB5B06B81), 0);
                assert.equal(memory.lwu(powerOut + 4), gp);
                assert.equal(memory.lwu(powerOut + 8), 1);
                assert.equal(syscon(0xF9193EC3, 0, 0), 0);
                assert.equal(syscon(0x741110C5, 1), 0);
                runTimers(1000);
                assert.equal(syscon(0x7216917F), 1);
                assert.equal(syscon(0x7016161C), 1);
                assert.equal(memory.lwu(powerOut + 8), 1);
                assert.equal(apctl(0xE9B2E5E6), 0);
                assert.equal(apctl(0xB3EDD0EC), 0);
                memory.getPointerStream(product + 16)!.writeStringz('RESET');
                assert.equal(call('sceNetAdhocctl', 0xEC0635C1, product + 16), 0);
                runTimers(2000000);
                assert.equal(netManager.adhocGroup, 'RESET');
                assert.equal(syscon(0x8CBC7987, 4, -1), 0);
                assert.equal(netManager.adhocGroup, undefined);
                assert.equal(memory.lwu(switchOut + 8), 2);
                assert.equal(memory.lwu(powerOut + 8), 1);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`reports consistent retail console identity through driver imports on the ${backend}`, () => {
            for (const [ramSize, series, subCode] of [
                [Memory.STANDARD_RAM_SIZE, 1, 1],
                [Memory.STANDARD_RAM_SIZE * 2, 2, 3],
            ]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                const {call, memory, modules} = syscallFixture(interpreted, context);
                const output = 0x08830000, identity = output + 32, driverIdentity = identity + 32;
                memory.memset(output, 0xcc, 12);
                assert.equal(call('sceChkreg_driver', 0x7939C851), series);
                assert.equal(call('sceChkreg_driver', 0x59F8491D, output), 0);
                assert.equal(memory.getPointerU8Array(output, 8).join(), `1,0,5,0,${subCode},0,1,0`);
                assert.equal(memory.lwu(output + 8), 0xcccccccc);
                assert.equal(call('sceChkreg_driver', 0x59F8491D, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(call('sceChkreg_driver', 0x6894A027, output + 8, 1), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(call('sceChkreg_driver', 0x6894A027, output + 8, 0), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(memory.lwu(output + 8), 0xcccccccc);

                assert.equal(call('sceOpenPSID', 0xC69BEBCE, identity), 0);
                assert.equal(call('sceOpenPSID_driver', 0x19D579F0, driverIdentity, 0), 0);
                assert.equal(memory.getPointerU8Array(driverIdentity, 16).join(), memory.getPointerU8Array(identity, 16).join());
                assert.ok(modules.getByName('sceOpenPSID').getByNid(0x19D579F0)?.unimplemented);
                assert.ok(modules.getByName('sceOpenPSID_driver').getByNid(0xC69BEBCE) === modules.getByName('sceOpenPSID').getByNid(0xC69BEBCE));
            }
        });

        it(`checks the UMD region advertised by retail ID storage on the ${backend}`, () => {
            const {call, memory, modules} = syscallFixture(interpreted);
            const region = (media: number, id: number) => call('sceChkreg_driver', 0x54495B19, media, id);
            const vshRegion = (media: number, id: number) => call('sceVshBridge', 0x5C2983C2, media, id);
            const readLeaf = (key: number, output: number) => call('sceIdStorage_driver', 0xEB00C509, key, output);
            const output = 0x08830000, backup = output + 0x300;
            memory.memset(output - 1, 0x5a, 514);
            assert.equal(readLeaf(0x102, output), 0);
            assert.equal(readLeaf(0x122, backup), 0);
            assert.equal(memory.readBytes(output, 512).join(), memory.readBytes(backup, 512).join());
            assert.equal(memory.lbu(output - 1), 0x5a);
            assert.equal(memory.lbu(output + 512), 0x5a);
            const table = output + 0xb0;
            const entries = [2, 0x80000000, 0xf, 0x80000000, 0x22, 0x80000000, 1, 0];
            assert.equal(entries.map((_, index) => memory.lwu(table + index * 4)).join(), entries.join());
            for (let key = 0x103; key <= 0x106; key++) {
                assert.equal(readLeaf(key, backup), 0);
                assert.ok(memory.readBytes(backup, 512).every(byte => byte === 0));
                assert.equal(readLeaf(key + 0x20, backup), 0);
                assert.ok(memory.readBytes(backup, 512).every(byte => byte === 0));
            }
            assert.equal(readLeaf(0x100, backup), SceKernelErrors.ERROR_NOT_FOUND);
            assert.equal(readLeaf(0x120, backup), SceKernelErrors.ERROR_NOT_FOUND);

            for (const [media, id, result] of [[0, 2, 1], [0, 0xf, 1], [0x20, 2, 1], [0, 1, 0],
                [0x20, 1, 0], [0x20, 3, 0], [0x40, 2, 0], [0xffffffff, 2, 0], [0, 0x22, 1]]) {
                assert.equal(region(media, id), result);
                assert.equal(vshRegion(media, id), result);
            }
            assert.ok(modules.getByName('sceChkreg').getByNid(0x54495B19)?.unimplemented);
        });

        it(`reads retail ID storage device records through kernel imports on the ${backend}`, () => {
            for (const [ramSize, wlanRevision] of [[Memory.STANDARD_RAM_SIZE, 2], [Memory.STANDARD_RAM_SIZE * 2, 0x1002]]) {
                const context = new EmulatorContext();
                context.memory = create(ramSize);
                context.netManager = new NetManager();
                context.netManager.mac = Uint8Array.of(0x02, 0x10, 0x20, 0x30, 0x40, 0x50);
                const {call, memory, modules} = syscallFixture(interpreted, context);
                const id = (nid: number, ...args: number[]) => call('sceIdStorage_driver', nid, ...args);
                const output = 0x08830000, wlan = output + 0x400;
                assert.equal(id(0xEB830733), 512);
                assert.equal(call('sceWlanDrv', 0x0C622081, wlan), 0);
                memory.memset(output - 1, 0x5a, 514);
                assert.equal(id(0xEB00C509, 0x44, output), 0);
                assert.equal(memory.readBytes(output, 6).join(), memory.readBytes(wlan, 6).join());
                assert.ok(memory.readBytes(output + 6, 506).every(byte => byte === 0));
                assert.equal(memory.lbu(output - 1), 0x5a);
                assert.equal(memory.lbu(output + 512), 0x5a);
                assert.equal(id(0x6FE062D1, 0x98760044, 2, output, 3), 0);
                assert.equal(memory.readBytes(output, 3).join(), '32,48,64');
                assert.equal(id(0x6FE062D1, 0x44, 511, output, 2), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(id(0x6FE062D1, 0x44, 16, output, 0xfffffff0), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(id(0xEB00C509, 0xffff, output), SceKernelErrors.ERROR_INVALID_ID);
                assert.equal(id(0xEB00C509, 0x43, output), SceKernelErrors.ERROR_NOT_FOUND);
                assert.equal(id(0xEB00C509, 0x44, 0x00013ff0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(memory.readBytes(output, 3).join(), '32,48,64');

                assert.equal(id(0xEB00C509, 0x45, output), 0);
                assert.equal(memory.lhu(output), wlanRevision);
                assert.equal(memory.lbu(output + 2), 1);
                assert.equal(id(0xEB00C509, 0x41, output), 0);
                assert.equal(memory.lwu(output), 0x054c);
                assert.equal(memory.lhu(output + 4), 0x030a);
                assert.equal(memory.lhu(output + 6), 0x53);
                assert.equal(memory.lwu(output + 68), 5);
                assert.equal(memory.lwu(output + 72), 0x1c8);
                assert.equal(memory.lwu(output + 344), 0x1cc);
                assert.ok(modules.findByName('sceIdStorage')?.getByNid(0x6FE062D1)?.unimplemented);
            }
        });
    }
});
