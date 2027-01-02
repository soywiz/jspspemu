import {TestMemory} from "../../src/core/memory";
import {EmulatorContext, SystemMessageOptions, SystemMessageResult} from "../../src/emu/context";
import {decodeState, encodeState, StateBindings} from "../../src/emu/persistent_state";
import {Stream} from "../../src/global/stream";
import {Psf} from "../../src/format/psf";
import {Config} from "../../src/hle/config";
import {FileManager} from "../../src/hle/manager/file";
import {KernelClock} from "../../src/hle/manager/kernelclock";
import {Thread} from "../../src/hle/manager/thread";
import {sceUtility} from "../../src/hle/module/sceUtility";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {ButtonPreference} from "../../src/hle/structs";
import {MemoryStickVfs} from "../../src/hle/vfs/vfs_ms";
import {StorageVfs, type SaveMirror} from "../../src/hle/vfs/vfs_storage";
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
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 2);
        assert.equal(dialog.params.sliceFrom(0x240).readUInt32(), 0);
        assert.equal(dialog.update(), 0);
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 3);
        assert.equal(dialog.params.sliceFrom(0x240).readUInt32(), 2);
        assert.equal(dialog.opened, 1);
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

    it('can abort after the overlay answers and before the guest consumes the answer', async () => {
        const dialog = showMessage(0x10);
        dialog.update();
        dialog.answer(true);
        await Promise.resolve();
        assert.equal(dialog.utility.sceUtilityMsgDialogAbort(), 0);
        for (let frame = 0; frame < 7; frame++) dialog.update();
        assert.equal(dialog.utility.sceUtilityMsgDialogGetStatus(), 3);
        assert.equal(dialog.params.sliceFrom(0x240).readUInt32(), 0);
    });
});

describe('PSP on-screen keyboard', () => {
    function keyboard(size = 0x40) {
        const context = new EmulatorContext();
        const memory = context.memory = new TestMemory(0x20000);
        const clock = new KernelClock(() => {});
        const manager = context.threadManager = {clock, dispatchEnabled: true} as Thread['manager'];
        const thread = {state: {insideInterrupt: true, IC: false}, manager} as unknown as Thread;
        const utility = new sceUtility(context);
        const params = Stream.fromSize(size);
        params.slice().writeInt32(size).writeInt32(3).writeInt32(ButtonPreference.NA);
        params.sliceFrom(0x30).writeInt32(1).writeInt32(0x10000);
        // Patapon 3 uses the same buffer for the initial and returned name.
        const field = memory.getPointerStream(0x10000, 52)!;
        field.sliceFrom(16).writeInt32(8).writeInt32(1).writeInt32(0).writeInt32(0x10100)
            .writeInt32(0x10200).writeInt32(1024).writeInt32(0x10200).writeInt32(0).writeInt32(6);
        memory.getPointerStream(0x10100)!.writeUInt16(0x540d).writeUInt16(0);
        const output = memory.getPointerStream(0x10200, 16)!;
        output.slice().writeUInt16(65).writeUInt16(0);
        output.sliceFrom(14).writeUInt16(0x1234);
        const advance = (us: number) => { clock.advanceMicroseconds(us); clock.runDue(); };
        return {context, utility, params, field, output, advance,
            init: () => utility.sceUtilityOskInitStart(params),
            update: () => utility.sceUtilityOskUpdate(1, thread)};
    }

    it('opens once, accepts a bounded UTF-16 name, and completes shutdown', async () => {
        const {context, utility, params, field, output, advance, init, update} = keyboard();
        let opened = 0;
        let reply!: (name: string) => void;
        context.showSystemMessage = (message, options) => {
            opened++;
            assert.equal(message, '名');
            assert.equal(options?.input?.value, 'A');
            assert.equal(options?.input?.maxLength, 6);
            assert.equal(options?.swapButtons, false);
            return new Promise<string>(resolve => { reply = resolve; });
        };
        assert.equal(init(), 0);
        assert.equal(utility.sceUtilityOskGetStatus(), 1);
        assert.equal(update(), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
        assert.equal(utility.sceUtilitySavedataInitStart(null), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
        advance(300000);
        assert.equal(update(), 0);
        assert.equal(update(), 0);
        assert.equal(opened, 1);
        assert.equal(utility.sceUtilityOskGetStatus(), 2);
        reply('patapon');
        await Promise.resolve();
        assert.equal(utility.sceUtilityOskGetStatus(), 3);
        assert.equal(field.sliceFrom(44).readInt32(), 2);
        assert.equal(params.sliceFrom(28).readInt32(), 0);
        assert.equal(Array.from({length: 6}, () => String.fromCharCode(output.readUInt16())).join(''), 'PATAPO');
        assert.equal(output.readUInt16(), 0);
        assert.equal(output.readUInt16(), 0x1234);
        assert.equal(utility.sceUtilityOskShutdownStart(), 0);
        assert.equal(utility.sceUtilityOskGetStatus(), 4);
        advance(40000);
        assert.equal(utility.sceUtilityOskGetStatus(), 0);
    });

    it('limits text to capacity minus the terminator and handles cancellation', () => {
        const {context, field, output, params, advance, init, update} = keyboard(0x44);
        params.sliceFrom(0x30).writeInt32(2);
        field.sliceFrom(16).writeInt32(0);
        field.sliceFrom(36).writeInt32(3);
        field.sliceFrom(48).writeInt32(0);
        const other = context.memory.getPointerStream(0x10034)!;
        other.sliceFrom(36).writeInt32(1).writeInt32(0x1020c);
        context.showSystemMessage = () => 'あいう';
        assert.equal(init(), 0);
        advance(300000);
        update();
        assert.equal(output.readUInt16(), 0x3042);
        assert.equal(output.readUInt16(), 0x3044);
        assert.equal(output.readUInt16(), 0);
        assert.equal(field.sliceFrom(44).readInt32(), 2);
        context.showSystemMessage = () => null;
        update();
        assert.equal(other.sliceFrom(44).readInt32(), 1);
        assert.equal(output.sliceFrom(14).readUInt16(), 0x1234);
    });

    it('shows OSK input when the guest sets the visible-text flag alongside hide', () => {
        for (const [showInputText, password] of [[1, false], [0, true]] as const) {
            const {context, field, init, advance, update} = keyboard();
            // Driver 76 uses type 13 and sets both visibility words to one.
            field.sliceFrom(12).writeInt32(1).writeInt32(13).writeInt32(1).writeInt32(showInputText);
            let masked: boolean | undefined;
            context.showSystemMessage = (_, options) => {
                masked = options?.input?.password;
                return null;
            };
            assert.equal(init(), 0);
            advance(300000);
            assert.equal(update(), 0);
            assert.equal(masked, password);
        }
    });

    it('rejects invalid field and output ranges before opening the dialog', () => {
        const {utility, params, field, init, update} = keyboard();
        assert.equal(update(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
        field.sliceFrom(40).writeInt32(0x1fffe);
        assert.equal(init(), SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
        params.sliceFrom(0x34).writeInt32(0);
        assert.equal(init(), SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
        assert.equal(utility.sceUtilityOskGetStatus(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
    });

    it('reopens a pending keyboard on restore without persisting the host promise', () => {
        function runtime() {
            const test = keyboard();
            const {context, utility, field, output} = test;
            const root = {utility, field, output};
            return {...test, root, bindings: new StateBindings(root, {context})};
        }
        const first = runtime();
        first.context.showSystemMessage = () => new Promise<string>(() => {});
        first.init();
        first.advance(300000);
        first.update();
        const bytes = encodeState(first.root, first.bindings, 'osk', 0, false);
        const next = runtime();
        decodeState(bytes, next.bindings, 'osk').restore();
        next.context.showSystemMessage = () => 'hero';
        assert.equal(next.utility.sceUtilityOskGetStatus(), 2);
        next.update();
        assert.equal(next.utility.sceUtilityOskGetStatus(), 3);
        assert.equal(next.field.sliceFrom(44).readInt32(), 2);
        assert.equal(next.output.readUInt16(), 'H'.charCodeAt(0));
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

function savedataFixture(id: string, mirror?: SaveMirror) {
    const context = new EmulatorContext();
    context.config = new Config();
    context.memory = new TestMemory(0x20000);
    const storage = new StorageVfs(id, ['PSP', 'PSP/SAVEDATA'], mirror);
    context.fileManager = new FileManager().mount('ms0', new MemoryStickVfs([storage], context.callbackManager, context.memory));
    const clock = new KernelClock(() => {});
    const manager = {clock, dispatchEnabled: true} as Thread['manager'];
    context.threadManager = manager;
    const thread = {state: {IC: true}, manager} as unknown as Thread;
    function request(mode: number, name: string) {
        const params = Stream.fromSize(mode === 4 ? 1500 : 1480);
        params.slice().writeInt32(params.length);
        params.sliceFrom(0x30).writeInt32(mode);
        params.sliceFrom(0x3c).writeStringz('TEST99901');
        params.sliceFrom(0x4c).writeStringz(name);
        params.sliceFrom(0x64).writeStringz('DATA.BIN');
        params.sliceFrom(0x74).writeUInt32(0x10000).writeUInt32(128).writeUInt32(1);
        return params;
    }
    function start(params: Stream, utility = new sceUtility(context)) {
        assert.equal(utility.sceUtilitySavedataInitStart(params), 0);
        clock.advanceMicroseconds(100000);
        assert.ok(clock.runDue());
        return utility;
    }
    async function run(params: Stream) {
        const utility = start(params);
        assert.equal(await utility.sceUtilitySavedataUpdate(1, thread), 0);
        return params.sliceFrom(0x1c).readUInt32();
    }
    return {context, storage, request, thread, start, run};
}

describe('savedata writes', () => {
    it('saves and reloads the optional animation, background and sound files', async () => {
        const {context, storage, request, run} = savedataFixture('savedata-companion-files');
        const {memory} = context;
        const save = request(14, 'MEDIA'); // MAKEDATA
        const load = request(2, 'MEDIA');  // LOAD
        const media = [
            {offset: 0x594, name: 'ICON1.PMF', word: 0x34333231},
            {offset: 0x5a4, name: 'PIC1.PNG', word: 0x474e5089},
            {offset: 0x5b4, name: 'SND0.AT3', word: 0x44434241},
        ];
        for (const [index, {offset, word}] of media.entries()) {
            const source = 0x10100 + index * 16, destination = 0x10200 + index * 16;
            memory.sw(source, word);
            memory.sw(destination, 0x7f7f7f7f);
            save.sliceFrom(offset).writeUInt32(source).writeUInt32(4).writeUInt32(4);
            load.sliceFrom(offset).writeUInt32(destination).writeUInt32(2).writeUInt32(99);
        }
        assert.equal(await run(save), 0);
        for (const {name, word} of media) {
            const file = await storage.readAllAsync('PSP/SAVEDATA/TEST99901MEDIA/' + name);
            assert.equal(file.byteLength, 4);
            assert.equal(Stream.fromArrayBuffer(file).readUInt32(), word);
        }
        assert.equal(await run(load), 0);
        for (const [index, {offset, word}] of media.entries()) {
            assert.equal(load.sliceFrom(offset + 8).readUInt32(), 2);
            assert.equal(memory.lw(0x10200 + index * 16), 0x7f7f0000 | (word & 0xffff));
        }
    });

    it('saves and reloads a complete game slot locally while Dropbox is unreachable', async () => {
        let queued = 0, requests = 0;
        const offline = async () => { requests++; throw new Error('No network'); };
        const {context, storage, request, run} = savedataFixture('offline-save', {
            uploadOwner: async () => 'phone', queued: () => queued++, list: offline, read: offline, replace: offline,
        });
        const db = await storage['database']();
        const save = request(1, 'ABC');
        save.sliceFrom(0x584).writeUInt32(0x10100).writeUInt32(64).writeUInt32(4);
        context.memory.getPointerStream(0x10100, 4)!.writeUInt32(0x474e5089);
        assert.equal(await run(save), 0);
        const changes = await db.pendingAsync('phone');
        assert.equal(changes.length, 4);
        assert.equal(new Set(changes.map(c => c.stamp)).size, 1);
        assert.equal(queued, 1);
        // A second save can omit the icon and supersede the first payload.
        context.memory.getPointerStream(0x10000, 1)!.writeUInt8(42);
        assert.equal(await run(request(3, 'ABC')), 0);
        assert.equal(queued, 2);
        context.memory.getPointerStream(0x10000, 1)!.writeUInt8(0);
        const load = request(0, 'ABC');
        load.sliceFrom(0x584).writeUInt32(0x10200).writeUInt32(64);
        assert.equal(await run(load), 0);
        assert.equal(context.memory.getPointerStream(0x10000, 1)!.readUInt8(), 42);
        assert.equal(context.memory.getPointerStream(0x10200, 4)!.readUInt32(), 0x474e5089);
        assert.equal(requests, 0);

        // Some games follow MAKEDATA with multiple writes to the same slot.
        const extra = request(17, 'ABC');
        extra.sliceFrom(0x64).writeStringz('EXTRA.BIN');
        assert.equal(await run(extra), 0);
        assert.equal(queued, 3);
        assert.equal(requests, 0);

        db.replaceAsync = async () => { throw new Error('Disk full'); };
        assert.equal(await run(request(1, 'ABC')), SceKernelErrors.ERROR_SAVEDATA_SAVE_ACCESS_ERROR);
        assert.equal(queued, 3);
        assert.equal(await run(request(0, 'ABC')), 0);
    });

    it('reports the PSP bind status only after a successful load', async () => {
        const {request, run} = savedataFixture('savedata-bind');
        const save = request(1, 'ABC');
        assert.equal(await run(save), 0);
        assert.equal(save.sliceFrom(0x34).readUInt32(), 0);
        for (const mode of [0, 2, 15]) { // AUTOLOAD, LOAD, READSECURE
            const missing = request(mode, 'MISSING');
            missing.sliceFrom(0x34).writeUInt32(123);
            assert.ok(await run(missing));
            assert.equal(missing.sliceFrom(0x34).readUInt32(), 123);
            const load = request(mode, 'ABC');
            assert.equal(await run(load), 0);
            assert.equal(load.sliceFrom(0x34).readUInt32(), 0x3fd);
        }
        assert.equal(await run(request(14, 'NORMAL')), 0);
        const read = request(16, 'NORMAL');
        assert.equal(await run(read), 0);
        assert.equal(read.sliceFrom(0x34).readUInt32(), 0x3fd);
    });

    it('reports a temporarily unreadable remote save as an access error and permits a retry', async () => {
        const directory = 'PSP/SAVEDATA/TEST99901REMOTE';
        const date = new Date();
        const sfo = new Uint8Array(Psf.encode({TITLE: {value: 'Test save'}}));
        const file = (name: string, content: Uint8Array) => ({name: directory + '/' + name, content, date,
            exists: true, size: content.length});
        const metadata = file('PARAM.SFO', sfo);
        const payload = file('DATA.BIN', Uint8Array.of(42));
        let metadataStatus: 'offline' | 'invalid' | 'missing' | 'ready' = 'offline';
        const {context, request, run} = savedataFixture('savedata-offline-read', {
            uploadOwner: async () => 'phone',
            list: async folder => folder === directory ? [metadata, payload] :
                [{name: directory, date, exists: true, directory: true, size: 0}],
            read: async name => {
                if (name === payload.name) return payload;
                assert.equal(name, metadata.name);
                if (metadataStatus === 'offline') throw new Error('Dropbox download returned 503');
                if (metadataStatus === 'invalid') return file('PARAM.SFO', Uint8Array.of(0));
                if (metadataStatus === 'ready') return metadata;
            },
            replace: async () => { throw new Error('Reading must leave the cloud save untouched'); },
        });
        const modes = [
            [0, SceKernelErrors.ERROR_SAVEDATA_LOAD_ACCESS_ERROR, SceKernelErrors.ERROR_SAVEDATA_LOAD_DATA_BROKEN], // AUTOLOAD
            [2, SceKernelErrors.ERROR_SAVEDATA_LOAD_ACCESS_ERROR, SceKernelErrors.ERROR_SAVEDATA_LOAD_DATA_BROKEN], // LOAD
            [15, SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR, SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN], // READSECURE
        ];
        for (const [mode, accessError, broken] of modes) {
            const output = context.memory.getPointerStream(0x10000, 1)!;
            output.slice().writeUInt8(0x7f);
            metadataStatus = 'offline';
            assert.equal(await run(request(mode, 'REMOTE')), accessError);
            assert.equal(output.slice().readUInt8(), 0x7f);
            metadataStatus = 'invalid';
            assert.equal(await run(request(mode, 'REMOTE')), broken);
            metadataStatus = 'missing';
            assert.equal(await run(request(mode, 'REMOTE')), broken);
            metadataStatus = 'ready';
            assert.equal(await run(request(mode, 'REMOTE')), 0);
            assert.equal(output.slice().readUInt8(), 42);
        }
    });

    it('rejects a short savedata payload buffer and permits a retry with room for the full file', async () => {
        const {context, request, run} = savedataFixture('savedata-payload-capacity');
        const address = 0x10000;
        const payload = [0x11223344, 0x55667788, 0x10203040, 0x50607080];
        for (const [saveMode, slot] of [[3, 'SECURE'], [14, 'PLAIN']] as const) {
            payload.forEach((word, i) => context.memory.sw(address + i * 4, word));
            const save = request(saveMode, slot);
            save.sliceFrom(0x7c).writeUInt32(16);
            assert.equal(await run(save), 0);

            for (const mode of [0, 2, 15]) { // AUTOLOAD, LOAD, READSECURE
                context.memory.sw(address, 0x23456789);
                context.memory.sw(address + 4, 0x12345678);
                const short = request(mode, slot);
                short.sliceFrom(0x78).writeUInt32(4);
                assert.equal(await run(short), mode === 15 ? SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN :
                    SceKernelErrors.ERROR_SAVEDATA_LOAD_DATA_BROKEN);
                assert.equal(short.sliceFrom(0x7c).readUInt32(), 0);
                assert.equal(context.memory.lw(address), 0x23456789);
                assert.equal(context.memory.lw(address + 4), 0x12345678);

                const retry = request(mode, slot);
                retry.sliceFrom(0x78).writeUInt32(16);
                assert.equal(await run(retry), 0);
                assert.equal(retry.sliceFrom(0x7c).readUInt32(), 16);
                assert.equal(payload.map((_, i) => context.memory.lw(address + i * 4)).join(), payload.join());
            }
        }
    });

    it('preserves legacy SFO text bytes alongside UTF-8 titles when saving and updating metadata', async () => {
        const {storage, request, run} = savedataFixture('savedata-text');
        const save = request(1, 'ABC');
        save.sliceFrom(0x80).writeBytes(new TextEncoder().encode('Árbol'));
        const detail = Uint8Array.of(0x83,0x51,0x81,0x5b,0x83,0x80,0); // ゲーム in Shift JIS
        save.sliceFrom(0x180).writeBytes(detail);
        assert.equal(await run(save), 0);
        const data = await storage.readAllAsync('PSP/SAVEDATA/TEST99901ABC/PARAM.SFO');
        const sfo = Psf.fromStream(Stream.fromArrayBuffer(data));
        assert.equal(sfo.entriesByName.TITLE, 'Árbol');
        assert.equal(sfo.entriesByName.SAVEDATA_DETAIL, 'ゲーム');
        const updated = sfo.encodeWith({PARENTAL_LEVEL: {value: 3}});
        for (const bytes of [data, updated]) {
            const view = new Uint8Array(bytes);
            assert.ok(view.some((_, offset) => detail.every((b, i) => view[offset + i] === b)));
        }
    });

    it('round-trips the supplied ICON0 and preserves it when updating only the payload', async () => {
        const {context, storage, request, run} = savedataFixture('savedata-icon');
        const save = request(1, 'ABC');
        save.sliceFrom(0x584).writeUInt32(0x10100).writeUInt32(64).writeUInt32(4);
        context.memory.getPointerStream(0x10100, 64)!.writeUInt32(0x474e5089);
        assert.equal(await run(save), 0);
        assert.equal(await run(request(1, 'ABC')), 0);
        const icon = await storage.readAllAsync('PSP/SAVEDATA/TEST99901ABC/ICON0.PNG');
        assert.equal(icon.byteLength, 4);
        const short = request(0, 'ABC');
        short.sliceFrom(0x584).writeUInt32(0x10200).writeUInt32(2);
        context.memory.getPointerStream(0x10200, 4)!.writeUInt32(0xffffffff);
        assert.equal(await run(short), 0);
        assert.equal(short.sliceFrom(0x58c).readUInt32(), 2);
        assert.equal(context.memory.getPointerStream(0x10200, 4)!.readUInt32(), 0xffff5089);
        const load = request(0, 'ABC');
        load.sliceFrom(0x584).writeUInt32(0x10200).writeUInt32(64);
        assert.equal(await run(load), 0);
        assert.equal(load.sliceFrom(0x58c).readUInt32(), 4);
        assert.equal(context.memory.getPointerStream(0x10200, 64)!.readUInt32(), 0x474e5089);
    });

    it('updates signed files together with their metadata', async () => {
        const {context, storage, request, run: update} = savedataFixture('savedata-write');
        const address = 0x10000;
        async function run(mode: number, name: string, value = '') {
            const params = request(mode, 'ABC');
            params.sliceFrom(0x64).writeStringz(name);
            params.sliceFrom(0x7c).writeUInt32(value.length);
            context.memory.getPointerStream(address, 128)!.writeString(value);
            const result = await update(params);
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

describe('Memory Stick save and load dialogs', () => {
    function picker(id: string, mirror?: SaveMirror) {
        const fixture = savedataFixture(id, mirror);
        const {context, request, thread, start, run} = fixture;
        const params = request(4, 'A');
        params.sliceFrom(4).writeUInt32(3).writeUInt32(ButtonPreference.JAP);
        params.sliceFrom(0x60).writeUInt32(0x10300);
        const names = context.memory.getPointerStream(0x10300, 80)!;
        names.writeStringz('B');
        names.sliceFrom(20).writeStringz('missing');
        names.sliceFrom(40).writeStringz('A');
        const dialogs: SystemMessageOptions[] = [];
        let answer: (value: SystemMessageResult) => void;
        context.showSystemMessage = (_, options) => new Promise(resolve => {
            dialogs.push(options!);
            answer = resolve;
        });
        async function save(slot: string, value: number) {
            const save = request(1, slot);
            save.sliceFrom(0x80).writeStringz('Example Game');
            save.sliceFrom(0x100).writeStringz('Chapter ' + slot);
            save.sliceFrom(0x180).writeStringz('At the castle');
            context.memory.getPointerStream(0x10000, 1)!.writeUInt8(value);
            assert.equal(await run(save), 0);
        }
        let utility: sceUtility;
        async function waitForDialogOrResult(previous: number) {
            for (let i = 0; i < 100 && dialogs.length === previous && utility.sceUtilitySavedataGetStatus() === 2; i++) {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
            }
        }
        async function open(instance?: sceUtility) {
            utility = start(params, instance);
            assert.equal(utility.sceUtilitySavedataUpdate(1, thread), 0);
            await waitForDialogOrResult(0);
            assert.equal(utility.sceUtilitySavedataGetStatus(), 2);
            assert.equal(utility.sceUtilitySavedataUpdate(1, thread), 0);
            assert.equal(dialogs.length, 1);
            return utility;
        }
        return {...fixture, params, dialogs, open, save, result: () => params.sliceFrom(0x1c).readUInt32(),
            async respondBetweenCalls(value: SystemMessageResult) {
                answer(value);
                await new Promise<void>(resolve => setTimeout(resolve, 0));
            },
            async respond(value: SystemMessageResult) {
                const previous = dialogs.length;
                answer(value);
                await waitForDialogOrResult(previous);
            }};
    }

    it('shows the saved preview without another cloud request after selecting a slot', async () => {
        let requests = 0;
        const p = picker('picker-offline', {
            uploadOwner: async () => 'phone',
            list: async () => { requests++; return []; },
            read: async () => { requests++; return undefined; },
            replace: async () => { throw new Error('Unexpected synchronous upload'); },
        });
        p.params.sliceFrom(0x30).writeUInt32(5);
        p.params.sliceFrom(0x100).writeStringz('Progress');
        p.params.sliceFrom(0x584).writeUInt32(0x10100).writeUInt32(64).writeUInt32(4);
        p.context.memory.getPointerStream(0x10100, 4)!.writeUInt32(0x474e5089);
        await p.open();
        assert.ok(requests > 0);
        requests = 0;
        await p.respond('B');
        assert.equal(requests, 0);
        const saved = p.dialogs[1].savedata!;
        assert.equal(saved.phase, 'saved');
        assert.equal(saved.entries[0].saveTitle, 'Progress');
        assert.equal(saved.entries[0].icon?.length, 4);
        assert.ok(saved.entries[0].size > 4);
        await p.respond(null);
        assert.equal(p.result(), 0);
    });

    it('saves to a numbered list slot and returns its name for subsequent loads', async () => {
        const p = picker('picker-numbered');
        p.params.sliceFrom(0x30).writeUInt32(5);
        p.params.sliceFrom(0x4c).writeStringz('');
        const names = p.context.memory.getPointerStream(0x10300, 80)!;
        names.sliceFrom(0).writeStringz('0000');
        names.sliceFrom(20).writeStringz('0001');
        names.sliceFrom(40).writeStringz('0002');
        await p.save('0000', 23);
        p.params.sliceFrom(0x5c8).writeUInt32(7);
        p.context.memory.getPointerStream(0x10000, 1)!.writeUInt8(49);
        const utility = await p.open();
        const pickerData = p.dialogs[0].savedata!;
        assert.ok(pickerData.saving);
        assert.equal(pickerData.entries.map(e => e.name).join(), '0000,0001,0002');
        assert.equal(pickerData.entries[0].saveTitle, 'Chapter 0000');
        assert.ok(pickerData.entries[1].empty);
        assert.equal(pickerData.selected, 1);
        await p.respond('0002');
        assert.equal(p.dialogs[1].savedata!.phase, 'saved');
        await p.respond(null);
        assert.equal(utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(p.result(), 0);
        assert.equal(p.params.sliceFrom(0x4c).readStringz(20), '0002');
        assert.equal(await p.run(p.request(0, '')), SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA);
        for (const [slot, value] of [['0000', 23], ['0002', 49]] as const) {
            assert.equal(await p.run(p.request(0, slot)), 0);
            assert.equal(p.context.memory.getPointerStream(0x10000, 1)!.readUInt8(), value);
        }
    });

    it('returns to the save list after declining an overwrite and leaves the original intact on cancel', async () => {
        const p = picker('picker-decline');
        p.params.sliceFrom(0x30).writeUInt32(5);
        await p.save('A', 12);
        p.context.memory.getPointerStream(0x10000, 1)!.writeUInt8(34);
        await p.open();
        await p.respond('A');
        assert.ok(p.dialogs[1].yesNo && p.dialogs[1].defaultNo);
        await p.respond(false);
        assert.equal(p.dialogs[2].savedata!.selected, 2);
        await p.respond(null);
        assert.equal(p.result(), 1);
        assert.equal(await p.run(p.request(0, 'A')), 0);
        assert.equal(p.context.memory.getPointerStream(0x10000, 1)!.readUInt8(), 12);
    });

    it('saves headless to the first free candidate and cancels when every slot is occupied', async () => {
        const p = savedataFixture('picker-headless');
        const names = p.context.memory.getPointerStream(0x10300, 60)!;
        names.sliceFrom(0).writeStringz('A');
        names.sliceFrom(20).writeStringz('B');
        const save = () => {
            const params = p.request(5, '');
            params.sliceFrom(0x60).writeUInt32(0x10300);
            return params;
        };
        assert.equal(await p.run(p.request(1, 'A')), 0);
        const next = save();
        assert.equal(await p.run(next), 0);
        assert.equal(next.sliceFrom(0x4c).readStringz(20), 'B');
        assert.equal(await p.run(save()), 1);
        names.sliceFrom(20).writeStringz('../invalid');
        assert.equal(await p.run(save()), SceKernelErrors.ERROR_SAVEDATA_SAVE_BAD_PARAMS);
    });

    it('waits for Back before reporting no data, without creating an empty slot', async () => {
        const p = picker('picker-empty');
        const utility = await p.open();
        assert.equal(p.dialogs[0].savedata!.entries.length, 0);
        assert.equal(p.dialogs[0].language, 3);
        assert.equal(p.dialogs[0].swapButtons, true);
        await p.respond(null);
        assert.equal(utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(p.result(), SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA);
    });

    it('accepts the update for a running picker when Back arrives between status and update', async () => {
        const p = picker('picker-between-calls');
        const utility = await p.open();
        assert.equal(utility.sceUtilitySavedataGetStatus(), 2);
        await p.respondBetweenCalls(null);
        assert.equal(utility.sceUtilitySavedataUpdate(1, p.thread), 0);
        assert.equal(utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(p.result(), SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA);
        assert.equal(utility.sceUtilitySavedataUpdate(1, p.thread), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
        assert.equal(p.dialogs.length, 1);
    });

    it('restores a picker answer received before the next guest call without reopening the UI', async () => {
        const p = picker('picker-answered');
        const first = {utility: new sceUtility(p.context), params: p.params};
        const bindings = new StateBindings(first, {context: p.context});
        await p.open(first.utility);
        await p.respondBetweenCalls(null);
        assert.equal(p.result(), 0);
        const bytes = encodeState(first, bindings, 'picker', 0, false);
        const next = savedataFixture('picker-answered-restored');
        const root = {utility: new sceUtility(next.context), params: next.request(4, 'A')};
        decodeState(bytes, new StateBindings(root, {context: next.context}), 'picker').restore();
        assert.equal(root.utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(root.params.sliceFrom(0x1c).readUInt32(), SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA);
    });

    it('matches each wildcard once and selects the last available save when requested', async () => {
        const p = picker('picker-wildcards');
        await p.save('A', 1);
        await p.save('B', 2);
        const names = p.context.memory.getPointerStream(0x10300, 80)!;
        names.sliceFrom(20).writeStringz('<>');
        names.sliceFrom(40).writeStringz('<>');
        p.params.sliceFrom(0x5c8).writeUInt32(6);
        await p.open();
        const list = p.dialogs[0].savedata!;
        assert.equal(list.entries.map(entry => entry.name).join(), 'B,A');
        assert.equal(list.selected, 1);
        await p.respond(null);
        assert.equal(p.result(), 1);
    });

    it('reopens the load dialog on restore without serializing the pending browser request', async () => {
        const p = picker('picker-restore');
        const first = {utility: new sceUtility(p.context), params: p.params};
        const bindings = new StateBindings(first, {context: p.context});
        await p.open(first.utility);
        const bytes = encodeState(first, bindings, 'picker', 0, false);
        const next = savedataFixture('picker-restored');
        const root = {utility: new sceUtility(next.context), params: next.request(4, 'A')};
        decodeState(bytes, new StateBindings(root, {context: next.context}), 'picker').restore();
        let opened = false;
        next.context.showSystemMessage = () => { opened = true; return null; };
        assert.equal(root.utility.sceUtilitySavedataUpdate(1, next.thread), 0);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        assert.ok(opened);
        assert.equal(root.utility.sceUtilitySavedataGetStatus(), 3);
        await p.respond(null);
    });

    it('orders only eligible saves, focuses by name and loads the selected bytes after confirmation', async () => {
        const p = picker('picker-choice');
        await p.save('B', 2);
        await p.save('A', 1);
        await p.save('C', 3);
        const utility = await p.open();
        const list = p.dialogs[0].savedata!;
        assert.equal(list.entries.map(entry => entry.name).join(), 'B,A');
        assert.equal(list.selected, 1);
        assert.equal(list.entries[0].title, 'Example Game');
        assert.equal(list.entries[0].saveTitle, 'Chapter B');
        assert.equal(list.entries[0].detail, 'At the castle');
        assert.equal(p.context.memory.getPointerStream(0x10000, 1)!.readUInt8(), 3);
        await p.respond('B');
        assert.equal(p.dialogs[1].savedata!.phase, 'loaded');
        assert.equal(utility.sceUtilitySavedataGetStatus(), 2);
        await p.respond(null);
        assert.equal(utility.sceUtilitySavedataGetStatus(), 3);
        assert.equal(p.result(), 0);
        assert.equal(p.params.sliceFrom(0x4c).readStringz(20), 'B');
        assert.equal(p.params.sliceFrom(0x34).readUInt32(), 0x3fd);
        assert.equal(p.context.memory.getPointerStream(0x10000, 1)!.readUInt8(), 2);
    });

    it('lets the user retry a damaged entry and cancel without loading a different save', async () => {
        const p = picker('picker-damaged');
        await p.save('A', 1);
        await p.save('B', 2);
        await p.storage.deleteAsync('PSP/SAVEDATA/TEST99901B/PARAM.SFO');
        p.params.sliceFrom(0x5c8).writeUInt32(1);
        await p.open();
        assert.equal(p.dialogs[0].savedata!.selected, 0);
        assert.equal(p.dialogs[0].savedata!.entries[0].broken, true);
        await p.respond('B');
        assert.equal(p.dialogs[1].savedata!.phase, 'failed');
        await p.respond(null);
        assert.equal(p.dialogs[2].savedata!.phase, 'list');
        await p.respond(null);
        assert.equal(p.result(), 1);
        assert.equal(p.context.memory.getPointerStream(0x10000, 1)!.readUInt8(), 2);
    });
});
