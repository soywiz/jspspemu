import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP digest and SFMT libraries', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`uses the driver digest NIDs and guest work buffer on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const input = 0x08820000, work = input + 0x100, output = input + 0x200;
            const hex = (length: number) => Buffer.from(memory.getPointerU8Array(output, length)).toString('hex');
            memory.getPointerU8Array(input, 3).set([0x61, 0x62, 0x63]);
            assert.equal(call('sceMd5', 0x98E31A9E, input, 3, output), 0);
            assert.equal(hex(16), '900150983cd24fb0d6963f7d28e17f72');
            assert.equal(call('sceMd5', 0x19884A15, work), 0);
            assert.equal(call('sceMd5', 0xA30206C2, work, input, 1), 0);
            assert.equal(call('sceMd5', 0xA30206C2, work, input + 1, 2), 0);
            assert.equal(call('sceMd5', 0x4876AFFF, work, output), 0);
            assert.equal(hex(16), '900150983cd24fb0d6963f7d28e17f72');
            assert.equal(call('sceSha1', 0xB94ACDAE, input, 3, output), 0);
            assert.equal(hex(20), 'a9993e364706816aba3e25717850c26c9cd0d89d');
            assert.ok(call('sceSha1', 0xB94ACDAE, 0, 3, output) !== 0);
            assert.equal(hex(20), 'a9993e364706816aba3e25717850c26c9cd0d89d');
        });

        it(`writes SHA-256 digests through the firmware import on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const input = 0x08820001, output = 0x08820201;
            const digest = (address: number, size: number, destination: number) => call('sceSha256', 0x318A350C, address, size, destination);
            const hex = (address: number) => Buffer.from(memory.readBytes(address, 32)).toString('hex');
            const message = new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq');
            const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
            const expected = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';
            memory.writeUint8Array(input, message);
            memory.memset(output - 1, 0x5a, 34);
            assert.equal(digest(input, 0, output), 0);
            assert.equal(hex(output), empty);
            assert.equal(digest(input, -1, output), 0xffffffff);
            assert.equal(digest(0, 0, output), 0xffffffff);
            assert.equal(digest(0x00013ff0, message.length, output), 0xffffffff);
            assert.equal(hex(output), empty);
            assert.equal(digest(input, message.length, 0x00013ff0), 0xffffffff);
            assert.equal(digest(input, message.length, output), 0);
            assert.equal(hex(output), expected);
            assert.equal(memory.lbu(output - 1), 0x5a);
            assert.equal(memory.lbu(output + 32), 0x5a);
            assert.equal(digest(input, message.length, input), 0);
            assert.equal(hex(input), expected);
        });

        it(`matches PPSSPP SFMT scalar and bulk vectors on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const work = 0x08820000, output = 0x08822000, seeds = 0x08824000;
            const invoke = (nid: number, ...args: number[]) => call('sceSfmt19937', nid, work, ...args);
            const init = () => assert.equal(invoke(0x161ACEB2, 1234), 0);
            // Vectors from PPSSPP 29f0a23 ext/sfmt19937 with SFMT_MEXP=19937.
            init();
            assert.equal(invoke(0xB33FE749), 0xcd0d0032);
            assert.equal(invoke(0xB33FE749), 0x5d47f5d7);
            init();
            assert.equal(invoke(0xD5AC9F99), 0xcd0d0032);
            assert.equal(state.getGPR(3) >>> 0, 0x5d47f5d7);

            memory.getPointerU32Array(seeds, 16).set([0x1234, 0x5678, 0x9abc, 0xdef0]);
            assert.equal(invoke(0xDD5A5D6C, seeds, 4), 0);
            assert.equal(invoke(0xB33FE749), 0xae16840f);
            assert.equal(invoke(0xB33FE749), 0xe79bc649);

            init();
            memory.sw(output, -2);
            assert.equal(invoke(0xDB025BFA, output, 625), 0xFFFFFFFF);
            assert.equal(memory.lw(output), -2);
            assert.equal(invoke(0xDB025BFA, output, 628), 0);
            assert.equal(memory.lwu(output), 0xcd0d0032);
            assert.equal(memory.lwu(output + 627 * 4), 0x55bdc64f);
            assert.equal(invoke(0xB33FE749), 0x037c142e);

            init();
            assert.equal(invoke(0xEE2938C4, output, 312), 0);
            assert.equal(memory.lwu(output + 311 * 8), 0x485e3509);
            assert.equal(memory.lwu(output + 311 * 8 + 4), 0x993b14e5);
            assert.equal(invoke(0xD5AC9F99), 0xe870c52d);
            assert.equal(state.getGPR(3) >>> 0, 0x6162c162);
        });
    }
});
