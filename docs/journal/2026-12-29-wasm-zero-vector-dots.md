# Keep VFPU dots with zero products in Wasm

## Problem

After moving the scalar conversions and `VIDT` into Wasm, the Spider-Man 3 combat checkpoint still made about 289,550 calls to the VFPU dot helper over 126 guest vblanks. In two instrumented replays, 2,132 of 2,262 sampled calls in each replay had only zero products after the PSP input flush. The remaining samples had normal sums with an active prefix. [Earlier dot and rotation work](2026-12-28-spider-man-wasm-rotation-dot.md)

## Change

When a compiled dot yields zero, check whether any term contributed a nonzero product after flushing subnormal inputs. If no term contributed, store positive zero directly. A zero from cancellation, a tiny nonzero sum or a nonfinite result still uses the PSP arithmetic helper. The check runs after the original normal-result test. It includes terms introduced by known prefix selectors outside the source width, and treats the final term of an unprefixed homogeneous dot as an addend.

## Verification

- The new regression previously reached the helper for a zero result. Regular, prefixed and homogeneous dots now return positive zero inside Wasm for zero terms, signed zeros and subnormal inputs. The cases with zero times infinity still use the helper and preserve the PSP NaN bits. The existing regressions continue to check overlapped registers, cancellation and exceptional inputs.
- The production build, 1,254 unit tests and 12 serving tests passed. Eight VFPU hardware fixtures passed with both Wasm and the interpreter.
- Warmed Node medians for five samples of 500,000 guest loop iterations were 34.81 to 3.83 ms for a zero `VDOT.Q`, 51.87 to 3.48 ms for a zero `VDOT.T` with two prefixes and 2.98 to 3.13 ms for a normal `VDOT.Q`. Output bits matched in each pair.
- Chrome alternated the control and candidate on the same combat checkpoint at 4× with xBRZ textures and turbo. Fourteen windows matched all 378 GE enqueues, 126 timed presentations and the final canvas fingerprint. One control window and one candidate window stopped with fewer presentations and were excluded. On matching traced windows, `VDOT` transfers fell from 287,504 to 16,632. The candidate also skipped 2,016 homogeneous-dot transfers and about 150,800 target-prefix transfers. Warm runs took 2.51–2.66 s on the control and 2.48–2.76 s on the candidate. No matched vblank interval exceeded 33.4 ms. The windows still take longer than the 2.10 s guest duration.
- A second alternating run measured the wall time inside synchronous GE enqueues with the transfer census off. All 12 windows reached the expected counts, and 11 matched the final canvas fingerprint. The differing window was on the control. Matching warm runs took 2.53–2.62 s on the control and 2.51–2.56 s on the candidate. Across matching cold and warm runs, the 378 enqueues took 0.47–0.50 s on both builds. This measures time inside the CPU-side call, including synchronization overhead, and does not isolate work performed by the GE.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
