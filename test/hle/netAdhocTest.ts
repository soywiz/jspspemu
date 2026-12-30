import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {CpuBreakException} from '../../src/global/utils';
import {KernelObjectType} from '../../src/hle/manager/kernelobjects';
import {NetManager, type AdhocEndpoint, type NetPacket} from '../../src/hle/manager/net';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP Ad Hoc sockets', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`keeps three consoles in the same Matching roster on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const endpoints = new Map<number, AdhocEndpoint>();
            const pending: (() => void)[] = [];
            const dataPackets: NetPacket[] = [];
            const consoles: Emulator[] = [];
            const resumes: (() => void)[] = [];
            const port = 3659;
            let dropNextRoster = false;
            let dropPacket: 'Data' | 'DataConfirm' | undefined;
            NetManager.adhocFactory = endpoint => {
                endpoints.set(endpoint.mac[5], endpoint);
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {}, close() {},
                    send(packet, destination) {
                        if (packet.type === 'Data') dataPackets.push(packet);
                        if (packet.type === dropPacket) {
                            dropPacket = undefined;
                            return;
                        }
                        for (const peer of endpoints.values()) {
                            if (peer !== endpoint && (destination.every(byte => byte === 0) || peer.mac[5] === destination[5])) {
                                if (dropNextRoster && packet.type === 'InternalRoster' && peer.mac[5] === 2) {
                                    dropNextRoster = false;
                                    continue;
                                }
                                pending.push(() => peer.packet(packet));
                            }
                        }
                    },
                };
            };
            try {
                const flushPackets = () => {
                    for (let index = 0; index < pending.length; index++) pending[index]();
                    pending.length = 0;
                };
                const boot = (slot: number, mode: number) => {
                    const emulator = new Emulator(createMemory());
                    consoles.push(emulator);
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    const {context} = emulator;
                    const {netManager, threadManager} = context;
                    resumes.push(threadManager.pauseForSnapshot());
                    const mac = Uint8Array.of(2, 0, 0, 0, 0, slot);
                    netManager.mac = mac;
                    netManager.joinAdhocGroup('ROOM3', undefined, false);
                    const thread = threadManager.create('Matching roster', 0, 0x20, 0x2000);
                    const {memory, state, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                    state.SP -= 0x20;
                    memory.sw(state.SP, 0);
                    const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                    assert.equal(matching(0x2A2A1E07, 0x8000), 0);
                    const id = matching(0xCA5EDA6F, mode, 3, port, 128, 100000, 500000, 5, 200000);
                    assert.ok(id > 0 && id <= 15);
                    const start = () => assert.equal(matching(0x93EF3843, id, 0x30, 0x2000, 0x30, 0x2000, 0, 0), 0);
                    const output = 0x08830000, destination = output + 64, payload = output + 72;
                    const members = () => {
                        memory.sw(output, 48);
                        assert.equal(matching(0xC58BCD9E, id, output, output + 4), 0);
                        return Array.from({length: memory.lwu(output) / 12}, (_, index) => memory.lbu(output + 13 + index * 12)).join();
                    };
                    const target = (nid: number, peer: Uint8Array, ...args: number[]) => {
                        memory.writeUint8Array(destination, peer);
                        return matching(nid, id, destination, ...args);
                    };
                    const free = () => {
                        assert.equal(matching(0x9C5CFB7D, output), 0);
                        return memory.lwu(output + 8);
                    };
                    const [pool] = context.kernelObjects.ids(KernelObjectType.VariablePool);
                    const exhaustPool = () => {
                        const blocks: number[] = [];
                        for (let size = free() - 8; size >= 8; size = Math.floor(size / 16) * 8) {
                            while (call('ThreadManForUser', 0xAF36D708, pool, size, output) === 0) blocks.push(memory.lwu(output));
                        }
                        assert.equal(free(), 0);
                        return () => {
                            for (const address of blocks) assert.equal(call('ThreadManForUser', 0xB736E9FF, pool, address), 0);
                        };
                    };
                    memory.sb(payload, 123);
                    return {mac, start, members, target, free, exhaustPool, memory, payload,
                        stop: () => matching(0x32B156B3, id), clock: threadManager.clock};
                };
                const host = boot(1, 1), first = boot(2, 2), second = boot(3, 2);
                const tick = (microseconds: number) => {
                    for (const side of [host, first, second]) {
                        side.clock.advanceMicroseconds(microseconds);
                        while (side.clock.runDue()) {}
                    }
                    flushPackets();
                };
                const connect = (client: typeof first) => {
                    assert.equal(client.target(0x5E3D4B79, host.mac, 0, 0), 0);
                    flushPackets();
                    assert.equal(host.target(0x5E3D4B79, client.mac, 0, 0), 0);
                    flushPackets();
                };

                const firstBeforeStart = first.free();
                first.start();
                host.start();
                flushPackets();
                connect(first);
                assert.equal(host.members(), '1,2');
                second.start();
                tick(101000);
                connect(second);
                const freeBefore = [host.free(), first.free(), second.free()];
                assert.equal(host.members(), '1,3,2');
                assert.equal(first.members(), '2,1');
                assert.equal(second.members(), '3,1');
                dropNextRoster = true;
                tick(501000);
                assert.equal(first.members(), '1,2');
                assert.equal(second.members(), '1,3,2');
                tick(501000);
                for (const side of [host, first, second]) assert.equal(side.members(), '1,3,2');
                assert.equal([host.free(), first.free(), second.free()].join(), freeBefore.map(bytes => bytes - 8).join());

                const peerRoster = Uint8Array.of(...first.mac, ...second.mac);
                endpoints.get(3)!.packet({type: 'InternalRoster', port, mac: first.mac, payload: peerRoster});
                assert.equal(second.members(), '1,3,2');
                assert.equal(first.target(0xF79472D7, first.mac, 1, first.payload), Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET);
                const beforeSend = first.free();
                const release = first.exhaustPool();
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), Errors.ERROR_NET_MATCHING_NO_SPACE);
                assert.equal(dataPackets.length, 0);
                release();
                dropPacket = 'Data';
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), 0);
                const charge = beforeSend - first.free();
                assert.ok(charge === 16 || charge === 24); // A near-fit VPL block can include one spare word pair.
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), Errors.ERROR_NET_MATCHING_DATA_BUSY);
                first.memory.sb(first.payload, 234);
                tick(5000);
                assert.equal(first.free(), beforeSend);
                assert.equal(dataPackets.length, 1);
                assert.equal(dataPackets[0].payload[4], 123);
                assert.equal(dropPacket, undefined);

                dropPacket = 'DataConfirm';
                tick(200000);
                tick(5000);
                assert.equal(dataPackets.length, 2);
                tick(5000);
                assert.equal(dropPacket, undefined);
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), Errors.ERROR_NET_MATCHING_DATA_BUSY);
                tick(200000);
                tick(5000);
                assert.equal(dataPackets.length, 3);
                assert.equal(dataPackets.map(packet => packet.payload.join()).join('|'), Array(3).fill('0,0,0,0,123').join('|'));
                tick(5000);
                assert.equal(first.free(), beforeSend);

                dropPacket = 'DataConfirm';
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), 0);
                tick(5000);
                tick(5000);
                tick(200000);
                assert.ok(first.free() < beforeSend);
                const lateAck = dataPackets[3].payload.subarray(0, 4);
                endpoints.get(2)!.packet({type: 'DataConfirm', port, mac: second.mac, payload: lateAck});
                assert.equal(first.free(), beforeSend);
                tick(5000);
                assert.equal(dataPackets.length, 4);
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), 0);

                assert.equal(host.target(0xEA3C6108, second.mac), 0);
                flushPackets();
                tick(501000);
                assert.equal(host.members(), '1,2');
                assert.equal(first.members(), '1,2');
                assert.equal(second.members(), '3');
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET);
                connect(second);
                tick(501000);
                for (const side of [host, first, second]) assert.equal(side.members(), '1,3,2');
                assert.equal(first.target(0xEA3C6108, host.mac), 0);
                flushPackets();
                tick(501000);
                assert.equal(host.members(), '1,3');
                assert.equal(second.members(), '1,3');
                assert.equal(first.members(), '2');

                assert.equal(host.target(0xEA3C6108, second.mac), 0);
                flushPackets();
                for (const client of [first, second]) assert.equal(client.target(0x5E3D4B79, host.mac, 0, 0), 0);
                flushPackets();
                for (const client of [first, second]) {
                    assert.equal(host.target(0x5E3D4B79, client.mac, 0, 0), 0);
                    flushPackets();
                }
                tick(501000);
                for (const side of [host, first, second]) assert.equal(side.members(), '1,3,2');
                assert.equal(first.target(0xF79472D7, second.mac, 1, first.payload), 0);
                const transmitted = dataPackets.length;
                assert.equal(first.stop(), 0);
                assert.equal(first.free(), firstBeforeStart);
                tick(5000);
                assert.equal(dataPackets.length, transmitted);
            } finally {
                consoles.forEach(emulator => emulator.stop());
                resumes.forEach(resume => resume());
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`accounts for queued PDP receive data on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const peers = new Set<AdhocEndpoint>();
            NetManager.adhocFactory = endpoint => {
                peers.add(endpoint);
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {},
                    send(packet, destination) {
                        for (const peer of peers) {
                            if (peer !== endpoint && peer.mac.join() === destination.join()) peer.packet(packet);
                        }
                    },
                    close() { peers.delete(endpoint); },
                };
            };
            const emulators = [new Emulator(), new Emulator()];
            const resume: (() => void)[] = [];
            try {
                const self = 0x08830000, destination = self + 8, sender = destination + 8;
                const sourcePort = sender + 8, length = sourcePort + 4, used = length + 4, payload = used + 16;
                const port = 3662, capacity = 0x60;
                const [host, client] = emulators.map((emulator, index) => {
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    const {context} = emulator;
                    const {threadManager, netManager} = context;
                    resume.push(threadManager.pauseForSnapshot());
                    threadManager.clock.leaveIdle();
                    const thread = threadManager.create('PDP pool accounting', 0, 0x20, 0x2000);
                    const {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                    const adhoc = (nid: number, ...args: number[]) => call('sceNetAdhoc', nid, ...args);
                    assert.equal(call('sceNet', 0x39AF39A6, index === 0 ? 0x20000 : capacity + 0x20, 32, 0x1000, 32, 0x1000), 0);
                    assert.equal(adhoc(0xE1D621D7), 0);
                    netManager.joinAdhocGroup('PDPPOOL', undefined, false);
                    memory.writeUint8Array(self, netManager.mac);
                    const open = () => adhoc(0x6F92741B, self, port, 4096, 0);
                    return {clock: threadManager.clock, mac: netManager.mac, memory, call, adhoc, open, socket: open()};
                });
                assert.equal(host.socket, 1);
                assert.equal(client.socket, 1);
                host.memory.writeUint8Array(destination, client.mac);
                const send = (size: number, value: number) => {
                    host.memory.memset(payload, value, size);
                    assert.equal(host.adhoc(0xABED3790, host.socket, destination, port, size ? payload : 0, size, 0, 1), 0);
                    host.clock.advanceMicroseconds(4000);
                    while (host.clock.runDue()) { }
                };
                const recv = (socket: number, size: number) => {
                    client.memory.sw(length, size);
                    return client.adhoc(0xDFE53E03, socket, sender, sourcePort, payload, length, 0, 1);
                };
                const stat = (peak: number, free: number) => {
                    assert.equal(client.call('sceNet', 0xCC393E48, used), 0);
                    assert.equal(client.memory.lwu(used), capacity);
                    assert.equal(client.memory.lwu(used + 4), peak);
                    assert.equal(client.memory.lwu(used + 8), free);
                };

                send(65, 0x39);
                send(25, 0x92);
                stat(72, 24);
                client.memory.memset(payload, 0xaa, 128);
                assert.equal(recv(client.socket, 32), Errors.ERROR_NET_ADHOC_NOT_ENOUGH_SPACE);
                assert.equal(client.memory.lwu(length), 65);
                assert.equal(client.memory.lhu(sourcePort), port);
                assert.equal(client.memory.readBytes(sender, 6).join(), host.mac.join());
                assert.equal(client.memory.lbu(payload), 0xaa);
                stat(72, 24);
                assert.equal(recv(client.socket, 128), 0);
                assert.ok(client.memory.readBytes(payload, 65).every(byte => byte === 0x39));
                assert.equal(client.memory.lbu(payload + 65), 0xaa);
                assert.equal(recv(client.socket, 128), Errors.ERROR_NET_ADHOC_WOULD_BLOCK);
                stat(72, capacity);

                send(0, 0);
                stat(72, 88);
                assert.equal(recv(client.socket, 0), 0);
                assert.equal(client.memory.lwu(length), 0);
                stat(72, capacity);
                send(25, 0xfb);
                stat(72, 64);
                assert.equal(client.adhoc(0x7F27BB5E, client.socket, 0), 0);
                stat(72, capacity);
                assert.equal(client.open(), 2);
                send(32, 0x57);
                stat(72, 64);
                assert.equal(client.adhoc(0xA62C6F57), 0);
                stat(72, capacity);
            } finally {
                emulators.forEach(emulator => emulator.stop());
                resume.forEach(restore => restore());
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`accounts for matching contexts and receive buffers in the PSP variable pool on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                let thread = context.threadManager.create('Matching pool', 0, 0x20, 0x2000);
                thread.id = context.threadManager.threadUids.allocate(thread);
                context.symbolLookup = {getSymbolAt: () => null};
                let {memory, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const arena = context.memoryManager.userPartition;
                const available = arena.getTotalFreeMemory(), output = 0x08930000;
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                const init = (size: number) => matching(0x2A2A1E07, size);
                const create = (port: number, size: number) => matching(0xCA5EDA6F, 2, 2, port, size, 200000, 200000, 5, 200000, 0);
                const term = () => matching(0x7945ECDA);
                const remove = (id: number) => matching(0xF16EAF4F, id);
                const stat = (size: number, peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, output), 0);
                    assert.equal(memory.lwu(output), size);
                    assert.equal(memory.lwu(output + 4), peak);
                    assert.equal(memory.lwu(output + 8), free);
                    assert.equal(matching(0x40F8F435), peak);
                };

                assert.equal(matching(0x40F8F435), 0);
                assert.equal(init(0), Errors.ERROR_KERNEL_ILLEGAL_MEMSIZE);
                assert.equal(init(available + 0x100), Errors.ERROR_KERNEL_NO_MEMORY);
                assert.equal(arena.getTotalFreeMemory(), available);
                assert.equal(create(3660, 0x1000), Errors.ERROR_NET_MATCHING_NOT_INITIALIZED);
                assert.equal(init(0x3021), 0);
                assert.equal(arena.getTotalFreeMemory(), available - 0x3100);
                const [poolId] = context.kernelObjects.ids(KernelObjectType.VariablePool);
                memory.sw(output, 52);
                assert.equal(call('ThreadManForUser', 0x39810265, poolId, output), 0);
                assert.equal(memory.getPointerStream(output + 4, 32)!.readStringz(), 'SceNetAdhocMatchingMemoryPool');
                assert.equal(init(0x20000), Errors.ERROR_NET_MATCHING_ALREADY_INITIALIZED);
                stat(0x3008, 0, 0x3008);

                assert.equal(create(3660, 0x1000), 1);
                assert.equal(create(3660, 0x1000), Errors.ERROR_NET_MATCHING_PORT_IN_USE);
                stat(0x3008, 0x1080, 0x1f88);
                assert.equal(create(3661, 0x2000), Errors.ERROR_NET_MATCHING_NO_SPACE);
                stat(0x3008, 0x10f8, 0x1f88);
                assert.equal(create(3661, 0x1f00), 3);
                stat(0x3008, 0x3008, 0);
                assert.equal(remove(1), 0);
                stat(0x3008, 0x3008, 0x1080);
                assert.equal(create(3660, 0x1000), 4);
                stat(0x3008, 0x3008, 0);

                assert.equal(term(), 0);
                assert.equal(term(), 0);
                assert.equal(arena.getTotalFreeMemory(), available);
                assert.equal(matching(0x40F8F435), 0x3008);
                assert.equal(init(1), 0);
                assert.equal(arena.getTotalFreeMemory(), available - 0x1000);
                stat(0xfe0, 0x3008, 0xfe0);
                assert.equal(create(3660, 307), 5);
                stat(0xfe0, 0x3008, 0xe28);
                await emulator.saveState();
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.equal(arena.getTotalFreeMemory(), available);

                await emulator.loadState();
                thread = context.threadManager.threadUids.get(thread.id)!;
                ({memory, call} = syscallFixture(backend === 'interpreter', context, thread.state));
                stat(0xfe0, 0x3008, 0xe28);
                assert.equal(remove(5), 0);
                stat(0xfe0, 0x3008, 0xfe0);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.equal(context.memoryManager.userPartition.getTotalFreeMemory(), available);
            } finally {
                emulator.stop();
            }
        });

        it(`accounts for matching announcements and keepalives on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const resume = context.threadManager.pauseForSnapshot();
            try {
                const thread = context.threadManager.create('Matching announcement pool', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                state.SP -= 0x20;
                const output = 0x08930000, length = output + 12, payload = length + 4, received = payload + 32;
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                const create = (size: number, mode: number, callback = 0) => {
                    assert.equal(matching(0x2A2A1E07, size), 0);
                    memory.sw(state.SP, callback);
                    const id = matching(0xCA5EDA6F, mode, 2, 3660, 64, 200000, 200000, 5, 200000);
                    assert.ok(id > 0 && id <= 15);
                    return id;
                };
                const start = (id: number, size: number, eventStack = 0x2000) =>
                    matching(0x93EF3843, id, 0x30, eventStack, 0x30, 0x2000, size, size ? payload : 0);
                const stop = (id: number) => assert.equal(matching(0x32B156B3, id), 0);
                const term = () => assert.equal(matching(0x7945ECDA), 0);
                const stat = (size: number, peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, output), 0);
                    assert.equal(memory.lwu(output), size);
                    assert.equal(memory.lwu(output + 4), peak);
                    assert.equal(memory.lwu(output + 8), free);
                };

                memory.writeUint8Array(payload, new Uint8Array([5, 8, 13, 21, 34]));
                let id = create(232, 1);
                assert.equal(start(id, 5), Errors.ERROR_NET_MATCHING_NO_SPACE);
                stat(200, 200, 0);
                assert.equal(matching(0xB5D96C2A, id, length, 0), Errors.ERROR_NET_MATCHING_NOT_RUNNING);
                stop(id);
                term();

                id = create(232, 2);
                assert.equal(start(id, 5), 0); // Keepalive buffer is best-effort.
                stat(200, 200, 0);
                stop(id);
                term();

                id = create(264, 3);
                assert.equal(start(id, 5), 0); // Only the announcement fits.
                stat(232, 232, 0);
                stop(id);
                stat(232, 232, 40);
                term();

                id = create(304, 1);
                assert.equal(start(id, 5), 0);
                stat(272, 248, 24);
                assert.equal(matching(0xB58E61B7, id, 8, payload), Errors.ERROR_NET_MATCHING_NO_SPACE);
                stat(272, 248, 24);
                assert.equal(matching(0xB5D96C2A, id, length, 0), 0);
                assert.equal(memory.lwu(length), 21);
                assert.equal(matching(0xB5D96C2A, id, length, received), 0);
                assert.equal(memory.readBytes(received, 6).join(), '5,8,13,21,34,1');
                assert.equal(matching(0xB58E61B7, id, 1, payload), 0);
                stat(272, 272, 32);
                assert.equal(matching(0xB58E61B7, id, 0, 0), 0);
                assert.equal(matching(0xB5D96C2A, id, length, 0), 0);
                assert.equal(memory.lwu(length), 0);
                stat(272, 272, 24);
                stop(id);
                stat(272, 272, 80);
                assert.equal(start(id, 0), 0);
                stat(272, 272, 32);
                stop(id);
                stat(272, 272, 80);
                term();

                id = create(304, 2);
                assert.equal(start(id, 5), 0);
                stat(272, 272, 56);
                assert.equal(matching(0xB5D96C2A, id, length, 0), 0);
                assert.equal(memory.lwu(length), 0);
                assert.equal(matching(0xB58E61B7, id, 5, payload), Errors.ERROR_NET_MATCHING_INVALID_MODE);
                stop(id);
                stat(272, 272, 80);
                term();

                id = create(304, 1, 0x08830000);
                const impossibleStack = context.memoryManager.userPartition.getTotalFreeMemory() + 0x100;
                assert.equal(start(id, 5, impossibleStack), Errors.ERROR_NET_MATCHING_NO_SPACE);
                assert.equal(matching(0xB5D96C2A, id, length, 0), Errors.ERROR_NET_MATCHING_NOT_RUNNING);
                stat(272, 272, 80);
                term();
            } finally {
                emulator.stop();
                resume();
            }
        });

        it(`restarts ad hoc after terminating the network library on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager, memoryManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Network restart', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const product = 0x08830000, group = product + 16, mac = group + 8;
                const output = mac + 8, port = 3659;
                const freeBefore = memoryManager.kernelPartition.getTotalFreeMemory();
                const initNet = () => call('sceNet', 0x39AF39A6, 0x20000, 32, 0x1000, 32, 0x1000);
                const initAdhoc = () => call('sceNetAdhoc', 0xE1D621D7);
                const termNet = () => call('sceNet', 0x281928A9);
                const initControl = () => call('sceNetAdhocctl', 0xE26F226E, 0x2000, 0x20, product);
                const initMatching = () => call('sceNetAdhocMatching', 0x2A2A1E07, 0x4000);
                const openSocket = () => {
                    assert.equal(call('sceNetAdhocctl', 0xEC0635C1, group), 0);
                    clock.advanceMicroseconds(1200000);
                    while (clock.runDue()) { }
                    memory.writeUint8Array(mac, netManager.mac);
                    return call('sceNetAdhoc', 0x6F92741B, mac, port, 4096, 0);
                };
                memory.getPointerStream(group, 8)!.writeStringz('RESTART');
                assert.equal(initNet(), 0);
                assert.equal(initAdhoc(), 0);
                assert.equal(initAdhoc(), Errors.ERROR_NET_ADHOC_ALREADY_INITIALIZED);
                assert.equal(initControl(), 0);
                assert.equal(openSocket(), 1);

                // WipEout Pulse closes ad hoc control before closing the parent library.
                assert.equal(call('sceNetAdhocctl', 0x9D689E13), 0);
                assert.equal(termNet(), 0);
                assert.equal(initNet(), 0);
                assert.equal(initAdhoc(), 0);
                assert.equal(initControl(), 0);
                assert.equal(initMatching(), 0);
                assert.equal(openSocket(), 1);

                assert.equal(termNet(), 0);
                assert.equal(netManager.adhocGroup, undefined);
                assert.equal(call('sceNetAdhocctl', 0x75ECD386, output), Errors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED);
                assert.equal(call('sceNetAdhocMatching', 0x9C5CFB7D, output), Errors.ERROR_NET_MATCHING_NOT_INITIALIZED);
                assert.equal(call('sceNetAdhoc', 0x7F27BB5E, 1, 0), Errors.ERROR_NET_ADHOC_NOT_INITIALIZED);
                assert.equal(memoryManager.kernelPartition.getTotalFreeMemory(), freeBefore);
                assert.equal(termNet(), 0);
                assert.equal(initNet(), 0);
                assert.equal(initAdhoc(), 0);
                assert.equal(initControl(), 0);
                assert.equal(initMatching(), 0);
                assert.equal(openSocket(), 1);
                assert.equal(termNet(), 0);
            } finally {
                emulator.stop();
                resume();
            }
        });

        it(`keeps each queued PDP destination after the guest reuses its buffer on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const recipients = [
                {mac: Uint8Array.of(2, 1, 2, 3, 4, 5), nickname: 'First'},
                {mac: Uint8Array.of(2, 6, 7, 8, 9, 10), nickname: 'Second'},
            ];
            const sent: {packet: NetPacket; destination: Uint8Array}[] = [];
            NetManager.adhocFactory = endpoint => ({
                scan: () => () => {}, watch: () => () => {},
                join() { endpoint.peers(recipients); },
                send(packet, destination) { sent.push({packet, destination: destination.slice()}); },
                close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('PDP send', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const product = 0x08830000, group = product + 16, source = group + 8;
                const destination = source + 8, data = destination + 8, port = 3658;
                assert.equal(call('sceNet', 0x39AF39A6, 0x20000, 32, 0x1000, 32, 0x1000), 0);
                assert.equal(call('sceNetAdhoc', 0xE1D621D7), 0);
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x2000, 0x20, product), 0);
                memory.getPointerStream(group, 8)!.writeStringz('PDPSEND');
                assert.equal(call('sceNetAdhocctl', 0xEC0635C1, group), 0);
                clock.advanceMicroseconds(1200000);
                while (clock.runDue()) { }
                memory.writeUint8Array(source, netManager.mac);
                const socket = call('sceNetAdhoc', 0x6F92741B, source, port, 4096, 0);
                assert.equal(socket, 1);

                for (const [index, recipient] of recipients.entries()) {
                    memory.writeUint8Array(destination, recipient.mac);
                    memory.sb(data, index + 1);
                    assert.equal(call('sceNetAdhoc', 0xABED3790, socket, destination, port, data, 1, 0, 1), 0);
                }
                assert.equal(sent.length, 0);
                memory.memset(destination, 0, 6);
                memory.sb(data, 0);
                clock.advanceMicroseconds(4000);
                while (clock.runDue()) { }
                assert.equal(sent.length, recipients.length);
                for (const [index, {packet, destination}] of sent.entries()) {
                    assert.equal(destination.join(), recipients[index].mac.join());
                    assert.equal(packet.mac.join(), netManager.mac.join());
                    assert.equal(packet.port, port);
                    assert.equal(packet.sourcePort, port);
                    assert.equal(packet.payload.join(), String(index + 1));
                }
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`drops queued PDP sends when a socket library or link closes on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const sent: NetPacket[] = [];
            NetManager.adhocFactory = () => ({
                scan: () => () => {}, watch: () => () => {}, join() {}, close() {},
                send(packet) { sent.push(packet); },
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('PDP radio reset', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const product = 0x08830000, group = product + 16, source = group + 8;
                const destination = source + 8, data = destination + 8, port = 3661;
                const control = (nid: number, ...args: number[]) => call('sceNetAdhocctl', nid, ...args);
                const adhoc = (nid: number, ...args: number[]) => call('sceNetAdhoc', nid, ...args);
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const connect = () => {
                    assert.equal(control(0xEC0635C1, group), 0);
                    advance(1110100);
                };
                const open = () => {
                    memory.writeUint8Array(source, netManager.mac);
                    return adhoc(0x6F92741B, source, port, 4096, 0);
                };
                const send = (socket: number, length: number, tag: number) => {
                    memory.sb(data, tag);
                    assert.equal(adhoc(0xABED3790, socket, destination, port, data, length, 0, 1), 0);
                };
                memory.memset(product, 0, 16);
                memory.getPointerStream(group, 8)!.writeStringz('PDPTEST');
                memory.writeUint8Array(destination, Uint8Array.of(2, 1, 2, 3, 4, 5));
                assert.equal(control(0xE26F226E, 0x2000, 0x20, product), 0);
                connect();
                assert.equal(adhoc(0xE1D621D7), 0);
                const first = open();
                assert.equal(first, 1);
                send(first, 1, 0x11);
                assert.equal(adhoc(0xA62C6F57), 0);
                assert.equal(netManager.adhocGroup, 'PDPTEST');
                assert.equal(adhoc(0xE1D621D7), 0);
                const second = open();
                assert.equal(second, first);
                send(second, 1, 0x22);
                advance(4000);
                assert.equal(sent.map(packet => packet.payload[0]).join(), '34');

                // Queue enough airtime to span a disconnect and a new connection using the same name.
                for (let index = 0; index < 30; index++) send(second, 64 * 1024 - 64, 0x33);
                assert.equal(control(0x34401D65), 0);
                advance(10000);
                advance(95000);
                assert.equal(netManager.adhocGroup, undefined);
                connect();
                send(second, 1, 0x44);
                advance(4000);
                assert.equal(sent.map(packet => packet.payload[0]).join(), '34,68');
                advance(1000000);
                assert.equal(sent.map(packet => packet.payload[0]).join(), '34,68');
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`keeps matching peer records in the guest pool until stopped on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            let endpoint!: AdhocEndpoint;
            NetManager.adhocFactory = local => {
                endpoint = local;
                return {scan: () => () => {}, watch: () => () => {}, join() {}, send() {}, close() {}};
            };
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                netManager.joinAdhocGroup('MATCHPOOL', undefined, false);
                const thread = threadManager.create('Matching peer pool', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                state.SP -= 0x20;
                memory.sw(state.SP, 0);
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                const port = 3658, output = 0x08830000, destination = output + 12;
                const peer = Uint8Array.of(2, 1, 2, 3, 4, 5);
                const nextPeer = Uint8Array.of(2, 1, 2, 3, 4, 6);
                const deliver = (type: string, mac: Uint8Array) =>
                    endpoint.packet({type, port, mac, payload: new Uint8Array(0)});
                const stat = (peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, output), 0);
                    assert.equal(memory.lwu(output + 4), peak);
                    assert.equal(memory.lwu(output + 8), free);
                };
                const create = (size: number, mode: number) => {
                    assert.equal(matching(0x2A2A1E07, size), 0);
                    const id = matching(0xCA5EDA6F, mode, 2, port, 64, 200000, 200000, 5, 200000);
                    assert.ok(id > 0 && id <= 15);
                    assert.equal(matching(0x93EF3843, id, 0x30, 0x2000, 0x30, 0x2000, 0, 0), 0);
                    return id;
                };

                let id = create(384, 2);
                stat(216, 136);
                deliver('Hello', peer);
                stat(320, 32);
                deliver('Hello', peer);
                deliver('Hello', nextPeer);
                stat(320, 32);
                memory.writeUint8Array(destination, nextPeer);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET);
                memory.writeUint8Array(destination, peer);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Accept', peer);
                deliver('Complete', peer);
                threadManager.clock.advanceMicroseconds(1000000);
                while (threadManager.clock.runDue()) { }
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Accept', peer);
                deliver('Complete', peer);
                assert.equal(matching(0xEA3C6108, id, destination), 0);
                deliver('Hello', peer);
                stat(336, 32);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(336, 160);
                assert.equal(matching(0x7945ECDA), 0);

                id = create(432, 1);
                stat(336, 160);
                deliver('Join', peer);
                stat(344, 56);
                deliver('Join', nextPeer);
                memory.writeUint8Array(destination, nextPeer);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET);
                memory.writeUint8Array(destination, peer);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Complete', peer);
                deliver('Left', peer);
                stat(360, 56);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(360, 208);
                assert.equal(matching(0x7945ECDA), 0);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`holds received matching packets until their guest callbacks return on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const peer = Uint8Array.of(2, 1, 2, 3, 4, 5);
            const port = 3658;
            let endpoint!: AdhocEndpoint;
            let accepts = 0;
            let dataAcknowledgments = 0;
            const deliver = (type: string, payload = new Uint8Array(0)) => endpoint.packet({type, port, mac: peer, payload});
            NetManager.adhocFactory = local => {
                endpoint = local;
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {}, close() {},
                    send(packet) {
                        if (packet.type === 'Accept') accepts++;
                        if (packet.type === 'DataConfirm') dataAcknowledgments++;
                    },
                };
            };
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
                const {netManager, threadManager, kernelObjects} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                netManager.joinAdhocGroup('MATCHPOOL', undefined, false);
                const caller = threadManager.create('Matching option callback probe', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', emulator.context, caller.state);
                state.SP -= 0x20;
                const stats = 0x08830000, destination = stats + 16, results = stats + 32, handler = stats + 128;
                memory.writeUint8Array(destination, peer);
                memory.memset(results, 0, 32);
                new MipsAssembler().assembleToMemory(memory, handler, [
                    `lui $t1, ${results >>> 16}`, `ori $t1, $t1, ${results & 0xFFFF}`,
                    'lw $t2, 0($t1)', 'sll $t3, $t2, 2', 'addu $t3, $t1, $t3',
                    'sw $a1, 4($t3)', 'addiu $t2, $t2, 1', 'sw $t2, 0($t1)',
                    'beq $a3, $zero, done', 'nop', 'lbu $t0, 0($t0)', 'sw $t0, 24($t3)',
                    'done:', 'jr $ra', 'nop',
                ]);
                memory.sw(state.SP, handler);
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                const start = (size: number, mode = 2) => {
                    assert.equal(matching(0x2A2A1E07, size), 0);
                    const id = matching(0xCA5EDA6F, mode, 2, port, 64, 200000, 200000, 5, 200000);
                    assert.ok(id > 0 && id <= 15);
                    assert.equal(matching(0x93EF3843, id, 0x30, 0x2000, 0x30, 0x2000, 0, 0), 0);
                    return id;
                };
                const stat = (peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, stats), 0);
                    assert.equal(memory.lwu(stats + 4), peak);
                    assert.equal(memory.lwu(stats + 8), free);
                };
                const worker = () => threadManager.threads.elements.find(thread => thread.name === 'SceNetAdhocMatchingEvent')!;
                const step = () => {
                    // This fixture steps the worker with its scheduler paused.
                    while (threadManager.clock.runDue()) { }
                    try { worker().runStep(); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                };
                const drain = () => {
                    for (let count = 0; count < 24 && worker().running; count++) step();
                    assert.ok(!worker().running);
                };

                let id = start(1024);
                const hello = Uint8Array.of(5, 8, 13, 21, 34);
                deliver('Hello', hello);
                hello[0] = 0xff;
                stat(352, 640);
                step();
                assert.ok(worker().inCallback);
                stat(352, 640);
                drain();
                assert.equal(memory.lwu(results + 24), 5);
                stat(352, 672);

                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Accept', Uint8Array.of(10, 11, 12, 13, 14, 15, 16));
                stat(352, 648);
                let timerDelivered = false;
                threadManager.clock.schedule(0, () => { timerDelivered = true; });
                step();
                for (let count = 0; count < 8 && worker().inCallback; count++) step();
                assert.equal(memory.lwu(results), 2);
                stat(352, 648);
                step();
                assert.ok(worker().inCallback);
                stat(352, 648);
                drain();
                assert.ok(timerDelivered);
                assert.equal(memory.getPointerU32Array(results, 16).join(), '3,1,6,7');
                assert.equal(memory.lwu(results + 28), 10);
                stat(352, 672);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(352, 800);
                assert.equal(matching(0x7945ECDA), 0);

                memory.memset(results, 0, 32);
                id = start(432, 1);
                const [pool] = kernelObjects.ids(KernelObjectType.VariablePool);
                deliver('Join');
                drain();
                assert.equal(memory.lwu(results), 1);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                assert.equal(accepts, 1);
                const held = stats + 12;
                assert.equal(call('ThreadManForUser', 0xAF36D708, pool, 48, held), 0);
                const blocker = memory.lwu(held);
                deliver('Complete');
                drain();
                assert.equal(memory.lwu(results), 1);
                stat(360, 0);
                assert.equal(call('ThreadManForUser', 0xB736E9FF, pool, blocker), 0);
                threadManager.clock.advanceMicroseconds(201000);
                while (threadManager.clock.runDue()) { }
                assert.equal(accepts, 2);
                deliver('Complete');
                stat(360, 40);
                drain();
                assert.equal(memory.lwu(results + 8), 7);
                stat(360, 56);

                const advanceRadio = () => {
                    threadManager.clock.advanceMicroseconds(5000);
                    while (threadManager.clock.runDue()) { }
                };
                // The input buffer fits 59 payload bytes plus the five-byte packet header.
                deliver('Data', new Uint8Array(4 + 60));
                drain();
                advanceRadio();
                assert.equal(memory.lwu(results), 2);
                assert.equal(dataAcknowledgments, 0);
                const data = Uint8Array.of(3, 0, 0, 0, 71);
                assert.equal(call('ThreadManForUser', 0xAF36D708, pool, 48, held), 0);
                const dataBlocker = memory.lwu(held);
                deliver('Data', data);
                drain();
                advanceRadio();
                assert.equal(memory.lwu(results), 2);
                assert.equal(dataAcknowledgments, 0);
                assert.equal(call('ThreadManForUser', 0xB736E9FF, pool, dataBlocker), 0);

                deliver('Data', data);
                data[4] = 0xff;
                stat(360, 40);
                step();
                assert.ok(worker().inCallback);
                stat(360, 40);
                drain();
                assert.equal(memory.lwu(results + 12), 11);
                assert.equal(memory.lwu(results + 32), 71);
                stat(360, 56);
                advanceRadio();
                assert.equal(dataAcknowledgments, 1);
                deliver('Data', Uint8Array.of(3, 0, 0, 0, 71));
                drain();
                advanceRadio();
                assert.equal(dataAcknowledgments, 2);
                assert.equal(memory.lwu(results), 3);
                stat(360, 56);

                deliver('Left');
                stat(360, 40);
                drain();
                assert.equal(memory.lwu(results + 16), 3);
                stat(360, 56);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(360, 208);
                assert.equal(matching(0x7945ECDA), 0);

                id = start(360);
                deliver('Hello', Uint8Array.of(1));
                drain();
                assert.equal(memory.lwu(results), 4);
                stat(360, 0);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(360, 136);
                assert.equal(matching(0x7945ECDA), 0);

                id = start(1024);
                deliver('Hello', Uint8Array.of(1));
                stat(360, 648);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(360, 800);
                assert.equal(matching(0x7945ECDA), 0);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`retries a matching request when the guest wire buffer does not fit on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const peer = Uint8Array.of(2, 1, 2, 3, 4, 5);
            const port = 3658;
            let endpoint!: AdhocEndpoint;
            const sent: {payload: Uint8Array; destination: Uint8Array}[] = [];
            let cancels = 0;
            NetManager.adhocFactory = local => {
                endpoint = local;
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {}, close() {},
                    send(packet, destination) {
                        if (packet.type === 'Join') sent.push({payload: packet.payload, destination: destination.slice()});
                        if (packet.type === 'Cancel') cancels++;
                    },
                };
            };
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {netManager, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                netManager.joinAdhocGroup('MATCHPOOL', undefined, false);
                const caller = threadManager.create('Matching outgoing packet probe', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', context, caller.state);
                state.SP -= 0x20;
                memory.sw(state.SP, 0);
                const stats = 0x08830000, destination = stats + 16, data = destination + 8, held = data + 64;
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                assert.equal(matching(0x2A2A1E07, 400), 0);
                const [pool] = context.kernelObjects.ids(KernelObjectType.VariablePool);
                const id = matching(0xCA5EDA6F, 2, 2, port, 64, 200000, 200000, 5, 200000);
                assert.equal(id, 1);
                assert.equal(matching(0x93EF3843, id, 0x30, 0x2000, 0x30, 0x2000, 0, 0), 0);
                const deliver = (type: string) => endpoint.packet({type, port, mac: peer, payload: new Uint8Array(0)});
                const select = (length: number) => matching(0x5E3D4B79, id, destination, length, length ? data : 0);
                const reserve = () => {
                    assert.equal(call('ThreadManForUser', 0xAF36D708, pool, 24, held), 0);
                    return memory.lwu(held);
                };
                const release = (address: number) => assert.equal(call('ThreadManForUser', 0xB736E9FF, pool, address), 0);
                const stat = (peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, stats), 0);
                    assert.equal(memory.lwu(stats + 4), peak);
                    assert.equal(memory.lwu(stats + 8), free);
                };
                const advanceRetry = () => {
                    threadManager.clock.advanceMicroseconds(200000);
                    while (threadManager.clock.runDue()) { }
                };
                memory.writeUint8Array(destination, peer);
                memory.writeUint8Array(data, Uint8Array.of(5, 8, 13, 21, 34));
                deliver('Hello');
                stat(320, 48);
                let blocker = reserve();
                assert.equal(select(40), Errors.ERROR_NET_MATCHING_NO_SPACE);
                stat(320, 16);
                assert.equal(select(5), 0);
                stat(368, 0);
                assert.equal(select(0), Errors.ERROR_NET_MATCHING_REQUEST_IN_PROGRESS);
                memory.memset(data, 0xff, 5);
                memory.memset(destination, 0, 6);
                advanceRetry();
                assert.equal(sent.length, 0);
                release(blocker);
                advanceRetry();
                assert.equal(sent.length, 1);
                assert.equal(sent[0].payload.join(), '5,8,13,21,34');
                assert.equal(sent[0].destination.join(), peer.join());
                memory.writeUint8Array(destination, peer);
                stat(368, 32);
                advanceRetry();
                assert.equal(sent.length, 2);
                assert.equal(sent[1].payload.join(), '5,8,13,21,34');
                deliver('Accept');
                deliver('Complete');
                stat(368, 48);

                assert.equal(matching(0xEA3C6108, id, destination), 0);
                blocker = reserve();
                assert.equal(select(5), 0);
                assert.equal(matching(0xEA3C6108, id, destination), 0);
                assert.equal(cancels, 0);
                stat(368, 16);
                release(blocker);
                advanceRetry();
                assert.equal(sent.length, 2);
                assert.equal(matching(0xEA3C6108, id, destination), 0);
                assert.equal(cancels, 0);

                blocker = reserve();
                assert.equal(select(5), 0);
                assert.equal(matching(0x32B156B3, id), 0);
                stat(368, 144);
                release(blocker);
                advanceRetry();
                assert.equal(sent.length, 2);
                assert.equal(matching(0x7945ECDA), 0);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`preserves a rejection that could not be sent and clears a local leave when matching is out of memory on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const peer = Uint8Array.of(2, 1, 2, 3, 4, 5);
            const port = 3658;
            let endpoint!: AdhocEndpoint;
            const departures: NetPacket[] = [];
            NetManager.adhocFactory = local => {
                endpoint = local;
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {}, close() {},
                    send(packet) { if (['Reject', 'Cancel', 'Left'].includes(packet.type)) departures.push(packet); },
                };
            };
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const resume = context.threadManager.pauseForSnapshot();
            try {
                context.netManager.joinAdhocGroup('MATCHPOOL', undefined, false);
                const caller = context.threadManager.create('Matching cancellation probe', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', context, caller.state);
                state.SP -= 0x20;
                memory.sw(state.SP, 0);
                const stats = 0x08830000, destination = stats + 16, data = destination + 8, held = data + 8;
                memory.writeUint8Array(destination, peer);
                memory.writeUint8Array(data, Uint8Array.of(5, 8, 13, 21));
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                assert.equal(matching(0x2A2A1E07, 416), 0);
                const [pool] = context.kernelObjects.ids(KernelObjectType.VariablePool);
                const id = matching(0xCA5EDA6F, 1, 2, port, 64, 200000, 200000, 5, 200000);
                assert.equal(id, 1);
                assert.equal(matching(0x93EF3843, id, 0x30, 0x2000, 0x30, 0x2000, 0, 0), 0);
                const deliver = (type: string) => endpoint.packet({type, port, mac: peer, payload: new Uint8Array(0)});
                const cancel = () => matching(0xEA3C6108, id, destination);
                const reject = () => matching(0x8F58BEDF, id, destination, 4, data);
                const reserve = () => {
                    assert.equal(call('ThreadManForUser', 0xAF36D708, pool, 32, held), 0);
                    return memory.lwu(held);
                };
                const release = (address: number) => assert.equal(call('ThreadManForUser', 0xB736E9FF, pool, address), 0);
                const stat = (peak: number, free: number) => {
                    assert.equal(matching(0x9C5CFB7D, stats), 0);
                    assert.equal(memory.lwu(stats + 4), peak);
                    assert.equal(memory.lwu(stats + 8), free);
                };
                const members = () => {
                    assert.equal(matching(0xC58BCD9E, id, stats, 0), 0);
                    return memory.lwu(stats) / 12;
                };

                deliver('Join');
                stat(344, 40);
                let blocker = reserve();
                assert.equal(reject(), 0);
                assert.equal(departures.length, 0);
                stat(344, 0);
                release(blocker);
                assert.equal(reject(), 0);
                assert.equal(departures.length, 1);
                assert.equal(departures[0].type, 'Reject');
                assert.equal(departures[0].payload.join(), '5,8,13,21');
                assert.equal(cancel(), 0);
                assert.equal(departures.length, 1);
                stat(360, 40);

                deliver('Join');
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Complete');
                assert.equal(members(), 2);
                blocker = reserve();
                assert.equal(cancel(), 0);
                assert.equal(members(), 1);
                assert.equal(departures.length, 1);
                release(blocker);
                assert.equal(cancel(), 0);
                assert.equal(departures.length, 1);
                assert.equal(matching(0x7945ECDA), 0);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });

        it(`keeps the queued matching peer when the guest replaces its MAC buffer on ${backend}`, () => {
            const originalFactory = NetManager.adhocFactory;
            const peer = {mac: Uint8Array.of(2, 1, 2, 3, 4, 5), nickname: 'Host'};
            let endpoint!: AdhocEndpoint;
            const sent: {packet: NetPacket; destination: Uint8Array}[] = [];
            NetManager.adhocFactory = local => {
                endpoint = local;
                return {
                    scan: () => () => {}, watch: () => () => {},
                    join() { local.peers([peer]); },
                    send(packet, destination) {
                        if (packet.type === 'Data') sent.push({packet, destination: destination.slice()});
                    },
                    close() {},
                };
            };
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                netManager.joinAdhocGroup('MATCH', undefined, false);
                const thread = threadManager.create('Matching send', 0, 0x20, 0x2000);
                assert.equal(thread.prepareStart(0, 0), 0);
                const {memory, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const matching = (nid: number, ...args: number[]) => call('sceNetAdhocMatching', nid, ...args);
                const destination = 0x08830000, data = destination + 8, handler = data + 8, port = 3658;
                memory.writeInt32(handler, 0x03e00008); // jr $ra
                memory.writeInt32(handler + 4, 0); // nop
                memory.sw(thread.state.SP, handler);
                assert.equal(matching(0x2A2A1E07, 0x4000), 0);
                const id = matching(0xCA5EDA6F, 2, 2, port, 4096, 1000000, 1000000, 3, 100000);
                assert.equal(id, 1);
                assert.equal(matching(0x93EF3843, id, 32, 0x1000, 32, 0x1000, 0, 0), 0);
                const deliver = (type: string) => endpoint.packet({type, port, mac: peer.mac, payload: new Uint8Array(0)});
                deliver('Hello');
                memory.writeUint8Array(destination, peer.mac);
                assert.equal(matching(0x5E3D4B79, id, destination, 0, 0), 0);
                deliver('Accept');
                deliver('Complete');

                memory.sw(data, 0x12345678);
                assert.equal(matching(0xF79472D7, id, destination, 4, data), 0);
                assert.equal(sent.length, 0);
                memory.memset(destination, 0, 6);
                memory.sw(data, 0);
                clock.advanceMicroseconds(4000);
                while (clock.runDue()) { }
                assert.equal(sent.length, 1);
                assert.equal(sent[0].destination.join(), peer.mac.join());
                assert.equal(sent[0].packet.payload.subarray(4).join(), '120,86,52,18');
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = originalFactory;
            }
        });
    }
});
