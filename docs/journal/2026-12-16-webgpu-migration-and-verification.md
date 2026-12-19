# WebGPU migration and regression verification

## Context

The GE used WebGL and the project had several test paths with different environment and scheduling behavior. The user also asked for a durable requirement to add automated tests for fixes.

## Change

`4963d88` updated the repository instructions to require automated regression coverage. `5f1edbd` migrated the GE to WebGPU and consolidated paired-console integration tests under Deno workers. `190ebf5` parallelized dynarec autotests, and `514f636` moved the Pages deployment to the same build workflow. Follow-up commits treated short timing measurements separately, corrected relay ordering, and excluded slow or network tests from default CI where appropriate.

## Investigation notes

GPU submission statistics and game presentation rate measure different activity. A single displayed frame can include several GE submissions. `5aac235` later added the rate of newly presented frames. Browser and Deno tests were kept because they exercise different rendering and scheduling surfaces.

## Verification

The migration includes WebGPU-based PSP screenshot tests, isolated autotest workers, and a build that publishes the full `dist/` tree.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
