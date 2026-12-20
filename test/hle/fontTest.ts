import {readFileSync} from 'node:fs';
import {TestMemory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {PgfFont} from '../../src/format/pgf';
import {sceLibFont} from '../../src/hle/module/sceLibFont';
import {assert, describe, it} from '../@microtest';

describe('sceLibFont', () => {
    const pgf = new PgfFont(readFileSync('data/flash0/font/jpn0.pgf'));
    const context = new EmulatorContext();
    context.memory = new TestMemory(0x1000);
    const lib = new sceLibFont(context);
    const lookup = (character: number, key = 'jpn0.pgf', font = pgf) => lib['findGlyph']({
        font, key, allocations: [], references: 1, onDemand: false, style: null,
        library: {handle: 0x100, userData: 0, alloc: 0, free: 0, slots: 1, slotAddress: 0,
            allocations: [], reserved: new Set(), bitmap: null},
    }, character)!;

    it('fits Latin ink to the proportional bearings and advances of the bundled Japanese font', () => {
        const narrow = lookup(0x69), wide = lookup(0x57);
        assert.equal(narrow.left, 1);
        assert.equal(narrow.width, 2);
        assert.equal(wide.width, 10);
        assert.equal(wide.left, 4);
        assert.equal(lib['decodeGlyph'](pgf, wide)!.join(), pgf.decodeBitmap(pgf.readGlyph(0x57)!)!.join());
        assert.equal(lookup(0x2f).width, 8);
        // Last sample in the second row interpolates 11 and 8 at 9 + 13/16.
        assert.equal(lib['decodeGlyph'](pgf, lookup(0x2f))![15], 9);
        for (const code of [0x69, 0x57, 0x2f, 0xe9]) {
            const glyph = lookup(code), original = pgf.readGlyph(code)!;
            assert.equal(glyph.metrics[3][0], original.metrics[3][0]);
            const pixels = lib['decodeGlyph'](pgf, glyph)!;
            assert.equal(pixels.length, glyph.width * original.height);
            assert.ok(pixels.some(value => value > 0) && pixels.some(value => value === 0));
        }
        assert.equal(lookup(0x69, 'file:custom.pgf').left, 4);
        const other = readFileSync('data/flash0/font/jpn0.pgf');
        other[53] = 0;
        assert.equal(lookup(0x69, 'jpn0.pgf', new PgfFont(other)).left, 4);
        assert.equal(lookup(0x3042).width, pgf.readGlyph(0x3042)!.width);
    });

    it('replaces only the bundled trademark placeholder and retains its advance', () => {
        const tm = lookup(0x2122);
        assert.equal(tm.width, 14);
        assert.equal(tm.top, 14);
        assert.equal(tm.metrics[3][0], pgf.readGlyph(0x2122)!.metrics[3][0]);
        const pixels = lib['decodeGlyph'](pgf, tm)!;
        assert.equal(pixels.length, tm.width * tm.height);
        assert.ok(pixels[0] && !pixels[6] && pixels[7]);
        assert.equal(lookup(0x2122, 'file:custom.pgf').width, 5);
    });

    it('uses the cross bitmap and retains the original Japanese symbol advance', () => {
        const cross = lookup(0x2573);
        assert.equal(cross.width, 14);
        assert.equal(cross.height, 14);
        assert.equal(cross.metrics[3][0], pgf.readGlyph(0x2573)!.metrics[3][0]);
        assert.equal(pgf.decodeBitmap(cross)!.join(), pgf.decodeBitmap(pgf.readGlyph(0xd7)!)!.join());
        assert.equal(lookup(0x2573, 'file:custom.pgf').width, 5);
        assert.equal(lookup(0x25cb).width, 17);
    });

    it('points the filled and outline triangles in the requested direction', () => {
        for (const [symbol, source] of [[0x25c0, 0x25b2], [0x25b6, 0x25bc], [0x25c1, 0x25b3], [0x25b7, 0x25bd]]) {
            const arrow = lookup(symbol), vertical = pgf.readGlyph(source)!;
            assert.equal(arrow.width, vertical.height);
            assert.equal(arrow.height, vertical.width);
            const actual = pgf.decodeBitmap(arrow)!, original = pgf.decodeBitmap(vertical)!;
            for (let y = 0; y < arrow.height; y++) {
                for (let x = 0; x < arrow.width; x++) {
                    assert.equal(actual[y * arrow.width + x], original[x * vertical.width + y]);
                }
            }
        }
    });
});
