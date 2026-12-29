

import {downloadFileAsync} from "../../src/global/async";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

import {BufferedAsyncStream, MemoryAsyncStream, Stream, UrlAsyncStream} from "../../src/global/stream";
import {ArrayBufferUtils, WaitingThreadInfo} from "../../src/global/utils";
import {Iso, SECTOR_SIZE} from "../../src/format/iso";
import {Psf} from "../../src/format/psf";
import {Emulator} from "../../src/emu/emulator";
import {decodeState, encodeState, StateBindings} from "../../src/emu/persistent_state";
import {FileManager, HleFile, Uri} from "../../src/hle/manager/file";
import type {Thread} from "../../src/hle/manager/thread";
import {IoFileMgrForUser} from "../../src/hle/module/iofilemgr/IoFileMgrForUser";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {SeekAnchor} from "../../src/hle/structs";
import {FileOpenFlags} from "../../src/hle/vfs/vfs";
import {IsoVfs} from "../../src/hle/vfs/vfs_iso";
import {MemoryVfs} from "../../src/hle/vfs/vfs_memory";
import {syscallFixture} from "../hle/syscallFixture";

async function collectIoResult(io: IoFileMgrForUser, thread: Thread, handle: number) {
    const result = Stream.fromSize(8);
    const deadline = performance.now() + 2000;
    let status = io.sceIoPollAsync(thread, handle, result);
    while (status === 1 && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 1));
        status = io.sceIoPollAsync(thread, handle, result);
    }
    assert.equal(status, 0);
    result.position = 0;
    return result.readUInt32();
}

describe('iso', () => {
	let isoData: Uint8Array;

	before(async () => {
        isoData = new Uint8Array(await downloadFileAsync('data/samples/cube.iso'))
	})

    it('keeps small ISO links seekable and reads only available bytes at the end of the image', async () => {
        const disc = await UrlAsyncStream.fromUrlAsync('data/samples/cube.iso');
        assert.equal(disc instanceof BufferedAsyncStream, true);
        const tail = await disc.readChunkPromiseAsync(disc.size - 6, 20);
        assert.equal(tail.byteLength, 6);
        assert.equal(new Uint8Array(tail).join(','), isoData.slice(-6).join(','));
        assert.equal((await disc.readChunkPromiseAsync(disc.size, 20)).byteLength, 0);
    });

    it('reports absent disc files distinctly from I/O failures when collecting async opens', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('disc reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const open = (path: string) => io.sceIoOpenAsync('disc0:/' + path, FileOpenFlags.Read, 0, thread);
            for (const [path, error] of [
                ['PSP_GAME/USRDIR/CAPTION/OP_01.GIM', SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND],
                ['sce_lbnFFFFFF_size800', SceKernelErrors.ERROR_ERRNO_IO_ERROR],
            ] as const) {
                const id = open(path);
                assert.ok(io.hasFileById(id));
                assert.equal(await collectIoResult(io, thread, id), error);
                assert.equal(io.hasFileById(id), false);
            }
            const id = open('PSP_GAME/PARAM.SFO');
            assert.equal(await collectIoResult(io, thread, id), id);
            assert.equal(io.getFileById(id).entry.size, iso.get('PSP_GAME/PARAM.SFO').size);
        } finally {
            emulator.stop();
        }
    });

    it('requires a thread working directory for relative disc opens and snapshots it for async I/O', async () => {
        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)), 'cube.iso');
            const io = new IoFileMgrForUser(emulator.context);
            const reader = emulator.context.threadManager.create('reader', 0, 0x20, 0x2000);
            const other = emulator.context.threadManager.create('other', 0, 0x20, 0x2000);
            const open = (thread: Thread, path: string) => io.sceIoOpen(path, FileOpenFlags.Read, 0, thread);
            assert.equal(await open(reader, 'optional.vag'), SceKernelErrors.ERROR_KERNEL_NOCWD);
            assert.equal(await open(reader, 'disc0:/optional.vag'), SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND);
            const missing = io.sceIoOpenAsync('PARAM.SFO', FileOpenFlags.Read, 0, reader);
            assert.ok(io.hasFileById(missing));
            assert.equal(io.sceIoChdir('disc0:/PSP_GAME', reader), 0);
            assert.equal(await collectIoResult(io, reader, missing), SceKernelErrors.ERROR_KERNEL_NOCWD);
            assert.equal(io.hasFileById(missing), false);
            assert.equal(await open(other, 'PARAM.SFO'), SceKernelErrors.ERROR_KERNEL_NOCWD);
            assert.equal(await open(reader, 'optional.vag'), SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND);
            const id = io.sceIoOpenAsync('PARAM.SFO', FileOpenFlags.Read, 0, reader);
            assert.equal(io.sceIoChdir('SYSDIR', reader), 0);
            assert.equal(await collectIoResult(io, reader, id), id);
            const handle = await open(reader, 'EBOOT.BIN');
            assert.ok(typeof handle === 'number' && io.hasFileById(handle));
            reader.stop('test');
            assert.equal(await open(reader, 'EBOOT.BIN'), SceKernelErrors.ERROR_KERNEL_NOCWD);
        } finally {
            emulator.stop();
        }
    });

    it('keeps the disc launch directory when restoring a state with the old virtual loader path', async () => {
        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)), 'cube.iso');
            const files = emulator.context.fileManager;
            const initial = files.cwd;
            files.cwd = new Uri('ms0:/PSP/GAME/virtual');
            await emulator.saveState();
            files.cwd = initial;
            await emulator.loadState();
            assert.equal(files.cwd.path, 'disc0:/PSP_GAME/USRDIR');
            assert.equal(files.resolveGuestPath('optional.vag'), undefined);
        } finally {
            emulator.stop();
        }
    });

    it('resolves leading slashes in guest paths without a device relative to the thread directory', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const manager = emulator.context.threadManager;
            const thread = manager.create('disc reader', 0, 0x20, 0x2000);
            manager.switchTo(thread);
            const io = new IoFileMgrForUser(emulator.context);
            assert.equal(io.sceIoChdir('disc0:/PSP_GAME/', thread), 0);

            const relative = await io.sceIoDopen('/');
            const absolute = await io.sceIoDopen('disc0:/');
            assert.ok(io.directoryUids.get(relative).childs.some(stat => stat.name === 'PARAM.SFO'));
            assert.ok(io.directoryUids.get(absolute).childs.some(stat => stat.name === 'PSP_GAME'));

            const handle = await io.sceIoOpen('/PARAM.SFO', FileOpenFlags.Read, 0, thread);
            assert.ok(io.hasFileById(handle));
        } finally {
            emulator.stop();
        }
    });

    it('reads and seeks on the bare UMD device in sectors', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('umd0:', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD device');
            const buffer = thread.stackPartition.low;
            assert.equal(io.sceIoLseek32(handle, 16, SeekAnchor.Set), 16);
            assert.equal(await io.sceIoRead(handle, buffer, 1, thread), 1);
            assert.equal(emulator.memory.getPointerStream(buffer + 1, 5)!.readString(5), 'CD001');
            assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 17);

            assert.equal(io.sceIoReadAsync(thread, handle, buffer, 1), 0);
            assert.equal(await collectIoResult(io, thread, handle), 1);
            assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 18);

            const lastSector = (iso.size >>> 11) - 1;
            assert.equal(io.sceIoLseek32(handle, -1, SeekAnchor.End), lastSector);
            assert.equal(await io.sceIoRead(handle, buffer, 2, thread), 1);
            assert.equal(await io.sceIoRead(handle, buffer, 1, thread), 0);
            assert.equal(io.sceIoClose(handle, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('seeks, reads and tells in sectors through raw UMD ioctls', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const manager = emulator.context.threadManager;
            const thread = manager.create('UMD ioctl', 0, 0x20, 0x3000);
            const io = new IoFileMgrForUser(emulator.context);
            const fd = await io.sceIoOpen('umd1:', FileOpenFlags.Read, 0, thread);
            if (typeof fd !== 'number' || !io.hasFileById(fd)) throw new Error('Failed to open umd1:');
            const arg = thread.stackPartition.low + 1, out = thread.stackPartition.low + 64;
            const memory = emulator.memory;
            const seek = 0x01F100A6, read = 0x01F30003, tell = 0x01D20001;
            const request = (offset: number, anchor: SeekAnchor) => memory.getPointerStream(arg, 16)!
                .writeInt32(offset).writeInt32(offset < 0 ? -1 : 0).writeUInt32(123).writeUInt32(anchor);
            const lba = iso.get('PSP_GAME/PARAM.SFO').extent;
            request(lba, SeekAnchor.Set);
            const wait = io.sceIoIoctl(fd, seek, arg, 4, 0, 0, thread);
            if (!(wait instanceof WaitingThreadInfo)) throw new Error('Raw UMD seek did not wait for the drive');
            const start = manager.clock.microseconds;
            assert.equal(await wait.promise, 0);
            assert.ok(manager.clock.microseconds - start >= 15_000);
            request(1, SeekAnchor.Set);
            const cold = manager.clock.microseconds;
            assert.equal(await io.sceIoIoctl(fd, read, arg, 4, out, 1, thread), 1);
            assert.ok(manager.clock.microseconds - cold >= 99_999);
            assert.equal(memory.readUInt32(out), 0x46535000);
            assert.equal(io.sceIoIoctl(fd, tell, 0, 0, out, 4, thread), 0);
            assert.equal(memory.readUInt32(out), lba + 1);
            request(-1, SeekAnchor.Cursor);
            assert.equal(io.sceIoIoctlAsync(fd, seek, arg, 16, 0, 0, thread), 0);
            assert.equal(io.sceIoIoctl(fd, tell, 0, 0, out, 4, thread), SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY);
            assert.equal(await collectIoResult(io, thread, fd), 0);
            request(1, SeekAnchor.Set);
            assert.equal(io.sceIoIoctlAsync(fd, read, arg, 4, out, 1, thread), 0);
            assert.equal(await collectIoResult(io, thread, fd), 1);
            assert.equal(memory.readUInt32(out), 0x46535000);
            const invalid = SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            assert.equal(io.sceIoIoctl(fd, read, arg, 4, out, 0, thread), invalid);
            assert.equal(io.sceIoIoctl(fd, read, arg, 4, 0, 1, thread), invalid);
            assert.equal(io.sceIoIoctl(fd, seek, arg, 3, 0, 0, thread), invalid);
            request(1, SeekAnchor.End);
            assert.equal(io.sceIoIoctl(fd, seek, arg, 16, 0, 0, thread), SceKernelErrors.ERROR_ERRNO_INVALID_FILE_SIZE);
            assert.equal(io.sceIoLseek32(fd, 0, SeekAnchor.Cursor), lba + 1);
            assert.equal(io.sceIoClose(fd, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('opens zero-padded and unnumbered UMD devices asynchronously in sectors', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const open = (path: string) => io.sceIoOpenAsync(path, FileOpenFlags.Read, 0, thread);
            for (const path of ['umd0000:', 'UMD01:', 'umd:']) {
                const id = open(path);
                assert.ok(io.hasFileById(id), path);
                assert.equal(await collectIoResult(io, thread, id), id);
                assert.equal(io.getFileById(id).onUmd, true);
                assert.equal(io.sceIoLseek32Async(id, 16, SeekAnchor.Set, thread), 0);
                assert.equal(await collectIoResult(io, thread, id), 16);
                const buffer = thread.stackPartition.low;
                assert.equal(io.sceIoReadAsync(thread, id, buffer, 1), 0);
                assert.equal(await collectIoResult(io, thread, id), 1);
                assert.equal(emulator.memory.getPointerStream(buffer + 1, 5)!.readString(5), 'CD001');
                assert.equal(io.sceIoClose(id, thread), 0);
            }
            assert.equal(open('umd002:'), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
            assert.equal(open('umd0x:'), SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE);
        } finally {
            emulator.stop();
        }
    });

    it('paces cached blocking and asynchronous UMD reads in bytes even when the caller uses sectors', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const manager = emulator.context.threadManager;
            const thread = manager.create('UMD reader', 0, 0x20, 0x22000);
            const io = new IoFileMgrForUser(emulator.context);
            const sectors = 64, bytes = sectors * SECTOR_SIZE;
            for (const [path, length] of [['umd0:', sectors], ['disc1:/sce_lbn0x0_size0x20000', bytes]] as const) {
                const handle = await io.sceIoOpen(path, FileOpenFlags.Read, 0, thread);
                if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open ' + path);
                const readStart = manager.clock.microseconds;
                assert.equal(await io.sceIoRead(handle, thread.stackPartition.low, length, thread), length);
                const readTime = manager.clock.microseconds - readStart;
                assert.ok(readTime >= Math.floor(bytes / 4.2), `${path} blocking read completed after ${readTime} us`);

                // Only half the request is available at EOF. Host I/O has already
                // consumed both the transfer time and any raw drive repositioning.
                const tail = io.sceIoLseek32(handle, -length / 2, SeekAnchor.End);
                assert.ok(tail >= 0);
                const pending = io.sceIoRead(handle, thread.stackPartition.low, length, thread);
                manager.clock.advanceMicroseconds(path === 'umd0:' ? 120_000 : 20_000);
                const ready = manager.clock.microseconds;
                assert.equal(await pending, length / 2);
                assert.ok(manager.clock.microseconds - ready < 1000, `${path} charged the transfer twice`);

                assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Set), 0);
                let elapsed = 0;
                const start = manager.clock.microseconds;
                io.getFileById(handle).onAsyncComplete = () => { elapsed = manager.clock.microseconds - start; };
                assert.equal(io.sceIoReadAsync(thread, handle, thread.stackPartition.low, length), 0);
                assert.equal(await collectIoResult(io, thread, handle), length);
                assert.ok(elapsed >= Math.floor(bytes / 4.2), `${path} completed after ${elapsed} us`);
                assert.equal(io.sceIoClose(handle, thread), 0);
            }
        } finally {
            emulator.stop();
        }
    });

    it('checks the actual UMD transfer at EOF when the requested size exceeds RAM', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const buffer = thread.stackPartition.low;
            const request = 0x10000000;
            for (const [path, tail] of [['disc0:/sce_lbn0x0_size0x1000', 37], ['umd0:', 1]] as const) {
                const id = await io.sceIoOpen(path, FileOpenFlags.Read, 0, thread);
                if (typeof id !== 'number' || !io.hasFileById(id)) throw new Error('Failed to open ' + path);
                const file = io.getFileById(id);
                const bytes = tail * file.entry.blockSize;
                const expected = isoData.slice(file.entry.size - bytes, file.entry.size);
                for (const asyncRead of [false, true]) {
                    io.sceIoLseek32(id, -tail, SeekAnchor.End);
                    emulator.memory.memset(buffer, 0xa5, bytes + 1);
                    if (asyncRead) {
                        assert.equal(io.sceIoReadAsync(thread, id, buffer, request), 0);
                        assert.equal(await collectIoResult(io, thread, id), tail);
                    } else {
                        assert.equal(await io.sceIoRead(id, buffer, request, thread), tail);
                    }
                    assert.equal(emulator.memory.readBytes(buffer, bytes).join(','), expected.join(','));
                    assert.equal(emulator.memory.readUInt8(buffer + bytes), 0xa5);
                    assert.equal(file.cursor, file.entry.size);
                    assert.equal(await io.sceIoRead(id, buffer, request, thread), 0);
                }
                assert.equal(io.sceIoRead(id, buffer, -1, thread), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(io.sceIoReadAsync(thread, id, 0, request), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
                assert.equal(io.sceIoClose(id, thread), 0);
            }
        } finally {
            emulator.stop();
        }
    });

    it('reads sectors through a UMD device path with a file name', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const path = 'PSP_GAME/PARAM.SFO';
            const lba = iso.get(path).extent;
            const handle = await io.sceIoOpen(`umd0:/${path}`, FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD device');
            const buffer = thread.stackPartition.low;
            assert.equal(io.sceIoLseek32(handle, lba, SeekAnchor.Set), lba);
            assert.equal(await io.sceIoRead(handle, buffer, 1, thread), 1);
            assert.equal(emulator.memory.readUInt32(buffer), 0x46535000);
            assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), lba + 1);
            assert.equal(io.sceIoClose(handle, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('reports the start sector of a UMD file through sceIoIoctl', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const path = 'PSP_GAME/PARAM.SFO';
            const handle = await io.sceIoOpen(`disc0:/${path}`, FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD file');
            const output = thread.stackPartition.low;
            const startSectorCommand = 0x01020006;
            assert.equal(io.sceIoIoctl(handle, startSectorCommand, 0, 0, output, 3, thread), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
            assert.equal(io.sceIoIoctl(handle, startSectorCommand, 0, 0, output, 4, thread), 0);
            assert.equal(emulator.memory.readUInt32(output), iso.get(path).extent);
            assert.equal(io.sceIoClose(handle, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('reports the current byte offset of a UMD file through sceIoIoctl', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('disc0:/PSP_GAME/PARAM.SFO', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD file');
            const output = thread.stackPartition.low;
            const getOffset = 0x01020004;
            assert.equal(io.sceIoLseek32(handle, 19, SeekAnchor.Set), 19);
            assert.equal(io.sceIoIoctl(handle, getOffset, 0, 0, output, 3, thread), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
            assert.equal(io.sceIoIoctl(handle, getOffset, 0, 0, output, 4, thread), 0);
            assert.equal(emulator.memory.readUInt32(output), 19);
            assert.equal(await io.sceIoRead(handle, output, 8, thread), 8);
            assert.equal(io.sceIoIoctl(handle, getOffset, 0, 0, output, 4, thread), 0);
            assert.equal(emulator.memory.readUInt32(output), 27);
            assert.equal(io.sceIoClose(handle, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('copies the primary volume descriptor through synchronous and asynchronous disc file ioctls', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD descriptor', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const path = 'disc0:/PSP_GAME/PARAM.SFO';
            const handle = await io.sceIoOpen(path, FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD file');
            const output = thread.stackPartition.low;
            const command = 0x01020001;
            const expected = isoData.subarray(16 * SECTOR_SIZE, 17 * SECTOR_SIZE);
            assert.equal(io.sceIoLseek32(handle, 19, SeekAnchor.Set), 19);
            assert.equal(io.sceIoIoctl(handle, command, 0, 0, output, SECTOR_SIZE - 1, thread),
                SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
            for (const async of [false, true]) {
                emulator.memory.memset(output, 0xa5, SECTOR_SIZE + 1);
                if (async) {
                    assert.equal(io.sceIoIoctlAsync(handle, command, 0, 0, output, SECTOR_SIZE, thread), 0);
                    assert.equal(await collectIoResult(io, thread, handle), 0);
                } else {
                    assert.equal(io.sceIoIoctl(handle, command, 0, 0, output, SECTOR_SIZE + 1, thread), 0);
                }
                assert.equal(emulator.memory.readBytes(output, SECTOR_SIZE).join(','), expected.join(','));
                assert.equal(emulator.memory.readUInt8(output + SECTOR_SIZE), 0xa5);
                assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 19);
            }
        } finally {
            emulator.stop();
        }
    });

    it('reads the little-endian ISO path table across sectors without moving the open file', async () => {
        const tableOffset = isoData.length;
        const tableSize = SECTOR_SIZE + 14;
        const disc = new Uint8Array(tableOffset + SECTOR_SIZE * 2);
        disc.set(isoData);
        const descriptor = new DataView(disc.buffer, 16 * SECTOR_SIZE, SECTOR_SIZE);
        descriptor.setUint32(132, tableSize, true);
        descriptor.setUint32(136, tableSize);
        descriptor.setUint32(140, tableOffset / SECTOR_SIZE, true);
        const expected = disc.subarray(tableOffset, tableOffset + tableSize);
        for (let i = 0; i < tableSize; i++) expected[i] = (i ^ (i >>> 8)) & 0x7f;

        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(disc.buffer));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD path table', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('disc0:/PSP_GAME/PARAM.SFO', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD file');
            const output = thread.stackPartition.low;
            const command = 0x01020002;
            assert.equal(io.sceIoLseek32(handle, 19, SeekAnchor.Set), 19);
            for (const async of [false, true]) {
                emulator.memory.memset(output, 0xa5, tableSize + 1);
                if (async) {
                    assert.equal(io.sceIoIoctlAsync(handle, command, 0, 0, output, tableSize, thread), 0);
                    assert.equal(await collectIoResult(io, thread, handle), 0);
                } else {
                    assert.equal(await io.sceIoIoctl(handle, command, 0, 0, output, tableSize + 1, thread), 0);
                }
                assert.equal(emulator.memory.readBytes(output, tableSize).join(','), expected.join(','));
                assert.equal(emulator.memory.readUInt8(output + tableSize), 0xa5);
                assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 19);
            }
            assert.equal(io.sceIoIoctl(handle, command, 0, 0, output, tableSize - 1, thread),
                SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
            const raw = await io.sceIoOpen('umd0:', FileOpenFlags.Read, 0, thread);
            if (typeof raw !== 'number' || !io.hasFileById(raw)) throw new Error('Failed to open the UMD device');
            assert.equal(io.sceIoIoctl(raw, command, 0, 0, output, tableSize, thread),
                SceKernelErrors.ERROR_ERRNO_FUNCTION_NOT_SUPPORTED);
        } finally {
            emulator.stop();
        }
    });

    it('reports the mounted UMD type in the second word without requiring a size prefix', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD type', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const address = thread.stackPartition.low;
            const query = (device: string, pointer: number, size: number) =>
                io.sceIoDevctl(device, 0x01F20001, 0, 0, pointer, size);
            emulator.memory.getPointerStream(address, 12)!.writeUInt32(123).writeUInt32(456).writeUInt32(789);
            assert.equal(query('umd0:', 0, 8), SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS);
            assert.equal(query('umd0:', address, 7), SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS);
            assert.equal(query('umd0:', address + 1, 8), SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS);
            assert.equal(emulator.memory.readUInt32(address + 4), 456);
            assert.equal(query('umd0:', address, 8), 0);
            assert.equal(emulator.memory.readUInt32(address + 4), 0x10);
            assert.equal(query('umd1:', address, 12), 0);
            assert.equal(emulator.memory.readUInt32(address), 123);
            assert.equal(emulator.memory.readUInt32(address + 8), 789);
        } finally {
            emulator.stop();
        }
    });

    it('accepts a UMD read-ahead request without moving open file offsets', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('umd1:', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the UMD device');
            const request = thread.stackPartition.low;
            emulator.memory.getPointerStream(request, 16)!.writeUInt32(0).writeUInt32(16).writeUInt32(0).writeUInt32(1);
            assert.equal(io.sceIoLseek32(handle, 19, SeekAnchor.Set), 19);
            assert.equal(io.sceIoDevctl('umd1:', 0x01F100A4, request, 3, 0, 0), SceKernelErrors.ERROR_MEMSTICK_DEVCTL_BAD_PARAMS);
            assert.equal(io.sceIoDevctl('umd1:', 0x01F100A4, request, 16, 0, 0), 0);
            assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 19);
            assert.equal(io.sceIoClose(handle, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`uses UMD file read-ahead for guest reads on ${backend}`, async () => {
            const reads: [number, number][] = [];
            let failNextRead = false;
            class DiscStream extends MemoryAsyncStream {
                override async readChunkPromiseAsync(offset: number, length: number) {
                    reads.push([offset, length]);
                    if (failNextRead) {
                        failNextRead = false;
                        throw new Error('test disc read failure');
                    }
                    return super.readChunkPromiseAsync(offset, length);
                }
            }
            const iso = await Iso.fromStreamAsync(new DiscStream(ArrayBufferUtils.fromUInt8Array(isoData)));
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                emulator.mountDisc(iso);
                const thread = emulator.context.threadManager.create('UMD file read-ahead', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                const io = (nid: number, ...args: number[]) => call('IoFileMgrForUser', nid, ...args);
                const ioWait = async (nid: number, ...args: number[]) => {
                    io(nid, ...args);
                    if (thread.waitingPromise) await thread.waitingPromise;
                    return thread.state.V0 >>> 0;
                };
                const address = 0x08830000, request = address + 0x40, output = address + 0x80;
                const discOffset = 0x20 * SECTOR_SIZE;
                const fileLength = 0x40000;
                memory.getPointerStream(address, 0x40)!.writeStringz('disc0:/sce_lbn20_size40000');
                const handle = await ioWait(0x109F50BC, address, FileOpenFlags.Read, 0);
                assert.ok(handle > 2 && handle < 0x80000000);
                reads.length = 0;
                const seek = (offset: number, anchor = SeekAnchor.Set) => io(0x68963324, handle, offset, anchor);
                const hint = (length = 4, pointer = request) => io(0x63632449, handle, 0x0101000A, pointer, length, 0, 0);
                assert.equal(seek(17), 17);
                memory.sw(request, 0xffffffff);
                assert.equal(hint(3), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
                assert.equal(hint(4, 0), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
                assert.equal(reads.length, 0);
                assert.equal(hint(), 0);
                assert.equal(hint(), 0);
                assert.equal(seek(0, SeekAnchor.Cursor), 17);
                assert.equal(reads.join(), `${discOffset + 17},131072`);
                assert.equal(await ioWait(0x6A638D83, handle, output, 33), 33);
                assert.equal(reads.length, 1);
                assert.equal(memory.getPointerU8Array(output, 33).join(), isoData.subarray(discOffset + 17, discOffset + 50).join());

                assert.equal(seek(fileLength - 8), fileLength - 8);
                memory.sw(request, 64);
                assert.equal(io(0xE95A012B, handle, 0x0101000A, request, 4, 0, 0), 0);
                assert.equal(await ioWait(0xE23EEC33, handle, output), 0);
                assert.equal(memory.readUInt32(output), 0);
                assert.equal(reads[1].join(), `${discOffset + fileLength - 8},8`);
                assert.equal(seek(0, SeekAnchor.Cursor), fileLength - 8);
                assert.equal(await ioWait(0x6A638D83, handle, output, 16), 8);
                assert.equal(reads.length, 2);
                assert.equal(hint(), 0);
                assert.equal(reads.length, 2);

                assert.equal(seek(80), 80);
                failNextRead = true;
                assert.equal(hint(), 0);
                assert.equal(await ioWait(0x6A638D83, handle, output, 6), 6);
                assert.equal(reads.slice(2).join(), `${discOffset + 80},64,${discOffset + 80},6`);
                assert.equal(memory.getPointerU8Array(output, 6).join(), isoData.subarray(discOffset + 80, discOffset + 86).join());
            } finally {
                emulator.stop();
            }
        });
    }

    it('authenticates and reads PGD data after sceIoIoctlAsync', async () => {
        // Synthetic PGD with a 67-byte payload and a version key containing bytes 0 through 15.
        const pgd = Stream.fromBase64(
            'AFBHRAEAAAABAAAAAAAAACAhIiMkJSYnKCkqKywtLi8AAAAAAAAAAAAAAAAAAAAARiC3pneS76A3YsFr4rKbW1SzksIOPRqj' +
            'xGkMckqVfyozFBUTTO/WV5VPhpl8swpqAAAAAAAAAAAAAAAAAAAAAHYcmrgnpJogxuBR+incSS5+RVuloZGdzMXnHmxJBk1z' +
            'ZO9sRBD0uFOqBk89XgwIM9zJ2izESaYi8RLuvXdaAscNdX5v5EQ5N2eyN/J5d6NqgOnC/apaMkwxbQxD8IxeNzmz/kriaRBiEL3wzXn3hck=');
        const files = new MemoryVfs();
        await files.writeAllAsync('/vector.pgd', pgd.toArrayBuffer());
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.context.fileManager.mount('host0', files);
            const thread = emulator.context.threadManager.create('PGD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('host0:/vector.pgd', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || !io.hasFileById(handle)) throw new Error('Failed to open the PGD fixture');
            const address = thread.stackPartition.low;
            emulator.memory.memset(address, 0, 16);
            assert.equal(io.sceIoIoctlAsync(handle, 0x04100001, address, 16, 0, 0, thread), 0);
            assert.equal(await collectIoResult(io, thread, handle), SceKernelErrors.ERROR_PGD_INVALID_HEADER);

            const key = Uint8Array.from({length: 16}, (_, i) => i);
            emulator.memory.writeBytes(address, key.buffer);
            assert.equal(io.sceIoIoctlAsync(handle, 0x04100001, address, 16, 0, 0, thread), 0);
            assert.equal(await collectIoResult(io, thread, handle), 0);
            assert.equal(io.sceIoLseek32(handle, 19, SeekAnchor.Set), 19);
            assert.equal(await io.sceIoRead(handle, address, 100, thread), 48);
            assert.equal(emulator.memory.getPointerU8Array(address, 48).join(','),
                Uint8Array.from({length: 48}, (_, i) => (i + 19) * 3 + 1).join(','));
            assert.equal(await io.sceIoRead(handle, address, 1, thread), 0);
        } finally {
            emulator.stop();
        }
    });

	it('should load fine', async () => {
		const asyncStream = new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData))
        const iso = await Iso.fromStreamAsync(asyncStream)
        assert.equal(
            JSON.stringify(iso.children.map(item => item.path)),
            JSON.stringify(["PSP_GAME", "PSP_GAME/PARAM.SFO", "PSP_GAME/SYSDIR", "PSP_GAME/SYSDIR/BOOT.BIN", "PSP_GAME/SYSDIR/EBOOT.BIN"])
        )
	})

    it('restores open disc files and sector reads against a freshly mounted ISO', async () => {
        const freshRuntime = async () => {
            const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
            const fileManager = new FileManager().mount('disc0', new IsoVfs(iso)).mount('umd0', new IsoVfs(iso, true));
            const root = {fileManager, files: [] as HleFile[]};
            return {iso, root, bindings: new StateBindings(root, {})};
        };
        const original = await freshRuntime();
        const path = 'PSP_GAME/PARAM.SFO';
        const node = original.iso.get(path);
        const files = [
            {name: `disc0:/${path}`, cursor: 8, blockSize: 1},
            {name: `disc0:/sce_lbn${node.extent.toString(16)}_size${node.size.toString(16)}`, cursor: 8, blockSize: 1},
            {name: 'umd0:', cursor: node.extent * SECTOR_SIZE + 8, blockSize: SECTOR_SIZE},
        ];
        for (const {name, cursor} of files) {
            const file = await original.root.fileManager.openAsync(name, FileOpenFlags.Read, 0);
            file.cursor = cursor;
            original.root.files.push(file);
        }

        const expected = new Uint8Array(await node.readChunkAsync(8, 24)).join(',');
        const bytes = encodeState(original.root, original.bindings, 'PSP00001', 10, true);
        assert.ok(bytes.byteLength < 8192);
        const next = await freshRuntime();
        decodeState(bytes, next.bindings, 'PSP00001').restore();
        assert.equal(next.root.files.length, files.length);
        for (const [index, {cursor, blockSize}] of files.entries()) {
            const file = next.root.files[index];
            assert.equal(file.cursor, cursor);
            assert.equal(file.entry.blockSize, blockSize);
            assert.equal(new Uint8Array(await file.entry.readChunkAsync(file.cursor, 24)).join(','), expected);
        }
    });

    it('selects RAM from PARAM.SFO before boot and returns to standard RAM on the next disc', async () => {
        const image = new Uint8Array(isoData);
        const stream = new MemoryAsyncStream(image.buffer);
        const sfo = (await Iso.fromStreamAsync(stream)).get('PSP_GAME/PARAM.SFO');
        const emulator = new Emulator();
        const boot = async (discId: string, memsize?: number) => {
            const params = Psf.encode({TITLE: {value: 'Test'}, DISC_ID: {value: discId},
                ...(memsize === undefined ? {} : {MEMSIZE: {value: memsize}})});
            assert.ok(params.byteLength <= sfo.size);
            image.set(new Uint8Array(params), sfo.extent * SECTOR_SIZE);
            await emulator.loadAndExecuteAsync(stream, 'cube.iso');
            return emulator.memory.mainRamSize / 1048576;
        };
        try {
            assert.equal(await boot('NPJB40001'), 64);
            assert.equal(await boot('ULJM05800', 0), 32);
            assert.equal(await boot('TEST00001', 1), 64);
            assert.equal(await boot('TEST00002'), 32);
        } finally {
            emulator.stop();
        }
    });

    it('loads the optional disc background independently of a missing icon', async () => {
        const emulator = new Emulator();
        const mount = emulator.mountDisc.bind(emulator);
        const icons: number[] = [];
        const backgrounds: number[] = [];
        emulator.onPic0.add(data => icons.push(data.length));
        emulator.onPic1.add(data => backgrounds.push(data.length));
        let expectedSize = 0;
        emulator.mountDisc = iso => {
            // Reuse a known extent as opaque artwork bytes. The browser decodes PNGs.
            const file = iso.get('PSP_GAME/PARAM.SFO');
            expectedSize = file.size;
            iso.childrenByPath['PSP_GAME/PIC1.PNG'] = file;
            return mount(iso);
        };
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)), 'cube.iso');
            assert.ok(expectedSize > 0);
            assert.equal(icons.join(','), '0');
            assert.equal(backgrounds.join(','), '0,' + expectedSize);
        } finally {
            emulator.stop();
        }
    });

    it('boots from EBOOT.BIN when the disc has a zero-filled BOOT.BIN', async () => {
        const image = new Uint8Array(isoData);
        const stream = new MemoryAsyncStream(image.buffer);
        const iso = await Iso.fromStreamAsync(stream);
        const boot = iso.get('PSP_GAME/SYSDIR/BOOT.BIN');
        const eboot = iso.get('PSP_GAME/SYSDIR/EBOOT.BIN');
        const bootOffset = boot.extent * 0x800;
        image.fill(0, bootOffset, bootOffset + boot.size);

        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(stream, 'cube.iso');
            const executable = await emulator.context.fileManager.openAsync('ms0:/PSP/GAME/virtual/EBOOT.ELF', FileOpenFlags.Read, 0);
            try {
                assert.equal(executable.entry.size, eboot.size);
            } finally {
                executable.close();
            }
        } finally {
            emulator.stop();
        }
    });
})
