import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceReg} from '../../src/hle/module/sceReg';
import {assert, describe, it} from '../@microtest';
import {checkRegistryPersistence} from './registryPersistence';
import {syscallFixture} from './syscallFixture';

describe('PSP registry libraries', () => {
    for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
        it(`exposes the native font catalog in new and restored system registries on ${backend}`, () => {
            for (const legacy of [false, true]) {
                const {memory, call, modules, state} = syscallFixture(backend === 'interpreter');
                state.config.backend = backend;
                if (legacy) {
                    const registry = modules.getByName('sceReg').getInstance(sceReg)!;
                    registry['system'] = {name: 'system', writable: false, root: {
                        DATA: {FONT: {path_name: 'flash0:/font', num_fonts: 18, PROPERTY: {}}},
                    }};
                }
                const reg = (nid: number, ...args: number[]) => call('sceReg', nid, ...args);
                const params = 0x08820000, category = params + 0x200, key = params + 0x300, out = params + 0x400;
                memory.memset(params, 0, 272);
                memory.sw(params, 1);
                assert.equal(reg(0x92E41280, params, 2, out), 0);
                const openCategory = (path: string) => {
                    memory.getPointerStream(category)!.writeStringz(path);
                    assert.equal(reg(0x1D8A762E, 0, category, 2, out), 0, path);
                    return memory.lwu(out);
                };
                const read = (handle: number, name: string, type: number) => {
                    memory.getPointerStream(key)!.writeStringz(name);
                    assert.equal(reg(0xD4475AA8, handle, key, out, out + 4, out + 8), 0, name);
                    assert.equal(memory.lwu(out + 4), type);
                    assert.equal(reg(0x28A8E98A, handle, memory.lwu(out), out, memory.lwu(out + 8)), 0);
                    return type === 2 ? memory.lwu(out) : memory.getPointerStream(out)!.readStringz();
                };
                const catalog = openCategory('/DATA/FONT');
                assert.equal(read(catalog, 'num_fonts', 2), 18);
                assert.equal(read(catalog, 'path_name', 3), 'flash0:/font');
                for (const [index, filename, language, size] of [[0, 'jpn0.pgf', 1, 0x288], [9, 'ltn8.pgf', 2, 0x1c0],
                    [17, 'kr0.pgf', 3, 0x288]] as const) {
                    const font = openCategory(`/DATA/FONT/PROPERTY/INFO${index}`);
                    assert.equal(read(font, 'file_name', 3), filename);
                    assert.equal(read(font, 'language_code', 2), language);
                    assert.equal(read(font, 'h_size', 2), size);
                    assert.equal(read(font, 'v_resolution', 2), 0x2000);
                    assert.equal(reg(0x0CAE832B, font), 0);
                }
                assert.equal(reg(0xFA8A5739, 0), 0);
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`persists registry flushes across guest launches on the ${backend}`, () =>
            checkRegistryPersistence(interpreted, `registry-persistence-${backend}`));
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
            assert.equal(reg(0x5FD4764A, 0x1337), 0x80082715);
            assert.equal(reg(0xFC742751, handle), 0);
            assert.equal(reg(0x49D77D65, 0), 0);
        });

        it(`shares the Go!Messenger account name between utility and registry calls on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const reg = (nid: number, ...args: number[]) => call('sceReg', nid, ...args);
            const utility = (nid: number, address: number) => call('sceUtility', nid, address);
            const input = 0x08820000, output = input + 0x100, params = input + 0x200, category = input + 0x400, key = input + 0x500;
            memory.memset(output - 1, 0x6a, 66);
            assert.equal(utility(0x28D35634, output), 0);
            assert.equal(memory.lbu(output), 0);
            memory.getPointerStream(input)!.writeStringz('local-demo');
            assert.equal(utility(0xECE1D3E5, input), 0);
            assert.equal(utility(0x28D35634, 0x00013fe0), SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
            assert.equal(utility(0x28D35634, output), 0);
            assert.equal(memory.getPointerStream(output)!.readStringz(), 'local-demo');
            assert.equal(memory.lbu(output - 1), 0x6a);
            assert.equal(memory.lbu(output + 64), 0x6a);

            memory.sw(params, 1);
            memory.getPointerStream(category)!.writeStringz('/CONFIG/NETWORK/GO_MESSENGER');
            memory.getPointerStream(key)!.writeStringz('auth_name');
            assert.equal(reg(0x92E41280, params, 1, output), 0);
            assert.equal(reg(0x1D8A762E, 0, category, 1, output), 0);
            const handle = memory.lwu(output);
            assert.equal(reg(0x30BE0259, handle, key, output, 64), 0);
            assert.equal(memory.getPointerStream(output)!.readStringz(), 'local-demo');
            memory.getPointerStream(input)!.writeStringz('from-registry');
            assert.equal(reg(0x17768E14, handle, key, input, 14), 0);
            assert.equal(utility(0x28D35634, output), 0);
            assert.equal(memory.getPointerStream(output)!.readStringz(), 'from-registry');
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
