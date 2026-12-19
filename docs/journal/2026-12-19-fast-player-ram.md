# Share main RAM directly in the fast player

## Problem

In the Attica encounter the main guest thread spent over 900 ms per second on the CPU worker even with a single synchronous graphics download per frame. Tracking every ordinary load and store through the two-way Allegrex data cache contributed to that cost.

## Change

The browser defaults to Fast RAM access. The CPU and GE use one coherent view of main RAM. Ordinary word operations can address it directly. MMIO, VRAM and the other mappings retain their existing handling. Accurate remains the core and test default. The developer panel can switch modes at runtime in either player and remembers the selection.

Before entering Fast, write back dirty lines and import bus writes to clean lines. Reapply the host selection after restoring a state, including states created before this setting existed. A title relying on stale cache lines or discarding dirty writes through invalidation may need Accurate.

## Investigation and verification

- Splitting cache hits from misses left the first busy interval near 69% of real time against 70% in the reference. Simplifying floating point alone also measured about 70% there. Neither experiment is part of this change.
- Compared the same slot in one 2× browser session with warm code. Accurate delivered 11.3–11.7 FPS at about 49% of real time. Fast delivered 14.8–15.2 FPS at about 64%. Absolute performance varied across sessions. A temporary combination of larger compiled regions, coherent RAM and simplified scalar math approached real time after warm-up, but it skipped guest floating-point behavior.
- The new memory regression failed without the mode switch. It verifies clean and dirty lines, uncached stores, GE reads and switching back. The save-state regression covers both directions between modes.
- Build, 258 emulator tests, one isolated-server test, eight targeted JavaScript PSP cases and eight interpreted CPU cases passed. Switched modes in the live worker player and loaded the same state each time. Sprite Sample rendered at 60 FPS.
- Reviewed an eight-second recording of movement and attacks. All 94 new presentations were in order without a RAM display fallback. This does not establish full speed or visual correctness for every scene.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
