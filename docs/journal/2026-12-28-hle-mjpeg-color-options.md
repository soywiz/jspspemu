# Apply the PSP MJPEG color conversion options

## Problem

The Motion JPEG color-option import at `sceJpeg/0xA06A75C4` was absent. PPSSPP and Jpcsp list the export without color conversion. Xerpi's firmware reconstruction identifies the five arguments, four display formats, full-range and SDTV matrices, and the 720 by 480 frame and 1,024 pixel stride limits. [Firmware reconstruction](https://pasted.drakeerv.com/u846zvbK) · [PSP firmware export catalog](https://pspdev.github.io/psplibdoc/modules/avcodec.prx_sceJpeg.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceJpeg.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceJpeg.java)

## Change

Use the existing MJPEG planar reader and pixel packer for RGB565, RGBA5551, RGBA4444 and RGBA8888. Select the full-range JPEG matrix or the studio-range SDTV matrix from the option word. Validate dimensions, output format and address restrictions before writing pixels. The destination uses byte pitches derived from the selected format. The option path invalidates the aligned output data cache range before writing, following the firmware call sequence.

The full-range coefficients follow the existing hardware-tested MJPEG path. The studio-range coefficients follow the emulator's VME matrix. Unmapped source addresses produce an invalid pointer error. The audit keeps this import partial pending a capture of this exact NID for the SDTV coefficients, old SDK format encoding, edge dimensions, invalid source behavior and DMA timing.

## Verification

- The new regression fails at the missing import in the preceding revision. JavaScript dynarec, interpreter and Wasm now verify both matrices in all four formats, chroma and luma across both halves of a frame, stride padding, input bytes, invalid mode and size errors, and destination data cache invalidation.
- A synthetic MIPS ELF called the import through the normal headless loader, checked output pixels, stride and mode errors, and exited on all three CPU backends.
- Eleven captured PSP JPEG cases passed on each backend, including both existing CSC exports, decoding, and decoder lifecycle. The captures exercise the shared conversion and JPEG paths. The color-option import was exercised by synthetic guest code.
- The production build, 1,224 unit tests and 12 serving tests passed.
- The pinned audit reports 418 pending pairs, comprising 334 unregistered imports, three local placeholders and 81 partial implementations.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
