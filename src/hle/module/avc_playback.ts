import type {AvcFrame, OpenH264Decoder} from '../../core/openh264';
import {AvcPictureTiming} from '../../format/avc';
import {registerStateTypes} from '../../global/state_callback';

export class RawAvcVideo {
    private timing = new AvcPictureTiming();
    private index = 0;
    private readonly deadlines: number[] = [];
    private readonly pictures: AvcFrame[] = [];

    submit(unit: Uint8Array) {
        return this.prepare(unit).index;
    }

    prepare(unit: Uint8Array) {
        const {references, outputDelay, info} = this.timing.read(unit);
        if ((references ?? 0) > 3) throw new Error('More than three SPS reference pictures');
        const index = this.index++;
        this.deadlines.push(index + (outputDelay ?? 3));
        this.deadlines.sort((a, b) => a - b);
        return {index, info};
    }

    complete(index: number, picture: AvcFrame | undefined, decoder: OpenH264Decoder | undefined, ycbcr = false) {
        if (picture) this.pictures.push(picture);
        const ready = this.deadlines.findIndex(deadline => deadline > index);
        const due = ready === -1 ? this.deadlines.length : ready;
        // OpenH264 may retain a picture that the PSP is already required to display by its SEI.
        if (due > this.pictures.length) {
            const pending = decoder?.flush(ycbcr);
            if (pending) this.pictures.push(pending);
        }
        const frames = this.pictures.splice(0, due);
        this.deadlines.splice(0, frames.length);
        return frames;
    }

    flush(decoder: OpenH264Decoder | undefined, ycbcr = false) {
        while (this.pictures.length < this.deadlines.length) {
            const frame = decoder?.flush(ycbcr);
            if (!frame) break;
            this.pictures.push(frame);
        }
        this.deadlines.length = 0;
        return this.pictures.splice(0);
    }

    reset() {
        this.timing = new AvcPictureTiming();
        this.index = this.deadlines.length = this.pictures.length = 0;
    }
}

registerStateTypes('hle.mpeg', {RawAvcVideo});
