import type {CameraInput, CameraRequest} from '../core/camera';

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
        const {width, height, maxBytes, fps, mirror, flip, zoom = 1} = request.format;
        const start = performance.now();
        try {
            const vw = this.video.videoWidth, vh = this.video.videoHeight;
            const scale = Math.min(vw / width, vh / height) / zoom;
            const w = width * scale, h = height * scale;
            const context = this.canvas.getContext('2d')!;
            context.setTransform(mirror ? -1 : 1, 0, 0, flip ? -1 : 1, mirror ? width : 0, flip ? height : 0);
            context.drawImage(this.video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, width, height);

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
