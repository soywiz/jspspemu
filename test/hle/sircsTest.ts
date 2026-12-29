import type {InfraredTransmission} from '../../src/core/infrared';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP SIRCS transmitter', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`emits Sony infrared bursts from firmware imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const {state} = context.threadManager.create('SIRCS guest', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, state);
                const transmissions: InfraredTransmission[] = [];
                emulator.onInfraredTransmission.add(transmission => transmissions.push(transmission));
                const address = 0x08830000, sendNid = 0x71EEF62D;
                const send = (count: number, destination = address, library = 'sceSircs') =>
                    call(library, sendNid, destination, count);
                const packet = (bits: number, command: number, device: number) =>
                    memory.sw(address, bits | (command << 8) | (device << 16));

                packet(12, 0x52, 9); // The word 1234 measured by the hardware test.
                assert.equal(send(3), 0);
                assert.equal(transmissions.length, 1);
                assert.equal(transmissions[0].count, 3);
                assert.equal(transmissions[0].carrierHz, 40000);
                assert.equal(transmissions[0].frame.join(','), [
                    2400, 600, 600, 600, 1200, 600, 600, 600, 600, 600, 1200, 600, 600, 600,
                    1200, 600, 1200, 600, 600, 600, 600, 600, 1200, 600, 600, 25200,
                ].join(','));
                assert.equal(memory.lwu(address), 0x0009520c);

                packet(15, 0x80, 0x0180);
                assert.equal(send(1, address, 'sceSircs_driver'), 0);
                assert.equal(transmissions[1].frame.length, 32);
                assert.equal(transmissions[1].frame[2], 600);
                assert.equal(transmissions[1].frame[30], 1200);
                assert.equal(transmissions[1].frame.reduce((sum, duration) => sum + duration, 0), 45000);

                packet(20, 1, 0x9000);
                assert.equal(send(20), 0);
                assert.equal(transmissions[2].count, 20);
                assert.equal(transmissions[2].frame.length, 42);
                assert.equal(transmissions[2].frame[2], 1200);
                assert.equal(transmissions[2].frame[40], 1200);
                assert.equal(transmissions[2].frame.reduce((sum, duration) => sum + duration, 0), 45000);

                assert.equal(send(0), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(send(-1), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(send(1, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(send(1, address + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                packet(16, 1, 0);
                assert.equal(send(1), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(transmissions.length, 3);
            } finally {
                emulator.stop();
            }
        });
    }
});
