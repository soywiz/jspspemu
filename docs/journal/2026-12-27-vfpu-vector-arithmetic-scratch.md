# Reuse storage for VFPU vector arithmetic

## Problem

Prefixed vector multiplication, division, sign, saturation, complement, min/max and unary math still created temporary arrays on their precise paths. The fast matrix product also created a closure to read every dot product operand.

## Change

These handlers use the existing vector scratch storage and complete their reads before writing overlapping destinations. Division and unary math reuse a single-word view for the prefix lane applied to their final component. The direct matrix product reads operands without a per-instruction closure.

## Verification

- The new aliasing and prefix regression failed on the old multiplication handler when `Array.prototype.map` was disabled. It now covers the signed result of division, source swaps, a masked write, unary math and prefix consumption.
- The production build, 670 unit checks and 12 serving checks passed. All 33 VFPU PSP fixtures passed on the JavaScript dynarec, interpreter and experimental Wasm backend.
- The first targeted integration command included punctuation in the fixture names and was rejected before running those fixtures. Using exact fixture paths resolved the invocation. Timing gains were not isolated from this step.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
