# Persist recent Wasm regions with save states

## Problem

Driver 76 can spend its first visible frame interpreting Allegrex while the Wasm worker compiles code at a cold restore. Saving a new state also replaced the previous profile with one that depended on twelve future guest VBlanks. Closing before those VBlanks could leave a valid state with an empty profile.

## Investigation

On headless Playwright WebKit at 4× with xBRZ, replayed 120 VBlanks of the same European Driver 76 checkpoint with fixed acceleration and steering. Each comparison used a separate browser process with a copy of the same temporary local storage profile. Clearing both Wasm databases produced worst frame intervals of 185–188 ms, with 551,000–556,000 interpreted instructions before the first VBlank. Retaining only the recorded region profile reduced the worst interval to 94 ms and the first VBlank to 5,713 interpreted instructions. Keeping the profile and stored Wasm binaries gave 85–88 ms and 189–278 interpreted instructions. All replays presented 118 frames. The first inspection looked in an unsuffixed IndexedDB database and missed the learning result. Checking the actual `psp_wasm_resume_v2` store confirmed that it was written.

The paused-save experiments used a new checkpoint 120 VBlanks later. The 4,096-entry dispatch history produced only 157 regions and little improvement. An experimental 262,144-entry history captured 1,598 regions and lowered the initial interpreter work further, but the worst interval varied from 113 to 149 ms in two runs. A 65,536-entry history captured about 760 recent regions and gave more consistent results with 256 KiB of history storage.

## Change

The Wasm CPU records entry PCs in a fixed-size ring while the compiler worker is in use. Saving takes a snapshot of the installed regions used recently, with newest regions first, and commits those hints to IndexedDB before acknowledging the save. When play continues, the existing capture of code in the following twelve VBlanks takes priority and supplements the initial hints. Restoring a checkpoint clears the dispatch history. Compiled code is still checked against guest memory before installation. Profile metadata and binary artifacts use the existing browser-local stores.

## Verification

The focused Wasm unit suite passed all 182 cases, including the regression for persisting an initial profile without advancing the guest and prioritizing the post-save profile when VBlanks resume.

In the browser, the quick-save button saved at VBlank 9,746 without advancing the paused PSP. The control build left the slot without a profile; the candidate stored 770 regions. After restarting the browser, two restores from copies of that saved profile reached their first VBlank with 129,000 interpreted instructions, compared with 167,000–170,000 with the cache cleared. The longest interval in the first 60 VBlanks fell from 144–152 ms to 112–115 ms. Later in the 120-VBlank replay, one run in each condition showed an interval near 150 ms. Each run presented 118 frames with zero JS dynarec compilations and zero Wasm compilation failures.

On the warm 300-VBlank replay at 4×, the candidate sustained 59.09 FPS in WebKit and 59.67 FPS in Chromium, compared with 59.16 and 59.71 FPS respectively. A first WebKit turbo pass dropped from 59.32 to 54.82 FPS warm. Same-build turbo reruns that changed only dispatch history measured 58.66 and 60.93 FPS warm with logging, and 58.67–59.08 and 60.82–61.70 FPS with logging disabled. Recording one in four dispatches did not improve those two passes, so the dense history was retained. The candidate Chromium turbo pass reached 62.66 FPS warm with zero Wasm failures.

Repeated the paused quick-save and restart procedure in MediEvil Resurrection's Crypt at 4× with xBRZ. The saved profile contained 801 regions. Its two retained-cache replays cut the longest interval from 182–187 ms to 108–112 ms and the first VBlank from 577,000–600,000 interpreted instructions to 122,000–124,000. Reading the state and starting precompilation took 110–113 ms with the profile and 97–98 ms with both caches cleared. Each replay presented 119 frames and had zero JavaScript dynarec compilations and zero Wasm compilation failures.

The production build, all 1,777 unit tests and 14 local server tests passed. The display, multi-VBlank, GE queue and thread scheduling PSP fixtures passed with both Wasm and the interpreter. Both full integration runs were started separately and are pending at publication.

## Remaining coverage

The checkpoint timings describe one section of one race. Recent execution is a hint and a later frame can still reach uncached code. The comparison used Playwright WebKit on macOS and does not establish a result for the installed Safari application.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
