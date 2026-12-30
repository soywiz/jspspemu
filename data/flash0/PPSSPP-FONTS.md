# Bundled replacement fonts

The 18 PGF files in `font/` (jpn0, kr0 and ltn0 through ltn15) come from
[PPSSPP's replacement fonts](https://github.com/hrydgard/ppsspp/tree/cde820ca0632f70551369189e8f29146da5858c1/assets/flash0/font)
by nassau-tk and other PPSSPP contributors. Their originally empty shadow maps
contain one entry for the absent character `U+0000` so older PSP font modules
can open them. The glyph records, bitmaps and metrics are unchanged. The
[upstream license file](./PPSSPP-LICENSE.txt) comes from the same revision.
The separate `debug.jpft` file is outside this set.
