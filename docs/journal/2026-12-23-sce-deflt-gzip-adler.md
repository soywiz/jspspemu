# Decode raw DEFLATE and gzip through PSP imports

## Problem

The import audit found missing raw DEFLATE, gzip and incremental Adler-32 calls. The existing zlib wrapper requires a two-byte header and an Adler trailer, which raw streams lack. Guest pointers do not specify the compressed length, so using the end of RAM as the checksum position would also reject valid files.

## Change

- [sceDeflt and sceAdler](../../src/hle/module/sceDeflt.ts) share bounded output and pointer checks. They use the PSP imports for raw DEFLATE, gzip decompression, gzip identification and seeded Adler-32. The optional decompression result is CRC-32 of the output.
- The [inflater](../../src/format/zlib.ts) locates the first gzip trailer from consumed input, validates optional header fields, header CRC, output length and output CRC, then allows a guest write.
- Compared [PPSSPP decompression](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceDeflt.cpp#L29-L85) and [seeded Adler](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceAdler.cpp#L29-L44) with [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceDeflt.java#L62-L132). The references differ on failures. The implementation retains the existing PSP size and format errors for consistency with Jpcsp.

## Verification and limits

Both new import tests initially failed at module or NID lookup. All five focused tests now pass, including fixed gzip header CRC from an independent zlib calculation, invalid method, flags and checksums, small destination, guard bytes, split Adler input and invalid pointers. The build, 614 unit cases and 95 PSP cases also passed. Only the first gzip member is consumed. The precise error result for malformed streams still needs hardware confirmation.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
