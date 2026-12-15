import {InetTcpEndpoint} from "./inet_tcp";

export const ptpPacketType = 'sceNetAdhocPtp';

export const enum PtpMessage {
    Open,
    Accept,
    Refuse,
    Data,
    Acknowledge,
    Read,
    Close,
}

interface PtpPacket {
    message: PtpMessage;
    session: number;
    data: Uint8Array;
    value: number;
}

const headerSize = 8;
const maxDataSize = 16 * 1024;

export function encodePtp(message: PtpMessage, session: number, payload: number | Uint8Array = 0) {
    const packet = new Uint8Array(headerSize + (typeof payload === 'number' ? 4 : payload.length));
    const view = new DataView(packet.buffer);
    view.setUint32(0, message, true);
    view.setUint32(4, session, true);
    if (typeof payload === 'number') view.setUint32(headerSize, payload, true);
    else packet.set(payload, headerSize);
    return packet;
}

export function decodePtp(bytes: Uint8Array): PtpPacket | undefined {
    if (bytes.length < headerSize) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const message = view.getUint32(0, true);
    if (message > PtpMessage.Close) return;
    const data = bytes.subarray(headerSize);
    if (message === PtpMessage.Data ? data.length > maxDataSize : data.length !== 4) return;
    return {
        message,
        session: view.getUint32(4, true),
        data,
        value: message === PtpMessage.Data ? data.length : view.getUint32(headerSize, true),
    };
}

export class RemotePtpConnection {
    readonly endpoint: InetTcpEndpoint;
    private readonly remote: InetTcpEndpoint;
    private readonly outgoing: Uint8Array[] = [];
    private receiveCredit: number;
    private unacknowledged = 0;
    private sendBuffered = 0;

    constructor(capacity: number, remoteCapacity: number, private send: (message: PtpMessage, payload: number | Uint8Array) => void) {
        this.endpoint = new InetTcpEndpoint(capacity, false);
        this.remote = new InetTcpEndpoint(remoteCapacity, false);
        this.endpoint.peer = this.remote;
        this.remote.peer = this.endpoint;
        this.receiveCredit = remoteCapacity;
    }

    get inFlight() { return this.sendBuffered; }
    get writableBytes() { return this.endpoint.capacity - this.sendBuffered; }

    write(data: Uint8Array) {
        if (!data.length) return;
        this.sendBuffered += data.length;
        this.outgoing.push(data);
        this.transmit();
    }

    private transmit() {
        while (this.receiveCredit > 0 && this.outgoing.length) {
            const data = this.outgoing[0];
            const size = Math.min(data.length, this.receiveCredit, maxDataSize);
            this.receiveCredit -= size;
            this.unacknowledged += size;
            this.send(PtpMessage.Data, data.subarray(0, size));
            if (size === data.length) this.outgoing.shift();
            else this.outgoing[0] = data.subarray(size);
        }
    }

    receive(data: Uint8Array) {
        if (data.length > this.remote.writableBytes) return;
        this.remote.write(data.slice().buffer);
        this.send(PtpMessage.Acknowledge, data.length);
    }

    acknowledge(size: number) {
        const acknowledged = Math.min(size, this.unacknowledged);
        this.unacknowledged -= acknowledged;
        this.sendBuffered -= acknowledged;
    }

    read(size: number) {
        if (size) this.send(PtpMessage.Read, size);
    }

    releaseRemoteBuffer(size: number) {
        this.receiveCredit = Math.min(this.remote.capacity, this.receiveCredit + size);
        this.transmit();
    }

    close() {
        this.unacknowledged = this.sendBuffered = 0;
        this.outgoing.length = 0;
        this.remote.close(false);
    }
}
