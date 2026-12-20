# Pack GE register snapshots in contiguous pages

## Problem

The GE worker in MediEvil spent time allocating 512-word register arrays during 3D draws, then allocating views to copy every array into the transfer. A trace of the animated graveyard menu attributed 526 of 12,409 worker samples to `cloneUint32Array` and 483 to `buildBatchesTransfer`. A [previous capture in Dan’s Crypt](./2026-12-20-medievil-uv-strips.md) had 1,214 batches in one transfer.

I also followed the introduction’s `getImageData` samples back to the CPU display update at vblank. The same calls did not dominate the 3D menu. Skipping framebuffer synchronization on this evidence would risk stale CPU-visible pixels and would not address the allocation cost.

## Change

Each batch still takes a private snapshot at draw time. For example, [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DrawEngineCommon.cpp#L1590) preserves each draw's UV transform, and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3329-L3330) applies the current texture scales and translations. Sharing one mutable state would lose those changes.

Start with space for four contexts, then allocate 32 per page. The cursor belongs to the host and is dropped on reset. Never overwrite an earlier view. Reserve a contiguous context region in the transfer and merge copies only where the underlying slices are adjacent in draw order. Data from old saves can still occupy individual buffers. The first prototype made a separate pass over batches. Reserving the region up front allows packing during the existing traversal.

## Verification and limits

- Before the change the page-count regression failed. It covers distinct textures, boundaries, skipped, repeated and reordered batches, retaining a finished transfer through reset, and both ends of each context. A second test round-trips a partial list through the persistent serializer in memory and appends another draw.
- A Chrome worker alternated the previous and current bundles over 1,214 synthetic batches of 16 vertices each, with one shared texture. After 20 warm-ups, 151 runs in each order gave medians of 1.345 to 0.885 ms and 1.380 to 0.875 ms for building and packing the batches. Context backing buffers fell from 1,214 to 39. Both versions sent 2,875,264 bytes and the first and last register in every context matched. This measures packing, not total frame time. Small draws can leave unused bytes in the last page.
- The build, 392 unit tests, server check, 37 standalone WebGPU tests and 16 PSP graphics cases passed. The bundled Sprite Sample rendered at 60 FPS in the isolated Chrome worker player. MediEvil remains in the slow tier.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
