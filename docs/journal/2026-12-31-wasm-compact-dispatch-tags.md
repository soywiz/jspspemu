# Store compact PC tags beside the Wasm dispatch table

## Problem

The Wasm CPU cache allocates a million function slots and a separate four-byte guest PC for each slot. A smaller function table saved memory but increased collisions. In a WebKit Resistance replay at 2×, one 360-vblank warm repeat made about 3,750 promotions with the existing table, 106,939 with direct indexing in 262,144 slots, and 101,789 with higher PC bits folded into the reduced index.

## Change

Keep 1,048,576 function slots and the existing index formula. The slot already encodes 20 bits of the guest PC, so store its remaining bits in a 16-bit tag. Preserve both low address bits and all high bits. Displacing a function reconstructs the original PC from its tag and its index. The tag array uses 2 MiB per active Wasm cache instead of 4 MiB. This count excludes the engine's function table and JS heap.

## Verification

- The displacement test failed with the old tag-array size. The updated case covers the 2 MiB storage budget, rejection of misaligned and high-bit alias addresses, two PCs sharing a slot, promotion, invalidation, and recompilation.
- In headless WebKit, five laps of 300,000 compiled-block calls per context finished with the same register result. Across three contexts, the first laps took 23.30–23.52 ms before and 23.46–23.56 ms after. The last three laps took 13.94–14.40 ms before and 13.94–14.26 ms after.
- At 4×, the Resistance warm replay reached 41.67–41.93 FPS with the compact tags and 41.57–43.07 FPS in the neighboring WebKit controls. Its cold samples were slower in that pair, at 34.49–34.73 versus 36.57–37.50 FPS. A 1× paired WebKit restore reached 35.01 versus 35.70 FPS cold and 44.46 versus 44.06 FPS warm. Chromium at 1× reached 63.43 FPS warm with the compact index, against 62.47 FPS in its control.
- The WipEout Pulse 2× turbo replays reached 89.15–93.54 FPS warm in headless WebKit with compact tags, and 91.95–94.36 FPS in the controls. One candidate launch showed a 520 ms first-use interval. The repeat candidate launch peaked at 156 ms. The two controls peaked at 126–131 ms. Chromium reached 111.25 FPS warm with compact tags and 111.86 FPS in the control. These replays were interleaved with local testing and do not establish equal cold frame times.
- All sampled game replays used the dedicated compiler and reported zero JavaScript dynarec compilations and zero Wasm failures. The build, 1,822 unit tests, 15 serving checks and seven PSP fixtures on both Wasm and the interpreter passed. The fixture selection includes branches, instruction-cache behavior, scalar memory, VFPU prefixes and graphics. The browser's actual memory footprint and cold behavior on a physical iPhone remain unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
