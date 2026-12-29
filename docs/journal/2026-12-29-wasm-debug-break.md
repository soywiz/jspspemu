# Keep Allegrex DBREAK inside Wasm dispatch

## Problem

`DBREAK` was the last instruction implemented by the main Allegrex interpreter that the representative Wasm operand audit rejected. The compiler stopped at it, even when it could compile the rest of the region. The interpreter used it to invoke the host debugger before advancing the guest PC.

## Change

Emit a tagged debugger handoff and publish the compiled registers before invoking the existing `DBREAK` handler. Present the instruction's PC and its known successor to the debugger. Continue at the resolved branch target when the instruction runs in a delay slot. An annulled delay slot leaves the debugger untouched. The handoff charges preceding instructions before entering the debugger and charges the `DBREAK` cycle afterward.

## Verification

- The new regression first stopped one instruction early in Wasm and recorded no debugger call. It now matches the interpreter's debugger PC, next PC, instruction word, register values and cycle count for standalone, indirect jump, integer branch-likely and COP1 branch-likely cases. It covers both taken and annulled likely slots. A separate mixed-dispatch case verifies the existing interpreter fallback for an unsupported instruction and zero JavaScript dynarec compilations.
- All 152 focused Wasm unit tests passed. The production web build, 1,300 unit tests, and 12 serving tests passed. Six PSP hardware fixtures passed with both Wasm and the interpreter, covering exception return, delay slots, integer branches, return addresses, and COP1 and VFPU branch hazards.
- The operand audit now compiles 2,451 of 2,489 ordinary words and 2,130 of 2,168 non-branch delay-slot words. The shared SIMD and scalar memory-bus configurations accept the same words. The 38 remaining words belong to `HALT`, `DRET`, `MFDR`, `MTDR`, `MFVME`, and `MTVME`, which lack main Allegrex interpreter implementations in the project. Acceptance of sampled words does not establish support for all processor behavior.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
