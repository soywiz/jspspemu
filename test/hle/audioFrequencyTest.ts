import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP audio frequency and aliases', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`uses the selected mixer rate for guest PCM and default SRC on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('PCM output', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const audio = (nid: number, ...args: number[]) => call('sceAudio', nid, ...args);
                const buffer = 0x08830000;
                memory.memset(buffer, 0, 4 * 512);
                const rates: number[] = [];
                emulator.audio.onPlayDataAsync.add(id => {
                    rates.push(emulator.audio.getChannelFrequency(id));
                    return Promise.resolve(0);
                });

                assert.equal(audio(0x5EC81C55, 0, 192, 0), 0);
                assert.equal(audio(0xA2BEAA6C, 48000), 0);
                assert.equal(audio(0x9DB844C6, 22050), SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY);
                assert.equal(audio(0x8C1009B2, 0, 32768, buffer), 192);
                assert.equal(rates[0], 48000);
                assert.equal(audio(0xB011922F, 0), 128);
                clock.advanceMicroseconds(2750);
                assert.equal(audio(0xB011922F, 0), 0);

                // Output2 reserves SRC with a rate of zero, which follows the mixer.
                assert.equal(audio(0x01562BA3, 512), 0);
                assert.equal(audio(0x2D53F36E, 32768, buffer), 512);
                assert.equal(rates[1], 48000);
                clock.advanceMicroseconds(11000);
                assert.equal(audio(0x43196845), 0);

                assert.equal(audio(0x9DB844C6, 44100), 0);
                assert.equal(audio(0x8C1009B2, 0, 32768, buffer), 192);
                assert.equal(rates[2], 44100);
                clock.advanceMicroseconds(2750);
                assert.equal(audio(0xB011922F, 0), 64);
                assert.equal(audio(0x38553111, 512, 22050, 2), 0);
                assert.equal(audio(0x2D53F36E, 32768, buffer), 512);
                assert.equal(rates[3], 22050);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`shares routing and Vaudio driver state between import libraries on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const thread = threadManager.create('Audio library aliases', 0, 0x20, 0x2000);
                const {call, modules} = syscallFixture(interpreted, emulator.context, thread.state);
                assert.equal(call('sceAudio', 0x36FD8AA9, 3), 0);
                assert.equal(call('sceAudioRouting', 0x39240E7D), 3);
                assert.equal(call('sceAudioRouting', 0xBB548475, 1), 0);
                assert.equal(call('sceAudio', 0x28235C56), 1);
                assert.equal(call('sceAudio', 0xBB548475, 2), SceKernelErrors.ERROR_AUDIO_ROUTING_INVALID_MODE);
                assert.equal(call('sceAudio', 0x39240E7D), 3);

                for (const nid of [0x03B6807D, 0x67585DFD, 0x8986295E]) {
                    assert.equal(modules.getByName('sceVaudio_driver').getByNid(nid), modules.getByName('sceVaudio').getByNid(nid));
                }
                call('sceVaudio_driver', 0x03B6807D, 256, 44100, 2);
                threadManager.clock.advanceMicroseconds(300);
                while (threadManager.clock.runDue()) { }
                assert.equal(thread.state.V0, 0);
                assert.equal(call('sceVaudio', 0x03B6807D, 256, 44100, 2), SceKernelErrors.ERROR_BUSY);
                assert.equal(call('sceVaudio', 0x67585DFD), 0);
                assert.equal(call('sceVaudio_driver', 0x8986295E, 32768, 0), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED);
            } finally {
                emulator.stop();
            }
        });
    }
});
