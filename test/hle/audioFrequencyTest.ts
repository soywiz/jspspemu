import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP PCM mixer volume offset', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`applies the driver shift to ordinary PCM on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('PCM volume offset', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const audio = (nid: number, ...args: number[]) => fixture.call('sceAudio', nid, ...args);
                const offset = (nid: number, value: number) => fixture.call('sceAudio_driver', nid, value);
                const legacy = 0x927AC32B, modern = 0xF86DFDD6;
                const buffer = 0x08830000;
                let playback: {channels: number, samples: Int16Array, left: number, right: number} | undefined;
                emulator.audio.onPlayDataAsync.add((_id, channels, samples, left, right) => {
                    playback = {channels, samples: samples.slice(), left, right};
                    return Promise.resolve(0);
                });
                const play = (nid: number, ...args: number[]) => {
                    playback = undefined;
                    assert.equal(audio(nid, ...args), 64);
                    assert.ok(playback !== undefined);
                    clock.advanceMicroseconds(3000);
                    while (clock.runDue()) {}
                    return playback!;
                };
                const expectStereo = (left: number, right: number) => {
                    const pcm = play(0xE2D56B2D, 0, 0x8000, 0x4000, buffer);
                    assert.equal(pcm.channels, 2);
                    assert.equal(pcm.left, 1);
                    assert.equal(pcm.right, 1);
                    assert.equal(pcm.samples.length, 128);
                    assert.equal(pcm.samples[0], left);
                    assert.equal(pcm.samples[1], right);
                };

                assert.equal(audio(0x5EC81C55, 0, 64, 0), 0);
                memory.sh(buffer, 16000);
                memory.sh(buffer + 2, -12001);
                assert.equal(play(0xE2D56B2D, 0, 0x8000, 0x4000, buffer).right, 0.5);
                assert.equal(offset(legacy, 1), 0);
                expectStereo(8000, -3001);
                assert.ok(fixture.modules.getByName('sceAudio').getByNid(legacy)?.unimplemented);
                assert.ok(!fixture.modules.getByName('sceAudio').getByNid(modern));

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(offset(modern, -1), 0);
                expectStereo(32000, -12001);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                expectStereo(8000, -3001);

                assert.equal(offset(modern, -1), 0);
                memory.sh(buffer, 25000);
                memory.sh(buffer + 2, -30000);
                expectStereo(32767, -30000);
                const negative = play(0x8C1009B2, 0, 0x8000, buffer);
                assert.equal(negative.samples[1], -32768);
                assert.equal(memory.lh(buffer + 2), -30000);

                assert.equal(audio(0x95FD0C2D, 0, 0x10), 0);
                assert.equal(offset(legacy, 1), 0);
                expectStereo(12500, 6250);
                assert.equal(audio(0x01562BA3, 64), 0);
                const src = play(0x2D53F36E, 0x8000, buffer);
                assert.equal(src.samples[0], 25000);
                assert.equal(src.samples[1], -30000);
                assert.equal(offset(modern, 0), 0);
                assert.equal(play(0xE2D56B2D, 0, 0x8000, 0x4000, buffer).channels, 1);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('PSP audio driver lifecycle', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`releases audio waits and restores a fresh mixer on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const guest = (name: string) => {
                    const thread = threadManager.create(name, 0, 0x20, 0x2000);
                    thread.start();
                    return {thread, ...syscallFixture(backend === 'interpreter', context, thread.state)};
                };
                const caller = guest('audio driver');
                const pcm = guest('PCM output');
                const src = guest('SRC output');
                const analog = guest('analog input');
                const audio = (nid: number, ...args: number[]) => caller.call('sceAudio', nid, ...args);
                let driver = (nid: number, ...args: number[]) => caller.call('sceAudio_driver', nid, ...args);
                const samples = 0x08830000, recording = 0x08840000;
                const ended: number[] = [];
                emulator.audio.onStop.add(id => ended.push(id));
                let playback = 0;
                emulator.audio.onPlayDataAsync.add(() => { playback++; return Promise.resolve(0); });
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };

                assert.equal(driver(0x80F1F7E0), 0);
                assert.equal(audio(0xA2BEAA6C, 48000), 0);
                assert.equal(driver(0xF86DFDD6, 1), 0);
                assert.equal(audio(0xE926D3FB, samples), 0);
                assert.equal(audio(0x38553111, 4096, 44100, 2), 0);
                assert.equal(src.call('sceAudio', 0xE0727056, 0x8000, samples), 4096);
                src.call('sceAudio', 0xE0727056, 0x8000, samples);
                assert.ok(src.thread.waitingPromise);
                assert.equal(audio(0x5EC81C55, 0, 8192, 0), 0);
                assert.equal(pcm.call('sceAudio', 0x136CAF51, 0, 0x8000, samples), 8192);
                pcm.call('sceAudio', 0x136CAF51, 0, 0x8000, samples);
                assert.ok(pcm.thread.waitingPromise);
                memory.memset(recording, 0xA5, 4096);
                assert.equal(audio(0x6D4BEC68, 2048, 11025, recording), 2048);
                analog.call('sceAudio', 0x086E5895, 2048, 11025, recording);
                assert.ok(analog.thread.waitingPromise);

                assert.equal(driver(0x4A7F9E9D), 0);
                for (const {thread} of [src, pcm, analog]) {
                    assert.equal(thread.waitingPromise, null);
                    assert.equal(thread.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
                }
                assert.equal(ended.length, 2);
                assert.equal(emulator.audio.playingChannels.length, 0);
                assert.equal(audio(0x5EC81C55, 0, 64, 0), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT);
                assert.equal(audio(0x01562BA3, 64), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT);
                assert.equal(audio(0x6D4BEC68, 64, 44100, recording), SceKernelErrors.ERROR_NOT_INITIALIZED);
                advance(500000);
                assert.equal(memory.lhu(recording), 0xA5A5);
                assert.equal(playback, 3);

                let token: number | undefined;
                emulator.microphone.onRequest = request => { token = request; };
                assert.equal(caller.call('sceUsbMic', 0x5F7F368D, 64, 44100, recording), 64);
                emulator.microphone.receive({token: token!, connected: true});
                emulator.microphone.receive({token: token!, sampleRate: 44100, samples: new Float32Array(64).fill(.25)});
                assert.equal(driver(0x22E4FB37), 0);
                advance(2000);
                assert.equal(memory.lh(recording), 8192);
                assert.equal(emulator.audio.outputFrequency, 44100);
                assert.equal(audio(0x5EC81C55, 0, 64, 0), 0);
                assert.equal(audio(0x01562BA3, 64), 0);
                assert.equal(driver(0x210567F7), 0);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(driver(0x80F1F7E0), 0);
                assert.equal(audio(0x5EC81C55, 0, 64, 0), 0);
                await emulator.loadState();
                const restored = syscallFixture(backend === 'interpreter', context, caller.thread.state);
                driver = (nid, ...args) => restored.call('sceAudio_driver', nid, ...args);
                assert.equal(restored.call('sceAudio', 0x5EC81C55, 0, 64, 0), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT);
                assert.equal(driver(0x22E4FB37), 0);
                assert.equal(restored.call('sceAudio', 0x5EC81C55, 0, 64, 0), 0);

                const vaudio = guest('Vaudio release');
                vaudio.call('sceVaudio', 0x03B6807D, 2048, 44100, 2);
                advance(500);
                assert.equal(vaudio.thread.state.V0, 0);
                assert.equal(vaudio.call('sceVaudio', 0x8986295E, 0x8000, samples), 2048);
                vaudio.call('sceVaudio', 0x67585DFD);
                assert.equal(emulator.audio.srcChannel, null);
                assert.equal(restored.call('sceAudio', 0x8C1009B2, 0, 0x8000, samples), 64);
                assert.equal(restored.call('sceAudio', 0x6FC46853, 0), 0);
                assert.equal(emulator.audio.playingChannels.length, 2);
                const previousStops = ended.length;
                assert.equal(driver(0x210567F7), 0);
                assert.equal(ended.length, previousStops + 2);
                advance(500000);
                assert.equal(ended.length, previousStops + 2);
                assert.equal(emulator.audio.playingChannels.length, 0);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('PSP audio driver reexports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`shares PCM, SRC and capture through the firmware driver imports on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('audio driver aliases', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const driver = (nid: number, ...args: number[]) => fixture.call('sceAudio_driver', nid, ...args);
                const audio = (nid: number, ...args: number[]) => fixture.call('sceAudio', nid, ...args);
                const buffer = 0x08830000;
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };
                assert.equal(driver(0x4A0FE97D, 48000), 0);
                assert.equal(driver(0x5EC81C55, 0, 64, 0), 0);
                assert.equal(audio(0x5EC81C55, 0, 64, 0), SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL);
                let pcm: {channels: number, sample: number, rate: number} | undefined;
                emulator.audio.onPlayDataAsync.add((id, channels, samples) => {
                    pcm = {channels, sample: samples[0], rate: emulator.audio.getChannelFrequency(id)};
                    return Promise.resolve(0);
                });
                memory.sh(buffer, -1234);
                assert.equal(driver(0x671E97E8, 0, 0x8000, buffer), 64);
                assert.equal(pcm!.sample, -1234);
                assert.equal(pcm!.rate, 48000);
                advance(2500);
                assert.equal(driver(0x63B5A460, 0, 0x10), 0);
                assert.equal(driver(0x093C7A46, 0, 128), 0);
                assert.equal(driver(0xE2D56B2D, 0, 0x8000, 0x8000, buffer), 128);
                assert.equal(pcm!.channels, 1);
                advance(3500);
                assert.equal(driver(0xDA16FF61, 0), 0);

                assert.equal(driver(0x837701CC, 64, 22050, 2), 0);
                assert.equal(driver(0xAC81DE4F, 0x8000, buffer), 64);
                assert.equal(pcm!.rate, 22050);
                advance(3500);
                assert.equal(driver(0x8A7CD9C6), 0);
                assert.equal(audio(0x5C37C0AE), 0);

                const recording = buffer + 0x1000;
                assert.equal(driver(0x4AFA04D9, buffer + 0x800), 0);
                assert.equal(driver(0x76BBA42E, 64, 44100, recording), 64);
                assert.equal(driver(0x60B750B2), 1);
                advance(1500);
                assert.equal(driver(0xFA05EF51), 64);
                assert.equal(memory.lhu(recording), 0);

                const modern = fixture.modules.getByName('sceAudio_driver').getByNid(0x4F959094);
                assert.equal(modern.nid, 0x4F959094);
                assert.equal(modern.firmwareVersion, 660);
                assert.ok(!fixture.modules.getByName('sceAudio').getByNid(0x4F959094));
                assert.ok(!fixture.modules.getByName('sceAudio_driver').getByNid(0x01562BA3));
                assert.equal(driver(0x4F959094, 1, 64, 0), 1);
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(audio(0x6FC46853, 1), 0);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                assert.equal(driver(0xDA16FF61, 1), 0);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('PSP panned audio output pacing', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`delays only panned blocking output on channels 5 and 6 on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('panned PCM', 0, 0x20, 0x2000);
                const control = threadManager.create('audio control', 0, 0x20, 0x2000);
                thread.id = threadManager.threadUids.allocate(thread);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                let controlFixture = syscallFixture(backend === 'interpreter', context, control.state);
                const driver = (nid: number, ...args: number[]) => controlFixture.call('sceAudio_driver', nid, ...args);
                const audio = (nid: number, ...args: number[]) => fixture.call('sceAudio', nid, ...args);
                const panned = 0x13F592BC;
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };
                for (const channel of [4, 5, 6, 7]) assert.equal(audio(0x5EC81C55, channel, 256, 0), channel);
                assert.equal(audio(panned, 5, 0x8000, 0x8000, 0), 256);
                assert.equal(thread.waitingPromise, null);
                assert.equal(driver(0xFF298CE7, -1), 0);
                assert.ok(!fixture.modules.getByName('sceAudio').getByNid(0xFF298CE7));

                for (const channel of [4, 7]) {
                    assert.equal(audio(panned, channel, 0x8000, 0x8000, 0), 256);
                    assert.equal(thread.waitingPromise, null);
                }
                assert.equal(audio(0x136CAF51, 5, 0x8000, 0), 256);
                assert.equal(audio(0xE2D56B2D, 6, 0x8000, 0x8000, 0), 256);
                assert.equal(thread.waitingPromise, null);
                assert.equal(audio(panned, 6, 0x10000, 0x8000, 0), SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME);
                assert.equal(thread.waitingPromise, null);

                audio(panned, 5, 0x8000, 0x8000, 0);
                assert.ok(thread.waitingPromise);
                advance(3000);
                assert.ok(thread.waitingPromise);
                advance(10);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 256);

                audio(panned, 5, 0x8000, 0x8000, 0);
                assert.ok(thread.waitingPromise);
                assert.equal(controlFixture.call('ThreadManForUser', 0x2C34E053, thread.id), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 256);

                const samples = 0x08830000;
                memory.sh(samples, -1234);
                let accepted = 0;
                emulator.audio.onPlayDataAsync.add((_id, _channels, pcm) => {
                    assert.equal(pcm[0], -1234);
                    accepted++;
                    return Promise.resolve(0);
                });
                assert.equal(audio(0x8C1009B2, 6, 0x8000, samples), 256);
                fixture.call('sceAudio_driver', 0xB7CCF1D7, 6, 0x8000, 0x8000, samples);
                assert.equal(accepted, 1);
                assert.ok(thread.waitingPromise);
                advance(4400);
                assert.equal(accepted, 2);
                assert.ok(thread.waitingPromise);
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                advance(3010);
                assert.equal(thread.state.V0, 256);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                controlFixture = syscallFixture(backend === 'interpreter', context, control.state);
                assert.ok(thread.waitingPromise);
                advance(3010);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 256);

                advance(8000);
                assert.equal(driver(0xFF298CE7, 0), 0);
                assert.equal(audio(panned, 6, 0x8000, 0x8000, 0), 256);
                assert.equal(thread.waitingPromise, null);
                assert.equal(driver(0xFF298CE7, 1), 0);
                assert.equal(driver(0x22E4FB37), 0);
                assert.equal(audio(0x5EC81C55, 5, 256, 0), 5);
                assert.equal(audio(panned, 5, 0x8000, 0x8000, 0), 256);
                assert.equal(thread.waitingPromise, null);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('PSP Vaudio automatic level control', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        it(`normalizes accepted Vaudio PCM through both firmware libraries on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Vaudio normalizer', 0, 0x20, 0x2000);
                const {call, memory, modules} = syscallFixture(emulator.interpreted, context, thread.state);
                const user = 'sceVaudio', driver = 'sceVaudio_driver', size = 256, address = 0x08830000;
                const reserve = 0x03B6807D, output = 0x8986295E, alc = 0xCBD4AC51;
                let pcm: Int16Array | undefined;
                emulator.audio.onPlayDataAsync.add((_id, _channels, samples) => {
                    pcm = samples.slice();
                    return Promise.resolve(0);
                });
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const write = (peak: number) => {
                    for (let frame = 0; frame < size; frame++) {
                        const left = frame & 1 ? -peak : peak;
                        memory.sh(address + frame * 4, left);
                        memory.sh(address + frame * 4 + 2, -left / 2);
                    }
                };
                const play = (library: string, nid = output, frames = size) => {
                    pcm = undefined;
                    assert.equal(call(library, nid, 0x8000, address), frames);
                    const samples = pcm!;
                    assert.equal(samples.length, frames * 2);
                    advance(14000);
                    return samples;
                };
                const begin = () => {
                    call(driver, reserve, size, 44100, 2);
                    advance(500);
                    assert.equal(thread.state.V0, 0);
                };

                assert.equal(modules.getByName(driver).getByNid(alc), modules.getByName(user).getByNid(alc));
                assert.equal(call(user, alc, -1), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(call(user, alc, 1), 0);
                assert.equal(call(driver, output, 0x8000, address), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED);
                begin();

                write(600);
                const quiet = play(driver);
                assert.equal(quiet[0], 600);
                assert.ok(Math.abs(quiet[quiet.length - 2]) > 600);
                assert.equal(call(driver, alc, 2), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(call(driver, alc, 1), 0); // Keep the gain envelope across repeated settings.
                const next = play(user);
                assert.ok(Math.abs(next[0]) > Math.abs(quiet[0]));
                assert.ok(Math.abs(next[0] + 2 * next[1]) <= 1);
                assert.equal(memory.lh(address), 600);
                assert.equal(memory.lh(address + 2), -300);

                write(30000);
                const loud = play(user);
                assert.ok(loud.every(sample => Math.abs(sample) <= 32767));
                assert.ok(Math.abs(loud[loud.length - 2]) < 30000);
                assert.equal(memory.lh(address), 30000);
                write(0);
                assert.ok(play(user).every(sample => sample === 0));

                write(600);
                const src = play('sceAudio', 0x2D53F36E);
                assert.equal(src[0], 600);
                assert.equal(src[1], -300);
                assert.equal(call(driver, alc, 0), 0);
                const bypass = play(user);
                assert.equal(bypass[0], 600);
                assert.equal(bypass[bypass.length - 2], -600);

                assert.equal(call(user, alc, 1), 0);
                play(user);
                assert.equal(call(driver, 0x67585DFD), 0);
                begin();
                const reopened = play(user);
                assert.equal(reopened[0], 600);
                assert.ok(Math.abs(reopened[reopened.length - 2]) > 600);

                assert.equal(call(user, 0x67585DFD), 0);
                assert.equal(call('sceAudio', 0x38553111, size + 1, 44100, 2), 0);
                const odd = play(user, output, size + 1);
                assert.equal(odd[0], 600);
                assert.equal(odd[(size - 1) * 2], -600);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});

describe('PSP Vaudio tone presets', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`filters Vaudio PCM through the user and driver libraries on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Vaudio tone', 0, 0x20, 0x2000);
                const {call, memory, modules} = syscallFixture(backend === 'interpreter', context, thread.state);
                const user = 'sceVaudio', driver = 'sceVaudio_driver', size = 2048, rate = 44100, address = 0x08830000;
                const effect = 0x346FBE94, output = 0x8986295E;
                let pcm: Int16Array | undefined;
                emulator.audio.onPlayDataAsync.add((_id, _channels, samples) => {
                    pcm = samples.slice();
                    return Promise.resolve(0);
                });
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) {}
                };
                const setEffect = (preset: number, library: string = driver) => call(library, effect, preset, 0x6000);
                const play = (library: string = user, nid = output, frames = size) => {
                    pcm = undefined;
                    assert.equal(call(library, nid, 0x8000, address), frames);
                    const recorded = pcm!;
                    assert.equal(recorded.length, frames * 2);
                    advance(60000);
                    return recorded;
                };
                const write = (frequency: number, amplitude = 2000, frames = size) => {
                    const source = new Int16Array(frames * 2);
                    for (let frame = 0; frame < frames; frame++) {
                        source[frame * 2] = Math.round(amplitude * Math.sin(2 * Math.PI * frequency * frame / rate));
                    }
                    memory.getPointerU16Array(address, source.byteLength).set(source);
                    return source;
                };
                const energy = (samples: Int16Array) => samples.reduce((power, sample) => power + sample * sample, 0);

                assert.equal(modules.getByName(driver).getByNid(effect), modules.getByName(user).getByNid(effect));
                assert.equal(setEffect(-1), SceKernelErrors.ERROR_INVALID_INDEX);
                assert.equal(setEffect(5), SceKernelErrors.ERROR_INVALID_INDEX);
                call(driver, 0x03B6807D, size, rate, 2);
                advance(500);
                assert.equal(thread.state.V0, 0);

                const [off, heavy, pops, jazz, unique] = [0, 1, 2, 3, 4].map(preset => [70, 900, 11000].map(frequency => {
                    assert.equal(setEffect(0), 0);
                    assert.equal(setEffect(preset), 0);
                    const input = write(frequency);
                    play();
                    const measured = play(driver);
                    assert.ok(measured.every((sample, index) => !(index & 1) || sample === 0));
                    assert.equal(memory.lh(address + 4), input[2]);
                    return Math.sqrt(energy(measured) / energy(input));
                }));
                assert.equal(off.join(), '1,1,1');
                assert.ok(heavy[0] > jazz[0] && heavy[2] > jazz[2]);
                assert.ok(jazz[0] > 1.2 && jazz[2] > 1.2);
                assert.ok(pops[1] > pops[0] && pops[1] > pops[2] && pops[1] > 1.2);
                assert.ok(unique[0] > 1.2 && unique[2] > 1.2 && unique[1] > jazz[1]);

                assert.equal(setEffect(1, user), 0);
                const loud = write(11000, 31000);
                const clipped = play(driver);
                assert.ok(clipped.includes(32767) && clipped.includes(-32768));
                assert.equal(call(driver, 0xCBD4AC51, 1), 0);
                const limited = play();
                assert.ok(energy(limited) < energy(clipped));
                assert.equal(call(user, 0xCBD4AC51, 0), 0);
                assert.equal(play('sceAudio', 0x2D53F36E).join(), loud.join());

                assert.equal(setEffect(0), 0);
                assert.equal(setEffect(1), 0);
                memory.memset(address, 0, size * 4);
                memory.sh(address + (size - 1) * 4, 16000);
                play();
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                memory.memset(address, 0, size * 4);
                const tail = play();
                assert.ok(tail.some(sample => sample !== 0));
                await emulator.loadState();
                memory.memset(address, 0, size * 4);
                assert.equal(play(driver).join(), tail.join());
                assert.equal(setEffect(0), 0);
                assert.ok(play().every(sample => sample === 0));

                assert.equal(call(user, 0x67585DFD), 0);
                assert.equal(call('sceAudio', 0x38553111, 257, rate, 2), 0);
                assert.equal(setEffect(1), 0);
                const odd = write(900, 2000, 257);
                assert.equal(play(driver, output, 257).join(), odd.join());
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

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

        it(`reserves, plays, and drains buffered Vaudio through guest imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Buffered Vaudio', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(interpreted, emulator.context, thread.state);
                const reserve = 0x27ACC20B, release = 0x67585DFD, output = 0x8986295E;
                const settle = (microseconds: number) => {
                    assert.ok(thread.waitingPromise);
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                    assert.equal(thread.waitingPromise, null);
                    return thread.state.V0 >>> 0;
                };

                assert.equal(call('sceVaudio', reserve, 255, 22050, 1), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(call('sceVaudio_driver', reserve, 576, 22050, 1), SceKernelErrors.ERROR_INVALID_FORMAT);
                assert.equal(call('sceAudio', 0x01562BA3, 512), 0);
                call('sceVaudio_driver', reserve, 576, 22050, 2);
                assert.equal(settle(300), SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED);
                assert.equal(call('sceAudio', 0x43196845), 0);
                assert.equal(call('sceVaudio', reserve, 576, 22050, 2), SceKernelErrors.ERROR_BUSY);
                assert.equal(call('sceVaudio', release), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED);

                call('sceVaudio', reserve, 576, 22050, 2);
                assert.equal(settle(300), 0);
                assert.equal(call('sceVaudio_driver', 0x03B6807D, 576, 22050, 2), SceKernelErrors.ERROR_BUSY);
                assert.equal(call('sceAudio', 0x01562BA3, 512), SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED);

                const pcm = 0x08830000;
                memory.memset(pcm, 0, 576 * 4);
                memory.sh(pcm, 0x1234);
                memory.sh(pcm + 2, -0x2345);
                const playback: number[][] = [];
                emulator.audio.onPlayDataAsync.add((id, channels, samples) => {
                    playback.push([emulator.audio.getChannelFrequency(id), channels, samples.length, samples[0], samples[1]]);
                    return Promise.resolve(0);
                });
                assert.equal(call('sceVaudio_driver', output, 0x8000, pcm), 576);
                assert.equal(playback.length, 1);
                assert.equal(playback[0].join(','), [22050, 2, 1152, 0x1234, -0x2345].join(','));
                assert.equal(call('sceAudio', 0x647CEF33), 576);
                call('sceVaudio_driver', release);
                assert.equal(settle(30000), 0);
                assert.equal(call('sceVaudio', output, 0x8000, pcm), SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED);
                assert.equal(call('sceAudio', 0x01562BA3, 512), 0);
                assert.equal(call('sceAudio', 0x43196845), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
