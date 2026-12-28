import {Config} from '../../src/hle/config';
import {EmulatorContext} from '../../src/emu/context';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {PspLanguages} from '../../src/hle/structs';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP local NP profile', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`returns the local profile and writes only the guest record on the ${backend}`, () => {
            const context = new EmulatorContext();
            const config = context.config = new Config();
            config.nickname = 'Local-Console_01';
            config.language = PspLanguages.SPANISH;
            const {memory, state, call} = syscallFixture(interpreted, context);
            const np = (nid: number, ...args: number[]) => call('sceNp', nid, ...args);
            const base = 0x08830000, country = base + 224, region = country + 8;
            const invalid = 0x80550003;
            assert.equal(np(0x4B5C71C8, base), 0);
            assert.equal(memory.getPointerStream(base, 20)!.readStringz(), 'Local-Console_01');
            assert.equal(np(0x857B47D3), 0);
            config.nickname = 'Changed-Profile';
            state.insideInterrupt = true;
            assert.equal(np(0x857B47D3), SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT);
            assert.equal(np(0x37E1E274), SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT);
            state.insideInterrupt = false;
            for (const [nid, size] of [[0x4B5C71C8, 20], [0x633B5F71, 36], [0x7E0864DF, 216]]) {
                memory.memset(base - 1, 0xA5, size + 2);
                assert.equal(np(nid, 0), invalid);
                assert.equal(np(nid, base), 0);
                assert.equal(memory.getPointerStream(base, size)!.readStringz(), 'Local-Console_01');
                assert.ok(memory.readBytes(base + 16, size - 16).every(byte => byte === 0));
                assert.equal(memory.lbu(base - 1), 0xA5);
                assert.equal(memory.lbu(base + size), 0xA5);
            }
            assert.equal(np(0x37E1E274), 0);
            assert.equal(np(0x4B5C71C8, base), 0);
            assert.equal(memory.getPointerStream(base, 20)!.readStringz(), 'Changed-Profile');
            config.nickname = 'invalid nickname!';
            assert.equal(np(0x857B47D3), 0);
            config.nickname = 'Next-Profile';
            assert.equal(np(0x4B5C71C8, base), 0);
            assert.ok(memory.readBytes(base, 20).every(byte => byte === 0));
            assert.equal(np(0x857B47D3), 0);
            assert.equal(np(0x4B5C71C8, base), 0);
            assert.equal(memory.getPointerStream(base, 20)!.readStringz(), 'Next-Profile');
            memory.memset(country, 0xA5, 16);
            assert.equal(np(0xA0BE3C4B, country, 0), invalid);
            assert.equal(memory.lwu(country), 0xA5A5A5A5);
            assert.equal(np(0xA0BE3C4B, country, region), 0);
            assert.equal(memory.getPointerStream(country, 4)!.readStringz(), 'us');
            assert.equal(memory.getPointerStream(region, 4)!.readStringz(), 'c9');
            assert.equal(memory.lwu(region + 4), 0xA5A5A5A5);

            memory.memset(base, 0xA5, 20);
            assert.equal(np(0xCDCC21D3, base), 0);
            assert.equal(memory.lwu(base), 3082);
            assert.ok(memory.readBytes(base + 4, 12).every(byte => byte === 0));
            assert.equal(memory.lwu(base + 16), 0xA5A5A5A5);
            assert.equal(np(0xBB069A87, base, base + 1), invalid);
            assert.equal(memory.lwu(base), 3082);
            assert.equal(np(0xBB069A87, base, base + 4), 0);
            assert.equal(memory.lwu(base), 0);
            assert.equal(memory.lwu(base + 4), 24);
            assert.equal(np(0x1D60AE4B, base + 8), 0);
            assert.equal(memory.lwu(base + 8), 0);
            config.parentalLevel = 5;
            assert.equal(np(0xBB069A87, base, base + 4), 0);
            assert.equal(memory.lwu(base), 1);
            assert.equal(np(0x1D60AE4B, base + 8), 0);
            assert.equal(memory.lwu(base + 8), 1);
            assert.equal(np(0x37E1E274), 0);
        });
    }
});
