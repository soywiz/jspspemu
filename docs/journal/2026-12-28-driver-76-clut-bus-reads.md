# Read main-RAM palettes from the GE bus

## Problem

Profiling the opening street in Driver 76 found repeated CLUT loads alongside substantial time in the GE list wait and compiled CPU cycle checks. The review found that `CLOAD` read the emulator's CPU-visible bytes in main RAM. With the accurate data cache enabled, the GE could therefore see new palette entries before the CPU wrote their cache lines back. On the PSP, the GE accesses main memory directly. [PSP data cache behavior](https://www.ppsspp.org/docs/psp-hardware/cpu/caches/)

## Change

Read main-RAM palettes through the existing GE bus accessor, which resolves each affected cache line against its backing RAM. Keep the existing VRAM readback, range validation and palette snapshot rules. PPSSPP copies the requested bytes into the palette at load time. Jpcsp also refreshes the palette during `CLOAD` and preserves entries beyond a partial load. [PPSSPP palette load](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/TextureCacheCommon.cpp#L1593) · [Jpcsp CLOAD](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5096)

## Verification

- The new split-memory regression failed before the patch because two dirty CPU writes replaced the palette immediately. It now confirms that individually writing back the two cache lines updates only the corresponding entries and preserves previously captured palettes.
- Build, 856 unit tests, 12 serving tests, all four PSP CLUT fixtures, the exact texture fixture and `misc/dcache` passed. The first run named the cache test under `cpu/cache`, where the PRX does not exist. The correct fixture passed separately.
- Chrome restored slot 4 at 4× with xBRZ and the JavaScript dynarec. For guest vblanks 13385–13585, warm standard-RAM controls took 3.627–3.817 s and the corrected palette load took 3.637–3.850 s. The ranges overlap. With accurate CPU RAM access enabled, the restored drive advanced 96 vblanks in 5.222 s without a runtime dialog. Driver 76 remains in `5. slow`.

## Investigation notes

- A direct word comparison for repeated RAM palettes reduced temporary views. The medians for three replays of 200 vblanks were 3.757 s in the control and 3.775 s in the prototype, with progressively shorter runs in both modes. This prototype was retired.
- Inlining clock updates inside the compiled CPU cycle check gave medians of 3.671 s and 3.640 s. The final warmed original took 3.639 s. That result did not establish a sustained gain from bypassing the clock method. The CPU timing code was retained.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
