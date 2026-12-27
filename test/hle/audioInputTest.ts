import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceAudio} from '../../src/hle/module/sceAudio';
import {assert, describe, it} from '../@microtest';

describe('PSP audio input', () => {
    it('initializes audio capture through the extended guest import', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Audio input', 0, 0x20, 0x2000);
            const library = moduleManager.getByName('sceAudio');
            const audio = library.getInstance(sceAudio)!;
            const init = library.getByNid(0xE926D3FB);
            assert.ok(init, 'The extended audio input NID must be linked');
            const samples = thread.stackPartition.low + 64;
            assert.equal(audio.sceAudioInput(64, 44100, samples, thread), SceKernelErrors.ERROR_NOT_INITIALIZED);
            thread.state.setGPR(4, 0);
            init.call(emulator.context, thread.state);
            assert.equal(thread.state.V0 >>> 0, SceKernelErrors.ERROR_INVALID_POINTER);
            assert.equal(audio.sceAudioInput(64, 44100, samples, thread), SceKernelErrors.ERROR_NOT_INITIALIZED);

            const params = thread.stackPartition.low;
            memory.memset(params, 0, 24);
            thread.state.setGPR(4, params);
            init.call(emulator.context, thread.state);
            assert.equal(thread.state.V0, 0);
            assert.equal(audio.sceAudioInput(64, 44100, samples, thread), 64);
            assert.equal(audio.sceAudioPollInputEnd(), 1);
        } finally {
            emulator.stop();
        }
    });
});
