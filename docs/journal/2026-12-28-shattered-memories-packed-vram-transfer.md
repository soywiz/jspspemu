# Resolve pitched GE transfers to packed RAM in one read

## Problem

Silent Hill Shattered Memories transfers a 128 × 128 RGB565 rectangle from `0x04170000` to RAM on the first snowy street. The source pitch is 2,048 bytes. The destination uses packed 256-byte rows. The [earlier profile](2026-12-27-shattered-memories-post-vfpu-profile.md) showed that canvas readback dominated the transfer. Each transfer also issued 128 memory reads and invalidated each output row separately.

## Change

Resolve the visible rows together through the existing pitched VRAM read, copy them into one contiguous RAM view and invalidate exactly that destination interval. Restrict the optimization to independent rectangles from linear eDRAM into packed main RAM. The existing row path handles wrapped, translated and partial ranges.

## Verification

- The new unit case failed on the old path because the worker requested three separate VRAM reads. It passes with a single pitched request, a single destination invalidation, the expected row data and intact RAM boundaries. A pending VRAM write in the source padding remains lazy.
- Replayed guest vblanks 36100–36300 from slot 1 in Chrome at 4× with xBRZ and the JavaScript dynarec. In three attempts per mode with the production branch toggled, the median fell from 3.896 s to 3.838 s, about 1.5%. The destination checksum matched on every attempt. The captured game panels matched pixel for pixel.
- The synchronous canvas download still accounts for roughly half the elapsed wall time. The improvement comes from reducing the work around each transfer. The encounter remains below real time, so the ISO stays in `5. slow`.
- The web build, 849 unit tests, 12 server tests and the Deno WebGPU fixtures `blocktransfer`, `invalid`, `mirrors` and `overlap` passed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
