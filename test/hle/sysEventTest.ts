import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';

describe('PSP system event handlers', () => {
    it('links and removes registered guest handlers and records the caller global pointer', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            const library = moduleManager.getByName('sceSysEventForKernel');
            const state = threadManager.create('system event test', 0, 0x20, 0x2000).state;
            const call = (nid: number, address = 0) => {
                state.setGPR(4, address);
                library.getByNid(nid).call(emulator.context, state);
                return state.V0 >>> 0;
            };
            const register = 0xCD9E4BB5, unregister = 0xD7D3FDCD, refer = 0x68D55505, isRegistered = 0xAEB300AE;
            const first = 0x08802000, second = first + 0x40;
            assert.equal(call(refer), 0);
            assert.equal(call(register, first + 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            memory.sb(first + 20, 1);
            state.GP = 0x08900000;
            assert.equal(call(register, first), 0);
            assert.equal(memory.lwu(first + 16), state.GP);
            assert.equal(memory.lbu(first + 20), 0);
            assert.equal(call(register, first | 0x40000000), SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER);
            assert.equal(call(register, second), 0);
            assert.equal(call(refer), second);
            assert.equal(memory.lwu(second + 24), first);
            assert.equal(call(isRegistered, first), 1);
            memory.sw(first + 24, second);
            assert.equal(call(isRegistered, second + 0x40), 0);
            memory.sw(first + 24, 0);

            memory.sb(first + 20, 1);
            assert.equal(call(unregister, first), 0xffffffff);
            assert.equal(call(isRegistered, first), 1);
            memory.sb(first + 20, 0);
            assert.equal(call(unregister, first), 0);
            assert.equal(memory.lwu(second + 24), 0);
            assert.equal(call(unregister, first), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
            assert.equal(call(unregister, second), 0);
            assert.equal(call(refer), 0);
        } finally {
            emulator.stop();
        }
    });
});
