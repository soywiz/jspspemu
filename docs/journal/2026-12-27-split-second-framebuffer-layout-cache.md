# Reuse WebGPU surfaces across framebuffer layout changes

## Problem

Split/Second repeatedly binds the same narrow VRAM addresses as RGB565 and RGBA4444 targets during Airport Terminal. The color-surface cache used only the address as a key, so each layout change destroyed the previous GPU texture even when the game would use that layout again during the same frame.

## Change

Key the existing bounded cache by address, format, stride, width and row count. The renderer still validates VRAM ownership and restores aliased writes when rebinding a cached surface. Display and high-resolution texture lookups select the latest layout at each address. The eviction rule protects the latest layout for each of the two recent scanout addresses.

## Verification

- The new WebGPU regression alternates RGB565 and RGBA4444 at the same address. It verifies that the RGB565 surface is reused and its pixels reflect the intervening draw through the RGBA4444 alias. The old implementation produces the expected pixels and fails the surface identity assertion.
- Two browser traces started from the Airport Terminal driving checkpoint at 4×. The original build created 667 surfaces in 779 layout selections. The cache created 321 in 881 selections, a reduction from 85.6% to 36.4% of selections. Both traces ran on a GPU shared with another active application, so the measurements establish the allocation reduction. Split/Second remains in the slow category.
- Earlier experiments reading packed snapshots directly reduced buffer copies but lowered observed FPS. Surface reuse preserves the existing snapshots and download path.
- All 67 WebGPU edge tests and both focused integration cases (`gpu/commands/blend565` and `gpu/stencil/writemask`) passed. The microphone timing assertion failed while the GPU suites were running. Running the unit and server suites in isolation passed all 688 unit tests and 12 server tests.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
