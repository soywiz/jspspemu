# Reuse bounding-box matrices for repeated GE tests

## Problem

The first controllable street in Driver 76 performs about two thousand eight-vertex visibility checks per frame. A 2.0-second trace recorded 161,874 checks. Consecutive tests reused the same camera and model matrices 105,419 times. The GE recalculated both matrix products every time.

## Change and verification

Cache the view-projection product and update the final transform only when the camera or model changes. The test still reads current vertices on every invocation. Unweighted vertices with one morph target use direct reads at their native scale. Weighted and morphed positions retain their existing conversion.

The regression observed four matrix multiplications for two unchanged transforms before the patch and now observes two. Changing each of the model, view and projection matrices invalidates the appropriate product and changes the expected visibility. Build, 659 unit tests, 12 player/server tests and 25 PSP bounding, vertex, lighting and primitive cases passed.

A second Chrome trace at 4× measured 56.7 ms in 176,681 checks compared with 77.9 ms in 161,874, about 0.32 versus 0.48 microseconds per check. Actual gameplay from the collision state remained in the mid-40s, with no established overall FPS gain. Driver 76 moved to `5. slow` after the visual fix. The render profile still shows roughly 1,500 mostly distinct draw batches per frame. Native rendering in a separate sample ran at 46.9 FPS, suggesting that reducing the pixel count alone would not meet the target.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
