# Pace worker playback after real frame presentations

## Problem

The European Driver 76 could run faster than PSP time in normal playback after a restored drive warmed up. At 4× with explicit Wasm, a 720-vblank window represented 12.011 s on the PSP clock. The initial warm controls took 11.532 s in WebKit and 11.270 s in Chromium. A later instrumented WebKit control took 11.746 s. The display showed 718 frames in every window. The timing trace showed that normal playback followed host time but did not call the flip-based playback pacing during this route. An experiment that separated host pacing from the guest wait option in the framebuffer syscall still did not reach that call.

## Change

The emulator worker reports a new presentation when the real WebGPU or software canvas frame counter advances. At VBlank the display uses that signal to keep the existing host clock pacing active. Generated interpolation frames do not count. A VBlank without a new image does not start frame pacing. This leaves guest VBlank signals and syscall waits on their existing paths. Fast-forward continues to bypass host pacing.

## Verification

Replayed the drive from guest vblank 9,626 for 720 vblanks, including eight steering inputs. Both browsers used 4× Apple WebGPU with xBRZ and no post-processing. Each run restored the same portable checkpoint.

| Production build | Presentations, warm | Warm real elapsed | Warm average | Longest cold interval |
| --- | ---: | ---: | ---: | ---: |
| Headless WebKit | 718 | 12.007 s | 59.80 FPS | 153.02 ms |
| Headless Chromium | 718 | 11.996 s | 59.85 FPS | 137.77 ms |

Both cold runs advanced all 720 vblanks. The 360-vblank WebKit turbo run had host frame pacing inactive and presented 358 frames at 59.17 FPS warm on this machine. All measured passes generated zero JavaScript CPU regions and reported zero Wasm failures. This verifies the sampled drive and the pacing behavior. It does not cover the rest of Driver 76 or installed Safari.

The regression failed on the previous code when the clock did not wait after a new presentation. It now checks that an idle VBlank and turbo leave the host clock unpaced and that waiting does not advance guest time. All 34 display tests and the production build passed. The bundled Sprite Sample rendered with Wasm in both headless browsers. The real turbo button toggled and the player menu held the vblank count steady until resume.

The production build passed all 1,776 unit cases and 14 server checks. Five PSP fixtures for display timing, VBlank, GE queue order and scheduler timing passed with each of Wasm and the interpreter. The initial isolated fixture bundle could not resolve its external WebSocket module. Linking the repository dependencies into the temporary build directory fixed its resolution. A 4× headless WebKit replay of the Logan’s Shadow deck still presented 108 frames at 41.08 FPS warm, within the previous control range.

## Execution metadata

- Date — 2026-12-31
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
