# Check clean VRAM pages inline on CPU stores

## Problem

The CPU still does substantial work in Dan’s Crypt in MediEvil Resurrection (UCES00006). While standing in the second room the CPU entered the GE client’s VRAM write callback 2,187,486 times in 1.64 s. The client saw a clean shared page on every call. Of those calls 1,724,641 immediately followed the previous write. Caching a page across stores would miss ownership changes by the other worker.

## Change

- `src/core/memory.ts` checks the current shared page flag on each aligned scalar store after mapping the physical eDRAM address. Such a store cannot straddle a 4 KiB page. A clean page with no local deferred writes can skip the generic resolver. Each store still publishes its exact modified bytes via the [existing range tracker](./2026-12-20-medievil-vram-ranges.md).
- `src/emu/ge_list_client.ts` supplies its live page table as host state. The private field stays outside snapshots. `src/emu/ge_list_protocol.ts` shares the page size with memory. Reads, bulk copies, pending writes and clients without a matching table use the previous path.
- The [depth copy experiment](./2026-12-21-medievil-depth-ceiling.md) remains disabled. No rendering results are guessed or reused based on the camera.

## Checks and limits

- The new `test/memorytest.ts` regression first saw one callback instead of zero. It now covers a flag changing between consecutive stores, the uncached alias, the translated mirror, a partial overwrite of a deferred write and the exact dirty range.
- Build, 475 unit tests, both server tests, 11 GE PSP cases and 12 memory/EDRAM PSP cases on each of the interpreter, JS dynarec and Wasm passed.
- Replayed two 320,000-store address traces with the original flush boundaries against separate memory. Over 11 timed runs per variant, median times went from 15.19 to 10.78 ms and from 16.50 to 10.58 ms. All published ranges matched (1,698 and 1,858 spans respectively).
- Eight alternating stationary Chrome intervals at 4× gave 300 vblanks in 8.99 s through the callback and 305 in 9.03 s with the page check. Walking forward from slot 4 yielded 138 and 141 presents respectively in 5.1 s. The end-to-end difference is small and within normal variation.
- Saved slot 5 after crossing the doorway and loaded it on a fresh page. The next 0.92 s had 1,417,203 uncached word stores and zero write callbacks. The game still belongs in the slow group. An atomic flag check is still required on every store, and the separate CPU/GPU waits remain.

## Screenshots

Walking forward for 5.1 seconds at 4× after reloading the same slot. Captures 3.57 s into the input, so positions may differ.

![Before, MediEvil running into the next room after loading slot 4](./images/2026-12-21-medievil-vram-pages/before.png)

![After, MediEvil running into the next room after loading slot 4](./images/2026-12-21-medievil-vram-pages/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
