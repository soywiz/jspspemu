# Verify Wasm delay slot coverage and measure cold compilation

## Coverage

The existing compiler test tried representative encodings of every instruction implemented by the main CPU interpreter at block entry points. It now also places every eligible sample in a `JR RA` delay slot. It covers shared memory with and without SIMD and a memory-bus compiler that observes guest fetches and disables tail links. The changes affect the test suite only.

A separate fixed-seed audit sampled 23,185 distinct ordinary encodings and 20,201 eligible delay-slot encodings. Shared-memory SIMD and observed scalar bus configurations both compiled 22,853 ordinary encodings and 19,869 delay slots. The 332 omitted words in each placement belong to `HALT`, `DRET`, `MFDR`, `MTDR`, `MFVME`, and `MTVME`, for which the main CPU interpreter also has no implementation. The audit checks Wasm validation and emission of the entry point. The PSP hardware fixtures and CPU state tests cover execution semantics.

## Cold replay and isolated measurements

The Crypt checkpoint in MediEvil Resurrection advanced 140 guest vblanks at 4× and DPR 2, using native textures and separate CPU, compiler and GE workers. The fresh runs had maximum vblank intervals of 179.7 ms in headless WebKit and 133.7 ms in headless Chromium. Both warm repeats presented 138 images at about 59 FPS. Both engines recorded zero JavaScript dynarec compilations and zero Wasm failures. With turbo enabled, the cold and warm runs measured 66.3 and 85.0 FPS in WebKit and 86.7 and 110.6 FPS in Chromium. The longest cold interval was 146.3 and 127.6 ms, respectively. All four turbo runs also presented 138 images and recorded zero JavaScript dynarec compilations and zero Wasm failures.

In the first 110 ms of a separate WebKit trace, 52 requests accumulated 85.9 ms of synchronous Wasm emission. The 51 matching requests reached the compiler worker after a mean of 12.0 ms and a maximum of 23.6 ms. Linking the 51 replies consumed 6.2 ms in the CPU worker. Later in the trace, preparing the first new WebGPU render pipeline took 24.1 ms. The intervals overlap guest work and cannot be added to compute the frame delay.

- Splitting the decoder by primary opcode and returning instruction types through a numeric array each slightly reduced the first emission-only pass in the isolated browser test. The complete passes over the same 244 captured requests overlapped the control. The first passes through actual engine compilation took 181–185 ms for the primary-opcode prototype, 185 ms for the numeric-array prototype, and 183–186 ms for the matching controls.
- Short instruction fragment reuse changed the emitted module sizes across identical passes and subsequently failed engine validation. The encoder currently has consumers that mutate emitted instruction arrays. The prototype was discarded.
- The isolated transport replay sent the same 244 requests containing 120,611 guest words in groups of 32. The current structured clone took about 5 ms, while packing and transferring one buffer took 4–5 ms including reconstruction. Both delivered the same counts and checksum. The resolution of this harness was one millisecond. These times rule out a large serialization saving from this packing scheme and leave the in-game queue delays to investigate separately.

## Verification

The production build, 1,819 unit tests, 15 serving checks, and four PSP hardware fixtures on both Wasm and the interpreter passed. The fixtures cover branching, the instruction cache, and VFPU prefixes. An injected emission fault that omits `ADDIU` with a zero destination in a `JR` delay slot passed the original coverage test and failed the extended test at the missing entry. The first unit run started while the required PSP fixtures were being copied and could not read the PSMF fixture. The complete run after fixture initialization passed.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Exact model `Unavailable (not exposed by runtime)`
