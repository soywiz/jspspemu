# Measure full color restores in the Attica fight

## Reproduction

Restored the European Chains of Olympus combat checkpoint at guest vblank 45,041. The replay uses the same movement and attacks throughout. Headless WebKit and Chromium used dedicated Wasm, one render sample, native-size textures and the Apple WebGPU adapter on the same host. FSR, FXAA and frame generation were disabled. FPS counts presented game images over wall time.

## Findings

- The 4× replay recorded six full 512×272 RGBA8888 restores per presented game image, along with seven short RGB565 restores for the effects. The recurring RGBA8888 targets share part of their VRAM address range. The first draw after each full restore was outside GE clear mode. This rules out skipping all six restores by detecting a full clear at target selection.
- The 4× controls reached 49.61 and 51.79 FPS in the repeated 600-vblank replays. A specialized shader loaded each matching RGBA word once for its four horizontal output pixels and reached 51.69 and 51.75 FPS. Expanding one 4×4 block per invocation reached 48.78 FPS. A diagnostic omitted the full RGBA8888 restore compute while keeping the other work and reached 52.23 FPS with intentionally incorrect color and stencil. These results leave the restore shader changes outside production.
- In the 1× comparison over 1,200 vblanks, WebKit recorded 57.64 FPS on first restore and 58.90 FPS on repeat. Chromium recorded 58.58 and 58.44 FPS. The warm WebKit p95 vblank interval was 18.58 ms and its longest interval was 47.76 ms. A later WebKit launch fell to 55.74 FPS on first restore and 56.68 FPS on repeat. The best individual windows reached the nominal 60 FPS range.

## Verification

The recorded replays completed without browser crashes, GPU validation errors, Wasm failures or JavaScript dynarec compilations. The faster pitched upload is a separate path. Sustained 60 FPS in the Attica scene remains open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
