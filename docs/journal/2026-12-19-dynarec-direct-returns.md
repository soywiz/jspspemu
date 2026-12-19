# Keep short direct calls in the caller's region

## Problem

Returning from a direct JAL usually sent the guest back to the dispatcher. Caching only the next entry did little for the Attica encounter. Following every call speculatively also compiled continuations for sleeping imports, indirect calls and conditional calls.

## Change

Allow a direct call in the first half of a region to continue locally when the target is in main RAM. Keep the existing handoff for JR RA import stubs, syscall delay slots and previously compiled entries. Check the caller's revision on return in case the callee replaced the code. Preserve the clock check before executing a continuation.

## Verification

The regression previously stopped at the return address. It now covers local execution, a timer due on return, and a callee that replaces its caller's continuation. The build, 261 unit tests, server isolation, and ten PSP cases each with the JavaScript dynarec and interpreter passed.

The first busy window of the 2× fight was almost unchanged at 74–75% of real time. The next went from 76% to about 79%. Larger generated regions cost extra compilation time on a cold restore. These results motivated profiling the code emitted at every clock boundary.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
