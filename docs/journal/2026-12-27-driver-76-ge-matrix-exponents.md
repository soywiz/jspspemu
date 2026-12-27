# Measure operand exponent reuse in GE matrix products

## Problem

The Driver 76 street replay spends part of each frame combining projection, view and world matrices. The GE dot product aligns four products to a common bit weight, then truncates them before summing. The matrix path recalculated the same operand exponents for every output element, including the exponents reused in other rows and columns.

## Prototype

The trial extracted the left matrix exponents once and the right operand exponents once per column. The common product exponent fed the existing dot product arithmetic. When the output shared the left matrix backing buffer, the trial kept sequential operand reads because earlier writes can affect later columns.

## Verification

- The trial regression measured 61 bit reinterpretations in the original implementation and passed with the optimized implementation. It compared every output against the scalar GE dot product using values that include subnormals, signed zeros, infinities and NaNs.
- The trial passed the web build, 690 unit tests, 12 serving tests and nine PSP geometry and GE integration cases. The first sandboxed run could neither bind the temporary serving port nor obtain a Deno WebGPU adapter. Both suites passed with local access enabled.
- The isolated Chrome benchmark ran 40,000 matrix updates per sample. The final prototype took 23–27 ms alongside controls at 40–42 ms. The initial prototype reached 48.8–48.9 FPS from Driver 76 slot 4 at 4× with xBRZ, alongside controls at 47.8–48.3 FPS.
- The initial gain did not hold in two comparisons of the final code. The shorter driving samples gave 46.0 and 47.2 FPS with the prototype against 46.9 and 47.4 FPS in the controls. The 8.5-second samples gave 43.6 and 45.8 FPS with the prototype against 47.6 and 46.4 FPS in the controls. The guest-clock results followed the same pattern. The trial code and test were retired. Driver 76 remains in `5. slow`.

## Investigation notes

- An earlier 4× replay with texture upscaling disabled reached 50.8–51.2 FPS against 48.4–49.7 FPS with xBRZ. The difference explains part of the overhead in the reported configuration. Driver 76 still ran below its approximately 60 images per guest second with either setting.
- The saved street checkpoint is keyed to the JavaScript CPU backend. The experimental Wasm backend did not expose the checkpoint. Those launches could not supply a matched backend comparison.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
