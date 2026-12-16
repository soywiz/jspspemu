declare module 'carta3' {
    export function decode(options: {bitrateKbps: number}): (frame: Uint8Array) => Float32Array[];
}
