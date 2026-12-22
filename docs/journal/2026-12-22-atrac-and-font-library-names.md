# Resolve alternate ATRAC and font import libraries

## Problem and change

The reference inventory found entire libraries missing even when their NIDs and signatures matched existing modules. PPSSPP uses a shared function table for [both ATRAC names](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceAtrac.cpp) and [both font names](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceFont.cpp). Jpcsp declares the corresponding methods under [sceFont](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceFont.java).

Registered sceATRAC3plus_Library against sceAtrac3plus and sceLibFttt and sceFont against sceLibFont. The module manager now shares one instance and one handle space across each set. No fallback by NID across unrelated libraries was introduced.

## Verification and limits

Both new [tests](../../test/hle/libraryAliasTest.ts) failed on library lookup before the change. They check codec allocation, the frame size, cross-library release and invalid font library errors via the native dispatcher. All 602 unit tests, 11 server checks, 41 font and audio fixtures and the build passed. Comparing the NIDs and names resolved 34, 27 and 23 additional candidate imports respectively. A shared implementation still carries its original limitations. Of 2,334 candidate pairs, 1,145 now resolve and 1,189 remain missing. Of 1,001 candidates in both references, 208 remain missing.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
