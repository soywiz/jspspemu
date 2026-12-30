# Keep scalar RAM calculations in Wasm locals

## Investigation

Instrumented each compiled Wasm block with an entry counter in a scratch build of the game player. In a warmed 360-vblank Attica combat replay in headless WebKit, 21,699 blocks ran. The busiest block mixed scalar `LWC1`, `MUL.S` and `ADD.S` instructions and accounted for 2.64% of the guest instruction count estimated from block entries. Its continuation accounted for a further 1.49%. Eligible scalar sequences account for about 11.5% of the nominal guest instruction count before testing the runtime address and FPU-mode guards. An earlier trial that only grouped adjacent arithmetic operations left the game rate within the control spread.

## Change

Group straight-line `LWC1`, `SWC1`, and scalar arithmetic when a single guard can prove fast FPU mode and ordinary RAM for up to two stable pointers. Keep calculated register bits in Wasm integer locals and publish the dirty FPRs at the end of the run. Memory stores retain guest order. The regular instruction emitter handles every instruction in the fallback branch, including directed rounding and non-RAM accesses. The new locals are reserved only for blocks containing a sufficiently long scalar sequence. Cache-observed fetches use the existing path.

## Verification

- The regression failed before the change because the emitted block lacked the scalar register locals. It now matches guest registers, raw memory results and cycle counts across the fast path, directed rounding and scratchpad fallback. The expected fast-mode comparison applies the established Wasm exception-flag policy. All 169 focused Wasm unit tests and the web build passed.
- All 1,547 unit tests and 14 local server and player tests passed. Nine PSP load/store, FPU, branch-delay and VFPU cases passed on both Wasm and the interpreter using a fresh isolated fixture build.
- In a synthetic arithmetic loop in a headless WebKit worker, sharing the RAM and FPU-mode check alone took 54.78–55.96 ms. With the final emitter, two control launches took 84.50–84.86 ms and the fast path took 20.82–21.02 ms. Each launch measured a median of five warm samples. Registers, memory results and directed-mode fallback results matched.
- In the production 1× Attica comparison, the two controls reached 58.13 and 58.82 FPS warm. The optimized runs reached 57.83 and 58.65 FPS. Their warm p95 guest vblank intervals were 18.60–18.68 ms, compared with 18.92–19.14 ms in the controls. FSR, FXAA and frame generation were disabled. All runs reported zero Wasm failures or JavaScript dynarec compilations. The measured improvement in the isolated loop leaves sustained 60 FPS in the combat scene open.
- In a separate alternating series of fresh 240-vblank launches, the longest guest vblank intervals were 329.80–346.60 ms in the controls and 335.14–344.46 ms with the optimization. The initial hitch remains visible in both builds.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
