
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
})
