# Run native Wasm blocks in the headless emulator

## Problem

Node's `--wasm` mode had an unshared Wasm allocation. The block cache required shared worker memory and fast VFPU precision, so the benchmark ran through the interpreter. Measurements in Chrome had also identified byte emission as the largest part of generating the first blocks after restoring a game.

## Change

Use the unshared allocation for native blocks in the standalone Wasm dispatcher. Keep the block register scratch space beyond serializable guest RAM. Route guest memory accesses through the existing PSP memory bus and use the exact VFPU helpers in this mode. This preserves data cache behavior and the existing VFPU precision. The explicit Wasm dispatcher continues to interpret uncovered instructions and never compiles a JavaScript region.

Append common integer arithmetic, bitwise and shift instructions directly to the block body. This removes temporary byte arrays and the subsequent copy. Delay slots still supply a separate sequence to branch emission.

## Investigation and verification

- On the MacBook M1 Max with Node 25.8, `npm run headless -- --wasm data/benchmark/benchmark.prx` went from 108.07 seconds of elapsed time and 71.13 seconds of user CPU time to 20.63–21.69 seconds elapsed and 18.44–18.94 seconds of user CPU time. The final run took 20.87 seconds. The guest score was 13,298 before and after the change. The JavaScript backend completed the same benchmark in 23.75 seconds elapsed and 21.12 seconds of user CPU time. Host load varied between measurements.
- The native path installed 843 Wasm entries and compiled zero JavaScript regions. Across the profiled benchmark, region decoding took 7.4 ms, byte emission took 10.4 ms and synchronous module building and submission took 9.0 ms. Most elapsed time was spent outside generation.
- For 8,192 independent integer regions, the median synchronous generation time across six runs of each variant dropped from 420.6 to 378.0 ms. Both variants generated the same 5,332,576 binary bytes and returned the same execution checksum. This workload isolates integer emission from rendering and HLE.
- Splitting module assembly into separate body and epilogue buffers produced identical bytes and failed to improve the timing. The direct integer emission change targets the earlier cost of creating instruction fragments.
- The new regression failed on the previous build because headless dispatch created no block cache. It now tests both cold dispatch and native execution with a dirty PSP data cache line in guest RAM, checking the cached result and uncached bytes separately.
- The build passed 1,128 unit tests, 12 web server checks, 41 selected PSP cases in Wasm mode and four in interpreter mode. The PSP selection includes every enabled VFPU case and targeted cache, load/store, delay slot, branch hazard and callback cases.

Uncovered instructions and blocks still compiling run in the interpreter. Browser cold-restore stutter and sustained performance depend on the scene and renderer.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
