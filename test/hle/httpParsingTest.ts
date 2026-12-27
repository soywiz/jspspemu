import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP HTTP and URI parsing', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`returns guest pointers into a bounded HTTP response on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const source = 0x08820000, field = source + 0x100, out = source + 0x200;
            const headers = 'HTTP/1.1 206 Partial Content\r\nX-Count:\t12 \r\n\r\nX-Body: ignored';
            memory.getPointerStream(source)!.writeStringz(headers);
            memory.getPointerStream(field)!.writeStringz('x-count');
            const response = (length = headers.length) => call('sceParseHttp', 0xAD7BFDEF, source, length, field, out, out + 4);
            assert.equal(response(), 3);
            assert.equal(memory.lwu(out), source + headers.indexOf('12 '));
            assert.equal(memory.lwu(out + 4), 3);
            assert.equal(response(headers.indexOf('12 ') + 1), 1);
            assert.equal(memory.lwu(out + 4), 1);
            memory.getPointerStream(field)!.writeStringz('X-Body');
            assert.equal(response(), 0x80432025);
            assert.equal(memory.lwu(out), 0);
            assert.equal(memory.lwu(out + 4), 0);

            const status = (length = headers.length) => call('sceParseHttp', 0x8077A433,
                source, length, out, out + 4, out + 8, out + 12, out + 16);
            assert.equal(status(), 0);
            assert.equal(memory.lwu(out), 1);
            assert.equal(memory.lwu(out + 4), 1);
            assert.equal(memory.lwu(out + 8), 206);
            assert.equal(memory.lwu(out + 12), source + headers.indexOf(' Partial Content'));
            assert.equal(memory.lwu(out + 16), ' Partial Content'.length);
            assert.equal(status(4), 0xFFFFFFFF);
            assert.equal(memory.lwu(out + 8), 206);
        });

        it(`builds selected URI components from a guest parse result on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const source = 0x08820000, parsed = source + 0x100, scratch = source + 0x200;
            const out = source + 0x300, length = source + 0x400;
            const uri = 'https://example.test:8443/path?q=1#item';
            memory.getPointerStream(source)!.writeStringz(uri);
            assert.equal(call('sceParseUri', 0x568518C9, parsed, source, scratch, length, 0x100), 0);
            const build = (address: number, capacity: number, flags: number) => call('sceParseUri', 0x7EE318AF,
                address, length, capacity, parsed, flags);
            assert.equal(build(0, 0, 0xFF), 0);
            assert.equal(memory.lwu(length), uri.length + 1);
            memory.writeInt32(out, -1);
            assert.equal(build(out, uri.length, 0xFF), 0xFFFFFFFF);
            assert.equal(memory.lw(out), -1);
            assert.equal(build(out, uri.length + 1, 0xFF), 0);
            assert.equal(memory.getPointerStream(out)!.readStringz(), uri);
            assert.equal(build(out, 0x100, 1 | 2 | 8), 0);
            assert.equal(memory.getPointerStream(out)!.readStringz(), 'https://example.test/path');
        });
    }
});
