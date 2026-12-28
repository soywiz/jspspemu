import type {CameraImageControls, CameraInput, CameraRequest} from '../core/camera';

const exposureStops = [2, 1.7, 1.5, 1.3, 1, .7, .5, .3, 0, -.3, -.5, -.7, -1, -1.3, -1.5, -1.7, -2];
const effectTints = [
    [1, 1, 1], // Black and white.
    [1.18, 1, .8], // Sepia.
    [.55, .7, 1.28], // Blue.
    [1.28, .58, .55], // Red.
    [.62, 1.2, .62], // Green.
];

function applyImageControls(canvas: CanvasRenderingContext2D, width: number, height: number, image?: CameraImageControls) {
    if (!image) return;
    const brightness = image.brightness - 128;
    const contrast = image.contrast / 64;
    const saturation = image.saturation / 125;
    const exposure = 2 ** (exposureStops[image.evLevel ?? 8] ?? 0);
    const effect = image.effectMode;
    const sharpness = (image.sharpness ?? 0) * 2 / 255;
    const adjustColor = brightness !== 0 || contrast !== 1 || saturation !== 1 || exposure !== 1 || effect !== 0;
    if (!adjustColor && !sharpness) return;

    const pixels = canvas.getImageData(0, 0, width, height);
    if (adjustColor) {
        const rgba = pixels.data;
        const tint = effectTints[effect - 2];
        const gain = contrast * exposure;
        const offset = (128 - 128 * contrast + brightness) * exposure;
        for (let pixel = 0; pixel < rgba.length; pixel += 4) {
            const red = rgba[pixel], green = rgba[pixel + 1], blue = rgba[pixel + 2];
            const gray = .299 * red + .587 * green + .114 * blue;
            const tone = gray * (1 - saturation) * gain + offset;
            rgba[pixel] = red * saturation * gain + tone;
            rgba[pixel + 1] = green * saturation * gain + tone;
            rgba[pixel + 2] = blue * saturation * gain + tone;
            if (effect === 1) {
                rgba[pixel] = 255 - rgba[pixel];
                rgba[pixel + 1] = 255 - rgba[pixel + 1];
                rgba[pixel + 2] = 255 - rgba[pixel + 2];
            } else if (tint) {
                const luminance = .299 * rgba[pixel] + .587 * rgba[pixel + 1] + .114 * rgba[pixel + 2];
                rgba[pixel] = luminance * tint[0];
                rgba[pixel + 1] = luminance * tint[1];
                rgba[pixel + 2] = luminance * tint[2];
            }
        }
    }
    if (sharpness) sharpenImage(pixels, sharpness);
    canvas.putImageData(pixels, 0, 0);
}

function sharpenImage({data, width, height}: ImageData, strength: number) {
    const source = data.slice();
    const stride = width * 4;
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const pixel = y * stride + x * 4;
            for (let channel = pixel; channel < pixel + 3; channel++) {
                const surrounding = (source[channel - 4] + source[channel + 4] + source[channel - stride] + source[channel + stride]) / 4;
                data[channel] = source[channel] + strength * (source[channel] - surrounding);
            }
        }
    }
}

// The game can expose the camera button. Only an explicit user gesture starts capture.
export class Html5Camera {
    private request?: CameraRequest;
    private stream?: MediaStream;
    private video = document.createElement('video');
    private canvas = document.createElement('canvas');
    private opening = false;
    private attempt = 0;
    private timer?: number;
    private quality = .84;

    constructor(private send: (input: CameraInput) => void, private changed: () => void, private failed: () => void) {
        this.video.muted = true;
        this.video.playsInline = true;
        document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); });
        window.addEventListener('pagehide', () => this.stop());
    }

    get available() { return !!this.request; }
    get active() { return this.opening || !!this.stream; }

    configure(request?: CameraRequest) {
        this.request = request;
        clearTimeout(this.timer);
        if (!request) this.stop();
        else if (this.stream && !this.opening) this.startFrames(request);
        this.changed();
    }

    async toggle() {
        if (this.active) return this.stop();
        if (!this.request || document.hidden) return;
        const attempt = ++this.attempt;
        this.opening = true;
        this.changed();
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: false, video: {facingMode: {ideal: 'environment'}, width: {ideal: 640}, height: {ideal: 480}},
            });
            if (attempt !== this.attempt) {
                for (const track of stream.getTracks()) track.stop();
                return;
            }
            this.stream = stream;
            for (const track of stream.getVideoTracks()) {
                track.onended = () => { if (this.stream === stream) this.stop(); };
            }
            this.video.srcObject = stream;
            await this.video.play();
            if (attempt !== this.attempt || !this.request) return;
            this.opening = false;
            this.startFrames(this.request);
        } catch {
            if (attempt === this.attempt) {
                this.stop();
                this.failed();
            }
        }
    }

    stop() {
        if (!this.active) return;
        ++this.attempt;
        clearTimeout(this.timer);
        this.opening = false;
        for (const track of this.stream?.getTracks() ?? []) {
            track.onended = null;
            track.stop();
        }
        this.stream = undefined;
        this.video.srcObject = null;
        this.canvas.width = 0;
        if (this.request) this.send({token: this.request.token, connected: false});
        this.changed();
    }

    private startFrames(request: CameraRequest) {
        this.send({token: request.token, connected: true});
        if (!request.format) return;
        this.canvas.width = request.format.width;
        this.canvas.height = request.format.height;
        this.quality = request.format.quality ?? .84;
        void this.capture(request, this.attempt);
    }

    private async capture(request: CameraRequest, attempt: number) {
        if (request !== this.request || attempt !== this.attempt || !request.format) return;
        const {width, height, maxBytes, fps, mirror, flip, zoom = 1, image} = request.format;
        const start = performance.now();
        try {
            const vw = this.video.videoWidth, vh = this.video.videoHeight;
            const scale = Math.min(vw / width, vh / height) / zoom;
            const w = width * scale, h = height * scale;
            const context = this.canvas.getContext('2d')!;
            context.setTransform(mirror ? -1 : 1, 0, 0, flip ? -1 : 1, mirror ? width : 0, flip ? height : 0);
            context.drawImage(this.video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, width, height);
            applyImageControls(context, width, height, image);

            // Compress to the game's JPEG budget. Never queue another encode while this one is running.
            for (;;) {
                const blob = await new Promise<Blob | null>(resolve => this.canvas.toBlob(resolve, 'image/jpeg', this.quality));
                if (request !== this.request || attempt !== this.attempt) return;
                if (!blob || blob.type !== 'image/jpeg') throw new Error('JPEG encoding failed');
                if (blob.size <= maxBytes) {
                    const jpeg = new Uint8Array(await blob.arrayBuffer());
                    if (request !== this.request || attempt !== this.attempt) return;
                    this.send({token: request.token, connected: true, jpeg});
                    if (blob.size < maxBytes * .7) this.quality = Math.min(.9, this.quality + .02);
                    break;
                }
                if (this.quality <= .05) throw new Error('Camera frame too large');
                this.quality = Math.max(.05, this.quality * .72);
            }
            const delay = Math.max(0, 1000 / fps - (performance.now() - start));
            this.timer = window.setTimeout(() => this.capture(request, attempt), delay);
        } catch {
            if (request !== this.request || attempt !== this.attempt) return;
            this.stop();
            this.failed();
        }
    }
}
