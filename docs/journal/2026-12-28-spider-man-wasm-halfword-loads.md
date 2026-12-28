# Group consecutive halfword loads in the worker dynarec

## Problem

Spider-Man 3 combat remained below the original speed at 4× with xBRZ. A directed worker profile showed frequent transitions from linked Wasm blocks to JavaScript. The same code sites repeatedly loaded three adjacent halfwords from VRAM. A separate sampled trace found over 250,000 interrupt resume calls with fewer than ten positive scheduling decisions per replay. Both traces perturbed the game and served to identify hot paths.

## Change

The JavaScript dynarec's linked Wasm emitter groups three or four adjacent `lh` or `lhu` instructions of the same kind and base register. Coherent RAM needs one range check. VRAM and other bus addresses use one host call, with each original address still read through `Memory.lh` or `Memory.lhu` in guest order. The emitter ends the run when an instruction replaces the base register. Each load still accounts for one instruction, including a read into register zero. The interpreter and the experimental Wasm backend use their existing paths.

## Investigation

Two prototype comparisons used the same slot 1 combat replay at 4× in Chrome with the CPU and GE in separate workers. Timing covered guest vblanks 8818–8944. Matched windows had 378 GE enqueues, 156 presentations including the lead-in, and matching final image bytes.

| Repeat variant | Matched first load median | Matched reload median |
| --- | ---: | ---: |
| Control | 2,761 ms (3) | 2,414 ms (4) |
| Halfwords | 2,625 ms (3) | 2,386 ms (3) |
| Words | 2,644 ms (1) | 2,500 ms (1) |
| Both | 2,656 ms (2) | 2,374 ms (2) |

The first prototype comparison also favored halfwords on first load, with only one matched sample per build. The word-only prototype had no matched windows in that comparison and the reload regressed in the repeat. Combining both gave mixed reload results. The halfword-only change has the stronger first-load result and uses a smaller emitter and host path.

## Verification

- The signed and unsigned regression cases each observed zero grouped bus calls before the change. They now observe one per VRAM run with all three original bus addresses in order. Aliased RAM uses direct loads. Both cases verify misaligned input rounding, register-zero loads, register results after replacing the base, and the guest cycle count.
- The web build, 1,066 unit cases and 12 server cases passed. JavaScript dynarec, interpreter, and experimental Wasm each passed the nine selected cache, memory, FPU, VFPU, and GE integration cases.
- The first comparison of the final code on `9635d115` produced a different replay workload in all 16 windows, including every control window. Repeating against `3846fb33` with a byte-identical control worker recovered five matched windows out of twelve. The matched first-load times were 2,893 ms for the control and 2,761 ms for the final code, with one sample each. The matched reload medians were 2,547 ms across two control samples and 2,550 ms for one candidate sample. The final result is consistent with the prototype first-load benefit, with limited matched samples and no demonstrated reload gain. Spider-Man 3 remains in the slow group. The equivalent 126 guest vblanks take about 2,102 ms at the original rate.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
