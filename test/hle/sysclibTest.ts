import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP Sysclib', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`calls the PAF memory and formatting exports through their guest imports on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const paf = (nid: number, ...args: number[]) => call('scePaf', nid, ...args);
            const aligned = paf(0x0C2CD696, 1024, 33);
            const source = paf(0x0FCDFA1E, 33);
            const output = paf(0x0FCDFA1E, 64);
            assert.ok(memory.isValidRange(aligned, 33) && memory.isValidRange(source, 33) && memory.isValidRange(output, 64));
            assert.equal(aligned % 1024, 0);
            assert.equal(paf(0x0C2CD696, 3, 33), 0);
            assert.equal(paf(0x0FCDFA1E, -1), 0);
            const write = (address: number, value: string) => memory.getPointerStream(address)!.writeStringz(value);
            const read = (address: number) => memory.getPointerStream(address)!.readStringz();
            write(source, 'test');
            for (const nid of [0xBB89C9EA, 0xD9E2D6E1]) {
                assert.equal(paf(nid, output, 0xa5, 16), output);
                assert.equal(memory.lwu(output + 12), 0xa5a5a5a5);
            }
            for (const nid of [0x9A418CCC, 0xB4652CFE]) {
                memory.sw(output, 0);
                assert.equal(paf(nid, output, source, 5), output);
                assert.equal(read(output), 'test');
            }
            for (const nid of [0x9CD6C5F4, 0xB05D9677]) {
                assert.equal(paf(nid, output, source, 5), 0);
                assert.equal(paf(nid, output + 1, source, 1) | 0, 'e'.charCodeAt(0) - 't'.charCodeAt(0));
            }
            for (const nid of [0x1F02DD65, 0x706ABBFF]) {
                memory.memset(output, 0xa5, 16);
                assert.equal(paf(nid, output, source, 8), output);
                assert.equal(read(output), 'test');
                assert.equal(memory.lwu(output + 4), 0);
                assert.equal(memory.lwu(output + 8), 0xa5a5a5a5);
            }
            write(source, ' -0x2ax');
            assert.equal(paf(0x3C4BC2CD, source, output, 0), 0xffffffd6);
            assert.equal(memory.lwu(output), source + 6);
            write(source, '%lld:%s');
            write(aligned, 'ok');
            assert.equal(paf(0xA138A376, output, source, -3, -1, aligned), 5);
            assert.equal(read(output), '-3:ok');

            paf(0x71B92320, aligned + 1);
            const next = paf(0x0C2CD696, 1024, 33);
            assert.ok(next > aligned);
            paf(0x71B92320, aligned);
            assert.equal(paf(0x0C2CD696, 1024, 33), aligned);
            paf(0x71B92320, source);
            assert.equal(paf(0x0FCDFA1E, 33), source);
        });

        it(`copies, compares and searches guest buffers on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysclibForKernel', nid, ...args);
            const user = (nid: number, ...args: number[]) => call('SysclibForUser', nid, ...args);
            const src = 0x08820000, dst = src + 0x100, other = src + 0x200;
            const write = (address: number, value: string) => memory.getPointerStream(address)!.writeStringz(value);
            const read = (address: number) => memory.getPointerStream(address)!.readStringz();
            write(src, 'banana');
            write(other, 'BANANA');
            assert.equal(kernel(0x10F3BB61, dst, 0xAB, 16), dst);
            assert.equal(memory.lwu(dst), 0xABABABAB);
            assert.equal(kernel(0xAB7592FF, dst, src, 7), dst);
            assert.equal(kernel(0x81D0D1F7, dst, src, 7), 0);
            assert.equal(kernel(0xA48D2592, dst + 1, dst, 7), 0);
            assert.equal(read(dst), 'bbanana');
            kernel(0x86FEFCE9, dst, 16);
            assert.equal(memory.lwu(dst + 12), 0);

            assert.equal(kernel(0xEC6F1CF2, dst, src), dst);
            assert.equal(kernel(0xC0AB8932, dst, src), 0);
            assert.equal(kernel(0x7AB35214, dst, other, 0), 0);
            assert.equal(kernel(0x52DF196C, dst), 6);
            assert.equal(kernel(0x90C5573D, dst, 3), 3);
            assert.equal(kernel(0x476FD94A, dst, other), dst);
            assert.equal(read(dst), 'bananaBANANA');
            assert.equal(kernel(0xB49A7697, dst, src, 9), dst);
            assert.equal(memory.getPointerU8Array(dst + 6, 4).join(), '0,0,0,65');
            write(other, 'ana');
            assert.equal(kernel(0x0D188658, src, other), src + 1);
            assert.equal(kernel(0xB1DC2AE8, src, 0x61), src + 1);
            assert.equal(kernel(0x4C0E0274, src, 0x61), src + 5);
            assert.equal(kernel(0xB1DC2AE8, src, 0), src + 6);
            write(other, 'BANANA');
            assert.equal(user(0xBC7554DF, src, other), 0);
            assert.equal(user(0xAC7554DF, src, other, 3), 0);
            assert.equal(user(0x7F8A6F23, src, other, 6), 1);

            write(src, '  -0x2ax');
            assert.equal(kernel(0x47DD934D, src, dst, 0), 0xFFFFFFD6);
            assert.equal(memory.lwu(dst), src + 7);
            write(src, '4294967296!');
            assert.equal(kernel(0x6A7900E1, src, dst, 10), 0xFFFFFFFF);
            assert.equal(memory.lwu(dst), src + 10);
            assert.equal(kernel(0x32C767F2, 0x41), 0x41);
            assert.equal(kernel(0x3EC5BBF6, 0x41), 0x61);
            assert.equal(kernel(0xCE2F7487, 0x61), 0x41);
        });

        it(`formats wide arguments and implements unsigned division on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysclibForKernel', nid, ...args);
            const fmt = 0x08820000, dst = fmt + 0x100;
            memory.getPointerStream(fmt)!.writeStringz('%llu %08X');
            assert.equal(kernel(0x7661E728, dst, fmt, -1, -1, 0x1234), 29);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), '18446744073709551615 00001234');
            memory.getPointerStream(fmt)!.writeStringz('%llu');
            assert.equal(kernel(0xC2145E80, dst, 6, fmt, 0, -1, -1), 20);
            assert.equal(memory.getPointerStream(dst)!.readStringz(), '18446');
            assert.equal(kernel(0xC2145E80, 0, 0, fmt, 0, -1, -1), 20);
            assert.equal(kernel(0x7DEE14DE, -1, -1, 10, 0), 0x99999999);
            assert.equal(state.getGPR(3) >>> 0, 0x19999999);
            assert.equal(kernel(0x5E8E5F42, -1, -1, 10, 0), 5);
            assert.equal(state.getGPR(3), 0);
        });

        it(`releases aligned user allocations through both exported NIDs on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const user = (nid: number, ...args: number[]) => call('SysclibForUser', nid, ...args);
            const address = user(0xB19C939A, 1024, 33);
            assert.ok(memory.isValidRange(address, 33));
            assert.equal(address % 1024, 0);
            assert.equal(user(0xB19C939A, 3, 33), 0);
            assert.equal(user(0xA65E8BC4, address), 0);
            assert.equal(user(0xB19C939A, 1024, 33), address);
            assert.equal(user(0x12BC667F, address), 0);
            const generic = user(0x4C0FE24C, 33);
            assert.ok(memory.isValidRange(generic, 33));
            assert.equal(user(0xA65E8BC4, generic), 0);
            assert.equal(user(0x4C0FE24C, 33), generic);
        });
    }
});
