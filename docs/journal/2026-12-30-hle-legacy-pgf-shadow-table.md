# Open bundled PGFs in the original WipEout Pure font library

## Problem

After the system font registry was populated, WipEout Pure's original `libfont.prx` could enumerate fonts but returned `0x80460007` when it opened a bundled PGF. The same guest library opened the unmodified `ltn0.pgf` from the PSP font tests through the same file APIs. The key difference was the replacement font's empty shadow table.

## Change

Place one zero-valued entry in the empty 16-bit shadow table in each of the 18 bundled PGFs. The table begins after the revision-2 header and the four metric tables. The absent `U+0000` character supplies a valid empty lookup for the older library. The normal glyph records retain their contents and relative positions. The initial `U+FFFF` entry let the older module open the font but produced a small unintended shadow for a Japanese glyph. A zero entry preserves empty shadow output for all tested faces.

A restored callback-backed font reopens its data source for glyph reads. For the bundled PGFs, refresh the saved metadata once at that point so older snapshots seek to the current glyph offsets. The default system font and open native file streams already carry their loaded font bytes in the snapshot.

## Verification

- The new asset regression failed on the zero-sized table. The new source and built PGFs match the prior files after removing the four-byte table and restoring the original count. The test verifies the absent lookup and missing shadow through the existing PGF reader. A second regression restores the old callback-backed metadata and checks the decoded glyph against the current file.
- Loaded the original WipEout Pure font module from the local disc and opened the bundled Latin, Japanese and Korean PGFs through `flash0:/font`. The native glyph APIs rendered `A`, `あ` and `가` into guest RAM with the same dimensions and nonzero pixel counts on interpreter, JavaScript JIT and Wasm. Each native shadow request returned an empty image.
- After rebasing onto the Wasm resume change, the build passed along with 1,711 unit tests and 14 local server tests. The native Wasm glyph checks passed again. Six captured PSP font tests for allocation, opening, glyph metrics and shadows passed on each backend. The pinned inventory remains at 560 pending pairs, all registered.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
