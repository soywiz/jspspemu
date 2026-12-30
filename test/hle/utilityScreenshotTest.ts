import {decode} from 'jpeg-js';
import {Emulator} from '../../src/emu/emulator';
import {zlib_inflate} from '../../src/format/zlib';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {StorageVfs} from '../../src/hle/vfs/vfs_storage';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP screenshot utility', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        it(`saves the photo selected in a PSP screenshot confirmation on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {fileManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('screenshot confirmation', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, thread.state);
                const utility = async (nid: number, ...args: number[]) => {
                    call('sceUtility', nid, ...args);
                    const wait = thread.waitingPromise;
                    if (wait) await new Promise((resolve, reject) => wait.thenFast(resolve, reject));
                    return thread.state.V0 >>> 0;
                };
                const card = new StorageVfs(`screenshot-prompt-${backend}`, ['PSP']);
                fileManager.mount('ms0', card);
                const address = 0x08830000, framebuffer = 0x04000000;
                const params = memory.getPointerStream(address, 0x3a0)!;
                params.writeUInt32(0x3a0);
                params.sliceFrom(0x38).writeUInt32(1).writeUInt32(90).writeUInt32(framebuffer)
                    .writeUInt32(2).writeUInt32(0).writeUInt32(0).writeUInt32(0).writeUInt32(2).writeUInt32(2);
                params.sliceFrom(0x5c).writeStringz('TEST00001');
                const path = 'PSP/SCREENSHOT/TEST00001/approved.png';
                let respond: ((answer: boolean) => void) | undefined;
                let questions = 0;
                context.showSystemMessage = (_message, options) => {
                    assert.equal(options?.yesNo, true);
                    assert.equal(options?.defaultNo, true);
                    questions++;
                    return new Promise<boolean>(resolve => { respond = resolve; });
                };
                const start = async (name: string) => {
                    params.sliceFrom(0x68).writeStringz(name);
                    assert.equal(await utility(0x0251B134, address), 0);
                    threadManager.clock.advanceMicroseconds(5000);
                    assert.equal(await utility(0xD81957B7), 2);
                };
                const finish = async (result: number) => {
                    assert.equal(await utility(0xD81957B7), 3);
                    assert.equal(memory.lwu(address + 0x1c), result);
                    assert.equal(await utility(0xF9E0008C), 0);
                    threadManager.clock.advanceMicroseconds(5000);
                    assert.equal(await utility(0xD81957B7), 0);
                };

                await start('approved');
                memory.sh(framebuffer, 0x001f);
                const confirm = utility(0xAB083EA9, 1);
                assert.equal(questions, 1);
                assert.equal(await card.readAllAsync(path).catch(() => undefined), undefined);
                memory.sh(framebuffer, 0x07e0);
                respond!(true);
                assert.equal(await confirm, 0);
                await finish(0);
                const png = await card.readAllAsync(path);
                const view = new DataView(png);
                const rows = zlib_inflate(new Uint8Array(png, 41, view.getUint32(33)), 18);
                assert.equal(rows.subarray(1, 5).join(), '255,0,0,255');

                await start('declined');
                const decline = utility(0xAB083EA9, 1);
                assert.equal(questions, 2);
                respond!(false);
                assert.equal(await decline, 0);
                await finish(1);
                assert.equal(await card.readAllAsync('PSP/SCREENSHOT/TEST00001/declined.png').catch(() => undefined), undefined);

                context.showSystemMessage = undefined;
                await start('headless');
                assert.equal(await utility(0xAB083EA9, 1), 0);
                await finish(1);
                assert.equal(await card.readAllAsync('PSP/SCREENSHOT/TEST00001/headless.png').catch(() => undefined), undefined);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`browses and replaces the selected Memory Stick screenshot on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {fileManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('screenshot list', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, thread.state);
                const utility = async (nid: number, ...args: number[]) => {
                    call('sceUtility', nid, ...args);
                    const wait = thread.waitingPromise;
                    if (wait) await new Promise((resolve, reject) => wait.thenFast(resolve, reject));
                    return thread.state.V0 >>> 0;
                };
                const card = new StorageVfs(`screenshot-list-${backend}`, ['PSP']);
                fileManager.mount('ms0', card);
                const address = 0x08830000, framebuffer = 0x04000000;
                const params = memory.getPointerStream(address, 0x3a0)!;
                params.writeUInt32(0x3a0);
                params.sliceFrom(0x38).writeUInt32(1).writeUInt32(90).writeUInt32(framebuffer)
                    .writeUInt32(2).writeUInt32(0).writeUInt32(0).writeUInt32(0).writeUInt32(2).writeUInt32(2);
                params.sliceFrom(0x5c).writeStringz('TEST00001');
                const root = 'PSP/SCREENSHOT/TEST00001';
                const start = async (mode: number, name: string) => {
                    params.sliceFrom(0x30).writeUInt32(mode);
                    params.sliceFrom(0x68).writeStringz(name);
                    assert.equal(await utility(0x0251B134, address), 0);
                    threadManager.clock.advanceMicroseconds(5000);
                    assert.equal(await utility(0xD81957B7), 2);
                };
                const finish = async (result: number) => {
                    assert.equal(await utility(0xD81957B7), 3);
                    assert.equal(memory.lwu(address + 0x1c), result);
                    assert.equal(memory.lwu(address + 0x34), 1);
                    assert.equal(await utility(0xF9E0008C), 0);
                    threadManager.clock.advanceMicroseconds(5000);
                    assert.equal(await utility(0xD81957B7), 0);
                };
                const capture = async (name: string, pixel: number) => {
                    memory.sh(framebuffer, pixel);
                    await start(1, name);
                    assert.equal(await utility(0xAB083EA9, 1), 0);
                    await finish(0);
                };
                await capture('one', 0x001f);
                await capture('two', 0xf800);
                const original = new Uint8Array(await card.readAllAsync(`${root}/one.png`));
                const other = new Uint8Array(await card.readAllAsync(`${root}/two.png`));
                await card.writeAllAsync(`${root}/notes.txt`, Uint8Array.of(1, 2).buffer);

                context.showSystemMessage = async (_message, options) => {
                    const picker = options?.savedata;
                    assert.ok(picker);
                    assert.equal(picker!.entries.map(entry => entry.name).join(), 'one.png,two.png');
                    const previews = picker!.screenshotPreviews!;
                    const preview = await new Promise<ArrayBuffer>(resolve => {
                        previews.onmessage = ({data}) => resolve(data.bytes);
                        previews.postMessage(0);
                    });
                    assert.equal(new Uint8Array(preview).join(), original.join());
                    return 'one.png';
                };
                params.sliceFrom(0x40).writeUInt32(0); // Browsing has no source framebuffer.
                await start(3, '');
                assert.equal(await utility(0xAB083EA9, 1), 0);
                await finish(0);
                assert.equal(new Uint8Array(await card.readAllAsync(`${root}/one.png`)).join(), original.join());

                params.sliceFrom(0x40).writeUInt32(framebuffer);
                memory.sh(framebuffer, 0x07e0);
                let approved = false;
                context.showSystemMessage = (_message, options) => {
                    if (options?.yesNo) {
                        memory.sh(framebuffer, 0xffff);
                        return approved;
                    }
                    const picker = options?.savedata;
                    assert.ok(picker);
                    assert.equal(picker!.entries.filter(entry => !entry.empty).map(entry => entry.name).join(), 'one.png,two.png');
                    return 'one.png';
                };
                await start(2, 'new');
                assert.equal(await utility(0xAB083EA9, 1), 0);
                await finish(1);
                assert.equal(new Uint8Array(await card.readAllAsync(`${root}/one.png`)).join(), original.join());

                approved = true;
                memory.sh(framebuffer, 0x07e0);
                await start(2, 'new');
                assert.equal(await utility(0xAB083EA9, 1), 0);
                await finish(0);
                const updated = await card.readAllAsync(`${root}/one.png`);
                const rows = zlib_inflate(new Uint8Array(updated, 41, new DataView(updated).getUint32(33)), 18);
                assert.equal(rows.subarray(1, 5).join(), '0,255,0,255');
                assert.equal(new Uint8Array(await card.readAllAsync(`${root}/two.png`)).join(), other.join());
                assert.equal(await card.readAllAsync(`${root}/new.png`).catch(() => undefined), undefined);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`writes PNG and JPEG from automatic and continuous PSP screenshot calls on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {fileManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('screenshot utility', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                const utility = async (nid: number, ...args: number[]) => {
                    call('sceUtility', nid, ...args);
                    const wait = thread.waitingPromise;
                    if (wait) await new Promise((resolve, reject) => wait.thenFast(resolve, reject));
                    return thread.state.V0 >>> 0;
                };
                const card = new StorageVfs(`screenshot-${backend}`, ['PSP']);
                fileManager.mount('ms0', card);
                const address = 0x08830000, framebuffer = 0x04000000;
                const params = memory.getPointerStream(address, 0x3a4)!;
                params.writeUInt32(0x3a4);
                params.sliceFrom(0x30).writeUInt32(1);
                params.sliceFrom(0x38).writeUInt32(1).writeUInt32(90).writeUInt32(framebuffer)
                    .writeUInt32(4).writeUInt32(0).writeUInt32(1).writeUInt32(1).writeUInt32(2).writeUInt32(2);
                params.sliceFrom(0x5c).writeStringz('TEST00001');
                params.sliceFrom(0x68).writeStringz('capture');
                params.sliceFrom(0x128).writeUInt32(1);
                memory.sh(framebuffer + 10, 0x001f);
                memory.sh(framebuffer + 12, 0x07e0);
                memory.sh(framebuffer + 18, 0xf800);
                memory.sh(framebuffer + 20, 0xffff);

                const status = () => utility(0xD81957B7);
                const continueCapture = () => utility(0x86A03A27);
                const screenshot = async (result = 0) => {
                    assert.equal(await utility(0x0251B134, address), 0);
                    assert.equal(await status(), 1);
                    assert.equal(await utility(0xF9E0008C), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    threadManager.clock.advanceMicroseconds(250000);
                    assert.equal(await status(), 2);
                    assert.equal(await utility(0xAB083EA9, 1), 0);
                    assert.equal(await status(), 3);
                    assert.equal(memory.lwu(address + 0x1c), result);
                    assert.equal(memory.lwu(address + 0x34), 1);
                    assert.equal(await utility(0xF9E0008C), 0);
                    assert.equal(await status(), 4);
                    threadManager.clock.advanceMicroseconds(50000);
                    assert.equal(await status(), 0);
                };
                assert.equal(await status(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(await continueCapture(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                await screenshot();
                await screenshot();
                const directory = 'PSP/SCREENSHOT/TEST00001';
                for (const suffix of ['0001', '0002']) {
                    const png = await card.readAllAsync(`${directory}/capture_${suffix}.png`);
                    const view = new DataView(png);
                    assert.equal(view.getUint32(0), 0x89504e47);
                    assert.equal(view.getUint32(16), 2);
                    assert.equal(view.getUint32(20), 2);
                    assert.equal(view.getUint32(37), 0x49444154);
                    const rows = zlib_inflate(new Uint8Array(png, 41, view.getUint32(33)), 18);
                    assert.equal(rows.join(), '0,255,0,0,255,0,255,0,255,0,0,0,255,255,255,255,255,255');
                }

                params.sliceFrom(0x38).writeUInt32(2);
                params.sliceFrom(0x128).writeUInt32(0);
                await screenshot();
                const image = decode(new Uint8Array(await card.readAllAsync(`${directory}/capture.jpeg`)));
                assert.equal(image.width, 2);
                assert.equal(image.height, 2);
                assert.ok(image.data[0] > image.data[1] && image.data[0] > image.data[2]);
                assert.ok(image.data[6] < image.data[5]);

                params.sliceFrom(0x38).writeUInt32(1);
                params.sliceFrom(0x68).writeStringz('sequence');
                params.sliceFrom(0x128).writeUInt32(1);
                for (const [mode, index, color, pixel] of [
                    [100, '0001', 0x07e0, '0,255,0,255'], [5, '0002', 0xf800, '0,0,255,255'],
                ] as const) {
                    params.sliceFrom(0x30).writeUInt32(mode);
                    memory.sh(framebuffer + 10, 0xffff);
                    assert.equal(await utility(0x0251B134, address), 0);
                    assert.equal(await status(), 1);
                    assert.equal(await continueCapture(), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    threadManager.clock.advanceMicroseconds(250000);
                    assert.equal(await status(), 2);
                    assert.equal(await continueCapture(), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    assert.equal(await utility(0xAB083EA9, 1), 0);
                    assert.equal(await status(), 5);
                    assert.equal(await utility(0xAB083EA9, 1), 0);
                    assert.equal(await status(), 5);
                    assert.equal(await utility(0xF9E0008C), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    assert.equal(memory.lwu(address + 0x34), 0);
                    const path = `${directory}/sequence_${index}.png`;
                    const listing = await fileManager.openDirectoryAsync(`ms0:/${directory}`);
                    assert.ok(!listing.childs.some(entry => entry.name === `sequence_${index}.png`));
                    memory.sh(framebuffer + 10, color);
                    // A no-argument call can retain an unrelated RAM address in the argument register.
                    const result = mode === 100 ? await continueCapture() : await utility(0x86A03A27, address + 0x900);
                    assert.equal(result, 0);
                    assert.equal(await status(), 3);
                    assert.equal(memory.lwu(address + 0x1c), 0);
                    assert.equal(memory.lwu(address + 0x34), 1);
                    assert.equal(await continueCapture(), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    const png = await card.readAllAsync(path);
                    const view = new DataView(png);
                    const rows = zlib_inflate(new Uint8Array(png, 41, view.getUint32(33)), 18);
                    assert.equal(rows.subarray(1, 5).join(), pixel);
                    assert.equal(await utility(0xF9E0008C), 0);
                    assert.equal(await status(), 4);
                    threadManager.clock.advanceMicroseconds(50000);
                    assert.equal(await status(), 0);
                }

                const alternateAddress = address + 0x500;
                const alternate = memory.getPointerStream(alternateAddress, 0x3a4)!;
                memory.getPointerU8Array(alternateAddress, 0x3a4).set(memory.getPointerU8Array(address, 0x3a4));
                alternate.sliceFrom(0x30).writeUInt32(1);
                alternate.sliceFrom(0x34).writeUInt32(0);
                alternate.sliceFrom(0x40).writeUInt32(framebuffer + 0x100);
                alternate.sliceFrom(0x68).writeStringz('alternate');
                memory.sh(framebuffer + 10, 0x001f);
                memory.sh(framebuffer + 0x10a, 0x07e0);
                params.sliceFrom(0x30).writeUInt32(4);
                params.sliceFrom(0x1c).writeUInt32(0x1234);
                assert.equal(await utility(0x0251B134, address), 0);
                threadManager.clock.advanceMicroseconds(250000);
                assert.equal(await utility(0xAB083EA9, 1), 0);
                assert.equal(await status(), 5);
                assert.equal(await continueCapture(), SceKernelErrors.ERROR_SCREENSHOT_CONT_MODE_NOT_INIT);
                assert.equal(await utility(0x86A03A27, alternateAddress), SceKernelErrors.ERROR_SCREENSHOT_CONT_MODE_NOT_INIT);
                assert.equal(await status(), 5);
                alternate.sliceFrom(0x30).writeUInt32(0x15);
                assert.equal(await utility(0x86A03A27, alternateAddress), 0);
                assert.equal(await status(), 3);
                assert.equal(memory.lwu(address + 0x1c), 0x1234);
                assert.equal(memory.lwu(address + 0x34), 0);
                assert.equal(memory.lwu(alternateAddress + 0x1c), 0);
                assert.equal(memory.lwu(alternateAddress + 0x34), 1);
                const alternatePng = await card.readAllAsync(`${directory}/alternate_0001.png`);
                const alternatePngView = new DataView(alternatePng);
                const alternateRows = zlib_inflate(new Uint8Array(alternatePng, 41, alternatePngView.getUint32(33)), 18);
                assert.equal(alternateRows.subarray(1, 5).join(), '0,255,0,255');
                assert.equal(await utility(0xF9E0008C), 0);
                threadManager.clock.advanceMicroseconds(50000);
                assert.equal(await status(), 0);

                params.sliceFrom(0x30).writeUInt32(100);
                params.sliceFrom(0x68).writeStringz('series');
                assert.equal(await utility(0x0251B134, address), 0);
                threadManager.clock.advanceMicroseconds(250000);
                assert.equal(await utility(0xAB083EA9, 1), 0);
                assert.equal(await status(), 5);
                params.sliceFrom(0x30).writeUInt32(102);
                for (const [index, color, pixel] of [
                    ['0001', 0x001f, '255,0,0,255'], ['0002', 0x07e0, '0,255,0,255'],
                ] as const) {
                    memory.sh(framebuffer + 10, color);
                    assert.equal(await utility(0x86A03A27, address), 0);
                    assert.equal(await status(), 5);
                    assert.equal(memory.lwu(address + 0x1c), 0);
                    assert.equal(memory.lwu(address + 0x34), 1);
                    const png = await card.readAllAsync(`${directory}/series_${index}.png`);
                    const view = new DataView(png);
                    const rows = zlib_inflate(new Uint8Array(png, 41, view.getUint32(33)), 18);
                    assert.equal(rows.subarray(1, 5).join(), pixel);
                }
                emulator.context.config.memoryStickInserted = false;
                assert.equal(await utility(0x86A03A27, address), 0);
                assert.equal(await status(), 5);
                assert.equal(memory.lwu(address + 0x1c), SceKernelErrors.ERROR_SCREENSHOT_NO_MEMORY_STICK);
                emulator.context.config.memoryStickInserted = true;
                params.sliceFrom(0x30).writeUInt32(101);
                assert.equal(await utility(0x86A03A27, address), 0);
                assert.equal(await status(), 3);
                assert.equal(memory.lwu(address + 0x1c), SceKernelErrors.ERROR_SCREENSHOT_NO_MEMORY_STICK);
                const listing = await fileManager.openDirectoryAsync(`ms0:/${directory}`);
                assert.equal(listing.childs.filter(entry => entry.name?.startsWith('series_')).length, 2);
                assert.equal(await utility(0xF9E0008C), 0);
                threadManager.clock.advanceMicroseconds(50000);
                assert.equal(await status(), 0);

                params.sliceFrom(0x30).writeUInt32(1);
                emulator.context.config.memoryStickInserted = false;
                await screenshot(SceKernelErrors.ERROR_SCREENSHOT_NO_MEMORY_STICK);
                emulator.context.config.memoryStickInserted = true;
                memory.sw(address + 0x40, 0);
                await screenshot(SceKernelErrors.ERROR_SCREENSHOT_INVALID_FRAMEBUFFER);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
