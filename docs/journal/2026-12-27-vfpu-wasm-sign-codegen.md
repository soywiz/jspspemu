# Emit VFPU sign instructions in worker Wasm blocks

## Problem

The fast worker backend called the vector helper for VNEG and exited to JavaScript on VABS, including when both operands and prefix controls were already suitable for direct execution.

## Change

The Wasm compiler emits integer sign and absolute operations on raw vector words. It can fold adjacent source and mask-only destination prefixes, including constants, swizzled inputs and masked writes. The shared vector helper handles inherited prefixes and destination saturation when required. For statically eligible sequences the existing limit exception keeps adjacent prefixes and their consumer together.

## Verification

- The new Wasm regression previously stopped at VABS before reaching the return. It now completes in Wasm in both runs and calls the helper only for the sign instruction with an inherited prefix. It checks aliasing, a masked write, negative zero and a signaling NaN payload.
- The production build, 673 unit checks and 12 serving checks passed. All 33 VFPU PSP fixtures passed in each of the JavaScript, interpreted and experimental Wasm runs.
- Restoring the first snowy street in Chrome with default workers, 4× and xBRZ produced 48.9 and 49.6 FPS across two runs. That range overlaps the earlier baseline.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
