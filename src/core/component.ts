export interface Component {
    register(): void
    unregister(): void
}

export interface EmulatedClock {
    readonly microseconds: number;
    advanceMicroseconds(microseconds: number): void;
    schedule(microseconds: number, run: () => void): () => void;
    paceFrame?(): void;
}
