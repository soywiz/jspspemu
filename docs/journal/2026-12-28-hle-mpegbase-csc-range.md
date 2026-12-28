# AVC color conversion for a macroblock range

## Change

- Implemented `sceMpegBaseCscAvcRange` (0x304882E1). The import converts the selected rectangle from tiled AVC planes to RGB at the guest destination. The input range uses 16-pixel macroblocks, and the output is clipped to the source dimensions and destination stride.
- The range and full-frame paths share the existing field and pixel-format handling. The conversion can read planes in Media Engine RAM as well as guest memory.

## Verification

- Both guest engines originally failed at the missing import. The first implemented run also failed because the test put the fifth syscall argument on the stack. Passing it in the fifth argument register fixed the fixture. The test now fills Media Engine planes through the PES syscall and verifies offset selection, clipping, interleaved field colors, and untouched memory outside the output.
- Build, 862 Node tests, and 12 local server tests passed. Four PSP MPEG color conversion and decoding fixtures passed on the JIT and two passed on the interpreter. Direct hardware output for the new range import was unavailable in the pinned fixtures. The pinned audit reports 630 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
