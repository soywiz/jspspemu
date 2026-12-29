# Keep VFPU rotations inside Wasm

## Change

The [earlier Spider-Man 3 trace](2026-12-28-spider-man-wasm-rotation-dot.md) found frequent VROT instructions. The compiler could continue in the same Wasm block, but each rotation called the JavaScript VFPU helper. Emit the lane selection in Wasm and reuse the exact WebAssembly sine and cosine tables. An overlapping destination supplies the cosine with the appropriate sine or zero result before any destination registers change. Inherited prefixes keep the existing helper path. PPSSPP models the same overlapping source behavior and exempts the cosine lane from the destination prefix. [PPSSPP VROT](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1591)

## Verification

- Both new regressions failed on the old host calls. They now compare every result register and prefix bit in shared and headless Wasm against the interpreter across all 32 immediates, four vector lengths, aliased and distinct sources, and prefixed and unprefixed inputs. Inputs include signed zero, a subnormal, NaN and infinity. Each rotation executes in a return delay slot.
- The production build passed, along with 1,248 unit tests and 12 serving tests. Six PSP hardware captures passed in both Wasm and the interpreter, including VROT, exact arithmetic, signed zero, generated NaNs and prefix handling.
- For 500,000 warmed rotations in a Node guest loop, the median fell from 56.2 to 6.9 ms with a distinct source and from 56.2 to 11.1 ms with an aliased source. The two builds produced the same register values.
- A Chromium comparison replayed Spider-Man 3 slot 1 at 4× with xBRZ and turbo, timing guest vblanks 8818–8944. All eight replays had 378 GE enqueues, 126 timed presentations, matching final canvas fingerprints and zero generated JavaScript regions. Calls to the host rotation helper including lead-in fell from 63,889 to one per replay. Cold timed windows took 2.715–2.736 s before and 2.698–2.707 s after. Warm windows took 2.567–2.610 s before and 2.572–2.581 s after. The warm ranges overlap, so the encounter remains in the slow category.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
