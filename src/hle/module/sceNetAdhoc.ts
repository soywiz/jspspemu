import {AcceptCallbacks, Cancelable} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {InetTcpEndpoint} from "../manager/inet_tcp";
import {MemoryPartition} from "../manager/memory";
import {KernelWaitQueue} from "../manager/waitqueue";
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {BYTES, FBYTES, I32, nativeFunction, PTR, THREAD, U32} from "../utils";

const PDP_PACKET_TYPE = 'sceNetAdhocPdpSend';
const PDP_STAT_SIZE = 20;
const PTP_STAT_SIZE = 36;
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
    alerts: number;
    datagrams: PdpDatagram[];
    listener: Cancelable;
}

const enum PtpState {
    Closed = 0,
    Listen = 1,
    SynSent = 2,
    Established = 4,
}

interface PtpSocket {
    mac: Uint8Array;
    port: number;
    peerMac: Uint8Array;
    peerPort: number;
    capacity: number;
    alerts: number;
    endpoint?: InetTcpEndpoint;
    backlog: number;
    pending?: PtpSocket[];
    cancelConnect?: () => void;
}

const enum PollEvent {
    Send = 0x001,
    Receive = 0x002,
    Connect = 0x004,
    Accept = 0x008,
    Flush = 0x010,
    Invalid = 0x100,
    Alert = 0x400,
    Disconnect = 0x800,
}

const enum SocketAlert {
    Send = 0x010,
    Receive = 0x020,
    Poll = 0x040,
    Connect = 0x080,
    Accept = 0x100,
    Mask = 0x3F0,
}

export class sceNetAdhoc {
    private partition?: MemoryPartition;
    private readonly pdps = new Map<number, PdpSocket>();
    private readonly ptps = new Map<number, PtpSocket>();
    private readonly socketWaiters = new KernelWaitQueue<() => number | undefined>(this, 'sceNetAdhocSocket');
    private wakingWaiters = false;
    private nextSocketId = 1;
    private nextPdpPort = 0x1000;
    private nextPtpPort = 0x1000;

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
        for (const socket of this.ptps.values()) this.closePtp(socket);
        this.ptps.clear();
        this.socketWaiters.finishAll(Errors.ERROR_NET_ADHOC_SOCKET_DELETED, 0);
        this.nextSocketId = 1;
        this.nextPdpPort = 0x1000;
        this.nextPtpPort = 0x1000;
        this.partition?.deallocate();
        this.partition = undefined;
        return 0;
    }

    @nativeFunction(0x7A662D6B, 150)
    @I32 sceNetAdhocPollSocket(@PTR output: Stream | null, @I32 count: number, @U32 timeout: number,
        @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!output || count <= 0 || count * 12 > output.available) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const descriptors = Array.from({length: count}, (_, index) => {
            const entry = output.sliceWithLength(index * 12, 12);
            return {id: entry.readInt32(), events: entry.readInt32(), output: entry};
        });

        return this.pollOrWait(() => {
            if (descriptors.some(({id}) => !this.pdps.has(id) && !this.ptps.has(id))) {
                descriptors[0].output.sliceWithLength(8, 4).writeInt32(PollEvent.Invalid);
                return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
            }
            let ready = 0;
            let exception = false;
            for (const descriptor of descriptors) {
                const events = this.socketEvents(descriptor.id, descriptor.events);
                descriptor.output.sliceWithLength(8, 4).writeInt32(events);
                if (events !== 0) ready++;
                if (events & (PollEvent.Alert | PollEvent.Disconnect)) exception = true;
            }
            if (exception) return Errors.ERROR_NET_ADHOC_EXCEPTION_EVENT;
            return ready || (flag ? 0 : undefined);
        }, timeout, flag, thread);
    }

    @nativeFunction(0x73BFD52D, 150)
    @I32 sceNetAdhocSetSocketAlert(@I32 id: number, @I32 flags: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.pdps.get(id) ?? this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        socket.alerts = flags & SocketAlert.Mask;
        this.wakeSocketWaiters();
        return 0;
    }

    @nativeFunction(0x4D2CE199, 150)
    @I32 sceNetAdhocGetSocketAlert(@I32 id: number, @PTR output: Stream | null) {
        if (!output || output.available < 4) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.pdps.get(id) ?? this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        output.writeInt32(socket.alerts);
        return 0;
    }

    private socketEvents(id: number, requested: number) {
        const pdp = this.pdps.get(id);
        if (pdp) {
            if (pdp.alerts & SocketAlert.Poll) return PollEvent.Alert;
            return requested & (PollEvent.Send | (pdp.datagrams.length ? PollEvent.Receive : 0));
        }
        const socket = this.ptps.get(id)!;
        if (socket.alerts & SocketAlert.Poll) return PollEvent.Alert;
        if (socket.pending) {
            return requested & (PollEvent.Send | PollEvent.Flush | (socket.pending.length ? PollEvent.Accept : 0));
        }
        if (socket.cancelConnect) return 0;
        if (!socket.endpoint?.peer) return PollEvent.Disconnect;
        const send = socket.endpoint.writableBytes > 0 ? PollEvent.Send : 0;
        return requested & (send | PollEvent.Connect | PollEvent.Flush | (socket.endpoint.buffered ? PollEvent.Receive : 0));
    }

    @nativeFunction(0x6F92741B, 150)
    @I32 sceNetAdhocPdpCreate(@PTR mac: Stream | null, @U32 port: number, @I32 bufferSize: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!mac || mac.available < 6 || flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (this.socketLimitReached()) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;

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
            mac: localMac, port, capacity: Math.max(0, bufferSize), queuedBytes: 0, alerts: 0, datagrams: [],
            listener: network.onmessage(port).add(packet => {
                if (packet.type === PDP_PACKET_TYPE && network.adhocGroup !== undefined) {
                    this.queuePdp(socket, {mac: packet.mac, port: packet.sourcePort ?? packet.port, data: packet.payload});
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
        this.wakeSocketWaiters();
        return 0;
    }

    @nativeFunction(0xABED3790, 150)
    @I32 sceNetAdhocPdpSend(@I32 id: number, @PTR destination: Stream | null, @U32 port: number,
        @PTR data: Stream | null, @I32 length: number, @U32 _timeout: number, @I32 flag: number) {
        if (!destination || destination.available < 6 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const source = this.pdps.get(id);
        if (!source) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (source.alerts & SocketAlert.Send) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;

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
            if (target) this.queuePdp(target, {mac: source.mac, port: source.port, data: payload});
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
            if (socket.alerts & SocketAlert.Receive) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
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

        return this.pollOrWait(read, timeout, flag, thread);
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
        for (const socket of this.pdps.values()) if (socket.port === port) return socket;
        return undefined;
    }

    private queuePdp(socket: PdpSocket, packet: PdpDatagram) {
        if (!socket.capacity || socket.queuedBytes + packet.data.length > socket.capacity) return;
        // An empty datagram still uses a queue entry.
        if (socket.datagrams.length >= socket.capacity) return;
        socket.datagrams.push(packet);
        socket.queuedBytes += packet.data.length;
        this.wakeSocketWaiters();
    }

    private pollOrWait(check: () => number | undefined, timeout: number, flag: number, thread: Thread) {
        const result = check();
        if (result !== undefined) return result;
        if (flag || !thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) return Errors.ERROR_NET_ADHOC_WOULD_BLOCK;
        return this.socketWaiters.wait(thread, check, timeout || null, AcceptCallbacks.NO, {timeoutResult: Errors.ERROR_NET_ADHOC_TIMEOUT});
    }

    private wakeSocketWaiters() {
        if (this.wakingWaiters) return;
        this.socketWaiters.cleanup();
        this.wakingWaiters = true;
        try {
            let completed: boolean;
            do {
                completed = false;
                for (const waiter of this.socketWaiters.entries.slice()) {
                    const result = waiter.value();
                    if (result === undefined) continue;
                    waiter.finish(result);
                    completed = true;
                }
            } while (completed);
        } finally {
            this.wakingWaiters = false;
        }
    }

    private socketLimitReached() {
        return this.pdps.size + this.ptps.size >= SOCKET_LIMIT;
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

    @nativeFunction(0x877F6D66, 150)
    @I32 sceNetAdhocPtpOpen(@PTR local: Stream | null, @U32 localPort: number, @PTR remote: Stream | null,
        @U32 remotePort: number, @I32 bufferSize: number, @U32 retryInterval: number, @I32 retries: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!local || local.available < 6 || !remote || remote.available < 6 || flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (this.socketLimitReached()) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;
        const id = this.nextSocketId++;
        const network = this.context.netManager;
        const mac = local.readBytes(6).slice();
        const peerMac = remote.readBytes(6).slice();
        if (network.adhocGroup === undefined || !network.isLocalMac(mac) || peerMac.every(byte => byte === 0)) {
            return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;
        }
        localPort &= 0xFFFF;
        remotePort &= 0xFFFF;
        if (!remotePort || remotePort === 0xFFFF || localPort === 0xFFFF) return Errors.ERROR_NET_ADHOC_INVALID_PORT;
        const port = localPort || this.allocatePtpPort();
        if (Array.from(this.ptps.values()).some(socket => socket.port === port &&
            (socket.pending || (socket.peerPort === remotePort && socket.peerMac.every((byte, index) => byte === peerMac[index]))))) {
            return Errors.ERROR_NET_ADHOC_PORT_IN_USE;
        }

        const capacity = bufferSize > 0 ? bufferSize : 4096;
        const socket: PtpSocket = {mac, port, peerMac, peerPort: remotePort, capacity, alerts: 0, backlog: 0};
        this.ptps.set(id, socket);
        if (network.isLocalMac(peerMac)) {
            const listener = Array.from(this.ptps.values()).find(other => other.port === remotePort && other.pending);
            if (listener?.pending && listener.pending.length < listener.backlog) {
                socket.endpoint = new InetTcpEndpoint(capacity, false);
                const endpoint = new InetTcpEndpoint(listener.capacity, false);
                endpoint.peer = socket.endpoint;
                socket.endpoint.peer = endpoint;
                listener.pending.push({
                    mac: listener.mac, port: listener.port, peerMac: mac, peerPort: port,
                    capacity: listener.capacity, alerts: 0, backlog: 0, endpoint,
                });
                this.wakeSocketWaiters();
            }
        } else {
            const wait = Math.min(0x7FFFFFFF, Math.max(1000, retryInterval) * (1 + Math.max(0, retries)));
            socket.cancelConnect = this.context.threadManager.clock.schedule(wait, () => {
                socket.cancelConnect = undefined;
                this.wakeSocketWaiters();
            });
        }
        return id;
    }

    @nativeFunction(0xE08BDAC1, 150)
    @I32 sceNetAdhocPtpListen(@PTR local: Stream | null, @U32 localPort: number, @I32 bufferSize: number,
        @U32 _retryInterval: number, @I32 _retries: number, @I32 backlog: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!local || local.available < 6 || flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (this.socketLimitReached()) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;
        const id = this.nextSocketId++;
        const network = this.context.netManager;
        const mac = local.readBytes(6).slice();
        if (network.adhocGroup === undefined || !network.isLocalMac(mac)) return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;
        localPort &= 0xFFFF;
        if (localPort === 0xFFFF) return Errors.ERROR_NET_ADHOC_INVALID_PORT;
        const port = localPort || this.allocatePtpPort();
        if (Array.from(this.ptps.values()).some(socket => socket.port === port)) return Errors.ERROR_NET_ADHOC_PORT_IN_USE;

        this.ptps.set(id, {
            mac, port, peerMac: new Uint8Array(6), peerPort: 0, capacity: bufferSize > 0 ? bufferSize : 4096,
            alerts: 0, backlog: Math.max(1, backlog), pending: [],
        });
        return id;
    }

    @nativeFunction(0xFC6FC07B, 150)
    @I32 sceNetAdhocPtpConnect(@I32 id: number, @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (socket.pending) return Errors.ERROR_NET_ADHOC_NOT_OPENED;
        return this.pollOrWait(() => {
            if (this.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.endpoint?.peer) return 0;
            if (socket.endpoint) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            if (socket.alerts & SocketAlert.Connect) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            return socket.cancelConnect ? undefined : Errors.ERROR_NET_ADHOC_CONNECTION_REFUSED;
        }, timeout, flag, thread);
    }

    @nativeFunction(0x9DF81198, 150)
    @I32 sceNetAdhocPtpAccept(@I32 id: number, @PTR mac: Stream | null, @PTR port: Stream | null, @U32 timeout: number,
        @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0 || (mac && mac.available < 6) || (port && port.available < 2)) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const listener = this.ptps.get(id);
        if (!listener) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const pending = listener.pending;
        if (!pending) return Errors.ERROR_NET_ADHOC_NOT_LISTENING;
        return this.pollOrWait(() => {
            if (this.ptps.get(id) !== listener) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (listener.alerts & SocketAlert.Accept) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!pending.length) return undefined;
            if (this.socketLimitReached()) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;
            const socket = pending.shift()!;
            const acceptedId = this.nextSocketId++;
            this.ptps.set(acceptedId, socket);
            mac?.writeBytes(socket.peerMac);
            port?.writeUInt16(socket.peerPort);
            return acceptedId;
        }, timeout, flag, thread);
    }

    @nativeFunction(0x4DA4C788, 150)
    @I32 sceNetAdhocPtpSend(@I32 id: number, @PTR data: Stream | null, @PTR length: Stream | null,
        @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if (!length || length.available < 4 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const endpoint = socket.endpoint;
        if (!endpoint) return Errors.ERROR_NET_ADHOC_NOT_CONNECTED;
        const requested = length.slice().readInt32();
        if (!data || requested < 0 || requested > data.available) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        return this.pollOrWait(() => {
            if (this.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.alerts & SocketAlert.Send) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!endpoint.peer) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            const sent = Math.min(requested, endpoint.writableBytes);
            if (requested && !sent) return undefined;
            endpoint.write(data.readBytes(sent).slice().buffer);
            length.writeInt32(sent);
            this.wakeSocketWaiters();
            return 0;
        }, timeout, flag, thread);
    }

    @nativeFunction(0x8BEA2B3E, 150)
    @I32 sceNetAdhocPtpRecv(@I32 id: number, @PTR data: Stream | null, @PTR length: Stream | null,
        @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if (!data || !length || length.available < 4 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const endpoint = socket.endpoint;
        if (!endpoint) return Errors.ERROR_NET_ADHOC_NOT_CONNECTED;
        const count = Math.min(length.slice().readInt32(), data.available);
        if (count < 0) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        return this.pollOrWait(() => {
            if (this.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.alerts & SocketAlert.Receive) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!endpoint.peer && !endpoint.buffered) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            const received = endpoint.read(count, false, 1);
            if (!received) return undefined;
            data.writeBytes(received);
            length.writeInt32(received.length);
            this.wakeSocketWaiters();
            return 0;
        }, timeout, flag, thread);
    }

    @nativeFunction(0x9AC2EEAC, 150)
    @I32 sceNetAdhocPtpFlush(@I32 id: number, @U32 _timeout: number, @I32 flag: number) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (!socket.endpoint) return Errors.ERROR_NET_ADHOC_NOT_CONNECTED;
        return socket.endpoint.peer ? 0 : Errors.ERROR_NET_ADHOC_DISCONNECTED;
    }

    @nativeFunction(0x157E6225, 150)
    @I32 sceNetAdhocPtpClose(@I32 id: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        this.ptps.delete(id);
        this.closePtp(socket);
        this.wakeSocketWaiters();
        return 0;
    }

    @nativeFunction(0xB9685118, 150)
    @I32 sceNetAdhocGetPtpStat(@PTR size: Stream | null, @U32 output: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!size || size.available < 4) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const sockets = [...this.ptps];
        for (const socket of this.ptps.values()) {
            for (const pending of socket.pending ?? []) sockets.push([-1, pending]);
        }
        if (!output) {
            size.writeInt32(sockets.length * PTP_STAT_SIZE);
            return 0;
        }
        const memory = this.context.memory;
        if (!memory.isValidAddress(output)) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const space = Math.min(size.slice().readInt32(), memory.availableAfterAddress(output));
        const count = Math.max(0, Math.min(sockets.length, Math.floor(space / PTP_STAT_SIZE)));
        size.writeInt32(count * PTP_STAT_SIZE);
        if (!count) return 0;

        const entries = memory.getPointerStream(output, count * PTP_STAT_SIZE)!;
        for (let index = 0; index < count; index++) {
            const [id, socket] = sockets[index];
            const state = socket.pending ? PtpState.Listen : socket.endpoint?.peer ? PtpState.Established :
                socket.cancelConnect ? PtpState.SynSent : PtpState.Closed;
            entries.writeUInt32(index + 1 < count ? output + (index + 1) * PTP_STAT_SIZE : 0);
            entries.writeInt32(id);
            entries.writeBytes(socket.mac);
            entries.writeBytes(socket.peerMac);
            entries.writeUInt16(socket.port);
            entries.writeUInt16(socket.peerPort);
            entries.writeUInt32(0); // Loopback delivery does not leave any bytes waiting to be transmitted.
            entries.writeUInt32(socket.endpoint?.buffered ?? 0);
            entries.writeInt32(state);
        }
        return 0;
    }

    private allocatePtpPort() {
        let port: number;
        do {
            port = this.nextPtpPort;
            this.nextPtpPort = port === 0x7FFF ? 0x1000 : port + 1;
        } while (Array.from(this.ptps.values()).some(socket => socket.port === port));
        return port;
    }

    private closePtp(socket: PtpSocket) {
        socket.cancelConnect?.();
        socket.endpoint?.close(false);
        for (const pending of socket.pending ?? []) pending.endpoint?.close(false);
    }
}
