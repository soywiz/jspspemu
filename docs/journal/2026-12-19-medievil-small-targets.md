# Avoid restoring unused rows around small stencil targets

## Problem

The 64×64 RGBA5551 effect in Dan's Crypt kept an LCD viewport for the clear and a larger viewport for projected geometry. The renderer restored 272 rows, including a separate depth plane, even though REGION2 ended at (63, 63). This forced a second way to download depth besides the game's actual read of one word at `0x0415a040`.

## Investigation and change

[PPSSPP considers the region, viewport, pitch and scissor together](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L449-L453). For narrow 5551 and 4444 targets, use the region height when its width matches the stride and it contains the scissor. Retain the viewport rule for games that leave the region at LCD size.

Requiring an exact scissor match made the 16×16 projected draws switch targets after the 64×64 clear. That increased synchronous downloads to 38.2 per second. Containment keeps both on the same surface. A separate prototype mapped staging buffers asynchronously. Waiting for the map eliminated the canvas downloads, but CPU access still waited 234 ms per second on the GE and the result was 26.92 FPS. Dropped that extra path.

## Verification

- The regression initially reported 272 instead of 64. It now checks the tighter scissor, return to the same surface without a download, and fallback when drawing beyond the region.
- Build, 315 unit tests, server checks, 12 PSP graphics tests and five standalone WebGPU restore tests passed.
- Same slot 4, 2×, guest seconds 641–647, no input. Synchronous downloads dropped from 25.8 to 13.4 per second. Render time including waits dropped from 375 to 305 ms per second. Presentation improved from 25.81 to 26.73 FPS. Guest speed was still only 44.6%.

## Visual comparison

Presentation 10 was byte-identical across builds.

### Before

![Dan's Crypt with LCD-height effect restores](images/2026-12-19-medievil-small-targets/before.png)

### After

![The same scene with the effect limited to its drawing region](images/2026-12-19-medievil-small-targets/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
