# Avoid expired FPU branch hazards

## Problem

Attica repeatedly compares a pair of floats, runs a normal instruction and branches. The compare registered a one-instruction hazard and the next clock poll called the full boundary handler just to expire it.

## Change

Emit ordered equality and inequalities directly into the FCR31 condition bit when a following instruction in the same straight-line sequence consumes the hazard slot. Keep the existing path at boundaries, in delay slots, for unordered conditions and when the next instruction can branch. This applies in both precision settings.

## Verification

- The new regression first counted one unnecessary boundary call. It verifies immediate and separated BC1T instructions, both zero signs and unordered inputs.
- Build, 264 unit tests, server isolation and 17 PSP cases including FPU branch hazards, NaNs and denormals passed with the dynarec and interpreter.
- With temporary local register views, the 2× warm fight reached 99–100% while stationary and around 94% while attacking. Subsequent code inspection still showed frequent handoffs between compiled regions.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
