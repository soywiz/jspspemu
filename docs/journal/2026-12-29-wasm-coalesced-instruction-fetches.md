# Coalesce observed instruction fetches in Wasm blocks

## Problem

The initial `sceKernelIcacheProbe` implementation reported every instruction fetch in an observed Wasm block through a JavaScript import. Fetches on the same 64-byte line repeat the same lookup and replacement-order update. The new import dominated a small compiled loop when observation was active.

## Change

Emit a fetch for the first instruction on each line within a straight-line block. Bundled instructions still report each line they cross. A `CACHE` instruction ends reuse so the next instruction fetch can refill an invalidated line or update the order after an explicit fill. Delay slots keep their fetch inside the branch path that runs them. The lookup scope follows the existing Allegrex model. [Instruction cache probe implementation](2026-12-29-hle-instruction-cache-probe.md)

## Verification

The regression executes 19 instructions spanning two instruction-cache lines. The guest invalidates its current line midway through the block. The test originally logged 19 host fetches. It now logs four, including the refetch immediately after `CACHE` and the fetch in the delay slot. Both lines are resident at return, the guest register result matches, and the run generates zero JavaScript dynarec regions.

Four alternating Node runs measured the same 64-instruction Wasm loop. Each sample executed 8,388,608 guest instructions after a warmup. With cache observation active, the samples went from 82.1–86.6 ms to 17.7–19.9 ms and the emitted module from 2,221 to 1,513 bytes. With observation inactive, both emitted 1,453 bytes and ran in about 18–21 ms. The loop isolates the cost of the probe instrumentation. Driver 76's rendering slowdown is a separate measurement.

The web build passed, along with 1,422 unit tests and 14 serving checks. The Wasm and interpreter runs passed `cpu/icache/icache`, `cpu/lsu/cacheop`, `misc/dcache` and `dmac/dmactest`. Wasm also passed `cpu/vfpu/prefix_branch`. The standalone PSP probe ELF printed its success marker through the headless Wasm entry point. The browser Cube demo presented with the separate Wasm compiler worker in muted headless Chrome.

After integrating the cache-tag export change, the old ELF expected a kernel alias to hit a tag populated by a user address. The updated diagnostic checks that the kernel alias misses and the user address hits through the same kernel export. It passed, along with the rebuilt unit, serving, and focused Wasm integration suites.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
