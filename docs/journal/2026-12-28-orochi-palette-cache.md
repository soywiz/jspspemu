# Keep distinct CLUT palettes in the GPU texture cache

## Problem

KOF '94 in the European Orochi Saga collection still dropped below full speed at 4× after xBRZ reconstruction was limited to sampled sprite regions. A 4.2-second GPU worker trace captured 5,562 texture version replacements and zero budget evictions. The decoded CLUT4 textures uploaded 1.52 GB during the trace, concentrated in 128×128 and 512×512 atlases.

The cache key sampled the 2 KiB CLUT snapshot at 32-byte intervals. Several palettes changed colors between those offsets and received the same key. The later exact comparison prevented incorrect color reuse, but each conflicting version displaced the earlier texture and its reconstruction. The changed colors were among the entries addressable by CLUT4.

## Change

Include every palette byte when fingerprinting a texture version. Keep sampling the larger source images for the key and comparing full source and palette bytes before reuse. The existing GPU cache budget still bounds storage.

## Verification

- The unit regression alternates three palettes at the same CLUT4 texture address. Only the color at index one changes. The previous build loses the first decoded texture, while the fixed build restores all three versions across submissions with three uploads total. All 1,140 unit checks passed.
- Three 49-vblank Chrome replays at 4× with xBRZ and dedicated Wasm took 1.30, 1.09 and 1.14 seconds before the change, then 0.90, 0.81 and 0.81 seconds afterward. Each presented 47 frames. The native scanout and full 4× color target checksums matched across all six replays, with zero generated JavaScript regions.
- The follow-up 4.2-second GPU worker trace saw zero texture version replacements and 24.2 MB of decoded CLUT4 uploads. The cache retained 117 versions and used 23.2 MB against its existing 24 MiB budget.
- Two 420-vblank replays with movement and attacks took 7.88 and 7.66 seconds before the change and 7.15 and 7.00 seconds afterward. The final images matched within each before/after pair. In ordinary browser bundles the player reported 55–60 FPS from the checkpoint and showed 60 FPS for six of eight samples.
- The production build, all 12 isolated-server checks and the Wasm PSP rendering cases for lines, mirrored transfers and depth precision passed.

Moved the European ISO to `ingame` based on the verified KOF '94 fights. Later stages and the other games in the collection still need verification.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
