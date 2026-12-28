# Compare a shorter path for first-bank VRAM word loads

## Investigation

The Spider-Man 3 combat trace recorded more than four million scalar VRAM loads. The existing `FastMemory.lw` handles MMIO and then uses the common address path for VRAM reads. Two prototypes aligned the first-bank word address once and used the live page ownership check before reading backing memory. One applied the shortcut only to signed word loads and the other also applied it to unsigned word loads. Both retained the existing MMIO order, mirror translation, and pending-write fallback.

## Verification

Six alternating Chromium launches at 4× and xBRZ replayed the same combat window twice each. Two first loads submitted 375 lists and presented 155 images instead of the reference 378 and 156. The ten remaining windows matched the reference counts and final image.

| Word load path | First-load median | Second-load median |
| --- | ---: | ---: |
| Existing common address path | 2,744 ms | 2,545 ms |
| Signed first-bank shortcut | 2,843 ms | 2,547 ms |
| Signed and unsigned first-bank shortcuts | 2,812 ms | 2,522 ms |

The control and signed-shortcut first-load rows each have one matched window. The signed and unsigned prototype lowered the second-load median by 24 ms across samples that varied by 95 ms. It increased the matched first-load median by 68 ms. The existing address path remains in use.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
