

import {downloadFileAsync} from "../../src/global/async";
import {MemoryAsyncStream, Stream} from "../../src/global/stream";
import {readGameExecutionInfo, readGameInfo, readGamePreview} from "../../src/format/game_info";
import {Pbp} from "../../src/format/pbp";
import {Psf} from "../../src/format/psf";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

describe('pbp', () => {
	let rtctestPbpArrayBuffer: ArrayBuffer;

	before(async () => {
        rtctestPbpArrayBuffer = await downloadFileAsync('data/samples/rtctest.pbp');
	});

    it('extracts the library title and PNG without reading the executable', async () => {
        const data = await downloadFileAsync('data/samples/cavestory/EBOOT.PBP');
        const endOfIcon = new DataView(data).getUint32(16, true);
        const source = new MemoryAsyncStream(data);
        const read = source.readChunkPromiseAsync.bind(source);
        let last = 0;
        source.readChunkPromiseAsync = (start, count) => {
            last = Math.max(last, start + count);
            return read(start, count);
        };
        const info = await readGameInfo(source);
        assert.equal(info.title, 'Cave Story');
        assert.equal(last, endOfIcon);
        assert.equal(new Uint8Array(info.icon!).slice(0, 4).join(','), '137,80,78,71');
        const preview = await readGamePreview(source);
        assert.equal(preview.background?.byteLength, 3125);
        assert.equal(preview.overlay?.byteLength, 3730);
        assert.equal(preview.sound, undefined);
        assert.equal(preview.video, undefined);
        assert.equal(last, new DataView(data).getUint32(32, true));

        const bad = data.slice(0);
        new DataView(bad).setUint32(new DataView(data).getUint32(20, true) + 16, 0xffffffff);
        const partial = await readGamePreview(new MemoryAsyncStream(bad));
        assert.equal(partial.overlay, undefined);
        assert.equal(partial.background?.byteLength, 3125);
    });

    it('reads disc titles from ISO and CSO without an icon and tolerates bad PBP offsets', async () => {
        for (const ext of ['iso', 'cso']) {
            const image = await downloadFileAsync('data/samples/cube.' + ext);
            const info = await readGameInfo(new MemoryAsyncStream(image));
            assert.equal(info.title, 'Cube sample');
            assert.equal(info.icon, undefined);
        }
        const bad = rtctestPbpArrayBuffer.slice(0);
        new DataView(bad).setUint32(16, 0x7fffffff, true);
        const info = await readGameInfo(new MemoryAsyncStream(bad));
        assert.ok(!!info.title);
        assert.equal(info.icon, undefined);
    });

    it('reads the boot disc ID together with the existing RAM requirement', async () => {
        for (const [discId, memsize, extended] of [['NPJH50443', 0, false], ['NPJB40001', 0, true], ['ULES00785', 1, true]] as const) {
            const sfo = new Uint8Array(Psf.encode({DISC_ID: {value: discId}, MEMSIZE: {value: memsize}}));
            const headerSize = 40;
            const pbp = new ArrayBuffer(headerSize + sfo.byteLength);
            const header = new DataView(pbp);
            header.setUint32(0, 0x50425000, true);
            header.setUint32(8, headerSize, true);
            for (let offset = 12; offset < headerSize; offset += 4) header.setUint32(offset, pbp.byteLength, true);
            new Uint8Array(pbp).set(sfo, headerSize);
            const execution = await readGameExecutionInfo(new MemoryAsyncStream(pbp));
            assert.equal(execution.discId, discId);
            assert.equal(execution.extendedRam, extended);
        }
        const unknown = await readGameExecutionInfo(new MemoryAsyncStream(new ArrayBuffer(16)));
        assert.equal(unknown.discId, undefined);
        assert.equal(unknown.extendedRam, false);
    });

	it('should load fine', async () => {
        const pbp = new Pbp();
        pbp.load(Stream.fromArrayBuffer(rtctestPbpArrayBuffer));
        const pspData = pbp.get('psp.data');
        assert.equal(pspData.length, 77550);
	});
});
