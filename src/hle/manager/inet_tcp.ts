import {registerStateTypes} from "../../global/state_callback";
/** Buffers and shutdown state of a TCP endpoint on the emulated loopback network. */
export class InetTcpEndpoint {
    peer?: InetTcpEndpoint;
    receiveOpen = true;
    sendOpen = true;
    endOfStream = false;
    reset = false;
    buffered = 0;
    readyAt = 0;
    private outgoingBytes = 0;
    private writeAfterClose = false;
    private readonly chunks: Uint8Array[] = [];
    private readonly outgoing: Uint8Array[] = [];
    private transferScheduled = false;
    private closing = false;

    constructor(public capacity: number, private readonly keepRecords: boolean, public sendCapacity?: number) { }

    get writableBytes() {
        if (!this.sendOpen) return -1;
        if (!this.peer?.receiveOpen) return this.writeAfterClose ? this.sendCapacity ?? this.capacity : -1;
        const available = this.keepRecords || this.sendCapacity === undefined
            ? this.peer.capacity - this.peer.buffered : this.sendCapacity - this.outgoingBytes;
        return Math.max(0, available);
    }

    write(data: ArrayBuffer, schedule?: (transfer: () => void) => void) {
        if (!this.peer?.receiveOpen) {
            this.writeAfterClose = false;
            return;
        }
        this.outgoing.push(new Uint8Array(data));
        this.outgoingBytes += data.byteLength;
        if (this.transferScheduled) return;
        if (schedule && !this.keepRecords) {
            this.transferScheduled = true;
            schedule(() => {
                this.transferScheduled = false;
                this.transmit();
            });
        } else {
            this.transmit();
        }
    }

    private transmit() {
        if (this.transferScheduled) return;
        const peer = this.peer;
        if (!peer?.receiveOpen) {
            this.discardOutgoing();
        } else {
            let available = peer.capacity - peer.buffered;
            while (available > 0 && this.outgoing.length) {
                const chunk = this.outgoing[0];
                const count = Math.min(chunk.length, available);
                if (this.keepRecords && count !== chunk.length) break;
                peer.chunks.push(chunk.subarray(0, count));
                peer.buffered += count;
                this.outgoingBytes -= count;
                available -= count;
                if (count === chunk.length) this.outgoing.shift();
                else this.outgoing[0] = chunk.subarray(count);
            }
        }
        if (!this.sendOpen && !this.outgoingBytes) {
            if (peer) peer.endOfStream = true;
            if (this.closing) this.disconnect(false);
        }
    }

    private discardOutgoing() {
        this.outgoing.length = 0;
        this.outgoingBytes = 0;
    }

    setReceiveCapacity(capacity: number) {
        this.capacity = capacity;
        this.peer?.transmit();
    }

    read(length: number, peek: boolean, minimum: number): Uint8Array | undefined {
        if (length === 0 || !this.receiveOpen) return new Uint8Array(0);
        const threshold = this.keepRecords ? 1 : Math.min(length, this.capacity, minimum);
        if (!this.endOfStream && this.buffered < threshold) return undefined;
        const size = Math.min(length, this.keepRecords ? this.chunks[0]?.length ?? 0 : this.buffered);
        const result = new Uint8Array(size);
        let index = 0;
        for (let offset = 0; offset < size;) {
            const chunk = this.chunks[index];
            const count = Math.min(size - offset, chunk.length);
            result.set(chunk.subarray(0, count), offset);
            offset += count;
            if (peek) index++;
            else if (count === chunk.length) this.chunks.shift();
            else this.chunks[0] = chunk.subarray(count);
        }
        if (!peek) {
            this.buffered -= size;
            this.peer?.transmit();
        }
        return result;
    }

    shutdown(receive: boolean, send: boolean) {
        if (receive) {
            this.receiveOpen = false;
            this.chunks.length = 0;
            this.buffered = 0;
            this.peer?.transmit();
        }
        if (send) {
            this.sendOpen = false;
            if (!this.outgoingBytes && this.peer) this.peer.endOfStream = true;
        }
    }

    close(reset: boolean) {
        this.shutdown(true, true);
        if (!reset && this.outgoingBytes) {
            this.closing = true;
            return;
        }
        this.discardOutgoing();
        this.disconnect(reset);
    }

    private disconnect(reset: boolean) {
        const peer = this.peer;
        this.peer = undefined;
        if (peer) {
            peer.peer = undefined;
            peer.endOfStream = true;
            peer.reset = reset;
            peer.writeAfterClose = !reset && peer.sendOpen;
        }
    }
}

registerStateTypes('hle.inet', {InetTcpEndpoint});
