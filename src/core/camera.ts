export interface CameraFormat {
    width: number;
    height: number;
    fps: number;
    maxBytes: number;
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
        this.connected = input.connected;
        if (!input.connected) this.frame = undefined;
        else if (input.jpeg && this.request.format && input.jpeg.length <= this.request.format.maxBytes) {
            this.frame = input.jpeg;
        }
    }

    close() {
        if (!this.request) return;
        this.request = this.frame = undefined;
        this.connected = false;
        this.onRequest?.();
    }
}
