import {registerStateTypes} from "../../global/state_callback";
export const wlanFramePayload = 1440;

export class WlanTransmitQueue {
    private readonly pending: {until: number; bytes: number}[] = [];
    private queued = 0;

    constructor(private readonly capacity: number) { }

    reserve(now: number, length: number) {
        while (this.pending.length && this.pending[0].until <= now) this.queued -= this.pending.shift()!.bytes;
        // The driver owns a descriptor and a staging fragment while the datagram is on the radio.
        const bytes = Math.ceil((Math.min(length, wlanFramePayload) + 192) / 128) * 128;
        if (this.queued + bytes > this.capacity) return undefined;
        const duration = length * 8 / 11 + 230 * Math.max(1, Math.ceil(length / wlanFramePayload));
        const previous = this.pending[this.pending.length - 1];
        const until = Math.max(now, previous?.until ?? now) + duration;
        this.pending.push({until, bytes});
        this.queued += bytes;
        return until;
    }

    clear() {
        this.pending.length = 0;
        this.queued = 0;
    }
}

registerStateTypes('hle.wlan', {WlanTransmitQueue});
