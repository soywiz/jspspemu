# Keep RAM alias accesses inside Wasm in Spider-Man 3

## Investigation

After the previous VFPU changes, tracing 51 guest vblanks in the saved encounter counted 1.21 million word stores and 42,072 quad stores in the uncached `0x49800000` RAM region. Both went through JavaScript from linked Wasm. The trace also counted about 1.70 million scalar loads in physical VRAM, mainly word reads. A clean VRAM page still went through the GE access callback before returning its CPU backing bytes.

PPSSPP maps physical, uncached and kernel RAM views to the same storage. Jpcsp masks address aliases before indexing its backing array. The implementation uses jspspemu's existing coherent-memory and eDRAM ownership rules. [PPSSPP memory map](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MemMap.cpp#L164-L179) · [Jpcsp fast memory](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/memory/FastMemory.java#L119-L132)

## Change

Wasm blocks use the physical RAM backing when a coherent cached or uncached alias passes the RAM bounds check. The check retains the MMIO bit and fallbacks receive the original guest address. Aligned quad loads and stores use the normalized RAM address for all lanes. Unaligned VFPU and translated eDRAM accesses continue through the bus.

## Comparison

The first experiment combined the RAM change with a live page-table check before taking the VRAM resolver. The candidate resolved external ownership and local deferred writes in its unit regression. In a Chromium comparison at 4× it reduced median replay time from 3,273 to 3,092 ms. All eight captures matched, with 378 enqueues and 156 presentations including lead-in per replay.

A four-way comparison loaded separate CPU worker bundles for the baseline, RAM alias change, clean VRAM check, and both together, then reversed the order. The table uses the second replay of each launch. One combined window showed 154 presentations and a different final image, so it was excluded from the matched timings. The other 15 captures were byte-identical across the two series.

| Variant | Matched warm median |
| --- | ---: |
| Baseline | 3,170 ms |
| RAM aliases | 2,978 ms |
| Clean VRAM check | 2,986 ms |
| Combined | 3,038 ms |

Another four alternating launches compared the RAM-only and combined paths in the same scene. Their warm medians were 2,990 and 3,010 ms, respectively. All eight captures matched. The clean VRAM experiment was dropped because the addition did not give a consistent gain over the RAM path alone. The RAM path was 6.4% faster than the pinned baseline in matched warm replays. The scene still advances the PSP clock at about 71% of nominal speed at 4×.

## Verification

- The new scalar RAM alias regression and the changed VFPU transfer expectation both failed before the change. They check aligned RAM mirrors, distinct MMIO operations, and unaligned and VRAM accesses through the bus.
- The selected variant passed the web build, 916 unit tests and 12 serving tests. All 15 selected PSP fixtures passed on JavaScript, the interpreter and Wasm, covering load/store instructions, data cache behavior, eDRAM swizzling, GE queues and mirrored transfers. Chromium loaded the original slot 1 snapshot and resumed the scene.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
