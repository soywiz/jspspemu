import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync} from '../../src/global/async';
import {sceUsbCam} from '../../src/hle/module/sceUsbCam';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP USB camera still images', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`captures and cancels still images through guest imports on the ${backend}`, async () => {
            const jpeg = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/jpeg/background2x1.jpg'));
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('camera shutter', 0, 0x20, 0x2000);
                const control = threadManager.create('camera control', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const controller = syscallFixture(interpreted, emulator.context, control.state).call;
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, destination = params + 128;
                let token = 0;
                emulator.camera.onRequest = request => {
                    token = request?.token ?? 0;
                    if (request?.format) {
                        assert.equal(request.format.width, 480);
                        assert.equal(request.format.height, 272);
                        assert.equal(request.format.maxBytes, jpeg.length + 100);
                        assert.ok('mirror' in request.format && request.format.mirror === true);
                    }
                };
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };
                assert.equal(camera(0xE5959C36), 0x80243901);
                memory.getPointerU32Array(params, 24).set([24, 7, jpeg.length + 100, 0x100, 1, 15]);
                assert.equal(camera(0x3F0CF289, params), 0);
                assert.equal(camera(0xFB0A6C5D, destination, 32), 0x80243903);
                assert.equal(camera(0xFB0A6C5D, destination, jpeg.length + 32), 0);
                assert.equal(camera(0x1A46CFE7), 0x8024390E);
                assert.equal(token, 0);
                advance(9000000);
                assert.equal(token, 0);
                advance(1100000);
                assert.ok(token > 0);
                const first = token;
                emulator.camera.receive({token, connected: true, jpeg});
                assert.equal(camera(0xE5959C36), jpeg.length);
                assert.equal(camera(0x1A46CFE7), jpeg.length);
                assert.equal(camera(0x1A46CFE7), 0x8024390C);
                assert.ok(memory.getPointerU8Array(destination, jpeg.length).every((byte, index) => byte === jpeg[index]));

                memory.getPointerU32Array(params, 60).set([60, 9, 5, jpeg.length + 100, 30, 0, 1, 0, 1, 0]);
                assert.equal(camera(0x0A41A298, params), 0);
                memory.memset(destination, 0xCC, jpeg.length + 100);
                camera(0x61BE5CAC, destination, jpeg.length + 32);
                assert.ok(thread.waitingPromise);
                assert.ok(token > first);
                emulator.camera.receive({token: first, connected: true, jpeg});
                assert.ok(thread.waitingPromise);
                assert.equal(memory.lbu(destination), 0xCC);
                assert.equal(controller('sceUsbCam', 0xA720937C), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0 >>> 0, 0x8024390C);

                assert.equal(camera(0xFB0A6C5D, destination, 64), 0);
                camera(0x7563AFA1);
                assert.ok(thread.waitingPromise);
                emulator.camera.receive({token, connected: true, jpeg});
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0 >>> 0, 0x8024390A);
                assert.equal(camera(0xE5959C36), 64);
                assert.ok(memory.getPointerU8Array(destination, 64).every((byte, index) => byte === jpeg[index]));
                assert.equal(memory.lbu(destination + 64), 0xCC);

                assert.equal(camera(0xFB0A6C5D, destination, jpeg.length + 32), 0);
                emulator.camera.receive({token, connected: false});
                assert.equal(camera(0x1A46CFE7), 0x8024390E);
                assert.equal(camera(0x1A46CFE7), 0x8024390C);

                emulator.camera.onRequest = undefined;
                assert.equal(camera(0x61BE5CAC, destination, jpeg.length + 32), 0x8024390E);
                assert.equal(camera(0xE5959C36), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

    it('restarts a restored shutter timer and rejects frames from the previous capture', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, moduleManager, threadManager} = emulator.context;
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const camera = moduleManager.getByName('sceUsbCam').getInstance(sceUsbCam)!;
            const params = 0x08830000, destination = params + 128;
            let token = 0;
            emulator.camera.onRequest = request => token = request?.token ?? 0;
            memory.getPointerU32Array(params, 24).set([24, 7, 32768, 0, 1, 15]);
            assert.equal(camera.sceUsbCamSetupStill(params), 0);
            assert.equal(camera.sceUsbCamStillInput(destination, 128), 0);
            await emulator.saveState();
            threadManager.clock.advanceMicroseconds(10100000);
            while (threadManager.clock.runDue()) { }
            const oldToken = token;
            assert.ok(oldToken > 0);
            await emulator.loadState();
            assert.equal(token, 0);
            threadManager.clock.advanceMicroseconds(10100000);
            while (threadManager.clock.runDue()) { }
            assert.ok(token > oldToken);
            const jpeg = Uint8Array.of(255, 216, 255, 217);
            emulator.camera.receive({token: oldToken, connected: true, jpeg});
            assert.equal(camera.sceUsbCamStillPollInputEnd(), 0x8024390E);
            emulator.camera.receive({token, connected: true, jpeg});
            assert.equal(camera.sceUsbCamStillPollInputEnd(), jpeg.length);
        } finally { emulator.stop(); }
    });
});
