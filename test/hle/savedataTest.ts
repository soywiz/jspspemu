import {TestMemory} from "../../src/core/memory";
import {EmulatorContext, SystemMessageOptions, SystemMessageResult} from "../../src/emu/context";
import {Stream} from "../../src/global/stream";
import {Config} from "../../src/hle/config";
import {FileManager} from "../../src/hle/manager/file";
import {KernelClock} from "../../src/hle/manager/kernelclock";
import {Thread} from "../../src/hle/manager/thread";
import {sceUtility} from "../../src/hle/module/sceUtility";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {ButtonPreference} from "../../src/hle/structs";
import {MemoryStickVfs} from "../../src/hle/vfs/vfs_ms";
import {StorageVfs} from "../../src/hle/vfs/vfs_storage";
import {assert, describe, it} from "../@microtest";

describe('PSP message dialogs', () => {
    function showMessage(options: number, confirm = ButtonPreference.NA) {
        const context = new EmulatorContext();
        const clock = new KernelClock(() => {});
        const manager = {clock, dispatchEnabled: true} as Thread['manager'];
        context.threadManager = manager;
        const thread = {state: {insideInterrupt: true, IC: false}, manager} as unknown as Thread;
        const utility = new sceUtility(context);
        const params = Stream.fromSize(708);
        params.writeInt32(params.length);
        params.sliceFrom(0x08).writeInt32(confirm);
        params.sliceFrom(0x34).writeInt32(1);
        params.sliceFrom(0x3c).writeStringz('Continue playing?');
        params.sliceFrom(0x23c).writeInt32(options);
        let opened = 0;
        let request: SystemMessageOptions | undefined;
        let answer!: (answer: SystemMessageResult) => void;
        const response = new Promise<SystemMessageResult>(resolve => { answer = resolve; });
        context.showSystemMessage = (message, options) => {
            assert.equal(message, 'Continue playing?');
            opened++;
            request = options;
            return response;
        };
        assert.equal(utility.sceUtilityMsgDialogInitStart(params.sliceFrom(0), thread), 0);
        clock.advanceMicroseconds(550000);
        assert.ok(clock.runDue());
        return {utility, params, answer, update: () => utility.sceUtilityMsgDialogUpdate(1, thread),
            get request() { return request; }, get opened() { return opened; }};
    }

    it('keeps processing while a single host overlay waits for an answer', async () => {
        const dialog = showMessage(0x110);
        assert.equal(dialog.update(), 0);
        assert.equal(dialog.update(), 0);
        assert.equal(dialog.opened, 1);
        assert.equal(dialog.request!.defaultNo, true);
        assert.equal(dialog.request!.swapButtons, false);
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 2);
        dialog.answer(false);
        await Promise.resolve();
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 3);
        assert.equal(dialog.params.sliceFrom(0x240).readUInt32(), 2);
    });

    it('uses the game dialog parameter to confirm with circle', () => {
        const dialog = showMessage(0x10, ButtonPreference.JAP);
        dialog.update();
        assert.equal(dialog.request!.swapButtons, true);
    });

    it('closes the overlay when the game aborts and ignores its pending answer', async () => {
        const dialog = showMessage(0x10);
        dialog.update();
        assert.equal(dialog.utility.sceUtilityMsgDialogAbort(), 0);
        assert.equal(dialog.request!.signal!.aborted, true);
        dialog.answer(true);
        await Promise.resolve();
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 2);
        for (let frame = 0; frame < 7; frame++) dialog.update();
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 3);
        assert.equal(dialog.params.sliceFrom(0x240).readUInt32(), 0);
    });
});

describe('savedata updates', () => {
    it('completes a savedata update started from a VBlank interrupt', async () => {
        const context = new EmulatorContext();
        context.config = new Config();
        context.config.memoryStickInserted = false;
        const clock = new KernelClock(() => {});
        const manager = {clock, dispatchEnabled: true} as Thread['manager'];
        context.threadManager = manager;
        const thread = {state: {insideInterrupt: true, IC: false}, manager} as unknown as Thread;
        const utility = new sceUtility(context);
        const params = Stream.fromSize(1480);
        params.slice().writeInt32(params.length);

        assert.equal(utility.sceUtilitySavedataInitStart(params), 0);
        clock.advanceMicroseconds(100000);
        assert.ok(clock.runDue());
        assert.equal(utility.sceUtilitySavedataUpdate(1, thread), 0);
        assert.equal(utility.sceUtilitySavedataGetStatus(), 2);

        await new Promise<void>(resolve => setTimeout(resolve, 0));
        assert.equal(utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(params.sliceFrom(0x1c).readUInt32(), SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_MEMSTICK);
    });
});

describe('savedata writes', () => {
    it('updates signed files together with their metadata', async () => {
        const context = new EmulatorContext();
        context.config = new Config();
        context.memory = new TestMemory(0x20000);
        const storage = new StorageVfs('savedata-write', ['PSP', 'PSP/SAVEDATA']);
        const memoryStick = new MemoryStickVfs([storage], context.callbackManager, context.memory);
        context.fileManager = new FileManager().mount('ms0', memoryStick);
        const clock = new KernelClock(() => {});
        const manager = {clock, dispatchEnabled: true} as Thread['manager'];
        context.threadManager = manager;
        const thread = {state: {IC: true}, manager} as unknown as Thread;

        const address = 0x10000;
        async function run(mode: number, name: string, value = '') {
            const params = Stream.fromSize(1480);
            params.writeInt32(params.length);
            params.sliceFrom(0x30).writeInt32(mode);
            params.sliceFrom(0x3c).writeStringz('TEST99901');
            params.sliceFrom(0x4c).writeStringz('ABC');
            params.sliceFrom(0x64).writeStringz(name);
            params.sliceFrom(0x74).writeUInt32(address).writeUInt32(128).writeUInt32(value.length);
            context.memory.getPointerStream(address, 128)!.writeString(value);
            const utility = new sceUtility(context);
            assert.equal(utility.sceUtilitySavedataInitStart(params.sliceFrom(0)), 0);
            clock.advanceMicroseconds(100000);
            assert.ok(clock.runDue());
            assert.equal(await utility.sceUtilitySavedataUpdate(1, thread), 0);
            const result = params.sliceFrom(0x1c).readUInt32();
            const length = params.sliceFrom(0x7c).readUInt32();
            return {result, text: context.memory.getPointerStream(address, length)!.readString(length)};
        }

        assert.equal((await run(13, 'DATA.BIN', 'Original')).result, 0);
        assert.equal((await run(17, 'OTHER.BIN', 'Another file')).result, 0);
        assert.equal((await run(17, 'DATA.BIN', 'Updated payload')).result, 0);
        const first = await run(15, 'DATA.BIN');
        const second = await run(15, 'OTHER.BIN');
        assert.equal(first.result, 0);
        assert.equal(first.text, 'Updated payload');
        assert.equal(second.result, 0);
        assert.equal(second.text, 'Another file');

        await storage.setReadOnlyAsync('PSP/SAVEDATA/TEST99901ABC/PARAM.SFO', true);
        assert.equal((await run(17, 'DATA.BIN', 'Failed write')).result, SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR);
        const afterFailure = await run(15, 'DATA.BIN');
        assert.equal(afterFailure.result, 0);
        assert.equal(afterFailure.text, 'Updated payload');

        await storage.setReadOnlyAsync('PSP/SAVEDATA/TEST99901ABC/PARAM.SFO', false);
        assert.equal((await run(19, 'DATA.BIN')).result, 0);
        assert.equal((await run(15, 'DATA.BIN')).result, SceKernelErrors.ERROR_SAVEDATA_RW_FILE_NOT_FOUND);
        const remaining = await run(15, 'OTHER.BIN');
        assert.equal(remaining.result, 0);
        assert.equal(remaining.text, 'Another file');
    });
});
