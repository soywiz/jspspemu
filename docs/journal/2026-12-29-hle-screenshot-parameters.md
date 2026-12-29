# Honor the explicit screenshot continuation parameters

## Problem

`sceUtilityScreenshotContStart` always used the block passed to InitStart. PSPSDK declares a no-argument call. Jpcsp reads a replacement block, uses the low three startup bits for the continuous modes and accepts only continuous automatic capture on ContStart. PPSSPP records raw startup value 100 for Dream Club Portable. [PSPSDK](https://pspdev.github.io/pspsdk/psputility__screenshot_8h_source.html) · [Jpcsp parameter layout](https://www.javatips.net/api/jpcsp-master/src/jpcsp/HLE/kernel/types/SceUtilityScreenshotParams.java) · [Jpcsp dialog at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2229-L2255) · [PPSSPP dialog at 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/Dialog/PSPScreenshotDialog.cpp)

## Change

An aligned address with a recognized screenshot block selects the framebuffer, output path, and result fields for ContStart. A call without a recognizable address uses the InitStart block. The continuous finish mode enters the ready phase. A selected block in finish mode or ordinary automatic mode reports `ERROR_SCREENSHOT_CONT_MODE_NOT_INIT` and leaves the dialog ready for an automatic continuation block. The captured mode 100 remains an automatic continuation.

The optional-address rule reconciles the SDK declaration and the reference implementations. Physical PSP handling of stale argument registers and the timing of a continuous screenshot series remain unverified.

## Verification

- The regression originally failed when initializing continuous finish mode. All three CPU backends now verify the error for an incompatible replacement block, retry with flagged automatic mode, write result words only to the replacement block and decode a PNG whose pixel comes from its alternate framebuffer. Both existing implicit-pointer cases still write their expected PNGs.
- A MIPS ELF opened in the normal Node headless loader exercises the implicit and explicit forms and reads back both PNG signatures through `sceIoOpen` and `sceIoRead`. It passed on JavaScript dynarec, interpreter, and Wasm. The first ELF placed its file paths over the import name table and fell into its failure loop. Moving the paths out of the import region restored the normal file and exit imports.
- The production build, 1,325 unit tests and 12 serving checks passed. Six captured PSP dialog and transfer fixtures passed on each backend. Those captures do not exercise continuous screenshot arguments directly.
- The pinned audit remains at 432 pending pairs, of which 326 are unregistered, 103 have partial local behavior and three are local placeholders. `sceUtility/0x86A03A27` remains partial.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
