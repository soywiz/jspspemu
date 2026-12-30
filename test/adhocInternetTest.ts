import {assert, describe, it} from './@microtest';
import {serveAdhoc, workerAdhoc} from '../src/emu/adhoc_port';
import {NetManager, type AdhocEndpoint, type AdhocNetwork} from '../src/hle/manager/net';
import {frame, parseFrame} from '../src/html5/adhoc_channel';
import {Directory, readListing} from '../src/html5/adhoc_directory';

describe('Internet ad hoc', () => {
    const mac = Uint8Array.of(2, 1, 2, 3, 4, 5);
    const destination = new Uint8Array(6);
    const packet = {type: 'sceNetAdhocPdpSend', port: 65534, sourcePort: 1024, mac, payload: Uint8Array.of(0, 255, 17)};

    it('preserves binary payload, broadcast address, MAC and both ports', () => {
        const bytes = frame(packet, destination)!;
        const decoded = parseFrame(bytes)!;
        assert.equal(decoded.packet.type, packet.type);
        assert.equal(decoded.packet.mac.join(), mac.join());
        assert.equal(decoded.packet.port, packet.port);
        assert.equal(decoded.packet.sourcePort, packet.sourcePort);
        assert.equal(decoded.packet.payload.join(), packet.payload.join());
        assert.equal(decoded.destination.join(), destination.join());
    });

    it('rejects unknown frames, missing source ports and excessive lengths', () => {
        assert.ok(!frame({...packet, type: 'peers'}, destination));
        assert.ok(!frame({...packet, payload: new Uint8Array(65536)}, destination));
        assert.ok(!parseFrame(new ArrayBuffer(16)));
        assert.ok(!parseFrame(new ArrayBuffer(65536 + 17)));
        assert.ok(!parseFrame(frame({...packet, sourcePort: 0}, destination)!));
        const bytes = frame(packet, destination)!;
        new Uint8Array(bytes)[12] = 255;
        assert.ok(!parseFrame(bytes));
    });

    it('validates directory metadata before exposing PSP scan records', () => {
        const listing = {state: 'open', group: 'PSP', bssid: '02:aa:bb:cc:dd:ee', channel: 6, since: 20, byName: false};
        assert.equal(readListing(listing, 21)?.network.channel, 6);
        for (const change of [{group: 'bad/path'}, {group: 'TOOLONG00'}, {bssid: 'ff:ff:ff:ff:ff:ff'},
            {channel: 2}, {state: 'fake'}, {since: 23}, {byName: 1}, {mode: 9}]) {
            assert.ok(!readListing({...listing, ...change}, 21));
        }
    });

    it('isolates signed beacons by product, drops forged updates and expires abandoned hosts', () => {
        const original = {WebSocket: window.WebSocket, interval: window.setInterval, clear: window.clearInterval, now: Date.now};
        let now = 1000000;
        const ticks: (() => void)[] = [];
        const sockets: Socket[] = [];
        class Socket {
            static OPEN = 1;
            readyState = 1;
            bufferedAmount = 0;
            sent: string[] = [];
            onmessage?: (event: {data: string}) => void;
            constructor() { sockets.push(this); }
            send(value: string) { this.sent.push(value); }
            close() { this.readyState = 3; }
        }
        const directories: Directory[] = [];
        try {
            Date.now = () => now;
            window.WebSocket = Socket as unknown as typeof WebSocket;
            window.clearInterval = () => {};
            window.setInterval = ((fn: () => void) => ticks.push(fn)) as typeof window.setInterval;
            for (const product of ['aa', 'aa', 'bb']) {
                directories.push(new Directory(product, ['ws://test.invalid'], () => {}, () => {}));
            }
            const [host, client, other] = directories;
            const listing = {network: {group: 'TEST', bssid: mac, channel: 1}, since: 1000, byName: false};
            host.announce({...listing, state: 'open'});
            const event = JSON.parse(sockets[0].sent[0])[1];
            const deliver = (value: unknown) => {
                for (const socket of sockets) socket.onmessage?.({data: JSON.stringify(['EVENT', 'adhoc', value])});
            };
            deliver({...event, content: '{}'});
            assert.equal(client.entries.size, 0);
            deliver(event);
            assert.equal(client.entries.get(host.id)?.state, 'open');
            assert.equal(other.entries.size, 0);
            assert.equal(host.entries.size, 0);
            host.announce({...listing, state: 'closed'});
            deliver(JSON.parse(sockets[0].sent[1])[1]);
            deliver(event);
            assert.equal(client.entries.get(host.id)?.state, 'closed');
            now += 47000;
            ticks[1]();
            deliver(event);
            assert.equal(client.entries.size, 0);
        } finally {
            for (const directory of directories) directory.close();
            window.WebSocket = original.WebSocket;
            window.clearInterval = original.clear;
            window.setInterval = original.interval;
            Date.now = original.now;
        }
    });

    it('bridges ordered packets, ignores cancelled replies and releases the radio on worker termination', async () => {
        const {port1, port2} = new MessageChannel();
        const calls: string[] = [];
        const stop = serveAdhoc(port1, endpoint => ({
            scan(receive) { receive([]); return () => calls.push('cancel'); },
            watch: () => () => {},
            join(network) {
                calls.push(endpoint.product);
                endpoint.network(network);
                endpoint.peers([{mac, nickname: 'guest'}]);
            },
            send(value) { endpoint.packet(value); },
            close() { calls.push('closed'); },
        }));
        try {
            const connect = workerAdhoc(port2);
            let finish!: () => void;
            const done = new Promise<void>(resolve => finish = resolve);
            const endpoint: AdhocEndpoint = {
                product: '0102', nickname: 'host', mac,
                network: value => calls.push(value.group),
                peers: value => calls.push(value[0].nickname),
                packet: value => {
                    calls.push(value.payload.join());
                    if (value.payload[0] === 42) finish();
                },
            };
            const first = connect(endpoint);
            first.scan(() => calls.push('stale'))();
            first.close();
            const radio = connect(endpoint);
            const group = {group: 'TEST', bssid: mac, channel: 1};
            radio.join(group, true, false);
            radio.join(group, true, false);
            const ram = new Uint8Array(new SharedArrayBuffer(16));
            ram.set(packet.payload, 3);
            radio.send({...packet, payload: ram.subarray(3, 6)}, destination);
            ram[3] = 42;
            radio.send({...packet, payload: ram.subarray(3, 6)}, destination);
            await done;
            stop();
            assert.equal(calls.join('/'), 'cancel/closed/0102/TEST/guest/0,255,17/42,255,17/closed');
            assert.equal(ram.byteLength, 16);
        } finally {
            port2.close();
            stop();
        }
    });

    it('keeps scan subscriptions for two products open on one worker port', async () => {
        const {port1, port2} = new MessageChannel();
        const active = new Map<string, (entries: AdhocNetwork[]) => void>();
        const stop = serveAdhoc(port1, endpoint => ({
            scan(receive) {
                active.set(endpoint.product, receive);
                return () => { active.delete(endpoint.product); };
            },
            watch() { return () => {}; },
            join() {}, send() {}, close() {},
        }));
        const connect = workerAdhoc(port2);
        const endpoint = (product: string): AdhocEndpoint => ({product, mac, nickname: 'guest', network() {}, peers() {}, packet() {}});
        const sharing = connect(endpoint('transfer'));
        const game = connect(endpoint('game'));
        const wait = async (condition: () => boolean) => {
            const deadline = performance.now() + 1000;
            while (!condition() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
            assert.ok(condition());
        };
        try {
            let sharedGroup = '', gameGroup = '';
            sharing.scan(rooms => { sharedGroup = rooms[0].group; });
            game.scan(rooms => { gameGroup = rooms[0].group; });
            await wait(() => active.size === 2);
            active.get('transfer')!([{group: 'GameShar', bssid: mac, channel: 1}]);
            active.get('game')!([{group: 'PUYO20TH', bssid: destination, channel: 1}]);
            await wait(() => sharedGroup === 'GameShar' && gameGroup === 'PUYO20TH');
            sharing.close();
            await wait(() => active.size === 1 && active.has('game'));
            game.close();
            await wait(() => active.size === 0);
        } finally {
            port2.close();
            stop();
        }
    });

    it('defers transport startup to the guest beacon and cancels pending joins', () => {
        const manager = new NetManager();
        const calls: string[] = [];
        let beacon: (() => void) | undefined;
        const clock = {schedule: (_: number, callback: () => void) => {
            beacon = callback;
            return () => { beacon = undefined; };
        }} as Parameters<NetManager['waitForAdhocDiscovery']>[0];
        const original = NetManager.adhocFactory;
        try {
            NetManager.adhocFactory = endpoint => ({
                join: network => calls.push(endpoint.product + '/' + network.group),
                scan: () => () => calls.push('cancel'),
                watch: () => () => calls.push('stop'),
                send: () => calls.push('send'),
                close: () => calls.push('close'),
            });
            manager.configureAdhoc(Uint8Array.of(0, 255), 'name', 1);
            manager.scanAdhocNetworks(() => {})!();
            manager.waitForAdhocDiscovery(clock, 700000);
            manager.joinAdhocGroup('TEST', undefined, false);
            manager.leaveAdhocGroup();
            assert.ok(!beacon);
            manager.waitForAdhocDiscovery(clock, 700000);
            manager.joinAdhocGroup('TEST', undefined, false);
            manager.send(1, packet.type, mac, destination);
            assert.equal(calls.join(), 'cancel,close');
            beacon!();
            manager.pauseAdhocTransport();
            manager.send(1, packet.type, mac, destination);
            manager.leaveAdhocGroup();
            assert.equal(calls.join(), 'cancel,close,00ff/TEST,close');
            assert.ok(!manager.hasActiveRelay);
        } finally {
            NetManager.adhocFactory = original;
        }
    });
});
