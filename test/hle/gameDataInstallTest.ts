import {Emulator} from '../../src/emu/emulator';
import {Psf} from '../../src/format/psf';
import {Stream} from '../../src/global/stream';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {Vfs} from '../../src/hle/vfs/vfs';
import {MountableVfs} from '../../src/hle/vfs/vfs_mountable';
import {StorageVfs} from '../../src/hle/vfs/vfs_storage';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP game data installation', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`copies UMD files through utility imports on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {fileManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('game installer', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const utility = async (nid: number, ...args: number[]) => {
                    call('sceUtility', nid, ...args);
                    const wait = thread.waitingPromise;
                    if (wait) await new Promise((resolve, reject) => wait.thenFast(resolve, reject));
                    return thread.state.V0 >>> 0;
                };
                const disc = new MountableVfs().mountVfs('', new Vfs());
                const source = new Uint8Array(700000);
                for (let index = 0; index < source.length; index++) source[index] = (index * 5 + 13) & 255;
                disc.mountFileData('PSP_GAME/INSDIR/DATA.BIN', source.buffer);
                disc.mountFileData('PSP_GAME/INSDIR/EMPTY.BIN', new ArrayBuffer(0));
                disc.mountFileData('PSP_GAME/INSDIR/SUBDIRECTORY/IGNORE.BIN', new ArrayBuffer(1));
                const card = new StorageVfs(`game-install-${backend}`, ['PSP', 'PSP/SAVEDATA']);
                fileManager.mount('disc0', disc).mount('ms0', card);
                const directory = 'PSP/SAVEDATA/TEST00001INSTALL';
                await card.writeDirectoryAsync(directory, [
                    {name: 'PARAM.SFO', data: Psf.encode({EXTRA: {value: 'Keep me'}, EXTRA_BYTES: {value: Uint8Array.of(3, 5)}})},
                    {name: 'DATA.BIN', data: new ArrayBuffer(source.length + 100)},
                ]);
                const address = 0x08830000;
                const params = memory.getPointerStream(address, 0x598)!;
                params.sliceFrom(0).writeUInt32(0x598);
                params.sliceFrom(0x34).writeStringz('TEST00001');
                params.sliceFrom(0x44).writeStringz('INSTALL');
                params.sliceFrom(0x58).writeStringz('Fixture title');
                params.sliceFrom(0xd8).writeStringz('Installed data');
                params.sliceFrom(0x158).writeStringz('Fixture details');
                params.sliceFrom(0x558).writeUInt8(3);
                params.sliceFrom(0x568).writeUInt32(0xAABBCCDD);
                assert.equal(await utility(0x24AC31EB, address), 0);
                assert.equal(await utility(0xB57E95D9), 1);
                assert.equal(await utility(0x4AECD179, 1), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                threadManager.clock.advanceMicroseconds(201000);
                assert.equal(await utility(0xB57E95D9), 2);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(params.sliceFrom(0x55c).readUInt32(), 93);
                assert.equal((await card.readAllAsync(`${directory}/DATA.BIN`)).byteLength, source.length + 100);
                assert.equal(await utility(0x50C4CD57, address), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                for (let update = 0; update < 5 && await utility(0xB57E95D9) === 2; update++) {
                    assert.equal(await utility(0x4AECD179, 1), 0);
                }
                assert.equal(await utility(0xB57E95D9), 3);
                assert.equal(params.sliceFrom(0x1c).readUInt32(), 0);
                assert.equal(params.sliceFrom(0x55c).readUInt32(), 100);
                assert.equal(params.sliceFrom(0x560).readUInt32(), 2);
                assert.equal(params.sliceFrom(0x564).readUInt32(), 2);
                assert.equal(params.sliceFrom(0x568).readUInt32(), 0xAABBCCDD);
                const actual = new Uint8Array(await card.readAllAsync(`${directory}/DATA.BIN`));
                assert.equal(actual.length, source.length);
                assert.ok(actual.every((value, index) => value === source[index]));
                assert.equal((await card.readAllAsync(`${directory}/EMPTY.BIN`)).byteLength, 0);
                const sfo = Psf.fromStream(Stream.fromArrayBuffer(await card.readAllAsync(`${directory}/PARAM.SFO`)));
                assert.equal(sfo.entriesByName.TITLE, 'Fixture title');
                assert.equal(sfo.entriesByName.SAVEDATA_TITLE, 'Installed data');
                assert.equal(sfo.entriesByName.SAVEDATA_DETAIL, 'Fixture details');
                assert.equal(sfo.entriesByName.PARENTAL_LEVEL, 3);
                assert.equal(sfo.entriesByName.SAVEDATA_DIRECTORY, 'TEST00001INSTALL');
                assert.equal(sfo.entriesByName.CATEGORY, 'MS');
                assert.equal(sfo.entriesByName.EXTRA, 'Keep me');
                assert.equal(sfo.entriesByName.EXTRA_BYTES.readUInt16(), 0x0503);
                assert.equal(await utility(0x32E32DCB), 0);
                assert.equal(await utility(0xB57E95D9), 4);
                threadManager.clock.advanceMicroseconds(3000);
                assert.equal(await utility(0xB57E95D9), 0);

                params.sliceFrom(0).writeUInt32(0x590);
                params.sliceFrom(0x44).writeStringz('ABORT');
                assert.equal(await utility(0x24AC31EB, address), 0);
                threadManager.clock.advanceMicroseconds(201000);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(params.sliceFrom(0x55c).readUInt32(), 93);
                assert.equal(await utility(0x180F7B62), 0);
                assert.equal(await card.existsAsync('PSP/SAVEDATA/TEST00001ABORT/DATA.BIN'), false);
                assert.equal(params.sliceFrom(0x1c).readUInt32(), 1);
                assert.equal(await utility(0xB57E95D9), 4);
                threadManager.clock.advanceMicroseconds(3000);
                assert.equal(await utility(0xB57E95D9), 0);
                assert.equal(await utility(0x180F7B62), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);

                params.sliceFrom(0x30).writeInt32(2);
                assert.equal(await utility(0x24AC31EB, address), 0);
                threadManager.clock.advanceMicroseconds(201000);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(await utility(0xB57E95D9), 3);
                assert.equal(params.sliceFrom(0x1c).readUInt32(), SceKernelErrors.ERROR_UTILITY_GAMEDATA_INVALID_MODE);
                assert.equal(await utility(0x32E32DCB), 0);
                threadManager.clock.advanceMicroseconds(3000);

                params.sliceFrom(0x30).writeInt32(1);
                let request: AbortSignal | undefined;
                emulator.context.showSystemMessage = (_, options) => {
                    request = options?.signal;
                    return new Promise(() => {});
                };
                assert.equal(await utility(0x24AC31EB, address), 0);
                threadManager.clock.advanceMicroseconds(201000);
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.ok(request && !request.aborted);
                assert.equal(await utility(0x180F7B62), 0);
                assert.equal(request!.aborted, true);
                threadManager.clock.advanceMicroseconds(3000);
                assert.equal(await utility(0xB57E95D9), 0);
                assert.equal(params.sliceFrom(0x1c).readUInt32(), 1);

                params.sliceFrom(0x30).writeInt32(0);
                assert.equal(await utility(0x24AC31EB, address), 0);
                threadManager.clock.advanceMicroseconds(201000);
                emulator.context.config.memoryStickInserted = false;
                assert.equal(await utility(0x4AECD179, 1), 0);
                assert.equal(await utility(0xB57E95D9), 3);
                assert.equal(params.sliceFrom(0x1c).readUInt32(), SceKernelErrors.ERROR_UTILITY_GAMEDATA_MEMSTICK_REMOVED);
                assert.equal(await utility(0x32E32DCB), 0);
                threadManager.clock.advanceMicroseconds(3000);

                fileManager.mount('disc0', new Vfs());
                assert.equal(await utility(0x24AC31EB, address), 0xFFFFFFFF);
                assert.equal(await utility(0xB57E95D9), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
