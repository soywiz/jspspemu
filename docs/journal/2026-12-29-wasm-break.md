# Deliver Allegrex BREAK from compiled Wasm

## Problem

The Wasm backend stopped before BREAK and let the interpreter deliver the exception. An integer branch-likely instruction could stay compiled on the annulled path, but the taken path still had to restart at the branch.

## Change

Record the faulting PC and delay-slot flag in the existing Wasm handoff. Deliver the exception after publishing the block's registers. Keep linking through an annulled integer branch-likely delay slot. The existing BREAK handling sets the guest exception state and selects the handler. Earlier instructions are charged before the handoff, and the BREAK cycle is charged after the handler has been entered.

## Verification

- Both BREAK regressions failed before the change. All 147 targeted Wasm and exception-handler cases passed after it. They cover normal and taken delay-slot exceptions, timing on a yield without a guest handler, the linked annulled path, and the register state seen by the guest handler.
- The production build, 1,284 unit cases, and 12 serving checks passed. ERET, LL/SC, MFIC, and interrupt dispatch passed with both Wasm and the interpreter.
- The representative emitter audit now accepts 251 of 258 instructions and 223 delay-slot forms. The remaining ordinary opcodes concern debug, privileged execution or Media Engine state.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
