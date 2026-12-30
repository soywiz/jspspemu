import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, mac2string} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {SceKernelErrors} from "../SceKernelErrors";
import {ADHOC_GAME_MODE_PORT, AdhocGameModeData} from "../manager/adhoc_gamemode";
import {AdhocNetwork, AdhocPeer} from "../manager/net";
import {OutOfMemoryError} from "../manager/memory";
import {PspThreadAttributes, type Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {sceNetAdhocDiscover} from './sceNetAdhocDiscover';
import {scePower} from './scePower';

const SCAN_INFO_SIZE = 28;
const PEER_INFO_SIZE = 152;
const GAME_MODE_MEMBER_LIMIT = 16;
const GAME_MODE_READY_PACKET = 'GameModeMembers';
const GAME_MODE_JOIN_WINDOW_US = 3000000;
const BROADCAST_MAC = new Uint8Array(6);

const enum State {
    Disconnected = 0,
    Connected = 1,
    Scan = 2,
    GameMode = 3,
    Discover = 4,
    WakeOnLan = 5,
}

const enum Event {
    Error = 0,
    Connected = 1,
    Disconnected = 2,
    Scan = 3,
    GameMode = 4,
    Discover = 5,
    Wake = 6,
    WakeInterrupt = 7,
}

interface ControlHandler {
    callback: number;
    argument: number;
    kernel?: boolean;
    gp?: number;
}

interface ControlNotification {
    handler: ControlHandler;
    event: Event;
    error: number;
}

export class sceNetAdhocctl {
    private static readonly runEventThread = registerStateCallback('adhocctl.runEventThread', (
        {control, thread}: {control: sceNetAdhocctl; thread: Thread},
    ) => control.dispatchEvent(thread));

    private static readonly finishEventHandler = registerStateCallback('adhocctl.finishEventHandler', (
        {control, thread}: {control: sceNetAdhocctl; thread: Thread},
    ) => {
        if (control.eventThread === thread) thread.kernelEntry = sceNetAdhocctl.runEventThread({control, thread});
        else thread.stop('Ad Hoc control closed');
    });

    private static readonly exitEventThread = registerStateCallback('adhocctl.exitEventThread', (
        {control, thread}: {control: sceNetAdhocctl; thread: Thread},
    ) => {
        if (control.eventThread === thread) {
            control.eventThread = undefined;
            control.pendingNotifications = [];
        }
        thread.delete();
        thread.manager.threadUids.remove(thread.id);
    });

    private state = State.Disconnected;
    private product?: Uint8Array;
    private authInitialized = false;
    private cancelPending?: () => void;
    private cancelIdleDisconnect?: () => void;
    private cancelScan?: () => void;
    private cancelKernelWatch?: () => void;
    private cancelKernelWake?: () => void;
    private cancelGameModeJoin?: () => void;
    private gameModeMembers?: Uint8Array[];
    readonly gameModeData: AdhocGameModeData;
    private scannedNetworks: AdhocNetwork[] = [];
    private readonly handlers = new Map<number, ControlHandler>();
    private eventThread?: Thread;
    private pendingNotifications?: ControlNotification[];

    constructor(private context: EmulatorContext) {
        this.gameModeData = new AdhocGameModeData(context);
        context.adhocControl = this;
    }

    get disconnected() { return this.state === State.Disconnected; }
    get connected() { return this.state === State.Connected; }
    get transitioning() { return this.cancelPending !== undefined || this.cancelGameModeJoin !== undefined; }

    private get power() { return this.context.moduleManager.getByName('scePower').getInstance(scePower)!; }

    requestSuspend() {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!this.context.netManager.wlanAvailable) return SceKernelErrors.ERROR_NET_ADHOCCTL_WLAN_SWITCH_OFF;
        return this.power.scePowerRequestSuspend();
    }

    signalDiscoveryWake() {
        if (this.state === State.WakeOnLan) this.power.onWlanWake();
    }

    enterDiscovery(wakeOnLan: boolean, afterSleep?: () => void) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!this.context.netManager.wlanAvailable) return -1;
        if (this.transitioning || !this.disconnected) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        this.clearIdleDisconnect();
        this.scheduleTransition(1000, () => {
            this.state = wakeOnLan ? State.WakeOnLan : State.Discover;
            afterSleep?.();
        });
        return 0;
    }

    enterKernelDiscovery(group: string | null, wakeOnLan: boolean) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        const name = group ?? '';
        if (!/^[a-zA-Z0-9]{0,8}$/.test(name)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        const sleeping = wakeOnLan ? State.WakeOnLan : State.Discover;
        return this.enterDiscovery(wakeOnLan, () => {
            this.notify(Event.Discover, 1, true);
            let watching = true;
            const stop = this.context.netManager.watchAdhocDiscovery(name, () => {
                if (!watching || this.state !== sleeping || this.cancelKernelWake) return;
                this.cancelKernelWake = this.context.threadManager.clock.schedule(1000, () => {
                    if (this.state !== sleeping) return;
                    this.clearKernelDiscovery();
                    this.wakeDiscovery();
                });
                this.signalDiscoveryWake();
            });
            this.cancelKernelWatch = () => {
                watching = false;
                stop?.();
            };
        });
    }

    wakeDiscovery() {
        const event = this.state === State.WakeOnLan ? Event.WakeInterrupt : Event.Wake;
        if (this.state !== State.Discover && this.state !== State.WakeOnLan) return false;
        this.state = State.Disconnected;
        this.notify(event);
        return true;
    }

    joinDiscoveredNetwork(group: string) {
        const matches = this.scannedNetworks.filter(network => network.group === group && !network.mode);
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
        const manager = this.context.threadManager;
        let worker: Thread;
        try {
            worker = manager.create('SceNetAdhocctl', 0, priority, Math.ceil(stackSize / 0x100) * 0x100,
                PspThreadAttributes.User | PspThreadAttributes.LowFF);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        product.position -= 4;
        this.product = product.readBytes(16).slice();
        this.authInitialized = true;
        this.eventThread = worker;
        this.pendingNotifications = [];
        worker.id = manager.threadUids.allocate(worker);
        worker.prepareStart(0, 0);
        worker.kernelEntry = sceNetAdhocctl.runEventThread({control: this, thread: worker});
        worker.onExit = sceNetAdhocctl.exitEventThread({control: this, thread: worker});
        const config = this.context.config;
        this.context.netManager.configureAdhoc(this.product.subarray(0, 13), config.nickname, config.adhocChannel);
        manager.clock.advanceMicroseconds(9530);
        worker.start();
        return 0;
    }

    @nativeFunction(0x9D689E13, 150)
    @I32 sceNetAdhocctlTerm() {
        this.terminate();
        this.context.threadManager.clock.advanceMicroseconds(152);
        return 0;
    }

    terminate() {
        this.clearSession();
        this.authInitialized = false;
    }

    private clearSession() {
        if (this.product) sceNetAdhocDiscover.getInitialized(this.context.moduleManager)?.onControlClosed();
        this.cancelTransition();
        this.clearKernelDiscovery();
        this.clearGameMode();
        this.clearIdleDisconnect();
        this.cancelScan?.();
        this.cancelScan = undefined;
        this.scannedNetworks = [];
        this.product = undefined;
        this.handlers.clear();
        this.pendingNotifications = undefined;
        const worker = this.eventThread;
        this.eventThread = undefined;
        if (worker && (!worker.inCallback || worker.manager.current !== worker)) worker.stop('Ad Hoc control closed');
        this.state = State.Disconnected;
        this.context.netManager.leaveAdhocGroup();
    }

    @nativeFunction(0xEC0635C1, 150)
    @I32 sceNetAdhocctlCreate(@PTR name: Stream | string | null) {
        return this.connect(this.readGroupName(name), 1110000);
    }

    @nativeFunction(0x0AD043ED, 150)
    @I32 sceNetAdhocctlConnect(@PTR name: Stream | string | null) {
        const group = this.readGroupName(name);
        const network = this.scannedNetworks.find(entry => entry.group === group && !entry.mode);
        return this.connect(group, network ? 3450000 : 4100000, network, true);
    }

    private readGroupName(name: Stream | string | null) {
        return typeof name === 'string' ? name : name?.readStringz(8) ?? null;
    }

    @nativeFunction(0x5E7F79C9, 150)
    @I32 sceNetAdhocctlJoin(@PTR output: Stream | null) {
        if (!output || output.available < SCAN_INFO_SIZE) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        output.readUInt32(); // Next entry pointer.
        const channel = output.readInt32();
        const group = output.readString(8).split('\0', 1)[0];
        const bssid = output.readBytes(6).slice();
        if (![1, 6, 11].includes(channel)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        return this.connect(group, 531000, {group, channel, bssid});
    }

    private connect(group: string | null, delay: number, target?: AdhocNetwork, joinByName = false) {
        group ??= "";
        const error = this.requestError();
        if (error !== undefined) return error;
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        this.context.threadManager.clock.advanceMicroseconds(joinByName ? 18 : 17);
        this.clearIdleDisconnect();
        this.scheduleTransition(delay, () => {
            const network = this.context.netManager;
            if (network.infrastructureActive) {
                this.notify(Event.Error, SceKernelErrors.ERROR_WLAN_ALREADY_IN_USE);
                return;
            }
            if (target) network.waitForAdhocDiscovery(this.context.threadManager.clock, 700000);
            network.joinAdhocGroup(group, target, joinByName);
            this.state = State.Connected;
            this.notify(Event.Connected);
        });
        return 0;
    }

    @nativeFunction(0xA5C055CE, 150)
    @I32 sceNetAdhocctlCreateEnterGameMode(@STRING group: string | null, @I32 type: number, @I32 count: number,
        @PTR addresses: Stream | null, @U32 timeout: number, @I32 flag: number) {
        return this.createGameMode(group, type, count, count, addresses, timeout);
    }

    @nativeFunction(0xB0B80E80, 150)
    @I32 sceNetAdhocctlCreateEnterGameModeMin(@STRING group: string | null, @I32 type: number, @I32 minimum: number,
        @I32 count: number, @PTR addresses: Stream | null, @U32 timeout: number, @I32 flag: number) {
        return this.createGameMode(group, type, minimum, count, addresses, timeout);
    }

    private createGameMode(group: string | null, type: number, minimum: number, count: number, addresses: Stream | null, timeout: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!group || !/^[a-zA-Z0-9]{1,8}$/.test(group) || type < 1 || type > 3 ||
            minimum < 2 || minimum > count || count > (type === 1 ? 4 : GAME_MODE_MEMBER_LIMIT) ||
            !addresses || addresses.available < count * 6) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        const error = this.requestError();
        if (error !== undefined) return error;
        const network = this.context.netManager;
        const members = Array.from({length: count}, () => addresses.readBytes(6).slice());
        if (!network.isLocalMac(members[0])) {
            this.notifyLater(Event.Error, 1000, SceKernelErrors.ERROR_NET_ADHOC_INVALID_ADDRESS);
            return 0;
        }
        members[0] = network.mac;
        this.beginGameMode(group, members[0], timeout, members);
        return 0;
    }

    @nativeFunction(0x1FF89745, 150)
    @I32 sceNetAdhocctlJoinEnterGameMode(@STRING group: string | null, @PTR address: Stream | null,
        @U32 timeout: number, @I32 flag: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!group || !/^[a-zA-Z0-9]{1,8}$/.test(group) || !address || address.available < 6) {
            return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        }
        const error = this.requestError();
        if (error !== undefined) return error;
        this.beginGameMode(group, address.readBytes(6).slice(), timeout);
        return 0;
    }

    private beginGameMode(group: string, host: Uint8Array, timeout: number, members?: Uint8Array[]) {
        this.clearIdleDisconnect();
        const network = this.context.netManager;
        if (network.infrastructureActive) {
            this.notifyLater(Event.Error, 1000, SceKernelErrors.ERROR_WLAN_ALREADY_IN_USE);
            return;
        }
        const clock = this.context.threadManager.clock;
        const start = clock.microseconds;
        const hostAddress = mac2string(host);
        const scanned = this.scannedNetworks.find(entry => entry.mode === 1 && entry.group === group && mac2string(entry.bssid) === hostAddress);
        let cancelReady: (() => void) | undefined;
        const enter = (roster: Uint8Array[]) => {
            this.cancelGameModeJoin?.();
            this.gameModeMembers = roster;
            this.gameModeData.start(roster);
            this.state = State.GameMode;
            this.notify(Event.GameMode);
        };
        const ready = (peers: AdhocPeer[]) => {
            const online = new Set(peers.map(peer => mac2string(peer.mac)));
            if (!members?.slice(1).every(member => online.has(mac2string(member)))) {
                cancelReady?.();
                cancelReady = undefined;
                return;
            }
            if (cancelReady) return;
            // A host holds its initial join window open before synchronizing with the participants.
            const delay = Math.max(0, GAME_MODE_JOIN_WINDOW_US - (clock.microseconds - start)) + 1350000;
            cancelReady = clock.schedule(delay, () => {
                const bytes = new Uint8Array(members.length * 6);
                members.forEach((mac, index) => bytes.set(mac, index * 6));
                network.send(ADHOC_GAME_MODE_PORT, GAME_MODE_READY_PACKET, BROADCAST_MAC, bytes);
                enter(members);
            });
        };
        const listener = members ? network.onAdhocPeersChanged.add(ready) :
            network.onmessage(ADHOC_GAME_MODE_PORT).add(packet => {
                const {payload} = packet;
                if (packet.type !== GAME_MODE_READY_PACKET || mac2string(packet.mac) !== hostAddress ||
                    payload.length < 12 || payload.length > GAME_MODE_MEMBER_LIMIT * 6 || payload.length % 6 ||
                    mac2string(payload.subarray(0, 6)) !== hostAddress) return;
                const roster = Array.from({length: payload.length / 6}, (_, index) => payload.subarray(index * 6, index * 6 + 6));
                if (roster.some(mac => network.isLocalMac(mac))) enter(roster);
            });
        const cancelConnect = clock.schedule(members ? 1800000 : 1000, () => {
            if (network.infrastructureActive) {
                this.clearGameMode();
                this.notify(Event.Error, SceKernelErrors.ERROR_WLAN_ALREADY_IN_USE);
                return;
            }
            network.joinAdhocGroup(group, {
                group, bssid: host, channel: scanned?.channel ?? (this.context.config.adhocChannel || 1), mode: 1,
            }, false);
        });
        const cancelTimeout = timeout ? clock.schedule(timeout, () => {
            this.clearGameMode();
            network.leaveAdhocGroup();
            // A host that finished bringing up the group can time out waiting
            // for the radio handshake. Earlier timeouts come from Adhocctl.
            const error = members && timeout > GAME_MODE_JOIN_WINDOW_US
                ? SceKernelErrors.ERROR_NET_ADHOC_TIMEOUT : SceKernelErrors.ERROR_NET_ADHOCCTL_TIMEOUT;
            this.notify(Event.Error, error);
        }) : undefined;
        this.cancelGameModeJoin = () => {
            this.cancelGameModeJoin = undefined;
            listener.cancel();
            cancelConnect();
            cancelReady?.();
            cancelTimeout?.();
        };
    }

    @nativeFunction(0xCF8E084D, 150)
    @I32 sceNetAdhocctlExitGameMode() {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (this.transitioning) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        if (this.state === State.Connected) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_IBSS;
        if (this.state === State.GameMode) this.disconnect(645000);
        return 0;
    }

    @nativeFunction(0x5A014CE0, 150)
    @I32 sceNetAdhocctlGetGameModeInfo(@PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!this.gameModeMembers) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_IN_GAME_MODE;
        if (!output || output.available < 4 + GAME_MODE_MEMBER_LIMIT * 6) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        output.writeInt32(this.gameModeMembers.length);
        for (const mac of this.gameModeMembers) output.writeBytes(mac);
        return 0;
    }

    private clearGameMode() {
        this.cancelGameModeJoin?.();
        this.gameModeMembers = undefined;
        this.gameModeData.stop();
    }

    onWlanUnavailable() {
        sceNetAdhocDiscover.getInitialized(this.context.moduleManager)?.onWlanUnavailable();
        const active = this.transitioning || !this.disconnected;
        this.cancelTransition();
        this.clearIdleDisconnect();
        this.clearKernelDiscovery();
        this.cancelScan?.();
        this.cancelScan = undefined;
        this.scannedNetworks = [];
        this.clearGameMode();
        this.context.netManager.leaveAdhocGroup();
        this.state = State.Disconnected;
        if (active) this.notify(Event.Error, SceKernelErrors.ERROR_NET_ADHOCCTL_WLAN_SWITCH_OFF);
    }

    @nativeFunction(0x08FFF7A0, 150)
    @I32 sceNetAdhocctlScan() {
        const error = this.requestError();
        if (error === undefined || error === 0) this.scannedNetworks = [];
        if (error !== undefined) return error;
        this.clearIdleDisconnect();
        const scanDuration = this.context.config.adhocChannel ? 772000 : 992000;
        this.context.threadManager.clock.advanceMicroseconds(20);
        this.scheduleTransition(1000, () => {
            this.state = State.Scan;
            // A sweep visits a channel once. A group created after that
            // channel was probed becomes visible on the next scan.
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
        if (this.transitioning) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        this.context.threadManager.clock.advanceMicroseconds(12);
        if (this.state === State.Disconnected) {
            this.clearIdleDisconnect();
            this.cancelIdleDisconnect = this.context.threadManager.clock.schedule(140000, () => {
                this.cancelIdleDisconnect = undefined;
                this.notify(Event.Disconnected);
            });
            return 0;
        }
        this.disconnect(this.state === State.GameMode ? 645000 : 105000);
        return 0;
    }

    private disconnect(delay: number) {
        this.clearKernelDiscovery();
        const finish = () => {
            this.clearGameMode();
            this.context.netManager.leaveAdhocGroup();
            this.state = State.Disconnected;
            this.notify(Event.Disconnected);
        };
        if (this.state === State.Connected) {
            // Remote peers observe the radio departure before the local control thread reports it.
            const departure = 10000;
            this.scheduleTransition(departure, () => {
                this.context.netManager.pauseAdhocTransport();
                this.scheduleTransition(delay - departure, finish);
            });
        } else {
            this.scheduleTransition(delay, finish);
        }
    }

    @nativeFunction(0x20B317A0, 150)
    @I32 sceNetAdhocctlAddHandler(@THREAD thread: Thread, @U32 callback: number, @U32 argument: number) {
        return this.addHandler(callback, argument, false, thread.state.GP);
    }

    addHandler(callback: number, argument: number, kernel: boolean, gp: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!this.context.memory.isValidAddress(callback)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (this.handlers.size >= 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_TOO_MANY_HANDLERS;
        let id = 0;
        while (this.handlers.has(id)) id++;
        this.handlers.set(id, {callback, argument, kernel, gp});
        this.context.threadManager.clock.advanceMicroseconds(33);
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
        this.context.threadManager.clock.advanceMicroseconds(0.2);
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
    @I32 sceNetAdhocctlGetParameter(@PTR output: Stream | null, @THREAD thread: Thread) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        const network = this.context.netManager.adhocNetwork;
        if (!network || this.disconnected) return SceKernelErrors.ERROR_NET_ADHOCCTL_DISCONNECTED;
        if (!output || output.available < 148) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;

        const parameter = new Uint8Array(148);
        new DataView(parameter.buffer).setInt32(0, network.channel, true);
        const encoder = new TextEncoder();
        parameter.set(encoder.encode(network.group), 4);
        encoder.encodeInto(this.context.config.nickname, parameter.subarray(12, 139));
        parameter.set(network.bssid, 140);
        output.writeBytes(parameter);
        return thread.state.IC && thread.manager.dispatchEnabled && !thread.state.insideInterrupt
            ? thread.delay(9360, AcceptCallbacks.NO) : 0;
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
        this.context.threadManager.clock.advanceMicroseconds(4.2);
        if (this.state !== State.Connected && this.state !== State.GameMode) {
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
        this.context.threadManager.clock.advanceMicroseconds(1.55);
        return this.writeList(this.scannedNetworks, SCAN_INFO_SIZE, size, output, (stream, next, network) => {
            const record = Stream.fromSize(SCAN_INFO_SIZE);
            record.writeUInt32(next);
            record.writeInt32(network.channel);
            record.writeString(network.group);
            record.position = 16;
            record.writeBytes(network.bssid);
            record.position = 24;
            record.writeInt32(network.mode ?? 0);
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
        if (!this.context.netManager.wlanAvailable) return -1;
        if (this.transitioning || this.state === State.Discover || this.state === State.WakeOnLan) {
            return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
        }
        if (this.state === State.Connected || this.state === State.GameMode) {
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

    private clearKernelDiscovery() {
        this.cancelKernelWatch?.();
        this.cancelKernelWake?.();
        this.cancelKernelWatch = this.cancelKernelWake = undefined;
    }

    private notifyLater(event: Event, microseconds: number, error = 0) {
        const session = this.product;
        this.context.threadManager.clock.schedule(microseconds, () => {
            if (this.product === session) this.notify(event, error);
        });
    }

    private notify(event: Event, error = 0, kernelOnly = false) {
        const queue = this.pendingNotifications;
        if (!queue) {
            // Save states from before the event worker have no thread to resume.
            for (const {callback, argument, kernel} of this.handlers.values()) {
                if (!kernelOnly || kernel) this.context.callbackManager.executeLater(callback, [event, error, argument]);
            }
            return;
        }
        const worker = this.eventThread;
        if (!worker) return;
        for (const handler of this.handlers.values()) {
            if (!kernelOnly || handler.kernel) queue.push({handler, event, error});
        }
        if (queue.length && !worker.inCallback) worker.resume();
    }

    private dispatchEvent(thread: Thread) {
        const notification = this.pendingNotifications?.shift();
        if (!notification) {
            thread.suspend();
            return;
        }
        const {event, error, handler} = notification;
        thread.kernelEntry = undefined;
        thread.beginCallback(handler.callback, [event, error, handler.argument],
            sceNetAdhocctl.finishEventHandler({control: this, thread}));
        thread.state.GP = handler.gp ?? 0;
    }
}

export class sceNetAdhocctl_lib {
    constructor(private readonly context: EmulatorContext) { }

    private get control() {
        return this.context.moduleManager.getByName('sceNetAdhocctl').getInstance(sceNetAdhocctl)!;
    }

    @nativeFunction(0xF8BABD85, 150)
    @I32 sceNetAdhocctl_lib_AddHandler(@THREAD thread: Thread, @U32 callback: number, @U32 argument: number) {
        return this.control.addHandler(callback, argument, true, thread.state.GP);
    }

    @nativeFunction(0x1C679240, 150)
    @I32 sceNetAdhocctl_lib_DelHandler(@I32 handler: number) {
        return this.control.sceNetAdhocctlDelHandler(handler);
    }

    @nativeFunction(0xF6057CC4, 150)
    @I32 sceNetAdhocctl_lib_DiscoverSleep(@STRING group: string | null) {
        return this.control.enterKernelDiscovery(group, false);
    }

    @nativeFunction(0x1A2B6D03, 150)
    @I32 sceNetAdhocctl_lib_WolSleep(@STRING group: string | null) {
        return this.control.enterKernelDiscovery(group, true);
    }

    @nativeFunction(0x1572422C, 260)
    @I32 sceNetAdhocctlRequestSuspend() { return this.control.requestSuspend(); }
}
