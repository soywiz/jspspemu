import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {copyWlanProfile, type WlanAccessPoint, type WlanProfile} from "../config";
import {formatIPv4, type InetLanLease} from '../manager/inet_lan';
import {OutOfMemoryError} from "../manager/memory";
import {PspThreadAttributes, Thread} from "../manager/thread";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";

const enum State { Disconnected, Scanning, Joining, GettingIp, GotIp }
const enum Event { ConnectRequest, ScanRequest, ScanComplete, Established, GotIp, Disconnect, Error, ScanSsidComplete = 11 }
export {State as ApctlState, Event as ApctlEvent};
export const enum ApctlAddressField { Ip = 8, Netmask, Gateway, PrimaryDns, SecondaryDns }
export const apctlAddressLength = 16;

const accessPointLimit = 19;
const scanDuration = 1600000;
const gameHandlerLimit = 2;
const internalHandlerLimit = 32;

type ApctlCallback = (previous: State, next: State, event: Event, error: number) => void;
interface ApctlHandler { address: number; argument: number; local?: ApctlCallback; }

export class sceNetApctl {
    private initialized = false;
    private state = State.Disconnected;
    private cancelOperation?: () => void;
    private connected?: WlanAccessPoint;
    private connectedProfile?: WlanProfile;
    private connectedProfileId?: number;
    private readonly knownAccessPoints = new Set<WlanAccessPoint>();
    private eventThread?: Thread;
    private readonly pendingCallbacks: Array<{address: number, args: [State, State, Event, number, number], local?: ApctlCallback}> = [];
    private readonly handlers = new Map<number, ApctlHandler>();
    private scanningBySsid = false;
    private scanQueued = false;
    private scanResults: WlanAccessPoint[] = [];
    private ssidResults: WlanAccessPoint[] = [];

    constructor(private context: EmulatorContext) { }

    get associationPending() {
        return this.state === State.Joining || this.state === State.GettingIp;
    }

    get currentState() { return this.initialized ? this.state : Errors.ERROR_NET_APCTL_NOT_INITIALIZED; }

    get connectionResult() {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        return this.state === State.GotIp ? 0 : Errors.ERROR_NET_APCTL_NOT_CONNECTED;
    }

    get activeProxyProfile(): Pick<WlanProfile, 'proxy' | 'proxyCredentials'> | undefined {
        if (this.state === State.GotIp && this.context.netManager.lan?.lease) return this.connectedProfile;
    }

    get manualDnsServers() {
        const ipv4 = this.connectedProfile?.ipv4;
        if (ipv4?.manualDns) {
            return [ipv4.primaryDns ?? 0, ipv4.secondaryDns ?? 0];
        }
    }

    getAddressInfo(code: ApctlAddressField, profileId?: number) {
        if (profileId !== undefined && (this.state !== State.GotIp || this.connectedProfileId !== profileId)) return;
        const lease = this.context.netManager.lan?.lease;
        if (!lease) return;
        const [primaryDns, secondaryDns] = this.manualDnsServers ?? [lease.gateway, 0];
        const address = [lease.ip, lease.mask, lease.gateway, primaryDns, secondaryDns][code - ApctlAddressField.Ip];
        if (address !== undefined) return formatIPv4(address);
    }

    @nativeFunction(0xE2F91F9B, 150)
    @I32 sceNetApctlInit(@I32 stackSize: number, @I32 priority: number) {
        if (this.initialized) return Errors.ERROR_NET_APCTL_ALREADY_INITIALIZED;
        const manager = this.context.threadManager;
        try {
            const thread = manager.create('SceNetApctl', 0, priority, Math.max(0x200, stackSize), PspThreadAttributes.Kernel,
                manager.memoryManager.kernelPartition);
            thread.prepareStart(0, 0);
            thread.kernelEntry = () => this.dispatchCallback(thread);
            this.eventThread = thread;
            thread.start();
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_NET_NO_SPACE;
            throw error;
        }
        this.initialized = true;
        manager.clock.advanceMicroseconds(185);
        return this.context.withWlanProfiles(() => 0);
    }

    @nativeFunction(0xB3EDD0EC, 150)
    @I32 sceNetApctlTerm() {
        this.terminate();
        this.context.threadManager.clock.advanceMicroseconds(146);
        return 0;
    }

    terminate() {
        this.cancelOperation?.();
        this.cancelOperation = undefined;
        this.scanningBySsid = this.scanQueued = false;
        this.scanResults = [];
        this.ssidResults = [];
        this.handlers.clear();
        this.pendingCallbacks.length = 0;
        const thread = this.eventThread;
        this.eventThread = undefined;
        if (thread && (!thread.inCallback || this.context.threadManager.current !== thread)) this.stopThread(thread);
        this.connected = undefined;
        this.connectedProfile = undefined;
        this.connectedProfileId = undefined;
        this.context.netManager.leaveInfrastructure();
        this.state = State.Disconnected;
        this.initialized = false;
    }

    @nativeFunction(0x5DEAC81B, 150)
    @I32 sceNetApctlGetState(@U32 address: number) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        const memory = this.context.memory;
        if ((address & 3) !== 0 || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < 4) {
            return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        }
        memory.sw(address, this.state);
        this.context.threadManager.clock.advanceMicroseconds(0.18);
        return 0;
    }

    @nativeFunction(0xCFB957C6, 150)
    @I32 sceNetApctlConnect(@I32 profile: number, @THREAD thread?: Thread) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (!this.context.netManager.wlanAvailable) return Errors.ERROR_NET_APCTL_WLAN_SWITCH_OFF;
        if (profile < 0) return Errors.ERROR_NETPARAM_BAD_CONFIG_ID;
        const config = this.context.config;
        const settings = config.wlanProfile(profile);
        if (!settings) return Errors.ERROR_NETPARAM_BAD_NETCONF;
        if (this.cancelOperation || this.state !== State.Disconnected) return Errors.ERROR_NET_APCTL_BUSY;
        let requested: InetLanLease | undefined;
        if (settings.ipv4?.manual) {
            const {ip, mask, gateway} = settings.ipv4;
            if (ip === undefined || mask === undefined || gateway === undefined) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
            requested = {ip, mask, gateway};
        }
        const accessPoint = config.wlanAccessPoints.find(entry => entry.ssid === settings.ssid);
        const known = accessPoint !== undefined && this.knownAccessPoints.has(accessPoint);
        const association = accessPoint?.localNetwork ? known ? 2420000 : 2570000 : 350000;
        this.notify(State.Joining, Event.ConnectRequest);
        this.schedule(association, () => {
            const network = this.context.netManager;
            if (network.adhocGroup !== undefined || !accessPoint) {
                this.notify(State.Disconnected, Event.Error, network.adhocGroup !== undefined
                    ? Errors.ERROR_WLAN_ALREADY_IN_USE : 0x80410a07);
                return;
            }
            if (requested && !accessPoint.localNetwork) {
                this.notify(State.Disconnected, Event.Error, Errors.ERROR_NET_APCTL_NOT_CONNECTED);
                return;
            }
            this.connected = accessPoint;
            this.connectedProfile = copyWlanProfile(settings);
            this.connectedProfileId = profile;
            network.infrastructureActive = true;
            this.notify(State.GettingIp, Event.Established);
            if (accessPoint.localNetwork) network.joinInfrastructure(accessPoint.bssid, lease => {
                if (this.connected !== accessPoint) return;
                if (lease) {
                    if (this.cancelOperation) return;
                    const ready = () => {
                        this.knownAccessPoints.add(accessPoint);
                        this.notify(State.GotIp, Event.GotIp);
                    };
                    if (requested) ready();
                    else this.schedule(known ? 1150000 : 4050000, ready);
                } else {
                    this.cancelOperation?.();
                    this.cancelOperation = undefined;
                    this.connected = undefined;
                    this.notify(State.Disconnected, Event.Error, Errors.ERROR_NET_APCTL_NOT_CONNECTED);
                }
            }, requested);
        });
        return accessPoint?.localNetwork && thread ? thread.runKernelWork(11150, 0, false) : 0;
    }

    @nativeFunction(0x24FE91A1, 150)
    @I32 sceNetApctlDisconnect() {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        this.cancelOperation?.();
        this.cancelOperation = undefined;
        this.scanQueued = this.scanningBySsid = false;
        if (this.state !== State.Disconnected) {
            this.schedule(this.connected?.localNetwork ? 1080000 : 60000, () => {
                this.connected = undefined;
                this.context.netManager.leaveInfrastructure();
                this.notify(State.Disconnected, Event.Disconnect);
            });
        }
        return 0;
    }

    @nativeFunction(0x2BEFDF23, 150)
    @I32 sceNetApctlGetInfo(@I32 code: number, @PTR output: Stream | null) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        const entry = this.connected;
        if (!entry) return Errors.ERROR_NET_APCTL_NOT_CONNECTED;
        const isAddress = code >= ApctlAddressField.Ip && code <= ApctlAddressField.SecondaryDns;
        const address = isAddress ? this.getAddressInfo(code) : undefined;
        if (isAddress && address === undefined) return Errors.ERROR_NET_APCTL_NOT_CONNECTED;
        const size = isAddress ? apctlAddressLength : [64, 6, 32, 4, 4, 1, 1, 1, 0, 0, 0, 0, 0, 4, 128, 2, 4, 4, 4][code];
        if (!size) return Errors.ERROR_NET_APCTL_INVALID_CODE;
        if (!output || output.available < size) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        this.context.threadManager.clock.advanceMicroseconds(8.2);
        if (address !== undefined) {
            writeInfoText(output, size, address);
            return 0;
        }
        const proxy = this.connectedProfile?.proxy;
        switch (code) {
            case 0: writeInfoText(output, size, this.connectedProfile?.name ?? entry.ssid); break;
            case 2: writeInfoText(output, size, entry.ssid); break;
            case 1: output.writeBytes(entry.bssid); break;
            case 3: output.writeInt32(new TextEncoder().encode(entry.ssid).subarray(0, 32).length); break;
            case 4: output.writeInt32(entry.security); break;
            case 5: output.writeUInt8(entry.strength); break;
            case 6: output.writeUInt8(entry.channel); break;
            case 7: output.writeUInt8(Number(this.context.config.wlanPowerSave)); break;
            case 13: output.writeUInt32(Number(proxy?.enabled ?? false)); break;
            case 14: writeInfoText(output, size, proxy?.hostname ?? '', size - 1); break;
            case 15: output.writeUInt16(proxy?.port ?? 0); break;
            case 16: output.writeUInt32(this.connectedProfile?.authentication?.eapType ?? 0); break;
            case 17: output.writeUInt32(Number(this.connectedProfile?.startBrowser ?? false)); break;
            case 18: output.writeUInt32(Number(Boolean(this.connectedProfile?.wifiConfig))); break;
        }
        return 0;
    }

    @nativeFunction(0x8ABADD51, 150)
    @I32 sceNetApctlAddHandler(@U32 address: number, @U32 argument: number) {
        return this.addHandler(address, argument, gameHandlerLimit);
    }

    addInternalHandler(address: number, argument: number) {
        return this.addHandler(address, argument, internalHandlerLimit);
    }

    addLocalHandler(local: ApctlCallback) {
        return this.addHandler(0, 0, internalHandlerLimit, local);
    }

    removeLocalHandler(id: number) {
        const local = this.handlers.get(id)?.local;
        if (!local) return;
        this.handlers.delete(id);
        for (let index = this.pendingCallbacks.length - 1; index >= 0; index--) {
            if (this.pendingCallbacks[index].local === local) this.pendingCallbacks.splice(index, 1);
        }
    }

    @nativeFunction(0xA7BB73DF, 200)
    @I32 sceNetApctlAddInternal03Handler(@U32 address: number, @U32 argument: number) {
        return this.addInternalHandler(address, argument);
    }

    private addHandler(address: number, argument: number, limit: number, local?: ApctlCallback) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (this.handlers.size >= limit || (!local && !this.context.memory.isValidAddress(address))) return Errors.ERROR_NET_APCTL_TOO_MANY_HANDLERS;
        let id = 0;
        while (this.handlers.has(id)) id++;
        this.handlers.set(id, {address, argument, local});
        return id;
    }

    @nativeFunction(0x5963991B, 150)
    @I32 sceNetApctlDelHandler(@I32 id: number) {
        return this.deleteHandler(id, gameHandlerLimit);
    }

    deleteInternalHandler(id: number) {
        return this.deleteHandler(id, internalHandlerLimit);
    }

    @nativeFunction(0x6F5D2981, 200)
    @I32 sceNetApctlDelInternal03Handler(@I32 id: number) {
        return this.deleteInternalHandler(id);
    }

    private deleteHandler(id: number, limit: number) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (id < 0 || id >= limit) return Errors.ERROR_NET_APCTL_INVALID_INDEX;
        return this.handlers.delete(id) ? 0 : Errors.ERROR_NET_APCTL_NO_ENTRY;
    }

    @nativeFunction(0xE9B2E5E6, 150)
    @I32 sceNetApctlScanUser() {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (!this.context.netManager.wlanAvailable) return Errors.ERROR_NET_APCTL_WLAN_SWITCH_OFF;
        if (this.scanningBySsid && !this.scanQueued) {
            this.scanQueued = true;
            return 0;
        }
        if (this.cancelOperation && !this.scanningBySsid && this.state === State.Disconnected) {
            // The request is busy and has reached the radio worker even if
            // the public scan state was still idle on the caller's last poll.
            this.cancelOperation();
            this.beginScan();
            return Errors.ERROR_NET_APCTL_BUSY;
        }
        if (this.cancelOperation || this.state !== State.Disconnected) return Errors.ERROR_NET_APCTL_BUSY;
        this.startScan();
        return 0;
    }

    private startScan() {
        this.scanResults = [];
        this.schedule(1000, () => this.beginScan());
    }

    private beginScan() {
        this.notify(State.Scanning, Event.ScanRequest);
        this.schedule(scanDuration, () => {
            this.scanResults = this.findAccessPoints(null);
            this.notify(State.Disconnected, Event.ScanComplete);
        });
    }

    @nativeFunction(0xA3E77E13, 150)
    @I32 sceNetApctlScanSSID2(@STRING ssid: string | null) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (!this.context.netManager.wlanAvailable) return Errors.ERROR_NET_APCTL_WLAN_SWITCH_OFF;
        if (ssid !== null && new TextEncoder().encode(ssid).length > 32) return Errors.ERROR_NET_APCTL_INVALID_SSID;
        if (this.cancelOperation || this.state !== State.Disconnected) return Errors.ERROR_NET_APCTL_BUSY;
        this.scanningBySsid = true;
        this.ssidResults = [];
        this.schedule(scanDuration, () => {
            this.ssidResults = this.findAccessPoints(ssid);
            this.scanningBySsid = false;
            this.notify(State.Disconnected, Event.ScanSsidComplete);
            if (this.scanQueued) {
                this.scanQueued = false;
                this.startScan();
            }
        });
        return 0;
    }

    private findAccessPoints(ssid: string | null) {
        return this.context.config.wlanAccessPoints.filter(entry => ssid === null || entry.ssid === ssid)
            .sort((a, b) => b.strength - a.strength).slice(0, accessPointLimit);
    }

    onWlanUnavailable() {
        const active = this.cancelOperation !== undefined || this.state !== State.Disconnected;
        this.cancelOperation?.();
        this.cancelOperation = undefined;
        this.scanQueued = this.scanningBySsid = false;
        this.scanResults = this.ssidResults = [];
        this.connected = undefined;
        this.context.netManager.leaveInfrastructure();
        if (active) this.notify(State.Disconnected, Event.Error, Errors.ERROR_NET_APCTL_WLAN_SWITCH_OFF);
    }

    @nativeFunction(0x6BDDCB8C, 150)
    @I32 sceNetApctlGetBSSDescIDListUser(@PTR size: Stream | null, @U32 output: number) {
        return this.writeScanList(this.scanResults, size, output);
    }

    @nativeFunction(0xF25A5006, 150)
    @I32 sceNetApctlGetBSSDescIDList2(@PTR size: Stream | null, @U32 output: number) {
        return this.writeScanList(this.ssidResults, size, output);
    }

    private writeScanList(entries: WlanAccessPoint[], size: Stream | null, address: number) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (!size || size.available < 4) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        if (!address) {
            size.writeInt32(entries.length * 8);
            return 0;
        }
        const memory = this.context.memory;
        if (!memory.isValidAddress(address)) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        const capacity = Math.min(size.slice().readInt32(), memory.availableAfterAddress(address));
        const count = Math.max(0, Math.min(entries.length, Math.floor(capacity / 8)));
        const list = memory.getPointerStream(address, count * 8)!;
        size.writeInt32(count * 8);
        for (let id = 1; id <= count; id++) {
            list.writeUInt32(id === count ? 0 : address + id * 8).writeInt32(id);
        }
        return 0;
    }

    @nativeFunction(0x04776994, 150)
    @I32 sceNetApctlGetBSSDescEntryUser(@I32 id: number, @I32 code: number, @PTR output: Stream | null) {
        return this.getScanEntry(this.scanResults, id, code, output);
    }

    @nativeFunction(0x2935C45B, 150)
    @I32 sceNetApctlGetBSSDescEntry2(@I32 id: number, @I32 code: number, @PTR output: Stream | null) {
        return this.getScanEntry(this.ssidResults, id, code, output);
    }

    private getScanEntry(entries: WlanAccessPoint[], id: number, code: number, output: Stream | null) {
        if (!this.initialized) return Errors.ERROR_NET_APCTL_NOT_INITIALIZED;
        if (!output) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        if (id < 0 || id > accessPointLimit) return Errors.ERROR_NET_APCTL_INVALID_INDEX;
        const entry = entries[Math.max(0, id - 1)];
        if (!entry) return Errors.ERROR_NET_APCTL_NO_ENTRY;
        return this.writeDescriptor(entry, code, output);
    }

    private writeDescriptor(entry: WlanAccessPoint, code: number, output: Stream | null) {
        const size = [6, 33, 4, 1, 1, 4][code];
        if (!size) return Errors.ERROR_NET_APCTL_INVALID_CODE;
        if (!output || output.available < size) return Errors.ERROR_NET_APCTL_INVALID_ARGUMENT;
        const ssid = new TextEncoder().encode(entry.ssid).subarray(0, 32);
        switch (code) {
            case 0: output.writeBytes(entry.bssid); break;
            case 1: {
                const name = new Uint8Array(33);
                name.set(ssid);
                output.writeBytes(name);
                break;
            }
            case 2: output.writeInt32(ssid.length); break;
            case 3: output.writeUInt8(entry.channel); break;
            case 4: output.writeUInt8(entry.strength); break;
            case 5: output.writeInt32(entry.security); break;
        }
        return 0;
    }

    private schedule(delay: number, action: () => void) {
        this.cancelOperation = this.context.threadManager.clock.schedule(delay, () => {
            this.cancelOperation = undefined;
            action();
        });
    }

    private notify(next: State, event: Event, error = 0) {
        const previous = this.state;
        this.state = next;
        if (next === State.Disconnected) {
            this.connectedProfile = undefined;
            this.connectedProfileId = undefined;
        }
        for (const {address, argument, local} of this.handlers.values()) {
            this.pendingCallbacks.push({address, args: [previous, next, event, error, argument], local});
        }
        const thread = this.eventThread;
        if (this.pendingCallbacks.length && thread && !thread.inCallback) thread.resume();
    }

    private dispatchCallback(thread: Thread) {
        const callback = this.pendingCallbacks.shift();
        if (!callback) {
            thread.suspend();
            return;
        }
        if (callback.local) {
            const [previous, next, event, error] = callback.args;
            callback.local(previous, next, event, error);
            return;
        }
        thread.kernelEntry = undefined;
        thread.beginCallback(callback.address, callback.args, () => {
            if (this.eventThread === thread) thread.kernelEntry = () => this.dispatchCallback(thread);
            else this.stopThread(thread);
        });
    }

    private stopThread(thread: Thread) {
        thread.stop('Access point control terminated');
        thread.delete();
    }
}

function writeInfoText(output: Stream, size: number, text: string, textSize = size) {
    const field = new Uint8Array(size);
    new TextEncoder().encodeInto(text, field.subarray(0, textSize));
    output.writeBytes(field);
}

export class sceNetApctl_lib {
    constructor(private context: EmulatorContext) {}

    private get apctl() { return this.context.moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl)!; }

    @nativeFunction(0x7CFAB990, 150)
    @I32 sceNetApctlAddInternalHandler(@U32 address: number, @U32 argument: number) {
        return this.apctl.addInternalHandler(address, argument);
    }

    @nativeFunction(0xE11BAFAB, 150)
    @I32 sceNetApctlDelInternalHandler(@I32 id: number) {
        return this.apctl.deleteInternalHandler(id);
    }

    @nativeFunction(0xB3CF6849, 150)
    @I32 sceNetApctlScan() { return this.apctl.sceNetApctlScanUser(); }

    @nativeFunction(0x0C7FFA5C, 150)
    @I32 sceNetApctlGetBSSDescIDList(@PTR size: Stream | null, @U32 output: number) {
        return this.apctl.sceNetApctlGetBSSDescIDListUser(size, output);
    }

    @nativeFunction(0x96BEB231, 150)
    @I32 sceNetApctlGetBSSDescEntry(@I32 id: number, @I32 code: number, @PTR output: Stream | null) {
        return this.apctl.sceNetApctlGetBSSDescEntryUser(id, code, output);
    }
}

export class sceNetApctl_lib2 {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x4C19731F, 600)
    @I32 sceNetApctl_lib2_4C19731F(@I32 code: number, @PTR output: Stream | null) {
        const apctl = this.context.moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl)!;
        return apctl.sceNetApctlGetInfo(code, output);
    }
}
