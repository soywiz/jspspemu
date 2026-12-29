# Keep syscalls in compiled branch delay slots

## Problem

The Wasm compiler handled an ordinary syscall and the usual `jr ra` delay-slot stub. A syscall in another branch delay slot ended compilation even when the branch and syscall could use the existing handoff.

## Change

Let any supported branch use the syscall handoff for its delay slot. The branch publishes its selected next PC and any link register change before HLE runs. A branch-likely instruction that annuls the slot has no syscall to deliver. PPSSPP revision `29f0a23` likewise moves to the branch's selected PC before calling the guest syscall implementation.

## Verification

- The new regression failed to run a compiled conditional branch before the change. All 146 targeted Wasm unit cases now pass. The test checks taken and fallthrough conditions, an annulled slot, the link address, syscall timing, and the PC seen by HLE.
- The production build and four PSP hardware fixtures passed with both Wasm and the interpreter. They cover branch delay slots, unaligned jump targets, syscall preemption, and syscall scheduling.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
