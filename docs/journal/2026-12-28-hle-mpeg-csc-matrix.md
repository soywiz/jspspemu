# Apply the guest MPEG color-conversion matrix

## Change

`sceMpegbase/0xAC9E717E` and its firmware driver alias configure the output stride, signed Q3.7 color coefficients, and luma footroom. AVC and VME conversions use a copy of the guest matrix. The standard initializer restores the default conversion. PPSSPP and Jpcsp accept the 22-byte record but keep converting with their fixed matrix. The independent physical PSP example programs the same coefficient rows and illustrates the effect of replacing luma coefficients. [PPSSPP MPEG base](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceMpegbase.cpp) · [Jpcsp MPEG base](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMpegbase.java) · [PSP CSC example](https://github.com/mcidclan/me-vme-csc-hd-992x992/blob/748a543c0cbf5d34514e8beb1e69d540ccc6d34d/main.cpp)

## Verification

- Both guest-import fixtures failed on the missing driver export before the change. They pass on the JIT and interpreter and assert RGB output for AVC and VME, signed coefficient handling, output stride and guard pixels, configuration copy, rejected input, default reset, and save-state restore.
- Build passed. Unit and server results were 1052/1052 and 12/12. The PSP captures `video/mpeg/cscavc`, `video/mpeg/cscmirror`, `video/mpeg/cscvme`, `video/mpeg/avcdetail`, and `video/mp4/avchold` passed on both engines.
- The default table selects control mode 1. This implementation accepts that mode. The alternate control bits lack an established effect, and physical PSP results for the custom guest matrix remain unverified. The export stays in the reviewed inventory as partial behavior. [PSP CSC registers](https://www.psdevwiki.com/psp/Hardware_Registers#CSC_registers)

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
