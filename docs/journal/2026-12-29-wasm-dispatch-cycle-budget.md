# Run longer chains of compiled Wasm blocks

## Change

The Wasm dispatcher can run up to 32,768 guest cycles per call. The scheduler still lowers that budget to the next guest timer. Syscalls and other handoffs still leave the dispatcher at the instruction that requires host handling. Host wall-clock checks happen when control returns to the emulator, so a long chain can delay that check.

## Verification

- The new regression chains a two-cycle branch and delay slot in Wasm, then schedules a closer guest timer. The previous cap stopped the first call at 2,048 cycles. The new cap reaches 32,768 cycles and the second call yields at exactly 12,342 cycles with the expected PC and register value. The timer callback runs when the scheduler handles the yield.
- A Node loop across compiled regions ran 4.2 million guest cycles and delivered its timer at cycle 1,200,000 at all four tested limits. Warm medians were 4.87 ms at 512 cycles, 4.92 ms at 2,048, 4.55 ms at 8,192 and 4.59 ms at 32,768.
- In Spider-Man 3 combat at 4× with xBRZ, the median at normal speed went from 2.275 s to 2.165 s for 126 presentations after reloading the same state (55.4 to 58.2 FPS). The first restore went from 2.399 s to 2.301 s. At turbo speed the respective medians went from 2.235 s to 2.176 s and from 2.395 s to 2.273 s. The primary normal-speed comparison matched the enqueue count, presentation count and final canvas fingerprint in all 12 windows. The 512-cycle variant was slower in the browser. The 8,192-cycle and 16,384-cycle variants trailed the selected cap in the warm normal-speed replay.
- The MediEvil Graveyard normal-speed check produced 118 presentations and the same final canvas fingerprint in all 16 windows. The two cold control runs had longest intervals of 94 and 98 ms, compared with 92 and 94 ms at 32,768. Warm longest intervals were 22–23 ms across the tested caps. No JavaScript CPU regions were generated in either game.
- The production build, all 1,289 unit tests and 12 serving tests passed. Six timer, scheduling, interrupt and branch fixtures passed in Wasm and the interpreter.
- An isolated checkout of the published change passed all 816 Wasm integration tests across four shards.

The measured Spider-Man 3 scene still falls short of 60 FPS. The game remains in `5. slow`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
