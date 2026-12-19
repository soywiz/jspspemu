# Avoid scanning the same image on each palette load

## Problem

The Sonic Rivals 2 starting line binds an unchanged 544 KiB image with hundreds of palette loads per frame. An immutable palette snapshot has a new transfer offset even when all 2048 bytes match. Checking the image again consumed about 300 ms per second in the texture cache after [bounding tile reads](2026-12-20-sonic-screen-tiles.md).

## Change

Check image offsets, lengths, all mip ranges and the decode key independently of the palette offset. Within one immutable transfer, compare just the palette bytes when the image already matches. A palette change still selects or creates the correct texture version. The next transfer invalidates the shortcut as offsets can be reused.

## Investigation notes

Pointer equality alone missed the repeated loads. In the first unit run the repeated load charged 2049 bytes for a one-byte texture and its 2048-byte palette. The new assertion for the next transfer also initially expected transparent black. The fixture has texture alpha disabled, so index one correctly decodes as opaque black.

## Verification

The build, 318 unit tests and six WebGPU PSP cases passed, covering CLUT address, masks, offsets, shifts, framebuffer palette sampling and mipmaps. In the same browser scene at 2×, an instrumented 15-second run averaged 13.61 FPS versus 10.64 FPS before. The third presentation from isolated slot 2 remained pixel-identical. The optimization depends on preserving the existing immutable transfer and startFrame boundary.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
