import {CpuSpecialAddresses} from "../src/core/cpu/cpu_core";
import {Emulator} from "../src/emu/emulator";
import {AcceptCallbacks, WaitingThreadInfo} from "../src/global/utils";
import {assert, describe, it} from "./@microtest";

describe('save states', () => {
    it('restores guest memory and a pending kernel wait after the semaphore changes', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const context = emulator.context;
            context.symbolLookup = {getSymbolAt: () => null};
            const manager = context.threadManager;
            const thread = manager.create('waiter', CpuSpecialAddresses.EXIT_THREAD, 10);
            const semaphores = manager.semaphores;
            const semaphore = semaphores.create('saved semaphore', 0, 0, 1);
            const address = 0x08001000;
            const vram = 0x04000000;
            const byte = emulator.memory.getPointerU8Array(address, 1);
            byte[0] = 123;
            let readbacks = 0;
            emulator.memory.deferVramWrite(vram, 4, 4, destination => {
                if (destination) {
                    destination[0] = 45;
                    readbacks++;
                }
            });
            thread.state.fpr_i[2] = 0x7fc01234;
            thread.start();
            const wait = semaphores.wait(thread, semaphore, 1, null, AcceptCallbacks.NO);
            assert.ok(wait instanceof WaitingThreadInfo);
            thread.suspendUntilDone(wait as WaitingThreadInfo<number>);
            await emulator.saveState();
            assert.equal(readbacks, 1);

            for (let attempt = 0; attempt < 2; attempt++) {
                semaphores.signal(semaphore, 1, 10);
                assert.ok(thread.running);
                thread.stop('test advanced past the checkpoint');
                thread.state.fpr_i[2] = 0;
                byte[0] = 0;
                emulator.memory.sb(vram, 0);
                emulator.memory.sb(address + 0x1000, 88);
                await emulator.loadState();

                assert.equal(byte[0], 123);
                assert.equal(emulator.memory.lbu(vram), 45);
                assert.equal(readbacks, 1);
                assert.equal(emulator.memory.lbu(address + 0x1000), 0);
                assert.equal(thread.state.fpr_i[2], 0x7fc01234);
                assert.ok(!thread.running && thread.waitingPromise);
            }
        } finally {
            emulator.stop();
        }
        assert.ok(!emulator.hasSavedState);
    });
});
