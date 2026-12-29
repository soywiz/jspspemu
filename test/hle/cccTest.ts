import {Emulator} from '../../src/emu/emulator';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP character conversion', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`validates individual characters through all seven sceCcc imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const {state} = context.threadManager.create('Character validation', 0, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, state);
                const cases = [
                    {nid: 0x90521AC5, valid: [0, 0x7f, 0xc280, 0xe0a080, 0xefbbbf, 0xf09f9880, 0xf48fbfbf],
                        invalid: [0x80, 0xc080, 0xc2, 0xc261, 0xe08080, 0xeda080, 0xf48fbf, 0xf4908080, 0xf5808080, 0x4142]},
                    {nid: 0xCC0A8BDA, valid: [0, 0xd7ff, 0xe000, 0xffff, 0xd800dc00, 0xd83dde00, 0xdbffdfff],
                        invalid: [0xd800, 0xdfff, 0x110000, 0xd8000041, 0xde00d83d, 0x00410042]},
                    {nid: 0x67BF0D19, valid: [0, 0x7f, 0xa1, 0xdf, 0x8140, 0x82a0, 0xefc0],
                        invalid: [0x80, 0x81, 0xa0, 0xe0, 0x813f, 0x817f, 0x81fd, 0xf040, 0x14140]},
                    {nid: 0xA2D5D209, valid: [0, 0x7f, 0xa1, 0xdf, 0x2121, 0x2422, 0x7e7e],
                        invalid: [0x80, 0xe0, 0x2021, 0x2120, 0x7f21, 0x217f, 0x12121]},
                    {nid: 0x76E33E9C, valid: [0, 0xd7ff, 0xe000, 0xffff],
                        invalid: [0xd800, 0xdfff, 0x10000, 0xffffffff]},
                    {nid: 0xD2B18485, valid: [0, 0xd7ff, 0xe000, 0x10000, 0x10ffff],
                        invalid: [0xd800, 0xdfff, 0x110000, 0xffffffff]},
                    {nid: 0xBD11EEF3, valid: [0, 0x41, 0x1f600, 0x10ffff],
                        invalid: [0xd800, 0xdfff, 0x110000, 0xffffffff]},
                ];
                for (const {nid, valid, invalid} of cases) {
                    for (const value of valid) assert.equal(call('sceCcc', nid, value), 1, `0x${nid.toString(16)} accepts 0x${value.toString(16)}`);
                    for (const value of invalid) assert.equal(call('sceCcc', nid, value), 0, `0x${nid.toString(16)} rejects 0x${value.toString(16)}`);
                }
            } finally {
                emulator.stop();
            }
        });
    }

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
