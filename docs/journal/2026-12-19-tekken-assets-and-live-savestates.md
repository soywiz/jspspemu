# Tekken character assets and live save-state coverage

## Problem

Tekken's character selection showed the small icon without the large portrait, and selecting a fighter for the tutorial left a black screen. Later, saving in-game failed on a `GpuBoundingBox` value inside a display list. Save states also needed to work during video playback and in-flight HLE operations.

## Changes and investigation

Kernel PRX placement was consuming the user partition's contiguous pool needed by the character and tutorial assets (`c4b7a0c`). The kernel placement fix released that pressure. GE bounding-box scratch belongs to temporary execution state, while the resulting branch visibility belongs in the saved list (`9c41c41`).

State support grew from per-game Memory Stick files and persisted HLE state (`04653cf`, `9924736`) to five user-selectable slots (`8c7bb2d`), dynamically loaded modules (`dd67cd8`), active MPEG ring buffers and demux state (`efca5c0`), in-flight font allocation callbacks (`5a2a895`), and shared guest RAM (`6f48641`). Pausing the scheduler while media or file I/O still depended on a guest timer caused a save to stall. The snapshot boundary now lets that work drain first (`7cad115`).

## Verification

Regression tests cover a stalled list after a bounding test, live MPEG state, font callbacks, and shared RAM aliases. Captures confirmed a real Arcade combat after the asset-loading fix. These cases extend coverage without claiming that every HLE path has been exercised.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
