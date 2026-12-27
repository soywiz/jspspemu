# Reuse storage for prefixed VFPU matrix instructions

## Problem

The precise matrix paths built arrays for register snapshots, result rows and in-place swizzles on each instruction. This also affected the fast mode whenever a prefix or exceptional result required the precise helper.

## Change

Matrix initialization, moves, scales, products and transforms now use reusable operand and result storage. In-place swizzles snapshot the four input lanes in scalar locals. The destination prefix can write a row or a single lane without creating a register slice. The existing instruction-specific rules for the final row and element still apply.

## Verification

- The new regression exercised overlapping matrix registers, a source swizzle and a destination mask with allocation-prone array methods disabled. It failed on the old matrix initializer and passed after the change.
- The production build, 669 unit checks and 12 serving checks passed. PSP matrix, prefix, prefix consumption and branch prefix fixtures passed on all three CPU backends.
- Two Chrome replays from the snowy street save state in Shattered Memories ran at 48.4 and 50.1 FPS at 4× with xBRZ. The runs overlap the previous 49.0–49.8 FPS range. This step has no demonstrated sustained frame-rate gain.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
