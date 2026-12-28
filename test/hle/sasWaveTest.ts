import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP SAS waveform voices', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`mixes square and triangle sources with guest pitch and volume on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            try {
                const thread = emulator.context.threadManager.create('SAS wave fixture', 0, 0x20, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, emulator.context, thread.state);
                const core = 0x08830000, output = core + 0x1000, grains = 64;
                const sas = (nid: number, ...args: number[]) => call('sceSasCore', nid, core, ...args);
                const square = 0xD5EBBBCD, triangle = 0xA232CBE6;
                const envelopeMax = 0x40000000;
                const mix = async () => {
                    sas(0xA3589D81, output);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    assert.equal(state.V0, 0);
                };
                const left = (frame: number) => memory.lh(output + frame * 4);
                const right = (frame: number) => memory.lh(output + frame * 4 + 2);

                assert.equal(sas(square, 0, 20), SceKernelErrors.ERROR_SAS_NOT_INIT);
                assert.equal(sas(0x42778A9F, grains, 32, 0, 44100), 0);
                assert.equal(call('sceSasCore', square, core + 4, 0, 20), SceKernelErrors.ERROR_SAS_INVALID_ADDRESS);
                assert.equal(call('sceSasCore', square, core + 64, 0, 20), SceKernelErrors.ERROR_SAS_NOT_INIT);
                assert.equal(sas(triangle, 32, 50), SceKernelErrors.ERROR_SAS_INVALID_VOICE);
                assert.equal(sas(square, 0, 20), 0);
                assert.equal(sas(square, 0, 101), SceKernelErrors.ERROR_SAS_INVALID_PARAMETER);
                assert.equal(sas(0x440CA7D8, 0, 0x1000, 0x800, 0, 0), 0);
                assert.equal(sas(0xAD84D37F, 0, 8820), 0);
                assert.equal(sas(0x019B25EB, 0, 0xf, envelopeMax, 0, 0, envelopeMax), 0);
                assert.equal(sas(0x76F01ACA, 0), 0);
                await mix();
                assert.ok(Array.from({length: 33}, (_, frame) => left(frame)).every(value => value === 0));
                assert.equal([33, 34, 35, 36, 37, 38].map(left).join(), '-32768,-32768,-32768,-32768,32767,-32768');
                assert.equal(right(37), 16383);
                assert.equal(right(38), -16384);
                await emulator.saveState();
                await mix();
                const nextGrain = memory.readBytes(output, grains * 4).slice();
                await emulator.loadState();
                assert.equal(sas(0x787D04D5, 1, 1), 0);
                await mix();
                assert.ok(memory.readBytes(output, grains * 4).every(byte => byte === 0));
                assert.equal(sas(0x787D04D5, 1, 0), 0);
                await mix();
                assert.equal([0, 1, 2, 3, 4].map(left).join(), '-32768,-32768,-32768,32767,-32768');
                assert.ok(memory.readBytes(output, grains * 4).every((byte, index) => byte === nextGrain[index]));

                assert.equal(sas(0xAD84D37F, 0, 11025), 0);
                assert.equal(sas(triangle, 0, 50), 0);
                await mix();
                assert.equal([0, 1, 2, 3, 4, 5].map(left).join(), '-32768,0,32767,0,-32768,0');
                assert.equal(sas(0xA0CF2FA4, 0), 0);
                await mix();
                assert.equal(sas(0x68A46B95) & 1, 1);
                assert.equal(left(1), 0);
            } finally { emulator.stop(); }
        });
    }
});
