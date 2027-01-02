# Reserve vertex storage before expanding GE sprites

## Problem and change

Through-mode sprites arrive as pairs of guest vertices. The decoder expands each pair into four vertices before giving the batch to the renderer. The ordinary geometry path already grows the draw buffer as needed. The sprite expansion path wrote into its current 2 MiB allocation directly, so a legal large GE draw could run past the end of the output view. The 54,000-vertex reproduction threw a `RangeError` when the sprite code read the expanded coordinates to orient the UV corners.

The sprite path now uses the existing capacity check for the complete expanded byte count. The GE regression submits a through-mode PRIM through the ordinary display-list runner and checks the first sprite, all four corners of the final sprite and its six 32-bit indices. This checks both the earlier data retained during expansion and the portion that exceeded the original capacity.

## Verification

- The new check failed on the previous decoder with an out-of-bounds `DataView` read and passed after the fix.
- The production build and all 1,847 unit checks passed. The sandbox blocked the loopback server tests. All 15 passed when repeated with loopback access.
- The PSP rectangles, primitive continuation, line strips, 32-bit indices and triangle strips checks passed on both Wasm and the interpreter using Deno WebGPU.
- The 360-VBlank Midnight Club L.A. Remix Chrome replay at 4× with native textures and fast-forward presented 358 frames. The final raw capture matched the previous decoder byte for byte. The replay reported zero JavaScript dynarec compilations and zero Wasm failures.

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
