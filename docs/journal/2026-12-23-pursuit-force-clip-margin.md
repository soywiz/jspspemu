# Bound GE translation separately in the clip test

## Problem

After [compact transfer readback](2026-12-23-pursuit-force-compact-transfer.md), driving through the first bend in Pursuit Force Extreme Justice still took 26.2 FPS. Per-vertex clipping occupied 21.7% of a GE worker profile. A road mesh with coordinates around 672 and a camera translation around 2698 reserved a margin of 443 in clip space. The old expression multiplied every matrix term by the largest coordinate.

## Change

The fourth input to the GE position transform is one. Bound each dot product by the maximum linear row sum times the largest absolute coordinate, plus the largest absolute translation. This still accounts for cancellation before the GE truncates its products. Apply the same bound to patch rejection, cached vertex groups and individual vertices. Preserve the conservative 1/4096 multiplier and fall back to the full transform for extreme magnitudes and ambiguous comparisons.

## Verification

- Translating a test mesh and its camera together caused one unnecessary precise transform before the change. The new regression checks the returned indices, the bounding box and contact with a clip plane. Build, 649 unit tests, 12 player/server tests and 19 PSP primitive, clipping and depth cases passed.
- A separate instrumented 4× replay bypassed the coarse checks on a sample of 7,025 rejected patches and 3,737 additional clip calls. There were no mismatches in surviving triangles or near-plane flags.
- In Chrome with WebGPU and normal timing, holding Cross from slot 4 yielded 29.4 FPS over 6.5 seconds. A clean replay with the diagnostic removed averaged 29.1 FPS for 15 seconds and again over the next 4.5 seconds. Guest speed was 97.1% and 96.9%. The original [4.5 FPS baseline](2026-12-23-pursuit-force-patch-capacity.md) used the same saved road scene before these four changes.

## Remaining risks

Moved this disc from slow to ingame. It has not sustained full speed throughout a mission. Other events, vehicle jumps and audio still need coverage. This is a general clip calculation change, so unusual transforms near the precision boundary remain important test cases.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
