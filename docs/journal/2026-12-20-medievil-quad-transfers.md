# Transfer VFPU registers directly in linked worker blocks

## Problem

The CPU still called JavaScript about 1.88 million times per second for LV.Q and 1.00 million times for SV.Q in Dan's Crypt. MFV and MTV added another 1.54 million calls per second. Asking the GE to acknowledge stalls earlier had [only moved most of the wait](2026-12-20-medievil-depth-wait.md).

## Change

The fast worker shares a temporary copy of the 128 VFPU lanes with its existing arithmetic helpers during a linked run. The temporary area is outside the saved PSP bytes. Restore the original views even if the memory bus raises an exception. Emit integer loads and stores for scalar and quad transfers in aligned physical RAM and for MFV and MTV. Keep aliases, unaligned addresses and VRAM on the existing bus. Accurate mode and the emulated data cache still bypass these blocks.

Checked pending prefix masks and integer transfers in PPSSPP's `InterpreterVFPU.cpp` (cde820ca, `WriteLoadedVector`, `Int_Mftv`) and transposed addressing in Jpcsp's `VfpuState.java` (00ac4d6d, `doLVQ`).

## Experiments and verification

- At 2× from isolated slot 4, guest seconds 648–658 averaged 29.41 FPS on `6417d7f1`. A temporary inline JavaScript RAM path inside the imported handler reached 29.79 FPS. Emitting the transfers in Wasm reached 30.94 in the prototype and 30.97 FPS (51.66% speed) in the final build. Seconds 641–647 improved from 28.90 to 29.98 FPS.
- One comparison produced different hashes at every checkpoint. The benchmark name selected native PSP resolution (480 pixels wide). After checking the width and rerunning at 960, all 14 sampled presentations from 3 through 600 matched the baseline. No performance numbers above use the 480-wide run.
- Before the change the regression counted an extra bus call for aligned RAM. It covers negative offsets, row layout, a NaN payload, signed zero, a masked prefix, a store in a delay slot, aliases, VRAM and view restoration after a failed store. Build, 334 unit tests and 41 PSP CPU/FPU/VFPU cases passed under the default, interpreter and Wasm runs.
- The ordinary build resumed slot 4, crossed the doorway and responded to input. Slot 5 resumed a moving cutscene at 30 FPS. The game remains in the slow folder. A real depth read still waits for drawing, and copying the VFPU lanes at the worker boundary may cost more in short scalar runs.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
