# Supply the system font registry read by original PSP font libraries

## Problem

The original `libfont.prx` shipped with Phantasy Star Portable 2 opens `/DATA/FONT/PROPERTY/INFO0` in `sceFontNewLib`. The category was absent and the call reported `0x8046000D`. The system registry already advertised 18 fonts and their directory. The pinned references expose the field layout used by each font entry. [Jpcsp font registry](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceReg.java#L2549), [Jpcsp font metadata](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceFont.java#L292)

## Change

Expose the 18 built-in font properties through the existing typed `sceReg` keys. Font names, filenames and style values come from the same catalog already used by `sceLibFont`. Registry sizes and resolutions use the native 26.6 representation. The old default system profile is filled in place when it has the standard path and count with an empty property directory. Existing populated directories retain their entries.

## Verification

- The new registry regression failed at `INFO0` before the change. It passed on interpreter, JavaScript JIT and Wasm for a fresh system registry and a fixture with the old empty directory. Guest calls checked the Japanese, Latin and Korean entries through the original key-info and value imports.
- Booted the local European discs for Phantasy Star Portable 2, God of War Chains of Olympus, and WipEout Pure. Their original font modules initialized successfully, enumerated 18 fonts and returned index-zero metadata on all three engines. The Phantasy Star and God of War modules opened the Japanese PGF. WipEout Pure's earlier module needed at least two font slots to reach its file reads. With four slots it still returned `0x80460007` when opening the bundled Japanese or Latin PGF. This verifies its registry initialization and does not establish compatibility of those PGFs with that native renderer.
- A follow-up isolated the WipEout Pure file error to the empty PGF shadow table and verified native rendering after the compatibility fix. [Legacy PGF compatibility](2026-12-30-hle-legacy-pgf-shadow-table.md)
- The native `sceFontCalcMemorySize` entry in both Phantasy Star and God of War returned zero on valid input and set the library or parameter error for the corresponding null argument. The resident firmware query remains unverified. The existing HLE calculation continues to provide the documented default allocation budget and retains partial status. [PSPSDK font query](https://pspdev.github.io/pspsdk/group__LibFont.html)
- The production build passed, along with 1,707 unit tests and 14 local server tests. Four captured PSP font tests for finding, opening, index metadata and optimum selection passed on each backend. The pinned inventory remains at 560 pending pairs, all registered.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
