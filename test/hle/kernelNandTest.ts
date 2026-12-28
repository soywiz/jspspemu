import {create, Memory} from '../../src/core/memory';
import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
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
                assert.equal(modules.findByName('sceNand')?.getByNid(0xC1376222), undefined);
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
                assert.equal(modules.findByName('sceSyscon')?.getByNid(0x7EC5A957), undefined);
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
                assert.equal(modules.getByName('sceOpenPSID').getByNid(0x19D579F0), undefined);
                assert.ok(modules.getByName('sceOpenPSID_driver').getByNid(0xC69BEBCE) === modules.getByName('sceOpenPSID').getByNid(0xC69BEBCE));
            }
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
                assert.equal(modules.findByName('sceIdStorage')?.getByNid(0x6FE062D1), undefined);
            }
        });
    }
});
