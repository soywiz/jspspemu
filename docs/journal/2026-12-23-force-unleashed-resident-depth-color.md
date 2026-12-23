# The Force Unleashed depth texture readback

## Problem

The Force Duel with Kento Nion ran at 47.4 FPS and 79% guest speed in Chrome with WebGPU at 4×. The GE profile spent 2.0 seconds of a 7.2-second capture in synchronous canvas reads. The read traces led to VRAM texture capture. A render pass used a 512 × 512 RGB565 view of the third eDRAM mirror, although the sprites sampled only the first 272 rows. Downloading the full view resolved both the depth snapshot and an unrelated color page below it.

## Change

The fast sprite path proves the sampled height for upright, top-aligned nearest reductions of this RGB565 texture. The WebGPU driver keeps an intact depth snapshot on the GPU and expands its original 16-bit samples as RGB565 in texture order. The CPU representation used when serializing the retained texture preserves those bytes. The fast path checks the mirror, pitch and ownership of the source and still uses the nominal texture dimensions when rendering.

[PPSSPP ee224a78](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureCacheCommon.cpp) also handles RGB565 sampling of a depth framebuffer directly. [Jpcsp 00ac4d6d](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceGe_user.java) tracks the translation register but does not model the memory-width change there. I verified the mirror order against the existing JSPspEmu depth and memory tests and compared every retained texel in the new fixture with the CPU RGB565 decoder.

## Verification

- The new WebGPU regression failed before depth capture returned a resident texture. It verifies reduction from a 512-row nominal view, all 272 retained GPU rows, and the original depth words after materialization. The initial test readback needed a texture with copy-source usage. The fixture supplies that flag through the test device wrapper, as in the other readback checks.
- Production build, 660 unit cases, 12 player and serving checks, 28 WebGPU framebuffer restore checks, 54 WebGPU edge checks and 44 PSP GPU integration cases passed.
- At 4×, a 9.5-second replay from the same duel save with movement and attacks measured 59.9 FPS and 100% guest speed. A 2.7-second trace after the change recorded no synchronous canvas readbacks in that scene.
- Started a new campaign, passed the Memory Stick save and introduction, and played the opening bridge with movement, saber and Force inputs at 4×. The 11-second sample presented 56.2 FPS and reached 99.9% guest speed. Moved the image to `ingame`. Later campaign encounters and audio quality still need coverage.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
