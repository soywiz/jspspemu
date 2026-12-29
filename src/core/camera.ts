export const enum CameraWhiteBalance { Auto, Daylight, Fluorescent, Incandescent }

export interface CameraImageControls {
    brightness: number;
    contrast: number;
    saturation: number;
    sharpness?: number;
    effectMode: number;
    evLevel?: number;
    whiteBalance?: CameraWhiteBalance;
}

export interface CameraFormat {
    width: number;
    height: number;
    fps: number;
    maxBytes: number;
    flip?: boolean;
    mirror?: boolean;
    zoom?: number;
    quality?: number;
    image?: CameraImageControls;
    mainsFrequency?: 50 | 60;
}

export interface CameraRequest {
    token: number;
    format?: CameraFormat;
}

export interface CameraInput {
    token: number;
    connected: boolean;
    jpeg?: Uint8Array;
}

// Live host resource. Only the guest's USB state and transfer buffers belong in snapshots.
export class CameraPort {
    onRequest?: (request?: CameraRequest) => void;
    onConnectionChanged?: () => void;
    onInput?: (connected: boolean) => void;
    private generation = 0;
    private request?: CameraRequest;
    connected = false;
    frame?: Uint8Array;

    offer(format?: CameraFormat) {
        if (this.request && this.request.format === format) return;
        this.frame = undefined;
        this.request = {token: ++this.generation, format};
        this.onRequest?.(this.request);
    }

    receive(input: CameraInput) {
        if (input.token !== this.request?.token) return;
        const changed = this.connected !== input.connected;
        this.connected = input.connected;
        if (!input.connected) this.frame = undefined;
        else if (input.jpeg && this.request.format && input.jpeg.length <= this.request.format.maxBytes) {
            this.frame = input.jpeg;
        }
        if (changed) this.onConnectionChanged?.();
        this.onInput?.(input.connected);
    }

    close() {
        if (!this.request) return;
        this.request = this.frame = undefined;
        const wasConnected = this.connected;
        this.connected = false;
        this.onRequest?.();
        if (wasConnected) this.onConnectionChanged?.();
    }
}
