# Batch short triangle lists with long textured strips

## Problem

After removing most framebuffer copies in Tomb Raider Legend, the title screen still ran at 23 FPS. The GE flushed about 37,000 times per second on primitive type changes. Many neighbors used the same material and transforms. The little lists between strips also required separate texture plane calculations.

## Change and investigation

[PPSSPP groups compatible triangle topologies](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/IndexGenerator.h#L41) and [Jpcsp remembers the preceding GE primitive for continuation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2515-L2534). Our fast WebGPU path already draws a long strip from a storage buffer. Append each complete independent triangle with repeated indices to restart winding, and grow the index buffer before writing connectors. Preserve guest vertex consumption, command stats, continuation type, texture barriers and state changes.

Apply this only at increased render scale with textures enabled and precise blending off. Skip small strips, lists above 16 triangles, indexed, through, skinned or morphed vertices, disabled depth clamp and RGBA4444 targets. Keep the renderer outside the serialized state and check its current settings when forming a batch.

## Verification and limits

- The new test previously produced five batches. It now produces two with identical triangle order and winding, even after resizing the index buffer. It checks continuation, disabled batching, short strips, incomplete lists and through mode.
- Build, 312 unit tests, server check, 14 PSP graphics cases and the standalone WebGPU strip shader test passed.
- With no input at 2×, slot 1 on the title screen improved from 23.42 to 44.04 presented FPS in guest seconds 33–42. The first Bolivia checkpoint in slot 2 went from 29.13 to 37.20 FPS in guest seconds 80–91. Before the three changes these scenes ran at 14.68 and 16.91 FPS.
- The uninstrumented build showed 36–39 FPS after warmup while running and jumping by the river. Moved the tested European image from `5. slow` to `ingame`. Later levels remain untested.

## Visual comparison

Both captures show presentation 3 from slot 2 at 2× with the same camera. Fast mesh interpolation changed 2,778 of 557,056 pixels by at most 7 of 255 per channel. This difference can vary with texture detail. The geometry and HUD remained in place.

### Before

![Bolivia checkpoint with separate strips and lists](images/2026-12-19-tomb-raider-meshes/before.png)

### After

![Bolivia checkpoint with the same triangles grouped into strips](images/2026-12-19-tomb-raider-meshes/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
