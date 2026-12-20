# Resolve an isolated guest depth read at one pixel

## Problem

After keeping the 32-bit palette passes on WebGPU, Killzone: Liberation still waited on the first depth sample in chapter one. The CPU reads two bytes at physical VRAM address `0x040ce040`. Under the current mirror mapping this selects the first sample of the depth target. A single read forced a 512 × 544 canvas download and conversion of the depth plane. [PPSSPP's depth download policy](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L1269-L1274) normally avoids a full depth transfer on target switches. Here we also need the real depth value on an explicit CPU read.

## Investigation

Tried grouping independent columns of the palette passes. At the barrels that reduced submissions from 10,478 to 3,438 in 5.65 seconds, but guest vblanks fell from 195 to 104 and presentations from 99 to 79. Restricting compute to the 32 sampled columns also regressed from 68 to 54 presentations over 3.71 seconds. Both experiments were removed. The CPU was still blocked waiting for the GE.

## Change

Translate the halfword using the same mirror permutation as depth textures. For an intact depth span, render just that location through the existing byte encoder and return the two depth bytes. Mark that range CPU-owned and leave everything else pending. A wider or different read still uses the bulk path, which preserves any subsequent CPU edits. This applies to every game with eligible translated depth snapshots.

## Verification

- The new test initially received the full-plane sentinel 0xabcd instead of the probe value 0x1234. It now checks two translations, nonzero coordinates, the last sample, a CPU overwrite, and the next full read. Build, 422 unit tests, server isolation, 48 WebGPU tests and 31 PSP cases passed.
- Compared consecutive 6.5-second windows in the same Chrome session with just the probe disabled and enabled. The GE performed 192 full reads before and 201 single-pixel reads after, with zero full reads after. Presentations rose from 105 to 115 (16.2 to 17.7 FPS) and guest vblanks from 206 to 237. Aggregate CPU time in VRAM commands fell from 2,003 to 1,833 ms. A second read still crosses the worker boundary, but took about 0.05 ms and had intervening interrupt traffic. Caching across it risks stale memory.
- Moving and firing past the stairs produced 94 presentations over 6.03 seconds. GPU synchronization is still required for the first read, and a second distinct sample may pay for both paths. Killzone remains in the slow group. No claim about later levels or audio.

## Screenshots

European campaign in Chrome at 2× with both workers. Hold Up and Square from the opening courtyard, then stop beside the barrel by the stairs. The same camera and HUD are expected. The change reduces the bytes read at this position.

![Before, Killzone campaign beside the first barrel and stairs](./images/2026-12-20-killzone-depth-probe/before.png)

![After, Killzone campaign beside the first barrel and stairs](./images/2026-12-20-killzone-depth-probe/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
