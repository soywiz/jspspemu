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
    // Mirror the peer's receive queue so writes stop when the PSP socket on the other side is full.
    private readonly remote: InetTcpEndpoint;
    inFlight = 0;

    constructor(capacity: number, remoteCapacity: number, private send: (message: PtpMessage, payload: number | Uint8Array) => void) {
        this.endpoint = new InetTcpEndpoint(capacity, false);
        this.remote = new InetTcpEndpoint(remoteCapacity, false);
        this.endpoint.peer = this.remote;
        this.remote.peer = this.endpoint;
    }

    write(data: Uint8Array<ArrayBuffer>) {
        this.endpoint.write(data.buffer);
        this.inFlight += data.length;
        for (let offset = 0; offset < data.length; offset += maxDataSize) {
            this.send(PtpMessage.Data, data.subarray(offset, offset + maxDataSize));
        }
    }

    receive(data: Uint8Array) {
        if (data.length > this.remote.writableBytes) return;
        this.remote.write(data.slice().buffer);
        this.send(PtpMessage.Acknowledge, data.length);
    }

    acknowledge(size: number) {
        this.inFlight = Math.max(0, this.inFlight - size);
    }

    read(size: number) {
        if (size) this.send(PtpMessage.Read, size);
    }

    releaseRemoteBuffer(size: number) {
        this.remote.read(size, false, 1);
    }

    close() {
        this.inFlight = 0;
        this.remote.close(false);
    }
}
