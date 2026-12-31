# Verify the opening evaluation in Armored Core 3 Portable

## Verification

Started the European release (`NPEH00045`) from a local CHD in headless macOS WebKit. Played the intro, selected New Game, registered a pilot, and reached the playable evaluation in the city. Captured a local snapshot at guest vblank 13,800. Held movement and weapon controls for 600 vblanks. The HUD, position, weapon selection and rifle ammunition updated. Restored the snapshot and repeated the same input. The first and restored WebKit runs presented 300 and 299 frames respectively in 10.02 seconds. The final images matched pixel for pixel.

The browser runs used dedicated Wasm compilation, separate CPU and GE workers, 4× Apple WebGPU, xBRZ, and muted output. Each run reported zero JavaScript dynarec compilations and zero Wasm failures. The game presented about 30 FPS while the emulated display advanced at about 60 vblanks per second in the warmed scene. A fresh Chromium launch restored the same state and played the same input. Its warmed repeat presented 299 frames in 10.01 seconds with a longest vblank interval of 20.41 ms.

## Cold restore

The first 600-vblank Chromium replay included a 764.30 ms interval ending at vblank six. That interval did not recur in the shorter instrumented repeat in a fresh browser context. The repeat measured a 128.53 ms interval ending at vblank two. It included 137,950 interpreted instructions by the end of that interval, a 70.17 ms asynchronous mesh pipeline promise and a 108.65 ms GPU buffer mapping promise. Those timings overlap. A separate first WebKit restore peaked at 121.22 ms at vblank two and interpreted 141,217 instructions by then. Its first GE draw prepared 467 batches in 54.64 ms. A warm replay interpreted 311 instructions by vblank two and had a 29.02 ms maximum over 240 vblanks.

The trace separates the warmed frame rate from first-use work in both engines. It does not isolate a cause for the longer one-off Chromium pause. The scope was the start of the evaluation, with remaining missions, audible output, multiplayer and installed Safari still untested. The title stays in `ingame`.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
