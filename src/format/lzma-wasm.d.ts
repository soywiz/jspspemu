// lzma-wasm 1.0.7 references an internal declaration that is absent from the npm package.
export function initWasmSync(): unknown;
export function decompressToBuffer(input: Uint8Array, output: Uint8Array, memoryLimit?: number): number;
