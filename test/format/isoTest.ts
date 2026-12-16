

import {downloadFileAsync} from "../../src/global/async";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

import {MemoryAsyncStream, Stream} from "../../src/global/stream";
import {ArrayBufferUtils} from "../../src/global/utils";
import {Iso} from "../../src/format/iso";
import {Emulator} from "../../src/emu/emulator";
import {IoFileMgrForUser} from "../../src/hle/module/iofilemgr/IoFileMgrForUser";
import {SeekAnchor} from "../../src/hle/structs";
import {FileOpenFlags} from "../../src/hle/vfs/vfs";

describe('iso', () => {
	let isoData: Uint8Array;

	before(async () => {
        isoData = new Uint8Array(await downloadFileAsync('data/samples/cube.iso'))
	})

    it('reads and seeks on the bare UMD device in sectors', async () => {
        const iso = await Iso.fromStreamAsync(new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData)));
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.mountDisc(iso);
            const thread = emulator.context.threadManager.create('UMD reader', 0, 0x20, 0x2000);
            const io = new IoFileMgrForUser(emulator.context);
            const handle = await io.sceIoOpen('umd0:', FileOpenFlags.Read, 0, thread);
            if (typeof handle !== 'number' || handle < 3) throw new Error('Failed to open the UMD device');
            const buffer = thread.stackPartition.low;
            assert.equal(io.sceIoLseek32(handle, 16, SeekAnchor.Set), 16);
            assert.equal(await io.sceIoRead(handle, buffer, 1, thread), 1);
            assert.equal(emulator.memory.getPointerStream(buffer + 1, 5)!.readString(5), 'CD001');
            assert.equal(io.sceIoLseek32(handle, 0, SeekAnchor.Cursor), 17);

            const result = Stream.fromArrayBuffer(new ArrayBuffer(8));
            assert.equal(io.sceIoReadAsync(thread, handle, buffer, 1), 0);
            const deadline = performance.now() + 2000;
            let status = io.sceIoPollAsync(thread, handle, result);
            while (status === 1 && performance.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 1));
                status = io.sceIoPollAsync(thread, handle, result);
            }
            assert.equal(status, 0);
            result.position = 0;
            assert.equal(result.readInt32(), 1);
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

	it('should load fine', async () => {
		const asyncStream = new MemoryAsyncStream(ArrayBufferUtils.fromUInt8Array(isoData))
        const iso = await Iso.fromStreamAsync(asyncStream)
        assert.equal(
            JSON.stringify(iso.children.map(item => item.path)),
            JSON.stringify(["PSP_GAME", "PSP_GAME/PARAM.SFO", "PSP_GAME/SYSDIR", "PSP_GAME/SYSDIR/BOOT.BIN", "PSP_GAME/SYSDIR/EBOOT.BIN"])
        )
	})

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
