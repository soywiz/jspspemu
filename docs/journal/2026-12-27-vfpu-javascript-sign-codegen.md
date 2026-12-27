# Emit VFPU sign instructions in the JavaScript dynarec

## Problem

Generated JavaScript dispatched VABS and VNEG through the shared helper even when the source swizzle and the destination mask were known. These operations only need integer bit operations on the float register words.

## Change

The dynarec emits the swizzled reads, sign operations and masked writes directly for both precision modes. It evaluates constants when generating code and snapshots operands before writing an overlapping destination. At a region entry it tests the live prefix controls that were unknown during compilation. Inherited swizzles and destination saturation still use the common precise implementation when the guard fails or the compiler sees a saturating destination. Either path consumes pending prefixes.

## Verification

- The regression previously recorded two helper calls. It now covers source constants, negative zero, a raw NaN payload, a destination mask and reuse of the same compiled region with a source prefix active on entry.
- The production build, 671 unit checks and 12 serving checks passed. All 33 VFPU PSP fixtures passed on all three backends, including branch prefixes and saturation. No per-game FPS gain was measured for this JavaScript change.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
