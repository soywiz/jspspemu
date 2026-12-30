import {readFileSync} from 'node:fs';
import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {TestMemory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {PgfFont} from '../../src/format/pgf';
import {waitAsync} from '../../src/global/async';
import {Stream} from '../../src/global/stream';
import {internalFonts} from '../../src/hle/font_registry';
import {sceLibFont} from '../../src/hle/module/sceLibFont';
import type {Thread} from '../../src/hle/manager/thread';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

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

    it('keeps the bundled PGF shadow tables readable by older guest font libraries', () => {
        for (const {file} of internalFonts) {
            const data = readFileSync(`data/flash0/font/${file}`);
            const font = new PgfFont(data);
            const {count, width, offset} = font['shadowMap'];
            assert.equal(count, 1, file);
            assert.equal(width, 16, file);
            assert.equal(data.readUInt16LE(offset), 0, file);
            assert.equal(font.readGlyph(0), null, file);
            assert.equal(font.readShadow(0x41), null, file);
        }
    });

    it('refreshes restored file-callback metadata before reading a bundled PGF glyph', () => {
        const data = readFileSync('data/flash0/font/ltn0.pgf');
        const current = new PgfFont(data);
        const shadowOffset = current['shadowMap'].offset;
        const old = Buffer.concat([data.subarray(0, shadowOffset), data.subarray(shadowOffset + 4)]);
        old.writeUInt32LE(0, 364);
        const savedMetadata = new PgfFont(old.subarray(0, current['glyphOffset'] / 8 - 4));
        const restored = new sceLibFont(context);
        const library = {handle: 0x100, userData: 0, alloc: 0, free: 0, slots: 1, slotAddress: 0x300,
            allocations: [], reserved: new Set<number>(), bitmap: null};
        const source = {library, name: 'flash0:/font/ltn0.pgf', open: 1, close: 2, read: 3, seek: 4};
        const font = {library, font: savedMetadata, source, key: null, style: null, allocations: [], references: 1, onDemand: true};
        restored['libraries'].set(library.handle, library);
        restored['readUserFont'] = (_thread, _source, operations, complete, _cancel, first) => {
            let offset = 0, next = first ?? operations.next();
            while (!next.done) {
                const request = next.value;
                if ('seek' in request) {
                    offset = request.seek;
                    next = operations.next(new Uint8Array(0));
                } else {
                    const end = offset + request.size * request.count;
                    next = operations.next(data.subarray(offset, end));
                    offset = end;
                }
            }
            complete(0, next.value, () => {});
            return 0;
        };

        const character = 0x41;
        restored['loadUserGlyph']({} as Thread, font, character, false, status => assert.equal(status, 0));
        const expected = current.decodeBitmap(current.readGlyph(character)!)!;
        const glyph = font.font.readGlyph(character);
        const pixels = glyph && font.font.decodeBitmap(glyph);
        assert.ok(pixels, 'The restored metadata must read a valid glyph from the updated PGF');
        assert.equal(pixels?.join(), expected.join());
    });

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

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports default font allocations through both font libraries on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const manager = context.threadManager;
            const resumeScheduler = manager.pauseForSnapshot();
            try {
                const thread = manager.create('Font size query', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const allocator = 0x08840000, release = allocator + 64, allocationState = allocator + 128;
                const parameters = allocationState + 16, style = parameters + 64, error = style + 0xA8;
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, allocator, [
                    'lw r2, 0(r4)', 'lw r8, 4(r4)', 'addu r8, r8, r5', 'sw r8, 4(r4)',
                    'addiu r9, r5, 15', 'addiu r10, r0, -16', 'and r9, r9, r10', 'addu r9, r9, r2',
                    'jr r31', 'sw r9, 0(r4)',
                ]);
                assembler.assembleToMemory(memory, release, ['jr r31', 'nop']);
                memory.sw(allocationState, 0x08900000);
                memory.getPointerU32Array(parameters, 20).set([allocationState, 1, 0, allocator, release]);
                const font = (nid: number, ...args: number[]) => call('sceLibFont', nid, ...args);
                const settle = async () => {
                    for (let step = 0; step < 100; step++) {
                        if (thread.inCallback) CpuExecutor.executeAtPCAsync(thread.state);
                        else if (!thread.waitingPromise) return thread.state.V0 >>> 0;
                        manager.clock.advanceMicroseconds(30_000);
                        while (manager.clock.runDue()) { }
                        await waitAsync(0);
                    }
                    throw new Error('Font callbacks did not finish');
                };
                font(0x67F17ED7, parameters, error);
                const library = await settle();
                assert.equal(library, 0x08900000);
                for (const [index, expected] of [[0, 145844], [1, 16680], [5, 16648]]) {
                    assert.equal(font(0x5333322D, library, style, index), 0);
                    memory.sw(allocationState + 4, 0);
                    memory.sw(error, 0xDEADBEEF);
                    assert.equal(font(0x2F67356A, library, style, error), expected);
                    assert.equal(memory.lwu(error), 0);
                    assert.equal(call('sceLibFttt', 0x2F67356A, library, style, error), expected);
                    assert.equal(memory.lwu(allocationState + 4), 0);
                    font(0xA834319D, library, index, 0, error);
                    const handle = await settle();
                    assert.ok(handle);
                    assert.equal(memory.lwu(allocationState + 4), expected);
                    font(0x3AEA8CB6, handle);
                    assert.equal(await settle(), 0);
                }

                memory.sh(style + 20, 0xFFFF);
                assert.equal(font(0x2F67356A, library, style, error), 0);
                assert.equal(memory.lwu(error), 0x80460003);
                assert.equal(font(0x2F67356A, library, 0, error), 0);
                assert.equal(memory.lwu(error), 0x80460003);
                assert.equal(font(0x2F67356A, library, style, 0), 0x80460003);
                font(0x574B6FBC, library);
                assert.equal(await settle(), 0);
                assert.equal(font(0x2F67356A, library, style, error), 0);
                assert.equal(memory.lwu(error), 0x80460002);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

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
