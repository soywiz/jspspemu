# Restore growing RGB565 effect targets on the GPU

## Problem

The Juiced 2 blur progressively draws additional scissor rows into two overlapping RGB565 targets. The first rows can be restored from GPU snapshots. As an active render pass expands into more rows, the previous path uploads those rows from CPU memory, which can resolve a much larger snapshot through a synchronous canvas read.

## Change

When a narrow RGB565 target grows into pending GPU color data at a scaled Fast setting, restore the unused tail of the target in one GPU submission. Earlier encoded draws use the already valid rows. The upload and parameter buffers for the early submission are separate from those of the inline restore, so its work can run first without replacing the inline inputs. Depth conversions stay in the regular submission because they share an ordered decode buffer.

An experiment restoring an individual span for each draw eliminated the reads, with over a thousand restore submissions in a sample. Restoring the tail on the first expansion keeps that benefit with far fewer submissions. Expanding only to the end of one contiguous pending span still incurred CPU reads when the required rows came from more than one source.

## Verification

- The new 2× framebuffer regression failed on a synchronous download before the change. It now restores rows on both sides of the submission boundary and verifies the expanded RGB565 values while the first inline restore is still queued.
- The production build, 662 unit tests, 12 player checks, 58 WebGPU edge checks, 29 framebuffer restoration checks, and nine selected PSP integration cases passed.
- In isolated Chrome, two 4× replays from slot 4 averaged 12.4 presented FPS with the early restore disabled and 15.2 with it enabled. The roughly four-second samples went from 102–103 synchronous canvas reads to zero. This removes the sampled readback bottleneck while the first race remains below full speed.
- Captures at vblank 53786 were byte-identical with the early restore enabled and disabled.

## Execution metadata

- Date — 2026-12-24
- Provider — OpenAI
- Model — gpt-6.2-sol
