# Measure sustained combat in Attica

## Prompts

> entonces el tiempo se está yendo en ejecutar cpu? has mirado las funciones generadas a ver si hay formas de mejorarlas? es overhead de function calling o similar? caché de funciones recientes o similar serviría? o hacer register allocation, o optimizar instrucciones generadas de fpu/vfpu? o es otra fcodsa lo uqe esstá produciendo que no vaya al 100%?

## Investigation

In the earlier instrumented build, the main guest thread used 816 ms in one wall second, including about 14 ms generating regions. Inspection of the generated functions showed a loop split between 0x089c4408 and 0x089c4490 and repeated floating-point loads and multiplies at 0x088130c0. The changes to [loop exits](2026-12-19-dynarec-linked-exits.md), [register views](2026-12-19-dynarec-register-views.md), [scalar arithmetic](2026-12-19-fast-scalar-arithmetic.md) and [dispatch](2026-12-19-dynarec-direct-dispatch.md) reduce work on repeated execution.

One last experiment omitted unused floating-point register views in small functions. Attacking immediately after a cold restore reached 72.2% in the first six seconds compared with 70.0% with the published build. The warm attack windows overlapped. Kept the uniform function prologue because this small difference in one cold run did not justify scanning generated code.

## Verification

Loaded the first Attica fight from slot 2 at 2× with the JavaScript dynarec, Fast settings and separate CPU and GE workers. Sampled emulated microseconds and frame count once a second in a local build of 1a35fe0. Video capture and per-call profiling were disabled for timing.

- A cold run with immediate input reached 70.0%, then 97.5% in the first two six-second intervals. The next four intervals reached 99.1–100.1%.
- Reloaded the fight in the same session and repeated forward movement, light and heavy attacks and right movement nine times. Over the first 44 measured seconds the game averaged 99.4% of wall time and 24.38 FPS. Excluding the first six seconds yielded 99.8% and 24.74 FPS.
- The [separate visual check](2026-12-19-dynarec-direct-dispatch.md) found no reversed surfaces or fallback to RAM. Other fights and first encounters with new code can still run slower. These timings describe the tested area and machine.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
