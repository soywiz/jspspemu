# Reuse intact rows across overlapping WipEout Pulse effects

## Problem

The 256-pixel effect starting at `0x04110000` extends five rows into the next target at `0x04132000`. The texture lookup rejected the entire second snapshot because part of it had been overwritten. This forced a readback for rows 141–255 even though all these rows were still available on the GPU.

## Change

For a texture covering the entire stride, use the memory manager's surviving ranges to copy complete rows at their original offsets. Keep partially replaced rows on the memory path so that both writers contribute to the result.

## Verification and risks

- The new regression observed one download before the change and zero after it. It also checks the contents after a single word in a surviving row changes.
- Build, 298 unit tests and 11 selected PSP GPU tests passed. The third 2× frame after restoring the same Moa Therma White slot matched the previous build pixel for pixel.
- In the instrumented race the gap at row 141 disappeared. Two downloads per frame remained, involving narrow RGB565 and depth buffers. The observed 17–19 FPS is still below full speed. Mixed formats and partial rows require separate handling.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
