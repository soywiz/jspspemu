# Profile Driver 76 vertex preparation and palette work

## Investigation

Chrome replayed slot 4 of Driver 76 at native resolution and 4× with the Wasm CPU backend and xBRZ textures. Both profiled windows advanced vblanks 13293–13593 and presented 297 frames. They took 5.573 s and 5.577 s. The profilers recorded 426 and 398 ms of GE list-dispatch samples, 251 and 268 ms of palette-load samples under the list runner, and 118 and 107 ms of morph-blend samples under the renderer. The sample times belong to different worker stacks and can overlap. The replay generated no JavaScript CPU regions.

A separate warm trace counted 17,712 morph batches with 1,243,576 vertices. Each used two targets, eight-bit texture coordinates, normals and positions, RGB565 colors and no bone weights. Each batch selected a single target with weights 1 and 0. The GE loaded 612,860 64-byte palettes and 72,696 1,024-byte palettes from RAM during the trace.

## Matrix command trial

Two GE worker builds grouped consecutive world-matrix words after selecting matrix element zero. Both stopped at the command budget, stall or RAM boundary. One read each word through the GE bus. The other requested the contiguous bytes while preserving the GE cache-shadow view and the command snapshot when applicable. PPSSPP also groups consecutive world matrix commands and checks the stall boundary. [PPSSPP GE matrix dispatch](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUCommon.cpp#L1713)

All 18 windows presented 297 frames. Warm medians were 5.392 s for production, 5.394 s for grouped word reads and 5.390 s for grouped byte reads. Warm turbo medians were 5.311 s, 5.329 s and 5.353 s respectively. The word variant had shorter cold intervals in two launches, while the warm timings showed no throughput gain. Both variants were retired.

## Decode only the addressable palette prefix

The texture decoder now bounds the prefix it hashes, compares and decodes using the index width, CLUT shift, mask and base, and the highest bank among the active mip levels. The GE keeps the full palette for later register changes, partial loads and save states. The renderer still compares the bytes it can decode before reusing a texture.

In the alternating 4× replay, the published warm median was 5.429 s for 297 frames. Limiting the prefix in the decoder took 5.224 s. Limiting it earlier during transfer took 5.218 s. The shipped path keeps the transfer format and applies the limit in the decoder. The warm turbo median improved from 5.368 s to 5.186 s.

The new test uses a shifted and masked CLUT4 texture with a nonzero base and a separately banked mip. A write immediately past its last reachable color caused two uploads before the change. It now reuses the texture. A write to the last reachable color still updates the mip.

The production build, all 1,290 unit tests and 12 serving tests passed. Eight PSP CLUT and mipmap fixtures passed in Wasm and the interpreter.

## Decode the selected integer morph target

The renderer decodes one vertex record when a two-target unweighted format uses byte texture coordinates, normals and positions, RGB565 colors, and weights 1 and 0. The output layout and normalization are identical to the full blend. Floating-point inputs, through vertices, bone weights and mixed weights keep their existing paths. PPSSPP's decoder applies the same byte normalization while accumulating its morph targets. [PPSSPP vertex decoder](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/VertexDecoderCommon.cpp#L950)

In the 4× replay the direct byte path took a median 5.318 s warm and 5.285 s in warm turbo, against 5.429 s and 5.368 s in the published comparison. A more general trial that skipped the zero-weight inputs inside the original loops took 5.352 s warm. Another prototype combined the direct byte path with deferred full-palette snapshots and a trimmed transfer. It presented 297 frames in 5.079–5.100 s in the warmed normal-speed window. The deferred palette path on its own saved about the same time as the shipped decoder bound, so the existing GE snapshot representation stayed in use.

The unit test checks unsigned texture coordinates, signed normals and positions, and RGB565 colors from both selected targets and a mixed blend. The production build, all 1,291 unit tests and 12 serving tests passed. Five PSP vertex, palette and bounding-box fixtures passed in Wasm and the interpreter.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
