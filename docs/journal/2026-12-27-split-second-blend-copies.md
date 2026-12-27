# Limit WebGPU destination copies for Split/Second overlays

## Problem

The Airport Terminal race still produced about 20 FPS during driving after the RGB565 mask fix. Small blended overlays were copying whole render targets. Textured strips also copied the destination separately for every triangle, including triangles that touched only at a shared edge.

## Change

Limit destination copies for fast RGB565 through triangles to their clipped vertex bounds, with one host pixel of padding. At enhanced render scales, disjoint textured triangles share a copy and retain their individual texture interpolation planes. Overlapping triangles still see earlier writes. Native-scale textured triangles retain individual copies because their emulated rasterizer can expand coverage beyond the raw vertices.

## Verification

- The WebGPU regression compares a folded strip against individual draws with full destination snapshots, using both textured and untextured vertices. It checks every output pixel and verifies that two bounded copies cover the strip. The original implementation failed the copy bounds assertion. Clipping alone failed the textured copy count assertion.
- From the same Airport Terminal driving save at 4×, a 12-second replay used 13,745 copies covering 795,278,724 host pixels. The previous revision used 17,038 copies covering 7,323,743,537 pixels. The copied area fell by 89%. The presentation rates were about 19 and 20 FPS respectively, so this change has no measured driving speedup. Split/Second stays in the slow category.
- Clipping just the untextured overlays left 5.84 billion pixels to copy. Clipping both types with a copy per textured triangle left 914 million pixels to copy. These results motivated grouping disjoint textured triangles.
- The standalone WebGPU edge suite passed all 65 cases. The unit and server suites passed, as did the `gpu/commands/blend565` and `gpu/stencil/writemask` integration cases.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
