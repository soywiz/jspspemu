# Continuous 3D outlines on scaled WebGPU targets

## Problem

The European beta of echochrome reached free play at 30 FPS. In others G1, stair edges and the outline of long walkways broke up as the camera turned. Restoring slot 1 reproduced this at the same camera angle. The issue also appeared during normal play. The GE was submitting pairs of projected vertices with format 0x180. The existing pixel expansion for 2D borders did not apply. At 4× the host line covered just one of four samples across a PSP pixel, and downsampling could lose that sample.

## Change

Adapted the centered width calculation from [PPSSPP's software transform](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1337-L1378) to the WebGPU vertex shader. The fast path pulls the two indices for each line and makes two triangles with a half-pixel offset on each side in PSP screen space. Both start with the correct color endpoint. Disable face culling for the generated faces, retain the original GE depth and texture processing, and leave through mode, 1×, precise rendering, software rasterization and skinned geometry alone.

## Verification and limits

- Added a 4× pixel test with a line strip, negative Y scale, culling and a duplicate endpoint. Before the fix a required sample was black. Both axes now cover four host pixels, with neighboring pixels clear.
- Build, 462 unit cases, two player/server checks, 53 standalone WebGPU cases and 36 PSP graphics checks including gpu/primitives/lines passed.
- At 4×, rotating the free play level yielded 153 presentations in 5.105 seconds before and 153 in 5.102 seconds after. Both had 306 vblanks. Confirmed save and restore in the isolated player.
- The [reference compatibility list](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1325-L1344) selects titles. Here the fast path selects projected hardware lines by draw state. Other games may see thicker wireframes. Sharp turns still use independent line ends. Only a short section of free play was tested.

## Screenshots

Same European beta at 4×, 1.9 seconds after restoring slot 1, with no controller input. Compare the long horizontal edges and stairs on the left. The walking figure moves slightly between captures.

![Before, echochrome others G1 walkways and stairs](./images/2026-12-20-echochrome-centered-lines/before.png)

![After, echochrome others G1 walkways and stairs](./images/2026-12-20-echochrome-centered-lines/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
