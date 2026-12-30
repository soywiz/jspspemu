import {once} from 'node:events';
import {createServer} from 'node:http';
import {create as createMemory} from '../src/core/memory';
import {Emulator} from '../src/emu/emulator';
import {waitAsync} from '../src/global/async';
import {formatIPv4, type InetLanPacket} from '../src/hle/manager/inet_lan';
import {SceKernelErrors} from '../src/hle/SceKernelErrors';
import {assert, describe, it} from './@microtest';
import {syscallFixture} from './hle/syscallFixture';

const {WebSocket: RelaySocket} = require('ws');
const {connectToServer} = require('../utils/adhoc_server');
const gatewayType = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';

describe('PSP UPnP gateway discovery', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`finds an IGD advertised on the guest LAN and releases discovery on ${backend}`, async () => {
            const server = createServer();
            const relay = connectToServer(server);
            const client = new Emulator(createMemory());
            const host = new Emulator(createMemory());
            const consoles = [client, host];
            const resume: (() => void)[] = [];
            try {
                server.listen(0, '127.0.0.1');
                await once(server, 'listening');
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('Missing relay address');
                const endpoint = `127.0.0.1:${address.port}`;
                const waitFor = async (check: () => boolean) => {
                    for (let tick = 0; tick < 200; tick++) {
                        if (check()) return;
                        await waitAsync(2);
                        for (const {context} of consoles) {
                            const clock = context.threadManager.clock;
                            clock.advanceMicroseconds(500);
                            while (clock.runDue()) { }
                        }
                    }
                    assert.ok(check(), 'The UPnP exchange timed out');
                };
                const connect = async (emulator: Emulator) => {
                    const network = emulator.context.netManager;
                    Object.assign(network, {
                        openRelay: (params: URLSearchParams) =>
                            new RelaySocket(`ws://${endpoint}/adhoc?${params}`, 'adhoc', {origin: `http://${endpoint}`}),
                    });
                    network.joinInfrastructure(Uint8Array.of(2, 0, 0, 0, 0, 3), () => {});
                    await waitFor(() => !!network.lan?.lease);
                    return network.lan!;
                };
                for (const emulator of consoles) {
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    resume.push(emulator.context.threadManager.pauseForSnapshot());
                }
                const createGuest = (emu: Emulator) => {
                    const thread = emu.context.threadManager.create('UPnP guest', 0, 0x20, 0x2000);
                    return {thread, ...syscallFixture(backend === 'interpreter', emu.context, thread.state)};
                };
                const guest = createGuest(client), router = createGuest(host);
                const upnp = (nid: number, ...args: number[]) => guest.call('sceNetUpnp', nid, ...args);
                const inet = (nid: number, ...args: number[]) => router.call('sceNetInet', nid, ...args);
                const init = 0xE24220B5, start = 0x3432B2E5, info = 0x27045362, stop = 0x3E32ED9E, term = 0x540491EF;
                const base = 0x08830000, buffer = base + 64;
                const statuses = () => Array.from({length: 4}, (_, index) => guest.memory.lwu(base + 4 * index)).join(',');
                const available = () => client.context.memoryManager.userPartition.getTotalFreeMemory();
                const idle = available();
                assert.equal(upnp(start), SceKernelErrors.ERROR_NOT_INITIALIZED);
                assert.equal(upnp(init, 8192, 100), 0);
                assert.equal(available(), idle - 8192);
                assert.equal(upnp(init, 8192, 100), SceKernelErrors.ERROR_ALREADY);
                assert.equal(upnp(start), 0);
                assert.equal(upnp(info, base + 1), SceKernelErrors.ERROR_INVALID_POINTER);
                guest.memory.sw(base + 16, 0xA5A5A5A5);
                assert.equal(upnp(info, base), 0);
                assert.equal(statuses(), '0,0,0,0');

                assert.equal(guest.call('sceNetInet', 0x17943399), 0);
                assert.equal(inet(0x17943399), 0);
                const routerLan = await connect(host);
                const routerIp = routerLan.lease!.ip;
                const searches: InetLanPacket[] = [];
                routerLan.onPacket.add(packet => {
                    if (packet.protocol === 'udp' && packet.port === 1900) searches.push(packet);
                });
                const clientLan = await connect(client);
                router.memory.getPointerStream(base, 16)!.writeUInt8(16).writeUInt8(2).writeUInt16BE(8080).writeUInt32BE(routerIp);
                const listener = inet(0x8B7B220F, 2, 1, 0);
                assert.equal(inet(0x1A33F9AE, listener, base, 16), 0);
                assert.equal(inet(0xD10A1A7A, listener, 4), 0);
                const settle = async () => {
                    await waitFor(() => !router.thread.waitingPromise);
                    return router.thread.state.V0 >>> 0;
                };
                const advertise = (search: InetLanPacket, location: string) => {
                    const reply = `HTTP/1.1 200 OK\r\nST: ${gatewayType}\r\nLOCATION: ${location}\r\n\r\n`;
                    assert.ok(routerLan.send('udp', search.from, 1900, search.sourcePort, new TextEncoder().encode(reply)));
                };
                await waitFor(() => searches.length === 1);
                const search = searches[0];
                assert.equal(search.from, clientLan.lease!.ip);
                const request = new TextDecoder().decode(search.data);
                assert.ok(request.startsWith('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n'));
                assert.ok(request.includes(`\r\nST: ${gatewayType}\r\n`));
                advertise(search, 'http://127.0.0.1:8080/invalid.xml');
                advertise(search, `http://${formatIPv4(routerIp)}:8080/gateway.xml`);
                inet(0xDB094E1B, listener, 0, 0);
                const peer = await settle();
                assert.ok(peer > 0 && peer <= 255);
                let http = '';
                while (!http.includes('\r\n\r\n')) {
                    inet(0xCDA85C99, peer, buffer, 1024, 0);
                    const received = await settle();
                    assert.ok(received > 0 && received <= 1024);
                    http += router.memory.getPointerStream(buffer, received)!.readString(received);
                }
                assert.ok(http.startsWith('GET /gateway.xml HTTP/1.1\r\n'));
                assert.equal(upnp(info, base), 0);
                assert.equal(statuses(), '0,0,0,0');
                const xml = `<root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>${gatewayType}</deviceType>`
                    + '<deviceList><device><serviceList><service>'
                    + '<serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/control</controlURL>'
                    + '</service></serviceList></device></deviceList></device></root>';
                const response = `HTTP/1.1 200 OK\r\nContent-Length: ${xml.length}\r\nConnection: close\r\n\r\n${xml}`;
                router.memory.getPointerStream(buffer, response.length)!.writeString(response);
                assert.equal(inet(0x7AA671BC, peer, buffer, response.length, 0), response.length);
                assert.equal(inet(0x8D7284EA, peer), 0);
                await waitFor(() => upnp(info, base) === 0 && statuses() === '2,0,0,0');
                assert.equal(guest.memory.lwu(base + 16), 0xA5A5A5A5);

                assert.equal(upnp(stop), 0);
                assert.equal(upnp(start), 0);
                await waitFor(() => searches.length === 2);
                assert.equal(statuses(), '2,0,0,0');
                assert.equal(upnp(term), 0);
                advertise(searches[1], `http://${formatIPv4(routerIp)}:8080/late.xml`);
                assert.equal(upnp(info, base), SceKernelErrors.ERROR_NOT_INITIALIZED);
                assert.equal(upnp(init, 8192, 100), 0);
                assert.equal(upnp(start), 0);
                await waitFor(() => searches.length === 3);
                const clock = client.context.threadManager.clock;
                clock.advanceMicroseconds(2_000_000);
                while (clock.runDue()) { }
                assert.equal(upnp(info, base), 0);
                assert.equal(statuses(), '1,0,0,0');
                client.context.netManager.leaveInfrastructure();
                assert.equal(upnp(info, base), 0);
                assert.equal(statuses(), '0,0,0,0');
                assert.equal(upnp(term), 0);
                assert.equal(available(), idle);
            } finally {
                for (const release of resume) release();
                for (const emulator of consoles) emulator.stop();
                for (const socket of relay.clients) socket.terminate();
                relay.close();
                await new Promise<void>(resolve => server.close(() => resolve()));
            }
        });
    }
});
