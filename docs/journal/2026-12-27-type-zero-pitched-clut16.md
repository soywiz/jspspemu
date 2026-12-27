# Keep Type-0's narrow CLUT16 texture on the GPU

## Problem and change

The first playable plaza in Final Fantasy Type-0 disc 1 reads a 16 × 16 indexed texture with a 64-texel pitch from an RGBA4444 framebuffer. Chrome showed three full color downloads per frame through the CPU texture upload path. The resident CLUT16 path rejected the texture because its logical width differed from its pitch. Allow that geometry while checking ownership using the full pitch and decoding only the sampled columns. The PSP GE permits compatible reinterpretation of framebuffer bytes as indexed textures. [PPSSPP image formats](https://www.ppsspp.org/docs/psp-hardware/gpu/image-formats/) · [Jpcsp texture upload](https://www.javatips.net/api/jpcsp-master/src/jpcsp/graphics/VideoEngine.java)

## Verification

The new WebGPU regression uses a 16-texel texture on 64-texel RGBA4444 rows. It failed when the resident capture returned no texture and passed after the change. It checks every sampled output color against native index decoding, preservation of sampled indices for save states, and fallback when row coverage is incomplete. All 34 framebuffer restore tests, 711 unit tests, 12 server tests and four PSP CLUT fixtures passed. The first fixture invocation used two nonexistent fixture names, so it was rerun with the four entries in the test catalog. The web build passed.

On the same plaza save, JavaScript dynarec and WebGPU at 4× presented 78 frames in 5.051 seconds before the change and 144 frames in 5.009 seconds after it. Guest clock speed rose from 52% to 96%. Synchronous downloads dropped from 237 to zero. The scene and UI rendered in both captures. Their normalized RGB RMSE was 0.031 with different smoke, fire and idle animation phases.

Disc 1 booted, created system data, played the opening and entered controllable combat. The first fight still ran at 22.5 FPS and 76% guest speed at 4×, so the local disc image is in `5. slow`. Later chapters and disc switching remain unverified.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
