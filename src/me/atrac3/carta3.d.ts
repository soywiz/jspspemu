declare module 'carta3' {
    export interface DecoderState {
        header: object;
        channels: Array<{pairTables: object[]}>;
    }
    export class BufferPool {
        readonly decoder: {state: DecoderState | null};
    }
    export function decode(options: {bitrateKbps: number}, buffers?: BufferPool): (frame: Uint8Array) => Float32Array[];
}
