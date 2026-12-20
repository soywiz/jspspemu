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
    const lookup = (character: number, key = 'jpn0.pgf') => lib['findGlyph']({
        font: pgf, key, allocations: [], references: 1, onDemand: false, style: null,
        library: {handle: 0x100, userData: 0, alloc: 0, free: 0, slots: 1, slotAddress: 0,
            allocations: [], reserved: new Set(), bitmap: null},
    }, character)!;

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
