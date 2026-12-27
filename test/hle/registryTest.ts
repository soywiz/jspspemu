import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP registry libraries', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`opens and reads the system registry through firmware aliases on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const reg = (nid: number, ...args: number[]) => call('sceReg', nid, ...args);
            const params = 0x08820000, category = params + 0x200, key = params + 0x300, out = params + 0x400;
            memory.getPointerU8Array(params, 272).fill(0);
            memory.sw(params, 1);
            memory.getPointerStream(category)!.writeStringz('/CONFIG/PREMO');
            memory.getPointerStream(key)!.writeStringz('guide_page');
            assert.equal(reg(0xDBA46704, params, 2, out), 0);
            assert.equal(memory.lwu(out), 0);
            assert.equal(reg(0x4F471457, 0, category, 2, out), 0);
            const handle = memory.lwu(out);
            assert.equal(reg(0x9980519F, handle, key, out, out + 4, out + 8), 0);
            const keyHandle = memory.lwu(out);
            assert.equal(memory.lwu(out + 4), 2);
            assert.equal(memory.lwu(out + 8), 4);
            assert.equal(reg(0xF2619407, handle, key, out + 4, out + 8), 0);
            assert.equal(reg(0x38415B9F, handle, key, out, 4), 0);
            assert.equal(memory.lwu(out), 1);
            assert.equal(reg(0xF4A3E396, handle, keyHandle, out, 4), 0);
            assert.equal(memory.lwu(out), 1);
            assert.equal(reg(0x5FD4764A, 0), 0);
            assert.equal(reg(0xFC742751, handle), 0);
            assert.equal(reg(0x49D77D65, 0), 0);
        });

        it(`writes typed entries and closes invalidated handles on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const reg = (nid: number, ...args: number[]) => call('sceReg', nid, ...args);
            const params = 0x08820000, category = params + 0x200, key = params + 0x300, out = params + 0x400;
            memory.getPointerU8Array(params, 272).fill(0);
            const registry = '/test-profile';
            memory.getPointerStream(params + 4)!.writeStringz(registry);
            memory.sw(params + 260, registry.length);
            assert.equal(reg(0x92E41280, params, 1, out), 0);
            const root = memory.lwu(out);
            assert.ok(root !== 0);
            assert.equal(reg(0xDEDA92BF, params), SceKernelErrors.ERROR_BUSY);
            memory.getPointerStream(category)!.writeStringz('/GAME/OPTIONS');
            assert.equal(reg(0x1D8A762E, root, category, 1, out), 0);
            const handle = memory.lwu(out);
            memory.getPointerStream(key)!.writeStringz('brightness');
            assert.equal(reg(0x3B6CA1E6, handle, key, 2, 4), 0);
            assert.equal(reg(0x57641A81, handle, key, 2, 4), 0x80082728);
            memory.sw(out, 80);
            assert.equal(reg(0x49C70163, handle, key, out, 4), 0);
            assert.equal(reg(0xD4475AA8, handle, key, out, out + 4, out + 8), 0);
            const oldKey = memory.lwu(out);
            assert.equal(reg(0x28A8E98A, handle, oldKey, out, 4), 0);
            assert.equal(memory.lwu(out), 80);
            assert.equal(reg(0x3615BC87, handle, oldKey), 0);
            assert.equal(reg(0x57641A81, handle, key, 3, 5), 0);
            memory.getPointerStream(out)!.writeStringz('warm');
            assert.equal(reg(0x17768E14, handle, key, out, 5), 0);
            assert.equal(reg(0x30BE0259, handle, key, out, 5), 0);
            assert.equal(memory.getPointerStream(out)!.readStringz(), 'warm');
            assert.equal(reg(0x28A8E98A, handle, oldKey, out, 4), 0x80082718);
            assert.equal(reg(0x4CA16893, root, category), 0);
            assert.equal(reg(0x17768E14, handle, key, out, 5), SceKernelErrors.ERROR_INVALID_ID);
            assert.equal(reg(0xFA8A5739, root), 0);
            assert.equal(reg(0xDEDA92BF, params), 0);
            assert.equal(reg(0x92E41280, params, 2, out), 0x80082715);
        });
    }
});
