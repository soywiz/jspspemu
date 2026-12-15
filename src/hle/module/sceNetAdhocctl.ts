import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {mac2string} from "../../global/utils";
import {SceKernelErrors} from "../SceKernelErrors";
import {AdhocNetwork, AdhocPeer} from "../manager/net";
import {I32, nativeFunction, PTR, STRING, U32} from "../utils";

const SCAN_INFO_SIZE = 28;
const PEER_INFO_SIZE = 152;

const enum State {
    Disconnected = 0,
    Connected = 1,
    Scan = 2,
    Discover = 4,
    WakeOnLan = 5,
}

const enum Event {
    Error = 0,
    Connected = 1,
    Disconnected = 2,
    Scan = 3,
    Wake = 6,
}

export class sceNetAdhocctl {
    private state = State.Disconnected;
    private product?: Uint8Array;
    private authInitialized = false;
    private cancelPending?: () => void;
    private cancelIdleDisconnect?: () => void;
    private cancelScan?: () => void;
    private scannedNetworks: AdhocNetwork[] = [];
    private readonly handlers = new Map<number, {callback: number; argument: number}>();

    constructor(private context: EmulatorContext) { context.adhocControl = this; }

    get disconnected() { return this.state === State.Disconnected; }
    get transitioning() { return this.cancelPending !== undefined; }

    enterDiscovery(wakeOnLan: boolean) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (this.transitioning || !this.disconnected) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        this.clearIdleDisconnect();
        this.scheduleTransition(1000, () => { this.state = wakeOnLan ? State.WakeOnLan : State.Discover; });
        return 0;
    }

    wakeDiscovery() {
        if (this.state !== State.Discover) return false;
        this.state = State.Disconnected;
        this.notify(Event.Wake);
        return true;
    }

    joinDiscoveredNetwork(group: string) {
        const matches = this.scannedNetworks.filter(network => network.group === group);
        matches.sort((a, b) => mac2string(a.bssid).localeCompare(mac2string(b.bssid)));
        const target = matches[0];
        return target && this.connect(group, 1200000, target);
    }

    @nativeFunction(0xE26F226E, 150)
    @I32 sceNetAdhocctlInit(@I32 stackSize: number, @I32 priority: number, @PTR product: Stream | null) {
        if (this.product) {
            this.clearSession();
            return SceKernelErrors.ERROR_NET_ADHOCCTL_ALREADY_INITIALIZED;
        }
        if (this.authInitialized) return SceKernelErrors.ERROR_NET_ADHOC_AUTH_ALREADY_INITIALIZED;
        if (stackSize < 0xC00) return SceKernelErrors.ERROR_NET_ADHOCCTL_STACK_TOO_SHORT;
        if (priority < 0x08 || priority > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
        if (!product || product.available < 16 || product.readUInt32() > 2) {
            return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        }
        product.position -= 4;
        this.product = product.readBytes(16).slice();
        this.authInitialized = true;
        const config = this.context.config;
        this.context.netManager.configureAdhoc(this.product.subarray(0, 13), config.nickname, config.adhocChannel);
        return 0;
    }

    @nativeFunction(0x9D689E13, 150)
    @I32 sceNetAdhocctlTerm() {
        this.clearSession();
        this.authInitialized = false;
        return 0;
    }

    private clearSession() {
        this.cancelTransition();
        this.clearIdleDisconnect();
        this.cancelScan?.();
        this.cancelScan = undefined;
        this.scannedNetworks = [];
        this.product = undefined;
        this.handlers.clear();
        this.state = State.Disconnected;
        this.context.netManager.leaveAdhocGroup();
    }

    @nativeFunction(0xEC0635C1, 150)
    @I32 sceNetAdhocctlCreate(@STRING group: string | null) {
        return this.connect(group, 1200000);
    }

    @nativeFunction(0x0AD043ED, 150)
    @I32 sceNetAdhocctlConnect(@STRING group: string | null) {
        const network = this.scannedNetworks.find(entry => entry.group === group);
        return this.connect(group, 4100000, network, true);
    }

    @nativeFunction(0x5E7F79C9, 150)
    @I32 sceNetAdhocctlJoin(@PTR output: Stream | null) {
        if (!output || output.available < SCAN_INFO_SIZE) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        output.readUInt32(); // Next entry pointer.
        const channel = output.readInt32();
        const group = output.readString(8).split('\0', 1)[0];
        const bssid = output.readBytes(6).slice();
        if (![1, 6, 11].includes(channel)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        return this.connect(group, 1200000, {group, channel, bssid});
    }

    private connect(group: string | null, delay: number, target?: AdhocNetwork, joinByName = false) {
        group ??= "";
        const error = this.requestError();
        if (error !== undefined) return error;
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        this.clearIdleDisconnect();
        this.scheduleTransition(delay, () => {
            const network = this.context.netManager;
            if (target) network.waitForAdhocDiscovery(this.context.threadManager.clock);
            network.joinAdhocGroup(group, target, joinByName);
            this.state = State.Connected;
            this.notify(Event.Connected);
        });
        return 0;
    }

    @nativeFunction(0x08FFF7A0, 150)
    @I32 sceNetAdhocctlScan() {
        const error = this.requestError();
        if (error === undefined || error === 0) this.scannedNetworks = [];
        if (error !== undefined) return error;
        this.clearIdleDisconnect();
        const scanDuration = this.context.config.adhocChannel ? 772000 : 992000;
        this.scheduleTransition(1000, () => {
            this.state = State.Scan;
            this.cancelScan = this.context.netManager.scanAdhocNetworks(networks => {
                this.scannedNetworks = networks;
            });
            this.scheduleTransition(scanDuration - 1000, () => {
                this.cancelScan?.();
                this.cancelScan = undefined;
                this.state = State.Disconnected;
                this.notify(Event.Scan);
            });
        });
        return 0;
    }

    @nativeFunction(0x34401D65, 150)
    @I32 sceNetAdhocctlDisconnect() {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (this.cancelPending) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        if (this.state === State.Disconnected) {
            this.clearIdleDisconnect();
            this.cancelIdleDisconnect = this.context.threadManager.clock.schedule(140000, () => {
                this.cancelIdleDisconnect = undefined;
                this.notify(Event.Disconnected);
            });
            return 0;
        }
        this.scheduleTransition(140000, () => {
            this.context.netManager.leaveAdhocGroup();
            this.state = State.Disconnected;
            this.notify(Event.Disconnected);
        });
        return 0;
    }

    @nativeFunction(0x20B317A0, 150)
    @I32 sceNetAdhocctlAddHandler(@U32 callback: number, @U32 argument: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!this.context.memory.isValidAddress(callback)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (this.handlers.size >= 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_TOO_MANY_HANDLERS;
        let id = 0;
        while (this.handlers.has(id)) id++;
        this.handlers.set(id, {callback, argument});
        return id;
    }

    @nativeFunction(0x6402490B, 150)
    @I32 sceNetAdhocctlDelHandler(@I32 handler: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        return this.handlers.delete(handler) ? 0 : SceKernelErrors.ERROR_NET_ADHOCCTL_HANDLER_NOT_FOUND;
    }

    @nativeFunction(0x75ECD386, 150)
    @I32 sceNetAdhocctlGetState(@PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!output || output.available < 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        output.writeInt32(this.state);
        return 0;
    }

    @nativeFunction(0x362CBE8F, 150)
    @I32 sceNetAdhocctlGetAdhocId(@PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!output || output.available < this.product.length) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        output.writeBytes(this.product);
        return 0;
    }

    @nativeFunction(0xDED9D28E, 150)
    @I32 sceNetAdhocctlGetParameter(@PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        const network = this.context.netManager.adhocNetwork;
        if (!network) return SceKernelErrors.ERROR_NET_ADHOCCTL_DISCONNECTED;
        if (!output || output.available < 148) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;

        const parameter = new Uint8Array(148);
        new DataView(parameter.buffer).setInt32(0, network.channel, true);
        const encoder = new TextEncoder();
        parameter.set(encoder.encode(network.group), 4);
        encoder.encodeInto(this.context.config.nickname, parameter.subarray(12, 139));
        parameter.set(network.bssid, 140);
        output.writeBytes(parameter);
        return 0;
    }

    @nativeFunction(0x8DB83FDC, 150)
    @I32 sceNetAdhocctlGetPeerInfo(@PTR mac: Stream | null, @I32 size: number, @PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!mac || mac.available < 6 || !output || output.available < PEER_INFO_SIZE) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (size < PEER_INFO_SIZE) return SceKernelErrors.ERROR_NET_ADHOC_INVALID_BUFFER_LENGTH;
        const peer = this.findPeer(mac.readBytes(6));
        if (!peer) return SceKernelErrors.ERROR_NET_ADHOC_NO_ENTRY;
        this.writePeer(output, 0, peer);
        return 0;
    }

    @nativeFunction(0x8916C003, 150)
    @I32 sceNetAdhocctlGetNameByAddr(@PTR mac: Stream | null, @PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!mac || mac.available < 6 || !output || output.available < 128) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        const peer = this.findPeer(mac.readBytes(6));
        if (!peer) {
            output.writeUInt8(0);
            return SceKernelErrors.ERROR_NET_ADHOC_NO_ENTRY;
        }
        const name = new Uint8Array(128);
        new TextEncoder().encodeInto(peer.nickname, name.subarray(0, 127));
        output.writeBytes(name);
        return 0;
    }

    @nativeFunction(0x99560ABE, 150)
    @I32 sceNetAdhocctlGetAddrByName(@STRING name: string | null, @PTR size: Stream | null, @U32 output: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (name === null || !size || size.available < 4 || (output && size.slice().readInt32() < 0)) {
            return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        }
        const peers = this.context.netManager.adhocPeers.filter(peer => peer.nickname === name);
        return this.writeList(peers, PEER_INFO_SIZE, size, output, (stream, next, peer) => this.writePeer(stream, next, peer));
    }

    @nativeFunction(0xE162CB14, 150)
    @I32 sceNetAdhocctlGetPeerList(@PTR size: Stream | null, @U32 output: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!size || size.available < 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (this.state !== State.Connected) {
            size.writeInt32(0);
            return SceKernelErrors.ERROR_NET_ADHOC_NOT_IN_GROUP;
        }
        if (output && size.slice().readInt32() < 0) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        return this.writeList(this.context.netManager.adhocPeers, PEER_INFO_SIZE, size, output,
            (stream, next, peer) => this.writePeer(stream, next, peer));
    }

    @nativeFunction(0x81AEE1BE, 150)
    @I32 sceNetAdhocctlGetScanInfo(@PTR size: Stream | null, @U32 output: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!size || size.available < 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        return this.writeList(this.scannedNetworks, SCAN_INFO_SIZE, size, output, (stream, next, network) => {
            const record = Stream.fromSize(SCAN_INFO_SIZE);
            record.writeUInt32(next);
            record.writeInt32(network.channel);
            record.writeString(network.group);
            record.position = 16;
            record.writeBytes(network.bssid);
            stream.writeBytes(record.toUInt8Array());
        });
    }

    private writeList<T>(entries: readonly T[], recordSize: number, size: Stream, output: number,
        write: (stream: Stream, next: number, entry: T) => void) {
        if (!output) {
            size.writeInt32(entries.length * recordSize);
            return 0;
        }
        const memory = this.context.memory;
        if (!memory.isValidAddress(output)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        const available = Math.min(size.slice().readInt32(), memory.availableAfterAddress(output));
        const count = Math.max(0, Math.min(entries.length, Math.floor(available / recordSize)));
        size.writeInt32(count * recordSize);
        if (!count) return 0;
        const stream = memory.getPointerStream(output, count * recordSize)!;
        for (let index = 0; index < count; index++) {
            write(stream, index + 1 === count ? 0 : output + (index + 1) * recordSize, entries[index]);
        }
        return 0;
    }

    private writePeer(stream: Stream, next: number, peer: AdhocPeer) {
        const bytes = new Uint8Array(PEER_INFO_SIZE);
        const record = new DataView(bytes.buffer);
        const now = this.context.threadManager.clock.microseconds;
        record.setUint32(0, next, true);
        new TextEncoder().encodeInto(peer.nickname, bytes.subarray(4, 131));
        bytes.set(peer.mac, 132);
        record.setUint32(144, now, true);
        record.setUint32(148, now / 0x100000000, true);
        stream.writeBytes(bytes);
    }

    private findPeer(mac: Uint8Array) {
        const address = mac2string(mac);
        return this.context.netManager.adhocPeers.find(peer => mac2string(peer.mac) === address);
    }

    private requestError() {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (this.cancelPending || this.state === State.Discover || this.state === State.WakeOnLan) {
            return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        }
        if (this.state === State.Connected) {
            this.notifyLater(Event.Error, 1000, SceKernelErrors.ERROR_NET_ADHOCCTL_ALREADY_CONNECTED);
            return 0;
        }
        return undefined;
    }

    private scheduleTransition(microseconds: number, complete: () => void) {
        this.cancelPending = this.context.threadManager.clock.schedule(microseconds, () => {
            this.cancelPending = undefined;
            complete();
        });
    }

    private cancelTransition() {
        this.cancelPending?.();
        this.cancelPending = undefined;
    }

    private clearIdleDisconnect() {
        this.cancelIdleDisconnect?.();
        this.cancelIdleDisconnect = undefined;
    }

    private notifyLater(event: Event, microseconds: number, error = 0) {
        const session = this.product;
        this.context.threadManager.clock.schedule(microseconds, () => {
            if (this.product === session) this.notify(event, error);
        });
    }

    private notify(event: Event, error = 0) {
        for (const {callback, argument} of this.handlers.values()) {
            this.context.callbackManager.executeLater(callback, [event, error, argument]);
        }
    }
}
