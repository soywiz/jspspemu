# Save a PSP framebuffer through ScreenshotContStart

## Problem

The continuous screenshot import was absent and the automatic screenshot dialog rejected its startup modes. Pinned PPSSPP enters status 5 for mode 100 and returns to the finished state from ContStart, citing a Dream Club Portable trace. Pinned Jpcsp uses mode 5 and reads a parameter pointer on ContStart. Neither implementation writes a frame on that call. PSPSDK declares the import without arguments and leaves its behavior undocumented. [PPSSPP dialog](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/Dialog/PSPScreenshotDialog.cpp) · [Jpcsp dialog](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java#L2178) · [PSPSDK declaration](https://pspdev.github.io/pspsdk/psputility__screenshot_8h.html) · [Firmware export](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility.html)

## Change

Both reference startup values enter status 5 on Update. ContStart then uses the parameter block from InitStart and writes the current PSP framebuffer via the existing PNG or JPEG writer. The guest observes the completed state and the standard result after the Memory Stick write. Another capture can run through the next dialog and the existing autonumber rule preserves earlier files. The portable guest path follows the SDK call signature. Physical confirmation of the mode values, the alternate parameter signature, capture intervals and continuous finish modes remains pending.

## Verification

- The guest fixture failed with a missing ContStart export in JavaScript JIT and interpreter. After implementation it passed in JavaScript JIT, interpreter and Wasm. It checks the initialization and status guards, verifies no file appears from Update alone, changes the PSP framebuffer before ContStart and decodes the resulting PNG. Two dialog sessions produce separate numbered PNGs with distinct pixels. The previous automatic JPEG and error paths still pass.
- The published build at `57769edc` passed 1,142 unit tests and 12 web server checks. The captured `utility/dialog/sizes`, `utility/dialog/status`, `utility/dialog/abort`, `gpu/transfer/overlap` and `gpu/transfer/mirrors` tests passed in JavaScript JIT, interpreter and Wasm.
- The six full JIT integration shards at `7aee4af7`, before the concurrent Wasm rebase, passed 811/811 with Deno 2.9.9 and macOS WebGPU. The results were 244/244, 114/114, 114/114, 113/113, 113/113 and 113/113.
- The pinned audit moves one export from unregistered to partially implemented. It records 408 entries with 371 unregistered pairs, 10 local placeholders and 27 partial implementations.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
