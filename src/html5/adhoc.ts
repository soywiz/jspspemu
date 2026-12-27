import {mac2string, string2mac} from '../global/utils';
import type {AdhocEndpoint, AdhocNetwork, AdhocPeer, AdhocTransport, NetPacket} from '../hle/manager/net';
import {Directory, type Listing} from './adhoc_directory';
import {Channel, frame, parseFrame} from './adhoc_channel';

const defaults = {
    relays: ['wss://relay.damus.io', 'wss://nos.lol'],
    iceServers: [{urls: 'stun:stun.l.google.com:19302'}] as RTCIceServer[],
};
const maxGuests = 15;
const seconds = () => Math.floor(Date.now() / 1000);

interface Member {
    address: string;
    nickname: string;
}
interface Link {
    channel: Channel;
    member?: Member;
}

function validMember(value: Member) {
    return value && typeof value.address === 'string' && /^[a-f0-9][02468ace](:[a-f0-9]{2}){5}$/.test(value.address) &&
        value.address !== '00:00:00:00:00:00' && typeof value.nickname === 'string' && value.nickname.length <= 127;
}

function room(network: AdhocNetwork) {
    return [network.group, network.mode || 0, network.channel, mac2string(network.bssid)].join('/');
}

// The creator owns the BSSID and routes guest-to-guest frames. A scan
// opens only a directory subscription, never a peer connection.
export class InternetAdhoc implements AdhocTransport {
    private directory: Directory;
    private readonly self: Member;
    private readonly links = new Map<string, Link>();
    private roster: Member[] = [];
    private scanResult?: (networks: AdhocNetwork[]) => void;
    private watcher?: {group: string, available: (host: boolean) => void};
    private listing?: Listing;
    private target?: AdhocNetwork;
    private host?: string;
    private suspended = false;
    private retryAt = 0;
    private named = false;
    private readonly attempts: number[] = [];

    constructor(private endpoint: AdhocEndpoint, private config = defaults) {
        this.self = {address: mac2string(endpoint.mac), nickname: endpoint.nickname.slice(0, 127)};
        this.directory = this.open();
        window.addEventListener('pagehide', this.suspend);
        window.addEventListener('pageshow', this.resume);
        document.addEventListener('freeze', this.suspend);
        document.addEventListener('resume', this.resume);
    }

    private open() {
        return new Directory(this.endpoint.product, this.config.relays, () => this.update(),
            (id, content) => this.receiveSignal(id, content));
    }

    scan(receive: (networks: AdhocNetwork[]) => void) {
        this.scanResult = receive;
        this.update();
        return () => { this.scanResult = undefined; };
    }

    watch(group: string, available: (host: boolean) => void) {
        this.watcher = {group, available};
        this.advertise({group, bssid: this.endpoint.mac, channel: 1}, 'watch');
        this.update();
        return () => {
            this.watcher = undefined;
            if (this.listing?.state === 'watch') this.withdraw();
        };
    }

    private advertise(network: AdhocNetwork, state: Listing['state']) {
        this.listing = {network, state, since: seconds(), byName: this.named};
        this.directory.announce(this.listing);
    }

    private withdraw() {
        if (this.listing) this.directory.announce({...this.listing, state: 'closed'});
        this.listing = undefined;
    }

    join(network: AdhocNetwork, create: boolean, byName: boolean) {
        if (this.target) return;
        this.target = network;
        this.named = create && byName;
        if (create || (network.mode && mac2string(network.bssid) === this.self.address)) {
            this.advertise(network, 'open');
        } else this.withdraw();
        this.update();
    }

    private update() {
        if (this.suspended) return;
        const entries = [...this.directory.entries];
        const open = entries.filter(([, entry]) => entry.state === 'open');
        this.scanResult?.(open.map(([, entry]) => entry.network).filter(network => network.group));
        const watch = this.watcher;
        if (watch && !this.target) {
            const matches = entries.filter(([, entry]) => entry.network.group === watch.group && !entry.network.mode);
            const waiting = matches.filter(([, entry]) => entry.state === 'watch');
            if (matches.some(([, entry]) => entry.state === 'open')) watch.available(false);
            else if (waiting.length) watch.available(waiting.every(([id]) => id > this.directory.id));
        }
        const target = this.target;
        if (!target || this.links.size || this.retryAt > Date.now()) return;
        // Simultaneous Connect(name) calls converge on the oldest host,
        // breaking ties by signing key. Explicit Create never merges rooms.
        const local = this.listing;
        if (local && !this.named) return;
        const match = open.sort(([a, x], [b, y]) => x.since - y.since || a.localeCompare(b))
            .find(([id, entry]) => local ?
                entry.network.group === target.group && !entry.network.mode &&
                (!entry.byName || entry.since < local.since || (entry.since === local.since && id < this.directory.id)) :
                room(entry.network) === room(target));
        if (!match) return;
        const [id, entry] = match;
        this.withdraw();
        this.host = id;
        this.target = entry.network;
        this.endpoint.network(entry.network);
        this.link(id, crypto.randomUUID()).negotiate('start');
    }

    private receiveSignal(id: string, content: string) {
        const {key, nonce, sdp, offer} = JSON.parse(content);
        if (!this.target || key !== room(this.target) || typeof nonce !== 'string' || nonce.length !== 36 ||
            typeof sdp !== 'string' || sdp.length > 12000 || !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp)) return;
        const link = this.links.get(id);
        if (offer === true && this.listing?.state === 'open' && !link && this.links.size < maxGuests) {
            const now = performance.now();
            while (this.attempts.length && this.attempts[0] < now - 10000) this.attempts.shift();
            if (this.attempts.length >= 2 * maxGuests) return;
            this.attempts.push(now);
            this.link(id, nonce).negotiate('offer', sdp);
        } else if (offer === false && id === this.host && link?.channel.nonce === nonce) {
            link.channel.negotiate('answer', sdp);
        }
    }

    private link(id: string, nonce: string) {
        const offer = !!this.host;
        const key = room(this.target!);
        const channel = new Channel(this.config.iceServers, nonce,
            sdp => this.directory.send(id, JSON.stringify({key, nonce, sdp, offer})),
            () => {
                if (offer) channel.send(JSON.stringify(this.self));
            },
            data => {
                if (typeof data === 'string') {
                    try { this.membership(id, JSON.parse(data)); }
                    catch { channel.close(); }
                } else this.route(data, id);
            },
            () => {
                const joined = this.links.get(id)?.member;
                this.links.delete(id);
                if (this.suspended) return;
                if (offer) {
                    this.retryAt = Date.now() + 5000;
                    this.setRoster([]);
                } else if (joined) this.broadcastRoster();
            });
        this.links.set(id, {channel});
        return channel;
    }

    private membership(id: string, data: Member | Member[]) {
        const link = this.links.get(id)!;
        if (this.host) {
            if (!Array.isArray(data) || !data.length || data.length > maxGuests || !data.every(validMember) ||
                new Set([this.self.address, ...data.map(peer => peer.address)]).size !== data.length + 1 ||
                (this.target?.mode && data[0].address !== mac2string(this.target.bssid))) return link.channel.close();
            if (link.member && link.member.address !== data[0].address) return link.channel.close();
            link.member = data[0];
            link.channel.confirmed();
            this.setRoster(data);
        } else {
            if (link.member || Array.isArray(data) || !validMember(data) || data.address === this.self.address ||
                this.roster.some(member => member.address === data.address)) return link.channel.close();
            link.channel.confirmed();
            link.member = data;
            this.broadcastRoster();
        }
    }

    private broadcastRoster() {
        const members = [...this.links.values()].flatMap(link => link.member ? [link.member] : []);
        for (const [id, {channel, member}] of this.links) {
            if (!member) continue;
            channel.send(JSON.stringify([this.self, ...members.filter(other => other !== member)]));
            // Backpressure can close the link synchronously. Its departure
            // already published a newer roster, which must not be overwritten.
            if (!this.links.has(id)) return;
        }
        if (this.listing) {
            const state = members.length === maxGuests ? 'full' : 'open';
            if (state !== this.listing.state) this.directory.announce(this.listing = {...this.listing, state});
        }
        this.setRoster(members);
    }

    private setRoster(members: Member[]) {
        this.roster = members;
        this.endpoint.peers(members.map(({address, nickname}): AdhocPeer => ({mac: string2mac(address), nickname})));
    }

    private route(buffer: ArrayBuffer, from?: string) {
        const decoded = parseFrame(buffer);
        if (!decoded) return;
        const {packet, destination} = decoded;
        const sender = mac2string(packet.mac), to = mac2string(destination);
        const broadcast = !destination.some(Boolean);
        if (from) {
            if (this.host ? !this.roster.some(peer => peer.address === sender) :
                this.links.get(from)?.member?.address !== sender) return;
            if (broadcast || to === this.self.address) {
                // A guest may retain the received bytes. Forward the original
                // frame unchanged even when a listener mutates its payload.
                if (!this.host && broadcast) packet.payload = packet.payload.slice();
                this.endpoint.packet(packet);
            }
        }
        if (this.host) {
            if (!from && (broadcast || this.roster.some(peer => peer.address === to))) this.links.get(this.host)?.channel.send(buffer);
        } else {
            for (const [id, {member, channel}] of this.links) {
                if (id !== from && member && (broadcast || member.address === to)) channel.send(buffer);
            }
        }
    }

    send(packet: NetPacket, destination: Uint8Array) {
        const buffer = frame(packet, destination);
        if (buffer) this.route(buffer);
    }

    private suspend = () => {
        if (this.suspended) return;
        this.suspended = true;
        if (this.listing) this.directory.announce({...this.listing, state: 'closed'});
        this.directory.close();
        for (const link of this.links.values()) link.channel.close();
        if (this.roster.length) this.setRoster([]);
    };

    private resume = () => {
        if (!this.suspended) return;
        this.suspended = false;
        this.directory = this.open();
        if (this.listing) this.advertise(this.listing.network, this.listing.state === 'watch' ? 'watch' : 'open');
    };

    close() {
        window.removeEventListener('pagehide', this.suspend);
        window.removeEventListener('pageshow', this.resume);
        document.removeEventListener('freeze', this.suspend);
        document.removeEventListener('resume', this.resume);
        this.suspend();
    }
}
