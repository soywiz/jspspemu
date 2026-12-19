# Bind CPU register views at region entry

## Change

The dynarec now binds the active thread's FPU and VFPU views and the memory word array alongside the integer registers at function entry. Every read and write still goes through the original typed arrays. A calling thread and a cloned thread can share the same compiled region without sharing their register contents.

## Investigation

An experimental pass kept individual GPR and FPR results in local variables within straight-line instruction runs. It preserved integer casts and float rounding, but expanded generated code. The first five guest seconds after a cold restore reached 71% of real time. Active combat reached about 95% after warm-up. Binding just the existing views reached 84% on a cold restore and 98% during warm attacks. Increasing the recent cache from 4096 to 65536 entries gave a similar 98–99% during warm attacks. Kept the smaller cache. Hoisting the scalar precision check in leaf functions also showed no consistent improvement.

## Verification

- The new regression counted six register view reads before the change. It now counts one per invocation and verifies independent results in two threads.
- Build, 267 unit tests, server isolation and 27 PSP cases each with the JavaScript dynarec and interpreter passed, including VFPU prefixes, overlap, matrix, vector and branch hazards.
- Slot 2 restored at 2× and ran through three attack sequences. These timing windows vary with enemy activity and browser load. The first seconds remain slower while new code compiles.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
