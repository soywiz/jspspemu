import {Emulator} from '../../src/emu/emulator';
import {NetManager, type AdhocEndpoint, type NetPacket} from '../../src/hle/manager/net';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP Ad Hoc sockets', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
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
