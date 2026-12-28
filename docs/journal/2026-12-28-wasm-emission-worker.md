# Emit and compile cold Wasm blocks in a dedicated worker

## Problem

The CPU worker analyzed guest code at first use, emitted each block synchronously, and handed the bytes to the browser's asynchronous Wasm compiler. The guest interpreted the affected instructions until the blocks were installed. In Driver 76, Wasm was faster than the JavaScript dynarec in the cold opening-street replay. Both backends reached about 52–54 presented FPS once warm. Sampling the CPU worker still found about 1.5 seconds in synchronous GE list peeks over a 4.4-second gameplay window.

## Change

The CPU worker still identifies regions and entry points as it encounters new PCs. It sends snapshots of instruction words and entry addresses to a compiler worker in batches of up to 24 regions, with a timer for partially filled batches. The compiler worker reconstructs decoded instructions, emits the blocks, links each module and sends the compiled module back. The CPU worker instantiates it using the live register memory and function table. The pending interpreter runs against current guest memory. [WebAssembly.Module documentation](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Module)

Each queued region reserves its entries while the compiler works. When a PSP instruction-cache flush replaces code in a pending module, the CPU worker rejects that table update and resubmits the entries whose reservations still match. If the compiler worker fails, the established local Wasm path takes over. The player caches the new worker alongside its other versioned offline assets.

## Verification

- Restored slot 4 in Driver 76 at 4× with xBRZ, repeated 117 cold guest vblanks and counted 115 presentations per sample. With normal pacing, the longest guest vblank interval fell from 429–462 ms to 309–336 ms. The full cold samples took 3.13–3.23 s in the control and 2.89–3.20 s with the compiler worker. In turbo, the longest interval fell from 430–463 ms to 321–334 ms and the full window took 3.05–3.23 s versus 2.91–3.19 s. Warm replay times overlapped.
- Restored Dan's Crypt in MediEvil at 4×, ran a fixed movement and camera input and compared 120 guest vblanks with 118 presentations. The longest cold interval went from 182–205 ms to 159–161 ms. The full cold window went from 2.52–2.55 s to 2.44–2.45 s. The warm window took 2.12–2.14 s before and 2.10–2.11 s after. Both games received compiled modules from the compiler worker and reported zero generated JavaScript regions. The production bundles restored both saves and Chrome listed the nested compiler worker.
- The new invalidation test runs the stale instruction when the reservation check is removed. It now verifies that the replacement code remains installed and that the unchanged entry still executes in Wasm. A second test rejects the worker request and verifies local Wasm execution. The production build, 1,145 unit tests, 12 serving tests and 16 selected PSP fixtures passed. The fixtures passed with both Wasm and the interpreter. The serving suite checks the compiler worker in the versioned and local offline caches.

## Investigation notes

- The interpreter profile found work in per-instruction cycle checks and instruction fetch. A fast guard around the cycle check moved the median of a synthetic 28 million instruction workload from 379.6 ms to 369.5 ms. The Driver 76 cold replay took 3.06 seconds with the guard and 2.98–3.00 seconds in its controls. An instruction-fetch shortcut also failed to improve the synthetic result. The interpreter retains its existing paths.
- Smaller off-thread batches of eight regions yielded a 332 ms peak and a 2.84-second cold window in the initial Driver 76 trial. Batches of 24 reached 315–321 ms and 2.79 seconds in the same trial, with fewer requests. The integrated worker uses 24. Both titles remain in the slow tier. The cold intervals still exceed a nominal 60 Hz frame period.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
