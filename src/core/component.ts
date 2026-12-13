export interface Component {
    register(): void
    unregister(): void
}

export interface EmulatedClock {
    readonly microseconds: number;
    schedule(microseconds: number, run: () => void): () => void;
}
