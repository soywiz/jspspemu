# Measure direct VFPU quad reads from Wasm

## Problem

The Spider-Man 3 combat trace still sent about 106,000 VFPU quad loads in the first physical VRAM bank through the host transfer import. Each load then read four words through the memory bus.

## Prototypes

The shared transfer prototype checked the live GE page for a first-bank aligned quad and copied the raw words directly into the VFPU lanes. A lookup table in worker scratch mapped the instruction's register encoding to its row or column lanes. Other transfers, GE-owned pages, misaligned addresses and translated banks used the existing bus. The inline prototype put the ownership check in each generated quad load.

## Investigation notes

The first prototype inlined the VRAM guard at each quad load and moved the matching reload median from 2,320 to 2,279 ms. In a separate comparison the inlined and shared guards measured 2,293 and 2,291 ms on reload against a 2,355 ms control. First-restore medians were 2,488 ms inlined and 2,416 ms shared against 2,483 ms for the control. An inline first-bank guard for grouped halfword reads measured 2,351 ms on reload against a 2,333 ms control and was discarded.

## Verification

- With the byte store change present in both builds, the shared guard measured 2,321 ms on reload against a 2,320 ms control. The first-restore medians were 2,485 and 2,429 ms. Twenty of 24 windows matched the expected 126 presentations, 378 successful enqueues, and final canvas hash.
- A three-way repeat measured reload medians of 2,277 ms for the control, 2,270 ms for the inline guard and 2,271 ms for the shared guard. First-restore medians were 2,374, 2,372 and 2,424 ms respectively. Twenty-five of 27 windows matched the same workload and image. The speedup from the first trials did not reproduce consistently, so both versions were discarded.
- The shared prototype passed 1,289 unit checks and 12 serving checks. Its focused regression verified raw NaN and signed-zero bits, row and column register forms, and a GE-owned delay-slot quad read after a device access changed the live page flag. Eight PSP integration cases passed in both Wasm and the interpreter.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
