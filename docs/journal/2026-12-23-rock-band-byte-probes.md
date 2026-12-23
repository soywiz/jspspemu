# Cached CPU byte reads of resident WebGPU color targets

## Problem

The Rock Band note highway read successive bytes from a small temporary target. The color probe cache only recorded word reads. A surface could also be evicted between successive checks at 4×. The first byte used a synchronous single-pixel probe. The next one could download the entire 64 × 68 surface.

## Change and investigation

Both byte and word reads can use the mapped RGBA row of the current immutable snapshot. The byte selection follows the guest word's little-endian layout. Record the last row independently of the surface cache so a re-created surface can stage the corresponding band in its next submission. The worker's existing VRAM barrier can await the map when it covers the requested row. Keep existing ownership checks, bounds on fragmentation and fallback reads on cancelled maps. An experiment that selected cached bytes without retaining the observed row across evictions had zero hits over 80 requests.

## Verification

A new regression requests four bytes from a mapped word, changes one from the CPU and checks that the later word read preserves the change. It failed before the fix. It also checks that the worker can await a byte or word and skips the staging wait for a larger read. Build, 656 unit tests, 12 player/server tests, 27 WebGPU restore tests and 19 PSP graphics cases passed.

A 1.5-second Chrome sample of I Was Wrong at 4× had 28 single-pixel and 27 whole-surface reads before the change. The comparison sample had no single-pixel downloads and 28 whole-surface reads. In a separate trace the remaining download appeared after a series of byte reads reached the fragmentation limit. An active nine-second song trial gave 36.5 presentations per second and 98.4% emulated speed. No visual difference is intended. Rock Band still needs further performance work before promotion.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
