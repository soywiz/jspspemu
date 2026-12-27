import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP character conversion', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`advances guest cursors in UTF-8, UTF-16 and Shift-JIS on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const ccc = (nid: number, ...args: number[]) => call('sceCcc', nid, ...args);
            const cursor = 0x08820000, input = cursor + 0x100;
            const samples = [
                {encode: 0x92C05851, decode: 0xC6A8BEE2, count: 0xB7D3C112, code: 0x1F600, bytes: [0xf0, 0x9f, 0x98, 0x80]},
                {encode: 0x8406F469, decode: 0xE0CF8091, count: 0x4BDEB2A8, code: 0x1F600, bytes: [0x3d, 0xd8, 0x00, 0xde]},
                {encode: 0x068C4320, decode: 0x953E6C10, count: 0xD9392CCB, code: 0x2422, bytes: [0x82, 0xa0]},
            ];
            for (const {encode, decode, count, code, bytes} of samples) {
                memory.getPointerU8Array(input, 16).fill(0);
                memory.sw(cursor, input);
                const end = ccc(encode, cursor, code);
                if (encode !== 0x8406F469) assert.equal(end, input + bytes.length);
                assert.equal(memory.lwu(cursor), input + bytes.length);
                assert.equal(memory.getPointerU8Array(input, bytes.length).join(), bytes.join());
                assert.equal(ccc(count, input), 1);
                memory.sw(cursor, input);
                assert.equal(ccc(decode, cursor), code);
                assert.equal(memory.lwu(cursor), input + bytes.length);
            }
            ccc(0x17E1D813, 0xfffd);
            memory.getPointerU8Array(input, 3).set([0xe2, 0x61, 0]);
            memory.sw(cursor, input);
            assert.equal(ccc(0xC6A8BEE2, cursor), 0xfffd);
            assert.equal(memory.lwu(cursor), input + 1);
            assert.equal(ccc(0xC6A8BEE2, cursor), 0x61);
        });

        it(`looks up UCS and JIS characters in the guest tables on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const ccc = (nid: number, ...args: number[]) => call('sceCcc', nid, ...args);
            const jisTable = 0x08840000, ucsTable = 0x08860000;
            memory.sh(jisTable + 0x2422 * 2, 0x3042);
            memory.sh(ucsTable + 0x3042 * 2, 0x2422);
            memory.sh(ucsTable + 0x3043 * 2, 0);
            ccc(0xB4D1CBBF, jisTable, ucsTable);
            assert.equal(ccc(0x70ECAA10, 0x3042, 0x3f), 0x2422);
            assert.equal(ccc(0xFB7846E2, 0x2422, 0xfffd), 0x3042);
            assert.equal(ccc(0x70ECAA10, 0x3043, 0x12345), 0x2345);
            assert.equal(ccc(0x70ECAA10, 0x1f600, 0x3f), 0x3f);
        });
    }
});
