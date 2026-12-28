# Measure Type-0 cold dynarec region size

## Problem

The Type-0 disc 1 boss encounter still runs below the original speed during the first seconds after restoring slot 2 on a fresh CPU worker. The emulator spends about 800 ms building JavaScript regions and preparing linked WebAssembly blocks across the checkpoint. The CPU also spends about 210–235 ms in synchronous GE waits on a cold replay and 150–175 ms when warm. These intervals include host scheduling and can overlap activity on the graphics worker.

## Investigation

The comparison ran in Chrome at 4× with xBRZ. It used the restored slot 2 on separate workers and timed guest vblanks 35319–35575 from inside the CPU worker. It repeated each variant on a warm worker and retained the slot contents.

- The 128-instruction limit compiled about 5,950 regions and had a 5.53 s cold median across four runs. A cap of 64 compiled about 7,000 regions and had a 5.50 s cold median. The timed compilation work decreased by about 35 ms with the smaller cap.
- At 32 instructions, the two runs compiled about 9,150 regions. Compilation time decreased further, but the elapsed ranges overlapped and warm performance remained similar. A cap of 24 generated about 10,500 regions and made the warm runs slower.
- A cap of 48 was slower in both cold samples. A cap of 96 fell within the current run-to-run variation and a cap of 192 made cold compilation and elapsed time worse. The general limit stays at 128 because these measurements cover one game and the alternatives have no substantial, repeatable advantage in total elapsed time.
- In a separate comparison, batching linked WebAssembly blocks at 64 entries or 8 ms gave cold runs of 5.60–5.62 s. Batching at 32 entries or 2 ms gave 5.55–5.67 s. The existing limit of 128 entries or 32 ms gave 5.52–5.61 s in the same comparison. Warm measurements overlapped as well. The production batch size and timer stay in place.
- A browser-only trial used a precompiled JavaScript closure for the `JR` and `SYSCALL` pair. Only 16 of approximately 5,950 regions compiled in each cold replay matched that pair. The trial's cold range of 5.50–5.59 s overlapped the control. This optimization was discarded separately from the branch target correctness fix.

## First execution of a region

A second browser trial ran eligible regions with the interpreter on first use and compiled them through the ordinary dynarec when they were reused. A narrow variant accepted scalar regions with no internal branches ending in `JR`. A broader variant also accepted terminal jumps, calls and simple branches with safe delay slots. The trial reused the decoded instructions, restored the same checkpoint on two fresh workers per variant and timed the same vblank window at 4× with xBRZ.

| Variant | Cold elapsed | First 36 vblanks | Warm elapsed | Timed code preparation |
| --- | ---: | ---: | ---: | ---: |
| Existing dynarec | 5482–5494 ms | 1317–1329 ms | 4388–4423 ms | 795–798 ms |
| First-use interpretation for leaves | 5489–5528 ms | 1320–1331 ms | 4386–4389 ms | 786–788 ms |
| First-use interpretation for larger set | 5529–5546 ms | 1335–1338 ms | 4379–4448 ms | 793–798 ms |

The leaf variant deferred 585–586 compilations, and 239–244 of those regions later entered the ordinary dynarec. The broader variant deferred 750–754, and 292–293 later entered the dynarec. Neither trial improved elapsed time in this scene. The prototypes were discarded. Other games and checkpoint paths may have a different mix of eligible regions.

## asm.js validation

The dynarec already binds `state.gpr` to a local, and `CpuState` constructs a 32-element `Int32Array`. A length check in every emitted region would enforce an invariant already established at construction. The effects of such a guard on the optimizer were not benchmarked.

Node 25.8.0 with V8 14.1 executed a real emitted `ADDIU` and `JR` region with the current directive, with `"use asm"` on either side of `"use strict"`, and with `"use asm"` alone. All four executions produced the expected register value and return address. V8 rejected all three asm.js variants and its engine diagnostic reported no asm.js compilation. A separate valid typed-heap module compiled to Wasm on the same runtime. The generated region takes JavaScript objects and calls methods on them. Valid asm.js would require a typed heap and a module interface, which would duplicate parts of the existing Wasm backend. The generator stays unchanged. [asm.js specification](https://asmjs.org/spec/latest/), [V8 validation flag](https://chromium.googlesource.com/v8/v8/+/789b37d5db1f3b9877ba4afe00a8c95c390ca024/src/flags/flag-definitions.h)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
