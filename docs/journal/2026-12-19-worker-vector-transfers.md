# Keep vector transfers in linked CPU blocks

## Problem

The worker returned to JavaScript tens of thousands of times per second at a quad load and at scalar float-to-integer conversions in Attica. Returning to the dispatcher for one instruction copied the whole general-purpose and floating-point register files.

## Change

Import a small transfer function that accesses the active guest thread's vector lanes, memory quad helpers and FPU conversions. Preserve the conversion exception flags through CpuState and avoid copying all 128 VFPU lanes at a block boundary. Release the active thread reference on exit.

## Verification

A new differential test failed before the change. It compares quad transfers, VFPU moves, truncation, conversion and square root against the JavaScript dynarec including FCR31, RAM and register bits. The build, 275 unit tests, 27 selected normal and interpreted PSP cases and nine Wasm cases passed. In a twelve-second Attica sample the main guest thread used 623 ms/s at 39.2 flips/s, around 16 ms per image compared with about 19 ms previously. GE processing still used 929 ms/s. This area and input sequence do not cover every transfer or floating-point exception.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
