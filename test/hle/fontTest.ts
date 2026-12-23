import {readFileSync} from 'node:fs';
import {TestMemory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {PgfFont} from '../../src/format/pgf';
import {Stream} from '../../src/global/stream';
import {sceLibFont} from '../../src/hle/module/sceLibFont';
import type {Thread} from '../../src/hle/manager/thread';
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

    it('retries optimum font lookup by language when the requested face is unavailable', () => {
        const library = Stream.fromSize(0x4c);
        library.position = 0x38;
        library.writeFloat32(128).writeFloat32(128);
        const style = Stream.fromSize(0xa8);
        style.writeFloat32(8);
        style.position = 20;
        style.writeUInt16(2).writeUInt16(103).writeUInt16(0).writeUInt16(2);
        const error = Stream.fromSize(4);
        const reset = () => { library.position = style.position = error.position = 0; };

        reset();
        assert.equal(lib.sceFontFindOptimumFont(library, style, error), 16);
        reset();
        assert.equal(lib.sceFontFindFont(library, style, error), -1);

        style.position = 22;
        style.writeUInt16(1);
        reset();
        assert.equal(lib.sceFontFindOptimumFont(library, style, error), 10);

        style.position = 26;
        style.writeUInt16(99);
        reset();
        assert.equal(lib.sceFontFindOptimumFont(library, style, error), 0);
    });

    it('flushes guest glyph buffers once without closing the font or freeing its tables', () => {
        const fonts = new sceLibFont(context);
        const library = {handle: 0x100, userData: 7, alloc: 0x200, free: 0x204, slots: 1, slotAddress: 0x300,
            allocations: [], reserved: new Set<number>(), bitmap: {address: 0x400, size: 12}};
        fonts['fonts'].set(0x300, {font: pgf, key: 'jpn0.pgf', allocations: [0x500], references: 1, onDemand: true,
            style: null, library, renderCache: {character: 65, shadow: false, addresses: [0x600, 0x700], length: 10}});
        const freed: number[] = [];
        const thread = {
            state: {V0: -1, throwEndCycles: () => 0},
            beginCallback(address: number, args: number[], complete: () => void) {
                assert.equal(address, library.free);
                assert.equal(args[0], library.userData);
                assert.equal(library.bitmap, null);
                assert.equal(fonts['fonts'].get(0x300)!.renderCache, undefined);
                freed.push(args[1]);
                complete();
            },
        } as unknown as Thread;
        assert.equal(fonts.sceFontFlush(0x301, thread), 0x80460003);
        assert.equal(fonts.sceFontFlush(0x300, thread), 0);
        assert.equal(thread.state.V0, 0);
        assert.equal(fonts.sceFontFlush(0x300, thread), 0);
        assert.equal(freed.join(), [0x600, 0x700, 0x400].join());
        assert.equal(fonts['fonts'].get(0x300)!.references, 1);
        fonts.sceFontClose(0x300, thread);
        assert.equal(freed.join(), [0x600, 0x700, 0x400, 0x500].join());
    });

    it('uses the bundled Japanese glyphs at their native bearings and advances', () => {
        assert.equal(pgf.name, 'FTT-NewRodin Pro DB');
        for (const [character, width, left, advance] of [[0x69, 4, 0, 272], [0x57, 18, 0, 1136],
            [0x2f, 8, 1, 624], [0xe9, 12, 0, 720], [0x3042, 16, 1, 1152]]) {
            const glyph = lookup(character);
            assert.equal(glyph.width, width);
            assert.equal(glyph.left, left);
            assert.equal(glyph.metrics[3][0], advance);
            const pixels = lib['decodeGlyph'](pgf, glyph)!;
            assert.equal(pixels.length, width * glyph.height);
            assert.equal(pixels.join(), pgf.decodeBitmap(pgf.readGlyph(character)!)!.join());
            assert.ok(pixels.some(value => value > 0) && pixels.some(value => value === 0));
        }
    });

    it('renders the supplied trademark, cross and circle without placeholder substitution', () => {
        for (const [code, width, height] of [[0x2122, 9, 6], [0x2573, 9, 16], [0x25cb, 16, 16]]) {
            const glyph = lookup(code);
            assert.equal(glyph.width, width);
            assert.equal(glyph.height, height);
            const pixels = lib['decodeGlyph'](pgf, glyph)!;
            assert.equal(pixels.join(), pgf.decodeBitmap(lookup(code, 'file:custom.pgf'))!.join());
            assert.ok(pixels.some(value => value > 0));
        }
    });

    it('points the filled and outline triangles in the requested direction', () => {
        for (const code of [0x25c0, 0x25b6, 0x25c1, 0x25b7]) {
            const glyph = lookup(code), pixels = lib['decodeGlyph'](pgf, glyph)!;
            // The broad side carries more ink than the point.
            let moment = 0;
            for (let i = 0; i < pixels.length; i++) {
                moment += pixels[i] * (2 * (i % glyph.width) + 1 - glyph.width);
            }
            assert.ok(code === 0x25c0 || code === 0x25c1 ? moment > 0 : moment < 0);
        }
    });

    it('reads accented Latin characters in all sixteen faces and Hangul from the Korean face', () => {
        for (let index = 0; index < 16; index++) {
            const face = new PgfFont(readFileSync(`data/flash0/font/ltn${index}.pgf`));
            assert.equal(face.name, index % 2 ? 'FTT-Matisse Pro Latin' : 'FTT-NewRodin Pro Latin');
            for (const character of 'ñéÁ') {
                const glyph = face.readGlyph(character.charCodeAt(0))!;
                assert.ok(glyph.metrics[3][0] > 0 && face.decodeBitmap(glyph)!.some(pixel => pixel > 0));
            }
        }
        const korean = new PgfFont(readFileSync('data/flash0/font/kr0.pgf'));
        assert.equal(korean.name, 'AsiaKNHH-SONY-uni');
        assert.equal(korean.readGlyph(0xd55c)!.width, 16);
        assert.ok(korean.decodeBitmap(korean.readGlyph(0xae00)!)!.some(pixel => pixel > 0));
    });

    it('still corrects the misplaced narrow i in a legacy save without changing user fonts', () => {
        class LegacyJapaneseFace extends PgfFont {
            get name() { return 'Sazanami Gothic'; }
            readGlyph(code: number) {
                const glyph = super.readGlyph(code)!;
                return {...glyph, width: 2, left: 4, metrics: [[242, 0], [0, 0], [0, 0], [312, 0]] as [number, number][]};
            }
        }
        const legacy = new LegacyJapaneseFace(readFileSync('data/flash0/font/jpn0.pgf'));
        assert.equal(lookup(0x69, 'jpn0.pgf', legacy).left, 1);
        assert.equal(lookup(0x69, 'file:custom.pgf', legacy).left, 4);
    });
});
