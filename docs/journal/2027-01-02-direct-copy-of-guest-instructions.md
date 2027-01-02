# Copy decoded guest instructions directly into the Wasm snapshot

## Change

Cold Chrome profiles attributed about 10 ms of CPU-worker time in the opening of a Logan's Shadow replay to recording regions. The region cache uses an immutable copy of each decoded guest word for compilation and later invalidation. Allocate the destination at the decoded instruction count and copy the signed words into it with a loop. The compiler receives the same `Int32Array` data with the same lifetime. Snapshot files do not supply these words.

The Type-0 combat trace measured 14.61 ms to copy 5,251 regions with `Int32Array.from`, and 4.65 ms to copy 5,265 with the loop. The counters include timing overhead. A standalone Node benchmark copying 35,200 arrays of 2–128 words measured 99.03–102.94 ms with `Int32Array.from` and 8.31–11.51 ms with the loop. Every copied byte matched. A separate prototype bundling the words in one transferable buffer did not improve game throughput and stayed outside production.

## Verification

Chrome at 4× used separate CPU, GE and Wasm compiler workers and compiled on demand. The Type-0 comparison alternated three fresh launches per variant. The other routes had a single fresh pair each. The short Logan's Shadow route used the alternate aim and trigger pattern, separately from the 600-VBlank graphics-adaptation test.

| Route | Longest control interval | Longest direct-copy interval | Control / direct-copy presented FPS |
| --- | ---: | ---: | ---: |
| Type-0 first fight | 254.29–254.53 ms | 251.23–252.75 ms | 27.63–27.65 / 27.65–27.67 |
| Logan's Shadow deck | 214.75 ms | 200.12 ms | 56.41 / 56.45 |
| Juiced 2 HIN race | 170.51 ms | 165.07 ms | 55.10 / 55.09 |
| Resistance Rotterdam | 230.83 ms | 225.71 ms | 55.74 / 55.67 |

Every comparison preserved presentation counts and recorded zero JavaScript dynarec compilations and zero Wasm failures. The Type-0 and Juiced 2 end captures matched byte for byte. The other two end captures differed, with normalized RGB RMSE of 0.01685 in Logan's Shadow and 0.00215 in Resistance. The production bundle presented the same 118 images in each of two fresh Type-0 runs, with peaks of 251.89 and 255.75 ms. The copy is faster and the browser timing still varies around the 250 ms target.

The production build, 1,837 unit checks and 15 server checks passed. The PSP instruction-cache, branch, load/store and VFPU prefix fixtures passed on both Wasm and the interpreter. These exercise the existing instruction recording and invalidation behavior.

## Execution metadata

- Date 2027-01-02 (CET)
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
