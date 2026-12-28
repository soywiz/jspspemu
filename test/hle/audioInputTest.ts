import {Emulator} from '../../src/emu/emulator';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceAudio} from '../../src/hle/module/sceAudio';
import {sceUsb} from '../../src/hle/module/sceUsbCam';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP audio input', () => {
    it('records mono PCM on the PSP clock and discards buffered samples on disconnect', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Audio input', 0, 0x20, 0x5000);
            const audio = moduleManager.getByName('sceAudio').getInstance(sceAudio)!;
            const usb = moduleManager.getByName('sceUsb').getInstance(sceUsb)!;
            const microphone = emulator.microphone;
            let token: number | undefined;
            microphone.onRequest = request => { token = request; };
            const params = thread.stackPartition.low;
            const destination = params + 64;
            assert.equal(audio.sceAudioInputInitEx(memory.getPointerStream(params, 24)), 0);
            usb.sceUsbStart('USBBusDriver', 0, 0);
            usb.sceUsbStart('USBMicDriver', 0, 0);
            usb.sceUsbActivate(0x25B);
            assert.ok(token !== undefined);
            assert.equal(usb.sceUsbGetState(), 0x212);
            microphone.receive({token: token!, connected: true});
            assert.equal(usb.sceUsbGetState(), 0x222);
            const samples = new Float32Array(128);
            for (let i = 0; i < samples.length; i++) samples[i] = i % 4 < 2 ? .5 : -.25;
            microphone.receive({token: token!, sampleRate: 44100, samples});

            memory.memset(destination, 0xa5, 129);
            assert.equal(audio.sceAudioInput(64, 22050, destination, thread), 64);
            threadManager.clock.advanceMicroseconds(2000);
            threadManager.clock.runDue();
            assert.equal(audio.sceAudioPollInputEnd(), 1);
            assert.equal(memory.readUInt8(destination), 0xa5);

            threadManager.clock.advanceMicroseconds(1000);
            threadManager.clock.runDue();
            assert.equal(audio.sceAudioPollInputEnd(), 0);
            const pcm = memory.getPointerStream(destination, 128)!;
            for (let i = 0; i < 32; i++) {
                assert.equal(pcm.readInt16(), 16384);
                assert.equal(pcm.readInt16(), -8192);
            }
            assert.equal(memory.readUInt8(destination + 128), 0xa5);

            // TalkMan uses a single capture of about 640 ms at 11,025 Hz.
            const longCapture = new Float32Array(7040 * 4).fill(.25);
            assert.equal(audio.sceAudioInput(7040, 11025, destination, thread), 7040);
            microphone.receive({token: token!, sampleRate: 44100, samples: longCapture});
            threadManager.clock.advanceMicroseconds(640000);
            while (threadManager.clock.runDue()) { }
            const lastSample = memory.getPointerStream(destination + (7040 - 1) * 2, 2)!;
            assert.equal(lastSample.readInt16(), 8192);

            const oldToken = token!;
            microphone.receive({token: oldToken, sampleRate: 44100, samples});
            usb.sceUsbDeactivate(0x25B);
            microphone.receive({token: oldToken, connected: true});
            assert.equal(microphone.connected, false);
            assert.equal(audio.sceAudioInput(64, 22050, destination, thread), 64);
            // A guest wake can be due ahead of the microphone completion.
            threadManager.clock.schedule(1, () => {});
            threadManager.clock.advanceMicroseconds(3000);
            while (threadManager.clock.runDue()) { }
            assert.ok(memory.readBytes(destination, 128).every(value => value === 0));
        } finally {
            emulator.stop();
        }
    });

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

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`captures and waits for USB microphone PCM through guest imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const thread = threadManager.create('USB mic', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const mic = (nid: number, ...args: number[]) => call('sceUsbMic', nid, ...args);
                const out = thread.stackPartition.low + 64;
                let token: number | undefined;
                emulator.microphone.onRequest = request => { token = request; };

                assert.equal(mic(0x5F7F368D, 64, 44100, 0), 0xFFFFFFFF);
                assert.equal(mic(0x5F7F368D, 65, 44100, out), 0x80243806);
                assert.equal(mic(0x5F7F368D, 0x100040, 44100, out), 0x80243806);
                assert.equal(mic(0x2E6DCDCD, 64, 48000, out), 0x8024380A);
                assert.equal(mic(0x06128E42), 0);

                memory.memset(out, 0xa5, 129);
                assert.equal(mic(0x5F7F368D, 64, 22050, out), 64);
                assert.ok(token !== undefined);
                emulator.microphone.receive({token: token!, connected: true});
                emulator.microphone.receive({token: token!, sampleRate: 44100, samples: new Float32Array(128).fill(-.25)});
                assert.equal(mic(0x06128E42), 1);
                assert.equal(mic(0x63400E20), 0);
                assert.equal(mic(0x5F7F368D, 64, 22050, out), SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY);
                mic(0xF899001C);
                assert.ok(thread.waitingPromise);
                threadManager.clock.advanceMicroseconds(2000);
                while (threadManager.clock.runDue()) { }
                assert.equal(memory.lbu(out), 0xa5);
                assert.ok(thread.waitingPromise);
                threadManager.clock.advanceMicroseconds(1000);
                while (threadManager.clock.runDue()) { }
                Microtask.execute();
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0);
                assert.equal(memory.readInt16(out), -8192);
                assert.equal(memory.readInt16(out + 126), -8192);
                assert.equal(memory.lbu(out + 128), 0xa5);
                assert.equal(mic(0x06128E42), 0);
                assert.equal(mic(0x63400E20), 64);

                mic(0x2E6DCDCD, 64, 44100, out);
                assert.ok(thread.waitingPromise);
                emulator.microphone.receive({token: token!, sampleRate: 44100, samples: new Float32Array(64).fill(.5)});
                threadManager.clock.advanceMicroseconds(1500);
                while (threadManager.clock.runDue()) { }
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 64);
                assert.equal(memory.readInt16(out), 16384);
                assert.equal(call('sceUsbMic_driver', 0x63400E20), 64);

                mic(0xF899001C);
                assert.ok(thread.waitingPromise);
                threadManager.clock.advanceMicroseconds(210);
                while (threadManager.clock.runDue()) { }
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0);
            } finally {
                emulator.stop();
            }
        });
    }
});

describe('PSP P3DA bridge', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`mixes guest mono PCM into bounded interleaved stereo on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const {state} = threadManager.create('P3DA mixer', 0, 0x20, 0x2000);
                threadManager.dispatchEnabled = false;
                const {memory, call} = syscallFixture(interpreted, emulator.context, state);
                const table = 0x08830000, left = table + 16, right = left + 16, output = right + 16, core = output + 32;
                const first = [1000, -1001, 32767, 1];
                memory.getPointerU16Array(left, 8).set(first);
                memory.getPointerU16Array(right, 8).set([-200, 1, -1, 1000]);
                memory.getPointerU32Array(table, 12).set([left, right, 0]);
                const readSamples = () => Array.from(memory.getPointerU16Array(output, 16), sample => sample << 16 >> 16);
                memory.memset(output - 1, 0xA5, 18);
                const mix = (channels: number, samples: number, destination = output) => call('sceP3da', 0x013016F3,
                    core, channels, samples, table, destination);
                assert.equal(mix(3, 4), 0);
                assert.equal(readSamples().join(), '400,400,-501,-501,16382,16382,500,500');
                assert.equal(memory.lbu(output - 1), 0xA5);
                assert.equal(memory.lbu(output + 16), 0xA5);
                memory.sw(table + 8, 0xDEADBEEF);
                assert.equal(mix(3, 4), 0);
                assert.equal(readSamples().join(), '400,400,-501,-501,16382,16382,500,500');
                assert.equal(mix(1, 4), 0);
                assert.equal(readSamples().join(), first.flatMap(sample => [sample, sample]).join());
                assert.equal(mix(1, -1), 0);
                assert.equal(mix(1, 4, output + 1), 0);
                assert.equal(readSamples().join(), first.flatMap(sample => [sample, sample]).join());
            } finally {
                emulator.stop();
            }
        });
    }
});
