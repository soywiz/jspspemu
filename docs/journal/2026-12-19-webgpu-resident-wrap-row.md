# Keep the wrap filter row of a framebuffer texture on WebGPU

## Problem

The Valkyrie Profile title screen at 2× averaged 20.12 FPS in a 36-second instrumented browser run. Each of eight slices declared a 512-row texture at a 512-word pitch. The 1 MiB span crossed the end of physical eDRAM even though the game only drew the upper 240 rows. Rejecting that capture triggered CPU reads and re-uploads. In a 20-second baseline sample there were about 109 GPU downloads per second.

## Investigation

- Allowing capture across the mirror while reading the whole remainder into RAM improved the menu to about 27 FPS. Mirrored reads still required hundreds of thousands of small address resolutions.
- Fetching only the used rows plus the last row reached about 31 FPS. Profiling the gaps isolated nearly all remaining wait time to the last row. Bilinear repeat at V=0 can sample that row, so omitting it would change the image.
- A prototype gathering that row directly from the other GPU framebuffer reached 59.87 FPS. The opening tower scene used the same pattern with full-width textures. Restricting capture to narrow slices left it near 18 FPS.

## Change

Bound the sampled rows of top-aligned four-vertex through strips with short coordinates and a non-expanding V range. Keep a margin for interpolation. For vertical repeat, retain the original texture height and collect the final row in logical order using the existing eDRAM mapping. Only use GPU copies if all runs have current, compatible owners. Otherwise snapshot the complete row through memory. A cached prefix alone cannot identify the separately written wrap row. Save state materialization uses the same captured rows.

## Verification and risks

- The new regression initially failed to find a resident texture. It checks every mirrored pixel, zero downloads during upload, deferred materialization, a subsequent CPU edit, the full-width variant and fallback for an unbounded strip.
- In the same browser slot the menu averaged 59.87 FPS over 23 seconds at 2×. A 20-second steady sample had zero lazy downloads or CPU color restores, and the seven light-background joins stayed clear. Compared the opening scene from the same saved state over 21 seconds at approximately the same emulated time, averaging 18.19 FPS before the wider capture and 41.82 FPS after. Frame rate varies across the introduction. Instrumentation and concurrent testing add overhead.
- Fixed-point bounds are intentionally conservative. Other vertex layouts, multiple repeats in V, mipmaps, and nonresident data still need the existing fallback.
- Build, 294 unit tests, server test and seven standalone WebGPU tests passed. The full 114 GPU cases passed with the narrow optimization. Reran 14 targeted fixtures successfully after enabling full-width capture. The uninstrumented browser build reached the first conversation at 30 FPS. There are still grid artifacts in the large portraits. Left the image in the visual-issues folder for follow-up.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
