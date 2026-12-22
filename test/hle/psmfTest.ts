import {readFileSync} from "fs";
import {Emulator} from "../../src/emu/emulator";
import {SceKernelErrors as Errors} from "../../src/hle/SceKernelErrors";
import {assert, describe, it} from "../@microtest";

describe('PSMF header imports', () => {
    const input = 0x08810000, handle = input + 0x1000, output = handle + 0x100, sp = handle + 0x200;
    const fixture = readFileSync('data/pspautotests/tests/video/psmfplayer/test_streams.pmf').subarray(0, 0x800);
    function run(test: (call: (nid: number, ...args: number[]) => number, emu: Emulator) => void) {
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, threadManager, moduleManager} = emu.context;
            const thread = threadManager.create('psmf', handle, 0x20);
            thread.state.SP = sp;
            threadManager.dispatchEnabled = false;
            memory.getPointerU8Array(input, fixture.length).set(fixture);
            memory.memset(output, 0x55, 20);
            const module = moduleManager.getByName('scePsmf');
            test((nid, ...args) => {
                const fn = module.getByNid(nid);
                assert.ok(fn);
                args.forEach((value, index) => thread.state.setGPR(4 + index, value));
                fn.call(emu.context, thread.state);
                return thread.state.V0 >>> 0;
            }, emu);
        } finally {
            emu.stop();
        }
    }

    it('queries a multi-track PMF before and after initializing the guest descriptor', () => run((call, emu) => {
        const m = emu.context.memory;
        m.memset(sp - 36, 0x55, 40);
        assert.equal(call(0x2673646b, input), 0);
        assert.equal(m.lwu(sp - 36), 0x55555555);
        assert.equal(m.lwu(sp - 32), 0);
        assert.equal(m.lwu(sp - 4), 0);
        assert.equal(m.lwu(sp), 0x55555555);
        assert.equal(call(0x5b70fcc1, input, output), 0);
        assert.equal(m.lwu(output), 0x800);
        assert.equal(call(0x9553cc91, input, output), 0);
        assert.equal(m.lwu(output), 0x40800);
        m.memset(handle, 0x55, 36);
        assert.equal(call(0xc22c8327, handle, input), 0);
        assert.equal(m.lwu(handle + 8), input);
        assert.equal(m.lwu(handle + 12), 0x40800);
        assert.equal(m.lwu(handle + 32), 0x55555555);
        assert.equal(call(0xe1283895, handle), 0x34313030);
        for (const [nid, expected] of [[0xb78eb9e9, 0x800], [0xa5ebfe81, 0x40800], [0x76d3aeba, 90000], [0xbd8ae0d8, 0xa145a]]) {
            assert.equal(call(nid, handle, output), 0);
            assert.equal(m.lwu(output), expected);
            assert.equal(m.lwu(output + 4), 0x55555555);
        }
    }));

    it('keeps stream selection in each guest descriptor, including a copied descriptor', () => run((call, emu) => {
        const m = emu.context.memory;
        assert.equal(call(0xc22c8327, handle, input), 0);
        assert.equal(call(0xeaed89cd, handle), 4);
        for (const [type, count] of [[0, 2], [1, 2], [2, 0], [15, 2], [99, 0]]) {
            assert.equal(call(0x68d42328, handle, type), count);
        }
        assert.equal(call(0x28240568, handle), 0);
        assert.equal(call(0x0ba514e5, handle, output), 0);
        assert.equal(m.lwu(output), 144);
        assert.equal(m.lwu(output + 4), 80);
        assert.equal(call(0xa83f7113, handle, output), Errors.ERROR_PSMF_INVALID_ID);
        assert.equal(call(0x4bc9bde0, handle, 1), 0);
        const copy = handle + 32;
        m.copy(handle, copy, 32);
        assert.equal(call(0x1e6d9013, handle, 1, 1), 0);
        assert.equal(call(0x28240568, handle), 3);
        assert.equal(call(0x28240568, copy), 1);
        assert.equal(call(0xc7db3a5b, handle, output, output + 4), 0);
        assert.equal(m.lwu(output), 1);
        assert.equal(m.lwu(output + 4), 1);
        assert.equal(call(0xc7db3a5b, copy, output, output + 4), 0);
        assert.equal(m.lwu(output), 0);
        assert.equal(m.lwu(output + 4), 1);
        assert.equal(call(0x0c120e1d, handle, 15, 0), 0);
        assert.equal(call(0x28240568, handle), 2);
        assert.equal(call(0xa83f7113, handle, output), 0);
        assert.equal(m.lwu(output), 2);
        assert.equal(m.lwu(output + 4), 2);
        assert.equal(call(0x0ba514e5, handle, output), Errors.ERROR_PSMF_INVALID_ID);
        assert.equal(call(0x0c120e1d, handle, 1, 2), Errors.ERROR_PSMF_INVALID_ID);
        assert.equal(call(0x28240568, handle), 2);
        assert.equal(call(0x1e6d9013, handle, 1, 5), 0);
        assert.equal(call(0x28240568, handle), Errors.ERROR_PSMF_INVALID_ID);
        assert.equal(call(0x4bc9bde0, handle, -1), Errors.ERROR_PSMF_INVALID_ID);
        assert.equal(call(0x28240568, handle), Errors.ERROR_PSMF_NOT_INITIALIZED);
    }));

    it('distinguishes PCM and userdata from ATRAC tracks in the same private stream', () => run((call, emu) => {
        const m = emu.context.memory;
        m.sb(input + 0xa3, 0x14);
        m.sb(input + 0xb3, 0x20);
        assert.equal(call(0xc22c8327, handle, input), 0);
        for (const [type, count] of [[1, 0], [2, 1], [3, 1], [15, 1]]) assert.equal(call(0x68d42328, handle, type), count);
        assert.equal(call(0x1e6d9013, handle, 2, 4), 0);
        assert.equal(call(0x28240568, handle), 2);
    }));

    it('looks up packed entry points by index and by the last timestamp not exceeding the target', () => run((call, emu) => {
        const m = emu.context.memory;
        const view = m.getPointerDataView(input, 0x800);
        view.setUint32(0x86, 0x100);
        view.setUint32(0x8a, 2);
        for (let i = 0; i < 2; i++) {
            const offset = 0x100 + i * 10;
            view.setUint8(offset, 10 + i);
            view.setUint8(offset + 1, 20 + i);
            view.setUint32(offset + 2, 90000 + i * 3003);
            view.setUint32(offset + 6, 30 + i);
        }
        assert.equal(call(0xc22c8327, handle, input), 0);
        assert.equal(call(0x7491c438, handle), 2);
        assert.equal(call(0x971a3a90, handle), 0);
        assert.equal(call(0x5f457515, handle, 89999), Errors.ERROR_PSMF_INVALID_TIMESTAMP);
        assert.equal(call(0x5f457515, handle, 93002), 0);
        assert.equal(call(0x5f457515, handle, 93003), 1);
        assert.equal(call(0x4e624a34, handle, -1, output), Errors.ERROR_PSMF_NOT_FOUND);
        assert.equal(call(0x4e624a34, handle, 2, output), Errors.ERROR_PSMF_NOT_FOUND);
        assert.equal(call(0x7c0e7ac3, handle, 89999, output), Errors.ERROR_PSMF_NOT_FOUND);
        assert.equal(m.lwu(output), 0x55555555);
        assert.equal(call(0x4e624a34, handle, 0, output), 0);
        assert.equal(m.lwu(output), 90000);
        assert.equal(call(0x7c0e7ac3, handle, 94000, output), 0);
        assert.equal(m.lwu(output), 93003);
        assert.equal(m.lwu(output + 4), 31);
        assert.equal(m.lwu(output + 8), 11);
        assert.equal(m.lwu(output + 12), 21);
        assert.equal(m.lwu(output + 16), 0x55555555);
        assert.equal(call(0x4bc9bde0, handle, 1), 0);
        assert.equal(call(0x971a3a90, handle), Errors.ERROR_PSMF_NOT_FOUND);
    }));

    it('bounds invalid addresses and corrupt track and entry counts before writing', () => run((call, emu) => {
        const m = emu.context.memory;
        assert.equal(call(0x2673646b, 0), Errors.ERROR_PSMF_NOT_FOUND);
        assert.equal(call(0xeaed89cd, handle), Errors.ERROR_PSMF_NOT_INITIALIZED);
        assert.equal(call(0xc22c8327, 0, input), Errors.ERROR_KERNEL_ILLEGAL_ADDR);
        assert.equal(call(0xc22c8327, handle + 1, input), Errors.ERROR_KERNEL_ILLEGAL_ADDR);
        assert.equal(call(0xc22c8327, handle, 0), Errors.ERROR_KERNEL_ILLEGAL_ADDR);
        const view = m.getPointerDataView(input, 0x800);
        view.setUint32(0x86, 0xfffffff0);
        view.setUint32(0x8a, 0xffffffff);
        assert.equal(call(0xc22c8327, handle, input), 0);
        assert.equal(call(0x971a3a90, handle), Errors.ERROR_PSMF_NOT_FOUND);
        assert.equal(call(0x7491c438, handle), 0);
        assert.equal(call(0xc7db3a5b, handle, output, 0), Errors.ERROR_KERNEL_ILLEGAL_ADDR);
        assert.equal(call(0x0ba514e5, handle, output + 2), Errors.ERROR_KERNEL_ILLEGAL_ADDR);
        assert.equal(m.lwu(output), 0x55555555);
        view.setUint16(0x80, 0xffff);
        assert.equal(call(0xc22c8327, handle, input), Errors.ERROR_PSMF_INVALID_VALUE);
        view.setUint16(0x80, 1);
        view.setUint32(8, 0);
        assert.equal(call(0xc22c8327, handle, input), Errors.ERROR_PSMF_INVALID_VALUE);
        view.setUint32(4, 0);
        assert.equal(call(0xc22c8327, handle, input), Errors.ERROR_PSMF_BAD_VERSION);
        view.setUint32(0, 0);
        assert.equal(call(0xc22c8327, handle, input), Errors.ERROR_PSMF_INVALID_PSMF);
    }));
});
