# Reuse Wasm binaries from the first savestate restore

## Problem

The first restore of Juiced 2 from an empty browser profile produced a resume profile containing guest addresses and instruction words. Its demand compilation discarded the emitted Wasm bytes. A new emulator worker could use the profile to start compilation early, but still had to emit the same Wasm again before the artifact cache would have it.

## Change

Demand jobs accepted into the resume profile now retain the binaries from their normal compilation. The compiler worker publishes the compiled modules first and schedules the retained bytes for the existing background artifact write. The next launch can use the bytes for matching builds, options, entry points and guest words. The demand path continues without waiting for IndexedDB. Profile and artifact retention limits and validation at installation still apply.

## Investigation

Compared the two CPU backends from clean browser profiles on the same slot 4 checkpoint of the European Juiced 2 release with WebGPU at 4× and xBRZ. The instrumented second vblank interval was 373 ms for Wasm and 858 ms for JavaScript. Wasm interpreted about 865,000 guest instructions in that interval and recorded zero JavaScript regions. The longest observed asynchronous GPU queue spans were approximately 135 ms and 134 ms, respectively. Neither probe reproduced the multi-second stall. A separate control did show a 4,863 ms interval on the third vblank. The traces do not establish its cause.

A 1 ms CPU slice while waiting for the compiler and reusing a pending Wasm region's execution extent were tested independently. The second intervals were 426 and 420 ms, respectively, against 482 and 488 ms in two control runs. The measured windows and warm repetitions did not establish a sustained improvement. Both variants were left out.

## Verification

The focused suite passed 153 cases. Before the fix the new test failed because captured demand requests lacked the cache flag. It also checks that requests skipped by the profile carry no flag and that a demand compiler failure still uses local Wasm.

Ran four independent Chrome profiles against the same checkpoint in control, change, change, control order. Each profile started with empty storage. Each measurement spans 90 guest vblanks after applying the checkpoint. Allowed an additional 1.1 seconds for background writes before reopening the page with fresh CPU and GPU workers.

| Version | Artifacts saved on first restore | Artifact hits on reopening | Second vblank after reopening | 90 vblanks after reopening |
| --- | ---: | ---: | ---: | ---: |
| Control | 0 | 0 of 149 | 394 ms | 2,374 ms |
| Change | 144 | 144 of 145 | 140 ms | 2,110 ms |
| Change | 150 | 150 of 151 | 144 ms | 2,204 ms |
| Control | 0 | 0 of 151 | 484 ms | 2,715 ms |

All runs presented 89 frames and logged zero JavaScript regions, Wasm compiler failures, browser errors and dialogs. All but one control endpoint produced the same image fingerprint. The empty-storage second intervals overlapped at 415–429 ms across builds. The measurements show a faster first reopening for this checkpoint. The race still has an unresolved intermittent cold stall and Juiced 2 remains in the slow category. Closing the compiler worker before its existing background write completes can leave artifacts unavailable until a later run.

The production web build, 1,306 unit tests and 12 serving tests passed. The integrated Codex preview connected to the local server with cross-origin isolation and an Apple WebGPU adapter. Cube reported that the emulator worker stopped in that preview. The same demo presented frames in headless Chrome with the Apple adapter and the same local build. A fresh headless Juiced 2 profile stored 149 artifacts on its first restore and hit all 149 on reopening, with one additional miss. Each restore presented 89 frames without browser or compiler errors. This verifies the worker and persistence path without foreground windows.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
