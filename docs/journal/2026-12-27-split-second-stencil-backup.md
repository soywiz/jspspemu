# Defer stencil backups across RGB565 passes

## Problem

An Airport Terminal driving trace at 4× encoded 8,157 stencil transfers across 211 presented images. The byte counts implied by the copy extents totaled 18.18 GB. A Chrome validation probe accepted a full stencil copy and rejected the same operation on a 32×32 region of a 64×64 depth/stencil texture.

## Change

Keep the previous stencil owner on the depth plane while drawing into RGB565. The pipeline has a zero stencil write mask for this format, so drawing leaves the existing stencil values available for a later backup. If an aliased write supersedes a 16-bit owner's VRAM snapshot, drop its pending backup. The next bind already has to restore the native words from VRAM. Keep the backup for disjoint passes, 32-bit targets and mapped staging. PPSSPP's [software clear path](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Software/Rasterizer.cpp#L2364-L2408) similarly has no stencil contribution to RGB565 pixel writes.

## Verification

- Both WebGPU regressions failed on the old eager backup. The disjoint case preserves the original 0xcd stencil sample across an RGB565 pass. The aliased case verifies that this stale stencil is never written to the old backup after the RGB565 draw replaces the snapshot's VRAM.
- The previous trace recorded about 10.8 stencil backups per repeated race effect sequence at 4×. The combined change recorded 9 per sequence. These runs used a shared GPU and are unsuitable for comparing frame rates.
- All 32 framebuffer restore tests, 67 WebGPU edge tests, 9 depth tests, 688 unit tests and 12 server tests passed. The `gpu/commands/blend565` and `gpu/stencil/writemask` integration cases passed.
- Split/Second remains in the slow category. Restoring the host attachment from buffers accounts for most remaining stencil traffic. WebGPU requires full subresource copies for this depth/stencil format.
- A follow-up worker trace observed 161 restore-and-pack intervals in the driving checkpoint. In 89 intervals, draws neither changed stencil nor used it for a stencil comparison or destination-alpha blend. Packing still consumed the restored alpha in every interval. This identifies the packed snapshot as the consumer to account for when deferring a host stencil load.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
