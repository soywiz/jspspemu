

import {downloadFileAsync} from "../../src/global/async";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

import {MemoryAsyncStream} from "../../src/global/stream";
import {ArrayBufferUtils} from "../../src/global/utils";
import {Iso} from "../../src/format/iso";
import {Emulator} from "../../src/emu/emulator";
import {FileOpenFlags} from "../../src/hle/vfs/vfs";

describe('iso', () => {
	let isoData: Uint8Array;

	before(async () => {
        isoData = new Uint8Array(await downloadFileAsync('data/samples/cube.iso'))
	})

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
