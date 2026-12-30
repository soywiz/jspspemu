# Profile the base renderer in the Attica fight

## Reproduction

The European Chains of Olympus checkpoint at vblank 45,041 starts in playable combat. Repeated the same movement and attacks in headless WebKit with Apple WebGPU, dedicated Wasm, native-size textures and one render sample. FSR, FXAA and frame generation were disabled throughout. FPS counts presented game images over wall time.

| Internal scale | First 1,200 vblanks | Repeated 1,200 vblanks |
| --- | ---: | ---: |
| 1× | 56.12 FPS | 56.73 FPS |
| 2× | 55.45 FPS | 57.02 FPS |
| 4× | 50.15 FPS | 42.79 FPS |

Other browser GPU work and a Node test were active on the host. The short 4× controls varied between 45.78 and 51.56 FPS on repeated replays. Compare each trial with its surrounding controls. Previous longer WebKit replays reached 59.2 FPS warm at 1× and 59.0 FPS at 2× on this checkpoint. [Earlier comparison](2026-12-30-chains-of-olympus-webkit-4x-attica.md)

## 4× trials

- The most frequent lit mesh material used repeat wrapping, bilinear filtering, no mipmaps, and texture modulation into RGBA8888. A specialization for that state used the same four samples and integer interpolation as the general shader. Its two repeated passes reached 48.98 and 49.78 FPS, compared with 49.09 and 49.83 FPS in the controls. Preparing the additional variants also cut the first pass to 35.55 FPS on one launch.
- Reconstructing the reciprocal's normal float exponent with integer operations reused the GE mantissa table and retained the original calculation for exceptional exponents. The repeated trials reached 48.87 and 49.47 FPS, with 45.78 and 49.05 FPS in the controls. One first pass had a 1.68-second guest vblank gap.
- Computing strip visibility once per input index reused the result for all three corners of each triangle. Dispatching for each qualifying draw reached 45.45 FPS with a minimum batch size of 96 indices and 50.70 FPS at 256 indices. The warm controls reached 48.76 and 51.46 FPS. Combining the work in one compute dispatch per submission reached 47.78 and 49.19 FPS at the same thresholds, with warm controls of 51.56 and 49.69 FPS. The extra pass and intermediate buffer leave the performance case unproven.
- Two diagnostic shaders replaced vertex lighting with ambient color and lit textured samples with solid white, respectively. Their warm passes reached 46.86 and 47.00 FPS. The controls reached 45.62 and 45.96 FPS. Neither shader recovered the missing throughput, although both intentionally changed the image.

## 1× worker wake

The existing mailbox signals WebKit after a long idle period. Lowering its idle threshold from 500 ms to 1 ms gave 56.54 FPS on the repeated 600-vblank pass. Also signaling on every vblank gave 56.12 FPS. The surrounding controls reached 55.32 and 56.32 FPS. The results leave the idle-only behavior in production.

## Verification

The replay series reported zero Wasm failures, zero JavaScript dynarec compilations, and no WebGPU validation errors or browser crashes. The experiments ran outside the production renderer. The native-size replays reached 60 FPS in individual one-second windows. Sustained 60 FPS remains open, including at the base resolution.

A closing 600-vblank browser comparison on the conditional-branch Wasm build reached 49.56–49.94 FPS in the repeated 1× WebKit runs, 42.01 FPS at 4× in WebKit, and 55.61 FPS at 4× in Chromium. Other browser sessions, a long-running Node test and Spotlight were using CPU during this series. The absolute rates are lower than the earlier captures in both engines.

An alternating 1× WebKit comparison between commit `c62c281c` and the Wasm change `5e2beb6c` reached 48.55–49.05 FPS on repeated runs before the change and 48.34–49.04 FPS after it. Both builds reported zero JavaScript dynarec compilations and zero Wasm failures. The Wasm coverage change stays within the observed variation of this replay.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
