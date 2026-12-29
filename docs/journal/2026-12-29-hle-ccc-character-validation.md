# Validate packed characters in sceCcc

## Problem

Seven character validators in `sceCcc` were registered as unimplemented. PPSSPP only checks whether its argument is nonzero and Jpcsp declares stubs. The PSP autotest import header declares single 32-bit arguments for the six format-specific validators. The test binary captures string conversion, so its output carries no validation vectors for these calls.

## Change

The guest can validate one packed UTF-8, UTF-16, Shift-JIS, or JIS character and one UCS-2, UCS-4, or Unicode scalar value. UTF-8 and Shift-JIS reuse the conversion decoder and require it to consume the entire packed argument. UTF-16 checks the order and ranges of the two code units. JIS checks the single-byte repertoire and row and cell ranges used by the converter. The implementation uses the most significant occupied byte or code unit first, and accepts NUL as a character. [Unicode encoding forms](https://www.unicode.org/versions/Unicode17.0.0/core-spec/chapter-3/) · [Unicode Character Encoding Model](https://www.unicode.org/reports/tr17/)

All seven imports are partial in the ledger. Firmware packing, NUL handling, noncharacter rules, and the treatment of unassigned JIS cells need direct PSP evidence. The inventory still has 459 pending library/NID pairs, with 314 explicitly unimplemented and 145 partial.

## Verification

- The new guest regression first failed with unresolved imports on all three CPU backends. It now covers valid single- and multibyte values, multiple characters in a single argument, overlong and truncated sequences, lone and reversed surrogates, and upper range bounds.
- The production build, 1,389 unit cases, and 12 serving checks passed. The captured PSP case `ccc/convertstring` passed on dynarec, interpreter, and Wasm. A MIPS ELF opened in the normal headless loader also verified valid and invalid inputs through all seven imports on each backend.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
