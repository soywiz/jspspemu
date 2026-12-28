# Retest Splinter Cell Essentials menus and cemetery

## Verification

Retested the European v2.00 disc on `a3c8053c` in Chrome with WebGPU, the JavaScript recompiler and a 4× internal render scale. The title menu, Single Player menu and main menu after creating a profile all appeared through the ordinary WebGPU presentation path. At the title and after saving the profile, both the WebGPU output and the PSP's RGB565 scanout contained the menu. A black frame appeared briefly around transitions, but the menus became visible without forcing CPU presentation. The December 27 failure to display a stable menu did not reproduce. These checks do not identify which change affected that behavior.

Created a profile in the empty second in-game save slot and saved a checkpoint in empty emulator slot 5, both in the isolated QA browser. The existing profile was preserved. New Game entered the cemetery, where scripted camera rotation and movement worked. Two 7.92-second samples at 4× produced 181 and 183 presented frames, or 22.9 and 23.1 FPS. The guest clock advanced at 76.4% and 77.7% of real time. The WebGPU backing size was 2048 × 1088, including framebuffer padding.

## Remaining work

Moved the original ISO from `3. slow-and-visual-artifacts` to `5. slow` in the local library. Verified the inode and size after the move. Later missions and original-speed gameplay remain unverified.

The second sample measured 44,629 calls to `drawOptimized` with 4.44 s of inclusive JavaScript time. `triangleTexturePlanes` accounted for 159 ms within those calls, and no mapped readback was observed during that sample. The call timings do not measure GPU execution or time spent waiting for asynchronous queue work. The result narrows the next investigation to the broader draw and submission paths.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
