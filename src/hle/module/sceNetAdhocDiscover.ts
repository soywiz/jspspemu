import type {CpuState} from "../../core/cpu/cpu_core";
import type {EmulatorContext} from "../../emu/context";
import type {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import type {ModuleManager} from "../manager/module";
import {CPUSTATE, I32, nativeFunction, PTR} from "../utils";

const enum Phase { Starting, Listening, Scanning, Connecting, Stopping, Stopped, Done, ControlClosed }
const enum Result { PeerFound, Cancelled, NoPeer }
const enum DiscoverError { AlreadyStarted = 0x80411301, InvalidParameter = 0x80411302, CannotSuspend = 0x80411303 }
const BEACON_INTERVAL_US = 102400;
const INIT_STACK_SIZE = 0xFE0;
const DISCOVERY_STACK_SIZE = 0xFF0;

function hasStackSpace(state: CpuState, required: number) {
    return !!state.thread && state.thread.getStackPointerDistance(state.SP) >= required;
}

interface Discovery {
    group: string;
    output: Stream;
    wakeOnLan: boolean;
    timeout: number;
    phase: Phase;
    stop?: number;
    wakeAt?: number;
    deadline?: number;
    host: boolean;
    peerSince?: number;
    cancelWatch?: () => void;
}

export class sceNetAdhocDiscover {
    private discovery?: Discovery;
    private suspendAllowed = false;

    static getInitialized(modules: ModuleManager) {
        if (modules.initializedModules.includes('sceNetAdhocDiscover')) {
            return modules.getByName('sceNetAdhocDiscover').getInstance(sceNetAdhocDiscover);
        }
    }

    constructor(private context: EmulatorContext) { }

    private get ctl() {
        this.context.moduleManager.getByName('sceNetAdhocctl');
        return this.context.adhocControl!;
    }

    @nativeFunction(0x941B3877, 150)
    @I32 sceNetAdhocDiscoverInitStart(@PTR parameter: Stream | null, @CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, INIT_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        if (this.discovery) return DiscoverError.AlreadyStarted;
        if (!parameter || parameter.available < 20) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const input = parameter.slice();
        const mode = input.readUInt32();
        const group = input.readString(8).split('\0', 1)[0];
        const timeout = input.readUInt32() * 1000000;
        if (mode > 1 || !timeout) return DiscoverError.InvalidParameter;
        this.suspendAllowed = false;
        this.discovery = {group, output: input.sliceWithLength(16, 4), wakeOnLan: mode === 1, timeout,
            phase: Phase.Starting, host: false};
        return 0;
    }

    @nativeFunction(0x944DDBC6, 150)
    @I32 sceNetAdhocDiscoverGetStatus(@CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, DISCOVERY_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        if (!this.discovery) return 0;
        return this.discovery.phase === Phase.Done ? 2 : 1;
    }

    @nativeFunction(0xF7D13214, 150)
    @I32 sceNetAdhocDiscoverStop(@CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, DISCOVERY_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        if (this.discovery && this.discovery.phase !== Phase.Done && this.discovery.phase !== Phase.ControlClosed) {
            this.suspendAllowed = false;
            this.discovery.stop = Result.Cancelled;
        }
        return 0;
    }

    @nativeFunction(0xA2246614, 150)
    @I32 sceNetAdhocDiscoverTerm(@CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, DISCOVERY_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        if (this.discovery && this.discovery.phase !== Phase.Done) return DiscoverError.AlreadyStarted;
        this.discovery = undefined;
        return 0;
    }

    terminate() {
        const cancelWatch = this.discovery?.cancelWatch;
        this.discovery = undefined;
        this.suspendAllowed = false;
        cancelWatch?.();
    }

    onWlanUnavailable() {
        this.suspendAllowed = false;
        const operation = this.discovery;
        if (operation && operation.phase !== Phase.Starting && operation.phase !== Phase.Done) {
            operation.stop ??= SceKernelErrors.ERROR_NET_ADHOCCTL_WLAN_SWITCH_OFF;
        }
    }

    onControlClosed() {
        this.suspendAllowed = false;
        const operation = this.discovery;
        if (!operation || operation.phase === Phase.Done) return;
        operation.stop ??= SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED;
        operation.phase = Phase.ControlClosed;
        operation.cancelWatch?.();
        operation.cancelWatch = undefined;
    }

    @nativeFunction(0xA423A21B, 150)
    @I32 sceNetAdhocDiscoverRequestSuspend(@CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, DISCOVERY_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        if (this.discovery || !this.suspendAllowed) return DiscoverError.CannotSuspend;
        const result = this.ctl.requestSuspend();
        if (result === 0) this.suspendAllowed = false;
        return result;
    }

    @nativeFunction(0x52DE1B97, 150)
    @I32 sceNetAdhocDiscoverUpdate(@CPUSTATE state: CpuState) {
        if (!hasStackSpace(state, DISCOVERY_STACK_SIZE)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        const operation = this.discovery;
        if (!operation || operation.phase === Phase.Done) return 0;
        // Publish the old operation's result without using a control session reopened by the caller.
        if (operation.phase === Phase.ControlClosed) return this.finish(operation, operation.stop!);
        const ctl = this.ctl;
        const now = this.context.threadManager.clock.microseconds;
        if (operation.deadline !== undefined && now >= operation.deadline) operation.stop ??= Result.NoPeer;

        if (operation.stop !== undefined && operation.phase !== Phase.Stopping) {
            if (ctl.transitioning) return 0;
            if (ctl.disconnected) return this.finish(operation, operation.stop);
            ctl.sceNetAdhocctlDisconnect();
            operation.phase = Phase.Stopping;
            return 0;
        }

        switch (operation.phase) {
            case Phase.Starting: {
                const result = ctl.enterDiscovery(operation.wakeOnLan);
                if (result !== 0) return this.finish(operation, result);
                operation.phase = Phase.Listening;
                operation.cancelWatch = this.context.netManager.watchAdhocDiscovery(operation.group, host => {
                    if (this.discovery !== operation || operation.phase !== Phase.Listening || operation.stop !== undefined) return;
                    operation.host = host;
                    operation.wakeAt ??= this.context.threadManager.clock.microseconds + 4000000;
                    if (operation.wakeOnLan) ctl.signalDiscoveryWake();
                });
                break;
            }
            case Phase.Listening: {
                if (operation.wakeAt === undefined || now < operation.wakeAt || !ctl.wakeDiscovery()) break;
                if (operation.wakeOnLan) this.suspendAllowed = true;
                operation.deadline = now + operation.timeout;
                operation.phase = operation.host ? Phase.Connecting : Phase.Scanning;
                const result = operation.host ? ctl.sceNetAdhocctlCreate(operation.group) : ctl.sceNetAdhocctlScan();
                if (result !== 0) return this.finish(operation, result);
                break;
            }
            case Phase.Scanning: {
                if (ctl.transitioning) break;
                const result = ctl.joinDiscoveredNetwork(operation.group);
                if (result === undefined) {
                    const scan = ctl.sceNetAdhocctlScan();
                    if (scan !== 0) return this.finish(operation, scan);
                } else {
                    if (result !== 0) return this.finish(operation, result);
                    operation.phase = Phase.Connecting;
                }
                break;
            }
            case Phase.Connecting:
                if (ctl.transitioning || !this.context.netManager.adhocPeers.length) {
                    operation.peerSince = undefined;
                    break;
                }
                // Both consoles must have time to observe the new radio peer
                // before a successful Discover caller can immediately leave.
                operation.peerSince ??= now;
                if (now - operation.peerSince >= BEACON_INTERVAL_US) {
                    return this.finish(operation, Result.PeerFound);
                }
                break;
            case Phase.Stopping:
                if (!ctl.transitioning && ctl.disconnected) {
                    // One Update reports the disconnected control state before discovery completes.
                    operation.phase = Phase.Stopped;
                }
                break;
        }
        return 0;
    }

    private finish(operation: Discovery, result: number) {
        operation.cancelWatch?.();
        operation.cancelWatch = undefined;
        operation.output.slice().writeUInt32(result);
        operation.phase = Phase.Done;
        return 0;
    }
}
