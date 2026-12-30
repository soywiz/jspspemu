# Save and finish the PSP continuous screenshot series

## Problem

The European Invizimals and Naruto Ultimate Ninja Impact executables initialize the screenshot utility with mode 100 and pass their parameter block to `sceUtilityScreenshotContStart`. Both have a capture path using mode 102 and a finish path using mode 101. Naruto waits for status 5 after mode 102 and checks the completion word at offset `0x34` before calling mode 101. It then waits for status 3 before shutting down the utility.

JSPspEmu rejected mode 102 with `0x80111229`. It treated 101 as an automatic capture because its low three bits are 5. PPSSPP `29f0a23` records the raw values but changes to finished on every ContStart call. Jpcsp `00ac4d6` checks the masked mode and leaves the continuous image sequence unimplemented. [PPSSPP screenshot dialog](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/Dialog/PSPScreenshotDialog.cpp), [Jpcsp screenshot dialog](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2229-L2255)

## Change

Mode 102 saves one image through the existing PNG or JPEG writer, updates the completion and result words, and leaves the series ready for another capture. Mode 101 advances the dialog to finished and reports its most recent capture result.

## Verification

- The extended guest regression failed on the old build in JIT, interpreter and Wasm at the first mode 102 call. It now writes two PNGs with different source pixels, exercises the missing Memory Stick result and verifies that finishing the series preserves that result without adding a file.
- A standalone MIPS ELF opened in the normal Node headless loader ran 100 → 102 → 102 → 101. It read both PNG signatures through PSP file imports and confirmed that the third file does not exist. All three CPU engines passed.
- Chromium opened the ELF through the ordinary player file input with Wasm. Its virtual Memory Stick contained two PNGs, with the expected red and green first pixels. The first browser harness listened for the PSP autotest output path. Listening to the worker's guest standard output captured the standalone ELF result.
- The production build passed. Its first type check caught an optional directory entry name in the new assertion. The corrected test handles unnamed entries. The unit suite passed 1,535 of 1,535 and the local server suite passed 14 of 14.
- Utility dialog sizes, status and abort, and `jpeg/mjpegcsc` matched the PSP captures in all three engines. Those fixtures cover related paths. The combined continuous sequence is exercised by the guest regression and ELF.
- The pinned inventory still records 540 pending pairs. ContStart remains partial pending a physical sequence capture.

The title analysis verifies the requests and Naruto's status transitions. The complete sequence has been run with the standalone guest. Physical PSP timing and a capture saved from either game's own menu remain unverified.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
