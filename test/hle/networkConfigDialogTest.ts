import {Emulator} from '../../src/emu/emulator';
import {NetManager} from '../../src/hle/manager/net';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it, Object_definePropertyTemporarilly} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP network configuration dialog', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`connects through the normal ad hoc and infrastructure paths on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {config, netManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('network utility', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const utility = (nid: number, ...args: number[]) => call('sceUtility', nid, ...args);
                const waitForCall = async () => {
                    const waiting = thread.waitingPromise;
                    if (waiting) await new Promise<void>((resolve, reject) => waiting.thenFast(() => resolve(), reject));
                    return thread.state.V0 >>> 0;
                };
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };
                const params = 0x08830000, data = params + 128, product = data + 32, result = product + 32;
                const shutdown = () => {
                    assert.equal(utility(0xF88155F6), 0);
                    assert.equal(utility(0x6332AA39), 4);
                    advance(210000);
                    assert.equal(utility(0x6332AA39), 0);
                };

                assert.equal(utility(0x6332AA39), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
                memory.getPointerStream(product, 16)!.writeUInt32(0).writeStringz('NETTEST01');
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x2000, 0x30, product), 0);
                memory.getPointerStream(params, 4)!.writeUInt32(0x38);
                memory.getPointerStream(params + 0x30, 8)!.writeUInt32(4).writeUInt32(data);
                memory.getPointerStream(data, 8)!.writeString('HLETEST1');
                memory.sw(data + 8, 0);
                assert.equal(utility(0x4DB1E739, params), 0);
                assert.equal(utility(0x6332AA39), 1);
                assert.equal(utility(0xF88155F6), SceKernelErrors.ERROR_UTILITY_INVALID_STATUS);
                advance(210000);
                assert.equal(utility(0x91E70E35, 1), 0);
                assert.equal(utility(0x6332AA39), 2);
                advance(1200000);
                assert.equal(utility(0x91E70E35, 1), 0);
                assert.equal(utility(0x6332AA39), 3);
                assert.equal(memory.lwu(params + 0x1c), 0);
                assert.equal(netManager.adhocGroup, 'HLETEST1');
                assert.equal(call('sceNetAdhocctl', 0x75ECD386, result), 0);
                assert.equal(memory.lwu(result), 1);
                shutdown();
                assert.equal(call('sceNetAdhocctl', 0x9D689E13), 0);

                const advertised = {group: 'HLETEST1', channel: 6, bssid: Uint8Array.of(2, 1, 2, 3, 4, 6)};
                Object_definePropertyTemporarilly(NetManager, 'adhocFactory', {configurable: true, value: () => ({
                    scan: (receive: (networks: (typeof advertised)[]) => void) => { receive([advertised]); return () => {}; },
                    watch: () => () => {},
                    join: (network: typeof advertised, create: boolean) => {
                        assert.equal(network, advertised);
                        assert.equal(create, false);
                    },
                    send: () => {}, close: () => {},
                })}, () => {
                    assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x2000, 0x30, product), 0);
                    memory.sw(params + 0x30, 5);
                    assert.equal(utility(0x4DB1E739, params), 0);
                    advance(210000);
                    assert.equal(utility(0x91E70E35, 1), 0);
                    advance(2000);
                    assert.equal(netManager.adhocGroup, undefined);
                    advance(1010000);
                    assert.equal(utility(0x91E70E35, 1), 0);
                    assert.equal(utility(0x6332AA39), 2);
                    advance(1300000);
                    assert.equal(utility(0x91E70E35, 1), 0);
                    assert.equal(utility(0x6332AA39), 3);
                    assert.equal(netManager.adhocNetwork, advertised);
                    advance(750000);
                    shutdown();
                    assert.equal(call('sceNetAdhocctl', 0x9D689E13), 0);
                });

                assert.equal(call('sceNetApctl', 0xE2F91F9B, 0x2000, 0x30), 0);
                const bssid = Uint8Array.of(2, 1, 2, 3, 4, 5);
                config.wlanProfiles[4] = 'Local PSP lab';
                config.wlanAccessPoints = [{ssid: 'Local PSP lab', bssid, channel: 6, strength: 90, security: 0, localNetwork: true}];
                call('sceUtility_netparam_internal', 0x6D77B975, 4);
                assert.equal(await waitForCall(), 0);
                const sockets: Relay[] = [];
                class Relay {
                    onmessage?: (message: {data: string}) => void;
                    constructor(address: string) {
                        assert.equal(new URL(address).searchParams.get('lan'), '02:01:02:03:04:05');
                        sockets.push(this);
                    }
                    close() { }
                }
                Object_definePropertyTemporarilly(globalThis, 'location', {value: {host: 'fixture.invalid', protocol: 'http:'}, configurable: true}, () => {
                    Object_definePropertyTemporarilly(globalThis, 'WebSocket', {value: Relay, configurable: true}, () => {
                        memory.sw(params, 0x44);
                        memory.sw(params + 0x30, 3);
                        assert.equal(utility(0x4DB1E739, params), 0);
                        advance(210000);
                        assert.equal(utility(0x91E70E35, 1), 0);
                        advance(2600000);
                        assert.equal(sockets.length, 1);
                        assert.equal(utility(0x91E70E35, 1), 0);
                        assert.equal(utility(0x6332AA39), 2);
                        sockets[0].onmessage!({data: JSON.stringify({type: 'lease', ip: 0xc0000202, gateway: 0xc0000201, prefixLength: 24})});
                        advance(4200000);
                    });
                });

                call('sceUtility_netparam_internal', 0x6D77B975, 5);
                assert.equal(await waitForCall(), 0);
                utility(0x91E70E35, 1);
                assert.equal(await waitForCall(), 0);
                assert.equal(utility(0x6332AA39), 3);
                assert.equal(memory.lwu(params + 0x1c), 0);
                assert.equal(netManager.lan?.lease?.ip, 0xc0000202);
                assert.equal(utility(0x4FED24D8, result), 0);
                assert.equal(memory.lwu(result), 4);
                shutdown();

                memory.sw(params + 0x30, 1);
                assert.equal(utility(0x4DB1E739, params), 0);
                advance(210000);
                assert.equal(utility(0x91E70E35, 1), 0);
                assert.equal(memory.lwu(params + 0x1c), 0);
                assert.equal(sockets.length, 1);
                shutdown();
                assert.equal(call('sceNetApctl', 0xB3EDD0EC), 0);

                memory.sw(params + 0x30, 1);
                assert.equal(utility(0x4DB1E739, params), 0);
                advance(210000);
                assert.equal(utility(0x91E70E35, 1), 0);
                assert.equal(memory.lwu(params + 0x1c), SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED);
                shutdown();
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
