import {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceUsbGps} from '../../src/hle/module/sceUsbGps';
import {assert, describe, it} from '../@microtest';

describe('USB GPS', () => {
    it('opens and closes the receiver without reporting a position fix', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const gps = emulator.context.moduleManager.getByName('sceUsbGps');
            for (const nid of [0x9F267D34, 0x7C16AC3A, 0x934EC2B2, 0x6EED4811]) assert.ok(gps.getByNid(nid));
            const receiver = gps.getInstance(sceUsbGps)!;
            const {memory} = emulator;
            const state = 0x08802000, position = state + 4, satellites = position + 64;
            memory.memset(state, 0xaa, 4 + 64 + 200);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 0);
            assert.equal(receiver.sceUsbGpsOpen(), 0);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 1);
            const lastWord = Memory.MAIN_OFFSET + memory.mainRamSize - 4;
            assert.equal(receiver.sceUsbGpsGetData(position, lastWord), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(memory.lbu(position), 0xaa);
            assert.equal(receiver.sceUsbGpsGetData(position, satellites), 0);
            assert.ok(memory.readBytes(position, 48).every(byte => byte === 0));
            assert.ok(memory.readBytes(satellites, 196).every(byte => byte === 0));
            assert.equal(memory.lbu(position + 48), 0xaa);
            assert.equal(memory.lbu(satellites + 196), 0xaa);
            assert.equal(receiver.sceUsbGpsGetData(0, 0), 0);
            assert.equal(receiver.sceUsbGpsClose(), 0);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 0);
        } finally {
            emulator.stop();
        }
    });
});
