/** The receive buffer and shutdown state of a TCP endpoint on the emulated loopback network. */
export class InetTcpEndpoint {
    peer?: InetTcpEndpoint;
    receiveOpen = true;
    sendOpen = true;
    endOfStream = false;
    reset = false;
    buffered = 0;
    private writeAfterClose = false;
    private readonly chunks: Uint8Array[] = [];

    constructor(public capacity: number, private readonly keepRecords: boolean) { }

    get writableBytes() {
        if (!this.sendOpen) return -1;
        if (this.peer?.receiveOpen) return Math.max(0, this.peer.capacity - this.peer.buffered);
        return this.writeAfterClose ? this.capacity : -1;
    }

    write(data: ArrayBuffer) {
        const peer = this.peer;
        if (!peer?.receiveOpen) {
            this.writeAfterClose = false;
        } else if (data.byteLength) {
            peer.chunks.push(new Uint8Array(data));
            peer.buffered += data.byteLength;
        }
    }

    read(length: number, peek: boolean, waitAll: boolean): Uint8Array | undefined {
        if (length === 0 || !this.receiveOpen) return new Uint8Array(0);
        if (!this.endOfStream && (this.buffered === 0 ||
            (waitAll && !this.keepRecords && this.buffered < Math.min(length, this.capacity)))) return undefined;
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
        if (!peek) this.buffered -= size;
        return result;
    }

    shutdown(receive: boolean, send: boolean) {
        if (receive) {
            this.receiveOpen = false;
            this.chunks.length = 0;
            this.buffered = 0;
        }
        if (send) {
            this.sendOpen = false;
            if (this.peer) this.peer.endOfStream = true;
        }
    }

    close(reset: boolean) {
        const peer = this.peer;
        this.shutdown(true, true);
        this.peer = undefined;
        if (peer) {
            peer.peer = undefined;
            peer.reset = reset;
            peer.writeAfterClose = !reset && peer.sendOpen;
        }
    }
}
