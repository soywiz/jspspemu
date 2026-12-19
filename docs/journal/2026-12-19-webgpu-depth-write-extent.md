# Limit pending depth writes to the scissor of the submitting draws

## Problem

The 128-row offscreen depth plane in WipEout Pulse claimed 272 rows, placing live GE commands inside a pending GPU write. Reading the next commands forced approximately 63 synchronous downloads per second even though the game never drew into that range.

## Change and investigation

Use the same scissor enable test as the rasterizer. Track the maximum inclusive bottom across depth writes in one submission, reset it between submissions and retain the VRAM and render-height bounds. PPSSPP's ConvertViewportAndScissor (cde820ca) and Jpcsp's VideoEngine.setScissor (00ac4d6d) apply the scissor to renderable rows. The range still starts on row zero and rounds outward to whole translated VRAM banks.

## Verification

The regression returned 272 instead of 128 before the change. It covers a second shorter scissor, reading the first address beyond the plane, a previous tall submission and disabled scissoring. The build, 297 unit tests and 17 PSP graphics tests passed. The same 2× grid now runs near 9 FPS with no command-fetch downloads in the sampled window. The first test used a save with damaged GE commands. A [comparison from an intact state](2026-12-19-wipeout-pulse-grid.md) showed that limiting the rows alone also fixed the visual defects.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
