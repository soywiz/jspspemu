import {Stream} from '../../global/stream';
import {Signal1} from '../../global/utils';

export interface InetLanLease {
    ip: number;
    mask: number;
    gateway: number;
}

export interface InetLanPacket {
    protocol: 'tcp' | 'udp';
    from: number;
    port: number;
    sourcePort: number;
    data: Uint8Array;
}

export const inetBroadcast = 0xffffffff;
export const ssdpMulticast = 0xeffffffa;
export const ssdpPort = 1900;

export function isIPv4(value: number) {
    return Number.isInteger(value) && (value >>> 0) === value;
}

function isPort(value: number) {
    return Number.isInteger(value) && value > 0 && value <= 65535;
}

export function formatIPv4(ip: number) {
    return [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.');
}

export class InetLan {
    lease?: InetLanLease;
    readonly onPacket = new Signal1<InetLanPacket>();
    readonly onDeparture = new Signal1<number>();
    private nextLookup = 1;
    private readonly lookups = new Map<number, (result?: string | null) => void>();

    constructor(private readonly socket: WebSocket, private readonly onLease: (lease?: InetLanLease) => void,
                private readonly shouldDropPacket?: () => boolean) {
        socket.onmessage = ({data}) => this.receive(data);
        socket.onclose = () => {
            this.lease = undefined;
            onLease();
        };
    }

    private receive(data: string) {
        let message;
        try {
            message = JSON.parse(data);
        } catch {
            return;
        }
        if (!message) return;
        if (message.type === 'lease' && !this.lease && isIPv4(message.ip) && isIPv4(message.gateway) &&
            Number.isInteger(message.prefixLength) && message.prefixLength >= 1 && message.prefixLength <= 30) {
            this.lease = {ip: message.ip, mask: (inetBroadcast << (32 - message.prefixLength)) >>> 0, gateway: message.gateway};
            this.onLease(this.lease);
        }
        if (message.type === 'departure' && this.isOnNetwork(message.ip)) this.onDeparture.dispatch(message.ip);
        if (message.type === 'dns' && (typeof message.result === 'string' || message.result === null)) {
            const done = this.lookups.get(message.id);
            this.lookups.delete(message.id);
            done?.(message.result);
        }
        if (message.type !== 'inet' || !this.isOnNetwork(message.from) || !isPort(message.port) || !isPort(message.sourcePort) ||
            (message.protocol !== 'tcp' && message.protocol !== 'udp') || typeof message.data !== 'string') return;
        if (this.shouldDropPacket?.()) return;
        this.onPacket.dispatch({protocol: message.protocol, from: message.from, port: message.port, sourcePort: message.sourcePort,
            data: Stream.fromBase64(message.data).toUInt8Array()});
    }

    isOnNetwork(ip: number) {
        const {lease} = this;
        return !!lease && isIPv4(ip) && (ip & lease.mask) === (lease.ip & lease.mask);
    }

    isBroadcast(ip: number) {
        const {lease} = this;
        return ip === inetBroadcast || (!!lease && ip === ((lease.ip | ~lease.mask) >>> 0));
    }

    send(protocol: InetLanPacket['protocol'], to: number, sourcePort: number, port: number, data: Uint8Array) {
        const discovery = to === ssdpMulticast && port === ssdpPort;
        if (!this.lease || this.socket.readyState !== WebSocket.OPEN ||
            (!this.isOnNetwork(to) && !(protocol === 'udp' && (this.isBroadcast(to) || discovery)))) return false;
        if (this.shouldDropPacket?.()) return true; // An accepted packet can still be lost on the radio.
        this.socket.send(JSON.stringify({type: 'inet', protocol, to, sourcePort, port, data: Stream.fromUint8Array(data).toBase64()}));
        return true;
    }

    lookup(name: string, reverse: boolean, done: (result?: string | null) => void) {
        const id = this.nextLookup++;
        this.lookups.set(id, done);
        this.socket.send(JSON.stringify({type: 'dns', id, name, reverse}));
        return () => { this.lookups.delete(id); };
    }

    close() {
        this.lease = undefined;
        for (const done of this.lookups.values()) done();
        this.lookups.clear();
        this.socket.onclose = this.socket.onmessage = null;
        this.socket.close();
    }
}
