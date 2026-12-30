# Compare shader arithmetic and compilation scheduling in Attica

## Replay

Restored the European disc checkpoint at guest vblank 45,041 and replayed movement and attacks in the first playable fight. Used headless WebKit with Apple WebGPU and the dedicated Wasm CPU backend. The controller used native-size textures and disabled FSR, FXAA and frame generation. Took two passes over the same state per configuration. Each run reported zero Wasm failures and zero JavaScript dynarec compilations.

## Findings

An old headless WebKit session and several old headless Chromium sessions were still running. In an alternating 600-vblank run before releasing them, warm 4× controls reached 37.0–37.9 FPS. Building powers of two from float exponent bits for transform products reached 34.6 FPS. Removing the fragment-depth output or skipping large read-only blends changed the image and reached 34.6 and 36.7 FPS, respectively. These last two trials are diagnostic only. Their measurements do not establish a general cost for early depth testing or blending.

After closing the old browser sessions, paired warm 4× controls reached 44.7–44.8 FPS. Reusing the homogeneous W transform and reciprocal across vertex position, depth and UV calculations reached 44.3 FPS. Moving strip clipping from the shader to the existing CPU path reached 41.4 FPS. The warm controls' longest vblank intervals were 31–32 ms. Neither candidate improved sustained throughput.

A separate 240-vblank series at 1× compared the cold vblank gap. The surrounding controls reached 380–395 ms. Sending a partial compiler batch at a host yield when no other request was active reached 391 ms. Reducing the CPU timeslice to 1 ms during pending compilation reached 401 ms. Checking a cached region before updating speculative call targets reached 387 ms. Those values overlap the controls or worsen the gap. A previously started headless Deno GPU test was also found consuming CPU and closed after these samples. Measurements across different background workloads are reported separately.

## Verification

After the old Deno process exited, the production Wasm branch-pair change replayed the same 600 vblanks at 43.5 and 47.0 FPS at 4× and 50.6 and 53.5 FPS at 2×. The first-pass longest intervals were 378 ms and 356 ms, respectively. Neither warm run reported a GPU validation error or a browser crash. This was a smoke test of the CPU change under the later host load.

The prototypes remained outside the shipping code. At this checkpoint, the scene still needs a different optimization to hold 60 FPS at 4×. The tests used instrumented replay builds and headless WebKit. Installed Safari and other game scenes remain open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
