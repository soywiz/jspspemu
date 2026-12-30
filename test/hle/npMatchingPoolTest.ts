import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {decodeState, encodeState, StateBindings} from '../../src/emu/persistent_state';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP NP Matching2 memory pool', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`accounts for real guest RAM over the pool lifecycle on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const matching = (nid: number, ...args: number[]) => call('sceNpMatching2', nid, ...args);
            const partition = context.memoryManager.userPartition;
            const available = partition.getTotalFreeMemory(), output = 0x08830000, size = 0x6000;
            const init = (bytes: number) => matching(0x2E61F6E1, bytes, 0x20, 0, 0x4000);
            const term = () => matching(0x8BF37D8C);
            const stat = (address: number) => matching(0x22F38DAF, address);
            memory.writeInt32(output + 12, 0x91827364);
            assert.equal(term(), 0x80550C03);
            assert.equal(stat(output), 0x80550C03);
            assert.equal(init(0x20), 0x80550C0A);
            assert.equal(init(-1), 0x80550C0A);
            assert.equal(init(available + 1), 0x80550C01);
            assert.equal(partition.getTotalFreeMemory(), available);
            assert.equal(init(size), 0);
            assert.equal(partition.getTotalFreeMemory(), available - size);
            assert.equal(init(size * 2), 0x80550C02);
            assert.equal(stat(output + 1), 0x80550C0A);
            assert.equal(stat(0), 0x80550C0A);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), size - 0x20);
            assert.equal(memory.lwu(output + 4), 0);
            assert.equal(memory.lwu(output + 8), size - 0x20);
            assert.equal(memory.lwu(output + 12), 0x91827364);
            assert.equal(term(), 0);
            assert.equal(partition.getTotalFreeMemory(), available);
            assert.equal(stat(output), 0x80550C03);
            assert.equal(init(size * 2), 0);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), size * 2 - 0x20);
            assert.equal(term(), 0);
            assert.equal(partition.getTotalFreeMemory(), available);
        });

        it(`allocates and frees Matching2 contexts over guest imports on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const matching = (nid: number, ...args: number[]) => call('sceNpMatching2', nid, ...args);
            const title = 0x08930000, passphrase = title + 0x10, output = title + 0x90, stat = output + 4;
            const capacity = 0x400;
            const contextSize = 0x44;
            const create = (id = output, titleId = title, phrase = passphrase) => matching(0x5030CC53, titleId, phrase, id, 0);
            const destroy = (id: number) => matching(0x3DE70241, id);
            const init = (size = capacity) => matching(0x2E61F6E1, size + 0x20, 0x20, 0, 0x4000);
            const checkStat = (capacity: number, peak: number, free: number) => {
                assert.equal(matching(0x22F38DAF, stat), 0);
                assert.equal(memory.lwu(stat), capacity);
                assert.equal(memory.lwu(stat + 4), peak);
                assert.equal(memory.lwu(stat + 8), free);
            };

            memory.getPointerStream(title, 12)!.writeStringz('NPWR00001');
            memory.memset(passphrase, 0, 128);
            memory.sw(output, 0x5A5AA5A5);
            assert.equal(create(), 0x80550C03);
            assert.equal(destroy(1), 0x80550C03);
            assert.equal(init(), 0);
            assert.equal(create(output + 1), 0x80550C0A);
            assert.equal(create(output, 0), 0x80550C0A);
            assert.equal(create(output, title, 0), 0x80550C0A);
            assert.equal(memory.lwu(output), 0x5A5AA5A5);
            assert.equal(destroy(0), 0x80550C0B);
            assert.equal(destroy(8), 0x80550C0B);
            assert.equal(destroy(1), 0x80550C06);

            for (let id = 1; id <= 7; id++) {
                assert.equal(create(), 0);
                assert.equal(memory.lwu(output), 0x5A5A0000 + id);
                checkStat(capacity, id * contextSize, capacity - id * contextSize);
            }
            assert.equal(create(), 0x80550C04);
            assert.equal(memory.lwu(output), 0x5A5A0007);
            assert.equal(destroy(2), 0);
            assert.equal(destroy(2), 0x80550C06);
            checkStat(capacity, 7 * contextSize, capacity - 6 * contextSize);
            assert.equal(create(), 0);
            assert.equal(memory.lhu(output), 2);
            assert.equal(matching(0x8BF37D8C), 0);

            const smallCapacity = 2 * contextSize - 1;
            assert.equal(init(smallCapacity), 0);
            checkStat(smallCapacity, 0, smallCapacity);
            assert.equal(destroy(1), 0x80550C06);
            assert.equal(create(), 0);
            assert.equal(memory.lhu(output), 1);
            assert.equal(create(), 0x80550C01);
            assert.equal(memory.lhu(output), 1);
            checkStat(smallCapacity, contextSize, smallCapacity - contextSize);
            assert.equal(destroy(1), 0);
            checkStat(smallCapacity, contextSize, smallCapacity);
            assert.equal(matching(0x8BF37D8C), 0);
        });
    }
});

describe('PSP NP Service memory pool', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`tracks title lookup transactions and reports missing sign-in on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const resume = context.threadManager.pauseForSnapshot();
            try {
                const thread = context.threadManager.create('NP lookup', 0, 0x20, 0x2000);
                let fixture = syscallFixture(emulator.interpreted, context, thread.state);
                const {memory} = fixture;
                const service = (nid: number, ...args: number[]) => fixture.call('sceNpService', nid, ...args);
                const create = 0x5494274B, abort = 0x4B4E4E71, destroy = 0xA670D3A3;
                const storage = 0xC76F55ED, profile = 0x90E4DB6A;
                const init = 0x0F8F5821, term = 0x00ACFAC3, stat = 0x250488F9;
                const capacity = 0x40, address = 0x08938000;
                const data = address + 32, length = address + 16, npId = address + 128, statistics = address + 192;
                memory.getPointerStream(address, 10)!.writeString('NPWR01755!');
                memory.getPointerStream(npId, 36)!.writeStringz('LookupPlayer');
                memory.sw(length, 0xd1c2b3a4);
                memory.sw(data, 0xf1eed302);
                const checkStats = (peak: number, free: number) => {
                    assert.equal(service(stat, statistics), 0);
                    assert.equal(memory.lwu(statistics), capacity);
                    assert.equal(memory.lwu(statistics + 4), peak);
                    assert.equal(memory.lwu(statistics + 8), free);
                };
                assert.equal(service(create, address), 0x80550702);
                assert.equal(service(init, capacity, 0x3800, 38), 0);
                assert.equal(service(create, 0), 0x80550704);
                assert.equal(service(create, 0x04000000 - 1), 0x80550704);
                assert.equal(service(create, 0x08000000 + memory.mainRamSize - 1), 0x80550704);
                assert.equal(service(create, address + 1), 0x80550704);
                const roster = service(0xBE22EEA3);
                assert.ok(roster > 0 && roster < 0x80000000);
                assert.equal(service(destroy, roster), 0x8055070e);
                const id = service(create, address);
                assert.ok(id > 0 && id < 0x80000000);
                checkStats(capacity, 0);
                assert.equal(service(create, address), 0x80550703);
                assert.equal(service(storage, id, data, 32, length + 1, 0), 0x80550704);
                assert.equal(service(storage, id, data, 32, length, 0), 0x80550705);
                assert.equal(service(profile, id, npId, data, 0, 0, 0, 0), 0x80550705);
                assert.equal(memory.lwu(length), 0xd1c2b3a4);
                assert.equal(memory.lwu(data), 0xf1eed302);
                assert.equal(service(abort, id), 0);
                assert.equal(service(storage, id, data, 32, length, 0), 0x80550707);
                assert.equal(service(profile, id, npId, data, 0, 0, 0, 0), 0x80550707);
                assert.equal(service(0x58251346, roster, 0), 0x80550a07);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(service(destroy, id), 0);
                checkStats(capacity, 0x20);
                const replacement = service(create, address);
                assert.ok(replacement > id && replacement < 0x80000000);
                assert.equal(service(abort, id), 0x8055070e);
                await emulator.loadState();
                fixture = syscallFixture(emulator.interpreted, context, thread.state);
                checkStats(capacity, 0);
                assert.equal(service(storage, id, data, 32, length, 0), 0x80550707);
                assert.equal(service(destroy, replacement), 0x8055070e);
                assert.equal(service(term), 0);
                assert.equal(service(abort, id), 0x80550702);
                assert.equal(service(init, capacity, 0x3800, 38), 0);
                assert.equal(service(destroy, id), 0x8055070e);
                checkStats(0, capacity);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`allocates, aborts and releases PSN roster requests through guest imports on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const resume = context.threadManager.pauseForSnapshot();
            try {
                const thread = context.threadManager.create('NP roster', 0, 0x20, 0x2000);
                let fixture = syscallFixture(emulator.interpreted, context, thread.state);
                const {memory} = fixture;
                const service = (nid: number, ...args: number[]) => fixture.call('sceNpService', nid, ...args);
                const create = 0xBE22EEA3, abort = 0x5F5E32AF, remove = 0x66C64821;
                const friendCount = 0x58251346, friendEntries = 0x4E851B10;
                const blockCount = 0xA01443AA, blockEntries = 0x506C318D;
                const stat = 0x250488F9, term = 0x00ACFAC3, init = 0x0F8F5821;
                const stats = 0x08930000, options = stats + 16, outputs = stats + 32, entries = stats + 48;
                memory.sw(options, 4);
                for (const address of [outputs, outputs + 4, entries, entries + 40]) memory.sw(address, 0xfaceba11);
                const checkStats = (peak: number, free: number) => {
                    assert.equal(service(stat, stats), 0);
                    assert.equal(memory.lwu(stats), 0x40);
                    assert.equal(memory.lwu(stats + 4), peak);
                    assert.equal(memory.lwu(stats + 8), free);
                };
                const readEntries = (nid: number, id: number, flags: number) =>
                    service(nid, id, 1, 0, outputs, outputs + 4, entries, flags);
                assert.equal(service(create), 0x80550a02);
                assert.equal(service(init, 0x40, 0x4000, 0x20), 0);
                const first = service(create, 0xffffffff); // The caller's unused a0 can hold arbitrary data.
                const second = service(create);
                assert.ok(first > 0 && first < 0x80000000 && second > first && second < 0x80000000);
                checkStats(0x40, 0);
                assert.equal(service(create), 0x80550a03);
                for (const nid of [friendCount, blockCount]) assert.equal(service(nid, first, options), 0x80550a07);
                for (const nid of [friendEntries, blockEntries]) assert.equal(readEntries(nid, first, options), 0x80550a07);
                for (const address of [outputs, outputs + 4, entries, entries + 40]) {
                    assert.equal(memory.lwu(address), 0xfaceba11);
                }
                assert.equal(service(friendCount, first, options + 1), 0x80550a04);
                assert.equal(service(friendEntries, first, 1, 0, 0, outputs + 4, entries, options), 0x80550a04);
                assert.equal(service(abort, first), 0);
                assert.equal(service(friendCount, first, options), 0x80550a05);
                assert.equal(readEntries(blockEntries, first, options), 0x80550a05);
                assert.equal(service(friendCount, second, 0), 0x80550a07);

                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(service(remove, first), 0);
                checkStats(0x40, 0x20);
                const replacement = service(create);
                assert.ok(replacement > second && replacement < 0x80000000);
                assert.equal(service(remove, first), 0x80550a06);
                assert.equal(service(abort, first), 0x80550a06);
                await emulator.loadState();
                fixture = syscallFixture(emulator.interpreted, context, thread.state);
                checkStats(0x40, 0);
                assert.equal(service(blockCount, first, options), 0x80550a05);
                assert.equal(service(blockCount, replacement, options), 0x80550a06);
                assert.equal(service(term), 0);
                assert.equal(service(remove, second), 0x80550a02);
                assert.equal(service(init, 0x40, 0x4000, 0x20), 0);
                checkStats(0, 0x40);
                assert.equal(service(friendCount, second, 0), 0x80550a06);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`owns NP Service RAM independently of NP Auth through guest imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('NP Service pool test', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, thread.state);
                const arena = context.memoryManager.userPartition;
                const available = arena.getTotalFreeMemory(), output = 0x08930000;
                const init = (size: number) => call('sceNpService', 0x0F8F5821, size, 0x4000, 0x20);
                const term = () => call('sceNpService', 0x00ACFAC3);
                const stat = (address: number) => call('sceNpService', 0x250488F9, address);
                assert.equal(term(), 0x80550502);
                assert.equal(stat(output), 0x80550502);
                assert.equal(init(0), 0x80550503);
                assert.equal(init(available + 1), 0x80550504);
                assert.equal(arena.getTotalFreeMemory(), available);

                assert.equal(call('sceNpAuth', 0xA1DE86F8, 0x6000, 0x4000, 0x20), 0);
                assert.equal(init(0x8000), 0);
                assert.equal(init(0x4000), 0x80550501);
                assert.equal(arena.getTotalFreeMemory(), available - 0xe000);

                memory.sw(output + 12, 0x19182736);
                assert.equal(stat(output + 1), 0x80550503);
                assert.equal(stat(0), 0x80550503);
                assert.equal(stat(output), 0);
                assert.equal(memory.lwu(output), 0x8000);
                assert.equal(memory.lwu(output + 4), 0);
                assert.equal(memory.lwu(output + 8), 0x8000);
                assert.equal(memory.lwu(output + 12), 0x19182736);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), available - 0x6000);
                assert.equal(stat(output), 0x80550502);
                assert.equal(call('sceNpAuth', 0x4EC1F667), 0);
                assert.equal(init(0x4000), 0);
                assert.equal(stat(output), 0);
                assert.equal(memory.lwu(output + 8), 0x4000);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), available);
            } finally {
                emulator.stop();
            }
        });
    }
});

describe('PSP NP Auth memory pool', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reserves Auth RAM independently of Matching2 and reports its idle pool on the ${backend}`, () => {
            const context = new EmulatorContext();
            const {memory, call} = syscallFixture(interpreted, context);
            const auth = (nid: number, ...args: number[]) => call('sceNpAuth', nid, ...args);
            const arena = context.memoryManager.userPartition;
            const available = arena.getTotalFreeMemory(), output = 0x08830000;
            const init = (size: number) => auth(0xA1DE86F8, size, 0x4000, 0x20);
            const term = () => auth(0x4EC1F667);
            const stat = (address: number) => auth(0xF4531ADC, address);
            assert.equal(stat(output), 0x80550302);
            assert.equal(term(), 0x80550302);
            assert.equal(init(0), 0x80550311);
            assert.equal(init(available + 1), 0x80550304);

            assert.equal(call('sceNpMatching2', 0x2E61F6E1, 0x6000, 0x20, 0, 0x4000), 0);
            assert.equal(init(0x4000), 0);
            assert.equal(init(0x8000), 0x80550301);
            assert.equal(arena.getTotalFreeMemory(), available - 0xa000);
            memory.writeInt32(output + 12, 0x19182736);
            assert.equal(stat(output + 1), 0x80550311);
            assert.equal(stat(output), 0);
            assert.equal(memory.lwu(output), 0x3fe0);
            assert.equal(memory.lwu(output + 4), 0);
            assert.equal(memory.lwu(output + 8), 0x3fe0);
            assert.equal(memory.lwu(output + 12), 0x19182736);
            assert.equal(term(), 0);
            assert.equal(arena.getTotalFreeMemory(), available - 0x6000);
            assert.equal(stat(output), 0x80550302);
            assert.equal(call('sceNpMatching2', 0x8BF37D8C), 0);
            assert.equal(arena.getTotalFreeMemory(), available);
        });
    }
});

describe('PSP NP Auth requests', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`delivers a cancellable service failure to the original guest callback on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, callbackManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const client = threadManager.create('NP Auth requester', 0, 0x20, 0x4000);
                const worker = threadManager.create('NP Auth callback', 0, 0x21, 0x4000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, client.state);
                const auth = (nid: number, ...args: number[]) => call('sceNpAuth', nid, ...args);
                const create = (parameter: number) => auth(0xCD86A656, parameter);
                const ticket = (id: number, output: number, length: number) => auth(0x3F1C1F70, id, output, length);
                const abort = (id: number) => auth(0xD99455DD, id);
                const destroy = (id: number) => auth(0x72BB0467, id);
                const term = () => auth(0x4EC1F667);
                const params = 0x08830000, service = params + 0x100, handler = params + 0x200;
                const result = params + 0x300, output = params + 0x400, stats = params + 0x500;
                const savedGp = 0x08850000;
                client.state.GP = savedGp;
                worker.state.GP = savedGp + 4;
                const advance = () => {
                    clock.advanceMicroseconds(2_000);
                    while (clock.runDue()) { }
                };
                const callbacks = () => callbackManager.executeLaterPendingWithinThread(worker);
                new MipsAssembler().assembleToMemory(memory, handler, [
                    `lui $t0, ${result >>> 16}`, `ori $t0, $t0, ${result & 0xFFFF}`,
                    'sw $a0, 0($t0)', 'sw $a1, 4($t0)', 'sw $a2, 8($t0)', 'sw $gp, 12($t0)',
                    'lw $t1, 16($t0)', 'addiu $t1, $t1, 1', 'jr $ra', 'sw $t1, 16($t0)',
                ]);
                memory.sw(params, 36);
                memory.sh(params + 4, 2);
                memory.sh(params + 6, 1);
                memory.sw(params + 8, service);
                memory.sw(params + 28, handler);
                memory.sw(params + 32, 0xABC123);
                memory.getPointerStream(service, 32)!.writeStringz('test-service');
                memory.sw(output, 0x5577BB99);
                assert.equal(create(params), 0x80550302);
                assert.equal(term(), 0x80550302);
                assert.equal(auth(0xA1DE86F8, 0xA0, 0x4000, 0x20), 0);
                assert.equal(create(params + 1), 0x80550311);
                assert.equal(abort(0), 0x80550305);
                assert.equal(destroy(0), 0x80550305);
                const first = create(params);
                assert.ok(first > 0 && first < 0x80000000);
                memory.sw(params + 32, 0xABC456);
                const second = create(params);
                assert.ok(second > first && second < 0x80000000);
                assert.equal(create(params), 0x80550304);
                assert.equal(auth(0xF4531ADC, stats), 0);
                assert.equal(memory.lwu(stats + 4), 0x80);
                assert.equal(memory.lwu(stats + 8), 0);
                assert.equal(ticket(first, output, 0x100), 0x80550306);
                assert.equal(memory.lwu(result + 16), 0);

                const bindings = new StateBindings(context, emulator['stateReferences']());
                const snapshot = encodeState(context, bindings, 'np-auth', 0, false);
                advance();
                assert.equal(abort(second), 0);
                assert.equal(ticket(second, output, 0x100), 0x80550307);
                callbacks();
                const checkFirst = () => {
                    assert.equal(memory.lwu(result), first);
                    assert.equal(memory.lwu(result + 4), 0x80550401);
                    assert.equal(memory.lwu(result + 8), 0xABC123);
                    assert.equal(memory.lwu(result + 12), savedGp);
                    assert.equal(memory.lwu(result + 16), 1);
                    assert.equal(worker.state.GP, savedGp + 4);
                    assert.equal(ticket(first, output, 0x100), 0x80550401);
                    assert.equal(memory.lwu(output), 0x5577BB99);
                };
                checkFirst();
                assert.equal(destroy(first), 0);
                assert.equal(destroy(first), 0x80550305);
                assert.equal(destroy(second), 0);

                decodeState(snapshot, bindings, 'np-auth').restore();
                assert.equal(ticket(first, output, 0x100), 0x80550306);
                assert.equal(destroy(second), 0);
                advance();
                callbacks();
                checkFirst();
                assert.equal(term(), 0);
                assert.equal(auth(0xA1DE86F8, 0xA0, 0x4000, 0x20), 0);
                assert.equal(ticket(first, output, 0x100), 0x80550305);

                memory.sw(params, 32);
                const pending = create(params);
                assert.ok(pending > second && pending < 0x80000000);
                advance();
                assert.equal(term(), 0);
                callbacks();
                assert.equal(memory.lwu(result + 16), 1);
                assert.equal(memory.lwu(output), 0x5577BB99);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});
