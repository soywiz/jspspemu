import type {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {SceKernelErrors} from "../SceKernelErrors";
import type {Thread} from "../manager/thread";
import {InetTcpEndpoint} from "../manager/inet_tcp";
import type {InetLan, InetLanPacket} from '../manager/inet_lan';
import {decodePtp, encodePtp, PtpMessage, RemotePtpConnection} from '../manager/adhoc_ptp';
import {readInetMessage} from "../manager/inet_message";
import {KernelWaitQueue} from "../manager/waitqueue";
import type {MemoryPartition} from '../manager/memory';
import {WlanTransmitQueue} from '../manager/wlan_tx';
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {sceNet, sceNet_lib} from './sceNet';

const AF_INET = 2;
const SOCK_DGRAM = 2;
const SOCK_STREAM = 1;
const SOCK_STREAM_RECORDS = 10;
const LOOPBACK = 0x7f000001;
const SOCKADDR_SIZE = 16;
const EINTR = 4;
const EBADF = 9;
const EAGAIN = 11;
const EACCES = 13;
const EFAULT = 14;
const EINVAL = 22;
const EMFILE = 24;
const ENOSPC = 28;
const EPIPE = 32;
const EOPNOTSUPP = 95;
const ECONNRESET = 104;
const ENOBUFS = 105;
const EAFNOSUPPORT = 106;
const ENOPROTOOPT = 109;
const ECONNREFUSED = 111;
const EADDRINUSE = 112;
const ENETUNREACH = 118;
const EINPROGRESS = 119;
const EALREADY = 120;
const EDESTADDRREQ = 121;
const EMSGSIZE = 122;
const EPROTONOSUPPORT = 123;
const EADDRNOTAVAIL = 125;
const EISCONN = 127;
const ENOTCONN = 128;
const IPPROTO_IP = 0;
const IPPROTO_TCP = 6;
const IP_TTL = 4;
const TCP_NODELAY = 1;
const SOL_SOCKET = 0xffff;
const SO_REUSEADDR = 0x4;
const SO_BROADCAST = 0x20;
const SO_LINGER = 0x80;
const SO_REUSEPORT = 0x200;
const SOCKET_FLAG_OPTIONS = new Set([0x1, SO_REUSEADDR, 0x8, 0x10, SO_BROADCAST, 0x100, SO_REUSEPORT]);
const SO_SNDBUF = 0x1001;
const SO_RCVBUF = 0x1002;
const SO_SNDLOWAT = 0x1003;
const SO_RCVLOWAT = 0x1004;
const SO_SNDTIMEO = 0x1005;
const SO_RCVTIMEO = 0x1006;
const SO_ERROR = 0x1007;
const SO_TYPE = 0x1008;
const SO_NBIO = 0x1009;
const MSG_PEEK = 2;
const MSG_TRUNC = 0x10;
const MSG_WAITALL = 0x40;
const MSG_DONTWAIT = 0x80;
const POLLIN = 0x1;
const POLLOUT = 0x4;
const POLLNVAL = 0x20;
const POLLFD_SIZE = 8;
const UDP_SEND_BUFFER = 9216;
const UDP_RECEIVE_BUFFER = 41600;
const TCP_BUFFER = 16384;
const SOCKET_LOOKUP_US = 4;
const TCP_LOOPBACK_TRANSFER_US = 100;
const TCP_NONBLOCKING_QUEUE_US = 1000;
const TCP_CONNECT_REQUEST_US = 110;
const TCP_CONNECT_REPLY_US = 140;
const TCP_CONNECT_COMPLETE_US = 250;
const TCP_HANDSHAKE_RETRY_US = 500000;
const LAN_CONNECT_TIMEOUT_US = 2500000;
const WLAN_TX_BYTES = 44 * 1024;
const WLAN_UDP_PAYLOAD = 1472;
const SOCKET_BUFFER_LIMIT = 233016;
const SOCKET_LIMIT = 255;
const SOCKET_BITMAP_SIZE = (SOCKET_LIMIT + 1) / 8;
const SOCKET_PROTOCOLS = new Map<number, number>([[1, 6], [2, 17], [3, 0], [6, 17], [10, 6]]);

export function inetErrnoToPspError(errno: number) {
    return errno === 0 ? 0 : 0x80010000 | (errno & 0xffff);
}

interface InetAddress {
    ip: number;
    port: number;
}

interface Datagram {
    data: ArrayBuffer;
    from: InetAddress;
    readyAt?: number;
}

interface InetSocket {
    type: number;
    bound?: InetAddress;
    peer?: InetAddress;
    pendingError: number;
    endpoint?: InetTcpEndpoint;
    lanTcp?: LanTcpSession;
    listener?: {capacity: number; pending: InetSocket[]};
    connectFailed: boolean;
    connectPending: boolean;
    shutdownDirections: number;
    sendBuffer: number;
    receiveBuffer: number;
    sendLowWater: number;
    receiveLowWater: number;
    sendTimeout: number;
    receiveTimeout: number;
    lingerSeconds: number;
    flags: number;
    ipTtl: number;
    tcpNoDelay: number;
    nonblocking: number;
    datagrams: Datagram[];
    queuedBytes: number;
}

interface LanTcpSession {
    key: string;
    socket: InetSocket;
    peer: InetAddress;
    id: number;
    localPort: number;
    lan: InetLan;
    transport?: RemotePtpConnection;
    cancelTimeout?: () => void;
    closing?: 'write' | 'all';
    client?: {
        request: Uint8Array;
        receive: (bytes: Uint8Array) => void;
        disconnect: () => void;
    };
}

interface InetWait {
    check: () => number | undefined;
    socketId?: number;
}

export interface InetTcpClient {
    readonly id: number;
    readonly socket: InetSocket;
}

export class sceNetInet {
    private initialized = false;
    private errno = new WeakMap<Thread, number>();
    private readonly sockets = new Map<number, InetSocket>();
    private socketBitmap?: MemoryPartition;
    private readonly waiters = new KernelWaitQueue<InetWait>(this, 'sceNetInet');
    private nextSocket = 1;
    private nextPort = 49152;
    private wakingWaiters = false;
    private nextLanSession = 1;
    private readonly lanSessions = new Map<string, LanTcpSession>();
    private readonly lanTcpClientPorts = new Set<number>();
    private readonly lanDatagramClients = new Map<number, {
        lan: InetLan;
        receive: (packet: InetLanPacket) => void;
        disconnect: () => void;
    }>();
    private readonly wirelessTx = new WlanTransmitQueue(WLAN_TX_BYTES);

    constructor(private context: EmulatorContext) {
        const network = context.netManager;
        network.inet = this;
        if (network.lan) this.attachLan(network.lan);
    }

    attachLan(lan: InetLan) {
        lan.onPacket.add(packet => {
            if (this.context.netManager.lan !== lan || !lan.lease) return;
            if (packet.protocol === 'udp') {
                const client = this.lanDatagramClients.get(packet.port);
                if (client?.lan === lan) {
                    client.receive(packet);
                    return;
                }
            }
            if (packet.protocol === 'tcp') {
                if (this.initialized || this.lanTcpClientPorts.size) this.receiveLanTcp(lan, packet);
            } else if (this.initialized) {
                const target = this.matchingSocket(SOCK_DGRAM, lan.lease.ip, packet.port);
                if (target) this.enqueueDatagram(target, {ip: packet.from, port: packet.sourcePort}, packet.data.slice().buffer);
            }
        });
        lan.onDeparture.add(ip => this.disconnectLan(lan, ip));
    }

    disconnectLan(lan: InetLan, ip?: number) {
        if (ip === undefined) {
            this.wirelessTx.clear();
            for (const [port, client] of this.lanDatagramClients) {
                if (client.lan !== lan) continue;
                this.lanDatagramClients.delete(port);
                client.disconnect();
            }
        }
        for (const session of this.lanSessions.values()) {
            if (session.lan !== lan || (ip !== undefined && session.peer.ip !== ip)) continue;
            if (session.socket.connectPending) this.refuseLanConnect(session);
            else this.releaseLanTcp(session, false);
        }
        this.wakeWaiters();
    }

    openLanDatagramClient(lan: InetLan, receive: (packet: InetLanPacket) => void, disconnect: () => void) {
        if (this.context.netManager.lan !== lan || !lan.lease) return;
        const port = this.allocatePort(SOCK_DGRAM, lan.lease.ip);
        const client = {lan, receive, disconnect};
        this.lanDatagramClients.set(port, client);
        return {port, close: () => {
            if (this.lanDatagramClients.get(port) === client) this.lanDatagramClients.delete(port);
        }};
    }

    openLanTcpClient(lan: InetLan, ip: number, port: number, request: Uint8Array,
        receive: (bytes: Uint8Array) => void, disconnect: () => void) {
        if (this.context.netManager.lan !== lan || !lan.lease || !lan.isOnNetwork(ip) || lan.isBroadcast(ip) ||
            this.lanTcpClientPorts.size >= SOCKET_LIMIT) return;
        const socket = this.createSocket(SOCK_STREAM);
        const localPort = this.allocatePort(SOCK_STREAM, lan.lease.ip);
        socket.bound = {ip: lan.lease.ip, port: localPort};
        socket.peer = {ip, port};
        socket.connectPending = true;
        const session = this.registerLanTcp(lan, socket, this.nextLanSession++ >>> 0);
        session.client = {request, receive, disconnect};
        this.lanTcpClientPorts.add(localPort);
        this.sendLanTcp(session, PtpMessage.Open, socket.receiveBuffer);
        return (reset: boolean) => {
            if (socket.lanTcp !== session) return;
            this.sendLanTcp(session, PtpMessage.Close, reset ? 2 : 0);
            this.releaseLanTcp(session, reset, false);
        };
    }

    @nativeFunction(0x17943399, 150)
    @I32 sceNetInetInit() {
        if (this.initialized) return SceKernelErrors.ERROR_NET_INET_ALREADY_INITIALIZED;
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        if (net?.hasMemoryPool) {
            const bitmap = net.allocatePoolMemory(SOCKET_BITMAP_SIZE, 'sceNetInet descriptors');
            if (!bitmap) return SceKernelErrors.ERROR_NET_NO_SPACE;
            this.socketBitmap = bitmap;
            this.context.memory.memset(bitmap.low, 0, SOCKET_BITMAP_SIZE);
        }
        this.initialized = true;
        this.errno = new WeakMap();
        this.context.threadManager.clock.advanceMicroseconds(690);
        return 0;
    }

    @nativeFunction(0xA9ED66B9, 150)
    @I32 sceNetInetTerm() {
        this.terminate();
        this.context.threadManager.clock.advanceMicroseconds(142);
        return 0;
    }

    terminate() {
        this.initialized = false;
        this.errno = new WeakMap();
        const sockets = Array.from(this.sockets.values());
        this.sockets.clear();
        for (const socket of sockets) {
            this.closeSocket(socket, true);
            for (const pending of socket.listener?.pending ?? []) this.closeSocket(pending, true);
        }
        for (const session of this.lanSessions.values()) {
            this.sendLanTcp(session, PtpMessage.Close, 2);
            this.releaseLanTcp(session, true);
        }
        if (this.socketBitmap?.allocated) this.socketBitmap.deallocate();
        this.socketBitmap = undefined;
        this.wirelessTx.clear();
        this.nextSocket = 1;
        this.nextPort = 49152;
        const waiting = this.waiters.entries.length > 0;
        this.wakeWaiters();
        // Poll and select with no descriptors are still waiting after every socket closes.
        for (const waiter of this.waiters.entries.slice()) {
            waiter.finish(this.fail(waiter.thread, EINTR));
        }
        return waiting;
    }

    private hasNetworkStackSpace(thread: Thread) {
        return (thread.state.SP >>> 0) - thread.stackPartition.low >= 0xff0;
    }

    private get netLibrary() { return this.context.moduleManager.getInitializedInstance('sceNet_lib', sceNet_lib); }

    private getErrno(thread: Thread) { return this.netLibrary?.getThreadErrno(thread.id) ?? this.errno.get(thread); }

    private setErrno(thread: Thread, errno: number) {
        if (this.netLibrary?.sceNetSetThreadErrno(errno, thread) !== 0) this.errno.set(thread, errno);
    }

    private fail(thread: Thread, errno: number) {
        this.setErrno(thread, errno);
        return -1;
    }

    private succeed(thread: Thread, result = 0) {
        this.setErrno(thread, 0);
        return result;
    }

    private socketForCall(id: number, thread: Thread, work = SOCKET_LOOKUP_US) {
        const socket = this.sockets.get(id);
        const lookup = socket && this.sockets.size > 9 ? Math.floor(this.socketPosition(id) / 9) : 0;
        thread.manager.clock.advanceMicroseconds(socket ? work + lookup : SOCKET_LOOKUP_US);
        return socket;
    }

    private socketPosition(id: number) {
        let position = 0;
        for (const candidate of this.sockets.keys()) {
            if (candidate === id) return position;
            position++;
        }
        return 0;
    }

    abortThread(thread: Thread) {
        this.waiters.cleanup();
        for (const waiter of this.waiters.entries.slice()) {
            if (waiter.thread === thread) waiter.finish(this.fail(thread, EINTR));
        }
    }

    freeThreadInfo(thread: Thread) { this.errno.delete(thread); }

    private wakeWaiters() {
        if (this.wakingWaiters) return;
        this.waiters.cleanup();
        this.wakingWaiters = true;
        try {
            let completed: boolean;
            do {
                completed = false;
                for (const waiter of this.waiters.entries.slice()) {
                    const result = waiter.value.check();
                    if (result !== undefined) {
                        waiter.finish(result);
                        completed = true;
                    }
                }
            } while (completed);
        } finally {
            this.wakingWaiters = false;
        }
    }

    private createSocket(type: number): InetSocket {
        return {
            type, datagrams: [], queuedBytes: 0, pendingError: 0, flags: 0, nonblocking: 0,
            connectFailed: false, connectPending: false, shutdownDirections: 0, sendTimeout: 0, receiveTimeout: 0, lingerSeconds: 0,
            sendLowWater: 2048, receiveLowWater: 1, ipTtl: 64, tcpNoDelay: 0,
            sendBuffer: type === SOCK_DGRAM ? UDP_SEND_BUFFER : TCP_BUFFER,
            receiveBuffer: type === SOCK_DGRAM ? UDP_RECEIVE_BUFFER : TCP_BUFFER,
        };
    }

    private registerSocket(socket: InetSocket, thread: Thread) {
        if (this.sockets.size >= SOCKET_LIMIT) return this.fail(thread, EMFILE);
        let id = this.nextSocket;
        while (this.hasSocketId(id)) {
            id = id % SOCKET_LIMIT + 1;
            if (id === this.nextSocket) break;
        }
        // The socket records remain authoritative if guest RAM contains stale bits.
        while (this.sockets.has(id)) id = id % SOCKET_LIMIT + 1;
        this.nextSocket = id % SOCKET_LIMIT + 1;
        this.sockets.set(id, socket);
        this.setSocketId(id, true);
        return this.succeed(thread, id);
    }

    private hasSocketId(id: number) {
        const bitmap = this.socketBitmap;
        if (!bitmap?.allocated) return this.sockets.has(id);
        const flags = this.context.memory.lwu(bitmap.low + (id >>> 5) * 4);
        return (flags & (1 << (id & 31))) !== 0;
    }

    private setSocketId(id: number, used: boolean) {
        const bitmap = this.socketBitmap;
        if (!bitmap?.allocated) return;
        const memory = this.context.memory;
        const address = bitmap.low + (id >>> 5) * 4;
        const mask = 1 << (id & 31);
        const flags = memory.lwu(address);
        memory.sw(address, used ? flags | mask : flags & ~mask);
    }

    @nativeFunction(0x8B7B220F, 150)
    @I32 sceNetInetSocket(@I32 family: number, @I32 type: number, @I32 protocol: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (!this.initialized) return this.fail(thread, SceKernelErrors.ERROR_NET_NO_SPACE);
        const supported = SOCKET_PROTOCOLS.get(type);
        if (family !== AF_INET || supported === undefined || (protocol !== 0 && protocol !== supported)) {
            return this.fail(thread, EPROTONOSUPPORT);
        }
        // Approximate the measured PSP kernel work of allocating a socket and its protocol state.
        thread.manager.clock.advanceMicroseconds(type === SOCK_STREAM || type === SOCK_STREAM_RECORDS ? 45 : 32);
        return this.registerSocket(this.createSocket(type), thread);
    }

    @nativeFunction(0x8D7284EA, 150)
    @I32 sceNetInetClose(@I32 socket: number, @THREAD thread: Thread) {
        return this.close(socket, false, thread);
    }

    @nativeFunction(0x805502DD, 150)
    @I32 sceNetInetCloseWithRST(@I32 socket: number, @THREAD thread: Thread) {
        return this.close(socket, true, thread);
    }

    private close(id: number, reset: boolean, thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, reset ? 32 : 21);
        if (!socket) return this.fail(thread, EBADF);
        if (socket.endpoint) thread.manager.clock.advanceMicroseconds(reset ? 62 : 54);
        else if (!reset && (socket.type === SOCK_STREAM || socket.type === SOCK_STREAM_RECORDS)) thread.manager.clock.advanceMicroseconds(15);
        this.removeSocket(id, socket, reset || Boolean((socket.flags & SO_LINGER) && !socket.lingerSeconds));
        return this.succeed(thread);
    }

    private removeSocket(id: number, socket: InetSocket, reset: boolean) {
        this.sockets.delete(id);
        this.setSocketId(id, false);
        this.closeSocket(socket, reset);
        for (const waiting of socket.listener?.pending ?? []) this.closeSocket(waiting, true);
        socket.listener = undefined;
        this.wakeWaiters();
    }

    openTcpClient(thread: Thread, sendTimeout: number, receiveTimeout: number): InetTcpClient | undefined {
        const id = this.sceNetInetSocket(AF_INET, SOCK_STREAM, IPPROTO_TCP, thread);
        const socket = this.sockets.get(id);
        if (!socket) return;
        const client = {id, socket};
        this.setTcpClientTimeouts(client, sendTimeout, receiveTimeout);
        return client;
    }

    setTcpClientTimeouts(client: InetTcpClient, sendTimeout: number, receiveTimeout: number) {
        client.socket.sendTimeout = sendTimeout;
        client.socket.receiveTimeout = receiveTimeout;
    }

    isTcpClientIdle(client: InetTcpClient) {
        const {id, socket} = client;
        const endpoint = socket.endpoint;
        return this.sockets.get(id) === socket && !!endpoint && endpoint.sendOpen && endpoint.receiveOpen &&
            !endpoint.endOfStream && !endpoint.reset && endpoint.buffered === 0 && this.writableBytes(socket, endpoint) >= 0;
    }

    connectTcpClient(client: InetTcpClient, ip: number, port: number, timeout: number, thread: Thread) {
        const {id, socket} = client;
        if (this.sockets.get(id) !== socket) return this.fail(thread, EBADF);
        if (this.isLoopback(ip)) return this.connectStream(id, socket, {ip, port}, thread);
        const lan = this.context.netManager.lan;
        if (!lan?.isOnNetwork(ip)) return this.fail(thread, ENETUNREACH);
        return this.connectLanTcp(lan, id, socket, {ip, port}, thread, timeout);
    }

    writeTcpClient(client: InetTcpClient, input: Stream, thread: Thread) {
        if (this.sockets.get(client.id) !== client.socket) return this.fail(thread, EBADF);
        return this.sendStream(client.id, client.socket, input, input.available, 0, thread);
    }

    readTcpClient(client: InetTcpClient, output: Stream, thread: Thread) {
        if (this.sockets.get(client.id) !== client.socket) return this.fail(thread, EBADF);
        if (!client.socket.endpoint) return this.fail(thread, ENOTCONN);
        return this.receive(client.id, client.socket, output.available, 0, bytes => output.writeBytes(bytes), thread);
    }

    closeTcpClient(client: InetTcpClient, reset: boolean) {
        if (this.sockets.get(client.id) === client.socket) this.removeSocket(client.id, client.socket, reset);
    }

    tcpClientTimedOut(thread: Thread) {
        return this.getErrno(thread) === EAGAIN;
    }

    private closeSocket(socket: InetSocket, reset: boolean) {
        const session = socket.lanTcp;
        if (!session) return socket.endpoint?.close(reset);
        if (reset || !session.transport) {
            this.sendLanTcp(session, PtpMessage.Close, 2);
            this.releaseLanTcp(session, reset);
        } else {
            session.closing = 'all';
            this.finishLanWrite(session);
        }
    }

    private matchingSocket(type: number, ip: number, port: number) {
        let fallback: InetSocket | undefined;
        for (const socket of this.sockets.values()) {
            const address = socket.bound;
            if (socket.type !== type || address?.port !== port) continue;
            if (ip === address.ip) return socket;
            if (!ip || !address.ip) fallback ??= socket;
        }
        return fallback;
    }

    private allocatePort(type: number, ip: number) {
        let port: number;
        do {
            port = this.nextPort;
            this.nextPort = port === 65535 ? 49152 : port + 1;
        } while (this.matchingSocket(type, ip, port) || this.hasLanClientPort(type, port));
        return port;
    }

    private hasLanClientPort(type: number, port: number) {
        return type === SOCK_DGRAM ? this.lanDatagramClients.has(port) :
            type === SOCK_STREAM && this.lanTcpClientPorts.has(port);
    }

    private isLoopback(ip: number) {
        return ip >>> 24 === 127;
    }

    private canRead(socket: InetSocket) {
        const endpoint = socket.endpoint;
        return socket.datagrams.length !== 0 || socket.pendingError !== 0 ||
            Boolean(socket.listener?.pending.length || endpoint?.endOfStream ||
                (endpoint && endpoint.buffered >= Math.min(socket.receiveLowWater, socket.receiveBuffer)));
    }

    private canWrite(socket: InetSocket) {
        const endpoint = socket.endpoint;
        return socket.type === SOCK_DGRAM || socket.pendingError !== 0 ||
            Boolean(endpoint && (endpoint.endOfStream || this.writableBytes(socket, endpoint) >= Math.min(socket.sendLowWater, socket.sendBuffer)));
    }

    private writableBytes(socket: InetSocket, endpoint: InetTcpEndpoint) {
        const writable = endpoint.writableBytes;
        const transport = socket.lanTcp?.transport;
        return transport && writable >= 0 ? Math.max(0, socket.sendBuffer - transport.inFlight) : writable;
    }

    private isStream(socket: InetSocket) {
        return socket.type === SOCK_STREAM || socket.type === SOCK_STREAM_RECORDS;
    }

    private canWait(thread: Thread) {
        return !thread.state.insideInterrupt && thread.state.IC && thread.manager.dispatchEnabled;
    }

    private serviceIngress(socket: InetSocket, thread: Thread) {
        const ready = socket.endpoint?.readyAt ?? socket.datagrams[0]?.readyAt;
        if (ready === undefined) return;
        const clock = thread.manager.clock;
        if (ready > clock.microseconds) clock.advanceMicroseconds(ready - clock.microseconds);
    }

    private readinessWork(count: number, firstId: number, scannedWords = 0) {
        const leadingSockets = this.socketPosition(firstId);
        // Traversing PCB chains gets more expensive once their hot entries no longer fit in cache.
        const overflow = Math.max(0, count - 16);
        const scan = scannedWords ? 2 + scannedWords * 2 + Math.min(count, 32) * 0.85 - Math.max(0, count - 32) * 0.5 : 0;
        return 9 + count * (2.5 + 0.053 * count + leadingSockets / 5) + overflow ** 3 * 0.003 + scan;
    }

    private waitForSocket(thread: Thread, socketId: number, check: () => number | undefined, timeout: number) {
        return this.waiters.wait(thread, {socketId, check}, timeout || null, AcceptCallbacks.NO, {
            timeoutResult: -1,
            timeout: () => { this.setErrno(thread, EAGAIN); },
        });
    }

    @nativeFunction(0x1A33F9AE, 150)
    @I32 sceNetInetBind(@I32 id: number, @PTR input: Stream | null, @I32 length: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 35);
        if (!socket) return this.fail(thread, EBADF);
        if (socket.bound || length !== SOCKADDR_SIZE) return this.fail(thread, EINVAL);
        if (!input || input.available < length) return this.fail(thread, EFAULT);
        const address = readAddress(input);
        if (!address || (address.ip !== 0 && !this.isLoopback(address.ip) && address.ip !== this.context.netManager.lan?.lease?.ip)) {
            return this.fail(thread, EADDRNOTAVAIL);
        }
        if (!this.isLoopback(address.ip) && this.hasLanClientPort(socket.type, address.port)) {
            return this.fail(thread, EADDRINUSE);
        }
        for (const other of this.sockets.values()) {
            const bound = other.bound;
            if (other.type !== socket.type || bound?.port !== address.port) continue;
            if (socket.flags & other.flags & SO_REUSEPORT) continue;
            if (address.ip !== bound.ip && ((address.ip && bound.ip) || (socket.flags & SO_REUSEADDR))) continue;
            return this.fail(thread, EADDRINUSE);
        }
        if (!address.port) address.port = this.allocatePort(socket.type, address.ip);
        socket.bound = address;
        return this.succeed(thread);
    }

    @nativeFunction(0x162E6FD5, 150)
    @I32 sceNetInetGetsockname(@I32 id: number, @PTR output: Stream | null, @PTR length: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 26);
        if (!socket) return this.fail(thread, EBADF);
        if (!output || !length || !writeAddress(output, length, socket.bound ?? {ip: 0, port: 0})) return this.fail(thread, EFAULT);
        return this.succeed(thread);
    }

    @nativeFunction(0xD10A1A7A, 150)
    @I32 sceNetInetListen(@I32 id: number, @I32 backlog: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 9);
        if (!socket) return this.fail(thread, EBADF);
        if (!this.isStream(socket)) return this.fail(thread, EOPNOTSUPP);
        if (socket.shutdownDirections === 3) return this.fail(thread, EINVAL);
        if (socket.endpoint) return this.succeed(thread);
        socket.bound ??= {ip: 0, port: this.allocatePort(socket.type, 0)};
        // BSD admits another completed connection while the queue is at most 150% of the backlog.
        const capacity = Math.min(SOCKET_LIMIT, Math.floor(Math.max(0, backlog) * 1.5) + 1);
        if (socket.listener) socket.listener.capacity = capacity;
        else socket.listener = {capacity, pending: []};
        return this.succeed(thread);
    }

    @nativeFunction(0xDB094E1B, 150)
    @I32 sceNetInetAccept(@I32 id: number, @PTR output: Stream | null, @PTR length: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread);
        if (!socket) return this.fail(thread, EBADF);
        if (!this.isStream(socket)) return this.fail(thread, EOPNOTSUPP);
        const listener = socket.listener;
        if (!listener || !socket.bound) return this.fail(thread, EINVAL);
        const accept = () => {
            if (this.sockets.get(id) !== socket) return this.fail(thread, EBADF);
            const child = listener.pending[0];
            if (!child) return undefined;
            if (this.sockets.size >= SOCKET_LIMIT) return this.fail(thread, EMFILE);
            if (output && (!length || !writeAddress(output, length, child.peer!))) return this.fail(thread, EFAULT);
            listener.pending.shift();
            thread.manager.clock.advanceMicroseconds(output ? 38 : 37);
            return this.registerSocket(child, thread);
        };
        const result = accept();
        if (result !== undefined) return result;
        if (socket.nonblocking || !this.canWait(thread)) return this.fail(thread, EAGAIN);
        return this.waiters.wait(thread, {socketId: id, check: accept}, null, AcceptCallbacks.NO);
    }

    @nativeFunction(0x410B34AA, 150)
    @I32 sceNetInetConnect(@I32 id: number, @PTR input: Stream | null, @I32 length: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread);
        if (!socket) return this.fail(thread, EBADF);
        if (socket.type !== SOCK_DGRAM && !this.isStream(socket)) return this.fail(thread, EOPNOTSUPP);
        if (length !== SOCKADDR_SIZE) return this.fail(thread, EINVAL);
        if (!input || input.available < length) return this.fail(thread, EFAULT);
        const address = readAddress(input);
        if (!address) return this.fail(thread, EAFNOSUPPORT);
        const loopback = this.isLoopback(address.ip);
        const lan = this.context.netManager.lan;
        if (!loopback && !lan?.isOnNetwork(address.ip)) return this.fail(thread, ENETUNREACH);
        if (this.isStream(socket)) {
            return loopback ? this.connectStream(id, socket, address, thread) : this.connectLanTcp(lan!, id, socket, address, thread);
        }
        thread.manager.clock.advanceMicroseconds(26);
        const sourceIp = loopback ? LOOPBACK : lan!.lease!.ip;
        socket.bound ??= {ip: sourceIp, port: this.allocatePort(socket.type, sourceIp)};
        if (!socket.bound.ip) socket.bound.ip = sourceIp;
        socket.peer = address;
        socket.pendingError = 0;
        return this.succeed(thread);
    }

    private lanTcpKey(peer: InetAddress, port: number, id: number) { return `${peer.ip}:${peer.port}:${port}:${id}`; }

    private connectLanTcp(lan: InetLan, id: number, socket: InetSocket, address: InetAddress, thread: Thread,
                          timeout = LAN_CONNECT_TIMEOUT_US) {
        if (socket.type !== SOCK_STREAM || socket.listener) return this.fail(thread, EOPNOTSUPP);
        if (socket.shutdownDirections === 3 || socket.connectFailed) return this.fail(thread, EINVAL);
        if (socket.connectPending) return this.fail(thread, EALREADY);
        if (socket.endpoint) return this.fail(thread, EISCONN);
        const ip = lan.lease!.ip;
        socket.bound ??= {ip, port: this.allocatePort(socket.type, ip)};
        if (socket.bound.ip && socket.bound.ip !== ip) return this.fail(thread, EADDRNOTAVAIL);
        socket.bound.ip = ip;
        socket.peer = address;
        socket.connectPending = true;
        const session = this.registerLanTcp(lan, socket, this.nextLanSession++ >>> 0);
        session.cancelTimeout = thread.manager.clock.schedule(timeout, () => {
            this.refuseLanConnect(session);
            this.wakeWaiters();
        });
        this.sendLanTcp(session, PtpMessage.Open, socket.receiveBuffer);
        if (socket.nonblocking || !this.canWait(thread)) return this.fail(thread, EINPROGRESS);
        return this.waiters.wait(thread, {socketId: id, check: () => {
            if (this.sockets.get(id) !== socket) return this.fail(thread, EBADF);
            if (socket.connectPending) return undefined;
            return socket.endpoint ? this.succeed(thread) : this.fail(thread, ECONNREFUSED);
        }}, null, AcceptCallbacks.NO);
    }

    private registerLanTcp(lan: InetLan, socket: InetSocket, id: number) {
        const peer = socket.peer!, localPort = socket.bound!.port;
        const key = this.lanTcpKey(peer, localPort, id);
        const session: LanTcpSession = {key, socket, peer, id, localPort, lan};
        this.lanSessions.set(key, session);
        socket.lanTcp = session;
        return session;
    }

    private sendLanTcp(session: LanTcpSession, message: PtpMessage, data: number | Uint8Array = 0) {
        session.lan.send('tcp', session.peer.ip, session.localPort, session.peer.port, encodePtp(message, session.id, data));
    }

    private establishLanTcp(session: LanTcpSession, capacity: number) {
        const socket = session.socket;
        session.cancelTimeout?.();
        session.cancelTimeout = undefined;
        session.transport = new RemotePtpConnection(socket.receiveBuffer, Math.min(capacity, SOCKET_BUFFER_LIMIT),
            this.context.threadManager.clock, (message, data) => this.sendLanTcp(session, message, data), () => {
                this.deliverLanTcpClient(session);
                this.wakeWaiters();
            });
        socket.endpoint = session.transport.endpoint;
        socket.connectPending = false;
        if (session.client) session.transport.write(session.client.request);
    }

    private deliverLanTcpClient(session: LanTcpSession) {
        const {client, transport} = session;
        if (!client || !transport?.endpoint.buffered) return;
        const data = transport.endpoint.read(transport.endpoint.buffered, false, 1)!;
        transport.read(data.length);
        client.receive(data);
    }

    private receiveLanTcp(lan: InetLan, packet: InetLanPacket) {
        const segment = decodePtp(packet.data);
        if (!segment) return;
        const {message, session: id, value, data} = segment;
        const peer = {ip: packet.from, port: packet.sourcePort};
        const session = this.lanSessions.get(this.lanTcpKey(peer, packet.port, id));
        if (message === PtpMessage.Open) {
            if (session || !this.initialized) return;
            const ip = lan.lease!.ip;
            const listener = Array.from(this.sockets.values()).find(socket =>
                socket.type === SOCK_STREAM && socket.listener && socket.bound?.port === packet.port &&
                (!socket.bound.ip || socket.bound.ip === ip))?.listener;
            if (!listener || listener.pending.length >= listener.capacity || !value) {
                lan.send('tcp', peer.ip, packet.port, peer.port, encodePtp(PtpMessage.Refuse, id));
                return;
            }
            const child = this.createSocket(SOCK_STREAM);
            child.bound = {ip, port: packet.port};
            child.peer = peer;
            const accepted = this.registerLanTcp(lan, child, id);
            this.establishLanTcp(accepted, value);
            listener.pending.push(child);
            this.sendLanTcp(accepted, PtpMessage.Accept, child.receiveBuffer);
        } else if (session) {
            const transport = session.transport;
            if (message === PtpMessage.Accept && !transport && value) this.establishLanTcp(session, value);
            else if (message === PtpMessage.Refuse && !transport) this.refuseLanConnect(session);
            else if (transport) {
                switch (message) {
                    case PtpMessage.Data: transport.receive(data); break;
                    case PtpMessage.Acknowledge: transport.acknowledge(value); this.finishLanWrite(session); break;
                    case PtpMessage.Read: transport.releaseRemoteBuffer(value); break;
                    case PtpMessage.Close:
                        if (value === 2) this.releaseLanTcp(session, true);
                        else transport.endReceive(() => {
                            if (value === 1 && !session.client) transport.endpoint.endOfStream = true;
                            else this.releaseLanTcp(session, false);
                            this.wakeWaiters();
                        });
                        break;
                }
            }
        }
        this.wakeWaiters();
    }

    private refuseLanConnect(session: LanTcpSession) {
        session.socket.connectFailed = true;
        session.socket.pendingError = ECONNREFUSED;
        this.releaseLanTcp(session, false);
    }

    private finishLanWrite(session: LanTcpSession) {
        if (!session.closing || session.transport?.inFlight) return;
        const closing = session.closing;
        session.closing = undefined;
        this.sendLanTcp(session, PtpMessage.Close, closing === 'write' ? 1 : 0);
        if (closing === 'all') this.releaseLanTcp(session, false);
    }

    private releaseLanTcp(session: LanTcpSession, reset: boolean, notifyClient = true) {
        const {client, transport} = session;
        this.lanSessions.delete(session.key);
        session.cancelTimeout?.();
        session.socket.connectPending = false;
        session.socket.lanTcp = undefined;
        if (client) this.lanTcpClientPorts.delete(session.localPort);
        if (client && notifyClient && !reset && transport?.endpoint.buffered) {
            client.receive(transport.endpoint.read(transport.endpoint.buffered, false, 1)!);
        }
        session.client = undefined;
        transport?.close();
        if (reset && session.socket.endpoint) session.socket.endpoint.reset = true;
        if (notifyClient) client?.disconnect();
    }

    private connectStream(id: number, socket: InetSocket, address: InetAddress, thread: Thread) {
        if (socket.shutdownDirections === 3 || socket.connectFailed) return this.fail(thread, EINVAL);
        if (socket.listener) return this.fail(thread, EOPNOTSUPP);
        if (socket.connectPending) return this.fail(thread, EALREADY);
        if (socket.endpoint) return this.fail(thread, EISCONN);
        const clock = thread.manager.clock;
        clock.advanceMicroseconds(TCP_CONNECT_REQUEST_US - SOCKET_LOOKUP_US);
        const listeners = Array.from(this.sockets.values()).filter(candidate => {
            const bound = candidate.bound;
            return candidate.listener && bound?.port === address.port &&
                (!bound.ip || bound.ip === address.ip);
        });
        const matching = listeners.filter(candidate => candidate.type === socket.type);
        const listeningSocket = matching.find(candidate => candidate.bound?.ip === address.ip) ?? matching[0];
        const listener = listeningSocket?.listener;
        if (!listener || (!socket.nonblocking && listener.pending.length >= listener.capacity)) {
            if (socket.nonblocking) {
                socket.connectPending = true;
                // Different stream types do not complete a handshake on the PSP.
                if (!listeners.length) {
                    thread.manager.clock.schedule(500, () => {
                        if (this.sockets.get(id) !== socket || !socket.connectPending) return;
                        socket.connectPending = false;
                        socket.connectFailed = true;
                        socket.pendingError = ECONNREFUSED;
                        this.wakeWaiters();
                    });
                }
                return this.fail(thread, EINPROGRESS);
            }
            clock.advanceMicroseconds(TCP_CONNECT_REPLY_US);
            socket.connectFailed = true;
            return this.fail(thread, ECONNREFUSED);
        }
        socket.bound ??= {ip: LOOPBACK, port: this.allocatePort(socket.type, LOOPBACK)};
        if (!socket.bound.ip) socket.bound.ip = LOOPBACK;
        socket.peer = address;
        const child = this.createSocket(socket.type);
        child.bound = address;
        child.peer = socket.bound;
        const keepRecords = socket.type === SOCK_STREAM_RECORDS;
        const client = socket.endpoint = new InetTcpEndpoint(socket.receiveBuffer, keepRecords, socket.sendBuffer);
        const server = child.endpoint = new InetTcpEndpoint(child.receiveBuffer, keepRecords, child.sendBuffer);
        client.peer = server;
        server.peer = client;
        if (!socket.nonblocking) clock.advanceMicroseconds(TCP_CONNECT_REPLY_US + TCP_CONNECT_COMPLETE_US);
        const enqueue = () => {
            if (this.sockets.get(id) !== socket) return;
            if (listeningSocket.listener !== listener) {
                server.close(true);
            } else if (listener.pending.length < listener.capacity) {
                listener.pending.push(child);
            } else {
                // The client saw the SYN-ACK, but the listener's queue dropped the final ACK.
                clock.schedule(TCP_HANDSHAKE_RETRY_US, enqueue);
                return;
            }
            this.wakeWaiters();
        };
        enqueue();
        return socket.nonblocking ? this.fail(thread, EINPROGRESS) : this.succeed(thread);
    }

    @nativeFunction(0x4CFE4E56, 150)
    @I32 sceNetInetShutdown(@I32 id: number, @I32 how: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 11);
        if (!socket) return this.fail(thread, EBADF);
        if (how < 0 || how > 2) return this.fail(thread, EINVAL);
        if (!socket.endpoint && how === 2 && socket.shutdownDirections === 3) return this.fail(thread, EINVAL);
        if (socket.endpoint && how !== 0) thread.manager.clock.advanceMicroseconds(50);
        socket.shutdownDirections |= how + 1;
        socket.endpoint?.shutdown(how !== 1, how !== 0);
        if (socket.lanTcp && how !== 0) {
            socket.lanTcp.closing = 'write';
            this.finishLanWrite(socket.lanTcp);
        }
        this.wakeWaiters();
        return this.succeed(thread);
    }

    @nativeFunction(0x80A21ABD, 150)
    @I32 sceNetInetSocketAbort(@I32 id: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 7);
        if (!socket) return this.fail(thread, EBADF);
        if (socket.connectPending && socket.lanTcp) this.closeSocket(socket, true);
        socket.connectPending = false;
        this.waiters.cleanup();
        for (const waiter of this.waiters.entries.slice()) {
            if (waiter.value.socketId === id) waiter.finish(this.fail(waiter.thread, EINTR));
        }
        return this.succeed(thread);
    }

    @nativeFunction(0x39B0C7D3, 150)
    @I32 sceNetInetGetUdpcbstat(@PTR size: Stream | null, @U32 output: number, @THREAD thread: Thread) {
        return this.writeSocketStats(size, output, false, thread);
    }

    @nativeFunction(0xB3888AD4, 150)
    @I32 sceNetInetGetTcpcbstat(@PTR size: Stream | null, @U32 output: number, @THREAD thread: Thread) {
        return this.writeSocketStats(size, output, true, thread);
    }

    private writeSocketStats(size: Stream | null, output: number, tcp: boolean, thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (!size || size.available < 4) return this.fail(thread, EFAULT);
        const capacity = size.slice().readInt32();
        if (output && capacity < 0) return this.fail(thread, EINVAL);
        const sockets = Array.from(this.sockets.values()).filter(socket =>
            tcp ? this.isStream(socket) : socket.type === SOCK_DGRAM).reverse();
        const entrySize = tcp ? 28 : 24;
        const count = output ? Math.min(sockets.length, Math.floor(capacity / entrySize)) : 0;
        thread.manager.clock.advanceMicroseconds(1.5 + sockets.length / 20 + count * 0.55);
        if (count) {
            const memory = this.context.memory;
            const bytes = count * entrySize;
            if (!memory.isValidAddress(output) || memory.availableAfterAddress(output) < bytes) return this.fail(thread, EFAULT);
            const entries = memory.getPointerStream(output, bytes)!;
            for (let index = 0; index < count; index++) {
                const socket = sockets[index];
                const endpoint = socket.endpoint;
                entries.writeUInt32(index + 1 < count ? output + (index + 1) * entrySize : 0);
                entries.writeUInt32(endpoint?.peer?.buffered ?? 0);
                entries.writeUInt32(endpoint?.buffered ?? socket.queuedBytes - socket.datagrams.length * SOCKADDR_SIZE);
                entries.writeUInt32BE(socket.bound?.ip ?? 0).writeUInt32BE(socket.peer?.ip ?? 0);
                entries.writeUInt16BE(socket.bound?.port ?? 0).writeUInt16BE(socket.peer?.port ?? 0);
                if (tcp) {
                    // Closed, listening, SYN sent, established and close-wait use the BSD state numbers.
                    const state = socket.listener ? 1 : socket.connectPending ? 2 : endpoint?.endOfStream ? 5 : endpoint ? 4 : 0;
                    entries.writeUInt16(state).writeUInt16(0);
                }
            }
        }
        size.writeUInt32(sockets.length * entrySize);
        return this.succeed(thread);
    }

    @nativeFunction(0xE247B6D6, 150)
    @I32 sceNetInetGetpeername(@I32 id: number, @PTR output: Stream | null, @PTR length: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread);
        if (!socket) return this.fail(thread, EBADF);
        if (!socket.peer || (socket.endpoint && !socket.endpoint.peer)) return this.fail(thread, ENOTCONN);
        if (!output || !length || !writeAddress(output, length, socket.peer)) return this.fail(thread, EFAULT);
        thread.manager.clock.advanceMicroseconds(21);
        return this.succeed(thread);
    }

    @nativeFunction(0x2FE71FE7, 150)
    @I32 sceNetInetSetsockopt(@I32 id: number, @I32 level: number, @I32 option: number, @PTR value: Stream | null,
                            @I32 length: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 22);
        if (!socket) return this.fail(thread, EBADF);
        if (length < 4) return this.fail(thread, EINVAL);
        if (!value || value.available < 4) return this.fail(thread, EFAULT);
        const setting = value.readInt32();
        if (level === IPPROTO_IP && option === IP_TTL) {
            if (setting < 1 || setting > 255) return this.fail(thread, EINVAL);
            socket.ipTtl = setting;
            return this.succeed(thread);
        }
        if (level === IPPROTO_TCP && option === TCP_NODELAY && this.isStream(socket)) {
            socket.tcpNoDelay = setting ? 4 : 0;
            return this.succeed(thread);
        }
        if (level !== SOL_SOCKET) return this.fail(thread, EINVAL);
        switch (option) {
            case SO_SNDBUF:
            case SO_RCVBUF:
                if (setting <= 0) return this.fail(thread, EINVAL);
                if (setting > SOCKET_BUFFER_LIMIT) return this.fail(thread, ENOBUFS);
                if (option === SO_SNDBUF) {
                    socket.sendBuffer = setting;
                    if (socket.endpoint) socket.endpoint.sendCapacity = setting;
                } else {
                    socket.receiveBuffer = setting;
                    socket.endpoint?.setReceiveCapacity(setting);
                }
                this.wakeWaiters();
                break;
            case SO_SNDLOWAT: socket.sendLowWater = Math.max(1, setting); break;
            case SO_RCVLOWAT: socket.receiveLowWater = Math.max(1, setting); break;
            case SO_SNDTIMEO: socket.sendTimeout = Math.max(0, Math.floor(setting / 10000)) * 10000; break;
            case SO_RCVTIMEO: socket.receiveTimeout = Math.max(0, Math.floor(setting / 10000)) * 10000; break;
            case SO_NBIO: socket.nonblocking = setting ? MSG_DONTWAIT : 0; break;
            case SO_LINGER:
                if (length < 8) return this.fail(thread, EINVAL);
                if (value.available < 4) return this.fail(thread, EFAULT);
                socket.flags = (socket.flags & ~SO_LINGER) | (setting ? SO_LINGER : 0);
                socket.lingerSeconds = value.readInt32();
                break;
            default:
                if (!SOCKET_FLAG_OPTIONS.has(option)) return this.fail(thread, ENOPROTOOPT);
                socket.flags = (socket.flags & ~option) | (setting ? option : 0);
        }
        return this.succeed(thread);
    }

    @nativeFunction(0x4A114C7C, 150)
    @I32 sceNetInetGetsockopt(@I32 id: number, @I32 level: number, @I32 option: number, @PTR value: Stream | null,
                            @PTR length: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 20);
        if (!socket) return this.fail(thread, EBADF);
        if (!length || length.available < 4 || !value) return this.fail(thread, EFAULT);
        const capacity = level === SOL_SOCKET && option === SO_LINGER ? 8 : 4;
        const bytes = Math.min(length.slice().readUInt32(), capacity);
        if (value.available < bytes) return this.fail(thread, EFAULT);
        let setting: number;
        if (level === IPPROTO_IP && option === IP_TTL) setting = socket.ipTtl;
        else if (level === IPPROTO_TCP && option === TCP_NODELAY && this.isStream(socket)) setting = socket.tcpNoDelay;
        else if (level !== SOL_SOCKET) return this.fail(thread, EINVAL);
        else switch (option) {
            case SO_SNDBUF: setting = socket.sendBuffer; break;
            case SO_RCVBUF: setting = socket.receiveBuffer; break;
            case SO_SNDLOWAT: setting = Math.min(socket.sendLowWater, socket.sendBuffer); break;
            case SO_RCVLOWAT: setting = Math.min(socket.receiveLowWater, socket.receiveBuffer); break;
            case SO_SNDTIMEO: setting = socket.sendTimeout / 10000; break;
            case SO_RCVTIMEO: setting = socket.receiveTimeout / 10000; break;
            case SO_NBIO: setting = socket.nonblocking; break;
            case SO_LINGER: setting = socket.flags & SO_LINGER; break;
            case SO_TYPE: setting = socket.type; break;
            case SO_ERROR:
                setting = inetErrnoToPspError(socket.pendingError);
                socket.pendingError = 0;
                break;
            default:
                if (!SOCKET_FLAG_OPTIONS.has(option)) return this.fail(thread, ENOPROTOOPT);
                setting = socket.flags & option;
        }
        const data = Stream.fromSize(capacity);
        data.writeInt32(setting);
        if (capacity === 8) data.writeInt32(socket.lingerSeconds);
        value.writeBytes(data.sliceWithLength(0, bytes).toUInt8Array());
        length.writeUInt32(bytes);
        return this.succeed(thread);
    }

    @nativeFunction(0x05038FC7, 150)
    @I32 sceNetInetSendto(@I32 id: number, @PTR input: Stream | null, @I32 count: number, @I32 _flags: number,
                        @PTR destination: Stream | null, @I32 length: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread);
        if (!socket) return this.fail(thread, EBADF);
        if (socket.type !== SOCK_DGRAM) return this.fail(thread, EOPNOTSUPP);
        if (!destination) {
            return socket.peer ? this.sendDatagram(socket, socket.peer, input, count, thread) : this.fail(thread, EDESTADDRREQ);
        }
        if (socket.peer) return this.fail(thread, EISCONN);
        if (length !== SOCKADDR_SIZE) return this.fail(thread, EINVAL);
        if (!destination || destination.available < length) return this.fail(thread, EFAULT);
        const address = readAddress(destination);
        if (!address) return this.fail(thread, EAFNOSUPPORT);
        return this.sendDatagram(socket, address, input, count, thread);
    }

    @nativeFunction(0x774E36F4, 150)
    @I32 sceNetInetSendmsg(@I32 id: number, @PTR header: Stream | null, @I32 flags: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.sockets.get(id);
        if (!socket) return this.fail(thread, EBADF);
        const msg = readInetMessage(this.context.memory, header);
        if (typeof msg === 'number') return this.fail(thread, msg);
        if (msg.controlLength) return this.fail(thread, EINVAL);
        const destination = this.context.memory.getPointerStream(msg.name);
        if (msg.name && (!destination || destination === Stream.INVALID)) return this.fail(thread, EFAULT);
        if (!this.isStream(socket) && msg.size > Math.min(socket.sendBuffer, 65507)) return this.fail(thread, EMSGSIZE);
        thread.manager.clock.advanceMicroseconds(1 + msg.vectors.length * 0.6);
        const count = this.isStream(socket) ? Math.min(msg.size, socket.sendBuffer) : msg.size;
        const data = Stream.fromSize(count);
        for (const vector of msg.vectors) {
            if (!data.available) break;
            data.writeBytes(vector.subarray(0, data.available));
        }
        data.position = 0;
        return this.isStream(socket)
            ? this.sceNetInetSend(id, data, count, flags, thread)
            : this.sceNetInetSendto(id, data, count, flags, destination, msg.nameLength, thread);
    }

    @nativeFunction(0x7AA671BC, 150)
    @I32 sceNetInetSend(@I32 id: number, @PTR input: Stream | null, @I32 count: number, @I32 flags: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread, 5);
        if (!socket) return this.fail(thread, EBADF);
        if (this.isStream(socket)) return this.sendStream(id, socket, input, count, flags, thread);
        if (socket.type !== SOCK_DGRAM) return this.fail(thread, EOPNOTSUPP);
        if (!socket.peer) return this.fail(thread, EDESTADDRREQ);
        return this.sendDatagram(socket, socket.peer, input, count, thread);
    }

    private sendStream(id: number, socket: InetSocket, input: Stream | null, count: number, flags: number, thread: Thread) {
        const endpoint = socket.endpoint;
        if (!endpoint) return this.fail(thread, ENOTCONN);
        if (count < 0) return this.fail(thread, EINVAL);
        if (!count) return this.succeed(thread);
        if (!input || input.available < count) return this.fail(thread, EFAULT);
        const send = () => {
            if (this.sockets.get(id) !== socket) return this.fail(thread, EBADF);
            const remote = socket.lanTcp?.transport;
            const available = this.writableBytes(socket, endpoint);
            if (available < 0) return this.fail(thread, EPIPE);
            if (!available) return undefined;
            const size = Math.min(count, socket.sendBuffer, available);
            const nonblocking = socket.nonblocking || (flags & MSG_DONTWAIT);
            const defer = nonblocking ||
                (!socket.tcpNoDelay && (endpoint.peer?.buffered ?? 0) > 0);
            const peer = !remote && !endpoint.peer?.buffered ? endpoint.peer : undefined;
            const bytes = input.sliceWithLength(0, size).toArrayBuffer();
            // Submit the mbuf after copying into it. Nonblocking writes can fill the send queue before TCP drains it.
            thread.manager.clock.advanceMicroseconds(90 + size / 36 + (size > 192 ? 15 : 0));
            if (remote) remote.write(new Uint8Array(bytes));
            else endpoint.write(bytes, defer ? transfer => {
                thread.manager.clock.schedule(nonblocking ? TCP_NONBLOCKING_QUEUE_US : TCP_LOOPBACK_TRANSFER_US, () => {
                    transfer();
                    this.wakeWaiters();
                });
            } : undefined);
            if (peer) peer.readyAt = thread.manager.clock.microseconds + TCP_LOOPBACK_TRANSFER_US;
            this.wakeWaiters();
            return this.succeed(thread, size);
        };
        const result = send();
        if (result !== undefined) return result;
        if (flags & MSG_DONTWAIT || socket.nonblocking || !this.canWait(thread)) return this.fail(thread, EAGAIN);
        return this.waitForSocket(thread, id, send, socket.sendTimeout);
    }

    private sendDatagram(socket: InetSocket, address: InetAddress, input: Stream | null, count: number, thread: Thread) {
        if (count < 0 || !address.port) return this.fail(thread, EINVAL);
        if (count > Math.min(socket.sendBuffer, 65507)) return this.fail(thread, EMSGSIZE);
        if (count && (!input || input.available < count)) return this.fail(thread, EFAULT);
        const lan = this.context.netManager.lan;
        const loopback = this.isLoopback(address.ip);
        const broadcast = !loopback && !!lan?.lease && lan.isBroadcast(address.ip);
        if (!loopback && !broadcast && !lan?.isOnNetwork(address.ip)) return this.fail(thread, ENETUNREACH);
        if (broadcast && !(socket.flags & SO_BROADCAST)) return this.fail(thread, EACCES);
        const sourceIp = loopback ? LOOPBACK : lan!.lease!.ip;
        socket.bound ??= {ip: sourceIp, port: this.allocatePort(socket.type, sourceIp)};
        const from = {ip: socket.bound.ip || sourceIp, port: socket.bound.port};
        if (!loopback && from.ip !== sourceIp) return this.fail(thread, EADDRNOTAVAIL);
        const clock = thread.manager.clock;
        if (loopback) {
            clock.advanceMicroseconds(count <= 192 ? 73 + count / 24 : 118 + count / 51);
        } else {
            if (!this.wirelessTx.reserve(clock.microseconds, count)) {
                clock.advanceMicroseconds(16);
                return this.fail(thread, ENOBUFS);
            }
            const fragments = Math.max(1, Math.ceil(count / WLAN_UDP_PAYLOAD));
            clock.advanceMicroseconds(118 + count * 0.024 + (fragments - 1) * 22 + (count > 192 ? 12 : 0));
        }
        const data = count ? input!.sliceWithLength(0, count).toArrayBuffer() : new ArrayBuffer(0);
        if (!loopback && address.ip !== sourceIp && !lan!.send('udp', address.ip, from.port, address.port, new Uint8Array(data))) {
            return this.fail(thread, ENETUNREACH);
        }
        const target = loopback || address.ip === sourceIp || broadcast ? this.matchingSocket(SOCK_DGRAM, broadcast ? sourceIp : address.ip, address.port) : undefined;
        if (!target && (loopback || address.ip === sourceIp) && socket.peer) {
            socket.pendingError = ECONNREFUSED;
            this.wakeWaiters();
        } else if (target) this.enqueueDatagram(target, from, data, loopback ? clock.microseconds + 120 : undefined);
        return this.succeed(thread, count);
    }

    private enqueueDatagram(socket: InetSocket, from: InetAddress, data: ArrayBuffer, readyAt?: number) {
        if (socket.peer && (socket.peer.ip !== from.ip || socket.peer.port !== from.port)) return;
        const cost = data.byteLength + SOCKADDR_SIZE;
        if (socket.queuedBytes + cost > socket.receiveBuffer) return;
        socket.datagrams.push({data, from, readyAt});
        socket.queuedBytes += cost;
        this.wakeWaiters();
    }

    @nativeFunction(0xCDA85C99, 150)
    @I32 sceNetInetRecv(@I32 id: number, @PTR output: Stream | null, @I32 count: number, @I32 flags: number, @THREAD thread: Thread) {
        return this.sceNetInetRecvfrom(id, output, count, flags, null, null, thread);
    }

    @nativeFunction(0xC91142E4, 150)
    @I32 sceNetInetRecvfrom(@I32 id: number, @PTR output: Stream | null, @I32 count: number, @I32 flags: number,
                          @PTR from: Stream | null, @PTR fromLength: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.socketForCall(id, thread);
        if (!socket) return this.fail(thread, EBADF);
        const endpoint = socket.endpoint;
        if (this.isStream(socket) && !endpoint) return this.fail(thread, ENOTCONN);
        if (!endpoint && socket.type !== SOCK_DGRAM) return this.fail(thread, EOPNOTSUPP);
        if (count < 0) return this.fail(thread, EINVAL);
        if (count && (!output || output.available < count)) return this.fail(thread, EFAULT);
        if (from && (!fromLength || fromLength.available < 4 ||
            from.available < Math.min(fromLength.slice().readUInt32(), SOCKADDR_SIZE))) return this.fail(thread, EFAULT);
        return this.receive(id, socket, count, flags, (bytes, source) => {
            if (from && source) {
                thread.manager.clock.advanceMicroseconds(2);
                writeAddress(from, fromLength!, source);
            }
            if (bytes.length) output!.writeBytes(bytes);
        }, thread);
    }

    @nativeFunction(0xEECE61D2, 150)
    @I32 sceNetInetRecvmsg(@I32 id: number, @PTR header: Stream | null, @I32 flags: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        const socket = this.sockets.get(id);
        if (!socket) return this.fail(thread, EBADF);
        const endpoint = socket.endpoint;
        if (this.isStream(socket) && !endpoint) return this.fail(thread, ENOTCONN);
        if (!endpoint && socket.type !== SOCK_DGRAM) return this.fail(thread, EOPNOTSUPP);
        const msg = readInetMessage(this.context.memory, header);
        if (typeof msg === 'number') return this.fail(thread, msg);
        thread.manager.clock.advanceMicroseconds(6 + msg.vectors.length);
        const from = this.context.memory.getPointerStream(msg.name);
        if (!endpoint && msg.name && (!from || from === Stream.INVALID ||
            from.available < Math.min(msg.nameLength, SOCKADDR_SIZE))) return this.fail(thread, EFAULT);

        return this.receive(id, socket, msg.size, flags, (bytes, source, fullLength) => {
            let offset = 0;
            for (const vector of msg.vectors) {
                if (offset >= bytes.length) break;
                const part = bytes.subarray(offset, offset + vector.length);
                vector.set(part);
                offset += part.length;
            }
            const nameLength = header!.sliceFrom(4);
            if (from && source && !endpoint) writeAddress(from, nameLength, source);
            if (endpoint) nameLength.writeInt32(0);
            header!.sliceFrom(20).writeInt32(0).writeInt32(bytes.length < fullLength ? MSG_TRUNC : 0);
        }, thread);
    }

    private receive(id: number, socket: InetSocket, count: number, flags: number,
                    output: (bytes: Uint8Array, from: InetAddress | undefined, fullLength: number) => void, thread: Thread) {
        const endpoint = socket.endpoint;
        const peek = !!(flags & MSG_PEEK);
        const nonblocking = Boolean(flags & MSG_DONTWAIT || socket.nonblocking || !this.canWait(thread));
        const minimum = nonblocking ? 1 : flags & MSG_WAITALL ? count : socket.receiveLowWater;
        const read = () => {
            if (this.sockets.get(id) !== socket) return this.fail(thread, EBADF);
            if (endpoint) {
                if (endpoint.reset && !endpoint.buffered) {
                    endpoint.reset = false;
                    return this.fail(thread, ECONNRESET);
                }
                const bytes = endpoint.read(count, peek, minimum);
                if (!bytes) return undefined;
                this.serviceIngress(socket, thread);
                thread.manager.clock.advanceMicroseconds(44 + bytes.length / 74 + (bytes.length > 4096 ? 36 : 0));
                output(bytes, socket.peer, bytes.length);
                if (!peek) {
                    socket.lanTcp?.transport?.read(bytes.length);
                    this.wakeWaiters();
                }
                return this.succeed(thread, bytes.length);
            }
            const packet = socket.datagrams[0];
            if (!packet && socket.pendingError) {
                const error = socket.pendingError;
                socket.pendingError = 0;
                return this.fail(thread, error);
            }
            if (!packet) return undefined;
            this.serviceIngress(socket, thread);
            const size = Math.min(count, packet.data.byteLength);
            const release = packet.data.byteLength > 1024 && !peek ? 8 + packet.data.byteLength / 380 : 0;
            thread.manager.clock.advanceMicroseconds(28 + size / 92 + release);
            output(new Uint8Array(packet.data, 0, size), packet.from, packet.data.byteLength);
            if (!peek) {
                socket.datagrams.shift();
                socket.queuedBytes -= packet.data.byteLength + SOCKADDR_SIZE;
            }
            return this.succeed(thread, size);
        };
        const result = read();
        if (result !== undefined) return result;
        if (nonblocking) return this.fail(thread, EAGAIN);
        if (socket.receiveTimeout) thread.manager.clock.advanceMicroseconds(120);
        return this.waitForSocket(thread, id, read, socket.receiveTimeout);
    }

    @nativeFunction(0x5BE8D595, 150)
    @I32 sceNetInetSelect(@I32 count: number, @PTR read: Stream | null, @PTR write: Stream | null,
                        @PTR except: Stream | null, @PTR timeout: Stream | null, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (count < 0 || count > SOCKET_LIMIT + 1) return this.fail(thread, EINVAL);
        const words = Math.ceil(count / 32);
        const sets = [read, write, except];
        if (sets.some(set => set && set.available < words * 4) || (timeout && timeout.available < 8)) return this.fail(thread, EFAULT);
        const requested = sets.map(set => {
            const input = set?.slice();
            return input ? Array.from({length: words}, () => input.readUInt32()) : undefined;
        });
        const seconds = timeout?.slice().readInt32() ?? 0;
        const microseconds = timeout?.sliceFrom(4).readInt32() ?? 0;
        if (seconds < 0 || microseconds < 0 || microseconds >= 1000000) return this.fail(thread, EINVAL);
        const wait = timeout ? seconds * 1000000 + microseconds : null;
        const clear = () => {
            for (const set of sets) if (set) set.slice().writeBytes(new Uint8Array(words * 4));
        };
        let examined = 0, firstId = 0;
        const check = () => {
            examined = 0;
            const result = sets.map(() => new Uint32Array(words));
            let ready = 0;
            for (let id = 0; id < count; id++) {
                const word = id >> 5, bit = 1 << (id & 31);
                const readable = (requested[0]?.[word] ?? 0) & bit;
                const writable = (requested[1]?.[word] ?? 0) & bit;
                if (!readable && !writable && !((requested[2]?.[word] ?? 0) & bit)) continue;
                if (!examined++) firstId = id;
                const socket = this.sockets.get(id);
                if (!socket) return this.fail(thread, EBADF);
                if (readable && this.canRead(socket)) {
                    this.serviceIngress(socket, thread);
                    result[0][word] |= bit;
                    ready++;
                }
                if (writable && this.canWrite(socket)) {
                    result[1][word] |= bit;
                    ready++;
                }
            }
            if (!ready) return undefined;
            sets.forEach((set, index) => {
                if (set) set.slice().writeBytes(new Uint8Array(result[index].buffer));
            });
            return this.succeed(thread, ready);
        };
        const ready = check();
        thread.manager.clock.advanceMicroseconds(this.readinessWork(examined, firstId, words) - (ready && ready > 0 ? 4 : 0));
        if (ready !== undefined) return ready;
        if (wait === 0 || thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) {
            clear();
            return this.succeed(thread);
        }
        if (wait !== null) thread.manager.clock.advanceMicroseconds(130);
        return this.waiters.wait(thread, {check}, wait, AcceptCallbacks.NO, {
            timeoutResult: 0,
            finish: result => {
                if (result === 0) {
                    clear();
                    this.succeed(thread);
                }
            },
        });
    }

    @nativeFunction(0xFAABB1DD, 150)
    @I32 sceNetInetPoll(@PTR descriptors: Stream | null, @I32 count: number, @I32 timeout: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (count < 0 || count > SOCKET_LIMIT + 1) return this.fail(thread, EINVAL);
        if (count && (!descriptors || descriptors.available < count * POLLFD_SIZE)) return this.fail(thread, EFAULT);
        const requested = Array.from({length: count}, (_, index) => {
            const entry = descriptors!.sliceFrom(index * POLLFD_SIZE);
            return {id: entry.readInt32(), events: entry.readUInt16(), result: entry};
        });
        const firstId = requested.reduce((first, entry) => Math.min(first, entry.id), Infinity);
        const check = () => {
            let ready = 0;
            for (const {id, events, result} of requested) {
                const socket = this.sockets.get(id);
                let returned = 0;
                if (!socket) returned = POLLNVAL;
                else {
                    if ((events & POLLIN) && this.canRead(socket)) {
                        this.serviceIngress(socket, thread);
                        returned |= POLLIN;
                    }
                    if ((events & POLLOUT) && this.canWrite(socket)) returned |= POLLOUT;
                }
                result.slice().writeUInt16(returned);
                if (returned) ready++;
            }
            return ready ? this.succeed(thread, ready) : undefined;
        };
        const ready = check();
        thread.manager.clock.advanceMicroseconds(this.readinessWork(count, count ? firstId : 0) - (ready ? 4 : 0));
        if (ready !== undefined) return ready;
        if (timeout === 0 || thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) {
            return this.succeed(thread);
        }
        if (timeout > 0) thread.manager.clock.advanceMicroseconds(125);
        return this.waiters.wait(thread, {check}, timeout < 0 ? null : timeout * 1000, AcceptCallbacks.NO, {
            timeoutResult: 0,
            finish: result => { if (result === 0) this.succeed(thread); },
        });
    }

    @nativeFunction(0xFBABE411, 150)
    @I32 sceNetInetGetErrno(@THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        thread.manager.clock.advanceMicroseconds(1.5);
        return this.getErrno(thread) ?? SceKernelErrors.ERROR_NET_NO_SPACE;
    }

    @nativeFunction(0x8CA3A97E, 150)
    @U32 sceNetInetGetPspError(@THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        return inetErrnoToPspError(this.sceNetInetGetErrno(thread));
    }

    @nativeFunction(0xB75D5B0A, 150)
    @U32 sceNetInetInetAddr(@STRING input: string | null, @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(3);
        return parseIPv4(input, false) ?? 0xffffffff;
    }

    @nativeFunction(0x1BDF5D13, 150)
    @I32 sceNetInetInetAton(@STRING input: string | null, @PTR output: Stream | null, @THREAD thread: Thread) {
        const result = writeIPv4(input, output, false);
        thread.manager.clock.advanceMicroseconds(result ? 3 : 1);
        return result;
    }

    @nativeFunction(0xE30B8C19, 150)
    @I32 sceNetInetInetPton(@I32 family: number, @STRING input: string | null, @PTR output: Stream | null,
                          @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(4);
        if (family !== AF_INET) {
            this.setErrno(thread, EAFNOSUPPORT);
            return -1;
        }
        return writeIPv4(input, output, true);
    }

    @nativeFunction(0xD0792666, 150)
    @U32 sceNetInetInetNtop(@I32 family: number, @PTR input: Stream | null, @U32 output: number, @U32 size: number,
                          @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(2);
        if (family !== AF_INET) {
            this.setErrno(thread, EAFNOSUPPORT);
            return 0;
        }
        if (!input || input.available < 4) return 0;
        const address = input.readBytes(4).join('.');
        thread.manager.clock.advanceMicroseconds(5);
        const length = address.length + 1;
        if (size < length) {
            this.setErrno(thread, ENOSPC);
            return 0;
        }
        const memory = this.context.memory;
        if (!output || !memory.isValidAddress(output) || memory.availableAfterAddress(output) < length) return 0;
        memory.getPointerStream(output, length)!.writeStringz(address);
        return output;
    }
}

function readAddress(input: Stream): InetAddress | undefined {
    const stream = input.sliceFrom(1);
    if (stream.readUInt8() !== AF_INET) return undefined;
    return {port: stream.readUInt16BE(), ip: stream.readUInt32BE()};
}

function writeAddress(output: Stream, length: Stream, address: InetAddress) {
    if (length.available < 4) return false;
    const bytes = Math.min(length.slice().readUInt32(), SOCKADDR_SIZE);
    if (output.available < bytes) return false;
    const data = Stream.fromSize(SOCKADDR_SIZE);
    data.writeUInt8(SOCKADDR_SIZE).writeUInt8(AF_INET).writeUInt16BE(address.port).writeUInt32BE(address.ip);
    output.writeBytes(data.sliceWithLength(0, bytes).toUInt8Array());
    length.writeUInt32(bytes);
    return true;
}

export function parseIPv4(input: string | null, decimalOnly: boolean) {
    if (!input) return undefined;
    // Both PSP parsers stop at ASCII whitespace. The legacy form lets the last part fill the remaining bytes.
    const parts = input.split(/[ \t\r\n\v\f]/, 1)[0].split('.');
    if (parts.length > 4 || (decimalOnly && parts.length !== 4)) return undefined;
    let address = 0;
    for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        let value: number;
        if (/^(?:0|[1-9][0-9]*)$/.test(part)) value = Number(part);
        else if (!decimalOnly && /^0[0-7]+$/.test(part)) value = parseInt(part, 8);
        else if (!decimalOnly && /^0x[0-9a-f]*$/i.test(part)) value = parseInt(part.slice(2) || '0', 16);
        else return undefined;

        const byteCount = index === parts.length - 1 ? 4 - index : 1;
        const limit = 256 ** byteCount;
        if (value >= limit) return undefined;
        address = address * limit + value;
    }
    return ((address >>> 24) | ((address >>> 8) & 0xff00) | ((address & 0xff00) << 8) | (address << 24)) >>> 0;
}

function writeIPv4(input: string | null, output: Stream | null, decimalOnly: boolean) {
    if (!output || output.available < 4) return 0;
    const address = parseIPv4(input, decimalOnly);
    if (address === undefined) return 0;
    output.writeUInt32(address);
    return 1;
}
