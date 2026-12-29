import * as nodeCrypto from 'node:crypto';
import {Emulator} from '../../src/emu/emulator';
import {normalizeGameSharingCode, receiveSharedGame, sendSharedGame} from '../../src/emu/game_sharing';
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
    const hosts = new Map<string, AdhocNetwork>();
    const subscribers = new Map<AdhocEndpoint, (networks: AdhocNetwork[]) => void>();
    const joined = new Set<AdhocEndpoint>();
    const discover = (product: string) => {
        const host = hosts.get(product);
        for (const [peer, receive] of subscribers) if (peer.product === product) receive(host ? [host] : []);
    };
    const updatePeers = (product: string) => {
        for (const peer of joined) if (peer.product === product) {
            peer.peers(Array.from(joined).filter(other => other !== peer && other.product === product));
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
            joined.add(endpoint);
            if (create) hosts.set(endpoint.product, network);
            queueMicrotask(() => { discover(endpoint.product); updatePeers(endpoint.product); });
        },
        send(packet, mac) {
            const peer = Array.from(joined).find(candidate => candidate.product === endpoint.product &&
                mac2string(candidate.mac) === mac2string(mac));
            if (peer) queueMicrotask(() => { if (joined.has(peer)) peer.packet(packet); });
        },
        close() {
            joined.delete(endpoint);
            subscribers.delete(endpoint);
            if (hosts.get(endpoint.product)?.bssid === endpoint.mac) hosts.delete(endpoint.product);
            queueMicrotask(() => updatePeers(endpoint.product));
        },
    });
}

describe('PSP Game Sharing utility', () => {
    it('shares multiple chunks with four invited peers and propagates a receiver launch failure', async () => {
        const factory = testAdhoc();
        const code = '000011112222333344445555';
        const active = new AbortController();
        const limit = setTimeout(() => active.abort(), 2500);
        const program = Uint8Array.from({length: 60001}, (_, index) => index % 251);
        program.set([0x7f, 0x45, 0x4c, 0x46]);
        try {
            let deliveries = 0;
            const receiver = () => receiveSharedGame(factory, code, active.signal, async () => true,
                async (_name, data, room) => {
                    assert.equal(data.byteLength, program.length);
                    assert.ok(new Uint8Array(data).every((byte, index) => byte === program[index]));
                    assert.equal(room?.product, sharedRoom.product);
                    assert.equal(room?.network.group, sharedRoom.network.group);
                    assert.equal(room?.network.bssid.join(), sharedRoom.network.bssid.join());
                    deliveries++;
                    return true;
                });
            const receivers = Array.from({length: 4}, receiver);
            assert.equal(await sendSharedGame(factory, code, 'PSP', program.buffer, 4, active.signal, sharedRoom), true);
            assert.equal((await Promise.all(receivers)).join(), 'true,true,true,true');
            assert.equal(deliveries, 4);

            const failed = receiveSharedGame(factory, code, active.signal, async () => true, async () => false);
            assert.equal(await sendSharedGame(factory, code, 'PSP', program.buffer, 1, active.signal), false);
            assert.equal(await failed, false);
        } finally {
            active.abort();
            clearTimeout(limit);
        }
    });

    it('uses the sender’s product namespace and excludes other lobbies from the same Game Sharing group', () => {
        const oldFactory = NetManager.adhocFactory;
        const network = new NetManager();
        network.gameSharingRoom = sharedRoom;
        const product = Uint8Array.from([0, 0, 0, 0, ...new TextEncoder().encode('NPJH50492')]);
        const differentHost = {...sharedRoom.network, bssid: Uint8Array.of(2, 9, 8, 7, 6, 5)};
        let endpointProduct = '';
        const connections: {room: AdhocNetwork; create: boolean; byName: boolean}[] = [];
        NetManager.adhocFactory = endpoint => {
            endpointProduct = endpoint.product;
            return {
                scan(receive) {
                    receive([differentHost, sharedRoom.network, {...sharedRoom.network, mode: 1}]);
                    return () => {};
                },
                watch() { return () => {}; },
                join(room, create, byName) {
                    connections.push({room, create, byName});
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
            assert.equal(endpointProduct, sharedRoom.product);
            network.joinAdhocGroup('GameShar', undefined, true);
            assert.equal(connections[0]?.room, sharedRoom.network);
            assert.equal(connections[0]?.create, false);
            assert.equal(connections[0]?.byName, false);
            stopScan?.();
            network.leaveAdhocGroup();
            network.joinAdhocGroup('GameShar', undefined, false);
            assert.equal(connections[1]?.create, true);
        } finally {
            network.leaveAdhocGroup();
            NetManager.adhocFactory = oldFactory;
        }
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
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
                const stick = new MemoryVfs();
                fileManager.mount('ms0', stick);
                await stick.writeAllAsync('/SHARE.ELF', payload.buffer);
                memory.getPointerU8Array(payloadAddress, payload.length).set(payload);
                memory.getPointerStream(pathAddress, 0x40)!.writeStringz('ms0:/SHARE.ELF');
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
                    assert.equal(memory.lwu(address + 0x4c), result);
                    assert.equal(memory.lwu(address + 0x64), 0xfeedface);
                    assert.equal(shutdown(), 0);
                    assert.equal(status(), 4);
                    threadManager.clock.advanceMicroseconds(50000);
                    assert.equal(status(), 0);
                };
                for (const type of [2, 1]) {
                    params.sliceFrom(0x58).writeUInt32(type);
                    let deliveries = 0;
                    begin();
                    assert.equal(utility(0x0251B134, address), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                    assert.equal(update(), 0);
                    assert.equal(update(), 0);
                    const code = normalizeGameSharingCode(messages[messages.length - 1].split('\n\n')[1]);
                    assert.ok(code);
                    const received = receiveSharedGame(factory, code!, receiver.signal, async name => {
                        assert.equal(name, 'TESTPSP');
                        assert.equal(status(), 2);
                        return true;
                    }, async (name, data) => {
                        assert.equal(name, 'TESTPSP');
                        assert.equal(new Uint8Array(data).join(), payload.join());
                        deliveries++;
                        return true;
                    });
                    const receiverDeadline = setTimeout(() => receiver.abort(), 2000);
                    try { assert.equal(await received, true); }
                    finally { clearTimeout(receiverDeadline); }
                    assert.equal(deliveries, 1);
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
