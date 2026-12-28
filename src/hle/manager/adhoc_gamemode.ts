import type {EmulatorContext} from "../../emu/context";
import type {Stream} from "../../global/stream";
import {Cancelable, mac2string} from "../../global/utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";

export const ADHOC_GAME_MODE_PORT = 0x8000;
const gameModeUpdateInterval = 13300;
const driverImageSize = 256;
const broadcast = new Uint8Array(6);

interface Replica {
    buffer: Stream;
    latest?: Uint8Array;
    timestamp: number;
}

interface RadioImage {
    snapshot: Uint8Array;
    pending?: Uint8Array;
}

export class AdhocGameModeData {
    private master?: RadioImage & {buffer: Stream};
    private driverImage?: RadioImage;
    private driverFrames?: {data: Uint8Array, timestamp: number}[];
    private readonly replicas = new Map<number, Replica>();
    private memberIds = new Map<string, number>();
    private listener?: Cancelable;
    private cancelSend?: () => void;

    constructor(private context: EmulatorContext) { }

    get active() { return this.listener !== undefined; }

    getMemberId(mac: Uint8Array) { return this.memberIds.get(mac2string(mac)); }

    start(members: Uint8Array[]) {
        this.stop();
        this.memberIds = new Map(members.map((mac, index) => [mac2string(mac), index]));
        this.listener = this.context.netManager.onmessage(ADHOC_GAME_MODE_PORT).add(packet => {
            if (packet.type !== 'GameModeData') return;
            const member = this.getMemberId(packet.mac);
            if (member === undefined) return;
            const timestamp = Math.floor(this.context.threadManager.clock.eventMicroseconds);
            this.recordDriverFrame(member, packet.payload, timestamp);
            const replica = this.replicas.get(member);
            if (!replica) return;
            replica.latest = packet.payload;
            replica.timestamp = timestamp;
        });
    }

    stop() {
        this.listener?.cancel();
        this.listener = undefined;
        this.driverImage = undefined;
        this.driverFrames = undefined;
        this.deleteMaster();
        this.cancelSend?.();
        this.cancelSend = undefined;
        this.replicas.clear();
        this.memberIds.clear();
    }

    createMaster(buffer: Stream | null, size: number) {
        if (!this.listener) return Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
        if (!size) return Errors.ERROR_NET_ADHOC_INVALID_DATA_LENGTH;
        if (!buffer || size < 0 || buffer.available < size) return Errors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        if (this.master) return Errors.ERROR_NET_ADHOC_GAME_MODE_ALREADY_CREATED;
        this.driverImage = undefined;
        this.master = {buffer, snapshot: buffer.slice().readBytes(size).slice()};
        if (!this.cancelSend) this.scheduleSend();
        return 0;
    }

    updateMaster() {
        if (!this.listener) return Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
        if (!this.master) return Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED;
        const {buffer, snapshot} = this.master;
        const source = buffer.slice().readBytes(snapshot.length);
        const changed = snapshot.some((value, index) => value !== source[index]);
        snapshot.set(source);
        // Publishing a new image prepares a radio update, while repeated calls for the same image only copy it.
        const host = this.isCoordinator;
        const prepare = changed ? (host ? 115 : 90) : 0;
        this.context.threadManager.clock.advanceMicroseconds((host ? 96 : 60) + snapshot.length * 0.035 + prepare);
        return 0;
    }

    deleteMaster() {
        if (!this.master) return Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED;
        this.master = undefined;
        this.cancelSend?.();
        this.cancelSend = undefined;
        return 0;
    }

    private scheduleSend() {
        this.cancelSend = this.context.threadManager.clock.schedule(gameModeUpdateInterval, () => {
            this.cancelSend = undefined;
            const master = this.master ?? this.driverImage;
            if (!master) return;
            // The packet sampled for this radio slot goes out on the next slot.
            // Each peer's echo therefore crosses a queue in both directions.
            if (master.pending) {
                this.context.netManager.send(ADHOC_GAME_MODE_PORT, 'GameModeData', broadcast, master.pending);
                master.pending.set(master.snapshot);
            } else {
                master.pending = master.snapshot.slice();
            }
            this.scheduleSend();
        });
    }

    sendDriverFrame(buffer: Stream | null, length: number) {
        if (!this.active) return Errors.ERROR_WLAN_NOT_IN_GAMEMODE;
        const capacity = Math.min(this.master?.snapshot.length ?? driverImageSize, driverImageSize);
        if (length < 0 || length > capacity || length > (buffer?.available ?? 0)) return Errors.ERROR_WLAN_BAD_PARAMS;
        const local = this.getMemberId(this.context.netManager.mac);
        if (local === undefined) return -1;

        const image = this.master ?? (this.driverImage ??= {snapshot: new Uint8Array(driverImageSize)});
        if (length) image.snapshot.set(buffer!.readBytes(length));
        this.recordDriverFrame(local, image.snapshot, Math.floor(this.context.threadManager.clock.eventMicroseconds));
        if (!this.cancelSend) this.scheduleSend();
        return 0;
    }

    private recordDriverFrame(id: number, data: Uint8Array, timestamp: number) {
        const frames = this.driverFrames ??= [];
        const frame = frames[id] ??= {data: new Uint8Array(driverImageSize), timestamp: 0};
        frame.data.set(data.subarray(0, driverImageSize));
        frame.timestamp = timestamp;
    }

    receiveDriverFrame(id: number, buffer: Stream | null, length: number, information: Stream | null) {
        if (!this.active) return Errors.ERROR_WLAN_NOT_IN_GAMEMODE;
        if (id < 0 || id >= this.memberIds.size || length < 0 || length > driverImageSize || length > (buffer?.available ?? 0)) {
            return Errors.ERROR_WLAN_BAD_PARAMS;
        }
        const frame = this.driverFrames?.[id];
        if (length) buffer!.writeBytes(frame ? frame.data.subarray(0, length) : new Uint8Array(length));
        if (information && information.available >= 4) {
            const size = Math.min(information.available, information.readUInt32());
            if (size >= 8) information.writeUInt32(Number(frame !== undefined));
            if (size >= 16) {
                const timestamp = frame?.timestamp ?? 0;
                information.writeUInt32(timestamp).writeUInt32(Math.floor(timestamp / 0x100000000));
            }
        }
        return 0;
    }

    createReplica(mac: Stream | null, buffer: Stream | null, size: number) {
        if (!this.listener) return Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
        if (!mac || mac.available < 6 || !buffer || size < 0 || buffer.available < size) {
            return Errors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        }
        const id = this.getMemberId(mac.readBytes(6));
        if (id === undefined) return Errors.ERROR_WLAN_BAD_PARAMS;
        if (this.replicas.has(id)) return Errors.ERROR_NET_ADHOC_GAME_MODE_ALREADY_CREATED;
        this.replicas.set(id, {buffer: buffer.sliceWithLength(0, size), timestamp: 0});
        return id;
    }

    updateReplica(id: number, information: Stream | null) {
        if (!this.listener) return Errors.ERROR_NET_ADHOC_NOT_IN_GAME_MODE;
        const replica = this.replicas.get(id);
        if (!replica) return Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED;
        this.context.threadManager.clock.advanceMicroseconds((this.isCoordinator ? 10.5 : 6.5) + replica.buffer.available * 0.006);
        const data = replica.latest;
        if (information && information.available >= 16) {
            information.sliceFrom(4).writeUInt32(Number(!!data)).writeUInt32(replica.timestamp)
                .writeUInt32(Math.floor(replica.timestamp / 0x100000000));
        }
        if (data) {
            replica.buffer.slice().writeBytes(data.subarray(0, replica.buffer.available));
            replica.latest = undefined;
        }
        return 0;
    }

    deleteReplica(id: number) { return this.replicas.delete(id) ? 0 : Errors.ERROR_NET_ADHOC_GAME_MODE_NOT_CREATED; }

    private get isCoordinator() {
        const network = this.context.netManager;
        return !!network.adhocNetwork && network.isLocalMac(network.adhocNetwork.bssid);
    }
}
