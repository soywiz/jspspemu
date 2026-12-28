# Reuse GE triangle interpolation setup

## Problem

Final Fantasy Type-0 prepares texture planes for roughly 95,000 batches in the disc 1 boss checkpoint. Each triangle allocated a set of fixed-point positions and closures for plane fitting and edge coverage. Each perspective component also allocated arrays for the three source values and their scaled integers.

## Change

Keep one triangle setup per WebGPU driver for the texture path. Store the positions, deltas, anchor, orientation, and interpolation scale in that setup and pass the perspective components directly into the plane calculation. Keep the existing exponent selection, overflow checks, anchor and edge rules. Each returned plane and coverage edge owns its values so later triangles can reuse the setup.

## Investigation

A lookup table for the reciprocal approximation's intercepts and slopes was tried with the reusable setup. The repeat of the comparison showed no consistent benefit over reuse alone. The table was omitted.

## Verification

- Compared 10,000 seeded triangle setups against the previous implementation, including degenerate triangles, equal heights, winding changes, and color, depth, and perspective coefficients. The results matched exactly. The unit regression observed zero uses of the reusable setup with the previous driver and two for a two-triangle strip with the changed driver. It also checks that recalculating a strip leaves the preceding batch's planes intact.
- At 4× with xBRZ, three warm replays spent 391–396 ms preparing texture planes before the change and 325–330 ms afterward. The render worker's draw path spent 1.31–1.33 s and 1.24–1.25 s, respectively.
- Measuring inside the CPU worker between guest vblanks 35319 and 35575, median wall time went from 5.495 s to 5.482 s cold and 4.397 s to 4.365 s warm. The ranges overlap and the restored encounter still runs below real time. The existing slot 2 checkpoint was loaded for every replay.
- The web build, 826 unit tests, 12 server tests, 120 standalone WebGPU tests, and eight selected PSP WebGPU fixtures passed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
