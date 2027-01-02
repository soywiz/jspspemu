# Accept the entry phase in the PSP checkpoint timing test

## Problem

The full Wasm run on `cc977fac` failed `threads/scheduling/costs` because the first `checkpoint(NULL)` marker was `[x]` with a 10–25 µs sample. The reference had `[r]` with a 25–50 µs sample. The fixture measures five calls. The PSPLink helper prints the probe state left by the preceding checkpoint before it restarts the probe for the next measurement. All four following markers matched.

## Change and verification

Normalize the first marker of this one line along with the two previously accepted timing buckets. Preserve the four following markers and all other output. The regression case failed before the change and passed afterward. It also checks that a 50–100 µs result and a reschedule within the four following samples still fail comparison.

The actual PSP fixture passed in Deno with the Wasm backend, the interpreter, and the JavaScript dynarec. The updated test does not change guest scheduling.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
