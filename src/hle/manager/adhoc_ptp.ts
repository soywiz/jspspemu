import {InetTcpEndpoint} from "./inet_tcp";
import type {KernelClock} from "./kernelclock";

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

interface PtpTiming {
    data(length: number): number;
    acknowledgement(length: number): number;
}

const defaultTiming: PtpTiming = {data: length => 900 + length * 0.7, acknowledgement: () => 0};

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
    private readonly arriving: Uint8Array[] = [];
    private readonly pendingAcks: {sentAt: number; bytes: number}[] = [];
    private receiveCredit: number;
    private receiving = 0;
    private unacknowledged = 0;
    private sendBuffered = 0;
    private cancelDelivery?: () => void;
    private readonly acknowledgements = new Set<() => void>();
    private transmittingUntil = 0;
    private closeAfterDelivery?: () => void;

    constructor(capacity: number, remoteCapacity: number, private clock: KernelClock,
        private send: (message: PtpMessage, payload: number | Uint8Array) => void, private onDelivery: () => void,
        private timing = defaultTiming) {
        this.endpoint = new InetTcpEndpoint(capacity, false);
        this.remote = new InetTcpEndpoint(remoteCapacity, false);
        this.endpoint.peer = this.remote;
        this.remote.peer = this.endpoint;
        this.receiveCredit = remoteCapacity;
    }

    get inFlight() { return this.sendBuffered; }
    get oldestUnacknowledgedAt() { return this.pendingAcks[0]?.sentAt; }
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
            this.pendingAcks.push({sentAt: this.clock.microseconds, bytes: size});
            this.transmittingUntil = Math.max(this.transmittingUntil, this.clock.microseconds) + this.timing.data(size);
            this.send(PtpMessage.Data, data.subarray(0, size));
            if (size === data.length) this.outgoing.shift();
            else this.outgoing[0] = data.subarray(size);
        }
    }

    receive(data: Uint8Array) {
        if (!data.length || this.closeAfterDelivery || data.length > this.remote.writableBytes - this.receiving) return;
        this.receiving += data.length;
        this.arriving.push(data);
        if (!this.cancelDelivery) this.scheduleDelivery();
    }

    endReceive(close: () => void) {
        if (this.cancelDelivery) this.closeAfterDelivery = close;
        else close();
    }

    private scheduleDelivery() {
        const packet = this.arriving.shift()!;
        // The PSP radio delivers successive sends separately. The stream can still merge bytes already received.
        const duration = Math.ceil(this.timing.data(packet.length));
        this.cancelDelivery = this.clock.schedule(duration, () => {
            this.cancelDelivery = undefined;
            this.receiving -= packet.length;
            this.remote.write(packet.slice().buffer);
            this.acknowledgeDelivery(packet.length);
            if (this.arriving.length) this.scheduleDelivery();
            else this.closeAfterDelivery?.();
            this.onDelivery();
        });
    }

    private acknowledgeDelivery(length: number) {
        const delay = this.timing.acknowledgement(length);
        const send = () => this.send(PtpMessage.Acknowledge, length);
        if (!delay) {
            send();
            return;
        }
        // The small acknowledgement can leave after an outbound transmission already using the radio.
        this.scheduleAcknowledgement(delay, () => {
            const remaining = this.transmittingUntil - this.clock.microseconds;
            if (remaining > 0) this.scheduleAcknowledgement(remaining, send);
            else send();
        });
    }

    private scheduleAcknowledgement(delay: number, run: () => void) {
        const cancel = this.clock.schedule(delay, () => {
            this.acknowledgements.delete(cancel);
            run();
        });
        this.acknowledgements.add(cancel);
    }

    acknowledge(size: number) {
        const acknowledged = Math.min(size, this.unacknowledged);
        this.unacknowledged -= acknowledged;
        this.sendBuffered -= acknowledged;
        let remaining = acknowledged;
        while (remaining > 0) {
            const packet = this.pendingAcks[0];
            const bytes = Math.min(remaining, packet.bytes);
            remaining -= bytes;
            packet.bytes -= bytes;
            if (!packet.bytes) this.pendingAcks.shift();
        }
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
        this.pendingAcks.length = 0;
        this.outgoing.length = 0;
        this.arriving.length = this.receiving = 0;
        this.cancelDelivery?.();
        this.cancelDelivery = this.closeAfterDelivery = undefined;
        for (const cancel of this.acknowledgements) cancel();
        this.acknowledgements.clear();
        this.remote.close(false);
    }
}
