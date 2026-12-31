# Reuse emitted Wasm memory instruction sequences

## Investigation

The 4× MediEvil Crypt replay still had a first frame around 160 ms in headless WebKit. It reached about 59 FPS on a second restore in the same process. A headless Node profile of the same 244 captured compiler requests ranked block emission, scalar memory access emission, and module packing highest. Each scalar memory instruction assembled its RAM guard, bus fallback and value register operations again. SIMD loads and stores also rebuilt their byte sequences for existing VFPU register layouts.

## Change

Keep scalar memory emission templates per emitter and reuse them after emitting the guest base and displacement. The key distinguishes GPRs, FPRs, access opcodes, and compact stores from inline stores. Left and right word merges keep their existing separate implementation. Reuse the SIMD byte sequences associated with each VFPU register layout. These sequences depend on the layout and the emitter's scratch offsets.

An initial variant cached only scalar templates in a map. Its first WebKit emission pass took 148–151 ms against 148–152 ms for its control. The indexed scalar templates and SIMD reuse gave a larger reduction. The audited candidate produced exactly the same 244 validated modules, table entries and bytes as the baseline, both for coherent shared memory with SIMD and for the memory bus with observed fetches. The shared-memory requests emitted 6,016,268 bytes. The memory-bus requests emitted 3,755,766 bytes.

## Compiler replay

Three alternating fresh headless WebKit workers per build replayed all 244 requests. The same trace supplies code and entry points to both builds.

| Fixed input | Prior compiler | New compiler |
| --- | ---: | ---: |
| First emission-only pass | 149–152 ms | 140–147 ms |
| Median subsequent emission-only pass | 111 ms | 100 ms |
| First pass with WebAssembly compilation | 190–194 ms | 183–186 ms |

## Browser replay

Each replay loaded the same local game checkpoint at guest vblank 44,900 and advanced 140 vblanks with the same analog inputs. Tests used Wasm and its compiler worker, 4× WebGPU, DPR 2, native textures and a dedicated GE worker. Every replay drew 138 frames and reported zero JavaScript dynarec compilations and zero Wasm failures.

| Browser and run | Longest control interval | Longest interval with change | Repeat FPS, control / change |
| --- | ---: | ---: | ---: |
| WebKit, three pairs | 153–155 ms | 151–156 ms | 58.97–59.04 / 58.96 |
| Chromium, one pair | 156 ms | 143 ms | 59.09 / 59.09 |

All four warm game crops matched pixel for pixel. Cold captures varied between launches, including comparisons between unchanged WebKit controls. The emitted-code comparison is independent of that timing variance. The WebKit first-frame measurements still overlap despite the reduction in compiler time. Installed Safari and sustained gameplay away from the test route remain unverified.

A separate instrumented pair counted 711,333 and 715,492 interpreted instructions before the first guest vblank. Over 99% of sampled interpreted instructions over the replay began in pending Wasm regions. No GPU draw transfer started before that vblank in either trace. Logging increased the longest first interval to 203 and 196 ms. The longest individual compiler response was 10.3 and 10.2 ms, respectively. Those responses overlapped guest execution.

An isolated experiment to share the runtime guard for word loads reduced the captured Wasm bytes by 2.3%. In two turbo replays per build, warm MediEvil reached 84.25–85.21 FPS with the guard and 82.89–83.56 FPS in the control. Warm Juiced 2 reached 46.30–47.08 FPS with the guard and 47.04–48.45 FPS in the control. Cold peaks overlapped in both games. This follow-up stays experimental.

## Verification

The compact-store test now compiles a compact store and an inline loop store through the same compiler, then recompiles the compact store. It checks that the inline form retains its original bytes and that neither form replaces the other. A control that used the same cache key for both forms failed this assertion. The production compiler passed all 182 focused Wasm unit tests. The web build, 1,781 full unit tests, 14 isolated server tests and eight selected PSP fixtures with both Wasm and the interpreter passed.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
