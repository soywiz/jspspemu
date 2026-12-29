import {create, Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync} from '../../src/global/async';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP Media Engine boot', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        for (const slim of [false, true]) {
            it(`boots the PSP-${slim ? '2000' : '1000'} Media Engine and selects AAC capabilities on the ${backend}`, () => {
                const emulator = new Emulator(create(slim ? Memory.EXTENDED_RAM_SIZE : Memory.STANDARD_RAM_SIZE));
                emulator.cpuConfig.backend = mode;
                emulator.start();
                const {threadManager} = emulator.context;
                const resumeScheduler = threadManager.pauseForSnapshot();
                try {
                    const {clock} = threadManager;
                    clock.leaveIdle();
                    const thread = threadManager.create('Media Engine boot', 0, 0x20, 0x2000);
                    const {call, memory, state} = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                    const run = (library: string, nid: number, ...args: number[]) => {
                        call(library, nid, ...args);
                        clock.advanceMicroseconds(4000);
                        while (clock.runDue()) { }
                        Microtask.execute();
                        return state.V0 >>> 0;
                    };
                    const boot = (mode: number, nid = 0x5DFF5C50) => run('sceMeCore_driver', nid, mode);
                    const reset = 0xbc10004c, entry = 0xbfc00040, mailbox = 0xbfc00700;
                    const setup = [0x3c1abfc0, 0x241b007b, 0xaf5b0700, 0x70000000];
                    setup.forEach((word, index) => memory.sw(entry + index * 4, word));
                    memory.sw(reset, 0x84);
                    memory.sw(reset, 0x80);
                    const codec = 0x08830000, input = 0x08831000, output = 0x08832000;
                    const aac = 0x1003, unsupported = 0x807f00ff;
                    const init = () => run('sceAudiocodec', 0x5B37EB1D, codec, aac);
                    memory.sw(codec + 0x28, 44100);
                    memory.sb(codec + 0x2d, 1);
                    assert.equal(init(), unsupported);
                    assert.equal(memory.lw(mailbox), 123);
                    for (const invalid of [-1, 0, 5]) {
                        assert.equal(boot(invalid), SceKernelErrors.ERROR_INVALID_INDEX);
                        assert.equal(memory.lw(mailbox), 123);
                        assert.equal(memory.lwu(entry + 4), setup[1]);
                    }

                    for (const nid of [0x051C1601, 0x3A2E60BB, 0x47DB48C2, 0x5DFF5C50,
                        0x8988AD49, 0x99E4DBFA, 0xC287AD90, 0xD857CF93]) {
                        memory.sw(mailbox, 123);
                        assert.equal(boot(3, nid), 0);
                        assert.equal(memory.lw(mailbox), -4);
                        assert.equal(memory.lwu(reset), 0x80);
                    }
                    for (const selected of [1, 4]) {
                        assert.equal(boot(selected), 0);
                        assert.equal(init(), slim ? 0 : unsupported);
                    }
                    assert.equal(boot(2), 0);
                    assert.equal(init(), unsupported);
                    assert.equal(boot(3), 0);
                    memory.sb(codec + 0x2c, 1);
                    assert.equal(init(), 0);
                    assert.equal(run('sceAudiocodec', 0x9D3F790C, codec, aac), 0);
                    assert.equal(run('sceAudiocodec', 0x3A20A200, codec, aac), 0);

                    // Raw stereo AAC-LC silence, encoded from FFmpeg's anullsrc.
                    memory.writeUint8Array(input, Uint8Array.of(0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c));
                    memory.sw(codec + 0x18, input);
                    memory.sw(codec + 0x20, output);
                    memory.memset(output - 1, 0xa5, 4098);
                    for (let frame = 0; frame < 3; frame++) {
                        assert.equal(run('sceAudiocodec', 0x70A703F8, codec, aac), 0);
                        assert.equal(memory.lwu(codec + 0x1c), 6);
                        assert.equal(memory.lwu(codec + 0x24), frame < 2 ? 0 : 4096);
                    }
                    assert.ok(memory.readBytes(output, 4096).every(byte => byte === 0));
                    assert.equal(memory.lbu(output - 1), 0xa5);
                    assert.equal(memory.lbu(output + 4096), 0xa5);
                } finally {
                    resumeScheduler();
                    emulator.stop();
                }
            });
        }
    }
});

describe('PSP Media Engine memory', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`mixes SAS grains through Media Engine command imports on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const thread = threadManager.create('Media Engine SAS', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, emulator.context, thread.state);
                const driver = 'sceMeCore_driver', wrapper = 'sceMeWrapper_driver';
                const core = 0x08830000, audio = core + 0x1000, grains = 64;
                const mix = async (library: string, nid: number, command: number, output: number, left = 0, right = 0) => {
                    call(library, nid, command, core, output, 0, left, right);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return state.V0 >>> 0;
                };
                assert.equal(await mix(driver, 0x635397BB, 0x100, audio), SceKernelErrors.ERROR_SAS_NOT_INIT);
                assert.equal(call('sceSasCore', 0x42778A9F, core, grains, 32, 0, 44100), 0);
                memory.memset(audio - 1, 0x7d, grains * 4 + 2);
                assert.equal(await mix(driver, 0x635397BB, 0x100, audio), 0);
                assert.ok(memory.readBytes(audio, grains * 4).every(byte => byte === 0));
                assert.equal(memory.lbu(audio - 1), 0x7d);
                assert.equal(memory.lbu(audio + grains * 4), 0x7d);
                for (let index = 0; index < grains; index++) {
                    memory.sh(audio + index * 4, 1234);
                    memory.sh(audio + index * 4 + 2, -2346);
                }
                assert.equal(await mix(wrapper, 0xFA398D71, 0x101, audio, 0x800, 0x1000), 0);
                for (let index = 0; index < grains; index++) {
                    assert.equal(memory.lh(audio + index * 4), 617);
                    assert.equal(memory.lh(audio + index * 4 + 2), -2346);
                }
                assert.equal(memory.lbu(audio + grains * 4), 0x7d);
                assert.equal(await mix(driver, 0xFA398D71, 0x100, 0), SceKernelErrors.ERROR_SAS_INVALID_PARAMETER);
                assert.equal(await mix(driver, 0xFA398D71, 0x7fff, audio), SceKernelErrors.ERROR_INVALID_MODE);
            } finally {
                emulator.stop();
            }
        });
    }

    it('links the allocator imports and clears only the requested bytes in Media Engine RAM', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {mediaEngine, moduleManager, threadManager} = emulator.context;
            const module = moduleManager.getByName('sceMeMemory_driver');
            const thread = threadManager.create('Media Engine memory', 0, 0x20, 0x2000);
            const call = (nid: number, a0: number, a1 = 0) => {
                const fn = module.getByNid(nid);
                assert.ok(fn);
                thread.state.setGPR(4, a0);
                thread.state.setGPR(5, a1);
                fn.call(emulator.context, thread.state);
                return thread.state.V0 >>> 0;
            };
            const meRam: Memory = Reflect.get(mediaEngine, 'memory');
            const first = call(0xA177798D, 64);
            const second = call(0x92D3BAA1, 64);
            assert.equal(first, 0x10000);
            assert.equal(second, first + 64);
            meRam.sw(first, 0x76543210);
            meRam.sw(second, 0x12345678);
            call(0x5AD660FA, first);
            assert.equal(call(0xC86500E3, 3, 1), first);
            assert.equal(meRam.lwu(first), 0x76000000);
            assert.equal(meRam.lwu(second), 0x12345678);
            assert.equal(call(0xC4EDA9F4, 0x10000, 0x10000), 0);
            assert.equal(call(0xC86500E3, 0, 64), 0);
            assert.equal(call(0xA177798D, 0x00200000), 0);
            call(0x6ED69327, second);
            assert.equal(call(0xA177798D, 64), second);
        } finally {
            emulator.stop();
        }
    });
});

describe('PSP Media Engine audio decoder', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`allocates decoder memory and decodes AAC through the driver imports on the ${backend}`, async () => {
            const aac = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/audiocodec/aac_64k.aac'));
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const {threadManager} = emulator.context;
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Media Engine audio', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const run = (library: string, nid: number, ...args: number[]) => {
                    call(library, nid, ...args);
                    clock.advanceMicroseconds(4000);
                    while (clock.runDue()) { }
                    Microtask.execute();
                    return state.V0 >>> 0;
                };
                const work = 0x08830000, input = 0x08900000, output = 0x08831000, codec = 0x1003;
                const driver = (nid: number) => run('sceMeAudio_driver', nid, codec, work);
                const check = 0x81956A0B, init = 0x6AD33F60, decode = 0x9A9E21EE;
                assert.equal(driver(decode), (-2) >>> 0);
                assert.equal(driver(check), (-2) >>> 0);
                memory.sw(work, 0x05100601);
                memory.sw(work + 0x28, 44100);
                assert.equal(driver(decode), SceKernelErrors.ERROR_INVALID_POINTER >>> 0);
                assert.equal(driver(check), 0);
                assert.equal(memory.lwu(work + 0x10), 0x658c);
                assert.equal(memory.lwu(work + 0x0c), 0);
                assert.equal(memory.lwu(work + 0x68), 0);
                assert.equal(run('sceAudiocodec', 0x3A20A200, work, codec), 0);
                const edram = memory.lwu(work + 0x0c), block = memory.lwu(work + 0x68);
                assert.ok(block && edram === ((block + 63) & ~63));
                assert.equal(driver(check), 0);
                assert.equal(memory.lwu(work + 0x68), block);
                assert.equal(driver(decode), (-3) >>> 0);
                assert.equal(driver(init), 0);

                memory.writeUint8Array(input, aac.subarray(0, 0x2000));
                memory.sw(work + 0x20, output);
                memory.memset(output - 1, 0xA5, 4098);
                memory.sw(work + 0x18, input);
                assert.equal(driver(decode), (-4) >>> 0);
                assert.equal(memory.lwu(work + 0x24), 0);
                let offset = 0;
                for (let frame = 0; frame < 3; frame++) {
                    // This interface takes raw AAC access units, as provided by the MP4 container.
                    const header = (aac[offset + 1] & 1) ? 7 : 9;
                    const packet = ((aac[offset + 3] & 3) << 11) | (aac[offset + 4] << 3) | (aac[offset + 5] >> 5);
                    memory.sw(work + 0x18, input + offset + header);
                    assert.equal(driver(decode), 0);
                    assert.equal(memory.lwu(work + 0x1c), packet - header);
                    assert.equal(memory.lwu(work + 0x24), frame < 2 ? 0 : 4096);
                    offset += packet;
                }
                const pcm = memory.getPointerU8Array(output, 4096);
                assert.ok(pcm.some(byte => byte !== 0xA5) && pcm.some(byte => byte !== 0));
                assert.equal(memory.lbu(output - 1), 0xA5);
                assert.equal(memory.lbu(output + 4096), 0xA5);
                assert.equal(run('sceAudiocodec', 0x29681260, work), 0);
                assert.equal(memory.lwu(work + 0x0c), 0);
                assert.equal(memory.lwu(work + 0x68), 0);
                assert.equal(driver(decode), SceKernelErrors.ERROR_INVALID_POINTER >>> 0);
                assert.equal(run('sceAudiocodec', 0x3A20A200, work, codec), 0);
                assert.equal(memory.lwu(work + 0x68), block);
                assert.equal(driver(decode), (-3) >>> 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});

describe('PSP Media Engine power', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`changes Media Engine clock registers and execution speed through guest imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const {clock} = context.threadManager;
                const thread = context.threadManager.create('Media Engine clock control', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const power = (nid: number, ...args: number[]) => call('sceMePower_driver', nid, ...args);
                const wrapper = (nid: number, ...args: number[]) => call('sceMeWrapper_driver', nid, ...args);
                const entry = 0xbfc00040, counter = 0xbfc00200;
                const cpuGear = counter + 4, busGear = counter + 8, bus = 0xbc100050, reset = 0xbc10004c;
                const program = [
                    0x3c1abfc0, // lui k0, 0xbfc0
                    0x3c09bc20, // lui t1, 0xbc20
                    0x8d2a0000, // lw t2, 0(t1)
                    0xaf4a0204, // sw t2, 0x204(k0)
                    0x8d2a0004, // lw t2, 4(t1)
                    0xaf4a0208, // sw t2, 0x208(k0)
                    0x25080001, // addiu t0, t0, 1
                    0xaf480200, // sw t0, 0x200(k0)
                    0x1000fff9, // b loop
                    0x00000000,
                ];
                program.forEach((word, index) => memory.sw(entry + index * 4, word));
                const run = () => {
                    for (let i = 0; i < 10; i++) {
                        clock.advanceMicroseconds(64);
                        while (clock.runDue()) { }
                    }
                    return memory.lwu(counter);
                };
                clock.leaveIdle();
                memory.sw(reset, 4);
                memory.sw(bus, 0x81);
                assert.equal(power(0x55F11AF6, 1, 1), 0);
                assert.equal(power(0x8EBBBBA3, 1, 3), 0);
                assert.equal(power(0x1862B784, 1, 1), 0);
                assert.equal(wrapper(0xE9F69ACF, 1, 3), 0);
                assert.equal(power(0x984E2608, 1), 0);
                assert.equal(memory.lwu(bus), 0x89);
                assert.equal(wrapper(0x984E2608, 0), 0);
                assert.equal(memory.lwu(bus), 0x81);
                assert.equal(call('sceMeCore_driver', 0xFA398D71, 0x183), 0);
                assert.equal(memory.lwu(bus), 0x89);
                assert.equal(call('sceSysreg_driver', 0x258782A3), 1);
                assert.equal(memory.lwu(bus), 0x81);
                assert.equal(call('sceSysreg_driver', 0xC2E0E869), 0);
                assert.equal(memory.lwu(bus), 0x89);
                memory.sw(reset, 0);
                const full = run();
                assert.ok(full > 0);
                assert.equal(memory.lwu(cpuGear), 0x10001);
                assert.equal(memory.lwu(busGear), 0x10003);

                assert.equal(power(0x1862B784, 1, 0), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(power(0x1862B784, 3, 2), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(power(0xE9F69ACF, 0x200, 0x200), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(call('sceMeCore_driver', 0xFA398D71, 0x186, 1, 2), 0);
                const slow = run();
                assert.equal(memory.lwu(cpuGear), 0x10002);
                assert.equal(memory.lwu(busGear), 0x10003);
                assert.ok(Math.abs((slow - full) * 2 - full) < 10);

                assert.equal(wrapper(0x1862B784, 0, 2), 0);
                assert.equal(run(), slow);
                assert.equal(power(0x1862B784, 1, 1), 0);
                const resumed = run();
                assert.ok(resumed > slow);
                call('scePower', 0x737486F2, 266, 266, 133);
                assert.ok(thread.waitingPromise);
                const atHigherPll = run() - resumed;
                assert.ok(Math.abs(atHigherPll - full * 1.2) < 10);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`uses the older Media Engine wrapper imports to control AVC power and RAM on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const driver = 'sceMePower_driver', wrapper = 'sceMeWrapper_driver';
                const reset = 0xbc10004c, power = 0xbc100070, mailbox = 0xbfc00718;
                memory.sw(reset, 0x34);
                memory.sw(power, 0x80);
                assert.equal(call(driver, 0xB37562AA, 1), 0);
                assert.equal(memory.lwu(power), 0x84);
                assert.equal(memory.lwu(reset), 0x14);
                assert.equal(memory.lwu(mailbox), 4);
                assert.equal(call(wrapper, 0xB37562AA, 0), 0);
                assert.equal(memory.lwu(power), 0x80);
                assert.equal(memory.lwu(reset), 0x34);
                assert.equal(memory.lwu(mailbox), 0);

                const address = call(wrapper, 0x92D3BAA1, 64);
                assert.ok(address > 0);
                call(wrapper, 0x6ED69327, address);
                assert.equal(call(wrapper, 0xC4EDA9F4, 8, 8), address);
                call('sceMeMemory_driver', 0x6ED69327, address);
                assert.equal(call('sceMeMemory_driver', 0x92D3BAA1, 64), address);
            } finally {
                emulator.stop();
            }
        });

        it(`changes reset and clock bits through firmware aliases on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const {clock} = context.threadManager;
                clock.leaveIdle();
                const {memory, call} = syscallFixture(interpreted, context);
                const sysreg = (nid: number) => call('sceSysreg_driver', nid);
                const reset = 0xbc10004c, bus = 0xbc100050;
                const checkBit = (register: number, bit: number, enable: number[], disable: number[]) => {
                    for (const nid of enable) {
                        memory.sw(register, 0x80);
                        assert.equal(sysreg(nid), 0);
                        assert.equal(memory.lwu(register), 0x80 | bit);
                        assert.equal(sysreg(nid), 1);
                    }
                    for (const nid of disable) {
                        memory.sw(register, 0x80 | bit);
                        assert.equal(sysreg(nid), 1);
                        assert.equal(memory.lwu(register), 0x80);
                        assert.equal(sysreg(nid), 0);
                    }
                };
                checkBit(bus, 1, [0x44F6CDA7, 0x3199CF1C, 0x38527743, 0x08E0EE7E, 0x2B3BE2C8, 0xB60FBA15, 0xD74D9041],
                    [0x158AD4FC, 0xC4C21CAB]);
                checkBit(reset, 4, [0xDE59DACB, 0xA9997109, 0x457FEBA9, 0x20C9E2C4, 0x97EA6913, 0xA36C4E9E, 0xB70793D7],
                    [0x2DB0EB28, 0x76220E94, 0x48F1C4AD, 0x2D858336, 0x5F190A4E, 0x8E6586AD, 0xE2606FCB]);
                checkBit(reset, 0x10, [0xD20581EA, 0x1A27B224], [0x7558064A, 0xB73D3619]);
                checkBit(reset, 0x20, [0x9BB70D34, 0x0AE8E549, 0x119647A7, 0x663D5471, 0x86FFE348, 0xD80E8AAF],
                    [0xFD6C562B, 0x55FF02E9]);

                const entry = 0xbfc00040, counter = 0xbfc00200;
                const program = [
                    // Set the Media Engine bootstrap bus clocks, as in me/audiofifo/audiofifo.
                    0x3c09bc10, 0x240a0304, 0xad2a0050,
                    // Advance a counter in the boot mailbox until reset.
                    0x3c1abfc0, 0x25080001, 0xaf480200, 0x1000fffd, 0,
                ];
                program.forEach((word, index) => memory.sw(entry + index * 4, word));
                const advance = () => {
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                };
                memory.sw(counter, 0);
                sysreg(0x457FEBA9);
                advance();
                assert.equal(memory.lwu(counter), 0);
                sysreg(0x48F1C4AD);
                advance();
                const running = memory.lwu(counter);
                assert.ok(running > 0);
                assert.equal(memory.lwu(bus), 0x304);
                sysreg(0x457FEBA9);
                advance();
                assert.equal(memory.lwu(counter), running);
                memory.sw(counter, 0);
                sysreg(0x48F1C4AD);
                advance();
                assert.equal(memory.lwu(counter), running);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`reads the emulated fuse registers through kernel imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, state, call} = syscallFixture(interpreted, emulator.context);
                const low = 0xbc100090, high = 0xbc100094, config = 0xbc100098;
                assert.equal(call('sceSysreg_driver', 0x4F46EEDE), 0x78abcdef);
                assert.equal(state.V1 >>> 0, 0x00123456);
                assert.equal(call('sceSysreg_driver', 0x8F4F4E96), 0x2400);
                for (const [address, value] of [[low, 0x78abcdef], [high, 0x00123456], [config, 0x2400]]) {
                    assert.equal(memory.lwu(address), value);
                    memory.sw(address, 0xffffffff);
                    assert.equal(memory.lwu(address), value);
                }
            } finally {
                emulator.stop();
            }
        });

        it(`updates indexed system clocks and I/O through firmware aliases on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const sysreg = (nid: number, value: number) => call('sceSysreg_driver', nid, value);
                const indexed = [
                    {address: 0xbc100050, mask: 0x8000, nids: [0x8B1DD83A, 0x789597AB, 0xE7849809, 0xC7FC7669, 0x643169E5]},
                    {address: 0xbc100058, mask: 0x10000, nids: [0xB1751B06, 0x8E9E76AE, 0xB733A263, 0x823FFD7A, 0x67583EF1]},
                    {address: 0xbc100078, mask: 0x80, nids: [0x4634C9DC, 0xD1999F94, 0x5D3DD0B3, 0x410C74F7, 0xE08034E0]},
                ];
                for (const {address, mask, nids} of indexed) {
                    for (const nid of nids) {
                        memory.sw(address, 0x11);
                        assert.equal(sysreg(nid, -1), 0x80000102);
                        assert.equal(sysreg(nid, 2), 0x80000102);
                        assert.equal(memory.lwu(address), 0x11);
                        assert.equal(sysreg(nid, 1), 0);
                        assert.equal(memory.lwu(address), 0x11 | (mask << 1));
                        assert.equal(sysreg(nid, 0), 0);
                        assert.equal(sysreg(nid, 1), 1);
                        assert.equal(memory.lwu(address), 0x11 | mask | (mask << 1));
                    }
                }

                for (const nid of [0x4B4CCE80, 0x9984A972, 0x94914740, 0xE46A0890, 0x21797DCF]) {
                    memory.sw(0xbc100078, 0x180);
                    assert.equal(sysreg(nid, 0), 0);
                    assert.equal(memory.lwu(0xbc100078), 0x980);
                    assert.equal(sysreg(nid, 0), 1);
                }

                for (const nid of [0x41B0337B, 0x9E80B4E2, 0x47966D28, 0x48869494, 0xC4B60AB3]) {
                    memory.sw(0xbc100060, 0x81);
                    assert.equal(sysreg(nid, 1), 0);
                    assert.equal(sysreg(nid, -1), 0x800001fe);
                    assert.equal(sysreg(nid, 2), 0x800001fe);
                    assert.equal(memory.lwu(0xbc100060), 0x40081);
                    assert.equal(sysreg(nid, 0), 1);
                    assert.equal(memory.lwu(0xbc100060), 0x81);
                    assert.equal(sysreg(nid, 0), 0);
                }
            } finally {
                emulator.stop();
            }
        });

        it(`updates the audio clock output through the Sysreg and codec imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const clock = 0xbc100058, otherBits = 0x80020007, audioBit = 1 << 24;
                const enable = [0xC1DA05D2, 0x1CD747DC, 0xEE11D026, 0x88E26FBC, 0xF14661EF,
                    0x7A154A45, 0x9E99AEFC, 0x34EED467, 0x035BD7AA, 0xBE03D832];
                const disable = [0xDE170397, 0x3F417F1F, 0xE9B6F71B, 0x791BE34D, 0x3ACA8264,
                    0xCA84A2D9, 0x1B674675, 0x99AAD741, 0xF4181203, 0xB6296512];
                memory.sw(clock, otherBits);
                for (let index = 0; index < enable.length; index++) {
                    assert.equal(call('sceSysreg_driver', enable[index]), 0);
                    assert.equal(memory.lwu(clock), (otherBits | audioBit) >>> 0);
                    assert.equal(call('sceSysreg_driver', disable[index]), 0);
                    assert.equal(memory.lwu(clock), otherBits);
                }
                for (const nid of [0x376399B6, 0xB2EF6B19, 0x794EE731]) {
                    call('sceCodec_driver', nid, -1);
                    assert.equal(memory.lwu(clock), (otherBits | audioBit) >>> 0);
                    call('sceCodec_driver', nid, 0);
                    assert.equal(memory.lwu(clock), otherBits);
                }
            } finally {
                emulator.stop();
            }
        });

        it(`arbitrates the shared system semaphore between the main CPU and Media Engine on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const {state: mainCpu} = threadManager.create('System register semaphore', 0, 0x20, 0x2000);
                const {memory, call, modules} = syscallFixture(interpreted, context, mainCpu);
                const sysreg = (nid: number) => call('sceSysreg_driver', nid);
                const acquire = [0x0143E8A8, 0x45596E3F, 0x4643F826, 0x461B8077, 0xD83733C9];
                const release = [0xDB97C70E, 0x0CFD5A8A, 0x314A489C, 0x0E6301D0, 0xE65B0490];
                const semaphore = 0xbc100048, reset = 0xbc10004c, entry = 0xbfc00040, result = 0xbfc00200;
                for (const nid of acquire) {
                    assert.equal(sysreg(nid), 0);
                    assert.equal(memory.lwu(semaphore), 1);
                    assert.equal(sysreg(nid), 0);
                    memory.sw(semaphore, 0);
                }
                for (const nid of release) {
                    assert.equal(sysreg(acquire[0]), 0);
                    assert.equal(sysreg(nid), 0);
                    assert.equal(memory.lwu(semaphore), 0);
                }

                const meSyscall = (nid: number) => {
                    const fn = modules.getByName('sceSysreg_driver').getByNid(nid)!;
                    return (mainCpu.syscallManager.register(fn) << 6) | 0x0c;
                };
                const meAcquire = meSyscall(acquire[0]), meRelease = meSyscall(release[0]);
                const runMediaProgram = (...operations: number[]) => {
                    const program = [
                        ...operations,
                        0x3c1abfc0, 0xaf420200, // Store v0 in the boot mailbox.
                        0x1000ffff, 0,
                    ];
                    program.forEach((word, index) => memory.sw(entry + index * 4, word));
                    memory.sw(result, 0x13579bdf);
                    memory.sw(reset, 4);
                    memory.sw(reset, 0);
                    clock.advanceMicroseconds(500);
                    while (clock.runDue()) { }
                    return memory.lwu(result);
                };

                assert.equal(sysreg(acquire[0]), 0);
                assert.equal(runMediaProgram(meAcquire), 0xffffffff);
                assert.equal(runMediaProgram(meRelease), 0);
                assert.equal(memory.lwu(semaphore), 1);
                assert.equal(sysreg(release[0]), 0);

                assert.equal(runMediaProgram(meAcquire), 0);
                assert.equal(memory.lwu(semaphore), 2);
                assert.equal(sysreg(acquire[0]), 0xffffffff);
                assert.equal(sysreg(release[0]), 0);
                assert.equal(memory.lwu(semaphore), 2);
                memory.sw(semaphore, 3);
                assert.equal(memory.lwu(semaphore), 2);
                assert.equal(runMediaProgram(meRelease), 0);
                assert.equal(memory.lwu(semaphore), 0);
                memory.sw(semaphore, 2);
                assert.equal(memory.lwu(semaphore), 0);
                // The Media Engine can also take its own bit with a raw register write.
                assert.equal(runMediaProgram(0x3c09bc10, 0x240a0002, 0xad2a0048, 0x8d220048), 2);
                assert.equal(sysreg(acquire[0]), 0xffffffff);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

    it('updates the DMACPlus clock and the AVC power and reset registers through their driver imports', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {mediaEngine, moduleManager, threadManager} = emulator.context;
            const library = moduleManager.findByName('sceMePower_driver');
            assert.ok(library, 'sceMePower_driver must link');
            const {state} = threadManager.create('Media Engine power', 0, 0x20, 0x2000);
            const call = (nid: number, enabled: number) => {
                const fn = library!.getByNid(nid);
                assert.ok(fn);
                state.setGPR(4, enabled);
                state.setGPR(2, -1);
                fn.call(emulator.context, state);
                assert.equal(state.V0, 0);
            };
            const reset = 0x1c10004c, clock = 0x1c100050, power = 0x1c100070, mailbox = 0x1fc00718;
            mediaEngine.writeWord(reset, 0x34);
            mediaEngine.writeWord(clock, 0x81);
            mediaEngine.writeWord(power, 0x80);

            call(0xB6FE3E62, 1);
            assert.equal(mediaEngine.readWord(clock), 0x91);
            call(0x05B2C420, 1);
            assert.equal(mediaEngine.readWord(power), 0x84);
            assert.equal(mediaEngine.readWord(reset), 0x14);
            assert.equal(mediaEngine.readWord(mailbox), 4);

            call(0xB6FE3E62, 0);
            assert.equal(mediaEngine.readWord(clock), 0x81);
            call(0x05B2C420, 0);
            assert.equal(mediaEngine.readWord(power), 0x80);
            assert.equal(mediaEngine.readWord(reset), 0x34);
            assert.equal(mediaEngine.readWord(mailbox), 0);
        } finally {
            emulator.stop();
        }
    });
});

describe('PSP video decoder work memory', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`opens video decoder contexts and owns their Media Engine allocations on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager, mediaEngine} = emulator.context;
                const {state} = threadManager.create('Video decoder EDRAM', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, call} = syscallFixture(interpreted, emulator.context, state);
                const codec = (nid: number, ...args: number[]) => call('sceVideocodec', nid, ...args);
                const open = 0xC01EC829, get = 0x2D31F5B1, release = 0x4F160BF4, version = 0x26927D19;
                const first = 0x08830000, second = first + 0x100;
                assert.equal(codec(open, 0, 0), 0xffffffff);
                assert.equal(codec(open, first, 3), 0xffffffff);
                assert.equal(codec(open, first, 0), 0);
                assert.equal(codec(open, second, 1), 0);
                assert.equal(memory.lwu(first), 0x05100601);
                assert.equal(memory.lwu(first + 24), 0x3c2c);
                assert.equal(memory.lwu(second + 24), 0x264c);
                assert.equal(codec(version, first, 0), 0);
                assert.equal(memory.lwu(first + 4), 0x78);
                assert.equal(codec(release, first), 0x806201fe);
                assert.equal(codec(get, first, 0), 0);
                assert.equal(codec(get, second, 1), 0);
                const a = memory.lwu(first + 20), b = memory.lwu(second + 20);
                assert.equal(memory.lwu(first + 92), a);
                assert.equal(memory.lwu(second + 92), b);
                assert.equal((a | b) & 63, 0);
                assert.ok(a && b >= a + 0x3c2c);
                mediaEngine.writeLocalRam(b, new Uint8Array([0xA5]));
                assert.equal(codec(get, first, 0), 0x806201fe);
                assert.equal(codec(release, first), 0);
                assert.equal(memory.lwu(first + 20), 0);
                assert.equal(memory.lwu(first + 92), 0);
                assert.equal(codec(get, first, 0), 0);
                assert.equal(memory.lwu(first + 20), a);
                assert.equal(mediaEngine.readLocalRam(b, 1)?.[0], 0xA5);
                assert.equal(codec(release, second), 0);
                memory.sw(second + 24, 0xffffffff);
                assert.equal(codec(get, second, 1), 0x806201fe);
                assert.equal(memory.lwu(second + 20), 0);
                assert.equal(codec(release, first), 0);
            } finally {
                emulator.stop();
            }
        });
    }
});
