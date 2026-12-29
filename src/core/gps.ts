export interface GpsFix {
    timestamp: number;
    latitude: number;
    longitude: number;
    altitude?: number;
    speed?: number;
    heading?: number;
    accuracy?: number;
}

export interface GpsInput {
    token: number;
    fix?: GpsFix;
}

function distanceMeters(from: GpsFix, to: GpsFix) {
    const radians = Math.PI / 180;
    const latitude = Math.sin((to.latitude - from.latitude) * radians / 2);
    const longitude = Math.sin((to.longitude - from.longitude) * radians / 2);
    const chord = latitude * latitude + longitude * longitude *
        Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians);
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(chord)));
}

// Host coordinates stay outside the emulator's serialized device state.
export class GpsPort {
    onRequest?: (token?: number) => void;
    private generation = 0;
    private token?: number;
    private position?: GpsFix;
    private pinnedPosition?: GpsFix;
    private staticNavigation = false;

    get fix() {
        const {position, pinnedPosition} = this;
        if (!position || !pinnedPosition) return position;
        return {...position, latitude: pinnedPosition.latitude, longitude: pinnedPosition.longitude,
            heading: pinnedPosition.heading, speed: 0};
    }

    setStaticNavigation(enabled: boolean) {
        this.staticNavigation = enabled;
        if (!enabled) this.pinnedPosition = undefined;
    }

    offer() {
        if (this.token !== undefined) return;
        this.token = ++this.generation;
        this.onRequest?.(this.token);
    }

    close() {
        if (this.token === undefined) return;
        this.token = undefined;
        this.position = undefined;
        this.pinnedPosition = undefined;
        this.onRequest?.();
    }

    receive({token, fix}: GpsInput) {
        if (token !== this.token) return;
        if (fix && (!Number.isFinite(fix.timestamp) || Math.abs(fix.timestamp) > 8.64e15 ||
            !Number.isFinite(fix.latitude) || Math.abs(fix.latitude) > 90 ||
            !Number.isFinite(fix.longitude) || Math.abs(fix.longitude) > 180)) return;
        const anchor = this.pinnedPosition ?? this.position;
        // Pin only low-speed changes that are within the host accuracy and the local jitter limit.
        const radius = Math.min(10, fix?.accuracy ?? 0);
        this.pinnedPosition = this.staticNavigation && fix && anchor && radius > 0 &&
            (fix.speed ?? 0) <= 1 && distanceMeters(anchor, fix) <= radius ? anchor : undefined;
        this.position = fix;
    }
}
