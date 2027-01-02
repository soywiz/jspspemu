import {PspDisplay} from '../src/core/display';
import {InterruptManager, PspInterrupts} from '../src/core/interrupt';
import {TestMemory} from '../src/core/memory';
import {PspController, PspControllerContributor, PspCtrlButtons, SceCtrlData} from '../src/core/controller';
import {WorkerInput} from '../src/emu/emulator_worker_protocol';
import type {EmulatorWorkerRequest} from '../src/emu/emulator_worker_protocol';
import {WorkerEmulatorController} from '../src/emu/worker_emulator_controller';
import {GeListMailbox} from '../src/emu/ge_list_protocol';
import {playerAssetUrl, playerRenderScale, playerServiceWorkerUrl, selectGeWorkerMode, selectPlayerExecution, useUnifiedWorker} from '../src/emu/player_execution';
import {decodeState, encodeState, StateBindings} from '../src/emu/persistent_state';
import {Stream} from '../src/global/stream';
import {KernelClock} from '../src/hle/manager/kernelclock';
import type {Thread} from '../src/hle/manager/thread';
import type {EmulatorContext} from '../src/emu/context';
import {sceDisplay} from '../src/hle/module/sceDisplay';
import {isWebKit} from '../src/global/browser';
import {AutomaticGraphics} from '../src/ui/automatic_graphics';
import {InputBindings} from '../src/html5/input_bindings';
import {assert, describe, it, Object_definePropertyTemporarilly} from './@microtest';

describe('Physical input bindings', () => {
    it('swaps conflicting assignments on one device and round-trips the custom controls', () => {
        const bindings = new InputBindings();
        assert.ok(bindings.assign('keyboard', 'cross', 'KeyD'));
        assert.equal(bindings.keyboardAction('KeyD'), 'cross');
        assert.equal(bindings.keyboardAction('KeyS'), 'circle');
        assert.equal(bindings.get('gamepad', 'cross'), 'button:0');
        assert.ok(bindings.assign('gamepad', 'quickSave', 'button:17'));
        assert.ok(bindings.assign('keyboard', 'quickLoad', null));
        assert.ok(!bindings.assign('keyboard', 'cross', 'Escape'));
        const restored = new InputBindings();
        restored.restore(bindings.serialize());
        assert.equal(restored.get('gamepad', 'quickSave'), 'button:17');
        assert.equal(restored.keyboardAction('KeyD'), 'cross');
        assert.equal(restored.keyboardAction('KeyS'), 'circle');
        assert.equal(restored.get('keyboard', 'quickLoad'), null);
        restored.restore('corrupt');
        assert.equal(restored.get('keyboard', 'quickLoad'), 'F3');
    });

    it('reads independently remapped gamepad axes and buttons', () => {
        const bindings = new InputBindings();
        const pad = {axes: [0, 0, -.3, 0], buttons: [{pressed: true}]} as unknown as Gamepad;
        assert.ok(bindings.assign('gamepad', 'analogLeft', 'axis:2:-'));
        assert.ok(bindings.assign('gamepad', 'quickLoad', 'button:0'));
        assert.equal(bindings.gamepadInputs.get('quickLoad')!(pad), 1);
        assert.equal(bindings.gamepadInputs.get('analogLeft')!(pad), .3);
        assert.equal(bindings.gamepadInputs.get('analogRight')!(pad), 0);
        assert.equal(bindings.gamepadInputs.get('cross'), undefined);
    });
});

describe('Browser player execution', () => {
    it('sends microphone chunks in sequence after a delayed emulator worker reply', () => {
        const messages: EmulatorWorkerRequest[] = [];
        const session = {cpu: {postMessage: (message: EmulatorWorkerRequest, buffers?: Transferable[]) => {
            messages.push(structuredClone(message, {transfer: buffers}));
        }}} as Parameters<WorkerEmulatorController['receive']>[0];
        const controller: WorkerEmulatorController = Object.assign(Object.create(WorkerEmulatorController.prototype), {session});
        const acknowledge = () => controller['receive'](session, {kind: 'microphoneSamplesReceived'});
        const write = (samples: number[], token = 7) => controller.sendMicrophone({token, sampleRate: 8000, samples: Float32Array.from(samples)});
        const audioPackets = () => messages.flatMap(message => message.kind === 'microphoneInput' && 'samples' in message.input
            ? [message.input] : []);
        const sentSamples = () => audioPackets().map(input => input.samples.join(','));

        controller.sendMicrophone({token: 7, connected: true});
        write([1, 2]);
        write([3, 4]);
        write([5]);
        assert.equal(sentSamples().join(';'), '1,2');
        acknowledge();
        assert.equal(sentSamples().join(';'), '1,2;3,4,5');

        write([6]);
        controller.sendMicrophone({token: 7, connected: false});
        controller.sendMicrophone({token: 8, sampleRate: 8000, samples: Float32Array.of(7, 8), connect: true});
        write([9], 8);
        acknowledge();
        assert.equal(sentSamples().join(';'), '1,2;3,4,5;7,8,9');
        assert.equal(audioPackets().slice(-1)[0].connect, true);

        write(Array.from({length: 1600}, (_, i) => i), 8);
        write([1600, 1601], 8);
        acknowledge();
        assert.equal(sentSamples().slice(-1)[0], Array.from({length: 1000}, (_, i) => i + 602).join(','));

        write([2000], 8);
        controller.sendMicrophone({token: 8, sampleRate: 16000, samples: Float32Array.of(2001)});
        acknowledge();
        assert.equal(sentSamples().slice(-1)[0], '2001');
    });

    it('distinguishes WebKit from the compatibility token used by Chromium', () => {
        assert.ok(isWebKit('Mozilla/5.0 AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15'));
        assert.ok(isWebKit('Mozilla/5.0 AppleWebKit/616.1.2 Mobile/15E148'));
        assert.ok(!isWebKit('Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'));
        assert.ok(!isWebKit(''));
    });

    it('keeps the original GE command across suspension, including a complete hide/show during a wait', () => {
        const host = GeListMailbox.create(), cpu = new GeListMailbox(host.buffer), ge = new GeListMailbox(host.buffer);
        let waits = 0;
        Object_definePropertyTemporarilly(Atomics, 'wait', {value: () => {
            switch (++waits) {
                case 1: host.setPageHidden(true); break;
                case 2: break; // Still in the background.
                case 3: host.setPageHidden(false); break;
                case 4: host.setPageHidden(true); host.setPageHidden(false); break;
                case 5: ge.publish(1, 42); break; // Reply races the timeout.
                default: throw new Error('Missed GE reply');
            }
            return 'timed-out';
        }}, () => assert.equal(cpu.wait(1, true), 42));
        assert.equal(waits, 5);
    });

    it('still fails stalled foreground commands and failed GE replies after resume', async () => {
        const host = GeListMailbox.create(), cpu = new GeListMailbox(host.buffer);
        let waits = 0;
        const error = await assert.catchExceptionAsync(() => Object_definePropertyTemporarilly(Atomics, 'wait', {value: () => {
            if (++waits === 1) {
                host.setPageHidden(true);
                host.setPageHidden(false);
            } else if (waits > 2) throw new Error('Unbounded foreground wait');
            return 'timed-out';
        }}, () => cpu.wait(1)));
        assert.equal(waits, 2);
        assert.equal(error.message, 'The GE worker did not answer a command.');
        host.publish(1, 0, true);
        assert.equal((await assert.catchExceptionAsync(() => cpu.wait(1))).message, 'The GE worker failed a command.');
    });

    it('defaults to 2× for touch-first devices and 4× for desktop, preserving explicit overrides', () => {
        for (const coarse of [true, false]) {
            for (const value of [null, '', '0', '2.5', '5', 'invalid']) {
                assert.equal(playerRenderScale(value, coarse), coarse ? 2 : 4);
            }
            for (const n of [1, 2, 3, 4]) assert.equal(playerRenderScale(String(n), coarse), n);
        }
    });

    it('uses the launcher revision for both workers without forwarding page or script parameters', () => {
        const base = 'https://example.org/psp/';
        const page = base + '?cpu=javascript&v=page#samples/lights.pbp';
        for (const asset of ['emulator_worker.js', 'gpu_worker.js', 'samples/index.json', 'service-worker.js']) {
            assert.equal(playerAssetUrl(asset, page, base + 'app.js?v=abcd&debug=1').href, base + asset + '?v=abcd');
            assert.equal(playerAssetUrl(asset, page, base + 'app.js').href, base + asset);
        }
    });

    it('reinstalls the local offline player when the build changes and keeps published revisions intact', () => {
        const base = 'http://localhost:8001/';
        const worker = (date: string, suffix = '') =>
            playerServiceWorkerUrl(date, base + '?code=private', base + 'app.js' + suffix).href;
        const date = '2026-12-23T12:23:02.173Z';
        assert.equal(worker(date), base + 'service-worker.js?build=' + encodeURIComponent(date));
        assert.ok(worker(date) !== worker('2026-12-23T12:23:02.174Z'));
        assert.equal(worker(''), base + 'service-worker.js');
        assert.equal(worker(date, '?v=abcd'), base + 'service-worker.js?v=abcd');
    });

    it('counts changed software frames separately from GE presentations, ignoring pitch padding and repeats', () => {
        const memory = new TestMemory(0x14000);
        const cpu = GeListMailbox.create();
        const ge = new GeListMailbox(cpu.buffer);
        let draws = 0;
        const canvas = {
            width: 2, height: 2,
            getContext: () => ({
                createImageData: () => ({width: 2, height: 2, data: new Uint8ClampedArray(16)}),
                putImageData: () => draws++,
                clearRect: () => {},
            }),
        } as unknown as OffscreenCanvas;
        const display = new PspDisplay(memory, new InterruptManager(), canvas, null!);
        display.setHostCanvasFrameCallback(() => cpu.addCanvasFrame());
        display.address = 0x10000;
        display.bufferWidth = 4;
        ge.publishFrame(9, false);
        display.update();
        display.update();
        memory.writeInt32(display.address + 8, 1); // Row padding is invisible.
        display.update();
        assert.equal(draws, 1);
        assert.equal(cpu.presentedFrames, 10);
        assert.equal(cpu.frames, 9); // GE capture still uses its own counter.
        memory.writeInt32(display.address + 20, 1);
        display.update();
        assert.equal(cpu.presentedFrames, 11);
        display.setEnabledDisplay(false);
        ge.publishFrame(10, true);
        display.update();
        assert.equal(cpu.presentedFrames, 12);
        display.setEnabledDisplay(true);
        display.update();
        assert.equal(cpu.presentedFrames, 13);
        display.address = 0;
        display.update();
        assert.equal(cpu.presentedFrames, 13);
        display.address = 0x10000;
        display.update();
        assert.equal(cpu.presentedFrames, 14);
        display.restoreClock(new KernelClock(() => {}), 0);
        display.update();
        assert.equal(cpu.presentedFrames, 15);
    });

    it('selects separate CPU and GE workers on a capable page without a URL flag', () => {
        assert.equal(selectPlayerExecution(true, null, null), 'split-workers');
        assert.equal(selectPlayerExecution(true, null, 'lists'), 'split-workers');
    });

    it('honors the disabled preference and falls back when workers are unavailable', () => {
        assert.equal(selectPlayerExecution(true, 'off', null), 'main');
        assert.equal(selectPlayerExecution(true, 'off', 'worker'), 'main');
        assert.equal(selectPlayerExecution(false, null, 'lists'), 'main');
    });

    it('still supports the original renderer-only benchmark link', () => {
        assert.equal(selectPlayerExecution(true, null, 'worker'), 'renderer-worker');
    });

    it('defaults the GE setting to automatic and lets explicit links override a saved choice', () => {
        assert.equal(selectGeWorkerMode(null, null), 'auto');
        assert.equal(selectGeWorkerMode('lists', 'split'), 'split');
        assert.equal(selectGeWorkerMode(null, 'invalid'), 'auto');
        assert.equal(selectGeWorkerMode('unified', 'split'), 'unified');
        assert.equal(selectGeWorkerMode('auto', 'unified'), 'auto');
    });

    it('co-locates Type-0 disc 1 on WebKit and follows explicit worker layout choices', () => {
        assert.ok(useUnifiedWorker(true, 'NPJH50443', null));
        assert.ok(!useUnifiedWorker(false, 'NPJH50443', null));
        assert.ok(!useUnifiedWorker(true, 'ULES00785', null));
        assert.ok(!useUnifiedWorker(true, undefined, null));
        assert.ok(!useUnifiedWorker(true, 'NPJH50443', 'split'));
        assert.ok(useUnifiedWorker(false, undefined, 'unified'));
        assert.equal(selectPlayerExecution(true, null, 'unified'), 'unified-worker');
        assert.equal(selectPlayerExecution(true, 'off', 'unified'), 'main');
    });

    it('co-locates the tested Puyo Pop Fever release on WebKit', () => {
        assert.ok(useUnifiedWorker(true, 'ULES00294', null));
        assert.ok(!useUnifiedWorker(false, 'ULES00294', null));
        assert.ok(!useUnifiedWorker(true, 'ULES00294', 'split'));
    });
});

describe('Automatic graphics', () => {
    function playback() {
        const mode = new AutomaticGraphics();
        let time = 0, presented = 0, vblanks = 0, flips = 0;
        const sample = (guest: number, shown: number, requested = shown, elapsed = 500, fsrActive = true) => {
            time += elapsed;
            presented += shown;
            vblanks += guest;
            flips += requested;
            return mode.sample(time, presented, {vblanks, flips}, fsrActive);
        };
        return {mode, sample};
    }

    it('lowers FSR before stepping through 2× and 1× when the guest stays slow', () => {
        const {mode, sample} = playback();
        sample(30, 15);
        assert.equal(mode.quality.scale, 4);
        assert.ok(mode.quality.fsr);
        for (const [scale, settling] of [[4, 1], [2, 2], [1, 2]]) {
            for (let i = 0; i < settling + 2; i++) assert.ok(!sample(26, 13));
            assert.ok(sample(26, 13));
            assert.equal(mode.quality.scale, scale);
            assert.ok(!mode.quality.fsr);
            assert.equal(mode.quality.fxaa, scale === 4);
        }
        assert.ok(!sample(15, 8));
        mode.reset();
        assert.equal(mode.quality.scale, 4);
        assert.ok(mode.quality.fsr);
    });

    it('skips inactive FSR and removes FXAA when sustained slowdown requires 2×', () => {
        const {mode, sample} = playback();
        const slow = () => sample(20, 20, 20, 500, false);
        sample(30, 30);
        sample(30, 30);
        assert.ok(!slow());
        assert.ok(slow());
        assert.equal(mode.quality.scale, 2);
        assert.ok(!mode.quality.fsr && !mode.quality.fxaa);
        for (let i = 0; i < 3; i++) assert.ok(!slow());
        assert.ok(slow());
        assert.equal(mode.quality.scale, 1);
        assert.ok(!mode.quality.fsr && !mode.quality.fxaa);
    });

    it('keeps 30 FPS games at full quality and detects missed framebuffer swaps at full guest speed', () => {
        const {mode, sample} = playback();
        for (let i = 0; i < 12; i++) assert.ok(!sample(30, 15));
        assert.ok(!sample(30, 20, 30));
        assert.ok(!sample(30, 15));
        assert.ok(!sample(30, 20, 30));
        assert.ok(sample(30, 20, 30));
        assert.equal(mode.quality.scale, 4);
        assert.ok(!mode.quality.fsr);
    });

    it('keeps graphics quality after one 250 ms interruption spanning two samples', () => {
        const {mode, sample} = playback();
        for (let i = 0; i < 5; i++) assert.ok(!sample(30, 30));
        assert.ok(!sample(22, 22));
        assert.ok(!sample(23, 23));
        for (let i = 0; i < 4; i++) assert.ok(!sample(30, 30));
        assert.equal(mode.quality.scale, 4);
        assert.ok(mode.quality.fsr);
    });

    it('keeps full quality through a brief shallow slowdown', () => {
        const {mode, sample} = playback();
        sample(30, 30);
        sample(30, 30);
        assert.ok(!sample(26, 26, 26, 499, false));
        assert.ok(!sample(28, 28, 28, 501, false));
        assert.ok(!sample(27, 27, 27, 501, false));
        for (let i = 0; i < 6; i++) assert.ok(!sample(30, 30));
        assert.equal(mode.quality.scale, 4);
    });

    it('still lowers the scale when a shallow slowdown persists', () => {
        const {mode, sample} = playback();
        sample(30, 30);
        sample(30, 30);
        for (let i = 0; i < 5; i++) assert.ok(!sample(27, 27, 27, 500, false));
        assert.ok(sample(27, 27, 27, 500, false));
        assert.equal(mode.quality.scale, 2);
    });

    it('discards samples while paused, after long timer gaps, or after a counter reset', () => {
        const {mode, sample} = playback();
        sample(30, 15);
        sample(30, 15);
        assert.ok(!sample(26, 13));
        assert.ok(!sample(26, 13));
        mode.suspend();
        assert.ok(!sample(0, 0, 0, 3000));
        assert.ok(!sample(26, 13));
        assert.ok(!sample(4, 2, 2, 7000));
        assert.ok(!sample(-60, -20));
        assert.ok(!sample(26, 13));
        assert.ok(!sample(26, 13));
        assert.ok(mode.quality.fsr);
    });
});

describe('PSP vblank', () => {
    it('restores a state captured after the VBlank interrupt line was created', () => {
        const interrupt = PspInterrupts.PSP_VBLANK_INT;
        const previous = {interrupts: new InterruptManager()};
        previous.interrupts.interrupt(interrupt);
        const saved = encodeState(previous, new StateBindings(previous, {}), 'display', 0, false);

        const current = {interrupts: new InterruptManager()};
        const clock = new KernelClock(() => {});
        const display = new PspDisplay(new TestMemory(1024), current.interrupts, null!, null!, clock);
        display.register();
        try {
            const bindings = new StateBindings(current, {});
            const line = current.interrupts.get(interrupt);
            decodeState(saved, bindings, 'display').restore();
            assert.equal(current.interrupts.get(interrupt), line);
        } finally {
            display.unregister();
        }
    });

    it('suspends guest VBlank timers at a save state boundary and rearms them afterward', () => {
        const clock = new KernelClock(() => {});
        const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!, clock);
        let vblanks = 0;
        display.vblank.add(() => vblanks++);
        display.register();
        const waitingForEnd = display.pauseHostTimers();
        clock.advanceMicroseconds(60_000);
        assert.equal(clock.runDue(), false);
        assert.equal(vblanks, 0);
        display.resumeHostTimers(waitingForEnd);
        clock.advanceMicroseconds(1);
        assert.equal(clock.runDue(), true);
        assert.equal(vblanks, 1);
        display.unregister();
    });

    it('preserves the refresh position when restoring an older wall-clock state', () => {
        const clock = new KernelClock(() => {});
        const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!);
        Object.assign(display, {startTime: 1000});
        display.restoreClock(clock, 1085);
        display.updateTime();
        const reference = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!, clock);
        clock.advanceMicroseconds(85_000);
        reference.updateTime();
        assert.equal(display.vblankCount, reference.vblankCount);
        assert.equal(display.secondsLeftForVblankStart, reference.secondsLeftForVblankStart);
    });

    it('uses the current host callback after restoring display state', () => {
        const freshRuntime = () => {
            let now = 0;
            const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!);
            Object.assign(display, {getCurrentMs: () => now});
            const bindings = new StateBindings(display, {});
            let calls = 0;
            display.setHostVblankCallback(() => { calls++; });
            return {display, bindings, runFrame: () => {
                now += 20;
                display.frame();
                display.pauseHostTimers();
                return calls;
            }};
        };

        const original = freshRuntime();
        const bytes = encodeState(original.display, original.bindings, 'display', 0, false);
        const next = freshRuntime();
        decodeState(bytes, next.bindings, 'display').restore();
        assert.equal(next.runFrame(), 1);
        assert.equal(original.runFrame(), 1);
    });

    it('releases vblank waits without a host frame', async () => {
        const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!);
        const waiter = {delayMicrosecondsAsync: () => Promise.resolve(0)};
        display.register();
        try {
            assert.equal(await display.waitVblankStartAsync(waiter), 0);
            const first = display.vblankCount;
            assert.equal(await display.waitVblankStartAsync(waiter, 2), 0);
            assert.ok(display.vblankCount >= first + 2);
        } finally {
            display.unregister();
        }
    });

    it('runs at the same rate on 60 Hz and 120 Hz hosts', async () => {
        for (const refreshRate of [60, 120]) {
            let now = 0;
            const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!);
            Object.assign(display, {getCurrentMs: () => now});
            const waiter = {delayMicrosecondsAsync: () => Promise.resolve(0)};
            let frames = 0;
            let waits = 0;
            display.vblank.add(() => { frames++ });
            display.register();

            const next = () => { void Promise.resolve(display.waitVblankStartAsync(waiter)).then(() => { waits++; next() }) };
            next();
            for (let tick = 1; tick <= 2 * refreshRate; tick++) {
                now = tick * 1000 / refreshRate;
                display.frame();
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            }
            assert.equal(frames, 119);
            assert.equal(waits, 119);
            display.unregister();
        }
    });
});

describe('PSP scheduler clock', () => {
    it('fast-forwards through each guest deadline in order and resumes pacing without a wall-time debt', () => {
        const events: number[] = [];
        let wakes = 0;
        const clock = new KernelClock(() => wakes++, true);
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => 0}, () => {
                for (const delay of [16_683, 2_000, 16_683]) clock.schedule(delay, () => events.push(clock.microseconds));
                clock.idle();
                assert.equal(clock.isIdle, true);
                clock.setFastForward(true);
                assert.equal(wakes, 1);
                assert.equal(clock.isIdle, false);
                for (let i = 0; i < 3; i++) {
                    clock.idle();
                    assert.equal(clock.runDue(), true);
                }
                assert.equal(events.join(','), '2000,16683,16683');
                clock.paceFrame();
                clock.advanceMicroseconds(16_683);
                assert.equal(clock.waitForPlayback(0), false);
                clock.setFastForward(false);
                clock.paceFrame();
                assert.equal(clock.waitForPlayback(0), false);
                clock.advanceMicroseconds(16_683);
                assert.equal(clock.waitForPlayback(0), true);
                const before = wakes;
                clock.setFastForward(true);
                clock.setFastForward(true);
                assert.equal(wakes, before + 1);
                assert.equal(clock.waitForPlayback(0), false);
                assert.equal(clock.microseconds, 50_049);
            });
        } finally {
            clock.stop();
        }
    });

    it('paces immediate flips from a vblank handler without blocking the interrupt or extending the clock on every flip', () => {
        let hostMs = 100;
        const clock = new KernelClock(() => {}, true);
        const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!, clock);
        const context = {display, ge: {finishRenderTargetWrites() {}}} as unknown as EmulatorContext;
        const module = new sceDisplay(context);
        const thread = {manager: {clock, dispatchEnabled: true}, state: {insideInterrupt: true}} as Thread;
        const flip = (address: number) => module.sceDisplaySetFrameBuf(address, 512, display.pixelFormat, 0, thread);
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
                assert.equal(flip(0x04044000), 0);
                assert.equal(clock.waitForPlayback(hostMs), false);
                clock.advanceMicroseconds(16_683);
                hostMs += 4;
                assert.equal(flip(0x04000000), 0);
                assert.equal(display.address, 0x04000000);
                assert.equal(clock.waitForPlayback(hostMs), true);
                assert.equal(clock.microseconds, 16_683);
                clock.resetHostTiming();
                assert.equal(clock.waitForPlayback(hostMs), false);
            });
        } finally {
            clock.stop();
        }
    });

    it('paces newly presented frames without pacing idle vblanks or fast-forward', () => {
        let hostMs = 100;
        let presented = false;
        const clock = new KernelClock(() => {}, true);
        const display = new PspDisplay(new TestMemory(1024), new InterruptManager(), null!, null!, clock);
        display.setHostVblankCallback(() => presented);
        display.register();
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
                const vblank = () => {
                    clock.advanceMicroseconds(17_000);
                    assert.equal(clock.runDue(), true);
                };

                vblank();
                vblank();
                assert.equal(clock.waitForPlayback(hostMs), false);

                presented = true;
                vblank();
                hostMs += 4;
                vblank();
                const guestTime = clock.microseconds;
                assert.equal(clock.waitForPlayback(hostMs), true);
                assert.equal(clock.microseconds, guestTime);

                clock.setFastForward(true);
                vblank();
                assert.equal(clock.waitForPlayback(hostMs), false);
            });
        } finally {
            display.unregister();
            clock.stop();
        }
    });

    it('dispatches short guest timers within a bounded lead over the host clock', () => {
        const events: number[] = [];
        const clock = new KernelClock(() => clock.runDue(), true);
        let hostMs = 0;
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
                const schedule = (delay: number) => clock.schedule(delay, () => events.push(clock.microseconds));
                schedule(200);
                schedule(700);
                schedule(800);
                clock.idle();
                clock.idle();
                assert.equal(events.join(','), '200,700');
                clock.idle();
                assert.equal(events.join(','), '200,700');
                assert.equal(clock.microseconds, 700);

                hostMs = 0.1;
                clock.leaveIdle();
                clock.idle();
                assert.equal(events.join(','), '200,700,800');
            });
        } finally {
            clock.stop();
        }
    });

    it('keeps guest CPU time that runs ahead of the browser clock', () => {
        const clock = new KernelClock(() => {}, true);
        let hostMs = 0;
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
                clock.schedule(1_000_000, () => {});
                clock.idle();
                clock.leaveIdle();

                clock.advanceMicroseconds(12_000);
                clock.idle();
                hostMs = 5;
                assert.equal(clock.eventMicroseconds, 12_000);
                hostMs = 15;
                assert.equal(clock.eventMicroseconds, 15_000);
            });
        } finally {
            clock.stop();
        }
    });

    it('paces a busy movie loop without advancing guest time or slowing later loading', () => {
        let hostMs = 100, delay = 0, wakes = 0;
        let wake!: () => void;
        const clock = new KernelClock(() => wakes++, true);
        const setTimer = (callback: () => void, milliseconds: number) => {
            wake = callback;
            delay = milliseconds;
            return 0;
        };
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            Object_definePropertyTemporarilly(globalThis, 'setTimeout', {configurable: true, value: setTimer}, () => {
                clock.advanceMicroseconds(5_000_000);
                clock.paceFrame();
                clock.advanceMicroseconds(17_000);
                hostMs += 5;
                assert.equal(clock.waitForPlayback(hostMs), true);
                assert.equal(delay, 12);
                hostMs += delay;
                wake();
                assert.equal(wakes, 1);
                assert.equal(clock.eventMicroseconds, 5_017_000);
                assert.equal(clock.waitForPlayback(hostMs), false);
                clock.advanceMicroseconds(200_000);
                assert.equal(clock.waitForPlayback(hostMs), false);
                clock.paceFrame();
                clock.advanceMicroseconds(17_000);
                clock.resetHostTiming();
                assert.equal(clock.waitForPlayback(hostMs), false);
                const headless = new KernelClock(() => {});
                headless.paceFrame();
                headless.advanceMicroseconds(17_000);
                assert.equal(headless.waitForPlayback(hostMs), false);
            });
        });
    });

    it('recovers a short playback delay without adding a pause to the following frames', () => {
        let hostMs = 100;
        const events: number[] = [];
        const clock = new KernelClock(() => clock.runDue(), true);
        try {
            Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
                clock.paceFrame();
                clock.schedule(2_000, () => events.push(clock.microseconds));

                hostMs = 154;
                assert.equal(clock.waitForPlayback(hostMs), false);
                clock.idle();
                assert.equal(events.join(), '2000');

                hostMs = 156;
                clock.advanceMicroseconds(58_000);
                assert.equal(clock.microseconds, 60_000);
                assert.equal(clock.waitForPlayback(hostMs), false);

                clock.advanceMicroseconds(5_000);
                assert.equal(clock.waitForPlayback(hostMs), true);
                assert.equal(clock.microseconds, 65_000);

                clock.resetHostTiming();
                clock.schedule(40_000, () => events.push(clock.microseconds));
                clock.idle();
                clock.leaveIdle();
                hostMs += 54;
                clock.idle();
                assert.equal(clock.isIdle, true);
                assert.equal(clock.eventMicroseconds, 97_000);
                assert.equal(events.join(), '2000');
            });
        } finally {
            clock.stop();
        }
    });

    it('bounds browser catch-up after a long CPU burst without shortening the next guest timer', () => {
        let hostMs = 0, delay = 0;
        let wake!: () => void;
        const events: number[] = [];
        const clock = new KernelClock(() => clock.runDue(), true);
        const setTimer = (callback: () => void, milliseconds: number) => {
            wake = callback;
            delay = milliseconds;
            return 0;
        };
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            Object_definePropertyTemporarilly(globalThis, 'setTimeout', {configurable: true, value: setTimer}, () => {
                clock.schedule(25_010_000, () => events.push(clock.microseconds));
                clock.schedule(25_015_000, () => events.push(clock.microseconds));
                clock.idle();
                clock.leaveIdle();
                // A loader polls for 25 seconds of PSP time in five wall seconds.
                hostMs = 5000;
                clock.advanceMicroseconds(25_000_000);
                clock.idle();
                assert.equal(delay, 26);
                hostMs += 16;
                assert.equal(clock.eventMicroseconds, 25_000_000);
                hostMs += delay - 16;
                wake();
                assert.equal(clock.microseconds, 25_010_000);
                clock.idle();
                assert.equal(delay, 5);
                hostMs += delay;
                wake();
                assert.equal(events.join(), '25010000,25015000');
            });
        });
    });

    it('uses the allowed lead when rounding host wakeup delays', () => {
        const clock = new KernelClock(() => clock.runDue(), true);
        let hostMs = 0, delay = 0, guestUs = 0;
        let wake!: () => void;
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            const setTimer = (callback: () => void, milliseconds: number) => {
                wake = callback;
                delay = milliseconds;
                return 0;
            };
            Object_definePropertyTemporarilly(globalThis, 'setTimeout', {configurable: true, value: setTimer}, () => {
                clock.schedule(1600, () => { guestUs = clock.microseconds; });
                clock.idle();
                hostMs += delay;
                wake();
                assert.equal(delay, 1);
                assert.equal(guestUs, 1600);
            });
        });
    });

    it('keeps elapsed device time when an earlier idle wakeup fires', () => {
        for (const paced of [false, true]) {
            const events: number[] = [];
            const clock = new KernelClock(() => clock.runDue(), paced);
            let wake!: () => void;
            const setTimer = (callback: () => void) => { wake = callback; return 1; };
            Object_definePropertyTemporarilly(globalThis, 'setTimeout', {configurable: true, value: setTimer}, () => {
                clock.schedule(2_000, () => events.push(clock.microseconds));
                clock.schedule(31_208, () => events.push(clock.microseconds));
                clock.idle();
                // A drive operation accounts for its elapsed time before the
                // browser dispatches the already armed timeout.
                clock.advanceMicroseconds(20_000);
                wake();
                assert.equal(events.join(), '20000');
                assert.equal(clock.runDue(), false);
                clock.idle();
                wake();
                assert.equal(events.join(), '20000,31208');
            });
        }
    });

    it('replaces an idle host wakeup when cancelling the next guest deadline', () => {
        const clock = new KernelClock(() => {});
        const delays: number[] = [], cancelled: number[] = [];
        let hostMs = 0;
        const setTimer = (_callback: () => void, delay: number) => delays.push(delay);
        const clearTimer = (timer: number) => cancelled.push(timer);
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            Object_definePropertyTemporarilly(globalThis, 'setTimeout', {configurable: true, value: setTimer}, () => {
                Object_definePropertyTemporarilly(globalThis, 'clearTimeout', {configurable: true, value: clearTimer}, () => {
                    const first = clock.schedule(10_000, () => {});
                    const last = clock.schedule(30_000, () => {});
                    const middle = clock.schedule(20_000, () => {});
                    clock.idle();
                    hostMs = 3;
                    middle();
                    assert.equal(cancelled.length, 0);
                    first();
                    assert.equal(cancelled.join(), '1');
                    assert.equal(delays.join(), '10,27');
                    assert.equal(clock.microseconds, 3000);
                    hostMs = 5;
                    last();
                    assert.equal(clock.microseconds, 5000);
                    assert.equal(cancelled.join(), '1,2');
                    assert.equal(delays.length, 2);
                    assert.ok(clock.isIdle);
                });
            });
        });
    });

    it('checks the next CPU deadline after timer cancellation and dispatch', () => {
        const clock = new KernelClock(() => {});
        const fired: number[] = [];
        clock.schedule(15, () => fired.push(15));
        const cancel = clock.schedule(5, () => fired.push(5));
        clock.schedule(20, () => fired.push(20));
        cancel();
        assert.equal(clock.advance(222 * 5), false);
        assert.equal(clock.advance(222 * 10), true);
        assert.equal(clock.runDue(), true);
        assert.equal(clock.advance(222 * 4), false);
        assert.equal(clock.advance(222), true);
        assert.equal(clock.runDue(), true);
        assert.equal(clock.advance(222), false);
        assert.equal(fired.join(','), '15,20');
    });

    it('services browser deadlines in order after the host timer wakes late', async () => {
        const events: number[] = [];
        const clock = new KernelClock(() => {
            if (clock.runDue() && events.length === 1) clock.idle();
        }, true);
        try {
            clock.schedule(1000, () => events.push(clock.microseconds));
            clock.schedule(3000, () => events.push(clock.microseconds));
            clock.idle();
            // Hold the host past both deadlines before letting its callbacks run.
            const until = performance.now() + 12;
            while (performance.now() < until) { /* wait for host lateness */ }
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            assert.equal(events.join(','), '1000,3000');
        } finally {
            clock.stop();
        }
    });

    it('wakes for a timer scheduled while idle', async () => {
        for (const hasLaterTimer of [false, true]) {
            const clock = new KernelClock(() => clock.runDue());
            if (hasLaterTimer) clock.schedule(20_000_000, () => {});
            clock.idle();
            let timeout: number | undefined;
            try {
                const fired = new Promise<true>(resolve => clock.schedule(6, () => resolve(true)));
                const stalled = new Promise<false>(resolve => { timeout = window.setTimeout(() => resolve(false), 1000); });
                assert.equal(await Promise.race([fired, stalled]), true);
            } finally {
                window.clearTimeout(timeout);
                clock.stop();
            }
        }
    });
});

describe('PSP controller sampling', () => {
    it('shares button and analogue input together with the CPU worker', () => {
        const host = WorkerInput.create();
        const worker = new WorkerInput(host.buffer);
        const sample = new SceCtrlData();
        worker.read(sample);
        assert.equal(sample.lx, 128);
        assert.equal(sample.ly, 128);

        host.publish(PspCtrlButtons.leftTrigger | PspCtrlButtons.cross, 17, 253);
        worker.read(sample);
        assert.equal(sample.buttons, PspCtrlButtons.leftTrigger | PspCtrlButtons.cross);
        assert.equal(sample.lx, 17);
        assert.equal(sample.ly, 253);

        host.publish(PspCtrlButtons.none, 128, 128);
        worker.read(sample);
        assert.equal(sample.buttons, PspCtrlButtons.none);
        assert.equal(sample.lx, 128);
        assert.equal(sample.ly, 128);
    });
    it('sends neutral samples while a system overlay captures host input', () => {
        const controller = new PspController();
        const input = new class extends PspControllerContributor {}();
        controller.addContributor(input);
        controller.samplingMode = 1;
        input.data.buttons = PspCtrlButtons.cross;
        input.data.x = 1;

        controller.setHostInputBlocked(true);
        controller.frame(100);
        const captured = Stream.fromSize(16);
        assert.equal(controller.peekSamples(captured, 1), 1);
        const neutral = SceCtrlData.struct.read(captured.sliceFrom(0));
        assert.equal(neutral.buttons, PspCtrlButtons.none);
        assert.equal(neutral.lx, 128);

        controller.setHostInputBlocked(false);
        controller.frame(200);
        const resumed = Stream.fromSize(16);
        assert.equal(controller.peekSamples(resumed, 1), 1);
        const controls = SceCtrlData.struct.read(resumed.sliceFrom(0));
        assert.equal(controls.buttons, PspCtrlButtons.cross);
        assert.equal(controls.lx, 255);
    });

    it('consumes available samples and only waits when the buffer is empty', async () => {
        const controller = new PspController();
        controller.samplingMode = 1;
        const input = new class extends PspControllerContributor {}();
        controller.addContributor(input);
        const peeked = Stream.fromSize(16);
        const buffered = Stream.fromSize(16);
        const pending = Stream.fromSize(16);

        controller.frame(100);
        assert.equal(controller.peekSamples(peeked, 1), 1);
        assert.equal(controller.readSamples(buffered, 1), 1);
        const waiting = controller.readSamples(pending, 1);
        assert.ok(typeof waiting !== 'number');

        input.data.buttons = PspCtrlButtons.cross;
        input.data.x = 1;
        controller.frame(200);
        assert.equal(await waiting, 1);

        buffered.position = pending.position = 0;
        const earlier = SceCtrlData.struct.read(buffered);
        const latest = SceCtrlData.struct.read(pending);
        assert.equal(earlier.timeStamp, 100);
        assert.equal(earlier.buttons, PspCtrlButtons.none);
        assert.equal(latest.timeStamp, 200);
        assert.equal(latest.buttons, PspCtrlButtons.cross);
        assert.equal(latest.lx, 255);
    });
});
