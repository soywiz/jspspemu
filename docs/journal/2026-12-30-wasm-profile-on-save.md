# Prepare the Wasm resume profile when saving

## Investigation

In the European Chains of Olympus Attica fight, a headless WebKit trace recorded 1,107,265 interpreted instructions before the first guest vblank after a cold restore. The CPU discovered 3,795 Wasm regions in that interval. During the first 100 ms of the instrumented run, the median request-to-worker delivery interval was 18.2 ms, synchronous emission took 1.7 ms per request and the median engine compilation time after emission was 3.9 ms. These timings overlap across workers. The largest interval in the instrumented run was 455 ms.

Two compiler workers produced cold peaks of 371 and 443 ms, against 428–443 ms in three single-worker controls. The repeated test did not establish a consistent reduction. Limiting Wasm analysis to 48 or 64 instructions per region reduced the number of frames presented in the tested window. The measurements ran under concurrent host load and stayed outside the shipping code.

Before this change a persistent save deleted its resume profile. The first restore after restarting the browser could therefore lack a profile even when the game had already run through the scene in Wasm.

## Change

Capture which compiled Wasm regions the game enters during the first 12 guest vblanks after the save boundary. Store those regions and their installed entry points in the existing local profile database after the savestate write succeeds. The game continues while the profile is collected. Failed saves and emulator shutdown cancel the capture. The loader checks the instruction words against restored guest RAM before it installs any compiled module.

## Verification

In the protocol prototype, a single local Attica checkpoint and its captured profile were reused across four fresh headless WebKit launches. At 1×, the longest guest vblank intervals were 384 and 407 ms without the profile and 302 and 345 ms with it.

In the integrated flow, two fresh launches saved at guest vblank 45,281 and recorded 353 and 368 regions in their local profiles. Closing each browser and reopening its profile preserved those entries before the first load. The first 60 vblanks took 1,223–1,232 ms with the profile and 1,274–1,279 ms in the two control launches. Longest intervals overlapped across independently created saves, with peaks of 191 and 306 ms in the controls and 253 and 255 ms with the profile. The FPS of the 240-vblank windows overlapped. All tests used dedicated Wasm, native-size textures, 1× Apple WebGPU, and disabled FSR, FXAA and frame generation. These samples compiled zero JavaScript dynarec regions and reported zero Wasm failures.

For a matched comparison, saved once, closed WebKit, and copied the temporary profile four times before any restore. Used the same production build for all four launches. Cleared only the saved Wasm profile in the first and fourth copies. With all 397 regions present, the longest guest vblank intervals were 276–282 ms and the first 60 guest vblanks took 1,253–1,254 ms. The two controls had peaks of 336–360 ms and took 1,317–1,335 ms for the first 60 guest vblanks. From the load request through 240 vblanks, the two runs with the profile took 4,350–4,371 ms and the controls took 4,413–4,431 ms. The runs presented 203–206 frames in that window.

The unit regression verifies that a newly saved profile contains the compiled region that ran, excludes another compiled region that did not run, and releases a cancelled capture. The production build passed. Both backend runs passed 1,539 unit tests, 14 server and player checks, and three PSP integration tests for VFPU prefix branches, instruction cache behavior and vblank wakeups.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
