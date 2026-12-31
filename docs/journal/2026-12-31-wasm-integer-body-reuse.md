# Reuse emitted integer instructions on V8

## Problem

A cold Chromium replay of the MediEvil Crypt spent 149 ms in the Wasm emitter across 198 compiler requests. The interpreter executed about 558,000 instructions before the first guest vblank. The emitter translated repeated integer words again even when the register layout and operands were identical.

## Change

Keep a bounded cache of emitted integer instruction bytes on the region compiler's V8 path. The full guest instruction is the cache key. The bytes are independent of the instruction address and the branch that executes a delay slot. A collision replaces the previous entry. The existing emission path applies on WebKit, where the cache was slower, and on engines outside the measurements.

## Verification

- Replayed 244 captured compiler requests from the Crypt in fresh dedicated browser workers. Chromium's first emission pass went from 154.7–155.0 ms to 122.6–123.5 ms. On repeat, the median emission time for each worker went from about 112 to 70–71 ms. With native Wasm compilation enabled, the median batch wall time went from 141–143 ms to 103–104 ms. The two configurations produced exactly the same bytes across all 244 modules in separate Node audits using coherent RAM and the memory bus.
- The same unconditional cache in WebKit increased warmed emission from 103–104 ms to 112–114 ms. Restricting the cache to `addiu`, sharing the arithmetic dispatch lookup, and reusing decoder objects showed overlapping or slower results across repeated WebKit compilation passes. The shipping engine check leaves WebKit on its existing emission path. A first version of the check missed the `HeadlessChrome` user agent. The worker's reported agent identified the missed gate, which is covered in the regression.
- In a paired 140-vblank Chromium replay at 4×, the total measured emission time fell from 149.4 to 128.3 ms. About 27,000 fewer instructions ran in the interpreter before the first vblank. Both passes showed 138 images at about 55 FPS, and the longest cold interval remained about 179 ms. The warm repeats reached 59 FPS. Both paths reported zero generated JavaScript regions and zero Wasm failures. In a separate WebKit comparison using its existing emission path, both builds also presented 138 images and reached about 59 FPS in the warm pass.
- The regression checks that repeated integer words share emission, different words that hash to the same entry execute correctly, and the V8 and WebKit paths produce identical modules. It failed on the preceding revision. The production build, all 188 focused Wasm tests, 1,818 unit tests, 15 local server checks and eight targeted PSP cases on each of Wasm and the interpreter passed. The full integration runs were queued separately.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
