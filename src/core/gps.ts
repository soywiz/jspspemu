export interface GpsFix {
    timestamp: number;
    latitude: number;
    longitude: number;
    altitude?: number;
    speed?: number;
    heading?: number;
}

export interface GpsInput {
    token: number;
    fix?: GpsFix;
}

// Host coordinates stay outside the emulator's serialized device state.
export class GpsPort {
    onRequest?: (token?: number) => void;
    private generation = 0;
    private token?: number;
    private position?: GpsFix;

    get fix() { return this.position; }

    offer() {
        if (this.token !== undefined) return;
        this.token = ++this.generation;
        this.onRequest?.(this.token);
    }

    close() {
        if (this.token === undefined) return;
        this.token = undefined;
        this.position = undefined;
        this.onRequest?.();
    }

    receive({token, fix}: GpsInput) {
        if (token !== this.token) return;
        if (fix && (!Number.isFinite(fix.timestamp) || Math.abs(fix.timestamp) > 8.64e15 ||
            !Number.isFinite(fix.latitude) || Math.abs(fix.latitude) > 90 ||
            !Number.isFinite(fix.longitude) || Math.abs(fix.longitude) > 180)) return;
        this.position = fix;
    }
}
