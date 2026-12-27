import type {NetPacket} from '../hle/manager/net';

const types = ['sceNetAdhocPdpSend', 'sceNetAdhocPtp', 'GameModeMembers', 'GameModeData',
    'Hello', 'Join', 'Left', 'Reject', 'Cancel', 'Accept', 'Complete', 'Timeout', 'Error',
    'Disconnect', 'Data', 'DataConfirm', 'DataTimeout', 'InternalPing'];
const header = 17;
const limit = header + 65535;

export function frame(packet: NetPacket, destination: Uint8Array) {
    const index = types.indexOf(packet.type);
    if (index < 0 || packet.payload.length > 65535 || destination.length !== 6) return;
    const bytes = new Uint8Array(header + packet.payload.length);
    const view = new DataView(bytes.buffer);
    bytes.set(packet.mac);
    bytes.set(destination, 6);
    bytes[12] = index;
    view.setUint16(13, packet.port);
    view.setUint16(15, packet.sourcePort ?? 0);
    bytes.set(packet.payload, header);
    return bytes.buffer;
}

export function parseFrame(buffer: ArrayBuffer) {
    if (buffer.byteLength < header || buffer.byteLength > limit) return;
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const type = types[bytes[12]];
    const port = view.getUint16(13), sourcePort = view.getUint16(15) || undefined;
    if (!type || !port || (bytes[12] < 2 && !sourcePort)) return;
    const packet: NetPacket = {mac: bytes.slice(0, 6), type, port, sourcePort, payload: bytes.subarray(header)};
    return {packet, destination: bytes.subarray(6, 12)};
}

// One reliable ordered SCTP stream per guest. Roster changes and PTP
// segments cannot overtake each other. Fail the link on sustained overload
// rather than silently dropping a segment and leaving a half-open PTP socket.
export class Channel {
    private readonly pc: RTCPeerConnection;
    private readonly data: RTCDataChannel;
    private readonly timeout: number;
    private closed = false;
    private receiving = false;
    private finishGathering?: () => void;
    private epoch = 0;
    private count = 0;
    private bytes = 0;

    constructor(iceServers: RTCIceServer[], readonly nonce: string,
                private signal: (sdp: string) => void, opened: () => void,
                message: (data: string | ArrayBuffer) => void, private departed: () => void) {
        const pc = this.pc = new RTCPeerConnection({iceServers});
        const data = this.data = pc.createDataChannel('psp', {negotiated: true, id: 0, ordered: true});
        data.binaryType = 'arraybuffer';
        this.timeout = window.setTimeout(() => this.close(), 18000);
        pc.onconnectionstatechange = () => {
            if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) this.close();
        };
        data.onopen = opened;
        data.onclose = data.onerror = () => this.close();
        data.onmessage = ({data}) => {
            const second = Math.floor(performance.now() / 1000);
            if (second !== this.epoch) {
                this.epoch = second;
                this.count = this.bytes = 0;
            }
            if (++this.count > 2048 || (this.bytes += typeof data === 'string' ? data.length : data.byteLength) > 4194304 ||
                (typeof data === 'string' ? data.length > 8192 : data.byteLength > limit)) return this.close();
            message(data);
        };
    }

    confirmed() {
        window.clearTimeout(this.timeout);
    }

    async negotiate(type: 'offer' | 'answer' | 'start', sdp = '') {
        if (this.closed || this.receiving) return;
        this.receiving = true;
        try {
            const pc = this.pc;
            if (type !== 'start') await pc.setRemoteDescription({type, sdp});
            if (type === 'answer' || this.closed) return;
            await pc.setLocalDescription();
            // Batch candidates into a single encrypted relay event.
            if (pc.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
                const finish = this.finishGathering = () => {
                    window.clearTimeout(timer);
                    pc.onicegatheringstatechange = null;
                    this.finishGathering = undefined;
                    resolve();
                };
                const timer = window.setTimeout(finish, 3000);
                pc.onicegatheringstatechange = () => {
                    if (pc.iceGatheringState === 'complete') finish();
                };
            });
            this.receiving = false;
            if (!this.closed) this.signal(pc.localDescription!.sdp);
        } catch { this.close(); }
    }

    send(value: string | ArrayBuffer) {
        if (this.closed || this.data.readyState !== 'open') return;
        if (this.data.bufferedAmount > 1048576) return this.close();
        try {
            if (typeof value === 'string') this.data.send(value);
            else this.data.send(value);
        } catch { this.close(); }
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.finishGathering?.();
        window.clearTimeout(this.timeout);
        this.data.onopen = this.data.onmessage = null;
        this.pc.close();
        this.departed();
    }
}
