# Prepare direct JAL destinations in the Wasm compiler worker

## Problem

When the dedicated Wasm backend first sees a region, the region decoder already recognizes direct JAL instructions and keeps their delay slots together. The destination normally enters the compilation queue when guest execution reaches it. Until that module arrives, the CPU interprets the callee.

## Change

Collect direct call addresses in main RAM while preparing demand regions. Skip known entries and request at most four additional regions per idle compiler batch. Check the decode budget after each candidate. The call queue holds at most 64 candidates, and speculative regions do not recursively enqueue their own calls. The compiler worker handles these regions with the same instruction snapshots, ownership checks and module installation as demand compilation. CACHE operations and restore continue to invalidate or revalidate guest code. The unsent call queue is cleared on full invalidation and restore.

## Verification

- The new regression requests a caller, verifies the demand batch reaches the compiler first, then proves its direct destination already executes in Wasm before the caller runs. The nested destination stays cold. The regression fails on the previous dispatcher because the second batch does not contain the callee.
- A cold Resistance: Retribution replay selected 47 speculative regions and installed entries for 43. The dispatch probe directly observed four of these PCs enter Wasm without a preceding interpreted entry at the same PC. It observed three interpreted before installation. Calls linked inside Wasm can bypass those probe sites, so these are observed counts.
- With the random-instruction fix present in both builds, the 120-vblank Resistance segment at 4× took 4.02 s cold in normal playback before prefetch and 3.98 s with it. Warm times were 3.16 and 3.19 s. In two uncapped comparisons, cold times overlapped at 4.08–4.19 s before and 4.10–4.17 s with prefetch. The test verifies early availability for some direct targets. It does not establish a sustained improvement in total cold time.
- Build, 1,152 unit tests and 12 serving tests passed. Fourteen selected PSP fixtures passed under Wasm and the interpreter, including branch delay slots, instruction-cache invalidation and VFPU prefixes. The regular Chrome build restored Resistance with all three workers and no page exception or error dialog.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
