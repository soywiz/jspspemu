# Compile COP0 exception returns in Wasm

## Problem

An exception handler could execute in Wasm up to ERET, then switch to the interpreter to return. ERET can change the next instruction, clear the LL reservation, and reset pending CPU hazards.

## Change

Count ERET in its Wasm block and stop dispatch once it executes. The dispatcher publishes the completed register state and invokes the shared COP0 exception return. A branch-likely instruction writes the handoff only if its delay slot executes. The previous syscall handoff uses the same storage.

## Verification

- The new regression failed before the change because the block ended before ERET and could run with one cycle. All 143 Wasm unit cases now pass. The regression checks EPC and ErrorEPC selection, EXL and ERL clearing, the absence of sequential execution, the LL reservation, and taken and annulled delay slots.
- The production build and four PSP hardware fixtures passed with both Wasm and the interpreter: ERET, LL/SC, MFIC, and interrupt dispatch.
- The representative emitter audit now accepts 250 of 258 instructions and 222 delay-slot forms. The ordinary ERET paths match the PSP fixture. Delay-slot testing verifies consistency with the emulator's interpreter semantics.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
