import {finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event} from 'nostr-tools/pure';
import {v2} from 'nostr-tools/nip44';
import {readAdhocNetwork, type AdhocNetwork} from '../hle/manager/net';
import {mac2string} from '../global/utils';

const presence = 30078, signal = 24173;
const lifetime = 45;
const now = () => Math.floor(Date.now() / 1000);

export interface Listing {
    network: AdhocNetwork;
    state: 'open' | 'full' | 'watch' | 'closed';
    since: number;
    byName: boolean;
}

export function readListing(data: unknown, timestamp: number): Listing | undefined {
    const network = readAdhocNetwork(data);
    if (!network || network.bssid[0] & 1 || !network.bssid.some(Boolean)) return;
    const {mode} = data as AdhocNetwork;
    if (mode !== undefined && mode !== 0 && mode !== 1) return;
    const {state, since, byName} = data as Listing;
    if (!['open', 'full', 'watch', 'closed'].includes(state) || typeof byName !== 'boolean' ||
        !Number.isSafeInteger(since) || since < 0 || since > timestamp) return;
    return {network, state, since, byName};
}

// One short-lived signing identity per radio session. Only product beacons
// are public. SDP (including ICE candidates) is addressed and encrypted.
export class Directory {
    private readonly key = generateSecretKey();
    readonly id = getPublicKey(this.key);
    private readonly topic: string;
    readonly entries = new Map<string, Listing & {timestamp: number}>();
    private readonly sockets = new Set<WebSocket>();
    private readonly retries = new Set<number>();
    private readonly seen = new Map<string, number>();
    private beacon?: Event;
    private budget = 64;
    private readonly timer: number;
    private closed = false;
    private sequence = 0;

    constructor(product: string, relays: string[], private changed: () => void,
                private received: (id: string, content: string) => void) {
        this.topic = 'jspspemu-v1-' + product;
        for (const url of relays) this.connect(url);
        this.timer = window.setInterval(() => {
            this.budget = 64;
            for (const [id, time] of this.seen) if (time < now() - lifetime) this.seen.delete(id);
            for (const [id, entry] of this.entries) if (entry.timestamp < now() - lifetime) this.entries.delete(id);
            if (this.beacon && this.beacon.created_at <= now() - 20) this.publish(presence, this.beacon.content);
            this.changed();
        }, 1000);
    }

    private connect(url: string) {
        const socket = new WebSocket(url);
        this.sockets.add(socket);
        socket.onopen = () => {
            socket.send(JSON.stringify(['REQ', 'adhoc',
                {kinds: [presence], '#t': [this.topic], since: now() - lifetime, limit: 64},
                {kinds: [signal], '#p': [this.id], '#t': [this.topic], limit: 0}]));
            if (this.beacon) this.write(socket, this.beacon);
            this.changed();
        };
        socket.onmessage = ({data}) => {
            if (typeof data !== 'string' || data.length > 24000 || this.budget <= 0) return;
            try {
                const [type, sub, event] = JSON.parse(data);
                if (type === 'EVENT' && sub === 'adhoc') this.accept(event);
                if (type === 'CLOSED' || (type === 'OK' && event === false)) console.warn('Adhoc relay rejected request', url);
            } catch { /* malformed relay message */ }
        };
        socket.onclose = () => {
            this.sockets.delete(socket);
            if (this.closed) return;
            const retry = window.setTimeout(() => {
                this.retries.delete(retry);
                this.connect(url);
            }, 10000 + Math.random() * 5000);
            this.retries.add(retry);
        };
    }

    private accept(event: Event) {
        const {id, pubkey, created_at: timestamp, kind, tags, content} = event;
        if (pubkey === this.id || this.seen.has(id) || !Number.isSafeInteger(timestamp) ||
            timestamp < now() - lifetime || timestamp > now() + 10 || tags.length > 8 ||
            !tags.some(([k, v]) => k === 't' && v === this.topic)) return;
        if (kind === presence) {
            if (content.length > 512 || (this.entries.get(pubkey)?.timestamp ?? 0) >= timestamp) return;
        } else if (kind !== signal || !tags.some(([k, v]) => k === 'p' && v === this.id)) return;
        this.budget--;
        if (!verifyEvent(event) || this.seen.size >= 512) return;
        this.seen.set(id, timestamp);
        if (kind === signal) {
            this.received(pubkey, v2.decrypt(content, v2.utils.getConversationKey(this.key, pubkey)));
        } else {
            const listing = readListing(JSON.parse(content), timestamp);
            if (!listing || (!this.entries.has(pubkey) && this.entries.size >= 64)) return;
            this.entries.set(pubkey, {...listing, timestamp});
            this.changed();
        }
    }

    announce(listing: Listing) {
        const {network, state, since, byName} = listing;
        this.publish(presence, JSON.stringify({...network, bssid: mac2string(network.bssid), state, since, byName}));
        if (state === 'closed') this.beacon = undefined;
    }

    send(id: string, content: string) {
        this.publish(signal, v2.encrypt(content, v2.utils.getConversationKey(this.key, id)), id);
    }

    private publish(kind: number, content: string, peer?: string) {
        const timestamp = peer ? now() : Math.max(now(), this.sequence + 1);
        const tags = [['t', this.topic], ['expiration', String(timestamp + lifetime)]];
        tags.push(peer ? ['p', peer] : ['d', this.topic]);
        const event = finalizeEvent({kind, tags, content, created_at: timestamp}, this.key);
        if (!peer) {
            this.sequence = timestamp;
            this.beacon = event;
        }
        for (const socket of this.sockets) this.write(socket, event);
    }

    private write(socket: WebSocket, event: Event) {
        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 65536) socket.send(JSON.stringify(['EVENT', event]));
    }

    close() {
        this.closed = true;
        window.clearInterval(this.timer);
        for (const timer of this.retries) window.clearTimeout(timer);
        for (const socket of this.sockets) {
            socket.onmessage = socket.onopen = null;
            socket.close();
        }
    }
}
