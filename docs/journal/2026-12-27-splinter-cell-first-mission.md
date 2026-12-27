# Splinter Cell Essentials reaches the first mission

## Verification

Tested the European v2.00 disc in Chrome with WebGPU, the JavaScript recompiler and 4× internal rendering. The game's profile screen accepted input and the PSP save dialog wrote a 546 KB save. After the menu selected New Game, the guest called `sceKernelLoadExec` again to start `SPLINTERCELL.PRX` and reached the playable cemetery tutorial. Movement and camera input worked there with WebGPU presentation enabled.

## Remaining issues

- The visible frame went black at the title and after saving the profile. A read of the latched 5650 framebuffer showed the expected menu in EDRAM. An isolated diagnostic forced the existing CPU presentation path and made the same menu visible. Restoring WebGPU presentation once the first mission loaded showed the 3D scene. The diagnostic did not change product code.
- At 4×, two movement samples in the cemetery rendered 21.5 and 23.4 frames per second. The guest clock advanced at 72% and 79% of real time. The WebGPU canvas was 2048 × 1088, including framebuffer padding.
- Moved the disc from `@untested` to `3. slow-and-visual-artifacts` in the local library. Later missions, original-speed gameplay, and normal menu presentation remain open.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
