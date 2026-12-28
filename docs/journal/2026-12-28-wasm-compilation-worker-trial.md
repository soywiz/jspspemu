# Measure Wasm emission on a separate worker

## Investigation

Measured the synchronous compiler stages in the first two vblanks after restoring the Dan’s Crypt savestate at 4×. The vblanks took 236 ms and 192 ms. Emitting their Wasm blocks occupied 70.88 ms and 52.25 ms inside the CPU worker. Region decoding occupied another 11.53 ms and 9.08 ms. This made byte emission a candidate for moving work off the CPU worker.

The trial sent snapshots of decoded regions and block entry PCs to a separate worker and returned compiled WebAssembly modules. The CPU worker verified the pending block identities before installing each batch. This avoids installing a previous version of guest code after a PSP cache invalidation.

## Results

- The compiler worker returned all 424–490 submitted jobs in each run, with zero transport or compilation errors. In alternating 455-vblank replays, the cold run took 9.044–9.136 s with the compiler worker and 8.141–8.180 s locally. The first 60 vblanks went from 1.461–1.504 s to 2.321–2.470 s. Completion of compilation on another thread did not improve when the CPU could use the blocks.
- A separate trial reused byte fragments for identical scalar opcodes in the same emitter. Cold runs took 8.145–8.171 s without the reuse and 8.168–8.174 s with it. Warm results were also close. Neither trial shipped.

The trials leave open whether the separate worker lost time by returning modules too late for the hot PCs, by compiling fragmented batches or by increasing the initial interpreter workload. A subsequent change reduced the cost of the frequent syscall handoffs observed in the game.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
