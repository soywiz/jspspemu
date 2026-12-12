import {PspDisplay} from '../src/core/display';
import {InterruptManager} from '../src/core/interrupt';
import {TestMemory} from '../src/core/memory';
import {assert, describe, it} from './@microtest';

describe('PSP vblank', () => {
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

            const next = () => { void display.waitVblankStartAsync(waiter).then(() => { waits++; next() }) };
            next();
            for (let tick = 1; tick <= 2 * refreshRate; tick++) {
                now = tick * 1000 / refreshRate;
                display.frame();
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            }
            assert.equal(frames, 120);
            assert.equal(waits, 120);
            display.unregister();
        }
    });
});
