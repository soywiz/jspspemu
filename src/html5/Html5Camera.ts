import {CameraWhiteBalance, type CameraFormat, type CameraImageControls, type CameraInput, type CameraRequest} from '../core/camera';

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

interface ImageCaptureConstraints extends MediaTrackConstraints {
    exposureMode?: ConstrainDOMString;
    exposureTime?: ConstrainDouble;
    whiteBalanceMode?: ConstrainDOMString;
    colorTemperature?: ConstrainDouble;
}

interface CameraRange { min: number; max: number; step: number; }

interface TrackSetting {
    restore: ImageCaptureConstraints;
    applied?: ImageCaptureConstraints;
    value?: number;
}

interface CameraExposure extends TrackSetting {
    range: CameraRange;
    initialTime?: number;
}

interface CameraBalance extends TrackSetting {
    range?: CameraRange;
    canSwitchToAuto: boolean;
}

interface CameraTrackControls {
    track: MediaStreamTrack;
    original: MediaTrackConstraints;
    exposure?: CameraExposure;
    balance?: CameraBalance;
    pending: Promise<void>;
}

function getCameraExposure(track: MediaStreamTrack): CameraExposure | undefined {
    const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & {
        exposureMode?: string[];
        exposureTime?: CameraRange;
    }) | undefined;
    if (!capabilities?.exposureMode?.includes('manual') || !capabilities.exposureTime) return;

    const settings = track.getSettings() as MediaTrackSettings & {exposureMode?: string; exposureTime?: number};
    const mode = settings.exposureMode ?? capabilities.exposureMode.find(mode => mode === 'continuous');
    if (!mode || (mode === 'manual' && settings.exposureTime === undefined)) return;
    const restore = {
        exposureMode: {exact: mode},
        exposureTime: mode === 'manual' ? {exact: settings.exposureTime} : undefined,
    };
    return {restore, range: capabilities.exposureTime, initialTime: settings.exposureTime};
}

function antiFlickerExposure(exposure: CameraExposure, frequency: 50 | 60, frameRate?: number) {
    const {min, max, step} = exposure.range;
    const limit = frameRate ? Math.min(max, 10000 / frameRate) : max;
    // Image Capture uses 100-microsecond units. Mains-powered lights pulse twice per cycle.
    const period = 10000 / (2 * frequency);
    const first = Math.max(1, Math.ceil(min / period));
    const last = Math.floor(limit / period);
    if (last < first) return;
    const nearest = Math.round((exposure.initialTime ?? period) / period);
    const target = period * Math.min(last, Math.max(first, nearest));
    const time = step > 0 ? min + Math.round((target - min) / step) * step : target;
    if (time <= limit && Math.abs(time - target) <= period * .02) return time;
}

function getCameraBalance(track: MediaStreamTrack): CameraBalance | undefined {
    const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & {
        whiteBalanceMode?: string[];
        colorTemperature?: CameraRange;
    }) | undefined;
    const modes = capabilities?.whiteBalanceMode;
    if (!modes?.length) return;
    const settings = track.getSettings() as MediaTrackSettings & {whiteBalanceMode?: string; colorTemperature?: number};
    const mode = settings.whiteBalanceMode ?? modes.find(mode => mode === 'continuous');
    if (!mode || (mode === 'manual' && settings.colorTemperature === undefined)) return;
    return {
        range: modes.includes('manual') ? capabilities?.colorTemperature : undefined,
        canSwitchToAuto: mode !== 'continuous' && modes.includes('continuous'),
        restore: {whiteBalanceMode: {exact: mode}, colorTemperature: mode === 'manual' ? {exact: settings.colorTemperature} : undefined},
    };
}

async function applyTrackSetting(controls: CameraTrackControls, setting: TrackSetting, value?: number, requested?: ImageCaptureConstraints) {
    if (value === setting.value) return true;
    const next = requested ?? setting.restore;
    try {
        // Applying constraints replaces the previous set for the whole track.
        await controls.track.applyConstraints({...controls.original, ...controls.exposure?.applied, ...controls.balance?.applied, ...next});
        setting.value = value;
        setting.applied = next;
        return true;
    } catch {
        // Keep the previous settings and continue capture when a camera rejects a constraint.
        return false;
    }
}

async function applyAntiFlicker(controls: CameraTrackControls, frequency: CameraFormat['mainsFrequency']) {
    const exposure = controls.exposure;
    if (!exposure) return;
    const time = frequency && antiFlickerExposure(exposure, frequency, controls.track.getSettings().frameRate);
    const applied = await applyTrackSetting(controls, exposure, time, time === undefined ? undefined :
        {exposureMode: {exact: 'manual'}, exposureTime: {exact: time}});
    if (!applied && time !== undefined) await applyTrackSetting(controls, exposure);
}

const whiteBalanceTemperatures = [undefined, 5500, 4200, 3000];

function applyWhiteBalance(controls: CameraTrackControls, mode?: CameraWhiteBalance) {
    const balance = controls.balance;
    if (!balance) return;
    if (mode === CameraWhiteBalance.Auto && balance.canSwitchToAuto) {
        return applyTrackSetting(controls, balance, mode, {whiteBalanceMode: {exact: 'continuous'}, colorTemperature: undefined});
    }
    const temperature = whiteBalanceTemperatures[mode ?? CameraWhiteBalance.Auto];
    const range = balance.range;
    if (temperature === undefined || !range) return applyTrackSetting(controls, balance);
    const {min, max, step} = range;
    const bounded = Math.min(max, Math.max(min, temperature));
    const available = step > 0 ? min + Math.min(Math.round((bounded - min) / step), Math.floor((max - min) / step)) * step : bounded;
    return applyTrackSetting(controls, balance, mode, {whiteBalanceMode: {exact: 'manual'}, colorTemperature: {exact: available}});
}

// The game can expose the camera button. Only an explicit user gesture starts capture.
export class Html5Camera {
    private request?: CameraRequest;
    private stream?: MediaStream;
    private controls?: CameraTrackControls;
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
        this.controls = undefined;
        this.video.srcObject = null;
        this.canvas.width = 0;
        if (this.request) this.send({token: this.request.token, connected: false});
        this.changed();
    }

    private startFrames(request: CameraRequest) {
        const stream = this.stream;
        if (!stream) return;
        const attempt = this.attempt;
        this.send({token: request.token, connected: true});
        const format = request.format;
        if (format) {
            this.canvas.width = format.width;
            this.canvas.height = format.height;
            this.quality = format.quality ?? .84;
        }
        const frequency = format?.mainsFrequency, balance = format?.image?.whiteBalance;
        if ((frequency || balance !== undefined) && !this.controls) {
            const track = stream.getVideoTracks()[0];
            if (track) this.controls = {track, original: track.getConstraints(), exposure: getCameraExposure(track),
                balance: getCameraBalance(track), pending: Promise.resolve()};
        }
        const controls = this.controls;
        if (!controls) {
            void this.capture(request, attempt);
            return;
        }
        controls.pending = controls.pending.then(async () => {
            if (request !== this.request || attempt !== this.attempt) return;
            await applyAntiFlicker(controls, frequency);
            if (request !== this.request || attempt !== this.attempt) return;
            await applyWhiteBalance(controls, balance);
            void this.capture(request, attempt);
        });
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
