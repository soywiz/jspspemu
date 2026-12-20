# Restore the full FIFA 14 title and menu artwork

## Problem

The EA badge was oval, the title lost most of its final digit and the player extended off the right edge. Both an ISO boot and a restored title showed the same cropping. The first letters of the menu header were the only ones visible.

## Investigation and change

The title draw used a DXT5 image with a 196-pixel stride and a 256-pixel logical width. The background layers used different narrow strides. All the source pixels needed for the logo were present. Scaling just the texture matrix path by the declared width recovered the artwork without changing DXT decoding or the draw bounds.

PPSSPP applies UV scaling to both matrix and environment coordinates in `GPU/Common/VertexShaderGenerator.cpp`. Jpcsp converts normalized coordinates to texels in `RendererTemplate.java`. In jspspemu, direct and through coordinates already account for row width in the vertex transform. Generated coordinates now use each level's declared width in `mipScales`. Sampling rectangles still limit accesses to the stored pixels.

## Visual comparison

Both captures are the tenth presentation after restoring the same isolated slot 4 at 2× with no input. The music banner is visible in both frames.

### Before · 785e9675

![The title cuts through the red four, the player is stretched and the music badge is incomplete](images/2026-12-20-fifa-projected-width/before.png)

### After

![The full FIFA 14 title, circular badge, player and music banner fit the screen](images/2026-12-20-fifa-projected-width/after.png)

## Verification

The two-level regression returned widths 196 and 100 before the fix. It now checks for 256 and 128 with generated coordinates and preserves the earlier values for direct and through draws. The build, 361 unit tests, the isolated server test and all 24 selected PSP graphics cases passed, including DXT5, texture matrices, environment mapping and mip levels.

The normal build reached the corrected title on two successive cold starts with autosave declined. Isolated slot 2 showed the complete menu heading. Slot 3 resumed the Osasuna–Athletic match and reached 30 FPS during the opening passes. Moved the ISO from `1. alert` to `ingame`.

## Remaining risks

One earlier cold launch stopped during the intro. The two successful repeat runs do not establish its cause. The tests cover the opening play and selected texture modes. Other stadiums and longer sessions remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
