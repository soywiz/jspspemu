# Bound the benefit of a CPU depth copy in the crypt

## Problem and experiment

After [removing consecutive probes](./2026-12-21-medievil-depth-runs.md) the CPU still waits for the GPU on the first halfword. [PPSSPP’s depth rasterizer](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DepthRaster.cpp#L562-L629) can draw depth on the CPU. I checked how much time this could save and whether a previous result was safe.

In the starting room, identical vertex and index bytes did not imply identical transforms. The projection changed while Dan stood still. Thirty of the 256 samples in the active square were nonzero. After entering the next room all surviving triangles in a captured draw were outside the small scissor and that square stayed clear at the stationary camera.

- In an isolated Chrome worker at 4×, substituting the last full depth result while stationary in the second room provided an upper bound. Four alternating 3.1 s intervals produced 89, 106, 109 and 90 frames (original, experiment, experiment, original). The 96 comparisons of actual downloaded planes matched there. [Motion changes those values](./2026-12-20-medievil-narrow-readback.md), ruling out unverified reuse.
- Narrowed the trial to only the 16-word runs in the clear area. Across the two reference windows all 18,432 checked samples were zero. Four 2.3 s intervals produced 66, 68, 71 and 65 frames in the same order. Breaking up the contiguous readable range changed the VRAM mailbox count from 37 and 35 calls to 1,139 and 1,207. That left little gain before paying for triangle coverage, alpha tests, the partial clear and mirror handling.

## Decision and limits

Removed both temporary substitutions and restarted from the persisted slot. No software depth shortcut is enabled. The measurements do not establish that depth stays constant during gameplay or in other rooms. A future implementation needs a way to publish the rectangular result without repeating worker handoffs for each run.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
