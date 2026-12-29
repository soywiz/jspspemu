# Configure raw YCbCr video output

## Problem

The `sceVideocodecSetMode` import at `0x893B32B1` was unresolved. PPSSPP documents that the firmware calls it from the MPEG raw-output path and writes back the 40-byte decoder output descriptor. The pinned PPSSPP and Jpcsp handlers leave configuration unimplemented. [PPSSPP video codec](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceVideocodec.cpp) · [Jpcsp video codec](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceVideocodec.java)

## Change

The new import publishes the output descriptor to RAM before configuring four Media Engine slots for type-zero raw YCbCr output. It reuses the supported picture-memory configuration, so the existing decoder writes tiled frames into the allocation and rejects frames whose dimensions exceed it. The data-cache line stays resident after writeback. The exact firmware mapping of the mode words, errors, and timing is still unverified on a physical PSP. [Media Engine picture memory](2026-12-29-hle-videocodec-picture-memory.md)

The reference audit marks the NID partial. It reports 468 pending pairs across 100 libraries, with 310 explicitly unimplemented, 158 partial and zero unregistered candidates.

## Verification

- The guest regression first returned the unresolved-import error on all three engines. It now checks descriptor and type validation, writeback observable through the uncached alias, cache residency, and a real AVC decode rejected by the newly configured undersized reservation.
- A MIPS ELF opened in the normal headless loader imports the NID, configures the raw output, and drains a 144 × 80 picture from the checked-in AVC fixture on dynarec, interpreter, and Wasm.
- The production build, 1,401 unit tests and 12 serving checks passed. The captured PSP cases `video/mpeg/avcdetail`, `video/mpeg/decodeend`, `video/mpeg/decoderepeat`, `video/mpeg/cscavc`, `video/mp4/avchold`, and `gpu/primitives/lines` passed on all three engines. The ELF and guest regression exercise the new import directly. The captured cases cover the surrounding decode and output paths.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
