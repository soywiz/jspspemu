# Reject occluded projected sprites before sampling their atlas

## Problem

Logan’s Shadow presents 598 images during the 600-VBlank deck fight replay. At 4× it averaged about 52 FPS. A shorter diagnostic replay at 4× recorded 291 synchronous two-byte VRAM requests lasting more than 1 ms, totaling 1,684 ms. Many of the requests wait behind draws on the same GPU queue. The earlier timestamp samples showed that projected fogged atlas sprites made up hundreds of draws per scene pass and used a greater-or-equal depth comparison with depth writes disabled.

## Change

Reuse the renderer’s asynchronous occlusion pipeline for the existing projected atlas sprite family. The fragment shader rejects a sample behind the saved depth by more than one PSP depth unit before it samples the texture. It still uses the hardware test for equal or nearly equal depth. Only 4× or larger blended draws with a read-only depth and stencil state can use this variant. Reuse the depth copy while subsequent draws leave it valid. The general pipeline continues rendering while the optional shader compiles.

Increasing the number of frames per submission fence produced 47.68–47.98 FPS in the 360-VBlank window, compared with 47.64–48.05 FPS in the controls. Applying the existing shader families more broadly produced 48.15–48.26 FPS. A separate prototype specializing framebuffer, texture, and alpha parameters incurred a 3,092 ms cold interval in its first replay. Those prototypes stayed outside production.

## Verification

Matched the VBlank 6,410 checkpoint, input, 4× Apple WebGPU, xBRZ, dedicated CPU, GE and Wasm compiler workers, and ordinary demand compilation after restore. Each run used a fresh Chrome context. Across two prototype replays over 600 guest VBlanks, the occlusion path reached 53.03–53.10 FPS against 52.10–52.20 FPS. The packaged build reached **53.20 FPS** against 52.22 FPS with the baseline GE bundle. The p95 VBlank interval fell from 25.62 to 23.70 ms. The longest interval was 224.42 ms. The slowest 60-VBlank window beyond startup still ran at 44.95 FPS.

The expanded GPU regression draws three fogged atlas sprites at depths behind, equal to, and in front of an opaque surface. It failed before the change because no occlusion pipeline was selected. With the new pipeline active, the rendered RGB region matches the control byte for byte. The occluded sprite stays hidden, and the sprites at equal and closer depth remain visible. Deno passed all 92 edge, 9 depth, and 45 framebuffer restore tests.

A separate 4× WipEout Pure Vineta K race-start replay measured 58.85 FPS on the packaged build and 59.04 FPS on the baseline. The packaged Logan's Shadow capture showed the same deck, HUD and reticle as the baseline, with animated smoke differences. All reported browser replays recorded zero JavaScript dynarec compilations and zero Wasm failures.

The production build passed, as did all 1,841 unit tests and 15 server checks.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
