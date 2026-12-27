# Read VFPU operands directly from registers

## Investigation

Resistance: Retribution (UCES01184) still runs below full speed at the first firefight in Rotterdam. The warm CPU worker profile attributed 188 ms of capped sample time to scratch operand reads during a 3.6-second recording. Scalar VMIN, VMAX and VCMP dominated the comparison calls. The game used both clear prefixes and prefixed arithmetic with constants, swizzles and write masks. Compilation ranked higher immediately after boot, so it was measured separately from warm play.

## Change

Read source register bits into four local lanes and apply the existing prefix transform directly to those values. This removes the intermediate array copy for register sources and keeps the original lane snapshots for transforms that operate in place. Fast scalar VMIN and VMAX select the original bits, including NaNs and signed values, without vector scratch lookups. Fast scalar VCMP reads both registers directly and shares the condition write with the vector path. The shared write preserves inactive lane bits and the one-instruction control-read delay.

## Verification

- The previous implementation fails the direct-register assertions. The updated build passes 677 unit tests and the 33 PSP VFPU cases on each of the interpreter, JavaScript and Wasm backends. Coverage includes aliasing, short swizzles, destination masks, denormals, NaNs, and the condition-code read hazard.
- Replayed slot 4 in isolated Chrome at 4× with xBRZ texture filtering and presentation effects off. Restored the same save for each run and replayed the same trigger sequence. The first five-second window after launch changed from 19.8 to 20.6 FPS. The two warm windows measured 27.5 and 26.1 FPS before, and 27.3 and 28.1 FPS after. The warm means were 26.8 and 27.7 FPS, or 45.2 and 46.8 percent guest speed. The small sample supports a modest gain in this scene.
- The prefix change on its own reduced sampled scratch-read time but did not show a clear improvement in presented FPS. Scalar comparisons were included after counting their call sites in the same scene.
- Resistance stays in the slow group. The result covers the first firefight and leaves the rest of the campaign and full-speed rendering to verify.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
