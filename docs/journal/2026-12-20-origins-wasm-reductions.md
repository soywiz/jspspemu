# Keep VFAD and directed float conversions in linked worker blocks

## Finding

The Silent Hill Origins CPU profile repeatedly left a Wasm chain at 0x089719c0. The next guest instructions included three VFAD reductions and a VF2ID conversion. The worker had handlers for VAVG, VF2IN and VF2IZ and lacked the other operations in those families. The JavaScript fallback worked but forced a return through the dispatcher.

## Change and checks

Use the existing VFPU implementation for VFAD and the two directed rounding modes in the worker's vector table. The test in `test/cpu/cpu_wasmTest.ts` reduces four floats to −1.25, scales by two and expects −3 and −2 for downward and upward rounding. The first test draft accidentally encoded a triple instead of a quad. After correcting that operand, the old dispatcher returned false for the complete block. The new one reaches RA and agrees with the JavaScript register snapshot.

The build, 440 unit tests, server check and 33 VFPU PSP cases per backend passed. The checks included `npm test -- --wasm` and `npm run test_interpreted` with the VFPU filter. This confirms block coverage. No frame-rate change is attributed to it because the player moved to a different area in the visible Chrome session before this build.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
