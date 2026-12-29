# Retire delayed integer VFPU condition writes in Wasm

## Problem and change

An `MTVC` from an integer register to the VFPU condition register still terminated compilation before the instruction. A write in a jump delay slot could also exclude the jump from Wasm.

The compiled block now retires the write and stops dispatch at the next guest PC. It publishes any preceding compare before invoking the existing condition-register write with the original instruction PC. The CPU's existing short hazard path handles instructions for which a following branch can still see the previous condition. Ordinary control writes, vector writes to CC and blocks that do not write CC from an integer register keep their existing dispatch behavior.

## Verification

- The new regression failed before the change because compiled execution stopped at `MTVC`. It now reaches the following branch, both after a compare and when the write is in a return delay slot. It verifies both transitions of the condition bit and that an immediate branch sees the previous value.
- The web build passed. The unit suite passed 1,267 tests, and all 12 serving tests passed. The PSP hardware fixtures `prefix_ctrl`, `vbranch_hazard`, `vbranch`, `undefined` and `delayslot/branch` passed with explicit Wasm and with the interpreter.
- Chromium replayed Spider-Man 3 combat at 4× and xBRZ once after opening the game and twice after reloading the same snapshot. All three windows matched the reference fingerprint and the 126 timed presentations and 378 successful enqueues, with zero generated JavaScript regions and no errors. The full integration suite was running concurrently. These browser runs verified execution and output.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
