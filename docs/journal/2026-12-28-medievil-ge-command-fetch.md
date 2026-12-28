# Reduce GE command fetch overhead for VRAM lists

## Problem

MediEvil Resurrection still lost frames when moving through Dan’s Crypt at 4× after the native depth pass and direct CPU VRAM stores landed. A Chrome profile sampled about 279 ms in `readGeWord` over an 8.79 s replay. Most of the time the CPU spent waiting for the GE was on the second stall update of each frame. Delaying that acknowledgement in an earlier experiment moved the wait to the subsequent VRAM read.

## Change

Keep the VRAM access handler and the GE’s most recent clear 512-byte block in private fields on the memory instance. Repeated fetches from that block can use the typed array after two field checks. A newly deferred write invalidates the block. The remote access handler and pending write checks still take precedence when a fetch could observe a write.

## Verification

Reloaded the same UCES00006 checkpoint and replayed 455 guest vblanks with the JavaScript dynarec and 4× WebGPU rendering. Only the GE worker bundle differed between the two builds. Each build ran twice in alternating order after a cold launch, with a second run from the checkpoint to reuse compiled code. The canvas backing store was 2048×1088, including the PSP framebuffer pitch.

| Chrome run | Previous | With the change |
| --- | ---: | ---: |
| Uncapped, after warmup | 75.79–78.21 FPS | 81.05–81.21 FPS |
| Normal pacing, cold | 56.01–56.28 FPS | 56.51–56.58 FPS |
| Normal pacing, after warmup | 58.66–59.14 FPS | 59.35–59.42 FPS |
| First 120 vblanks, normal pacing after warmup | 2.087–2.149 s | 2.051–2.060 s |

Later one-second windows reached the normal guest cadence in both builds. A cold launch still missed that cadence for the first two windows and compiled approximately 3,400 JavaScript blocks during the measured route. Other levels and devices still need verification before changing the game’s compatibility classification.

The build succeeded. All 1,107 unit tests and 12 web server tests passed. Seven WebGPU PSP autotests passed across depth precision, eDRAM mapping, mirrored transfers, palette addresses and line primitives. The initial selection used a nonexistent transfer fixture. The repeated selection exercised the catalogued mirror and palette cases. The standard Chrome build launched the game with separate CPU and GPU workers and restored the checkpoint without a page exception or an error dialog.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
