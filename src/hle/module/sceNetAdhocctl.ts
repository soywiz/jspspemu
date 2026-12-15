import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, STRING, U32} from "../utils";

const enum State {
    Disconnected = 0,
    Connected = 1,
    Scan = 2,
}

const enum Event {
    Error = 0,
    Connected = 1,
    Disconnected = 2,
    Scan = 3,
}

export class sceNetAdhocctl {
    private state = State.Disconnected;
    private product?: Uint8Array;
    private authInitialized = false;
    private cancelPending?: () => void;
    private cancelIdleDisconnect?: () => void;
    private readonly handlers = new Map<number, {callback: number; argument: number}>();

    constructor(private context: EmulatorContext) { }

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
        return this.connect(group, 4100000);
    }

    private connect(group: string | null, delay: number) {
        group ??= "";
        const error = this.requestError();
        if (error !== undefined) return error;
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        this.clearIdleDisconnect();
        this.scheduleTransition(delay, () => {
            this.context.netManager.adhocGroup = group;
            this.context.netManager.connectOnce();
            this.state = State.Connected;
            this.notify(Event.Connected);
        });
        return 0;
    }

    @nativeFunction(0x08FFF7A0, 150)
    @I32 sceNetAdhocctlScan() {
        const error = this.requestError();
        if (error !== undefined) return error;
        this.clearIdleDisconnect();
        const scanDuration = this.context.config.adhocChannel ? 772000 : 992000;
        this.scheduleTransition(1000, () => {
            this.state = State.Scan;
            this.scheduleTransition(scanDuration - 1000, () => {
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
        const group = this.context.netManager.adhocGroup;
        if (group === undefined) return SceKernelErrors.ERROR_NET_ADHOCCTL_DISCONNECTED;
        if (!output || output.available < 148) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;

        const parameter = new Uint8Array(148);
        const config = this.context.config;
        const bssid = this.context.netManager.mac.slice();
        bssid[0] = (bssid[0] & 0xFC) | 2;
        bssid[5] ^= 0x80;
        new DataView(parameter.buffer).setInt32(0, config.adhocChannel || 1, true);
        const encoder = new TextEncoder();
        parameter.set(encoder.encode(group), 4);
        encoder.encodeInto(config.nickname, parameter.subarray(12, 139));
        parameter.set(bssid, 140);
        output.writeBytes(parameter);
        return 0;
    }

    @nativeFunction(0x8DB83FDC, 150)
    @I32 sceNetAdhocctlGetPeerInfo(@U32 _mac: number, @I32 size: number, @PTR output: Stream | null) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!output || output.available < 152) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (size < 152) return SceKernelErrors.ERROR_NET_ADHOC_INVALID_BUFFER_LENGTH;
        return SceKernelErrors.ERROR_NET_ADHOC_NO_ENTRY;
    }

    @nativeFunction(0xE162CB14, 150)
    @I32 sceNetAdhocctlGetPeerList(@PTR size: Stream | null, @U32 _output: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!size || size.available < 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        size.writeInt32(0);
        return this.state === State.Connected ? 0 : SceKernelErrors.ERROR_NET_ADHOC_NOT_IN_GROUP;
    }

    @nativeFunction(0x81AEE1BE, 150)
    @I32 sceNetAdhocctlGetScanInfo(@PTR size: Stream | null, @U32 _output: number) {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (!size || size.available < 4) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        size.writeInt32(0);
        return 0;
    }

    private requestError() {
        if (!this.product) return SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        if (this.cancelPending) return SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY;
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
