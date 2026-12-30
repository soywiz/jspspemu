import {AcceptCallbacks, Cancelable, mac2string} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {decodePtp, encodePtp, ptpPacketType, PtpMessage, RemotePtpConnection} from "../manager/adhoc_ptp";
import {InetTcpEndpoint} from "../manager/inet_tcp";
import {MemoryPartition} from "../manager/memory";
import {AdhocPeer, NetPacket} from "../manager/net";
import {KernelWaitQueue} from "../manager/waitqueue";
import {wlanFramePayload, WlanTransmitQueue} from '../manager/wlan_tx';
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {sceNet} from './sceNet';

const PDP_PACKET_TYPE = 'sceNetAdhocPdpSend';
const PDP_STAT_SIZE = 20;
const PTP_STAT_SIZE = 36;
const SOCKET_LIMIT = 255;
const WLAN_TX_BYTES = 64 * 1024;
const PTP_SEGMENT_PAYLOAD = 1460;

interface PdpDatagram {
    mac: Uint8Array;
    port: number;
    data: Uint8Array;
}

type BufferedPdpDatagram = Pick<PdpDatagram, 'mac' | 'port'> & {buffer: MemoryPartition; length: number};

interface PdpTransmission {
    module: sceNetAdhoc;
    partition: MemoryPartition;
    link: number;
    destination: Uint8Array;
    port: number;
    sourcePort: number;
    payload: Uint8Array;
}

interface PdpSocket {
    mac: Uint8Array;
    port: number;
    capacity: number;
    queuedBytes: number;
    alerts: number;
    datagrams: (PdpDatagram | BufferedPdpDatagram)[];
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
    retryInterval: number;
    retryTimeout: number;
    retryEpoch?: number;
    cancelPeerTimeout?: () => void;
    remoteSession?: number;
    remoteConnection?: RemotePtpConnection;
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
    private static readonly receivePtp = registerStateCallback('adhoc.receivePtp',
        (module: sceNetAdhoc, packet: NetPacket) => module.receivePtpPacket(packet));
    private static readonly updatePeers = registerStateCallback('adhoc.updatePeers',
        (module: sceNetAdhoc, peers: AdhocPeer[]) => module.updatePtpPeers(peers));
    private static readonly receivePdp = registerStateCallback('adhoc.receivePdp',
        ({module, id}: {module: sceNetAdhoc, id: number}, packet: NetPacket) => {
            if (packet.type !== PDP_PACKET_TYPE || module.context.netManager.adhocGroup === undefined) return;
            const socket = module.pdps.get(id);
            if (socket) module.queuePdp(socket, {mac: packet.mac, port: packet.sourcePort ?? packet.port, data: packet.payload});
        });
    private static readonly transmitPdp = registerStateCallback('adhoc.transmitPdp', (packet: PdpTransmission) => {
        const network = packet.module.context.netManager;
        if (packet.module.partition === packet.partition && network.adhocLinkEpoch === packet.link) {
            network.send(packet.port, PDP_PACKET_TYPE, packet.destination, packet.payload, packet.sourcePort);
        }
    });

    private partition?: MemoryPartition;
    private readonly pdps = new Map<number, PdpSocket>();
    private readonly ptps = new Map<number, PtpSocket>();
    private readonly socketWaiters = new KernelWaitQueue<() => number | undefined>(this, 'sceNetAdhocSocket');
    private wakingWaiters = false;
    private nextSocketId = 1;
    private nextPdpPort = 0x1000;
    private nextPtpPort = 0x1000;
    private remotePackets?: Cancelable;
    private remotePeers?: Cancelable;
    private readonly wirelessTx = new WlanTransmitQueue(WLAN_TX_BYTES);
    private wirelessTxLink?: number;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xE1D621D7, 150)
    @I32 sceNetAdhocInit() {
        if (this.partition) return Errors.ERROR_NET_ADHOC_ALREADY_INITIALIZED;
        this.partition = this.context.memoryManager.kernelPartition.allocateLow(0x4000);
        const network = this.context.netManager;
        this.remotePackets = network.onPacket.add(sceNetAdhoc.receivePtp(this));
        this.remotePeers = network.onAdhocPeersChanged.add(sceNetAdhoc.updatePeers(this));
        this.context.threadManager.clock.advanceMicroseconds(31);
        return 0;
    }

    @nativeFunction(0xA62C6F57, 150)
    @I32 sceNetAdhocTerm() {
        this.terminate();
        this.context.threadManager.clock.advanceMicroseconds(9);
        return 0;
    }

    terminate() {
        this.remotePackets?.cancel();
        this.remotePeers?.cancel();
        this.remotePackets = this.remotePeers = undefined;
        for (const socket of this.pdps.values()) this.closePdp(socket);
        this.pdps.clear();
        for (const socket of this.ptps.values()) this.closePtp(socket);
        this.ptps.clear();
        this.socketWaiters.finishAll(Errors.ERROR_NET_ADHOC_SOCKET_DELETED, 0);
        this.nextSocketId = 1;
        this.nextPdpPort = 0x1000;
        this.nextPtpPort = 0x1000;
        this.wirelessTx.clear();
        this.partition?.deallocate();
        this.partition = undefined;
    }

    @nativeFunction(0x7A662D6B, 150)
    @I32 sceNetAdhocPollSocket(@PTR output: Stream | null, @I32 count: number, @U32 timeout: number,
        @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!output || count <= 0 || count * 12 > output.available) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        thread.manager.clock.advanceMicroseconds(17 + count * 0.9);
        const descriptors = Array.from({length: count}, (_, index) => {
            const entry = output.sliceWithLength(index * 12, 12);
            return {id: entry.readInt32(), events: entry.readInt32(), output: entry};
        });

        return this.pollOrWait(sceNetAdhoc.pollSocket({module: this, descriptors, flag}), timeout, flag, thread);
    }

    private static readonly pollSocket = registerStateCallback('adhoc.pollSocket',
        ({module, descriptors, flag}: {
            module: sceNetAdhoc; descriptors: {id: number; events: number; output: Stream}[]; flag: number;
        }) => {
            if (descriptors.some(({id}) => !module.pdps.has(id) && !module.ptps.has(id))) {
                descriptors[0].output.sliceWithLength(8, 4).writeInt32(PollEvent.Invalid);
                return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
            }
            let ready = 0;
            let exception = false;
            for (const descriptor of descriptors) {
                const events = module.socketEvents(descriptor.id, descriptor.events);
                descriptor.output.sliceWithLength(8, 4).writeInt32(events);
                if (events !== 0) ready++;
                if (events & (PollEvent.Alert | PollEvent.Disconnect)) exception = true;
            }
            if (exception) return Errors.ERROR_NET_ADHOC_EXCEPTION_EVENT;
            return ready || (flag ? 0 : undefined);
        });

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
        if (socket.cancelConnect) return socket.capacity > 0 ? requested & PollEvent.Send : 0;
        if (!socket.endpoint?.peer) return PollEvent.Disconnect;
        const writable = socket.remoteConnection?.writableBytes ?? socket.endpoint.writableBytes;
        const send = writable > 0 ? PollEvent.Send : 0;
        const flush = socket.remoteConnection?.inFlight ? 0 : PollEvent.Flush;
        return requested & (send | PollEvent.Connect | flush | (socket.endpoint.buffered ? PollEvent.Receive : 0));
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
            listener: network.onmessage(port).add(sceNetAdhoc.receivePdp({module: this, id})),
        };
        this.pdps.set(id, socket);
        this.context.threadManager.clock.advanceMicroseconds(23);
        return id;
    }

    @nativeFunction(0x7F27BB5E, 150)
    @I32 sceNetAdhocPdpDelete(@I32 id: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const socket = this.pdps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        this.closePdp(socket);
        this.pdps.delete(id);
        this.wakeSocketWaiters();
        this.context.threadManager.clock.advanceMicroseconds(12);
        return 0;
    }

    @nativeFunction(0xABED3790, 150)
    @I32 sceNetAdhocPdpSend(@I32 id: number, @PTR destination: Stream | null, @U32 port: number,
        @PTR data: Stream | null, @I32 length: number, @U32 _timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if (!destination || destination.available < 6 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const partition = this.partition;
        if (!partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const source = this.pdps.get(id);
        if (!source) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (source.alerts & SocketAlert.Send) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;

        const mac = destination.readBytes(6);
        const broadcast = mac.every(byte => byte === 0xFF);
        if (mac.every(byte => byte === 0) || ((mac[0] & 1) !== 0 && !broadcast)) return Errors.ERROR_NET_ADHOC_INVALID_ADDRESS;
        port &= 0xFFFF;
        if (!port || port === 0xFFFF) return Errors.ERROR_NET_ADHOC_INVALID_PORT;
        if (length < 0 || length > 65523 || length > (data?.available ?? 0)) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        const network = this.context.netManager;
        const local = network.isLocalMac(mac);
        const clock = thread.manager.clock;
        if (!flag && !local && !broadcast && !network.adhocPeers.some(peer => peer.mac.every((byte, index) => byte === mac[index]))) {
            clock.advanceMicroseconds(8.5);
            return 0;
        }
        const link = network.adhocLinkEpoch;
        if (!local && this.wirelessTxLink !== link) {
            this.wirelessTx.clear();
            this.wirelessTxLink = link;
        }
        const now = clock.microseconds;
        const transmittedAt = local ? now : this.wirelessTx.reserve(now, length);
        if (transmittedAt === undefined) {
            clock.advanceMicroseconds(3);
            return Errors.ERROR_NET_NO_SPACE;
        }
        // Copy the payload and prepare a descriptor for each link-layer fragment.
        const fragments = Math.max(1, Math.ceil(length / wlanFramePayload));
        const base = local ? 34 : broadcast ? 56 : 48;
        clock.advanceMicroseconds(base + length * 0.012 + (fragments - 1) * 10 + (local && length > 128 ? 4 : 0));
        const payload = length ? data!.readBytes(length).slice() : new Uint8Array(0);
        if (local) {
            const target = this.pdpAtPort(port);
            if (target) this.queuePdp(target, {mac: source.mac, port: source.port, data: payload});
        } else if (network.adhocGroup !== undefined && network.hasActiveRelay) {
            // The legacy relay uses an all-zero destination for broadcast.
            // A unicast address can be overwritten by the guest before transmission.
            const destinationMac = broadcast ? new Uint8Array(6) : mac.slice();
            const receiverWork = 1000 + length * 0.8;
            clock.schedule(transmittedAt + receiverWork - clock.microseconds, sceNetAdhoc.transmitPdp({
                module: this, partition, link, destination: destinationMac, port, sourcePort: source.port, payload,
            }));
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
        if (!socket.datagrams.length) thread.manager.clock.advanceMicroseconds(2.3);

        const read = sceNetAdhoc.readPdp({module: this, id, socket, mac, port, data, length, thread});
        return this.pollOrWait(read, timeout, flag, thread);
    }

    private static readonly readPdp = registerStateCallback('adhoc.readPdp',
        ({module, id, socket, mac, port, data, length, thread}: {
            module: sceNetAdhoc; id: number; socket: PdpSocket; mac: Stream | null; port: Stream | null;
            data: Stream; length: Stream; thread: Thread;
        }) => {
            if (module.pdps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.alerts & SocketAlert.Receive) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            const packet = socket.datagrams[0];
            if (!packet) return undefined;
            const lengthInBytes = 'buffer' in packet ? packet.length : packet.data.length;
            const capacity = Math.min(length.slice().readInt32(), data.available);
            mac?.writeBytes(packet.mac);
            port?.writeUInt16(packet.port);
            length.writeInt32(lengthInBytes);
            if (lengthInBytes > capacity) return Errors.ERROR_NET_ADHOC_NOT_ENOUGH_SPACE;
            if ('buffer' in packet) {
                data.writeBytes(module.context.memory.readBytes(packet.buffer.low, lengthInBytes));
                packet.buffer.deallocate();
            } else {
                data.writeBytes(packet.data);
            }
            thread.manager.clock.advanceMicroseconds(13 + lengthInBytes * 0.011);
            socket.datagrams.shift();
            socket.queuedBytes -= lengthInBytes;
            return 0;
        });

    @nativeFunction(0xC7C1FC57, 150)
    @I32 sceNetAdhocGetPdpStat(@PTR size: Stream | null, @U32 output: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (!size || size.available < 4) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        this.context.threadManager.clock.advanceMicroseconds(1);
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
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        if (net?.hasMemoryPool) {
            const buffer = net.allocatePoolMemory(Math.max(1, packet.data.length), 'PDP receive data');
            if (!buffer) return;
            this.context.memory.writeUint8Array(buffer.low, packet.data);
            socket.datagrams.push({mac: packet.mac, port: packet.port, buffer, length: packet.data.length});
        } else {
            socket.datagrams.push(packet);
        }
        socket.queuedBytes += packet.data.length;
        this.wakeSocketWaiters();
    }

    private closePdp(socket: PdpSocket) {
        socket.listener.cancel();
        for (const packet of socket.datagrams) {
            if ('buffer' in packet) packet.buffer.deallocate();
        }
    }

    private pollOrWait(check: () => number | undefined, timeout: number, flag: number, thread: Thread) {
        const result = check();
        if (result !== undefined) return result;
        if (flag || !thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) return Errors.ERROR_NET_ADHOC_WOULD_BLOCK;
        const timeoutWithDriver = timeout > 1 ? Math.max(309, timeout + 100) : timeout;
        return this.socketWaiters.wait(thread, check, timeoutWithDriver || null, AcceptCallbacks.NO, {timeoutResult: Errors.ERROR_NET_ADHOC_TIMEOUT});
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
    @I32 sceNetAdhocGameModeCreateMaster(@PTR buffer: Stream | null, @I32 size: number) {
        return this.context.adhocControl?.gameModeData.createMaster(buffer, size) ?? Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
	}

	/** Create peer game object type data. */
	@nativeFunction(0x3278AB0C, 150)
    @I32 sceNetAdhocGameModeCreateReplica(@PTR mac: Stream | null, @PTR buffer: Stream | null, @I32 size: number) {
        return this.context.adhocControl?.gameModeData.createReplica(mac, buffer, size) ?? Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
	}

	/** Update own game object type data. */
	@nativeFunction(0x98C204C8, 150)
    @I32 sceNetAdhocGameModeUpdateMaster() {
        return this.context.adhocControl?.gameModeData.updateMaster() ?? Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
	}

	/** Update peer game object type data. */
	@nativeFunction(0xFA324B4E, 150)
    @I32 sceNetAdhocGameModeUpdateReplica(@I32 id: number, @PTR information: Stream | null) {
        return this.context.adhocControl?.gameModeData.updateReplica(id, information) ?? Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
	}

	/** Delete own game object type data. */
	@nativeFunction(0xA0229362, 150)
    @I32 sceNetAdhocGameModeDeleteMaster() {
        return this.context.adhocControl?.gameModeData.deleteMaster() ?? Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED;
	}

	/** Delete peer game object type data. */
	@nativeFunction(0x0B2228E9, 150)
    @I32 sceNetAdhocGameModeDeleteReplica(@I32 id: number) {
        return this.context.adhocControl?.gameModeData.deleteReplica(id) ?? Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED;
	}

    @nativeFunction(0x877F6D66, 150)
    @I32 sceNetAdhocPtpOpen(@PTR local: Stream | null, @U32 localPort: number, @PTR remote: Stream | null,
        @U32 remotePort: number, @I32 bufferSize: number, @U32 retryInterval: number, @I32 retries: number, @I32 flag: number, @THREAD thread: Thread) {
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

        const capacity = Math.max(0, bufferSize);
        const interval = Math.min(0x7FFFFFFF, Math.max(1000, retryInterval));
        const socket: PtpSocket = {mac, port, peerMac, peerPort: remotePort, capacity, alerts: 0, backlog: 0,
            retryInterval: interval, retryTimeout: this.ptpRetryTimeout(interval, retries)};
        this.ptps.set(id, socket);
        thread.manager.clock.advanceMicroseconds(108);
        if (network.isLocalMac(peerMac)) {
            const listener = Array.from(this.ptps.values()).find(other => other.port === remotePort && other.pending);
            if (listener?.pending && listener.pending.length < listener.backlog) {
                socket.endpoint = new InetTcpEndpoint(capacity, false);
                const endpoint = new InetTcpEndpoint(listener.capacity, false);
                endpoint.readyAt = thread.manager.clock.microseconds + 350;
                endpoint.peer = socket.endpoint;
                socket.endpoint.peer = endpoint;
                listener.pending.push({
                    mac: listener.mac, port: listener.port, peerMac: mac, peerPort: port,
                    capacity: listener.capacity, alerts: 0, backlog: 0, endpoint,
                    retryInterval: listener.retryInterval, retryTimeout: listener.retryTimeout,
                });
                this.wakeSocketWaiters();
            }
        } else {
            this.openRemotePtp(socket, retries);
        }
        return id;
    }

    @nativeFunction(0xE08BDAC1, 150)
    @I32 sceNetAdhocPtpListen(@PTR local: Stream | null, @U32 localPort: number, @I32 bufferSize: number,
        @U32 retryInterval: number, @I32 retries: number, @I32 backlog: number, @I32 flag: number) {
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

        const interval = Math.min(0x7FFFFFFF, Math.max(1000, retryInterval));
        this.ptps.set(id, {
            mac, port, peerMac: new Uint8Array(6), peerPort: 0, capacity: Math.max(0, bufferSize),
            alerts: 0, backlog: Math.max(1, backlog), pending: [],
            retryInterval: interval, retryTimeout: this.ptpRetryTimeout(interval, retries),
        });
        this.context.threadManager.clock.advanceMicroseconds(24);
        return id;
    }

    @nativeFunction(0xFC6FC07B, 150)
    @I32 sceNetAdhocPtpConnect(@I32 id: number, @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (socket.pending) return Errors.ERROR_NET_ADHOC_NOT_OPENED;
        thread.manager.clock.advanceMicroseconds(7);
        if (!flag && !socket.endpoint && !socket.cancelConnect && this.context.netManager.isLocalMac(socket.peerMac) &&
            thread.state.IC && thread.manager.dispatchEnabled && !thread.state.insideInterrupt) {
            return thread.delay(195, AcceptCallbacks.NO, Errors.ERROR_NET_ADHOC_CONNECTION_REFUSED);
        }
        return this.pollOrWait(sceNetAdhoc.connectPtp({module: this, id, socket}), timeout, flag, thread);
    }

    private static readonly connectPtp = registerStateCallback('adhoc.connectPtp',
        ({module, id, socket}: {module: sceNetAdhoc; id: number; socket: PtpSocket}) => {
            if (module.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.endpoint?.peer) return 0;
            if (socket.endpoint) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            if (socket.alerts & SocketAlert.Connect) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            return socket.cancelConnect ? undefined : Errors.ERROR_NET_ADHOC_CONNECTION_REFUSED;
        });

    @nativeFunction(0x9DF81198, 150)
    @I32 sceNetAdhocPtpAccept(@I32 id: number, @PTR mac: Stream | null, @PTR port: Stream | null, @U32 timeout: number,
        @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0 || (mac && mac.available < 6) || (port && port.available < 2)) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const listener = this.ptps.get(id);
        if (!listener) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const pending = listener.pending;
        if (!pending) return Errors.ERROR_NET_ADHOC_NOT_LISTENING;
        thread.manager.clock.advanceMicroseconds(4);
        const accept = sceNetAdhoc.acceptPtp({module: this, id, listener, pending, mac, port, flag, thread});
        return this.pollOrWait(accept, timeout, flag, thread);
    }

    private static readonly acceptPtp = registerStateCallback('adhoc.acceptPtp',
        ({module, id, listener, pending, mac, port, flag, thread}: {
            module: sceNetAdhoc; id: number; listener: PtpSocket; pending: PtpSocket[]; mac: Stream | null;
            port: Stream | null; flag: number; thread: Thread;
        }) => {
            if (module.ptps.get(id) !== listener) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (listener.alerts & SocketAlert.Accept) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!pending.length) return undefined;
            if (module.socketLimitReached()) return Errors.ERROR_NET_ADHOC_NO_SOCKET_IDS;
            const socket = pending.shift()!;
            if (socket.endpoint && !socket.remoteConnection && !flag) {
                thread.manager.clock.advanceMicroseconds(Math.max(0, socket.endpoint.readyAt - thread.manager.clock.microseconds));
            }
            socket.retryEpoch = thread.manager.clock.microseconds;
            const acceptedId = module.nextSocketId++;
            module.ptps.set(acceptedId, socket);
            mac?.writeBytes(socket.peerMac);
            port?.writeUInt16(socket.peerPort);
            return acceptedId;
        });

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
        return this.pollOrWait(sceNetAdhoc.writePtp({
            module: this, id, socket, endpoint, data, length, requested, thread, sent: 0,
        }), timeout, flag, thread);
    }

    private static readonly writePtp = registerStateCallback('adhoc.writePtp',
        (request: {
            module: sceNetAdhoc; id: number; socket: PtpSocket; endpoint: InetTcpEndpoint; data: Stream;
            length: Stream; requested: number; thread: Thread; sent: number;
        }) => {
            const {module, id, socket, endpoint, data, length, requested, thread} = request;
            length.slice().writeInt32(request.sent);
            if (module.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.alerts & SocketAlert.Send) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!endpoint.peer) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            const writable = socket.remoteConnection?.writableBytes ?? endpoint.writableBytes;
            const count = Math.min(requested - request.sent, writable);
            if (requested && !count) return undefined;
            if (!socket.remoteConnection) {
                const extraSegments = Math.max(0, Math.ceil(count / PTP_SEGMENT_PAYLOAD) - 1);
                thread.manager.clock.advanceMicroseconds(92 + count * 0.013 + extraSegments * 85 + (count > 128 ? 18 : 0));
            }
            const bytes = data.readBytes(count).slice();
            if (socket.remoteConnection) {
                socket.remoteConnection.write(bytes);
                module.updatePtpPeer(socket, module.context.netManager.adhocPeers);
            } else {
                if (endpoint.peer) endpoint.peer.readyAt = thread.manager.clock.microseconds + 171;
                endpoint.write(bytes.buffer);
            }
            request.sent += count;
            length.slice().writeInt32(request.sent);
            module.wakeSocketWaiters();
            return request.sent === requested ? 0 : undefined;
        });

    @nativeFunction(0x8BEA2B3E, 150)
    @I32 sceNetAdhocPtpRecv(@I32 id: number, @PTR data: Stream | null, @PTR length: Stream | null,
        @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if (!data || !length || length.available < 4 || (flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const endpoint = socket.endpoint;
        if (!endpoint) return Errors.ERROR_NET_ADHOC_NOT_CONNECTED;
        if (!endpoint.buffered) thread.manager.clock.advanceMicroseconds(2.25);
        const count = Math.min(length.slice().readInt32(), data.available);
        if (count < 0) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        return this.pollOrWait(sceNetAdhoc.readPtp({
            module: this, id, socket, endpoint, data, length, count, flag, thread,
        }), timeout, flag, thread);
    }

    private static readonly readPtp = registerStateCallback('adhoc.readPtp',
        ({module, id, socket, endpoint, data, length, count, flag, thread}: {
            module: sceNetAdhoc; id: number; socket: PtpSocket; endpoint: InetTcpEndpoint; data: Stream;
            length: Stream; count: number; flag: number; thread: Thread;
        }) => {
            if (module.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (socket.alerts & SocketAlert.Receive) return Errors.ERROR_NET_ADHOC_SOCKET_ALERTED;
            if (!endpoint.peer && !endpoint.buffered) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            if (count && !endpoint.buffered) return undefined;
            const received = endpoint.read(count, false, 1);
            if (!received) return undefined;
            if (!socket.remoteConnection) {
                const transfer = flag ? 0 : Math.max(0, endpoint.readyAt - thread.manager.clock.microseconds);
                thread.manager.clock.advanceMicroseconds(transfer + 25 + received.length * 0.0122);
            }
            data.writeBytes(received);
            length.writeInt32(received.length);
            socket.remoteConnection?.read(received.length);
            module.wakeSocketWaiters();
            return 0;
        });

    @nativeFunction(0x9AC2EEAC, 150)
    @I32 sceNetAdhocPtpFlush(@I32 id: number, @U32 timeout: number, @I32 flag: number, @THREAD thread: Thread) {
        if ((flag & ~1) !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        const endpoint = socket.endpoint;
        if (!endpoint) return Errors.ERROR_NET_ADHOC_NOT_CONNECTED;
        if (!flag && !socket.remoteConnection && endpoint.peer) {
            thread.manager.clock.advanceMicroseconds(25 + Math.max(0, endpoint.peer.readyAt - thread.manager.clock.microseconds));
        }
        return this.pollOrWait(sceNetAdhoc.flushPtp({module: this, id, socket, endpoint}), timeout, flag, thread);
    }

    private static readonly flushPtp = registerStateCallback('adhoc.flushPtp',
        ({module, id, socket, endpoint}: {module: sceNetAdhoc; id: number; socket: PtpSocket; endpoint: InetTcpEndpoint}) => {
            if (module.ptps.get(id) !== socket) return Errors.ERROR_NET_ADHOC_SOCKET_DELETED;
            if (!endpoint.peer) return Errors.ERROR_NET_ADHOC_DISCONNECTED;
            return socket.remoteConnection?.inFlight ? undefined : 0;
        });

    @nativeFunction(0x157E6225, 150)
    @I32 sceNetAdhocPtpClose(@I32 id: number, @I32 flag: number) {
        if (!this.partition) return Errors.ERROR_NET_ADHOC_NOT_INITIALIZED;
        if (flag !== 0) return Errors.ERROR_NET_ADHOC_INVALID_ARGUMENT;
        const socket = this.ptps.get(id);
        if (!socket) return Errors.ERROR_NET_ADHOC_INVALID_SOCKET_ID;
        if (socket.endpoint?.peer) this.context.threadManager.clock.advanceMicroseconds(60);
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
        this.context.threadManager.clock.advanceMicroseconds(0.6 + sockets.length * 0.55);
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
            entries.writeUInt32(socket.remoteConnection?.inFlight ?? 0);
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

    private openRemotePtp(socket: PtpSocket, retries: number) {
        socket.remoteSession = Math.floor(Math.random() * 0x100000000);
        const clock = this.context.threadManager.clock;
        // Start the radio handshake after the initial probe has waited for an idle medium.
        socket.cancelConnect = clock.schedule(2400, sceNetAdhoc.retryPtpOpen({module: this, socket, attempts: 1 + Math.max(0, retries)}));
    }

    private static readonly retryPtpOpen = registerStateCallback('adhoc.retryPtpOpen',
        ({module, socket, attempts}: {module: sceNetAdhoc; socket: PtpSocket; attempts: number}) => {
            if (attempts === 0) {
                socket.cancelConnect = undefined;
                module.wakeSocketWaiters();
                return;
            }
            module.sendPtpPacket(socket, PtpMessage.Open, socket.capacity);
            const retry = sceNetAdhoc.retryPtpOpen({module, socket, attempts: attempts - 1});
            socket.cancelConnect = module.context.threadManager.clock.schedule(socket.retryInterval, retry);
        });

    private ptpRetryTimeout(interval: number, retries: number) {
        return Math.min(0x7FFFFFFF, interval * (1 + Math.max(0, retries)));
    }

    private sendPtpPacket(socket: Pick<PtpSocket, 'port' | 'peerPort' | 'peerMac' | 'remoteSession'>, message: PtpMessage,
        payload: number | Uint8Array = 0) {
        if (socket.remoteSession === undefined) return;
        this.context.netManager.send(socket.peerPort, ptpPacketType, socket.peerMac, encodePtp(message, socket.remoteSession, payload), socket.port);
    }

    private receivePtpPacket(packet: NetPacket) {
        const sourcePort = packet.sourcePort;
        if (packet.type !== ptpPacketType || !sourcePort) return;
        const info = decodePtp(packet.payload);
        if (!info) return;
        const socket = this.findRemotePtp(packet.port, sourcePort, packet.mac, info.session);
        if (info.message === PtpMessage.Open) {
            this.acceptRemotePtp(packet.port, sourcePort, packet.mac, info.session, info.value, socket);
            return;
        }
        if (!socket) return;
        switch (info.message) {
            case PtpMessage.Accept:
                if (socket.cancelConnect && info.value <= 0x7FFFFFFF) {
                    this.finishPtpConnection(socket);
                    this.attachRemotePtp(socket, info.value);
                }
                break;
            case PtpMessage.Refuse:
                this.finishPtpConnection(socket);
                break;
            case PtpMessage.Close:
                if (socket.remoteConnection) socket.remoteConnection.endReceive(() => this.finishPtpConnection(socket));
                else this.finishPtpConnection(socket);
                break;
            case PtpMessage.Data:
                socket.remoteConnection?.receive(info.data);
                this.context.threadManager.eventOcurred();
                break;
            case PtpMessage.Acknowledge:
                socket.remoteConnection?.acknowledge(info.value);
                this.updatePtpPeer(socket, this.context.netManager.adhocPeers);
                break;
            case PtpMessage.Read:
                socket.remoteConnection?.releaseRemoteBuffer(info.value);
                break;
        }
        this.wakeSocketWaiters();
    }

    private findRemotePtp(port: number, peerPort: number, mac: Uint8Array, session: number) {
        const address = mac2string(mac);
        for (const socket of this.ptps.values()) {
            if (socket.port !== port) continue;
            const matches = (candidate: PtpSocket) => candidate.remoteSession === session &&
                candidate.peerPort === peerPort && mac2string(candidate.peerMac) === address;
            if (matches(socket)) return socket;
            const pending = socket.pending?.find(matches);
            if (pending) return pending;
        }
        return undefined;
    }

    private acceptRemotePtp(port: number, peerPort: number, peerMac: Uint8Array, session: number, capacity: number,
        existing: PtpSocket | undefined) {
        if (existing) {
            if (existing.endpoint?.peer) this.sendPtpPacket(existing, PtpMessage.Accept, existing.capacity);
            return;
        }
        const listener = Array.from(this.ptps.values()).find(socket => socket.port === port && socket.pending);
        if (!listener?.pending || capacity > 0x7FFFFFFF) {
            this.sendPtpPacket({port, peerPort, peerMac, remoteSession: session}, PtpMessage.Refuse);
            return;
        }
        // A full backlog leaves the caller retrying until a slot opens or its retries expire.
        if (listener.pending.length >= listener.backlog) return;
        const socket: PtpSocket = {
            mac: listener.mac, port, peerMac, peerPort, capacity: listener.capacity, alerts: 0, backlog: 0,
            retryInterval: listener.retryInterval, retryTimeout: listener.retryTimeout, remoteSession: session,
        };
        this.attachRemotePtp(socket, capacity);
        listener.pending.push(socket);
        this.sendPtpPacket(socket, PtpMessage.Accept, socket.capacity);
        this.wakeSocketWaiters();
    }

    private attachRemotePtp(socket: PtpSocket, peerCapacity: number) {
        const clock = this.context.threadManager.clock;
        const connection = new RemotePtpConnection(socket.capacity, peerCapacity, clock,
            (message, payload) => this.sendPtpPacket(socket, message, payload), () => this.wakeSocketWaiters(),
            {data: length => 2450 + length * 1.95, acknowledgement: length => 1300 + length * 0.6});
        socket.remoteConnection = connection;
        socket.endpoint = connection.endpoint;
        socket.retryEpoch = clock.microseconds;
    }

    private updatePtpPeers(peers: AdhocPeer[]) {
        for (const socket of this.ptps.values()) {
            this.updatePtpPeer(socket, peers);
            for (const pending of socket.pending ?? []) this.updatePtpPeer(pending, peers);
        }
        this.wakeSocketWaiters();
    }

    private updatePtpPeer(socket: PtpSocket, peers: AdhocPeer[]) {
        // Peer discovery and transport lifetime are independent. Silence alone does not close an idle PTP socket.
        const oldest = socket.remoteConnection?.oldestUnacknowledgedAt;
        if (oldest === undefined ||
            peers.some(peer => peer.mac.every((byte, index) => byte === socket.peerMac[index]))) {
            socket.cancelPeerTimeout?.();
            socket.cancelPeerTimeout = undefined;
        } else if (!socket.cancelPeerTimeout) {
            const clock = this.context.threadManager.clock;
            const epoch = socket.retryEpoch!;
            // The retry timer runs at a fixed phase and tests the age of the oldest outstanding data.
            const ticks = 1 + Math.floor((oldest + socket.retryTimeout - epoch) / socket.retryInterval);
            const due = epoch + ticks * socket.retryInterval;
            if (due <= clock.eventMicroseconds) {
                this.finishPtpConnection(socket);
                this.wakeSocketWaiters();
            } else {
                socket.cancelPeerTimeout = clock.schedule(due - clock.eventMicroseconds, () => {
                    socket.cancelPeerTimeout = undefined;
                    this.updatePtpPeer(socket, this.context.netManager.adhocPeers);
                });
            }
        }
    }

    private closePtp(socket: PtpSocket) {
        if (socket.remoteSession !== undefined) this.sendPtpPacket(socket, PtpMessage.Close);
        this.finishPtpConnection(socket);
        for (const pending of socket.pending ?? []) this.closePtp(pending);
    }

    private finishPtpConnection(socket: PtpSocket) {
        socket.cancelConnect?.();
        socket.cancelConnect = undefined;
        socket.cancelPeerTimeout?.();
        socket.cancelPeerTimeout = undefined;
        if (socket.remoteConnection) socket.remoteConnection.close();
        else socket.endpoint?.close(false);
    }
}
