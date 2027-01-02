# Batch textured line strips from disjoint VRAM in Midnight Club L.A. Remix

## Problem and change

The European Los Angeles Quick Race (`ULES01144`) submits many short projected line strips between state changes. Each strip used a separate WebGPU preparation path, even when the effective GE state and texture were unchanged. A sampled trace found 14,042 neighboring strip pairs with that pattern. [Frame timing and batch samples](2027-01-02-midnight-club-la-split-worker-frame-timing.md)

Convert eligible non-indexed strips into ordered pairs and submit a bounded line list. Preserve the final guest strip endpoint for `KEEP_PREVIOUS`. Batch projected, textured draws with compatible ordered blending and a RAM texture. On the VRAM vertex path, check each strip's source against pending render targets. A read overlapping a pending target keeps its own batch. The pairs match PPSSPP's line-strip index conversion, while Jpcsp reads each command's topology and vertex count independently. [PPSSPP line indices](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/IndexGenerator.cpp#L205-L213) · [Jpcsp PRIM dispatch](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2474)

An initial broad prototype improved fast-forward throughput but lacked boundaries for vertex reads overlapping the framebuffer. A blanket ban on VRAM vertices then excluded the game's strips and measured 41.68–41.81 FPS versus 42.07–42.58 in its controls. An address trace identified disjoint VRAM vertex sources, leading to the overlap check.

## Browser checks

- Alternated the published worker and the updated worker across four fresh Chrome launches. The same 4× native-texture fast-forward replay presented 358 images over 360 VBlanks in every run. The updated worker reached 43.30–43.67 FPS versus 41.69–41.80 in the controls. Cold peaks were 164 ms with the change and 168–171 ms in the controls. All four final raw images were pixel-identical.
- At normal speed, the updated 600-VBlank xBRZ replay reached 50.06 FPS cold and 53.38 FPS when immediately repeated. The largest cold interval was 149.03 ms. The previous normal-speed check of this checkpoint reached 44.75 and 47.88. These runs used the usual Wasm demand compilation and recorded zero JavaScript dynarec compilations or Wasm failures. This race remains below 55 FPS over the full sample.

## Automated checks

The two regressions failed with the published decoder and passed with the updated decoder. They check independent line endpoints, guest continuation, the batch length limit, and the framebuffer overlap boundary.

The build, 1,846 unit checks, and 15 server checks passed. Eight PSP graphics fixtures passed on both Wasm and the interpreter. They cover exact line rasterization, ordinary lines and strips, continuation, 32-bit indices, triangle fans, invalid primitives, and render-target copies.

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI Codex
- Model — Unavailable (not exposed by runtime)
