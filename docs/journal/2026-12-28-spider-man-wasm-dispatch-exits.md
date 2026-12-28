# Measure Wasm exit paths in Spider-Man 3 combat

## Investigation

After the [resolution comparison](2026-12-28-spider-man-combat-render-scale.md), a CPU trace replayed vblanks 8818–8944 at 4× and xBRZ. The instrumented reload attempted 1,421,288 Wasm dispatches and executed guest instructions in 794,779. About 592,000 attempts had no compiled block at the requested PC. Roughly 534,000 of those misses were at the two `jr ra` and `syscall` stubs for interrupt suspend and resume. Nearly all were preceded immediately by a return from Wasm to the same stub. The trace matched the reference image, 378 enqueues, and 156 presentations.

About 791,000 of the successful dispatches used the full 2,048-cycle input budget, although 264,293 dispatched for five to eight guest cycles before exiting. Only 147 attempts found an already elapsed timer deadline. The counters distinguish short execution from a small budget imposed by a pending timer.

A second trace attributed about 260,400 dispatches of at most eight cycles to two entry addresses. The short-dispatch exits were dominated by one interrupt syscall stub, which appeared about 263,400 times. Both windows matched the reference workload and image. That concentration motivated a separate test of leaving short blocks with a statically recognized syscall successor in the JavaScript dynarec.

## Verification

One prototype queried the successor table entry after Wasm returned so the executor could enter a JavaScript-only stub directly. A second kept the signed remaining budget from Wasm and used it to detect a table miss. A third also removed the redundant null check on the first Wasm call, whose table entry the executor had already confirmed.

| Dispatch path | First-load median | Reload median |
| --- | ---: | ---: |
| Current path | 2,840 ms | 2,563 ms |
| Check the successor in JavaScript | 2,836 ms | 2,551 ms |
| Use the Wasm exit status | 2,833 ms | 2,617 ms |
| Use the exit status and skip the first null check | 2,856 ms | 2,587 ms |

Two windows with fewer enqueues or presentations were excluded. The other 14 windows matched the reference. The small gain from querying the successor was within the observed timing variation. The other two paths had higher reload medians.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
