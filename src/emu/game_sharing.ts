import {mac2string} from '../global/utils';
import {readAdhocNetwork, type AdhocEndpoint, type AdhocFactory, type AdhocNetwork, type AdhocPeer,
    type AdhocTransport, type GameSharingRoom, type NetPacket} from '../hle/manager/net';

export const gameSharingMaxBytes = 32 * 1024 * 1024;
const port = 0x4017;
const chunkSize = 16 * 1024;
const group = 'SHARING';
const product = 'GameSharing-v2';
const transferIdleTimeout = 90000;
const enum Message { Offer, Accept, Chunk, Next, Receipt, Room, Declined, LegacyHost }

function transferDeadline(expire: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clear() {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
    }
    return {
        renew() {
            clear();
            timer = setTimeout(expire, transferIdleTimeout);
        },
        clear,
    };
}

export function sharedGameExtension(data: ArrayBuffer) {
    if (data.byteLength < 4) return;
    switch (new DataView(data).getUint32(0)) {
        case 0x00504250: return 'pbp';
        case 0x7f454c46: return 'elf';
        case 0x7e505350:
        case 0x7e534345: return 'prx';
    }
}

function displayName(value: string, limit: number, fallback: string) {
    return value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, limit).trimEnd() || fallback;
}

function sharingEndpoint(nickname = 'JSPspEmu'): AdhocEndpoint {
    const mac = crypto.getRandomValues(new Uint8Array(6));
    mac[0] = (mac[0] & 0xfc) | 2;
    return {product, mac, nickname: displayName(nickname, 32, 'JSPspEmu'), network() {}, peers() {}, packet() {}};
}

export type SharedGameListing = AdhocNetwork & {gameSharing: NonNullable<AdhocNetwork['gameSharing']>};

export interface SharedGameLaunch {
    // A standalone shared demo can boot before either console joins a gameplay room.
    room?: GameSharingRoom;
    legacyHost?: {mac: Uint8Array; name: string};
}

export function discoverSharedGames(factory: AdhocFactory, receive: (list: SharedGameListing[]) => void) {
    const transport = factory(sharingEndpoint());
    const stop = transport.scan(networks => receive(networks.filter((entry): entry is SharedGameListing =>
        entry.group === group && !entry.mode && !!entry.gameSharing)));
    return () => { stop(); transport.close(); };
}

function send(transport: AdhocTransport, mac: Uint8Array, peer: Uint8Array, payload: Uint8Array) {
    transport.send({type: 'sceNetAdhocPdpSend', port, sourcePort: port, mac, payload}, peer);
}

function readPacket(packet: NetPacket) {
    if (packet.type === 'sceNetAdhocPdpSend' && packet.port === port && packet.sourcePort === port) return packet.payload;
}

function roomPacket(room: GameSharingRoom) {
    const data = new TextEncoder().encode(JSON.stringify({product: room.product, ...room.network,
        bssid: mac2string(room.network.bssid)}));
    const packet = new Uint8Array(1 + data.length);
    packet[0] = Message.Room;
    packet.set(data, 1);
    return packet;
}

function readRoom(packet: Uint8Array): GameSharingRoom | undefined {
    if (packet.length > 128) return;
    try {
        const data = JSON.parse(new TextDecoder().decode(packet.subarray(1))) as {product?: unknown};
        const network = readAdhocNetwork(data);
        if (network && !network.mode && network.group.length > 0 && typeof data.product === 'string' && /^[a-f0-9]{26}$/.test(data.product)) {
            return {network, product: data.product};
        }
    } catch { /* An optional room from an incompatible peer is ignored. */ }
}

interface Recipient {
    offset: number;
    awaitingReply: boolean;
    receivedFinalChunk: boolean;
    done: boolean;
}

interface SharedGameOffer {
    name: string;
    title: string;
    player: string;
    data: ArrayBuffer;
    limit: 1 | 4;
    room?: GameSharingRoom;
    legacyHostMac?: Uint8Array;
}

export function sendSharedGame(factory: AdhocFactory, game: SharedGameOffer, signal: AbortSignal,
    approve: (peer: AdhocPeer, signal: AbortSignal) => Promise<boolean>,
    progress?: (peer: AdhocPeer, bytes: number, total: number) => void) {
    const {data, limit, room, legacyHostMac} = game;
    const name = new TextEncoder().encode(game.name);
    if (signal.aborted || !name.length || name.length > 8 || data.byteLength > gameSharingMaxBytes || !sharedGameExtension(data)) {
        return Promise.resolve(false);
    }
    return new Promise<boolean>(resolve => {
        const endpoint = sharingEndpoint(game.player);
        const transport = factory(endpoint);
        const listing = {title: displayName(game.title, 64, game.name), player: endpoint.nickname};
        const offer = new Uint8Array(5 + name.length);
        offer[0] = Message.Offer;
        new DataView(offer.buffer).setUint32(1, data.byteLength);
        offer.set(name, 5);
        const legacyHost = legacyHostMac?.length === 6 ? Uint8Array.of(Message.LegacyHost, ...legacyHostMac) : undefined;
        let peers = new Map<string, AdhocPeer>();
        const recipients = new Map<string, Recipient>();
        const requests = new Map<string, AbortController>();
        let approvals = Promise.resolve();
        let successes = 0;
        let accepting = true;
        let finished = false;
        let stopCollectionTimer: (() => void) | undefined;
        const abort = () => finish(false);
        // Keep the offer advertised while the game waits for someone to accept it.
        const deadline = transferDeadline(() => finish(successes > 0));
        function finish(success: boolean) {
            if (finished) return;
            finished = true;
            deadline.clear();
            stopCollectionTimer?.();
            signal.removeEventListener('abort', abort);
            for (const request of requests.values()) request.abort();
            transport.close();
            resolve(success);
        }
        function finishIfReady() {
            if ((!accepting || recipients.size === limit) && [...recipients.values()].every(peer => peer.done)) finish(successes > 0);
        }
        function chunk(recipient: Recipient, mac: Uint8Array) {
            recipient.awaitingReply = false;
            // Stay below the data channel's receive budget even on a zero-latency connection.
            setTimeout(() => {
                if (finished || recipient.done) return;
                const length = Math.min(chunkSize, data.byteLength - recipient.offset);
                const payload = new Uint8Array(1 + length);
                payload[0] = Message.Chunk;
                payload.set(new Uint8Array(data, recipient.offset, length), 1);
                recipient.offset += length;
                recipient.awaitingReply = true;
                send(transport, endpoint.mac, mac, payload);
            }, 8);
        }
        endpoint.peers = roster => {
            if (finished) return;
            const present = new Map(roster.map(peer => [mac2string(peer.mac), peer]));
            for (const [key, recipient] of recipients) if (!present.has(key)) recipient.done = true;
            for (const [key, request] of requests) if (!present.has(key)) {
                request.abort();
                requests.delete(key);
            }
            const previous = peers;
            peers = present;
            for (const peer of roster) {
                const key = mac2string(peer.mac);
                if (accepting && !previous.has(key)) send(transport, endpoint.mac, peer.mac, offer);
            }
            finishIfReady();
        };
        endpoint.packet = packet => {
            const payload = readPacket(packet);
            const key = mac2string(packet.mac);
            const peer = peers.get(key);
            if (finished || !payload || !peer) return;
            const recipient = recipients.get(key);
            if (payload[0] === Message.Accept && payload.length === 1 && !recipient && !requests.has(key)) {
                const request = new AbortController();
                requests.set(key, request);
                approvals = approvals.then(async () => {
                    if (request.signal.aborted) return;
                    const available = accepting && recipients.size < limit;
                    const allowed = available && await Promise.resolve().then(() => approve(peer, request.signal)).catch(() => false);
                    if (finished || request.signal.aborted) return;
                    if (!allowed || !accepting) {
                        send(transport, endpoint.mac, peer.mac, Uint8Array.of(Message.Declined));
                        return;
                    }
                    const transfer = {offset: 0, awaitingReply: false, receivedFinalChunk: false, done: false};
                    recipients.set(key, transfer);
                    deadline.renew();
                    progress?.(peer, 0, data.byteLength);
                    if (room) send(transport, endpoint.mac, peer.mac, roomPacket(room));
                    if (legacyHost) send(transport, endpoint.mac, peer.mac, legacyHost);
                    chunk(transfer, peer.mac);
                });
            } else if (recipient?.awaitingReply && !recipient.done) {
                if (payload[0] === Message.Next && payload.length === 1 && !recipient.receivedFinalChunk) {
                    recipient.receivedFinalChunk = recipient.offset === data.byteLength;
                    deadline.renew();
                    progress?.(peer, recipient.offset, data.byteLength);
                    if (!recipient.receivedFinalChunk) chunk(recipient, packet.mac);
                } else if (payload[0] === Message.Receipt && payload.length === 2 && recipient.offset === data.byteLength) {
                    recipient.done = true;
                    deadline.renew();
                    if (!recipient.receivedFinalChunk) progress?.(peer, data.byteLength, data.byteLength);
                    if (payload[1] === 1) successes++;
                    if (!stopCollectionTimer) {
                        const timer = setTimeout(() => {
                            accepting = false;
                            finishIfReady();
                        }, 8000);
                        stopCollectionTimer = () => clearTimeout(timer);
                    }
                    finishIfReady();
                }
            }
        };
        signal.addEventListener('abort', abort, {once: true});
        transport.join({group, bssid: endpoint.mac, channel: 1, gameSharing: listing}, true, false);
    });
}

export function receiveSharedGame(factory: AdhocFactory, network: SharedGameListing, nickname: string, signal: AbortSignal,
    load: (name: string, data: ArrayBuffer, launch: SharedGameLaunch) => Promise<boolean>,
    progress?: (bytes: number, total: number) => void) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
        const endpoint = sharingEndpoint(nickname);
        const transport = factory(endpoint);
        const host = network.bssid;
        let offer: {name: string; size: number} | undefined;
        let program: Uint8Array<ArrayBuffer> | undefined;
        let room: GameSharingRoom | undefined;
        let legacyHost: SharedGameLaunch['legacyHost'];
        let offset = 0;
        let connected = false;
        let loading = false;
        let finished = false;
        const abort = () => finish(false);
        const deadline = transferDeadline(() => finish(false));
        function finish(loaded: boolean) {
            if (finished) return;
            finished = true;
            deadline.clear();
            signal.removeEventListener('abort', abort);
            if (loading) {
                send(transport, endpoint.mac, host, Uint8Array.of(Message.Receipt, loaded ? 1 : 0));
                // Closing SCTP immediately can drop the queued receipt.
                setTimeout(() => transport.close(), 750);
            } else transport.close();
            resolve(loaded);
        }
        endpoint.peers = peers => {
            if (loading || finished) return;
            const hostAddress = mac2string(host);
            const present = peers.some(peer => mac2string(peer.mac) === hostAddress);
            if (!present && connected) finish(false);
            connected = present;
        };
        endpoint.packet = async packet => {
            const payload = readPacket(packet);
            if (!payload || mac2string(packet.mac) !== mac2string(host) || loading || finished) return;
            if (payload[0] === Message.Offer && payload.length >= 6 && payload.length <= 13 && !offer) {
                const size = new DataView(payload.buffer, payload.byteOffset + 1, 4).getUint32(0);
                if (size < 4 || size > gameSharingMaxBytes) return finish(false);
                const name = new TextDecoder().decode(payload.subarray(5));
                offer = {size, name};
                program = new Uint8Array(size);
                deadline.renew();
                send(transport, endpoint.mac, host, Uint8Array.of(Message.Accept));
            } else if (payload[0] === Message.Declined && payload.length === 1) {
                finish(false);
            } else if (payload[0] === Message.Room && program && offset === 0) {
                room = readRoom(payload);
            } else if (payload[0] === Message.LegacyHost && offer && offset === 0 && !legacyHost && payload.length === 7) {
                const mac = payload.slice(1);
                if (!(mac[0] & 1) && mac.some(byte => byte !== 0) && /^[\x20-\x7e]{1,8}$/.test(offer.name)) {
                    legacyHost = {mac, name: offer.name};
                }
            } else if (payload[0] === Message.Chunk && program && offer) {
                const length = Math.min(chunkSize, program.length - offset);
                if (payload.length !== length + 1) return finish(false);
                program.set(payload.subarray(1), offset);
                offset += length;
                deadline.renew();
                progress?.(offset, program.length);
                if (finished) return;
                // Acknowledge the final chunk before waiting for the guest to boot.
                send(transport, endpoint.mac, host, Uint8Array.of(Message.Next));
                if (offset === program.length) {
                    loading = true;
                    const data = program.buffer;
                    finish(!!sharedGameExtension(data) && await load(offer.name, data, {room, legacyHost}).catch(() => false));
                }
            }
        };
        signal.addEventListener('abort', abort, {once: true});
        deadline.renew();
        transport.join(network, false, false);
    });
}
