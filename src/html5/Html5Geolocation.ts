import type {GpsInput} from '../core/gps';

export class Html5Geolocation {
    private token?: number;
    private watch?: number;
    private generation = 0;
    private paused = true;
    private denied = false;

    constructor(private send: (input: GpsInput) => void) {
        document.addEventListener('visibilitychange', () => this.update());
        window.addEventListener('pagehide', () => this.stop());
        window.addEventListener('pageshow', () => this.update());
    }

    configure(token?: number) {
        if (token === this.token) return;
        this.stop();
        this.token = token;
        this.denied = false;
        this.update();
    }

    setPaused(paused: boolean) {
        this.paused = paused;
        this.update();
    }

    private update() {
        const token = this.token;
        if (token === undefined || this.paused || document.hidden) {
            this.stop();
            return;
        }
        if (this.watch !== undefined || this.denied || !navigator.geolocation) return;
        const generation = ++this.generation;
        try {
            this.watch = navigator.geolocation.watchPosition(({coords, timestamp}) => {
                if (generation !== this.generation) return;
                this.send({token, fix: {timestamp, latitude: coords.latitude, longitude: coords.longitude,
                    altitude: coords.altitude ?? undefined, speed: coords.speed ?? undefined, accuracy: coords.accuracy,
                    heading: Number.isFinite(coords.heading) ? coords.heading! : undefined}});
            }, error => {
                if (generation !== this.generation) return;
                if (error.code === error.PERMISSION_DENIED) {
                    this.denied = true;
                    this.stop();
                } else {
                    this.send({token});
                }
            }, {enableHighAccuracy: true, maximumAge: 0, timeout: 10000});
        } catch {
            this.send({token});
        }
    }

    private stop() {
        if (this.watch === undefined) return;
        this.generation++;
        navigator.geolocation.clearWatch(this.watch);
        this.watch = undefined;
        if (this.token !== undefined) this.send({token: this.token});
    }
}
