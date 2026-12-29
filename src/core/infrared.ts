/** A burst envelope for one frame, starting with the carrier on. Times are in microseconds. */
export interface InfraredTransmission {
    readonly carrierHz: number;
    readonly frame: readonly number[];
    readonly count: number;
}
