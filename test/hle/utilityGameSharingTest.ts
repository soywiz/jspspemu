import * as nodeCrypto from 'node:crypto';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {discoverSharedGames, receiveSharedGame, sendSharedGame, type SharedGameListing} from '../../src/emu/game_sharing';
import {Psf} from '../../src/format/psf';
import {mac2string} from '../../src/global/utils';
import {NetManager, type AdhocEndpoint, type AdhocFactory, type AdhocNetwork, type GameSharingRoom} from '../../src/hle/manager/net';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {MemoryVfs} from '../../src/hle/vfs/vfs_memory';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

if (!globalThis.crypto) {
    const {webcrypto} = nodeCrypto as typeof nodeCrypto & {webcrypto: Crypto};
    Object.defineProperty(globalThis, 'crypto', {value: webcrypto, configurable: true});
}

const sharedRoom: GameSharingRoom = {
    product: '02000000303030303030303031',
    network: {group: 'GameShar', bssid: Uint8Array.of(2, 1, 2, 3, 4, 5), channel: 1},
};

function testAdhoc(): AdhocFactory {
    const hosts = new Map<AdhocEndpoint, AdhocNetwork>();
    const subscribers = new Map<AdhocEndpoint, (networks: AdhocNetwork[]) => void>();
    const joined = new Map<AdhocEndpoint, string>();
    const discover = (product: string) => {
        const rooms = [...hosts].filter(([host]) => host.product === product).map(([, room]) => room);
        for (const [peer, receive] of subscribers) if (peer.product === product) receive(rooms);
    };
    const updatePeers = (product: string) => {
        for (const [peer, room] of joined) if (peer.product === product) {
            peer.peers([...joined].filter(([other, target]) => other !== peer && other.product === product && room === target)
                .map(([other]) => other));
        }
    };
    return endpoint => ({
        scan(receive) {
            subscribers.set(endpoint, receive);
            queueMicrotask(() => discover(endpoint.product));
            return () => { subscribers.delete(endpoint); };
        },
        watch() { return () => {}; },
        join(network, create) {
            joined.set(endpoint, mac2string(network.bssid));
            if (create) hosts.set(endpoint, network);
            queueMicrotask(() => { discover(endpoint.product); updatePeers(endpoint.product); });
        },
        send(packet, mac) {
            const peer = [...joined.keys()].find(candidate => candidate.product === endpoint.product &&
                joined.get(candidate) === joined.get(endpoint) &&
                mac2string(candidate.mac) === mac2string(mac));
            if (peer) queueMicrotask(() => { if (joined.has(peer)) peer.packet(packet); });
        },
        close() {
            joined.delete(endpoint);
            subscribers.delete(endpoint);
            hosts.delete(endpoint);
            queueMicrotask(() => { discover(endpoint.product); updatePeers(endpoint.product); });
        },
    });
}

function findShare(factory: AdhocFactory, signal: AbortSignal, title: string) {
    return new Promise<SharedGameListing>((resolve, reject) => {
        const abort = () => { stop(); reject(new Error('Game Sharing discovery timed out')); };
        const stop = discoverSharedGames(factory, list => {
            const found = list.find(entry => entry.gameSharing.title === title);
            if (!found) return;
            stop();
            signal.removeEventListener('abort', abort);
            resolve(found);
        });
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, {once: true});
    });
}

async function withSharingDeadlineClock(run: (advance: (milliseconds: number) => void) => Promise<void>) {
    const schedule = globalThis.setTimeout;
    const cancel = globalThis.clearTimeout;
    const deadlines = new Map<ReturnType<typeof setTimeout>, {at: number; expire: () => void}>();
    let now = 0;
    // Keep discovery and data delivery on their normal asynchronous paths.
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (delay !== 90000) return schedule(callback, delay, ...args);
        const timer = schedule(() => {}, delay);
        deadlines.set(timer, {at: now + delay, expire: () => callback(...args)});
        return timer;
    }) as typeof setTimeout;
    globalThis.clearTimeout = (timer?: number | ReturnType<typeof setTimeout>) => {
        if (typeof timer === 'number' || timer === undefined) cancel(timer);
        else {
            deadlines.delete(timer);
            cancel(timer);
        }
    };
    try {
        await run(milliseconds => {
            now += milliseconds;
            for (const [timer, deadline] of deadlines) if (deadline.at <= now) {
                deadlines.delete(timer);
                cancel(timer);
                deadline.expire();
            }
        });
    } finally {
        for (const timer of deadlines.keys()) cancel(timer);
        globalThis.setTimeout = schedule;
        globalThis.clearTimeout = cancel;
    }
}

describe('PSP Game Sharing utility', () => {
    it('keeps waiting for a player and allows a slow transfer while chunks are arriving', async () => {
        await withSharingDeadlineClock(async advance => {
            const factory = testAdhoc();
            const active = new AbortController();
            const deadline = setTimeout(() => active.abort(), 2000);
            const program = new Uint8Array(32769);
            program.set([0x7f, 0x45, 0x4c, 0x46]);
            const game = {name: 'SLOW', title: 'Slow share', player: 'Host', data: program.buffer, limit: 1 as const};
            const discovered = findShare(factory, active.signal, game.title);
            const sending = sendSharedGame(factory, game, active.signal, async () => true);
            try {
                const listing = await discovered;
                advance(90001);
                assert.equal(await findShare(factory, active.signal, game.title), listing);
                let chunks = 0;
                const received = await receiveSharedGame(factory, listing, 'Player', active.signal,
                    async (_name, data) => data.byteLength === program.byteLength,
                    () => { if (++chunks <= 2) advance(45001); });
                assert.equal(received, true);
                assert.equal(await sending, true);
                assert.equal(chunks, 3);
            } finally {
                active.abort();
                clearTimeout(deadline);
            }
        });
    });

    it('ends a transfer when an approved peer stops acknowledging chunks', async () => {
        await withSharingDeadlineClock(async advance => {
            const transport = testAdhoc();
            const factory: AdhocFactory = endpoint => {
                const original = transport(endpoint);
                let accepted = false;
                return {...original, send(packet, mac) {
                    // Deliver the acceptance, then drop every acknowledgement from the guest.
                    if (endpoint.nickname === 'Player') {
                        if (accepted) return;
                        accepted = true;
                    }
                    original.send(packet, mac);
                }};
            };
            const active = new AbortController();
            const deadline = setTimeout(() => active.abort(), 2000);
            const program = new Uint8Array(32769);
            program.set([0x7f, 0x45, 0x4c, 0x46]);
            const game = {name: 'STALL', title: 'Stalled share', player: 'Host', data: program.buffer, limit: 1 as const};
            const discovered = findShare(factory, active.signal, game.title);
            const sending = sendSharedGame(factory, game, active.signal, async () => true);
            try {
                let receivedBytes = 0;
                const received = receiveSharedGame(factory, await discovered, 'Player', active.signal,
                    async () => { throw new Error('Incomplete transfer was loaded'); }, bytes => {
                        receivedBytes = bytes;
                        queueMicrotask(() => advance(90001));
                    });
                assert.equal(await received, false);
                assert.equal(await sending, false);
                assert.equal(active.signal.aborted, false);
                assert.equal(receivedBytes, 16384);
            } finally {
                active.abort();
                clearTimeout(deadline);
            }
        });
    });

    it('reports the final received byte while the guest is still loading', async () => {
        const factory = testAdhoc();
        const active = new AbortController();
        const deadline = setTimeout(() => active.abort(), 2000);
        const program = new Uint8Array(16385);
        program.set([0x7f, 0x45, 0x4c, 0x46]);
        const game = {name: 'BOOT', title: 'Loading share', player: 'Host', data: program.buffer, limit: 1 as const};
        const progress: number[] = [];
        const discovery = findShare(factory, active.signal, game.title);
        let senderFinished = false;
        const sending = sendSharedGame(factory, game, active.signal, async () => true, (_peer, bytes) => progress.push(bytes))
            .then(result => { senderFinished = true; return result; });
        let startLoading!: () => void;
        let finishLoading!: (loaded: boolean) => void;
        const loading = new Promise<void>(resolve => { startLoading = resolve; });
        const bootResult = new Promise<boolean>(resolve => { finishLoading = resolve; });
        try {
            const receiving = receiveSharedGame(factory, await discovery, 'Player', active.signal, async () => {
                startLoading();
                return bootResult;
            });
            await Promise.race([loading, receiving]);
            assert.equal(progress.join(), `0,16384,${program.length}`);
            assert.equal(senderFinished, false);

            finishLoading(false);
            assert.equal(await receiving, false);
            assert.equal(await sending, false);
            assert.equal(progress.join(), `0,16384,${program.length}`);
        } finally {
            finishLoading(false);
            active.abort();
            clearTimeout(deadline);
        }
    });

    it('discovers a sender and shares multiple chunks with four accepting peers', async () => {
        const factory = testAdhoc();
        const active = new AbortController();
        const limit = setTimeout(() => active.abort(), 2500);
        const program = Uint8Array.from({length: 60001}, (_, index) => index % 251);
        program.set([0x7f, 0x45, 0x4c, 0x46]);
        try {
            let deliveries = 0;
            const sent = new Map<string, number[]>();
            const progress = [16384, 32768, 49152, program.length];
            const game = {name: 'PSP', title: 'Share test', player: 'Host', data: program.buffer, limit: 4 as const, room: sharedRoom};
            const discovery = findShare(factory, active.signal, game.title);
            const sending = sendSharedGame(factory, game, active.signal, async () => true, (peer, bytes, total) => {
                assert.equal(total, program.length);
                const key = mac2string(peer.mac);
                const entries = sent.get(key) ?? [];
                entries.push(bytes);
                sent.set(key, entries);
            });
            const listing = await discovery;
            assert.equal(listing.gameSharing.player, game.player);
            const receiver = () => {
                const received: number[] = [];
                return receiveSharedGame(factory, listing, 'Player', active.signal, async (_name, data, launch) => {
                    const {room, host} = launch;
                    assert.equal(data.byteLength, program.length);
                    assert.ok(new Uint8Array(data).every((byte, index) => byte === program[index]));
                    assert.equal(host, undefined);
                    assert.equal(room?.product, sharedRoom.product);
                    assert.equal(room?.network.group, sharedRoom.network.group);
                    assert.equal(room?.network.bssid.join(), sharedRoom.network.bssid.join());
                    assert.equal(received.join(), progress.join());
                    deliveries++;
                    return true;
                }, (bytes, total) => {
                    assert.equal(total, program.length);
                    received.push(bytes);
                });
            };
            const receivers = Array.from({length: 4}, receiver);
            assert.equal(await sending, true);
            assert.equal((await Promise.all(receivers)).join(), 'true,true,true,true');
            assert.equal(deliveries, 4);
            assert.equal(sent.size, 4);
            for (const entries of sent.values()) assert.equal(entries.join(), [0, ...progress].join());

            const failedDiscovery = findShare(factory, active.signal, game.title);
            const failedSend = sendSharedGame(factory, {...game, limit: 1}, active.signal, async () => true);
            const failed = receiveSharedGame(factory, await failedDiscovery, 'Player', active.signal, async () => false);
            assert.equal(await failedSend, false);
            assert.equal(await failed, false);
        } finally {
            active.abort();
            clearTimeout(limit);
        }
    });

    it('selects one discovered host and does not deliver a program when the host declines', async () => {
        const factory = testAdhoc();
        const active = new AbortController();
        const limit = setTimeout(() => active.abort(), 2000);
        const game = {name: 'PSP', title: 'First game', player: 'First host', data: Uint8Array.of(0x7f, 0x45, 0x4c, 0x46).buffer,
            limit: 1 as const};
        let first = 0, second = 0, loads = 0;
        const firstHost = sendSharedGame(factory, game, active.signal, async () => { first++; return true; });
        const secondHost = sendSharedGame(factory, {...game, title: 'Second game', player: 'Second host'}, active.signal,
            async peer => { second++; assert.equal(peer.nickname, 'Guest'); return false; });
        try {
            const listing = await findShare(factory, active.signal, 'Second game');
            assert.equal(listing.gameSharing.player, 'Second host');
            assert.equal(await receiveSharedGame(factory, listing, 'Guest', active.signal,
                async () => { loads++; return true; }), false);
            assert.equal(first, 0);
            assert.equal(second, 1);
            assert.equal(loads, 0);
        } finally {
            active.abort();
            clearTimeout(limit);
            assert.equal(await firstHost, false);
            assert.equal(await secondHost, false);
        }
    });

    it('disconnects without loading when the receiver cancels during a transfer', async () => {
        const factory = testAdhoc();
        const active = new AbortController();
        const deadline = setTimeout(() => active.abort(), 2000);
        const receiver = new AbortController();
        const program = new Uint8Array(32768);
        program.set([0x7f, 0x45, 0x4c, 0x46]);
        const game = {name: 'PSP', title: 'Share test', player: 'Host', data: program.buffer, limit: 1 as const};
        const discovery = findShare(factory, active.signal, game.title);
        const acknowledged: number[] = [];
        const sending = sendSharedGame(factory, game, active.signal, async () => true, (_peer, bytes) => acknowledged.push(bytes));
        try {
            let loaded = false;
            let received = 0;
            const result = await receiveSharedGame(factory, await discovery, 'Player', receiver.signal,
                async () => { loaded = true; return true; }, bytes => {
                    received = bytes;
                    receiver.abort();
                });
            assert.equal(result, false);
            assert.equal(await sending, false);
            assert.equal(received, 16384);
            assert.equal(loaded, false);
            assert.equal(acknowledged.join(), '0');
        } finally {
            active.abort();
            receiver.abort();
            clearTimeout(deadline);
        }
    });

    it('pins the transfer group and uses the guest product for a separate multiplayer group', () => {
        const oldFactory = NetManager.adhocFactory;
        const network = new NetManager();
        network.gameSharingRoom = sharedRoom;
        const product = Uint8Array.from([0, 0, 0, 0, ...new TextEncoder().encode('ULES00469')]);
        const differentHost = {...sharedRoom.network, bssid: Uint8Array.of(2, 9, 8, 7, 6, 5)};
        const connections: {product: string; room: AdhocNetwork; create: boolean; byName: boolean}[] = [];
        NetManager.adhocFactory = endpoint => {
            return {
                scan(receive) {
                    receive(endpoint.product === sharedRoom.product ? [differentHost, sharedRoom.network, {...sharedRoom.network, mode: 1}] : []);
                    return () => {};
                },
                watch() { return () => {}; },
                join(room, create, byName) {
                    connections.push({product: endpoint.product, room, create, byName});
                },
                send() {},
                close() {},
            };
        };
        try {
            network.configureAdhoc(product, 'Guest', 1);
            const stopScan = network.scanAdhocNetworks(rooms => {
                assert.equal(rooms.length, 1);
                assert.equal(rooms[0], sharedRoom.network);
            });
            network.joinAdhocGroup('GameShar', undefined, true);
            assert.equal(connections[0]?.product, sharedRoom.product);
            assert.equal(connections[0]?.room, sharedRoom.network);
            assert.equal(connections[0]?.create, false);
            assert.equal(connections[0]?.byName, false);
            stopScan?.();
            network.leaveAdhocGroup();
            network.joinAdhocGroup('GameShar', undefined, false);
            assert.equal(connections[1]?.create, true);
            network.leaveAdhocGroup();

            const stopShareScan = network.scanAdhocNetworks(() => {});
            network.joinAdhocGroup('hbomSH', undefined, true);
            stopShareScan?.();
            assert.equal(connections[2]?.product, '00000000554c45533030343639');
            assert.equal(connections[2]?.room.group, 'hbomSH');
            assert.equal(connections[2]?.create, true);
            assert.equal(connections[2]?.byName, true);
        } finally {
            network.leaveAdhocGroup();
            NetManager.adhocFactory = oldFactory;
        }
    });

    it('discovers and joins a gameplay lobby that opened after Game Sharing', async () => {
        const oldFactory = NetManager.adhocFactory;
        NetManager.adhocFactory = testAdhoc();
        const host = new NetManager();
        const guest = new NetManager();
        const product = Uint8Array.from([0, 0, 0, 0, ...new TextEncoder().encode('NPJH50492')]);
        const transferProduct = Uint8Array.from(sharedRoom.product.match(/../g)!, byte => parseInt(byte, 16));
        const advertisements = new NetManager();
        advertisements.configureAdhoc(transferProduct, 'Unrelated host', 1);
        advertisements.joinAdhocGroup('GameShar', undefined, false);
        guest.gameSharingRoom = sharedRoom;
        guest.configureAdhoc(product, 'Guest', 1);
        let visible: AdhocNetwork[] = [];
        const stopScan = guest.scanAdhocNetworks(rooms => { visible = rooms; });
        try {
            host.configureAdhoc(product, 'Sharing host', 1);
            host.joinAdhocGroup('PUYO20TH', undefined, false);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(visible.map(room => room.group).join(), 'PUYO20TH');
            stopScan?.();
            assert.equal(guest.hasActiveRelay, false);
            // sceNetAdhocctlJoin reconstructs this record from guest RAM.
            const room = visible[0];
            guest.joinAdhocGroup(room.group, {...room, bssid: room.bssid.slice()}, false);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(host.adhocPeers[0]?.nickname, 'Guest');
            assert.equal(guest.adhocPeers[0]?.nickname, 'Sharing host');
        } finally {
            stopScan?.();
            guest.leaveAdhocGroup();
            host.leaveAdhocGroup();
            advertisements.leaveAdhocGroup();
            NetManager.adhocFactory = oldFactory;
        }
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`shares every chunk from the 84-byte upload callback on ${backend}`, async () => {
            const originalFactory = NetManager.gameSharingFactory;
            const factory = NetManager.gameSharingFactory = testAdhoc();
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.showSystemMessage = () => true;
            emulator.start();
            const {fileManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                let thread = threadManager.create('legacy game sharing', 0, 0x20, 0x2000);
                thread.start();
                let fixture = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                const {memory} = fixture;
                const utility = (nid: number, ...args: number[]) => fixture.call('sceUtility', nid, ...args);
                const params = 0x08830000, payloadAddress = params + 0x100, pathAddress = params + 0x200;
                const upload = params + 0x300, context = params + 0x400;
                const payload = Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4, 5, 6, 7, 8);
                const disc = new MemoryVfs();
                fileManager.mount('disc0', disc);
                await disc.writeAllAsync('/SHARE.BIN', payload.slice(0, 4).buffer);
                memory.getPointerU8Array(payloadAddress, 4).set(payload.subarray(0, 4));
                memory.getPointerStream(pathAddress, 0x40)!.writeStringz('disc0:/SHARE.BIN');
                const table = context + 0x40;
                memory.sw(context, table);
                memory.getPointerStream(table, 24)!.writeUInt32(payloadAddress).writeUInt32(4)
                    .writeUInt32(payloadAddress).writeUInt32(8).writeUInt32(0).writeUInt32(0);
                const instructions = [
                    0x8c880000, // lw t0, 0(a0)
                    0x8d090000, // lw t1, 0(t0)
                    0xaca90000, // sw t1, 0(a1)
                    0x8d090004, // lw t1, 4(t0)
                    0xacc90000, // sw t1, 0(a2)
                    0x25080008, // addiu t0, t0, 8
                    0xac880000, // sw t0, 0(a0)
                    0x03e00008, // jr ra
                    0x00001021, // addu v0, zero, zero
                ];
                instructions.forEach((word, index) => memory.sw(upload + index * 4, word));
                const request = memory.getPointerStream(params, 0x58)!;
                request.writeUInt32(0x54);
                request.sliceFrom(0x38).writeStringz('LEGACY');
                request.sliceFrom(0x44).writeUInt32(context).writeUInt32(upload).writeUInt32(0).writeUInt32(pathAddress);
                request.sliceFrom(0x54).writeUInt32(0xfeedface);

                const start = () => {
                    assert.equal(utility(0xC492F751, params), 0);
                    threadManager.clock.advanceMicroseconds(250000);
                };
                const requestChunk = () => {
                    utility(0x7853182D, 1);
                    for (let step = 0; thread.inCallback && step < 4; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.equal(thread.inCallback, false);
                    assert.equal(thread.state.V0, 0);
                };
                const end = (expected: number) => {
                    assert.equal(memory.lwu(params + 0x1c), expected);
                    assert.equal(memory.lwu(params + 0x4c), expected === 0 ? 1 : expected);
                    assert.equal(memory.lwu(params + 0x54), 0xfeedface);
                    assert.equal(utility(0x946963F3), 3);
                    assert.equal(utility(0xEFC6F80F), 0);
                    threadManager.clock.advanceMicroseconds(50000);
                };

                start();
                requestChunk();
                assert.equal(memory.lwu(context), table + 8);
                assert.equal(utility(0x946963F3), 2);
                emulator.context.symbolLookup = {getSymbolAt: () => null};
                const threadId = thread.id;
                await emulator.saveState();
                await emulator.loadState();
                thread = threadManager.threads.elements.find(candidate => candidate.id === threadId)!;
                fixture = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                memory.getPointerU8Array(payloadAddress, 8).set(payload.subarray(4));
                requestChunk();
                assert.equal(memory.lwu(context), table + 16);
                memory.memset(payloadAddress, 0, 8);
                requestChunk();
                assert.equal(utility(0x7853182D, 1), 0);
                const signal = AbortSignal.timeout(2000);
                const listing = await findShare(factory, signal, 'LEGACY');
                assert.equal(await receiveSharedGame(factory, listing, 'Receiver', signal, async (_name, data, launch) => {
                    assert.equal(new Uint8Array(data).join(), payload.join());
                    assert.equal(launch.host?.name, 'LEGACY');
                    assert.equal(launch.host?.mac.join(), emulator.context.netManager.mac.join());
                    return true;
                }), true);
                assert.equal(memory.lwu(context), table + 24);
                const deadline = performance.now() + 2000;
                while (utility(0x946963F3) === 2 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
                end(0);

                memory.sw(context, table);
                memory.sw(table, 0x1);
                start();
                requestChunk();
                assert.equal(memory.lwu(context), table + 8);
                end(SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
            } finally {
                emulator.stop();
                resume();
                NetManager.gameSharingFactory = originalFactory;
            }
        });

        it(`delivers a memory or file executable to an accepting receiver on ${backend}`, async () => {
            const originalFactory = NetManager.gameSharingFactory;
            const factory = NetManager.gameSharingFactory = testAdhoc();
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            const messages: string[] = [];
            emulator.showSystemMessage = message => { messages.push(message); return true; };
            emulator.start();
            const {fileManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            const receiver = new AbortController();
            try {
                const thread = threadManager.create('game sharing', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, emulator.context, thread.state);
                const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
                const status = () => utility(0x946963F3);
                const update = () => utility(0x7853182D, 1);
                const shutdown = () => utility(0xEFC6F80F);
                assert.equal(status(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(update(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(shutdown(), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                assert.equal(messages.length, 0);

                const address = 0x08830000, payloadAddress = address + 0x100, pathAddress = address + 0x200;
                const payload = Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4, 5, 6, 7, 8);
                const title = 'Shared demo';
                const sfo = new Uint8Array(Psf.encode({TITLE: {value: title}}));
                const dataOffset = 0x28 + sfo.byteLength;
                const pbp = new Uint8Array(dataOffset + payload.byteLength);
                const header = new DataView(pbp.buffer);
                header.setUint32(0, 0x50425000, true);
                header.setUint32(4, 0x10000, true);
                header.setUint32(8, 0x28, true);
                for (let offset = 12; offset < 36; offset += 4) header.setUint32(offset, dataOffset, true);
                header.setUint32(36, pbp.byteLength, true);
                pbp.set(sfo, 0x28);
                pbp.set(payload, dataOffset);
                const stick = new MemoryVfs();
                fileManager.mount('ms0', stick);
                await stick.writeAllAsync('/SHARE.PBP', pbp.buffer);
                memory.getPointerU8Array(payloadAddress, payload.length).set(payload);
                memory.getPointerStream(pathAddress, 0x40)!.writeStringz('ms0:/SHARE.PBP');
                const params = memory.getPointerStream(address, 0x6c)!;
                params.writeUInt32(0x64);
                params.sliceFrom(0x38).writeStringz('TESTPSP');
                params.sliceFrom(0x50).writeUInt32(pathAddress).writeUInt32(1).writeUInt32(2)
                    .writeUInt32(payloadAddress).writeUInt32(payload.length);
                params.sliceFrom(0x64).writeUInt32(0xfeedface);
                assert.equal(utility(0xC492F751, 0), SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                const begin = () => {
                    assert.equal(utility(0xC492F751, address), 0);
                    assert.equal(status(), 1);
                    assert.equal(shutdown(), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    threadManager.clock.advanceMicroseconds(250000);
                    assert.equal(status(), 2);
                };
                const end = async (result: number) => {
                    const deadline = performance.now() + 2000;
                    while (status() === 2 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
                    assert.equal(status(), 3);
                    assert.equal(memory.lwu(address + 0x1c), result);
                    assert.equal(memory.lwu(address + 0x4c), result === 0 ? 1 : result);
                    assert.equal(memory.lwu(address + 0x64), 0xfeedface);
                    assert.equal(shutdown(), 0);
                    assert.equal(status(), 4);
                    threadManager.clock.advanceMicroseconds(50000);
                    assert.equal(status(), 0);
                };
                for (const [type, advertisedTitle, expected] of [[2, 'TESTPSP', payload], [1, title, pbp]] as const) {
                    params.sliceFrom(0x58).writeUInt32(type);
                    let deliveries = 0;
                    let hostName: string | undefined, hostMac: string | undefined;
                    begin();
                    assert.equal(utility(0x0251B134, address), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    assert.equal(update(), 0);
                    assert.equal(update(), 0);
                    const listing = await findShare(factory, AbortSignal.timeout(2000), advertisedTitle);
                    assert.ok(messages[messages.length - 1].includes('Waiting for a Game Sharing request'));
                    const received = receiveSharedGame(factory, listing, 'Receiver', receiver.signal, async (name, data, launch) => {
                        assert.equal(name, 'TESTPSP');
                        assert.equal(status(), 2);
                        assert.equal(new Uint8Array(data).join(), expected.join());
                        hostName = launch.host?.name;
                        hostMac = launch.host && mac2string(launch.host.mac);
                        deliveries++;
                        return true;
                    });
                    const receiverDeadline = setTimeout(() => receiver.abort(), 2000);
                    try { assert.equal(await received, true); }
                    finally { clearTimeout(receiverDeadline); }
                    assert.equal(deliveries, 1);
                    assert.equal(hostName, 'TESTPSP');
                    assert.equal(hostMac, mac2string(emulator.context.netManager.mac));
                    await end(0);
                }

                params.sliceFrom(0x58).writeUInt32(2);
                memory.sw(payloadAddress, 0);
                begin();
                assert.equal(update(), 0);
                await end(SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN);
                begin();
                emulator.context.controller.data.buttons = 0x4000;
                assert.equal(update(), 0);
                await end(2);
            } finally {
                receiver.abort();
                emulator.stop();
                resume();
                NetManager.gameSharingFactory = originalFactory;
            }
        });
    }
});
