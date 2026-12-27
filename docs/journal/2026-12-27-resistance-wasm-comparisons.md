# Keep VFPU selections and constants in WebAssembly

## Investigation

The Resistance: Retribution CPU profile still showed calls into JavaScript for minimum and maximum selections, conditional moves, constant loads, and matrix products. One experiment emitted matrix products and homogeneous transforms in WebAssembly with local operands and checked sums. The unit regression passed, but two reversed-order replays at 4× changed the warm mean from 29.2 to 28.5 FPS. That emitter was discarded.

## Change

Linked WebAssembly blocks now handle VMIN, VMAX, VCST, VCMOVT and VCMOVF directly on the fast path. Minimum and maximum compare ordered integer keys and select the original bits. Both signs of zero and denormals compare equal, and the target wins ties. Known swizzles, constants and unsaturated destination masks are folded into selections. Conditional moves use the current comparison bits and preserve aliased inputs by staging lane results before writes. Inherited prefixes and saturation use the existing helpers.

## Verification

- Both worker-block regressions fail on the previous emitter and pass on the new one. They exercise NaN payloads, signed zero, denormal ties, overlap, destination masks, instruction budgets, and conditional moves following a compare and in a return delay slot.
- The production build and `npm test -- --wasm` with all 33 VFPU fixtures passed, along with 680 unit tests and 12 serving tests.
- Two Chrome comparisons used the same slot 4 firefight, trigger tape, 4× render scale and xBRZ textures. Presentation effects were disabled. The second comparison reversed build order. The previous warm runs measured 31.5, 30.5, 28.7 and 29.6 FPS. The new runs measured 31.0, 31.3, 30.7 and 31.7 FPS. Warm means were 30.1 and 31.2 FPS, corresponding to 50.5 and 52.3 percent of original speed. The game still belongs in the slow group.
- A separate instrumented replay counted JavaScript helper calls over exactly 120 PSP vblanks. VMIN and VMAX calls fell from 3,247,711 to 1,503,313. VCST calls fell from 208,400 to 106, and conditional move calls fell from 705,330 to 512,401. These counters were collected separately from the FPS measurements.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
