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

A Node benchmark processed 1.26 million vertices per sample. Six alternating runs took 159.5–161.4 ms in the full blend and 12.8–14.4 ms with the direct decoder. The benchmark compared every output byte for both selected targets and the mixed blend before measuring. All checksums matched.

The published changes together brought the normal-speed 4× replay from a warm median of 5.358 s to 5.145 s for 297 frames, about 55.4 to 57.7 FPS. The warm turbo median went from 5.316 s to 5.110 s. Skipping GE visibility plane calculations that could no longer affect the result gave a 5.145 s warm median, so that variant was retired.

## Check render hazards only for VRAM command fetches

The list runner now checks the address before entering render-target hazard handling. A command in VRAM still flushes pending strips before checking whether an earlier draw must be submitted. The regression jumps from RAM to VRAM, rewrites the first VRAM command at the barrier, and checks that the list fetches the replacement. Before the change the hazard predicate also received both RAM command addresses. The first version of the fixture wrote the program through the CPU cache, so the GE fetched stale instructions. The test uses uncached writes to publish the intended program to the GE bus.

The 4× replay with additional steering measured 600 vblanks after a 60-vblank lead-in. Each warm window presented 599 frames. The original build reached 56.3 FPS, the palette and morph changes reached 58.7–59.0 FPS, and the isolated fetch change reached 59.2–59.3 FPS. The slowest 120-vblank section with the fetch change still took 2.21 s. Driver 76 remains in `5. slow`.

The production build, all 1,292 unit tests and 12 serving tests passed. Seven PSP display-list, GE queue, transfer and palette fixtures passed in Wasm and the interpreter.

A separate paired profile compared ages 180–300 and 300–420 in the same replay. With sampling active, the windows took 2.20 s and 2.33 s. The CPU worker attributed 814 and 986 ms of wait samples to `sceGeListSync`. On the GE worker, draw preparation rose from 66 to 90 ms and palette loads from 94 to 108 ms. The two workers overlap. The profile windows generated no JavaScript CPU regions and showed no gameplay error dialog.

Four Wasm integration shards pinned to `c3af1700` passed 815 of 816 tests on their first run. `threads/scheduling/costs` reported a different PSPLink scheduling phase at `checkpoint(NULL)`. It passed all three targeted retries on `c3af1700` and all three on the preceding `b41a6ba3`. [Earlier scheduling variance](2026-12-28-hle-videocodec-memory-full-integration.md)

The bundled Sprite demo launched through the player hash link with Wasm in Chromium. The WebGPU canvas presented frames and the page reported no error or dialog.

## Compare further palette changes

Separate builds stored the palette reuse table on `ClutState`, reused immutable palettes in local draw submissions, or used a direct range check for complete loads from main RAM. A synthetic test exercised partial loads, changed bytes, cache writeback, and restoration across 900 steps. All four builds produced the same palette and serialized draw data. The local variant left the palettes out of the temporary packed buffer and serialized them on demand.

Each of the 16 gameplay windows presented 599 frames at 4× and generated zero JavaScript CPU regions. Warm controls took 9.999–10.077 s and the slowest section took 2.196–2.213 s. The reuse table took 10.107–10.126 s, local palette references took 9.996–10.126 s and the RAM range check took 10.049–10.069 s. The longest section in those builds never fell below 2.195 s. None of the three variants improved the matched replay consistently, so the renderer kept the published path.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
