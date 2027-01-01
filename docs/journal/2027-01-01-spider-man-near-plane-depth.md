# Spider-Man 3 near-plane depth

## Problem

In the library fight in Spider-Man 3 (ULES00938), a dark rectangle of floor tiles covered part of the patterned rug at 1× and 4×. The PPSSPP reference images showed a faint surface over the rug from some angles and the character shadow remained visible.

## Investigation and change

Replaying the supplied snapshot at vblank 20058 reproduced the rectangular patch with stencil, fog, lighting and alpha testing disabled in separate probes. Excluding reverse-subtract draws removed the projected character shadow and left the floor tiles visible. Giving each depth-writing draw a unique color identified the tile and rug materials. The rug reappeared when its draws bypassed the depth comparison. Changing vertex or fragment rounding left the patch in place.

The vertex shader clamped the projected depth of vertices behind the near plane before WebGPU clipped them. The clipped vertices then inherited an incorrect depth gradient. The shader now passes homogeneous depth for those vertices and keeps the existing GE depth calculation for visible vertices. This also avoids dividing by W when a vertex is on the camera plane. PPSSPP's software renderer computes screen depth for the new vertices after clipping. [PPSSPP clipper](https://github.com/hrydgard/ppsspp/blob/master/GPU/Software/Clipper.cpp)

## Verification

- The new GPU regression draws two overlapping triangles with reversed depth. The old shader leaves the background pixel green. The corrected shader shows the red triangle in front and the green background outside it.
- The production build and all 1,828 unit tests and 15 server tests passed. The WebGPU edge, depth texture and framebuffer restore suites passed 142 tests. Eight PSP clipping, depth and primitive autotests passed.
- Chrome WebGPU reproduced the fix at 1× and 4× from the same snapshot. A 100-vblank replay with movement also kept the patterned rug and the projected character shadow visible after the camera moved. The windowed camera comparison with PPSSPP used a nearby angle and a different gameplay instant.

Both captures below use the same snapshot and 4× render settings in Chrome, with the player toolbar cropped out.

![Before, dark floor tiles cover the center of the rug](./images/2027-01-01-spider-man-near-plane-depth/before.png)

![After, the rug pattern continues under the character shadow](./images/2027-01-01-spider-man-near-plane-depth/after.png)

## Execution metadata

- Date: 2027-01-01
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
