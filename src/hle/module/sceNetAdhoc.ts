import {AcceptCallbacks, Cancelable} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {MemoryPartition} from "../manager/memory";
import {KernelWaitQueue} from "../manager/waitqueue";
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {BYTES, FBYTES, I32, nativeFunction, PTR, THREAD, U32} from "../utils";

const PDP_PACKET_TYPE = 'sceNetAdhocPdpSend';
const PDP_STAT_SIZE = 20;
const SOCKET_LIMIT = 255;

interface PdpDatagram {
    mac: Uint8Array;
    port: number;
    data: Uint8Array;
}

interface PdpSocket {
    mac: Uint8Array;
    port: number;
    capacity: number;
    queuedBytes: number;
    datagrams: PdpDatagram[];
    listener: Cancelable;
}

export class sceNetAdhoc {
    private partition?: MemoryPartition;
    private readonly pdps = new Map<number, PdpSocket>();
    private readonly pdpReaders = new KernelWaitQueue<{id: number; read: () => number | undefined}>(this, 'sceNetAdhocPdpRecv');
    private nextSocketId = 1;
    private nextPdpPort = 0x1000;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xE1D621D7, 150)
    @I32 sceNetAdhocInit() {
        if (this.partition) return Errors.ERROR_NET_ADHOC_ALREADY_INITIALIZED;
        this.partition = this.context.memoryManager.kernelPartition.allocateLow(0x4000);
        return 0;
    }

    @nativeFunction(0xA62C6F57, 150)
    @I32 sceNetAdhocTerm() {
        for (const socket of this.pdps.values()) socket.listener.cancel();
        this.pdps.clear();
        this.pdpReaders.finishAll(Errors.ERROR_NET_ADHOC_SOCKET_DELETED, 0);
        this.nextSocketId = 1;
        this.nextPdpPort = 0x1000;
        this.partition?.deallocate();
        this.partition = undefined;
        return 0;
    }

    @nativeFunction(0x7A662D6B, 150)
    @I32 sceNetAdhocPollSocket(@I32 socketAddress: number, @I32 int: number, @I32 timeout: number, @I32 nonblock: number) {
        throw new Error("Not implemented sceNetAdhocPollSocket");
    }

    @nativeFunction(0x6F92741B, 150)
    @I32 sceNetAdhocPdpCreate(@PTR mac: Stream | null, @U32 port: number, @I32 bufferSize: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!mac || mac.available < 6 || flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (this.pdps.size >= SOCKET_LIMIT) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;

        // A failed address or port check still consumes a socket ID on the PSP.
        const id = this.nextSocketId++;
        const network = this.context.netManager;
        const localMac = mac.readBytes(6).slice();
        if (network.adhocGroup === undefined || !network.isLocalMac(localMac)) return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;
        port &= 0xFFFF;
        if (port === 0xFFFF) return Errors.ERROR_NET_ADHOC_INVALID_PORT;
        if (!port) {
            do {
                port = this.nextPdpPort;
                this.nextPdpPort = port === 0x7FFF ? 0x1000 : port + 1;
            } while (this.pdpAtPort(port));
        }
        if (this.pdpAtPort(port)) return Errors.ERROR_NET_ADHOC_PORT_IN_USE;

        const socket: PdpSocket = {
            mac: localMac, port, capacity: Math.max(0, bufferSize), queuedBytes: 0, datagrams: [],
            listener: network.onmessage(port).add(packet => {
                if (packet.type === PDP_PACKET_TYPE && network.adhocGroup !== undefined) {
                    this.queuePdp(id, socket, {mac: packet.mac, port: packet.sourcePort ?? packet.port, data: packet.payload});
                }
            }),
        };
        this.pdps.set(id, socket);
        return id;
    }

    @nativeFunction(0x7F27BB5E, 150)
    @I32 sceNetAdhocPdpDelete(@I32 id: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const socket = this.pdps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        socket.listener.cancel();
        this.pdps.delete(id);
        this.wakePdpReaders(id);
        return 0;
    }

    @nativeFunction(0xABED3790, 150)
    @I32 sceNetAdhocPdpSend(@I32 id: number, @PTR destination: Stream | null, @U32 port: number,
        @PTR data: Stream | null, @I32 length: number, @U32 _timeout: number, @I32 flag: number) {
        if (!destination || destination.available < 6 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const source = this.pdps.get(id);
        if (!source) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;

        const mac = destination.readBytes(6);
        const broadcast = mac.every(byte => byte === 0xFF);
        if (mac.every(byte => byte === 0) || ((mac[0] & 1) !== 0 && !broadcast)) return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;
        port &= 0xFFFF;
        if (!port || port === 0xFFFF) return Errors.ERROR_NET_ADHOC_INVALID_PORT;
        if (length < 0 || length > 65523 || length > (data?.available ?? 0)) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        if (this.context.netManager.adhocGroup === undefined) return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;

        const payload = length ? data!.readBytes(length).slice() : new Uint8Array(0);
        const network = this.context.netManager;
        if (network.isLocalMac(mac)) {
            const target = this.pdpAtPort(port);
            if (target) this.queuePdp(target[0], target[1], {mac: source.mac, port: source.port, data: payload});
        } else {
            // The legacy relay uses an all-zero destination for broadcast.
            network.send(port, PDP_PACKET_TYPE, broadcast ? new Uint8Array(6) : mac, payload, source.port);
        }
        return 0;
    }

    @nativeFunction(0xDFE53E03, 150)
    @I32 sceNetAdhocPdpRecv(@I32 id: number, @PTR mac: Stream | null, @PTR port: Stream | null, @PTR data: Stream | null,
        @PTR length: Stream | null, @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if (!data || !length || length.available < 4 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.pdps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if ((mac && mac.available < 6) || (port && port.available < 2)) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;

        const read = () => {
            if (this.pdps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            const packet = socket.datagrams[0];
            if (!packet) return undefined;
            const capacity = Math.min(length.slice().readInt32(), data.available);
            mac?.writeBytes(packet.mac);
            port?.writeUInt16(packet.port);
            length.writeInt32(packet.data.length);
            if (packet.data.length > capacity) return Errors.ERROR_NET_ADHOC_NOT_ENOUGH_SPACE;
            data.writeBytes(packet.data);
            socket.datagrams.shift();
            socket.queuedBytes -= packet.data.length;
            return 0;
        };

        const result = read();
        if (result !== undefined) return result;
        if (flag || !thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) {
            return Errors.ERROR_NET_ADHOC_WOULD_BLOCK;
        }
        return this.pdpReaders.wait(thread, {id, read}, timeout || null, AcceptCallbacks.NO, {
            timeoutResult: Errors.ERROR_NET_ADHOC_TIMEOUT,
        });
    }

    @nativeFunction(0xC7C1FC57, 150)
    @I32 sceNetAdhocGetPdpStat(@PTR size: Stream | null, @U32 output: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!size || size.available < 4) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!output) {
            size.writeInt32(this.pdps.size * PDP_STAT_SIZE);
            return 0;
        }
        const memory = this.context.memory;
        if (!memory.isValidAddress(output)) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const space = Math.min(size.slice().readInt32(), memory.availableAfterAddress(output));
        const count = Math.max(0, Math.min(this.pdps.size, Math.floor(space / PDP_STAT_SIZE)));
        size.writeInt32(count * PDP_STAT_SIZE);
        if (!count) return 0;

        const entries = memory.getPointerStream(output, count * PDP_STAT_SIZE)!;
        let index = 0;
        for (const [id, socket] of this.pdps) {
            if (++index > count) break;
            entries.writeUInt32(index < count ? output + index * PDP_STAT_SIZE : 0);
            entries.writeInt32(id);
            entries.writeBytes(socket.mac);
            entries.writeUInt16(socket.port);
            entries.writeUInt32(socket.queuedBytes);
        }
        return 0;
    }

    private pdpAtPort(port: number) {
        for (const entry of this.pdps) if (entry[1].port === port) return entry;
        return undefined;
    }

    private queuePdp(id: number, socket: PdpSocket, packet: PdpDatagram) {
        if (!socket.capacity || socket.queuedBytes + packet.data.length > socket.capacity) return;
        // An empty datagram still uses a queue entry.
        if (socket.datagrams.length >= socket.capacity) return;
        socket.datagrams.push(packet);
        socket.queuedBytes += packet.data.length;
        this.wakePdpReaders(id);
    }

    private wakePdpReaders(id: number) {
        this.pdpReaders.cleanup();
        for (const waiter of this.pdpReaders.entries.slice()) {
            if (waiter.value.id !== id) continue;
            const result = waiter.value.read();
            if (result !== undefined) waiter.finish(result);
        }
    }

	/** Create own game object type data. */
	@nativeFunction(0x7F75C338, 150)
    @I32 sceNetAdhocGameModeCreateMaster(@BYTES data: Stream) {
		throw (new Error("Not implemented sceNetAdhocGameModeCreateMaster"));
	}

	/** Create peer game object type data. */
	@nativeFunction(0x3278AB0C, 150)
    @I32 sceNetAdhocGameModeCreateReplica(@FBYTES(6) mac: Uint8Array, @BYTES data: Stream) {
		throw (new Error("Not implemented sceNetAdhocGameModeCreateReplica"));
	}

	/** Update own game object type data. */
	@nativeFunction(0x98C204C8, 150)
    @I32 sceNetAdhocGameModeUpdateMaster() {
		throw (new Error("Not implemented sceNetAdhocGameModeUpdateMaster"));
	}

	/** Update peer game object type data. */
	@nativeFunction(0xFA324B4E, 150)
    @I32 sceNetAdhocGameModeUpdateReplica(@I32 id: number, @I32 unk1: number) {
		throw (new Error("Not implemented sceNetAdhocGameModeUpdateReplica"));
	}

	/** Delete own game object type data. */
	@nativeFunction(0xA0229362, 150)
    @I32 sceNetAdhocGameModeDeleteMaster() {
		throw (new Error("Not implemented sceNetAdhocGameModeDeleteMaster"));
	}

	/** Delete peer game object type data. */
	@nativeFunction(0x0B2228E9, 150)
    @I32 sceNetAdhocGameModeDeleteReplica(@I32 id: number) {
		throw (new Error("Not implemented sceNetAdhocGameModeDeleteReplica"));
	}

	/** Open a PTP (Peer To Peer) connection */
	@nativeFunction(0x877F6D66, 150)
    @I32 sceNetAdhocPtpOpen(@FBYTES(6) srcmac: Uint8Array, @I32 srcport: number, @PTR destmac: Stream, @I32 destport: number, @I32 bufsize: number, @I32 delay: number, @I32 count: number, @I32 unk1: number) {
		throw (new Error("Not implemented sceNetAdhocPtpOpen"));
	}

	/** Wait for an incoming PTP connection */
	@nativeFunction(0xE08BDAC1, 150)
    @I32 sceNetAdhocPtpListen(@FBYTES(6) srcmac: Uint8Array, @I32 srcport: number, @I32 bufsize: number, @I32 delay: number, @I32 count: number, @I32 queue: number, @I32 unk1: number) {
		throw (new Error("Not implemented sceNetAdhocPtpListen"));
	}

	/** Wait for connection created by sceNetAdhocPtpOpen */
	@nativeFunction(0xFC6FC07B, 150)
    @I32 sceNetAdhocPtpConnect(@I32 id: number, @I32 timeout: number, @I32 nonblock: number) {
		throw (new Error("Not implemented sceNetAdhocPtpConnect"));
	}

	/** Accept an incoming PTP connection */
	@nativeFunction(0x9DF81198, 150)
    @I32 sceNetAdhocPtpAccept(@I32 id: number, @PTR data: Stream, @PTR datasize: Stream, @I32 timeout: number, @I32 nonblock: number) {
		throw (new Error("Not implemented sceNetAdhocPtpAccept"));
	}

	/** Send data */
	@nativeFunction(0x4DA4C788, 150)
    @I32 sceNetAdhocPtpSend(@I32 id: number, @PTR data: Stream, @PTR datasize: Stream, @I32 timeout: number, @I32 nonblock: number) {
		throw (new Error("Not implemented sceNetAdhocPtpSend"));
	}
	
	/** Receive data */
	@nativeFunction(0x8BEA2B3E, 150)
    @I32 sceNetAdhocPtpRecv(@I32 id: number, @PTR data: Stream, @PTR datasize: Stream, @I32 timeout: number, @I32 nonblock: number) {
		throw (new Error("Not implemented sceNetAdhocPtpRecv"));
	}

	/** Wait for data in the buffer to be sent */
	@nativeFunction(0x9AC2EEAC, 150)
    @I32 sceNetAdhocPtpFlush(@I32 id: number, @I32 timeout: number, @I32 nonblock: number) {
		throw (new Error("Not implemented sceNetAdhocPtpFlush"));
	}

	/** Close a socket */
	@nativeFunction(0x157E6225, 150)
    @I32 sceNetAdhocPtpClose(@I32 id: number, @I32 unk1: number) {
		throw (new Error("Not implemented sceNetAdhocPtpClose"));
	}

	/** Get the status of all PTP objects */
	@nativeFunction(0xB9685118, 150)
    @I32 sceNetAdhocGetPtpStat(@PTR size: Stream, @PTR stat: Stream) {
		throw (new Error("Not implemented sceNetAdhocGetPtpStat"));
	}
}
