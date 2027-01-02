import {Emulator} from '../../src/emu/emulator';
import {create as createMemory, Memory} from '../../src/core/memory';
import {MicrophonePort} from '../../src/core/microphone';
import {Stream} from '../../src/global/stream';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceAudio} from '../../src/hle/module/sceAudio';
import {sceUsb} from '../../src/hle/module/sceUsbCam';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP audio input', () => {
    it('makes the first PCM sample available as soon as the microphone connects', () => {
        const microphone = new MicrophonePort();
        let token = 0;
        microphone.onRequest = request => { token = request ?? 0; };
        const samplesAtConnection: number[] = [];
        microphone.onConnectionChanged = () => {
            if (!microphone.connected) return;
            const pcm = Stream.fromSize(2);
            microphone.writePcm(pcm, 1, 48000);
            pcm.position = 0;
            samplesAtConnection.push(pcm.readInt16());
        };
        microphone.offer();
        microphone.receive({token, sampleRate: 48000, samples: Float32Array.of(0.5)});
        microphone.receive({token, sampleRate: 48000, samples: new Float32Array(), connect: true});
        assert.ok(!microphone.connected);
        microphone.receive({token, sampleRate: 48000, samples: Float32Array.of(0.5, 0.25), connect: true});
        assert.equal(samplesAtConnection.join(), '16384');
        microphone.receive({token, connected: false});
        assert.ok(!microphone.connected);
        microphone.receive({token, sampleRate: 48000, samples: Float32Array.of(0.25), connect: true});
        assert.equal(samplesAtConnection.join(), '16384,8192');
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`tracks the analog input buffer and its single waiter independently of USB on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, microphone} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const producer = threadManager.create('Input producer', 0, 0x20, 0x2000);
                const observer = threadManager.create('Input waiter', 0, 0x21, 0x2000);
                producer.start();
                observer.start();
                let recorder = syscallFixture(backend === 'interpreter', context, producer.state);
                const analog = (nid: number, ...args: number[]) => recorder.call('sceAudio', nid, ...args);
                const driver = (nid: number) => recorder.call('sceAudio_driver', nid);
                const usb = (nid: number, ...args: number[]) => recorder.call('sceUsbMic', nid, ...args);
                const wait = (thread: typeof producer) => syscallFixture(backend === 'interpreter', context, thread.state)
                    .call('sceAudio_driver', 0xD2F5A41A);
                const length = () => analog(0xA708C6A6);
                const poll = () => analog(0xA633048E);
                const capture = (count: number, address: number) => analog(0x6D4BEC68, count, 44100, address);
                const input = 0x08830200, output = 0x08830400;
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };
                const notInitialized = SceKernelErrors.ERROR_NOT_INITIALIZED;
                const busy = SceKernelErrors.ERROR_AUDIO_INPUT_BUSY;
                assert.equal(length(), notInitialized);
                assert.equal(poll(), notInitialized);
                assert.equal(analog(0x87B2E651), notInitialized);
                assert.equal(driver(0x87B2E651), notInitialized);
                assert.equal(wait(producer), notInitialized);
                assert.equal(analog(0xE926D3FB, 0x08830000), 0);
                assert.equal(length(), notInitialized);
                assert.equal(poll(), 0);
                assert.equal(wait(producer), notInitialized);

                let token: number | undefined;
                microphone.onRequest = request => { token = request; };
                memory.memset(input, 0xa5, 256);
                assert.equal(capture(128, input), 128);
                assert.ok(token !== undefined);
                microphone.receive({token: token!, connected: true});
                microphone.receive({token: token!, sampleRate: 44100, samples: new Float32Array(128).fill(.25)});
                assert.equal(length(), 0);
                assert.equal(poll(), 1);
                assert.equal(usb(0x06128E42), 0);
                wait(observer);
                assert.ok(observer.waitingPromise);
                assert.equal(analog(0x87B2E651), busy);
                assert.equal(analog(0x086E5895, 64, 44100, output), busy);
                advance(1500);
                assert.equal(length(), 64);
                assert.equal(driver(0xA708C6A6), 64);
                assert.equal(driver(0xFA05EF51), 64);
                assert.equal(driver(0xA633048E), 1);
                assert.equal(driver(0x60B750B2), 1);
                assert.equal(memory.lh(input), 8192);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.ok(observer.releaseWait());
                wait(producer);
                assert.ok(producer.releaseWait());
                await emulator.loadState();
                const restoredProducer = threadManager.threads.elements.find(thread => thread.name === producer.name)!;
                const restoredObserver = threadManager.threads.elements.find(thread => thread.name === observer.name)!;
                recorder = syscallFixture(backend === 'interpreter', context, restoredProducer.state);
                assert.ok(restoredObserver.waitingPromise);
                assert.equal(wait(restoredProducer), busy);
                microphone.offer();
                microphone.receive({token: token!, connected: true});
                microphone.receive({token: token!, sampleRate: 44100,
                    samples: Float32Array.from({length: 128}, (_, index) => index < 64 ? -.25 : .375)});

                assert.equal(capture(64, 0), 0);
                assert.equal(poll(), 0);
                assert.equal(length(), notInitialized);
                assert.equal(wait(restoredProducer), notInitialized);
                assert.equal(capture(64, output), busy);
                advance(1500);
                assert.equal(restoredObserver.waitingPromise, null);
                assert.equal(restoredObserver.state.V0, 0);
                assert.equal(memory.lhu(input + 128), 0xa5a5);
                assert.equal(length(), notInitialized);

                assert.equal(capture(64, input), 64);
                advance(1500);
                assert.equal(memory.lh(input), 12288);
                assert.equal(length(), 64);
                assert.equal(usb(0x5F7F368D, 128, 44100, output), 128);
                assert.equal(usb(0x06128E42), 1);
                assert.equal(usb(0x63400E20), 0);
                assert.equal(poll(), 0);
                assert.equal(wait(restoredProducer), 0);
                assert.equal(length(), 64);
                advance(3000);
                assert.equal(usb(0x63400E20), 128);
                assert.equal(length(), 64);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`waits for the previous analog capture before starting the next one on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, microphone} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const producer = threadManager.create('Capture producer', 0, 0x20, 0x2000);
                const observer = threadManager.create('Capture observer', 0, 0x21, 0x2000);
                producer.start();
                observer.start();
                const recorder = syscallFixture(backend === 'interpreter', context, producer.state);
                let monitor = syscallFixture(backend === 'interpreter', context, observer.state);
                const first = 0x08830200, next = first + 0x100;
                const capture = (address: number) => recorder.call('sceAudio', 0x086E5895, 64, 44100, address);
                const poll = () => monitor.call('sceAudio', 0xA633048E);
                let token: number | undefined;
                microphone.onRequest = request => { token = request; };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                assert.equal(recorder.call('sceAudio', 0xE926D3FB, 0x08830000), 0);
                memory.memset(first, 0xa5, 0x200);
                assert.equal(capture(first), 64);
                assert.equal(producer.waitingPromise, null);
                assert.equal(poll(), 1);
                assert.equal(memory.lhu(first), 0xa5a5);
                assert.ok(token !== undefined);
                microphone.receive({token: token!, connected: true});
                microphone.receive({token: token!, sampleRate: 44100,
                    samples: Float32Array.from({length: 128}, (_, index) => index < 64 ? .25 : -.25)});

                recorder.call('sceAudio_driver', 0x42CC2D83, 64, 44100, next);
                assert.ok(producer.waitingPromise);
                assert.equal(monitor.call('sceAudio_driver', 0x76BBA42E, 64, 44100, next), SceKernelErrors.ERROR_AUDIO_INPUT_BUSY);
                advance(1600);
                assert.equal(producer.waitingPromise, null);
                assert.equal(producer.state.V0, 64);
                assert.equal(memory.lh(first), 8192);
                assert.equal(memory.lhu(next), 0xa5a5);
                assert.equal(poll(), 1);
                advance(1600);
                assert.equal(memory.lh(next), -8192);
                assert.equal(poll(), 0);

                memory.memset(first, 0xa5, 0x200);
                assert.equal(capture(first), 64);
                capture(next);
                assert.ok(producer.waitingPromise);
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.ok(producer.releaseWait());
                advance(2000);
                assert.equal(poll(), 0);
                assert.equal(memory.lhu(next), 0xa5a5);

                await emulator.loadState();
                const restored = threadManager.threads.elements.find(thread => thread.name === producer.name)!;
                const restoredObserver = threadManager.threads.elements.find(thread => thread.name === observer.name)!;
                monitor = syscallFixture(backend === 'interpreter', context, restoredObserver.state);
                assert.ok(restored.waitingPromise);
                advance(2000);
                assert.equal(restored.waitingPromise, null);
                assert.equal(restored.state.V0, 64);
                assert.equal(poll(), 1);
                assert.equal(memory.lhu(next), 0xa5a5);
                advance(2000);
                assert.equal(poll(), 0);
                assert.equal(memory.lh(next), 0);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`averages native analog input samples before publishing guest PCM on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, microphone} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Analog capture decimation', 0, 0x20, 0x2000);
                const fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const audio = (nid: number, ...args: number[]) => fixture.call('sceAudio', nid, ...args);
                const params = 0x08830000, output = 0x08830200;
                let token: number | undefined;
                microphone.onRequest = request => { token = request; };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                assert.equal(audio(0xE926D3FB, params), 0);

                for (const [frequency, nativeFrames, positive, negative] of [
                    [22050, [.25, .75, -.25, -8193 / 32768], 16383, -8193],
                    [11025, [.75, -.75, .5, -.5, -.5, .25, .5, .25], -1, 4096],
                ] as const) {
                    const count = 64;
                    memory.memset(output, 0xa5, count * 2 + 1);
                    assert.equal(audio(0x6D4BEC68, count, frequency, output), count);
                    assert.ok(token !== undefined);
                    microphone.receive({token: token!, connected: true});
                    microphone.receive({token: token!, sampleRate: 44100,
                        samples: Float32Array.from({length: nativeFrames.length * count / 2},
                            (_, frame) => nativeFrames[frame % nativeFrames.length])});
                    advance(1600);
                    const firstBlock = 64 * frequency / 44100;
                    assert.equal(audio(0xA708C6A6), firstBlock);
                    assert.equal(memory.lh(output), positive);
                    assert.equal(memory.lh(output + 2), negative);
                    assert.equal(memory.lhu(output + firstBlock * 2), 0xa5a5);
                    memory.sh(output, 0x1234);
                    advance(5000);
                    assert.equal(audio(0xA708C6A6), count);
                    assert.equal(memory.lh(output), 0x1234);
                    assert.equal(memory.lh(output + firstBlock * 2), positive);
                    assert.equal(memory.lh(output + (count - 1) * 2), negative);
                    assert.equal(memory.lbu(output + count * 2), 0xa5);
                }
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`applies USB microphone gain to blocking and asynchronous guest captures on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context, microphone} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('USB input gain', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const init = 0xB8E536EB, initEx = 0x45310F07;
                const driverName = 0x08830000, params = 0x08830100, output = 0x08830200;
                const usb = (nid: number, ...args: number[]) => fixture.call('sceUsbMic', nid, ...args);
                let token: number | undefined;
                microphone.onRequest = request => { token = request; };
                const samples = new Float32Array(64).fill(.25);
                samples[1] = -.25;
                const feedSamples = () => {
                    if (token === undefined) throw new Error('No host microphone request');
                    microphone.receive({token, connected: true});
                    microphone.receive({token, sampleRate: 44100, samples});
                };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };

                assert.equal(usb(initEx, 0), 0x80243821);
                memory.getPointerStream(driverName)!.writeStringz('USBMicDriver');
                assert.equal(fixture.call('sceUsb', 0xAE5DE6AF, driverName, 0, 0), 0);
                assert.equal(usb(initEx, 0), 0x80243804);
                assert.equal(usb(initEx, params + 1), 0x80243804);
                assert.equal(usb(initEx, params | 0x80000000), 0x80243804);
                assert.equal(usb(initEx, Memory.MAIN_OFFSET + memory.mainRamSize - 20), 0x80243804);

                assert.equal(fixture.call('sceUsbMic_driver', init, 0, 0x00010006, 0), 0);
                memory.memset(output, 0xa5, 129);
                assert.equal(usb(0x5F7F368D, 64, 44100, output), 64);
                feedSamples();
                [0x01230012, 0x04abfffa, 0xffff1234, 0x05061000, 0xbaba0067, 0xffff0011]
                    .forEach((value, index) => memory.sw(params + index * 4, value));
                assert.equal(fixture.call('sceUsbMic_driver', initEx, params), 0);
                assert.equal(usb(initEx, 0), 0x80243804);
                advance(1500);
                assert.equal(memory.lh(output), Math.round(.25 * 32767 * 10 ** .3));
                assert.equal(memory.lh(output + 2), Math.round(-.25 * 32768 * 10 ** .3));
                assert.equal(memory.lbu(output + 128), 0xa5);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(usb(init, 0, 30, 0), 0);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                usb(0x2E6DCDCD, 64, 44100, output);
                assert.ok(thread.waitingPromise);
                feedSamples();
                advance(1500);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 64);
                assert.equal(memory.lh(output), Math.round(.25 * 32767 * 10 ** -.3));
                assert.equal(memory.lh(output + 2), Math.round(-.25 * 32768 * 10 ** -.3));

                assert.equal(usb(init, 0, 1000, 0), 0);
                assert.equal(usb(0x5F7F368D, 64, 44100, output), 64);
                feedSamples();
                advance(1500);
                assert.equal(memory.lh(output), 32767);
                assert.equal(memory.lh(output + 2), -32768);

                fixture.call('sceAudio', 0x7DE61688, 0, 0, 0);
                advance(3010);
                assert.equal(fixture.call('sceAudio', 0x6D4BEC68, 64, 44100, output), 64);
                feedSamples();
                advance(1500);
                assert.equal(memory.lh(output), 8192);
                assert.equal(memory.lh(output + 2), -8192);

                assert.equal(usb(initEx, params), 0);
                assert.equal(fixture.call('sceUsb', 0xC2464FA0, driverName, 0, 0), 0);
                assert.equal(usb(initEx, params), 0x80243821);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`applies the analog input gain and automatic level settings on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('analog input gain', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const call = (library: string, nid: number, ...args: number[]) => fixture.call(library, nid, ...args);
                const params = 0x08830000, output = 0x08830200;
                const {microphone} = emulator;
                let token: number | undefined;
                microphone.onRequest = request => { token = request; };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };
                const capture = (samples: Float32Array, usb = false) => {
                    memory.memset(output, 0xa5, samples.length * 2 + 1);
                    assert.equal(usb ? call('sceUsbMic', 0x5F7F368D, samples.length, 44100, output) :
                        call('sceAudio', 0x6D4BEC68, samples.length, 44100, output), samples.length);
                    assert.ok(token !== undefined);
                    microphone.receive({token: token!, connected: true});
                    microphone.receive({token: token!, sampleRate: 44100, samples});
                };
                const initEx = (target: number, gain: number, noiseGate = 0, hold = 0, decay = 0, attack = 0) => {
                    memory.memset(params, 0, 24);
                    memory.sw(params, target);
                    memory.sw(params + 4, gain);
                    memory.sw(params + 8, noiseGate);
                    memory.sw(params + 12, hold);
                    memory.sw(params + 16, decay);
                    memory.sw(params + 20, attack);
                    assert.equal(call('sceAudio_driver', 0x4AFA04D9, params), 0);
                };

                call('sceAudio', 0x7DE61688, 0, 6, 0);
                advance(3010);
                assert.equal(thread.state.V0, 0);
                const signed = new Float32Array(64).fill(.25);
                signed[1] = -.25;
                capture(signed);
                initEx(0, 1000);
                advance(1500);
                assert.equal(memory.lh(output), Math.round(.25 * 32767 * 10 ** .3));
                assert.equal(memory.lh(output + 2), Math.round(-.25 * 32768 * 10 ** .3));
                assert.equal(memory.lbu(output + 128), 0xa5);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                initEx(0, -1000);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                capture(signed);
                advance(1500);
                assert.equal(memory.lh(output), 32767);
                assert.equal(memory.lh(output + 2), -32768);
                capture(signed, true);
                advance(1500);
                assert.equal(memory.lh(output), 8192);
                assert.equal(memory.lh(output + 2), -8192);

                initEx(0, -1000);
                capture(signed);
                advance(1500);
                assert.equal(memory.lh(output), Math.round(.25 * 32767 * 10 ** (-17.25 / 20)));

                const quiet = new Float32Array(2048).fill(1 / 64);
                initEx(-11, 30, -30, 1);
                capture(quiet);
                advance(47000);
                assert.equal(memory.lh(output + 4094), 512);
                initEx(-11, 30, 0, 1);
                capture(quiet);
                advance(47000);
                assert.equal(memory.lh(output + 128), 512);
                assert.ok(memory.lh(output + 4094) > 8000);
                initEx(-11, 0);
                capture(quiet);
                advance(47000);
                assert.equal(memory.lh(output + 4094), 512);
                initEx(-11, 30, 0, 0, 3);
                capture(quiet);
                advance(47000);
                assert.ok(memory.lh(output + 4094) > 512 && memory.lh(output + 4094) < 4000);

                const loud = new Float32Array(2048).fill(.5);
                initEx(-11, 30);
                capture(loud);
                advance(47000);
                assert.equal(memory.lh(output), 16384);
                assert.ok(memory.lh(output + 4094) < 8300);
                initEx(-11, 30, 0, 0, 0, 6);
                capture(loud);
                advance(47000);
                assert.ok(memory.lh(output + 4094) > 8500);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }

    it('starts analog capture with recent microphone samples after a long wait', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Audio input', 0, 0x20, 0x5000);
            const audio = moduleManager.getByName('sceAudio').getInstance(sceAudio)!;
            const {microphone} = emulator;
            let token: number | undefined;
            microphone.onRequest = request => { token = request; };
            microphone.offer();
            assert.ok(token !== undefined);
            microphone.receive({token: token!, connected: true});
            const sampleRate = 48000;
            microphone.receive({token: token!, sampleRate, samples: new Float32Array(sampleRate).fill(-.5)});
            microphone.receive({token: token!, sampleRate, samples: new Float32Array(1200).fill(.125)});

            const params = thread.stackPartition.low;
            const output = params + 64;
            const count = 7040;
            memory.memset(params, 0, 24);
            assert.equal(audio.sceAudioInputInitEx(memory.getPointerStream(params, 24)), 0);
            assert.equal(audio.sceAudioInput(count, 11025, output, thread), count);
            microphone.receive({token: token!, sampleRate, samples: new Float32Array(31000).fill(.25)});

            threadManager.clock.advanceMicroseconds(640000);
            while (threadManager.clock.runDue()) {}
            assert.equal(audio.sceAudioGetInputLength(), count);
            assert.equal(memory.lh(output), 4096);
            assert.equal(memory.lh(output + (count - 1) * 2), 8192);

            // Preserve the tail of the live stream when the guest starts the next capture immediately.
            microphone.receive({token: token!, sampleRate, samples: new Float32Array(4000).fill(.5)});
            assert.equal(audio.sceAudioInput(64, 11025, output, thread), 64);
            threadManager.clock.advanceMicroseconds(6000);
            while (threadManager.clock.runDue()) {}
            assert.equal(memory.lh(output), 8192);

            // A later call begins a new recording and skips the older queued samples.
            threadManager.clock.advanceMicroseconds(30000);
            assert.equal(audio.sceAudioInput(64, 11025, output, thread), 64);
            threadManager.clock.advanceMicroseconds(6000);
            while (threadManager.clock.runDue()) {}
            assert.equal(memory.lh(output), 16384);
        } finally {
            emulator.stop();
        }
    });

    it('rebuilds the analog microphone queue after an underrun without dropping the next packet', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            const thread = threadManager.create('Audio input', 0, 0x20, 0x5000);
            const audio = moduleManager.getByName('sceAudio').getInstance(sceAudio)!;
            const {microphone} = emulator;
            let token: number | undefined;
            microphone.onRequest = request => { token = request; };
            const params = thread.stackPartition.low;
            const output = params + 64;
            memory.memset(params, 0, 24);
            assert.equal(audio.sceAudioInputInitEx(memory.getPointerStream(params, 24)), 0);
            assert.equal(audio.sceAudioInput(7040, 11025, output, thread), 7040);
            assert.ok(token !== undefined);
            microphone.receive({token: token!, connected: true});

            const receive = (count: number, value: number) => microphone.receive({token: token!, sampleRate: 48000,
                samples: new Float32Array(count).fill(value)});
            const poll = () => {
                threadManager.clock.advanceMicroseconds(1500);
                while (threadManager.clock.runDue()) {}
                return audio.sceAudioGetInputLength();
            };
            receive(128, .25);
            assert.equal(poll(), 16);
            assert.equal(memory.lh(output), 8192);
            assert.equal(poll(), 32);
            assert.equal(memory.lh(output + 31 * 2), 0);

            receive(512, -.25);
            assert.equal(poll(), 48);
            for (let sample = 32; sample < 48; sample++) assert.equal(memory.lh(output + sample * 2), 0);

            receive(2048, .5);
            assert.equal(poll(), 64);
            for (let sample = 48; sample < 64; sample++) assert.equal(memory.lh(output + sample * 2), -8192);
        } finally {
            emulator.stop();
        }
    });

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
            memory.memset(params, 0, 24);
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
            longCapture.fill(-.25, 3296 * 4);
            memory.memset(destination, 0xa5, 7040 * 2 + 1);
            assert.equal(audio.sceAudioInput(7040, 11025, destination, thread), 7040);
            microphone.receive({token: token!, sampleRate: 44100, samples: longCapture});
            threadManager.clock.advanceMicroseconds(300000);
            assert.equal(audio.sceAudioGetInputLength(), 3296);
            assert.equal(audio.sceAudioGetInputLength(), 3296);
            assert.equal(memory.lh(destination + (3296 - 1) * 2), 8192);
            assert.equal(memory.lhu(destination + 3296 * 2), 0xa5a5);
            assert.equal(audio.sceAudioPollInputEnd(), 1);
            memory.sh(destination, 1234);
            threadManager.clock.advanceMicroseconds(340000);
            while (threadManager.clock.runDue()) { }
            assert.equal(audio.sceAudioGetInputLength(), 7040);
            assert.equal(memory.lh(destination), 1234);
            assert.equal(memory.lh(destination + 3296 * 2), -8192);
            assert.equal(memory.lh(destination + (7040 - 1) * 2), -8192);
            assert.equal(memory.lbu(destination + 7040 * 2), 0xa5);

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

    it('restores acquired samples without retaining the live microphone stream', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        const {context, microphone} = emulator;
        const {memory, moduleManager, threadManager} = context;
        const resume = threadManager.pauseForSnapshot();
        try {
            const {clock} = threadManager;
            clock.leaveIdle();
            const thread = threadManager.create('Audio input checkpoint', 0, 0x20, 0x2000);
            const audio = moduleManager.getByName('sceAudio').getInstance(sceAudio)!;
            const params = thread.stackPartition.low, destination = params + 64;
            memory.memset(params, 0, 24);
            assert.equal(audio.sceAudioInputInitEx(memory.getPointerStream(params, 24)), 0);
            let token: number | undefined;
            microphone.onRequest = request => { token = request; };
            const advance = (microseconds: number) => {
                clock.advanceMicroseconds(microseconds);
                while (clock.runDue()) {}
            };
            assert.equal(audio.sceAudioInput(128, 44100, destination, thread), 128);
            assert.ok(token !== undefined);
            microphone.receive({token: token!, connected: true});
            microphone.receive({token: token!, sampleRate: 44100, samples: new Float32Array(128).fill(.25)});
            advance(1500);
            assert.equal(audio.sceAudioGetInputLength(), 64);
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator.saveState();
            advance(1500);
            assert.equal(memory.lh(destination + 128), 8192);

            await emulator.loadState();
            assert.equal(microphone.connected, false);
            assert.equal(audio.sceAudioGetInputLength(), 64);
            advance(1500);
            assert.equal(audio.sceAudioGetInputLength(), 128);
            assert.equal(memory.lh(destination + 126), 8192);
            assert.equal(memory.lh(destination + 128), 0);
        } finally {
            resume();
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
    it('restores an initialized P3DA mixer after the guest has closed it', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const thread = context.threadManager.create('P3DA snapshot', 0, 0x20, 0x2000);
            context.threadManager.dispatchEnabled = false;
            const {memory, call} = syscallFixture(false, context, thread.state);
            const table = 0x08830000, input = table + 16, output = input + 128;
            memory.sw(table, input);
            memory.getPointerU16Array(input, 128).fill(512);
            assert.equal(call('sceP3da', 0x374500A5, 1, 64), 0);
            await emulator.saveState();
            assert.equal(call('sceP3da', 0x43F756A2), 0);
            assert.equal(call('sceP3da', 0x013016F3, table, 1, 64, table, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
            await emulator.loadState();
            const guest = syscallFixture(false, context, thread.state);
            assert.equal(guest.call('sceP3da', 0x013016F3, table, 1, 64, table, output), 0);
            assert.ok(guest.memory.getPointerU16Array(output, 256).every(sample => sample === 512));
        } finally {
            emulator.stop();
        }
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`configures and closes the P3DA mixer through both firmware libraries on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const {state} = context.threadManager.create('P3DA lifecycle', 0, 0x20, 0x2000);
                context.threadManager.dispatchEnabled = false;
                const {memory, call} = syscallFixture(backend === 'interpreter', context, state);
                const table = 0x08830000, left = table + 0x100, right = table + 0x500, output = table + 0x900;
                const init = 0x374500A5, exit = 0x43F756A2, core = 0x013016F3;
                const mix = (channels: number, samples: number, destination: number) =>
                    call('sceP3da', core, table + 16, channels, samples, table, destination);
                memory.sw(table, left);
                memory.sw(table + 4, right);
                memory.getPointerU16Array(left, 96 * 2).fill(1024);
                memory.getPointerU16Array(right, 96 * 2).fill(-512);
                memory.sw(output - 4, 0xA5A5A5A5);
                memory.sw(output + 96 * 4, 0xA5A5A5A5);

                assert.equal(call('sceP3da_driver', init, 2, 64), 0);
                assert.equal(call('sceP3da', init, 5, 64), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(call('sceP3da', init, 2, 65), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(mix(2, 96, output), 0);
                assert.ok(memory.getPointerU16Array(output, 96 * 4).every(sample => sample === 256));
                assert.equal(memory.lwu(output - 4), 0xA5A5A5A5);
                assert.equal(memory.lwu(output + 96 * 4), 0xA5A5A5A5);
                assert.equal(mix(5, 96, output), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(mix(2, 96, output + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(mix(2, 96, left), 0);
                assert.ok(memory.getPointerU16Array(left, 96 * 4).every(sample => sample === 256));

                assert.equal(call('sceP3da_driver', exit), 0);
                assert.equal(mix(1, 64, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
                assert.ok(memory.getPointerU16Array(output, 96 * 4).every(sample => sample === 256));
                assert.equal(call('sceP3da', init, 1, 64), 0);
                assert.equal(mix(1, 64, output), 0);
                assert.ok(memory.getPointerU16Array(output, 64 * 4).every(sample => sample === 256));
                assert.equal(call('sceP3da', exit), 0);
            } finally {
                emulator.stop();
            }
        });
    }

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
