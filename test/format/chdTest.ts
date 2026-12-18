import {deflateRawSync} from 'node:zlib';
import {Emulator} from '../../src/emu/emulator';
import {Chd} from '../../src/format/chd';
import {ChdCodecs} from '../../src/format/chd_codecs';
import {detectFormatAsync} from '../../src/format/format';
import {downloadFileAsync, downloadFileChunkAsync} from '../../src/global/async';
import {MemoryAsyncStream} from '../../src/global/stream';
import {assert, describe, it} from '../@microtest';

const sector = 2048;
const headerSize = 124;

function writeHeader(data: Uint8Array, size: number, mapOffset: number, codec = '') {
    data.set(new TextEncoder().encode('MComprHD'));
    data.set(new TextEncoder().encode(codec), 16);
    const header = new DataView(data.buffer);
    header.setUint32(8, headerSize);
    header.setUint32(12, 5);
    header.setBigUint64(32, BigInt(size));
    header.setBigUint64(40, BigInt(mapOffset));
    header.setUint32(56, sector);
    header.setUint32(60, sector);
}

function crc16(data: Uint8Array) {
    let crc = 0xffff;
    for (const byte of data) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
    }
    return crc;
}

function makeCompressedChd() {
    const first = new Uint8Array(sector).fill(0x15);
    const last = new Uint8Array(sector).fill(0x29);
    const compressed = deflateRawSync(first);
    const firstOffset = headerSize;
    const lastOffset = firstOffset + compressed.length;
    const mapOffset = lastOffset + sector;
    const bits: number[] = [];
    const write = (value: number, length: number) => {
        for (let shift = length - 1; shift >= 0; shift--) bits.push((value >>> shift) & 1);
    };
    // Codes 1, 00 and 01 represent compressed, stored and self-referencing hunks.
    for (let symbol = 0; symbol < 16; symbol++) {
        write(symbol === 0 ? 1 : symbol === 4 || symbol === 5 ? 2 : 0, 4);
        if (symbol === 0) write(1, 4);
    }
    write(1, 1);
    write(1, 2);
    write(0, 2);
    write(compressed.length, 12);
    write(crc16(first), 16);
    write(0, 2);
    write(crc16(last), 16);
    const encodedMap = new Uint8Array(Math.ceil(bits.length / 8));
    bits.forEach((value, index) => encodedMap[index >>> 3] |= value << (7 - (index & 7)));
    const decodedMap = new DataView(new ArrayBuffer(36));
    decodedMap.setUint32(0, compressed.length);
    decodedMap.setUint32(6, firstOffset);
    decodedMap.setUint16(10, crc16(first));
    decodedMap.setUint8(12, 5);
    decodedMap.setUint32(24, (4 << 24) | sector);
    decodedMap.setUint32(30, lastOffset);
    decodedMap.setUint16(34, crc16(last));
    const data = new Uint8Array(mapOffset + 16 + encodedMap.length);
    writeHeader(data, 3 * sector, mapOffset, 'zlib');
    data.set(compressed, firstOffset);
    data.set(last, lastOffset);
    const mapHeader = new DataView(data.buffer, mapOffset, 16);
    mapHeader.setUint32(0, encodedMap.length);
    mapHeader.setUint32(6, firstOffset);
    mapHeader.setUint16(10, crc16(new Uint8Array(decodedMap.buffer)));
    mapHeader.setUint8(12, 12);
    mapHeader.setUint8(13, 2);
    data.set(encodedMap, mapOffset + 16);
    return {data, lastOffset, mapOffset};
}

describe('chd', () => {
    it('decodes Zstandard, raw LZMA and signed FLAC samples', async () => {
        const codecs = new ChdCodecs();
        // Each stream has one 2048-byte hunk of synthetic data.
        const samples = [
            ['zstd', '28b52ffd04584d00001015150100fbff000bf6428a4e', [0x15]],
            ['lzma', '000aeffbbffea3b15ee5f83fb2a88296db9effff8a2a0000', [0x15]],
            ['flac', '4cfff8991800e6010003007fff5ead', [0x00, 0x80, 0xff, 0x7f]],
        ] as const;
        for (const [codec, encoded, pattern] of samples) {
            const data = await codecs.decode(codec, Uint8Array.from(Buffer.from(encoded, 'hex')), sector);
            assert.equal(data.length, sector);
            assert.ok(data.every((byte, index) => byte === pattern[index % pattern.length]), codec);
        }
    });

    it('reads compressed, self-referencing and stored hunks across seek boundaries', async () => {
        const {data} = makeCompressedChd();
        const stream = new MemoryAsyncStream(data.buffer, 'game.chd');
        assert.equal(await detectFormatAsync(stream), 'chd');
        const chd = await Chd.fromStreamAsync(stream);
        assert.equal(chd.size, 3 * sector);
        const read = new Uint8Array(await chd.readChunkAsync(sector - 2, sector + 4));
        assert.equal(read.length, sector + 4);
        assert.ok(read.subarray(0, sector + 2).every(byte => byte === 0x15));
        assert.ok(read.subarray(sector + 2).every(byte => byte === 0x29));
        assert.equal(new Uint8Array(await chd.readChunkAsync(chd.size - 1, 4)).join(','), '41');
        assert.equal((await chd.readChunkAsync(chd.size, 4)).byteLength, 0);
    });

    it('rejects invalid CHD map and hunk checksums', async () => {
        const map = makeCompressedChd();
        map.data[map.mapOffset + 10] ^= 1;
        const mapError = await assert.catchExceptionAsync(() => Chd.fromStreamAsync(new MemoryAsyncStream(map.data.buffer)));
        assert.equal(mapError.message, 'Invalid CHD map checksum');
        const hunk = makeCompressedChd();
        hunk.data[hunk.lastOffset] ^= 1;
        const chd = await Chd.fromStreamAsync(new MemoryAsyncStream(hunk.data.buffer));
        const hunkError = await assert.catchExceptionAsync(() => chd.readChunkAsync(sector * 2, 1));
        assert.ok(hunkError.message.includes('checksum'));
    });

    it('boots a stored CHD through the normal disc loader', async () => {
        const file = 'data/samples/cube.iso';
        const iso = new Uint8Array(await downloadFileAsync(file));
        const count = Math.ceil(iso.length / sector);
        const firstHunk = Math.ceil((headerSize + count * 4) / sector);
        const data = new Uint8Array((firstHunk + count) * sector);
        writeHeader(data, iso.length, headerSize);
        const map = new DataView(data.buffer, headerSize, count * 4);
        for (let index = 0; index < count; index++) map.setUint32(index * 4, firstHunk + index);
        data.set(iso, firstHunk * sector);
        const emulator = new Emulator();
        try {
            await emulator.loadAndExecuteAsync(new MemoryAsyncStream(data.buffer), 'cube.chd');
            assert.equal(emulator.context.gameTitle, 'Cube sample');
            const param = await emulator.context.fileManager.openAsync('disc0:/PSP_GAME/PARAM.SFO', 1, 0);
            assert.equal(new Uint8Array(await param.entry.readChunkAsync(0, 4)).join(','), '0,80,83,70');
            param.entry.close();
            assert.equal(new Uint8Array(await downloadFileChunkAsync(file, 16 * sector, 6)).join(','), '1,67,68,48,48,49');
        } finally {
            emulator.stop();
        }
    });
});
