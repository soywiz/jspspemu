# Keep VFPU matrix initialization in worker blocks

## Investigation

Driver 76 (Europe, ULES00740) reached 48.1 and 49.4 presented FPS at 4× from the opening street collision save after warmup. Disabling the JavaScript dynarec’s worker-side WebAssembly blocks temporarily reduced the same input sequence to 21.1 and 22.5 FPS. The GE profile spent time decoding and preparing batches, while the CPU profile also showed repeated JavaScript matrix initialization.

Temporary WebAssembly function names mapped the most sampled block to a three-instruction Allegrex return sequence at `0x08948528`. Switching computed returns to indirect WebAssembly tail calls measured 47.9 and 48.9 FPS after warmup. The production dispatcher was retained.

## Change

Compile `vmidt`, `vmzero` and `vmone` into direct writes of the encoded constants to the VFPU register layout. The worker keeps the existing helper when a prefix is active and records that the instruction consumes it. The same code can run in a branch delay slot. Previously a matrix initialization ended the worker block and went back through the JavaScript dynarec.

## Verification

- The new worker-block regression failed before the change because the block could not execute a matrix initialization. It now covers the identity, ones and zero instructions, a transposed destination, an inherited prefix, the return delay slot and a subsequent unprefixed execution. Register bits and prefix state match the JavaScript path.
- Build, 664 unit checks, 12 serving checks and the PSP matrix, prefixes and prefix consumption fixtures passed. The same three fixtures also passed in the interpreter and experimental WebAssembly runs.
- The revised opening-street replay measured 43.3 FPS cold and 49.2 and 49.1 FPS warmed up at 4×. The 2× sample reached 52.1 FPS at 86.8% guest speed. The CPU profile reduced time in the matrix initializer’s array callback from approximately 114–148 ms to 24 ms. No overall FPS gain was established in this replay. Driver 76 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
