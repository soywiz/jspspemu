# Invalidate rewritten Allegrex instruction lines in Bloodlines

## Problem

The first controllable scene in Acre in Assassin's Creed: Bloodlines (Europe, ULES01367) had slivers cutting across the bridge, with gaps through the boards. The defect appeared when entering the mission from the tutorial choice. Restoring a state already on the bridge could hide it.

## Investigation

- Native resolution and precise blending retained the damage. Suppressing the suspect draws removed both the spikes and parts of the bridge. The bad vertex data was already in main RAM before the GE read it.
- Changing CPU precision seemed to help because that experiment also cleared generated code. Clearing just the instruction cache restored the planks with fast arithmetic unchanged.
- Comparing generated words to RAM found zero mismatches at the tutorial choice and four stale regions on entering Acre, starting at `0x08aef480`, `0x08aef4e4`, `0x08aef580` and `0x08aef5c4`. For example, a byte load had changed to a halfword load. The guest issued 768 CACHE operations of type 8 in 530 ms for these lines. We ignored that operation.
- PPSSPP `cde820c` (`Core/MIPS/Interpreter.cpp`, `Int_Cache`) and Jpcsp `00ac4d6` (`Allegrex/Instructions.java`, `ICACHE_HIT_INVALIDATE`) handle instruction cache hit invalidation. The existing `cpu/icache/icache` fixture also exercises code replacement through a kernel call.
- Routing each 64-byte line through the existing global range search redrew the bridge but cost about 606 ms for 2,880 calls over 2.01 s. The bounded search took 25.6 ms for 2,745 calls over 2.04 s in a separate sample at the same camera. These are instrumented costs for invalidation alone.

## Change

`src/core/cpu/cpu_core.ts` aligns the effective address of CACHE 0x08 to a physical 64-byte line. The 128-instruction region limit bounds the search for earlier entries with overlapping code, including delay slots. The cache drops affected loops and invalidates each overlapping JS wrapper and its linked Wasm entries.

`src/core/cpu/cpu_wasm_blocks.ts` uses pending block identity to reject late compilations even if the same PC has already been reused. Direct links stay within one owner. Before instantiation writes the shared table, a partially stale batch rebuilds just the surviving blocks. The first retry appended the function ending twice, silently disabling the worker accelerator. Retaining the original unlinked body fixed that failure.

## Verification

- New JS and shared worker tests failed on the old implementation with register 1 still 3 instead of 9 and the old linked code still executable. The in-flight replacement test also caught the double ending on the first revision. All three pass now.
- Built the player. All 493 unit and two server tests passed. The same 47 PSP cases passed on the default dynarec, interpreter and Wasm runs, including cache operations, branch delays, loads and stores, and VFPU.
- Isolated Chrome, 4× WebGPU, default fast CPU and GE workers. Loaded slot 2 at the tutorial prompt and skipped it. Zero stale regions among 10,794 compiled, with linked blocks enabled. Measured 153 presentations in 5.101 s idle and 122 in 4.101 s running across the bridge. All 276 channel 4 audio packets in a 1.6 s sample after moving had signal.
- Saved slot 3. Started again from the disc with no profiling hooks, saw the installed cache and normal save read back from Memory Stick, and entered the mission via New Session. The bridge was intact. Loaded slot 3, crossed the planks, climbed the wall and fought the first guard with the HUD still showing 30 FPS.

## Scope and risks

Moved this local disc to `perfect` based on the opening video, install, saves, mission and first fight. Later levels are untested. Invalidation takes effect on redispatch. Code that modifies its own currently executing sequence before the next dispatch could still differ from hardware. Repeated changes to one pending batch can cost extra compilation work.

## Screenshots

Start a new session, decline the tutorial and leave the camera still at the first bridge in Acre. Both captures use 4× and the default worker settings. The after capture starts from slot 2 at the tutorial choice. The idle pose differs slightly. The floorboards and the far wall are visible again.

![Before, the first bridge in Acre at 4× in Bloodlines](./images/2026-12-21-bloodlines-instruction-cache/before.png)

![After, the first bridge in Acre at 4× in Bloodlines](./images/2026-12-21-bloodlines-instruction-cache/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
