
import {downloadFileAsync} from "../../src/global/async";
import {Stream} from "../../src/global/stream";
import {Psf} from "../../src/format/psf";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

describe('psf', () => {
	let rtctestPsfArrayBuffer: ArrayBuffer

	before(async () => {
        rtctestPsfArrayBuffer = await downloadFileAsync('data/samples/rtctest.psf')
	})

	it('should load fine', () => {
        const psf = new Psf()
        psf.load(Stream.fromArrayBuffer(rtctestPsfArrayBuffer))
		assert.equal(psf.entriesByName['BOOTABLE'], 1)
		assert.equal(psf.entriesByName['CATEGORY'], 'MG')
		assert.equal(psf.entriesByName['DISC_ID'], 'UCJS10041')
		assert.equal(psf.entriesByName['DISC_VERSION'], '1.00')
		assert.equal(psf.entriesByName['PARENTAL_LEVEL'], 1)
		assert.equal(psf.entriesByName['PSP_SYSTEM_VER'], '1.00')
		assert.equal(psf.entriesByName['REGION'], 32768)
		assert.equal(psf.entriesByName['TITLE'], 'rtctest')
	})

    it('round-trips savedata metadata with aligned fields', () => {
        const data = Psf.encode({
            TITLE: {value: 'Árbol', capacity: 128},
            PARENTAL_LEVEL: {value: 7},
            SAVEDATA_PARAMS: {value: Uint8Array.of(0, 0xca, 0xfe)},
        });
        const psf = Psf.fromStream(Stream.fromArrayBuffer(data));
        assert.equal(psf.entriesByName.TITLE, 'Árbol');
        assert.equal(psf.entriesByName.PARENTAL_LEVEL, 7);
        assert.equal(psf.entriesByName.SAVEDATA_PARAMS.readUInt8(), 0);
        assert.equal(psf.entriesByName.SAVEDATA_PARAMS.readUInt16LE(), 0xfeca);
    });

    it('recognizes a legacy UTF-8 terminator without changing the saved bytes', () => {
        const title = 'Size Matters™';
        const bytes = Uint8Array.of(...new TextEncoder().encode(title), 0xc0, 0x80, 0x45, 0x4e, 0x54, 0x52, 0);
        const shiftJis = Uint8Array.of(0x83, 0x51, 0x81, 0x5b, 0x83, 0x80);
        const mixed = Uint8Array.of(...shiftJis, 0xc0, 0x80, 0xff, 0);
        const data = Psf.encode({
            TITLE: {value: bytes, capacity: 128, encodedText: true},
            SAVEDATA_TITLE: {value: Uint8Array.of(...shiftJis, 0), encodedText: true},
            SAVEDATA_DETAIL: {value: mixed, capacity: 128, encodedText: true},
        });
        const psf = Psf.fromStream(Stream.fromArrayBuffer(data));
        assert.equal(psf.entriesByName.TITLE, title);
        assert.equal(psf.entriesByName.SAVEDATA_TITLE, 'ゲーム');
        assert.equal(psf.entriesByName.SAVEDATA_DETAIL, String.fromCharCode(...mixed.subarray(0, -1)));

        const updated = Psf.fromStream(Stream.fromArrayBuffer(psf.encodeWith({PARENTAL_LEVEL: {value: 3}})));
        assert.equal(updated.entriesByName.TITLE, title);
        assert.equal(updated.entries.find(entry => entry.key === 'TITLE')!.textBytes!.join(), bytes.join());
        assert.equal(updated.entries.find(entry => entry.key === 'SAVEDATA_DETAIL')!.textBytes!.join(), mixed.join());
    });
})
