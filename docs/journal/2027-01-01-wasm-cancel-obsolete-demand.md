# Cancel redundant Wasm demand compilation after cache-line invalidation or resume

## Investigation

Headless WebKit replayed the local Japanese Final Fantasy Type-0 disc 1 at 4× Apple WebGPU with xBRZ, a shared CPU and GE worker and a dedicated Wasm compiler. In an instrumented plaza restore from VBlank 18,669, the longest guest interval lasted 199.12 ms. It overlapped 99 worker requests with 102.08 ms of combined synchronous emission and about 300,500 interpreted instructions between the second and third VBlanks. The worker and CPU times overlap. Two alternating uninstrumented pairs tested direct typed-array fetches for main RAM. The original code peaked at 174.52–175.46 ms and the prototype at 172.24–175.46 ms. The timing ranges and steady frame rate did not show a repeatable gain, so the fetch prototype stayed in the diagnostics.

Single-line invalidation withdrew the compiled entries and their reservations. A pending worker batch could still emit and compile every region after all of its reservations expired. A successful resume preload could also replace the last reservation in a demand batch that was still queued. Publication rejected obsolete code, so these jobs wasted work without changing guest registers or memory.

## Change

After a cache-line invalidation or successful resume publication removes pending reservations, cancel demand jobs with no surviving reservation. Reuse the cancellation check for cache-wide and range invalidation. Mixed jobs still complete so their surviving entries can link or retry.

## Verification

- Both focused regressions failed before the change. One invalidates the first of two regions, keeps the mixed request alive, then removes its last entry and recompiles the updated guest word. The other installs a resumed entry while its demand request is held. All 192 focused Wasm tests passed on the changed code.
- A browser-worker probe queued the same 20 regions in each version and invalidated each entry's cache line before releasing the request. Both WebKit and Chromium compiled two modules totaling 25,245 bytes and 260 entries on the old path. The changed path invoked engine compilation zero times for the obsolete request, returned zero entries, and correctly compiled and executed the replacement instruction. The first two harness attempts failed on worker script initialization and then on mismatched build identifiers. Bundling each probe and its compiler from the same source resolved both setup errors.
- Neither the instrumented Type-0 plaza restore nor a later checkpoint with 27 optional resume requests produced a completely obsolete active demand batch during the replay. The new path therefore did not activate in those runs. Both states continued to run with zero JavaScript dynarec compilations and zero Wasm failures. The cold plaza interval remains visible.
- The production build and all 1,826 unit cases and 15 server checks passed. Six selected CPU and scheduler fixtures passed on both Wasm and the interpreter. The fixtures cover instruction-cache visibility, delay slots, branch links, exception return, VFPU prefixes and thread wakeups.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
