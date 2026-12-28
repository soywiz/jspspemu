# Measure scalar VRSQ inside the Wasm worker

## Investigation

The [first reciprocal-square-root prototype](2026-12-28-spider-man-wasm-vector-saturation.md) produced a different image after reloading the Spider-Man 3 combat save. The worker trace found that the restore zeroed the coefficient table. After [limiting the restore to saved guest bytes](2026-12-28-worker-savestate-wasm-padding.md), two 126-vblank replays each matched the JS helper for all 366,018 native results and ended with the baseline's image.

## Prototypes

The first prototype computed scalar `VRSQ` with positive normal inputs and clear prefixes using the existing VFPU coefficient table and the JS helper's fixed-point rounding steps. It kept the table in the Wasm padding beside the register scratch and routed other operands and prefixes to the JS helper. The second prototype kept the calculation in JS and moved the float reinterpretation into the two cases that needed it. PPSSPP also dispatches `VRSQ` through a VFPU-specific math helper. [PPSSPP VRSQ dispatch](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L663)

## Verification

- The native prototype passed 56 focused block tests, including exact result bits across exponent and table boundaries, aliases, a delay slot, exceptions and inherited prefixes. The added test failed on the original backend at the assertion that normal operands avoid the helper.
- The first six-launch Chromium comparison used 4×, xBRZ, the JavaScript backend and the same combat input. The first-load median fell from 2,879 to 2,859 ms, and the second-load median fell from 2,610 to 2,584 ms. With launch order reversed and the production bundle, the first-load median increased from 2,903 to 2,926 ms and the second-load median increased from 2,589 to 2,604 ms.
- Moving the JS float reinterpretation increased the second-load median from 2,611 to 2,662 ms. All 36 timed windows across the three comparisons matched 378 enqueues, 156 presentations and the final captured pixels. Neither prototype gave a reproducible gain. The production emitter retains the original helper, and the separately verified savestate correction is still in place.
- The final web build, 1,011 unit tests, 12 serving tests and seven selected PSP memory, VFPU and GE fixtures passed with the savestate fix.

## Follow-up trace

The same replay recorded 4,214,380 scalar loads and 2,112,236 scalar stores through the Wasm worker's VRAM imports. Nine store instructions accounted for about 1.88 million of the stores. Their addresses advanced by 16 bytes for each output record. The trace matched the baseline's enqueues, presentations and final captured pixels.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
