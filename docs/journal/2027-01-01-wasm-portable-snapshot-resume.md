# Reuse Wasm compilation hints when reopening exported snapshots

## Investigation

The Spider-Man 3 library fight in Chrome spent much of its first three VBlanks interpreting guest code while the compiler worker processed pending Wasm regions. An instrumented replay recorded 580,602 interpreted instructions across those VBlanks. Sampling attributed about 98% of the interpreted work over 140 VBlanks to pending regions. Opcode lookup and batch-size trials stayed within the control variation.

Adding the regions requested in the first three VBlanks to a temporary copy of the snapshot reduced the longest interval from 254–264 ms to 157–160 ms. Reading the larger snapshot and restoring it took about 10 ms longer. Both variants presented 118 images over 120 guest VBlanks in each run.

## Change

Associate an explicitly restored portable snapshot with a local Wasm profile keyed by its game, file size and header checksum. Start the lookup while reopening snapshot resources and give it up to 12 ms to combine learned and embedded hints. An unavailable or slow cache can still use the embedded hints. The compiler checks the guest instructions against restored RAM before installing the result.

Record demand from the first three guest VBlanks through the existing slot profiling code. A prototype also replayed later profile intervals. One Chrome run with that prototype had an 87 ms gap late in the sample. The final change schedules early warmup only. Portable profiles have a four-entry IndexedDB limit, separate from the slot and boot caches. The snapshot format and CPU/backend restart path are unchanged.

## Verification

- The regression test records 72 regions after restoring an exported snapshot. A fresh emulator requests these regions alongside the embedded hint when reopening the same bytes. A different snapshot of the same game only requests its embedded hint. The test failed on the previous build.
- In the Chrome replay, each attempt booted a fresh emulator in the same browser context. The control peaked at 269 ms on the first attempt and 250 and 270 ms on subsequent attempts. The final change peaked at 330 ms on its first attempt and 147 and 142 ms when reopening the snapshot. The repeated restores took 115–124 ms to load, against 108–122 ms on the control. Both reopens presented 118 images over 120 guest VBlanks. Their final screenshots matched the controls that presented 118 images byte for byte. All runs reported zero JavaScript dynarec compilations and zero Wasm failures.
- The library fight still fell short of 55 presented FPS at 4× after the initial VBlanks. The measurements isolate resume latency. Steady rendering throughput remains open.
- The production build, 1,829 unit tests, 15 local server tests and five Wasm integration fixtures passed. The fixtures covered the instruction cache, GPU primitives and commands, MPEG and PSMF playback.

## Execution metadata

- Date: 2027-01-01
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
